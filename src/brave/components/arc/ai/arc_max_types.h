// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_AI_ARC_MAX_TYPES_H_
#define BRAVE_COMPONENTS_ARC_AI_ARC_MAX_TYPES_H_

#include <cstdint>
#include <string>
#include <utility>
#include <vector>

#include "base/functional/callback.h"
#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"
#include "url/gurl.h"

namespace brave {

using ArcMaxRequestId = uint64_t;

enum class ArcMaxProviderType {
  kOfflineStub,
  kOpenRouter,
  kLiteLLM,
  kOllamaLocal,
  kOllamaCloud,
  kOpenAI,
  kAnthropic,
  kGemini,
  kNineRouter
};

enum class ArcMaxFeatureType {
  kFiveSecondPreview,
  kTidyTabs,
  kTidyTabTitles,
  kTidyDownloads,
  kAskOnPage,
  kInstantLinks
};

enum class ArcMaxRequestStatus {
  kPending,
  kStreaming,
  kCompleted,
  kCancelled,
  kError
};

enum class ArcMaxErrorCode {
  kNone,
  kNetworkError,
  kRateLimited,
  kAuthenticationFailed,
  kContextTooLarge,
  kInvalidResponse,
  kCancelledByUser,
  kServiceUnavailable
};

struct ARC_EXPORT ArcMaxConfig {
  ArcMaxProviderType provider_type = ArcMaxProviderType::kOfflineStub;
  std::string endpoint_url;
  std::string model_name;
  std::string api_key;
  double temperature = 0.2;
  int max_tokens = 512;
  bool use_offline_stub = true;

  static ArcMaxConfig CreateDefaultOffline();
  static ArcMaxConfig CreateOpenAI(
      std::string key,
      std::string model = "gpt-4o-mini",
      std::string url = "https://api.openai.com/v1/chat/completions");
  static ArcMaxConfig CreateAnthropic(
      std::string key,
      std::string model = "claude-3-5-haiku-20241022",
      std::string url = "https://api.anthropic.com/v1/messages");
  static ArcMaxConfig CreateOllamaLocal(
      std::string model = "llama3.2:latest",
      std::string url = "http://localhost:11434");
  static ArcMaxConfig CreateOllamaCloud(
      std::string key,
      std::string model = "llama3.3:70b",
      std::string url = "https://ollama.com");
  static ArcMaxConfig CreateOpenRouter(
      std::string key,
      std::string model = "meta-llama/llama-3.2-3b-instruct",
      std::string url = "https://openrouter.ai/api/v1/chat/completions");
  static ArcMaxConfig CreateLiteLLM(
      std::string key = "",
      std::string model = "gpt-4o-mini",
      std::string url = "http://localhost:4000");
  static ArcMaxConfig CreateGemini(
      std::string key,
      std::string model = "gemini-2.5-flash",
      std::string url = "https://generativelanguage.googleapis.com/v1beta");
  static ArcMaxConfig CreateNineRouter(
      std::string key = "",
      std::string model = "claude-3-7-sonnet",
      std::string url = "http://localhost:20128");
};

struct ARC_EXPORT ArcMaxPreviewRequest {
  ArcMaxRequestId request_id = 0;
  GURL url;
  std::string page_title;
  std::string page_snippet;
};

struct ARC_EXPORT ArcMaxTidyTitleRequest {
  ArcMaxRequestId request_id = 0;
  std::string raw_title;
  GURL url;
};

struct ARC_EXPORT ArcMaxAskRequest {
  ArcMaxRequestId request_id = 0;
  std::string page_title;
  GURL url;
  std::string selected_text;
  std::string headings;
  std::string page_text_content;
  std::string user_query;
  std::vector<std::pair<std::string, std::string>> conversation_history;
};

struct ARC_EXPORT ArcMaxResponse {
  ArcMaxRequestId request_id = 0;
  ArcMaxRequestStatus status = ArcMaxRequestStatus::kCompleted;
  ArcMaxErrorCode error_code = ArcMaxErrorCode::kNone;
  std::string error_message;
  std::string text_content;
  std::vector<std::string> bullet_points;
  base::TimeDelta latency;
};

using ArcMaxStreamCallback = base::RepeatingCallback<void(const std::string& token_chunk)>;
using ArcMaxCompleteCallback = base::OnceCallback<void(const ArcMaxResponse& response)>;

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_AI_ARC_MAX_TYPES_H_
