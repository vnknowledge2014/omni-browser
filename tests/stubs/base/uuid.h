// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_UUID_H_
#define TESTS_STUBS_BASE_UUID_H_

#include <cstdint>
#include <cstdio>
#include <random>
#include <string>

namespace base {

class Uuid {
 public:
  Uuid() = default;
  explicit Uuid(std::string value) : lowercase_(std::move(value)) {}

  static Uuid GenerateRandomV4() {
    thread_local std::mt19937_64 rng{std::random_device{}()};
    uint64_t hi = rng();
    uint64_t lo = rng();

    // Set RFC 4122 version 4 and variant 1 bits
    hi = (hi & 0xFFFFFFFFFFFF0FFFULL) | 0x0000000000004000ULL;
    lo = (lo & 0x3FFFFFFFFFFFFFFFULL) | 0x8000000000000000ULL;

    char buf[37];
    std::snprintf(buf, sizeof(buf),
                  "%08x-%04x-%04x-%04x-%012llx",
                  static_cast<uint32_t>(hi >> 32),
                  static_cast<uint16_t>((hi >> 16) & 0xFFFF),
                  static_cast<uint16_t>(hi & 0xFFFF),
                  static_cast<uint16_t>(lo >> 48),
                  static_cast<unsigned long long>(lo & 0xFFFFFFFFFFFFULL));
    return Uuid(std::string(buf));
  }

  bool is_valid() const { return lowercase_.size() == 36; }
  const std::string& AsLowercaseString() const { return lowercase_; }

 private:
  std::string lowercase_;
};

}  // namespace base

#endif  // TESTS_STUBS_BASE_UUID_H_
