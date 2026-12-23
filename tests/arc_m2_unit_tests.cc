// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include <cmath>
#include <memory>
#include <string>
#include <vector>

#include "base/files/file_util.h"
#include "base/files/scoped_temp_dir.h"
#include "base/time/time.h"
#include "brave/browser/ui/arc/arc_air_traffic_control_router.h"
#include "brave/browser/ui/arc/arc_command_bar_view.h"
#include "brave/browser/ui/arc/arc_composite_browser_view.h"
#include "brave/browser/ui/arc/arc_library_drawer_view.h"
#include "brave/browser/ui/arc/arc_little_arc_window_view.h"
#include "brave/browser/ui/arc/arc_multi_pane_container_view.h"
#include "brave/browser/ui/arc/arc_peek_modal_view.h"
#include "brave/browser/ui/arc/arc_session_sync_observer.h"
#include "brave/browser/ui/arc/arc_sidebar_view.h"
#include "brave/browser/ui/arc/brave_shields_arc_binding.h"
#include "brave/chromium_src/chrome/browser/ui/views/frame/browser_view.h"
#include "brave/components/arc/importer/arc_json_value.h"
#include "brave/components/arc/importer/arc_legacy_importer.h"
#include "brave/components/arc/model/arc_sidebar_model.h"
#include "brave/components/arc/model/arc_space_model.h"
#include "brave/components/arc/model/arc_split_view_model.h"
#include "brave/components/arc/model/arc_tab_item.h"
#include "brave/components/arc/model/space_tab_model_coordinator.h"
#include "brave/components/arc/storage/arc_database.h"
#include "brave/components/arc/storage/arc_storage_service.h"
#include "brave/components/arc/theme/arc_sidebar_transition_animator.h"
#include "brave/components/arc/theme/arc_space_theme.h"
#include "brave/components/arc/theme/arc_space_theme_engine.h"
#include "content/public/browser/web_contents.h"
#include "testing/gtest/include/gtest/gtest.h"
#include "ui/views/widget.h"
#include "url/gurl.h"

