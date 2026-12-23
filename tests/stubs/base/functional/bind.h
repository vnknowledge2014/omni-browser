// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_FUNCTIONAL_BIND_H_
#define TESTS_STUBS_BASE_FUNCTIONAL_BIND_H_

#include <cstddef>
#include <tuple>
#include <type_traits>
#include <utility>

#include "base/functional/callback.h"
#include "base/memory/weak_ptr.h"

namespace base {

template <typename T>
class UnretainedWrapper {
 public:
  explicit UnretainedWrapper(T* ptr) : ptr_(ptr) {}
  T* get() const { return ptr_; }

 private:
  T* ptr_;
};

template <typename T>
UnretainedWrapper<T> Unretained(T* ptr) {
  return UnretainedWrapper<T>(ptr);
}

namespace internal {

template <typename T>
auto UnwrapArg(T&& arg) -> decltype(auto) {
  return std::forward<T>(arg);
}

template <typename T>
T* UnwrapArg(const UnretainedWrapper<T>& wrapper) {
  return wrapper.get();
}

template <typename T>
T* UnwrapArg(UnretainedWrapper<T>&& wrapper) {
  return wrapper.get();
}

template <size_t N, typename Tuple>
struct DropFirstN;

template <typename... Ts>
struct DropFirstN<0, std::tuple<Ts...>> {
  using type = std::tuple<Ts...>;
};

template <size_t N, typename First, typename... Rest>
  requires(N > 0)
struct DropFirstN<N, std::tuple<First, Rest...>> {
  using type = typename DropFirstN<N - 1, std::tuple<Rest...>>::type;
};

template <typename Callable>
struct CallableTraits : CallableTraits<decltype(&std::decay_t<Callable>::operator())> {};

template <typename R, typename... Args>
struct CallableTraits<R (*)(Args...)> {
  using ReturnType = R;
  using ArgsTuple = std::tuple<Args...>;
};

template <typename R, typename... Args>
struct CallableTraits<R (&)(Args...)> {
  using ReturnType = R;
  using ArgsTuple = std::tuple<Args...>;
};

template <typename C, typename R, typename... Args>
struct CallableTraits<R (C::*)(Args...)> {
  using ClassType = C;
  using ReturnType = R;
  using ArgsTuple = std::tuple<Args...>;
};

template <typename C, typename R, typename... Args>
struct CallableTraits<R (C::*)(Args...) const> {
  using ClassType = C;
  using ReturnType = R;
  using ArgsTuple = std::tuple<Args...>;
};

template <template <typename> class CallbackType, typename R, typename CallArgsTuple>
struct CallbackBuilder;

template <template <typename> class CallbackType, typename R, typename... CallArgs>
struct CallbackBuilder<CallbackType, R, std::tuple<CallArgs...>> {
  template <typename Fn>
  static CallbackType<R(CallArgs...)> Build(Fn&& fn) {
    return CallbackType<R(CallArgs...)>(std::forward<Fn>(fn));
  }

  template <typename PMF, typename T, typename BoundTuple>
  static CallbackType<R(CallArgs...)> BuildUnretainedMethod(
      PMF pmf,
      T* ptr,
      BoundTuple&& bound) {
    return CallbackType<R(CallArgs...)>(
        [pmf, ptr, bound = std::forward<BoundTuple>(bound)](
            CallArgs... call_args) mutable -> R {
          return std::apply(
              [&](auto&&... b_args) -> R {
                return (ptr->*pmf)(
                    UnwrapArg(std::forward<decltype(b_args)>(b_args))...,
                    std::forward<CallArgs>(call_args)...);
              },
              std::move(bound));
        });
  }

  template <typename PMF, typename T, typename BoundTuple>
  static CallbackType<R(CallArgs...)> BuildWeakMethod(
      PMF pmf,
      WeakPtr<T> weak_ptr,
      BoundTuple&& bound) {
    static_assert(std::is_void_v<R>,
                  "WeakPtr methods must have void return type.");
    return CallbackType<R(CallArgs...)>(
        [pmf, weak_ptr = std::move(weak_ptr),
         bound = std::forward<BoundTuple>(bound)](
            CallArgs... call_args) mutable {
          if (T* ptr = weak_ptr.get()) {
            std::apply(
                [&](auto&&... b_args) {
                  (ptr->*pmf)(
                      UnwrapArg(std::forward<decltype(b_args)>(b_args))...,
                      std::forward<CallArgs>(call_args)...);
                },
                std::move(bound));
          }
        });
  }

