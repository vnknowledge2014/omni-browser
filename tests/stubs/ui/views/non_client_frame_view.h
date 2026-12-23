// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_UI_VIEWS_NON_CLIENT_FRAME_VIEW_H_
#define TESTS_STUBS_UI_VIEWS_NON_CLIENT_FRAME_VIEW_H_

#include "ui/gfx/geometry/rect.h"
#include "ui/views/view.h"

namespace views {

// Standard Non-Client Frame View base class stub
class NonClientFrameView : public View {
 public:
  NonClientFrameView() = default;
  ~NonClientFrameView() override = default;

  NonClientFrameView(const NonClientFrameView&) = delete;
  NonClientFrameView& operator=(const NonClientFrameView&) = delete;

  // Non-client hit test returning Win32 / Views hit test codes (HTCLIENT, HTCAPTION, etc.)
  virtual int NonClientHitTest(const gfx::Point& point) = 0;

  // Client view bounds calculation
  virtual gfx::Rect GetBoundsForClientView() const {
    return bounds();
  }

  virtual gfx::Rect GetWindowBoundsForClientBounds(const gfx::Rect& client_bounds) const {
    return client_bounds;
  }

  virtual void ResetWindowControls() {}
  virtual void UpdateWindowIcon() {}
  virtual void UpdateWindowTitle() {}
  virtual void SizeConstraintsChanged() {}
};

}  // namespace views

#endif  // TESTS_STUBS_UI_VIEWS_NON_CLIENT_FRAME_VIEW_H_
