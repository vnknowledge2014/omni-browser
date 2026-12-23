// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/storage/arc_database.h"

#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/logging.h"
#include "brave/components/arc/storage/arc_database_constants.h"
#include "sql/meta_table.h"
#include "sql/transaction.h"

namespace brave {

ArcDatabase::ArcDatabase()
    : db_(sql::DatabaseOptions{
          .page_size = 4096,
          .cache_size = 500,  // Pages (500 * 4KB = 2MB)
      }) {
  DETACH_FROM_SEQUENCE(sequence_checker_);
}

ArcDatabase::~ArcDatabase() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  Close();
}

bool ArcDatabase::Init(const base::FilePath& db_path) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);

  db_path_ = db_path;
  const base::FilePath dir = db_path.DirName();
  if (!base::DirectoryExists(dir) && !base::CreateDirectory(dir)) {
    LOG(ERROR) << "Failed to create directory for ArcDatabase: " << dir;
    return false;
  }

  db_.set_error_callback(base::BindRepeating(
      &ArcDatabase::DatabaseErrorCallback, base::Unretained(this)));
  db_.set_busy_timeout(base::Seconds(5));

  if (!db_.Open(db_path)) {
    LOG(ERROR) << "Failed to open ArcDatabase at " << db_path;
    return false;
  }

  last_corrupt_backup_path_ = base::FilePath();
  if (!db_.Execute("PRAGMA journal_mode = WAL;") ||
      !db_.Execute("PRAGMA synchronous = NORMAL;") ||
      !db_.Execute("PRAGMA foreign_keys = ON;")) {
    if (last_corrupt_backup_path_.empty() || !db_.is_open() ||
        !db_.Execute("PRAGMA journal_mode = WAL;") ||
        !db_.Execute("PRAGMA synchronous = NORMAL;") ||
        !db_.Execute("PRAGMA foreign_keys = ON;")) {
      LOG(ERROR) << "Failed to configure SQLite pragmas";
      db_.Close();
      return false;
    }
  }

  return InitSchema();
}

void ArcDatabase::Close() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (db_.is_open()) {
    db_.Close();
  }
}

bool ArcDatabase::IsOpen() const {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  return db_.is_open();
}

bool ArcDatabase::BeginTransaction() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  return db_.Execute("BEGIN TRANSACTION;");
}

bool ArcDatabase::CommitTransaction() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  return db_.Execute("COMMIT;");
}

void ArcDatabase::RollbackTransaction() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  db_.Execute("ROLLBACK;");
}

bool ArcDatabase::RazeForTesting() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  return db_.Raze();
}

bool ArcDatabase::BackupCorruptDatabaseFiles() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (db_path_.empty() || !base::PathExists(db_path_)) {
    return false;
  }

  const int64_t ts_ms = base::Time::Now().InMillisecondsSinceUnixEpoch();
  const std::string suffix = ".corrupt." + std::to_string(ts_ms) + ".bak";
  const base::FilePath backup_path(db_path_.value() + suffix);
  if (!base::CopyFile(db_path_, backup_path)) {
    LOG(ERROR) << "Failed to back up corrupt ArcDatabase from " << db_path_
               << " to " << backup_path;
    return false;
  }

  const base::FilePath wal_path(db_path_.value() + "-wal");
  if (base::PathExists(wal_path)) {
    const base::FilePath wal_backup_path(wal_path.value() + suffix);
    base::CopyFile(wal_path, wal_backup_path);
  }

  last_corrupt_backup_path_ = backup_path;
  LOG(WARNING) << "Backed up corrupt ArcDatabase to " << backup_path;
  return true;
}

void ArcDatabase::DatabaseErrorCallback(int error, sql::Statement* stmt) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  LOG(ERROR) << "ArcDatabase SQLite error: " << error
             << (stmt ? (", statement: " + stmt->GetSQLStatement()) : "");
  if (sql::IsErrorCatastrophic(error)) {
    BackupCorruptDatabaseFiles();
    LOG(ERROR) << "Catastrophic error detected. Razing database after backup.";
    db_.Raze();
  }
}

