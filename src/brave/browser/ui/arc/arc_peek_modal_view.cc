// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/arc/arc_peek_modal_view.h"

#include <algorithm>
#include <utility>

#include "brave/components/arc/model/space_tab_model_coordinator.h"

namespace brave {

ArcPeekModalView::ArcPeekModalView(
    SpaceTabModelCoordinator* coordinator,
    std::unique_ptr<content::WebContents> preview_contents,
    const std::string& target_space_id)
    : coordinator_(coordinator),
      preview_contents_(std::move(preview_contents)),
      target_space_id_(target_space_id) {
  // Inner Card View
  card_view_ = AddChildView(std::make_unique<views::View>());

  // Web View
  web_view_ = card_view_->AddChildView(std::make_unique<views::WebView>());
  web_view_->SetWebContents(preview_contents_.get());

  // Action Buttons
  promote_button_ = card_view_->AddChildView(
      std::make_unique<views::Button>([this]() { PromoteToTab(); }));
  promote_button_->SetText("Open as Tab (Cmd+Enter)");

  close_button_ = card_view_->AddChildView(
      std::make_unique<views::Button>([this]() { ClosePeek(); }));
  close_button_->SetText("Close (Esc)");
}

void ArcPeekModalView::PromoteToTab() {
  if (!is_open_) return;
  was_promoted_ = true;
  is_open_ = false;

  if (coordinator_ && preview_contents_) {
    content::WebContents* raw = preview_contents_.release();
    coordinator_->SyncTabToSpace(raw, target_space_id_, ArcTabType::kToday);
  }

  SetVisible(false);
}

void ArcPeekModalView::ClosePeek() {
  is_open_ = false;
  preview_contents_.reset();
  SetVisible(false);
}

void ArcPeekModalView::Layout(PassKey) {
  int w = width();
  int h = height();

  // Centered modal card: 80% width and 80% height
  int card_w = std::min(800, std::max(400, w * 8 / 10));
  int card_h = std::min(600, std::max(300, h * 8 / 10));
  int card_x = (w - card_w) / 2;
  int card_y = (h - card_h) / 2;

  card_view_->SetBounds(card_x, card_y, card_w, card_h);

  int pad = 8;
  int btn_h = 28;
  close_button_->SetBounds(card_w - 90 - pad, pad, 90, btn_h);
  promote_button_->SetBounds(card_w - 240 - pad, pad, 140, btn_h);

  int top_bar_h = pad + btn_h + pad;
  web_view_->SetBounds(0, top_bar_h, card_w, std::max(0, card_h - top_bar_h));
}

gfx::Size ArcPeekModalView::GetPreferredSize() const {
  return gfx::Size(800, 600);
}

}  // namespace brave
