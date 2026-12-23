// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_SQL_TRANSACTION_H_
#define TESTS_STUBS_SQL_TRANSACTION_H_

#include "sql/database.h"

namespace sql {

class Transaction {
 public:
  explicit Transaction(Database* db) : db_(db) {}

  ~Transaction() {
    if (is_open_) {
      Rollback();
    }
  }

  Transaction(const Transaction&) = delete;
  Transaction& operator=(const Transaction&) = delete;

  bool Begin() {
    if (!db_ || is_open_) {
      return false;
    }
    if (!db_->Execute("BEGIN TRANSACTION;")) {
      return false;
    }
    is_open_ = true;
    return true;
  }

  bool Commit() {
    if (!db_ || !is_open_) {
      return false;
    }
    is_open_ = false;
    return db_->Execute("COMMIT;");
  }

  void Rollback() {
    if (!db_ || !is_open_) {
      return;
    }
    is_open_ = false;
    db_->Execute("ROLLBACK;");
  }

  bool is_open() const { return is_open_; }

 private:
  Database* db_ = nullptr;
  bool is_open_ = false;
};

}  // namespace sql

#endif  // TESTS_STUBS_SQL_TRANSACTION_H_