  template <typename Functor, typename BoundTuple>
  static CallbackType<R(CallArgs...)> BuildFunctor(Functor&& functor,
                                                   BoundTuple&& bound) {
    return CallbackType<R(CallArgs...)>(
        [functor = std::forward<Functor>(functor),
         bound = std::forward<BoundTuple>(bound)](
            CallArgs... call_args) mutable -> R {
          return std::apply(
              [&](auto&&... b_args) -> R {
                return std::invoke(
                    functor,
                    UnwrapArg(std::forward<decltype(b_args)>(b_args))...,
                    std::forward<CallArgs>(call_args)...);
              },
              std::move(bound));
        });
  }
};

template <typename T>
struct IsWeakPtr : std::false_type {};

template <typename T>
struct IsWeakPtr<WeakPtr<T>> : std::true_type {};

template <typename T>
struct IsUnretained : std::false_type {};

template <typename T>
struct IsUnretained<UnretainedWrapper<T>> : std::true_type {};

}  // namespace internal

// BindOnce: Member function + Unretained / WeakPtr / raw pointer
template <typename PMF,
          typename Receiver,
          typename... BoundArgs,
          typename = std::enable_if_t<
              std::is_member_function_pointer_v<std::decay_t<PMF>>>>
auto BindOnce(PMF pmf, Receiver&& receiver, BoundArgs&&... bound_args) {
  using Traits = internal::CallableTraits<std::decay_t<PMF>>;
  using R = typename Traits::ReturnType;
  using CallArgsTuple =
      typename internal::DropFirstN<sizeof...(BoundArgs),
                                    typename Traits::ArgsTuple>::type;
  auto bound_tuple = std::make_tuple(std::forward<BoundArgs>(bound_args)...);

  using DecayedReceiver = std::decay_t<Receiver>;
  if constexpr (internal::IsWeakPtr<DecayedReceiver>::value) {
    return internal::CallbackBuilder<OnceCallback, R, CallArgsTuple>::
        BuildWeakMethod(pmf, std::forward<Receiver>(receiver),
                        std::move(bound_tuple));
  } else if constexpr (internal::IsUnretained<DecayedReceiver>::value) {
    return internal::CallbackBuilder<OnceCallback, R, CallArgsTuple>::
        BuildUnretainedMethod(pmf, receiver.get(), std::move(bound_tuple));
  } else {
    return internal::CallbackBuilder<OnceCallback, R, CallArgsTuple>::
        BuildUnretainedMethod(pmf, receiver, std::move(bound_tuple));
  }
}

// BindOnce: General functor / lambda / function pointer
template <typename Functor,
          typename... BoundArgs,
          typename = std::enable_if_t<
              !std::is_member_function_pointer_v<std::decay_t<Functor>>>>
auto BindOnce(Functor&& functor, BoundArgs&&... bound_args) {
  using Traits = internal::CallableTraits<std::decay_t<Functor>>;
  using R = typename Traits::ReturnType;
  using CallArgsTuple =
      typename internal::DropFirstN<sizeof...(BoundArgs),
                                    typename Traits::ArgsTuple>::type;
  auto bound_tuple = std::make_tuple(std::forward<BoundArgs>(bound_args)...);
  return internal::CallbackBuilder<OnceCallback, R, CallArgsTuple>::
      BuildFunctor(std::forward<Functor>(functor), std::move(bound_tuple));
}

// BindRepeating: Member function + Unretained / WeakPtr / raw pointer
template <typename PMF,
          typename Receiver,
          typename... BoundArgs,
          typename = std::enable_if_t<
              std::is_member_function_pointer_v<std::decay_t<PMF>>>>
auto BindRepeating(PMF pmf, Receiver&& receiver, BoundArgs&&... bound_args) {
  using Traits = internal::CallableTraits<std::decay_t<PMF>>;
  using R = typename Traits::ReturnType;
  using CallArgsTuple =
      typename internal::DropFirstN<sizeof...(BoundArgs),
                                    typename Traits::ArgsTuple>::type;
  auto bound_tuple = std::make_tuple(std::forward<BoundArgs>(bound_args)...);

  using DecayedReceiver = std::decay_t<Receiver>;
  if constexpr (internal::IsWeakPtr<DecayedReceiver>::value) {
    return internal::CallbackBuilder<RepeatingCallback, R, CallArgsTuple>::
        BuildWeakMethod(pmf, std::forward<Receiver>(receiver),
                        std::move(bound_tuple));
  } else if constexpr (internal::IsUnretained<DecayedReceiver>::value) {
    return internal::CallbackBuilder<RepeatingCallback, R, CallArgsTuple>::
        BuildUnretainedMethod(pmf, receiver.get(), std::move(bound_tuple));
  } else {
    return internal::CallbackBuilder<RepeatingCallback, R, CallArgsTuple>::
        BuildUnretainedMethod(pmf, receiver, std::move(bound_tuple));
  }
}

// BindRepeating: General functor / lambda / function pointer
template <typename Functor,
          typename... BoundArgs,
          typename = std::enable_if_t<
              !std::is_member_function_pointer_v<std::decay_t<Functor>>>>
auto BindRepeating(Functor&& functor, BoundArgs&&... bound_args) {
  using Traits = internal::CallableTraits<std::decay_t<Functor>>;
  using R = typename Traits::ReturnType;
  using CallArgsTuple =
      typename internal::DropFirstN<sizeof...(BoundArgs),
                                    typename Traits::ArgsTuple>::type;
  auto bound_tuple = std::make_tuple(std::forward<BoundArgs>(bound_args)...);
  return internal::CallbackBuilder<RepeatingCallback, R, CallArgsTuple>::
      BuildFunctor(std::forward<Functor>(functor), std::move(bound_tuple));
}

}  // namespace base

#endif  // TESTS_STUBS_BASE_FUNCTIONAL_BIND_H_
