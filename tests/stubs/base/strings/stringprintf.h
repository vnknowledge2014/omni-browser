// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_STRINGS_STRINGPRINTF_H_
#define TESTS_STUBS_BASE_STRINGS_STRINGPRINTF_H_

#include <cstdarg>
#include <cstdio>
#include <string>
#include <vector>

namespace base {

#if defined(__GNUC__) || defined(__clang__)
__attribute__((format(printf, 1, 2)))
#endif
inline std::string StringPrintf(const char* format, ...) {
  va_list ap;
  va_start(ap, format);
  va_list ap_copy;
  va_copy(ap_copy, ap);
  const int len = std::vsnprintf(nullptr, 0, format, ap);
  va_end(ap);

  if (len <= 0) {
    va_end(ap_copy);
    return std::string();
  }

  std::vector<char> buf(static_cast<size_t>(len) + 1);
  std::vsnprintf(buf.data(), buf.size(), format, ap_copy);
  va_end(ap_copy);
  return std::string(buf.data(), static_cast<size_t>(len));
}

}  // namespace base

#endif  // TESTS_STUBS_BASE_STRINGS_STRINGPRINTF_H_