namespace brave {
namespace {

// =============================================================================
// 1. THEME ENGINE TESTS
// =============================================================================

TEST(ArcThemeEngineTest, RgbToHslAndHslToRgbRoundTrip) {
  // Test primaries and boundary colors
  float h = 0.0f, s = 0.0f, l = 0.0f;
  float r = 0.0f, g = 0.0f, b = 0.0f;

  // Red
  ArcSpaceThemeEngine::RgbToHsl(1.0f, 0.0f, 0.0f, &h, &s, &l);
  EXPECT_NEAR(h, 0.0f, 1e-3f);
  EXPECT_NEAR(s, 1.0f, 1e-3f);
  EXPECT_NEAR(l, 0.5f, 1e-3f);
  ArcSpaceThemeEngine::HslToRgb(h, s, l, &r, &g, &b);
  EXPECT_NEAR(r, 1.0f, 1e-3f);
  EXPECT_NEAR(g, 0.0f, 1e-3f);
  EXPECT_NEAR(b, 0.0f, 1e-3f);

  // Green
  ArcSpaceThemeEngine::RgbToHsl(0.0f, 1.0f, 0.0f, &h, &s, &l);
  EXPECT_NEAR(h, 120.0f, 1e-3f);
  EXPECT_NEAR(s, 1.0f, 1e-3f);
  EXPECT_NEAR(l, 0.5f, 1e-3f);
  ArcSpaceThemeEngine::HslToRgb(h, s, l, &r, &g, &b);
  EXPECT_NEAR(r, 0.0f, 1e-3f);
  EXPECT_NEAR(g, 1.0f, 1e-3f);
  EXPECT_NEAR(b, 0.0f, 1e-3f);

  // Blue
  ArcSpaceThemeEngine::RgbToHsl(0.0f, 0.0f, 1.0f, &h, &s, &l);
  EXPECT_NEAR(h, 240.0f, 1e-3f);
  EXPECT_NEAR(s, 1.0f, 1e-3f);
  EXPECT_NEAR(l, 0.5f, 1e-3f);
  ArcSpaceThemeEngine::HslToRgb(h, s, l, &r, &g, &b);
  EXPECT_NEAR(r, 0.0f, 1e-3f);
  EXPECT_NEAR(g, 0.0f, 1e-3f);
  EXPECT_NEAR(b, 1.0f, 1e-3f);

  // White
  ArcSpaceThemeEngine::RgbToHsl(1.0f, 1.0f, 1.0f, &h, &s, &l);
  EXPECT_NEAR(l, 1.0f, 1e-3f);
  ArcSpaceThemeEngine::HslToRgb(h, s, l, &r, &g, &b);
  EXPECT_NEAR(r, 1.0f, 1e-3f);
  EXPECT_NEAR(g, 1.0f, 1e-3f);
  EXPECT_NEAR(b, 1.0f, 1e-3f);

  // Black
  ArcSpaceThemeEngine::RgbToHsl(0.0f, 0.0f, 0.0f, &h, &s, &l);
  EXPECT_NEAR(l, 0.0f, 1e-3f);
  ArcSpaceThemeEngine::HslToRgb(h, s, l, &r, &g, &b);
  EXPECT_NEAR(r, 0.0f, 1e-3f);
  EXPECT_NEAR(g, 0.0f, 1e-3f);
  EXPECT_NEAR(b, 0.0f, 1e-3f);
}

TEST(ArcThemeEngineTest, RelativeLuminanceAndContrastRatio) {
  ColorRGBA black{0.0f, 0.0f, 0.0f, 1.0f};
  ColorRGBA white{1.0f, 1.0f, 1.0f, 1.0f};

  float l_black = ArcSpaceThemeEngine::CalculateRelativeLuminance(black);
  float l_white = ArcSpaceThemeEngine::CalculateRelativeLuminance(white);

  EXPECT_NEAR(l_black, 0.0f, 1e-5f);
  EXPECT_NEAR(l_white, 1.0f, 1e-5f);

  float cr_bw = ArcSpaceThemeEngine::CalculateContrastRatio(white, black);
  EXPECT_NEAR(cr_bw, 21.0f, 1e-3f);

  float cr_same = ArcSpaceThemeEngine::CalculateContrastRatio(white, white);
  EXPECT_NEAR(cr_same, 1.0f, 1e-3f);

  // Standard sRGB coefficients: R=0.2126, G=0.7152, B=0.0722
  ColorRGBA red{1.0f, 0.0f, 0.0f, 1.0f};
  ColorRGBA green{0.0f, 1.0f, 0.0f, 1.0f};
  ColorRGBA blue{0.0f, 0.0f, 1.0f, 1.0f};

  EXPECT_NEAR(ArcSpaceThemeEngine::CalculateRelativeLuminance(red), 0.2126f, 1e-3f);
  EXPECT_NEAR(ArcSpaceThemeEngine::CalculateRelativeLuminance(green), 0.7152f, 1e-3f);
  EXPECT_NEAR(ArcSpaceThemeEngine::CalculateRelativeLuminance(blue), 0.0722f, 1e-3f);
}

TEST(ArcThemeEngineTest, ResolveSpaceThemeAutoContrastAA) {
  // Test dark background: should produce light foreground with CR >= 4.5
  ArcSpaceTheme dark_theme;
  dark_theme.type = GradientType::kSingleColor;
  dark_theme.single_color = ColorRGBA{0.08f, 0.09f, 0.12f, 1.0f};
  auto resolved_dark = ArcSpaceThemeEngine::ResolveSpaceTheme(dark_theme);

  EXPECT_TRUE(resolved_dark.is_wcag_aa);
  EXPECT_GE(resolved_dark.primary_contrast_ratio, 4.5f);
  EXPECT_GT(resolved_dark.primary_text.r, 0.8f);  // light text

  // Test light background: should produce dark foreground with CR >= 4.5
  ArcSpaceTheme light_theme;
  light_theme.type = GradientType::kSingleColor;
  light_theme.single_color = ColorRGBA{0.95f, 0.96f, 0.98f, 1.0f};
  auto resolved_light = ArcSpaceThemeEngine::ResolveSpaceTheme(light_theme);

  EXPECT_TRUE(resolved_light.is_wcag_aa);
  EXPECT_GE(resolved_light.primary_contrast_ratio, 4.5f);
  EXPECT_LT(resolved_light.primary_text.r, 0.2f);  // dark text

  // Test mid-tone background: adaptive palette ensures WCAG AA
  ArcSpaceTheme mid_theme;
  mid_theme.type = GradientType::kSingleColor;
  mid_theme.single_color = ColorRGBA{0.5f, 0.5f, 0.5f, 1.0f};
  auto resolved_mid = ArcSpaceThemeEngine::ResolveSpaceTheme(mid_theme);

  EXPECT_TRUE(resolved_mid.is_wcag_aa);
  EXPECT_GE(resolved_mid.primary_contrast_ratio, 4.5f);
}

TEST(ArcThemeEngineTest, GradientSamplingAndProceduralNoise) {
  // Linear gradient: red at 0.0 to blue at 1.0
  std::vector<ColorStop> stops = {
      ColorStop{0.0f, ColorRGBA{1.0f, 0.0f, 0.0f, 1.0f}},
      ColorStop{1.0f, ColorRGBA{0.0f, 0.0f, 1.0f, 1.0f}}};

  ColorRGBA start_col = ArcSpaceThemeEngine::SampleLinearGradient(stops, 0.0f);
  ColorRGBA end_col = ArcSpaceThemeEngine::SampleLinearGradient(stops, 1.0f);
  ColorRGBA mid_col = ArcSpaceThemeEngine::SampleLinearGradient(stops, 0.5f);

  EXPECT_NEAR(start_col.r, 1.0f, 1e-3f);
  EXPECT_NEAR(start_col.b, 0.0f, 1e-3f);
  EXPECT_NEAR(end_col.r, 0.0f, 1e-3f);
  EXPECT_NEAR(end_col.b, 1.0f, 1e-3f);
  EXPECT_NEAR(mid_col.r, 0.5f, 1e-2f);
  EXPECT_NEAR(mid_col.b, 0.5f, 1e-2f);

  // Mesh gradient 4 corners
  std::vector<MeshControlPoint> mesh = {
      MeshControlPoint{0.0f, 0.0f, ColorRGBA{1.0f, 0.0f, 0.0f, 1.0f}},
      MeshControlPoint{1.0f, 0.0f, ColorRGBA{0.0f, 1.0f, 0.0f, 1.0f}},
      MeshControlPoint{0.0f, 1.0f, ColorRGBA{0.0f, 0.0f, 1.0f, 1.0f}},
      MeshControlPoint{1.0f, 1.0f, ColorRGBA{1.0f, 1.0f, 0.0f, 1.0f}}};

  ColorRGBA tl = ArcSpaceThemeEngine::SampleMeshGradient(mesh, 0.0f, 0.0f);
  EXPECT_NEAR(tl.r, 1.0f, 0.05f);
  EXPECT_NEAR(tl.g, 0.0f, 0.05f);

  ColorRGBA br = ArcSpaceThemeEngine::SampleMeshGradient(mesh, 1.0f, 1.0f);
  EXPECT_NEAR(br.r, 1.0f, 0.05f);
  EXPECT_NEAR(br.g, 1.0f, 0.05f);

  // Procedural noise range [-intensity, intensity]
  float n1 = ArcSpaceThemeEngine::ComputeProceduralNoise(10, 20, 0.5f);
  float n2 = ArcSpaceThemeEngine::ComputeProceduralNoise(10, 20, 0.5f);
  float n3 = ArcSpaceThemeEngine::ComputeProceduralNoise(11, 20, 0.5f);

  EXPECT_GE(n1, -0.5f);
  EXPECT_LE(n1, 0.5f);
  EXPECT_FLOAT_EQ(n1, n2);  // deterministic
  EXPECT_NE(n1, n3);
}

TEST(ArcThemeEngineTest, TransitionAnimatorEmphasizedDecelerateAndBounds) {
  // Test Emphasized Decelerate cubic-bezier (0.2, 0.0, 0.0, 1.0)
  float p0 = ArcSidebarTransitionAnimator::SolveEmphasizedDecelerate(0.0f);
  float p1 = ArcSidebarTransitionAnimator::SolveEmphasizedDecelerate(1.0f);
  float p_mid = ArcSidebarTransitionAnimator::SolveEmphasizedDecelerate(0.5f);

  EXPECT_NEAR(p0, 0.0f, 1e-4f);
  EXPECT_NEAR(p1, 1.0f, 1e-4f);
  EXPECT_GT(p_mid, 0.5f);  // Emphasized decelerate is fast-in, slow-out

  // Test transition animator geometry calculation
  ArcSidebarTransitionAnimator animator;
  gfx::Rect window_bounds(0, 0, 1440, 900);
  int standard_width = 320;

  // Anchored
  animator.StartTransition(ArcSidebarMode::kAnchored, ArcSidebarMode::kAnchored,
                           standard_width, window_bounds);
  animator.UpdateProgress(1.0f);
  auto geom_anchored = animator.GetCurrentGeometry();
  EXPECT_EQ(geom_anchored.sidebar_bounds.width(), standard_width);
  EXPECT_EQ(geom_anchored.contents_bounds.x(), standard_width);
  EXPECT_EQ(geom_anchored.contents_bounds.width(), 1440 - standard_width);

  // Hidden
  animator.StartTransition(ArcSidebarMode::kAnchored, ArcSidebarMode::kHidden,
                           standard_width, window_bounds);
  animator.UpdateProgress(1.0f);
  auto geom_hidden = animator.GetCurrentGeometry();
  EXPECT_EQ(geom_hidden.contents_bounds.x(), 0);
  EXPECT_EQ(geom_hidden.contents_bounds.width(), 1440);

  // Floating
  animator.StartTransition(ArcSidebarMode::kHidden, ArcSidebarMode::kFloating,
                           standard_width, window_bounds);
  animator.UpdateProgress(1.0f);
  auto geom_floating = animator.GetCurrentGeometry();
  EXPECT_EQ(geom_floating.contents_bounds.x(), 0);
  EXPECT_EQ(geom_floating.contents_bounds.width(), 1440);  // Zero reflow!
  EXPECT_EQ(geom_floating.sidebar_bounds.width(), standard_width);
}

// =============================================================================
// 2. JSON PARSER & LEGACY IMPORTER TESTS
// =============================================================================

TEST(ArcJsonParserTest, PrimitivesAndEscapes) {
  std::string json_str = R"({
    "null_val": null,
    "bool_true": true,
    "bool_false": false,
    "int_num": 42,
    "neg_num": -17,
    "float_num": 3.14159,
    "str_escaped": "Line1\nLine2\t\"Quotes\"\\Backslash\/Slash"
  })";

