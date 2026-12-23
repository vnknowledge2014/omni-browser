// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_FILES_FILE_UTIL_H_
#define TESTS_STUBS_BASE_FILES_FILE_UTIL_H_

#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <system_error>

#include "base/files/file_path.h"

namespace base {

inline bool PathExists(const FilePath& path) {
  if (path.empty()) {
    return false;
  }
  std::error_code ec;
  return std::filesystem::exists(path.value(), ec);
}

inline bool DirectoryExists(const FilePath& path) {
  if (path.empty()) {
    return false;
  }
  std::error_code ec;
  return std::filesystem::is_directory(path.value(), ec);
}

inline bool CreateDirectory(const FilePath& path) {
  if (path.empty()) {
    return false;
  }
  if (DirectoryExists(path)) {
    return true;
  }
  std::error_code ec;
  return std::filesystem::create_directories(path.value(), ec);
}

inline bool CopyFile(const FilePath& from_path, const FilePath& to_path) {
  if (from_path.empty() || to_path.empty()) {
    return false;
  }
  std::error_code ec;
  return std::filesystem::copy_file(
      from_path.value(), to_path.value(),
      std::filesystem::copy_options::overwrite_existing, ec);
}

inline bool WriteFile(const FilePath& path, const std::string& data) {
  if (path.empty()) {
    return false;
  }
  std::ofstream out(path.value(), std::ios::binary | std::ios::trunc);
  if (!out.is_open()) {
    return false;
  }
  out.write(data.data(), static_cast<std::streamsize>(data.size()));
  return out.good();
}

inline bool ReadFileToString(const FilePath& path, std::string* contents) {
  if (path.empty() || !contents) {
    return false;
  }
  std::ifstream in(path.value(), std::ios::binary);
  if (!in.is_open()) {
    return false;
  }
  std::ostringstream ss;
  ss << in.rdbuf();
  *contents = ss.str();
  return !in.bad();
}

}  // namespace base

#endif  // TESTS_STUBS_BASE_FILES_FILE_UTIL_H_