bool ArcDatabase::InitSchema() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);

  sql::Transaction transaction(&db_);
  if (!transaction.Begin()) {
    return false;
  }

  const bool is_new_database = !sql::MetaTable::DoesTableExist(&db_);

  sql::MetaTable meta_table;
  if (!meta_table.Init(&db_, kArcDatabaseCurrentVersion,
                       kArcDatabaseCompatibleVersion)) {
    return false;
  }

  const int current_version = meta_table.GetVersionNumber();

  if (is_new_database || current_version == 0) {
    if (!db_.Execute(kCreateProfilesTableSql) ||
        !db_.Execute(kCreateSpacesTableSql) ||
        !db_.Execute(kCreateSidebarItemsTableSql) ||
        !db_.Execute(kCreateSplitViewPanesTableSql) ||
        !db_.Execute(kCreateSplitViewCleanupTriggerSql) ||
        !db_.Execute(kCreateArchivedItemsTableSql) ||
        !db_.Execute(kCreateAirTrafficRulesTableSql) ||
        !db_.Execute(kCreateWindowStatesTableSql) ||
        !db_.Execute(kCreateIndexesSql) ||
        !db_.Execute(kCreateBoostsTableSql) ||
        !db_.Execute(kCreateBoostsIndexesSql)) {
      return false;
    }

    if (!meta_table.SetVersionNumber(kArcDatabaseCurrentVersion) ||
        !meta_table.SetCompatibleVersionNumber(kArcDatabaseCompatibleVersion)) {
      return false;
    }
  }

  // Version 1 -> Version 2 Migration
  if (current_version == 1) {
    if (!db_.Execute(kCreateBoostsTableSql) ||
        !db_.Execute(kCreateBoostsIndexesSql)) {
      return false;
    }
    if (!meta_table.SetVersionNumber(2)) {
      return false;
    }
  }

  if (meta_table.GetCompatibleVersionNumber() > kArcDatabaseCurrentVersion) {
    LOG(ERROR) << "ArcDatabase version " << current_version
               << " is newer than supported version "
               << kArcDatabaseCurrentVersion;
    return false;
  }

  return transaction.Commit();
}

// -----------------------------------------------------------------------------
// Profiles CRUD
// -----------------------------------------------------------------------------

bool ArcDatabase::InsertProfile(const ProfileRecord& record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "INSERT INTO profiles (profile_id, directory_name, display_name, created_at) "
      "VALUES (?, ?, ?, ?);";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, record.profile_id);
  stmt.BindString(1, record.directory_name);
  stmt.BindString(2, record.display_name);
  stmt.BindInt64(3, record.created_at.InMillisecondsSinceUnixEpoch());
  return stmt.Run();
}

std::vector<ProfileRecord> ArcDatabase::GetAllProfiles() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT profile_id, directory_name, display_name, created_at FROM profiles ORDER BY created_at ASC;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));

  std::vector<ProfileRecord> results;
  while (stmt.Step()) {
    ProfileRecord rec;
    rec.profile_id = stmt.ColumnString(0);
    rec.directory_name = stmt.ColumnString(1);
    rec.display_name = stmt.ColumnString(2);
    rec.created_at = base::Time::FromMillisecondsSinceUnixEpoch(stmt.ColumnInt64(3));
    results.push_back(std::move(rec));
  }
  return results;
}

std::optional<ProfileRecord> ArcDatabase::GetProfile(const std::string& profile_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT profile_id, directory_name, display_name, created_at FROM profiles WHERE profile_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, profile_id);

  if (stmt.Step()) {
    ProfileRecord rec;
    rec.profile_id = stmt.ColumnString(0);
    rec.directory_name = stmt.ColumnString(1);
    rec.display_name = stmt.ColumnString(2);
    rec.created_at = base::Time::FromMillisecondsSinceUnixEpoch(stmt.ColumnInt64(3));
    return rec;
  }
  return std::nullopt;
}

bool ArcDatabase::DeleteProfile(const std::string& profile_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] = "DELETE FROM profiles WHERE profile_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, profile_id);
  return stmt.Run();
}

// -----------------------------------------------------------------------------
// Spaces CRUD
// -----------------------------------------------------------------------------

bool ArcDatabase::InsertSpace(const SpaceRecord& record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "INSERT INTO spaces (space_id, profile_id, title, icon_type, icon_value, "
      "theme_json, sort_order, created_at) "
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?);";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, record.space_id);
  stmt.BindString(1, record.profile_id);
  stmt.BindString(2, record.title);
  stmt.BindString(3, record.icon_type);
  stmt.BindString(4, record.icon_value);
  stmt.BindString(5, record.theme_json);
  stmt.BindInt(6, record.sort_order);
  stmt.BindInt64(7, record.created_at.InMillisecondsSinceUnixEpoch());
  return stmt.Run();
}

bool ArcDatabase::UpdateSpace(const SpaceRecord& record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "UPDATE spaces SET profile_id = ?, title = ?, icon_type = ?, icon_value = ?, "
      "theme_json = ?, sort_order = ? WHERE space_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, record.profile_id);
  stmt.BindString(1, record.title);
  stmt.BindString(2, record.icon_type);
  stmt.BindString(3, record.icon_value);
  stmt.BindString(4, record.theme_json);
  stmt.BindInt(5, record.sort_order);
  stmt.BindString(6, record.space_id);
  return stmt.Run();
}