  auto parsed = ArcJsonValue::Parse(json_str);
  ASSERT_TRUE(!parsed.is_null());
  EXPECT_TRUE(parsed.is_object());

  EXPECT_TRUE(parsed.FindKey("null_val")->is_null());
  EXPECT_EQ(parsed.FindKey("bool_true")->GetBool(), true);
  EXPECT_EQ(parsed.FindKey("bool_false")->GetBool(), false);
  EXPECT_EQ(parsed.FindKey("int_num")->GetInt64(), 42);
  EXPECT_EQ(parsed.FindKey("neg_num")->GetInt64(), -17);
  EXPECT_NEAR(parsed.FindKey("float_num")->GetDouble(), 3.14159, 1e-4);
  EXPECT_EQ(parsed.FindKey("str_escaped")->GetString(),
            "Line1\nLine2\t\"Quotes\"\\Backslash/Slash");
}

TEST(ArcJsonParserTest, FlattenedPairArrays) {
  std::string json = R"([
    "space-1", {"title": "Work Space", "profile": "p1"},
    "space-2", {"title": "Personal", "profile": "p2"}
  ])";

  auto parsed = ArcJsonValue::Parse(json);
  ASSERT_TRUE(!parsed.is_null());
  EXPECT_TRUE(parsed.is_array());

  std::vector<std::pair<std::string, std::string>> extracted;
  parsed.ForEachPair([&](const std::string& key, const ArcJsonValue& val) {
    auto title = val.FindKey("title");
    if (title && title->is_string()) {
      extracted.emplace_back(key, title->GetString());
    }
  });

  ASSERT_EQ(extracted.size(), 2u);
  EXPECT_EQ(extracted[0].first, "space-1");
  EXPECT_EQ(extracted[0].second, "Work Space");
  EXPECT_EQ(extracted[1].first, "space-2");
  EXPECT_EQ(extracted[1].second, "Personal");
}

TEST(ArcJsonParserTest, MalformedJsonReturnsNullopt) {
  EXPECT_TRUE(ArcJsonValue::Parse("").is_null());
  EXPECT_TRUE(ArcJsonValue::Parse("{").is_null());
  EXPECT_TRUE(ArcJsonValue::Parse(R"({"unclosed": "string)").is_null());
  EXPECT_TRUE(ArcJsonValue::Parse(R"({"trailing": 1,})").is_null());
  EXPECT_TRUE(ArcJsonValue::Parse(R"([1, 2, 3,)").is_null());
}

TEST(ArcLegacyImporterTest, SyntheticDataExtraction) {
  std::string sidebar_json = R"({
    "sidebar": {
      "containers": [
        "c1", {
          "id": "c1",
          "spaces": [
            "s1", {
              "id": "s1",
              "title": "Engineering",
              "profile": "work_prof",
              "order": 1,
              "customInfo": {"iconType": "emoji", "icon": "🚀", "theme": "{\"bg\": \"dark\"}"}
            },
            "s2", {
              "id": "s2",
              "title": "Personal",
              "profile": "personal_prof",
              "order": 2
            }
          ],
          "items": [
            "item1", {
              "id": "item1",
              "title": "GitHub PR",
              "item": {"tab": {"savedURL": "https://github.com/brave/brave-browser", "savedTitle": "GitHub PR"}},
              "parentItemGuid": "s1"
            },
            "item2", {
              "id": "item2",
              "title": "Docs Folder",
              "item": {"folder": {"title": "Docs"}},
              "parentItemGuid": "s1"
            }
          ]
        }
      ]
    }
  })";

  std::string windows_json = R"({
    "windows": [
      {
        "id": "win1",
        "profile": "work_prof",
        "activeSpaceId": "s1",
        "bounds": {"x": 50, "y": 50, "width": 1280, "height": 800}
      }
    ]
  })";

  std::string archive_json = R"({
    "archive": [
      {
        "id": "arch1",
        "spaceId": "s1",
        "title": "Old Reference",
        "url": "https://example.com/reference",
        "createdAt": 1700000000
      }
    ]
  })";

  std::string routing_json = R"({
    "rules": [
      {
        "id": "rule1",
        "match": "*.github.com",
        "type": "host",
        "targetSpaceId": "s1",
        "priority": 10
      }
    ]
  })";

  ArcLegacyImporter importer;
  ArcImportStats stats = importer.ImportFromRawJson(sidebar_json, windows_json,
                                                    archive_json, routing_json);

  EXPECT_TRUE(stats.parse_success);
  EXPECT_EQ(stats.spaces_count, 2u);
  EXPECT_EQ(stats.folders_count, 1u);
  EXPECT_EQ(stats.pinned_tabs_count, 1u);
  EXPECT_EQ(stats.archive_items_count, 1u);
  EXPECT_EQ(stats.air_traffic_rules_count, 1u);
  EXPECT_EQ(stats.windows_count, 1u);

  auto spaces = importer.TakeImportedSpaces();
  ASSERT_EQ(spaces.size(), 2u);
  EXPECT_EQ(spaces[0]->space_id(), "s1");
  EXPECT_EQ(spaces[0]->title(), "Engineering");
  EXPECT_EQ(spaces[0]->profile_id(), "work_prof");
  EXPECT_EQ(spaces[0]->icon_value(), "🚀");

  auto rules = importer.TakeImportedAirTrafficRules();
  ASSERT_EQ(rules.size(), 1u);
  EXPECT_EQ(rules[0].rule_id, "rule1");
  EXPECT_EQ(rules[0].match_pattern, "*.github.com");

  auto archive = importer.TakeImportedArchive();
  ASSERT_EQ(archive.size(), 1u);
  EXPECT_EQ(archive[0].archive_id, "arch1");
  EXPECT_EQ(archive[0].space_id, "s1");

  // Verify privacy: stats summary contains ZERO urls or private titles
  std::string summary = stats.summary();
  EXPECT_EQ(summary.find("https://"), std::string::npos);
  EXPECT_EQ(summary.find("github.com"), std::string::npos);
  EXPECT_EQ(summary.find("Engineering"), std::string::npos);
}

// =============================================================================
// 3. CORE NATIVE VIEWS UI TESTS
// =============================================================================

