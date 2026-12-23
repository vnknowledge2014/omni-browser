// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_SEQUENCE_CHECKER_H_
#define TESTS_STUBS_BASE_SEQUENCE_CHECKER_H_

#include <cassert>
#include <mutex>
#include <optional>
#include <thread>

namespace base {

class SequenceChecker {
 public:
  SequenceChecker() : bound_thread_(std::this_thread::get_id()) {}

  void DetachFromSequence() {
    std::lock_guard<std::mutex> lock(mu_);
    bound_thread_.reset();
  }

  bool CalledOnValidSequence() const {
    std::lock_guard<std::mutex> lock(mu_);
    const auto current = std::this_thread::get_id();
    if (!bound_thread_.has_value()) {
      bound_thread_ = current;
      return true;
    }
    return *bound_thread_ == current;
  }

 private:
  mutable std::mutex mu_;
  mutable std::optional<std::thread::id> bound_thread_;
};

}  // namespace base

#define SEQUENCE_CHECKER(name) ::base::SequenceChecker name
#define DETACH_FROM_SEQUENCE(name) (name).DetachFromSequence()
#define DCHECK_CALLED_ON_VALID_SEQUENCE(name) \
  assert((name).CalledOnValidSequence())

#endif  // TESTS_STUBS_BASE_SEQUENCE_CHECKER_H_