std::vector<SpaceRecord> ArcDatabase::GetSpacesForProfile(const std::string& profile_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT space_id, profile_id, title, icon_type, icon_value, theme_json, "
      "sort_order, created_at FROM spaces WHERE profile_id = ? ORDER BY sort_order ASC;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, profile_id);

  std::vector<SpaceRecord> results;
  while (stmt.Step()) {
    SpaceRecord rec;
    rec.space_id = stmt.ColumnString(0);
    rec.profile_id = stmt.ColumnString(1);
    rec.title = stmt.ColumnString(2);
    rec.icon_type = stmt.ColumnString(3);
    rec.icon_value = stmt.ColumnString(4);
    rec.theme_json = stmt.ColumnString(5);
    rec.sort_order = stmt.ColumnInt(6);
    rec.created_at = base::Time::FromMillisecondsSinceUnixEpoch(stmt.ColumnInt64(7));
    results.push_back(std::move(rec));
  }
  return results;
}

std::vector<SpaceRecord> ArcDatabase::GetAllSpaces() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT space_id, profile_id, title, icon_type, icon_value, theme_json, "
      "sort_order, created_at FROM spaces ORDER BY sort_order ASC;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));

  std::vector<SpaceRecord> results;
  while (stmt.Step()) {
    SpaceRecord rec;
    rec.space_id = stmt.ColumnString(0);
    rec.profile_id = stmt.ColumnString(1);
    rec.title = stmt.ColumnString(2);
    rec.icon_type = stmt.ColumnString(3);
    rec.icon_value = stmt.ColumnString(4);
    rec.theme_json = stmt.ColumnString(5);
    rec.sort_order = stmt.ColumnInt(6);
    rec.created_at = base::Time::FromMillisecondsSinceUnixEpoch(stmt.ColumnInt64(7));
    results.push_back(std::move(rec));
  }
  return results;
}

std::optional<SpaceRecord> ArcDatabase::GetSpace(const std::string& space_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT space_id, profile_id, title, icon_type, icon_value, theme_json, "
      "sort_order, created_at FROM spaces WHERE space_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, space_id);

  if (stmt.Step()) {
    SpaceRecord rec;
    rec.space_id = stmt.ColumnString(0);
    rec.profile_id = stmt.ColumnString(1);
    rec.title = stmt.ColumnString(2);
    rec.icon_type = stmt.ColumnString(3);
    rec.icon_value = stmt.ColumnString(4);
    rec.theme_json = stmt.ColumnString(5);
    rec.sort_order = stmt.ColumnInt(6);
    rec.created_at = base::Time::FromMillisecondsSinceUnixEpoch(stmt.ColumnInt64(7));
    return rec;
  }
  return std::nullopt;
}

bool ArcDatabase::DeleteSpace(const std::string& space_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] = "DELETE FROM spaces WHERE space_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, space_id);
  return stmt.Run();
}

// -----------------------------------------------------------------------------
// Sidebar Items CRUD
// -----------------------------------------------------------------------------

bool ArcDatabase::InsertSidebarItem(const SidebarItemRecord& record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "INSERT INTO sidebar_items (item_id, space_id, profile_id, parent_id, "
      "item_type, section, title, url, saved_title, mute_status, sort_order, "
      "is_unread, time_last_active, created_at, originating_device, "
      "chromium_session_id, chromium_window_id) "
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, record.item_id);

  if (record.space_id.has_value()) {
    stmt.BindString(1, *record.space_id);
  } else {
    stmt.BindNull(1);
  }

  if (record.profile_id.has_value()) {
    stmt.BindString(2, *record.profile_id);
  } else {
    stmt.BindNull(2);
  }

  if (record.parent_id.has_value()) {
    stmt.BindString(3, *record.parent_id);
  } else {
    stmt.BindNull(3);
  }

  stmt.BindString(4, record.item_type);
  stmt.BindString(5, record.section);

  if (record.title.has_value()) {
    stmt.BindString(6, *record.title);
  } else {
    stmt.BindNull(6);
  }

  if (record.url.has_value()) {
    stmt.BindString(7, *record.url);
  } else {
    stmt.BindNull(7);
  }

  if (record.saved_title.has_value()) {
    stmt.BindString(8, *record.saved_title);
  } else {
    stmt.BindNull(8);
  }

  stmt.BindString(9, record.mute_status);
  stmt.BindInt(10, record.sort_order);
  stmt.BindInt(11, record.is_unread ? 1 : 0);
  stmt.BindDouble(12, record.time_last_active.InSecondsFSinceUnixEpoch());
  stmt.BindDouble(13, record.created_at.InSecondsFSinceUnixEpoch());

  if (record.originating_device.has_value()) {
    stmt.BindString(14, *record.originating_device);
  } else {
    stmt.BindNull(14);
  }

  if (record.chromium_session_id.has_value()) {
    stmt.BindInt(15, *record.chromium_session_id);
  } else {
    stmt.BindNull(15);
  }

  if (record.chromium_window_id.has_value()) {
    stmt.BindInt(16, *record.chromium_window_id);
  } else {
    stmt.BindNull(16);
  }

  return stmt.Run();
}

