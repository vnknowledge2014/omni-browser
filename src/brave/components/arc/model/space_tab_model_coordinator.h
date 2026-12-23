// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_MODEL_SPACE_TAB_MODEL_COORDINATOR_H_
#define BRAVE_COMPONENTS_ARC_MODEL_SPACE_TAB_MODEL_COORDINATOR_H_

#include <cstddef>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "base/functional/callback.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/observer_list.h"
#include "base/sequence_checker.h"
#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/model/arc_model_observers.h"
#include "brave/components/arc/model/arc_sidebar_model.h"
#include "brave/components/arc/storage/arc_database_types.h"

class Browser;
class Profile;

namespace content {
class WebContents;
}

namespace brave {

class ArcStorageService;
class ArcTabItem;

// Asynchronous unload negotiation and backing TabStripModel closure boundary.
// In Chromium runtime, inspects WebContents::NeedToFireBeforeUnloadOrUnloadEvents
// and closes tabs via TabStripModel::CloseWebContentsAt.
class ARC_EXPORT TabCloseDelegate {
 public:
  virtual ~TabCloseDelegate() = default;

  virtual void CanCloseTab(ArcTabItem* tab,
                           base::OnceCallback<void(bool can_close)> callback) = 0;
  virtual void CloseTab(ArcTabItem* tab) = 0;
};

// UI-thread coordinator mediating ArcSidebarModel/ArcSpaceModel reactive state,
// multi-Profile Browser instances, and asynchronous ArcStorageService persistence.
// Never touches ArcDatabase directly on the UI thread.
class ARC_EXPORT SpaceTabModelCoordinator {
 public:
  SpaceTabModelCoordinator(ArcSidebarModel* sidebar_model,
                           ArcStorageService* storage_service = nullptr);
  ~SpaceTabModelCoordinator();

  SpaceTabModelCoordinator(const SpaceTabModelCoordinator&) = delete;
  SpaceTabModelCoordinator& operator=(const SpaceTabModelCoordinator&) = delete;

  ArcSidebarModel* sidebar_model() const { return sidebar_model_.get(); }

  // Multi-Browser Profile Registration
  void RegisterBrowserForProfile(Profile* profile,
                                 Browser* browser,
                                 const std::string& profile_id = "");
  void UnregisterBrowserForProfile(Profile* profile);
  Browser* GetBrowserForProfile(Profile* profile) const;
  Browser* GetBrowserForProfileId(const std::string& profile_id) const;

  // Space Switching & Multi-Profile Browser Hot-Swapping
  void ActivateSpace(const std::string& space_id);

  // Tab Tagging (via ArcTabUserData) & Cross-Space Synchronization
  void SyncTabToSpace(content::WebContents* contents,
                      const std::string& space_id,
                      ArcTabType type);

  // Two-Phase Space Deletion Protocol:
  // Phase 1 sequentially checks beforeunload consent across all tabs in the
  // space. If any tab cancels, aborts with zero DB and zero memory changes.
  // Phase 2 closes backing WebContents, dispatches async DeleteSpace on
  // ArcStorageService, and removes the space from ArcSidebarModel.
  void RequestCloseSpace(const std::string& space_id,
                         base::OnceCallback<void(bool /*success*/)> callback,
                         TabCloseDelegate* delegate_override = nullptr);

  void SetTabCloseDelegate(TabCloseDelegate* delegate) {
    tab_close_delegate_ = delegate;
  }
  TabCloseDelegate* tab_close_delegate() const {
    return tab_close_delegate_.get();
  }

  // Auto-Archive Engine (spares active, pinned, audio-playing, and draft tabs;
  // closes backing WebContents and persists atomically via ArcStorageService)
  size_t ArchiveInactiveTodayTabs(
      base::TimeDelta threshold = base::Hours(12),
      base::Time now = base::Time::Now());

  // 1-Click Archive Recovery back to original Space (or active Space fallback)
  ArcTabItem* RestoreArchivedTab(const ArchivedItemRecord& archive_record);

  // Crash Recovery & SessionService Reconciliation
  void ReconcileRestoredTabs(
      const std::vector<content::WebContents*>& restored_tabs);

  // Window ID binding for persisting focused_space_id
  void set_window_id(const std::string& window_id) { window_id_ = window_id; }
  const std::string& window_id() const { return window_id_; }

  // Coordinator Observers (Profile swap & deletion cancellation notifications)
  void AddObserver(ArcSpaceCoordinatorObserver* observer);
  void RemoveObserver(ArcSpaceCoordinatorObserver* observer);

 private:
  struct DeletionSession;

  void CheckNextTabForClose(std::shared_ptr<DeletionSession> session);
  void OnTabCloseDecision(std::shared_ptr<DeletionSession> session,
                          bool can_close);
  void ExecutePhase2Deletion(const std::string& space_id,
                             base::OnceCallback<void(bool)> callback,
                             TabCloseDelegate* delegate);
  void CloseBackingTab(ArcTabItem* tab, TabCloseDelegate* delegate);
  SidebarItemRecord BuildSidebarRecord(const ArcTabItem& tab) const;

  raw_ptr<ArcSidebarModel> sidebar_model_ = nullptr;
  raw_ptr<ArcStorageService> storage_service_ = nullptr;
  raw_ptr<TabCloseDelegate> tab_close_delegate_ = nullptr;

  std::string window_id_;
  std::map<Profile*, raw_ptr<Browser>> profile_browsers_;
  std::map<std::string, Profile*> profile_id_to_profile_;

  base::ObserverList<ArcSpaceCoordinatorObserver> coordinator_observers_;
  SEQUENCE_CHECKER(ui_sequence_checker_);
  base::WeakPtrFactory<SpaceTabModelCoordinator> weak_ptr_factory_{this};
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_MODEL_SPACE_TAB_MODEL_COORDINATOR_H_
