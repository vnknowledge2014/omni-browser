// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_SQL_META_TABLE_H_
#define TESTS_STUBS_SQL_META_TABLE_H_

#include "sql/database.h"
#include "sql/statement.h"

namespace sql {

class MetaTable {
 public:
  MetaTable() = default;
  ~MetaTable() = default;

  static bool DoesTableExist(Database* db) {
    return db && db->DoesTableExist("meta");
  }

  bool Init(Database* db, int version, int compatible_version) {
    if (!db || !db->is_open()) {
      return false;
    }
    db_ = db;
    const bool existed = db_->DoesTableExist("meta");
    if (!existed) {
      if (!db_->Execute(
              "CREATE TABLE meta ("
              "key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, "
              "value LONGVARCHAR);")) {
        return false;
      }
      if (!SetVersionNumber(version) ||
          !SetCompatibleVersionNumber(compatible_version)) {
        return false;
      }
    }
    return true;
  }

  bool SetVersionNumber(int version) {
    return SetIntValue("version", version);
  }

  int GetVersionNumber() {
    return GetIntValue("version");
  }

  bool SetCompatibleVersionNumber(int compatible_version) {
    return SetIntValue("last_compatible_version", compatible_version);
  }

  int GetCompatibleVersionNumber() {
    return GetIntValue("last_compatible_version");
  }

 private:
  bool SetIntValue(const char* key, int value) {
    if (!db_) {
      return false;
    }
    Statement stmt(db_->GetUniqueStatement(
        "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?);"));
    stmt.BindString(0, key);
    stmt.BindInt(1, value);
    return stmt.Run();
  }

  int GetIntValue(const char* key) {
    if (!db_) {
      return 0;
    }
    Statement stmt(
        db_->GetUniqueStatement("SELECT value FROM meta WHERE key = ?;"));
    stmt.BindString(0, key);
    if (stmt.Step()) {
      return stmt.ColumnInt(0);
    }
    return 0;
  }

  Database* db_ = nullptr;
};

}  // namespace sql

#endif  // TESTS_STUBS_SQL_META_TABLE_H_
