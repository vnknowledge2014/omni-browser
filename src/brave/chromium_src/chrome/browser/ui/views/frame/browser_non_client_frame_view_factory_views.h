// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_CHROMIUM_SRC_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_NON_CLIENT_FRAME_VIEW_FACTORY_VIEWS_H_
#define BRAVE_CHROMIUM_SRC_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_NON_CLIENT_FRAME_VIEW_FACTORY_VIEWS_H_

#include <memory>

#include "brave/browser/ui/arc/arc_sidebar_view.h"
#include "brave/browser/ui/views/frame/arc_browser_frame_view.h"
#include "brave/chromium_src/chrome/browser/ui/views/frame/browser_view.h"
#include "brave/components/arc/arc_export.h"

namespace brave {

enum class ArcFramePlatform {
  kMac,
  kWindows,
  kLinux
};

// Clean-Room platform-parameterized factory for instantiating Re-Arc frameless
// NonClientFrameView implementations across macOS, Windows 11, and Linux CSD.
ARC_EXPORT std::unique_ptr<ArcBrowserFrameView>
CreateArcBrowserNonClientFrameViewForPlatform(
    ArcFramePlatform platform,
    BraveArcBrowserViewHost* host = nullptr,
    ArcSidebarView* sidebar_view = nullptr);

// Clean-Room chromium_src BrowserNonClientFrameView factory override selecting
// the active host OS at compile time.
ARC_EXPORT std::unique_ptr<ArcBrowserFrameView>
CreateArcBrowserNonClientFrameView(
    BraveArcBrowserViewHost* host = nullptr,
    ArcSidebarView* sidebar_view = nullptr);

}  // namespace brave

#endif  // BRAVE_CHROMIUM_SRC_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_NON_CLIENT_FRAME_VIEW_FACTORY_VIEWS_H_
