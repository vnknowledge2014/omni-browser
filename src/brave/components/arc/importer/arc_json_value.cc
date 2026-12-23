// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/importer/arc_json_value.h"

#include <cctype>
#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <sstream>

namespace brave {

namespace {

int64_t SafeDoubleToInt64(double num) {
  if (!std::isfinite(num)) {
    return 0;
  }
  constexpr double kMinInt64AsDouble = -9223372036854775808.0;
  constexpr double kMaxInt64ExclusiveAsDouble = 9223372036854775808.0;
  if (num < kMinInt64AsDouble) {
    return std::numeric_limits<int64_t>::min();
  }
  if (num >= kMaxInt64ExclusiveAsDouble) {
    return std::numeric_limits<int64_t>::max();
  }
  return static_cast<int64_t>(num);
}

void AppendCodepointUtf8(std::string* out, uint32_t codepoint) {
  if (codepoint > 0x10FFFFu ||
      (codepoint >= 0xD800u && codepoint <= 0xDFFFu)) {
    codepoint = 0xFFFDu;
  }
  if (codepoint <= 0x7Fu) {
    out->push_back(static_cast<char>(codepoint));
  } else if (codepoint <= 0x7FFu) {
    out->push_back(static_cast<char>(0xC0u | (codepoint >> 6)));
    out->push_back(static_cast<char>(0x80u | (codepoint & 0x3Fu)));
  } else if (codepoint <= 0xFFFFu) {
    out->push_back(static_cast<char>(0xE0u | (codepoint >> 12)));
    out->push_back(static_cast<char>(0x80u | ((codepoint >> 6) & 0x3Fu)));
    out->push_back(static_cast<char>(0x80u | (codepoint & 0x3Fu)));
  } else {
    out->push_back(static_cast<char>(0xF0u | (codepoint >> 18)));
    out->push_back(static_cast<char>(0x80u | ((codepoint >> 12) & 0x3Fu)));
    out->push_back(static_cast<char>(0x80u | ((codepoint >> 6) & 0x3Fu)));
    out->push_back(static_cast<char>(0x80u | (codepoint & 0x3Fu)));
  }
}

void AppendEscapedJsonString(std::ostringstream* ss, const std::string& str) {
  *ss << "\"";
  for (char ch : str) {
    const unsigned char c = static_cast<unsigned char>(ch);
    switch (c) {
      case '"':
        *ss << "\\\"";
        break;
      case '\\':
        *ss << "\\\\";
        break;
      case '\b':
        *ss << "\\b";
        break;
      case '\f':
        *ss << "\\f";
        break;
      case '\n':
        *ss << "\\n";
        break;
      case '\r':
        *ss << "\\r";
        break;
      case '\t':
        *ss << "\\t";
        break;
      default:
        if (c < 0x20u) {
          char hex_buf[8];
          std::snprintf(hex_buf, sizeof(hex_buf), "\\u%04x",
                        static_cast<unsigned int>(c));
          *ss << hex_buf;
        } else {
          *ss << ch;
        }
        break;
    }
  }
  *ss << "\"";
}

}  // namespace

const std::string ArcJsonValue::empty_string_ = "";
const std::vector<ArcJsonValue> ArcJsonValue::empty_array_ = {};
const std::vector<std::pair<std::string, ArcJsonValue>> ArcJsonValue::empty_object_ = {};

ArcJsonValue::ArcJsonValue() : type_(Type::kNull) {}
ArcJsonValue::ArcJsonValue(bool b) : type_(Type::kBool), bool_value_(b) {}
ArcJsonValue::ArcJsonValue(double num)
    : type_(Type::kNumber),
      is_int_(false),
      double_value_(std::isfinite(num) ? num : 0.0),
      int_value_(SafeDoubleToInt64(num)) {}
ArcJsonValue::ArcJsonValue(int num)
    : type_(Type::kNumber),
      is_int_(true),
      double_value_(static_cast<double>(num)),
      int_value_(num) {}
ArcJsonValue::ArcJsonValue(int64_t num)
    : type_(Type::kNumber),
      is_int_(true),
      double_value_(static_cast<double>(num)),
      int_value_(num) {}
ArcJsonValue::ArcJsonValue(std::string str)
    : type_(Type::kString), string_value_(std::move(str)) {}
ArcJsonValue::ArcJsonValue(const char* str)
    : type_(Type::kString), string_value_(str ? str : "") {}
ArcJsonValue::ArcJsonValue(Type type) : type_(type) {}

ArcJsonValue::~ArcJsonValue() = default;
ArcJsonValue::ArcJsonValue(const ArcJsonValue& other) = default;
ArcJsonValue::ArcJsonValue(ArcJsonValue&& other) noexcept = default;
ArcJsonValue& ArcJsonValue::operator=(const ArcJsonValue& other) = default;
ArcJsonValue& ArcJsonValue::operator=(ArcJsonValue&& other) noexcept = default;

bool ArcJsonValue::GetBool(bool def) const {
  return is_bool() ? bool_value_ : def;
}

double ArcJsonValue::GetDouble(double def) const {
  return is_number() ? double_value_ : def;
}

int64_t ArcJsonValue::GetInt64(int64_t def) const {
  return is_number() ? int_value_ : def;
}

const std::string& ArcJsonValue::GetString(const std::string& def) const {
  return is_string() ? string_value_ : def;
}

const std::vector<ArcJsonValue>& ArcJsonValue::GetArray() const {
  return is_array() ? array_value_ : empty_array_;
}

const std::vector<std::pair<std::string, ArcJsonValue>>& ArcJsonValue::GetObject() const {
  return is_object() ? object_value_ : empty_object_;
}

const ArcJsonValue* ArcJsonValue::FindKey(const std::string& key) const {
  if (!is_object()) return nullptr;
  for (const auto& pair : object_value_) {
    if (pair.first == key) {
      return &pair.second;
    }
  }
  return nullptr;
}

const ArcJsonValue* ArcJsonValue::FindPath(const std::vector<std::string>& path) const {
  const ArcJsonValue* cur = this;
  for (const auto& segment : path) {
    if (!cur || !cur->is_object()) return nullptr;
    cur = cur->FindKey(segment);
  }
  return cur;
}

void ArcJsonValue::AddToArray(ArcJsonValue val) {
  if (type_ != Type::kArray) {
    type_ = Type::kArray;
    array_value_.clear();
  }
  array_value_.push_back(std::move(val));
}

void ArcJsonValue::SetObjectKey(const std::string& key, ArcJsonValue val) {
  if (type_ != Type::kObject) {
    type_ = Type::kObject;
    object_value_.clear();
  }
  for (auto& pair : object_value_) {
    if (pair.first == key) {
      pair.second = std::move(val);
      return;
    }
  }
  object_value_.emplace_back(key, std::move(val));
}

void ArcJsonValue::ForEachPair(
    const std::function<void(const std::string& key, const ArcJsonValue& val)>& callback) const {
  if (is_object()) {
    for (const auto& pair : object_value_) {
      callback(pair.first, pair.second);
    }
  } else if (is_array()) {
    // Arc Swift flattened pair array: [key0, val0, key1, val1, ...]
    for (size_t i = 0; i + 1 < array_value_.size(); i += 2) {
      if (array_value_[i].is_string()) {
        callback(array_value_[i].GetString(), array_value_[i + 1]);
      } else {
        // Fallback for non-string key (e.g. integer or object tag)
        callback(array_value_[i].Serialize(), array_value_[i + 1]);
      }
    }
  }
}

namespace {

class JsonParser {
 public:
  explicit JsonParser(const std::string& input) : input_(input), len_(input.length()) {}

