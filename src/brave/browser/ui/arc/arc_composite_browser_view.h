// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_ARC_ARC_COMPOSITE_BROWSER_VIEW_H_
#define BRAVE_BROWSER_UI_ARC_ARC_COMPOSITE_BROWSER_VIEW_H_

#include <map>
#include <memory>
#include <string>

#include "base/memory/raw_ptr.h"
#include "brave/browser/ui/arc/arc_multi_pane_container_view.h"
#include "brave/browser/ui/arc/arc_sidebar_view.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/model/arc_model_observers.h"
#include "brave/components/arc/model/arc_sidebar_model.h"
#include "brave/components/arc/model/space_tab_model_coordinator.h"
#include "ui/views/view.h"
#include "ui/views/widget.h"

class Browser;
class Profile;
class TabStripModel;

namespace brave {

class ARC_EXPORT ArcCompositeBrowserView : public views::View,
                                          public ArcSpaceCoordinatorObserver {
 public:
  ArcCompositeBrowserView(std::unique_ptr<Browser> initial_browser,
                          SpaceTabModelCoordinator* coordinator,
                          ArcSidebarModel* sidebar_model);
  ~ArcCompositeBrowserView() override;

  // Space & Profile Activation
  void SwitchToSpace(const std::string& space_id);
  void SwapActiveBrowser(Browser* new_browser);

  // Active Context Delegation
  Browser* active_browser() const { return active_browser_; }
  TabStripModel* GetActiveTabStripModel() const;
  ArcSidebarView* sidebar_view() const { return sidebar_view_; }
  ArcMultiPaneContainerView* multi_pane_container() const { return multi_pane_container_; }

  // Views Overrides
  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

  // ArcSpaceCoordinatorObserver
  void OnProfileBrowserSwapRequested(const std::string& space_id,
                                     const std::string& old_profile_id,
                                     const std::string& new_profile_id,
                                     Browser* target_browser) override;

 private:
  raw_ptr<SpaceTabModelCoordinator> coordinator_ = nullptr;
  raw_ptr<ArcSidebarModel> sidebar_model_ = nullptr;
  raw_ptr<ArcSidebarView> sidebar_view_ = nullptr;
  raw_ptr<ArcMultiPaneContainerView> multi_pane_container_ = nullptr;

  std::map<Profile*, std::unique_ptr<Browser>> profile_browsers_;
  raw_ptr<Browser> active_browser_ = nullptr;
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_ARC_ARC_COMPOSITE_BROWSER_VIEW_H_
