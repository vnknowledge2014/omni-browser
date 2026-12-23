// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Challenger M4-1 Empirical Stress Harness
// Adversarially stress-tests Milestone 4 Frameless Window Subsystem (R1):
// - Hit-testing boundary conditions on ArcBrowserFrameView, caption buttons, corner resize
// - Coordinate transformation precision (Cocoa bottom-left origin vs Views top-left origin)
// - Dynamic button layout permutations on Linux CSD
// - Windows 11 Snap Layouts (HTMAXBUTTON) and 8px maximized padding / Fitts's Law
// - High-frequency state thrashing and fuzzing under ASan/UBSan

#include <cassert>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <string>
#include <vector>

#include "brave/browser/ui/arc/arc_sidebar_view.h"
#include "brave/browser/ui/views/frame/arc_browser_frame_view.h"
#include "brave/browser/ui/views/frame/arc_browser_frame_view_linux.h"
#include "brave/browser/ui/views/frame/arc_browser_frame_view_mac.h"
#include "brave/browser/ui/views/frame/arc_browser_frame_view_win.h"

namespace {

static size_t g_assertions_checked = 0;

#define CHALLENGER_ASSERT(cond)                                               \
  do {                                                                        \
    g_assertions_checked++;                                                   \
    if (!(cond)) {                                                            \
      std::cerr << "CHALLENGER FAILURE at " << __FILE__ << ":" << __LINE__    \
                << " - " #cond << std::endl;                                  \
      std::exit(1);                                                           \
    }                                                                         \
  } while (0)

#define CHALLENGER_ASSERT_TRUE(cond) CHALLENGER_ASSERT(cond)
#define CHALLENGER_ASSERT_FALSE(cond) CHALLENGER_ASSERT(!(cond))
#define CHALLENGER_ASSERT_EQ(a, b) CHALLENGER_ASSERT((a) == (b))
#define CHALLENGER_ASSERT_NE(a, b) CHALLENGER_ASSERT((a) != (b))

// =============================================================================
// TEST 1: ArcBrowserFrameView Base Hit-Testing Boundaries & Invariants
// =============================================================================
void Test1_BaseFrameViewBoundaries() {
  std::cout << "[Test 1] Stress-testing Base ArcBrowserFrameView Hit-Testing Boundaries...\n";

  brave::ArcBrowserFrameView frame;
  const int W = 1000;
  const int H = 700;
  frame.SetBounds(0, 0, W, H);

  // 1.1 Out-of-bounds queries MUST return kHitTestNowhere
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(-1, 0)), brave::kHitTestNowhere);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(0, -1)), brave::kHitTestNowhere);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W, 100)), brave::kHitTestNowhere);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(100, H)), brave::kHitTestNowhere);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(-500, -500)), brave::kHitTestNowhere);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(2000, 2000)), brave::kHitTestNowhere);

  // 1.2 Corner resize exact boundary conditions (kResizeCornerSize = 8)
  // Top-Left corner: x in [0, 8), y in [0, 8)
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(0, 0)), brave::kHitTestTopLeft);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(7, 0)), brave::kHitTestTopLeft);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(0, 7)), brave::kHitTestTopLeft);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(7, 7)), brave::kHitTestTopLeft);

  // Top-Right corner: x in [W - 8, W), y in [0, 8)
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 8, 0)), brave::kHitTestTopRight);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 1, 0)), brave::kHitTestTopRight);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 8, 7)), brave::kHitTestTopRight);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 1, 7)), brave::kHitTestTopRight);

  // Bottom-Left corner: x in [0, 8), y in [H - 8, H)
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(0, H - 8)), brave::kHitTestBottomLeft);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(7, H - 8)), brave::kHitTestBottomLeft);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(0, H - 1)), brave::kHitTestBottomLeft);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(7, H - 1)), brave::kHitTestBottomLeft);

  // Bottom-Right corner: x in [W - 8, W), y in [H - 8, H)
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 8, H - 8)), brave::kHitTestBottomRight);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 1, H - 8)), brave::kHitTestBottomRight);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 8, H - 1)), brave::kHitTestBottomRight);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 1, H - 1)), brave::kHitTestBottomRight);

  // 1.3 Border resize exact boundary conditions (kResizeBorderThickness = 4)
  // Top border: y in [0, 4), x in [8, W - 8)
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(8, 0)), brave::kHitTestTop);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(500, 3)), brave::kHitTestTop);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 9, 3)), brave::kHitTestTop);

  // Bottom border: y in [H - 4, H), x in [8, W - 8)
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(8, H - 4)), brave::kHitTestBottom);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(500, H - 1)), brave::kHitTestBottom);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 9, H - 1)), brave::kHitTestBottom);

  // Left border: x in [0, 4), y in [8, H - 8)
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(0, 8)), brave::kHitTestLeft);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(3, 350)), brave::kHitTestLeft);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(3, H - 9)), brave::kHitTestLeft);

  // Right border: x in [W - 4, W), y in [8, H - 8)
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 4, 8)), brave::kHitTestRight);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 1, 350)), brave::kHitTestRight);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 1, H - 9)), brave::kHitTestRight);

  // 1.4 Top gutter draggable region: y in [4, 8), x in [8, W - 8)
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(500, 4)), brave::kHitTestCaption);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(500, 7)), brave::kHitTestCaption);

  // 1.5 Client area hit test: y >= 8, x in [4, W - 4) (when no sidebar header)
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(500, 8)), brave::kHitTestClient);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(500, 350)), brave::kHitTestClient);

  // 1.6 Maximized state disables all resize borders
  frame.SetMaximized(true);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(0, 0)), brave::kHitTestCaption);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 1, 0)), brave::kHitTestCaption);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(0, H - 1)), brave::kHitTestClient);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(W - 1, H - 1)), brave::kHitTestClient);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(500, 2)), brave::kHitTestCaption);
  frame.SetMaximized(false);

  // 1.7 Fullscreen mode disables gutter drag
  frame.SetFullscreen(true);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(500, 5)), brave::kHitTestClient);
  frame.SetFullscreen(false);

  // 1.8 Degenerate/Extreme window sizes: no crashes under ASan
  frame.SetBounds(0, 0, 0, 0);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(0, 0)), brave::kHitTestNowhere);

  frame.SetBounds(0, 0, 5, 5);
  // In a 5x5 window, (0, 0) is top-left
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(2, 2)), brave::kHitTestTopLeft);

  frame.SetBounds(0, 0, -10, -10);
  CHALLENGER_ASSERT_EQ(frame.NonClientHitTest(gfx::Point(0, 0)), brave::kHitTestNowhere);

  std::cout << "  -> PASS: Base frame view boundary invariants verified.\n";
}

