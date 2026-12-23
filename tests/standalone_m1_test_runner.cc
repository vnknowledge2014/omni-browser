// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Re-Arc Milestone 1 Production-Linked Standalone Verification Runner
// Links directly against all production C++ sources in src/brave/components/arc/
// and system libsqlite3. Zero duplicated mock model classes.

#include <cassert>
#include <cmath>
#include <fstream>
#include <iostream>
#include <memory>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "base/files/scoped_temp_dir.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "base/time/time.h"
#include "brave/components/arc/model/arc_sidebar_model.h"
#include "brave/components/arc/model/arc_space_model.h"
#include "brave/components/arc/model/arc_split_view_model.h"
#include "brave/components/arc/model/arc_tab_item.h"
#include "brave/components/arc/model/arc_tab_user_data.h"
#include "brave/components/arc/model/space_tab_model_coordinator.h"
#include "brave/components/arc/storage/arc_database.h"
#include "brave/components/arc/storage/arc_database_constants.h"
#include "brave/components/arc/storage/arc_storage_service.h"
#include "content/public/browser/web_contents.h"
#include "sql/statement.h"

class Profile {};
class Browser {};

namespace {

std::string ReadWholeFile(const std::string& rel_path) {
  std::ifstream in(rel_path);
  assert(in.is_open());
  std::ostringstream ss;
  ss << in.rdbuf();
  return ss.str();
}

class VerificationCloseDelegate : public brave::TabCloseDelegate {
 public:
  void CanCloseTab(brave::ArcTabItem* tab,
                   base::OnceCallback<void(bool)> callback) override {
    if (!user_confirms_dirty_ && tab->has_unsaved_draft()) {
      std::move(callback).Run(false);
      return;
    }
    std::move(callback).Run(true);
  }

  void CloseTab(brave::ArcTabItem* tab) override {
    closed_ids_.push_back(tab->id());
  }

  void set_user_confirms_dirty(bool confirm) { user_confirms_dirty_ = confirm; }
  const std::vector<std::string>& closed_ids() const { return closed_ids_; }