  ArcJsonValue Parse(std::string* error) {
    SkipWhitespace();
    if (pos_ >= len_) {
      if (error) *error = "Empty input";
      return ArcJsonValue();
    }

    ArcJsonValue root = ParseValue();
    SkipWhitespace();
    if (has_error_ || pos_ < len_) {
      if (error) *error = "Malformed JSON or trailing characters";
      return ArcJsonValue();
    }
    return root;
  }

 private:
  static constexpr int kMaxDepth = 2048;

  static bool IsDigit(char c) {
    return std::isdigit(static_cast<unsigned char>(c)) != 0;
  }

  static bool IsHexDigit(char c) {
    return std::isxdigit(static_cast<unsigned char>(c)) != 0;
  }

  bool ParseHex4(size_t offset, uint32_t* out) const {
    if (offset + 4 > len_) {
      return false;
    }
    uint32_t val = 0;
    for (size_t i = 0; i < 4; ++i) {
      const char ch = input_[offset + i];
      if (!IsHexDigit(ch)) {
        return false;
      }
      val <<= 4;
      if (ch >= '0' && ch <= '9') {
        val |= static_cast<uint32_t>(ch - '0');
      } else if (ch >= 'a' && ch <= 'f') {
        val |= static_cast<uint32_t>(10 + (ch - 'a'));
      } else {
        val |= static_cast<uint32_t>(10 + (ch - 'A'));
      }
    }
    *out = val;
    return true;
  }

  void SkipWhitespace() {
    while (pos_ < len_) {
      char c = input_[pos_];
      if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
        ++pos_;
      } else {
        break;
      }
    }
  }

  char Peek() const {
    return pos_ < len_ ? input_[pos_] : '\0';
  }

  char Next() {
    return pos_ < len_ ? input_[pos_++] : '\0';
  }

