// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include <memory>
#include <string>
#include <vector>

#include "base/files/scoped_temp_dir.h"
#include "base/functional/bind.h"
#include "base/task/sequenced_task_runner.h"
#include "base/time/time.h"
#include "brave/components/arc/ai/arc_max_http_transport.h"
#include "brave/components/arc/ai/arc_max_offline_stub.h"
#include "brave/components/arc/ai/arc_max_service.h"
#include "brave/components/arc/ai/arc_max_types.h"
#include "brave/components/arc/boosts/arc_boost_item.h"
#include "brave/components/arc/boosts/arc_boost_service.h"
#include "brave/components/arc/easels/arc_easel_model.h"
#include "brave/components/arc/easels/arc_live_capture.h"
#include "brave/components/arc/easels/arc_note_model.h"
#include "brave/components/arc/importer/arc_json_value.h"
#include "brave/components/arc/lifecycle/arc_space_lifecycle_policy.h"
#include "brave/components/arc/lifecycle/re_arc_low_spec_governor.h"
#include "brave/components/arc/live_folders/arc_live_folder_model.h"
#include "brave/components/arc/model/arc_tab_item.h"
#include "brave/components/arc/storage/arc_database.h"
#include "brave/components/arc/storage/arc_storage_service.h"
#include "testing/gtest/include/gtest/gtest.h"
#include "url/gurl.h"

namespace brave {
namespace {

// =============================================================================
// 1. LOW-SPEC GOVERNOR TESTS
// =============================================================================

TEST(ReArcLowSpecGovernorTest, ProfileDetectionAndThresholds) {
  // Test Low-Spec profile (<= 8 GiB)
  ReArcLowSpecGovernor low_gov(4ULL * 1024ULL * 1024ULL * 1024ULL); // 4 GiB
  EXPECT_TRUE(low_gov.is_low_spec());
  EXPECT_EQ(low_gov.profile_type(), ReArcLowSpecGovernor::ProfileType::kLowSpec);
  EXPECT_EQ(low_gov.GetFreezeDelay().InSeconds(), 10);
  EXPECT_EQ(low_gov.GetTodayDiscardDelay().InSeconds(), 120);
  EXPECT_EQ(low_gov.GetPinnedDiscardDelay().InSeconds(), 600);

  // Test Standard profile (> 8 GiB)
  ReArcLowSpecGovernor std_gov(16ULL * 1024ULL * 1024ULL * 1024ULL); // 16 GiB
  EXPECT_FALSE(std_gov.is_low_spec());
  EXPECT_EQ(std_gov.profile_type(), ReArcLowSpecGovernor::ProfileType::kStandard);
  EXPECT_EQ(std_gov.GetFreezeDelay().InSeconds(), 30);
  EXPECT_EQ(std_gov.GetTodayDiscardDelay().InSeconds(), 600);
  EXPECT_EQ(std_gov.GetPinnedDiscardDelay().InSeconds(), 1800);

  // Test runtime adjustment
  std_gov.SetPhysicalMemoryForTesting(6ULL * 1024ULL * 1024ULL * 1024ULL);
  EXPECT_TRUE(std_gov.is_low_spec());
}

TEST(ReArcLowSpecGovernorTest, MemoryPressureAdaptation) {
  ReArcLowSpecGovernor governor(16ULL * 1024ULL * 1024ULL * 1024ULL);

  // Default no pressure
  EXPECT_EQ(governor.current_pressure_level(), base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_NONE);
  EXPECT_FALSE(governor.ShouldBypassSnapshotCapture());

  // Moderate pressure compresses timings
  governor.OnMemoryPressure(base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_MODERATE);
  EXPECT_EQ(governor.current_pressure_level(), base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_MODERATE);
  EXPECT_LT(governor.GetFreezeDelay().InSeconds(), 300);

  // Critical pressure triggers snapshot bypass
  governor.OnMemoryPressure(base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_CRITICAL);
  EXPECT_EQ(governor.current_pressure_level(), base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_CRITICAL);
  EXPECT_TRUE(governor.ShouldBypassSnapshotCapture());

  // Return to none
  governor.OnMemoryPressure(base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_NONE);
  EXPECT_EQ(governor.current_pressure_level(), base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_NONE);
  EXPECT_FALSE(governor.ShouldBypassSnapshotCapture());
}

// =============================================================================
// 2. ARC SPACE LIFECYCLE POLICY TESTS
// =============================================================================

class MockLifecyclePolicyObserver : public ArcSpaceLifecycleObserver {
 public:
  void OnTabLifecyclePhaseChanged(const std::string& tab_id,
                                 ArcTabLifecyclePhase old_phase,
                                 ArcTabLifecyclePhase new_phase) override {
    transitions_.push_back({tab_id, old_phase, new_phase});
  }

  void OnTabDiscarded(const std::string& tab_id) override {
    discarded_tabs_.push_back(tab_id);
  }

  void OnTabReactivated(const std::string& tab_id) override {
    reactivated_tabs_.push_back(tab_id);
  }

  struct Transition {
    std::string tab_id;
    ArcTabLifecyclePhase old_phase;
    ArcTabLifecyclePhase new_phase;
  };

