// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_MODEL_ARC_MODEL_OBSERVERS_H_
#define BRAVE_COMPONENTS_ARC_MODEL_ARC_MODEL_OBSERVERS_H_

#include <cstddef>
#include <string>

#include "base/observer_list_types.h"
#include "brave/components/arc/arc_export.h"

class Browser;

namespace brave {

class ArcSpaceModel;
class ArcTabItem;
class ArcSplitViewModel;
class ArcSidebarModel;

enum class ArcSidebarMode {
  kAnchored,
  kFloating,
  kHidden
};

class ARC_EXPORT ArcSpaceModelObserver : public base::CheckedObserver {
 public:
  ~ArcSpaceModelObserver() override = default;

  virtual void OnTabAdded(ArcSpaceModel* /*space*/, ArcTabItem* /*tab*/) {}
  virtual void OnTabRemoved(ArcSpaceModel* /*space*/,
                            const std::string& /*tab_id*/) {}
  virtual void OnTabMoved(ArcSpaceModel* /*space*/,
                          ArcTabItem* /*tab*/,
                          size_t /*old_index*/,
                          size_t /*new_index*/) {}
  virtual void OnTabUpdated(ArcSpaceModel* /*space*/, ArcTabItem* /*tab*/) {}
  virtual void OnActiveTabChanged(ArcSpaceModel* /*space*/,
                                  ArcTabItem* /*old_tab*/,
                                  ArcTabItem* /*new_tab*/) {}
  virtual void OnSpaceDetailsChanged(ArcSpaceModel* /*space*/) {}
  virtual void OnSplitViewCreated(ArcSpaceModel* /*space*/,
                                  ArcSplitViewModel* /*split_view*/) {}
  virtual void OnSplitViewUpdated(ArcSpaceModel* /*space*/,
                                  ArcSplitViewModel* /*split_view*/) {}
  virtual void OnSplitViewDissolved(ArcSpaceModel* /*space*/,
                                    const std::string& /*split_id*/) {}
};

class ARC_EXPORT ArcSidebarModelObserver : public base::CheckedObserver {
 public:
  ~ArcSidebarModelObserver() override = default;

  virtual void OnSpaceAdded(ArcSidebarModel* /*model*/,
                            ArcSpaceModel* /*space*/,
                            size_t /*index*/) {}
  virtual void OnSpaceRemoved(ArcSidebarModel* /*model*/,
                              const std::string& /*space_id*/) {}
  virtual void OnActiveSpaceChanged(ArcSidebarModel* /*model*/,
                                    const std::string& /*old_space_id*/,
                                    const std::string& /*new_space_id*/) {}
  virtual void OnTopAppsChanged(ArcSidebarModel* /*model*/,
                                const std::string& /*profile_id*/) {}
  virtual void OnSidebarModeChanged(ArcSidebarModel* /*model*/,
                                    ArcSidebarMode /*mode*/) {}
  virtual void OnSidebarWidthChanged(ArcSidebarModel* /*model*/,
                                     int /*new_width*/) {}
  virtual void OnTodayTabsArchived(ArcSidebarModel* /*model*/,
                                   const std::string& /*space_id*/,
                                   size_t /*count*/) {}
};

class ARC_EXPORT ArcSpaceCoordinatorObserver : public base::CheckedObserver {
 public:
  ~ArcSpaceCoordinatorObserver() override = default;

  // Emitted when ActivateSpace transitions to a Space backed by a different
  // Chromium Profile/Browser instance so ArcCompositeBrowserView can hot-swap.
  virtual void OnProfileBrowserSwapRequested(
      const std::string& /*space_id*/,
      const std::string& /*old_profile_id*/,
      const std::string& /*new_profile_id*/,
      Browser* /*target_browser*/) {}

  // Emitted when Phase 1 beforeunload negotiation vetoes Space deletion.
  virtual void OnSpaceDeletionCancelled(const std::string& /*space_id*/) {}
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_MODEL_ARC_MODEL_OBSERVERS_H_
