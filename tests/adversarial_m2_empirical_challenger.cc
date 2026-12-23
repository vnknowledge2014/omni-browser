// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Re-Arc Milestone 2 Deep Adversarial Challenger & Stress Test
// Written by teamwork_challenger (challenger_m2_1) to independently and
// empirically challenge Native Views UI and Theme Engine components.

#include <algorithm>
#include <cassert>
#include <cmath>
#include <iomanip>
#include <iostream>
#include <limits>
#include <memory>
#include <random>
#include <sstream>
#include <string>
#include <vector>

#include "base/time/time.h"
#include "brave/browser/ui/arc/arc_command_bar_view.h"
#include "brave/browser/ui/arc/arc_multi_pane_container_view.h"
#include "brave/browser/ui/arc/arc_sidebar_view.h"
#include "brave/components/arc/model/arc_sidebar_model.h"
#include "brave/components/arc/model/arc_space_model.h"
#include "brave/components/arc/model/arc_split_view_model.h"
#include "brave/components/arc/model/arc_tab_item.h"
#include "brave/components/arc/model/space_tab_model_coordinator.h"
#include "brave/components/arc/theme/arc_sidebar_transition_animator.h"
#include "brave/components/arc/theme/arc_space_theme.h"
#include "brave/components/arc/theme/arc_space_theme_engine.h"
#include "content/public/browser/web_contents.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/views/widget.h"