  std::vector<Transition> transitions_;
  std::vector<std::string> discarded_tabs_;
  std::vector<std::string> reactivated_tabs_;
};

TEST(ArcSpaceLifecyclePolicyTest, StateTransitionsAndLifecycleStages) {
  auto governor = std::make_unique<ReArcLowSpecGovernor>(4ULL * 1024 * 1024 * 1024);
  ArcSpaceLifecyclePolicy policy(std::move(governor));
  MockLifecyclePolicyObserver observer;
  policy.AddObserver(&observer);

  std::string tab_id = "test_tab_1";
  std::string space_id = "space_work";

  base::Time now = base::Time::Now();
  policy.RegisterTabForTesting(tab_id, space_id, ArcTabLifecyclePhase::kActive, now);
  EXPECT_EQ(policy.GetTabLifecyclePhase(tab_id), ArcTabLifecyclePhase::kActive);

  // Transition to Hidden
  policy.TransitionTabToPhase(tab_id, ArcTabLifecyclePhase::kHidden);
  EXPECT_EQ(policy.GetTabLifecyclePhase(tab_id), ArcTabLifecyclePhase::kHidden);
  ASSERT_EQ(observer.transitions_.size(), 1u);
  EXPECT_EQ(observer.transitions_[0].old_phase, ArcTabLifecyclePhase::kActive);
  EXPECT_EQ(observer.transitions_[0].new_phase, ArcTabLifecyclePhase::kHidden);

  // Transition to Light Sleep
  policy.TransitionTabToPhase(tab_id, ArcTabLifecyclePhase::kLightSleep);
  EXPECT_EQ(policy.GetTabLifecyclePhase(tab_id), ArcTabLifecyclePhase::kLightSleep);

  // Transition to Deep Freeze
  policy.TransitionTabToPhase(tab_id, ArcTabLifecyclePhase::kDeepFreeze);
  EXPECT_EQ(policy.GetTabLifecyclePhase(tab_id), ArcTabLifecyclePhase::kDeepFreeze);

  // Transition to Discarded
  EXPECT_TRUE(policy.DiscardTab(tab_id));
  EXPECT_EQ(policy.GetTabLifecyclePhase(tab_id), ArcTabLifecyclePhase::kDiscarded);
  ASSERT_EQ(observer.discarded_tabs_.size(), 1u);
  EXPECT_EQ(observer.discarded_tabs_[0], tab_id);

  // Reactivate Tab
  EXPECT_TRUE(policy.ReactivateTab(tab_id));
  EXPECT_EQ(policy.GetTabLifecyclePhase(tab_id), ArcTabLifecyclePhase::kActive);
  ASSERT_EQ(observer.reactivated_tabs_.size(), 1u);
  EXPECT_EQ(observer.reactivated_tabs_[0], tab_id);

  policy.RemoveObserver(&observer);
}

TEST(ArcSpaceLifecyclePolicyTest, HardProtectionInvariants) {
  auto governor = std::make_unique<ReArcLowSpecGovernor>(4ULL * 1024 * 1024 * 1024);
  ArcSpaceLifecyclePolicy policy(std::move(governor));

  // Invariant 1: Active tab in active space CANNOT be discarded
  ArcTabItem active_tab("tab_active", "space_work", "default", ArcTabType::kToday, GURL("https://example.com"), "Active Tab");
  policy.RegisterTabForTesting("tab_active", "space_work", ArcTabLifecyclePhase::kActive, base::Time::Now());
  EXPECT_FALSE(policy.IsTabDiscardable(active_tab));
  EXPECT_EQ(policy.GetDiscardExemptionReason(active_tab), DiscardExemptionReason::kActiveTab);

  // Invariant 2: Audio playing tab CANNOT be discarded
  ArcTabItem audio_tab("tab_audio", "space_work", "default", ArcTabType::kToday, GURL("https://youtube.com"), "Music");
  audio_tab.set_mute_status(ArcMuteStatus::kPlaying);
  policy.RegisterTabForTesting("tab_audio", "space_work", ArcTabLifecyclePhase::kHidden, base::Time::Now());
  EXPECT_FALSE(policy.IsTabDiscardable(audio_tab));
  EXPECT_EQ(policy.GetDiscardExemptionReason(audio_tab), DiscardExemptionReason::kActiveAudioOrMedia);

  // Invariant 3: Pinned tab has strictly lower DiscardScore than unpinned tab
  ArcTabItem unpinned_tab("tab_unpinned", "space_work", "default", ArcTabType::kToday, GURL("https://example.com"), "Unpinned");
  ArcTabItem pinned_tab("tab_pinned", "space_work", "default", ArcTabType::kPinned, GURL("https://example.com"), "Pinned");

  double score_unpinned = policy.CalculateDiscardScore(unpinned_tab);
  double score_pinned = policy.CalculateDiscardScore(pinned_tab);
  EXPECT_LT(score_pinned, score_unpinned);
  EXPECT_NEAR(score_unpinned - score_pinned, 1.34, 1e-4); // w_tab_type(0.40*(1.0-0.15)) + w_pinned(1.00) = 1.34

  // Invariant 4: Unsaved form input tab CANNOT be discarded
  ArcTabItem draft_tab("tab_draft", "space_work", "default", ArcTabType::kToday, GURL("https://github.com"), "Draft");
  draft_tab.set_has_unsaved_draft(true);
  policy.RegisterTabForTesting("tab_draft", "space_work", ArcTabLifecyclePhase::kHidden, base::Time::Now());
  EXPECT_FALSE(policy.IsTabDiscardable(draft_tab));
  EXPECT_EQ(policy.GetDiscardExemptionReason(draft_tab), DiscardExemptionReason::kUnsavedFormOrDraft);

  // Invariant 5: DevTools attached tab is protected
  ArcTabItem dev_tab("tab_dev", "space_work", "default", ArcTabType::kToday, GURL("https://devtools.org"), "Debugger");
  policy.RegisterTabForTesting("tab_dev", "space_work", ArcTabLifecyclePhase::kHidden, base::Time::Now());
  policy.SetTabDevToolsForTesting("tab_dev", true);
  EXPECT_FALSE(policy.IsTabDiscardable(dev_tab));
  EXPECT_EQ(policy.GetDiscardExemptionReason(dev_tab), DiscardExemptionReason::kDevToolsAttached);
}

// =============================================================================
// 3. ARC MAX AI SERVICE & OFFLINE STUB TESTS
// =============================================================================

TEST(ArcMaxOfflineStubTest, GenerateFiveSecondPreviewDeterministic) {
  ArcMaxOfflineStub stub;
  ArcMaxPreviewRequest req;
  req.request_id = 101;
  req.url = GURL("https://brave.com/re-arc");
  req.page_title = "Brave Re-Arc Architecture & Tab Lifecycle Overview";
  req.page_snippet = "Re-Arc provides advanced sidebar spaces, 4-phase PerformanceManager tab lifecycles, and Boosts 2.0.";

  bool stream_called = false;
  bool complete_called = false;

  stub.ExecutePreview(
      req,
      base::BindRepeating([&](const std::string& token) {
        stream_called = true;
        EXPECT_FALSE(token.empty());
      }),
      base::BindOnce([&](const ArcMaxResponse& resp) {
        complete_called = true;
        EXPECT_EQ(resp.request_id, 101u);
        EXPECT_EQ(resp.status, ArcMaxRequestStatus::kCompleted);
        EXPECT_EQ(resp.error_code, ArcMaxErrorCode::kNone);
        EXPECT_EQ(resp.bullet_points.size(), 3u);
        EXPECT_FALSE(resp.text_content.empty());
      }));

  EXPECT_TRUE(stream_called);
  EXPECT_TRUE(complete_called);
}

TEST(ArcMaxOfflineStubTest, SanitizeTabTitleAlgorithmic) {
  std::string messy_title = "(3) Pull Request #42: Tab Lifecycle · brave/re-arc?utm_source=slack&utm_medium=chat";
  std::string clean = ArcMaxOfflineStub::SanitizeTitleAlgorithmic(messy_title, GURL("https://github.com/brave/re-arc"));

  // Notification count removed, query params removed
  EXPECT_EQ(clean.find("(3)"), std::string::npos);
  EXPECT_EQ(clean.find("utm_source"), std::string::npos);
  EXPECT_FALSE(clean.empty());
}

TEST(ArcMaxOfflineStubTest, AskOnPageContextAware) {
  ArcMaxOfflineStub stub;
  ArcMaxAskRequest req;
  req.request_id = 202;
  req.url = GURL("https://brave.com");
  req.user_query = "What is the memory consumption when idle?";
  req.page_text_content = "Arc Max Service enforces 0-MB Idle RAM when inactive, allocating request-scoped buffers only during streaming.";

  bool complete_called = false;
  stub.ExecuteAskOnPage(
      req,
      base::BindRepeating([](const std::string&) {}),
      base::BindOnce([&](const ArcMaxResponse& resp) {
        complete_called = true;
        EXPECT_EQ(resp.status, ArcMaxRequestStatus::kCompleted);
        EXPECT_EQ(resp.error_code, ArcMaxErrorCode::kNone);
        EXPECT_NE(resp.text_content.find("0-MB Idle RAM"), std::string::npos);
      }));

  EXPECT_TRUE(complete_called);
}

TEST(ArcMaxServiceTest, ZeroMbIdleRamContractAndCancellation) {
  ArcMaxService service;
  EXPECT_TRUE(service.IsIdle());
  EXPECT_EQ(service.GetActiveRequestCount(), 0u);

  ArcMaxAskRequest req;
  req.user_query = "Describe the lifecycle engine.";
  req.page_text_content = "The lifecycle engine regulates tabs across spaces.";

  ArcMaxRequestId req_id = service.RequestAskOnPage(
      req,
      base::BindRepeating([](const std::string&) {}),
      base::BindOnce([](const ArcMaxResponse&) {}));

  // Since offline stub streams synchronously in test, request finishes immediately
  EXPECT_TRUE(service.IsIdle());
  EXPECT_EQ(service.GetActiveRequestCount(), 0u);
  (void)req_id;
}

TEST(ArcMaxServiceTest, SseStreamDecoding) {
  std::string chunk1 = "data: {\"choices\": [{\"delta\": {\"content\": \"Hello world!\"}}]}\n\n";
  std::vector<std::string> tokens;
  bool is_done = false;

  ArcMaxService::ParseSSEChunk(chunk1, ArcMaxProviderType::kOpenAI, &tokens, &is_done);
  ASSERT_EQ(tokens.size(), 1u);
  EXPECT_EQ(tokens[0], "Hello world!");
  EXPECT_FALSE(is_done);

  std::string chunk_done = "data: [DONE]\n\n";
  tokens.clear();
  ArcMaxService::ParseSSEChunk(chunk_done, ArcMaxProviderType::kOpenAI, &tokens, &is_done);
  EXPECT_TRUE(is_done);
}

// =============================================================================
// 4. BOOSTS 2.0 & SQLITE V2 MIGRATION TESTS
// =============================================================================

TEST(ArcBoostItemTest, WildcardDomainMatching) {
  BoostRecord record;
  record.id = "boost_1";
  record.domain_pattern = "*.github.com";
  record.space_id = "space_work";
  record.css_content = "body { background: #0d1117; }";
  record.is_active = true;

  ArcBoostItem boost(record);

  // Apex matches
  EXPECT_TRUE(boost.MatchesHost("github.com"));
  // Subdomain matches
  EXPECT_TRUE(boost.MatchesHost("gist.github.com"));
  EXPECT_TRUE(boost.MatchesHost("api.github.com"));
  // Non-domain does NOT match
  EXPECT_FALSE(boost.MatchesHost("gitlab.com"));
  EXPECT_FALSE(boost.MatchesHost("google.com"));

  // Global wildcard
  BoostRecord global_rec;
  global_rec.id = "boost_2";
  global_rec.domain_pattern = "*";
  global_rec.is_active = true;
  ArcBoostItem global_boost(global_rec);
  EXPECT_TRUE(global_boost.MatchesHost("anything.org"));
  EXPECT_TRUE(global_boost.MatchesHost("sub.domain.co.uk"));

  // Exact domain
  BoostRecord exact_rec;
  exact_rec.id = "boost_3";
  exact_rec.domain_pattern = "news.ycombinator.com";
  exact_rec.is_active = true;
  ArcBoostItem exact_boost(exact_rec);
  EXPECT_TRUE(exact_boost.MatchesHost("news.ycombinator.com"));
  EXPECT_FALSE(exact_boost.MatchesHost("ycombinator.com"));
}

TEST(ArcBoostServiceTest, DatabaseCrudAndActiveToggle) {
  base::ScopedTempDir temp_dir;
  ASSERT_TRUE(temp_dir.CreateUniqueTempDir());
  base::FilePath db_path = temp_dir.GetPath().AppendASCII("test_boosts.db");

  auto db = std::make_unique<ArcDatabase>();
  ASSERT_TRUE(db->Init(db_path));

  ArcBoostService boost_service(db.get());
  ASSERT_TRUE(boost_service.InitFromDatabase());

  // Insert profile and space records to satisfy foreign key constraints
  ProfileRecord prof_rec;
  prof_rec.profile_id = "default";
  prof_rec.directory_name = "Default";
  prof_rec.display_name = "Default Profile";
  prof_rec.created_at = base::Time::Now();
  ASSERT_TRUE(db->InsertProfile(prof_rec));

  SpaceRecord space_rec;
  space_rec.space_id = "space_dev";
  space_rec.profile_id = "default";
  space_rec.title = "Development";
  space_rec.icon_type = "emoji";
  space_rec.icon_value = "💻";
  space_rec.theme_json = "{}";
  space_rec.sort_order = 0;
  space_rec.created_at = base::Time::Now();
  ASSERT_TRUE(db->InsertSpace(space_rec));

  // Insert a boost
  BoostRecord record;
  record.id = "boost_dev";
  record.domain_pattern = "*.github.com";
  record.space_id = "space_dev";
  record.css_content = "pre { font-size: 13px; }";
  record.js_content = "console.log('dev');";
  record.is_active = true;
  record.created_at = base::Time::Now();
  record.updated_at = base::Time::Now();

  EXPECT_TRUE(boost_service.CreateBoost(record));

  // Retrieve and verify
  const ArcBoostItem* fetched = boost_service.GetBoost("boost_dev");
  ASSERT_NE(fetched, nullptr);
  EXPECT_EQ(fetched->domain_pattern(), "*.github.com");
  EXPECT_TRUE(fetched->is_active());

  // Toggle active state
  EXPECT_TRUE(boost_service.ToggleBoost("boost_dev", false));
  const ArcBoostItem* toggled = boost_service.GetBoost("boost_dev");
  ASSERT_NE(toggled, nullptr);
  EXPECT_FALSE(toggled->is_active());

  // Verify Combined CSS generation
  EXPECT_TRUE(boost_service.GenerateCombinedCssForHostAndSpace("github.com", "space_dev").empty());

  EXPECT_TRUE(boost_service.ToggleBoost("boost_dev", true));
  EXPECT_FALSE(boost_service.GenerateCombinedCssForHostAndSpace("github.com", "space_dev").empty());

  // Delete
  EXPECT_TRUE(boost_service.DeleteBoost("boost_dev"));
  EXPECT_EQ(boost_service.GetBoost("boost_dev"), nullptr);
}

// =============================================================================
// 5. EASELS CANVAS2D & SMART LIVE CAPTURES TESTS
// =============================================================================

TEST(ArcEaselModelTest, ElementsAndJsonRoundTrip) {
  ArcEaselModel easel("easel_1", "Sprint Planning Whiteboard");
  EXPECT_EQ(easel.easel_id(), "easel_1");
  EXPECT_EQ(easel.title(), "Sprint Planning Whiteboard");

  // Add stroke
  EaselElement stroke;
  stroke.element_id = "stroke_1";
  stroke.type = EaselElementType::kStroke;
  stroke.stroke_points = {{10.0f, 20.0f, 1.0f}, {15.0f, 25.0f, 1.0f}, {20.0f, 30.0f, 1.0f}};
  stroke.color = "#ff6b4a";
  stroke.stroke_width = 3.0f;
  easel.AddElement(stroke);
  EXPECT_EQ(easel.elements().size(), 1u);

  // Add text element
  EaselElement text;
  text.element_id = "text_1";
  text.type = EaselElementType::kText;
  text.text_content = "Launch Milestone 3!";
  text.x = 100.0f;
  text.y = 150.0f;
  text.color = "#ffffff";
  easel.AddElement(text);
  EXPECT_EQ(easel.elements().size(), 2u);

  // Add shape
  EaselElement shape;
  shape.element_id = "shape_1";
  shape.type = EaselElementType::kShape;
  shape.x = 200.0f;
  shape.y = 200.0f;
  shape.width = 120.0f;
  shape.height = 80.0f;
  shape.color = "#3b82f6";
  shape.fill_color = "#1e293b";
  easel.AddElement(shape);
  EXPECT_EQ(easel.elements().size(), 3u);

  // Serialize to JSON
  std::string json = easel.ToJson();
  EXPECT_FALSE(json.empty());
  EXPECT_NE(json.find("Sprint Planning Whiteboard"), std::string::npos);
  EXPECT_NE(json.find("Launch Milestone 3!"), std::string::npos);

  // Deserialize and verify
  auto restored = ArcEaselModel::FromJson(json);
  ASSERT_NE(restored, nullptr);
  EXPECT_EQ(restored->easel_id(), "easel_1");
  EXPECT_EQ(restored->title(), "Sprint Planning Whiteboard");
  EXPECT_EQ(restored->elements().size(), 3u);
}

TEST(ArcLiveCaptureTest, ZeroBackgroundDrainRefresh) {
  LiveCaptureRecord rec;
  rec.capture_id = "cap_1";
  rec.easel_id = "easel_1";
  rec.source_url = "https://dashboard.internal/metrics";
  rec.css_selector = "#dashboard-panel";
  rec.title = "Metrics";
  rec.refresh_policy = LiveCaptureRefreshPolicy::kManualOnly;

  ArcLiveCapture capture(rec);
  EXPECT_EQ(capture.capture_id(), "cap_1");
  EXPECT_EQ(capture.css_selector(), "#dashboard-panel");
  EXPECT_TRUE(capture.IsIdle());

  // Simulate on-demand capture refresh
  base::Time now = base::Time::Now();
  capture.RefreshSnapshot(now);
  EXPECT_EQ(capture.last_captured_at(), now);
  EXPECT_TRUE(capture.IsIdle());
}

// =============================================================================
// 6. LIVE FOLDERS & ETAG 304 CONDITIONAL POLLING TESTS
// =============================================================================

TEST(ArcLiveFolderModelTest, ETagConditionalPollingAndItemReconciliation) {
  ArcLiveFolderModel folder("folder_pr", "GitHub PRs", "https://api.github.com/repos/brave/re-arc/pulls", LiveFolderFeedType::kGitHubPRs);
  EXPECT_EQ(folder.folder_id(), "folder_pr");
  EXPECT_EQ(folder.title(), "GitHub PRs");
  EXPECT_EQ(folder.etag(), "");

  // First poll: 200 OK with ETag "etag_1" and 2 items
  std::string response_body = R"([
    {"id": "pr_1", "title": "PR #101: Tab Lifecycle", "url": "https://github.com/brave/re-arc/pull/101", "badge": "open"},
    {"id": "pr_2", "title": "PR #102: Boosts 2.0", "url": "https://github.com/brave/re-arc/pull/102", "badge": "approved"}
  ])";