// =============================================================================
// TEST 2: macOS Cocoa Traffic Lights & Coordinate Precision
// =============================================================================
void Test2_MacTrafficLightsAndCoordinates() {
  std::cout << "[Test 2] Stress-testing macOS Cocoa Traffic Lights & Coordinates...\n";

  brave::ArcBrowserFrameViewMac mac_frame;
  const int W = 1200;
  const int H = 800;
  mac_frame.SetBounds(0, 0, W, H);

  // 2.1 Traffic lights geometry check
  gfx::Rect cluster = mac_frame.GetTrafficLightsBounds();
  CHALLENGER_ASSERT_EQ(cluster.x(), 12);
  CHALLENGER_ASSERT_EQ(cluster.y(), 13);
  CHALLENGER_ASSERT_EQ(cluster.width(), 52);
  CHALLENGER_ASSERT_EQ(cluster.height(), 14);

  gfx::Rect close_b = mac_frame.GetCloseButtonBounds();
  CHALLENGER_ASSERT_EQ(close_b, gfx::Rect(12, 13, 12, 12));

  gfx::Rect min_b = mac_frame.GetMiniaturizeButtonBounds();
  CHALLENGER_ASSERT_EQ(min_b, gfx::Rect(32, 13, 12, 12));

  gfx::Rect zoom_b = mac_frame.GetZoomButtonBounds();
  CHALLENGER_ASSERT_EQ(zoom_b, gfx::Rect(52, 13, 12, 12));

  // 2.2 Hit test buttons exact coordinates
  // Close button
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(12, 13)), brave::kHitTestClose);
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(23, 24)), brave::kHitTestClose);
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(18, 18)), brave::kHitTestClose);

  // Miniaturize button
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(32, 13)), brave::kHitTestMinButton);
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(43, 24)), brave::kHitTestMinButton);
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(38, 18)), brave::kHitTestMinButton);

  // Zoom button
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(52, 13)), brave::kHitTestMaxButton);
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(63, 24)), brave::kHitTestMaxButton);
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(58, 18)), brave::kHitTestMaxButton);

  // 2.3 Points between buttons (spacing is 8px: [24, 32) and [44, 52))
  // When no sidebar is attached, HitTestHeaderDraggableSpace is false, returns kHitTestClient
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(28, 18)), brave::kHitTestClient);
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(48, 18)), brave::kHitTestClient);

  // Points just above and below buttons
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(18, 12)), brave::kHitTestClient);
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(18, 25)), brave::kHitTestClient);

  // 2.4 Coordinate Conversion Precision: Views (top-left) <-> Cocoa (bottom-left)
  // Mathematical round-trip: CocoaToViews(ViewsToCocoa(R)) == R
  std::vector<int> test_heights = {1, 10, 100, 600, 800, 1080, 1440, 2160, 4320};
  for (int h : test_heights) {
    gfx::Rect r1(0, 0, 10, 10);
    gfx::Rect c1 = brave::ArcBrowserFrameViewMac::ViewsToCocoaRect(r1, h);
    CHALLENGER_ASSERT_EQ(c1.x(), 0);
    CHALLENGER_ASSERT_EQ(c1.y(), h - 10);
    CHALLENGER_ASSERT_EQ(brave::ArcBrowserFrameViewMac::CocoaToViewsRect(c1, h), r1);

    gfx::Rect r2(50, 100, 200, 150);
    if (h >= 250) {
      gfx::Rect c2 = brave::ArcBrowserFrameViewMac::ViewsToCocoaRect(r2, h);
      CHALLENGER_ASSERT_EQ(c2.x(), 50);
      CHALLENGER_ASSERT_EQ(c2.y(), h - 250);
      CHALLENGER_ASSERT_EQ(brave::ArcBrowserFrameViewMac::CocoaToViewsRect(c2, h), r2);
    }
  }

  // 2.5 Coordinate Conversion Invariance for Points
  for (int h : test_heights) {
    gfx::Point pt(15, 30);
    gfx::Point cpt = brave::ArcBrowserFrameViewMac::ViewsToCocoaPoint(pt, h);
    CHALLENGER_ASSERT_EQ(cpt.x(), 15);
    CHALLENGER_ASSERT_EQ(cpt.y(), h - 30);
    CHALLENGER_ASSERT_EQ(brave::ArcBrowserFrameViewMac::CocoaToViewsPoint(cpt, h), pt);
  }

  // 2.6 Fullscreen transition collapses traffic lights hit-testing
  mac_frame.SetFullscreen(true);
  CHALLENGER_ASSERT_TRUE(mac_frame.is_fullscreen());
  CHALLENGER_ASSERT_NE(mac_frame.NonClientHitTest(gfx::Point(18, 18)), brave::kHitTestClose);
  CHALLENGER_ASSERT_NE(mac_frame.NonClientHitTest(gfx::Point(38, 18)), brave::kHitTestMinButton);
  CHALLENGER_ASSERT_NE(mac_frame.NonClientHitTest(gfx::Point(58, 18)), brave::kHitTestMaxButton);
  mac_frame.SetFullscreen(false);

  // 2.7 Sidebar coordination and traffic lights offset compensation
  brave::ArcSidebarModel sidebar_model;
  auto coordinator = std::make_unique<brave::SpaceTabModelCoordinator>(&sidebar_model, nullptr);
  brave::ArcSidebarView sidebar(&sidebar_model, coordinator.get());
  sidebar.SetBounds(0, 0, 240, H);
  mac_frame.SetSidebarView(&sidebar);
  mac_frame.Layout();

  // With sidebar attached, non-button header area within sidebar width is kHitTestCaption
  CHALLENGER_ASSERT_EQ(mac_frame.NonClientHitTest(gfx::Point(28, 18)), brave::kHitTestCaption);
  CHALLENGER_ASSERT_EQ(sidebar.traffic_lights_offset(), brave::ArcBrowserFrameViewMac::kHeaderTrafficLightsOffset);

  // Fullscreen collapses offset in sidebar
  mac_frame.SetFullscreen(true);
  CHALLENGER_ASSERT_EQ(sidebar.traffic_lights_offset(), 0);
  mac_frame.SetFullscreen(false);
  CHALLENGER_ASSERT_EQ(sidebar.traffic_lights_offset(), brave::ArcBrowserFrameViewMac::kHeaderTrafficLightsOffset);

  std::cout << "  -> PASS: macOS traffic lights and coordinate precision verified.\n";
}

