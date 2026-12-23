// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_TIME_TIME_H_
#define TESTS_STUBS_BASE_TIME_TIME_H_

#include <chrono>
#include <cmath>
#include <cstdint>
#include <ctime>

#include "third_party/abseil-cpp/absl/types/optional.h"

namespace base {

class TimeDelta {
 public:
  constexpr TimeDelta() = default;
  explicit constexpr TimeDelta(int64_t microseconds) : us_(microseconds) {}

  constexpr double InSecondsF() const {
    return static_cast<double>(us_) / 1000000.0;
  }
  constexpr double InMinutesF() const {
    return InSecondsF() / 60.0;
  }
  constexpr int64_t InSeconds() const { return us_ / 1000000; }
  constexpr int64_t InMilliseconds() const { return us_ / 1000; }
  constexpr int64_t InMicroseconds() const { return us_; }

  constexpr bool operator==(const TimeDelta& o) const { return us_ == o.us_; }
  constexpr bool operator!=(const TimeDelta& o) const { return us_ != o.us_; }
  constexpr bool operator<(const TimeDelta& o) const { return us_ < o.us_; }
  constexpr bool operator<=(const TimeDelta& o) const { return us_ <= o.us_; }
  constexpr bool operator>(const TimeDelta& o) const { return us_ > o.us_; }
  constexpr bool operator>=(const TimeDelta& o) const { return us_ >= o.us_; }

  constexpr TimeDelta operator+(const TimeDelta& o) const {
    return TimeDelta(us_ + o.us_);
  }
  constexpr TimeDelta operator-(const TimeDelta& o) const {
    return TimeDelta(us_ - o.us_);
  }

 private:
  int64_t us_ = 0;
};

constexpr TimeDelta Microseconds(int64_t n) { return TimeDelta(n); }
constexpr TimeDelta Milliseconds(int64_t n) { return TimeDelta(n * 1000); }
constexpr TimeDelta Seconds(int64_t n) { return TimeDelta(n * 1000000); }
constexpr TimeDelta Minutes(int64_t n) { return Seconds(n * 60); }
constexpr TimeDelta Hours(int64_t n) { return Minutes(n * 60); }
constexpr TimeDelta Days(int64_t n) { return Hours(n * 24); }

class Time {
 public:
  constexpr Time() = default;
  explicit constexpr Time(int64_t us_since_epoch) : us_(us_since_epoch) {}

  constexpr bool is_null() const { return us_ == 0; }

  static Time Now() {
    auto now = std::chrono::system_clock::now().time_since_epoch();
    return Time(
        std::chrono::duration_cast<std::chrono::microseconds>(now).count());
  }

  static Time FromSecondsSinceUnixEpoch(double seconds) {
    return Time(static_cast<int64_t>(std::llround(seconds * 1000000.0)));
  }

  static Time FromDoubleT(double seconds) {
    return FromSecondsSinceUnixEpoch(seconds);
  }

  static Time FromMillisecondsSinceUnixEpoch(int64_t ms) {
    return Time(ms * 1000);
  }

  double InSecondsFSinceUnixEpoch() const {
    return static_cast<double>(us_) / 1000000.0;
  }

  double ToDoubleT() const {
    return InSecondsFSinceUnixEpoch();
  }

  int64_t InMillisecondsSinceUnixEpoch() const { return us_ / 1000; }

  std::time_t ToTimeT() const {
    return static_cast<std::time_t>(us_ / 1000000);
  }

  constexpr Time operator+(TimeDelta d) const {
    return Time(us_ + d.InMicroseconds());
  }
  constexpr Time operator-(TimeDelta d) const {
    return Time(us_ - d.InMicroseconds());
  }
  constexpr TimeDelta operator-(Time o) const {
    return TimeDelta(us_ - o.us_);
  }

  constexpr bool operator==(const Time& o) const { return us_ == o.us_; }
  constexpr bool operator!=(const Time& o) const { return us_ != o.us_; }
  constexpr bool operator<(const Time& o) const { return us_ < o.us_; }
  constexpr bool operator<=(const Time& o) const { return us_ <= o.us_; }
  constexpr bool operator>(const Time& o) const { return us_ > o.us_; }
  constexpr bool operator>=(const Time& o) const { return us_ >= o.us_; }

 private:
  int64_t us_ = 0;
};

class TimeTicks {
 public:
  constexpr TimeTicks() = default;
  explicit constexpr TimeTicks(int64_t us_since_boot) : us_(us_since_boot) {}

  static TimeTicks Now() {
    auto now = std::chrono::steady_clock::now().time_since_epoch();
    return TimeTicks(
        std::chrono::duration_cast<std::chrono::microseconds>(now).count());
  }

  constexpr bool is_null() const { return us_ == 0; }

  constexpr TimeDelta operator-(TimeTicks o) const {
    return TimeDelta(us_ - o.us_);
  }
  constexpr TimeTicks operator+(TimeDelta d) const {
    return TimeTicks(us_ + d.InMicroseconds());
  }

  constexpr bool operator==(const TimeTicks& o) const { return us_ == o.us_; }
  constexpr bool operator!=(const TimeTicks& o) const { return us_ != o.us_; }
  constexpr bool operator<(const TimeTicks& o) const { return us_ < o.us_; }
  constexpr bool operator<=(const TimeTicks& o) const { return us_ <= o.us_; }
  constexpr bool operator>(const TimeTicks& o) const { return us_ > o.us_; }
  constexpr bool operator>=(const TimeTicks& o) const { return us_ >= o.us_; }

 private:
  int64_t us_ = 0;
};

}  // namespace base

#endif  // TESTS_STUBS_BASE_TIME_TIME_H_