bool ArcDatabase::UpdateSidebarItem(const SidebarItemRecord& record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "UPDATE sidebar_items SET space_id = ?, profile_id = ?, parent_id = ?, "
      "item_type = ?, section = ?, title = ?, url = ?, saved_title = ?, "
      "mute_status = ?, sort_order = ?, is_unread = ?, time_last_active = ?, "
      "originating_device = ?, chromium_session_id = ?, chromium_window_id = ? "
      "WHERE item_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));

  if (record.space_id.has_value()) {
    stmt.BindString(0, *record.space_id);
  } else {
    stmt.BindNull(0);
  }

  if (record.profile_id.has_value()) {
    stmt.BindString(1, *record.profile_id);
  } else {
    stmt.BindNull(1);
  }

  if (record.parent_id.has_value()) {
    stmt.BindString(2, *record.parent_id);
  } else {
    stmt.BindNull(2);
  }

  stmt.BindString(3, record.item_type);
  stmt.BindString(4, record.section);

  if (record.title.has_value()) {
    stmt.BindString(5, *record.title);
  } else {
    stmt.BindNull(5);
  }

  if (record.url.has_value()) {
    stmt.BindString(6, *record.url);
  } else {
    stmt.BindNull(6);
  }

  if (record.saved_title.has_value()) {
    stmt.BindString(7, *record.saved_title);
  } else {
    stmt.BindNull(7);
  }

  stmt.BindString(8, record.mute_status);
  stmt.BindInt(9, record.sort_order);
  stmt.BindInt(10, record.is_unread ? 1 : 0);
  stmt.BindDouble(11, record.time_last_active.InSecondsFSinceUnixEpoch());

  if (record.originating_device.has_value()) {
    stmt.BindString(12, *record.originating_device);
  } else {
    stmt.BindNull(12);
  }

  if (record.chromium_session_id.has_value()) {
    stmt.BindInt(13, *record.chromium_session_id);
  } else {
    stmt.BindNull(13);
  }

  if (record.chromium_window_id.has_value()) {
    stmt.BindInt(14, *record.chromium_window_id);
  } else {
    stmt.BindNull(14);
  }

  stmt.BindString(15, record.item_id);
  return stmt.Run();
}

static SidebarItemRecord ReadSidebarItemFromStatement(sql::Statement& stmt) {
  SidebarItemRecord item;
  item.item_id = stmt.ColumnString(0);
  if (!stmt.ColumnIsNull(1)) item.space_id = stmt.ColumnString(1);
  if (!stmt.ColumnIsNull(2)) item.profile_id = stmt.ColumnString(2);
  if (!stmt.ColumnIsNull(3)) item.parent_id = stmt.ColumnString(3);
  item.item_type = stmt.ColumnString(4);
  item.section = stmt.ColumnString(5);
  if (!stmt.ColumnIsNull(6)) item.title = stmt.ColumnString(6);
  if (!stmt.ColumnIsNull(7)) item.url = stmt.ColumnString(7);
  if (!stmt.ColumnIsNull(8)) item.saved_title = stmt.ColumnString(8);
  item.mute_status = stmt.ColumnString(9);
  item.sort_order = stmt.ColumnInt(10);
  item.is_unread = stmt.ColumnInt(11) != 0;
  item.time_last_active = base::Time::FromSecondsSinceUnixEpoch(stmt.ColumnDouble(12));
  item.created_at = base::Time::FromSecondsSinceUnixEpoch(stmt.ColumnDouble(13));
  if (!stmt.ColumnIsNull(14)) item.originating_device = stmt.ColumnString(14);
  if (!stmt.ColumnIsNull(15)) item.chromium_session_id = stmt.ColumnInt(15);
  if (!stmt.ColumnIsNull(16)) item.chromium_window_id = stmt.ColumnInt(16);
  return item;
}

std::vector<SidebarItemRecord> ArcDatabase::GetItemsForSpace(const std::string& space_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT item_id, space_id, profile_id, parent_id, item_type, section, "
      "title, url, saved_title, mute_status, sort_order, is_unread, "
      "time_last_active, created_at, originating_device, "
      "chromium_session_id, chromium_window_id "
      "FROM sidebar_items WHERE space_id = ? ORDER BY sort_order ASC;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, space_id);

  std::vector<SidebarItemRecord> results;
  while (stmt.Step()) {
    results.push_back(ReadSidebarItemFromStatement(stmt));
  }
  return results;
}

