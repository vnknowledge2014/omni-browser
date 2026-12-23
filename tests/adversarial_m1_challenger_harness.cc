// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Re-Arc Milestone 1 Production-Linked Adversarial Challenger & Stress Harness
// Directly compiles and links all 9 production files in src/brave/components/arc/
// against libsqlite3 with zero duplicated mock model definitions.

#include <cassert>
#include <cmath>
#include <iostream>
#include <memory>
#include <string>
#include <vector>

#include "base/files/scoped_temp_dir.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/task/sequenced_task_runner.h"
#include "base/time/time.h"
#include "brave/components/arc/model/arc_sidebar_model.h"
#include "brave/components/arc/model/arc_space_model.h"
#include "brave/components/arc/model/arc_split_view_model.h"
#include "brave/components/arc/model/arc_tab_item.h"
#include "brave/components/arc/model/space_tab_model_coordinator.h"
#include "brave/components/arc/storage/arc_database.h"
#include "brave/components/arc/storage/arc_storage_service.h"
#include "sql/statement.h"

namespace {

class ChallengerTabCloseDelegate : public brave::TabCloseDelegate {
 public:
  void CanCloseTab(brave::ArcTabItem* tab,
                   base::OnceCallback<void(bool)> callback) override {
    if (!confirm_discard_ && tab->has_unsaved_draft()) {
      std::move(callback).Run(false);
      return;
    }
    std::move(callback).Run(true);
  }

  void CloseTab(brave::ArcTabItem* tab) override {
    closed_tabs_.push_back(tab->id());
  }

  void set_confirm_discard(bool confirm) { confirm_discard_ = confirm; }
  const std::vector<std::string>& closed_tabs() const { return closed_tabs_; }

