// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_MEMORY_SCOPED_REFPTR_H_
#define TESTS_STUBS_BASE_MEMORY_SCOPED_REFPTR_H_

#include <memory>
#include <utility>

namespace base {

template <typename T>
using scoped_refptr = std::shared_ptr<T>;

template <typename T, typename... Args>
scoped_refptr<T> MakeRefCounted(Args&&... args) {
  return std::make_shared<T>(std::forward<Args>(args)...);
}

}  // namespace base

using base::scoped_refptr;

#endif  // TESTS_STUBS_BASE_MEMORY_SCOPED_REFPTR_H_