std::vector<SidebarItemRecord> ArcDatabase::GetTopAppsForProfile(const std::string& profile_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT item_id, space_id, profile_id, parent_id, item_type, section, "
      "title, url, saved_title, mute_status, sort_order, is_unread, "
      "time_last_active, created_at, originating_device, "
      "chromium_session_id, chromium_window_id "
      "FROM sidebar_items WHERE profile_id = ? AND section = 'top_apps' ORDER BY sort_order ASC;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, profile_id);

  std::vector<SidebarItemRecord> results;
  while (stmt.Step()) {
    results.push_back(ReadSidebarItemFromStatement(stmt));
  }
  return results;
}

std::vector<SidebarItemRecord> ArcDatabase::GetChildItems(const std::string& parent_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT item_id, space_id, profile_id, parent_id, item_type, section, "
      "title, url, saved_title, mute_status, sort_order, is_unread, "
      "time_last_active, created_at, originating_device, "
      "chromium_session_id, chromium_window_id "
      "FROM sidebar_items WHERE parent_id = ? ORDER BY sort_order ASC;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, parent_id);

  std::vector<SidebarItemRecord> results;
  while (stmt.Step()) {
    results.push_back(ReadSidebarItemFromStatement(stmt));
  }
  return results;
}

std::vector<SidebarItemRecord> ArcDatabase::GetDecayedTodayTabs(base::Time cutoff_time) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT item_id, space_id, profile_id, parent_id, item_type, section, "
      "title, url, saved_title, mute_status, sort_order, is_unread, "
      "time_last_active, created_at, originating_device, "
      "chromium_session_id, chromium_window_id "
      "FROM sidebar_items "
      "WHERE section = 'unpinned' AND time_last_active < ? "
      "ORDER BY time_last_active ASC;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindDouble(0, cutoff_time.InSecondsFSinceUnixEpoch());

  std::vector<SidebarItemRecord> results;
  while (stmt.Step()) {
    results.push_back(ReadSidebarItemFromStatement(stmt));
  }
  return results;
}

std::optional<SidebarItemRecord> ArcDatabase::GetSidebarItem(const std::string& item_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT item_id, space_id, profile_id, parent_id, item_type, section, "
      "title, url, saved_title, mute_status, sort_order, is_unread, "
      "time_last_active, created_at, originating_device, "
      "chromium_session_id, chromium_window_id "
      "FROM sidebar_items WHERE item_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, item_id);

  if (stmt.Step()) {
    return ReadSidebarItemFromStatement(stmt);
  }
  return std::nullopt;
}

bool ArcDatabase::UpdateItemLastActive(const std::string& item_id, base::Time active_time) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] = "UPDATE sidebar_items SET time_last_active = ? WHERE item_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindDouble(0, active_time.InSecondsFSinceUnixEpoch());
  stmt.BindString(1, item_id);
  return stmt.Run();
}

bool ArcDatabase::DeleteSidebarItem(const std::string& item_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] = "DELETE FROM sidebar_items WHERE item_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, item_id);
  return stmt.Run();
}

// -----------------------------------------------------------------------------
// Split View Panes CRUD
// -----------------------------------------------------------------------------

bool ArcDatabase::InsertSplitViewPane(const SplitViewPaneRecord& record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "INSERT INTO split_view_panes (split_id, item_id, pane_index, width_factor) "
      "VALUES (?, ?, ?, ?);";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, record.split_id);
  stmt.BindString(1, record.item_id);
  stmt.BindInt(2, record.pane_index);
  stmt.BindDouble(3, record.width_factor);
  return stmt.Run();
}

std::vector<SplitViewPaneRecord> ArcDatabase::GetSplitPanes(const std::string& split_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT split_id, item_id, pane_index, width_factor FROM split_view_panes "
      "WHERE split_id = ? ORDER BY pane_index ASC;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, split_id);

  std::vector<SplitViewPaneRecord> results;
  while (stmt.Step()) {
    SplitViewPaneRecord rec;
    rec.split_id = stmt.ColumnString(0);
    rec.item_id = stmt.ColumnString(1);
    rec.pane_index = stmt.ColumnInt(2);
    rec.width_factor = stmt.ColumnDouble(3);
    results.push_back(std::move(rec));
  }
  return results;
}

bool ArcDatabase::DeleteSplitViewPane(const std::string& split_id, const std::string& item_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "DELETE FROM split_view_panes WHERE split_id = ? AND item_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, split_id);
  stmt.BindString(1, item_id);
  return stmt.Run();
}