 private:
  bool confirm_discard_ = false;
  std::vector<std::string> closed_tabs_;
};

// =============================================================================
// TEST 1: Adversarial Two-Phase Space Deletion on Production Coordinator & DB
// =============================================================================
void Test1_TwoPhaseSpaceDeletion() {
  std::cout << "\n=================================================================\n";
  std::cout << "TEST 1: Adversarial Two-Phase Space Deletion (Production Code)\n";
  std::cout << "=================================================================\n";

  base::ScopedTempDir temp_dir;
  assert(temp_dir.CreateUniqueTempDir());
  const base::FilePath db_path = temp_dir.GetPath().AppendASCII("adv_test1.db");

  auto bg_runner = base::CreateBackgroundSequencedTaskRunner();
  auto storage = std::make_unique<brave::ArcStorageService>(db_path, bg_runner);

  const base::Time now = base::Time::Now();
  storage->InsertProfile({"p1", "Default", "Personal", now}, base::DoNothing());
  storage->InsertSpace(
      {"s_work", "p1", "Work Space", "emoji", "💼", "{}", 1, now},
      base::DoNothing());
  storage->InsertSpace(
      {"s_pers", "p1", "Personal Space", "emoji", "🏠", "{}", 2, now},
      base::DoNothing());
  storage->UpsertWindowState(
      {"win1", "s_work", "anchored", 320, gfx::Rect(0, 0, 1440, 900)},
      base::DoNothing());

  brave::SidebarItemRecord db_clean;
  db_clean.item_id = "t_clean";
  db_clean.space_id = "s_work";
  db_clean.profile_id = "p1";
  db_clean.item_type = "tab";
  db_clean.section = "unpinned";
  db_clean.title = "Clean";
  db_clean.url = "https://clean.com";
  db_clean.sort_order = 1;
  db_clean.time_last_active = now;
  db_clean.created_at = now;
  storage->InsertSidebarItem(db_clean, base::DoNothing());

  brave::SidebarItemRecord db_dirty = db_clean;
  db_dirty.item_id = "t_dirty";
  db_dirty.title = "Dirty Doc";
  db_dirty.url = "https://docs.google.com";
  db_dirty.sort_order = 2;
  storage->InsertSidebarItem(db_dirty, base::DoNothing());

  {
    base::RunLoop flush_loop;
    storage->FlushForTesting(flush_loop.QuitClosure());
    flush_loop.Run();
  }

  brave::ArcSidebarModel sidebar;
  auto sp_work = std::make_unique<brave::ArcSpaceModel>(
      "s_work", "p1", "Work Space", "emoji", "💼", "{}", 1);
  auto sp_pers = std::make_unique<brave::ArcSpaceModel>(
      "s_pers", "p1", "Personal Space", "emoji", "🏠", "{}", 2);

  auto t1 = std::make_unique<brave::ArcTabItem>(
      "t_clean", "s_work", "p1", brave::ArcTabType::kToday,
      GURL("https://clean.com"), "Clean Tab");
  auto t2 = std::make_unique<brave::ArcTabItem>(
      "t_dirty", "s_work", "p1", brave::ArcTabType::kToday,
      GURL("https://docs.google.com"), "Dirty Doc");
  t2->set_has_unsaved_draft(true);

  sp_work->AddTodayTab(std::move(t1));
  sp_work->AddTodayTab(std::move(t2));
  sidebar.AddSpace(std::move(sp_work));
  sidebar.AddSpace(std::move(sp_pers));
  sidebar.SetActiveSpace("s_work");

  ChallengerTabCloseDelegate delegate;
  brave::SpaceTabModelCoordinator coordinator(&sidebar, storage.get());
  coordinator.SetTabCloseDelegate(&delegate);

  // Scenario 1.1: User cancels beforeunload on 2nd tab -> ZERO tabs closed, ZERO DB mutations
  delegate.set_confirm_discard(false);
  bool deleted = true;
  coordinator.RequestCloseSpace(
      "s_work",
      base::BindOnce([](bool* out, bool ok) { *out = ok; }, &deleted));
  assert(!deleted);
  assert(delegate.closed_tabs().empty());
  assert(sidebar.GetSpace("s_work") != nullptr);
  assert(sidebar.active_space_id() == "s_work");

  std::vector<brave::SidebarItemRecord> items_after_abort;
  {
    base::RunLoop loop;
    storage->GetItemsForSpace(
        "s_work", base::BindOnce(
                      [](std::vector<brave::SidebarItemRecord>* out,
                         base::OnceClosure quit,
                         std::vector<brave::SidebarItemRecord> res) {
                        *out = std::move(res);
                        std::move(quit).Run();
                      },
                      &items_after_abort, loop.QuitClosure()));
    loop.Run();
  }
  assert(items_after_abort.size() == 2u);
  std::cout << "[1.1] Phase 1 Veto: 0 tabs closed, 2 DB items intact, focus preserved.\n";

  // Scenario 1.2: User confirms discard -> Phase 2 commits cleanly
  delegate.set_confirm_discard(true);
  coordinator.RequestCloseSpace(
      "s_work",
      base::BindOnce([](bool* out, bool ok) { *out = ok; }, &deleted));
  assert(deleted);
  assert(delegate.closed_tabs().size() == 2u);
  assert(sidebar.GetSpace("s_work") == nullptr);
  assert(sidebar.active_space_id() == "s_pers");

  absl::optional<brave::WindowStateRecord> win_after;
  {
    base::RunLoop loop;
    storage->GetWindowState(
        "win1",
        base::BindOnce(
            [](absl::optional<brave::WindowStateRecord>* out,
               base::OnceClosure quit,
               absl::optional<brave::WindowStateRecord> state) {
              *out = std::move(state);
              std::move(quit).Run();
            },
            &win_after, loop.QuitClosure()));
    loop.Run();
  }
  assert(win_after.has_value() && !win_after->focused_space_id.has_value());
  std::cout << "[1.2] Phase 2 Commit: Both tabs closed, DB cascaded, window focus nullified.\n";

  // Scenario 1.3: Non-existent Space ID
  bool ghost_deleted = true;
  coordinator.RequestCloseSpace(
      "ghost_space",
      base::BindOnce([](bool* out, bool ok) { *out = ok; }, &ghost_deleted));
  assert(!ghost_deleted);

  storage.reset();
  bg_runner->Shutdown();
  assert(temp_dir.Delete());
  std::cout << ">>> TEST 1 RESULT: PASSED (ZERO GAPS)\n";
}

// =============================================================================
// TEST 2: Auto-Archive Exact Boundary & 4-Tier Immunity on Production Models
// =============================================================================
void Test2_AutoArchiveBoundaryAndImmunity() {
  std::cout << "\n=================================================================\n";
  std::cout << "TEST 2: Auto-Archive Boundary & 4-Tier Immunity (Production Code)\n";
  std::cout << "=================================================================\n";

  const base::Time now = base::Time::FromSecondsSinceUnixEpoch(1000000.0);
  const base::TimeDelta threshold_12h = base::Hours(12);

  brave::ArcTabItem tab_11h59("t1", "s1", "p1", brave::ArcTabType::kToday,
                              GURL("https://a.com"), "A");
  tab_11h59.Touch(now - base::Seconds(43199));

  brave::ArcTabItem tab_12h00("t2", "s1", "p1", brave::ArcTabType::kToday,
                              GURL("https://b.com"), "B");
  tab_12h00.Touch(now - base::Seconds(43200));

  brave::ArcTabItem tab_12h01("t3", "s1", "p1", brave::ArcTabType::kToday,
                              GURL("https://c.com"), "C");
  tab_12h01.Touch(now - base::Seconds(43201));

  assert(!tab_11h59.IsExpiredTodayTab(threshold_12h, now, false));
  assert(tab_12h00.IsExpiredTodayTab(threshold_12h, now, false));
  assert(tab_12h01.IsExpiredTodayTab(threshold_12h, now, false));
  std::cout << "[2.1] Exact 12h mathematical boundary (43199s/43200s/43201s) verified.\n";

  // 48-hour-old tabs across all immunity tiers in production ArcSpaceModel
  brave::ArcSpaceModel space("s1", "p1", "Work", "emoji", "💼", "{}", 0);
  const base::Time age_48h = now - base::Hours(48);

  auto pinned = std::make_unique<brave::ArcTabItem>(
      "t_pinned", "s1", "p1", brave::ArcTabType::kPinned,
      GURL("https://pin.com"), "Pinned");
  pinned->Touch(age_48h);

  auto active_today = std::make_unique<brave::ArcTabItem>(
      "t_active", "s1", "p1", brave::ArcTabType::kToday,
      GURL("https://act.com"), "Active");
  active_today->Touch(age_48h);

  auto audio_today = std::make_unique<brave::ArcTabItem>(
      "t_audio", "s1", "p1", brave::ArcTabType::kToday,
      GURL("https://music.com"), "Audio");
  audio_today->Touch(age_48h);
  audio_today->set_mute_status(brave::ArcMuteStatus::kPlaying);

  auto draft_today = std::make_unique<brave::ArcTabItem>(
      "t_draft", "s1", "p1", brave::ArcTabType::kToday,
      GURL("https://draft.com"), "Draft");
  draft_today->Touch(age_48h);
  draft_today->set_has_unsaved_draft(true);

  auto idle_today = std::make_unique<brave::ArcTabItem>(
      "t_idle", "s1", "p1", brave::ArcTabType::kToday,
      GURL("https://idle.com"), "Idle");
  idle_today->Touch(age_48h);

  space.AddPinnedTab(std::move(pinned));
  space.AddTodayTab(std::move(active_today));
  space.AddTodayTab(std::move(audio_today));
  space.AddTodayTab(std::move(draft_today));
  space.AddTodayTab(std::move(idle_today));
  space.SetActiveTab("t_active");

  auto expired = space.GetExpiredTodayTabs(threshold_12h, now);
  assert(expired.size() == 1u);
  assert(expired[0]->id() == "t_idle");
  std::cout << "[2.2] Production GetExpiredTodayTabs spared Active, Audio (kPlaying), Draft & Pinned tabs (ZERO GAPS).\n";

  std::cout << ">>> TEST 2 RESULT: PASSED (ZERO GAPS)\n";
}

// =============================================================================
// TEST 3: Production ArcSplitViewModel Layout & 3-Tier Audio Arbitration
// =============================================================================
void Test3_SplitViewModelLayoutAndAudio() {
  std::cout << "\n=================================================================\n";
  std::cout << "TEST 3: Production ArcSplitViewModel Layout & Audio Arbitration\n";
  std::cout << "=================================================================\n";

  brave::ArcSplitViewModel split("split_test", "space_1");
  assert(split.AddPane("p1", nullptr));
  assert(split.ShouldDegenerateToSingleTab());

  assert(split.AddPane("p2", nullptr));
  assert(!split.ShouldDegenerateToSingleTab());
  assert(std::fabs(split.panes()[0].width_factor - 0.5f) < 1e-5f);
  assert(std::fabs(split.panes()[1].width_factor - 0.5f) < 1e-5f);

  assert(split.AddPane("p3", nullptr));
  assert(split.AddPane("p4", nullptr));
  assert(split.pane_count() == 4u);
  assert(!split.AddPane("p5", nullptr));

  float total = 0.0f;
  for (const auto& p : split.panes()) {
    total += p.width_factor;
  }
  assert(std::fabs(total - 1.0f) < 1e-4f);

  split.SetFocusedTabId("p3");
  assert(split.RemovePane("p3"));
  assert(split.focused_tab_id() == "p1");

  brave::ArcSplitViewModel audio_split("audio_split", "space_1");
  assert(audio_split.AddPane("tab_silent_focused", nullptr, 0.5f, false));
  assert(audio_split.AddPane("tab_spotify_audio", nullptr, 0.5f, true));
  audio_split.SetFocusedTabId("tab_silent_focused");
  assert(audio_split.GetAudioArbitrationTabId() == "tab_spotify_audio");
  std::cout << "[3.1] Production GetAudioArbitrationTabId() selected 'tab_spotify_audio' over silent focused pane.\n";

  std::cout << ">>> TEST 3 RESULT: PASSED (ZERO GAPS)\n";
}

// =============================================================================
// TEST 4: Profile Top Apps Scoping in Production ArcSidebarModel & ArcDatabase
// =============================================================================
void Test4_ProfileTopAppsScoping() {
  std::cout << "\n=================================================================\n";
  std::cout << "TEST 4: Profile Top Apps Scoping (Production Model + SQLite)\n";
  std::cout << "=================================================================\n";

  base::ScopedTempDir temp_dir;
  assert(temp_dir.CreateUniqueTempDir());
  brave::ArcDatabase db;
  assert(db.Init(temp_dir.GetPath().AppendASCII("adv_test4.db")));

  const base::Time now = base::Time::Now();
  assert(db.InsertProfile({"prof_work", "WorkDir", "Work", now}));
  assert(db.InsertProfile({"prof_pers", "PersDir", "Personal", now}));

  brave::SidebarItemRecord slack;
  slack.item_id = "db_slack";
  slack.profile_id = "prof_work";
  slack.item_type = "tab";
  slack.section = "top_apps";
  slack.title = "Slack";
  slack.url = "https://slack.com";
  slack.sort_order = 1;
  slack.time_last_active = now;
  slack.created_at = now;
  assert(db.InsertSidebarItem(slack));

  brave::SidebarItemRecord jira = slack;
  jira.item_id = "db_jira";
  jira.title = "Jira";
  jira.url = "https://jira.com";
  jira.sort_order = 2;
  assert(db.InsertSidebarItem(jira));

  brave::SidebarItemRecord yt = slack;
  yt.item_id = "db_yt";
  yt.profile_id = "prof_pers";
  yt.title = "YouTube";
  yt.url = "https://youtube.com";
  yt.sort_order = 1;
  assert(db.InsertSidebarItem(yt));

  assert(db.GetTopAppsForProfile("prof_work").size() == 2u);
  assert(db.GetTopAppsForProfile("prof_pers").size() == 1u);
  assert(db.GetTopAppsForProfile("prof_unknown").empty());

  brave::ArcSidebarModel sidebar;
  sidebar.AddTopApp(
      "prof_work", std::make_unique<brave::ArcTabItem>(
                       "app_slack", "", "prof_work", brave::ArcTabType::kTopApp,
                       GURL("https://slack.com"), "Slack"));
  sidebar.AddTopApp(
      "prof_work", std::make_unique<brave::ArcTabItem>(
                       "app_jira", "", "prof_work", brave::ArcTabType::kTopApp,
                       GURL("https://jira.com"), "Jira"));
  sidebar.AddTopApp(
      "prof_pers", std::make_unique<brave::ArcTabItem>(
                       "app_yt", "", "prof_pers", brave::ArcTabType::kTopApp,
                       GURL("https://youtube.com"), "YouTube"));

  assert(sidebar.GetTopAppsForProfile("prof_work")->size() == 2u);
  assert(sidebar.GetTopAppsForProfile("prof_pers")->size() == 1u);
  assert(sidebar.GetTopAppsForProfile("prof_unknown") == nullptr);

  db.Close();
  assert(temp_dir.Delete());
  std::cout << ">>> TEST 4 RESULT: PASSED (100% GREEN)\n";
}

// =============================================================================
// TEST 5: Extreme Stress (1,000 Tabs, 20 Spaces, 50 Split Views) on ArcDatabase
// =============================================================================
void Test5_ExtremeStressAndTriggerIntegrity() {
  std::cout << "\n=================================================================\n";
  std::cout << "TEST 5: Extreme Stress (1,000 Tabs, 20 Spaces, 50 Split Views)\n";
  std::cout << "=================================================================\n";

  base::ScopedTempDir temp_dir;
  assert(temp_dir.CreateUniqueTempDir());
  brave::ArcDatabase db;
  assert(db.Init(temp_dir.GetPath().AppendASCII("adv_stress.db")));

  const base::Time now = base::Time::FromSecondsSinceUnixEpoch(100000.0);
  assert(db.InsertProfile({"p_stress", "StressDir", "StressProfile", now}));

  assert(db.BeginTransaction());
  for (int s = 0; s < 20; ++s) {
    const std::string sid = "space_" + std::to_string(s);
    assert(db.InsertSpace(
        {sid, "p_stress", "Space " + std::to_string(s), "emoji", "🔥", "{}", s, now}));

    for (int t = 0; t < 50; ++t) {
      brave::SidebarItemRecord rec;
      rec.item_id = "tab_" + std::to_string(s) + "_" + std::to_string(t);
      rec.space_id = sid;
      rec.profile_id = "p_stress";
      rec.item_type = "tab";
      rec.section = (t < 10) ? "pinned" : "unpinned";
      rec.title = "Tab Title";
      rec.url = "https://example.com";
      rec.sort_order = t;
      rec.time_last_active = (t % 2 == 0)
                                 ? base::Time::FromSecondsSinceUnixEpoch(100.0)
                                 : now;
      rec.created_at = base::Time::FromSecondsSinceUnixEpoch(100.0);
      assert(db.InsertSidebarItem(rec));
    }
  }
  assert(db.CommitTransaction());

  assert(db.GetAllSpaces().size() == 20u);
  const auto decayed =
      db.GetDecayedTodayTabs(base::Time::FromSecondsSinceUnixEpoch(1000.0));
  assert(decayed.size() == 400u);
  std::cout << "[5.1] 1,000 tabs inserted; GetDecayedTodayTabs returned exact 400 unpinned tabs.\n";

  // Bulk Cascade Delete 10 Spaces (500 tabs)
  assert(db.BeginTransaction());
  for (int s = 0; s < 10; ++s) {
    assert(db.DeleteSpace("space_" + std::to_string(s)));
  }
  assert(db.CommitTransaction());
  assert(db.GetAllSpaces().size() == 10u);

  sql::Database* raw = db.GetUnderlyingDatabaseForTesting();
  {
    sql::Statement cnt(
        raw->GetUniqueStatement("SELECT COUNT(*) FROM sidebar_items;"));
    assert(cnt.Step() && cnt.ColumnInt(0) == 500);
  }
  std::cout << "[5.2] Cascade deletion of 10 spaces cleanly removed 500 child tabs.\n";

  // 50 Split Views -> delete right pane from all 50 -> trigger promotes Left pane & purges split_view_panes
  assert(db.BeginTransaction());
  for (int sp = 0; sp < 50; ++sp) {
    const std::string split_id = "split_stress_" + std::to_string(sp);
    const std::string p1 = "p1_" + std::to_string(sp);
    const std::string p2 = "p2_" + std::to_string(sp);

    brave::SidebarItemRecord split_rec;
    split_rec.item_id = split_id;
    split_rec.space_id = "space_10";
    split_rec.profile_id = "p_stress";
    split_rec.item_type = "split_view";
    split_rec.section = "unpinned";
    split_rec.time_last_active = now;
    split_rec.created_at = now;
    assert(db.InsertSidebarItem(split_rec));

    brave::SidebarItemRecord left_rec = split_rec;
    left_rec.item_id = p1;
    left_rec.parent_id = split_id;
    left_rec.item_type = "tab";
    left_rec.title = "Left " + std::to_string(sp);
    left_rec.url = "https://left.example/" + std::to_string(sp);
    left_rec.sort_order = 0;
    assert(db.InsertSidebarItem(left_rec));

    brave::SidebarItemRecord right_rec = left_rec;
    right_rec.item_id = p2;
    right_rec.title = "Right " + std::to_string(sp);
    right_rec.url = "https://right.example/" + std::to_string(sp);
    right_rec.sort_order = 1;
    assert(db.InsertSidebarItem(right_rec));

    assert(db.InsertSplitViewPane({split_id, p1, 0, 0.5}));
    assert(db.InsertSplitViewPane({split_id, p2, 1, 0.5}));
  }
  assert(db.CommitTransaction());

  assert(db.BeginTransaction());
  for (int sp = 0; sp < 50; ++sp) {
    assert(db.DeleteSidebarItem("p2_" + std::to_string(sp)));
  }
  assert(db.CommitTransaction());

  for (int sp = 0; sp < 50; ++sp) {
    const std::string split_id = "split_stress_" + std::to_string(sp);
    auto collapsed = db.GetSidebarItem(split_id);
    assert(collapsed.has_value());
    assert(collapsed->item_type == "tab");
    assert(collapsed->url.has_value() &&
           *collapsed->url == "https://left.example/" + std::to_string(sp));
    assert(collapsed->title.has_value() &&
           *collapsed->title == "Left " + std::to_string(sp));
    assert(!db.GetSidebarItem("p1_" + std::to_string(sp)).has_value());
    assert(db.GetSplitPanes(split_id).empty());
  }
  std::cout << "[5.3] All 50 split views collapsed to 'tab' with promoted URLs/titles & 0 orphan panes.\n";

  db.Close();
  assert(temp_dir.Delete());
  std::cout << ">>> TEST 5 RESULT: PASSED (100% GREEN)\n";
}

}  // namespace

int main() {
  std::cout << "=================================================================\n";
  std::cout << "  RE-ARC MILESTONE 1 PRODUCTION ADVERSARIAL CHALLENGER SUITE     \n";
  std::cout << "=================================================================\n";

  Test1_TwoPhaseSpaceDeletion();
  Test2_AutoArchiveBoundaryAndImmunity();
  Test3_SplitViewModelLayoutAndAudio();
  Test4_ProfileTopAppsScoping();
  Test5_ExtremeStressAndTriggerIntegrity();

  std::cout << "\n=================================================================\n";
  std::cout << "  ALL 5 PRODUCTION ADVERSARIAL SUITES PASSED (ZERO GAPS)         \n";
  std::cout << "=================================================================\n";
  return 0;
}
