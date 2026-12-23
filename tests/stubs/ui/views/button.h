// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_UI_VIEWS_BUTTON_H_
#define TESTS_STUBS_UI_VIEWS_BUTTON_H_

#include <string>
#include <utility>
#include "base/functional/callback.h"
#include "ui/views/view.h"

namespace views {

class Button : public View {
 public:
  using PressedCallback = base::RepeatingClosure;

  Button() = default;
  explicit Button(PressedCallback callback) : callback_(std::move(callback)) {}
  ~Button() override = default;

  void SetCallback(PressedCallback callback) {
    callback_ = std::move(callback);
  }

  void SetText(const std::string& text) { text_ = text; }
  const std::string& GetText() const { return text_; }

  void NotifyClick() {
    if (callback_) {
      callback_.Run();
    }
  }

  bool OnMousePressed(const ui::MouseEvent& /*event*/) override {
    NotifyClick();
    return true;
  }

 private:
  PressedCallback callback_;
  std::string text_;
};

}  // namespace views

#endif  // TESTS_STUBS_UI_VIEWS_BUTTON_H_
