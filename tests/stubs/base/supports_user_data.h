// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_SUPPORTS_USER_DATA_H_
#define TESTS_STUBS_BASE_SUPPORTS_USER_DATA_H_

#include <map>
#include <memory>

namespace base {

class SupportsUserData {
 public:
  class Data {
   public:
    virtual ~Data() = default;
  };

  SupportsUserData() = default;
  virtual ~SupportsUserData() = default;

  SupportsUserData(const SupportsUserData&) = delete;
  SupportsUserData& operator=(const SupportsUserData&) = delete;

  Data* GetUserData(const void* key) const {
    auto it = user_data_.find(key);
    return it != user_data_.end() ? it->second.get() : nullptr;
  }

  void SetUserData(const void* key, std::unique_ptr<Data> data) {
    if (data) {
      user_data_[key] = std::move(data);
    } else {
      user_data_.erase(key);
    }
  }

  void RemoveUserData(const void* key) { user_data_.erase(key); }

 private:
  std::map<const void*, std::unique_ptr<Data>> user_data_;
};

}  // namespace base

#endif  // TESTS_STUBS_BASE_SUPPORTS_USER_DATA_H_
