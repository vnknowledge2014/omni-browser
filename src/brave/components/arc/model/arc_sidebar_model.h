// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_MODEL_ARC_SIDEBAR_MODEL_H_
#define BRAVE_COMPONENTS_ARC_MODEL_ARC_SIDEBAR_MODEL_H_

#include <cstddef>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "base/observer_list.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/model/arc_model_observers.h"
#include "brave/components/arc/model/arc_space_model.h"

namespace brave {

class ARC_EXPORT ArcSidebarModel {
 public:
  ArcSidebarModel();
  ~ArcSidebarModel();

  // Space Hierarchy
  ArcSpaceModel* AddSpace(std::unique_ptr<ArcSpaceModel> space);
  std::unique_ptr<ArcSpaceModel> RemoveSpace(const std::string& space_id);
  ArcSpaceModel* GetSpace(const std::string& space_id) const;
  const std::vector<std::unique_ptr<ArcSpaceModel>>& spaces() const {
    return spaces_;
  }
  size_t space_count() const { return spaces_.size(); }

  // Active Space Selection
  const std::string& active_space_id() const { return active_space_id_; }
  void SetActiveSpace(const std::string& space_id);
  ArcSpaceModel* GetActiveSpace() const;

  // Profile Top Apps (Favorites)
  void SetTopAppsForProfile(const std::string& profile_id,
                            std::vector<std::unique_ptr<ArcTabItem>> items);
  const std::vector<std::unique_ptr<ArcTabItem>>* GetTopAppsForProfile(
      const std::string& profile_id) const;
  void AddTopApp(const std::string& profile_id,
                 std::unique_ptr<ArcTabItem> item);
  bool RemoveTopApp(const std::string& profile_id,
                    const std::string& item_id);

  // Presentation State
  ArcSidebarMode sidebar_mode() const { return sidebar_mode_; }
  void SetSidebarMode(ArcSidebarMode mode);
  int sidebar_width() const { return sidebar_width_; }
  void SetSidebarWidth(int width);

  // Notification Relay for Archives
  void NotifyTodayTabsArchived(const std::string& space_id, size_t count);

  // Observers
  void AddObserver(ArcSidebarModelObserver* observer);
  void RemoveObserver(ArcSidebarModelObserver* observer);

 private:
  std::vector<std::unique_ptr<ArcSpaceModel>> spaces_;
  std::string active_space_id_;
  std::map<std::string, std::vector<std::unique_ptr<ArcTabItem>>>
      profile_top_apps_;

  ArcSidebarMode sidebar_mode_ = ArcSidebarMode::kAnchored;
  int sidebar_width_ = 320;

  base::ObserverList<ArcSidebarModelObserver> observers_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_MODEL_ARC_SIDEBAR_MODEL_H_
