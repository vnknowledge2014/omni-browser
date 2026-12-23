// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_ARC_BRAVE_SHIELDS_ARC_BINDING_H_
#define BRAVE_BROWSER_UI_ARC_BRAVE_SHIELDS_ARC_BINDING_H_

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/rust/re_arc_rust_core.h"
#include "content/public/browser/web_contents.h"
#include "ui/views/bubble_dialog_delegate_view.h"
#include "ui/views/button.h"
#include "ui/views/view.h"

namespace brave {

enum class ShieldLevel {
  kOff,
  kStandard,
  kAggressive
};

struct ARC_EXPORT ShieldsState {
  bool shields_up = true;
  ShieldLevel ads_and_trackers = ShieldLevel::kStandard;
  ShieldLevel fingerprinting = ShieldLevel::kStandard;
  bool block_scripts = false;
  uint32_t blocked_ads_count = 0;
  uint32_t blocked_trackers_count = 0;
  uint32_t blocked_fingerprints_count = 0;

  uint32_t total_blocked() const {
    return blocked_ads_count + blocked_trackers_count + blocked_fingerprints_count;
  }
};

class ARC_EXPORT ArcShieldsBubbleView : public views::BubbleDialogDelegateView {
 public:
  explicit ArcShieldsBubbleView(views::View* anchor_view, ShieldsState* state);
  ~ArcShieldsBubbleView() override = default;

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

  void ToggleShields();
  void SetAdsLevel(ShieldLevel level);
  void ToggleBlockScripts();

  views::Button* master_toggle_btn() const { return master_toggle_btn_; }
  views::Button* scripts_toggle_btn() const { return scripts_toggle_btn_; }

 private:
  raw_ptr<ShieldsState> state_ = nullptr;
  raw_ptr<views::Button> master_toggle_btn_ = nullptr;
  raw_ptr<views::Button> scripts_toggle_btn_ = nullptr;
};

class ARC_EXPORT ArcShieldsStatusView : public views::View {
 public:
  ArcShieldsStatusView();
  ~ArcShieldsStatusView() override;

  void SetBlockedCount(uint32_t count);
  uint32_t blocked_count() const { return state_.total_blocked(); }

  void ShowShieldsBubble();
  views::Widget* bubble_widget() const { return bubble_widget_; }
  views::Button* status_button() const { return status_button_; }
  ShieldsState* state() { return &state_; }

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

 private:
  ShieldsState state_;
  raw_ptr<views::Button> status_button_ = nullptr;
  raw_ptr<views::Widget> bubble_widget_ = nullptr;
};

class ARC_EXPORT BraveShieldsWebContentsObserver {
 public:
  explicit BraveShieldsWebContentsObserver(content::WebContents* contents);
  ~BraveShieldsWebContentsObserver() = default;

  void RecordBlockedAd();
  void RecordBlockedTracker();
  void RecordBlockedFingerprint();

  bool ShouldBlockUrl(void* engine,
                      const std::string& url,
                      const std::string& source_url,
                      const std::string& request_type);

  uint32_t total_blocked() const {
    return blocked_ads_ + blocked_trackers_ + blocked_fingerprints_;
  }

 private:
  raw_ptr<content::WebContents> contents_ = nullptr;
  uint32_t blocked_ads_ = 0;
  uint32_t blocked_trackers_ = 0;
  uint32_t blocked_fingerprints_ = 0;
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_ARC_BRAVE_SHIELDS_ARC_BINDING_H_
