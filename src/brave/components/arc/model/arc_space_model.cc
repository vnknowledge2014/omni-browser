// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/model/arc_space_model.h"

#include <algorithm>
#include <utility>

#include "base/logging.h"

namespace brave {

ArcSpaceModel::ArcSpaceModel(const std::string& space_id,
                             const std::string& profile_id,
                             const std::string& title,
                             const std::string& icon_type,
                             const std::string& icon_value,
                             const std::string& theme_json,
                             int sort_order)
    : space_id_(space_id),
      profile_id_(profile_id),
      title_(title),
      icon_type_(icon_type),
      icon_value_(icon_value),
      theme_json_(theme_json),
      sort_order_(sort_order),
      created_at_(base::Time::Now()) {}

ArcSpaceModel::~ArcSpaceModel() = default;

void ArcSpaceModel::SetTitle(const std::string& title) {
  if (title_ != title) {
    title_ = title;
    for (auto& observer : observers_) {
      observer.OnSpaceDetailsChanged(this);
    }
  }
}

void ArcSpaceModel::SetIcon(const std::string& type,
                            const std::string& value) {
  if (icon_type_ != type || icon_value_ != value) {
    icon_type_ = type;
    icon_value_ = value;
    for (auto& observer : observers_) {
      observer.OnSpaceDetailsChanged(this);
    }
  }
}

void ArcSpaceModel::SetThemeJson(const std::string& theme_json) {
  if (theme_json_ != theme_json) {
    theme_json_ = theme_json;
    for (auto& observer : observers_) {
      observer.OnSpaceDetailsChanged(this);
    }
  }
}

void ArcSpaceModel::AddPinnedTab(std::unique_ptr<ArcTabItem> tab) {
  DCHECK(tab);
  tab->set_type(ArcTabType::kPinned);
  tab->set_space_id(space_id_);
  tab->set_sort_order(static_cast<int>(pinned_items_.size()));

  ArcTabItem* tab_ptr = tab.get();
  pinned_items_.push_back(std::move(tab));

  if (active_tab_id_.empty()) {
    SetActiveTab(tab_ptr->id());
  }

  for (auto& observer : observers_) {
    observer.OnTabAdded(this, tab_ptr);
  }
}

void ArcSpaceModel::AddTodayTab(std::unique_ptr<ArcTabItem> tab) {
  DCHECK(tab);
  tab->set_type(ArcTabType::kToday);
  tab->set_space_id(space_id_);
  tab->set_sort_order(static_cast<int>(today_tabs_.size()));

  ArcTabItem* tab_ptr = tab.get();
  today_tabs_.push_back(std::move(tab));

  if (active_tab_id_.empty()) {
    SetActiveTab(tab_ptr->id());
  }

  for (auto& observer : observers_) {
    observer.OnTabAdded(this, tab_ptr);
  }
}

std::unique_ptr<ArcTabItem> ArcSpaceModel::RemoveTab(
    const std::string& tab_id) {
  auto it_pinned = std::find_if(
      pinned_items_.begin(), pinned_items_.end(),
      [&](const std::unique_ptr<ArcTabItem>& item) {
        return item->id() == tab_id;
      });
  if (it_pinned != pinned_items_.end()) {
    std::unique_ptr<ArcTabItem> removed = std::move(*it_pinned);
    pinned_items_.erase(it_pinned);

    if (active_tab_id_ == tab_id) {
      if (!pinned_items_.empty()) {
        SetActiveTab(pinned_items_.back()->id());
      } else if (!today_tabs_.empty()) {
        SetActiveTab(today_tabs_.back()->id());
      } else {
        SetActiveTab("");
      }
    }

    for (auto& observer : observers_) {
      observer.OnTabRemoved(this, tab_id);
    }
    return removed;
  }

  auto it_today = std::find_if(
      today_tabs_.begin(), today_tabs_.end(),
      [&](const std::unique_ptr<ArcTabItem>& item) {
        return item->id() == tab_id;
      });
  if (it_today != today_tabs_.end()) {
    std::unique_ptr<ArcTabItem> removed = std::move(*it_today);
    today_tabs_.erase(it_today);

    if (active_tab_id_ == tab_id) {
      if (!today_tabs_.empty()) {
        SetActiveTab(today_tabs_.back()->id());
      } else if (!pinned_items_.empty()) {
        SetActiveTab(pinned_items_.back()->id());
      } else {
        SetActiveTab("");
      }
    }

    for (auto& observer : observers_) {
      observer.OnTabRemoved(this, tab_id);
    }
    return removed;
  }

  return nullptr;
}

bool ArcSpaceModel::MoveTab(const std::string& tab_id, size_t new_index) {
  for (size_t i = 0; i < pinned_items_.size(); ++i) {
    if (pinned_items_[i]->id() == tab_id) {
      if (new_index >= pinned_items_.size() || i == new_index) {
        return false;
      }
      auto item = std::move(pinned_items_[i]);
      pinned_items_.erase(pinned_items_.begin() + static_cast<ptrdiff_t>(i));
      pinned_items_.insert(
          pinned_items_.begin() + static_cast<ptrdiff_t>(new_index),
          std::move(item));
      for (size_t idx = 0; idx < pinned_items_.size(); ++idx) {
        pinned_items_[idx]->set_sort_order(static_cast<int>(idx));
      }
      for (auto& observer : observers_) {
        observer.OnTabMoved(this, pinned_items_[new_index].get(), i, new_index);
      }
      return true;
    }
  }

  for (size_t i = 0; i < today_tabs_.size(); ++i) {
    if (today_tabs_[i]->id() == tab_id) {
      if (new_index >= today_tabs_.size() || i == new_index) {
        return false;
      }
      auto item = std::move(today_tabs_[i]);
      today_tabs_.erase(today_tabs_.begin() + static_cast<ptrdiff_t>(i));
      today_tabs_.insert(
          today_tabs_.begin() + static_cast<ptrdiff_t>(new_index),
          std::move(item));
      for (size_t idx = 0; idx < today_tabs_.size(); ++idx) {
        today_tabs_[idx]->set_sort_order(static_cast<int>(idx));
      }
      for (auto& observer : observers_) {
        observer.OnTabMoved(this, today_tabs_[new_index].get(), i, new_index);
      }
      return true;
    }
  }

  return false;
}

bool ArcSpaceModel::PinTab(const std::string& tab_id) {
  auto it = std::find_if(
      today_tabs_.begin(), today_tabs_.end(),
      [&](const std::unique_ptr<ArcTabItem>& item) {
        return item->id() == tab_id;
      });
  if (it == today_tabs_.end()) {
    return false;
  }

  std::unique_ptr<ArcTabItem> tab = std::move(*it);
  today_tabs_.erase(it);

  tab->set_type(ArcTabType::kPinned);
  tab->set_sort_order(static_cast<int>(pinned_items_.size()));
  ArcTabItem* tab_ptr = tab.get();
  pinned_items_.push_back(std::move(tab));

  for (auto& observer : observers_) {
    observer.OnTabUpdated(this, tab_ptr);
  }
  return true;
}

bool ArcSpaceModel::UnpinTab(const std::string& tab_id) {
  auto it = std::find_if(
      pinned_items_.begin(), pinned_items_.end(),
      [&](const std::unique_ptr<ArcTabItem>& item) {
        return item->id() == tab_id;
      });
  if (it == pinned_items_.end()) {
    return false;
  }

  std::unique_ptr<ArcTabItem> tab = std::move(*it);
  pinned_items_.erase(it);

  tab->set_type(ArcTabType::kToday);
  tab->set_sort_order(static_cast<int>(today_tabs_.size()));
  ArcTabItem* tab_ptr = tab.get();
  today_tabs_.push_back(std::move(tab));

  for (auto& observer : observers_) {
    observer.OnTabUpdated(this, tab_ptr);
  }
  return true;
}

ArcTabItem* ArcSpaceModel::FindTab(const std::string& tab_id) const {
  for (const auto& item : pinned_items_) {
    if (item->id() == tab_id) {
      return item.get();
    }
  }
  for (const auto& item : today_tabs_) {
    if (item->id() == tab_id) {
      return item.get();
    }
  }
  return nullptr;
}

void ArcSpaceModel::SetActiveTab(const std::string& tab_id) {
  if (active_tab_id_ == tab_id) {
    return;
  }

  ArcTabItem* old_tab = GetActiveTab();
  active_tab_id_ = tab_id;
  ArcTabItem* new_tab = GetActiveTab();

  if (new_tab) {
    new_tab->Touch();
  }

  for (auto& observer : observers_) {
    observer.OnActiveTabChanged(this, old_tab, new_tab);
  }
}

ArcTabItem* ArcSpaceModel::GetActiveTab() const {
  if (active_tab_id_.empty()) {
    return nullptr;
  }
  return FindTab(active_tab_id_);
}

ArcSplitViewModel* ArcSpaceModel::CreateSplitView(
    const std::string& split_id,
    SplitOrientation orientation) {
  auto split =
      std::make_unique<ArcSplitViewModel>(split_id, space_id_, orientation);
  ArcSplitViewModel* split_ptr = split.get();
  split_views_.push_back(std::move(split));

  for (auto& observer : observers_) {
    observer.OnSplitViewCreated(this, split_ptr);
  }
  return split_ptr;
}

ArcSplitViewModel* ArcSpaceModel::FindSplitView(
    const std::string& split_id) const {
  for (const auto& s : split_views_) {
    if (s->split_id() == split_id) {
      return s.get();
    }
  }
  return nullptr;
}

bool ArcSpaceModel::DissolveSplitView(const std::string& split_id) {
  auto it = std::find_if(
      split_views_.begin(), split_views_.end(),
      [&](const std::unique_ptr<ArcSplitViewModel>& s) {
        return s->split_id() == split_id;
      });
  if (it == split_views_.end()) {
    return false;
  }

  split_views_.erase(it);

  for (auto& observer : observers_) {
    observer.OnSplitViewDissolved(this, split_id);
  }
  return true;
}

bool ArcSpaceModel::CollapseDegenerateSplitView(const std::string& split_id) {
  ArcSplitViewModel* split = FindSplitView(split_id);
  if (!split || !split->ShouldDegenerateToSingleTab()) {
    return false;
  }

  if (split->pane_count() == 1) {
    const std::string remaining_tab_id = split->panes()[0].tab_id;
    ArcTabItem* remaining_tab = FindTab(remaining_tab_id);
    ArcTabItem* container_tab = FindTab(split_id);

    if (container_tab && remaining_tab && container_tab != remaining_tab) {
      container_tab->set_url(remaining_tab->url());
      container_tab->set_title(remaining_tab->title());
      container_tab->set_saved_title(remaining_tab->saved_title());
      container_tab->set_favicon(remaining_tab->favicon());
      container_tab->set_mute_status(remaining_tab->mute_status());
      container_tab->set_is_unread(remaining_tab->is_unread());
      container_tab->set_has_unsaved_draft(remaining_tab->has_unsaved_draft());
      container_tab->SetWebContents(remaining_tab->web_contents());
      RemoveTab(remaining_tab_id);
      if (active_tab_id_ == remaining_tab_id) {
        SetActiveTab(split_id);
      }
    } else if (remaining_tab) {
      remaining_tab->set_parent_id("");
      remaining_tab->set_container_id("");
    }
  }

  return DissolveSplitView(split_id);
}

std::vector<ArcTabItem*> ArcSpaceModel::GetExpiredTodayTabs(
    base::TimeDelta threshold,
    base::Time now) const {
  std::vector<ArcTabItem*> expired;
  for (const auto& item : today_tabs_) {
    const bool is_active = (item->id() == active_tab_id_);
    if (item->IsExpiredTodayTab(threshold, now, is_active)) {
      expired.push_back(item.get());
    }
  }
  return expired;
}

void ArcSpaceModel::AddObserver(ArcSpaceModelObserver* observer) {
  observers_.AddObserver(observer);
}

void ArcSpaceModel::RemoveObserver(ArcSpaceModelObserver* observer) {
  observers_.RemoveObserver(observer);
}

}  // namespace brave
