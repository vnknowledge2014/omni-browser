// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/arc/arc_composite_browser_view.h"

#include <algorithm>
#include <utility>

namespace brave {

ArcCompositeBrowserView::ArcCompositeBrowserView(
    std::unique_ptr<Browser> initial_browser,
    SpaceTabModelCoordinator* coordinator,
    ArcSidebarModel* sidebar_model)
    : coordinator_(coordinator),
      sidebar_model_(sidebar_model) {
  if (initial_browser) {
    Profile* prof = initial_browser->profile();
    active_browser_ = initial_browser.get();
    profile_browsers_[prof] = std::move(initial_browser);
  }

  // Add child views: Sidebar on left, MultiPane on right
  sidebar_view_ = AddChildView(std::make_unique<ArcSidebarView>(sidebar_model_, coordinator_));
  multi_pane_container_ = AddChildView(std::make_unique<ArcMultiPaneContainerView>());
  multi_pane_container_->SetBrowser(active_browser_);

  if (active_browser_ && active_browser_->tab_strip_model() &&
      active_browser_->tab_strip_model()->GetActiveWebContents()) {
    multi_pane_container_->AttachContentsView(
        active_browser_->tab_strip_model()->GetActiveWebContents());
  }

  if (coordinator_) {
    coordinator_->AddObserver(this);
  }
}

ArcCompositeBrowserView::~ArcCompositeBrowserView() {
  if (coordinator_) {
    coordinator_->RemoveObserver(this);
  }
}

void ArcCompositeBrowserView::SwitchToSpace(const std::string& space_id) {
  if (coordinator_) {
    coordinator_->ActivateSpace(space_id);
  }
}

void ArcCompositeBrowserView::SwapActiveBrowser(Browser* new_browser) {
  if (!new_browser || active_browser_.get() == new_browser) return;

  // 1. Detach old browser's active contents
  if (active_browser_ && active_browser_->tab_strip_model()) {
    content::WebContents* old_contents =
        active_browser_->tab_strip_model()->GetActiveWebContents();
    if (old_contents && multi_pane_container_) {
      multi_pane_container_->DetachContentsView(old_contents);
    }
  }

  // 2. Set new active browser
  active_browser_ = new_browser;
  multi_pane_container_->SetBrowser(active_browser_);

  // 3. Attach new browser's active contents
  if (active_browser_ && active_browser_->tab_strip_model()) {
    content::WebContents* new_contents =
        active_browser_->tab_strip_model()->GetActiveWebContents();
    if (new_contents && multi_pane_container_) {
      multi_pane_container_->AttachContentsView(new_contents);
    }
  }

  // 4. Synchronous layout invalidation (zero OS window destruction)
  InvalidateLayout();
}

TabStripModel* ArcCompositeBrowserView::GetActiveTabStripModel() const {
  return active_browser_ ? active_browser_->tab_strip_model() : nullptr;
}

void ArcCompositeBrowserView::Layout(PassKey) {
  int w = width();
  int h = height();

  int sidebar_w = sidebar_view_->GetPreferredWidth();
  ArcSidebarMode mode = sidebar_view_->sidebar_mode();

  if (mode == ArcSidebarMode::kAnchored) {
    sidebar_view_->SetBounds(0, 0, sidebar_w, h);
    multi_pane_container_->SetBounds(sidebar_w, 0, std::max(0, w - sidebar_w), h);
  } else if (mode == ArcSidebarMode::kFloating) {
    // Zero-reflow: contents occupy full window canvas
    multi_pane_container_->SetBounds(0, 0, w, h);
    sidebar_view_->SetBounds(0, 0, sidebar_w, h);
  } else if (mode == ArcSidebarMode::kHidden) {
    // Zero-reflow: contents occupy full window canvas, 6px hover edge monitor
    multi_pane_container_->SetBounds(0, 0, w, h);
    sidebar_view_->SetBounds(0, 0, ArcSidebarView::kEdgeGrabberWidth, h);
  }
}

gfx::Size ArcCompositeBrowserView::GetPreferredSize() const {
  return gfx::Size(1280, 800);
}

void ArcCompositeBrowserView::OnProfileBrowserSwapRequested(
    const std::string& /*space_id*/,
    const std::string& /*old_profile_id*/,
    const std::string& /*new_profile_id*/,
    Browser* target_browser) {
  if (target_browser) {
    SwapActiveBrowser(target_browser);
  }
}

}  // namespace brave
