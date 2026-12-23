// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_STORAGE_ARC_DATABASE_H_
#define BRAVE_COMPONENTS_ARC_STORAGE_ARC_DATABASE_H_

#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "base/files/file_path.h"
#include "base/sequence_checker.h"
#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/storage/arc_database_types.h"
#include "sql/database.h"
#include "sql/statement.h"

namespace brave {

// Low-level synchronous SQLite state store for Re-Arc on Brave-Core.
// Must be invoked exclusively on a dedicated background SequencedTaskRunner.
class ARC_EXPORT ArcDatabase {
 public:
  ArcDatabase();
  ~ArcDatabase();

  ArcDatabase(const ArcDatabase&) = delete;
  ArcDatabase& operator=(const ArcDatabase&) = delete;

  // Lifecycle
  bool Init(const base::FilePath& db_path);
  void Close();
  bool IsOpen() const;

  // Transaction Management
  bool BeginTransaction();
  bool CommitTransaction();
  void RollbackTransaction();

  // Profile CRUD
  bool InsertProfile(const ProfileRecord& record);
  std::vector<ProfileRecord> GetAllProfiles();
  std::optional<ProfileRecord> GetProfile(const std::string& profile_id);
  bool DeleteProfile(const std::string& profile_id);

  // Space CRUD
  bool InsertSpace(const SpaceRecord& record);
  bool UpdateSpace(const SpaceRecord& record);
  std::vector<SpaceRecord> GetSpacesForProfile(const std::string& profile_id);
  std::vector<SpaceRecord> GetAllSpaces();
  std::optional<SpaceRecord> GetSpace(const std::string& space_id);
  bool DeleteSpace(const std::string& space_id);

  // Sidebar Item CRUD
  bool InsertSidebarItem(const SidebarItemRecord& record);
  bool UpdateSidebarItem(const SidebarItemRecord& record);
  std::vector<SidebarItemRecord> GetItemsForSpace(const std::string& space_id);
  std::vector<SidebarItemRecord> GetTopAppsForProfile(const std::string& profile_id);
  std::vector<SidebarItemRecord> GetChildItems(const std::string& parent_id);
  std::vector<SidebarItemRecord> GetDecayedTodayTabs(base::Time cutoff_time);
  std::optional<SidebarItemRecord> GetSidebarItem(const std::string& item_id);
  bool UpdateItemLastActive(const std::string& item_id, base::Time active_time);
  bool DeleteSidebarItem(const std::string& item_id);

  // Split View Panes CRUD
  bool InsertSplitViewPane(const SplitViewPaneRecord& record);
  std::vector<SplitViewPaneRecord> GetSplitPanes(const std::string& split_id);
  bool DeleteSplitViewPane(const std::string& split_id, const std::string& item_id);

  // Archived Items CRUD & Atomic Archive/Restore Transactions
  bool InsertArchivedItem(const ArchivedItemRecord& record);
  bool ArchiveTodayTab(const ArchivedItemRecord& record);
  bool RestoreArchivedTab(const std::string& archive_id,
                          const SidebarItemRecord& restored_item);
  std::vector<ArchivedItemRecord> GetArchivedItemsForSpace(const std::string& space_id,
                                                           int limit,
                                                           int offset);
  std::vector<ArchivedItemRecord> SearchArchivedItems(const std::string& query,
                                                      int limit);
  bool DeleteArchivedItem(const std::string& archive_id);

  // Air Traffic Rules CRUD
  bool InsertAirTrafficRule(const AirTrafficRuleRecord& record);
  bool UpdateAirTrafficRule(const AirTrafficRuleRecord& record);
  std::vector<AirTrafficRuleRecord> GetAllAirTrafficRules();
  bool DeleteAirTrafficRule(const std::string& rule_id);

  // Window State CRUD
  bool UpsertWindowState(const WindowStateRecord& record);
  std::optional<WindowStateRecord> GetWindowState(const std::string& window_id);
  bool DeleteWindowState(const std::string& window_id);

  // Boosts CRUD
  bool InsertBoost(const BoostRecord& record);
  bool UpdateBoost(const BoostRecord& record);
  std::optional<BoostRecord> GetBoost(const std::string& boost_id);
  std::vector<BoostRecord> GetBoostsForSpace(const std::string& space_id);
  std::vector<BoostRecord> GetBoostsForDomain(const std::string& domain_pattern);
  std::vector<BoostRecord> GetAllBoosts();
  bool DeleteBoost(const std::string& boost_id);

  // Maintenance & Testing Helpers
  sql::Database* GetUnderlyingDatabaseForTesting() { return &db_; }
  bool RazeForTesting();
  const base::FilePath& last_corrupt_backup_path() const {
    return last_corrupt_backup_path_;
  }

 private:
  bool InitSchema();
  bool BackupCorruptDatabaseFiles();
  void DatabaseErrorCallback(int error, sql::Statement* stmt);

  base::FilePath db_path_;
  base::FilePath last_corrupt_backup_path_;
  sql::Database db_;
  SEQUENCE_CHECKER(sequence_checker_);
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_STORAGE_ARC_DATABASE_H_
