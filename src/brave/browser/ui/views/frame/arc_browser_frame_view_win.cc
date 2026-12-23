// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/views/frame/arc_browser_frame_view_win.h"

namespace brave {

// ArcCaptionButton implementation
ArcCaptionButton::ArcCaptionButton(Type type, PressedCallback callback)
    : views::Button(std::move(callback)), type_(type) {
  switch (type_) {
    case Type::kMinimize:
      SetText("Minimize");
      break;
    case Type::kMaximize:
      SetText("Maximize");
      break;
    case Type::kRestore:
      SetText("Restore");
      break;
    case Type::kClose:
      SetText("Close");
      break;
  }
}

gfx::Size ArcCaptionButton::GetPreferredSize() const {
  return gfx::Size(ArcBrowserFrameViewWin::kCaptionButtonWidth,
                   ArcBrowserFrameViewWin::kCaptionButtonHeight);
}

// ArcBrowserFrameViewWin implementation
ArcBrowserFrameViewWin::ArcBrowserFrameViewWin() {
  min_button_ = AddChildView(std::make_unique<ArcCaptionButton>(ArcCaptionButton::Type::kMinimize));
  max_button_ = AddChildView(std::make_unique<ArcCaptionButton>(ArcCaptionButton::Type::kMaximize));
  close_button_ = AddChildView(std::make_unique<ArcCaptionButton>(ArcCaptionButton::Type::kClose));
  UpdateCaptionButtonBounds();
  UpdateSidebarHeaderOffset();
}

ArcBrowserFrameViewWin::~ArcBrowserFrameViewWin() {
  min_button_ = nullptr;
  max_button_ = nullptr;
  close_button_ = nullptr;
}

void ArcBrowserFrameViewWin::SetBackdropType(DwmBackdropType type) {
  backdrop_type_ = type;
}

void ArcBrowserFrameViewWin::SetImmersiveDarkMode(bool enabled) {
  immersive_dark_mode_ = enabled;
}

void ArcBrowserFrameViewWin::SetMaximized(bool maximized) {
  ArcBrowserFrameView::SetMaximized(maximized);
  if (max_button_) {
    max_button_->SetButtonType(maximized ? ArcCaptionButton::Type::kRestore
                                         : ArcCaptionButton::Type::kMaximize);
  }
  UpdateCaptionButtonBounds();
}

void ArcBrowserFrameViewWin::SetFullscreen(bool fullscreen) {
  ArcBrowserFrameView::SetFullscreen(fullscreen);
  bool visible = !fullscreen;
  if (min_button_) min_button_->SetVisible(visible);
  if (max_button_) max_button_->SetVisible(visible);
  if (close_button_) close_button_->SetVisible(visible);
  UpdateSidebarHeaderOffset();
  UpdateCaptionButtonBounds();
}

gfx::Rect ArcBrowserFrameViewWin::GetMaximizeButtonBounds() const {
  if (max_button_) {
    return max_button_->bounds();
  }
  int w = width();
  int padding = is_maximized() ? kMaximizedWindowPadding : 0;
  return gfx::Rect(w - 2 * kCaptionButtonWidth - padding, padding,
                   kCaptionButtonWidth, kCaptionButtonHeight);
}

void ArcBrowserFrameViewWin::UpdateCaptionButtonBounds() {
  if (is_fullscreen()) {
    if (min_button_) min_button_->SetBounds(0, 0, 0, 0);
    if (max_button_) max_button_->SetBounds(0, 0, 0, 0);
    if (close_button_) close_button_->SetBounds(0, 0, 0, 0);
    return;
  }

  int w = width();
  int padding_x = is_maximized() ? kMaximizedWindowPadding : 0;
  int padding_y = is_maximized() ? kMaximizedWindowPadding : 0;

  int close_x = w - kCaptionButtonWidth - padding_x;
  int max_x = close_x - kCaptionButtonWidth;
  int min_x = max_x - kCaptionButtonWidth;

  if (close_button_) {
    close_button_->SetBounds(close_x, padding_y, kCaptionButtonWidth, kCaptionButtonHeight);
  }
  if (max_button_) {
    max_button_->SetBounds(max_x, padding_y, kCaptionButtonWidth, kCaptionButtonHeight);
  }
  if (min_button_) {
    min_button_->SetBounds(min_x, padding_y, kCaptionButtonWidth, kCaptionButtonHeight);
  }
}

int ArcBrowserFrameViewWin::NonClientHitTest(const gfx::Point& point) {
  if (!is_fullscreen()) {
    if (!is_maximized()) {
      int border = HitTestResizeBorders(point);
      if (border != kHitTestNowhere) {
        return border;
      }
    } else if (close_button_) {
      gfx::Rect close_bounds = close_button_->bounds();
      if (point.x() >= close_bounds.x() && point.x() < width() &&
          point.y() >= 0 && point.y() < close_bounds.bottom()) {
        return kHitTestClose;
      }
    }

    if (close_button_ && close_button_->bounds().Contains(point)) {
      return kHitTestClose;
    }
    // Maximize button hover must return kHitTestMaxButton (HTMAXBUTTON = 9) for Snap Layouts
    if (max_button_ && max_button_->bounds().Contains(point)) {
      return kHitTestMaxButton;
    }
    if (min_button_ && min_button_->bounds().Contains(point)) {
      return kHitTestMinButton;
    }
  }

  return ArcBrowserFrameView::NonClientHitTest(point);
}

void ArcBrowserFrameViewWin::UpdateSidebarHeaderOffset() {
  if (sidebar_view()) {
    sidebar_view()->SetTrafficLightsOffset(0);
  }
}

void ArcBrowserFrameViewWin::Layout(PassKey) {
  UpdateSidebarHeaderOffset();
  UpdateCaptionButtonBounds();
  LayoutSuperclass<ArcBrowserFrameView>(this);
}

}  // namespace brave
