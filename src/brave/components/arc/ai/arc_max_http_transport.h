// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_AI_ARC_MAX_HTTP_TRANSPORT_H_
#define BRAVE_COMPONENTS_ARC_AI_ARC_MAX_HTTP_TRANSPORT_H_

#include <map>
#include <string>

#include "base/functional/callback.h"
#include "brave/components/arc/ai/arc_max_types.h"
#include "brave/components/arc/arc_export.h"

namespace brave {

struct ARC_EXPORT ArcMaxHttpRequest {
  ArcMaxRequestId request_id = 0;
  std::string method = "POST";
  std::string url;
  std::map<std::string, std::string> headers;
  std::string body;
  bool stream = false;
};

using ArcMaxHttpChunkCallback =
    base::RepeatingCallback<void(const std::string& raw_chunk)>;
using ArcMaxHttpCompleteCallback =
    base::OnceCallback<void(int http_status_code,
                            const std::string& response_body,
                            const std::string& network_error)>;

// Pluggable HTTP/SSE/NDJSON transport interface enabling zero-dependency unit
// verification and Chromium network::SimpleURLLoader integration in browser
// builds while maintaining 0-MB Idle RAM when inactive.
class ARC_EXPORT ArcMaxHttpTransport {
 public:
  virtual ~ArcMaxHttpTransport() = default;

  virtual void ExecuteRequest(const ArcMaxHttpRequest& request,
                              ArcMaxHttpChunkCallback chunk_cb,
                              ArcMaxHttpCompleteCallback complete_cb) = 0;

  virtual void CancelRequest(ArcMaxRequestId request_id) = 0;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_AI_ARC_MAX_HTTP_TRANSPORT_H_
