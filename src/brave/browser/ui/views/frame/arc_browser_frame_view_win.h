// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_VIEWS_FRAME_ARC_BROWSER_FRAME_VIEW_WIN_H_
#define BRAVE_BROWSER_UI_VIEWS_FRAME_ARC_BROWSER_FRAME_VIEW_WIN_H_

#include <memory>
#include "brave/browser/ui/views/frame/arc_browser_frame_view.h"
#include "ui/views/button.h"

namespace brave {

enum class DwmBackdropType {
  kAuto = 0,
  kNone = 1,
  kMica = 2,           // DWMSBT_MAINWINDOW
  kAcrylic = 3,        // DWMSBT_TRANSIENTWINDOW
  kMicaAlt = 4         // DWMSBT_TABBEDWINDOW
};

// Custom Frame Caption Button for Windows 11
class ARC_EXPORT ArcCaptionButton : public views::Button {
 public:
  enum class Type { kMinimize, kMaximize, kRestore, kClose };

  explicit ArcCaptionButton(Type type, PressedCallback callback = base::RepeatingClosure{});
  ~ArcCaptionButton() override = default;

  Type button_type() const { return type_; }
  void SetButtonType(Type type) { type_ = type; }

  gfx::Size GetPreferredSize() const override;

 private:
  Type type_;
};

class ARC_EXPORT ArcBrowserFrameViewWin : public ArcBrowserFrameView {
 public:
  static constexpr int kCaptionButtonWidth = 46;
  static constexpr int kCaptionButtonHeight = 29;
  static constexpr int kMaximizedWindowPadding = 8;  // SM_CXSIZEFRAME + SM_CXPADDEDBORDER

  ArcBrowserFrameViewWin();
  ~ArcBrowserFrameViewWin() override;

  // DWM Backdrop & Dark Mode
  void SetBackdropType(DwmBackdropType type);
  DwmBackdropType backdrop_type() const { return backdrop_type_; }

  void SetImmersiveDarkMode(bool enabled);
  bool is_immersive_dark_mode() const { return immersive_dark_mode_; }

  // Caption Buttons Accessors
  ArcCaptionButton* min_button() const { return min_button_; }
  ArcCaptionButton* max_button() const { return max_button_; }
  ArcCaptionButton* close_button() const { return close_button_; }

  // Snap Layouts Maximize Button Bounds
  gfx::Rect GetMaximizeButtonBounds() const;

  // Window State Overrides
  void SetMaximized(bool maximized) override;
  void SetFullscreen(bool fullscreen) override;

  // NonClientHitTest Override (Snap Layouts returns kHitTestMaxButton)
  int NonClientHitTest(const gfx::Point& point) override;

  // Layout Override
  using ArcBrowserFrameView::Layout;
  void Layout(PassKey) override;

 private:
  void UpdateCaptionButtonBounds();
  void UpdateSidebarHeaderOffset();

  DwmBackdropType backdrop_type_ = DwmBackdropType::kMica;
  bool immersive_dark_mode_ = true;

  raw_ptr<ArcCaptionButton> min_button_ = nullptr;
  raw_ptr<ArcCaptionButton> max_button_ = nullptr;
  raw_ptr<ArcCaptionButton> close_button_ = nullptr;
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_VIEWS_FRAME_ARC_BROWSER_FRAME_VIEW_WIN_H_
