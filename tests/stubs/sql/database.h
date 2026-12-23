// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_SQL_DATABASE_H_
#define TESTS_STUBS_SQL_DATABASE_H_

#include <sqlite3.h>

#include <filesystem>
#include <map>
#include <memory>
#include <string>
#include <system_error>
#include <utility>

#include "base/files/file_path.h"
#include "base/functional/callback.h"
#include "base/location.h"
#include "base/time/time.h"
#include "sql/statement.h"

namespace sql {

struct DatabaseOptions {
  int page_size = 4096;
  int cache_size = 500;
};

inline bool IsErrorCatastrophic(int error) {
  const int primary = error & 0xFF;
  return primary == SQLITE_CORRUPT || primary == SQLITE_NOTADB ||
         primary == SQLITE_IOERR || primary == SQLITE_CANTOPEN;
}

class Database {
 public:
  using ErrorCallback = base::RepeatingCallback<void(int, Statement*)>;

  Database() = default;
  explicit Database(DatabaseOptions options) : options_(options) {}
  ~Database() { Close(); }

  Database(const Database&) = delete;
  Database& operator=(const Database&) = delete;

  void set_error_callback(ErrorCallback callback) {
    error_callback_ = std::move(callback);
  }

  void set_busy_timeout(base::TimeDelta timeout) {
    busy_timeout_ms_ = static_cast<int>(timeout.InMilliseconds());
    if (db_) {
      sqlite3_busy_timeout(db_, busy_timeout_ms_);
    }
  }

  bool Open(const base::FilePath& path) {
    Close();
    db_path_ = path;
    const int flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE;
    const int rc = sqlite3_open_v2(path.c_str(), &db_, flags, nullptr);
    if (rc != SQLITE_OK || !db_) {
      ReportError(rc, nullptr);
      Close();
      return false;
    }
    sqlite3_extended_result_codes(db_, 1);
    if (busy_timeout_ms_ > 0) {
      sqlite3_busy_timeout(db_, busy_timeout_ms_);
    }
    if (options_.cache_size > 0) {
      const std::string pragma =
          "PRAGMA cache_size = " + std::to_string(options_.cache_size) + ";";
      sqlite3_exec(db_, pragma.c_str(), nullptr, nullptr, nullptr);
    }
    return true;
  }

  bool OpenInMemory() {
    return Open(base::FilePath(":memory:"));
  }

  void Close() {
    for (auto& [key, ref] : cached_statements_) {
      if (ref) {
        ref->Finalize();
      }
    }
    cached_statements_.clear();
    if (db_) {
      sqlite3_close_v2(db_);
      db_ = nullptr;
    }
  }

  bool is_open() const { return db_ != nullptr; }

  bool Execute(const char* sql) {
    if (!db_ || !sql) {
      return false;
    }
    char* err_msg = nullptr;
    const int rc = sqlite3_exec(db_, sql, nullptr, nullptr, &err_msg);
    if (err_msg) {
      sqlite3_free(err_msg);
    }
    if (rc != SQLITE_OK) {
      ReportError(rc, nullptr);
      return false;
    }
    return true;
  }

  std::shared_ptr<StatementRef> GetCachedStatement(base::Location /*loc*/,
                                                   const char* sql) {
    if (!db_ || !sql) {
      return std::make_shared<StatementRef>();
    }
    const std::string key(sql);
    auto it = cached_statements_.find(key);
    if (it != cached_statements_.end() && it->second && !it->second->in_use &&
        it->second->stmt != nullptr) {
      return it->second;
    }
    auto fresh = PrepareStatement(sql);
    if (it == cached_statements_.end() || !it->second || !it->second->in_use) {
      cached_statements_[key] = fresh;
    }
    return fresh;
  }

  std::shared_ptr<StatementRef> GetUniqueStatement(const char* sql) {
    if (!db_ || !sql) {
      return std::make_shared<StatementRef>();
    }
    return PrepareStatement(sql);
  }

  bool DoesTableExist(const char* table_name) {
    if (!db_ || !table_name) {
      return false;
    }
    Statement stmt(GetUniqueStatement(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?;"));
    stmt.BindString(0, table_name);
    return stmt.Step();
  }

  bool Raze() {
    if (!db_) {
      return false;
    }
    const base::FilePath saved_path = db_path_;
    Close();
    if (!saved_path.empty() && saved_path.value() != ":memory:") {
      std::error_code ec;
      std::filesystem::remove(saved_path.value(), ec);
      std::filesystem::remove(saved_path.value() + "-wal", ec);
      std::filesystem::remove(saved_path.value() + "-shm", ec);
    }
    return Open(saved_path);
  }

  sqlite3* raw_handle() const { return db_; }

 private:
  std::shared_ptr<StatementRef> PrepareStatement(const char* sql) {
    auto ref = std::make_shared<StatementRef>();
    ref->db = db_;
    ref->sql_text = sql;
    ref->on_error = [this](int err, Statement* s) { ReportError(err, s); };

    sqlite3_stmt* raw_stmt = nullptr;
    const int rc = sqlite3_prepare_v2(db_, sql, -1, &raw_stmt, nullptr);
    if (rc != SQLITE_OK) {
      if (raw_stmt) {
        sqlite3_finalize(raw_stmt);
      }
      ReportError(rc, nullptr);
      return ref;
    }
    ref->stmt = raw_stmt;
    return ref;
  }

  void ReportError(int error, Statement* stmt) {
    if (error_callback_) {
      error_callback_.Run(error, stmt);
    }
  }

  DatabaseOptions options_{};
  base::FilePath db_path_;
  sqlite3* db_ = nullptr;
  int busy_timeout_ms_ = 0;
  ErrorCallback error_callback_;
  std::map<std::string, std::shared_ptr<StatementRef>> cached_statements_;
};

}  // namespace sql

#endif  // TESTS_STUBS_SQL_DATABASE_H_
