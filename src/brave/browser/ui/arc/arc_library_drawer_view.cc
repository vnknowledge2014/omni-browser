// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/arc/arc_library_drawer_view.h"

#include <algorithm>
#include <utility>

#include "brave/components/arc/model/space_tab_model_coordinator.h"

namespace brave {

namespace {

std::string ToLower(std::string s) {
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) {
    return std::tolower(c);
  });
  return s;
}

}  // namespace

ArcLibraryDrawerView::ArcLibraryDrawerView(
    SpaceTabModelCoordinator* coordinator,
    ArcStorageService* storage_service)
    : coordinator_(coordinator), storage_service_(storage_service) {
  // Navigation Bar (4 Tabs)
  media_tab_btn_ = AddChildView(
      std::make_unique<views::Button>([this]() { SetActiveTab(LibraryTab::kMedia); }));
  media_tab_btn_->SetText("Media");

  downloads_tab_btn_ = AddChildView(
      std::make_unique<views::Button>([this]() { SetActiveTab(LibraryTab::kDownloads); }));
  downloads_tab_btn_->SetText("Downloads");

  spaces_tab_btn_ = AddChildView(
      std::make_unique<views::Button>([this]() { SetActiveTab(LibraryTab::kSpaces); }));
  spaces_tab_btn_->SetText("Spaces");

  archive_tab_btn_ = AddChildView(
      std::make_unique<views::Button>([this]() { SetActiveTab(LibraryTab::kArchive); }));
  archive_tab_btn_->SetText("Archive");

  // Search Field
  search_field_ = AddChildView(std::make_unique<views::Textfield>());
  search_field_->SetPlaceholderText("Search archive...");

  // Content Area
  content_area_ = AddChildView(std::make_unique<views::View>());

  RebuildContent();
}

void ArcLibraryDrawerView::SetActiveTab(LibraryTab tab) {
  active_tab_ = tab;
  RebuildContent();
}

void ArcLibraryDrawerView::AddArchivedItem(ArchivedItemRecord item) {
  cached_archived_items_.push_back(std::move(item));
  SearchArchive(search_field_ ? search_field_->GetText() : "");
}

void ArcLibraryDrawerView::SearchArchive(const std::string& query) {
  filtered_archived_items_.clear();
  std::string lower_query = ToLower(query);

  for (const auto& item : cached_archived_items_) {
    if (lower_query.empty() ||
        ToLower(item.title).find(lower_query) != std::string::npos ||
        ToLower(item.url).find(lower_query) != std::string::npos) {
      filtered_archived_items_.push_back(item);
    }
  }

  RebuildContent();
}

bool ArcLibraryDrawerView::RestoreArchivedItem(const std::string& archive_id) {
  for (auto it = cached_archived_items_.begin(); it != cached_archived_items_.end(); ++it) {
    if (it->archive_id == archive_id) {
      ArchivedItemRecord rec = *it;
      cached_archived_items_.erase(it);
      was_restored_ = true;
      last_restored_id_ = archive_id;

      if (coordinator_) {
        coordinator_->RestoreArchivedTab(rec);
      }

      SearchArchive(search_field_ ? search_field_->GetText() : "");
      return true;
    }
  }
  return false;
}

void ArcLibraryDrawerView::RebuildContent() {
  for (auto* btn : item_buttons_) {
    (void)content_area_->RemoveChildViewT(btn);
  }
  item_buttons_.clear();

  if (active_tab_ == LibraryTab::kArchive) {
    search_field_->SetVisible(true);
    for (const auto& item : filtered_archived_items_) {
      std::string id = item.archive_id;
      std::string title = item.title.empty() ? item.url : item.title;
      auto btn = std::make_unique<views::Button>([this, id]() {
        RestoreArchivedItem(id);
      });
      btn->SetText("Restore: " + title);
      item_buttons_.push_back(content_area_->AddChildView(std::move(btn)));
    }
  } else {
    search_field_->SetVisible(false);
    std::string placeholder_text;
    switch (active_tab_) {
      case LibraryTab::kMedia: placeholder_text = "Screenshots & Captures (Media)"; break;
      case LibraryTab::kDownloads: placeholder_text = "Downloads History"; break;
      case LibraryTab::kSpaces: placeholder_text = "All Spaces Overview"; break;
      default: break;
    }
    auto btn = std::make_unique<views::Button>(base::RepeatingClosure{});
    btn->SetText(placeholder_text);
    item_buttons_.push_back(content_area_->AddChildView(std::move(btn)));
  }

  DeprecatedLayoutImmediately();
}

void ArcLibraryDrawerView::Layout(PassKey) {
  int w = width();
  int h = height();

  int tab_w = 70;
  int tab_h = 28;
  int pad = 8;

  media_tab_btn_->SetBounds(pad, pad, tab_w, tab_h);
  downloads_tab_btn_->SetBounds(pad + tab_w + 4, pad, tab_w, tab_h);
  spaces_tab_btn_->SetBounds(pad + (tab_w + 4) * 2, pad, tab_w, tab_h);
  archive_tab_btn_->SetBounds(pad + (tab_w + 4) * 3, pad, tab_w, tab_h);

  int y = pad + tab_h + 8;
  if (search_field_->GetVisible()) {
    search_field_->SetBounds(pad, y, std::max(0, w - 2 * pad), 32);
    y += 32 + 8;
  }

  int content_h = std::max(0, h - y - pad);
  content_area_->SetBounds(pad, y, std::max(0, w - 2 * pad), content_h);

  // Layout items inside content area
  int item_y = 0;
  int item_h = 32;
  for (auto* btn : item_buttons_) {
    btn->SetBounds(0, item_y, content_area_->width(), item_h);
    item_y += item_h + 4;
  }
}

gfx::Size ArcLibraryDrawerView::GetPreferredSize() const {
  return gfx::Size(360, 500);
}

}  // namespace brave
