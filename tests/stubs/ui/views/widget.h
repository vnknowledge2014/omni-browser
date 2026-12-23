// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_UI_VIEWS_WIDGET_H_
#define TESTS_STUBS_UI_VIEWS_WIDGET_H_

#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "content/public/browser/web_contents.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/views/view.h"

class Profile {
 public:
  explicit Profile(const std::string& name = "Default") : profile_name_(name) {}
  virtual ~Profile() = default;
  const std::string& GetProfileUserName() const { return profile_name_; }

 private:
  std::string profile_name_;
};

class TabStripModelObserver {
 public:
  virtual ~TabStripModelObserver() = default;
  virtual void OnTabInsertedAt(int /*index*/,
                               content::WebContents* /*contents*/,
                               bool /*foreground*/) {}
  virtual void OnTabClosingAt(int /*index*/,
                              content::WebContents* /*contents*/) {}
  virtual void OnActiveTabChanged(int /*old_index*/,
                                  int /*new_index*/,
                                  content::WebContents* /*new_contents*/) {}
};

class TabStripModel {
 public:
  virtual ~TabStripModel() = default;

  void AddObserver(TabStripModelObserver* observer) {
    if (observer &&
        std::find(observers_.begin(), observers_.end(), observer) == observers_.end()) {
      observers_.push_back(observer);
    }
  }

  void RemoveObserver(TabStripModelObserver* observer) {
    auto it = std::find(observers_.begin(), observers_.end(), observer);
    if (it != observers_.end()) {
      observers_.erase(it);
    }
  }

  virtual int count() const { return static_cast<int>(contents_.size()); }

  virtual content::WebContents* GetWebContentsAt(int index) const {
    if (index >= 0 && index < static_cast<int>(contents_.size())) {
      return contents_[index].get();
    }
    return nullptr;
  }

  virtual content::WebContents* GetActiveWebContents() const {
    return GetWebContentsAt(active_index_);
  }

  virtual void ActivateTabAt(int index) {
    if (index >= 0 && index < static_cast<int>(contents_.size())) {
      int old_index = active_index_;
      active_index_ = index;
      content::WebContents* active = GetWebContentsAt(active_index_);
      auto observers_copy = observers_;
      for (auto* obs : observers_copy) {
        obs->OnActiveTabChanged(old_index, active_index_, active);
      }
    }
  }

  virtual std::unique_ptr<content::WebContents> DetachWebContentsAtForInsertion(int index) {
    if (index >= 0 && index < static_cast<int>(contents_.size())) {
      auto ptr = std::move(contents_[index]);
      contents_.erase(contents_.begin() + index);
      if (active_index_ >= static_cast<int>(contents_.size())) {
        active_index_ = contents_.empty() ? 0 : static_cast<int>(contents_.size()) - 1;
      }
      return ptr;
    }
    return nullptr;
  }

  virtual void InsertWebContentsAt(int index,
                                   std::unique_ptr<content::WebContents> contents,
                                   int /*add_types*/ = 0) {
    if (index < 0 || index > static_cast<int>(contents_.size())) {
      index = static_cast<int>(contents_.size());
    }
    int old_index = active_index_;
    content::WebContents* raw = contents.get();
    contents_.insert(contents_.begin() + index, std::move(contents));
    active_index_ = index;
    auto observers_copy = observers_;
    for (auto* obs : observers_copy) {
      obs->OnTabInsertedAt(index, raw, true);
      obs->OnActiveTabChanged(old_index, active_index_, raw);
    }
  }

  virtual void CloseWebContentsAt(int index, uint32_t /*close_types*/ = 0) {
    if (index >= 0 && index < static_cast<int>(contents_.size())) {
      content::WebContents* closing = contents_[index].get();
      auto observers_copy = observers_;
      for (auto* obs : observers_copy) {
        obs->OnTabClosingAt(index, closing);
      }
      contents_.erase(contents_.begin() + index);
      if (active_index_ >= static_cast<int>(contents_.size())) {
        active_index_ = contents_.empty() ? 0 : static_cast<int>(contents_.size()) - 1;
      }
    }
  }

  int active_index() const { return active_index_; }

 private:
  std::vector<std::unique_ptr<content::WebContents>> contents_;
  std::vector<TabStripModelObserver*> observers_;
  int active_index_ = 0;
};

class Browser {
 public:
  enum Type {
    TYPE_NORMAL,
    TYPE_POPUP
  };

