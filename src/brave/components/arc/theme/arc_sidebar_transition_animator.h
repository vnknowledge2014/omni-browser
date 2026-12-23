// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_THEME_ARC_SIDEBAR_TRANSITION_ANIMATOR_H_
#define BRAVE_COMPONENTS_ARC_THEME_ARC_SIDEBAR_TRANSITION_ANIMATOR_H_

#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/model/arc_model_observers.h"
#include "ui/gfx/geometry/rect.h"

namespace brave {

struct ARC_EXPORT SidebarLayoutGeometry {
  gfx::Rect sidebar_bounds;
  gfx::Rect contents_bounds;
  float sidebar_opacity = 1.0f;
  float elevation_shadow_opacity = 0.0f;
};

class ARC_EXPORT ArcSidebarTransitionAnimator {
 public:
  ArcSidebarTransitionAnimator();
  ~ArcSidebarTransitionAnimator() = default;

  void StartTransition(ArcSidebarMode from_mode,
                       ArcSidebarMode to_mode,
                       int sidebar_width,
                       const gfx::Rect& window_bounds,
                       base::TimeDelta duration = base::Milliseconds(250));

  bool IsAnimating() const { return is_animating_; }
  void UpdateProgress(float progress);  // progress in [0.0f, 1.0f]

  SidebarLayoutGeometry GetCurrentGeometry() const;

  static float SolveEmphasizedDecelerate(float progress);

 private:
  ArcSidebarMode from_mode_ = ArcSidebarMode::kAnchored;
  ArcSidebarMode to_mode_ = ArcSidebarMode::kAnchored;
  int sidebar_width_ = 320;
  gfx::Rect window_bounds_{0, 0, 1280, 800};
  base::TimeDelta duration_ = base::Milliseconds(250);
  float current_progress_ = 1.0f;
  bool is_animating_ = false;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_THEME_ARC_SIDEBAR_TRANSITION_ANIMATOR_H_