// -----------------------------------------------------------------------------
// Archived Items CRUD
// -----------------------------------------------------------------------------

bool ArcDatabase::InsertArchivedItem(const ArchivedItemRecord& record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "INSERT INTO archived_items (archive_id, space_id, item_id, url, title, "
      "reason, created_at, archived_at, item_snapshot_json) "
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, record.archive_id);
  stmt.BindString(1, record.space_id);
  stmt.BindString(2, record.item_id);
  stmt.BindString(3, record.url);
  stmt.BindString(4, record.title);
  stmt.BindString(5, record.reason);
  stmt.BindDouble(6, record.created_at.InSecondsFSinceUnixEpoch());
  stmt.BindDouble(7, record.archived_at.InSecondsFSinceUnixEpoch());
  stmt.BindString(8, record.item_snapshot_json);
  return stmt.Run();
}

bool ArcDatabase::ArchiveTodayTab(const ArchivedItemRecord& record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  sql::Transaction transaction(&db_);
  if (!transaction.Begin()) {
    return false;
  }
  if (!InsertArchivedItem(record) || !DeleteSidebarItem(record.item_id)) {
    return false;
  }
  return transaction.Commit();
}

bool ArcDatabase::RestoreArchivedTab(const std::string& archive_id,
                                     const SidebarItemRecord& restored_item) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  sql::Transaction transaction(&db_);
  if (!transaction.Begin()) {
    return false;
  }
  if (!InsertSidebarItem(restored_item) || !DeleteArchivedItem(archive_id)) {
    return false;
  }
  return transaction.Commit();
}

std::vector<ArchivedItemRecord> ArcDatabase::GetArchivedItemsForSpace(
    const std::string& space_id, int limit, int offset) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT archive_id, space_id, item_id, url, title, reason, created_at, "
      "archived_at, item_snapshot_json FROM archived_items "
      "WHERE space_id = ? ORDER BY archived_at DESC LIMIT ? OFFSET ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, space_id);
  stmt.BindInt(1, limit);
  stmt.BindInt(2, offset);

  std::vector<ArchivedItemRecord> results;
  while (stmt.Step()) {
    ArchivedItemRecord rec;
    rec.archive_id = stmt.ColumnString(0);
    rec.space_id = stmt.ColumnString(1);
    rec.item_id = stmt.ColumnString(2);
    rec.url = stmt.ColumnString(3);
    rec.title = stmt.ColumnString(4);
    rec.reason = stmt.ColumnString(5);
    rec.created_at = base::Time::FromSecondsSinceUnixEpoch(stmt.ColumnDouble(6));
    rec.archived_at = base::Time::FromSecondsSinceUnixEpoch(stmt.ColumnDouble(7));
    rec.item_snapshot_json = stmt.ColumnString(8);
    results.push_back(std::move(rec));
  }
  return results;
}

std::vector<ArchivedItemRecord> ArcDatabase::SearchArchivedItems(
    const std::string& query, int limit) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT archive_id, space_id, item_id, url, title, reason, created_at, "
      "archived_at, item_snapshot_json FROM archived_items "
      "WHERE title LIKE ? OR url LIKE ? ORDER BY archived_at DESC LIMIT ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  const std::string like_query = "%" + query + "%";
  stmt.BindString(0, like_query);
  stmt.BindString(1, like_query);
  stmt.BindInt(2, limit);

  std::vector<ArchivedItemRecord> results;
  while (stmt.Step()) {
    ArchivedItemRecord rec;
    rec.archive_id = stmt.ColumnString(0);
    rec.space_id = stmt.ColumnString(1);
    rec.item_id = stmt.ColumnString(2);
    rec.url = stmt.ColumnString(3);
    rec.title = stmt.ColumnString(4);
    rec.reason = stmt.ColumnString(5);
    rec.created_at = base::Time::FromSecondsSinceUnixEpoch(stmt.ColumnDouble(6));
    rec.archived_at = base::Time::FromSecondsSinceUnixEpoch(stmt.ColumnDouble(7));
    rec.item_snapshot_json = stmt.ColumnString(8);
    results.push_back(std::move(rec));
  }
  return results;
}

bool ArcDatabase::DeleteArchivedItem(const std::string& archive_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] = "DELETE FROM archived_items WHERE archive_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, archive_id);
  return stmt.Run();
}

// -----------------------------------------------------------------------------
// Air Traffic Rules CRUD
// -----------------------------------------------------------------------------

