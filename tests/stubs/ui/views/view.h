// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_UI_VIEWS_VIEW_H_
#define TESTS_STUBS_UI_VIEWS_VIEW_H_

#include <algorithm>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/views/event.h"

namespace gfx {

class Size {
 public:
  constexpr Size() = default;
  constexpr Size(int width, int height) : width_(width), height_(height) {}

  constexpr int width() const { return width_; }
  constexpr int height() const { return height_; }
  constexpr void set_width(int width) { width_ = width; }
  constexpr void set_height(int height) { height_ = height; }
  constexpr void SetSize(int width, int height) {
    width_ = width;
    height_ = height;
  }
  constexpr bool IsEmpty() const { return width_ <= 0 || height_ <= 0; }

  constexpr bool operator==(const Size& o) const {
    return width_ == o.width_ && height_ == o.height_;
  }
  constexpr bool operator!=(const Size& o) const { return !(*this == o); }

 private:
  int width_ = 0;
  int height_ = 0;
};

class Point {
 public:
  constexpr Point() = default;
  constexpr Point(int x, int y) : x_(x), y_(y) {}

  constexpr int x() const { return x_; }
  constexpr int y() const { return y_; }
  constexpr void set_x(int x) { x_ = x; }
  constexpr void set_y(int y) { y_ = y; }

  constexpr bool operator==(const Point& o) const {
    return x_ == o.x_ && y_ == o.y_;
  }
  constexpr bool operator!=(const Point& o) const { return !(*this == o); }

 private:
  int x_ = 0;
  int y_ = 0;
};

class Insets {
 public:
  constexpr Insets() = default;
  constexpr Insets(int top, int left, int bottom, int right)
      : top_(top), left_(left), bottom_(bottom), right_(right) {}

  constexpr int top() const { return top_; }
  constexpr int left() const { return left_; }
  constexpr int bottom() const { return bottom_; }
  constexpr int right() const { return right_; }

 private:
  int top_ = 0;
  int left_ = 0;
  int bottom_ = 0;
  int right_ = 0;
};

}  // namespace gfx

namespace views {

class Widget;
class FocusManager;

class LayoutPassKey {
 private:
  friend class View;
  LayoutPassKey() = default;
};

class View {
 public:
  using PassKey = LayoutPassKey;

  View() = default;
  virtual ~View() {
    if (parent_) {
      parent_->RemoveChildView(this);
    }
    RemoveAllChildViews();
  }

  View(const View&) = delete;
  View& operator=(const View&) = delete;

  // Bounds & Geometry
  const gfx::Rect& bounds() const { return bounds_; }
  int x() const { return bounds_.x(); }
  int y() const { return bounds_.y(); }
  int width() const { return bounds_.width(); }
  int height() const { return bounds_.height(); }

  virtual void SetBounds(int x, int y, int width, int height) {
    bounds_ = gfx::Rect(x, y, width, height);
    DeprecatedLayoutImmediately();
  }

  virtual void SetBoundsRect(const gfx::Rect& bounds) {
    SetBounds(bounds.x(), bounds.y(), bounds.width(), bounds.height());
  }

  virtual gfx::Size GetPreferredSize() const {
    return preferred_size_.IsEmpty()
               ? gfx::Size(bounds_.width(), bounds_.height())
               : preferred_size_;
  }

  void SetPreferredSize(const gfx::Size& size) {
    preferred_size_ = size;
  }

  // Hierarchy
  template <typename T>
  T* AddChildView(std::unique_ptr<T> view) {
    T* raw = view.get();
    raw->parent_ = this;
    raw->SetWidget(widget_);
    children_.push_back(raw);
    owned_children_.push_back(std::move(view));
    return raw;
  }

  template <typename T>
  T* AddChildView(T* view) {
    view->parent_ = this;
    view->SetWidget(widget_);
    children_.push_back(view);
    return view;
  }

  void RemoveChildView(View* view) {
    if (!view) return;
    auto it = std::find(children_.begin(), children_.end(), view);
    if (it != children_.end()) {
      children_.erase(it);
      view->parent_ = nullptr;
    }
    for (auto o_it = owned_children_.begin(); o_it != owned_children_.end(); ++o_it) {
      if (o_it->get() == view) {
        // Detach ownership safely
        o_it->release();
        owned_children_.erase(o_it);
        break;
      }
    }
  }

  std::unique_ptr<View> RemoveChildViewT(View* view) {
    if (!view) return nullptr;
    auto it = std::find(children_.begin(), children_.end(), view);
    if (it != children_.end()) {
      children_.erase(it);
      view->parent_ = nullptr;
    }
    for (auto o_it = owned_children_.begin(); o_it != owned_children_.end(); ++o_it) {
      if (o_it->get() == view) {
        std::unique_ptr<View> removed = std::move(*o_it);
        owned_children_.erase(o_it);
        return removed;
      }
    }
    return nullptr;
  }

  void RemoveAllChildViews() {
    for (View* child : children_) {
      if (child) {
        child->parent_ = nullptr;
      }
    }
    children_.clear();
    owned_children_.clear();
  }

  const std::vector<View*>& children() const { return children_; }
  size_t child_count() const { return children_.size(); }
  View* child_at(size_t index) const {
    return index < children_.size() ? children_[index] : nullptr;
  }
  View* parent() const { return parent_; }

  // Visibility & State
  virtual void SetVisible(bool visible) {
    visible_ = visible;
  }
  bool GetVisible() const { return visible_; }

  virtual void SetEnabled(bool enabled) {
    enabled_ = enabled;
  }
  bool GetEnabled() const { return enabled_; }

  // Modern Chromium PassKey Layout & Painting
  virtual void Layout(PassKey) {}
  void DeprecatedLayoutImmediately() { Layout(PassKey()); }
  void Layout() { DeprecatedLayoutImmediately(); }
  virtual void InvalidateLayout() { DeprecatedLayoutImmediately(); }

  // Event Handling
  virtual void OnMouseEntered() {}
  virtual void OnMouseExited() {}
  virtual bool OnMousePressed(const ui::MouseEvent& /*event*/) { return false; }
  virtual bool OnMouseDragged(const ui::MouseEvent& /*event*/) { return false; }
  virtual void OnMouseReleased(const ui::MouseEvent& /*event*/) {}
  virtual bool OnKeyPressed(const ui::KeyEvent& /*event*/) { return false; }

  virtual bool HitTestPoint(const gfx::Point& point) const {
    return point.x() >= bounds_.x() && point.x() < bounds_.x() + bounds_.width() &&
           point.y() >= bounds_.y() && point.y() < bounds_.y() + bounds_.height();
  }

  // Widget & Window Tree
  Widget* GetWidget() const { return widget_; }
  virtual void SetWidget(Widget* widget) {
    widget_ = widget;
    for (View* child : children_) {
      if (child) child->SetWidget(widget);
    }
  }

  FocusManager* GetFocusManager();

 protected:
  template <typename T>
  void LayoutSuperclass(View* view) {
    if (view) {
      static_cast<T*>(view)->T::Layout(PassKey());
    }
  }

 private:
  gfx::Rect bounds_;
  gfx::Size preferred_size_;
  bool visible_ = true;
  bool enabled_ = true;

  raw_ptr<View> parent_ = nullptr;
  raw_ptr<Widget> widget_ = nullptr;
  std::vector<View*> children_;
  std::vector<std::unique_ptr<View>> owned_children_;
};

}  // namespace views

#endif  // TESTS_STUBS_UI_VIEWS_VIEW_H_
