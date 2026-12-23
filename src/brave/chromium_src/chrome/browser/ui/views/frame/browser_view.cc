// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/chromium_src/chrome/browser/ui/views/frame/browser_view.h"

#include <algorithm>
#include <utility>

#include "brave/browser/ui/views/frame/arc_browser_frame_view.h"

namespace brave {

bool ShouldSuppressLegacyHorizontalChrome(const void* /*layout_delegate*/,
                                          bool re_arc_enabled) {
  return re_arc_enabled;
}

BraveArcBrowserViewHost::BraveArcBrowserViewHost(
    std::unique_ptr<Browser> initial_browser,
    SpaceTabModelCoordinator* coordinator,
    ArcSidebarModel* sidebar_model,
    ArcCommandBarController* command_bar_controller)
    : coordinator_(coordinator),
      sidebar_model_(sidebar_model),
      command_bar_controller_(command_bar_controller) {
  legacy_tab_strip_region_view_ = AddChildView(std::make_unique<views::View>());
  legacy_toolbar_view_ = AddChildView(std::make_unique<views::View>());
  composite_browser_view_ = AddChildView(std::make_unique<ArcCompositeBrowserView>(
      std::move(initial_browser), coordinator_, sidebar_model_));

  SetVerticalArcModeEnabled(true);
}

BraveArcBrowserViewHost::~BraveArcBrowserViewHost() {
  if (frame_view_) {
    ArcBrowserFrameView* current_frame = frame_view_;
    frame_view_ = nullptr;
    if (current_frame->browser_view_host() == this) {
      current_frame->SetBrowserViewHost(nullptr);
    }
  }
  CloseActiveCommandBarWidget();
}

void BraveArcBrowserViewHost::CloseActiveCommandBarWidget() {
  if (command_bar_widget_) {
    delete command_bar_widget_.get();
    command_bar_widget_ = nullptr;
  }
}

void BraveArcBrowserViewHost::SetVerticalArcModeEnabled(bool enabled) {
  vertical_arc_mode_enabled_ = enabled;
  InvalidateLayout();
}

void BraveArcBrowserViewHost::SetBrowserFrameView(ArcBrowserFrameView* frame_view) {
  if (frame_view_.get() == frame_view) {
    return;
  }
  ArcBrowserFrameView* previous_frame = frame_view_;
  frame_view_ = frame_view;
  if (previous_frame && previous_frame->browser_view_host() == this) {
    previous_frame->SetBrowserViewHost(nullptr);
  }
  if (frame_view_ && frame_view_->browser_view_host() != this) {
    frame_view_->SetBrowserViewHost(this);
  }
}

void BraveArcBrowserViewHost::ProcessFullscreen(bool fullscreen) {
  is_fullscreen_ = fullscreen;
  if (frame_view_) {
    frame_view_->SetFullscreen(fullscreen);
  }
  DeprecatedLayoutImmediately();
}

void BraveArcBrowserViewHost::Layout(PassKey) {
  const int w = std::max(0, width());
  const int h = std::max(0, height());

  if (ShouldSuppressLegacyHorizontalChrome(this, vertical_arc_mode_enabled_)) {
    legacy_tab_strip_region_view_->SetVisible(false);
    legacy_tab_strip_region_view_->SetBounds(0, 0, 0, 0);

    legacy_toolbar_view_->SetVisible(false);
    legacy_toolbar_view_->SetBounds(0, 0, 0, 0);

    composite_browser_view_->SetVisible(true);
    composite_browser_view_->SetBounds(0, 0, w, h);
    return;
  }

  constexpr int kLegacyTabStripHeight = 40;
  constexpr int kLegacyToolbarHeight = 44;
  legacy_tab_strip_region_view_->SetVisible(true);
  legacy_tab_strip_region_view_->SetBounds(0, 0, w, kLegacyTabStripHeight);

  legacy_toolbar_view_->SetVisible(true);
  legacy_toolbar_view_->SetBounds(0, kLegacyTabStripHeight, w, kLegacyToolbarHeight);

  const int top = kLegacyTabStripHeight + kLegacyToolbarHeight;
  composite_browser_view_->SetVisible(true);
  composite_browser_view_->SetBounds(0, top, w, std::max(0, h - top));
}

gfx::Size BraveArcBrowserViewHost::GetPreferredSize() const {
  return gfx::Size(1440, 900);
}

bool BraveArcBrowserViewHost::ExecuteArcAccelerator(ArcAcceleratorCommand command) {
  if (!composite_browser_view_) {
    return false;
  }

  switch (command) {
    case ArcAcceleratorCommand::kToggleSidebar: {
      if (!composite_browser_view_->sidebar_view()) {
        return false;
      }
      composite_browser_view_->sidebar_view()->ToggleSidebar();
      DeprecatedLayoutImmediately();
      return true;
    }
    case ArcAcceleratorCommand::kOpenNewTabBar: {
      CloseActiveCommandBarWidget();
      command_bar_widget_ = ArcCommandBarView::ShowCommandBar(
          command_bar_controller_, CommandBarMode::kNewTab, "");
      return command_bar_widget_ != nullptr;
    }
    case ArcAcceleratorCommand::kOpenOmniboxBar: {
      CloseActiveCommandBarWidget();
      std::string active_url;
      if (TabStripModel* tsm = composite_browser_view_->GetActiveTabStripModel()) {
        if (content::WebContents* wc = tsm->GetActiveWebContents()) {
          active_url = wc->GetVisibleURL().spec();
        }
      }
      command_bar_widget_ = ArcCommandBarView::ShowCommandBar(
          command_bar_controller_, CommandBarMode::kOmnibox, active_url);
      return command_bar_widget_ != nullptr;
    }
    case ArcAcceleratorCommand::kCloseActivePane: {
      if (ArcMultiPaneContainerView* panes =
              composite_browser_view_->multi_pane_container()) {
        if (panes->pane_count() > 1) {
          return panes->CloseFocusedPane();
        }
      }
      if (TabStripModel* tsm = composite_browser_view_->GetActiveTabStripModel()) {
        if (tsm->count() > 0) {
          tsm->CloseWebContentsAt(tsm->active_index());
          return true;
        }
      }
      return false;
    }
  }
  return false;
}

}  // namespace brave
