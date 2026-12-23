// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/model/space_tab_model_coordinator.h"

#include <cinttypes>
#include <utility>

#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/logging.h"
#include "base/strings/stringprintf.h"
#include "base/strings/utf_string_conversions.h"
#include "base/uuid.h"
#include "brave/components/arc/model/arc_tab_user_data.h"
#include "brave/components/arc/storage/arc_storage_service.h"
#include "content/public/browser/web_contents.h"

namespace brave {

namespace {

std::string SectionForTabType(ArcTabType type) {
  switch (type) {
    case ArcTabType::kTopApp:
      return "top_apps";
    case ArcTabType::kPinned:
      return "pinned";
    case ArcTabType::kToday:
      return "unpinned";
  }
  return "unpinned";
}

std::string MuteStatusToString(ArcMuteStatus status) {
  switch (status) {
    case ArcMuteStatus::kAllowAudio:
      return "allowAudio";
    case ArcMuteStatus::kMuted:
      return "muted";
    case ArcMuteStatus::kPlaying:
      return "playing";
  }
  return "allowAudio";
}

}  // namespace

struct SpaceTabModelCoordinator::DeletionSession {
  std::string space_id;
  std::vector<ArcTabItem*> tabs;
  size_t current_index = 0;
  base::OnceCallback<void(bool)> callback;
  raw_ptr<TabCloseDelegate> delegate = nullptr;
  bool aborted = false;
};

SpaceTabModelCoordinator::SpaceTabModelCoordinator(
    ArcSidebarModel* sidebar_model,
    ArcStorageService* storage_service)
    : sidebar_model_(sidebar_model), storage_service_(storage_service) {
  DCHECK(sidebar_model_);
}

SpaceTabModelCoordinator::~SpaceTabModelCoordinator() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
}

void SpaceTabModelCoordinator::RegisterBrowserForProfile(
    Profile* profile,
    Browser* browser,
    const std::string& profile_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  DCHECK(profile);
  DCHECK(browser);
  profile_browsers_[profile] = browser;
  if (!profile_id.empty()) {
    profile_id_to_profile_[profile_id] = profile;
  }
}

void SpaceTabModelCoordinator::UnregisterBrowserForProfile(Profile* profile) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  profile_browsers_.erase(profile);
  for (auto it = profile_id_to_profile_.begin();
       it != profile_id_to_profile_.end();) {
    if (it->second == profile) {
      it = profile_id_to_profile_.erase(it);
    } else {
      ++it;
    }
  }
}

Browser* SpaceTabModelCoordinator::GetBrowserForProfile(
    Profile* profile) const {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  auto it = profile_browsers_.find(profile);
  if (it != profile_browsers_.end()) {
    return it->second.get();
  }
  return nullptr;
}

Browser* SpaceTabModelCoordinator::GetBrowserForProfileId(
    const std::string& profile_id) const {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  auto prof_it = profile_id_to_profile_.find(profile_id);
  if (prof_it == profile_id_to_profile_.end()) {
    return nullptr;
  }
  return GetBrowserForProfile(prof_it->second);
}

void SpaceTabModelCoordinator::ActivateSpace(const std::string& space_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  ArcSpaceModel* target_space = sidebar_model_->GetSpace(space_id);
  if (!target_space) {
    return;
  }

  const ArcSpaceModel* previous_space = sidebar_model_->GetActiveSpace();
  const std::string old_profile_id =
      previous_space ? previous_space->profile_id() : "";
  const std::string new_profile_id = target_space->profile_id();

  sidebar_model_->SetActiveSpace(space_id);

  if (old_profile_id != new_profile_id) {
    Browser* target_browser = GetBrowserForProfileId(new_profile_id);
    for (auto& observer : coordinator_observers_) {
      observer.OnProfileBrowserSwapRequested(space_id, old_profile_id,
                                             new_profile_id, target_browser);
    }
  }

  if (storage_service_ && !window_id_.empty()) {
    WindowStateRecord win_state;
    win_state.window_id = window_id_;
    win_state.focused_space_id = space_id;
    win_state.sidebar_width = sidebar_model_->sidebar_width();
    switch (sidebar_model_->sidebar_mode()) {
      case ArcSidebarMode::kAnchored:
        win_state.sidebar_mode = "anchored";
        break;
      case ArcSidebarMode::kFloating:
        win_state.sidebar_mode = "floating";
        break;
      case ArcSidebarMode::kHidden:
        win_state.sidebar_mode = "hidden";
        break;
    }
    storage_service_->UpsertWindowState(win_state, base::DoNothing());
  }
}