bool ArcDatabase::InsertAirTrafficRule(const AirTrafficRuleRecord& record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "INSERT INTO air_traffic_rules (rule_id, match_type, match_pattern, "
      "destination_type, target_space_id, sort_order) "
      "VALUES (?, ?, ?, ?, ?, ?);";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, record.rule_id);
  stmt.BindString(1, record.match_type);
  stmt.BindString(2, record.match_pattern);
  stmt.BindString(3, record.destination_type);
  if (record.target_space_id.has_value()) {
    stmt.BindString(4, *record.target_space_id);
  } else {
    stmt.BindNull(4);
  }
  stmt.BindInt(5, record.sort_order);
  return stmt.Run();
}

bool ArcDatabase::UpdateAirTrafficRule(const AirTrafficRuleRecord& record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "UPDATE air_traffic_rules SET match_type = ?, match_pattern = ?, "
      "destination_type = ?, target_space_id = ?, sort_order = ? "
      "WHERE rule_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, record.match_type);
  stmt.BindString(1, record.match_pattern);
  stmt.BindString(2, record.destination_type);
  if (record.target_space_id.has_value()) {
    stmt.BindString(3, *record.target_space_id);
  } else {
    stmt.BindNull(3);
  }
  stmt.BindInt(4, record.sort_order);
  stmt.BindString(5, record.rule_id);
  return stmt.Run();
}

std::vector<AirTrafficRuleRecord> ArcDatabase::GetAllAirTrafficRules() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT rule_id, match_type, match_pattern, destination_type, "
      "target_space_id, sort_order FROM air_traffic_rules ORDER BY sort_order ASC;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));

  std::vector<AirTrafficRuleRecord> results;
  while (stmt.Step()) {
    AirTrafficRuleRecord rec;
    rec.rule_id = stmt.ColumnString(0);
    rec.match_type = stmt.ColumnString(1);
    rec.match_pattern = stmt.ColumnString(2);
    rec.destination_type = stmt.ColumnString(3);
    if (!stmt.ColumnIsNull(4)) {
      rec.target_space_id = stmt.ColumnString(4);
    }
    rec.sort_order = stmt.ColumnInt(5);
    results.push_back(std::move(rec));
  }
  return results;
}

bool ArcDatabase::DeleteAirTrafficRule(const std::string& rule_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] = "DELETE FROM air_traffic_rules WHERE rule_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, rule_id);
  return stmt.Run();
}

// -----------------------------------------------------------------------------
// Window States CRUD
// -----------------------------------------------------------------------------

bool ArcDatabase::UpsertWindowState(const WindowStateRecord& record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "INSERT INTO window_states (window_id, focused_space_id, sidebar_mode, "
      "sidebar_width, bounds_x, bounds_y, bounds_width, bounds_height) "
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
      "ON CONFLICT(window_id) DO UPDATE SET "
      "focused_space_id = excluded.focused_space_id, "
      "sidebar_mode = excluded.sidebar_mode, "
      "sidebar_width = excluded.sidebar_width, "
      "bounds_x = excluded.bounds_x, "
      "bounds_y = excluded.bounds_y, "
      "bounds_width = excluded.bounds_width, "
      "bounds_height = excluded.bounds_height;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, record.window_id);
  if (record.focused_space_id.has_value()) {
    stmt.BindString(1, *record.focused_space_id);
  } else {
    stmt.BindNull(1);
  }
  stmt.BindString(2, record.sidebar_mode);
  stmt.BindInt(3, record.sidebar_width);
  if (record.bounds.has_value()) {
    stmt.BindInt(4, record.bounds->x());
    stmt.BindInt(5, record.bounds->y());
    stmt.BindInt(6, record.bounds->width());
    stmt.BindInt(7, record.bounds->height());
  } else {
    stmt.BindNull(4);
    stmt.BindNull(5);
    stmt.BindNull(6);
    stmt.BindNull(7);
  }
  return stmt.Run();
}

std::optional<WindowStateRecord> ArcDatabase::GetWindowState(const std::string& window_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT window_id, focused_space_id, sidebar_mode, sidebar_width, "
      "bounds_x, bounds_y, bounds_width, bounds_height FROM window_states WHERE window_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, window_id);

  if (stmt.Step()) {
    WindowStateRecord rec;
    rec.window_id = stmt.ColumnString(0);
    if (!stmt.ColumnIsNull(1)) {
      rec.focused_space_id = stmt.ColumnString(1);
    }
    rec.sidebar_mode = stmt.ColumnString(2);
    rec.sidebar_width = stmt.ColumnInt(3);
    if (!stmt.ColumnIsNull(4) && !stmt.ColumnIsNull(5) &&
        !stmt.ColumnIsNull(6) && !stmt.ColumnIsNull(7)) {
      rec.bounds = gfx::Rect(stmt.ColumnInt(4), stmt.ColumnInt(5),
                             stmt.ColumnInt(6), stmt.ColumnInt(7));
    }
    return rec;
  }
  return std::nullopt;
}

