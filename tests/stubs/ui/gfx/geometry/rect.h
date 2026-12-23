// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_UI_GFX_GEOMETRY_RECT_H_
#define TESTS_STUBS_UI_GFX_GEOMETRY_RECT_H_

namespace gfx {

class Rect {
 public:
  constexpr Rect() = default;
  constexpr Rect(int x, int y, int width, int height)
      : x_(x), y_(y), width_(width), height_(height) {}

  constexpr int x() const { return x_; }
  constexpr int y() const { return y_; }
  constexpr int width() const { return width_; }
  constexpr int height() const { return height_; }
  constexpr int right() const { return x_ + width_; }
  constexpr int bottom() const { return y_ + height_; }

  constexpr void set_x(int x) { x_ = x; }
  constexpr void set_y(int y) { y_ = y; }
  constexpr void set_width(int w) { width_ = w; }
  constexpr bool IsEmpty() const { return width_ <= 0 || height_ <= 0; }

  constexpr bool Contains(int point_x, int point_y) const {
    return (point_x >= x_) && (point_x < x_ + width_) &&
           (point_y >= y_) && (point_y < y_ + height_);
  }

  template <typename PointType>
  constexpr bool Contains(const PointType& point) const {
    return Contains(point.x(), point.y());
  }

  constexpr bool Contains(const Rect& rect) const {
    return (rect.x() >= x_) && (rect.x() + rect.width() <= x() + width_) &&
           (rect.y() >= y_) && (rect.y() + rect.height() <= y() + height());
  }

  constexpr bool operator==(const Rect& o) const {
    return x_ == o.x_ && y_ == o.y_ && width_ == o.width_ &&
           height_ == o.height_;
  }
  constexpr bool operator!=(const Rect& o) const { return !(*this == o); }

 private:
  int x_ = 0;
  int y_ = 0;
  int width_ = 0;
  int height_ = 0;
};

}  // namespace gfx

#endif  // TESTS_STUBS_UI_GFX_GEOMETRY_RECT_H_
