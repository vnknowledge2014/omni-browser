// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/views/frame/arc_browser_frame_view.h"

#include <algorithm>

namespace brave {

ArcBrowserFrameView::ArcBrowserFrameView() = default;

ArcBrowserFrameView::~ArcBrowserFrameView() {
  if (host_) {
    BraveArcBrowserViewHost* current_host = host_;
    host_ = nullptr;
    if (sidebar_from_host_) {
      sidebar_view_ = base::WeakPtr<ArcSidebarView>();
      sidebar_from_host_ = false;
    }
    if (current_host->browser_frame_view() == this) {
      current_host->SetBrowserFrameView(nullptr);
    }
  }
}

void ArcBrowserFrameView::SetBrowserViewHost(BraveArcBrowserViewHost* host) {
  if (host_.get() == host) {
    return;
  }

  BraveArcBrowserViewHost* previous_host = host_;
  ArcSidebarView* previous_host_sidebar =
      (previous_host && previous_host->composite_browser_view())
          ? previous_host->composite_browser_view()->sidebar_view()
          : nullptr;
  const bool was_previous_host_sidebar =
      sidebar_from_host_ ||
      (previous_host_sidebar && sidebar_view_.get() == previous_host_sidebar);

  host_ = host;
  if (previous_host && previous_host->browser_frame_view() == this) {
    previous_host->SetBrowserFrameView(nullptr);
  }

  if (host_) {
    if (host_->composite_browser_view() &&
        host_->composite_browser_view()->sidebar_view()) {
      sidebar_view_ =
          host_->composite_browser_view()->sidebar_view()->GetWeakPtr();
      sidebar_from_host_ = true;
    } else if (was_previous_host_sidebar) {
      sidebar_view_ = base::WeakPtr<ArcSidebarView>();
      sidebar_from_host_ = false;
    }
    if (host_->browser_frame_view() != this) {
      host_->SetBrowserFrameView(this);
    }
    SetFullscreen(host_->is_fullscreen());
  } else if (was_previous_host_sidebar) {
    sidebar_view_ = base::WeakPtr<ArcSidebarView>();
    sidebar_from_host_ = false;
  }

  DeprecatedLayoutImmediately();
}

void ArcBrowserFrameView::SetSidebarView(ArcSidebarView* sidebar_view) {
  sidebar_view_ = sidebar_view ? sidebar_view->GetWeakPtr()
                               : base::WeakPtr<ArcSidebarView>();
  sidebar_from_host_ =
      sidebar_view != nullptr && host_ != nullptr &&
      host_->composite_browser_view() != nullptr &&
      sidebar_view == host_->composite_browser_view()->sidebar_view();
  DeprecatedLayoutImmediately();
}

void ArcBrowserFrameView::SetMaximized(bool maximized) {
  if (is_maximized_ != maximized) {
    is_maximized_ = maximized;
    DeprecatedLayoutImmediately();
  }
}

void ArcBrowserFrameView::SetFullscreen(bool fullscreen) {
  if (is_fullscreen_ != fullscreen) {
    is_fullscreen_ = fullscreen;
    DeprecatedLayoutImmediately();
  }
}

void ArcBrowserFrameView::SetActive(bool active) {
  if (is_active_ != active) {
    is_active_ = active;
    DeprecatedLayoutImmediately();
  }
}

int ArcBrowserFrameView::HitTestResizeBorders(const gfx::Point& pt) const {
  if (is_maximized_ || is_fullscreen_) {
    return kHitTestNowhere;
  }

  int w = width();
  int h = height();

  if (w <= 0 || h <= 0) {
    return kHitTestNowhere;
  }

  // Top corners and top border
  if (pt.y() >= 0 && pt.y() < kResizeCornerSize) {
    if (pt.x() >= 0 && pt.x() < kResizeCornerSize) return kHitTestTopLeft;
    if (pt.x() >= w - kResizeCornerSize && pt.x() < w) return kHitTestTopRight;
    if (pt.y() < kResizeBorderThickness) return kHitTestTop;
  }

  // Bottom corners and bottom border
  if (pt.y() >= h - kResizeCornerSize && pt.y() < h) {
    if (pt.x() >= 0 && pt.x() < kResizeCornerSize) return kHitTestBottomLeft;
    if (pt.x() >= w - kResizeCornerSize && pt.x() < w) return kHitTestBottomRight;
    if (pt.y() >= h - kResizeBorderThickness) return kHitTestBottom;
  }

  // Left and right borders
  if (pt.x() >= 0 && pt.x() < kResizeBorderThickness) return kHitTestLeft;
  if (pt.x() >= w - kResizeBorderThickness && pt.x() < w) return kHitTestRight;

  return kHitTestNowhere;
}

bool ArcBrowserFrameView::HitTestHeaderInteractiveControls(const gfx::Point& pt) const {
  if (!sidebar_view_ || !sidebar_view_->header_view()) {
    return false;
  }
  // Convert pt to header_view coordinate space if needed or check bounds
  ArcWindowHeaderView* header = sidebar_view_->header_view();
  gfx::Point header_pt(pt.x() - sidebar_view_->x() - header->x(),
                       pt.y() - sidebar_view_->y() - header->y());
  return header->HitTestInteractiveControls(header_pt);
}

bool ArcBrowserFrameView::HitTestHeaderDraggableSpace(const gfx::Point& pt) const {
  if (!sidebar_view_ || !sidebar_view_->header_view()) {
    return false;
  }
  int sidebar_w = sidebar_view_->bounds().width();
  if (sidebar_w <= 0) {
    sidebar_w = sidebar_view_->GetPreferredWidth();
  }
  return pt.x() >= 0 && pt.x() < sidebar_w && pt.y() >= 0 && pt.y() < kHeaderHeight;
}

int ArcBrowserFrameView::NonClientHitTest(const gfx::Point& point) {
  int w = width();
  int h = height();

  if (point.x() < 0 || point.x() >= w || point.y() < 0 || point.y() >= h) {
    return kHitTestNowhere;
  }

  int border = HitTestResizeBorders(point);
  if (border != kHitTestNowhere) {
    return border;
  }

  if (HitTestHeaderInteractiveControls(point)) {
    return kHitTestClient;
  }

  if (HitTestHeaderDraggableSpace(point)) {
    return kHitTestCaption;
  }

  if (point.y() < kTopGutterDragHeight && !is_fullscreen_) {
    return kHitTestCaption;
  }

  return kHitTestClient;
}

gfx::Rect ArcBrowserFrameView::GetBoundsForClientView() const {
  return gfx::Rect(0, 0, width(), height());
}

gfx::Rect ArcBrowserFrameView::GetWindowBoundsForClientBounds(const gfx::Rect& client_bounds) const {
  return client_bounds;
}

void ArcBrowserFrameView::Layout(PassKey) {
  if (host_ && width() > 0 && height() > 0) {
    host_->SetBoundsRect(GetBoundsForClientView());
  }
}

gfx::Size ArcBrowserFrameView::GetPreferredSize() const {
  return gfx::Size(1200, 800);
}

}  // namespace brave
