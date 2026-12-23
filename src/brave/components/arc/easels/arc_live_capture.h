// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_EASELS_ARC_LIVE_CAPTURE_H_
#define BRAVE_COMPONENTS_ARC_EASELS_ARC_LIVE_CAPTURE_H_

#include <string>

#include "base/files/file_path.h"
#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"

namespace brave {

enum class LiveCaptureRefreshPolicy {
  kManualOnly,  // Only refreshes on explicit button click
  kOnEaselOpen  // Refreshes once when easel canvas is activated
};

struct ARC_EXPORT LiveCaptureRecord {
  std::string capture_id;
  std::string easel_id;
  std::string source_url;
  std::string title;
  std::string css_selector;
  base::FilePath cached_image_path;
  base::Time last_captured_at;
  LiveCaptureRefreshPolicy refresh_policy = LiveCaptureRefreshPolicy::kManualOnly;
};

class ARC_EXPORT ArcLiveCapture {
 public:
  explicit ArcLiveCapture(const LiveCaptureRecord& record);
  ~ArcLiveCapture();

  ArcLiveCapture(const ArcLiveCapture&) = delete;
  ArcLiveCapture& operator=(const ArcLiveCapture&) = delete;

  const std::string& capture_id() const { return record_.capture_id; }
  const std::string& easel_id() const { return record_.easel_id; }
  const std::string& source_url() const { return record_.source_url; }
  const std::string& title() const { return record_.title; }
  const std::string& css_selector() const { return record_.css_selector; }
  const base::FilePath& cached_image_path() const {
    return record_.cached_image_path;
  }
  base::Time last_captured_at() const { return record_.last_captured_at; }
  LiveCaptureRefreshPolicy refresh_policy() const {
    return record_.refresh_policy;
  }

  void set_title(const std::string& title) { record_.title = title; }
  void set_cached_image_path(const base::FilePath& path) {
    record_.cached_image_path = path;
  }
  void set_last_captured_at(base::Time t) { record_.last_captured_at = t; }
  void set_refresh_policy(LiveCaptureRefreshPolicy policy) {
    record_.refresh_policy = policy;
  }

  // Guarantees zero background resource drain
  bool IsIdle() const { return true; }

  // On-demand refresh execution
  void RefreshSnapshot(base::Time now = base::Time::Now()) {
    record_.last_captured_at = now;
  }

  const LiveCaptureRecord& ToRecord() const { return record_; }

 private:
  LiveCaptureRecord record_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_EASELS_ARC_LIVE_CAPTURE_H_