  explicit Browser(Profile* profile = nullptr, Type type = TYPE_NORMAL)
      : profile_(profile),
        type_(type),
        tab_strip_model_(std::make_unique<TabStripModel>()) {}
  virtual ~Browser() = default;

  Profile* profile() const { return profile_; }
  Type type() const { return type_; }
  TabStripModel* tab_strip_model() const { return tab_strip_model_.get(); }
  void* command_controller() const { return nullptr; }

 private:
  raw_ptr<Profile> profile_ = nullptr;
  Type type_ = TYPE_NORMAL;
  std::unique_ptr<TabStripModel> tab_strip_model_;
};

namespace views {

class FocusChangeListener {
 public:
  virtual ~FocusChangeListener() = default;
  virtual void OnWillChangeFocus(View* before, View* now) = 0;
  virtual void OnDidChangeFocus(View* before, View* now) = 0;
};

class FocusManager {
 public:
  FocusManager() = default;
  virtual ~FocusManager() = default;

  void AddFocusChangeListener(FocusChangeListener* listener) {
    if (listener) listeners_.push_back(listener);
  }

  void RemoveFocusChangeListener(FocusChangeListener* listener) {
    auto it = std::find(listeners_.begin(), listeners_.end(), listener);
    if (it != listeners_.end()) listeners_.erase(it);
  }

  void SetFocusedView(View* view) {
    if (focused_view_.get() == view) return;
    View* old = focused_view_.get();
    for (auto* l : listeners_) l->OnWillChangeFocus(old, view);
    focused_view_ = view;
    for (auto* l : listeners_) l->OnDidChangeFocus(old, view);
  }

  View* GetFocusedView() const { return focused_view_.get(); }

 private:
  raw_ptr<View> focused_view_ = nullptr;
  std::vector<FocusChangeListener*> listeners_;
};

class Widget {
 public:
  struct InitParams {
    enum Type {
      TYPE_WINDOW,
      TYPE_POPUP,
      TYPE_BUBBLE
    };
    Type type = TYPE_WINDOW;
    gfx::Rect bounds;
    raw_ptr<View> contents_view = nullptr;
    raw_ptr<Widget> parent = nullptr;
  };

  Widget() : focus_manager_(std::make_unique<FocusManager>()) {}
  virtual ~Widget() {
    if (contents_view_) {
      contents_view_->SetWidget(nullptr);
    }
  }

  virtual void Init(const InitParams& params) {
    bounds_ = params.bounds;
    if (params.contents_view) {
      SetContentsView(params.contents_view.get());
    }
  }

  virtual void Show() { visible_ = true; }
  virtual void Hide() { visible_ = false; }
  virtual void Close() { visible_ = false; }
  virtual void CloseNow() { Close(); }
  bool IsVisible() const { return visible_; }

  virtual void SetBounds(const gfx::Rect& bounds) {
    bounds_ = bounds;
    if (contents_view_) {
      contents_view_->SetBounds(0, 0, bounds.width(), bounds.height());
    }
  }

  const gfx::Rect& GetWindowBoundsInScreen() const { return bounds_; }
  const gfx::Rect& GetBounds() const { return bounds_; }
  const gfx::Rect& bounds() const { return bounds_; }

  template <typename T>
  T* SetContentsView(std::unique_ptr<T> view) {
    T* raw = view.get();
    owned_contents_view_ = std::move(view);
    contents_view_ = raw;
    raw->SetWidget(this);
    raw->SetBounds(0, 0, bounds_.width(), bounds_.height());
    return raw;
  }

  template <typename T>
  T* SetContentsView(T* view) {
    contents_view_ = view;
    view->SetWidget(this);
    view->SetBounds(0, 0, bounds_.width(), bounds_.height());
    return view;
  }

  View* GetContentsView() const { return contents_view_; }
  FocusManager* GetFocusManager() { return focus_manager_.get(); }

 private:
  gfx::Rect bounds_{0, 0, 800, 600};
  bool visible_ = false;
  raw_ptr<View> contents_view_ = nullptr;
  std::unique_ptr<View> owned_contents_view_;
  std::unique_ptr<FocusManager> focus_manager_;
};

inline FocusManager* View::GetFocusManager() {
  return widget_ ? widget_->GetFocusManager() : nullptr;
}

}  // namespace views

#endif  // TESTS_STUBS_UI_VIEWS_WIDGET_H_
