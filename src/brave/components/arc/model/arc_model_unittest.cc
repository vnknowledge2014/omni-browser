// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "base/files/scoped_temp_dir.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "brave/components/arc/model/arc_sidebar_model.h"
#include "brave/components/arc/model/arc_space_model.h"
#include "brave/components/arc/model/arc_split_view_model.h"
#include "brave/components/arc/model/arc_tab_item.h"
#include "brave/components/arc/model/arc_tab_user_data.h"
#include "brave/components/arc/model/space_tab_model_coordinator.h"
#include "brave/components/arc/storage/arc_storage_service.h"
#include "content/public/browser/web_contents.h"
#include "testing/gtest/include/gtest/gtest.h"

class Profile {};
class Browser {};

namespace brave {

namespace {

class MockSidebarObserver : public ArcSidebarModelObserver {
 public:
  void OnSpaceAdded(ArcSidebarModel* /*model*/,
                    ArcSpaceModel* /*space*/,
                    size_t /*index*/) override {
    spaces_added++;
  }
  void OnSpaceRemoved(ArcSidebarModel* /*model*/,
                      const std::string& /*space_id*/) override {
    spaces_removed++;
  }
  void OnActiveSpaceChanged(ArcSidebarModel* /*model*/,
                            const std::string& /*old_id*/,
                            const std::string& new_id) override {
    active_space_switches++;
    last_active_space = new_id;
  }
  void OnTopAppsChanged(ArcSidebarModel* /*model*/,
                        const std::string& /*profile_id*/) override {
    top_apps_changed++;
  }
  void OnTodayTabsArchived(ArcSidebarModel* /*model*/,
                           const std::string& /*space_id*/,
                           size_t count) override {
    archived_tabs_count += count;
  }

  int spaces_added = 0;
  int spaces_removed = 0;
  int active_space_switches = 0;
  int top_apps_changed = 0;
  size_t archived_tabs_count = 0;
  std::string last_active_space;
};

class MockCoordinatorObserver : public ArcSpaceCoordinatorObserver {
 public:
  void OnProfileBrowserSwapRequested(const std::string& space_id,
                                     const std::string& old_profile_id,
                                     const std::string& new_profile_id,
                                     Browser* target_browser) override {
    swap_count++;
    last_space_id = space_id;
    last_old_profile = old_profile_id;
    last_new_profile = new_profile_id;
    last_browser = target_browser;
  }

  void OnSpaceDeletionCancelled(const std::string& space_id) override {
    cancelled_spaces.push_back(space_id);
  }

  int swap_count = 0;
  std::string last_space_id;
  std::string last_old_profile;
  std::string last_new_profile;
  Browser* last_browser = nullptr;
  std::vector<std::string> cancelled_spaces;
};

class MockTabCloseDelegate : public TabCloseDelegate {
 public:
  void CanCloseTab(ArcTabItem* tab,
                   base::OnceCallback<void(bool)> callback) override {
    checked_tabs.push_back(tab->id());
    if (!allow_dirty_close && tab->has_unsaved_draft()) {
      std::move(callback).Run(false);
      return;
    }
    std::move(callback).Run(true);
  }

  void CloseTab(ArcTabItem* tab) override { closed_tabs.push_back(tab->id()); }