namespace {

int g_failures = 0;
int g_assertions = 0;

#define EXPECT_TRUE(cond, msg) \
  do { \
    g_assertions++; \
    if (!(cond)) { \
      g_failures++; \
      std::cerr << "  [FAIL] " << msg << " (" << __FILE__ << ":" << __LINE__ << ")\n"; \
    } \
  } while (0)

#define EXPECT_FALSE(cond, msg) EXPECT_TRUE(!(cond), msg)

#define EXPECT_NEAR(val1, val2, eps, msg) \
  do { \
    g_assertions++; \
    if (std::fabs((val1) - (val2)) > (eps)) { \
      g_failures++; \
      std::cerr << "  [FAIL] " << msg << ": expected " << (val2) << " +/- " << (eps) \
                << ", got " << (val1) << " (" << __FILE__ << ":" << __LINE__ << ")\n"; \
    } \
  } while (0)

#define EXPECT_GE(val1, val2, msg) \
  do { \
    g_assertions++; \
    if ((val1) < (val2)) { \
      g_failures++; \
      std::cerr << "  [FAIL] " << msg << ": expected >= " << (val2) \
                << ", got " << (val1) << " (" << __FILE__ << ":" << __LINE__ << ")\n"; \
    } \
  } while (0)

#define EXPECT_LE(val1, val2, msg) \
  do { \
    g_assertions++; \
    if ((val1) > (val2)) { \
      g_failures++; \
      std::cerr << "  [FAIL] " << msg << ": expected <= " << (val2) \
                << ", got " << (val1) << " (" << __FILE__ << ":" << __LINE__ << ")\n"; \
    } \
  } while (0)

#define EXPECT_EQ(val1, val2, msg) \
  do { \
    g_assertions++; \
    if ((val1) != (val2)) { \
      g_failures++; \
      std::cerr << "  [FAIL] " << msg << ": expected " << (val2) \
                << ", got " << (val1) << " (" << __FILE__ << ":" << __LINE__ << ")\n"; \
    } \
  } while (0)

// =============================================================================
// CHALLENGE 1: Split View Container & Split View Model
// =============================================================================

void Challenge1_1_LayoutClampingAndResponsiveCollapse() {
  std::cout << "\n--- Challenge 1.1: Layout Clamping & Auto-Collapse Boundaries ---\n";

  // Test 1.1.1: Auto-collapse when container is narrower than minimum width for 2 panes
  // kMinSplitPaneWidth = 320, kDividerBreadth = 8.
  // Required width for 2 panes = 2 * 320 + 8 = 648px.
  // Test critical boundary widths: 650, 648, 647, 640, 639, 600, 320, 200.
  {
    std::cout << "Testing auto-collapse on narrow container...\n";
    brave::ArcMultiPaneContainerView container;
    auto contents0 = std::make_unique<content::WebContents>();
    auto contents1 = std::make_unique<content::WebContents>();

    container.SetBounds(0, 0, 800, 600);
    container.AttachPane("tab_0", contents0.get(), 0.5f);
    container.AttachPane("tab_1", contents1.get(), 0.5f);
    EXPECT_EQ(container.pane_count(), size_t{2}, "Initial pane count should be 2");

    // Width = 650: >= 648px -> should NOT collapse
    container.SetBounds(0, 0, 650, 600);
    container.Layout();
    EXPECT_EQ(container.pane_count(), size_t{2}, "At width 650, 2 panes should remain");

    // Width = 647: < 648px (the 2 * 320 + 8 minimum required for 2 panes with divider)
    // Does it collapse to 1 pane?
    container.SetBounds(0, 0, 647, 600);
    container.Layout();
    std::cout << "  [Observe] Container width 647px -> pane_count: " << container.pane_count() << "\n";
    if (container.pane_count() == 2) {
      int p0_w = container.GetPaneAt(0)->width();
      int p1_w = container.GetPaneAt(1)->width();
      std::cout << "  [Observe] Pane 0 width: " << p0_w << ", Pane 1 width: " << p1_w << "\n";
      EXPECT_GE(p0_w, 320, "Pane 0 width must be >= 320px");
      EXPECT_GE(p1_w, 320, "Pane 1 width must be >= 320px");
    }

    // Width = 640: exactly 2 * 320px, but 8px divider makes available_w = 632px < 640px!
    // Check if it collapsed or if it kept 2 panes and violated the 320px clamp!
    brave::ArcMultiPaneContainerView container640;
    container640.SetBounds(0, 0, 800, 600);
    container640.AttachPane("t0", contents0.get(), 0.5f);
    container640.AttachPane("t1", contents1.get(), 0.5f);
    container640.SetBounds(0, 0, 640, 600);
    container640.Layout();
    std::cout << "  [Observe] Container width 640px -> pane_count: " << container640.pane_count() << "\n";
    if (container640.pane_count() == 2) {
      int p0_w = container640.GetPaneAt(0)->width();
      int p1_w = container640.GetPaneAt(1)->width();
      std::cout << "  [Observe] Pane 0 width: " << p0_w << ", Pane 1 width: " << p1_w << "\n";
      EXPECT_GE(p0_w, 320, "Pane 0 width must be >= 320px when uncollapsed");
      EXPECT_GE(p1_w, 320, "Pane 1 width must be >= 320px when uncollapsed");
    } else {
      EXPECT_EQ(container640.pane_count(), size_t{1}, "Container width 640 should auto-collapse to 1 pane");
    }

    // Width = 639: strictly < 640px -> should collapse
    brave::ArcMultiPaneContainerView container639;
    container639.SetBounds(0, 0, 800, 600);
    container639.AttachPane("t0", contents0.get(), 0.5f);
    container639.AttachPane("t1", contents1.get(), 0.5f);
    container639.SetBounds(0, 0, 639, 600);
    container639.Layout();
    EXPECT_EQ(container639.pane_count(), size_t{1}, "Container width 639 must auto-collapse to 1 pane");
  }

  // Test 1.1.2: Minimum Width Clamping Under Extreme Divider Dragging
  {
    std::cout << "Testing minimum width clamping under divider dragging...\n";
    brave::ArcMultiPaneContainerView container;
    brave::ArcSplitViewModel model("split_1", "space_1");
    container.BindSplitViewModel(&model);
    container.SetBounds(0, 0, 1000, 600);

    auto c0 = std::make_unique<content::WebContents>();
    auto c1 = std::make_unique<content::WebContents>();
    container.AttachPane("p0", c0.get(), 0.5f);
    container.AttachPane("p1", c1.get(), 0.5f);

    // Initial layout
    container.Layout();
    EXPECT_GE(container.GetPaneAt(0)->width(), 320, "Initial pane 0 >= 320px");
    EXPECT_GE(container.GetPaneAt(1)->width(), 320, "Initial pane 1 >= 320px");

    // Drag far left: delta_x = -500 (attempt to collapse pane 0 to 0)
    container.OnDividerDragged(0, -500, 0);
    EXPECT_GE(container.GetPaneAt(0)->width(), 320, "Pane 0 clamped to >= 320px after extreme left drag");
    EXPECT_GE(container.GetPaneAt(1)->width(), 320, "Pane 1 clamped to >= 320px after extreme left drag");

    // Drag far right: delta_x = +1000 (attempt to collapse pane 1 to 0)
    container.OnDividerDragged(0, 1000, 0);
    EXPECT_GE(container.GetPaneAt(0)->width(), 320, "Pane 0 clamped to >= 320px after extreme right drag");
    EXPECT_GE(container.GetPaneAt(1)->width(), 320, "Pane 1 clamped to >= 320px after extreme right drag");
  }
}

void Challenge1_2_FractionalDividerNormalization() {
  std::cout << "\n--- Challenge 1.2: Fractional Divider Normalization (sum f_i == 1.0) ---\n";

  brave::ArcSplitViewModel model("split_norm", "space_1");
  auto c = std::make_unique<content::WebContents>();

  // Add pane 1
  model.AddPane("t1", c.get(), 0.7f);
  EXPECT_NEAR(model.panes()[0].width_factor, 1.0f, 1e-5f, "Single pane factor must be 1.0");

  // Add pane 2 with width_factor 0.4
  model.AddPane("t2", c.get(), 0.4f);
  float sum2 = model.panes()[0].width_factor + model.panes()[1].width_factor;
  EXPECT_NEAR(sum2, 1.0f, 1e-4f, "Sum of 2 panes must be 1.0");
  EXPECT_NEAR(model.panes()[1].width_factor, 0.4f, 1e-4f, "Pane 2 factor must be 0.4");
  EXPECT_NEAR(model.panes()[0].width_factor, 0.6f, 1e-4f, "Pane 0 factor must be 0.6");

  // Add pane 3 with default equal share
  model.AddPane("t3", c.get(), 0.0f);
  float sum3 = 0.0f;
  for (const auto& p : model.panes()) sum3 += p.width_factor;
  EXPECT_NEAR(sum3, 1.0f, 1e-4f, "Sum of 3 panes must be 1.0");

  // Add pane 4 with factor 0.25
  model.AddPane("t4", c.get(), 0.25f);
  float sum4 = 0.0f;
  for (const auto& p : model.panes()) sum4 += p.width_factor;
  EXPECT_NEAR(sum4, 1.0f, 1e-4f, "Sum of 4 panes must be 1.0");

  // Adversarial factor setting: extreme and out-of-range values
  model.SetPaneWidthFactor(0, 0.01f);  // below min clamp 0.05
  EXPECT_GE(model.panes()[0].width_factor, 0.049f, "Factor 0 clamped to >= 0.05");
  float sum_clamped1 = 0.0f;
  for (const auto& p : model.panes()) sum_clamped1 += p.width_factor;
  EXPECT_NEAR(sum_clamped1, 1.0f, 1e-4f, "Sum after clamping must remain 1.0");

  model.SetPaneWidthFactor(1, 0.99f);  // above max clamp 0.95
  EXPECT_LE(model.panes()[1].width_factor, 0.951f, "Factor 1 clamped to <= 0.95");
  float sum_clamped2 = 0.0f;
  for (const auto& p : model.panes()) sum_clamped2 += p.width_factor;
  EXPECT_NEAR(sum_clamped2, 1.0f, 1e-4f, "Sum after max clamp must remain 1.0");

  // Remove pane and check normalization
  model.RemovePane("t2");
  EXPECT_EQ(model.pane_count(), size_t{3}, "Pane count after removal is 3");
  float sum_rem = 0.0f;
  for (const auto& p : model.panes()) sum_rem += p.width_factor;
  EXPECT_NEAR(sum_rem, 1.0f, 1e-4f, "Sum after removal must be 1.0");
}

void Challenge1_3_AudioArbitrationConcurrency() {
  std::cout << "\n--- Challenge 1.3: Audio Arbitration with Concurrent Tabs ---\n";

  // Subcase A: Standalone ArcMultiPaneContainerView (no model)
  {
    brave::ArcMultiPaneContainerView container;
    auto c0 = std::make_unique<content::WebContents>();
    auto c1 = std::make_unique<content::WebContents>();
    auto c2 = std::make_unique<content::WebContents>();
    container.AttachPane("tab_A", c0.get());
    container.AttachPane("tab_B", c1.get());
    container.AttachPane("tab_C", c2.get());

    // Initially silent
    EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_A", "Fallback to first tab when all silent");

    // tab_A produces audio
    container.SetPaneAudible("tab_A", true);
    EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_A", "tab_A is audible");

    // tab_B also produces audio concurrently (newest active audible tab)
    container.SetPaneAudible("tab_B", true);
    std::cout << "  [No Model] Concurrent audio: tab_A + tab_B -> winner: "
              << container.GetAudioArbitrationTabId() << "\n";
    EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_B", "Newest audible tab_B should win arbitration");

    // tab_B ceases audio -> tab_A should resume arbitration
    container.SetPaneAudible("tab_B", false);
    EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_A", "tab_A wins after tab_B stops");

    // tab_A ceases audio -> fallback
    container.SetPaneAudible("tab_A", false);
    EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_A", "Fallback to first tab when silent");
  }

  // Subcase B: ArcMultiPaneContainerView BOUND TO ArcSplitViewModel
  {
    brave::ArcMultiPaneContainerView container;
    brave::ArcSplitViewModel model("split_audio", "space_1");
    container.BindSplitViewModel(&model);

    auto c0 = std::make_unique<content::WebContents>();
    auto c1 = std::make_unique<content::WebContents>();
    auto c2 = std::make_unique<content::WebContents>();
    container.AttachPane("tab_A", c0.get());
    container.AttachPane("tab_B", c1.get());
    container.AttachPane("tab_C", c2.get());

    // Focus on silent tab_C
    model.SetFocusedTabId("tab_C");
    container.SetActivePaneIndex(2);

    // tab_A produces audio
    container.SetPaneAudible("tab_A", true);
    std::string winner1 = container.GetAudioArbitrationTabId();
    std::cout << "  [With Model] tab_A audible (focus on C) -> winner: " << winner1 << "\n";
    EXPECT_EQ(winner1, "tab_A", "tab_A is audible and wins over silent focused C");

    // tab_B produces audio concurrently
    container.SetPaneAudible("tab_B", true);
    std::string winner2 = container.GetAudioArbitrationTabId();
    std::cout << "  [With Model] tab_A + tab_B audible (focus on C) -> winner: " << winner2 << "\n";
    // Observe whether model prioritizes tab_A (iteration order) or tab_B (newest audible)
    if (winner2 != "tab_B") {
      std::cout << "  [CHALLENGE FINDING] ArcSplitViewModel iterates panes in index order and yields "
                << winner2 << " instead of newest audible tab_B!\n";
    }

    // Now focused tab_C becomes audible -> Tier 1: focused audible must win immediately!
    container.SetPaneAudible("tab_C", true);
    std::string winner3 = container.GetAudioArbitrationTabId();
    EXPECT_EQ(winner3, "tab_C", "Focused audible tab_C must win Tier 1 immediately");
  }
}

// =============================================================================
// CHALLENGE 2: Theme Engine & Transition Animator
// =============================================================================

void Challenge2_1_ContrastRatioBoundariesAndMidtoneBand() {
  std::cout << "\n--- Challenge 2.1: Contrast Ratio Boundaries & Mid-Tone Scrim ---\n";

  // 1. Pure black vs pure white: theoretical maximum is exactly 21.0:1
  {
    brave::ColorRGBA black{0.0f, 0.0f, 0.0f, 1.0f};
    brave::ColorRGBA white{1.0f, 1.0f, 1.0f, 1.0f};
    float cr_max = brave::ArcSpaceThemeEngine::CalculateContrastRatio(black, white);
    std::cout << "  Pure Black vs Pure White Contrast Ratio: " << cr_max << ":1\n";
    EXPECT_NEAR(cr_max, 21.0f, 1e-4f, "Pure black vs pure white contrast ratio must be 21.0:1");
  }

  // 2. Critical mid-tone band L_bg in [0.15, 0.25]
  // Theoretical crossover where (1.05)/(L+0.05) == (L+0.05)/0.05 occurs at L = sqrt(0.0525) - 0.05 ≈ 0.17912878
  // At this minimum point, CR against pure black or pure white is sqrt(21) ≈ 4.58257 > 4.5:1.
  {
    std::cout << "Testing critical midtone band L_bg in [0.15, 0.25] across 1,000 steps...\n";
    int violations = 0;
    float min_cr_found = 100.0f;
    float l_at_min = 0.0f;

    for (int i = 0; i <= 1000; ++i) {
      float l_target = 0.15f + (0.10f * i / 1000.0f);
      // Construct a grey color with relative luminance approximately l_target
      // L = c_lin, so c = inverse_linear(l_target)
      float c = (l_target <= 0.04045f / 12.92f)
                    ? l_target * 12.92f
                    : (1.055f * std::pow(l_target, 1.0f / 2.4f) - 0.055f);
      c = std::clamp(c, 0.0f, 1.0f);

      brave::ArcSpaceTheme theme;
      theme.type = brave::GradientType::kSingleColor;
      theme.single_color = brave::ColorRGBA{c, c, c, 1.0f};

      auto palette = brave::ArcSpaceThemeEngine::ResolveSpaceTheme(theme);
      if (palette.primary_contrast_ratio < min_cr_found) {
        min_cr_found = palette.primary_contrast_ratio;
        l_at_min = palette.background_luminance;
      }
      if (!palette.is_wcag_aa || palette.primary_contrast_ratio < 4.5f) {
        violations++;
      }
    }

    std::cout << "  Lowest primary contrast ratio in midtone band: " << min_cr_found
              << ":1 (at L_bg = " << l_at_min << ")\n";
    EXPECT_EQ(violations, 0, "Zero WCAG AA contrast violations in critical midtone band");
    EXPECT_GE(min_cr_found, 4.5f, "Minimum contrast ratio in midtone band must be >= 4.5:1");
  }

  // 3. Extreme and out-of-range color inputs
  {
    std::cout << "Testing extreme and out-of-range color inputs...\n";

    // Sub-zero RGB
    brave::ArcSpaceTheme negative_theme;
    negative_theme.type = brave::GradientType::kSingleColor;
    negative_theme.single_color = brave::ColorRGBA{-2.0f, -0.5f, -10.0f, 1.0f};
    auto neg_palette = brave::ArcSpaceThemeEngine::ResolveSpaceTheme(negative_theme);
    EXPECT_TRUE(neg_palette.is_wcag_aa, "Negative RGB components clamped and satisfy WCAG AA");
    EXPECT_GE(neg_palette.primary_contrast_ratio, 4.5f, "Negative RGB contrast >= 4.5");

    // Hyper-range RGB > 1.0
    brave::ArcSpaceTheme hyper_theme;
    hyper_theme.type = brave::GradientType::kSingleColor;
    hyper_theme.single_color = brave::ColorRGBA{10.0f, 50.0f, 100.0f, 1.0f};
    auto hyper_palette = brave::ArcSpaceThemeEngine::ResolveSpaceTheme(hyper_theme);
    EXPECT_TRUE(hyper_palette.is_wcag_aa, "Hyper-range RGB clamped and satisfy WCAG AA");
    EXPECT_GE(hyper_palette.primary_contrast_ratio, 4.5f, "Hyper-range RGB contrast >= 4.5");

    // NaN components
    brave::ArcSpaceTheme nan_theme;
    nan_theme.type = brave::GradientType::kSingleColor;
    float nan_val = std::numeric_limits<float>::quiet_NaN();
    nan_theme.single_color = brave::ColorRGBA{nan_val, nan_val, nan_val, 1.0f};
    auto nan_palette = brave::ArcSpaceThemeEngine::ResolveSpaceTheme(nan_theme);
    std::cout << "  [Observe] NaN color input primary_contrast_ratio: "
              << nan_palette.primary_contrast_ratio << ", is_wcag_aa: "
              << (nan_palette.is_wcag_aa ? "true" : "false") << "\n";
  }
}

void Challenge2_2_CubicBezierMonotonicityAndZeroReflow() {
  std::cout << "\n--- Challenge 2.2: Cubic-Bezier Monotonicity & Zero-Reflow Invariants ---\n";

  // Test 2.2.1: Monotonicity of SolveEmphasizedDecelerate over 100,000 samples
  {
    std::cout << "Testing cubic-bezier easing monotonicity over [0, 1] (100,000 steps)...\n";
    constexpr int kSteps = 100000;
    float prev_y = 0.0f;
    int inversions = 0;
    float max_inversion_delta = 0.0f;

    for (int i = 0; i <= kSteps; ++i) {
      float p = static_cast<float>(i) / static_cast<float>(kSteps);
      float y = brave::ArcSidebarTransitionAnimator::SolveEmphasizedDecelerate(p);

      EXPECT_GE(y, 0.0f, "y(p) must be >= 0.0");
      EXPECT_LE(y, 1.0f, "y(p) must be <= 1.0");

      if (i > 0 && y < prev_y) {
        float delta = prev_y - y;
        if (delta > 1e-7f) {
          inversions++;
          if (delta > max_inversion_delta) {
            max_inversion_delta = delta;
          }
        }
      }
      prev_y = y;
    }

    std::cout << "  Monotonicity check (delta > 1e-7): " << inversions
              << " macroscopic inversions (max float rounding noise = "
              << max_inversion_delta << ")\n";
    EXPECT_EQ(inversions, 0, "SolveEmphasizedDecelerate must be monotonically non-decreasing modulo float precision");
  }

  // Test 2.2.2: Zero-reflow invariant in floating mode
  {
    std::cout << "Testing zero-reflow invariant during kHidden <-> kFloating transitions...\n";
    brave::ArcSidebarTransitionAnimator animator;
    gfx::Rect window_bounds(0, 0, 1440, 900);
    int sidebar_width = 300;

    // Transition 1: kHidden -> kFloating
    animator.StartTransition(brave::ArcSidebarMode::kHidden,
                             brave::ArcSidebarMode::kFloating,
                             sidebar_width,
                             window_bounds);

    for (int step = 0; step <= 100; ++step) {
      float progress = step / 100.0f;
      animator.UpdateProgress(progress);
      auto geom = animator.GetCurrentGeometry();

      // Zero-reflow invariant: contents_bounds MUST remain exactly equal to full window bounds!
      EXPECT_EQ(geom.contents_bounds.x(), 0, "Contents bounds x must remain 0 during floating transition");
      EXPECT_EQ(geom.contents_bounds.y(), 0, "Contents bounds y must remain 0 during floating transition");
      EXPECT_EQ(geom.contents_bounds.width(), 1440, "Contents width must remain 1440px (zero reflow)");
      EXPECT_EQ(geom.contents_bounds.height(), 900, "Contents height must remain 900px (zero reflow)");

      // Sidebar slides in from -sidebar_width to 0
      EXPECT_LE(geom.sidebar_bounds.x(), 0, "Sidebar x must be <= 0");
      if (animator.IsAnimating()) {
        EXPECT_EQ(geom.sidebar_bounds.width(), sidebar_width, "Sidebar width must remain fixed during slide");
      }
    }

    // Transition 2: kFloating -> kHidden
    animator.StartTransition(brave::ArcSidebarMode::kFloating,
                             brave::ArcSidebarMode::kHidden,
                             sidebar_width,
                             window_bounds);

    for (int step = 0; step <= 100; ++step) {
      float progress = step / 100.0f;
      animator.UpdateProgress(progress);
      auto geom = animator.GetCurrentGeometry();

      EXPECT_EQ(geom.contents_bounds.x(), 0, "Contents bounds x must remain 0 during floating exit");
      EXPECT_EQ(geom.contents_bounds.width(), 1440, "Contents width must remain 1440px during floating exit");
      if (animator.IsAnimating()) {
        EXPECT_EQ(geom.sidebar_bounds.width(), sidebar_width, "Sidebar width remains constant during exit animation");
      }
    }
  }
}

// =============================================================================
// CHALLENGE 3: Sidebar & Command Bar
// =============================================================================

void Challenge3_1_RapidSidebarModeTransitions() {
  std::cout << "\n--- Challenge 3.1: Rapid Sidebar Mode Transitions (kAnchored <-> kFloating <-> kHidden) ---\n";

  brave::ArcSidebarModel model;
  auto coordinator = std::make_unique<brave::SpaceTabModelCoordinator>(&model, nullptr);
  brave::ArcSidebarView sidebar(&model, coordinator.get());

  std::mt19937 rng(1337);
  std::uniform_int_distribution<int> mode_dist(0, 2);
  std::uniform_int_distribution<int> width_dist(100, 2560);
  std::uniform_int_distribution<int> height_dist(100, 1600);

  // Rapidly toggle modes and window bounds 20,000 times
  for (int i = 0; i < 20000; ++i) {
    int m = mode_dist(rng);
    brave::ArcSidebarMode target_mode = (m == 0) ? brave::ArcSidebarMode::kAnchored
                                      : (m == 1) ? brave::ArcSidebarMode::kFloating
                                                 : brave::ArcSidebarMode::kHidden;
    sidebar.SetSidebarMode(target_mode);
    int w = width_dist(rng);
    int h = height_dist(rng);
    sidebar.SetBounds(0, 0, w, h);
    sidebar.Layout();

    // Verify visibility invariants
    if (target_mode == brave::ArcSidebarMode::kHidden) {
      EXPECT_FALSE(sidebar.header_view()->GetVisible(), "Header hidden in kHidden mode");
      EXPECT_FALSE(sidebar.today_tabs_view()->GetVisible(), "Today tabs hidden in kHidden mode");
    } else {
      EXPECT_TRUE(sidebar.header_view()->GetVisible(), "Header visible in non-hidden mode");
      EXPECT_TRUE(sidebar.today_tabs_view()->GetVisible(), "Today tabs visible in non-hidden mode");
    }
  }
  std::cout << "  20,000 rapid mode + layout transitions completed without crash.\n";
}

void Challenge3_2_CommandBarRankingStabilityAndAdversarialQueries() {
  std::cout << "\n--- Challenge 3.2: Command Bar Ranking Stability & Query Handling ---\n";

  brave::ArcSidebarModel sidebar_model;
  auto coordinator = std::make_unique<brave::SpaceTabModelCoordinator>(&sidebar_model, nullptr);
  auto space = std::make_unique<brave::ArcSpaceModel>(
      "space_1", "profile_default", "Research Space", "emoji", "🔬", "{}", 0);
  auto tab1 = std::make_unique<brave::ArcTabItem>(
      "tab_1", "space_1", "profile_default", brave::ArcTabType::kToday,
      GURL("https://brave.com/research"), "Brave Research Whitepaper");
  auto tab2 = std::make_unique<brave::ArcTabItem>(
      "tab_2", "space_1", "profile_default", brave::ArcTabType::kToday,
      GURL("https://github.com/brave/re-arc"), "Re-Arc Architecture Repository");
  space->AddTodayTab(std::move(tab1));
  space->AddTodayTab(std::move(tab2));
  sidebar_model.AddSpace(std::move(space));

  brave::ArcCommandBarController controller(&sidebar_model, nullptr);

  // Test 1: Empty Query produces valid matches
  {
    bool called = false;
    controller.Search("", [&](std::vector<brave::CommandBarMatch> matches) {
      called = true;
      EXPECT_FALSE(matches.empty(), "Empty query should return default tab/action matches");
    });
    EXPECT_TRUE(called, "Search callback invoked for empty query");
  }

  // Test 2: Adversarial query handling
  // Extremely long query (50,000 characters)
  {
    std::string huge_query(50000, 'a');
    bool called = false;
    controller.Search(huge_query, [&](std::vector<brave::CommandBarMatch> matches) {
      called = true;
      (void)matches;
    });
    EXPECT_TRUE(called, "50,000 char query handled gracefully");
  }

  // Query with embedded null bytes
  {
    std::string null_query = std::string("brave\0research", 14);
    bool called = false;
    controller.Search(null_query, [&](std::vector<brave::CommandBarMatch> matches) {
      called = true;
      (void)matches;
    });
    EXPECT_TRUE(called, "Embedded null bytes query handled gracefully");
  }

  // Query with regex metacharacters
  {
    std::string regex_query = "^.*[a-z]+(foo|bar)?$";
    bool called = false;
    controller.Search(regex_query, [&](std::vector<brave::CommandBarMatch> matches) {
      called = true;
      (void)matches;
    });
    EXPECT_TRUE(called, "Regex metacharacters query handled without crash");
  }

  // Test 3: Adaptive Ranking Stability
  {
    std::cout << "Testing adaptive ranking score promotion...\n";
    std::string initial_top_id;
    controller.Search("Research", [&](std::vector<brave::CommandBarMatch> matches) {
      if (!matches.empty()) {
        initial_top_id = matches[0].id;
      }
    });

    // Record repeated selection of action_open_library
    for (int i = 0; i < 5; ++i) {
      controller.RecordSelection("Research", "action_open_library");
    }

    std::string new_top_id;
    controller.Search("Library", [&](std::vector<brave::CommandBarMatch> matches) {
      if (!matches.empty()) {
        new_top_id = matches[0].id;
        EXPECT_EQ(matches[0].id, "action_open_library", "Trained action must rank at top");
        EXPECT_NEAR(matches[0].adaptive_score, 1.0, 1e-4, "Adaptive score reaches 1.0 after training");
      }
    });
  }
}

}  // namespace

int main() {
  std::cout << "=================================================================\n";
  std::cout << "  RE-ARC MILESTONE 2 DEEP ADVERSARIAL CHALLENGER SUITE           \n";
  std::cout << "=================================================================\n";

  Challenge1_1_LayoutClampingAndResponsiveCollapse();
  Challenge1_2_FractionalDividerNormalization();
  Challenge1_3_AudioArbitrationConcurrency();

  Challenge2_1_ContrastRatioBoundariesAndMidtoneBand();
  Challenge2_2_CubicBezierMonotonicityAndZeroReflow();

  Challenge3_1_RapidSidebarModeTransitions();
  Challenge3_2_CommandBarRankingStabilityAndAdversarialQueries();

  std::cout << "\n=================================================================\n";
  std::cout << "  DEEP ADVERSARIAL SUITE SUMMARY: " << g_assertions << " assertions, "
            << g_failures << " failures.\n";
  std::cout << "=================================================================\n";

  return g_failures > 0 ? 1 : 0;
}
