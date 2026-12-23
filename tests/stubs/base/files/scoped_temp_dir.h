// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_FILES_SCOPED_TEMP_DIR_H_
#define TESTS_STUBS_BASE_FILES_SCOPED_TEMP_DIR_H_

#include <atomic>
#include <chrono>
#include <filesystem>
#include <string>
#include <system_error>

#include "base/files/file_path.h"

namespace base {

class ScopedTempDir {
 public:
  ScopedTempDir() = default;
  ~ScopedTempDir() {
    if (IsValid()) {
      Delete();
    }
  }

  ScopedTempDir(const ScopedTempDir&) = delete;
  ScopedTempDir& operator=(const ScopedTempDir&) = delete;

  bool CreateUniqueTempDir() {
    static std::atomic<uint64_t> counter{0};
    const auto now_ns =
        std::chrono::steady_clock::now().time_since_epoch().count();
    const uint64_t id = ++counter;
    std::error_code ec;
    const auto base_tmp = std::filesystem::temp_directory_path(ec);
    if (ec) {
      return false;
    }
    const auto candidate =
        base_tmp / ("re_arc_test_" + std::to_string(now_ns) + "_" +
                    std::to_string(id));
    if (!std::filesystem::create_directories(candidate, ec) || ec) {
      return false;
    }
    path_ = FilePath(candidate);
    return true;
  }

  bool Delete() {
    if (!IsValid()) {
      return true;
    }
    std::error_code ec;
    std::filesystem::remove_all(path_.value(), ec);
    path_ = FilePath();
    return !ec;
  }

  bool IsValid() const { return !path_.empty(); }
  const FilePath& GetPath() const { return path_; }

 private:
  FilePath path_;
};

}  // namespace base

#endif  // TESTS_STUBS_BASE_FILES_SCOPED_TEMP_DIR_H_
