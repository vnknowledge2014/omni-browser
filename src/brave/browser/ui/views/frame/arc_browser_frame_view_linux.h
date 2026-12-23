// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_VIEWS_FRAME_ARC_BROWSER_FRAME_VIEW_LINUX_H_
#define BRAVE_BROWSER_UI_VIEWS_FRAME_ARC_BROWSER_FRAME_VIEW_LINUX_H_

#include <memory>
#include <string>
#include <vector>
#include "brave/browser/ui/views/frame/arc_browser_frame_view.h"
#include "ui/views/button.h"

namespace brave {

enum class LinuxDecorationMode {
  kClientSideDecorations,  // Wayland xdg_toplevel_decoration_v1 or X11 CSD
  kServerSideDecorations   // Fallback SSD
};

enum class LinuxCaptionButtonType {
  kMinimize,
  kMaximize,
  kClose
};

struct LinuxThemePalette {
  uint32_t active_frame_color = 0xFF242424;
  uint32_t inactive_frame_color = 0xFF303030;
  uint32_t border_color = 0xFF3C3C3C;
  uint32_t title_text_color = 0xFFFFFFFF;
  int border_radius = 10;  // Restored corner radius
};

class ARC_EXPORT ArcBrowserFrameViewLinux : public ArcBrowserFrameView {
 public:
  static constexpr int kLinuxButtonSize = 24;
  static constexpr int kLinuxButtonSpacing = 6;
  static constexpr int kLinuxCsdBorderThickness = 6;

  ArcBrowserFrameViewLinux();
  ~ArcBrowserFrameViewLinux() override;

  // Decoration Mode
  LinuxDecorationMode decoration_mode() const { return decoration_mode_; }
  void SetDecorationMode(LinuxDecorationMode mode);

  // Button Layout Configuration (e.g., ":minimize,maximize,close" or "close,minimize,maximize:")
  void SetButtonOrdering(const std::string& layout_string);
  const std::string& button_ordering() const { return button_ordering_; }

  bool has_leading_buttons() const { return !leading_button_types_.empty(); }
  bool has_trailing_buttons() const { return !trailing_button_types_.empty(); }

  // Theme Synchronization
  void SetThemePalette(const LinuxThemePalette& palette);
  const LinuxThemePalette& theme_palette() const { return palette_; }

  int GetEffectiveBorderRadius() const;

  // Window State Overrides
  void SetMaximized(bool maximized) override;
  void SetFullscreen(bool fullscreen) override;

  // NonClientHitTest Override
  int NonClientHitTest(const gfx::Point& point) override;

  // Layout Override
  using ArcBrowserFrameView::Layout;
  void Layout(PassKey) override;

 private:
  void ParseButtonLayout(const std::string& layout_string);
  int HitTestCaptionButtons(const gfx::Point& pt) const;
  void UpdateSidebarHeaderOffset();
  void RebuildButtons();

  LinuxDecorationMode decoration_mode_ = LinuxDecorationMode::kClientSideDecorations;
  std::string button_ordering_ = ":minimize,maximize,close";
  LinuxThemePalette palette_;

  std::vector<LinuxCaptionButtonType> leading_button_types_;
  std::vector<LinuxCaptionButtonType> trailing_button_types_;

  std::vector<views::Button*> leading_buttons_;
  std::vector<views::Button*> trailing_buttons_;
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_VIEWS_FRAME_ARC_BROWSER_FRAME_VIEW_LINUX_H_