void SpaceTabModelCoordinator::SyncTabToSpace(content::WebContents* contents,
                                              const std::string& space_id,
                                              ArcTabType type) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  if (!contents) {
    return;
  }
  ArcSpaceModel* target_space = sidebar_model_->GetSpace(space_id);
  if (!target_space) {
    return;
  }

  ArcTabUserData* user_data = ArcTabUserData::FromWebContents(contents);
  if (user_data) {
    const std::string old_space_id = user_data->space_id();
    const std::string tab_id = user_data->tab_id();
    ArcTabItem* updated_ptr = nullptr;

    if (old_space_id != space_id) {
      ArcSpaceModel* old_space = sidebar_model_->GetSpace(old_space_id);
      if (old_space) {
        std::unique_ptr<ArcTabItem> moved_item = old_space->RemoveTab(tab_id);
        if (moved_item) {
          moved_item->set_space_id(space_id);
          moved_item->set_profile_id(target_space->profile_id());
          moved_item->set_type(type);
          moved_item->Touch();
          updated_ptr = moved_item.get();
          if (type == ArcTabType::kPinned) {
            target_space->AddPinnedTab(std::move(moved_item));
          } else {
            target_space->AddTodayTab(std::move(moved_item));
          }
        }
      }
    } else {
      ArcTabItem* existing = target_space->FindTab(tab_id);
      if (existing) {
        if (type == ArcTabType::kPinned &&
            existing->type() == ArcTabType::kToday) {
          target_space->PinTab(tab_id);
        } else if (type == ArcTabType::kToday &&
                   existing->type() == ArcTabType::kPinned) {
          target_space->UnpinTab(tab_id);
        }
        existing->Touch();
        updated_ptr = target_space->FindTab(tab_id);
      }
    }

    user_data->set_space_id(space_id);
    user_data->set_type(type);

    if (storage_service_ && updated_ptr) {
      storage_service_->UpdateSidebarItem(BuildSidebarRecord(*updated_ptr),
                                          base::DoNothing());
    }
    return;
  }

  // Newly observed WebContents: generate UUID, attach UserData, insert model & DB.
  const std::string item_id =
      base::Uuid::GenerateRandomV4().AsLowercaseString();
  ArcTabUserData::Attach(contents, item_id, space_id, type);

  const GURL url = contents->GetVisibleURL();
  std::string title = base::UTF16ToUTF8(contents->GetTitle());
  if (title.empty()) {
    title = url.spec();
  }

  auto new_item = std::make_unique<ArcTabItem>(
      item_id, space_id, target_space->profile_id(), type, url, title);
  new_item->SetWebContents(contents);
  const ArcTabItem* persisted_ptr = new_item.get();

  if (type == ArcTabType::kTopApp) {
    sidebar_model_->AddTopApp(target_space->profile_id(), std::move(new_item));
  } else if (type == ArcTabType::kPinned) {
    target_space->AddPinnedTab(std::move(new_item));
  } else {
    target_space->AddTodayTab(std::move(new_item));
  }

  if (storage_service_ && persisted_ptr) {
    storage_service_->InsertSidebarItem(BuildSidebarRecord(*persisted_ptr),
                                        base::DoNothing());
  }
}

void SpaceTabModelCoordinator::RequestCloseSpace(
    const std::string& space_id,
    base::OnceCallback<void(bool)> callback,
    TabCloseDelegate* delegate_override) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  ArcSpaceModel* space = sidebar_model_->GetSpace(space_id);
  if (!space) {
    std::move(callback).Run(false);
    return;
  }

  TabCloseDelegate* delegate =
      delegate_override ? delegate_override : tab_close_delegate_.get();

  auto session = std::make_shared<DeletionSession>();
  session->space_id = space_id;
  session->callback = std::move(callback);
  session->delegate = delegate;

  for (const auto& item : space->pinned_items()) {
    session->tabs.push_back(item.get());
  }
  for (const auto& item : space->today_tabs()) {
    session->tabs.push_back(item.get());
  }

  if (session->tabs.empty()) {
    ExecutePhase2Deletion(space_id, std::move(session->callback), delegate);
    return;
  }

  CheckNextTabForClose(session);
}

