// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_FUNCTIONAL_CALLBACK_HELPERS_H_
#define TESTS_STUBS_BASE_FUNCTIONAL_CALLBACK_HELPERS_H_

#include "base/functional/callback.h"

namespace base {

class DoNothingTag {
 public:
  template <typename... Args>
  operator OnceCallback<void(Args...)>() const {
    return OnceCallback<void(Args...)>([](Args...) {});
  }

  template <typename... Args>
  operator RepeatingCallback<void(Args...)>() const {
    return RepeatingCallback<void(Args...)>([](Args...) {});
  }
};

inline DoNothingTag DoNothing() {
  return DoNothingTag();
}

}  // namespace base

#endif  // TESTS_STUBS_BASE_FUNCTIONAL_CALLBACK_HELPERS_H_
