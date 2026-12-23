// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_VIEWS_FRAME_ARC_BROWSER_FRAME_VIEW_H_
#define BRAVE_BROWSER_UI_VIEWS_FRAME_ARC_BROWSER_FRAME_VIEW_H_

#include <memory>
#include "base/memory/raw_ptr.h"
#include "brave/browser/ui/arc/arc_sidebar_view.h"
#include "brave/chromium_src/chrome/browser/ui/views/frame/browser_view.h"
#include "brave/components/arc/arc_export.h"
#include "chrome/browser/ui/views/frame/browser_non_client_frame_view.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/views/non_client_frame_view.h"
#include "ui/views/view.h"
#include "ui/views/widget.h"

namespace brave {

// Standard Non-Client Hit Test Return Codes (aligned with Win32 / Chromium Views)
enum ArcHitTestCode {
  kHitTestNowhere = 0,
  kHitTestClient = 1,
  kHitTestCaption = 2,
  kHitTestMinButton = 8,
  kHitTestMaxButton = 9,
  kHitTestLeft = 10,
  kHitTestRight = 11,
  kHitTestTop = 12,
  kHitTestTopLeft = 13,
  kHitTestTopRight = 14,
  kHitTestBottom = 15,
  kHitTestBottomLeft = 16,
  kHitTestBottomRight = 17,
  kHitTestClose = 20
};

class ARC_EXPORT ArcBrowserFrameView : public BrowserNonClientFrameView {
 public:
  static constexpr int kHeaderHeight = 38;
  static constexpr int kResizeBorderThickness = 4;
  static constexpr int kResizeCornerSize = 8;
  static constexpr int kTopGutterDragHeight = 8;

  ArcBrowserFrameView();
  ~ArcBrowserFrameView() override;

  ArcBrowserFrameView(const ArcBrowserFrameView&) = delete;
  ArcBrowserFrameView& operator=(const ArcBrowserFrameView&) = delete;

  // View Bindings
  virtual void SetBrowserViewHost(BraveArcBrowserViewHost* host);
  BraveArcBrowserViewHost* browser_view_host() const { return host_; }

  void SetSidebarView(ArcSidebarView* sidebar_view);
  ArcSidebarView* sidebar_view() const { return sidebar_view_.get(); }

  // Window State Tracking
  bool is_maximized() const { return is_maximized_; }
  virtual void SetMaximized(bool maximized);

  bool is_fullscreen() const { return is_fullscreen_; }
  virtual void SetFullscreen(bool fullscreen);

  bool is_active() const { return is_active_; }
  virtual void SetActive(bool active);

  // Non-Client Hit Testing (virtual for platform specialization)
  int NonClientHitTest(const gfx::Point& point) override;

  // Client Bounds Calculation
  gfx::Rect GetBoundsForClientView() const override;
  gfx::Rect GetWindowBoundsForClientBounds(const gfx::Rect& client_bounds) const override;

  // Views Overrides
  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

 protected:
  // Hit-testing helpers
  int HitTestResizeBorders(const gfx::Point& pt) const;
  bool HitTestHeaderInteractiveControls(const gfx::Point& pt) const;
  bool HitTestHeaderDraggableSpace(const gfx::Point& pt) const;

 private:
  raw_ptr<BraveArcBrowserViewHost> host_ = nullptr;
  base::WeakPtr<ArcSidebarView> sidebar_view_;
  bool sidebar_from_host_ = false;

  bool is_maximized_ = false;
  bool is_fullscreen_ = false;
  bool is_active_ = true;
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_VIEWS_FRAME_ARC_BROWSER_FRAME_VIEW_H_
