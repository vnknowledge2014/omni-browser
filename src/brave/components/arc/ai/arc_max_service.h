// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_AI_ARC_MAX_SERVICE_H_
#define BRAVE_COMPONENTS_ARC_AI_ARC_MAX_SERVICE_H_

#include <map>
#include <memory>
#include <string>
#include <vector>

#include "base/memory/weak_ptr.h"
#include "brave/components/arc/ai/arc_max_http_transport.h"
#include "brave/components/arc/ai/arc_max_offline_stub.h"
#include "brave/components/arc/ai/arc_max_types.h"
#include "brave/components/arc/arc_export.h"
#include "components/keyed_service/core/keyed_service.h"

namespace brave {

class ARC_EXPORT ArcMaxService : public KeyedService {
 public:
  using ConversationHistory =
      std::vector<std::pair<std::string, std::string>>;

  ArcMaxService();
  explicit ArcMaxService(const ArcMaxConfig& config);
  ArcMaxService(const ArcMaxConfig& config,
                std::unique_ptr<ArcMaxHttpTransport> http_transport);
  ~ArcMaxService() override;

  ArcMaxService(const ArcMaxService&) = delete;
  ArcMaxService& operator=(const ArcMaxService&) = delete;

  // KeyedService shutdown
  void Shutdown() override;

  // Configuration & Transport Injection
  const ArcMaxConfig& config() const { return config_; }
  void SetConfig(const ArcMaxConfig& config);
  void SetHttpTransport(std::unique_ptr<ArcMaxHttpTransport> http_transport);
  ArcMaxHttpTransport* http_transport() const { return http_transport_.get(); }
  void SetOfflineStubForTesting(std::unique_ptr<ArcMaxOfflineStub> stub);

  // 1. 5-Second Previews (Cmd+Hover / Timer Hover)
  ArcMaxRequestId RequestPreview(const ArcMaxPreviewRequest& request,
                                ArcMaxStreamCallback stream_cb,
                                ArcMaxCompleteCallback complete_cb);

  // 2. Tidy Tab Titles (Tab title bloat reduction)
  ArcMaxRequestId RequestTidyTitle(const ArcMaxTidyTitleRequest& request,
                                  ArcMaxCompleteCallback complete_cb);

  // 3. Ask on Page (In-page Q&A streaming)
  ArcMaxRequestId RequestAskOnPage(const ArcMaxAskRequest& request,
                                  ArcMaxStreamCallback stream_cb,
                                  ArcMaxCompleteCallback complete_cb);

  // Request Cancellation & Abort
  void CancelRequest(ArcMaxRequestId request_id);
  void CancelAllRequests();

  // 0-MB Idle RAM Invariant Inspection
  size_t GetActiveRequestCount() const { return active_requests_.size(); }
  bool IsIdle() const { return active_requests_.empty(); }
  bool HasAllocatedOfflineStub() const { return offline_stub_ != nullptr; }

  // Payload & HTTP Request builders (Exported for unit testing)
  static std::string FormatOpenAIPayload(const std::string& model,
                                         const std::string& system_prompt,
                                         const std::string& user_prompt,
                                         bool stream,
                                         int max_tokens,
                                         double temperature);

  static std::string FormatOpenAIChatPayload(
      const std::string& model,
      const std::string& system_prompt,
      const ConversationHistory& history,
      const std::string& user_prompt,
      bool stream,
      int max_tokens,
      double temperature);

  static std::string FormatAnthropicPayload(const std::string& model,
                                           const std::string& system_prompt,
                                           const std::string& user_prompt,
                                           bool stream,
                                           int max_tokens,
                                           double temperature);

  static std::string FormatAnthropicMessagesPayload(
      const std::string& model,
      const std::string& system_prompt,
      const ConversationHistory& history,
      const std::string& user_prompt,
      bool stream,
      int max_tokens,
      double temperature);

  static std::string FormatGeminiPayload(const std::string& system_prompt,
                                         const ConversationHistory& history,
                                         const std::string& user_prompt,
                                         int max_tokens,
                                         double temperature);

  static std::string FormatOllamaPayload(const std::string& model,
                                        const std::string& system_prompt,
                                        const std::string& prompt,
                                        bool stream);

  static std::string FormatOllamaChatPayload(
      const std::string& model,
      const std::string& system_prompt,
      const ConversationHistory& history,
      const std::string& user_prompt,
      bool stream);

  static ArcMaxHttpRequest BuildProviderHttpRequest(
      const ArcMaxConfig& config,
      ArcMaxRequestId request_id,
      const std::string& system_prompt,
      const ConversationHistory& history,
      const std::string& user_prompt,
      bool stream);

  static void ParseSSEChunk(const std::string& raw_chunk,
                           ArcMaxProviderType provider,
                           std::vector<std::string>* out_tokens,
                           bool* out_is_done);

  static bool ParseJsonResponseBody(const std::string& response_body,
                                    ArcMaxProviderType provider,
                                    std::string* out_text);

 private:
  struct ActiveRequest {
    ArcMaxRequestId id = 0;
    ArcMaxFeatureType feature = ArcMaxFeatureType::kFiveSecondPreview;
    ArcMaxProviderType provider = ArcMaxProviderType::kOfflineStub;
    ArcMaxStreamCallback stream_callback;
    ArcMaxCompleteCallback complete_callback;
    std::string accumulated_text;
    std::string sse_line_buffer;
    std::string raw_response_buffer;
    std::vector<std::string> bullet_points;
    base::TimeTicks start_time;
    bool used_http_transport = false;
    bool saw_stream_event = false;
    bool protocol_eof = false;
  };

  ArcMaxConfig config_;
  ArcMaxRequestId next_request_id_ = 1;
  std::unique_ptr<ArcMaxOfflineStub> offline_stub_;
  bool offline_stub_overridden_for_testing_ = false;
  std::unique_ptr<ArcMaxHttpTransport> http_transport_;

  // Active requests container. Completely empty when idle (0 MB footprint).
  std::map<ArcMaxRequestId, std::unique_ptr<ActiveRequest>> active_requests_;

  bool ShouldUseOfflineStub() const;
  ArcMaxRequestId AllocateRequestId();
  void DispatchLiveRequest(ArcMaxRequestId req_id,
                           const std::string& system_prompt,
                           const ConversationHistory& history,
                           const std::string& user_prompt,
                           bool stream);
  void OnHttpChunk(ArcMaxRequestId req_id, const std::string& raw_chunk);
  void OnHttpComplete(ArcMaxRequestId req_id,
                      int http_status_code,
                      const std::string& response_body,
                      const std::string& network_error);
  void FinishRequest(ArcMaxRequestId req_id, const ArcMaxResponse& response);

  base::WeakPtrFactory<ArcMaxService> weak_ptr_factory_{this};
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_AI_ARC_MAX_SERVICE_H_