  EXPECT_TRUE(folder.ReconcileFeedResponse(200, "etag_1", response_body));
  EXPECT_EQ(folder.etag(), "etag_1");
  EXPECT_EQ(folder.items().size(), 2u);
  EXPECT_EQ(folder.items()[0].title, "PR #101: Tab Lifecycle");

  // Second poll: 304 Not Modified -> Zero state mutation, zero items modified
  EXPECT_FALSE(folder.ReconcileFeedResponse(304, "etag_1", ""));
  EXPECT_EQ(folder.etag(), "etag_1");
  EXPECT_EQ(folder.items().size(), 2u);

  // Third poll: 200 OK with new ETag "etag_2" and item updated
  std::string updated_response = R"([
    {"id": "pr_1", "title": "PR #101: Tab Lifecycle [Merged]", "url": "https://github.com/brave/re-arc/pull/101", "badge": "merged"},
    {"id": "pr_3", "title": "PR #103: Live Folders", "url": "https://github.com/brave/re-arc/pull/103", "badge": "open"}
  ])";

  EXPECT_TRUE(folder.ReconcileFeedResponse(200, "etag_2", updated_response));
  EXPECT_EQ(folder.etag(), "etag_2");
  EXPECT_EQ(folder.items().size(), 2u);
  EXPECT_EQ(folder.items()[0].title, "PR #101: Tab Lifecycle [Merged]");
  EXPECT_EQ(folder.items()[1].title, "PR #103: Live Folders");
}

// =============================================================================
// 7. OPEN-GATEWAY MULTI-PROVIDER LIVE EXECUTION & 0-BYTE IDLE RAM TESTS
// =============================================================================

class MockArcMaxHttpTransport : public ArcMaxHttpTransport {
 public:
  struct PendingCall {
    ArcMaxHttpRequest request;
    ArcMaxHttpChunkCallback chunk_cb;
    ArcMaxHttpCompleteCallback complete_cb;
  };

  struct ScriptedResponse {
    int status_code = 200;
    std::vector<std::string> chunks;
    std::string body;
    std::string network_error;
    bool defer = false;
  };

  void QueueResponse(ScriptedResponse resp) {
    scripted_responses_.push_back(std::move(resp));
  }

  void ExecuteRequest(const ArcMaxHttpRequest& request,
                      ArcMaxHttpChunkCallback chunk_cb,
                      ArcMaxHttpCompleteCallback complete_cb) override {
    captured_requests_.push_back(request);
    ScriptedResponse resp;
    if (!scripted_responses_.empty()) {
      resp = std::move(scripted_responses_.front());
      scripted_responses_.erase(scripted_responses_.begin());
    }

    if (resp.defer) {
      pending_calls_.push_back(
          PendingCall{request, std::move(chunk_cb), std::move(complete_cb)});
      return;
    }

    for (const auto& chunk : resp.chunks) {
      chunk_cb.Run(chunk);
    }
    std::move(complete_cb)
        .Run(resp.status_code, resp.body, resp.network_error);
  }

  void CancelRequest(ArcMaxRequestId request_id) override {
    cancelled_ids_.push_back(request_id);
  }

  std::vector<ArcMaxHttpRequest> captured_requests_;
  std::vector<ArcMaxRequestId> cancelled_ids_;
  std::vector<PendingCall> pending_calls_;

 private:
  std::vector<ScriptedResponse> scripted_responses_;
};

TEST(ArcMaxServiceLiveGatewayTest, ZeroHeapOfflineStubAtIdleAndDuringOfflineCalls) {
  ArcMaxService service;
  EXPECT_TRUE(service.IsIdle());
  EXPECT_EQ(service.GetActiveRequestCount(), 0u);
  EXPECT_FALSE(service.HasAllocatedOfflineStub());

  ArcMaxTidyTitleRequest tidy_req;
  tidy_req.raw_title = "(9) Issue #88 · brave/re-arc?utm_source=email";
  tidy_req.url = GURL("https://github.com/brave/re-arc/issues/88");

  bool completed = false;
  service.RequestTidyTitle(
      tidy_req, base::BindOnce([&](const ArcMaxResponse& resp) {
        completed = true;
        EXPECT_EQ(resp.status, ArcMaxRequestStatus::kCompleted);
        EXPECT_FALSE(resp.text_content.empty());
      }));
  EXPECT_TRUE(completed);
  EXPECT_TRUE(service.IsIdle());
  EXPECT_FALSE(service.HasAllocatedOfflineStub());
}

