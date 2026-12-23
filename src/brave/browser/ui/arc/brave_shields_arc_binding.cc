// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/arc/brave_shields_arc_binding.h"

#include <algorithm>
#include <string>

namespace brave {

// ArcShieldsBubbleView
ArcShieldsBubbleView::ArcShieldsBubbleView(views::View* anchor_view, ShieldsState* state)
    : views::BubbleDialogDelegateView(anchor_view), state_(state) {
  master_toggle_btn_ = AddChildView(std::make_unique<views::Button>([this]() {
    ToggleShields();
  }));
  master_toggle_btn_->SetText(state_ && state_->shields_up ? "Shields UP" : "Shields DOWN");

  scripts_toggle_btn_ = AddChildView(std::make_unique<views::Button>([this]() {
    ToggleBlockScripts();
  }));
  scripts_toggle_btn_->SetText(state_ && state_->block_scripts ? "Block Scripts: ON" : "Block Scripts: OFF");
}

void ArcShieldsBubbleView::ToggleShields() {
  if (!state_) return;
  state_->shields_up = !state_->shields_up;
  master_toggle_btn_->SetText(state_->shields_up ? "Shields UP" : "Shields DOWN");
}

void ArcShieldsBubbleView::SetAdsLevel(ShieldLevel level) {
  if (!state_) return;
  state_->ads_and_trackers = level;
}

void ArcShieldsBubbleView::ToggleBlockScripts() {
  if (!state_) return;
  state_->block_scripts = !state_->block_scripts;
  scripts_toggle_btn_->SetText(state_->block_scripts ? "Block Scripts: ON" : "Block Scripts: OFF");
}

void ArcShieldsBubbleView::Layout(PassKey) {
  int pad = 12;
  int w = std::max(0, width() - 2 * pad);
  int btn_h = 32;

  master_toggle_btn_->SetBounds(pad, pad, w, btn_h);
  scripts_toggle_btn_->SetBounds(pad, pad + btn_h + 8, w, btn_h);
}

gfx::Size ArcShieldsBubbleView::GetPreferredSize() const {
  return gfx::Size(240, 120);
}

// ArcShieldsStatusView
ArcShieldsStatusView::ArcShieldsStatusView() {
  status_button_ = AddChildView(std::make_unique<views::Button>([this]() {
    ShowShieldsBubble();
  }));
  status_button_->SetText("Shields: 0 blocked");
}

ArcShieldsStatusView::~ArcShieldsStatusView() {
  if (bubble_widget_) {
    delete bubble_widget_.get();
    bubble_widget_ = nullptr;
  }
}

void ArcShieldsStatusView::SetBlockedCount(uint32_t count) {
  state_.blocked_ads_count = count;
  status_button_->SetText("Shields: " + std::to_string(state_.total_blocked()) + " blocked");
}

void ArcShieldsStatusView::ShowShieldsBubble() {
  if (bubble_widget_) {
    delete bubble_widget_.get();
    bubble_widget_ = nullptr;
  }
  auto bubble = std::make_unique<ArcShieldsBubbleView>(this, &state_);
  bubble_widget_ = views::BubbleDialogDelegateView::CreateBubble(std::move(bubble));
}

void ArcShieldsStatusView::Layout(PassKey) {
  int pad = 8;
  status_button_->SetBounds(pad, 2, std::max(0, width() - 2 * pad), height() - 4);
}

gfx::Size ArcShieldsStatusView::GetPreferredSize() const {
  return gfx::Size(width(), 30);
}

// BraveShieldsWebContentsObserver
BraveShieldsWebContentsObserver::BraveShieldsWebContentsObserver(content::WebContents* contents)
    : contents_(contents) {}

void BraveShieldsWebContentsObserver::RecordBlockedAd() {
  blocked_ads_++;
}

void BraveShieldsWebContentsObserver::RecordBlockedTracker() {
  blocked_trackers_++;
}

void BraveShieldsWebContentsObserver::RecordBlockedFingerprint() {
  blocked_fingerprints_++;
}

bool BraveShieldsWebContentsObserver::ShouldBlockUrl(
    void* engine,
    const std::string& url,
    const std::string& source_url,
    const std::string& request_type) {
  if (!engine) return false;
  bool blocked = false;
  int32_t rc = re_arc_adblock_check_url(
      engine, url.c_str(), source_url.empty() ? nullptr : source_url.c_str(),
      request_type.empty() ? nullptr : request_type.c_str(), &blocked);
  if (rc == RE_ARC_OK && blocked) {
    RecordBlockedAd();
    return true;
  }
  return false;
}

}  // namespace brave
