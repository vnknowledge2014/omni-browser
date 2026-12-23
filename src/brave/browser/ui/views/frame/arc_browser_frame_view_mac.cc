// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/views/frame/arc_browser_frame_view_mac.h"

namespace brave {

ArcBrowserFrameViewMac::ArcBrowserFrameViewMac() {
  UpdateSidebarHeaderOffset();
}

ArcBrowserFrameViewMac::~ArcBrowserFrameViewMac() = default;

gfx::Rect ArcBrowserFrameViewMac::GetTrafficLightsBounds() const {
  return gfx::Rect(kTrafficLightsX, kTrafficLightsY,
                   kTrafficLightsClusterWidth, kTrafficLightsClusterHeight);
}

gfx::Rect ArcBrowserFrameViewMac::GetCloseButtonBounds() const {
  return gfx::Rect(kTrafficLightsX, kTrafficLightsY,
                   kTrafficLightsButtonDiameter, kTrafficLightsButtonDiameter);
}

gfx::Rect ArcBrowserFrameViewMac::GetMiniaturizeButtonBounds() const {
  return gfx::Rect(kTrafficLightsX + kTrafficLightsButtonDiameter + kTrafficLightsButtonSpacing,
                   kTrafficLightsY,
                   kTrafficLightsButtonDiameter, kTrafficLightsButtonDiameter);
}

gfx::Rect ArcBrowserFrameViewMac::GetZoomButtonBounds() const {
  return gfx::Rect(kTrafficLightsX + 2 * (kTrafficLightsButtonDiameter + kTrafficLightsButtonSpacing),
                   kTrafficLightsY,
                   kTrafficLightsButtonDiameter, kTrafficLightsButtonDiameter);
}

gfx::Rect ArcBrowserFrameViewMac::ViewsToCocoaRect(const gfx::Rect& views_rect, int window_height) {
  int cocoa_y = window_height - (views_rect.y() + views_rect.height());
  return gfx::Rect(views_rect.x(), cocoa_y, views_rect.width(), views_rect.height());
}

gfx::Rect ArcBrowserFrameViewMac::CocoaToViewsRect(const gfx::Rect& cocoa_rect, int window_height) {
  int views_y = window_height - (cocoa_rect.y() + cocoa_rect.height());
  return gfx::Rect(cocoa_rect.x(), views_y, cocoa_rect.width(), cocoa_rect.height());
}

gfx::Point ArcBrowserFrameViewMac::ViewsToCocoaPoint(const gfx::Point& views_point, int window_height) {
  return gfx::Point(views_point.x(), window_height - views_point.y());
}

gfx::Point ArcBrowserFrameViewMac::CocoaToViewsPoint(const gfx::Point& cocoa_point, int window_height) {
  return gfx::Point(cocoa_point.x(), window_height - cocoa_point.y());
}

void ArcBrowserFrameViewMac::SetTrafficLightsHovered(bool hovered) {
  traffic_lights_hovered_ = hovered;
}

void ArcBrowserFrameViewMac::SetFullscreen(bool fullscreen) {
  ArcBrowserFrameView::SetFullscreen(fullscreen);
  UpdateSidebarHeaderOffset();
}

void ArcBrowserFrameViewMac::UpdateSidebarHeaderOffset() {
  if (sidebar_view()) {
    int offset = is_fullscreen() ? 0 : kHeaderTrafficLightsOffset;
    sidebar_view()->SetTrafficLightsOffset(offset);
  }
}

int ArcBrowserFrameViewMac::HitTestTrafficLights(const gfx::Point& pt) const {
  if (is_fullscreen()) {
    return kHitTestNowhere;
  }

  if (GetCloseButtonBounds().Contains(pt)) {
    return kHitTestClose;
  }
  if (GetMiniaturizeButtonBounds().Contains(pt)) {
    return kHitTestMinButton;
  }
  if (GetZoomButtonBounds().Contains(pt)) {
    return kHitTestMaxButton;
  }

  return kHitTestNowhere;
}

int ArcBrowserFrameViewMac::NonClientHitTest(const gfx::Point& point) {
  if (!is_fullscreen()) {
    int traffic_hit = HitTestTrafficLights(point);
    if (traffic_hit != kHitTestNowhere) {
      return traffic_hit;
    }
  }

  return ArcBrowserFrameView::NonClientHitTest(point);
}

void ArcBrowserFrameViewMac::Layout(PassKey) {
  UpdateSidebarHeaderOffset();
  LayoutSuperclass<ArcBrowserFrameView>(this);
}

}  // namespace brave