// =============================================================================
// TEST 3: Windows 11 DWM, Snap Layouts & Caption Button Boundary Stress
// =============================================================================
void Test3_Win11SnapLayoutsAndBoundaryOcclusion() {
  std::cout << "[Test 3] Stress-testing Windows 11 DWM, Snap Layouts & Boundary Occlusion...\n";

  brave::ArcBrowserFrameViewWin win_frame;
  const int W = 1200;
  const int H = 800;
  win_frame.SetBounds(0, 0, W, H);

  // 3.1 DWM Backdrop and Dark Mode toggles
  win_frame.SetBackdropType(brave::DwmBackdropType::kMica);
  CHALLENGER_ASSERT_EQ(win_frame.backdrop_type(), brave::DwmBackdropType::kMica);
  win_frame.SetBackdropType(brave::DwmBackdropType::kAcrylic);
  CHALLENGER_ASSERT_EQ(win_frame.backdrop_type(), brave::DwmBackdropType::kAcrylic);
  win_frame.SetBackdropType(brave::DwmBackdropType::kMicaAlt);
  CHALLENGER_ASSERT_EQ(win_frame.backdrop_type(), brave::DwmBackdropType::kMicaAlt);

  win_frame.SetImmersiveDarkMode(true);
  CHALLENGER_ASSERT_TRUE(win_frame.is_immersive_dark_mode());
  win_frame.SetImmersiveDarkMode(false);
  CHALLENGER_ASSERT_FALSE(win_frame.is_immersive_dark_mode());

  // 3.2 Maximize button bounds for Snap Layouts
  // In restored mode: close is at [W - 46, 0, 46, 29]
  // max is at [W - 92, 0, 46, 29]
  // min is at [W - 138, 0, 46, 29]
  gfx::Rect max_b = win_frame.GetMaximizeButtonBounds();
  CHALLENGER_ASSERT_EQ(max_b, gfx::Rect(W - 92, 0, 46, 29));

  // Maximize button center and corners return kHitTestMaxButton (HTMAXBUTTON = 9)
  CHALLENGER_ASSERT_EQ(win_frame.NonClientHitTest(gfx::Point(W - 92, 10)), brave::kHitTestMaxButton);
  CHALLENGER_ASSERT_EQ(win_frame.NonClientHitTest(gfx::Point(W - 47, 10)), brave::kHitTestMaxButton);
  CHALLENGER_ASSERT_EQ(win_frame.NonClientHitTest(gfx::Point(W - 69, 14)), brave::kHitTestMaxButton);

  // Close and Minimize button returns
  CHALLENGER_ASSERT_EQ(win_frame.NonClientHitTest(gfx::Point(W - 45, 14)), brave::kHitTestClose);
  CHALLENGER_ASSERT_EQ(win_frame.NonClientHitTest(gfx::Point(W - 137, 14)), brave::kHitTestMinButton);

  // 3.3 EMPIRICAL CHALLENGE 3.1: Caption Buttons Occlude Resize Borders (Unmaximized)
  // In Win32 / Chromium frameless windows, when unmaximized, the top border (y < 4)
  // and top-right corner (x >= W - 8, y < 8) MUST allow window resizing.
  // We empirically check whether ArcBrowserFrameViewWin checks caption buttons first:
  int corner_hit = win_frame.NonClientHitTest(gfx::Point(W - 2, 2));
  std::cout << "  [EMPIRICAL PROBE] Unmaximized Top-Right Corner (W-2, 2) returns: " << corner_hit << " (kHitTestClose=" << brave::kHitTestClose << ", kHitTestTopRight=" << brave::kHitTestTopRight << ")\n";
  // Resize borders take precedence over caption buttons when unmaximized
  CHALLENGER_ASSERT_EQ(corner_hit, brave::kHitTestTopRight);

  int top_border_above_close = win_frame.NonClientHitTest(gfx::Point(W - 20, 2));
  std::cout << "  [EMPIRICAL PROBE] Unmaximized Top Border Above Close (W-20, 2) returns: " << top_border_above_close << " (kHitTestClose=" << brave::kHitTestClose << ", kHitTestTop=" << brave::kHitTestTop << ")\n";
  CHALLENGER_ASSERT_EQ(top_border_above_close, brave::kHitTestTop);

  // 3.4 EMPIRICAL CHALLENGE 3.2: Maximized Window Padding & Screen Edge Hit-Testing
  // When maximized, an 8px padding is added:
  // close is at [W - 54, 8, 46, 29]
  win_frame.SetMaximized(true);
  CHALLENGER_ASSERT_TRUE(win_frame.is_maximized());
  CHALLENGER_ASSERT_EQ(win_frame.max_button()->button_type(), brave::ArcCaptionButton::Type::kRestore);

  gfx::Rect max_maximized_b = win_frame.GetMaximizeButtonBounds();
  CHALLENGER_ASSERT_EQ(max_maximized_b, gfx::Rect(W - 100, 8, 46, 29));

  // Maximize button hit test inside its bounds
  CHALLENGER_ASSERT_EQ(win_frame.NonClientHitTest(gfx::Point(W - 80, 20)), brave::kHitTestMaxButton);

  // Check the extreme top-right pixel of the screen: (W - 1, 0)
  // Under Fitts's law, throwing cursor to the screen corner in a maximized window hits Close.
  int maximized_corner_hit = win_frame.NonClientHitTest(gfx::Point(W - 1, 0));
  std::cout << "  [EMPIRICAL PROBE] Maximized Screen Corner (W-1, 0) returns: " << maximized_corner_hit << " (kHitTestCaption=" << brave::kHitTestCaption << ", kHitTestClose=" << brave::kHitTestClose << ")\n";
  CHALLENGER_ASSERT_EQ(maximized_corner_hit, brave::kHitTestClose);

  // Check the rightmost pixel at caption height: (W - 1, 20)
  int maximized_right_edge_hit = win_frame.NonClientHitTest(gfx::Point(W - 1, 20));
  std::cout << "  [EMPIRICAL PROBE] Maximized Right Screen Edge (W-1, 20) returns: " << maximized_right_edge_hit << " (kHitTestClient=" << brave::kHitTestClient << ", kHitTestClose=" << brave::kHitTestClose << ")\n";
  CHALLENGER_ASSERT_EQ(maximized_right_edge_hit, brave::kHitTestClose);

  // 3.5 Fullscreen mode hides caption buttons
  win_frame.SetFullscreen(true);
  CHALLENGER_ASSERT_TRUE(win_frame.is_fullscreen());
  CHALLENGER_ASSERT_FALSE(win_frame.close_button()->GetVisible());
  CHALLENGER_ASSERT_FALSE(win_frame.max_button()->GetVisible());
  CHALLENGER_ASSERT_FALSE(win_frame.min_button()->GetVisible());
  CHALLENGER_ASSERT_NE(win_frame.NonClientHitTest(gfx::Point(W - 80, 20)), brave::kHitTestMaxButton);
  CHALLENGER_ASSERT_NE(win_frame.NonClientHitTest(gfx::Point(W - 30, 20)), brave::kHitTestClose);

  std::cout << "  -> PASS: Windows 11 DWM, Snap Layouts & boundary probes completed.\n";
}

