// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_LOGGING_H_
#define TESTS_STUBS_BASE_LOGGING_H_

#include <cassert>
#include <iostream>
#include <sstream>

#include "base/location.h"

namespace base {

class LogStream {
 public:
  explicit LogStream(bool enabled) : enabled_(enabled) {}
  ~LogStream() {
    if (enabled_) {
      std::cerr << stream_.str() << std::endl;
    }
  }

  template <typename T>
  LogStream& operator<<(const T& val) {
    if (enabled_) {
      stream_ << val;
    }
    return *this;
  }

 private:
  bool enabled_;
  std::ostringstream stream_;
};

}  // namespace base

#define LOG(severity) ::base::LogStream(false)
#define DCHECK(condition) assert(condition)
#define CHECK(condition) assert(condition)

#endif  // TESTS_STUBS_BASE_LOGGING_H_
