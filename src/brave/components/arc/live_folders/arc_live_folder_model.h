// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_LIVE_FOLDERS_ARC_LIVE_FOLDER_MODEL_H_
#define BRAVE_COMPONENTS_ARC_LIVE_FOLDERS_ARC_LIVE_FOLDER_MODEL_H_

#include <string>
#include <vector>

#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"

namespace brave {

enum class LiveFolderFeedType {
  kGitHubPRs,
  kCIBuilds,
  kGenericRSS
};

struct ARC_EXPORT LiveFolderItemEntry {
  std::string item_id;
  std::string title;
  std::string url;
  std::string status_badge;  // e.g. "open", "approved", "failed"
  base::Time updated_at;
  bool is_read = false;
};

class ARC_EXPORT ArcLiveFolderModel {
 public:
  ArcLiveFolderModel(const std::string& folder_id,
                     const std::string& title,
                     const std::string& feed_url,
                     LiveFolderFeedType feed_type);
  ~ArcLiveFolderModel();

  ArcLiveFolderModel(const ArcLiveFolderModel&) = delete;
  ArcLiveFolderModel& operator=(const ArcLiveFolderModel&) = delete;

  const std::string& folder_id() const { return folder_id_; }
  const std::string& title() const { return title_; }
  const std::string& feed_url() const { return feed_url_; }
  LiveFolderFeedType feed_type() const { return feed_type_; }
  const std::string& etag() const { return etag_; }
  base::Time last_polled_at() const { return last_polled_at_; }
  base::TimeDelta poll_interval() const { return poll_interval_; }
  int unread_count() const;

  void set_title(const std::string& t) { title_ = t; }
  void set_etag(const std::string& etag) { etag_ = etag; }
  void set_last_polled_at(base::Time t) { last_polled_at_ = t; }
  void set_poll_interval(base::TimeDelta interval) { poll_interval_ = interval; }

  // Child items management
  const std::vector<LiveFolderItemEntry>& items() const { return items_; }
  void SetItems(std::vector<LiveFolderItemEntry> items);
  void MarkItemRead(const std::string& item_id);

  // ETag response reconciliation: returns true if items were modified
  bool ReconcileFeedResponse(int http_status_code,
                             const std::string& new_etag,
                             const std::string& response_body);

 private:
  std::string folder_id_;
  std::string title_;
  std::string feed_url_;
  LiveFolderFeedType feed_type_;
  std::string etag_;
  base::Time last_polled_at_;
  base::TimeDelta poll_interval_{base::Minutes(15)};
  std::vector<LiveFolderItemEntry> items_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_LIVE_FOLDERS_ARC_LIVE_FOLDER_MODEL_H_
