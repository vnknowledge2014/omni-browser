// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_FILES_FILE_PATH_H_
#define TESTS_STUBS_BASE_FILES_FILE_PATH_H_

#include <filesystem>
#include <ostream>
#include <string>
#include <utility>

namespace base {

class FilePath {
 public:
  FilePath() = default;
  explicit FilePath(std::string path) : path_(std::move(path)) {}
  explicit FilePath(const char* path) : path_(path ? path : "") {}
  explicit FilePath(const std::filesystem::path& p) : path_(p.string()) {}

  const std::string& value() const { return path_; }
  const char* c_str() const { return path_.c_str(); }
  bool empty() const { return path_.empty(); }

  FilePath DirName() const {
    if (path_.empty()) {
      return FilePath();
    }
    return FilePath(std::filesystem::path(path_).parent_path());
  }

  FilePath AppendASCII(const std::string& component) const {
    if (path_.empty()) {
      return FilePath(component);
    }
    return FilePath(std::filesystem::path(path_) / component);
  }

  bool operator==(const FilePath& o) const { return path_ == o.path_; }
  bool operator!=(const FilePath& o) const { return path_ != o.path_; }
  bool operator<(const FilePath& o) const { return path_ < o.path_; }

 private:
  std::string path_;
};

inline std::ostream& operator<<(std::ostream& os, const FilePath& p) {
  return os << p.value();
}

}  // namespace base

#endif  // TESTS_STUBS_BASE_FILES_FILE_PATH_H_
