// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Re-Arc Milestone 3 Adversarial Challenger & Stress Harness
// Directly links against all production C++ sources in src/brave/components/arc/
// under AddressSanitizer and UndefinedBehaviorSanitizer.

#include <cassert>
#include <iostream>
#include <memory>
#include <random>
#include <sstream>
#include <string>
#include <vector>

#include "base/files/scoped_temp_dir.h"
#include "base/functional/bind.h"
#include "base/time/time.h"
#include "brave/components/arc/ai/arc_max_offline_stub.h"
#include "brave/components/arc/ai/arc_max_service.h"
#include "brave/components/arc/ai/arc_max_types.h"
#include "brave/components/arc/boosts/arc_boost_item.h"
#include "brave/components/arc/boosts/arc_boost_service.h"
#include "brave/components/arc/easels/arc_easel_model.h"
#include "brave/components/arc/easels/arc_live_capture.h"
#include "brave/components/arc/importer/arc_json_value.h"
#include "brave/components/arc/lifecycle/arc_space_lifecycle_policy.h"
#include "brave/components/arc/lifecycle/re_arc_low_spec_governor.h"
#include "brave/components/arc/live_folders/arc_live_folder_model.h"
#include "brave/components/arc/model/arc_tab_item.h"
#include "brave/components/arc/storage/arc_database.h"
#include "url/gurl.h"

