// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_OBSERVER_LIST_TYPES_H_
#define TESTS_STUBS_BASE_OBSERVER_LIST_TYPES_H_

namespace base {

class CheckedObserver {
 public:
  CheckedObserver() = default;
  virtual ~CheckedObserver() = default;
};

}  // namespace base

#endif  // TESTS_STUBS_BASE_OBSERVER_LIST_TYPES_H_
