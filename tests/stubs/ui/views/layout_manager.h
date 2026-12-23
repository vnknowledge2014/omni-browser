// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_UI_VIEWS_LAYOUT_MANAGER_H_
#define TESTS_STUBS_UI_VIEWS_LAYOUT_MANAGER_H_

#include "ui/views/view.h"

namespace views {

class LayoutManager {
 public:
  virtual ~LayoutManager() = default;

  virtual void Layout(View* host) = 0;
  virtual gfx::Size GetPreferredSize(const View* host) const = 0;
};

}  // namespace views

#endif  // TESTS_STUBS_UI_VIEWS_LAYOUT_MANAGER_H_
