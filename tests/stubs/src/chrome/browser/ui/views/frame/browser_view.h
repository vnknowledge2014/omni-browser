// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_SRC_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_VIEW_H_
#define TESTS_STUBS_SRC_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_VIEW_H_

#include "ui/views/view.h"
#include "ui/views/widget.h"

class Browser;

// Upstream Chromium BrowserView stub resolved via Brave chromium_src include:
// #include "src/chrome/browser/ui/views/frame/browser_view.h"
class BrowserView : public views::View {
 public:
  BrowserView() = default;
  explicit BrowserView(Browser* browser) : browser_(browser) {}
  ~BrowserView() override = default;

  Browser* browser() const { return browser_; }

 private:
  Browser* browser_ = nullptr;
};

#endif  // TESTS_STUBS_SRC_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_VIEW_H_