  bool allow_dirty_close = false;
  std::vector<std::string> checked_tabs;
  std::vector<std::string> closed_tabs;
};

}  // namespace

TEST(ArcModelTest, SpaceCreationAndMetadataMutation) {
  ArcSpaceModel space("space-1", "prof-1", "Engineering", "emoji", "💻", "{}",
                      0);
  EXPECT_EQ(space.title(), "Engineering");
  EXPECT_EQ(space.icon_value(), "💻");

  space.SetTitle("Core Eng");
  EXPECT_EQ(space.title(), "Core Eng");

  space.SetIcon("emoji", "🚀");
  EXPECT_EQ(space.icon_value(), "🚀");
}

TEST(ArcModelTest, TodayTabCreationAndPinning) {
  ArcSpaceModel space("space-1", "prof-1", "Work", "emoji", "💻", "{}", 0);

  auto tab = std::make_unique<ArcTabItem>(
      "t1", "space-1", "prof-1", ArcTabType::kToday, GURL("https://github.com"),
      "GitHub");
  space.AddTodayTab(std::move(tab));

  EXPECT_EQ(space.today_tabs().size(), 1u);
  EXPECT_EQ(space.pinned_items().size(), 0u);

  EXPECT_TRUE(space.PinTab("t1"));
  EXPECT_EQ(space.today_tabs().size(), 0u);
  EXPECT_EQ(space.pinned_items().size(), 1u);
  EXPECT_EQ(space.pinned_items()[0]->type(), ArcTabType::kPinned);

  EXPECT_TRUE(space.UnpinTab("t1"));
  EXPECT_EQ(space.today_tabs().size(), 1u);
  EXPECT_EQ(space.pinned_items().size(), 0u);
  EXPECT_EQ(space.today_tabs()[0]->type(), ArcTabType::kToday);
}

TEST(ArcModelTest, ProfileTopAppsPersistence) {
  ArcSidebarModel sidebar;
  MockSidebarObserver observer;
  sidebar.AddObserver(&observer);

  auto space_work = std::make_unique<ArcSpaceModel>("s1", "prof-work", "Work",
                                                    "emoji", "💼", "{}", 0);
  auto space_eng = std::make_unique<ArcSpaceModel>("s2", "prof-work", "Eng",
                                                   "emoji", "💻", "{}", 1);
  sidebar.AddSpace(std::move(space_work));
  sidebar.AddSpace(std::move(space_eng));

  auto top_app = std::make_unique<ArcTabItem>(
      "app-1", "s1", "prof-work", ArcTabType::kTopApp,
      GURL("https://mail.google.com"), "Gmail");
  sidebar.AddTopApp("prof-work", std::move(top_app));

  const auto* apps = sidebar.GetTopAppsForProfile("prof-work");
  ASSERT_TRUE(apps != nullptr);
  EXPECT_EQ(apps->size(), 1u);
  EXPECT_EQ((*apps)[0]->title(), "Gmail");
  EXPECT_TRUE((*apps)[0]->space_id().empty());
  EXPECT_EQ(observer.top_apps_changed, 1);
}

TEST(ArcModelTest, SplitViewExactAllocationAndDegeneration) {
  ArcSplitViewModel split("split-1", "space-1");
  EXPECT_TRUE(split.AddPane("t1", nullptr));
  EXPECT_EQ(split.pane_count(), 1u);
  EXPECT_FLOAT_EQ(split.panes()[0].width_factor, 1.0f);
  EXPECT_TRUE(split.ShouldDegenerateToSingleTab());

  // Adding 2nd pane must produce exact 50% / 50% split
  EXPECT_TRUE(split.AddPane("t2", nullptr));
  EXPECT_EQ(split.pane_count(), 2u);
  EXPECT_FLOAT_EQ(split.panes()[0].width_factor, 0.5f);
  EXPECT_FLOAT_EQ(split.panes()[1].width_factor, 0.5f);
  EXPECT_FALSE(split.ShouldDegenerateToSingleTab());

  // Up to 4 panes allowed; 5th pane rejected
  EXPECT_TRUE(split.AddPane("t3", nullptr));
  EXPECT_TRUE(split.AddPane("t4", nullptr));
  EXPECT_EQ(split.pane_count(), 4u);
  EXPECT_FALSE(split.AddPane("t5", nullptr));
  EXPECT_EQ(split.pane_count(), 4u);

  // Collapse down to 1 pane
  EXPECT_TRUE(split.RemovePane("t4"));
  EXPECT_TRUE(split.RemovePane("t3"));
  EXPECT_TRUE(split.RemovePane("t2"));
  EXPECT_EQ(split.pane_count(), 1u);
  EXPECT_TRUE(split.ShouldDegenerateToSingleTab());
}

TEST(ArcModelTest, SplitViewThreeTierAudioArbitration) {
  ArcSplitViewModel split("split-1", "space-1");
  split.AddPane("t_docs_silent", nullptr, 0.5f, /*is_audible=*/false);
  split.AddPane("t_music_audible", nullptr, 0.5f, /*is_audible=*/true);

  // Silent pane is focused, background pane is playing audio -> audio wins!
  split.SetFocusedTabId("t_docs_silent");
  EXPECT_EQ(split.focused_tab_id(), "t_docs_silent");
  EXPECT_EQ(split.GetAudioArbitrationTabId(), "t_music_audible");

  // Focused pane starts playing audio too -> focused audible pane takes priority
  split.SetPaneAudible("t_docs_silent", true);
  EXPECT_TRUE(split.IsPaneAudible("t_docs_silent"));
  EXPECT_EQ(split.GetAudioArbitrationTabId(), "t_docs_silent");
}

TEST(ArcModelTest, AutoArchiveFourTierImmunityAndTabClosure) {
  ArcSidebarModel sidebar;
  MockSidebarObserver observer;
  sidebar.AddObserver(&observer);

  auto space = std::make_unique<ArcSpaceModel>("space-1", "prof-1", "Work",
                                               "emoji", "💼", "{}", 0);
  base::Time now = base::Time::Now();

  auto tab_recent = std::make_unique<ArcTabItem>(
      "t_recent", "space-1", "prof-1", ArcTabType::kToday,
      GURL("https://recent.com"), "Recent");
  tab_recent->Touch(now - base::Hours(1));

  auto tab_active_old = std::make_unique<ArcTabItem>(
      "t_active_old", "space-1", "prof-1", ArcTabType::kToday,
      GURL("https://active-old.com"), "Active Old");
  tab_active_old->Touch(now - base::Hours(36));

  auto tab_audio_old = std::make_unique<ArcTabItem>(
      "t_audio_old", "space-1", "prof-1", ArcTabType::kToday,
      GURL("https://spotify.com"), "Spotify");
  tab_audio_old->Touch(now - base::Hours(36));
  tab_audio_old->set_mute_status(ArcMuteStatus::kPlaying);

  auto tab_draft_old = std::make_unique<ArcTabItem>(
      "t_draft_old", "space-1", "prof-1", ArcTabType::kToday,
      GURL("https://docs.google.com"), "Draft");
  tab_draft_old->Touch(now - base::Hours(36));
  tab_draft_old->set_has_unsaved_draft(true);

  auto tab_idle_expired = std::make_unique<ArcTabItem>(
      "t_idle_expired", "space-1", "prof-1", ArcTabType::kToday,
      GURL("https://expired.com"), "Expired");
  tab_idle_expired->Touch(now - base::Hours(16));

  auto tab_pinned_old = std::make_unique<ArcTabItem>(
      "t_pinned_old", "space-1", "prof-1", ArcTabType::kPinned,
      GURL("https://pinned.com"), "Pinned");
  tab_pinned_old->Touch(now - base::Hours(72));

  space->AddTodayTab(std::move(tab_recent));
  space->AddTodayTab(std::move(tab_active_old));
  space->AddTodayTab(std::move(tab_audio_old));
  space->AddTodayTab(std::move(tab_draft_old));
  space->AddTodayTab(std::move(tab_idle_expired));
  space->AddPinnedTab(std::move(tab_pinned_old));
  space->SetActiveTab("t_active_old");

  sidebar.AddSpace(std::move(space));

  MockTabCloseDelegate close_delegate;
  SpaceTabModelCoordinator coordinator(&sidebar, nullptr);
  coordinator.SetTabCloseDelegate(&close_delegate);

  size_t archived = coordinator.ArchiveInactiveTodayTabs(base::Hours(12), now);
  EXPECT_EQ(archived, 1u);
  EXPECT_EQ(observer.archived_tabs_count, 1u);
  ASSERT_EQ(close_delegate.closed_tabs.size(), 1u);
  EXPECT_EQ(close_delegate.closed_tabs[0], "t_idle_expired");

  ArcSpaceModel* updated_space = sidebar.GetSpace("space-1");
  ASSERT_TRUE(updated_space != nullptr);
  EXPECT_EQ(updated_space->today_tabs().size(), 4u);
  EXPECT_TRUE(updated_space->FindTab("t_active_old") != nullptr);
  EXPECT_TRUE(updated_space->FindTab("t_audio_old") != nullptr);
  EXPECT_TRUE(updated_space->FindTab("t_draft_old") != nullptr);
  EXPECT_TRUE(updated_space->FindTab("t_pinned_old") != nullptr);
  EXPECT_TRUE(updated_space->FindTab("t_idle_expired") == nullptr);
}

TEST(ArcModelTest, TwoPhaseSpaceDeletionAsyncStorageIntegration) {
  base::ScopedTempDir temp_dir;
  ASSERT_TRUE(temp_dir.CreateUniqueTempDir());
  const base::FilePath db_path = temp_dir.GetPath().AppendASCII("coord.db");

  auto bg_runner = base::CreateBackgroundSequencedTaskRunner();
  ASSERT_NE(bg_runner->worker_thread_id(), std::this_thread::get_id());

  auto storage = std::make_unique<ArcStorageService>(db_path, bg_runner);

  ProfileRecord prof{"prof-1", "Default", "Personal", base::Time::Now()};
  SpaceRecord s1_rec{"s1", "prof-1", "Research", "emoji",
                     "🔬", "{}",     0,          base::Time::Now()};
  SpaceRecord s2_rec{"s2", "prof-1", "Fallback", "emoji",
                     "🏠", "{}",     1,          base::Time::Now()};
  storage->InsertProfile(prof, base::DoNothing());
  storage->InsertSpace(s1_rec, base::DoNothing());
  storage->InsertSpace(s2_rec, base::DoNothing());

  ArcSidebarModel sidebar;
  auto s1 = std::make_unique<ArcSpaceModel>("s1", "prof-1", "Research", "emoji",
                                            "🔬", "{}", 0);
  auto clean_tab = std::make_unique<ArcTabItem>(
      "t_clean", "s1", "prof-1", ArcTabType::kToday, GURL("https://a.com"),
      "Clean");
  auto dirty_tab = std::make_unique<ArcTabItem>(
      "t_dirty", "s1", "prof-1", ArcTabType::kToday, GURL("https://b.com"),
      "Dirty");
  dirty_tab->set_has_unsaved_draft(true);
  s1->AddTodayTab(std::move(clean_tab));
  s1->AddTodayTab(std::move(dirty_tab));

  sidebar.AddSpace(std::move(s1));
  sidebar.AddSpace(std::make_unique<ArcSpaceModel>("s2", "prof-1", "Fallback",
                                                   "emoji", "🏠", "{}", 1));
  sidebar.SetActiveSpace("s1");

  SpaceTabModelCoordinator coordinator(&sidebar, storage.get());
  MockCoordinatorObserver coord_obs;
  coordinator.AddObserver(&coord_obs);

  MockTabCloseDelegate close_delegate;
  close_delegate.allow_dirty_close = false;

  // Phase 1 Veto: dirty tab cancels deletion -> zero tabs closed, SQLite intact
  bool phase1_result = true;
  coordinator.RequestCloseSpace(
      "s1",
      base::BindOnce([](bool* out, bool ok) { *out = ok; }, &phase1_result),
      &close_delegate);
  EXPECT_FALSE(phase1_result);
  EXPECT_TRUE(close_delegate.closed_tabs.empty());
  EXPECT_EQ(coord_obs.cancelled_spaces.size(), 1u);
  EXPECT_TRUE(sidebar.GetSpace("s1") != nullptr);

  std::vector<SpaceRecord> db_spaces;
  {
    base::RunLoop loop;
    storage->GetAllSpaces(base::BindOnce(
        [](std::vector<SpaceRecord>* out, base::OnceClosure quit,
           std::vector<SpaceRecord> res) {
          *out = std::move(res);
          std::move(quit).Run();
        },
        &db_spaces, loop.QuitClosure()));
    loop.Run();
  }
  EXPECT_EQ(db_spaces.size(), 2u);

  // Phase 2 Commit: user confirms discard -> tabs closed, Space removed in RAM & SQLite
  close_delegate.allow_dirty_close = true;
  bool phase2_result = false;
  coordinator.RequestCloseSpace(
      "s1",
      base::BindOnce([](bool* out, bool ok) { *out = ok; }, &phase2_result),
      &close_delegate);
  EXPECT_TRUE(phase2_result);
  EXPECT_EQ(close_delegate.closed_tabs.size(), 2u);
  EXPECT_TRUE(sidebar.GetSpace("s1") == nullptr);
  EXPECT_EQ(sidebar.active_space_id(), "s2");

  {
    base::RunLoop loop;
    storage->GetAllSpaces(base::BindOnce(
        [](std::vector<SpaceRecord>* out, base::OnceClosure quit,
           std::vector<SpaceRecord> res) {
          *out = std::move(res);
          std::move(quit).Run();
        },
        &db_spaces, loop.QuitClosure()));
    loop.Run();
  }
  ASSERT_EQ(db_spaces.size(), 1u);
  EXPECT_EQ(db_spaces[0].space_id, "s2");

  storage.reset();
  bg_runner->Shutdown();
}

TEST(ArcModelTest, MultiBrowserSwapSyncAndCrashReconciliation) {
  ArcSidebarModel sidebar;
  sidebar.AddSpace(std::make_unique<ArcSpaceModel>(
      "s_personal", "prof_personal", "Personal", "emoji", "🏠", "{}", 0));
  sidebar.AddSpace(std::make_unique<ArcSpaceModel>(
      "s_work", "prof_work", "Work", "emoji", "💼", "{}", 1));
  sidebar.SetActiveSpace("s_personal");

  SpaceTabModelCoordinator coordinator(&sidebar, nullptr);
  MockCoordinatorObserver obs;
  coordinator.AddObserver(&obs);

  Profile prof_personal;
  Profile prof_work;
  Browser browser_personal;
  Browser browser_work;

  coordinator.RegisterBrowserForProfile(&prof_personal, &browser_personal,
                                        "prof_personal");
  coordinator.RegisterBrowserForProfile(&prof_work, &browser_work, "prof_work");

  // Switching from Personal Space to Work Space requests Profile Browser swap
  coordinator.ActivateSpace("s_work");
  EXPECT_EQ(obs.swap_count, 1);
  EXPECT_EQ(obs.last_old_profile, "prof_personal");
  EXPECT_EQ(obs.last_new_profile, "prof_work");
  EXPECT_EQ(obs.last_browser, &browser_work);

  // SyncTabToSpace attaches ArcTabUserData and moves tab across Spaces
  content::WebContents wc(GURL("https://linear.app"), u"Linear");
  coordinator.SyncTabToSpace(&wc, "s_work", ArcTabType::kToday);
  ASSERT_EQ(sidebar.GetSpace("s_work")->today_tabs().size(), 1u);
  ArcTabUserData* ud = ArcTabUserData::FromWebContents(&wc);
  ASSERT_TRUE(ud != nullptr);
  EXPECT_EQ(ud->space_id(), "s_work");

  // Move same WebContents to s_personal as Pinned
  coordinator.SyncTabToSpace(&wc, "s_personal", ArcTabType::kPinned);
  EXPECT_EQ(sidebar.GetSpace("s_work")->today_tabs().size(), 0u);
  ASSERT_EQ(sidebar.GetSpace("s_personal")->pinned_items().size(), 1u);
  EXPECT_EQ(ud->space_id(), "s_personal");
  EXPECT_EQ(ud->type(), ArcTabType::kPinned);

  // Crash recovery reconciliation matches URL when WebContents is recreated
  const std::string saved_id = ud->tab_id();
  sidebar.GetSpace("s_personal")->FindTab(saved_id)->SetWebContents(nullptr);
  content::WebContents restored_wc(GURL("https://linear.app"),
                                   u"Linear Restored");
  coordinator.ReconcileRestoredTabs({&restored_wc});
  EXPECT_EQ(sidebar.GetSpace("s_personal")->FindTab(saved_id)->web_contents(),
            &restored_wc);
  ASSERT_TRUE(ArcTabUserData::FromWebContents(&restored_wc) != nullptr);
  EXPECT_EQ(ArcTabUserData::FromWebContents(&restored_wc)->tab_id(), saved_id);
}

}  // namespace brave