  ArcJsonValue ParseValue() {
    if (depth_ >= kMaxDepth) {
      has_error_ = true;
      return ArcJsonValue();
    }
    SkipWhitespace();
    char c = Peek();
    if (c == '{') return ParseObject();
    if (c == '[') return ParseArray();
    if (c == '"') return ParseString();
    if (c == 't' || c == 'f') return ParseBool();
    if (c == 'n') return ParseNull();
    if (c == '-' || (c >= '0' && c <= '9')) return ParseNumber();
    has_error_ = true;
    return ArcJsonValue();
  }

  ArcJsonValue ParseObject() {
    ++depth_;
    struct DepthGuard {
      int* d;
      ~DepthGuard() { --(*d); }
    } guard{&depth_};

    Next();  // eat '{'
    ArcJsonValue obj(ArcJsonValue::Type::kObject);

    SkipWhitespace();
    if (Peek() == '}') {
      Next();
      return obj;
    }

    while (pos_ < len_) {
      SkipWhitespace();
      if (Peek() != '"') {
        has_error_ = true;
        return ArcJsonValue();
      }
      ArcJsonValue key_val = ParseString();
      if (has_error_) return ArcJsonValue();
      std::string key = key_val.GetString();

      SkipWhitespace();
      if (Peek() != ':') {
        has_error_ = true;
        return ArcJsonValue();
      }
      Next();  // eat ':'

      ArcJsonValue val = ParseValue();
      if (has_error_) return ArcJsonValue();
      obj.SetObjectKey(key, std::move(val));

      SkipWhitespace();
      if (Peek() == ',') {
        Next();
        SkipWhitespace();
        if (Peek() == '}') {  // trailing comma
          has_error_ = true;
          return ArcJsonValue();
        }
      } else if (Peek() == '}') {
        Next();
        return obj;
      } else {
        has_error_ = true;
        return ArcJsonValue();
      }
    }

    has_error_ = true;
    return ArcJsonValue();
  }

  ArcJsonValue ParseArray() {
    ++depth_;
    struct DepthGuard {
      int* d;
      ~DepthGuard() { --(*d); }
    } guard{&depth_};

    Next();  // eat '['
    ArcJsonValue arr(ArcJsonValue::Type::kArray);

    SkipWhitespace();
    if (Peek() == ']') {
      Next();
      return arr;
    }

    while (pos_ < len_) {
      ArcJsonValue val = ParseValue();
      if (has_error_) return ArcJsonValue();
      arr.AddToArray(std::move(val));

      SkipWhitespace();
      if (Peek() == ',') {
        Next();
        SkipWhitespace();
        if (Peek() == ']') {  // trailing comma
          has_error_ = true;
          return ArcJsonValue();
        }
      } else if (Peek() == ']') {
        Next();
        return arr;
      } else {
        has_error_ = true;
        return ArcJsonValue();
      }
    }

    has_error_ = true;
    return ArcJsonValue();
  }

  ArcJsonValue ParseString() {
    Next();  // eat '"'
    std::string result;
    bool closed = false;
    while (pos_ < len_) {
      char c = Next();
      if (c == '"') {
        closed = true;
        break;
      }
      if (c == '\\') {
        if (pos_ >= len_) {
          has_error_ = true;
          return ArcJsonValue();
        }
        char esc = Next();
        switch (esc) {
          case '"': result.push_back('"'); break;
          case '\\': result.push_back('\\'); break;
          case '/': result.push_back('/'); break;
          case 'b': result.push_back('\b'); break;
          case 'f': result.push_back('\f'); break;
          case 'n': result.push_back('\n'); break;
          case 'r': result.push_back('\r'); break;
          case 't': result.push_back('\t'); break;
          case 'u': {
            uint32_t codepoint = 0;
            if (!ParseHex4(pos_, &codepoint)) {
              has_error_ = true;
              return ArcJsonValue();
            }
            pos_ += 4;
            // Combine UTF-16 high + low surrogate pairs into a 21-bit scalar.
            if (codepoint >= 0xD800u && codepoint <= 0xDBFFu) {
              uint32_t low = 0;
              if (pos_ + 6 <= len_ && input_[pos_] == '\\' &&
                  input_[pos_ + 1] == 'u' && ParseHex4(pos_ + 2, &low) &&
                  low >= 0xDC00u && low <= 0xDFFFu) {
                pos_ += 6;
                codepoint =
                    0x10000u + (((codepoint - 0xD800u) << 10) | (low - 0xDC00u));
              }
            }
            AppendCodepointUtf8(&result, codepoint);
            break;
          }
          default:
            has_error_ = true;
            return ArcJsonValue();
        }
      } else {
        result.push_back(c);
      }
    }
    if (!closed) {
      has_error_ = true;
      return ArcJsonValue();
    }
    return ArcJsonValue(std::move(result));
  }