TEST(ArcMaxServiceLiveGatewayTest, AllEightLiveProvidersStreamingAndPayloads) {
  auto transport_owner = std::make_unique<MockArcMaxHttpTransport>();
  MockArcMaxHttpTransport* transport = transport_owner.get();

  // 1. OpenRouter (Preview with fragmented CRLF SSE stream + 3 bullets)
  ArcMaxService service(
      ArcMaxConfig::CreateOpenRouter("sk-or-key", "anthropic/claude-3.5-haiku"),
      std::move(transport_owner));
  EXPECT_FALSE(service.HasAllocatedOfflineStub());
  EXPECT_TRUE(service.IsIdle());

  MockArcMaxHttpTransport::ScriptedResponse or_resp;
  or_resp.status_code = 200;
  // Intentionally split a single SSE data line across two TCP chunks with CRLF
  or_resp.chunks = {
      "data: {\"choices\":[{\"delta\":{\"content\":\"- Fast native Views\\n\"}}]}\r\n"
      "data: {\"choices\":[{\"delta\":{\"con",
      "tent\":\"- Strict 0-MB Idle RAM\\n- Open-Gateway AI\"}}]}\r\n\r\n"
      "data: [DONE]\r\n\r\n"};
  transport->QueueResponse(or_resp);

  ArcMaxPreviewRequest preview_req;
  preview_req.url = GURL("https://brave.com/re-arc");
  preview_req.page_title = "Re-Arc Spec";
  preview_req.page_snippet = "Native C++ Views with zero idle RAM.";

  std::string streamed_or;
  ArcMaxResponse final_or;
  service.RequestPreview(
      preview_req,
      base::BindRepeating(
          [&](const std::string& tok) { streamed_or += tok; }),
      base::BindOnce([&](const ArcMaxResponse& resp) { final_or = resp; }));

  ASSERT_EQ(transport->captured_requests_.size(), 1u);
  EXPECT_EQ(transport->captured_requests_.back().url,
            "https://openrouter.ai/api/v1/chat/completions");
  EXPECT_EQ(transport->captured_requests_.back().headers.at("Authorization"),
            "Bearer sk-or-key");
  EXPECT_EQ(transport->captured_requests_.back().headers.at("X-Title"),
            "Re-Arc Browser");
  EXPECT_TRUE(transport->captured_requests_.back().stream);
  EXPECT_EQ(final_or.status, ArcMaxRequestStatus::kCompleted);
  EXPECT_EQ(final_or.bullet_points.size(), 3u);
  EXPECT_EQ(final_or.bullet_points[0], "Fast native Views");
  EXPECT_EQ(final_or.bullet_points[1], "Strict 0-MB Idle RAM");
  EXPECT_EQ(final_or.bullet_points[2], "Open-Gateway AI");
  EXPECT_EQ(streamed_or, final_or.text_content);
  EXPECT_TRUE(service.IsIdle());

  // 2. LiteLLM (AskOnPage with multi-turn conversation_history)
  service.SetConfig(
      ArcMaxConfig::CreateLiteLLM("sk-litellm", "gpt-4o-mini", "http://localhost:4000"));
  MockArcMaxHttpTransport::ScriptedResponse litellm_resp;
  litellm_resp.chunks = {
      "data: {\"choices\":[{\"delta\":{\"content\":\"Multi-turn \"}}]}\n\n",
      "data: {\"choices\":[{\"delta\":{\"content\":\"verified.\"}}]}\n\n",
      "data: [DONE]\n\n"};
  transport->QueueResponse(litellm_resp);

  ArcMaxAskRequest ask_req;
  ask_req.url = GURL("https://docs.brave.com");
  ask_req.page_title = "Architecture";
  ask_req.selected_text = "Selected highlight";
  ask_req.headings = "H1: Overview";
  ask_req.page_text_content = "Body content";
  ask_req.user_query = "Follow-up question?";
  ask_req.conversation_history = {{"user", "First turn"},
                                  {"assistant", "First reply"}};

  ArcMaxResponse final_litellm;
  service.RequestAskOnPage(
      ask_req, base::BindRepeating([](const std::string&) {}),
      base::BindOnce(
          [&](const ArcMaxResponse& resp) { final_litellm = resp; }));

  ASSERT_EQ(transport->captured_requests_.size(), 2u);
  EXPECT_EQ(transport->captured_requests_.back().url,
            "http://localhost:4000/v1/chat/completions");
  EXPECT_EQ(transport->captured_requests_.back().headers.at("Authorization"),
            "Bearer sk-litellm");
  EXPECT_NE(transport->captured_requests_.back().body.find("First turn"),
            std::string::npos);
  EXPECT_NE(transport->captured_requests_.back().body.find("First reply"),
            std::string::npos);
  EXPECT_EQ(final_litellm.text_content, "Multi-turn verified.");

  // 3. 9Router (OpenAI-compatible local router)
  service.SetConfig(ArcMaxConfig::CreateNineRouter(
      "sk-9router", "claude-3-7-sonnet", "http://localhost:20128"));
  MockArcMaxHttpTransport::ScriptedResponse ninerouter_resp;
  ninerouter_resp.chunks = {
      "data: {\"choices\":[{\"delta\":{\"content\":\"Routed via 9router\"}}]}\n\n",
      "data: [DONE]\n\n"};
  transport->QueueResponse(ninerouter_resp);

  ArcMaxResponse final_9r;
  service.RequestAskOnPage(
      ask_req, base::BindRepeating([](const std::string&) {}),
      base::BindOnce([&](const ArcMaxResponse& resp) { final_9r = resp; }));
  EXPECT_EQ(transport->captured_requests_.back().url,
            "http://localhost:20128/v1/chat/completions");
  EXPECT_EQ(final_9r.text_content, "Routed via 9router");

  // 4. OpenAI (Non-streaming RequestTidyTitle with outer quote stripping)
  service.SetConfig(ArcMaxConfig::CreateOpenAI("sk-openai", "gpt-4o-mini"));
  MockArcMaxHttpTransport::ScriptedResponse openai_resp;
  openai_resp.body =
      R"({"choices":[{"message":{"role":"assistant","content":"\"Clean PR #42\""}}]})";
  transport->QueueResponse(openai_resp);

  ArcMaxTidyTitleRequest tidy_req;
  tidy_req.raw_title = "(12) Pull Request #42 - GitHub";
  tidy_req.url = GURL("https://github.com/brave/re-arc/pull/42");

  ArcMaxResponse final_openai;
  service.RequestTidyTitle(
      tidy_req,
      base::BindOnce([&](const ArcMaxResponse& resp) { final_openai = resp; }));
  EXPECT_FALSE(transport->captured_requests_.back().stream);
  EXPECT_EQ(transport->captured_requests_.back().url,
            "https://api.openai.com/v1/chat/completions");
  EXPECT_EQ(final_openai.text_content, "Clean PR #42");

  // 5. Anthropic (Messages API streaming + x-api-key + anthropic-version)
  service.SetConfig(
      ArcMaxConfig::CreateAnthropic("sk-ant-key", "claude-3-5-haiku-20241022"));
  MockArcMaxHttpTransport::ScriptedResponse ant_resp;
  ant_resp.chunks = {
      "event: content_block_delta\n"
      "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Claude \"}}\n\n",
      "event: content_block_delta\n"
      "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Haiku\"}}\n\n",
      "event: message_stop\n"
      "data: {\"type\":\"message_stop\"}\n\n"};
  transport->QueueResponse(ant_resp);

  ArcMaxResponse final_ant;
  service.RequestAskOnPage(
      ask_req, base::BindRepeating([](const std::string&) {}),
      base::BindOnce([&](const ArcMaxResponse& resp) { final_ant = resp; }));
  EXPECT_EQ(transport->captured_requests_.back().url,
            "https://api.anthropic.com/v1/messages");
  EXPECT_EQ(transport->captured_requests_.back().headers.at("x-api-key"),
            "sk-ant-key");
  EXPECT_EQ(
      transport->captured_requests_.back().headers.at("anthropic-version"),
      "2023-06-01");
  EXPECT_EQ(final_ant.text_content, "Claude Haiku");

  // 6. Gemini (streamGenerateContent?alt=sse + x-goog-api-key + model role mapping)
  service.SetConfig(
      ArcMaxConfig::CreateGemini("AIzaTestGeminiKey", "gemini-2.5-flash"));
  MockArcMaxHttpTransport::ScriptedResponse gemini_stream_resp;
  gemini_stream_resp.chunks = {
      "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Gemini \"}]}}]}\n\n",
      "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"2.5 Flash\"}]},\"finishReason\":\"STOP\"}]}\n\n"};
  transport->QueueResponse(gemini_stream_resp);

  ArcMaxResponse final_gemini;
  service.RequestAskOnPage(
      ask_req, base::BindRepeating([](const std::string&) {}),
      base::BindOnce([&](const ArcMaxResponse& resp) { final_gemini = resp; }));
  const auto& gemini_req = transport->captured_requests_.back();
  EXPECT_EQ(
      gemini_req.url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse");
  EXPECT_EQ(gemini_req.url.find("AIzaTestGeminiKey"), std::string::npos);
  EXPECT_EQ(gemini_req.headers.at("x-goog-api-key"), "AIzaTestGeminiKey");
  EXPECT_NE(gemini_req.body.find("\"systemInstruction\""), std::string::npos);
  EXPECT_NE(gemini_req.body.find("\"role\":\"model\""), std::string::npos);
  EXPECT_EQ(final_gemini.text_content, "Gemini 2.5 Flash");

  // Gemini non-streaming RequestTidyTitle (:generateContent)
  MockArcMaxHttpTransport::ScriptedResponse gemini_tidy_resp;
  gemini_tidy_resp.body =
      R"({"candidates":[{"content":{"parts":[{"text":"Gemini Tidy Tab"}]}}]})";
  transport->QueueResponse(gemini_tidy_resp);
  ArcMaxResponse final_gemini_tidy;
  service.RequestTidyTitle(
      tidy_req, base::BindOnce([&](const ArcMaxResponse& resp) {
        final_gemini_tidy = resp;
      }));
  EXPECT_EQ(
      transport->captured_requests_.back().url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent");
  EXPECT_EQ(final_gemini_tidy.text_content, "Gemini Tidy Tab");

  // 7. Ollama Local (NDJSON streaming without auth header)
  service.SetConfig(
      ArcMaxConfig::CreateOllamaLocal("llama3.2:latest", "http://localhost:11434"));
  MockArcMaxHttpTransport::ScriptedResponse ollama_local_resp;
  ollama_local_resp.chunks = {
      "{\"message\":{\"role\":\"assistant\",\"content\":\"Local \"},\"done\":false}\n",
      "{\"message\":{\"role\":\"assistant\",\"content\":\"Ollama\"},\"done\":true}\n"};
  transport->QueueResponse(ollama_local_resp);

  ArcMaxResponse final_ollama_local;
  service.RequestAskOnPage(
      ask_req, base::BindRepeating([](const std::string&) {}),
      base::BindOnce(
          [&](const ArcMaxResponse& resp) { final_ollama_local = resp; }));
  EXPECT_EQ(transport->captured_requests_.back().url,
            "http://localhost:11434/api/chat");
  EXPECT_EQ(transport->captured_requests_.back().headers.count("Authorization"),
            0u);
  EXPECT_EQ(final_ollama_local.text_content, "Local Ollama");

  // 8. Ollama Cloud (Bearer auth + /api/chat NDJSON)
  service.SetConfig(ArcMaxConfig::CreateOllamaCloud(
      "ollama-cloud-token", "llama3.3:70b", "https://ollama.com"));
  MockArcMaxHttpTransport::ScriptedResponse ollama_cloud_resp;
  ollama_cloud_resp.chunks = {
      "{\"message\":{\"role\":\"assistant\",\"content\":\"Cloud Ollama\"},\"done\":true}\n"};
  transport->QueueResponse(ollama_cloud_resp);

  ArcMaxResponse final_ollama_cloud;
  service.RequestAskOnPage(
      ask_req, base::BindRepeating([](const std::string&) {}),
      base::BindOnce(
          [&](const ArcMaxResponse& resp) { final_ollama_cloud = resp; }));
  EXPECT_EQ(transport->captured_requests_.back().url,
            "https://ollama.com/api/chat");
  EXPECT_EQ(transport->captured_requests_.back().headers.at("Authorization"),
            "Bearer ollama-cloud-token");
  EXPECT_EQ(final_ollama_cloud.text_content, "Cloud Ollama");
  EXPECT_TRUE(service.IsIdle());
}

TEST(ArcMaxServiceLiveGatewayTest, ErrorStatusMappingAndMidStreamCancellation) {
  // Missing transport on live provider fails cleanly with kNetworkError
  {
    ArcMaxService no_transport_svc(
        ArcMaxConfig::CreateOpenAI("sk-key", "gpt-4o-mini"));
    ArcMaxTidyTitleRequest req;
    req.raw_title = "Test";
    ArcMaxResponse out;
    no_transport_svc.RequestTidyTitle(
        req, base::BindOnce([&](const ArcMaxResponse& r) { out = r; }));
    EXPECT_EQ(out.status, ArcMaxRequestStatus::kError);
    EXPECT_EQ(out.error_code, ArcMaxErrorCode::kNetworkError);
    EXPECT_TRUE(no_transport_svc.IsIdle());
  }

  auto transport_owner = std::make_unique<MockArcMaxHttpTransport>();
  MockArcMaxHttpTransport* transport = transport_owner.get();
  ArcMaxService service(ArcMaxConfig::CreateOpenAI("sk-key", "gpt-4o-mini"),
                        std::move(transport_owner));

  auto expect_error_mapping = [&](int http_status, const std::string& body,
                                  const std::string& net_err,
                                  ArcMaxErrorCode expected_code) {
    MockArcMaxHttpTransport::ScriptedResponse r;
    r.status_code = http_status;
    r.body = body;
    r.network_error = net_err;
    transport->QueueResponse(r);

    ArcMaxTidyTitleRequest req;
    req.raw_title = "Raw Title";
    ArcMaxResponse got;
    service.RequestTidyTitle(
        req, base::BindOnce([&](const ArcMaxResponse& resp) { got = resp; }));
    EXPECT_EQ(got.status, ArcMaxRequestStatus::kError);
    EXPECT_EQ(got.error_code, expected_code);
    EXPECT_TRUE(service.IsIdle());
  };

  expect_error_mapping(401, R"({"error":{"message":"Invalid API key"}})", "",
                       ArcMaxErrorCode::kAuthenticationFailed);
  expect_error_mapping(403, R"({"error":{"message":"Forbidden"}})", "",
                       ArcMaxErrorCode::kAuthenticationFailed);
  expect_error_mapping(429, R"({"error":{"message":"Rate limit reached"}})", "",
                       ArcMaxErrorCode::kRateLimited);
  expect_error_mapping(413, "Payload too large", "",
                       ArcMaxErrorCode::kContextTooLarge);
  expect_error_mapping(400, R"({"error":{"message":"context_length_exceeded"}})",
                       "", ArcMaxErrorCode::kContextTooLarge);
  expect_error_mapping(503, "Gateway timeout", "",
                       ArcMaxErrorCode::kServiceUnavailable);
  expect_error_mapping(0, "", "net::ERR_INTERNET_DISCONNECTED",
                       ArcMaxErrorCode::kNetworkError);
  expect_error_mapping(200, "{corrupted_json", "",
                       ArcMaxErrorCode::kInvalidResponse);

  // Mid-stream re-entrant cancellation from inside stream_cb + late chunk safety
  MockArcMaxHttpTransport::ScriptedResponse deferred;
  deferred.defer = true;
  transport->QueueResponse(deferred);

  ArcMaxAskRequest ask_req;
  ask_req.user_query = "Stream and cancel";
  ArcMaxResponse cancel_resp;
  bool cancel_complete_called = false;
  ArcMaxRequestId active_id = 0;

  active_id = service.RequestAskOnPage(
      ask_req,
      base::BindRepeating([&](const std::string& tok) {
        EXPECT_EQ(tok, "FirstToken");
        service.CancelRequest(active_id);
      }),
      base::BindOnce([&](const ArcMaxResponse& r) {
        cancel_complete_called = true;
        cancel_resp = r;
      }));

  EXPECT_EQ(service.GetActiveRequestCount(), 1u);
  ASSERT_EQ(transport->pending_calls_.size(), 1u);
  auto pending = std::move(transport->pending_calls_.front());
  transport->pending_calls_.clear();

  // First chunk triggers re-entrant CancelRequest inside stream_cb
  pending.chunk_cb.Run(
      "data: {\"choices\":[{\"delta\":{\"content\":\"FirstToken\"}}]}\n\n");
  EXPECT_TRUE(cancel_complete_called);
  EXPECT_EQ(cancel_resp.status, ArcMaxRequestStatus::kCancelled);
  EXPECT_EQ(cancel_resp.error_code, ArcMaxErrorCode::kCancelledByUser);
  ASSERT_EQ(transport->cancelled_ids_.size(), 1u);
  EXPECT_EQ(transport->cancelled_ids_[0], active_id);
  EXPECT_TRUE(service.IsIdle());

  // Late chunk and late completion after cancellation must be safely ignored (no UAF)
  pending.chunk_cb.Run(
      "data: {\"choices\":[{\"delta\":{\"content\":\"LateToken\"}}]}\n\n");
  std::move(pending.complete_cb).Run(200, "", "");
  EXPECT_TRUE(service.IsIdle());
}

// =============================================================================
// 8. BOOSTS 2.0 ISOLATED USERSCRIPT JS & ASYNC STORAGE SERVICE TESTS
// =============================================================================

TEST(ArcBoostServiceTest, IsolatedUserScriptAndInjectionBundle) {
  BoostRecord empty_js_rec;
  empty_js_rec.id = "boost_css_only";
  empty_js_rec.domain_pattern = "example.com";
  empty_js_rec.css_content = "body { margin: 0; }";
  empty_js_rec.js_content = "   \n\t  ";
  empty_js_rec.is_active = true;
  ArcBoostItem css_only_item(empty_js_rec);
  EXPECT_TRUE(css_only_item.BuildIsolatedUserScript().empty());

  BoostRecord unsafe_comment_rec;
  unsafe_comment_rec.id = "boost_*\r\n/evil_*/end";
  unsafe_comment_rec.domain_pattern = "*.github.com";
  unsafe_comment_rec.space_id = "space_dev";
  unsafe_comment_rec.css_content = ".ad { display: none; }";
  unsafe_comment_rec.js_content =
      "document.documentElement.dataset.boosted = '1'; // trailing line comment";
  unsafe_comment_rec.is_active = true;

  ArcBoostItem js_item(unsafe_comment_rec);
  std::string wrapped = js_item.BuildIsolatedUserScript();
  EXPECT_FALSE(wrapped.empty());
  EXPECT_NE(wrapped.find("'use strict';"), std::string::npos);
  EXPECT_EQ(wrapped.find("boost_*/"), std::string::npos);
  EXPECT_EQ(wrapped.find("evil_*/"), std::string::npos);
  EXPECT_NE(wrapped.find("boost_* /evil_* /end */"), std::string::npos);
  EXPECT_NE(wrapped.find("// trailing line comment\n} catch"),
            std::string::npos);

  ArcBoostService service;
  EXPECT_TRUE(service.CreateBoost(empty_js_rec));
  EXPECT_TRUE(service.CreateBoost(unsafe_comment_rec));

  BoostRecord global_js_rec;
  global_js_rec.id = "boost_0_global";
  global_js_rec.domain_pattern = "*";
  global_js_rec.js_content = "window.__reArcGlobal = true;";
  global_js_rec.is_active = true;
  EXPECT_TRUE(service.CreateBoost(global_js_rec));

  ArcBoostInjectionBundle bundle =
      service.BuildInjectionBundleForHostAndSpace("gist.github.com", "space_dev");
  EXPECT_EQ(bundle.isolated_world_id, kArcBoostIsolatedWorldId);
  EXPECT_EQ(bundle.isolated_scripts.size(), 2u);
  EXPECT_NE(bundle.combined_css.find(".ad { display: none; }"),
            std::string::npos);
  EXPECT_NE(bundle.combined_js.find("window.__reArcGlobal = true;"),
            std::string::npos);
  EXPECT_NE(bundle.combined_js.find("dataset.boosted = '1'"),
            std::string::npos);

  // Instant toggle-off removes both CSS and JS from host/space bundle
  EXPECT_TRUE(service.ToggleBoost(unsafe_comment_rec.id, false));
  ArcBoostInjectionBundle after_toggle =
      service.BuildInjectionBundleForHostAndSpace("gist.github.com", "space_dev");
  EXPECT_EQ(after_toggle.isolated_scripts.size(), 1u);
  EXPECT_TRUE(after_toggle.combined_css.empty());
  EXPECT_EQ(after_toggle.combined_js.find("dataset.boosted"),
            std::string::npos);
}

TEST(ArcBoostServiceTest, AsyncStorageServiceCrudAndHydration) {
  base::ScopedTempDir temp_dir;
  ASSERT_TRUE(temp_dir.CreateUniqueTempDir());
  base::FilePath db_path = temp_dir.GetPath().AppendASCII("async_boosts.db");

  auto db_runner = base::CreateBackgroundSequencedTaskRunner();
  {
    ArcStorageService storage(db_path, db_runner);

    auto run_bool = [&](auto fn) {
      base::RunLoop loop;
      bool ok = false;
      fn(base::BindOnce(
          [](bool* out, base::OnceClosure quit, bool res) {
            *out = res;
            std::move(quit).Run();
          },
          &ok, loop.QuitClosure()));
      loop.Run();
      return ok;
    };

    ProfileRecord prof;
    prof.profile_id = "default";
    prof.directory_name = "Default";
    prof.display_name = "Default";
    prof.created_at = base::Time::Now();
    ASSERT_TRUE(run_bool(
        [&](ArcStorageService::BoolCallback cb) {
          storage.InsertProfile(prof, std::move(cb));
        }));

    SpaceRecord space;
    space.space_id = "space_work";
    space.profile_id = "default";
    space.title = "Work";
    space.icon_type = "emoji";
    space.icon_value = "W";
    space.theme_json = "{}";
    space.created_at = base::Time::Now();
    ASSERT_TRUE(run_bool(
        [&](ArcStorageService::BoolCallback cb) {
          storage.InsertSpace(space, std::move(cb));
        }));

    BoostRecord rec;
    rec.id = "boost_async_1";
    rec.space_id = "space_work";
    rec.domain_pattern = "*.brave.com";
    rec.css_content = "h1 { color: #ff5500; }";
    rec.js_content = "console.info('brave boost');";
    rec.is_active = true;
    rec.created_at = base::Time::Now();
    rec.updated_at = rec.created_at;

    ASSERT_TRUE(run_bool([&](ArcStorageService::BoolCallback cb) {
      storage.InsertBoost(rec, std::move(cb));
    }));

    // Verify GetBoost, GetBoostsForSpace, GetBoostsForDomain
    {
      base::RunLoop loop;
      absl::optional<BoostRecord> loaded;
      storage.GetBoost(
          "boost_async_1",
          base::BindOnce(
              [](absl::optional<BoostRecord>* out, base::OnceClosure quit,
                 absl::optional<BoostRecord> res) {
                *out = std::move(res);
                std::move(quit).Run();
              },
              &loaded, loop.QuitClosure()));
      loop.Run();
      ASSERT_TRUE(loaded.has_value());
      EXPECT_EQ(loaded->js_content, "console.info('brave boost');");
    }
    {
      base::RunLoop loop;
      std::vector<BoostRecord> by_space;
      storage.GetBoostsForSpace(
          "space_work",
          base::BindOnce(
              [](std::vector<BoostRecord>* out, base::OnceClosure quit,
                 std::vector<BoostRecord> res) {
                *out = std::move(res);
                std::move(quit).Run();
              },
              &by_space, loop.QuitClosure()));
      loop.Run();
      EXPECT_EQ(by_space.size(), 1u);
    }
    {
      base::RunLoop loop;
      std::vector<BoostRecord> by_domain;
      storage.GetBoostsForDomain(
          "*.brave.com",
          base::BindOnce(
              [](std::vector<BoostRecord>* out, base::OnceClosure quit,
                 std::vector<BoostRecord> res) {
                *out = std::move(res);
                std::move(quit).Run();
              },
              &by_domain, loop.QuitClosure()));
      loop.Run();
      EXPECT_EQ(by_domain.size(), 1u);
    }

    // Hydrate ArcBoostService asynchronously on UI thread, then mutate & re-verify
    ArcBoostService ui_boosts;
    {
      base::RunLoop loop;
      bool hydrated = false;
      ui_boosts.InitFromStorageService(
          &storage,
          base::BindOnce(
              [](bool* out, base::OnceClosure quit, bool ok) {
                *out = ok;
                std::move(quit).Run();
              },
              &hydrated, loop.QuitClosure()));
      loop.Run();
      ASSERT_TRUE(hydrated);
    }
    ASSERT_NE(ui_boosts.GetBoost("boost_async_1"), nullptr);
    EXPECT_FALSE(
        ui_boosts.GenerateCombinedJsForHostAndSpace("brave.com", "space_work")
            .empty());

    // Mutate via UI ArcBoostService -> persisted asynchronously to SQLite
    BoostRecord rec2;
    rec2.id = "boost_async_2";
    rec2.space_id = "space_work";
    rec2.domain_pattern = "example.org";
    rec2.css_content = "p { line-height: 1.6; }";
    rec2.js_content = "document.title = 'Boosted';";
    rec2.is_active = true;
    EXPECT_TRUE(ui_boosts.CreateBoost(rec2));
    EXPECT_TRUE(ui_boosts.ToggleBoost("boost_async_1", false));
    EXPECT_TRUE(ui_boosts.DeleteBoost("boost_async_2"));

    {
      base::RunLoop loop;
      storage.FlushForTesting(loop.QuitClosure());
      loop.Run();
    }

    // Hydrate a second ArcBoostService to prove round-trip SQLite durability
    ArcBoostService verified_boosts;
    {
      base::RunLoop loop;
      verified_boosts.InitFromStorageService(
          &storage, base::BindOnce([](base::OnceClosure quit, bool) {
                      std::move(quit).Run();
                    },
                    loop.QuitClosure()));
      loop.Run();
    }
    const ArcBoostItem* persisted = verified_boosts.GetBoost("boost_async_1");
    ASSERT_NE(persisted, nullptr);
    EXPECT_FALSE(persisted->is_active());
    EXPECT_EQ(verified_boosts.GetBoost("boost_async_2"), nullptr);
  }
  db_runner->Shutdown();
}

// =============================================================================
// 9. STANDALONE NOTES MODEL (`ArcNoteModel`) TESTS
// =============================================================================

TEST(ArcNoteModelTest, CrudTagsWordCountSearchAndJsonIdempotence) {
  ArcNoteModel note("note_m3_1", "Milestone 3 Architecture",
                    "Initial capture of Open-Gateway routing.");
  EXPECT_EQ(note.note_id(), "note_m3_1");
  EXPECT_EQ(note.title(), "Milestone 3 Architecture");
  EXPECT_EQ(note.WordCount(), 5u);
  EXPECT_FALSE(note.is_pinned());

  note.set_space_id("space_eng");
  note.set_source_url("https://github.com/brave/re-arc");
  note.set_pinned(true);
  note.AppendText("\nSupports \"quotes\" and \\backslashes\\ cleanly.");
  EXPECT_EQ(note.WordCount(), 10u);

  // Case-insensitive tag deduplication + trimming
  EXPECT_TRUE(note.AddTag("  AI-Gateway  "));
  EXPECT_FALSE(note.AddTag("ai-gateway"));
  EXPECT_TRUE(note.AddTag("Boosts"));
  EXPECT_EQ(note.tags().size(), 2u);
  EXPECT_TRUE(note.HasTag("AI-GATEWAY"));
  EXPECT_TRUE(note.MatchesQuery("open-gateway"));
  EXPECT_TRUE(note.MatchesQuery("BOOSTS"));
  EXPECT_TRUE(note.MatchesQuery("github.com/brave"));
  EXPECT_FALSE(note.MatchesQuery("nonexistent_token"));

  std::string json1 = note.ToJson();
  auto restored = ArcNoteModel::FromJson(json1);
  ASSERT_NE(restored, nullptr);
  EXPECT_EQ(restored->note_id(), "note_m3_1");
  ASSERT_TRUE(restored->space_id().has_value());
  EXPECT_EQ(*restored->space_id(), "space_eng");
  EXPECT_EQ(restored->title(), note.title());
  EXPECT_EQ(restored->body(), note.body());
  EXPECT_EQ(restored->source_url(), "https://github.com/brave/re-arc");
  EXPECT_TRUE(restored->is_pinned());
  EXPECT_EQ(restored->tags().size(), 2u);
  EXPECT_EQ(restored->ToJson(), json1);

  EXPECT_TRUE(restored->RemoveTag("boosts"));
  EXPECT_FALSE(restored->HasTag("Boosts"));
  restored->ClearBody();
  EXPECT_EQ(restored->WordCount(), 0u);

  // Malformed JSON rejection
  EXPECT_EQ(ArcNoteModel::FromJson(""), nullptr);
  EXPECT_EQ(ArcNoteModel::FromJson("[]"), nullptr);
  EXPECT_EQ(ArcNoteModel::FromJson("{unterminated"), nullptr);
  EXPECT_EQ(ArcNoteModel::FromJson(R"({"note_id": ""})"), nullptr);
  EXPECT_EQ(ArcNoteModel::FromJson(R"({"note_id": 999})"), nullptr);
}

// =============================================================================
// 10. LIVE FOLDERS BADGE EXTRACTION, READ PRESERVATION & CORRUPT JSON TESTS
// =============================================================================

TEST(ArcLiveFolderModelTest,
     GitHubFieldsStatusBadgesReadStatePreservationAndCorruptJsonGuard) {
  ArcLiveFolderModel folder(
      "folder_gh", "GitHub Pulls",
      "https://api.github.com/repos/brave/re-arc/pulls",
      LiveFolderFeedType::kGitHubPRs);

  std::string initial_feed = R"([
    {"number": 401, "title": "Draft: Open-Gateway", "html_url": "https://github.com/brave/re-arc/pull/401", "state": "open", "draft": true},
    {"number": 402, "title": "Fix SQLite WAL", "html_url": "https://github.com/brave/re-arc/pull/402", "state": "closed", "merged": true},
    {"id": "ci_9", "title": "ASan Nightly", "url": "https://ci.brave.com/9", "conclusion": "failure"}
  ])";

  ASSERT_TRUE(folder.ReconcileFeedResponse(200, "W/\"etag-v1\"", initial_feed));
  ASSERT_EQ(folder.items().size(), 3u);
  EXPECT_EQ(folder.items()[0].item_id, "401");
  EXPECT_EQ(folder.items()[0].status_badge, "draft");
  EXPECT_EQ(folder.items()[0].url, "https://github.com/brave/re-arc/pull/401");
  EXPECT_EQ(folder.items()[1].item_id, "402");
  EXPECT_EQ(folder.items()[1].status_badge, "merged");
  EXPECT_EQ(folder.items()[2].status_badge, "failure");
  EXPECT_EQ(folder.unread_count(), 3);

  // User reads #401 and #402
  folder.MarkItemRead("401");
  folder.MarkItemRead("402");
  EXPECT_EQ(folder.unread_count(), 1);

  // Corrupted 200 OK payload MUST NOT wipe items or overwrite valid ETag
  EXPECT_FALSE(
      folder.ReconcileFeedResponse(200, "W/\"etag-corrupt\"", "{bad_json"));
  EXPECT_FALSE(folder.ReconcileFeedResponse(
      200, "W/\"etag-not-array\"", R"({"message":"API error wrapper"})"));
  EXPECT_EQ(folder.etag(), "W/\"etag-v1\"");
  EXPECT_EQ(folder.items().size(), 3u);

  // Refresh where #402 is unchanged (stays read) and #401 transitions draft -> open (becomes unread)
  std::string refreshed_feed = R"([
    {"number": 401, "title": "Ready: Open-Gateway", "html_url": "https://github.com/brave/re-arc/pull/401", "state": "open", "draft": false},
    {"number": 402, "title": "Fix SQLite WAL", "html_url": "https://github.com/brave/re-arc/pull/402", "state": "closed", "merged": true},
    {"id": "ci_9", "title": "ASan Nightly", "url": "https://ci.brave.com/9", "conclusion": "failure"}
  ])";
  EXPECT_TRUE(
      folder.ReconcileFeedResponse(200, "W/\"etag-v2\"", refreshed_feed));
  EXPECT_EQ(folder.etag(), "W/\"etag-v2\"");
  EXPECT_EQ(folder.items()[0].status_badge, "open");
  EXPECT_FALSE(folder.items()[0].is_read);
  EXPECT_TRUE(folder.items()[1].is_read);
}