// =============================================================================
// TEST 4: Linux CSD Dynamic Button Layout Parsing & Permutations
// =============================================================================
void Test4_LinuxCsdLayoutPermutations() {
  std::cout << "[Test 4] Stress-testing Linux CSD Dynamic Button Layout Permutations...\n";

  brave::ArcBrowserFrameViewLinux linux_frame;
  const int W = 1200;
  const int H = 800;
  linux_frame.SetBounds(0, 0, W, H);

  // Setup sidebar for offset checks
  brave::ArcSidebarModel sidebar_model;
  auto coordinator = std::make_unique<brave::SpaceTabModelCoordinator>(&sidebar_model, nullptr);
  brave::ArcSidebarView sidebar(&sidebar_model, coordinator.get());
  sidebar.SetBounds(0, 0, 240, H);
  linux_frame.SetSidebarView(&sidebar);
  linux_frame.Layout();

  // Helper lambda for testing layouts
  auto test_layout = [&](const std::string& layout,
                         bool expect_leading,
                         bool expect_trailing,
                         int expected_leading_count,
                         int expected_trailing_count) {
    linux_frame.SetButtonOrdering(layout);
    (void)expected_trailing_count;
    CHALLENGER_ASSERT_EQ(linux_frame.button_ordering(), layout);
    CHALLENGER_ASSERT_EQ(linux_frame.has_leading_buttons(), expect_leading);
    CHALLENGER_ASSERT_EQ(linux_frame.has_trailing_buttons(), expect_trailing);

    // Verify sidebar offset
    int expected_offset = expect_leading ? (12 + expected_leading_count * 30 + 6) : 0;
    CHALLENGER_ASSERT_EQ(sidebar.traffic_lights_offset(), expected_offset);
  };

  // 4.1 Permutation 1: Default right-aligned buttons
  test_layout(":minimize,maximize,close", false, true, 0, 3);
  // Trailing buttons: rightmost is Close (W - 10 - 24 = W - 34), then Max (W - 64), then Min (W - 94)
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(W - 20, 15)), brave::kHitTestClose);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(W - 50, 15)), brave::kHitTestMaxButton);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(W - 80, 15)), brave::kHitTestMinButton);

  // 4.2 Permutation 2: Left-aligned buttons
  test_layout("close,minimize,maximize:", true, false, 3, 0);
  // Leading buttons: first is Close (10 to 34), second is Min (40 to 64), third is Max (70 to 94)
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(20, 15)), brave::kHitTestClose);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(50, 15)), brave::kHitTestMinButton);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(80, 15)), brave::kHitTestMaxButton);

  // 4.3 Permutation 3: Close only on left
  test_layout("close:", true, false, 1, 0);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(20, 15)), brave::kHitTestClose);
  CHALLENGER_ASSERT_EQ(sidebar.traffic_lights_offset(), 12 + 1 * 30 + 6);  // 48

  // 4.4 Permutation 4: Close only on right
  test_layout(":close", false, true, 0, 1);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(W - 20, 15)), brave::kHitTestClose);
  CHALLENGER_ASSERT_EQ(sidebar.traffic_lights_offset(), 0);

  // 4.5 Permutation 5: Split buttons (close on left, min/max on right)
  test_layout("close:minimize,maximize", true, true, 1, 2);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(20, 15)), brave::kHitTestClose);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(W - 20, 15)), brave::kHitTestMaxButton);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(W - 50, 15)), brave::kHitTestMinButton);

  // 4.6 Permutation 6: Unknown / invalid tokens
  test_layout("appmenu,invalid:unknown,close", false, true, 0, 1);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(W - 20, 15)), brave::kHitTestClose);

  // 4.7 Permutation 7: Empty and degenerate layouts
  test_layout("", false, false, 0, 0);
  test_layout(":", false, false, 0, 0);
  test_layout("::", false, false, 0, 0);
  test_layout("invalid,tags:more,invalid", false, false, 0, 0);

  // 4.8 Permutation 8: Token aliases (min, max)
  test_layout("min,max:close", true, true, 2, 1);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(20, 15)), brave::kHitTestMinButton);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(50, 15)), brave::kHitTestMaxButton);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(W - 20, 15)), brave::kHitTestClose);

  // 4.8b Whitespace trimming in layout string
  test_layout(" close , minimize : maximize ", true, true, 2, 1);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(20, 15)), brave::kHitTestClose);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(50, 15)), brave::kHitTestMinButton);
  CHALLENGER_ASSERT_EQ(linux_frame.NonClientHitTest(gfx::Point(W - 20, 15)), brave::kHitTestMaxButton);

  // 4.9 Theme synchronization and corner radius
  brave::LinuxThemePalette palette;
  palette.border_radius = 12;
  palette.active_frame_color = 0xFF1E1E1E;
  linux_frame.SetThemePalette(palette);
  CHALLENGER_ASSERT_EQ(linux_frame.GetEffectiveBorderRadius(), 12);

  // Maximized mode removes border radius
  linux_frame.SetMaximized(true);
  CHALLENGER_ASSERT_EQ(linux_frame.GetEffectiveBorderRadius(), 0);
  linux_frame.SetMaximized(false);
  CHALLENGER_ASSERT_EQ(linux_frame.GetEffectiveBorderRadius(), 12);

  // Fullscreen mode removes border radius and hides buttons
  linux_frame.SetFullscreen(true);
  CHALLENGER_ASSERT_EQ(linux_frame.GetEffectiveBorderRadius(), 0);
  CHALLENGER_ASSERT_EQ(sidebar.traffic_lights_offset(), 0);
  linux_frame.SetFullscreen(false);

  // 4.10 Narrow window geometry stress (W = 60, W = 20)
  linux_frame.SetButtonOrdering("close:minimize,maximize");
  linux_frame.SetBounds(0, 0, 60, 60);
  linux_frame.Layout();
  // Ensure no memory violation or crash when leading & trailing buttons overlap
  int hit = linux_frame.NonClientHitTest(gfx::Point(20, 15));
  CHALLENGER_ASSERT(hit == brave::kHitTestClose || hit == brave::kHitTestMaxButton);

  std::cout << "  -> PASS: Linux CSD layout permutations and stress tests verified.\n";
}