TEST(ArcSidebarViewTest, HierarchyAndModeTransitions) {
  ArcSidebarModel sidebar_model;
  auto coordinator = std::make_unique<SpaceTabModelCoordinator>(&sidebar_model, nullptr);

  ArcSidebarView sidebar(&sidebar_model, coordinator.get());

  // Check 7 child tiers existence
  EXPECT_NE(sidebar.header_view(), nullptr);
  EXPECT_NE(sidebar.top_apps_view(), nullptr);
  EXPECT_NE(sidebar.carousel_view(), nullptr);
  EXPECT_NE(sidebar.pinned_tree_view(), nullptr);
  EXPECT_NE(sidebar.today_tabs_view(), nullptr);
  EXPECT_NE(sidebar.audio_pill_view(), nullptr);
  EXPECT_NE(sidebar.library_button(), nullptr);
  EXPECT_NE(sidebar.shields_status_view(), nullptr);

  // Check mode transitions
  EXPECT_TRUE(sidebar.IsAnchored());
  EXPECT_EQ(sidebar.GetPreferredWidth(), ArcSidebarView::kDefaultSidebarWidth);

  sidebar.SetSidebarMode(ArcSidebarMode::kFloating);
  EXPECT_TRUE(sidebar.IsFloating());

  sidebar.SetSidebarMode(ArcSidebarMode::kHidden);
  EXPECT_TRUE(sidebar.IsHidden());
  EXPECT_EQ(sidebar.GetPreferredWidth(), ArcSidebarView::kEdgeGrabberWidth);

  // Toggle mode (Cmd+S)
  sidebar.ToggleSidebar();
  EXPECT_TRUE(sidebar.IsAnchored());
  sidebar.ToggleSidebar();
  EXPECT_TRUE(sidebar.IsHidden());
}

TEST(ArcSidebarViewTest, AuthenticArcVerticalOrderUrlPillAndBottomDock) {
  ArcSidebarModel sidebar_model;
  auto coordinator = std::make_unique<SpaceTabModelCoordinator>(&sidebar_model, nullptr);
  auto space = std::make_unique<ArcSpaceModel>(
      "space_work", "prof_work", "Work", "svg", "briefcase", "{}", 0);
  auto tab = std::make_unique<ArcTabItem>(
      "tab_gh", "space_work", "prof_work", ArcTabType::kToday,
      GURL("https://www.github.com/brave/re-arc"), "re-arc");
  space->AddTodayTab(std::move(tab));
  space->SetActiveTab("tab_gh");
  sidebar_model.AddSpace(std::move(space));
  sidebar_model.SetActiveSpace("space_work");

  ArcSidebarView sidebar(&sidebar_model, coordinator.get());
  sidebar.SetBounds(0, 0, 260, 800);
  sidebar.Layout();

  ASSERT_NE(sidebar.url_pill_view(), nullptr);
  EXPECT_EQ(sidebar.url_pill_view()->display_host(), "github.com");

  // Authentic Arc.app top-to-bottom stack:
  // 1. Header -> 2. Sidebar URL Pill -> 3. Favorites -> 4. Pinned -> 5. Today -> Bottom Dock
  EXPECT_EQ(sidebar.header_view()->bounds().y(), 0);
  EXPECT_EQ(sidebar.url_pill_view()->bounds().y(), sidebar.header_view()->bounds().bottom());
  EXPECT_EQ(sidebar.top_apps_view()->bounds().y(), sidebar.url_pill_view()->bounds().bottom());
  EXPECT_EQ(sidebar.pinned_tree_view()->bounds().y(), sidebar.top_apps_view()->bounds().bottom());
  EXPECT_EQ(sidebar.today_tabs_view()->bounds().y(), sidebar.pinned_tree_view()->bounds().bottom());

  // Shields / Site Control Center inside URL Pill is hidden until hovered
  EXPECT_FALSE(sidebar.url_pill_view()->is_hovered());
  EXPECT_FALSE(sidebar.shields_status_view()->GetVisible());
  sidebar.url_pill_view()->SetHovered(true);
  EXPECT_TRUE(sidebar.url_pill_view()->is_hovered());
  EXPECT_TRUE(sidebar.shields_status_view()->GetVisible());

  // "+ New Tab" sits cleanly at the top of Today Tabs
  EXPECT_EQ(sidebar.today_tabs_view()->new_tab_button()->GetText(), "+ New Tab");

  // Bottom dock places Library on left and Space Switcher beside it on the bottom row
  EXPECT_EQ(sidebar.library_button()->bounds().y(), sidebar.carousel_view()->bounds().y());
  EXPECT_EQ(sidebar.library_button()->bounds().bottom(), 800);
  EXPECT_EQ(sidebar.library_button()->bounds().right(), sidebar.carousel_view()->bounds().x());
}

TEST(ArcMultiPaneContainerViewTest, LayoutAndClamping) {
  ArcMultiPaneContainerView container;
  container.SetBounds(0, 0, 1200, 800);

  // Attach 2 panes
  auto c1 = std::make_unique<content::WebContents>();
  auto c2 = std::make_unique<content::WebContents>();

  EXPECT_TRUE(container.AttachPane("tab_1", c1.get(), 0.5f));
  EXPECT_TRUE(container.AttachPane("tab_2", c2.get(), 0.5f));
  EXPECT_EQ(container.pane_count(), 2u);

  container.Layout();

  // Width is 1200. Each pane gets ~596px (accounting for 8px divider) >= 320px min
  EXPECT_GE(container.GetPaneAt(0)->bounds().width(), 320);
  EXPECT_GE(container.GetPaneAt(1)->bounds().width(), 320);

  // Audio arbitration
  container.SetPaneAudible("tab_1", true);
  EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_1");

  container.SetPaneAudible("tab_2", true);
  EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_2");

  // Single pane close
  container.SetActivePaneIndex(0);
  EXPECT_TRUE(container.CloseFocusedPane());
  EXPECT_EQ(container.pane_count(), 1u);
  EXPECT_EQ(container.GetPaneAt(0)->tab_id(), "tab_2");
}

TEST(ArcAirTrafficControlRouterTest, RuleEvaluation) {
  ArcSidebarModel sidebar_model;
  auto coordinator = std::make_unique<SpaceTabModelCoordinator>(&sidebar_model, nullptr);
  ArcAirTrafficControlRouter router(coordinator.get(), nullptr);

  // Rule 1: Host match to Work space
  AirTrafficRuleRecord r1;
  r1.rule_id = "rule_work";
  r1.match_type = "host";
  r1.match_pattern = "*.github.com";
  r1.target_space_id = "space_work";
  r1.sort_order = 10;
  router.AddRule(r1);

  // Rule 2: Contains match to Design space
  AirTrafficRuleRecord r2;
  r2.rule_id = "rule_design";
  r2.match_type = "contains";
  r2.match_pattern = "figma.com";
  r2.target_space_id = "space_design";
  r2.sort_order = 5;
  router.AddRule(r2);

  // Rule 3: Equals match to Little Arc
  AirTrafficRuleRecord r3;
  r3.rule_id = "rule_hackernews";
  r3.match_type = "equals";
  r3.match_pattern = "https://news.ycombinator.com/";
  r3.target_space_id = absl::nullopt;  // Little Arc
  r3.sort_order = 20;
  router.AddRule(r3);

  // Evaluate URLs
  auto dec1 = router.Evaluate(GURL("https://github.com/brave/brave-core"));
  EXPECT_EQ(dec1.destination, RoutingDestination::kSpace);
  EXPECT_EQ(dec1.target_space_id, "space_work");

  auto dec2 = router.Evaluate(GURL("https://www.figma.com/file/123"));
  EXPECT_EQ(dec2.destination, RoutingDestination::kSpace);
  EXPECT_EQ(dec2.target_space_id, "space_design");

  auto dec3 = router.Evaluate(GURL("https://news.ycombinator.com/"));
  EXPECT_EQ(dec3.destination, RoutingDestination::kLittleArc);

  auto dec4 = router.Evaluate(GURL("https://unknown-domain.org/"));
  EXPECT_EQ(dec4.destination, RoutingDestination::kLittleArc);  // Default fallback
}

