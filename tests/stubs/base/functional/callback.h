// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_FUNCTIONAL_CALLBACK_H_
#define TESTS_STUBS_BASE_FUNCTIONAL_CALLBACK_H_

#include <cassert>
#include <functional>
#include <memory>
#include <type_traits>
#include <utility>

namespace base {

template <typename Signature>
class OnceCallback;

template <typename R, typename... Args>
class OnceCallback<R(Args...)> {
 public:
  OnceCallback() = default;
  OnceCallback(std::nullptr_t) {}

  template <
      typename F,
      typename = std::enable_if_t<!std::is_same_v<std::decay_t<F>, OnceCallback> &&
                                  std::is_invocable_r_v<R, F, Args...>>>
  OnceCallback(F&& f)
      : holder_(std::make_unique<Model<std::decay_t<F>>>(std::forward<F>(f))) {}

  OnceCallback(OnceCallback&&) noexcept = default;
  OnceCallback& operator=(OnceCallback&&) noexcept = default;

  OnceCallback(const OnceCallback&) = delete;
  OnceCallback& operator=(const OnceCallback&) = delete;

  bool is_null() const { return holder_ == nullptr; }
  explicit operator bool() const { return holder_ != nullptr; }

  R Run(Args... args) && {
    assert(holder_ != nullptr);
    auto local = std::move(holder_);
    return local->Invoke(std::forward<Args>(args)...);
  }

 private:
  struct Concept {
    virtual ~Concept() = default;
    virtual R Invoke(Args... args) = 0;
  };

  template <typename F>
  struct Model final : Concept {
    explicit Model(F&& fn) : fn_(std::move(fn)) {}
    explicit Model(const F& fn) : fn_(fn) {}
    R Invoke(Args... args) override {
      return std::invoke(std::move(fn_), std::forward<Args>(args)...);
    }
    F fn_;
  };

  std::unique_ptr<Concept> holder_;
};

template <typename Signature>
class RepeatingCallback;

template <typename R, typename... Args>
class RepeatingCallback<R(Args...)> {
 public:
  RepeatingCallback() = default;
  RepeatingCallback(std::nullptr_t) {}

  template <typename F,
            typename = std::enable_if_t<
                !std::is_same_v<std::decay_t<F>, RepeatingCallback> &&
                std::is_invocable_r_v<R, F&, Args...>>>
  RepeatingCallback(F&& f) : fn_(std::forward<F>(f)) {}

  RepeatingCallback(const RepeatingCallback&) = default;
  RepeatingCallback(RepeatingCallback&&) noexcept = default;
  RepeatingCallback& operator=(const RepeatingCallback&) = default;
  RepeatingCallback& operator=(RepeatingCallback&&) noexcept = default;

  bool is_null() const { return !fn_; }
  explicit operator bool() const { return static_cast<bool>(fn_); }

  R Run(Args... args) const& {
    assert(fn_);
    return fn_(std::forward<Args>(args)...);
  }

  R Run(Args... args) && {
    assert(fn_);
    auto local = std::move(fn_);
    return local(std::forward<Args>(args)...);
  }

  operator OnceCallback<R(Args...)>() const& {
    if (!fn_) {
      return OnceCallback<R(Args...)>();
    }
    auto copy = fn_;
    return OnceCallback<R(Args...)>(
        [copy = std::move(copy)](Args... args) mutable -> R {
          return copy(std::forward<Args>(args)...);
        });
  }

 private:
  std::function<R(Args...)> fn_;
};

using OnceClosure = OnceCallback<void()>;
using RepeatingClosure = RepeatingCallback<void()>;

}  // namespace base

#endif  // TESTS_STUBS_BASE_FUNCTIONAL_CALLBACK_H_
