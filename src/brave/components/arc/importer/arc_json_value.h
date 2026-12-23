// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_IMPORTER_ARC_JSON_VALUE_H_
#define BRAVE_COMPONENTS_ARC_IMPORTER_ARC_JSON_VALUE_H_

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "brave/components/arc/arc_export.h"

namespace brave {

class ARC_EXPORT ArcJsonValue {
 public:
  enum class Type {
    kNull,
    kBool,
    kNumber,
    kString,
    kArray,
    kObject
  };

  ArcJsonValue();
  explicit ArcJsonValue(bool b);
  explicit ArcJsonValue(double num);
  explicit ArcJsonValue(int num);
  explicit ArcJsonValue(int64_t num);
  explicit ArcJsonValue(std::string str);
  explicit ArcJsonValue(const char* str);
  explicit ArcJsonValue(Type type);

  ~ArcJsonValue();
  ArcJsonValue(const ArcJsonValue& other);
  ArcJsonValue(ArcJsonValue&& other) noexcept;
  ArcJsonValue& operator=(const ArcJsonValue& other);
  ArcJsonValue& operator=(ArcJsonValue&& other) noexcept;

  static ArcJsonValue Parse(const std::string& json_str, std::string* error = nullptr);

  Type type() const { return type_; }
  bool is_null() const { return type_ == Type::kNull; }
  bool is_bool() const { return type_ == Type::kBool; }
  bool is_number() const { return type_ == Type::kNumber; }
  bool is_string() const { return type_ == Type::kString; }
  bool is_array() const { return type_ == Type::kArray; }
  bool is_object() const { return type_ == Type::kObject; }

  bool GetBool(bool def = false) const;
  double GetDouble(double def = 0.0) const;
  int64_t GetInt64(int64_t def = 0) const;
  const std::string& GetString(const std::string& def = empty_string_) const;
  const std::vector<ArcJsonValue>& GetArray() const;
  const std::vector<std::pair<std::string, ArcJsonValue>>& GetObject() const;

  // Key / Path lookups
  const ArcJsonValue* FindKey(const std::string& key) const;
  const ArcJsonValue* FindPath(const std::vector<std::string>& path) const;

  // Mutation
  void AddToArray(ArcJsonValue val);
  void SetObjectKey(const std::string& key, ArcJsonValue val);

  // Iterates key-value pairs whether serialized as standard JSON Object or
  // Arc Swift flattened pair array [key, val, key, val, ...].
  void ForEachPair(const std::function<void(const std::string& key, const ArcJsonValue& val)>& callback) const;

  std::string Serialize(bool pretty = false, int indent = 0) const;

 private:
  Type type_ = Type::kNull;
  bool bool_value_ = false;
  bool is_int_ = false;
  double double_value_ = 0.0;
  int64_t int_value_ = 0;
  std::string string_value_;
  std::vector<ArcJsonValue> array_value_;
  std::vector<std::pair<std::string, ArcJsonValue>> object_value_;

  static const std::string empty_string_;
  static const std::vector<ArcJsonValue> empty_array_;
  static const std::vector<std::pair<std::string, ArcJsonValue>> empty_object_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_IMPORTER_ARC_JSON_VALUE_H_
