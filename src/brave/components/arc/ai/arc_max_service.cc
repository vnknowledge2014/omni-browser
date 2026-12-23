// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/ai/arc_max_service.h"

#include <algorithm>
#include <cctype>
#include <sstream>
#include <utility>

#include "base/functional/bind.h"
#include "brave/components/arc/importer/arc_json_value.h"

namespace brave {

namespace {

std::string TrimWhitespace(const std::string& s) {
  const auto start = s.find_first_not_of(" \t\r\n");
  if (start == std::string::npos) {
    return "";
  }
  const auto end = s.find_last_not_of(" \t\r\n");
  return s.substr(start, end - start + 1);
}

std::string StripTrailingSlash(std::string url) {
  while (!url.empty() && url.back() == '/') {
    url.pop_back();
  }
  return url;
}

bool EndsWithSuffix(const std::string& str, const std::string& suffix) {
  return str.size() >= suffix.size() &&
         str.compare(str.size() - suffix.size(), suffix.size(), suffix) == 0;
}

std::string ToLowerAscii(const std::string& in) {
  std::string out = in;
  std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return out;
}

std::string NormalizeOpenAICompatibleUrl(const std::string& raw_url) {
  std::string url = StripTrailingSlash(TrimWhitespace(raw_url));
  if (url.empty()) {
    return "";
  }
  if (EndsWithSuffix(url, "/chat/completions")) {
    return url;
  }
  if (EndsWithSuffix(url, "/v1")) {
    return url + "/chat/completions";
  }
  return url + "/v1/chat/completions";
}

std::string NormalizeAnthropicUrl(const std::string& raw_url) {
  std::string url = StripTrailingSlash(TrimWhitespace(raw_url));
  if (url.empty()) {
    return "";
  }
  if (EndsWithSuffix(url, "/messages")) {
    return url;
  }
  if (EndsWithSuffix(url, "/v1")) {
    return url + "/messages";
  }
  return url + "/v1/messages";
}

std::string NormalizeOllamaUrl(const std::string& raw_url) {
  std::string url = StripTrailingSlash(TrimWhitespace(raw_url));
  if (url.empty()) {
    return "";
  }
  if (EndsWithSuffix(url, "/api/generate") ||
      EndsWithSuffix(url, "/api/chat") ||
      EndsWithSuffix(url, "/chat/completions")) {
    return url;
  }
  if (EndsWithSuffix(url, "/v1")) {
    return url + "/chat/completions";
  }
  return url + "/api/chat";
}

std::string ResolveGeminiUrl(const std::string& raw_url,
                             const std::string& model,
                             bool stream) {
  std::string url = StripTrailingSlash(TrimWhitespace(raw_url));
  if (url.empty()) {
    return "";
  }
  const size_t stream_pos = url.find(":streamGenerateContent");
  if (stream_pos != std::string::npos) {
    if (!stream) {
      std::string prefix = url.substr(0, stream_pos);
      return prefix + ":generateContent";
    }
    if (url.find("alt=sse") == std::string::npos) {
      url += (url.find('?') == std::string::npos) ? "?alt=sse" : "&alt=sse";
    }
    return url;
  }
  const size_t gen_pos = url.find(":generateContent");
  if (gen_pos != std::string::npos) {
    if (stream) {
      std::string prefix = url.substr(0, gen_pos);
      std::string suffix = url.substr(gen_pos + std::string(":generateContent").size());
      std::string rebuilt = prefix + ":streamGenerateContent" + suffix;
      if (rebuilt.find("alt=sse") == std::string::npos) {
        rebuilt +=
            (rebuilt.find('?') == std::string::npos) ? "?alt=sse" : "&alt=sse";
      }
      return rebuilt;
    }
    return url;
  }
  const std::string effective_model =
      model.empty() ? "gemini-2.5-flash" : model;
  const std::string model_suffix = "/models/" + effective_model;
  if (!EndsWithSuffix(url, model_suffix)) {
    if (EndsWithSuffix(url, "/models")) {
      url += "/" + effective_model;
    } else {
      url += model_suffix;
    }
  }
  return url + (stream ? ":streamGenerateContent?alt=sse" : ":generateContent");
}

struct NormalizedTurn {
  std::string role;
  std::string content;
};

std::vector<NormalizedTurn> NormalizeHistory(
    const ArcMaxService::ConversationHistory& history) {
  std::vector<NormalizedTurn> turns;
  for (const auto& pair : history) {
    const std::string lower_first = ToLowerAscii(TrimWhitespace(pair.first));
    if (lower_first == "user" || lower_first == "assistant" ||
        lower_first == "model" || lower_first == "system") {
      if (!pair.second.empty()) {
        turns.push_back({lower_first, pair.second});
      }
    } else {
      if (!pair.first.empty()) {
        turns.push_back({"user", pair.first});
      }
      if (!pair.second.empty()) {
        turns.push_back({"assistant", pair.second});
      }
    }
  }
  return turns;
}

std::string StripReasoningBlocks(const std::string& raw) {
  std::string out = raw;
  while (true) {
    const std::string lower = ToLowerAscii(out);
    const size_t open_pos = lower.find("<think>");
    if (open_pos == std::string::npos) {
      break;
    }
    const size_t close_pos = lower.find("</think>", open_pos + 7);
    if (close_pos == std::string::npos) {
      out.erase(open_pos);
      break;
    }
    out.erase(open_pos, (close_pos + 8) - open_pos);
  }
  return out;
}

std::vector<std::string> ExtractBulletPoints(const std::string& text) {
  std::vector<std::string> bullets;
  std::istringstream ss(StripReasoningBlocks(text));
  std::string line;
  while (std::getline(ss, line)) {
    std::string trimmed = TrimWhitespace(line);
    if (trimmed.empty()) {
      continue;
    }
    if ((trimmed.front() == '-' || trimmed.front() == '*') &&
        trimmed.size() > 1 &&
        std::isspace(static_cast<unsigned char>(trimmed[1]))) {
      trimmed = TrimWhitespace(trimmed.substr(2));
    } else if (trimmed.rfind("\xE2\x80\xA2", 0) == 0) {
      trimmed = TrimWhitespace(trimmed.substr(3));
    } else if (std::isdigit(static_cast<unsigned char>(trimmed.front()))) {
      size_t idx = 0;
      while (idx < trimmed.size() &&
             std::isdigit(static_cast<unsigned char>(trimmed[idx]))) {
        ++idx;
      }
      if (idx < trimmed.size() && (trimmed[idx] == '.' || trimmed[idx] == ')') &&
          idx + 1 < trimmed.size() &&
          std::isspace(static_cast<unsigned char>(trimmed[idx + 1]))) {
        trimmed = TrimWhitespace(trimmed.substr(idx + 2));
      }
    }
    if (!trimmed.empty()) {
      bullets.push_back(trimmed);
    }
  }
  return bullets;
}

std::string CleanTidyTitleOutput(const std::string& raw_output) {
  std::string cleaned = TrimWhitespace(StripReasoningBlocks(raw_output));
  const auto newline_pos = cleaned.find('\n');
  if (newline_pos != std::string::npos) {
    cleaned = TrimWhitespace(cleaned.substr(0, newline_pos));
  }
  if (cleaned.size() >= 2 &&
      ((cleaned.front() == '"' && cleaned.back() == '"') ||
       (cleaned.front() == '\'' && cleaned.back() == '\''))) {
    cleaned = TrimWhitespace(cleaned.substr(1, cleaned.size() - 2));
  }
  return cleaned;
}

ArcMaxErrorCode ClassifyProviderErrorHints(int status_code,
                                           const std::string& combined_hints) {
  const std::string lower = ToLowerAscii(combined_hints);
  if (status_code == 401 || status_code == 403 ||
      lower.find("authentication") != std::string::npos ||
      lower.find("invalid_api_key") != std::string::npos ||
      lower.find("invalid api key") != std::string::npos ||
      lower.find("unauthenticated") != std::string::npos ||
      lower.find("permission_denied") != std::string::npos ||
      lower.find("unauthorized") != std::string::npos) {
    return ArcMaxErrorCode::kAuthenticationFailed;
  }
  if (status_code == 429 ||
      lower.find("rate_limit") != std::string::npos ||
      lower.find("rate limit") != std::string::npos ||
      lower.find("resource_exhausted") != std::string::npos ||
      lower.find("too_many_requests") != std::string::npos ||
      lower.find("quota") != std::string::npos) {
    return ArcMaxErrorCode::kRateLimited;
  }
  if (status_code == 413 ||
      lower.find("context_length") != std::string::npos ||
      lower.find("too many tokens") != std::string::npos ||
      lower.find("prompt is too long") != std::string::npos ||
      lower.find("token limit") != std::string::npos ||
      lower.find("maximum context length") != std::string::npos) {
    return ArcMaxErrorCode::kContextTooLarge;
  }
  if ((status_code >= 500 && status_code < 600) ||
      lower.find("overloaded") != std::string::npos ||
      lower.find("service_unavailable") != std::string::npos ||
      lower.find("server_error") != std::string::npos ||
      lower.find("temporarily unavailable") != std::string::npos) {
    return ArcMaxErrorCode::kServiceUnavailable;
  }
  if (status_code <= 0 && status_code != -1) {
    return ArcMaxErrorCode::kNetworkError;
  }
  return ArcMaxErrorCode::kInvalidResponse;
}

ArcMaxErrorCode MapHttpStatusToErrorCode(int status_code,
                                         const std::string& body) {
  if (status_code <= 0) {
    return ArcMaxErrorCode::kNetworkError;
  }
  if (status_code == 401 || status_code == 403) {
    return ArcMaxErrorCode::kAuthenticationFailed;
  }
  if (status_code == 429) {
    return ArcMaxErrorCode::kRateLimited;
  }
  if (status_code == 413) {
    return ArcMaxErrorCode::kContextTooLarge;
  }
  if (status_code >= 500 && status_code < 600) {
    return ArcMaxErrorCode::kServiceUnavailable;
  }
  return ClassifyProviderErrorHints(status_code, body);
}

bool ExtractProviderErrorFromJson(const ArcJsonValue& val,
                                  ArcMaxErrorCode* out_code,
                                  std::string* out_message) {
  if (!val.is_object()) {
    return false;
  }
  const ArcJsonValue* err_node = val.FindKey("error");
  const ArcJsonValue* root_type = val.FindKey("type");
  const bool is_typed_error =
      root_type && root_type->is_string() && root_type->GetString() == "error";

  if (!err_node || err_node->is_null() ||
      (err_node->is_bool() && !err_node->GetBool())) {
    if (!is_typed_error) {
      return false;
    }
    if (out_code) {
      *out_code = ArcMaxErrorCode::kInvalidResponse;
    }
    if (out_message) {
      const ArcJsonValue* msg = val.FindKey("message");
      *out_message = (msg && msg->is_string() && !msg->GetString().empty())
                         ? msg->GetString()
                         : "Provider returned error event";
    }
    return true;
  }

  int numeric_code = -1;
  std::string message;
  std::string hints;

  if (err_node->is_string()) {
    message = err_node->GetString();
    if (message.empty()) {
      return false;
    }
    hints = message;
  } else if (err_node->is_object()) {
    const ArcJsonValue* msg_node = err_node->FindKey("message");
    if (msg_node && msg_node->is_string()) {
      message = msg_node->GetString();
      hints += message + " ";
    }
    const ArcJsonValue* type_node = err_node->FindKey("type");
    if (type_node && type_node->is_string()) {
      hints += type_node->GetString() + " ";
    }
    const ArcJsonValue* status_node = err_node->FindKey("status");
    if (status_node && status_node->is_string()) {
      hints += status_node->GetString() + " ";
    }
    const ArcJsonValue* code_node = err_node->FindKey("code");
    if (code_node) {
      if (code_node->is_number()) {
        numeric_code = static_cast<int>(code_node->GetInt64());
      } else if (code_node->is_string()) {
        hints += code_node->GetString() + " ";
      }
    }
  } else {
    return false;
  }

  if (out_code) {
    *out_code = ClassifyProviderErrorHints(numeric_code, hints);
  }
  if (out_message) {
    *out_message =
        message.empty() ? "Provider returned error payload" : message;
  }
  return true;
}

bool ExtractOpenAIDeltaTokens(const ArcJsonValue& val,
                              std::vector<std::string>* out_tokens) {
  const ArcJsonValue* choices = val.FindKey("choices");
  if (!choices || !choices->is_array()) {
    return false;
  }
  if (!choices->GetArray().empty()) {
    const ArcJsonValue& first_choice = choices->GetArray()[0];
    const ArcJsonValue* delta = first_choice.FindKey("delta");
    if (delta && delta->is_object()) {
      const ArcJsonValue* content = delta->FindKey("content");
      if (content && content->is_string()) {
        out_tokens->push_back(content->GetString());
      }
      return true;
    }
    const ArcJsonValue* msg = first_choice.FindKey("message");
    if (msg && msg->is_object()) {
      const ArcJsonValue* content = msg->FindKey("content");
      if (content && content->is_string()) {
        out_tokens->push_back(content->GetString());
      }
      return true;
    }
  }
  return true;
}

bool ExtractProviderDeltaFromJson(const ArcJsonValue& val,
                                  ArcMaxProviderType provider,
                                  std::vector<std::string>* out_tokens,
                                  bool* out_is_done,
                                  bool* out_protocol_eof) {
  if (!val.is_object()) {
    return false;
  }

  if (provider == ArcMaxProviderType::kOpenAI ||
      provider == ArcMaxProviderType::kOpenRouter ||
      provider == ArcMaxProviderType::kLiteLLM ||
      provider == ArcMaxProviderType::kNineRouter) {
    return ExtractOpenAIDeltaTokens(val, out_tokens);
  }

  if (provider == ArcMaxProviderType::kAnthropic) {
    const ArcJsonValue* type_node = val.FindKey("type");
    if (!type_node || !type_node->is_string()) {
      return false;
    }
    const std::string event_type = type_node->GetString();
    if (event_type == "content_block_delta") {
      const ArcJsonValue* delta = val.FindKey("delta");
      if (delta && delta->is_object()) {
        const ArcJsonValue* text = delta->FindKey("text");
        if (text && text->is_string()) {
          out_tokens->push_back(text->GetString());
        }
      }
      return true;
    }
    if (event_type == "message_stop") {
      *out_is_done = true;
      if (out_protocol_eof) {
        *out_protocol_eof = true;
      }
      return true;
    }
    return event_type == "message_start" || event_type == "message_delta" ||
           event_type == "content_block_start" ||
           event_type == "content_block_stop" || event_type == "ping";
  }

  if (provider == ArcMaxProviderType::kGemini) {
    const ArcJsonValue* candidates = val.FindKey("candidates");
    if (!candidates || !candidates->is_array()) {
      return val.FindKey("usageMetadata") != nullptr;
    }
    if (!candidates->GetArray().empty()) {
      const ArcJsonValue& cand = candidates->GetArray()[0];
      const ArcJsonValue* content = cand.FindKey("content");
      if (content && content->is_object()) {
        const ArcJsonValue* parts = content->FindKey("parts");
        if (parts && parts->is_array()) {
          for (const auto& part : parts->GetArray()) {
            const ArcJsonValue* text = part.FindKey("text");
            if (text && text->is_string()) {
              out_tokens->push_back(text->GetString());
            }
          }
        }
      }
      const ArcJsonValue* finish_reason = cand.FindKey("finishReason");
      if (finish_reason && finish_reason->is_string() &&
          !finish_reason->GetString().empty()) {
        *out_is_done = true;
      }
    }
    return true;
  }

  if (provider == ArcMaxProviderType::kOllamaLocal ||
      provider == ArcMaxProviderType::kOllamaCloud) {
    bool recognized = false;
    const ArcJsonValue* done_node = val.FindKey("done");
    if (done_node && done_node->is_bool()) {
      recognized = true;
      if (done_node->GetBool()) {
        *out_is_done = true;
      }
    }
    const ArcJsonValue* response_node = val.FindKey("response");
    if (response_node && response_node->is_string()) {
      out_tokens->push_back(response_node->GetString());
      recognized = true;
    } else {
      const ArcJsonValue* msg_node = val.FindKey("message");
      if (msg_node && msg_node->is_object()) {
        const ArcJsonValue* content_node = msg_node->FindKey("content");
        if (content_node && content_node->is_string()) {
          out_tokens->push_back(content_node->GetString());
        }
        recognized = true;
      }
    }
    if (!recognized) {
      recognized = ExtractOpenAIDeltaTokens(val, out_tokens);
    }
    return recognized;
  }

  return false;
}

struct StreamChunkParseResult {
  std::vector<std::string> tokens;
  bool saw_event = false;
  bool is_done = false;
  bool protocol_eof = false;
  bool has_error = false;
  ArcMaxErrorCode error_code = ArcMaxErrorCode::kNone;
  std::string error_message;
};

StreamChunkParseResult ParseStreamChunkInternal(const std::string& raw_chunk,
                                                ArcMaxProviderType provider) {
  StreamChunkParseResult res;
  std::istringstream stream(raw_chunk);
  std::string line;
  while (std::getline(stream, line)) {
    if (!line.empty() && line.back() == '\r') {
      line.pop_back();
    }
    if (line.empty()) {
      continue;
    }

    std::string payload;
    if (line.rfind("data:", 0) == 0) {
      payload = line.substr(5);
      if (!payload.empty() && payload.front() == ' ') {
        payload.erase(0, 1);
      }
      payload = TrimWhitespace(payload);
      if (payload.empty()) {
        continue;
      }
      if (payload == "[DONE]") {
        res.saw_event = true;
        res.is_done = true;
        res.protocol_eof = true;
        continue;
      }
    } else if (provider == ArcMaxProviderType::kOllamaLocal ||
               provider == ArcMaxProviderType::kOllamaCloud) {
      std::string trimmed = TrimWhitespace(line);
      if (!trimmed.empty() && trimmed.front() == '{') {
        payload = std::move(trimmed);
      } else {
        continue;
      }
    } else {
      continue;
    }

    std::string err;
    ArcJsonValue val = ArcJsonValue::Parse(payload, &err);
    if (!err.empty() || !val.is_object()) {
      continue;
    }

    if (ExtractProviderErrorFromJson(val, &res.error_code,
                                     &res.error_message)) {
      res.has_error = true;
      res.saw_event = true;
      return res;
    }

    if (ExtractProviderDeltaFromJson(val, provider, &res.tokens, &res.is_done,
                                     &res.protocol_eof)) {
      res.saw_event = true;
    }
  }
  return res;
}

std::string FormatOllamaPayloadInternal(const std::string& model,
                                        const std::string& system_prompt,
                                        const std::string& prompt,
                                        bool stream,
                                        bool include_options,
                                        int max_tokens,
                                        double temperature) {
  ArcJsonValue root(ArcJsonValue::Type::kObject);
  root.SetObjectKey("model", ArcJsonValue(model));
  root.SetObjectKey("stream", ArcJsonValue(stream));
  if (!system_prompt.empty()) {
    root.SetObjectKey("system", ArcJsonValue(system_prompt));
  }
  root.SetObjectKey("prompt", ArcJsonValue(prompt));
  if (include_options) {
    ArcJsonValue options(ArcJsonValue::Type::kObject);
    options.SetObjectKey("num_predict", ArcJsonValue(max_tokens));
    options.SetObjectKey("temperature", ArcJsonValue(temperature));
    root.SetObjectKey("options", std::move(options));
  }
  return root.Serialize();
}

std::string FormatOllamaChatPayloadInternal(
    const std::string& model,
    const std::string& system_prompt,
    const ArcMaxService::ConversationHistory& history,
    const std::string& user_prompt,
    bool stream,
    bool include_options,
    int max_tokens,
    double temperature) {
  ArcJsonValue root(ArcJsonValue::Type::kObject);
  root.SetObjectKey("model", ArcJsonValue(model));
  root.SetObjectKey("stream", ArcJsonValue(stream));

  ArcJsonValue messages(ArcJsonValue::Type::kArray);
  if (!system_prompt.empty()) {
    ArcJsonValue sys_msg(ArcJsonValue::Type::kObject);
    sys_msg.SetObjectKey("role", ArcJsonValue("system"));
    sys_msg.SetObjectKey("content", ArcJsonValue(system_prompt));
    messages.AddToArray(std::move(sys_msg));
  }
  for (const auto& turn : NormalizeHistory(history)) {
    ArcJsonValue msg(ArcJsonValue::Type::kObject);
    const std::string role = (turn.role == "model") ? "assistant" : turn.role;
    msg.SetObjectKey("role", ArcJsonValue(role));
    msg.SetObjectKey("content", ArcJsonValue(turn.content));
    messages.AddToArray(std::move(msg));
  }
  ArcJsonValue user_msg(ArcJsonValue::Type::kObject);
  user_msg.SetObjectKey("role", ArcJsonValue("user"));
  user_msg.SetObjectKey("content", ArcJsonValue(user_prompt));
  messages.AddToArray(std::move(user_msg));

  root.SetObjectKey("messages", std::move(messages));
  if (include_options) {
    ArcJsonValue options(ArcJsonValue::Type::kObject);
    options.SetObjectKey("num_predict", ArcJsonValue(max_tokens));
    options.SetObjectKey("temperature", ArcJsonValue(temperature));
    root.SetObjectKey("options", std::move(options));
  }
  return root.Serialize();
}

}  // namespace

// Static factory presets across all supported open gateways
ArcMaxConfig ArcMaxConfig::CreateDefaultOffline() {
  ArcMaxConfig c;
  c.provider_type = ArcMaxProviderType::kOfflineStub;
  c.use_offline_stub = true;
  return c;
}

ArcMaxConfig ArcMaxConfig::CreateOpenAI(std::string key,
                                        std::string model,
                                        std::string url) {
  ArcMaxConfig c;
  c.provider_type = ArcMaxProviderType::kOpenAI;
  c.endpoint_url = NormalizeOpenAICompatibleUrl(url);
  c.api_key = std::move(key);
  c.model_name = std::move(model);
  c.use_offline_stub = false;
  return c;
}

ArcMaxConfig ArcMaxConfig::CreateAnthropic(std::string key,
                                           std::string model,
                                           std::string url) {
  ArcMaxConfig c;
  c.provider_type = ArcMaxProviderType::kAnthropic;
  c.endpoint_url = NormalizeAnthropicUrl(url);
  c.api_key = std::move(key);
  c.model_name = std::move(model);
  c.use_offline_stub = false;
  return c;
}

ArcMaxConfig ArcMaxConfig::CreateOllamaLocal(std::string model,
                                             std::string url) {
  ArcMaxConfig c;
  c.provider_type = ArcMaxProviderType::kOllamaLocal;
  c.endpoint_url = NormalizeOllamaUrl(url);
  c.model_name = std::move(model);
  c.use_offline_stub = false;
  return c;
}

ArcMaxConfig ArcMaxConfig::CreateOllamaCloud(std::string key,
                                             std::string model,
                                             std::string url) {
  ArcMaxConfig c;
  c.provider_type = ArcMaxProviderType::kOllamaCloud;
  c.endpoint_url = NormalizeOllamaUrl(url);
  c.api_key = std::move(key);
  c.model_name = std::move(model);
  c.use_offline_stub = false;
  return c;
}

ArcMaxConfig ArcMaxConfig::CreateOpenRouter(std::string key,
                                            std::string model,
                                            std::string url) {
  ArcMaxConfig c;
  c.provider_type = ArcMaxProviderType::kOpenRouter;
  c.endpoint_url = NormalizeOpenAICompatibleUrl(url);
  c.api_key = std::move(key);
  c.model_name = std::move(model);
  c.use_offline_stub = false;
  return c;
}

ArcMaxConfig ArcMaxConfig::CreateLiteLLM(std::string key,
                                         std::string model,
                                         std::string url) {
  ArcMaxConfig c;
  c.provider_type = ArcMaxProviderType::kLiteLLM;
  c.endpoint_url = NormalizeOpenAICompatibleUrl(url);
  c.api_key = std::move(key);
  c.model_name = std::move(model);
  c.use_offline_stub = false;
  return c;
}

ArcMaxConfig ArcMaxConfig::CreateGemini(std::string key,
                                        std::string model,
                                        std::string url) {
  ArcMaxConfig c;
  c.provider_type = ArcMaxProviderType::kGemini;
  c.endpoint_url = StripTrailingSlash(TrimWhitespace(url));
  c.api_key = std::move(key);
  c.model_name = std::move(model);
  c.use_offline_stub = false;
  return c;
}

ArcMaxConfig ArcMaxConfig::CreateNineRouter(std::string key,
                                            std::string model,
                                            std::string url) {
  ArcMaxConfig c;
  c.provider_type = ArcMaxProviderType::kNineRouter;
  c.endpoint_url = NormalizeOpenAICompatibleUrl(url);
  c.api_key = std::move(key);
  c.model_name = std::move(model);
  c.use_offline_stub = false;
  return c;
}

// Strict 0-allocation idle constructors: neither offline_stub_ nor buffers are
// allocated until an explicit request requires them.
ArcMaxService::ArcMaxService()
    : ArcMaxService(ArcMaxConfig::CreateDefaultOffline()) {}

ArcMaxService::ArcMaxService(const ArcMaxConfig& config) : config_(config) {}

ArcMaxService::ArcMaxService(
    const ArcMaxConfig& config,
    std::unique_ptr<ArcMaxHttpTransport> http_transport)
    : config_(config), http_transport_(std::move(http_transport)) {}

ArcMaxService::~ArcMaxService() {
  CancelAllRequests();
}

void ArcMaxService::Shutdown() {
  CancelAllRequests();
}

void ArcMaxService::SetConfig(const ArcMaxConfig& config) {
  config_ = config;
}

void ArcMaxService::SetHttpTransport(
    std::unique_ptr<ArcMaxHttpTransport> http_transport) {
  if (!active_requests_.empty()) {
    CancelAllRequests();
  }
  http_transport_ = std::move(http_transport);
}

void ArcMaxService::SetOfflineStubForTesting(
    std::unique_ptr<ArcMaxOfflineStub> stub) {
  offline_stub_ = std::move(stub);
  offline_stub_overridden_for_testing_ = true;
}

bool ArcMaxService::ShouldUseOfflineStub() const {
  return config_.use_offline_stub ||
         config_.provider_type == ArcMaxProviderType::kOfflineStub;
}

ArcMaxRequestId ArcMaxService::AllocateRequestId() {
  return next_request_id_++;
}

ArcMaxRequestId ArcMaxService::RequestPreview(
    const ArcMaxPreviewRequest& request,
    ArcMaxStreamCallback stream_cb,
    ArcMaxCompleteCallback complete_cb) {
  const ArcMaxRequestId req_id = AllocateRequestId();
  auto active_req = std::make_unique<ActiveRequest>();
  active_req->id = req_id;
  active_req->feature = ArcMaxFeatureType::kFiveSecondPreview;
  active_req->provider = config_.provider_type;
  active_req->stream_callback = stream_cb;
  active_req->complete_callback = std::move(complete_cb);
  active_req->start_time = base::TimeTicks::Now();

  active_requests_[req_id] = std::move(active_req);

  if (ShouldUseOfflineStub()) {
    ArcMaxPreviewRequest copy = request;
    copy.request_id = req_id;

    auto wrapped_stream = base::BindRepeating(
        [](base::WeakPtr<ArcMaxService> self, ArcMaxRequestId id,
           const std::string& chunk) {
          if (!self || chunk.empty()) {
            return;
          }
          auto it = self->active_requests_.find(id);
          if (it != self->active_requests_.end() &&
              it->second->stream_callback) {
            ArcMaxStreamCallback cb = it->second->stream_callback;
            cb.Run(chunk);
          }
        },
        weak_ptr_factory_.GetWeakPtr(), req_id);

    auto wrapped_complete = base::BindOnce(
        [](base::WeakPtr<ArcMaxService> self, ArcMaxRequestId id,
           const ArcMaxResponse& resp) {
          if (!self) {
            return;
          }
          self->FinishRequest(id, resp);
        },
        weak_ptr_factory_.GetWeakPtr(), req_id);

    if (offline_stub_overridden_for_testing_) {
      if (offline_stub_) {
        offline_stub_->ExecutePreview(copy, wrapped_stream,
                                      std::move(wrapped_complete));
      }
    } else {
      ArcMaxOfflineStub transient_stub;
      transient_stub.ExecutePreview(copy, wrapped_stream,
                                    std::move(wrapped_complete));
    }
    return req_id;
  }

  const std::string system_prompt =
      "You are Arc Max 5-Second Preview. Summarize the target web page in "
      "3 concise bullet points under 150 words total.";
  std::ostringstream user_prompt;
  user_prompt << "URL: " << request.url.spec() << "\n"
              << "Title: " << request.page_title << "\n"
              << "Snippet: " << request.page_snippet;

  DispatchLiveRequest(req_id, system_prompt, {}, user_prompt.str(),
                      /*stream=*/true);
  return req_id;
}

ArcMaxRequestId ArcMaxService::RequestTidyTitle(
    const ArcMaxTidyTitleRequest& request,
    ArcMaxCompleteCallback complete_cb) {
  const ArcMaxRequestId req_id = AllocateRequestId();
  auto active_req = std::make_unique<ActiveRequest>();
  active_req->id = req_id;
  active_req->feature = ArcMaxFeatureType::kTidyTabTitles;
  active_req->provider = config_.provider_type;
  active_req->complete_callback = std::move(complete_cb);
  active_req->start_time = base::TimeTicks::Now();

  active_requests_[req_id] = std::move(active_req);

  if (ShouldUseOfflineStub()) {
    ArcMaxTidyTitleRequest copy = request;
    copy.request_id = req_id;

    auto wrapped_complete = base::BindOnce(
        [](base::WeakPtr<ArcMaxService> self, ArcMaxRequestId id,
           const ArcMaxResponse& resp) {
          if (!self) {
            return;
          }
          self->FinishRequest(id, resp);
        },
        weak_ptr_factory_.GetWeakPtr(), req_id);

    if (offline_stub_overridden_for_testing_) {
      if (offline_stub_) {
        offline_stub_->ExecuteTidyTitle(copy, std::move(wrapped_complete));
      }
    } else {
      ArcMaxOfflineStub transient_stub;
      transient_stub.ExecuteTidyTitle(copy, std::move(wrapped_complete));
    }
    return req_id;
  }

  const std::string system_prompt =
      "You are Arc Max Tidy Tab Titles. Rewrite the raw browser tab title into "
      "a clean, concise title under 30 characters without notification badges "
      "or site boilerplate. Output only the cleaned title.";
  std::ostringstream user_prompt;
  user_prompt << "URL: " << request.url.spec() << "\n"
              << "Raw Title: " << request.raw_title;

  DispatchLiveRequest(req_id, system_prompt, {}, user_prompt.str(),
                      /*stream=*/false);
  return req_id;
}

ArcMaxRequestId ArcMaxService::RequestAskOnPage(
    const ArcMaxAskRequest& request,
    ArcMaxStreamCallback stream_cb,
    ArcMaxCompleteCallback complete_cb) {
  const ArcMaxRequestId req_id = AllocateRequestId();
  auto active_req = std::make_unique<ActiveRequest>();
  active_req->id = req_id;
  active_req->feature = ArcMaxFeatureType::kAskOnPage;
  active_req->provider = config_.provider_type;
  active_req->stream_callback = stream_cb;
  active_req->complete_callback = std::move(complete_cb);
  active_req->start_time = base::TimeTicks::Now();

  active_requests_[req_id] = std::move(active_req);

  if (ShouldUseOfflineStub()) {
    ArcMaxAskRequest copy = request;
    copy.request_id = req_id;

    auto wrapped_stream = base::BindRepeating(
        [](base::WeakPtr<ArcMaxService> self, ArcMaxRequestId id,
           const std::string& chunk) {
          if (!self || chunk.empty()) {
            return;
          }
          auto it = self->active_requests_.find(id);
          if (it != self->active_requests_.end() &&
              it->second->stream_callback) {
            ArcMaxStreamCallback cb = it->second->stream_callback;
            cb.Run(chunk);
          }
        },
        weak_ptr_factory_.GetWeakPtr(), req_id);

    auto wrapped_complete = base::BindOnce(
        [](base::WeakPtr<ArcMaxService> self, ArcMaxRequestId id,
           const ArcMaxResponse& resp) {
          if (!self) {
            return;
          }
          self->FinishRequest(id, resp);
        },
        weak_ptr_factory_.GetWeakPtr(), req_id);

    if (offline_stub_overridden_for_testing_) {
      if (offline_stub_) {
        offline_stub_->ExecuteAskOnPage(copy, wrapped_stream,
                                        std::move(wrapped_complete));
      }
    } else {
      ArcMaxOfflineStub transient_stub;
      transient_stub.ExecuteAskOnPage(copy, wrapped_stream,
                                      std::move(wrapped_complete));
    }
    return req_id;
  }

  const std::string system_prompt =
      "You are Arc Max Ask on Page. Answer the user's question accurately and "
      "concisely using the provided web page content.";
  std::ostringstream user_prompt;
  user_prompt << "Page Title: " << request.page_title << "\n"
              << "URL: " << request.url.spec() << "\n";
  if (!request.headings.empty()) {
    user_prompt << "Headings: " << request.headings << "\n";
  }
  if (!request.selected_text.empty()) {
    user_prompt << "Selected Text: " << request.selected_text << "\n";
  }
  if (!request.page_text_content.empty()) {
    user_prompt << "Page Content:\n" << request.page_text_content << "\n\n";
  }
  user_prompt << "Question: " << request.user_query;

  DispatchLiveRequest(req_id, system_prompt, request.conversation_history,
                      user_prompt.str(), /*stream=*/true);
  return req_id;
}

void ArcMaxService::DispatchLiveRequest(ArcMaxRequestId req_id,
                                        const std::string& system_prompt,
                                        const ConversationHistory& history,
                                        const std::string& user_prompt,
                                        bool stream) {
  if (!http_transport_) {
    ArcMaxResponse err;
    err.request_id = req_id;
    err.status = ArcMaxRequestStatus::kError;
    err.error_code = ArcMaxErrorCode::kNetworkError;
    err.error_message = "No HTTP transport configured for live LLM provider";
    FinishRequest(req_id, err);
    return;
  }

  ArcMaxHttpRequest http_req = BuildProviderHttpRequest(
      config_, req_id, system_prompt, history, user_prompt, stream);
  if (http_req.url.empty()) {
    ArcMaxResponse err;
    err.request_id = req_id;
    err.status = ArcMaxRequestStatus::kError;
    err.error_code = ArcMaxErrorCode::kNetworkError;
    err.error_message = "Provider endpoint URL is empty";
    FinishRequest(req_id, err);
    return;
  }

  auto it = active_requests_.find(req_id);
  if (it == active_requests_.end()) {
    return;
  }
  it->second->used_http_transport = true;

  http_transport_->ExecuteRequest(
      http_req,
      base::BindRepeating(&ArcMaxService::OnHttpChunk,
                          weak_ptr_factory_.GetWeakPtr(), req_id),
      base::BindOnce(&ArcMaxService::OnHttpComplete,
                     weak_ptr_factory_.GetWeakPtr(), req_id));
}

void ArcMaxService::OnHttpChunk(ArcMaxRequestId req_id,
                                const std::string& raw_chunk) {
  auto it = active_requests_.find(req_id);
  if (it == active_requests_.end() || raw_chunk.empty() ||
      it->second->protocol_eof) {
    return;
  }

  constexpr size_t kMaxRawFallbackBytes = 2 * 1024 * 1024;
  if (!it->second->saw_stream_event &&
      it->second->raw_response_buffer.size() < kMaxRawFallbackBytes) {
    const size_t remaining_cap =
        kMaxRawFallbackBytes - it->second->raw_response_buffer.size();
    it->second->raw_response_buffer.append(
        raw_chunk, 0, std::min(raw_chunk.size(), remaining_cap));
  }

  it->second->sse_line_buffer += raw_chunk;
  const size_t last_newline = it->second->sse_line_buffer.rfind('\n');
  if (last_newline == std::string::npos) {
    return;
  }

  const std::string complete_lines =
      it->second->sse_line_buffer.substr(0, last_newline + 1);
  it->second->sse_line_buffer.erase(0, last_newline + 1);

  StreamChunkParseResult parsed =
      ParseStreamChunkInternal(complete_lines, it->second->provider);

  if (parsed.has_error) {
    const bool cancel_transport =
        it->second->used_http_transport && http_transport_ != nullptr;
    ArcMaxResponse err;
    err.request_id = req_id;
    err.status = ArcMaxRequestStatus::kError;
    err.error_code = parsed.error_code;
    err.error_message = parsed.error_message;
    err.latency = base::TimeTicks::Now() - it->second->start_time;
    if (cancel_transport) {
      http_transport_->CancelRequest(req_id);
    }
    FinishRequest(req_id, err);
    return;
  }

  if (parsed.saw_event) {
    it->second->saw_stream_event = true;
    it->second->raw_response_buffer.clear();
    it->second->raw_response_buffer.shrink_to_fit();
  }
  if (parsed.protocol_eof) {
    it->second->protocol_eof = true;
  }

  base::WeakPtr<ArcMaxService> weak_self = weak_ptr_factory_.GetWeakPtr();
  for (const auto& token : parsed.tokens) {
    if (token.empty()) {
      continue;
    }
    if (!weak_self) {
      return;
    }
    auto cur_it = active_requests_.find(req_id);
    if (cur_it == active_requests_.end()) {
      return;
    }
    cur_it->second->accumulated_text += token;
    ArcMaxStreamCallback cb = cur_it->second->stream_callback;
    if (cb) {
      cb.Run(token);
    }
  }
}

void ArcMaxService::OnHttpComplete(ArcMaxRequestId req_id,
                                   int http_status_code,
                                   const std::string& response_body,
                                   const std::string& network_error) {
  auto it = active_requests_.find(req_id);
  if (it == active_requests_.end()) {
    return;
  }

  if (!network_error.empty() || http_status_code <= 0) {
    ArcMaxResponse err;
    err.request_id = req_id;
    err.status = ArcMaxRequestStatus::kError;
    err.error_code = ArcMaxErrorCode::kNetworkError;
    err.error_message =
        network_error.empty() ? "Network request failed" : network_error;
    err.latency = base::TimeTicks::Now() - it->second->start_time;
    FinishRequest(req_id, err);
    return;
  }

  if (http_status_code < 200 || http_status_code >= 300) {
    const std::string& effective_err_body =
        response_body.empty() ? it->second->raw_response_buffer : response_body;
    ArcMaxResponse err;
    err.request_id = req_id;
    err.status = ArcMaxRequestStatus::kError;
    err.error_code =
        MapHttpStatusToErrorCode(http_status_code, effective_err_body);
    err.error_message = "HTTP status " + std::to_string(http_status_code);
    err.latency = base::TimeTicks::Now() - it->second->start_time;
    FinishRequest(req_id, err);
    return;
  }

  base::WeakPtr<ArcMaxService> weak_self = weak_ptr_factory_.GetWeakPtr();

  // Flush any trailing un-terminated line remaining in sse_line_buffer
  if (!it->second->sse_line_buffer.empty() && !it->second->protocol_eof) {
    const std::string remaining = std::move(it->second->sse_line_buffer);
    it->second->sse_line_buffer.clear();

    StreamChunkParseResult tail =
        ParseStreamChunkInternal(remaining + "\n", it->second->provider);
    if (tail.has_error) {
      ArcMaxResponse err;
      err.request_id = req_id;
      err.status = ArcMaxRequestStatus::kError;
      err.error_code = tail.error_code;
      err.error_message = tail.error_message;
      err.latency = base::TimeTicks::Now() - it->second->start_time;
      FinishRequest(req_id, err);
      return;
    }

    if (tail.saw_event) {
      it->second->saw_stream_event = true;
      it->second->raw_response_buffer.clear();
    }
    if (tail.protocol_eof) {
      it->second->protocol_eof = true;
    }

    if (!tail.tokens.empty()) {
      for (const auto& token : tail.tokens) {
        if (token.empty()) {
          continue;
        }
        if (!weak_self) {
          return;
        }
        auto cur_it = active_requests_.find(req_id);
        if (cur_it == active_requests_.end()) {
          return;
        }
        cur_it->second->accumulated_text += token;
        ArcMaxStreamCallback cb = cur_it->second->stream_callback;
        if (cb) {
          cb.Run(token);
        }
      }
    }
  }

  it = active_requests_.find(req_id);
  if (it == active_requests_.end()) {
    return;
  }

  // Fallback for non-SSE responses delivered either via chunk_cb
  // (raw_response_buffer, including pretty-printed multi-line JSON / Gemini
  // JSON array streams) or via response_body on completion.
  std::string fallback_body;
  if (!it->second->saw_stream_event && it->second->accumulated_text.empty()) {
    if (!response_body.empty()) {
      fallback_body = response_body;
    } else if (!it->second->raw_response_buffer.empty()) {
      fallback_body = std::move(it->second->raw_response_buffer);
    }
  }
  it->second->raw_response_buffer.clear();

  if (!fallback_body.empty() && it->second->accumulated_text.empty()) {
    StreamChunkParseResult body_sse;
    if (fallback_body.find("data:") != std::string::npos) {
      body_sse =
          ParseStreamChunkInternal(fallback_body + "\n", it->second->provider);
      if (body_sse.has_error) {
        ArcMaxResponse err;
        err.request_id = req_id;
        err.status = ArcMaxRequestStatus::kError;
        err.error_code = body_sse.error_code;
        err.error_message = body_sse.error_message;
        err.latency = base::TimeTicks::Now() - it->second->start_time;
        FinishRequest(req_id, err);
        return;
      }
    }

    if (body_sse.saw_event) {
      it->second->saw_stream_event = true;
      for (const auto& token : body_sse.tokens) {
        if (token.empty()) {
          continue;
        }
        if (!weak_self) {
          return;
        }
        auto cur_it = active_requests_.find(req_id);
        if (cur_it == active_requests_.end()) {
          return;
        }
        cur_it->second->accumulated_text += token;
        ArcMaxStreamCallback cb = cur_it->second->stream_callback;
        if (cb) {
          cb.Run(token);
        }
      }
    } else {
      // Check if HTTP 200 JSON body encodes a provider error object first
      std::string json_err;
      ArcJsonValue parsed_root = ArcJsonValue::Parse(fallback_body, &json_err);
      ArcMaxErrorCode embedded_err_code = ArcMaxErrorCode::kInvalidResponse;
      std::string embedded_err_msg;
      if (json_err.empty() &&
          ExtractProviderErrorFromJson(parsed_root, &embedded_err_code,
                                       &embedded_err_msg)) {
        ArcMaxResponse err;
        err.request_id = req_id;
        err.status = ArcMaxRequestStatus::kError;
        err.error_code = embedded_err_code;
        err.error_message = embedded_err_msg;
        err.latency = base::TimeTicks::Now() - it->second->start_time;
        FinishRequest(req_id, err);
        return;
      }

      std::string parsed_text;
      if (!ParseJsonResponseBody(fallback_body, it->second->provider,
                                 &parsed_text)) {
        ArcMaxResponse err;
        err.request_id = req_id;
        err.status = ArcMaxRequestStatus::kError;
        err.error_code = ArcMaxErrorCode::kInvalidResponse;
        err.error_message = "Malformed or unsupported JSON response from LLM";
        err.latency = base::TimeTicks::Now() - it->second->start_time;
        FinishRequest(req_id, err);
        return;
      }
      it->second->accumulated_text = parsed_text;
      it->second->saw_stream_event = true;
      if (!parsed_text.empty() && it->second->stream_callback) {
        ArcMaxStreamCallback cb = it->second->stream_callback;
        cb.Run(parsed_text);
        if (!weak_self) {
          return;
        }
      }
    }
  }

  it = active_requests_.find(req_id);
  if (it == active_requests_.end()) {
    return;
  }

  if (it->second->accumulated_text.empty() && !it->second->saw_stream_event) {
    ArcMaxResponse err;
    err.request_id = req_id;
    err.status = ArcMaxRequestStatus::kError;
    err.error_code = ArcMaxErrorCode::kInvalidResponse;
    err.error_message = "Empty or unparseable provider response";
    err.latency = base::TimeTicks::Now() - it->second->start_time;
    FinishRequest(req_id, err);
    return;
  }

  ArcMaxResponse resp;
  resp.request_id = req_id;
  resp.status = ArcMaxRequestStatus::kCompleted;
  resp.error_code = ArcMaxErrorCode::kNone;
  resp.latency = base::TimeTicks::Now() - it->second->start_time;

  if (it->second->feature == ArcMaxFeatureType::kTidyTabTitles) {
    resp.text_content = CleanTidyTitleOutput(it->second->accumulated_text);
  } else if (it->second->feature == ArcMaxFeatureType::kFiveSecondPreview) {
    resp.text_content = it->second->accumulated_text;
    resp.bullet_points = ExtractBulletPoints(resp.text_content);
  } else {
    resp.text_content = it->second->accumulated_text;
  }

  FinishRequest(req_id, resp);
}

void ArcMaxService::CancelRequest(ArcMaxRequestId request_id) {
  auto it = active_requests_.find(request_id);
  if (it == active_requests_.end()) {
    return;
  }

  std::unique_ptr<ActiveRequest> cancelled_req = std::move(it->second);
  active_requests_.erase(it);

  if (cancelled_req->used_http_transport && http_transport_) {
    http_transport_->CancelRequest(request_id);
  }

  if (cancelled_req->complete_callback) {
    ArcMaxResponse resp;
    resp.request_id = request_id;
    resp.status = ArcMaxRequestStatus::kCancelled;
    resp.error_code = ArcMaxErrorCode::kCancelledByUser;
    resp.error_message = "Request cancelled by user";
    std::move(cancelled_req->complete_callback).Run(resp);
  }
}

void ArcMaxService::CancelAllRequests() {
  std::vector<ArcMaxRequestId> ids;
  ids.reserve(active_requests_.size());
  for (const auto& pair : active_requests_) {
    ids.push_back(pair.first);
  }
  for (ArcMaxRequestId id : ids) {
    CancelRequest(id);
  }
}

void ArcMaxService::FinishRequest(ArcMaxRequestId req_id,
                                  const ArcMaxResponse& response) {
  auto it = active_requests_.find(req_id);
  if (it == active_requests_.end()) {
    return;
  }

  ArcMaxCompleteCallback cb = std::move(it->second->complete_callback);
  active_requests_.erase(it);

  if (cb) {
    std::move(cb).Run(response);
  }
}

// Payload generation via ArcJsonValue
std::string ArcMaxService::FormatOpenAIPayload(const std::string& model,
                                               const std::string& system_prompt,
                                               const std::string& user_prompt,
                                               bool stream,
                                               int max_tokens,
                                               double temperature) {
  return FormatOpenAIChatPayload(model, system_prompt, {}, user_prompt, stream,
                                 max_tokens, temperature);
}

std::string ArcMaxService::FormatOpenAIChatPayload(
    const std::string& model,
    const std::string& system_prompt,
    const ConversationHistory& history,
    const std::string& user_prompt,
    bool stream,
    int max_tokens,
    double temperature) {
  ArcJsonValue root(ArcJsonValue::Type::kObject);
  root.SetObjectKey("model", ArcJsonValue(model));
  root.SetObjectKey("stream", ArcJsonValue(stream));
  root.SetObjectKey("max_tokens", ArcJsonValue(max_tokens));
  root.SetObjectKey("temperature", ArcJsonValue(temperature));

  ArcJsonValue messages(ArcJsonValue::Type::kArray);

  if (!system_prompt.empty()) {
    ArcJsonValue sys_msg(ArcJsonValue::Type::kObject);
    sys_msg.SetObjectKey("role", ArcJsonValue("system"));
    sys_msg.SetObjectKey("content", ArcJsonValue(system_prompt));
    messages.AddToArray(std::move(sys_msg));
  }

  for (const auto& turn : NormalizeHistory(history)) {
    ArcJsonValue msg(ArcJsonValue::Type::kObject);
    const std::string role = (turn.role == "model") ? "assistant" : turn.role;
    msg.SetObjectKey("role", ArcJsonValue(role));
    msg.SetObjectKey("content", ArcJsonValue(turn.content));
    messages.AddToArray(std::move(msg));
  }

  ArcJsonValue user_msg(ArcJsonValue::Type::kObject);
  user_msg.SetObjectKey("role", ArcJsonValue("user"));
  user_msg.SetObjectKey("content", ArcJsonValue(user_prompt));
  messages.AddToArray(std::move(user_msg));

  root.SetObjectKey("messages", std::move(messages));
  return root.Serialize();
}

std::string ArcMaxService::FormatAnthropicPayload(
    const std::string& model,
    const std::string& system_prompt,
    const std::string& user_prompt,
    bool stream,
    int max_tokens,
    double temperature) {
  return FormatAnthropicMessagesPayload(model, system_prompt, {}, user_prompt,
                                        stream, max_tokens, temperature);
}

std::string ArcMaxService::FormatAnthropicMessagesPayload(
    const std::string& model,
    const std::string& system_prompt,
    const ConversationHistory& history,
    const std::string& user_prompt,
    bool stream,
    int max_tokens,
    double temperature) {
  ArcJsonValue root(ArcJsonValue::Type::kObject);
  root.SetObjectKey("model", ArcJsonValue(model));
  root.SetObjectKey("stream", ArcJsonValue(stream));
  root.SetObjectKey("max_tokens", ArcJsonValue(max_tokens));
  root.SetObjectKey("temperature", ArcJsonValue(temperature));

  std::string combined_system = system_prompt;
  std::vector<NormalizedTurn> coalesced_turns;

  auto append_turn = [&coalesced_turns](const std::string& role,
                                        const std::string& content) {
    if (!coalesced_turns.empty() && coalesced_turns.back().role == role) {
      if (!content.empty()) {
        if (!coalesced_turns.back().content.empty()) {
          coalesced_turns.back().content += "\n\n";
        }
        coalesced_turns.back().content += content;
      }
      return;
    }
    coalesced_turns.push_back({role, content});
  };

  for (const auto& turn : NormalizeHistory(history)) {
    if (turn.role == "system") {
      if (!combined_system.empty()) {
        combined_system += "\n\n";
      }
      combined_system += turn.content;
      continue;
    }
    const std::string role =
        (turn.role == "assistant" || turn.role == "model") ? "assistant"
                                                           : "user";
    if (coalesced_turns.empty() && role == "assistant") {
      coalesced_turns.push_back({"user", "(Prior context)"});
    }
    append_turn(role, turn.content);
  }

  append_turn("user", user_prompt);

  if (!combined_system.empty()) {
    root.SetObjectKey("system", ArcJsonValue(combined_system));
  }

  ArcJsonValue messages(ArcJsonValue::Type::kArray);
  for (const auto& turn : coalesced_turns) {
    ArcJsonValue msg(ArcJsonValue::Type::kObject);
    msg.SetObjectKey("role", ArcJsonValue(turn.role));
    msg.SetObjectKey("content", ArcJsonValue(turn.content));
    messages.AddToArray(std::move(msg));
  }

  root.SetObjectKey("messages", std::move(messages));
  return root.Serialize();
}

std::string ArcMaxService::FormatGeminiPayload(
    const std::string& system_prompt,
    const ConversationHistory& history,
    const std::string& user_prompt,
    int max_tokens,
    double temperature) {
  ArcJsonValue root(ArcJsonValue::Type::kObject);

  std::string combined_system = system_prompt;
  std::vector<NormalizedTurn> coalesced_turns;
  auto append_turn = [&coalesced_turns](const std::string& role,
                                        const std::string& content) {
    if (!coalesced_turns.empty() && coalesced_turns.back().role == role) {
      if (!content.empty()) {
        if (!coalesced_turns.back().content.empty()) {
          coalesced_turns.back().content += "\n\n";
        }
        coalesced_turns.back().content += content;
      }
      return;
    }
    coalesced_turns.push_back({role, content});
  };

  for (const auto& turn : NormalizeHistory(history)) {
    if (turn.role == "system") {
      if (!combined_system.empty()) {
        combined_system += "\n\n";
      }
      combined_system += turn.content;
      continue;
    }
    const std::string gemini_role =
        (turn.role == "assistant" || turn.role == "model") ? "model" : "user";
    if (coalesced_turns.empty() && gemini_role == "model") {
      coalesced_turns.push_back({"user", "(Prior context)"});
    }
    append_turn(gemini_role, turn.content);
  }
  append_turn("user", user_prompt);

  if (!combined_system.empty()) {
    ArcJsonValue sys_inst(ArcJsonValue::Type::kObject);
    ArcJsonValue sys_parts(ArcJsonValue::Type::kArray);
    ArcJsonValue sys_part(ArcJsonValue::Type::kObject);
    sys_part.SetObjectKey("text", ArcJsonValue(combined_system));
    sys_parts.AddToArray(std::move(sys_part));
    sys_inst.SetObjectKey("parts", std::move(sys_parts));
    root.SetObjectKey("systemInstruction", std::move(sys_inst));
  }

  ArcJsonValue contents(ArcJsonValue::Type::kArray);
  for (const auto& turn : coalesced_turns) {
    ArcJsonValue item(ArcJsonValue::Type::kObject);
    item.SetObjectKey("role", ArcJsonValue(turn.role));
    ArcJsonValue parts(ArcJsonValue::Type::kArray);
    ArcJsonValue part(ArcJsonValue::Type::kObject);
    part.SetObjectKey("text", ArcJsonValue(turn.content));
    parts.AddToArray(std::move(part));
    item.SetObjectKey("parts", std::move(parts));
    contents.AddToArray(std::move(item));
  }

  root.SetObjectKey("contents", std::move(contents));

  ArcJsonValue gen_cfg(ArcJsonValue::Type::kObject);
  gen_cfg.SetObjectKey("maxOutputTokens", ArcJsonValue(max_tokens));
  gen_cfg.SetObjectKey("temperature", ArcJsonValue(temperature));
  root.SetObjectKey("generationConfig", std::move(gen_cfg));

  return root.Serialize();
}

std::string ArcMaxService::FormatOllamaPayload(const std::string& model,
                                               const std::string& system_prompt,
                                               const std::string& prompt,
                                               bool stream) {
  return FormatOllamaPayloadInternal(model, system_prompt, prompt, stream,
                                     /*include_options=*/false, 0, 0.0);
}

std::string ArcMaxService::FormatOllamaChatPayload(
    const std::string& model,
    const std::string& system_prompt,
    const ConversationHistory& history,
    const std::string& user_prompt,
    bool stream) {
  return FormatOllamaChatPayloadInternal(model, system_prompt, history,
                                         user_prompt, stream,
                                         /*include_options=*/false, 0, 0.0);
}

ArcMaxHttpRequest ArcMaxService::BuildProviderHttpRequest(
    const ArcMaxConfig& config,
    ArcMaxRequestId request_id,
    const std::string& system_prompt,
    const ConversationHistory& history,
    const std::string& user_prompt,
    bool stream) {
  ArcMaxHttpRequest req;
  req.request_id = request_id;
  req.method = "POST";
  req.stream = stream;
  req.headers["Content-Type"] = "application/json";
  if (stream && config.provider_type != ArcMaxProviderType::kOllamaLocal &&
      config.provider_type != ArcMaxProviderType::kOllamaCloud) {
    req.headers["Accept"] = "text/event-stream";
  }

  switch (config.provider_type) {
    case ArcMaxProviderType::kOpenAI:
    case ArcMaxProviderType::kLiteLLM:
    case ArcMaxProviderType::kNineRouter:
    case ArcMaxProviderType::kOpenRouter: {
      req.url = NormalizeOpenAICompatibleUrl(config.endpoint_url);
      if (!config.api_key.empty()) {
        req.headers["Authorization"] = "Bearer " + config.api_key;
      }
      if (config.provider_type == ArcMaxProviderType::kOpenRouter) {
        req.headers["HTTP-Referer"] = "https://re-arc.local";
        req.headers["X-Title"] = "Re-Arc Browser";
      }
      req.body = FormatOpenAIChatPayload(
          config.model_name, system_prompt, history, user_prompt, stream,
          config.max_tokens, config.temperature);
      break;
    }

    case ArcMaxProviderType::kAnthropic: {
      req.url = NormalizeAnthropicUrl(config.endpoint_url);
      if (!config.api_key.empty()) {
        req.headers["x-api-key"] = config.api_key;
      }
      req.headers["anthropic-version"] = "2023-06-01";
      req.body = FormatAnthropicMessagesPayload(
          config.model_name, system_prompt, history, user_prompt, stream,
          config.max_tokens, config.temperature);
      break;
    }

    case ArcMaxProviderType::kGemini: {
      req.url = ResolveGeminiUrl(config.endpoint_url, config.model_name, stream);
      if (!config.api_key.empty()) {
        req.headers["x-goog-api-key"] = config.api_key;
      }
      req.body = FormatGeminiPayload(system_prompt, history, user_prompt,
                                     config.max_tokens, config.temperature);
      break;
    }

    case ArcMaxProviderType::kOllamaLocal:
    case ArcMaxProviderType::kOllamaCloud: {
      req.url = NormalizeOllamaUrl(config.endpoint_url);
      if (!config.api_key.empty()) {
        req.headers["Authorization"] = "Bearer " + config.api_key;
      }
      if (EndsWithSuffix(req.url, "/chat/completions")) {
        if (stream) {
          req.headers["Accept"] = "text/event-stream";
        }
        req.body = FormatOpenAIChatPayload(
            config.model_name, system_prompt, history, user_prompt, stream,
            config.max_tokens, config.temperature);
      } else if (EndsWithSuffix(req.url, "/api/chat")) {
        req.body = FormatOllamaChatPayloadInternal(
            config.model_name, system_prompt, history, user_prompt, stream,
            /*include_options=*/true, config.max_tokens, config.temperature);
      } else {
        std::string combined_prompt = user_prompt;
        const auto turns = NormalizeHistory(history);
        if (!turns.empty()) {
          std::ostringstream conv;
          for (const auto& turn : turns) {
            conv << (turn.role == "user" ? "User: " : "Assistant: ")
                 << turn.content << "\n";
          }
          conv << "User: " << user_prompt;
          combined_prompt = conv.str();
        }
        req.body = FormatOllamaPayloadInternal(
            config.model_name, system_prompt, combined_prompt, stream,
            /*include_options=*/true, config.max_tokens, config.temperature);
      }
      break;
    }

    case ArcMaxProviderType::kOfflineStub:
      break;
  }

  return req;
}

void ArcMaxService::ParseSSEChunk(const std::string& raw_chunk,
                                  ArcMaxProviderType provider,
                                  std::vector<std::string>* out_tokens,
                                  bool* out_is_done) {
  if (!out_tokens || !out_is_done) {
    return;
  }
  StreamChunkParseResult parsed = ParseStreamChunkInternal(raw_chunk, provider);
  out_tokens->insert(out_tokens->end(), parsed.tokens.begin(),
                     parsed.tokens.end());
  *out_is_done = parsed.is_done;
}

bool ArcMaxService::ParseJsonResponseBody(const std::string& response_body,
                                          ArcMaxProviderType provider,
                                          std::string* out_text) {
  if (!out_text) {
    return false;
  }
  out_text->clear();

  std::string err;
  ArcJsonValue val = ArcJsonValue::Parse(response_body, &err);
  if (!err.empty()) {
    if (provider == ArcMaxProviderType::kOllamaLocal ||
        provider == ArcMaxProviderType::kOllamaCloud) {
      StreamChunkParseResult ndjson =
          ParseStreamChunkInternal(response_body, provider);
      if (ndjson.has_error) {
        return false;
      }
      if (ndjson.saw_event) {
        for (const auto& t : ndjson.tokens) {
          *out_text += t;
        }
        return true;
      }
    }
    return false;
  }

  if (val.is_object()) {
    if (ExtractProviderErrorFromJson(val, nullptr, nullptr)) {
      return false;
    }

    auto extract_openai_choices = [&](std::string* target) -> bool {
      const ArcJsonValue* choices = val.FindKey("choices");
      if (!choices || !choices->is_array() || choices->GetArray().empty()) {
        return false;
      }
      const ArcJsonValue& choice0 = choices->GetArray()[0];
      const ArcJsonValue* message = choice0.FindKey("message");
      if (message && message->is_object()) {
        const ArcJsonValue* content = message->FindKey("content");
        if (content && content->is_string()) {
          *target = content->GetString();
          return true;
        }
      }
      const ArcJsonValue* text_fallback = choice0.FindKey("text");
      if (text_fallback && text_fallback->is_string()) {
        *target = text_fallback->GetString();
        return true;
      }
      return false;
    };

    if (provider == ArcMaxProviderType::kOpenAI ||
        provider == ArcMaxProviderType::kOpenRouter ||
        provider == ArcMaxProviderType::kLiteLLM ||
        provider == ArcMaxProviderType::kNineRouter) {
      return extract_openai_choices(out_text);
    }

    if (provider == ArcMaxProviderType::kAnthropic) {
      const ArcJsonValue* content = val.FindKey("content");
      if (!content || !content->is_array()) {
        return false;
      }
      bool found_text = false;
      for (const auto& block : content->GetArray()) {
        if (!block.is_object()) {
          continue;
        }
        const ArcJsonValue* text = block.FindKey("text");
        if (text && text->is_string()) {
          *out_text += text->GetString();
          found_text = true;
        }
      }
      return found_text;
    }

    if (provider == ArcMaxProviderType::kGemini) {
      const ArcJsonValue* candidates = val.FindKey("candidates");
      if (!candidates || !candidates->is_array() ||
          candidates->GetArray().empty()) {
        return false;
      }
      const ArcJsonValue* content =
          candidates->GetArray()[0].FindKey("content");
      if (!content || !content->is_object()) {
        return false;
      }
      const ArcJsonValue* parts = content->FindKey("parts");
      if (!parts || !parts->is_array()) {
        return false;
      }
      bool found_part = false;
      for (const auto& part : parts->GetArray()) {
        const ArcJsonValue* text = part.FindKey("text");
        if (text && text->is_string()) {
          *out_text += text->GetString();
          found_part = true;
        }
      }
      return found_part;
    }

    if (provider == ArcMaxProviderType::kOllamaLocal ||
        provider == ArcMaxProviderType::kOllamaCloud) {
      const ArcJsonValue* resp_node = val.FindKey("response");
      if (resp_node && resp_node->is_string()) {
        *out_text = resp_node->GetString();
        return true;
      }
      const ArcJsonValue* msg_node = val.FindKey("message");
      if (msg_node && msg_node->is_object()) {
        const ArcJsonValue* content_node = msg_node->FindKey("content");
        if (content_node && content_node->is_string()) {
          *out_text = content_node->GetString();
          return true;
        }
      }
      return extract_openai_choices(out_text);
    }
  } else if (val.is_array() && provider == ArcMaxProviderType::kGemini) {
    bool found_any = false;
    for (const auto& elem : val.GetArray()) {
      if (ExtractProviderErrorFromJson(elem, nullptr, nullptr)) {
        return false;
      }
      std::vector<std::string> tokens;
      bool done = false;
      bool eof = false;
      ExtractProviderDeltaFromJson(elem, provider, &tokens, &done, &eof);
      for (const auto& t : tokens) {
        *out_text += t;
        found_any = true;
      }
    }
    return found_any;
  }

  return false;
}

}  // namespace brave
