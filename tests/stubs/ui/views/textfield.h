// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_UI_VIEWS_TEXTFIELD_H_
#define TESTS_STUBS_UI_VIEWS_TEXTFIELD_H_

#include <string>
#include "ui/views/view.h"

namespace views {

class Textfield : public View {
 public:
  Textfield() = default;
  ~Textfield() override = default;

  void SetText(const std::string& text) { text_ = text; }
  const std::string& GetText() const { return text_; }

  void SetPlaceholderText(const std::string& text) { placeholder_ = text; }
  const std::string& GetPlaceholderText() const { return placeholder_; }

  void SelectAll() { is_all_selected_ = true; }
  bool IsAllSelected() const { return is_all_selected_; }

 private:
  std::string text_;
  std::string placeholder_;
  bool is_all_selected_ = false;
};

}  // namespace views

#endif  // TESTS_STUBS_UI_VIEWS_TEXTFIELD_H_