TEST(ArcCommandBarTest, SearchAndRanking) {
  ArcSidebarModel sidebar_model;
  ArcCommandBarController controller(&sidebar_model, nullptr);
  ArcCommandBarView view(&controller, CommandBarMode::kNewTab, "");

  view.OnQueryChanged("history");
  EXPECT_FALSE(view.current_matches().empty());

  // Record selection and ensure adaptive boosting
  controller.RecordSelection("history", "action_history");
  view.OnQueryChanged("history");
  EXPECT_EQ(view.current_matches().front().id, "action_history");

  // Enter triggers execution
  view.OnEnterPressed();
  EXPECT_TRUE(view.was_executed());
}

TEST(ArcLibraryDrawerViewTest, TabsAndArchiveRecovery) {
  ArcSidebarModel sidebar_model;
  auto coordinator = std::make_unique<SpaceTabModelCoordinator>(&sidebar_model, nullptr);
  ArcLibraryDrawerView drawer(coordinator.get(), nullptr);

  // Switch tabs
  drawer.SetActiveTab(LibraryTab::kMedia);
  EXPECT_EQ(drawer.active_tab(), LibraryTab::kMedia);

  drawer.SetActiveTab(LibraryTab::kArchive);
  EXPECT_EQ(drawer.active_tab(), LibraryTab::kArchive);

  // Add archive item and search
  ArchivedItemRecord item;
  item.archive_id = "item_999";
  item.title = "Important Document";
  item.url = "https://docs.brave.com";
  item.space_id = "space_1";
  item.archived_at = base::Time::Now();
  drawer.AddArchivedItem(item);

  drawer.SearchArchive("Important");
  EXPECT_EQ(drawer.filtered_archived_items().size(), 1u);

  drawer.SearchArchive("NonExistent");
  EXPECT_EQ(drawer.filtered_archived_items().size(), 0u);

  // 1-Click Restore
  EXPECT_TRUE(drawer.RestoreArchivedItem("item_999"));
  EXPECT_TRUE(drawer.was_restored());
  EXPECT_EQ(drawer.last_restored_id(), "item_999");
}

TEST(ArcPeekModalViewTest, ActionsAndPromotion) {
  ArcSidebarModel sidebar_model;
  auto coordinator = std::make_unique<SpaceTabModelCoordinator>(&sidebar_model, nullptr);
  auto preview_contents = std::make_unique<content::WebContents>();
  ArcPeekModalView peek(coordinator.get(), std::move(preview_contents), "space_work");

  EXPECT_TRUE(peek.is_open());
  EXPECT_FALSE(peek.was_promoted());

  // Promote to Tab (Cmd+Enter)
  peek.PromoteToTab();
  EXPECT_FALSE(peek.is_open());
  EXPECT_TRUE(peek.was_promoted());
}

TEST(BraveShieldsArcBindingTest, StatusViewAndObserver) {
  ArcShieldsStatusView status_view;
  EXPECT_EQ(status_view.blocked_count(), 0u);

  status_view.SetBlockedCount(42);
  EXPECT_EQ(status_view.blocked_count(), 42u);

  content::WebContents contents;
  BraveShieldsWebContentsObserver observer(&contents);
  observer.RecordBlockedAd();
  observer.RecordBlockedTracker();
  observer.RecordBlockedFingerprint();

  EXPECT_EQ(observer.total_blocked(), 3u);
}

TEST(BraveShieldsArcBindingTest, ShieldsBubbleCreationAndInteractionsNoUAF) {
  ArcShieldsStatusView status_view;
  status_view.SetBounds(0, 0, 200, 30);
  status_view.SetBlockedCount(42);

  EXPECT_EQ(status_view.blocked_count(), 42u);
  EXPECT_EQ(status_view.bubble_widget(), nullptr);

  // Open bubble
  status_view.ShowShieldsBubble();

  views::Widget* bubble_widget = status_view.bubble_widget();
  ASSERT_NE(bubble_widget, nullptr);
  EXPECT_TRUE(bubble_widget->IsVisible());
  EXPECT_EQ(bubble_widget->GetBounds(), gfx::Rect(0, 0, 320, 240));

  // Verify contents view & bubble interactions under ASan (No UAF)
  views::View* contents = bubble_widget->GetContentsView();
  ASSERT_NE(contents, nullptr);
  auto* bubble_view = static_cast<ArcShieldsBubbleView*>(contents);

  EXPECT_TRUE(status_view.state()->shields_up);
  EXPECT_FALSE(status_view.state()->block_scripts);

  // Toggle master shields
  bubble_view->ToggleShields();
  EXPECT_FALSE(status_view.state()->shields_up);

  // Toggle block scripts
  bubble_view->ToggleBlockScripts();
  EXPECT_TRUE(status_view.state()->block_scripts);

  // Set ads level
  bubble_view->SetAdsLevel(ShieldLevel::kAggressive);
  EXPECT_EQ(status_view.state()->ads_and_trackers, ShieldLevel::kAggressive);

  // Close widget safely
  bubble_widget->Close();
  EXPECT_FALSE(bubble_widget->IsVisible());
}

