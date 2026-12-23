// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_SQL_STATEMENT_H_
#define TESTS_STUBS_SQL_STATEMENT_H_

#include <sqlite3.h>

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <utility>

namespace sql {

class Statement;

struct StatementRef {
  sqlite3* db = nullptr;
  sqlite3_stmt* stmt = nullptr;
  std::string sql_text;
  bool in_use = false;
  std::function<void(int, Statement*)> on_error;

  ~StatementRef() { Finalize(); }

  void Finalize() {
    if (stmt) {
      sqlite3_finalize(stmt);
      stmt = nullptr;
    }
    db = nullptr;
  }
};

class Statement {
 public:
  explicit Statement(std::shared_ptr<StatementRef> ref) : ref_(std::move(ref)) {
    if (ref_ && ref_->stmt) {
      ref_->in_use = true;
      sqlite3_reset(ref_->stmt);
      sqlite3_clear_bindings(ref_->stmt);
    }
  }

  ~Statement() {
    if (ref_) {
      if (ref_->stmt) {
        sqlite3_reset(ref_->stmt);
        sqlite3_clear_bindings(ref_->stmt);
      }
      ref_->in_use = false;
    }
  }

  Statement(const Statement&) = delete;
  Statement& operator=(const Statement&) = delete;

  bool is_valid() const { return ref_ && ref_->stmt != nullptr; }

  void BindString(int col, const std::string& val) {
    if (!is_valid()) {
      return;
    }
    sqlite3_bind_text(ref_->stmt, col + 1, val.data(),
                      static_cast<int>(val.size()), SQLITE_TRANSIENT);
  }

  void BindInt(int col, int val) {
    if (!is_valid()) {
      return;
    }
    sqlite3_bind_int(ref_->stmt, col + 1, val);
  }

  void BindInt64(int col, int64_t val) {
    if (!is_valid()) {
      return;
    }
    sqlite3_bind_int64(ref_->stmt, col + 1, static_cast<sqlite3_int64>(val));
  }

  void BindDouble(int col, double val) {
    if (!is_valid()) {
      return;
    }
    sqlite3_bind_double(ref_->stmt, col + 1, val);
  }

  void BindNull(int col) {
    if (!is_valid()) {
      return;
    }
    sqlite3_bind_null(ref_->stmt, col + 1);
  }

  bool Step() {
    if (!is_valid()) {
      return false;
    }
    const int rc = sqlite3_step(ref_->stmt);
    if (rc == SQLITE_ROW) {
      return true;
    }
    if (rc == SQLITE_DONE) {
      return false;
    }
    if (ref_->on_error) {
      ref_->on_error(rc, this);
    }
    return false;
  }

  bool Run() {
    if (!is_valid()) {
      return false;
    }
    const int rc = sqlite3_step(ref_->stmt);
    if (rc == SQLITE_DONE || rc == SQLITE_ROW) {
      return true;
    }
    if (ref_->on_error) {
      ref_->on_error(rc, this);
    }
    return false;
  }

  std::string ColumnString(int col) const {
    if (!is_valid()) {
      return std::string();
    }
    const unsigned char* text = sqlite3_column_text(ref_->stmt, col);
    const int bytes = sqlite3_column_bytes(ref_->stmt, col);
    if (!text || bytes <= 0) {
      return std::string();
    }
    return std::string(reinterpret_cast<const char*>(text),
                       static_cast<size_t>(bytes));
  }

  int ColumnInt(int col) const {
    return is_valid() ? sqlite3_column_int(ref_->stmt, col) : 0;
  }

  int64_t ColumnInt64(int col) const {
    return is_valid()
               ? static_cast<int64_t>(sqlite3_column_int64(ref_->stmt, col))
               : 0;
  }

  double ColumnDouble(int col) const {
    return is_valid() ? sqlite3_column_double(ref_->stmt, col) : 0.0;
  }

  bool ColumnIsNull(int col) const {
    return !is_valid() || sqlite3_column_type(ref_->stmt, col) == SQLITE_NULL;
  }

  std::string GetSQLStatement() const {
    return ref_ ? ref_->sql_text : std::string();
  }

 private:
  std::shared_ptr<StatementRef> ref_;
};

}  // namespace sql

#endif  // TESTS_STUBS_SQL_STATEMENT_H_
