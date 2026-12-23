// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/arc/arc_multi_pane_container_view.h"

#include <algorithm>
#include <utility>

namespace brave {

// ArcSplitPaneView
ArcSplitPaneView::ArcSplitPaneView(const std::string& tab_id, content::WebContents* contents)
    : tab_id_(tab_id) {
  web_view_ = AddChildView(std::make_unique<views::WebView>());
  web_view_->SetWebContents(contents);
}

void ArcSplitPaneView::SetFocused(bool focused) {
  is_focused_ = focused;
}

void ArcSplitPaneView::Layout(PassKey) {
  web_view_->SetBounds(0, 0, width(), height());
}

gfx::Size ArcSplitPaneView::GetPreferredSize() const {
  return gfx::Size(std::max(ArcMultiPaneContainerView::kMinSplitPaneWidth, width()), height());
}

// ArcPaneDividerView
ArcPaneDividerView::ArcPaneDividerView(size_t divider_index, ArcMultiPaneContainerView* container)
    : divider_index_(divider_index), container_(container) {}

bool ArcPaneDividerView::OnMousePressed(const ui::MouseEvent& event) {
  drag_start_x_ = event.x();
  drag_start_y_ = event.y();
  return true;
}

bool ArcPaneDividerView::OnMouseDragged(const ui::MouseEvent& event) {
  if (container_) {
    int dx = event.x() - drag_start_x_;
    int dy = event.y() - drag_start_y_;
    container_->OnDividerDragged(divider_index_, dx, dy);
  }
  return true;
}

void ArcPaneDividerView::OnMouseReleased(const ui::MouseEvent& /*event*/) {}

// ArcMultiPaneContainerView
ArcMultiPaneContainerView::ArcMultiPaneContainerView() = default;

ArcMultiPaneContainerView::~ArcMultiPaneContainerView() {
  if (GetFocusManager()) {
    GetFocusManager()->RemoveFocusChangeListener(this);
  }
  for (auto& div : divider_views_) {
    RemoveChildView(div.get());
  }
  divider_views_.clear();
  for (auto& pane : pane_views_) {
    RemoveChildView(pane.get());
  }
  pane_views_.clear();
}

void ArcMultiPaneContainerView::SetBrowser(Browser* browser) {
  browser_ = browser;
}

void ArcMultiPaneContainerView::BindSplitViewModel(ArcSplitViewModel* model) {
  split_model_ = model;
  if (split_model_) {
    orientation_ = split_model_->orientation();
  }
}

ArcSplitPaneView* ArcMultiPaneContainerView::GetPaneAt(size_t index) const {
  return index < pane_views_.size() ? pane_views_[index].get() : nullptr;
}

bool ArcMultiPaneContainerView::AttachPane(const std::string& tab_id,
                                          content::WebContents* contents,
                                          float width_factor) {
  if (pane_views_.size() >= kMaxPanes) return false;

  auto pane = std::make_unique<ArcSplitPaneView>(tab_id, contents);
  ArcSplitPaneView* raw_pane = pane.get();
  AddChildView(raw_pane);
  pane_views_.push_back(std::move(pane));

  if (split_model_) {
    split_model_->AddPane(tab_id, contents, width_factor);
  }

  RebuildDividers();
  DeprecatedLayoutImmediately();
  return true;
}

bool ArcMultiPaneContainerView::DetachPane(const std::string& tab_id) {
  for (auto it = pane_views_.begin(); it != pane_views_.end(); ++it) {
    if ((*it)->tab_id() == tab_id) {
      RemoveChildView(it->get());
      pane_views_.erase(it);

      if (split_model_) {
        split_model_->RemovePane(tab_id);
      }

      if (active_pane_index_ >= pane_views_.size() && !pane_views_.empty()) {
        active_pane_index_ = pane_views_.size() - 1;
      }

      auto hist_it = std::find(audible_history_.begin(), audible_history_.end(), tab_id);
      if (hist_it != audible_history_.end()) {
        audible_history_.erase(hist_it);
      }
      last_audible_tab_id_ = audible_history_.empty() ? "" : audible_history_.back();

      RebuildDividers();
      DeprecatedLayoutImmediately();
      return true;
    }
  }
  return false;
}

void ArcMultiPaneContainerView::DetachContentsView(content::WebContents* contents) {
  for (size_t i = 0; i < pane_views_.size(); ++i) {
    if (pane_views_[i]->web_contents() == contents) {
      DetachPane(pane_views_[i]->tab_id());
      break;
    }
  }
}

void ArcMultiPaneContainerView::AttachContentsView(content::WebContents* contents) {
  if (pane_views_.empty()) {
    AttachPane("primary", contents, 1.0f);
  } else {
    pane_views_[0]->web_view()->SetWebContents(contents);
  }
}

void ArcMultiPaneContainerView::SetOrientation(SplitOrientation orientation) {
  orientation_ = orientation;
  if (split_model_) {
    split_model_->SetOrientation(orientation);
  }
  RebuildDividers();
  DeprecatedLayoutImmediately();
}

void ArcMultiPaneContainerView::RebuildDividers() {
  for (auto& div : divider_views_) {
    RemoveChildView(div.get());
  }
  divider_views_.clear();

  if (pane_views_.size() > 1) {
    for (size_t i = 0; i < pane_views_.size() - 1; ++i) {
      auto div = std::make_unique<ArcPaneDividerView>(i, this);
      divider_views_.push_back(std::move(div));
      AddChildView(divider_views_.back().get());
    }
  }
}

void ArcMultiPaneContainerView::Layout(PassKey) {
  int w = width();
  int h = height();
  if (w <= 0 || h <= 0) return;
  if (pane_views_.empty()) return;

  EnforceResponsiveCollapse();

  size_t count = pane_views_.size();
  if (count == 1) {
    pane_views_[0]->SetBounds(0, 0, w, h);
    return;
  }

  if (count == 2) {
    if (orientation_ == SplitOrientation::kHorizontal) {
      int div_w = kDividerBreadth;
      float factor = 0.5f;
      if (split_model_ && split_model_->panes().size() >= 2) {
        factor = split_model_->panes()[0].width_factor;
      }
      int available_w = std::max(0, w - div_w);
      int max_p0 = std::max(kMinSplitPaneWidth, available_w - kMinSplitPaneWidth);
      int p0_w = std::clamp(static_cast<int>(available_w * factor), kMinSplitPaneWidth, max_p0);
      int p1_w = std::max(0, available_w - p0_w);

      pane_views_[0]->SetBounds(0, 0, p0_w, h);
      if (!divider_views_.empty()) {
        divider_views_[0]->SetBounds(p0_w, 0, div_w, h);
      }
      pane_views_[1]->SetBounds(p0_w + div_w, 0, p1_w, h);
    } else {
      int div_h = kDividerBreadth;
      int available_h = std::max(0, h - div_h);
      int p0_h = available_h / 2;
      int p1_h = std::max(0, available_h - p0_h);

      pane_views_[0]->SetBounds(0, 0, w, p0_h);
      if (!divider_views_.empty()) {
        divider_views_[0]->SetBounds(0, p0_h, w, div_h);
      }
      pane_views_[1]->SetBounds(0, p0_h + div_h, w, p1_h);
    }
    return;
  }

  if (count == 3) {
    // kOneMainTwoSub: 1 main on left, 2 stacked on right
    int div_w = kDividerBreadth;
    int left_w = std::max(kMinSplitPaneWidth, (w - div_w) / 2);
    int right_w = std::max(0, w - div_w - left_w);
    int sub_h = (h - div_w) / 2;

    pane_views_[0]->SetBounds(0, 0, left_w, h);
    if (divider_views_.size() >= 1) {
      divider_views_[0]->SetBounds(left_w, 0, div_w, h);
    }
    pane_views_[1]->SetBounds(left_w + div_w, 0, right_w, sub_h);
    if (divider_views_.size() >= 2) {
      divider_views_[1]->SetBounds(left_w + div_w, sub_h, right_w, div_w);
    }
    pane_views_[2]->SetBounds(left_w + div_w, sub_h + div_w, right_w, h - sub_h - div_w);
    return;
  }

  if (count == 4) {
    // 2x2 grid
    int div_w = kDividerBreadth;
    int col_w = (w - div_w) / 2;
    int row_h = (h - div_w) / 2;

    pane_views_[0]->SetBounds(0, 0, col_w, row_h);
    pane_views_[1]->SetBounds(col_w + div_w, 0, w - col_w - div_w, row_h);
    pane_views_[2]->SetBounds(0, row_h + div_w, col_w, h - row_h - div_w);
    pane_views_[3]->SetBounds(col_w + div_w, row_h + div_w, w - col_w - div_w, h - row_h - div_w);

    if (divider_views_.size() >= 1) {
      divider_views_[0]->SetBounds(col_w, 0, div_w, h);
    }
    if (divider_views_.size() >= 2) {
      divider_views_[1]->SetBounds(0, row_h, col_w, div_w);
    }
    if (divider_views_.size() >= 3) {
      divider_views_[2]->SetBounds(col_w + div_w, row_h, w - col_w - div_w, div_w);
    }
    return;
  }
}

void ArcMultiPaneContainerView::EnforceResponsiveCollapse() {
  size_t count = pane_views_.size();
  if (count <= 1) return;
  if (width() <= 0) return;

  int min_required_w = static_cast<int>(count * kMinSplitPaneWidth + (count - 1) * kDividerBreadth);
  if (width() < min_required_w) {
    // Secondary panes auto-collapse to background tabs
    while (pane_views_.size() > 1 &&
           width() < static_cast<int>(pane_views_.size() * kMinSplitPaneWidth +
                                      (pane_views_.size() - 1) * kDividerBreadth)) {
      DetachPane(pane_views_.back()->tab_id());
    }
  }
}

void ArcMultiPaneContainerView::OnDividerDragged(size_t divider_index, int delta_x, int /*delta_y*/) {
  if (divider_index >= pane_views_.size() - 1) return;
  if (!split_model_ || split_model_->panes().size() < 2) return;

  int available_w = width() - kDividerBreadth;
  if (available_w <= 0) return;

  int current_p0_w = pane_views_[0]->width();
  int max_p0 = std::max(kMinSplitPaneWidth, available_w - kMinSplitPaneWidth);
  int new_p0_w = std::clamp(current_p0_w + delta_x, kMinSplitPaneWidth, max_p0);
  float new_factor = static_cast<float>(new_p0_w) / static_cast<float>(available_w);

  split_model_->SetPaneWidthFactor(0, new_factor);
  split_model_->SetPaneWidthFactor(1, 1.0f - new_factor);
  DeprecatedLayoutImmediately();
}

void ArcMultiPaneContainerView::OnWillChangeFocus(views::View* /*focused_before*/,
                                                 views::View* /*focused_now*/) {}

void ArcMultiPaneContainerView::OnDidChangeFocus(views::View* /*focused_before*/,
                                                views::View* focused_now) {
  for (size_t i = 0; i < pane_views_.size(); ++i) {
    if (pane_views_[i].get() == focused_now || pane_views_[i]->web_view() == focused_now) {
      SetActivePaneIndex(i);
      break;
    }
  }
}

void ArcMultiPaneContainerView::SetActivePaneIndex(size_t index) {
  if (index >= pane_views_.size()) return;
  active_pane_index_ = index;

  for (size_t i = 0; i < pane_views_.size(); ++i) {
    pane_views_[i]->SetFocused(i == index);
  }

  if (split_model_) {
    split_model_->SetFocusedTabId(pane_views_[index]->tab_id());
  }
}

bool ArcMultiPaneContainerView::CloseFocusedPane() {
  if (pane_views_.empty()) return false;
  size_t idx = active_pane_index_;
  if (idx >= pane_views_.size()) idx = 0;

  std::string closing_tab_id = pane_views_[idx]->tab_id();
  return DetachPane(closing_tab_id);
}

std::string ArcMultiPaneContainerView::GetAudioArbitrationTabId() const {
  if (split_model_) {
    return split_model_->GetAudioArbitrationTabId();
  }

  // Tier 1: Focused pane actively producing audio wins immediately.
  for (const auto& pane : pane_views_) {
    if (pane->is_focused() && pane->is_audible()) {
      return pane->tab_id();
    }
  }

  // Tier 2: Newest audible background pane wins over silent focus.
  if (!audible_history_.empty()) {
    for (auto it = audible_history_.rbegin(); it != audible_history_.rend(); ++it) {
      for (const auto& pane : pane_views_) {
        if (pane->tab_id() == *it && pane->is_audible()) {
          return *it;
        }
      }
    }
  }
  if (!last_audible_tab_id_.empty()) {
    for (const auto& pane : pane_views_) {
      if (pane->tab_id() == last_audible_tab_id_ && pane->is_audible()) {
        return last_audible_tab_id_;
      }
    }
  }
  for (const auto& pane : pane_views_) {
    if (pane->is_audible()) {
      return pane->tab_id();
    }
  }

  // Tier 3: Fallback to focused pane if valid, otherwise first pane.
  for (const auto& pane : pane_views_) {
    if (pane->is_focused()) {
      return pane->tab_id();
    }
  }
  return pane_views_.empty() ? "" : pane_views_[0]->tab_id();
}

void ArcMultiPaneContainerView::SetPaneAudible(const std::string& tab_id, bool is_audible) {
  if (split_model_) {
    split_model_->SetPaneAudible(tab_id, is_audible);
  }
  for (auto& pane : pane_views_) {
    if (pane->tab_id() == tab_id) {
      pane->SetAudible(is_audible);
      break;
    }
  }
  auto hist_it = std::find(audible_history_.begin(), audible_history_.end(), tab_id);
  if (hist_it != audible_history_.end()) {
    audible_history_.erase(hist_it);
  }
  if (is_audible) {
    audible_history_.push_back(tab_id);
  }
  last_audible_tab_id_ = audible_history_.empty() ? "" : audible_history_.back();
}

}  // namespace brave
