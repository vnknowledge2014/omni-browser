// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/model/arc_split_view_model.h"

#include <algorithm>

namespace brave {

ArcSplitViewModel::ArcSplitViewModel(const std::string& split_id,
                                     const std::string& space_id,
                                     SplitOrientation orientation)
    : split_id_(split_id),
      space_id_(space_id),
      orientation_(orientation),
      time_last_active_(base::Time::Now()) {}

ArcSplitViewModel::~ArcSplitViewModel() = default;

bool ArcSplitViewModel::AddPane(const std::string& tab_id,
                                content::WebContents* contents,
                                float width_factor,
                                bool is_audible) {
  if (panes_.size() >= kMaxSplitPanes || tab_id.empty()) {
    return false;
  }
  auto existing = std::find_if(
      panes_.begin(), panes_.end(),
      [&](const ArcSplitPane& p) { return p.tab_id == tab_id; });
  if (existing != panes_.end()) {
    return false;
  }

  ArcSplitPane pane;
  pane.pane_id = "pane_" + tab_id;
  pane.tab_id = tab_id;
  pane.pane_index = static_cast<int>(panes_.size());
  pane.is_audible = is_audible;
  pane.web_contents = contents;

  if (panes_.empty()) {
    pane.width_factor = 1.0f;
    panes_.push_back(pane);
  } else {
    NormalizeWidthFactors();
    const float target_share =
        (width_factor > 0.0f && width_factor < 1.0f)
            ? width_factor
            : (1.0f / static_cast<float>(panes_.size() + 1));
    const float remaining_scale = 1.0f - target_share;
    for (auto& existing_pane : panes_) {
      existing_pane.width_factor *= remaining_scale;
    }
    pane.width_factor = target_share;
    panes_.push_back(pane);
    NormalizeWidthFactors();
  }

  if (focused_tab_id_.empty()) {
    focused_tab_id_ = tab_id;
  }
  if (is_audible) {
    auto hist_it = std::find(audible_history_.begin(), audible_history_.end(), tab_id);
    if (hist_it != audible_history_.end()) {
      audible_history_.erase(hist_it);
    }
    audible_history_.push_back(tab_id);
    last_audible_tab_id_ = tab_id;
  }
  time_last_active_ = base::Time::Now();
  return true;
}

bool ArcSplitViewModel::RemovePane(const std::string& tab_id) {
  auto it = std::find_if(panes_.begin(), panes_.end(),
                         [&](const ArcSplitPane& p) {
                           return p.tab_id == tab_id;
                         });
  if (it == panes_.end()) {
    return false;
  }

  panes_.erase(it);

  for (size_t i = 0; i < panes_.size(); ++i) {
    panes_[i].pane_index = static_cast<int>(i);
  }

  if (focused_tab_id_ == tab_id) {
    focused_tab_id_ = panes_.empty() ? "" : panes_[0].tab_id;
  }
  auto hist_it = std::find(audible_history_.begin(), audible_history_.end(), tab_id);
  if (hist_it != audible_history_.end()) {
    audible_history_.erase(hist_it);
  }
  last_audible_tab_id_ = audible_history_.empty() ? "" : audible_history_.back();

  NormalizeWidthFactors();
  time_last_active_ = base::Time::Now();
  return true;
}

void ArcSplitViewModel::SetFocusedTabId(const std::string& tab_id) {
  auto it = std::find_if(panes_.begin(), panes_.end(),
                         [&](const ArcSplitPane& p) {
                           return p.tab_id == tab_id;
                         });
  if (it != panes_.end()) {
    focused_tab_id_ = tab_id;
    time_last_active_ = base::Time::Now();
  }
}

int ArcSplitViewModel::focused_pane_index() const {
  for (size_t i = 0; i < panes_.size(); ++i) {
    if (panes_[i].tab_id == focused_tab_id_) {
      return static_cast<int>(i);
    }
  }
  return -1;
}

void ArcSplitViewModel::SetPaneWidthFactor(size_t pane_index, float factor) {
  if (pane_index >= panes_.size() || factor <= 0.0f) {
    return;
  }
  if (panes_.size() == 1) {
    panes_[0].width_factor = 1.0f;
    return;
  }
  const float clamped = std::clamp(factor, 0.05f, 0.95f);
  float other_sum = 0.0f;
  for (size_t i = 0; i < panes_.size(); ++i) {
    if (i != pane_index) {
      other_sum += panes_[i].width_factor;
    }
  }
  panes_[pane_index].width_factor = clamped;
  if (other_sum > 0.0001f) {
    const float scale = (1.0f - clamped) / other_sum;
    for (size_t i = 0; i < panes_.size(); ++i) {
      if (i != pane_index) {
        panes_[i].width_factor *= scale;
      }
    }
  }
  NormalizeWidthFactors();
}

void ArcSplitViewModel::NormalizeWidthFactors() {
  if (panes_.empty()) {
    return;
  }
  float sum = 0.0f;
  for (const auto& p : panes_) {
    sum += p.width_factor;
  }
  if (sum <= 0.0001f) {
    const float equal_share = 1.0f / static_cast<float>(panes_.size());
    for (auto& p : panes_) {
      p.width_factor = equal_share;
    }
  } else {
    for (auto& p : panes_) {
      p.width_factor /= sum;
    }
  }
}

void ArcSplitViewModel::SetPaneAudible(const std::string& tab_id,
                                       bool audible) {
  auto it = std::find_if(panes_.begin(), panes_.end(),
                         [&](const ArcSplitPane& p) {
                           return p.tab_id == tab_id;
                         });
  if (it != panes_.end()) {
    it->is_audible = audible;
  }
  auto hist_it = std::find(audible_history_.begin(), audible_history_.end(), tab_id);
  if (hist_it != audible_history_.end()) {
    audible_history_.erase(hist_it);
  }
  if (audible) {
    audible_history_.push_back(tab_id);
  }
  last_audible_tab_id_ = audible_history_.empty() ? "" : audible_history_.back();
}

bool ArcSplitViewModel::IsPaneAudible(const std::string& tab_id) const {
  auto it = std::find_if(panes_.begin(), panes_.end(),
                         [&](const ArcSplitPane& p) {
                           return p.tab_id == tab_id;
                         });
  return (it != panes_.end()) ? it->is_audible : false;
}

std::string ArcSplitViewModel::GetAudioArbitrationTabId() const {
  if (panes_.empty()) {
    return "";
  }

  // Tier 1: Focused pane actively producing audio wins immediately.
  if (!focused_tab_id_.empty()) {
    for (const auto& pane : panes_) {
      if (pane.tab_id == focused_tab_id_ && pane.is_audible) {
        return pane.tab_id;
      }
    }
  }

  // Tier 2: Newest audible background pane wins over silent focus.
  if (!audible_history_.empty()) {
    for (auto it = audible_history_.rbegin(); it != audible_history_.rend(); ++it) {
      if (IsPaneAudible(*it)) {
        return *it;
      }
    }
  }
  if (!last_audible_tab_id_.empty() && IsPaneAudible(last_audible_tab_id_)) {
    return last_audible_tab_id_;
  }
  for (const auto& pane : panes_) {
    if (pane.is_audible) {
      return pane.tab_id;
    }
  }

  // Tier 3: Fallback to focused pane if valid, otherwise first pane.
  if (!focused_tab_id_.empty()) {
    return focused_tab_id_;
  }
  return panes_[0].tab_id;
}

}  // namespace brave