// =============================================================================
// 11. ADVERSARIAL REGRESSION TESTS (JSON/UBSAN, STREAMING, HYDRATION, CI FEED)
// =============================================================================

TEST(ArcJsonAndEaselSafetyTest,
     LargeFloatNoUbsanSurrogatePairsAndControlCharEscaping) {
  std::string err;
  ArcJsonValue big_nums = ArcJsonValue::Parse(
      R"({"huge_pos":1e25,"huge_neg":-1e30,"overflow_int":99999999999999999999999999999,"exact_int64":9007199254740993,"emoji":"\uD83D\uDE80"})",
      &err);
  ASSERT_TRUE(err.empty());
  ASSERT_TRUE(big_nums.is_object());
  EXPECT_GT(big_nums.FindKey("huge_pos")->GetDouble(), 1e24);
  EXPECT_LT(big_nums.FindKey("huge_neg")->GetDouble(), -1e29);
  EXPECT_GT(big_nums.FindKey("overflow_int")->GetDouble(), 1e28);
  EXPECT_EQ(big_nums.FindKey("exact_int64")->GetInt64(), 9007199254740993LL);
  EXPECT_EQ(big_nums.FindKey("emoji")->GetString(), "\xF0\x9F\x9A\x80");

  // Strict rejection of malformed numbers/escapes/literals
  EXPECT_TRUE(ArcJsonValue::Parse("-").is_null());
  EXPECT_TRUE(ArcJsonValue::Parse("123.").is_null());
  EXPECT_TRUE(ArcJsonValue::Parse("1e+").is_null());
  EXPECT_TRUE(ArcJsonValue::Parse("\"\\z\"").is_null());
  EXPECT_TRUE(ArcJsonValue::Parse("\"\\u123G\"").is_null());
  EXPECT_TRUE(ArcJsonValue::Parse("tru").is_null());

  // RFC 8259 control-character escaping on both object keys and string values
  ArcJsonValue ctrl_obj(ArcJsonValue::Type::kObject);
  std::string raw_ctrl = std::string("a\x01\b\f\x1f") + "z";
  ctrl_obj.SetObjectKey("key\x02\n", ArcJsonValue(raw_ctrl));
  std::string serialized = ctrl_obj.Serialize();
  EXPECT_NE(serialized.find("\\u0001"), std::string::npos);
  EXPECT_NE(serialized.find("\\b"), std::string::npos);
  EXPECT_NE(serialized.find("\\f"), std::string::npos);
  EXPECT_NE(serialized.find("\\u001f"), std::string::npos);
  EXPECT_NE(serialized.find("\\u0002"), std::string::npos);

  std::string roundtrip_err;
  ArcJsonValue reparsed = ArcJsonValue::Parse(serialized, &roundtrip_err);
  ASSERT_TRUE(roundtrip_err.empty());
  ASSERT_NE(reparsed.FindKey("key\x02\n"), nullptr);
  EXPECT_EQ(reparsed.FindKey("key\x02\n")->GetString(), raw_ctrl);

  // Easel extreme float values must clamp cleanly without UBSan trap
  auto extreme_easel = ArcEaselModel::FromJson(
      R"({"easel_id":"e_ubsan","title":"Extreme","elements":[{"element_id":"el1","type":1e25,"x":1e300,"y":-1e300,"z_index":1e25}]})");
  ASSERT_NE(extreme_easel, nullptr);
  ASSERT_EQ(extreme_easel->elements().size(), 1u);
  EXPECT_EQ(extreme_easel->elements()[0].type, EaselElementType::kShape);
}

