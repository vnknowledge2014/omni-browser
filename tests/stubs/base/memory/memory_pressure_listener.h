// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_MEMORY_MEMORY_PRESSURE_LISTENER_H_
#define TESTS_STUBS_BASE_MEMORY_MEMORY_PRESSURE_LISTENER_H_

#include <utility>
#include "base/functional/callback.h"

namespace base {

class MemoryPressureListener {
 public:
  enum MemoryPressureLevel {
    MEMORY_PRESSURE_LEVEL_NONE = 0,
    MEMORY_PRESSURE_LEVEL_MODERATE = 1,
    MEMORY_PRESSURE_LEVEL_CRITICAL = 2,
  };

  using MemoryPressureCallback =
      base::RepeatingCallback<void(MemoryPressureLevel)>;

  explicit MemoryPressureListener(MemoryPressureCallback callback)
      : callback_(std::move(callback)) {}
  ~MemoryPressureListener() = default;

  static bool AreMemoryPressuresEnabled() { return true; }

  void Notify(MemoryPressureLevel level) {
    if (callback_) {
      callback_.Run(level);
    }
  }

 private:
  MemoryPressureCallback callback_;
};

}  // namespace base

#endif  // TESTS_STUBS_BASE_MEMORY_MEMORY_PRESSURE_LISTENER_H_
