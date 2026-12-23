// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_ARC_ARC_LIBRARY_DRAWER_VIEW_H_
#define BRAVE_BROWSER_UI_ARC_ARC_LIBRARY_DRAWER_VIEW_H_

#include <memory>
#include <string>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/storage/arc_database_types.h"
#include "ui/views/button.h"
#include "ui/views/textfield.h"
#include "ui/views/view.h"

namespace brave {

class SpaceTabModelCoordinator;
class ArcStorageService;

enum class LibraryTab {
  kMedia,
  kDownloads,
  kSpaces,
  kArchive
};

class ARC_EXPORT ArcLibraryDrawerView : public views::View {
 public:
  ArcLibraryDrawerView(SpaceTabModelCoordinator* coordinator,
                       ArcStorageService* storage_service);
  ~ArcLibraryDrawerView() override = default;

  void SetActiveTab(LibraryTab tab);
  LibraryTab active_tab() const { return active_tab_; }

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

  // Archive Management & Recovery
  void AddArchivedItem(ArchivedItemRecord item);
  void SearchArchive(const std::string& query);
  bool RestoreArchivedItem(const std::string& archive_id);

  const std::vector<ArchivedItemRecord>& cached_archived_items() const {
    return cached_archived_items_;
  }
  const std::vector<ArchivedItemRecord>& filtered_archived_items() const {
    return filtered_archived_items_;
  }
  bool was_restored() const { return was_restored_; }
  const std::string& last_restored_id() const { return last_restored_id_; }

  views::Button* media_tab_btn() const { return media_tab_btn_; }
  views::Button* downloads_tab_btn() const { return downloads_tab_btn_; }
  views::Button* spaces_tab_btn() const { return spaces_tab_btn_; }
  views::Button* archive_tab_btn() const { return archive_tab_btn_; }
  views::Textfield* search_field() const { return search_field_; }

 private:
  void RebuildContent();

  raw_ptr<SpaceTabModelCoordinator> coordinator_ = nullptr;
  raw_ptr<ArcStorageService> storage_service_ = nullptr;
  LibraryTab active_tab_ = LibraryTab::kArchive;

  // Tab switcher buttons
  raw_ptr<views::Button> media_tab_btn_ = nullptr;
  raw_ptr<views::Button> downloads_tab_btn_ = nullptr;
  raw_ptr<views::Button> spaces_tab_btn_ = nullptr;
  raw_ptr<views::Button> archive_tab_btn_ = nullptr;

  raw_ptr<views::Textfield> search_field_ = nullptr;
  raw_ptr<views::View> content_area_ = nullptr;
  std::vector<views::Button*> item_buttons_;

  std::vector<ArchivedItemRecord> cached_archived_items_;
  std::vector<ArchivedItemRecord> filtered_archived_items_;
  bool was_restored_ = false;
  std::string last_restored_id_;
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_ARC_ARC_LIBRARY_DRAWER_VIEW_H_