void SpaceTabModelCoordinator::CheckNextTabForClose(
    std::shared_ptr<DeletionSession> session) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  if (session->aborted) {
    return;
  }

  if (session->current_index >= session->tabs.size()) {
    ExecutePhase2Deletion(session->space_id, std::move(session->callback),
                          session->delegate);
    return;
  }

  ArcTabItem* tab = session->tabs[session->current_index++];
  if (session->delegate) {
    session->delegate->CanCloseTab(
        tab, base::BindOnce(&SpaceTabModelCoordinator::OnTabCloseDecision,
                            weak_ptr_factory_.GetWeakPtr(), session));
    return;
  }

  // Default fallback when no UI delegate is attached: veto closure if the tab
  // holds unsaved form/rich-text drafts or an active beforeunload handler.
  bool can_close = !tab->has_unsaved_draft();
  if (can_close && tab->web_contents() &&
      tab->web_contents()->NeedToFireBeforeUnloadOrUnloadEvents()) {
    can_close = false;
  }
  OnTabCloseDecision(std::move(session), can_close);
}

void SpaceTabModelCoordinator::OnTabCloseDecision(
    std::shared_ptr<DeletionSession> session,
    bool can_close) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  if (!can_close) {
    session->aborted = true;
    for (auto& observer : coordinator_observers_) {
      observer.OnSpaceDeletionCancelled(session->space_id);
    }
    std::move(session->callback).Run(false);
    return;
  }
  CheckNextTabForClose(std::move(session));
}

void SpaceTabModelCoordinator::ExecutePhase2Deletion(
    const std::string& space_id,
    base::OnceCallback<void(bool)> callback,
    TabCloseDelegate* delegate) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  ArcSpaceModel* space = sidebar_model_->GetSpace(space_id);
  if (!space) {
    std::move(callback).Run(false);
    return;
  }

  for (const auto& item : space->pinned_items()) {
    CloseBackingTab(item.get(), delegate);
  }
  for (const auto& item : space->today_tabs()) {
    CloseBackingTab(item.get(), delegate);
  }

  if (storage_service_) {
    storage_service_->DeleteSpace(space_id, base::DoNothing());
  }

  sidebar_model_->RemoveSpace(space_id);
  std::move(callback).Run(true);
}

size_t SpaceTabModelCoordinator::ArchiveInactiveTodayTabs(
    base::TimeDelta threshold,
    base::Time now) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  size_t total_archived = 0;

  for (const auto& space : sidebar_model_->spaces()) {
    std::vector<ArcTabItem*> expired =
        space->GetExpiredTodayTabs(threshold, now);
    if (expired.empty()) {
      continue;
    }

    size_t space_archived = 0;
    for (ArcTabItem* tab : expired) {
      // Defense-in-depth immunity check before closing or archiving
      if (tab->type() != ArcTabType::kToday ||
          tab->id() == space->active_tab_id() ||
          tab->mute_status() == ArcMuteStatus::kPlaying ||
          tab->has_unsaved_draft()) {
        continue;
      }

      CloseBackingTab(tab, tab_close_delegate_.get());

      if (storage_service_) {
        ArchivedItemRecord archive;
        archive.archive_id = base::StringPrintf(
            "arch_%s_%" PRId64, tab->id().c_str(),
            static_cast<int64_t>(now.InMillisecondsSinceUnixEpoch()));
        archive.space_id = space->space_id();
        archive.item_id = tab->id();
        archive.url = tab->url().spec();
        archive.title = tab->title();
        archive.reason = "auto";
        archive.created_at = tab->created_at();
        archive.archived_at = now;
        archive.item_snapshot_json = "{}";

        storage_service_->ArchiveTodayTab(archive, base::DoNothing());
      }

      space->RemoveTab(tab->id());
      space_archived++;
      total_archived++;
    }

    if (space_archived > 0) {
      sidebar_model_->NotifyTodayTabsArchived(space->space_id(),
                                              space_archived);
    }
  }

  return total_archived;
}

