// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/views/frame/arc_browser_frame_view_linux.h"

#include <algorithm>
#include <cctype>
#include <sstream>

namespace brave {

ArcBrowserFrameViewLinux::ArcBrowserFrameViewLinux() {
  ParseButtonLayout(button_ordering_);
  RebuildButtons();
  UpdateSidebarHeaderOffset();
}

ArcBrowserFrameViewLinux::~ArcBrowserFrameViewLinux() {
  leading_buttons_.clear();
  trailing_buttons_.clear();
}

void ArcBrowserFrameViewLinux::SetDecorationMode(LinuxDecorationMode mode) {
  decoration_mode_ = mode;
  DeprecatedLayoutImmediately();
}

void ArcBrowserFrameViewLinux::SetButtonOrdering(const std::string& layout_string) {
  button_ordering_ = layout_string;
  ParseButtonLayout(button_ordering_);
  RebuildButtons();
  UpdateSidebarHeaderOffset();
  DeprecatedLayoutImmediately();
}

void ArcBrowserFrameViewLinux::SetThemePalette(const LinuxThemePalette& palette) {
  palette_ = palette;
  DeprecatedLayoutImmediately();
}

int ArcBrowserFrameViewLinux::GetEffectiveBorderRadius() const {
  if (is_maximized() || is_fullscreen()) {
    return 0;
  }
  return palette_.border_radius;
}

void ArcBrowserFrameViewLinux::SetMaximized(bool maximized) {
  ArcBrowserFrameView::SetMaximized(maximized);
  DeprecatedLayoutImmediately();
}

void ArcBrowserFrameViewLinux::SetFullscreen(bool fullscreen) {
  ArcBrowserFrameView::SetFullscreen(fullscreen);
  bool visible = !fullscreen;
  for (views::Button* btn : leading_buttons_) {
    if (btn) btn->SetVisible(visible);
  }
  for (views::Button* btn : trailing_buttons_) {
    if (btn) btn->SetVisible(visible);
  }
  UpdateSidebarHeaderOffset();
  DeprecatedLayoutImmediately();
}

void ArcBrowserFrameViewLinux::ParseButtonLayout(const std::string& layout_string) {
  leading_button_types_.clear();
  trailing_button_types_.clear();

  size_t colon_pos = layout_string.find(':');
  std::string leading_part = colon_pos != std::string::npos ? layout_string.substr(0, colon_pos) : "";
  std::string trailing_part = colon_pos != std::string::npos ? layout_string.substr(colon_pos + 1) : layout_string;

  auto parse_tokens = [](const std::string& str, std::vector<LinuxCaptionButtonType>& out_types) {
    auto trim = [](std::string s) {
      s.erase(s.begin(), std::find_if(s.begin(), s.end(), [](unsigned char ch) { return !std::isspace(ch); }));
      s.erase(std::find_if(s.rbegin(), s.rend(), [](unsigned char ch) { return !std::isspace(ch); }).base(), s.end());
      return s;
    };

    std::stringstream ss(str);
    std::string token;
    while (std::getline(ss, token, ',')) {
      token = trim(token);
      if (token == "close") {
        out_types.push_back(LinuxCaptionButtonType::kClose);
      } else if (token == "minimize" || token == "min") {
        out_types.push_back(LinuxCaptionButtonType::kMinimize);
      } else if (token == "maximize" || token == "max") {
        out_types.push_back(LinuxCaptionButtonType::kMaximize);
      }
    }
  };

  parse_tokens(leading_part, leading_button_types_);
  parse_tokens(trailing_part, trailing_button_types_);
}

void ArcBrowserFrameViewLinux::RebuildButtons() {
  std::vector<views::Button*> old_leading = std::move(leading_buttons_);
  std::vector<views::Button*> old_trailing = std::move(trailing_buttons_);
  leading_buttons_.clear();
  trailing_buttons_.clear();

  for (views::Button* btn : old_leading) {
    if (btn) {
      RemoveChildViewT(btn);
    }
  }
  for (views::Button* btn : old_trailing) {
    if (btn) {
      RemoveChildViewT(btn);
    }
  }

  auto create_button = [this](LinuxCaptionButtonType type) -> views::Button* {
    auto btn = std::make_unique<views::Button>(base::RepeatingClosure{});
    switch (type) {
      case LinuxCaptionButtonType::kClose:
        btn->SetText("Close");
        break;
      case LinuxCaptionButtonType::kMinimize:
        btn->SetText("Minimize");
        break;
      case LinuxCaptionButtonType::kMaximize:
        btn->SetText("Maximize");
        break;
    }
    btn->SetVisible(!is_fullscreen());
    return AddChildView(std::move(btn));
  };

  for (auto type : leading_button_types_) {
    leading_buttons_.push_back(create_button(type));
  }
  for (auto type : trailing_button_types_) {
    trailing_buttons_.push_back(create_button(type));
  }
}

void ArcBrowserFrameViewLinux::UpdateSidebarHeaderOffset() {
  if (sidebar_view()) {
    if (is_fullscreen() || !has_leading_buttons()) {
      sidebar_view()->SetTrafficLightsOffset(0);
    } else {
      int count = static_cast<int>(leading_button_types_.size());
      int offset = 12 + count * (kLinuxButtonSize + kLinuxButtonSpacing) + 6;
      sidebar_view()->SetTrafficLightsOffset(offset);
    }
  }
}

int ArcBrowserFrameViewLinux::HitTestCaptionButtons(const gfx::Point& pt) const {
  if (is_fullscreen()) {
    return kHitTestNowhere;
  }

  for (size_t i = 0; i < leading_buttons_.size(); ++i) {
    views::Button* btn = leading_buttons_[i];
    if (btn && btn->GetVisible() && btn->bounds().Contains(pt)) {
      switch (leading_button_types_[i]) {
        case LinuxCaptionButtonType::kClose: return kHitTestClose;
        case LinuxCaptionButtonType::kMinimize: return kHitTestMinButton;
        case LinuxCaptionButtonType::kMaximize: return kHitTestMaxButton;
      }
    }
  }

  for (size_t i = 0; i < trailing_buttons_.size(); ++i) {
    views::Button* btn = trailing_buttons_[i];
    if (btn && btn->GetVisible() && btn->bounds().Contains(pt)) {
      switch (trailing_button_types_[i]) {
        case LinuxCaptionButtonType::kClose: return kHitTestClose;
        case LinuxCaptionButtonType::kMinimize: return kHitTestMinButton;
        case LinuxCaptionButtonType::kMaximize: return kHitTestMaxButton;
      }
    }
  }

  return kHitTestNowhere;
}

int ArcBrowserFrameViewLinux::NonClientHitTest(const gfx::Point& point) {
  int btn_hit = HitTestCaptionButtons(point);
  if (btn_hit != kHitTestNowhere) {
    return btn_hit;
  }

  return ArcBrowserFrameView::NonClientHitTest(point);
}

void ArcBrowserFrameViewLinux::Layout(PassKey) {
  UpdateSidebarHeaderOffset();

  if (!is_fullscreen()) {
    int cur_x = 10;
    int y = (kHeaderHeight - kLinuxButtonSize) / 2;
    for (views::Button* btn : leading_buttons_) {
      if (btn) {
        btn->SetBounds(cur_x, y, kLinuxButtonSize, kLinuxButtonSize);
        cur_x += kLinuxButtonSize + kLinuxButtonSpacing;
      }
    }

    int right_x = width() - 10 - kLinuxButtonSize;
    for (int i = static_cast<int>(trailing_buttons_.size()) - 1; i >= 0; --i) {
      views::Button* btn = trailing_buttons_[i];
      if (btn) {
        btn->SetBounds(right_x, y, kLinuxButtonSize, kLinuxButtonSize);
        right_x -= (kLinuxButtonSize + kLinuxButtonSpacing);
      }
    }
  }

  LayoutSuperclass<ArcBrowserFrameView>(this);
}

}  // namespace brave
