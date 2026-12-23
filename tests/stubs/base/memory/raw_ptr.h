// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_MEMORY_RAW_PTR_H_
#define TESTS_STUBS_BASE_MEMORY_RAW_PTR_H_

#include <cstddef>

namespace base {

template <typename T>
class raw_ptr {
 public:
  constexpr raw_ptr() : ptr_(nullptr) {}
  constexpr raw_ptr(std::nullptr_t) : ptr_(nullptr) {}
  constexpr raw_ptr(T* ptr) : ptr_(ptr) {}
  constexpr raw_ptr(const raw_ptr& other) = default;
  raw_ptr& operator=(const raw_ptr& other) = default;
  raw_ptr& operator=(T* ptr) {
    ptr_ = ptr;
    return *this;
  }
  raw_ptr& operator=(std::nullptr_t) {
    ptr_ = nullptr;
    return *this;
  }

  T* get() const { return ptr_; }
  T& operator*() const { return *ptr_; }
  T* operator->() const { return ptr_; }
  operator T*() const { return ptr_; }
  explicit operator bool() const { return ptr_ != nullptr; }

  bool operator==(const raw_ptr& other) const { return ptr_ == other.ptr_; }
  bool operator!=(const raw_ptr& other) const { return ptr_ != other.ptr_; }
  bool operator==(std::nullptr_t) const { return ptr_ == nullptr; }
  bool operator!=(std::nullptr_t) const { return ptr_ != nullptr; }

 private:
  T* ptr_ = nullptr;
};

}  // namespace base

using base::raw_ptr;

#endif  // TESTS_STUBS_BASE_MEMORY_RAW_PTR_H_
