// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_OBSERVER_LIST_H_
#define TESTS_STUBS_BASE_OBSERVER_LIST_H_

#include <algorithm>
#include <vector>

namespace base {

template <typename ObserverType>
class ObserverList {
 public:
  class Iterator {
   public:
    Iterator(const ObserverList* list, std::vector<ObserverType*> snapshot, size_t idx)
        : list_(list), snapshot_(std::move(snapshot)), idx_(idx) {
      AdvanceToValid();
    }

    ObserverType& operator*() const { return *snapshot_[idx_]; }
    ObserverType* operator->() const { return snapshot_[idx_]; }

    Iterator& operator++() {
      ++idx_;
      AdvanceToValid();
      return *this;
    }

    bool operator!=(const Iterator& other) const { return idx_ != other.idx_; }
    bool operator==(const Iterator& other) const { return idx_ == other.idx_; }

   private:
    void AdvanceToValid() {
      while (idx_ < snapshot_.size() && !list_->HasObserver(snapshot_[idx_])) {
        ++idx_;
      }
    }

    const ObserverList* list_;
    std::vector<ObserverType*> snapshot_;
    size_t idx_;
  };

  ObserverList() = default;
  ~ObserverList() = default;

  ObserverList(const ObserverList&) = delete;
  ObserverList& operator=(const ObserverList&) = delete;

  void AddObserver(ObserverType* obs) {
    if (obs && !HasObserver(obs)) {
      observers_.push_back(obs);
    }
  }

  void RemoveObserver(const ObserverType* obs) {
    observers_.erase(std::remove(observers_.begin(), observers_.end(), obs),
                     observers_.end());
  }

  bool HasObserver(const ObserverType* obs) const {
    return std::find(observers_.begin(), observers_.end(), obs) !=
           observers_.end();
  }

  bool empty() const { return observers_.empty(); }

  Iterator begin() const { return Iterator(this, observers_, 0); }
  Iterator end() const {
    return Iterator(this, observers_, observers_.size());
  }

 private:
  std::vector<ObserverType*> observers_;
};

}  // namespace base

#endif  // TESTS_STUBS_BASE_OBSERVER_LIST_H_