TEST(ArcCompositeBrowserViewTest, CompleteLifecycleAndRoutingAndLayout) {
  // Setup Models, Profiles, and Initial Tabs
  ArcSidebarModel sidebar_model;
  auto coordinator = std::make_unique<SpaceTabModelCoordinator>(&sidebar_model, nullptr);

  Profile profile_work("profile_work");
  Profile profile_personal("profile_personal");

  auto initial_browser = std::make_unique<Browser>(&profile_work);
  Browser* initial_browser_ptr = initial_browser.get();

  auto personal_browser = std::make_unique<Browser>(&profile_personal);
  Browser* personal_browser_ptr = personal_browser.get();

  auto tab_work = std::make_unique<content::WebContents>(
      GURL("https://brave.com/work"), u"Work Tab");
  initial_browser_ptr->tab_strip_model()->InsertWebContentsAt(0, std::move(tab_work));

  auto tab_personal = std::make_unique<content::WebContents>(
      GURL("https://brave.com/home"), u"Personal Tab");
  personal_browser_ptr->tab_strip_model()->InsertWebContentsAt(0, std::move(tab_personal));

  // Register Browsers in Coordinator
  coordinator->RegisterBrowserForProfile(&profile_work, initial_browser_ptr, "profile_work");
  coordinator->RegisterBrowserForProfile(&profile_personal, personal_browser_ptr, "profile_personal");

  EXPECT_EQ(coordinator->GetBrowserForProfile(&profile_work), initial_browser_ptr);
  EXPECT_EQ(coordinator->GetBrowserForProfile(&profile_personal), personal_browser_ptr);
  EXPECT_EQ(coordinator->GetBrowserForProfileId("profile_work"), initial_browser_ptr);
  EXPECT_EQ(coordinator->GetBrowserForProfileId("profile_personal"), personal_browser_ptr);

  // Construct ArcCompositeBrowserView
  auto composite_view = std::make_unique<ArcCompositeBrowserView>(
      std::move(initial_browser), coordinator.get(), &sidebar_model);

  EXPECT_EQ(composite_view->active_browser(), initial_browser_ptr);
  EXPECT_NE(composite_view->sidebar_view(), nullptr);
  EXPECT_NE(composite_view->multi_pane_container(), nullptr);
  EXPECT_EQ(composite_view->GetActiveTabStripModel(), initial_browser_ptr->tab_strip_model());
  EXPECT_EQ(composite_view->GetPreferredSize(), gfx::Size(1280, 800));

  // Direct Browser Hot-Swapping (SwapActiveBrowser)
  composite_view->SwapActiveBrowser(personal_browser_ptr);
  EXPECT_EQ(composite_view->active_browser(), personal_browser_ptr);
  EXPECT_EQ(composite_view->GetActiveTabStripModel(), personal_browser_ptr->tab_strip_model());

  // Idempotent swap check
  composite_view->SwapActiveBrowser(personal_browser_ptr);
  EXPECT_EQ(composite_view->active_browser(), personal_browser_ptr);

  // Swap back to work browser
  composite_view->SwapActiveBrowser(initial_browser_ptr);
  EXPECT_EQ(composite_view->active_browser(), initial_browser_ptr);

  // Space Profile Routing via SpaceTabModelCoordinator
  auto space_work = std::make_unique<ArcSpaceModel>(
      "space_work", "profile_work", "Work Space", "emoji", "💼", "{}", 0);
  auto space_personal = std::make_unique<ArcSpaceModel>(
      "space_personal", "profile_personal", "Personal Space", "emoji", "🏠", "{}", 1);

  sidebar_model.AddSpace(std::move(space_work));
  sidebar_model.AddSpace(std::move(space_personal));

  // Activate work space
  composite_view->SwitchToSpace("space_work");
  EXPECT_EQ(sidebar_model.active_space_id(), "space_work");
  EXPECT_EQ(composite_view->active_browser(), initial_browser_ptr);

  // Switch to personal space -> triggers OnProfileBrowserSwapRequested -> auto swaps active browser
  composite_view->SwitchToSpace("space_personal");
  EXPECT_EQ(sidebar_model.active_space_id(), "space_personal");
  EXPECT_EQ(composite_view->active_browser(), personal_browser_ptr);

  // Switch back to work space -> auto swaps back to initial_browser_ptr
  composite_view->SwitchToSpace("space_work");
  EXPECT_EQ(sidebar_model.active_space_id(), "space_work");
  EXPECT_EQ(composite_view->active_browser(), initial_browser_ptr);

  // Sidebar Layout Modes & Zero-Reflow Content Geometry
  composite_view->SetBounds(0, 0, 1280, 800);

  // Mode: kAnchored
  composite_view->sidebar_view()->SetSidebarMode(ArcSidebarMode::kAnchored);
  composite_view->Layout();
  EXPECT_EQ(composite_view->sidebar_view()->bounds(), gfx::Rect(0, 0, 320, 800));
  EXPECT_EQ(composite_view->multi_pane_container()->bounds(), gfx::Rect(320, 0, 960, 800));

  // Mode: kFloating (Zero-Reflow full canvas overlay)
  composite_view->sidebar_view()->SetSidebarMode(ArcSidebarMode::kFloating);
  composite_view->Layout();
  EXPECT_EQ(composite_view->sidebar_view()->bounds(), gfx::Rect(0, 0, 320, 800));
  EXPECT_EQ(composite_view->multi_pane_container()->bounds(), gfx::Rect(0, 0, 1280, 800));

  // Mode: kHidden (Zero-Reflow full canvas with 6px edge grabber)
  composite_view->sidebar_view()->SetSidebarMode(ArcSidebarMode::kHidden);
  composite_view->Layout();
  EXPECT_EQ(composite_view->sidebar_view()->bounds(), gfx::Rect(0, 0, 6, 800));
  EXPECT_EQ(composite_view->multi_pane_container()->bounds(), gfx::Rect(0, 0, 1280, 800));
}

TEST(ArcLittleArcWindowViewTest, PromotionPathAAndPathBAndNullSafety) {
  ArcSidebarModel sidebar_model;
  auto coordinator = std::make_unique<SpaceTabModelCoordinator>(&sidebar_model, nullptr);

  Profile profile_personal("profile_personal");
  Profile profile_work("profile_work");

  auto space_personal = std::make_unique<ArcSpaceModel>(
      "space_personal", "profile_personal", "Personal", "emoji", "🏠", "{}", 0);
  auto space_work = std::make_unique<ArcSpaceModel>(
      "space_work", "profile_work", "Work", "emoji", "💼", "{}", 1);

  sidebar_model.AddSpace(std::move(space_personal));
  sidebar_model.AddSpace(std::move(space_work));
  coordinator->ActivateSpace("space_personal");

  auto browser_personal = std::make_unique<Browser>(&profile_personal);
  auto browser_work = std::make_unique<Browser>(&profile_work);

  coordinator->RegisterBrowserForProfile(&profile_personal, browser_personal.get(), "profile_personal");
  coordinator->RegisterBrowserForProfile(&profile_work, browser_work.get(), "profile_work");

  // Case 1: Rejection of Invalid / Null Dependencies (No Self-Certification)
  {
    auto orphan_window = std::make_unique<ArcLittleArcWindowView>(
        nullptr, nullptr, GURL("https://example.com"));
    EXPECT_FALSE(orphan_window->is_promoted());
    orphan_window->PromoteToStandardWindow("space_personal");
    EXPECT_FALSE(orphan_window->is_promoted());
  }

  // Case 2: PATH A — Same-Profile Zero-Reload Pointer Transfer
  {
    auto little_browser_a = std::make_unique<Browser>(&profile_personal, Browser::TYPE_POPUP);
    GURL url_a("https://brave.com/research");
    auto little_window_a = std::make_unique<ArcLittleArcWindowView>(
        little_browser_a.get(), coordinator.get(), url_a);

    EXPECT_EQ(little_browser_a->tab_strip_model()->count(), 1);
    EXPECT_FALSE(little_window_a->is_promoted());
    EXPECT_FALSE(little_window_a->was_path_a());

    int prev_count = browser_personal->tab_strip_model()->count();

    // Promote to same-profile space
    little_window_a->PromoteToStandardWindow("space_personal");

    EXPECT_TRUE(little_window_a->is_promoted());
    EXPECT_TRUE(little_window_a->was_path_a());

    EXPECT_EQ(little_browser_a->tab_strip_model()->count(), 0);
    EXPECT_EQ(browser_personal->tab_strip_model()->count(), prev_count + 1);
    EXPECT_EQ(browser_personal->tab_strip_model()->GetActiveWebContents()->GetVisibleURL(), url_a);
  }

  // Case 3: PATH B — Cross-Profile NavigationEntry Cloning
  {
    auto little_browser_b = std::make_unique<Browser>(&profile_personal, Browser::TYPE_POPUP);
    GURL url_b("https://github.com/brave/re-arc");
    auto little_window_b = std::make_unique<ArcLittleArcWindowView>(
        little_browser_b.get(), coordinator.get(), url_b);

    EXPECT_EQ(little_browser_b->tab_strip_model()->count(), 1);
    EXPECT_FALSE(little_window_b->is_promoted());
    EXPECT_FALSE(little_window_b->was_path_a());

    int prev_work_count = browser_work->tab_strip_model()->count();

    // Promote targeting space_work (different profile)
    little_window_b->PromoteToStandardWindow("space_work");

    EXPECT_TRUE(little_window_b->is_promoted());
    EXPECT_FALSE(little_window_b->was_path_a());

    EXPECT_EQ(browser_work->tab_strip_model()->count(), prev_work_count + 1);
    EXPECT_EQ(browser_work->tab_strip_model()->GetActiveWebContents()->GetVisibleURL(), url_b);
  }
}

