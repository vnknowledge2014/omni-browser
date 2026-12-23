// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/arc/arc_little_arc_window_view.h"

#include <algorithm>
#include <utility>
#include "base/strings/utf_string_conversions.h"
#include "brave/components/arc/model/space_tab_model_coordinator.h"

namespace brave {

views::Widget* ArcLittleArcWindowView::CreateLittleArcWindow(
    Browser* little_browser,
    SpaceTabModelCoordinator* coordinator,
    const GURL& initial_url) {
  auto widget = std::make_unique<views::Widget>();
  views::Widget::InitParams params;
  params.type = views::Widget::InitParams::TYPE_POPUP;
  params.bounds = gfx::Rect(200, 150, 720, 520);
  widget->Init(params);

  auto view = std::make_unique<ArcLittleArcWindowView>(little_browser, coordinator, initial_url);
  widget->SetContentsView(std::move(view));
  widget->Show();
  return widget.release();
}

ArcLittleArcWindowView::ArcLittleArcWindowView(
    Browser* little_browser,
    SpaceTabModelCoordinator* coordinator,
    const GURL& initial_url)
    : little_browser_(little_browser),
      coordinator_(coordinator),
      initial_url_(initial_url) {
  // Capsule Bar (Header)
  capsule_bar_ = AddChildView(std::make_unique<views::View>());

  close_button_ = capsule_bar_->AddChildView(
      std::make_unique<views::Button>([this]() { OnCloseClicked(); }));
  close_button_->SetText("x");

  promote_button_ = capsule_bar_->AddChildView(
      std::make_unique<views::Button>([this]() { OnPromoteClicked(); }));
  promote_button_->SetText("Open in Space...");

  // Web View Container
  web_view_ = AddChildView(std::make_unique<views::WebView>());

  // WebContents binding
  if (little_browser_ && little_browser_->tab_strip_model() &&
      little_browser_->tab_strip_model()->count() > 0) {
    web_view_->SetWebContents(little_browser_->tab_strip_model()->GetActiveWebContents());
  } else {
    owned_contents_ = std::make_unique<content::WebContents>(
        initial_url, base::UTF8ToUTF16(initial_url.spec()));
    if (little_browser_ && little_browser_->tab_strip_model()) {
      little_browser_->tab_strip_model()->InsertWebContentsAt(0, std::move(owned_contents_));
      web_view_->SetWebContents(little_browser_->tab_strip_model()->GetActiveWebContents());
    } else {
      web_view_->SetWebContents(owned_contents_.get());
    }
  }
}

void ArcLittleArcWindowView::Layout(PassKey) {
  int w = width();
  int h = height();
  int bar_h = 36;

  // Capsule Bar
  capsule_bar_->SetBounds(0, 0, w, bar_h);
  close_button_->SetBounds(8, 6, 24, 24);
  promote_button_->SetBounds(w - 140, 6, 130, 24);

  // Content Area
  web_view_->SetBounds(0, bar_h, w, std::max(0, h - bar_h));
}

gfx::Size ArcLittleArcWindowView::GetPreferredSize() const {
  return gfx::Size(720, 520);
}

void ArcLittleArcWindowView::OnCloseClicked() {
  if (GetWidget()) {
    GetWidget()->Close();
  }
}

void ArcLittleArcWindowView::OnPromoteClicked() {
  // Default promotion to active space
  PromoteToStandardWindow("");
}

void ArcLittleArcWindowView::PromoteToStandardWindow(const std::string& target_space_id) {
  if (!coordinator_ || !little_browser_) {
    if (GetWidget()) GetWidget()->Close();
    return;
  }

  // Find target browser for space
  Browser* target_browser = nullptr;
  std::string space_id = target_space_id;
  if (space_id.empty() && coordinator_->sidebar_model() && coordinator_->sidebar_model()->GetActiveSpace()) {
    space_id = coordinator_->sidebar_model()->active_space_id();
  }
  if (space_id.empty()) {
    space_id = coordinator_->window_id();
  }

  // Check target browser by space ID, then by space's profile_id, then by profile, then by "Default"
  if (!space_id.empty()) {
    target_browser = coordinator_->GetBrowserForProfileId(space_id);
    if (!target_browser && coordinator_->sidebar_model()) {
      ArcSpaceModel* space = coordinator_->sidebar_model()->GetSpace(space_id);
      if (space) {
        target_browser = coordinator_->GetBrowserForProfileId(space->profile_id());
      }
    }
  }
  if (!target_browser) {
    target_browser = coordinator_->GetBrowserForProfile(little_browser_->profile());
  }
  if (!target_browser) {
    target_browser = coordinator_->GetBrowserForProfileId("Default");
  }

  if (!target_browser || !target_browser->tab_strip_model()) {
    if (GetWidget()) GetWidget()->Close();
    return;
  }

  bool same_profile = (target_browser->profile() == little_browser_->profile());

  if (same_profile) {
    // PATH A: Zero-reload fast pointer transfer
    if (little_browser_->tab_strip_model() && little_browser_->tab_strip_model()->count() > 0) {
      std::unique_ptr<content::WebContents> contents =
          little_browser_->tab_strip_model()->DetachWebContentsAtForInsertion(0);
      if (contents) {
        content::WebContents* raw_ptr = contents.get();
        target_browser->tab_strip_model()->InsertWebContentsAt(
            target_browser->tab_strip_model()->count(),
            std::move(contents));
        coordinator_->SyncTabToSpace(raw_ptr, space_id, ArcTabType::kToday);
        was_path_a_ = true;
        is_promoted_ = true;
      }
    }
  } else {
    // PATH B: Cross-Profile NavigationEntry cloning
    GURL url_to_clone = initial_url_;
    if (web_view_ && web_view_->web_contents()) {
      url_to_clone = web_view_->web_contents()->GetVisibleURL();
    }
    auto new_contents = std::make_unique<content::WebContents>(
        url_to_clone, base::UTF8ToUTF16(url_to_clone.spec()));
    content::WebContents* raw_ptr = new_contents.get();
    target_browser->tab_strip_model()->InsertWebContentsAt(
        target_browser->tab_strip_model()->count(),
        std::move(new_contents));
    coordinator_->SyncTabToSpace(raw_ptr, space_id, ArcTabType::kToday);
    was_path_a_ = false;
    is_promoted_ = true;
  }

  if (is_promoted_ && GetWidget()) {
    GetWidget()->Close();
  }
}

}  // namespace brave
