// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_STORAGE_ARC_DATABASE_TYPES_H_
#define BRAVE_COMPONENTS_ARC_STORAGE_ARC_DATABASE_TYPES_H_

#include <optional>
#include <string>
#include <vector>
#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"
#include "ui/gfx/geometry/rect.h"

namespace brave {

struct ProfileRecord {
  std::string profile_id;
  std::string directory_name;
  std::string display_name;
  base::Time created_at;
};

struct SpaceRecord {
  std::string space_id;
  std::string profile_id;
  std::string title;
  std::string icon_type;   // "emoji", "custom_path"
  std::string icon_value;  // e.g. "💼", "icons/work.png"
  std::string theme_json;  // Serialized RGBA gradient/noise
  int sort_order = 0;
  base::Time created_at;
};

struct SidebarItemRecord {
  std::string item_id;
  std::optional<std::string> space_id;    // NULL for Top Apps
  std::optional<std::string> profile_id;  // Populated for Top Apps
  std::optional<std::string> parent_id;   // Folder or SplitView parent
  std::string item_type;                  // "tab", "folder", "split_view", "container"
  std::string section;                    // "top_apps", "pinned", "unpinned"
  std::optional<std::string> title;
  std::optional<std::string> url;
  std::optional<std::string> saved_title;
  std::string mute_status = "allowAudio";
  int sort_order = 0;
  bool is_unread = false;
  base::Time time_last_active;
  base::Time created_at;
  std::optional<std::string> originating_device;
  std::optional<int32_t> chromium_session_id;
  std::optional<int32_t> chromium_window_id;
};

struct SplitViewPaneRecord {
  std::string split_id;
  std::string item_id;
  int pane_index = 0;
  double width_factor = 0.5;
};

struct ArchivedItemRecord {
  std::string archive_id;
  std::string space_id;
  std::string item_id;
  std::string url;
  std::string title;
  std::string reason;  // "manual", "auto"
  base::Time created_at;
  base::Time archived_at;
  std::string item_snapshot_json;
};

struct AirTrafficRuleRecord {
  std::string rule_id;
  std::string match_type;       // "contains", "equals", "regex", "host"
  std::string match_pattern;
  std::string destination_type;  // "little_arc", "space"
  std::optional<std::string> target_space_id;
  int sort_order = 0;
};

struct WindowStateRecord {
  std::string window_id;
  std::optional<std::string> focused_space_id;
  std::string sidebar_mode = "anchored";  // "anchored", "floating", "hidden"
  int sidebar_width = 320;
  std::optional<gfx::Rect> bounds;
};

struct BoostRecord {
  std::string id;
  std::optional<std::string> space_id;
  std::string domain_pattern;
  std::string css_content;
  std::string js_content;
  bool is_active = true;
  base::Time created_at;
  base::Time updated_at;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_STORAGE_ARC_DATABASE_TYPES_H_
