// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_MEMORY_WEAK_PTR_H_
#define TESTS_STUBS_BASE_MEMORY_WEAK_PTR_H_

#include <memory>

namespace base {

template <typename T>
class WeakPtr {
 public:
  WeakPtr() = default;
  WeakPtr(T* ptr, std::shared_ptr<bool> alive)
      : ptr_(ptr), alive_(std::move(alive)) {}

  T* get() const { return (alive_ && *alive_) ? ptr_ : nullptr; }
  T* operator->() const { return get(); }
  T& operator*() const { return *get(); }
  explicit operator bool() const { return get() != nullptr; }

 private:
  T* ptr_ = nullptr;
  std::shared_ptr<bool> alive_;
};

template <typename T>
class WeakPtrFactory {
 public:
  explicit WeakPtrFactory(T* ptr)
      : ptr_(ptr), alive_(std::make_shared<bool>(true)) {}
  ~WeakPtrFactory() {
    if (alive_) {
      *alive_ = false;
    }
  }

  WeakPtrFactory(const WeakPtrFactory&) = delete;
  WeakPtrFactory& operator=(const WeakPtrFactory&) = delete;

  WeakPtr<T> GetWeakPtr() const { return WeakPtr<T>(ptr_, alive_); }

 private:
  T* ptr_;
  std::shared_ptr<bool> alive_;
};

}  // namespace base

#endif  // TESTS_STUBS_BASE_MEMORY_WEAK_PTR_H_
