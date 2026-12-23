// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_STORAGE_ARC_STORAGE_SERVICE_H_
#define BRAVE_COMPONENTS_ARC_STORAGE_ARC_STORAGE_SERVICE_H_

#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "base/files/file_path.h"
#include "base/functional/callback.h"
#include "base/memory/scoped_refptr.h"
#include "base/task/sequenced_task_runner.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/storage/arc_database.h"
#include "components/keyed_service/core/keyed_service.h"

namespace brave {

class ARC_EXPORT ArcStorageService : public KeyedService {
 public:
  using ProfilesCallback = base::OnceCallback<void(std::vector<ProfileRecord>)>;
  using SpacesCallback = base::OnceCallback<void(std::vector<SpaceRecord>)>;
  using BoolCallback = base::OnceCallback<void(bool)>;
  using DecayCallback = base::OnceCallback<void(std::vector<SidebarItemRecord>)>;
  using ItemsCallback = base::OnceCallback<void(std::vector<SidebarItemRecord>)>;
  using ArchivedItemsCallback = base::OnceCallback<void(std::vector<ArchivedItemRecord>)>;
  using WindowStateCallback = base::OnceCallback<void(std::optional<WindowStateRecord>)>;
  using BoostCallback = base::OnceCallback<void(std::optional<BoostRecord>)>;
  using BoostsCallback = base::OnceCallback<void(std::vector<BoostRecord>)>;

  ArcStorageService(const base::FilePath& db_path,
                    scoped_refptr<base::SequencedTaskRunner> db_task_runner);
  ~ArcStorageService() override;

  ArcStorageService(const ArcStorageService&) = delete;
  ArcStorageService& operator=(const ArcStorageService&) = delete;

  // Asynchronous API surface called strictly from the UI Thread
  void InsertProfile(const ProfileRecord& record, BoolCallback callback);
  void GetAllProfiles(ProfilesCallback callback);

  void GetAllSpaces(SpacesCallback callback);
  void InsertSpace(const SpaceRecord& record, BoolCallback callback);
  void UpdateSpace(const SpaceRecord& record, BoolCallback callback);
  void DeleteSpace(const std::string& space_id, BoolCallback callback);

  void QueryDecayedTabs(base::Time cutoff, DecayCallback callback);
  void InsertSidebarItem(const SidebarItemRecord& record, BoolCallback callback);
  void UpdateSidebarItem(const SidebarItemRecord& record, BoolCallback callback);
  void GetItemsForSpace(const std::string& space_id, ItemsCallback callback);
  void DeleteSidebarItem(const std::string& item_id, BoolCallback callback);

  void ArchiveTodayTab(const ArchivedItemRecord& record, BoolCallback callback);
  void RestoreArchivedTab(const std::string& archive_id,
                          const SidebarItemRecord& restored_item,
                          BoolCallback callback);
  void GetArchivedItemsForSpace(const std::string& space_id,
                                int limit,
                                int offset,
                                ArchivedItemsCallback callback);
  void SearchArchivedItems(const std::string& query,
                           int limit,
                           ArchivedItemsCallback callback);

  void UpsertWindowState(const WindowStateRecord& record, BoolCallback callback);
  void GetWindowState(const std::string& window_id, WindowStateCallback callback);

  // Boosts 2.0 Async CRUD
  void InsertBoost(const BoostRecord& record, BoolCallback callback);
  void UpdateBoost(const BoostRecord& record, BoolCallback callback);
  void ToggleBoost(const std::string& boost_id,
                   bool is_active,
                   BoolCallback callback);
  void GetBoost(const std::string& boost_id, BoostCallback callback);
  void GetBoostsForSpace(const std::string& space_id, BoostsCallback callback);
  void GetBoostsForDomain(const std::string& domain_pattern,
                          BoostsCallback callback);
  void GetAllBoosts(BoostsCallback callback);
  void DeleteBoost(const std::string& boost_id, BoolCallback callback);

  //Synchronously posts a barrier onto db_task_runner_ and runs `on_flushed`
  // once all previously queued DB operations have completed.
  void FlushForTesting(base::OnceClosure on_flushed);

 private:
  scoped_refptr<base::SequencedTaskRunner> db_task_runner_;
  std::unique_ptr<ArcDatabase> db_backend_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_STORAGE_ARC_STORAGE_SERVICE_H_
