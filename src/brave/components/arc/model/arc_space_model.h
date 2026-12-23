// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_MODEL_ARC_SPACE_MODEL_H_
#define BRAVE_COMPONENTS_ARC_MODEL_ARC_SPACE_MODEL_H_

#include <cstddef>
#include <memory>
#include <string>
#include <vector>

#include "base/observer_list.h"
#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/model/arc_model_observers.h"
#include "brave/components/arc/model/arc_split_view_model.h"
#include "brave/components/arc/model/arc_tab_item.h"

namespace brave {

class ARC_EXPORT ArcSpaceModel {
 public:
  ArcSpaceModel(const std::string& space_id,
                const std::string& profile_id,
                const std::string& title,
                const std::string& icon_type,
                const std::string& icon_value,
                const std::string& theme_json,
                int sort_order);
  ~ArcSpaceModel();

  // Space Properties
  const std::string& space_id() const { return space_id_; }
  const std::string& profile_id() const { return profile_id_; }
  const std::string& title() const { return title_; }
  void SetTitle(const std::string& title);
  const std::string& icon_type() const { return icon_type_; }
  const std::string& icon_value() const { return icon_value_; }
  void SetIcon(const std::string& type, const std::string& value);
  const std::string& theme_json() const { return theme_json_; }
  void SetThemeJson(const std::string& theme_json);
  int sort_order() const { return sort_order_; }
  void set_sort_order(int order) { sort_order_ = order; }
  base::Time created_at() const { return created_at_; }

  // Tab Operations
  void AddPinnedTab(std::unique_ptr<ArcTabItem> tab);
  void AddTodayTab(std::unique_ptr<ArcTabItem> tab);
  std::unique_ptr<ArcTabItem> RemoveTab(const std::string& tab_id);
  bool MoveTab(const std::string& tab_id, size_t new_index);
  bool PinTab(const std::string& tab_id);
  bool UnpinTab(const std::string& tab_id);

  // Tab Lookups
  ArcTabItem* FindTab(const std::string& tab_id) const;
  const std::vector<std::unique_ptr<ArcTabItem>>& pinned_items() const {
    return pinned_items_;
  }
  const std::vector<std::unique_ptr<ArcTabItem>>& today_tabs() const {
    return today_tabs_;
  }

  // Active Tab Management
  const std::string& active_tab_id() const { return active_tab_id_; }
  void SetActiveTab(const std::string& tab_id);
  ArcTabItem* GetActiveTab() const;

  // Split View Management
  ArcSplitViewModel* CreateSplitView(const std::string& split_id,
                                     SplitOrientation orientation =
                                         SplitOrientation::kHorizontal);
  ArcSplitViewModel* FindSplitView(const std::string& split_id) const;
  bool DissolveSplitView(const std::string& split_id);
  // Promotes the surviving single pane's metadata onto the split container tab
  // (if present) and dissolves the degenerate split view in memory.
  bool CollapseDegenerateSplitView(const std::string& split_id);
  const std::vector<std::unique_ptr<ArcSplitViewModel>>& split_views() const {
    return split_views_;
  }

  // Auto-Archive Filtering (protects active, pinned, audible, and draft tabs)
  std::vector<ArcTabItem*> GetExpiredTodayTabs(
      base::TimeDelta threshold,
      base::Time now = base::Time::Now()) const;

  // Observer Registration
  void AddObserver(ArcSpaceModelObserver* observer);
  void RemoveObserver(ArcSpaceModelObserver* observer);

 private:
  std::string space_id_;
  std::string profile_id_;
  std::string title_;
  std::string icon_type_;
  std::string icon_value_;
  std::string theme_json_;
  int sort_order_ = 0;
  base::Time created_at_;

  std::string active_tab_id_;
  std::vector<std::unique_ptr<ArcTabItem>> pinned_items_;
  std::vector<std::unique_ptr<ArcTabItem>> today_tabs_;
  std::vector<std::unique_ptr<ArcSplitViewModel>> split_views_;

  base::ObserverList<ArcSpaceModelObserver> observers_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_MODEL_ARC_SPACE_MODEL_H_
