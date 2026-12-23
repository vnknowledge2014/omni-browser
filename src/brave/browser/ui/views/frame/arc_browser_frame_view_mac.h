// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_VIEWS_FRAME_ARC_BROWSER_FRAME_VIEW_MAC_H_
#define BRAVE_BROWSER_UI_VIEWS_FRAME_ARC_BROWSER_FRAME_VIEW_MAC_H_

#include "brave/browser/ui/views/frame/arc_browser_frame_view.h"

namespace brave {

class ARC_EXPORT ArcBrowserFrameViewMac : public ArcBrowserFrameView {
 public:
  // Cocoa Traffic Lights Geometry Constants (Views Coordinates)
  static constexpr int kTrafficLightsX = 12;
  static constexpr int kTrafficLightsY = 13;
  static constexpr int kTrafficLightsButtonDiameter = 12;
  static constexpr int kTrafficLightsButtonSpacing = 8;
  static constexpr int kTrafficLightsClusterWidth = 52;
  static constexpr int kTrafficLightsClusterHeight = 14;
  static constexpr int kHeaderTrafficLightsOffset = 70;  // 12 + 52 + 6px padding

  ArcBrowserFrameViewMac();
  ~ArcBrowserFrameViewMac() override;

  // Geometry Queries
  gfx::Rect GetTrafficLightsBounds() const;
  gfx::Rect GetCloseButtonBounds() const;
  gfx::Rect GetMiniaturizeButtonBounds() const;
  gfx::Rect GetZoomButtonBounds() const;

  // Coordinate Conversion (AppKit bottom-left <-> Views top-left)
  static gfx::Rect ViewsToCocoaRect(const gfx::Rect& views_rect, int window_height);
  static gfx::Rect CocoaToViewsRect(const gfx::Rect& cocoa_rect, int window_height);
  static gfx::Point ViewsToCocoaPoint(const gfx::Point& views_point, int window_height);
  static gfx::Point CocoaToViewsPoint(const gfx::Point& cocoa_point, int window_height);

  // Hover & Tracking States
  bool is_traffic_lights_hovered() const { return traffic_lights_hovered_; }
  void SetTrafficLightsHovered(bool hovered);

  // Fullscreen Transition (BrowserView::ProcessFullscreen hook)
  void SetFullscreen(bool fullscreen) override;

  // NonClientHitTest Override
  int NonClientHitTest(const gfx::Point& point) override;

  // Layout Override
  using ArcBrowserFrameView::Layout;
  void Layout(PassKey) override;

 private:
  int HitTestTrafficLights(const gfx::Point& pt) const;
  void UpdateSidebarHeaderOffset();

  bool traffic_lights_hovered_ = false;
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_VIEWS_FRAME_ARC_BROWSER_FRAME_VIEW_MAC_H_
