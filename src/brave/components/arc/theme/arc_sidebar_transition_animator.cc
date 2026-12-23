// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/theme/arc_sidebar_transition_animator.h"

#include <algorithm>
#include <cmath>

namespace brave {

ArcSidebarTransitionAnimator::ArcSidebarTransitionAnimator() = default;

void ArcSidebarTransitionAnimator::StartTransition(
    ArcSidebarMode from_mode,
    ArcSidebarMode to_mode,
    int sidebar_width,
    const gfx::Rect& window_bounds,
    base::TimeDelta duration) {
  from_mode_ = from_mode;
  to_mode_ = to_mode;
  sidebar_width_ = sidebar_width;
  window_bounds_ = window_bounds;
  duration_ = duration;
  current_progress_ = (from_mode == to_mode) ? 1.0f : 0.0f;
  is_animating_ = (from_mode != to_mode);
}

void ArcSidebarTransitionAnimator::UpdateProgress(float progress) {
  current_progress_ = std::clamp(progress, 0.0f, 1.0f);
  if (current_progress_ >= 1.0f) {
    is_animating_ = false;
  }
}

float ArcSidebarTransitionAnimator::SolveEmphasizedDecelerate(float progress) {
  // Cubic Bezier (0.2, 0.0, 0.0, 1.0)
  // x1 = 0.2, y1 = 0.0, x2 = 0.0, y2 = 1.0
  float p = std::clamp(progress, 0.0f, 1.0f);
  if (p <= 0.0f) return 0.0f;
  if (p >= 1.0f) return 1.0f;

  constexpr float x1 = 0.20f;
  constexpr float x2 = 0.00f;
  constexpr float y1 = 0.00f;
  constexpr float y2 = 1.0f;

  // Newton-Raphson to solve x(t) = p
  float t = p;
  for (int i = 0; i < 5; ++i) {
    float one_minus_t = 1.0f - t;
    float x_t = 3.0f * one_minus_t * one_minus_t * t * x1 +
                3.0f * one_minus_t * t * t * x2 +
                t * t * t;
    float dx_t = 3.0f * one_minus_t * one_minus_t * x1 +
                 6.0f * one_minus_t * t * (x2 - x1) +
                 3.0f * t * t * (1.0f - x2);
    if (std::fabs(dx_t) < 1e-6f) break;
    float delta = (x_t - p) / dx_t;
    t = std::clamp(t - delta, 0.0f, 1.0f);
  }

  float one_minus_t = 1.0f - t;
  float y_t = 3.0f * one_minus_t * one_minus_t * t * y1 +
              3.0f * one_minus_t * t * t * y2 +
              t * t * t;
  return std::clamp(y_t, 0.0f, 1.0f);
}

SidebarLayoutGeometry ArcSidebarTransitionAnimator::GetCurrentGeometry() const {
  SidebarLayoutGeometry geom;
  float eased = SolveEmphasizedDecelerate(current_progress_);
  int W = sidebar_width_;
  int win_w = window_bounds_.width();
  int win_h = window_bounds_.height();

  if (!is_animating_) {
    switch (to_mode_) {
      case ArcSidebarMode::kAnchored:
        geom.sidebar_bounds = gfx::Rect(0, 0, W, win_h);
        geom.contents_bounds = gfx::Rect(W, 0, std::max(0, win_w - W), win_h);
        geom.sidebar_opacity = 1.0f;
        geom.elevation_shadow_opacity = 0.0f;
        break;
      case ArcSidebarMode::kFloating:
        geom.sidebar_bounds = gfx::Rect(0, 0, W, win_h);
        geom.contents_bounds = gfx::Rect(0, 0, win_w, win_h);
        geom.sidebar_opacity = 1.0f;
        geom.elevation_shadow_opacity = 1.0f;
        break;
      case ArcSidebarMode::kHidden:
        geom.sidebar_bounds = gfx::Rect(-W, 0, 0, win_h);
        geom.contents_bounds = gfx::Rect(0, 0, win_w, win_h);
        geom.sidebar_opacity = 0.0f;
        geom.elevation_shadow_opacity = 0.0f;
        break;
    }
    return geom;
  }

  // Transitions:
  if (from_mode_ == ArcSidebarMode::kAnchored && to_mode_ == ArcSidebarMode::kHidden) {
    int cur_w = static_cast<int>(W * (1.0f - eased));
    geom.sidebar_bounds = gfx::Rect(0, 0, cur_w, win_h);
    geom.contents_bounds = gfx::Rect(cur_w, 0, win_w - cur_w, win_h);
    geom.sidebar_opacity = 1.0f - eased;
    geom.elevation_shadow_opacity = 0.0f;
  } else if (from_mode_ == ArcSidebarMode::kHidden && to_mode_ == ArcSidebarMode::kAnchored) {
    int cur_w = static_cast<int>(W * eased);
    geom.sidebar_bounds = gfx::Rect(0, 0, cur_w, win_h);
    geom.contents_bounds = gfx::Rect(cur_w, 0, win_w - cur_w, win_h);
    geom.sidebar_opacity = eased;
    geom.elevation_shadow_opacity = 0.0f;
  } else if (from_mode_ == ArcSidebarMode::kHidden && to_mode_ == ArcSidebarMode::kFloating) {
    // Zero reflow on contents
    int cur_x = static_cast<int>(-W * (1.0f - eased));
    geom.sidebar_bounds = gfx::Rect(cur_x, 0, W, win_h);
    geom.contents_bounds = gfx::Rect(0, 0, win_w, win_h);
    geom.sidebar_opacity = eased;
    geom.elevation_shadow_opacity = eased;
  } else if (from_mode_ == ArcSidebarMode::kFloating && to_mode_ == ArcSidebarMode::kHidden) {
    // Zero reflow on contents
    int cur_x = static_cast<int>(-W * eased);
    geom.sidebar_bounds = gfx::Rect(cur_x, 0, W, win_h);
    geom.contents_bounds = gfx::Rect(0, 0, win_w, win_h);
    geom.sidebar_opacity = 1.0f - eased;
    geom.elevation_shadow_opacity = 1.0f - eased;
  } else if (from_mode_ == ArcSidebarMode::kAnchored && to_mode_ == ArcSidebarMode::kFloating) {
    int cur_contents_x = static_cast<int>(W * (1.0f - eased));
    geom.sidebar_bounds = gfx::Rect(0, 0, W, win_h);
    geom.contents_bounds = gfx::Rect(cur_contents_x, 0, win_w - cur_contents_x, win_h);
    geom.sidebar_opacity = 1.0f;
    geom.elevation_shadow_opacity = eased;
  } else if (from_mode_ == ArcSidebarMode::kFloating && to_mode_ == ArcSidebarMode::kAnchored) {
    int cur_contents_x = static_cast<int>(W * eased);
    geom.sidebar_bounds = gfx::Rect(0, 0, W, win_h);
    geom.contents_bounds = gfx::Rect(cur_contents_x, 0, win_w - cur_contents_x, win_h);
    geom.sidebar_opacity = 1.0f;
    geom.elevation_shadow_opacity = 1.0f - eased;
  } else {
    geom.sidebar_bounds = gfx::Rect(0, 0, W, win_h);
    geom.contents_bounds = gfx::Rect(W, 0, win_w - W, win_h);
  }

  return geom;
}

}  // namespace brave