bool ArcDatabase::DeleteWindowState(const std::string& window_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] = "DELETE FROM window_states WHERE window_id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, window_id);
  return stmt.Run();
}

// -----------------------------------------------------------------------------
// Boosts CRUD
// -----------------------------------------------------------------------------

namespace {

BoostRecord RowToBoostRecord(sql::Statement& stmt) {
  BoostRecord rec;
  rec.id = stmt.ColumnString(0);
  if (!stmt.ColumnIsNull(1)) {
    rec.space_id = stmt.ColumnString(1);
  }
  rec.domain_pattern = stmt.ColumnString(2);
  if (!stmt.ColumnIsNull(3)) {
    rec.css_content = stmt.ColumnString(3);
  }
  if (!stmt.ColumnIsNull(4)) {
    rec.js_content = stmt.ColumnString(4);
  }
  rec.is_active = stmt.ColumnInt(5) != 0;
  rec.created_at = base::Time::FromSecondsSinceUnixEpoch(stmt.ColumnDouble(6));
  rec.updated_at = base::Time::FromSecondsSinceUnixEpoch(stmt.ColumnDouble(7));
  return rec;
}

}  // namespace

bool ArcDatabase::InsertBoost(const BoostRecord& record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "INSERT INTO boosts (id, space_id, domain_pattern, css_content, js_content, "
      "is_active, created_at, updated_at) "
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?);";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, record.id);
  if (record.space_id.has_value()) {
    stmt.BindString(1, *record.space_id);
  } else {
    stmt.BindNull(1);
  }
  stmt.BindString(2, record.domain_pattern);
  stmt.BindString(3, record.css_content);
  stmt.BindString(4, record.js_content);
  stmt.BindInt(5, record.is_active ? 1 : 0);
  stmt.BindDouble(6, record.created_at.InSecondsFSinceUnixEpoch());
  stmt.BindDouble(7, record.updated_at.InSecondsFSinceUnixEpoch());
  return stmt.Run();
}

bool ArcDatabase::UpdateBoost(const BoostRecord& record) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "UPDATE boosts SET space_id = ?, domain_pattern = ?, css_content = ?, "
      "js_content = ?, is_active = ?, updated_at = ? WHERE id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  if (record.space_id.has_value()) {
    stmt.BindString(0, *record.space_id);
  } else {
    stmt.BindNull(0);
  }
  stmt.BindString(1, record.domain_pattern);
  stmt.BindString(2, record.css_content);
  stmt.BindString(3, record.js_content);
  stmt.BindInt(4, record.is_active ? 1 : 0);
  stmt.BindDouble(5, record.updated_at.InSecondsFSinceUnixEpoch());
  stmt.BindString(6, record.id);
  return stmt.Run();
}

std::optional<BoostRecord> ArcDatabase::GetBoost(const std::string& boost_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT id, space_id, domain_pattern, css_content, js_content, is_active, "
      "created_at, updated_at FROM boosts WHERE id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, boost_id);
  if (stmt.Step()) {
    return RowToBoostRecord(stmt);
  }
  return std::nullopt;
}

std::vector<BoostRecord> ArcDatabase::GetBoostsForSpace(const std::string& space_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT id, space_id, domain_pattern, css_content, js_content, is_active, "
      "created_at, updated_at FROM boosts WHERE space_id = ? OR space_id IS NULL;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, space_id);
  std::vector<BoostRecord> result;
  while (stmt.Step()) {
    result.push_back(RowToBoostRecord(stmt));
  }
  return result;
}

std::vector<BoostRecord> ArcDatabase::GetBoostsForDomain(const std::string& domain_pattern) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT id, space_id, domain_pattern, css_content, js_content, is_active, "
      "created_at, updated_at FROM boosts WHERE domain_pattern = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, domain_pattern);
  std::vector<BoostRecord> result;
  while (stmt.Step()) {
    result.push_back(RowToBoostRecord(stmt));
  }
  return result;
}

std::vector<BoostRecord> ArcDatabase::GetAllBoosts() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] =
      "SELECT id, space_id, domain_pattern, css_content, js_content, is_active, "
      "created_at, updated_at FROM boosts;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  std::vector<BoostRecord> result;
  while (stmt.Step()) {
    result.push_back(RowToBoostRecord(stmt));
  }
  return result;
}

bool ArcDatabase::DeleteBoost(const std::string& boost_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static const char kSql[] = "DELETE FROM boosts WHERE id = ?;";
  sql::Statement stmt(db_.GetCachedStatement(SQL_FROM_HERE, kSql));
  stmt.BindString(0, boost_id);
  return stmt.Run();
}

}  // namespace brave
