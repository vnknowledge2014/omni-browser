// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/chromium_src/chrome/browser/ui/views/frame/browser_non_client_frame_view_factory_views.h"

#include "brave/browser/ui/views/frame/arc_browser_frame_view_linux.h"
#include "brave/browser/ui/views/frame/arc_browser_frame_view_mac.h"
#include "brave/browser/ui/views/frame/arc_browser_frame_view_win.h"

namespace brave {

std::unique_ptr<ArcBrowserFrameView>
CreateArcBrowserNonClientFrameViewForPlatform(
    ArcFramePlatform platform,
    BraveArcBrowserViewHost* host,
    ArcSidebarView* sidebar_view) {
  std::unique_ptr<ArcBrowserFrameView> frame_view;
  switch (platform) {
    case ArcFramePlatform::kMac:
      frame_view = std::make_unique<ArcBrowserFrameViewMac>();
      break;
    case ArcFramePlatform::kWindows:
      frame_view = std::make_unique<ArcBrowserFrameViewWin>();
      break;
    case ArcFramePlatform::kLinux:
      frame_view = std::make_unique<ArcBrowserFrameViewLinux>();
      break;
  }

  if (host) {
    frame_view->SetBrowserViewHost(host);
  }
  if (sidebar_view) {
    frame_view->SetSidebarView(sidebar_view);
  }

  return frame_view;
}

std::unique_ptr<ArcBrowserFrameView> CreateArcBrowserNonClientFrameView(
    BraveArcBrowserViewHost* host,
    ArcSidebarView* sidebar_view) {
#if defined(__APPLE__)
  constexpr ArcFramePlatform kHostPlatform = ArcFramePlatform::kMac;
#elif defined(_WIN32)
  constexpr ArcFramePlatform kHostPlatform = ArcFramePlatform::kWindows;
#else
  constexpr ArcFramePlatform kHostPlatform = ArcFramePlatform::kLinux;
#endif
  return CreateArcBrowserNonClientFrameViewForPlatform(
      kHostPlatform, host, sidebar_view);
}

}  // namespace brave
