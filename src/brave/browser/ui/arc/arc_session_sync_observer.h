// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_ARC_ARC_SESSION_SYNC_OBSERVER_H_
#define BRAVE_BROWSER_UI_ARC_ARC_SESSION_SYNC_OBSERVER_H_

#include <cstddef>
#include <string>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/model/space_tab_model_coordinator.h"
#include "content/public/browser/web_contents.h"
#include "ui/views/widget.h"

namespace brave {

class ArcStorageService;

// Lossless bidirectional bridge between Chromium's TabStripModel /
// BraveSessionServiceSync and Re-Arc's SpaceTabModelCoordinator + SQLite store.
class ARC_EXPORT ArcSessionSyncObserver : public TabStripModelObserver {
 public:
  ArcSessionSyncObserver(Browser* browser,
                         const std::string& default_space_id,
                         SpaceTabModelCoordinator* coordinator,
                         ArcStorageService* storage_service = nullptr);
  ~ArcSessionSyncObserver() override;

  ArcSessionSyncObserver(const ArcSessionSyncObserver&) = delete;
  ArcSessionSyncObserver& operator=(const ArcSessionSyncObserver&) = delete;

  // TabStripModelObserver
  void OnTabInsertedAt(int index,
                       content::WebContents* contents,
                       bool foreground) override;
  void OnTabClosingAt(int index,
                      content::WebContents* contents) override;
  void OnActiveTabChanged(int old_index,
                          int new_index,
                          content::WebContents* new_contents) override;

  // Reconciles all tabs restored by Chromium SessionService after crash/restart
  // against persisted ArcTabUserData / arc_state.db records.
  size_t SyncRestoredSession();

  void set_suppress_sync(bool suppress) { suppress_sync_ = suppress; }
  bool suppress_sync() const { return suppress_sync_; }

  size_t synced_insert_count() const { return synced_insert_count_; }
  size_t synced_close_count() const { return synced_close_count_; }
  size_t synced_activation_count() const { return synced_activation_count_; }

 private:
  std::string ResolveTargetSpaceId() const;

  raw_ptr<Browser> browser_ = nullptr;
  std::string default_space_id_;
  raw_ptr<SpaceTabModelCoordinator> coordinator_ = nullptr;
  raw_ptr<ArcStorageService> storage_service_ = nullptr;
  bool suppress_sync_ = false;

  size_t synced_insert_count_ = 0;
  size_t synced_close_count_ = 0;
  size_t synced_activation_count_ = 0;
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_ARC_ARC_SESSION_SYNC_OBSERVER_H_