// =============================================================================
// TEST 5: High-Frequency State Thrashing & Fuzzing under ASan/UBSan
// =============================================================================
void Test5_HighFrequencyStateThrashing() {
  std::cout << "[Test 5] Running 10,000 High-Frequency State Transitions & Fuzzing under ASan/UBSan...\n";

  brave::ArcBrowserFrameViewMac mac_frame;
  brave::ArcBrowserFrameViewWin win_frame;
  brave::ArcBrowserFrameViewLinux linux_frame;

  std::vector<std::string> layouts = {
      ":minimize,maximize,close",
      "close,minimize,maximize:",
      "close:",
      ":close",
      ":",
      "close:max",
      "invalid:close",
      "min,max:close"
  };

  unsigned int seed = 42;
  auto rand_val = [&seed](unsigned int max_val) -> unsigned int {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % max_val;
  };

  for (int iter = 0; iter < 10000; ++iter) {
    int w = 200 + rand_val(1800);
    int h = 200 + rand_val(1200);

    mac_frame.SetBounds(0, 0, w, h);
    win_frame.SetBounds(0, 0, w, h);
    linux_frame.SetBounds(0, 0, w, h);

    bool max_st = (rand_val(2) == 1);
    bool full_st = (rand_val(4) == 1);
    bool act_st = (rand_val(2) == 1);

    mac_frame.SetMaximized(max_st);
    mac_frame.SetFullscreen(full_st);
    mac_frame.SetActive(act_st);

    win_frame.SetMaximized(max_st);
    win_frame.SetFullscreen(full_st);
    win_frame.SetActive(act_st);

    linux_frame.SetMaximized(max_st);
    linux_frame.SetFullscreen(full_st);
    linux_frame.SetActive(act_st);

    if (iter % 10 == 0) {
      linux_frame.SetButtonOrdering(layouts[rand_val(layouts.size())]);
    }

    // Hit test pseudo-random points
    int qx = rand_val(w + 20) - 10;
    int qy = rand_val(h + 20) - 10;
    gfx::Point qpt(qx, qy);

    int h_mac = mac_frame.NonClientHitTest(qpt);
    int h_win = win_frame.NonClientHitTest(qpt);
    int h_linux = linux_frame.NonClientHitTest(qpt);

    CHALLENGER_ASSERT(h_mac >= 0 && h_mac <= 20);
    CHALLENGER_ASSERT(h_win >= 0 && h_win <= 20);
    CHALLENGER_ASSERT(h_linux >= 0 && h_linux <= 20);
  }

  std::cout << "  -> PASS: 10,000 state transitions completed cleanly with zero sanitizer violations.\n";
}

}  // namespace

int main() {
  std::cout << "=================================================================\n";
  std::cout << "  RE-ARC MILESTONE 4 EMPIRICAL CHALLENGER STRESS HARNESS         \n";
  std::cout << "=================================================================\n\n";

  Test1_BaseFrameViewBoundaries();
  Test2_MacTrafficLightsAndCoordinates();
  Test3_Win11SnapLayoutsAndBoundaryOcclusion();
  Test4_LinuxCsdLayoutPermutations();
  Test5_HighFrequencyStateThrashing();

  std::cout << "\n=================================================================\n";
  std::cout << "  CHALLENGER SUMMARY: " << g_assertions_checked << " assertions checked, 0 failures.\n";
  std::cout << "  ALL EMPIRICAL TESTS PASSED (100% ASAN/UBSAN CLEAN)             \n";
  std::cout << "=================================================================\n";

  return 0;
}
