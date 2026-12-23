// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_AI_ARC_MAX_OFFLINE_STUB_H_
#define BRAVE_COMPONENTS_ARC_AI_ARC_MAX_OFFLINE_STUB_H_

#include <memory>
#include <string>
#include <vector>

#include "brave/components/arc/ai/arc_max_types.h"
#include "brave/components/arc/arc_export.h"

namespace brave {

class ARC_EXPORT ArcMaxOfflineStub {
 public:
  ArcMaxOfflineStub();
  virtual ~ArcMaxOfflineStub();

  ArcMaxOfflineStub(const ArcMaxOfflineStub&) = delete;
  ArcMaxOfflineStub& operator=(const ArcMaxOfflineStub&) = delete;

  // Execution entry points
  void ExecutePreview(const ArcMaxPreviewRequest& request,
                      ArcMaxStreamCallback stream_cb,
                      ArcMaxCompleteCallback complete_cb);

  void ExecuteTidyTitle(const ArcMaxTidyTitleRequest& request,
                        ArcMaxCompleteCallback complete_cb);

  void ExecuteAskOnPage(const ArcMaxAskRequest& request,
                        ArcMaxStreamCallback stream_cb,
                        ArcMaxCompleteCallback complete_cb);

  // Testing & Simulation Control
  void SetSimulateError(ArcMaxErrorCode error_code);
  void SetChunkSize(size_t chunk_size);

  // Deterministic algorithmic titler
  static std::string SanitizeTitleAlgorithmic(const std::string& raw_title,
                                             const GURL& url);

 private:
  ArcMaxErrorCode simulated_error_ = ArcMaxErrorCode::kNone;
  size_t chunk_size_ = 12;

  void StreamResponse(ArcMaxRequestId req_id,
                      const std::string& full_text,
                      const std::vector<std::string>& bullets,
                      ArcMaxStreamCallback stream_cb,
                      ArcMaxCompleteCallback complete_cb);
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_AI_ARC_MAX_OFFLINE_STUB_H_