TEST(ArcMultiPaneContainerViewTest, BoundaryCollapseAndClampPreconditions) {
  // Test boundary conditions: 0px, 1px, 320px, 640px, 647px, 648px
  const struct {
    int width;
    size_t expected_panes;
    int min_expected_pane_w;
  } test_cases[] = {
      {0, 2, 0},     // 0px: unlaid-out container preserves panes without crashing
      {1, 1, 0},     // 1px: collapsed to single pane
      {320, 1, 320}, // 320px: collapsed to single pane
      {640, 1, 320}, // 640px: 640 < 648 -> MUST collapse to 1 pane
      {647, 1, 320}, // 647px: 647 < 648 -> MUST collapse to 1 pane
      {648, 2, 320}, // 648px: exactly 2 * 320 + 8 -> coexists as 2 panes of 320px
  };

  for (const auto& tc : test_cases) {
    ArcMultiPaneContainerView container;
    auto c0 = std::make_unique<content::WebContents>();
    auto c1 = std::make_unique<content::WebContents>();

    container.SetBounds(0, 0, 1000, 600);
    container.AttachPane("pane_0", c0.get(), 0.5f);
    container.AttachPane("pane_1", c1.get(), 0.5f);
    EXPECT_EQ(container.pane_count(), 2u);

    // Apply boundary width
    container.SetBounds(0, 0, tc.width, 600);
    container.Layout();

    EXPECT_EQ(container.pane_count(), tc.expected_panes);

    for (size_t i = 0; i < container.pane_count(); ++i) {
      int pane_w = container.GetPaneAt(i)->width();
      EXPECT_GE(pane_w, tc.min_expected_pane_w);
    }
  }
}

TEST(ArcSplitViewAudioArbitrationTest, RecencyTrackingWithConcurrentAudibleTabs) {
  // Test both Standalone Container and Bound Model
  ArcMultiPaneContainerView container;
  ArcSplitViewModel model("split_audio", "space_main");
  container.BindSplitViewModel(&model);

  auto c0 = std::make_unique<content::WebContents>();
  auto c1 = std::make_unique<content::WebContents>();
  auto c2 = std::make_unique<content::WebContents>();

  container.AttachPane("tab_A", c0.get());
  container.AttachPane("tab_B", c1.get());
  container.AttachPane("tab_C", c2.get());

  // Set focus on silent tab_C
  model.SetFocusedTabId("tab_C");
  container.SetActivePaneIndex(2);

  // 1. Initially all silent -> fallback to focused tab_C
  EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_C");
  EXPECT_EQ(model.GetAudioArbitrationTabId(), "tab_C");

  // 2. tab_A produces audio -> tab_A wins over silent focused tab_C
  container.SetPaneAudible("tab_A", true);
  EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_A");
  EXPECT_EQ(model.GetAudioArbitrationTabId(), "tab_A");

  // 3. tab_B also produces audio concurrently (newest active audible tab)
  // MUST win over tab_A by recency!
  container.SetPaneAudible("tab_B", true);
  EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_B");
  EXPECT_EQ(model.GetAudioArbitrationTabId(), "tab_B");

  // 4. Focused tab_C starts playing audio -> Tier 1 takes precedence!
  container.SetPaneAudible("tab_C", true);
  EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_C");
  EXPECT_EQ(model.GetAudioArbitrationTabId(), "tab_C");

  // 5. Focused tab_C ceases audio -> reverts to newest background audible tab (tab_B)
  container.SetPaneAudible("tab_C", false);
  EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_B");
  EXPECT_EQ(model.GetAudioArbitrationTabId(), "tab_B");

  // 6. tab_B ceases audio -> reverts to tab_A
  container.SetPaneAudible("tab_B", false);
  EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_A");
  EXPECT_EQ(model.GetAudioArbitrationTabId(), "tab_A");

  // 7. All silent -> reverts to focused tab_C
  container.SetPaneAudible("tab_A", false);
  EXPECT_EQ(container.GetAudioArbitrationTabId(), "tab_C");
  EXPECT_EQ(model.GetAudioArbitrationTabId(), "tab_C");
}

TEST(BraveArcBrowserViewHostTest, PlasterChromeSuppressionAndAccelerators) {
  ArcSidebarModel sidebar_model;
  auto coordinator = std::make_unique<SpaceTabModelCoordinator>(&sidebar_model, nullptr);
  ArcCommandBarController cmd_controller(&sidebar_model, nullptr);

  Profile profile("profile_work");
  auto browser = std::make_unique<Browser>(&profile);
  browser->tab_strip_model()->InsertWebContentsAt(
      0, std::make_unique<content::WebContents>(GURL("https://brave.com/arc"), u"Arc Home"));

  BraveArcBrowserViewHost host(
      std::move(browser), coordinator.get(), &sidebar_model, &cmd_controller);
  host.SetBounds(0, 0, 1440, 900);

  // Legacy horizontal TabStripRegionView & ToolbarView suppressed to 0x0
  EXPECT_TRUE(host.is_vertical_arc_mode_enabled());
  EXPECT_FALSE(host.legacy_tab_strip_region_view()->GetVisible());
  EXPECT_EQ(host.legacy_tab_strip_region_view()->bounds(), gfx::Rect(0, 0, 0, 0));
  EXPECT_FALSE(host.legacy_toolbar_view()->GetVisible());
  EXPECT_EQ(host.legacy_toolbar_view()->bounds(), gfx::Rect(0, 0, 0, 0));
  EXPECT_EQ(host.composite_browser_view()->bounds(), gfx::Rect(0, 0, 1440, 900));

  // Cmd+S toggles sidebar between Anchored and Hidden
  EXPECT_TRUE(host.composite_browser_view()->sidebar_view()->IsAnchored());
  EXPECT_TRUE(host.ExecuteArcAccelerator(ArcAcceleratorCommand::kToggleSidebar));
  EXPECT_TRUE(host.composite_browser_view()->sidebar_view()->IsHidden());

  // Cmd+L opens Omnibox Command Bar pre-filled with active tab URL
  EXPECT_TRUE(host.ExecuteArcAccelerator(ArcAcceleratorCommand::kOpenOmniboxBar));
  ASSERT_NE(host.active_command_bar_widget(), nullptr);
  auto* cmd_view = static_cast<ArcCommandBarView*>(
      host.active_command_bar_widget()->GetContentsView());
  ASSERT_NE(cmd_view, nullptr);
  EXPECT_EQ(cmd_view->textfield()->GetText(), "https://brave.com/arc");
}

