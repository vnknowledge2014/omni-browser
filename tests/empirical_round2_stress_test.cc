// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Empirical Challenger Round 2 Stress Test:
// 1. ArcMultiPaneContainerView boundary widths: 0px, 1px, 319px, 320px, 640px..647px, 648px.
// 2. Audio Arbitration recency stack in ArcSplitViewModel and ArcMultiPaneContainerView.

#include <algorithm>
#include <cassert>
#include <cmath>
#include <iostream>
#include <memory>
#include <string>
#include <vector>

#include "brave/browser/ui/arc/arc_multi_pane_container_view.h"
#include "brave/components/arc/model/arc_split_view_model.h"
#include "content/public/browser/web_contents.h"

namespace {

int g_assertions = 0;
int g_failures = 0;

#define EMP_EXPECT(cond, msg) \
  do { \
    g_assertions++; \
    if (!(cond)) { \
      g_failures++; \
      std::cerr << "  [FAIL] " << msg << " (" << __FILE__ << ":" << __LINE__ << ")\n"; \
    } \
  } while (0)

#define EMP_EXPECT_EQ(v1, v2, msg) \
  do { \
    g_assertions++; \
    if ((v1) != (v2)) { \
      g_failures++; \
      std::cerr << "  [FAIL] " << msg << ": expected " << (v2) << ", got " << (v1) \
                << " (" << __FILE__ << ":" << __LINE__ << ")\n"; \
    } \
  } while (0)

#define EMP_EXPECT_GE(v1, v2, msg) \
  do { \
    g_assertions++; \
    if ((v1) < (v2)) { \
      g_failures++; \
      std::cerr << "  [FAIL] " << msg << ": expected >= " << (v2) << ", got " << (v1) \
                << " (" << __FILE__ << ":" << __LINE__ << ")\n"; \
    } \
  } while (0)

void TestBoundaryWidths() {
  std::cout << "[STRESS] Testing ArcMultiPaneContainerView Boundary Widths...\n";

  auto contents0 = std::make_unique<content::WebContents>();
  auto contents1 = std::make_unique<content::WebContents>();

  // 1. Width = 648px: exactly minimum required for 2 panes (2 * 320 + 8)
  {
    brave::ArcMultiPaneContainerView container;
    container.SetBounds(0, 0, 800, 600);
    container.AttachPane("pane0", contents0.get(), 0.5f);
    container.AttachPane("pane1", contents1.get(), 0.5f);
    EMP_EXPECT_EQ(container.pane_count(), size_t{2}, "Initial attach should have 2 panes");

    container.SetBounds(0, 0, 648, 600);
    container.Layout();
    EMP_EXPECT_EQ(container.pane_count(), size_t{2}, "At width 648px, 2 panes must NOT collapse");
    if (container.pane_count() == 2) {
      int p0_w = container.GetPaneAt(0)->width();
      int p1_w = container.GetPaneAt(1)->width();
      EMP_EXPECT_GE(p0_w, 320, "Pane 0 width >= 320 at 648px");
      EMP_EXPECT_GE(p1_w, 320, "Pane 1 width >= 320 at 648px");
      EMP_EXPECT_EQ(p0_w, 320, "Pane 0 width == 320 at 648px (factor 0.5)");
      EMP_EXPECT_EQ(p1_w, 320, "Pane 1 width == 320 at 648px (factor 0.5)");
    }
  }

  // 2. Widths 640px to 647px: strictly < 648px (2*320 + 8 = 648px).
  // MUST collapse to 1 pane, and remaining pane must never render < 320px.
  for (int w = 640; w <= 647; ++w) {
    brave::ArcMultiPaneContainerView container;
    container.SetBounds(0, 0, 800, 600);
    container.AttachPane("pane0", contents0.get(), 0.5f);
    container.AttachPane("pane1", contents1.get(), 0.5f);
    EMP_EXPECT_EQ(container.pane_count(), size_t{2}, "Initial attach 2 panes");

    container.SetBounds(0, 0, w, 600);
    container.Layout();
    EMP_EXPECT_EQ(container.pane_count(), size_t{1},
                  std::string("At width ") + std::to_string(w) + "px, 2 panes MUST collapse to 1 pane");
    if (container.pane_count() == 1) {
      int p0_w = container.GetPaneAt(0)->width();
      EMP_EXPECT_GE(p0_w, 320, std::string("Collapsed single pane width must be >= 320 at w=") + std::to_string(w));
      EMP_EXPECT_EQ(p0_w, w, std::string("Collapsed single pane width matches container width at w=") + std::to_string(w));
    }
  }

  // 3. Width = 320px: minimum for 1 pane
  {
    brave::ArcMultiPaneContainerView container;
    container.SetBounds(0, 0, 800, 600);
    container.AttachPane("pane0", contents0.get(), 0.5f);
    container.AttachPane("pane1", contents1.get(), 0.5f);

    container.SetBounds(0, 0, 320, 600);
    container.Layout();
    EMP_EXPECT_EQ(container.pane_count(), size_t{1}, "At width 320px, collapses to 1 pane");
    if (container.pane_count() == 1) {
      EMP_EXPECT_EQ(container.GetPaneAt(0)->width(), 320, "Pane 0 width == 320px");
    }
  }

  // 4. Width = 319px: sub-minimum for 1 pane
  {
    brave::ArcMultiPaneContainerView container;
    container.SetBounds(0, 0, 800, 600);
    container.AttachPane("pane0", contents0.get(), 0.5f);
    container.AttachPane("pane1", contents1.get(), 0.5f);

    container.SetBounds(0, 0, 319, 600);
    container.Layout();
    EMP_EXPECT_EQ(container.pane_count(), size_t{1}, "At width 319px, collapses to 1 pane");
    if (container.pane_count() == 1) {
      EMP_EXPECT_EQ(container.GetPaneAt(0)->width(), 319, "Pane 0 fills container width 319px");
    }
  }

  // 5. Width = 1px: extreme narrow
  {
    brave::ArcMultiPaneContainerView container;
    container.SetBounds(0, 0, 800, 600);
    container.AttachPane("pane0", contents0.get(), 0.5f);
    container.AttachPane("pane1", contents1.get(), 0.5f);

    container.SetBounds(0, 0, 1, 600);
    container.Layout();
    EMP_EXPECT_EQ(container.pane_count(), size_t{1}, "At width 1px, collapses to 1 pane");
    if (container.pane_count() == 1) {
      EMP_EXPECT_EQ(container.GetPaneAt(0)->width(), 1, "Pane 0 width == 1px");
    }
  }

  // 6. Width = 0px: empty bounds, should early-return without crash or negative dims
  {
    brave::ArcMultiPaneContainerView container;
    container.SetBounds(0, 0, 800, 600);
    container.AttachPane("pane0", contents0.get(), 0.5f);
    container.AttachPane("pane1", contents1.get(), 0.5f);

    container.SetBounds(0, 0, 0, 600);
    container.Layout();
    // Width <= 0 early returns in Layout() and EnforceResponsiveCollapse()
    // It should not crash, nor discard all panes
    EMP_EXPECT_GE(container.pane_count(), size_t{1}, "At width 0px, layout handles gracefully without crash");
  }

  // 7. Divider dragging clamping at boundary 648px
  {
    brave::ArcMultiPaneContainerView container;
    brave::ArcSplitViewModel model("split_bound", "space_1");
    container.BindSplitViewModel(&model);
    container.SetBounds(0, 0, 648, 600);
    container.AttachPane("pane0", contents0.get(), 0.5f);
    container.AttachPane("pane1", contents1.get(), 0.5f);
    container.Layout();

    // Available width = 648 - 8 = 640px.
    // min is 320, max is 640 - 320 = 320.
    // Therefore divider dragging cannot move p0_w away from 320px!
    container.OnDividerDragged(0, -100, 0);
    EMP_EXPECT_EQ(container.GetPaneAt(0)->width(), 320, "Pane 0 strictly clamped to 320 at 648px container");
    EMP_EXPECT_EQ(container.GetPaneAt(1)->width(), 320, "Pane 1 strictly clamped to 320 at 648px container");

    container.OnDividerDragged(0, 100, 0);
    EMP_EXPECT_EQ(container.GetPaneAt(0)->width(), 320, "Pane 0 strictly clamped to 320 at 648px container");
    EMP_EXPECT_EQ(container.GetPaneAt(1)->width(), 320, "Pane 1 strictly clamped to 320 at 648px container");
  }
}

void TestAudioArbitrationRecency() {
  std::cout << "[STRESS] Testing Audio Arbitration Recency Stack...\n";

  auto contentsA = std::make_unique<content::WebContents>();
  auto contentsB = std::make_unique<content::WebContents>();
  auto contentsC = std::make_unique<content::WebContents>();
  auto contentsD = std::make_unique<content::WebContents>();

  // Part A: Model Standalone Recency
  {
    brave::ArcSplitViewModel model("split_audio", "space_1");
    model.AddPane("tabA", contentsA.get());
    model.AddPane("tabB", contentsB.get());
    model.AddPane("tabC", contentsC.get());
    model.AddPane("tabD", contentsD.get());

    // Initially all silent. Focus is on tabA.
    EMP_EXPECT_EQ(model.GetAudioArbitrationTabId(), "tabA", "Tier 3 fallback to focused tabA");

    // Move focus to tabD (silent).
    model.SetFocusedTabId("tabD");
    EMP_EXPECT_EQ(model.GetAudioArbitrationTabId(), "tabD", "Tier 3 fallback to focused tabD");

    // tabB starts producing audio (background).
    model.SetPaneAudible("tabB", true);
    EMP_EXPECT_EQ(model.GetAudioArbitrationTabId(), "tabB", "Tier 2: background audible tabB wins");

    // tabC starts producing audio (concurrent background).
    model.SetPaneAudible("tabC", true);
    EMP_EXPECT_EQ(model.GetAudioArbitrationTabId(), "tabC",
                  "Tier 2: newer audible tabC wins over older audible tabB");

    // tabA starts producing audio (another concurrent background).
    model.SetPaneAudible("tabA", true);
    EMP_EXPECT_EQ(model.GetAudioArbitrationTabId(), "tabA",
                  "Tier 2: newest audible tabA wins over tabC and tabB");

    // tabB toggles audible again (e.g. paused and unpaused).
    model.SetPaneAudible("tabB", true);
    EMP_EXPECT_EQ(model.GetAudioArbitrationTabId(), "tabB",
                  "Tier 2: re-activated tabB becomes most recent");

    // tabB ceases audio -> tabA was next most recent.
    model.SetPaneAudible("tabB", false);
    EMP_EXPECT_EQ(model.GetAudioArbitrationTabId(), "tabA",
                  "Tier 2: after tabB stops, tabA resumes win");

    // tabA ceases audio -> tabC was next most recent.
    model.SetPaneAudible("tabA", false);
    EMP_EXPECT_EQ(model.GetAudioArbitrationTabId(), "tabC",
                  "Tier 2: after tabA stops, tabC resumes win");

    // tabD (focused) becomes audible -> Tier 1 overrides all!
    model.SetPaneAudible("tabD", true);
    EMP_EXPECT_EQ(model.GetAudioArbitrationTabId(), "tabD",
                  "Tier 1: focused audible tabD overrides background audible tabC");

    // tabC toggles audio while tabD is audible -> tabD still wins because Tier 1 beats Tier 2!
    model.SetPaneAudible("tabC", true);
    EMP_EXPECT_EQ(model.GetAudioArbitrationTabId(), "tabD",
                  "Tier 1: focused audible tabD continues to override newly audible tabC");

    // tabD ceases audio -> background tabC wins immediately.
    model.SetPaneAudible("tabD", false);
    EMP_EXPECT_EQ(model.GetAudioArbitrationTabId(), "tabC",
                  "Tier 2: tabC wins after focused tabD becomes silent");

    // Remove tabC while it is audible -> recency stack cleans up, falls back to focused tabD.
    model.RemovePane("tabC");
    EMP_EXPECT_EQ(model.GetAudioArbitrationTabId(), "tabD",
                  "Tier 3: fallback to focused tabD after audible tabC removed");
  }

  // Part B: Container Standalone Recency
  {
    brave::ArcMultiPaneContainerView container;
    container.SetBounds(0, 0, 1400, 800);
    container.AttachPane("tabA", contentsA.get(), 0.25f);
    container.AttachPane("tabB", contentsB.get(), 0.25f);
    container.AttachPane("tabC", contentsC.get(), 0.25f);
    container.AttachPane("tabD", contentsD.get(), 0.25f);

    container.SetActivePaneIndex(3);  // Focus on tabD

    // tabB audible
    container.SetPaneAudible("tabB", true);
    EMP_EXPECT_EQ(container.GetAudioArbitrationTabId(), "tabB", "Container: background tabB audible wins");

    // tabC audible
    container.SetPaneAudible("tabC", true);
    EMP_EXPECT_EQ(container.GetAudioArbitrationTabId(), "tabC", "Container: newer background tabC wins");

    // tabB silenced -> tabC wins
    container.SetPaneAudible("tabB", false);
    EMP_EXPECT_EQ(container.GetAudioArbitrationTabId(), "tabC", "Container: tabC remains winner");

    // tabC silenced -> tabD (focused) wins
    container.SetPaneAudible("tabC", false);
    EMP_EXPECT_EQ(container.GetAudioArbitrationTabId(), "tabD", "Container: fallback to focused tabD");
  }

  // Part C: Container Bound to Split View Model
  {
    brave::ArcMultiPaneContainerView container;
    brave::ArcSplitViewModel model("bound_split", "space_1");
    container.BindSplitViewModel(&model);
    container.SetBounds(0, 0, 1400, 800);

    container.AttachPane("tabA", contentsA.get(), 0.25f);
    container.AttachPane("tabB", contentsB.get(), 0.25f);
    container.AttachPane("tabC", contentsC.get(), 0.25f);

    container.SetActivePaneIndex(0);  // Focus tabA

    container.SetPaneAudible("tabB", true);
    container.SetPaneAudible("tabC", true);
    EMP_EXPECT_EQ(container.GetAudioArbitrationTabId(), "tabC", "Bound: tabC is newest background audible");

    // Focus tabB while both tabB and tabC audible -> Tier 1: tabB is focused and audible!
    container.SetActivePaneIndex(1);
    EMP_EXPECT_EQ(container.GetAudioArbitrationTabId(), "tabB", "Bound: focused audible tabB wins");

    // Unfocus tabB, focus tabA (silent) -> tabC was newest background audible!
    container.SetActivePaneIndex(0);
    EMP_EXPECT_EQ(container.GetAudioArbitrationTabId(), "tabC",
                  "Bound: silent focus shifts back to newest background audible tabC");
  }
}

}  // namespace

int main() {
  std::cout << "=================================================================\n";
  std::cout << "  EMPIRICAL CHALLENGER ROUND 2 STRESS HARNESS                     \n";
  std::cout << "=================================================================\n";

  TestBoundaryWidths();
  TestAudioArbitrationRecency();

  std::cout << "=================================================================\n";
  std::cout << "  SUMMARY: " << g_assertions << " assertions, " << g_failures << " failures.\n";
  std::cout << "=================================================================\n";

  return g_failures > 0 ? 1 : 0;
}
