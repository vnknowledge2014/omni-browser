// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_NON_CLIENT_FRAME_VIEW_H_
#define TESTS_STUBS_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_NON_CLIENT_FRAME_VIEW_H_

#include "ui/views/non_client_frame_view.h"

// Clean-Room Chromium BrowserNonClientFrameView base class stub.
class BrowserNonClientFrameView : public views::NonClientFrameView {
 public:
  BrowserNonClientFrameView() = default;
  ~BrowserNonClientFrameView() override = default;

  BrowserNonClientFrameView(const BrowserNonClientFrameView&) = delete;
  BrowserNonClientFrameView& operator=(const BrowserNonClientFrameView&) = delete;

  // BrowserNonClientFrameView hooks mirrored from Chromium's frame hierarchy.
  void ResetWindowControls() override {}
  void UpdateWindowIcon() override {}
  void UpdateWindowTitle() override {}
  void SizeConstraintsChanged() override {}
};

#endif  // TESTS_STUBS_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_NON_CLIENT_FRAME_VIEW_H_