TEST(ArcMaxServiceLiveGatewayTest,
     ChunkedMultilineJsonGeminiMultiChunkMidStreamErrorAndProtocolEdgeCases) {
  auto transport_owner = std::make_unique<MockArcMaxHttpTransport>();
  MockArcMaxHttpTransport* transport = transport_owner.get();
  ArcMaxService service(ArcMaxConfig::CreateOpenAI("sk-key", "deepseek-r1"),
                        std::move(transport_owner));

  // 1. Pretty-printed multi-line non-SSE JSON delivered via chunk_cb (empty
  // completion body) + <think> reasoning block stripping in TidyTitle
  MockArcMaxHttpTransport::ScriptedResponse multiline_json_resp;
  multiline_json_resp.chunks = {
      "{\n  \"choices\": [\n    {\n",
      "      \"message\": {\n        \"role\": \"assistant\",\n",
      "        \"content\": \"<think>\\nReasoning step\\n</think>\\n\\\"Clean Reasoning Title\\\"\"\n      }\n    }\n  ]\n}\n"};
  transport->QueueResponse(multiline_json_resp);

  ArcMaxTidyTitleRequest tidy_req;
  tidy_req.raw_title = "(5) Long Raw Title";
  tidy_req.url = GURL("https://example.com");
  ArcMaxResponse tidy_out;
  service.RequestTidyTitle(
      tidy_req, base::BindOnce([&](const ArcMaxResponse& r) { tidy_out = r; }));
  EXPECT_EQ(tidy_out.status, ArcMaxRequestStatus::kCompleted);
  EXPECT_EQ(tidy_out.text_content, "Clean Reasoning Title");
  EXPECT_TRUE(service.IsIdle());

  // 2. Gemini SSE where chunk 1 already sets finishReason: chunk 2 MUST NOT be dropped
  service.SetConfig(ArcMaxConfig::CreateGemini(
      "AIzaKey", "gemini-2.5-flash",
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"));
  MockArcMaxHttpTransport::ScriptedResponse gemini_multi;
  gemini_multi.chunks = {
      "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Alpha \"}]},\"finishReason\":\"STOP\"}]}\n\n",
      "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Beta\"}]},\"finishReason\":\"STOP\"}]}\n\n"};
  transport->QueueResponse(gemini_multi);

  ArcMaxAskRequest ask_req;
  ask_req.user_query = "Test Gemini multi-chunk";
  ArcMaxResponse gemini_out;
  service.RequestAskOnPage(
      ask_req, base::BindRepeating([](const std::string&) {}),
      base::BindOnce([&](const ArcMaxResponse& r) { gemini_out = r; }));
  EXPECT_EQ(
      transport->captured_requests_.back().url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse");
  EXPECT_EQ(gemini_out.status, ArcMaxRequestStatus::kCompleted);
  EXPECT_EQ(gemini_out.text_content, "Alpha Beta");

  // 3. Mid-stream SSE error after partial token MUST report kError + classified code
  service.SetConfig(
      ArcMaxConfig::CreateAnthropic("sk-ant", "claude-3-5-haiku",
                                    "https://api.anthropic.com"));
  MockArcMaxHttpTransport::ScriptedResponse mid_stream_err;
  mid_stream_err.chunks = {
      "data: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"Partial \"}}\n\n",
      "data: {\"type\":\"error\",\"error\":{\"type\":\"rate_limit_error\",\"message\":\"Rate limited mid-stream\"}}\n\n"};
  transport->QueueResponse(mid_stream_err);

  ask_req.conversation_history = {{"system", "Extra policy"},
                                  {"assistant", "Opening greeting"},
                                  {"user", "Turn A"},
                                  {"user", "Turn B"}};
  ArcMaxResponse ant_err_out;
  service.RequestAskOnPage(
      ask_req, base::BindRepeating([](const std::string&) {}),
      base::BindOnce([&](const ArcMaxResponse& r) { ant_err_out = r; }));
  EXPECT_EQ(transport->captured_requests_.back().url,
            "https://api.anthropic.com/v1/messages");
  // Verify Anthropic alternating roles & system turn folding
  ArcJsonValue ant_body =
      ArcJsonValue::Parse(transport->captured_requests_.back().body);
  ASSERT_TRUE(ant_body.is_object());
  EXPECT_NE(ant_body.FindKey("system")->GetString().find("Extra policy"),
            std::string::npos);
  const auto& ant_msgs = ant_body.FindKey("messages")->GetArray();
  ASSERT_EQ(ant_msgs.size(), 3u);
  EXPECT_EQ(ant_msgs[0].FindKey("role")->GetString(), "user");
  EXPECT_EQ(ant_msgs[1].FindKey("role")->GetString(), "assistant");
  EXPECT_EQ(ant_msgs[2].FindKey("role")->GetString(), "user");
  EXPECT_NE(ant_msgs[2].FindKey("content")->GetString().find("Turn A\n\nTurn B"),
            std::string::npos);
  EXPECT_EQ(ant_err_out.status, ArcMaxRequestStatus::kError);
  EXPECT_EQ(ant_err_out.error_code, ArcMaxErrorCode::kRateLimited);
  EXPECT_TRUE(service.IsIdle());

  // 4. Ollama /v1 OpenAI-compatible URL + native Ollama error JSON classification
  service.SetConfig(
      ArcMaxConfig::CreateOllamaLocal("llama3.2", "http://localhost:11434/v1"));
  MockArcMaxHttpTransport::ScriptedResponse ollama_v1_resp;
  ollama_v1_resp.chunks = {
      "data: {\"choices\":[{\"delta\":{\"content\":\"Ollama v1\"}}]}\n\n",
      "data: [DONE]\n\n"};
  transport->QueueResponse(ollama_v1_resp);
  ask_req.conversation_history.clear();
  ArcMaxResponse ollama_v1_out;
  service.RequestAskOnPage(
      ask_req, base::BindRepeating([](const std::string&) {}),
      base::BindOnce([&](const ArcMaxResponse& r) { ollama_v1_out = r; }));
  EXPECT_EQ(transport->captured_requests_.back().url,
            "http://localhost:11434/v1/chat/completions");
  EXPECT_EQ(ollama_v1_out.status, ArcMaxRequestStatus::kCompleted);
  EXPECT_EQ(ollama_v1_out.text_content, "Ollama v1");

  // 5. Replacing HTTP transport while a request is active cancels old transport
  MockArcMaxHttpTransport::ScriptedResponse deferred;
  deferred.defer = true;
  transport->QueueResponse(deferred);
  bool cancelled_on_swap = false;
  service.RequestAskOnPage(
      ask_req, base::BindRepeating([](const std::string&) {}),
      base::BindOnce([&](const ArcMaxResponse& r) {
        cancelled_on_swap = (r.status == ArcMaxRequestStatus::kCancelled);
      }));
  EXPECT_EQ(service.GetActiveRequestCount(), 1u);
  service.SetHttpTransport(std::make_unique<MockArcMaxHttpTransport>());
  EXPECT_TRUE(cancelled_on_swap);
  EXPECT_TRUE(service.IsIdle());
}

TEST(ArcBoostServiceTest, MidHydrationConcurrentCreateAndDeletePreserved) {
  base::ScopedTempDir temp_dir;
  ASSERT_TRUE(temp_dir.CreateUniqueTempDir());
  base::FilePath db_path = temp_dir.GetPath().AppendASCII("race_boosts.db");

  auto db_runner = base::CreateBackgroundSequencedTaskRunner();
  {
    ArcStorageService storage(db_path, db_runner);
    auto run_bool = [&](auto fn) {
      base::RunLoop loop;
      bool ok = false;
      fn(base::BindOnce(
          [](bool* out, base::OnceClosure quit, bool res) {
            *out = res;
            std::move(quit).Run();
          },
          &ok, loop.QuitClosure()));
      loop.Run();
      return ok;
    };

    BoostRecord seed_keep;
    seed_keep.id = "boost_keep";
    seed_keep.domain_pattern = "*.brave.com";
    seed_keep.css_content = "body { opacity: 1; }";
    seed_keep.is_active = true;
    seed_keep.created_at = base::Time::Now();
    seed_keep.updated_at = seed_keep.created_at;
    ASSERT_TRUE(run_bool([&](ArcStorageService::BoolCallback cb) {
      storage.InsertBoost(seed_keep, std::move(cb));
    }));

    BoostRecord seed_del;
    seed_del.id = "boost_delete_during_hydration";
    seed_del.domain_pattern = "*.example.com";
    seed_del.css_content = "body { display: block; }";
    seed_del.is_active = true;
    seed_del.created_at = base::Time::Now();
    seed_del.updated_at = seed_del.created_at;
    ASSERT_TRUE(run_bool([&](ArcStorageService::BoolCallback cb) {
      storage.InsertBoost(seed_del, std::move(cb));
    }));

    ArcBoostService ui_boosts;
    base::RunLoop hydration_loop;
    bool hydrated = false;
    ui_boosts.InitFromStorageService(
        &storage,
        base::BindOnce(
            [](bool* out, base::OnceClosure quit, bool ok) {
              *out = ok;
              std::move(quit).Run();
            },
            &hydrated, hydration_loop.QuitClosure()));

    // Mutate on UI thread BEFORE hydration_loop.Run() processes GetAllBoosts reply
    BoostRecord created_mid_flight;
    created_mid_flight.id = "boost_created_mid_flight";
    created_mid_flight.domain_pattern = "github.com";
    created_mid_flight.js_content = "window.__midFlight = 1;";
    created_mid_flight.is_active = true;
    created_mid_flight.created_at = base::Time::Now();
    created_mid_flight.updated_at = created_mid_flight.created_at;

    EXPECT_TRUE(ui_boosts.CreateBoost(created_mid_flight));
    EXPECT_TRUE(ui_boosts.DeleteBoost("boost_delete_during_hydration"));

    hydration_loop.Run();
    ASSERT_TRUE(hydrated);

    // Neither the mid-flight creation nor the mid-flight deletion may be lost!
    EXPECT_NE(ui_boosts.GetBoost("boost_keep"), nullptr);
    EXPECT_NE(ui_boosts.GetBoost("boost_created_mid_flight"), nullptr);
    EXPECT_EQ(ui_boosts.GetBoost("boost_delete_during_hydration"), nullptr);

    {
      base::RunLoop flush_loop;
      storage.FlushForTesting(flush_loop.QuitClosure());
      flush_loop.Run();
    }

    ArcBoostService cold_rehydrated;
    {
      base::RunLoop verify_loop;
      cold_rehydrated.InitFromStorageService(
          &storage, base::BindOnce([](base::OnceClosure quit, bool) {
                      std::move(quit).Run();
                    },
                    verify_loop.QuitClosure()));
      verify_loop.Run();
    }
    EXPECT_NE(cold_rehydrated.GetBoost("boost_keep"), nullptr);
    EXPECT_NE(cold_rehydrated.GetBoost("boost_created_mid_flight"), nullptr);
    EXPECT_EQ(cold_rehydrated.GetBoost("boost_delete_during_hydration"),
              nullptr);
  }
  db_runner->Shutdown();
}

TEST(ArcLiveFolderModelTest,
     GitHubActionsCompletedFailureAndWorkflowRunsWrapper) {
  ArcLiveFolderModel ci_folder(
      "folder_ci", "GitHub Actions",
      "https://api.github.com/repos/brave/re-arc/actions/runs",
      LiveFolderFeedType::kCIBuilds);

  std::string gh_actions_payload = R"({
    "total_count": 2,
    "workflow_runs": [
      {
        "id": 701,
        "name": "ASan + UBSan Gate",
        "html_url": "https://github.com/brave/re-arc/actions/runs/701",
        "status": "completed",
        "conclusion": "failure"
      },
      {
        "id": 702,
        "name": "Lint Check",
        "html_url": "https://github.com/brave/re-arc/actions/runs/702",
        "status": "in_progress",
        "conclusion": null
      }
    ]
  })";

  ASSERT_TRUE(
      ci_folder.ReconcileFeedResponse(200, "W/\"ci-1\"", gh_actions_payload));
  ASSERT_EQ(ci_folder.items().size(), 2u);
  EXPECT_EQ(ci_folder.items()[0].item_id, "701");
  EXPECT_EQ(ci_folder.items()[0].title, "ASan + UBSan Gate");
  EXPECT_EQ(ci_folder.items()[0].status_badge, "failure");
  EXPECT_EQ(ci_folder.items()[1].item_id, "702");
  EXPECT_EQ(ci_folder.items()[1].status_badge, "in_progress");

  // Primitive/empty array elements must be skipped instead of creating blank items
  ArcLiveFolderModel noisy_folder("folder_rss", "RSS", "https://example.com/feed",
                                  LiveFolderFeedType::kGenericRSS);
  ASSERT_TRUE(noisy_folder.ReconcileFeedResponse(
      200, "W/\"rss-1\"", R"([1, 2, null, {}, {"id":"ok1","title":"Valid Item","url":"https://example.com/1"}])"));
  ASSERT_EQ(noisy_folder.items().size(), 1u);
  EXPECT_EQ(noisy_folder.items()[0].item_id, "ok1");
}

}  // namespace
}  // namespace brave
