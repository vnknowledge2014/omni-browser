// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_CHROMIUM_SRC_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_VIEW_H_
#define BRAVE_CHROMIUM_SRC_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_VIEW_H_

#include <memory>
#include <string>

#include "base/memory/raw_ptr.h"
#include "brave/browser/ui/arc/arc_command_bar_view.h"
#include "brave/browser/ui/arc/arc_composite_browser_view.h"
#include "brave/components/arc/arc_export.h"
#include "src/chrome/browser/ui/views/frame/browser_view.h"
#include "ui/views/view.h"
#include "ui/views/widget.h"

namespace brave {

class ArcBrowserFrameView;

enum class ArcAcceleratorCommand {
  kToggleSidebar,   // Cmd+S / Ctrl+S
  kOpenNewTabBar,   // Cmd+T / Ctrl+T
  kOpenOmniboxBar,  // Cmd+L / Ctrl+L
  kCloseActivePane  // Cmd+W / Ctrl+W
};

// Plaster delegate helper invoked by browser_view_layout.cc.toml to determine
// whether horizontal TabStripRegionView and classic ToolbarView are suppressed.
ARC_EXPORT bool ShouldSuppressLegacyHorizontalChrome(const void* layout_delegate,
                                                     bool re_arc_enabled = true);

// Clean-Room chromium_src BrowserView override hosting ArcCompositeBrowserView
// while suppressing Chromium's legacy horizontal tab strip and classic toolbar.
class ARC_EXPORT BraveArcBrowserViewHost : public views::View {
 public:
  BraveArcBrowserViewHost(std::unique_ptr<Browser> initial_browser,
                          SpaceTabModelCoordinator* coordinator,
                          ArcSidebarModel* sidebar_model,
                          ArcCommandBarController* command_bar_controller = nullptr);
  ~BraveArcBrowserViewHost() override;

  BraveArcBrowserViewHost(const BraveArcBrowserViewHost&) = delete;
  BraveArcBrowserViewHost& operator=(const BraveArcBrowserViewHost&) = delete;

  // Enables or disables Re-Arc vertical chrome mode at runtime.
  void SetVerticalArcModeEnabled(bool enabled);
  bool is_vertical_arc_mode_enabled() const { return vertical_arc_mode_enabled_; }

  // Frame View Binding & Fullscreen State Propagation
  void SetBrowserFrameView(ArcBrowserFrameView* frame_view);
  ArcBrowserFrameView* browser_frame_view() const { return frame_view_; }

  void ProcessFullscreen(bool fullscreen);
  bool is_fullscreen() const { return is_fullscreen_; }

  // Views Overrides
  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

  // Accelerator Routing (Cmd+S, Cmd+T, Cmd+L, Cmd+W)
  bool ExecuteArcAccelerator(ArcAcceleratorCommand command);

  // Child Region Accessors
  views::View* legacy_tab_strip_region_view() const { return legacy_tab_strip_region_view_; }
  views::View* legacy_toolbar_view() const { return legacy_toolbar_view_; }
  ArcCompositeBrowserView* composite_browser_view() const { return composite_browser_view_; }
  views::Widget* active_command_bar_widget() const { return command_bar_widget_; }

 private:
  void CloseActiveCommandBarWidget();

  bool vertical_arc_mode_enabled_ = true;
  bool is_fullscreen_ = false;
  raw_ptr<SpaceTabModelCoordinator> coordinator_ = nullptr;
  raw_ptr<ArcSidebarModel> sidebar_model_ = nullptr;
  raw_ptr<ArcCommandBarController> command_bar_controller_ = nullptr;
  raw_ptr<ArcBrowserFrameView> frame_view_ = nullptr;

  raw_ptr<views::View> legacy_tab_strip_region_view_ = nullptr;
  raw_ptr<views::View> legacy_toolbar_view_ = nullptr;
  raw_ptr<ArcCompositeBrowserView> composite_browser_view_ = nullptr;
  raw_ptr<views::Widget> command_bar_widget_ = nullptr;
};

}  // namespace brave

#endif  // BRAVE_CHROMIUM_SRC_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_VIEW_H_