ArcTabItem* SpaceTabModelCoordinator::RestoreArchivedTab(
    const ArchivedItemRecord& archive_record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  ArcSpaceModel* target_space =
      sidebar_model_->GetSpace(archive_record.space_id);
  if (!target_space) {
    target_space = sidebar_model_->GetActiveSpace();
  }
  if (!target_space) {
    return nullptr;
  }

  auto restored = std::make_unique<ArcTabItem>(
      archive_record.item_id, target_space->space_id(),
      target_space->profile_id(), ArcTabType::kToday, GURL(archive_record.url),
      archive_record.title);
  restored->Touch(base::Time::Now());

  ArcTabItem* restored_ptr = restored.get();
  target_space->AddTodayTab(std::move(restored));

  if (storage_service_) {
    storage_service_->RestoreArchivedTab(archive_record.archive_id,
                                         BuildSidebarRecord(*restored_ptr),
                                         base::DoNothing());
  }

  return restored_ptr;
}

void SpaceTabModelCoordinator::ReconcileRestoredTabs(
    const std::vector<content::WebContents*>& restored_tabs) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  for (content::WebContents* contents : restored_tabs) {
    if (!contents) {
      continue;
    }

    ArcTabUserData* user_data = ArcTabUserData::FromWebContents(contents);
    std::string matched_space_id = user_data ? user_data->space_id() : "";
    ArcTabItem* matched_item = nullptr;

    if (user_data && !user_data->tab_id().empty() &&
        !matched_space_id.empty()) {
      if (ArcSpaceModel* space = sidebar_model_->GetSpace(matched_space_id)) {
        matched_item = space->FindTab(user_data->tab_id());
      }
    }

    if (!matched_item) {
      const GURL restored_url = contents->GetVisibleURL();
      for (const auto& space : sidebar_model_->spaces()) {
        for (const auto& item : space->today_tabs()) {
          if (item->web_contents() == nullptr && item->url() == restored_url) {
            matched_item = item.get();
            matched_space_id = space->space_id();
            break;
          }
        }
        if (matched_item) {
          break;
        }
        for (const auto& item : space->pinned_items()) {
          if (item->web_contents() == nullptr && item->url() == restored_url) {
            matched_item = item.get();
            matched_space_id = space->space_id();
            break;
          }
        }
        if (matched_item) {
          break;
        }
      }
    }

    if (matched_item) {
      matched_item->SetWebContents(contents);
      matched_item->Touch(base::Time::Now());
      ArcTabUserData::Attach(contents, matched_item->id(), matched_space_id,
                             matched_item->type());
    } else if (ArcSpaceModel* active_space = sidebar_model_->GetActiveSpace()) {
      SyncTabToSpace(contents, active_space->space_id(), ArcTabType::kToday);
    }
  }
}

void SpaceTabModelCoordinator::AddObserver(
    ArcSpaceCoordinatorObserver* observer) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  coordinator_observers_.AddObserver(observer);
}

void SpaceTabModelCoordinator::RemoveObserver(
    ArcSpaceCoordinatorObserver* observer) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(ui_sequence_checker_);
  coordinator_observers_.RemoveObserver(observer);
}

void SpaceTabModelCoordinator::CloseBackingTab(ArcTabItem* tab,
                                               TabCloseDelegate* delegate) {
  if (!tab) {
    return;
  }
  if (delegate) {
    delegate->CloseTab(tab);
  }
  tab->SetWebContents(nullptr);
}

SidebarItemRecord SpaceTabModelCoordinator::BuildSidebarRecord(
    const ArcTabItem& tab) const {
  SidebarItemRecord record;
  record.item_id = tab.id();
  if (tab.type() != ArcTabType::kTopApp && !tab.space_id().empty()) {
    record.space_id = tab.space_id();
  }
  if (!tab.profile_id().empty()) {
    record.profile_id = tab.profile_id();
  }
  if (!tab.parent_id().empty()) {
    record.parent_id = tab.parent_id();
  }
  record.item_type = "tab";
  record.section = SectionForTabType(tab.type());
  record.title = tab.title();
  record.url = tab.url().spec();
  if (!tab.saved_title().empty()) {
    record.saved_title = tab.saved_title();
  }
  record.mute_status = MuteStatusToString(tab.mute_status());
  record.sort_order = tab.sort_order();
  record.is_unread = tab.is_unread();
  record.time_last_active = tab.time_last_active();
  record.created_at = tab.created_at();
  if (tab.chromium_session_id().has_value()) {
    record.chromium_session_id = *tab.chromium_session_id();
  }
  return record;
}

}  // namespace brave