TEST(ArcSessionSyncObserverTest, LiveTabStripSyncAndCrashReconciliation) {
  ArcSidebarModel sidebar_model;
  auto space = std::make_unique<ArcSpaceModel>(
      "space_dev", "prof_dev", "Dev Space", "emoji", "⚡", "{}", 0);
  ArcSpaceModel* space_ptr = space.get();
  sidebar_model.AddSpace(std::move(space));

  auto coordinator = std::make_unique<SpaceTabModelCoordinator>(&sidebar_model, nullptr);
  Profile prof("prof_dev");
  Browser browser(&prof);
  coordinator->RegisterBrowserForProfile(&prof, &browser, "prof_dev");
  coordinator->ActivateSpace("space_dev");

  ArcSessionSyncObserver sync(&browser, "space_dev", coordinator.get(), nullptr);

  // Inserting into TabStripModel automatically syncs Today tab + active tab
  auto wc1 = std::make_unique<content::WebContents>(
      GURL("https://chromium.org"), u"Chromium Docs");
  browser.tab_strip_model()->InsertWebContentsAt(0, std::move(wc1));
  EXPECT_EQ(sync.synced_insert_count(), 1u);
  EXPECT_EQ(space_ptr->today_tabs().size(), 1u);
  EXPECT_FALSE(space_ptr->active_tab_id().empty());

  // Closing from TabStripModel automatically cleans up Today tab
  browser.tab_strip_model()->CloseWebContentsAt(0);
  EXPECT_EQ(sync.synced_close_count(), 1u);
  EXPECT_EQ(space_ptr->today_tabs().size(), 0u);

  // SessionService crash restoration reconciliation
  sync.set_suppress_sync(true);
  browser.tab_strip_model()->InsertWebContentsAt(
      0, std::make_unique<content::WebContents>(GURL("https://rust-lang.org"), u"Rust"));
  sync.set_suppress_sync(false);
  EXPECT_EQ(sync.SyncRestoredSession(), 1u);
  EXPECT_EQ(space_ptr->today_tabs().size(), 1u);
}

TEST(ArcLegacyImporterTest, LiveModelHydrationAndAtomicSqliteCommit) {
  base::ScopedTempDir temp_dir;
  ASSERT_TRUE(temp_dir.CreateUniqueTempDir());
  base::FilePath db_path = temp_dir.GetPath().AppendASCII("arc_migrated.db");

  ArcDatabase db;
  ASSERT_TRUE(db.Init(db_path));

  std::string sidebar_json = R"({
    "sidebar": {
      "containers": [
        "c1", {
          "id": "c1",
          "spaces": [
            "sp_eng", {
              "id": "sp_eng",
              "title": "Core Eng",
              "profile": "prof_eng",
              "customInfo": {"icon": "🛠️", "theme": "{\"mode\":\"dark\"}"}
            }
          ],
          "items": [
            "fld_1", {
              "id": "fld_1",
              "title": "Specs",
              "item": {"folder": {"title": "Specs"}},
              "parentItemGuid": "sp_eng"
            },
            "tab_pin_1", {
              "id": "tab_pin_1",
              "title": "RFC 9110",
              "item": {"tab": {"savedURL": "https://httpwg.org/specs/rfc9110.html", "savedTitle": "RFC 9110"}},
              "parentItemGuid": "fld_1"
            }
          ]
        }
      ]
    }
  })";
  std::string routing_json = R"({
    "rules": [
      {"id": "r_httpwg", "match": "*.httpwg.org", "type": "host", "targetSpaceId": "sp_eng"}
    ]
  })";

  ArcLegacyImporter importer;
  ArcImportStats stats = importer.ImportFromRawJson(sidebar_json, "", "", routing_json);
  ASSERT_TRUE(stats.parse_success);
  EXPECT_EQ(stats.spaces_count, 1u);
  EXPECT_EQ(stats.folders_count, 1u);

  // Commit atomically to SQLite
  ASSERT_TRUE(importer.CommitToDatabase(&db));
  EXPECT_EQ(db.GetAllSpaces().size(), 1u);
  EXPECT_EQ(db.GetItemsForSpace("sp_eng").size(), 2u);
  EXPECT_EQ(db.GetChildItems("fld_1").size(), 1u);
  EXPECT_EQ(db.GetAllAirTrafficRules().size(), 1u);

  // Verify live Space model hydration
  auto spaces = importer.TakeImportedSpaces();
  ASSERT_EQ(spaces.size(), 1u);
  EXPECT_GE(spaces[0]->pinned_items().size(), 1u);

  // Verify atomic rollback when duplicate space PK collides on re-commit
  ArcLegacyImporter colliding_importer;
  colliding_importer.ImportFromRawJson(sidebar_json, "", "", routing_json);
  EXPECT_FALSE(colliding_importer.CommitToDatabase(&db));
  // Original DB rows remain completely intact after rollback
  EXPECT_EQ(db.GetAllSpaces().size(), 1u);
  EXPECT_EQ(db.GetItemsForSpace("sp_eng").size(), 2u);
}

TEST(ArcPlasterAndLayoutPassKeyTest, ModernTomlRewriteAndLayoutPassKeyABI) {
  const base::FilePath toml_path(
      "src/brave/rewrite/chrome/browser/ui/views/frame/browser_view_layout.cc.toml");
  const base::FilePath obsolete_yaml_path(
      "src/brave/rewrite/chrome/browser/ui/views/frame/browser_view_layout.cc.yaml");
  ASSERT_TRUE(base::PathExists(toml_path));
  EXPECT_FALSE(base::PathExists(obsolete_yaml_path));

  std::string toml_content;
  ASSERT_TRUE(base::ReadFileToString(toml_path, &toml_content));
  EXPECT_NE(toml_content.find("[[substitution]]"), std::string::npos);
  EXPECT_NE(toml_content.find("BrowserViewLayout::CalculateProposedLayout"),
            std::string::npos);

  ArcSidebarModel sidebar_model;
  auto coordinator =
      std::make_unique<SpaceTabModelCoordinator>(&sidebar_model, nullptr);
  BraveArcBrowserViewHost host(nullptr, coordinator.get(), &sidebar_model);
  host.SetBounds(0, 0, 1440, 900);
  host.DeprecatedLayoutImmediately();
  ASSERT_NE(host.composite_browser_view(), nullptr);
  EXPECT_EQ(host.composite_browser_view()->bounds(),
            gfx::Rect(0, 0, 1440, 900));
}

}  // namespace
}  // namespace brave