 private:
  bool user_confirms_dirty_ = false;
  std::vector<std::string> closed_ids_;
};

class VerificationCoordinatorObserver
    : public brave::ArcSpaceCoordinatorObserver {
 public:
  void OnProfileBrowserSwapRequested(const std::string& space_id,
                                     const std::string& old_profile_id,
                                     const std::string& new_profile_id,
                                     Browser* target_browser) override {
    swap_events++;
    last_space_id = space_id;
    last_old_profile = old_profile_id;
    last_new_profile = new_profile_id;
    last_browser = target_browser;
  }

  void OnSpaceDeletionCancelled(const std::string& space_id) override {
    cancelled_space_id = space_id;
  }

  int swap_events = 0;
  std::string last_space_id;
  std::string last_old_profile;
  std::string last_new_profile;
  Browser* last_browser = nullptr;
  std::string cancelled_space_id;
};

// =============================================================================
// SUITE 1: Production ArcDatabase (WAL, Foreign Keys, Triggers, Partial Index)
// =============================================================================
void RunSuite1_ProductionSQLiteEngine() {
  std::cout << "\n=================================================================\n";
  std::cout << "SUITE 1: Production ArcDatabase (WAL, FKs, Triggers & Cascades)\n";
  std::cout << "=================================================================\n";

  base::ScopedTempDir temp_dir;
  assert(temp_dir.CreateUniqueTempDir());
  base::FilePath db_path = temp_dir.GetPath().AppendASCII("arc_m1_suite1.db");

  brave::ArcDatabase db;
  assert(db.Init(db_path));
  assert(db.IsOpen());

  sql::Database* raw = db.GetUnderlyingDatabaseForTesting();
  {
    sql::Statement jstmt(raw->GetUniqueStatement("PRAGMA journal_mode;"));
    assert(jstmt.Step());
    assert(jstmt.ColumnString(0) == "wal");

    sql::Statement fkstmt(raw->GetUniqueStatement("PRAGMA foreign_keys;"));
    assert(fkstmt.Step());
    assert(fkstmt.ColumnInt(0) == 1);
  }
  std::cout << "[1.1] Real WAL mode and foreign_keys=1 verified on disk.\n";

  const base::Time now = base::Time::Now();
  assert(db.InsertProfile({"p1", "Default", "Personal Profile", now}));
  assert(db.InsertSpace({"s1", "p1", "Engineering", "emoji", "💻", "{}", 1, now}));
  assert(db.InsertSpace({"s2", "p1", "Design", "emoji", "🎨", "{}", 2, now}));
  assert(db.GetAllSpaces().size() == 2u);

  brave::WindowStateRecord win{"win1", "s1", "anchored", 320,
                               gfx::Rect(0, 0, 1440, 900)};
  assert(db.UpsertWindowState(win));

  brave::AirTrafficRuleRecord rule{"r1", "host", "github.com", "space", "s1", 1};
  assert(db.InsertAirTrafficRule(rule));

  // Split View with 2 child panes -> delete 1 pane -> trigger promotes surviving pane
  brave::SidebarItemRecord split;
  split.item_id = "split1";
  split.space_id = "s1";
  split.profile_id = "p1";
  split.item_type = "split_view";
  split.section = "pinned";
  split.time_last_active = now;
  split.created_at = now;
  assert(db.InsertSidebarItem(split));

  brave::SidebarItemRecord tab1 = split;
  tab1.item_id = "tab1";
  tab1.parent_id = "split1";
  tab1.item_type = "tab";
  tab1.title = "Editor";
  tab1.url = "https://github.com";
  tab1.saved_title = "GitHub";
  tab1.sort_order = 1;
  tab1.chromium_session_id = 101;
  assert(db.InsertSidebarItem(tab1));

  brave::SidebarItemRecord tab2 = tab1;
  tab2.item_id = "tab2";
  tab2.title = "Docs";
  tab2.url = "https://devdocs.io";
  tab2.saved_title = "Docs";
  tab2.sort_order = 2;
  tab2.chromium_session_id = 102;
  assert(db.InsertSidebarItem(tab2));

  assert(db.InsertSplitViewPane({"split1", "tab1", 0, 0.5}));
  assert(db.InsertSplitViewPane({"split1", "tab2", 1, 0.5}));
  assert(db.GetSplitPanes("split1").size() == 2u);

  assert(db.DeleteSidebarItem("tab2"));
  auto promoted = db.GetSidebarItem("split1");
  assert(promoted.has_value());
  assert(promoted->item_type == "tab");
  assert(promoted->url.has_value() && *promoted->url == "https://github.com");
  assert(promoted->title.has_value() && *promoted->title == "Editor");
  assert(promoted->saved_title.has_value() && *promoted->saved_title == "GitHub");
  assert(promoted->chromium_session_id.has_value() && *promoted->chromium_session_id == 101);
  assert(!db.GetSidebarItem("tab1").has_value());
  assert(db.GetSplitPanes("split1").empty());
  std::cout << "[1.2] trg_split_view_cleanup promoted surviving pane metadata & purged orphans.\n";

  // Delete Space s1 -> CASCADE on sidebar_items & SET NULL on window_states/air_traffic_rules
  assert(db.DeleteSpace("s1"));
  assert(db.GetItemsForSpace("s1").empty());
  auto win_after = db.GetWindowState("win1");
  assert(win_after.has_value() && !win_after->focused_space_id.has_value());
  auto rules_after = db.GetAllAirTrafficRules();
  assert(rules_after.size() == 1u && !rules_after[0].target_space_id.has_value());
  std::cout << "[1.3] Foreign key ON DELETE CASCADE & ON DELETE SET NULL verified.\n";

  // Verify partial index query plan uses idx_items_unpinned_decay
  {
    sql::Statement plan_stmt(raw->GetUniqueStatement(
        "EXPLAIN QUERY PLAN SELECT item_id FROM sidebar_items "
        "WHERE section = 'unpinned' AND time_last_active < 1000.0;"));
    bool used_partial_idx = false;
    while (plan_stmt.Step()) {
      for (int col = 0; col < 4; ++col) {
        if (plan_stmt.ColumnString(col).find("idx_items_unpinned_decay") !=
            std::string::npos) {
          used_partial_idx = true;
        }
      }
    }
    assert(used_partial_idx);
  }
  std::cout << "[1.4] EXPLAIN QUERY PLAN confirmed idx_items_unpinned_decay usage.\n";

  db.Close();
  assert(temp_dir.Delete());
  std::cout << ">>> SUITE 1 RESULT: ALL TESTS PASSED (100% GREEN)\n";
}

// =============================================================================
// SUITE 2: Production Reactive Domain Models
// =============================================================================
void RunSuite2_ProductionDomainModels() {
  std::cout << "\n=================================================================\n";
  std::cout << "SUITE 2: Production Reactive Domain Models\n";
  std::cout << "=================================================================\n";

  brave::ArcSpaceModel space("space-1", "prof-1", "Engineering", "emoji", "💻",
                             "{}", 0);
  auto tab = std::make_unique<brave::ArcTabItem>(
      "t_today", "space-1", "prof-1", brave::ArcTabType::kToday,
      GURL("https://brave.com"), "Brave");
  space.AddTodayTab(std::move(tab));
  assert(space.today_tabs().size() == 1u);
  assert(space.PinTab("t_today"));
  assert(space.pinned_items().size() == 1u && space.today_tabs().empty());
  assert(space.UnpinTab("t_today"));
  assert(space.today_tabs().size() == 1u && space.pinned_items().empty());
  std::cout << "[2.1] ArcSpaceModel Pin/Unpin transitions verified.\n";

  brave::ArcSplitViewModel split("split-1", "space-1");
  assert(split.AddPane("p1", nullptr));
  assert(split.AddPane("p2", nullptr));
  assert(split.pane_count() == 2u);
  assert(std::fabs(split.panes()[0].width_factor - 0.5f) < 1e-5f);
  assert(std::fabs(split.panes()[1].width_factor - 0.5f) < 1e-5f);
  split.SetPaneAudible("p2", true);
  assert(split.IsPaneAudible("p2"));
  split.SetFocusedTabId("p1");
  assert(split.GetAudioArbitrationTabId() == "p2");
  assert(split.RemovePane("p2"));
  assert(split.ShouldDegenerateToSingleTab());
  std::cout << "[2.2] ArcSplitViewModel 50%/50% allocation, audio arbitration & collapse verified.\n";

  brave::ArcSidebarModel sidebar;
  sidebar.SetSidebarWidth(50);
  assert(sidebar.sidebar_width() == 180);
  sidebar.SetSidebarWidth(900);
  assert(sidebar.sidebar_width() == 500);
  sidebar.AddTopApp(
      "prof-1", std::make_unique<brave::ArcTabItem>(
                    "app1", "space-1", "prof-1", brave::ArcTabType::kTopApp,
                    GURL("https://slack.com"), "Slack"));
  assert(sidebar.GetTopAppsForProfile("prof-1") != nullptr);
  assert(sidebar.GetTopAppsForProfile("prof-2") == nullptr);
  std::cout << "[2.3] ArcSidebarModel width clamping & Profile Top Apps isolation verified.\n";

  std::cout << ">>> SUITE 2 RESULT: ALL TESTS PASSED (100% GREEN)\n";
}

// =============================================================================
// SUITE 3: Production SpaceTabModelCoordinator & Async ArcStorageService
// =============================================================================
void RunSuite3_ProductionCoordinatorAndStorage() {
  std::cout << "\n=================================================================\n";
  std::cout << "SUITE 3: SpaceTabModelCoordinator & Async ArcStorageService\n";
  std::cout << "=================================================================\n";

  base::ScopedTempDir temp_dir;
  assert(temp_dir.CreateUniqueTempDir());
  base::FilePath db_path = temp_dir.GetPath().AppendASCII("arc_m1_suite3.db");

  auto bg_runner = base::CreateBackgroundSequencedTaskRunner();
  assert(bg_runner->worker_thread_id() != std::this_thread::get_id());
  auto storage = std::make_unique<brave::ArcStorageService>(db_path, bg_runner);

  const base::Time now = base::Time::Now();
  storage->InsertProfile({"p1", "Default", "Main", now}, base::DoNothing());
  storage->InsertSpace(
      {"s_coord", "p1", "Research", "emoji", "🔬", "{}", 0, now},
      base::DoNothing());
  storage->InsertSpace(
      {"s_fallback", "p1", "Fallback", "emoji", "🏠", "{}", 1, now},
      base::DoNothing());

  brave::ArcSidebarModel sidebar;
  auto space = std::make_unique<brave::ArcSpaceModel>(
      "s_coord", "p1", "Research", "emoji", "🔬", "{}", 0);

  auto t_active = std::make_unique<brave::ArcTabItem>(
      "t_active", "s_coord", "p1", brave::ArcTabType::kToday,
      GURL("https://active.com"), "Active");
  t_active->Touch(now - base::Hours(24));

  auto t_audio = std::make_unique<brave::ArcTabItem>(
      "t_audio", "s_coord", "p1", brave::ArcTabType::kToday,
      GURL("https://music.com"), "Music");
  t_audio->Touch(now - base::Hours(24));
  t_audio->set_mute_status(brave::ArcMuteStatus::kPlaying);

  auto t_dirty = std::make_unique<brave::ArcTabItem>(
      "t_dirty", "s_coord", "p1", brave::ArcTabType::kToday,
      GURL("https://docs.google.com"), "Dirty Doc");
  t_dirty->Touch(now - base::Hours(24));
  t_dirty->set_has_unsaved_draft(true);

  auto t_expired = std::make_unique<brave::ArcTabItem>(
      "t_expired", "s_coord", "p1", brave::ArcTabType::kToday,
      GURL("https://old.com"), "Expired");
  t_expired->Touch(now - base::Hours(15));

  space->AddTodayTab(std::move(t_active));
  space->AddTodayTab(std::move(t_audio));
  space->AddTodayTab(std::move(t_dirty));
  space->AddTodayTab(std::move(t_expired));
  space->SetActiveTab("t_active");

  sidebar.AddSpace(std::move(space));
  sidebar.AddSpace(std::make_unique<brave::ArcSpaceModel>(
      "s_fallback", "p1", "Fallback", "emoji", "🏠", "{}", 1));
  sidebar.SetActiveSpace("s_coord");

  VerificationCloseDelegate close_delegate;
  brave::SpaceTabModelCoordinator coordinator(&sidebar, storage.get());
  coordinator.SetTabCloseDelegate(&close_delegate);

  VerificationCoordinatorObserver obs;
  coordinator.AddObserver(&obs);

  // 3.1 Auto-Archive Engine: archives ONLY t_expired; spares active, audio, and dirty tabs
  const size_t archived_count =
      coordinator.ArchiveInactiveTodayTabs(base::Hours(12), now);
  assert(archived_count == 1u);
  assert(close_delegate.closed_ids().size() == 1u);
  assert(close_delegate.closed_ids()[0] == "t_expired");
  assert(sidebar.GetSpace("s_coord")->today_tabs().size() == 3u);

  std::vector<brave::ArchivedItemRecord> archived_records;
  {
    base::RunLoop loop;
    storage->GetArchivedItemsForSpace(
        "s_coord", 10, 0,
        base::BindOnce(
            [](std::vector<brave::ArchivedItemRecord>* out,
               base::OnceClosure quit,
               std::vector<brave::ArchivedItemRecord> items) {
              *out = std::move(items);
              std::move(quit).Run();
            },
            &archived_records, loop.QuitClosure()));
    loop.Run();
  }
  assert(archived_records.size() == 1u);
  assert(archived_records[0].item_id == "t_expired");

  // 1-Click Archive Recovery
  brave::ArcTabItem* restored =
      coordinator.RestoreArchivedTab(archived_records[0]);
  assert(restored != nullptr && restored->id() == "t_expired");
  assert(sidebar.GetSpace("s_coord")->today_tabs().size() == 4u);
  std::cout << "[3.1] Auto-Archive 4-tier immunity, async SQLite archive & 1-click restore verified.\n";

  // 3.2 Two-Phase Space Deletion — Scenario A: beforeunload veto on t_dirty
  close_delegate.set_user_confirms_dirty(false);
  bool deleted_phase1 = true;
  coordinator.RequestCloseSpace(
      "s_coord", base::BindOnce([](bool* out, bool ok) { *out = ok; },
                                &deleted_phase1));
  assert(!deleted_phase1);
  assert(obs.cancelled_space_id == "s_coord");
  assert(sidebar.GetSpace("s_coord") != nullptr);
  assert(sidebar.active_space_id() == "s_coord");
  std::cout << "[3.2] Two-Phase Space Deletion Phase 1 veto preserved SQLite & memory state.\n";

  // 3.3 Two-Phase Space Deletion — Scenario B: user confirms close
  close_delegate.set_user_confirms_dirty(true);
  bool deleted_phase2 = false;
  coordinator.RequestCloseSpace(
      "s_coord", base::BindOnce([](bool* out, bool ok) { *out = ok; },
                                &deleted_phase2));
  assert(deleted_phase2);
  assert(sidebar.GetSpace("s_coord") == nullptr);
  assert(sidebar.active_space_id() == "s_fallback");

  std::vector<brave::SpaceRecord> remaining_spaces;
  {
    base::RunLoop loop;
    storage->GetAllSpaces(base::BindOnce(
        [](std::vector<brave::SpaceRecord>* out, base::OnceClosure quit,
           std::vector<brave::SpaceRecord> spaces) {
          *out = std::move(spaces);
          std::move(quit).Run();
        },
        &remaining_spaces, loop.QuitClosure()));
    loop.Run();
  }
  assert(remaining_spaces.size() == 1u);
  assert(remaining_spaces[0].space_id == "s_fallback");
  std::cout << "[3.3] Two-Phase Space Deletion Phase 2 committed on background DB thread.\n";

  storage.reset();
  bg_runner->Shutdown();
  assert(temp_dir.Delete());
  std::cout << ">>> SUITE 3 RESULT: ALL TESTS PASSED (100% GREEN)\n";
}

// =============================================================================
// SUITE 4: Programmatic Architecture, Schema & Legal Compliance Contracts
// =============================================================================
void RunSuite4_ProgrammaticArchitectureCompliance() {
  std::cout << "\n=================================================================\n";
  std::cout << "SUITE 4: Programmatic Architecture, Schema & Legal Contracts\n";
  std::cout << "=================================================================\n";

  base::ScopedTempDir temp_dir;
  assert(temp_dir.CreateUniqueTempDir());
  base::FilePath db_path = temp_dir.GetPath().AppendASCII("arc_m1_suite4.db");

  // Contract 4.1: Multi-Browser Profile Isolation & Window Focus Persistence
  auto bg_runner = base::CreateBackgroundSequencedTaskRunner();
  auto storage = std::make_unique<brave::ArcStorageService>(db_path, bg_runner);

  storage->InsertProfile({"prof_a", "Default", "Personal", base::Time::Now()},
                         base::DoNothing());
  storage->InsertProfile({"prof_b", "Profile 1", "Work", base::Time::Now()},
                         base::DoNothing());
  storage->InsertSpace(
      {"space_a", "prof_a", "Home", "emoji", "🏠", "{}", 0, base::Time::Now()},
      base::DoNothing());
  storage->InsertSpace(
      {"space_b", "prof_b", "Corp", "emoji", "🏢", "{}", 1, base::Time::Now()},
      base::DoNothing());

  brave::ArcSidebarModel sidebar;
  sidebar.AddSpace(std::make_unique<brave::ArcSpaceModel>(
      "space_a", "prof_a", "Home", "emoji", "🏠", "{}", 0));
  sidebar.AddSpace(std::make_unique<brave::ArcSpaceModel>(
      "space_b", "prof_b", "Corp", "emoji", "🏢", "{}", 1));
  sidebar.SetActiveSpace("space_a");

  brave::SpaceTabModelCoordinator coordinator(&sidebar, storage.get());
  coordinator.set_window_id("win_main");
  VerificationCoordinatorObserver obs;
  coordinator.AddObserver(&obs);

  Profile p_a;
  Profile p_b;
  Browser b_a;
  Browser b_b;
  coordinator.RegisterBrowserForProfile(&p_a, &b_a, "prof_a");
  coordinator.RegisterBrowserForProfile(&p_b, &b_b, "prof_b");

  coordinator.ActivateSpace("space_b");
  assert(obs.swap_events == 1);
  assert(obs.last_old_profile == "prof_a");
  assert(obs.last_new_profile == "prof_b");
  assert(obs.last_browser == &b_b);

  absl::optional<brave::WindowStateRecord> persisted_win;
  {
    base::RunLoop loop;
    storage->GetWindowState(
        "win_main",
        base::BindOnce(
            [](absl::optional<brave::WindowStateRecord>* out,
               base::OnceClosure quit,
               absl::optional<brave::WindowStateRecord> state) {
              *out = std::move(state);
              std::move(quit).Run();
            },
            &persisted_win, loop.QuitClosure()));
    loop.Run();
  }
  assert(persisted_win.has_value());
  assert(persisted_win->focused_space_id.has_value() &&
         *persisted_win->focused_space_id == "space_b");
  storage.reset();
  bg_runner->Shutdown();
  std::cout << "[4.1] Contract 1: Multi-Browser Profile swap & window_states persistence asserted.\n";

  // Contract 4.2: ArcSpaceModel::CollapseDegenerateSplitView end-to-end
  brave::ArcSpaceModel* space_b = sidebar.GetSpace("space_b");
  space_b->AddTodayTab(std::make_unique<brave::ArcTabItem>(
      "sv_1", "space_b", "prof_b", brave::ArcTabType::kToday, GURL(),
      "Split Container"));
  space_b->AddTodayTab(std::make_unique<brave::ArcTabItem>(
      "pane_left", "space_b", "prof_b", brave::ArcTabType::kToday,
      GURL("https://left.dev"), "Left"));
  space_b->AddTodayTab(std::make_unique<brave::ArcTabItem>(
      "pane_right", "space_b", "prof_b", brave::ArcTabType::kToday,
      GURL("https://right.dev"), "Right"));
  brave::ArcSplitViewModel* sv = space_b->CreateSplitView("sv_1");
  assert(sv != nullptr);
  assert(sv->AddPane("pane_left", nullptr));
  assert(sv->AddPane("pane_right", nullptr));
  assert(space_b->FindSplitView("sv_1")->RemovePane("pane_right"));
  assert(space_b->CollapseDegenerateSplitView("sv_1"));
  assert(space_b->FindSplitView("sv_1") == nullptr);
  assert(space_b->FindTab("sv_1") != nullptr);
  assert(space_b->FindTab("sv_1")->url() == GURL("https://left.dev"));
  assert(space_b->FindTab("pane_left") == nullptr);
  std::cout << "[4.2] Contract 2: CollapseDegenerateSplitView end-to-end invariant asserted.\n";

  // Contract 4.3: SQLite sqlite_master inspection for all 7 tables, 5 indexes & trigger
  brave::ArcDatabase inspect_db;
  assert(inspect_db.Init(db_path));
  sql::Database* raw = inspect_db.GetUnderlyingDatabaseForTesting();
  const std::vector<const char*> required_tables = {
      "profiles",         "spaces",            "sidebar_items",
      "split_view_panes", "archived_items",    "air_traffic_rules",
      "window_states"};
  for (const char* tbl : required_tables) {
    assert(raw->DoesTableExist(tbl));
  }
  const std::vector<const char*> required_indexes = {
      "idx_items_space_sec", "idx_items_parent", "idx_items_unpinned_decay",
      "idx_archive_search", "idx_routing_sort"};
  for (const char* idx : required_indexes) {
    sql::Statement s(raw->GetUniqueStatement(
        "SELECT 1 FROM sqlite_master WHERE type='index' AND name=?;"));
    s.BindString(0, idx);
    assert(s.Step());
  }
  {
    sql::Statement trg(raw->GetUniqueStatement(
        "SELECT 1 FROM sqlite_master WHERE type='trigger' AND "
        "name='trg_split_view_cleanup';"));
    assert(trg.Step());
  }
  inspect_db.Close();
  assert(temp_dir.Delete());
  std::cout << "[4.3] Contract 3: All 7 tables, 5 indexes & trg_split_view_cleanup asserted in sqlite_master.\n";

  // Contract 4.4: Legal Framework & Build Configuration File Assertions
  const std::string license_txt = ReadWholeFile("LICENSE");
  assert(license_txt.find("Apache License") != std::string::npos);
  assert(license_txt.find("Version 2.0") != std::string::npos);

  const std::string cla_txt = ReadWholeFile("CLA.md");
  assert(cla_txt.find("imputnet/helium") != std::string::npos);

  const std::string trademarks_txt = ReadWholeFile("TRADEMARKS.md");
  assert(!trademarks_txt.empty());

  const std::string args_gn = ReadWholeFile("build_config/args.gn");
  assert(args_gn.find("is_official_build = true") != std::string::npos);
  assert(args_gn.find("chrome_pgo_phase = 2") != std::string::npos);
  assert(args_gn.find("use_thin_lto = true") != std::string::npos);
  assert(args_gn.find("is_brave_origin_branded = false") != std::string::npos);
  assert(args_gn.find("enable_widevine = true") != std::string::npos);
  assert(args_gn.find("is_component_ffmpeg = true") != std::string::npos);
  assert(args_gn.find("safe_browsing_mode = 1") != std::string::npos);
  assert(args_gn.find("enable_brave_wallet = false") != std::string::npos);
  assert(args_gn.find("enable_brave_rewards = false") != std::string::npos);
  assert(args_gn.find("enable_ai_chat = false") != std::string::npos);
  assert(args_gn.find("enable_brave_vpn = false") != std::string::npos);
  assert(args_gn.find("enable_tor = false") != std::string::npos);
  assert(args_gn.find("cc_wrapper = \"sccache\"") != std::string::npos);
  std::cout << "[4.4] Contract 4: Model B Dual-Licensing, Clean-Room CLA & ADR-001 GN flags asserted.\n";

  std::cout << ">>> SUITE 4 RESULT: ALL CONTRACTS PROGRAMMATICALLY VERIFIED (100% GREEN)\n";
}

}  // namespace

int main() {
  std::cout << "=================================================================\n";
  std::cout << "  RE-ARC MILESTONE 1 PRODUCTION-LINKED VERIFICATION HARNESS      \n";
  std::cout << "=================================================================\n";

  RunSuite1_ProductionSQLiteEngine();
  RunSuite2_ProductionDomainModels();
  RunSuite3_ProductionCoordinatorAndStorage();
  RunSuite4_ProgrammaticArchitectureCompliance();

  std::cout << "\n=================================================================\n";
  std::cout << "  ALL 4 PRODUCTION VERIFICATION SUITES PASSED (100% GREEN)       \n";
  std::cout << "=================================================================\n";
  return 0;
}
