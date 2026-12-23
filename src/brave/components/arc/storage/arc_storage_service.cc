// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/storage/arc_storage_service.h"

#include <utility>

#include "base/functional/bind.h"
#include "base/task/task_runner_util.h"

namespace brave {

ArcStorageService::ArcStorageService(
    const base::FilePath& db_path,
    scoped_refptr<base::SequencedTaskRunner> db_task_runner)
    : db_task_runner_(std::move(db_task_runner)),
      db_backend_(std::make_unique<ArcDatabase>()) {
  db_task_runner_->PostTask(
      FROM_HERE,
      base::BindOnce(
          [](ArcDatabase* db, base::FilePath path) { db->Init(path); },
          base::Unretained(db_backend_.get()), db_path));
}

ArcStorageService::~ArcStorageService() {
  db_task_runner_->DeleteSoon(FROM_HERE, std::move(db_backend_));
}

void ArcStorageService::InsertProfile(const ProfileRecord& record,
                                      BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::InsertProfile,
                     base::Unretained(db_backend_.get()), record),
      std::move(callback));
}

void ArcStorageService::GetAllProfiles(ProfilesCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::GetAllProfiles,
                     base::Unretained(db_backend_.get())),
      std::move(callback));
}

void ArcStorageService::GetAllSpaces(SpacesCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::GetAllSpaces,
                     base::Unretained(db_backend_.get())),
      std::move(callback));
}

void ArcStorageService::InsertSpace(const SpaceRecord& record,
                                    BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::InsertSpace,
                     base::Unretained(db_backend_.get()), record),
      std::move(callback));
}

void ArcStorageService::UpdateSpace(const SpaceRecord& record,
                                    BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::UpdateSpace,
                     base::Unretained(db_backend_.get()), record),
      std::move(callback));
}

void ArcStorageService::DeleteSpace(const std::string& space_id,
                                    BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::DeleteSpace,
                     base::Unretained(db_backend_.get()), space_id),
      std::move(callback));
}

void ArcStorageService::QueryDecayedTabs(base::Time cutoff,
                                         DecayCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::GetDecayedTodayTabs,
                     base::Unretained(db_backend_.get()), cutoff),
      std::move(callback));
}

void ArcStorageService::InsertSidebarItem(const SidebarItemRecord& record,
                                          BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::InsertSidebarItem,
                     base::Unretained(db_backend_.get()), record),
      std::move(callback));
}

void ArcStorageService::UpdateSidebarItem(const SidebarItemRecord& record,
                                          BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::UpdateSidebarItem,
                     base::Unretained(db_backend_.get()), record),
      std::move(callback));
}

void ArcStorageService::GetItemsForSpace(const std::string& space_id,
                                         ItemsCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::GetItemsForSpace,
                     base::Unretained(db_backend_.get()), space_id),
      std::move(callback));
}

void ArcStorageService::DeleteSidebarItem(const std::string& item_id,
                                          BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::DeleteSidebarItem,
                     base::Unretained(db_backend_.get()), item_id),
      std::move(callback));
}

void ArcStorageService::ArchiveTodayTab(const ArchivedItemRecord& record,
                                        BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::ArchiveTodayTab,
                     base::Unretained(db_backend_.get()), record),
      std::move(callback));
}

void ArcStorageService::RestoreArchivedTab(
    const std::string& archive_id,
    const SidebarItemRecord& restored_item,
    BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::RestoreArchivedTab,
                     base::Unretained(db_backend_.get()), archive_id,
                     restored_item),
      std::move(callback));
}

void ArcStorageService::GetArchivedItemsForSpace(
    const std::string& space_id,
    int limit,
    int offset,
    ArchivedItemsCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::GetArchivedItemsForSpace,
                     base::Unretained(db_backend_.get()), space_id, limit,
                     offset),
      std::move(callback));
}

void ArcStorageService::SearchArchivedItems(const std::string& query,
                                            int limit,
                                            ArchivedItemsCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::SearchArchivedItems,
                     base::Unretained(db_backend_.get()), query, limit),
      std::move(callback));
}

void ArcStorageService::UpsertWindowState(const WindowStateRecord& record,
                                          BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::UpsertWindowState,
                     base::Unretained(db_backend_.get()), record),
      std::move(callback));
}

void ArcStorageService::GetWindowState(const std::string& window_id,
                                       WindowStateCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::GetWindowState,
                     base::Unretained(db_backend_.get()), window_id),
      std::move(callback));
}

void ArcStorageService::InsertBoost(const BoostRecord& record,
                                    BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::InsertBoost,
                     base::Unretained(db_backend_.get()), record),
      std::move(callback));
}

void ArcStorageService::UpdateBoost(const BoostRecord& record,
                                    BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::UpdateBoost,
                     base::Unretained(db_backend_.get()), record),
      std::move(callback));
}

void ArcStorageService::ToggleBoost(const std::string& boost_id,
                                    bool is_active,
                                    BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(
          [](ArcDatabase* db, std::string id, bool active) -> bool {
            std::optional<BoostRecord> existing = db->GetBoost(id);
            if (!existing.has_value()) {
              return false;
            }
            existing->is_active = active;
            existing->updated_at = base::Time::Now();
            return db->UpdateBoost(*existing);
          },
          base::Unretained(db_backend_.get()), boost_id, is_active),
      std::move(callback));
}

void ArcStorageService::GetBoost(const std::string& boost_id,
                                 BoostCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::GetBoost,
                     base::Unretained(db_backend_.get()), boost_id),
      std::move(callback));
}

void ArcStorageService::GetBoostsForSpace(const std::string& space_id,
                                          BoostsCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::GetBoostsForSpace,
                     base::Unretained(db_backend_.get()), space_id),
      std::move(callback));
}

void ArcStorageService::GetBoostsForDomain(const std::string& domain_pattern,
                                           BoostsCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::GetBoostsForDomain,
                     base::Unretained(db_backend_.get()), domain_pattern),
      std::move(callback));
}

void ArcStorageService::GetAllBoosts(BoostsCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::GetAllBoosts,
                     base::Unretained(db_backend_.get())),
      std::move(callback));
}

void ArcStorageService::DeleteBoost(const std::string& boost_id,
                                    BoolCallback callback) {
  base::PostTaskAndReplyWithResult(
      db_task_runner_.get(), FROM_HERE,
      base::BindOnce(&ArcDatabase::DeleteBoost,
                     base::Unretained(db_backend_.get()), boost_id),
      std::move(callback));
}

void ArcStorageService::FlushForTesting(base::OnceClosure on_flushed) {
  db_task_runner_->PostTaskAndReply(
      FROM_HERE, base::BindOnce([]() {}), std::move(on_flushed));
}

}  // namespace brave
