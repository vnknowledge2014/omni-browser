// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/arc/arc_session_sync_observer.h"

#include "base/functional/callback_helpers.h"
#include "brave/components/arc/model/arc_sidebar_model.h"
#include "brave/components/arc/model/arc_space_model.h"
#include "brave/components/arc/model/arc_tab_user_data.h"
#include "brave/components/arc/storage/arc_storage_service.h"

namespace brave {

ArcSessionSyncObserver::ArcSessionSyncObserver(
    Browser* browser,
    const std::string& default_space_id,
    SpaceTabModelCoordinator* coordinator,
    ArcStorageService* storage_service)
    : browser_(browser),
      default_space_id_(default_space_id),
      coordinator_(coordinator),
      storage_service_(storage_service) {
  if (browser_ && browser_->tab_strip_model()) {
    browser_->tab_strip_model()->AddObserver(this);
  }
}

ArcSessionSyncObserver::~ArcSessionSyncObserver() {
  if (browser_ && browser_->tab_strip_model()) {
    browser_->tab_strip_model()->RemoveObserver(this);
  }
}

std::string ArcSessionSyncObserver::ResolveTargetSpaceId() const {
  if (coordinator_ && coordinator_->sidebar_model()) {
    ArcSidebarModel* model = coordinator_->sidebar_model();
    if (!default_space_id_.empty() && model->GetSpace(default_space_id_)) {
      return default_space_id_;
    }
    if (ArcSpaceModel* active = model->GetActiveSpace()) {
      return active->space_id();
    }
    if (!model->spaces().empty() && model->spaces().front()) {
      return model->spaces().front()->space_id();
    }
  }
  return default_space_id_;
}

void ArcSessionSyncObserver::OnTabInsertedAt(int /*index*/,
                                             content::WebContents* contents,
                                             bool foreground) {
  if (suppress_sync_ || !contents || !coordinator_) {
    return;
  }

  std::string space_id = ResolveTargetSpaceId();
  if (space_id.empty()) {
    return;
  }

  coordinator_->SyncTabToSpace(contents, space_id, ArcTabType::kToday);
  synced_insert_count_++;

  if (foreground && coordinator_->sidebar_model()) {
    if (auto* tag = ArcTabUserData::FromWebContents(contents)) {
      if (ArcSpaceModel* space = coordinator_->sidebar_model()->GetSpace(tag->space_id())) {
        space->SetActiveTab(tag->tab_id());
      }
    }
  }
}

void ArcSessionSyncObserver::OnTabClosingAt(int /*index*/,
                                            content::WebContents* contents) {
  if (suppress_sync_ || !contents || !coordinator_ || !coordinator_->sidebar_model()) {
    return;
  }

  auto* tag = ArcTabUserData::FromWebContents(contents);
  if (!tag) {
    return;
  }

  const std::string item_id = tag->tab_id();
  const std::string space_id = tag->space_id();

  if (ArcSpaceModel* space = coordinator_->sidebar_model()->GetSpace(space_id)) {
    if (ArcTabItem* existing = space->FindTab(item_id)) {
      existing->SetWebContents(nullptr);
      if (existing->type() == ArcTabType::kToday) {
        space->RemoveTab(item_id);
        if (storage_service_) {
          storage_service_->DeleteSidebarItem(item_id, base::DoNothing());
        }
      }
      synced_close_count_++;
    }
  }
}

void ArcSessionSyncObserver::OnActiveTabChanged(int /*old_index*/,
                                                int /*new_index*/,
                                                content::WebContents* new_contents) {
  if (suppress_sync_ || !new_contents || !coordinator_ || !coordinator_->sidebar_model()) {
    return;
  }

  if (auto* tag = ArcTabUserData::FromWebContents(new_contents)) {
    if (ArcSpaceModel* space = coordinator_->sidebar_model()->GetSpace(tag->space_id())) {
      space->SetActiveTab(tag->tab_id());
      synced_activation_count_++;
    }
  }
}

size_t ArcSessionSyncObserver::SyncRestoredSession() {
  if (!browser_ || !browser_->tab_strip_model() || !coordinator_) {
    return 0;
  }

  std::vector<content::WebContents*> restored_tabs;
  TabStripModel* tsm = browser_->tab_strip_model();
  restored_tabs.reserve(static_cast<size_t>(tsm->count()));
  for (int i = 0; i < tsm->count(); ++i) {
    if (content::WebContents* wc = tsm->GetWebContentsAt(i)) {
      restored_tabs.push_back(wc);
    }
  }

  coordinator_->ReconcileRestoredTabs(restored_tabs);
  return restored_tabs.size();
}

}  // namespace brave
