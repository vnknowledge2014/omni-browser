// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_MODEL_ARC_TAB_ITEM_H_
#define BRAVE_COMPONENTS_ARC_MODEL_ARC_TAB_ITEM_H_

#include <cstdint>
#include <optional>
#include <string>

#include "base/memory/raw_ptr.h"
#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"
#include "ui/gfx/image/image.h"
#include "url/gurl.h"

namespace content {
class WebContents;
}

namespace brave {

enum class ArcTabType {
  kTopApp,  // Profile-scoped favorite tile (top grid)
  kPinned,  // Space-scoped persistent bookmark / app
  kToday    // Space-scoped ephemeral browsing tab (auto-archive candidate)
};

enum class ArcMuteStatus {
  kAllowAudio,
  kMuted,
  kPlaying
};

class ARC_EXPORT ArcTabItem {
 public:
  ArcTabItem(const std::string& item_id,
             const std::string& space_id,
             const std::string& profile_id,
             ArcTabType type,
             const GURL& url,
             const std::string& title);
  ~ArcTabItem();

  // Core Identity & Scoping
  const std::string& id() const { return id_; }
  const std::string& space_id() const { return space_id_; }
  void set_space_id(const std::string& space_id) { space_id_ = space_id; }
  const std::string& profile_id() const { return profile_id_; }
  void set_profile_id(const std::string& profile_id) { profile_id_ = profile_id; }

  // Hierarchy & Container
  const std::string& parent_id() const { return parent_id_; }
  void set_parent_id(const std::string& parent_id) { parent_id_ = parent_id; }
  const std::string& container_id() const { return container_id_; }
  void set_container_id(const std::string& container_id) {
    container_id_ = container_id;
  }
  int sort_order() const { return sort_order_; }
  void set_sort_order(int order) { sort_order_ = order; }

  // Type & Pin State
  ArcTabType type() const { return type_; }
  void set_type(ArcTabType type) { type_ = type; }
  bool is_pinned() const {
    return type_ == ArcTabType::kPinned || type_ == ArcTabType::kTopApp;
  }

  // Content Metadata
  const GURL& url() const { return url_; }
  void set_url(const GURL& url) { url_ = url; }
  const std::string& title() const { return title_; }
  void set_title(const std::string& title) { title_ = title; }
  const std::string& saved_title() const { return saved_title_; }
  void set_saved_title(const std::string& saved_title) {
    saved_title_ = saved_title;
  }
  const gfx::Image& favicon() const { return favicon_; }
  void set_favicon(const gfx::Image& icon) { favicon_ = icon; }

  // Runtime State & Activity Decay
  base::Time time_last_active() const { return time_last_active_; }
  void Touch(base::Time timestamp = base::Time::Now()) {
    time_last_active_ = timestamp;
  }
  base::Time created_at() const { return created_at_; }
  void set_created_at(base::Time timestamp) { created_at_ = timestamp; }
  bool is_unread() const { return is_unread_; }
  void set_is_unread(bool unread) { is_unread_ = unread; }
  ArcMuteStatus mute_status() const { return mute_status_; }
  void set_mute_status(ArcMuteStatus status) { mute_status_ = status; }
  bool has_unsaved_draft() const { return has_unsaved_draft_; }
  void set_has_unsaved_draft(bool dirty) { has_unsaved_draft_ = dirty; }

  std::optional<int32_t> chromium_session_id() const {
    return chromium_session_id_;
  }
  void set_chromium_session_id(std::optional<int32_t> session_id) {
    chromium_session_id_ = session_id;
  }

  // Chromium WebContents Association
  content::WebContents* web_contents() const { return web_contents_; }
  void SetWebContents(content::WebContents* contents);

  // Auto-Archive Evaluation (4-Tier Immunity):
  // Immune if:
  // 1. Not an ephemeral Today tab (kPinned and kTopApp are permanent)
  // 2. Currently active/focused in its Space (is_active == true)
  // 3. Actively streaming audio (mute_status_ == kPlaying)
  // 4. Holding unsaved rich-text/form user drafts (has_unsaved_draft_ == true)
  bool IsExpiredTodayTab(base::TimeDelta threshold,
                         base::Time now = base::Time::Now(),
                         bool is_active = false) const {
    if (type_ != ArcTabType::kToday) {
      return false;
    }
    if (is_active || mute_status_ == ArcMuteStatus::kPlaying ||
        has_unsaved_draft_) {
      return false;
    }
    return (now - time_last_active_) >= threshold;
  }

 private:
  std::string id_;
  std::string space_id_;
  std::string profile_id_;
  std::string parent_id_;
  std::string container_id_;
  ArcTabType type_;
  GURL url_;
  std::string title_;
  std::string saved_title_;
  gfx::Image favicon_;
  int sort_order_ = 0;
  bool is_unread_ = false;
  bool has_unsaved_draft_ = false;
  ArcMuteStatus mute_status_ = ArcMuteStatus::kAllowAudio;
  std::optional<int32_t> chromium_session_id_;
  base::Time time_last_active_;
  base::Time created_at_;

  raw_ptr<content::WebContents> web_contents_ = nullptr;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_MODEL_ARC_TAB_ITEM_H_