  ArcJsonValue ParseNumber() {
    size_t start = pos_;
    if (Peek() == '-') Next();
    size_t int_digits_start = pos_;
    while (pos_ < len_ && IsDigit(Peek())) Next();
    if (pos_ == int_digits_start) {
      has_error_ = true;
      return ArcJsonValue();
    }
    bool is_float = false;
    if (pos_ < len_ && Peek() == '.') {
      is_float = true;
      Next();
      size_t frac_start = pos_;
      while (pos_ < len_ && IsDigit(Peek())) Next();
      if (pos_ == frac_start) {
        has_error_ = true;
        return ArcJsonValue();
      }
    }
    if (pos_ < len_ && (Peek() == 'e' || Peek() == 'E')) {
      is_float = true;
      Next();
      if (pos_ < len_ && (Peek() == '+' || Peek() == '-')) Next();
      size_t exp_start = pos_;
      while (pos_ < len_ && IsDigit(Peek())) Next();
      if (pos_ == exp_start) {
        has_error_ = true;
        return ArcJsonValue();
      }
    }

    std::string num_str = input_.substr(start, pos_ - start);
    if (!is_float) {
      errno = 0;
      char* end_ptr = nullptr;
      long long i = std::strtoll(num_str.c_str(), &end_ptr, 10);
      if (errno == 0 && end_ptr == num_str.c_str() + num_str.size()) {
        return ArcJsonValue(static_cast<int64_t>(i));
      }
    }
    double d = std::strtod(num_str.c_str(), nullptr);
    return ArcJsonValue(d);
  }

  ArcJsonValue ParseBool() {
    if (input_.compare(pos_, 4, "true") == 0) {
      pos_ += 4;
      return ArcJsonValue(true);
    }
    if (input_.compare(pos_, 5, "false") == 0) {
      pos_ += 5;
      return ArcJsonValue(false);
    }
    has_error_ = true;
    return ArcJsonValue();
  }

  ArcJsonValue ParseNull() {
    if (input_.compare(pos_, 4, "null") == 0) {
      pos_ += 4;
      return ArcJsonValue();
    }
    has_error_ = true;
    return ArcJsonValue();
  }

  const std::string& input_;
  size_t len_ = 0;
  size_t pos_ = 0;
  int depth_ = 0;
  bool has_error_ = false;
};

}  // namespace

ArcJsonValue ArcJsonValue::Parse(const std::string& json_str, std::string* error) {
  JsonParser parser(json_str);
  return parser.Parse(error);
}

std::string ArcJsonValue::Serialize(bool pretty, int indent) const {
  std::ostringstream ss;
  auto make_indent = [](int ind) {
    return std::string(ind * 2, ' ');
  };

  switch (type_) {
    case Type::kNull:
      return "null";
    case Type::kBool:
      return bool_value_ ? "true" : "false";
    case Type::kNumber: {
      if (is_int_) {
        return std::to_string(int_value_);
      }
      if (!std::isfinite(double_value_)) {
        return "null";
      }
      if (double_value_ >= -9007199254740992.0 &&
          double_value_ <= 9007199254740992.0 &&
          std::trunc(double_value_) == double_value_) {
        return std::to_string(static_cast<int64_t>(double_value_));
      }
      char buf[64];
      std::snprintf(buf, sizeof(buf), "%.15g", double_value_);
      return std::string(buf);
    }
    case Type::kString: {
      AppendEscapedJsonString(&ss, string_value_);
      return ss.str();
    }
    case Type::kArray: {
      if (array_value_.empty()) return "[]";
      ss << "[";
      if (pretty) ss << "\n";
      for (size_t i = 0; i < array_value_.size(); ++i) {
        if (i > 0) ss << (pretty ? ",\n" : ",");
        if (pretty) ss << make_indent(indent + 1);
        ss << array_value_[i].Serialize(pretty, indent + 1);
      }
      if (pretty) ss << "\n" << make_indent(indent);
      ss << "]";
      return ss.str();
    }
    case Type::kObject: {
      if (object_value_.empty()) return "{}";
      ss << "{";
      if (pretty) ss << "\n";
      for (size_t i = 0; i < object_value_.size(); ++i) {
        if (i > 0) ss << (pretty ? ",\n" : ",");
        if (pretty) ss << make_indent(indent + 1);
        AppendEscapedJsonString(&ss, object_value_[i].first);
        ss << ":" << (pretty ? " " : "");
        ss << object_value_[i].second.Serialize(pretty, indent + 1);
      }
      if (pretty) ss << "\n" << make_indent(indent);
      ss << "}";
      return ss.str();
    }
  }
  return "null";
}

}  // namespace brave
