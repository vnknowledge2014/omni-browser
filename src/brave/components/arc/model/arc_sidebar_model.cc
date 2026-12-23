// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/model/arc_sidebar_model.h"

#include <algorithm>
#include <utility>

#include "base/logging.h"

namespace brave {

ArcSidebarModel::ArcSidebarModel() = default;

ArcSidebarModel::~ArcSidebarModel() = default;

ArcSpaceModel* ArcSidebarModel::AddSpace(
    std::unique_ptr<ArcSpaceModel> space) {
  DCHECK(space);
  ArcSpaceModel* space_ptr = space.get();
  size_t index = spaces_.size();
  spaces_.push_back(std::move(space));

  if (active_space_id_.empty()) {
    SetActiveSpace(space_ptr->space_id());
  }

  for (auto& observer : observers_) {
    observer.OnSpaceAdded(this, space_ptr, index);
  }
  return space_ptr;
}

std::unique_ptr<ArcSpaceModel> ArcSidebarModel::RemoveSpace(
    const std::string& space_id) {
  auto it = std::find_if(
      spaces_.begin(), spaces_.end(),
      [&](const std::unique_ptr<ArcSpaceModel>& s) {
        return s->space_id() == space_id;
      });
  if (it == spaces_.end()) {
    return nullptr;
  }

  std::unique_ptr<ArcSpaceModel> removed = std::move(*it);
  spaces_.erase(it);

  if (active_space_id_ == space_id) {
    if (!spaces_.empty()) {
      SetActiveSpace(spaces_[0]->space_id());
    } else {
      active_space_id_.clear();
    }
  }

  for (auto& observer : observers_) {
    observer.OnSpaceRemoved(this, space_id);
  }
  return removed;
}

ArcSpaceModel* ArcSidebarModel::GetSpace(const std::string& space_id) const {
  for (const auto& s : spaces_) {
    if (s->space_id() == space_id) {
      return s.get();
    }
  }
  return nullptr;
}

void ArcSidebarModel::SetActiveSpace(const std::string& space_id) {
  if (active_space_id_ == space_id) {
    return;
  }

  std::string old_space_id = active_space_id_;
  active_space_id_ = space_id;

  for (auto& observer : observers_) {
    observer.OnActiveSpaceChanged(this, old_space_id, active_space_id_);
  }
}

ArcSpaceModel* ArcSidebarModel::GetActiveSpace() const {
  if (active_space_id_.empty()) {
    return nullptr;
  }
  return GetSpace(active_space_id_);
}

void ArcSidebarModel::SetTopAppsForProfile(
    const std::string& profile_id,
    std::vector<std::unique_ptr<ArcTabItem>> items) {
  profile_top_apps_[profile_id] = std::move(items);
  for (auto& observer : observers_) {
    observer.OnTopAppsChanged(this, profile_id);
  }
}

const std::vector<std::unique_ptr<ArcTabItem>>*
ArcSidebarModel::GetTopAppsForProfile(const std::string& profile_id) const {
  auto it = profile_top_apps_.find(profile_id);
  if (it != profile_top_apps_.end()) {
    return &it->second;
  }
  return nullptr;
}

void ArcSidebarModel::AddTopApp(const std::string& profile_id,
                                std::unique_ptr<ArcTabItem> item) {
  DCHECK(item);
  item->set_type(ArcTabType::kTopApp);
  item->set_profile_id(profile_id);
  item->set_space_id("");
  item->set_sort_order(static_cast<int>(profile_top_apps_[profile_id].size()));
  profile_top_apps_[profile_id].push_back(std::move(item));

  for (auto& observer : observers_) {
    observer.OnTopAppsChanged(this, profile_id);
  }
}

bool ArcSidebarModel::RemoveTopApp(const std::string& profile_id,
                                   const std::string& item_id) {
  auto it = profile_top_apps_.find(profile_id);
  if (it == profile_top_apps_.end()) {
    return false;
  }

  auto& list = it->second;
  auto item_it = std::find_if(
      list.begin(), list.end(),
      [&](const std::unique_ptr<ArcTabItem>& i) {
        return i->id() == item_id;
      });
  if (item_it == list.end()) {
    return false;
  }

  list.erase(item_it);

  for (auto& observer : observers_) {
    observer.OnTopAppsChanged(this, profile_id);
  }
  return true;
}

void ArcSidebarModel::SetSidebarMode(ArcSidebarMode mode) {
  if (sidebar_mode_ != mode) {
    sidebar_mode_ = mode;
    for (auto& observer : observers_) {
      observer.OnSidebarModeChanged(this, mode);
    }
  }
}

void ArcSidebarModel::SetSidebarWidth(int width) {
  const int clamped_width = std::clamp(width, 180, 500);
  if (sidebar_width_ != clamped_width) {
    sidebar_width_ = clamped_width;
    for (auto& observer : observers_) {
      observer.OnSidebarWidthChanged(this, clamped_width);
    }
  }
}

void ArcSidebarModel::NotifyTodayTabsArchived(const std::string& space_id,
                                              size_t count) {
  for (auto& observer : observers_) {
    observer.OnTodayTabsArchived(this, space_id, count);
  }
}

void ArcSidebarModel::AddObserver(ArcSidebarModelObserver* observer) {
  observers_.AddObserver(observer);
}

void ArcSidebarModel::RemoveObserver(ArcSidebarModelObserver* observer) {
  observers_.RemoveObserver(observer);
}

}  // namespace brave