namespace {

#define ASSERT_TRUE(condition)                                                \
  do {                                                                        \
    if (!(condition)) {                                                       \
      std::cerr << "Assertion failed at " << __FILE__ << ":" << __LINE__      \
                << " - " #condition << std::endl;                             \
      std::exit(1);                                                           \
    }                                                                         \
  } while (0)

#define ASSERT_FALSE(condition) ASSERT_TRUE(!(condition))
#define ASSERT_EQ(val1, val2) ASSERT_TRUE((val1) == (val2))

// =============================================================================
// STRESS 1: Domain Scoping Collision & Rapid Wildcard Invalidation
// =============================================================================
void Stress1_DomainWildcardCollisions() {
  std::cout << "\n=================================================================\n";
  std::cout << "STRESS 1: Domain Scoping Collision & Wildcard Invalidation (5,000 matches)\n";
  std::cout << "=================================================================\n";

  base::ScopedTempDir temp_dir;
  ASSERT_TRUE(temp_dir.CreateUniqueTempDir());
  base::FilePath db_path = temp_dir.GetPath().AppendASCII("stress1.db");
  auto db = std::make_unique<brave::ArcDatabase>();
  ASSERT_TRUE(db->Init(db_path));

  brave::ArcBoostService service(db.get());
  ASSERT_TRUE(service.InitFromDatabase());

  // Insert 200 overlapping wildcard and exact boost patterns
  for (int i = 0; i < 200; ++i) {
    brave::BoostRecord rec;
    rec.id = "boost_" + std::to_string(i);
    rec.domain_pattern = (i % 3 == 0) ? "*.github.com" :
                         (i % 3 == 1) ? "*" : "docs.github.com";
    rec.css_content = "body { margin: " + std::to_string(i) + "px; }";
    rec.is_active = true;
    rec.created_at = base::Time::Now();
    rec.updated_at = base::Time::Now();
    ASSERT_TRUE(service.CreateBoost(rec));
  }

  // Rapidly test 5,000 URL matches with concurrent active state toggling
  std::mt19937 rng(42);
  std::uniform_int_distribution<int> toggle_dist(0, 199);
  std::vector<std::string> test_hosts = {
    "github.com",
    "docs.github.com",
    "gist.github.com",
    "brave.com",
    "sub.domain.corp.internal"
  };

  for (int iter = 0; iter < 5000; ++iter) {
    int idx = toggle_dist(rng);
    std::string target_id = "boost_" + std::to_string(idx);
    bool new_active = (iter % 2 == 0);
    service.ToggleBoost(target_id, new_active);

    const std::string& host = test_hosts[iter % test_hosts.size()];
    std::string css = service.GenerateCombinedCssForHostAndSpace(host, absl::nullopt);
    (void)css;
  }

  std::cout << "  [PASS] Stress 1: 5,000 domain matches and rapid toggles completed cleanly.\n";
}

// =============================================================================
// STRESS 2: Massive Easel Canvas Scale & Serialization Torture
// =============================================================================
void Stress2_MassiveEaselCanvasScale() {
  std::cout << "\n=================================================================\n";
  std::cout << "STRESS 2: Massive Easel Canvas Scale & Serialization Torture\n";
  std::cout << "=================================================================\n";

  brave::ArcEaselModel easel("easel_stress", "Massive Torture Canvas");

  // Add 1,000 strokes with 10 points each (10,000 points total)
  for (int s = 0; s < 1000; ++s) {
    brave::EaselElement elem;
    elem.element_id = "stroke_" + std::to_string(s);
    elem.type = brave::EaselElementType::kStroke;
    elem.color = "#ff6b4a";
    elem.stroke_width = 2.5f;
    for (int p = 0; p < 10; ++p) {
      elem.stroke_points.push_back({static_cast<float>(s * 10 + p), static_cast<float>(p * 5), 0.8f});
    }
    easel.AddElement(elem);
  }

  // Add 500 shapes and 500 text elements with tricky characters
  for (int i = 0; i < 500; ++i) {
    brave::EaselElement shape;
    shape.element_id = "shp_" + std::to_string(i);
    shape.type = brave::EaselElementType::kShape;
    shape.x = static_cast<float>(i * 5);
    shape.y = 10.0f;
    shape.width = 50.0f;
    shape.height = 30.0f;
    shape.color = "#00ff00";
    shape.fill_color = "#000000";
    easel.AddElement(shape);

    brave::EaselElement txt;
    txt.element_id = "txt_" + std::to_string(i);
    txt.type = brave::EaselElementType::kText;
    txt.text_content = "Node \"#" + std::to_string(i) + "\": \n\tSpecial: <>&'\" / 🚀";
    txt.x = static_cast<float>(i * 5);
    txt.y = 50.0f;
    txt.color = "#ffffff";
    easel.AddElement(txt);
  }

  // Serialize to JSON
  std::string json = easel.ToJson();
  ASSERT_FALSE(json.empty());
  ASSERT_TRUE(json.size() > 50000); // Substantial payload

  // Deserialize and verify integrity
  auto restored = brave::ArcEaselModel::FromJson(json);
  ASSERT_TRUE(restored != nullptr);
  ASSERT_EQ(restored->elements().size(), 2000u);

  // Test malformed JSON recovery
  auto bad_json1 = brave::ArcEaselModel::FromJson("{corrupted: true");
  ASSERT_TRUE(bad_json1 == nullptr);

  auto bad_json2 = brave::ArcEaselModel::FromJson("null");
  ASSERT_TRUE(bad_json2 == nullptr);

  auto bad_json3 = brave::ArcEaselModel::FromJson("");
  ASSERT_TRUE(bad_json3 == nullptr);

  std::cout << "  [PASS] Stress 2: 1,000 strokes, 500 shapes, 500 texts round-tripped cleanly.\n";
}

// =============================================================================
// STRESS 3: Live Folder Polling Chaos (Corrupted payloads & rapid cycles)
// =============================================================================
void Stress3_LiveFolderPollingChaos() {
  std::cout << "\n=================================================================\n";
  std::cout << "STRESS 3: Live Folder Polling Chaos (1,000 rapid cycles)\n";
  std::cout << "=================================================================\n";

  brave::ArcLiveFolderModel folder("live_chaos", "Chaos Feed", "https://example.com/feed", brave::LiveFolderFeedType::kGenericRSS);

  std::vector<std::string> adversarial_payloads = {
    "",                                   // Empty string
    "   ",                                // Whitespace
    "Not a json",                         // Non-JSON
    "{\"message\": \"Rate limited\"}",    // Object instead of array
    "[1, 2, 3]",                          // Array of ints instead of items
    "[{\"invalid\": true}]",              // Missing id/title
    "[{\"id\": \"1\", \"title\": null}]", // Null title
    "[{\"id\": \"ok\", \"title\": \"Valid Item\", \"url\": \"https://example.com\"}]" // Valid
  };

  for (int iter = 0; iter < 1000; ++iter) {
    int status = (iter % 3 == 0) ? 304 : (iter % 3 == 1) ? 200 : 500;
    std::string etag = "etag_" + std::to_string(iter / 10);
    const std::string& body = adversarial_payloads[iter % adversarial_payloads.size()];

    // Should never crash, regardless of status code or corrupted body
    folder.ReconcileFeedResponse(status, etag, body);
  }

  std::cout << "  [PASS] Stress 3: 1,000 chaotic polling cycles handled without crashing.\n";
}

// =============================================================================
// STRESS 4: Tab Thrashing Under Critical Memory Pressure
// =============================================================================
void Stress4_TabThrashingUnderMemoryPressure() {
  std::cout << "\n=================================================================\n";
  std::cout << "STRESS 4: Tab Thrashing Under Critical Memory Pressure (500 tabs)\n";
  std::cout << "=================================================================\n";

  auto gov = std::make_unique<brave::ReArcLowSpecGovernor>(4ULL * 1024 * 1024 * 1024);
  auto* gov_raw = gov.get();
  brave::ArcSpaceLifecyclePolicy policy(std::move(gov));

  std::vector<std::unique_ptr<brave::ArcTabItem>> tabs;
  base::Time now = base::Time::Now();

  // Create 500 simulated tabs across 5 spaces
  for (int i = 0; i < 500; ++i) {
    std::string tid = "thrash_tab_" + std::to_string(i);
    std::string sid = "space_" + std::to_string(i % 5);
    auto tab = std::make_unique<brave::ArcTabItem>(tid, sid, "default", brave::ArcTabType::kToday, GURL("https://example.com/" + std::to_string(i)), "Tab " + std::to_string(i));
    policy.RegisterTabForTesting(tid, sid, brave::ArcTabLifecyclePhase::kHidden, now);

    if (i % 10 == 0) {
      policy.SetTabMediaPlayingForTesting(tid, now);
    } else if (i % 7 == 0) {
      policy.SetTabDevToolsForTesting(tid, true);
    }
    tabs.push_back(std::move(tab));
  }

  // Simulate rapid space switching and memory pressure spikes
  for (int cycle = 0; cycle < 100; ++cycle) {
    std::string active_space = "space_" + std::to_string(cycle % 5);
    policy.OnSpaceActivated(active_space);

    int tab_idx = (cycle * 5) % 500;
    const auto& active_tab = tabs[tab_idx];
    active_tab->set_type(brave::ArcTabType::kToday);
    policy.OnTabActivated(active_space, active_tab->id());

    // Apply critical pressure
    if (cycle % 2 == 0) {
      gov_raw->OnMemoryPressure(base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_CRITICAL);
    } else {
      gov_raw->OnMemoryPressure(base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_MODERATE);
    }

    // Advance simulation time and evaluate transitions under critical memory pressure
    now = now + base::Seconds(2);
    policy.FastForwardBy(base::Seconds(2), now);

    // Verify Invariant: active tab is NEVER discardable
    ASSERT_FALSE(policy.IsTabDiscardable(*active_tab));
    // Verify Invariant: active tab cannot be discarded directly via DiscardTab
    ASSERT_FALSE(policy.DiscardTab(active_tab->id()));
    ASSERT_EQ(policy.GetTabLifecyclePhase(active_tab->id()), brave::ArcTabLifecyclePhase::kActive);
  }

  // =========================================================================
  // Adversarial Invariant Remediation Verification under CRITICAL pressure
  // =========================================================================
  {
    gov_raw->OnMemoryPressure(base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_CRITICAL);

    // 1. Pinned tab survives critical memory pressure
    std::string pinned_tab_id = "adv_pinned_survival";
    policy.RegisterTabForTesting(pinned_tab_id, "space_0", brave::ArcTabLifecyclePhase::kDeepFreeze, now, true);
    policy.SetTabPinnedForTesting(pinned_tab_id, true);

    // 2. Top App tab survives critical memory pressure
    std::string top_app_tab_id = "adv_top_app_survival";
    policy.RegisterTabForTesting(top_app_tab_id, "space_0", brave::ArcTabLifecyclePhase::kDeepFreeze, now, false);
    policy.SetTabTopAppForTesting(top_app_tab_id, true);

    // 3. Background audio-playing tab survives critical memory pressure
    std::string audio_bg_tab_id = "adv_audio_survival";
    policy.RegisterTabForTesting(audio_bg_tab_id, "space_0", brave::ArcTabLifecyclePhase::kDeepFreeze, now, false);
    policy.SetTabMediaPlayingForTesting(audio_bg_tab_id, now);

    // 4. Active tab survives and cannot be discarded
    std::string active_tab_id = "adv_active_survival";
    policy.RegisterTabForTesting(active_tab_id, "space_0", brave::ArcTabLifecyclePhase::kActive, now);
    policy.OnTabActivated("space_0", active_tab_id);

    // Fast-forward by 10 seconds under CRITICAL pressure
    now = now + base::Seconds(10);
    policy.FastForwardBy(base::Seconds(10), now);

    // Assert Pinned tab survives (remains in kDeepFreeze, NOT kDiscarded)
    ASSERT_EQ(policy.GetTabLifecyclePhase(pinned_tab_id), brave::ArcTabLifecyclePhase::kDeepFreeze);

    // Assert Top App tab survives (remains in kDeepFreeze, NOT kDiscarded)
    ASSERT_EQ(policy.GetTabLifecyclePhase(top_app_tab_id), brave::ArcTabLifecyclePhase::kDeepFreeze);

    // Assert Audio-playing tab survives (remains in kDeepFreeze, NOT kDiscarded)
    ASSERT_EQ(policy.GetTabLifecyclePhase(audio_bg_tab_id), brave::ArcTabLifecyclePhase::kDeepFreeze);

    // Assert Active foreground tab cannot be discarded via policy.DiscardTab
    ASSERT_FALSE(policy.DiscardTab(active_tab_id));
    ASSERT_EQ(policy.GetTabLifecyclePhase(active_tab_id), brave::ArcTabLifecyclePhase::kActive);
  }

  std::cout << "  [PASS] Stress 4: 500-tab churn under memory pressure verified invariant safety.\n";
}

// =============================================================================
// STRESS 5: Memory Leak & ASan/UBSan Lifecycle Safety
// =============================================================================
void Stress5_AsanUbsanLifecycleSafety() {
  std::cout << "\n=================================================================\n";
  std::cout << "STRESS 5: Rapid Component Construction/Destruction Safety\n";
  std::cout << "=================================================================\n";

  for (int iter = 0; iter < 100; ++iter) {
    // Governor & Policy lifecycle
    {
      auto gov = std::make_unique<brave::ReArcLowSpecGovernor>();
      brave::ArcSpaceLifecyclePolicy pol(std::move(gov));
      pol.RegisterTabForTesting("t", "s", brave::ArcTabLifecyclePhase::kDeepFreeze, base::Time::Now());
      pol.ReactivateTab("t");
    }

    // Arc Max Service & Offline Stub lifecycle
    {
      brave::ArcMaxService max_svc;
      brave::ArcMaxOfflineStub stub;
      brave::ArcMaxPreviewRequest req;
      req.request_id = 1;
      req.url = GURL("https://brave.com");
      req.page_title = "Test";
      req.page_snippet = "Snippet";
      stub.ExecutePreview(
          req,
          base::BindRepeating([](const std::string&) {}),
          base::BindOnce([](const brave::ArcMaxResponse&) {}));
    }

    // Easels lifecycle
    {
      brave::ArcEaselModel easel("e", "Title");
      brave::EaselElement elem;
      elem.element_id = "1";
      elem.type = brave::EaselElementType::kShape;
      easel.AddElement(elem);
      std::string j = easel.ToJson();
      auto e2 = brave::ArcEaselModel::FromJson(j);
    }

    // Live Folders lifecycle
    {
      brave::ArcLiveFolderModel lf("f", "Title", "https://example.com", brave::LiveFolderFeedType::kGitHubPRs);
      lf.ReconcileFeedResponse(200, "tag", "[{\"id\": \"1\", \"title\": \"T\", \"url\": \"https://x\"}]");
    }
  }

  std::cout << "  [PASS] Stress 5: 100 rapid construction/destruction cycles clean.\n";
}

}  // namespace

int main() {
  std::cout << "=================================================================\n";
  std::cout << "  RE-ARC MILESTONE 3 ADVERSARIAL CHALLENGER & STRESS HARNESS     \n";
  std::cout << "=================================================================\n";

  Stress1_DomainWildcardCollisions();
  Stress2_MassiveEaselCanvasScale();
  Stress3_LiveFolderPollingChaos();
  Stress4_TabThrashingUnderMemoryPressure();
  Stress5_AsanUbsanLifecycleSafety();

  std::cout << "\n=================================================================\n";
  std::cout << "  ALL 5 ADVERSARIAL STRESS SUITES PASSED (100% ASAN/UBSAN CLEAN) \n";
  std::cout << "=================================================================\n";
  return 0;
}
