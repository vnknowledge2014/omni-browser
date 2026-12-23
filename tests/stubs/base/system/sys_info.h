// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_SYSTEM_SYS_INFO_H_
#define TESTS_STUBS_BASE_SYSTEM_SYS_INFO_H_

#include <cstdint>
#include <optional>

namespace base {

class SysInfo {
 public:
  static uint64_t AmountOfPhysicalMemory() {
    if (override_ram_bytes_.has_value()) {
      return *override_ram_bytes_;
    }
    return 16ULL * 1024ULL * 1024ULL * 1024ULL;  // 16 GiB default
  }

  static int64_t AmountOfPhysicalMemoryMB() {
    return static_cast<int64_t>(AmountOfPhysicalMemory() / (1024 * 1024));
  }

  static void SetAmountOfPhysicalMemoryForTesting(std::optional<uint64_t> bytes) {
    override_ram_bytes_ = bytes;
  }

 private:
  inline static std::optional<uint64_t> override_ram_bytes_;
};

}  // namespace base

#endif  // TESTS_STUBS_BASE_SYSTEM_SYS_INFO_H_
