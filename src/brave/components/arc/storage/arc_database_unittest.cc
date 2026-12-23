// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/storage/arc_database.h"

#include "base/files/file_util.h"
#include "base/files/scoped_temp_dir.h"
#include "base/time/time.h"
#include "brave/components/arc/storage/arc_database_constants.h"
#include "sql/meta_table.h"
#include "sql/statement.h"
#include "testing/gtest/include/gtest/gtest.h"

namespace brave {

class ArcDatabaseTest : public testing::Test {
 public:
  void SetUp() override {
    ASSERT_TRUE(temp_dir_.CreateUniqueTempDir());
    db_path_ = temp_dir_.GetPath().AppendASCII("test_arc_state.db");
    db_ = std::make_unique<ArcDatabase>();
    ASSERT_TRUE(db_->Init(db_path_));
  }

  void TearDown() override {
    db_->Close();
    db_.reset();
    ASSERT_TRUE(temp_dir_.Delete());
  }

 protected:
  base::ScopedTempDir temp_dir_;
  base::FilePath db_path_;
  std::unique_ptr<ArcDatabase> db_;
};

TEST_F(ArcDatabaseTest, Init_FreshDatabase) {
  EXPECT_TRUE(db_->IsOpen());
  sql::Database* sql_db = db_->GetUnderlyingDatabaseForTesting();

  EXPECT_TRUE(sql_db->DoesTableExist("profiles"));
  EXPECT_TRUE(sql_db->DoesTableExist("spaces"));
  EXPECT_TRUE(sql_db->DoesTableExist("sidebar_items"));
  EXPECT_TRUE(sql_db->DoesTableExist("split_view_panes"));
  EXPECT_TRUE(sql_db->DoesTableExist("archived_items"));
  EXPECT_TRUE(sql_db->DoesTableExist("air_traffic_rules"));
  EXPECT_TRUE(sql_db->DoesTableExist("window_states"));

  sql::MetaTable meta;
  EXPECT_TRUE(meta.Init(sql_db, kArcDatabaseCurrentVersion,
                        kArcDatabaseCompatibleVersion));
  EXPECT_EQ(meta.GetVersionNumber(), kArcDatabaseCurrentVersion);
}

TEST_F(ArcDatabaseTest, Pragmas_WALAndForeignKeys) {
  sql::Database* sql_db = db_->GetUnderlyingDatabaseForTesting();

  sql::Statement journal_stmt(
      sql_db->GetUniqueStatement("PRAGMA journal_mode;"));
  ASSERT_TRUE(journal_stmt.Step());
  EXPECT_EQ(journal_stmt.ColumnString(0), "wal");

  sql::Statement fk_stmt(sql_db->GetUniqueStatement("PRAGMA foreign_keys;"));
  ASSERT_TRUE(fk_stmt.Step());
  EXPECT_EQ(fk_stmt.ColumnInt(0), 1);
}

TEST_F(ArcDatabaseTest, Spaces_CascadeDelete) {
  ProfileRecord profile;
  profile.profile_id = "prof-1";
  profile.directory_name = "Default";
  profile.display_name = "Work";
  profile.created_at = base::Time::Now();
  ASSERT_TRUE(db_->InsertProfile(profile));

  SpaceRecord space;
  space.space_id = "space-1";
  space.profile_id = "prof-1";
  space.title = "Engineering";
  space.icon_type = "emoji";
  space.icon_value = "💻";
  space.theme_json = "{}";
  space.sort_order = 1;
  space.created_at = base::Time::Now();
  ASSERT_TRUE(db_->InsertSpace(space));

  SidebarItemRecord tab;
  tab.item_id = "tab-1";
  tab.space_id = "space-1";
  tab.profile_id = "prof-1";
  tab.item_type = "tab";
  tab.section = "pinned";
  tab.title = "GitHub";
  tab.url = "https://github.com";
  tab.sort_order = 1;
  tab.time_last_active = base::Time::Now();
  tab.created_at = base::Time::Now();
  ASSERT_TRUE(db_->InsertSidebarItem(tab));

  EXPECT_EQ(db_->GetItemsForSpace("space-1").size(), 1u);

  // Deleting space cascades to delete its tabs
  EXPECT_TRUE(db_->DeleteSpace("space-1"));
  EXPECT_EQ(db_->GetItemsForSpace("space-1").size(), 0u);
}

TEST_F(ArcDatabaseTest, WindowStates_SetNull) {
  ProfileRecord profile{"prof-1", "Default", "Work", base::Time::Now()};
  ASSERT_TRUE(db_->InsertProfile(profile));

  SpaceRecord space{"space-1", "prof-1", "Engineering", "emoji",
                    "💻",      "{}",     1,             base::Time::Now()};
  ASSERT_TRUE(db_->InsertSpace(space));

  WindowStateRecord win;
  win.window_id = "win-1";
  win.focused_space_id = "space-1";
  win.sidebar_mode = "anchored";
  win.sidebar_width = 320;
  win.bounds = gfx::Rect(10, 20, 1440, 900);
  ASSERT_TRUE(db_->UpsertWindowState(win));

  auto state_before = db_->GetWindowState("win-1");
  ASSERT_TRUE(state_before.has_value());
  EXPECT_EQ(state_before->focused_space_id, "space-1");
  ASSERT_TRUE(state_before->bounds.has_value());
  EXPECT_EQ(state_before->bounds->width(), 1440);

  // Deleting the focused space triggers ON DELETE SET NULL on window_states
  EXPECT_TRUE(db_->DeleteSpace("space-1"));

  auto state_after = db_->GetWindowState("win-1");
  ASSERT_TRUE(state_after.has_value());
  EXPECT_FALSE(state_after->focused_space_id.has_value());
}

TEST_F(ArcDatabaseTest, AirTrafficRules_SetNull) {
  ProfileRecord profile{"prof-1", "Default", "Work", base::Time::Now()};
  ASSERT_TRUE(db_->InsertProfile(profile));

  SpaceRecord space{"space-1", "prof-1", "Engineering", "emoji",
                    "💻",      "{}",     1,             base::Time::Now()};
  ASSERT_TRUE(db_->InsertSpace(space));

  AirTrafficRuleRecord rule;
  rule.rule_id = "rule-1";
  rule.match_type = "host";
  rule.match_pattern = "github.com";
  rule.destination_type = "space";
  rule.target_space_id = "space-1";
  rule.sort_order = 1;
  ASSERT_TRUE(db_->InsertAirTrafficRule(rule));

  auto rules = db_->GetAllAirTrafficRules();
  ASSERT_EQ(rules.size(), 1u);
  EXPECT_EQ(rules[0].target_space_id, "space-1");

  // Delete space -> target_space_id set to NULL
  EXPECT_TRUE(db_->DeleteSpace("space-1"));

  rules = db_->GetAllAirTrafficRules();
  ASSERT_EQ(rules.size(), 1u);
  EXPECT_FALSE(rules[0].target_space_id.has_value());
}

TEST_F(ArcDatabaseTest, SplitView_TriggerCleanupPromotesSurvivingPaneMetadata) {
  ProfileRecord profile{"prof-1", "Default", "Work", base::Time::Now()};
  ASSERT_TRUE(db_->InsertProfile(profile));

  SpaceRecord space{"space-1", "prof-1", "Engineering", "emoji",
                    "💻",      "{}",     1,             base::Time::Now()};
  ASSERT_TRUE(db_->InsertSpace(space));

  SidebarItemRecord split;
  split.item_id = "split-node";
  split.space_id = "space-1";
  split.profile_id = "prof-1";
  split.item_type = "split_view";
  split.section = "pinned";
  split.time_last_active = base::Time::Now();
  split.created_at = base::Time::Now();
  ASSERT_TRUE(db_->InsertSidebarItem(split));

  SidebarItemRecord tab_a;
  tab_a.item_id = "tab-a";
  tab_a.space_id = "space-1";
  tab_a.profile_id = "prof-1";
  tab_a.parent_id = "split-node";
  tab_a.item_type = "tab";
  tab_a.section = "pinned";
  tab_a.title = "Pane A";
  tab_a.url = "https://a.com";
  tab_a.saved_title = "Saved A";
  tab_a.mute_status = "playing";
  tab_a.sort_order = 1;
  tab_a.is_unread = true;
  tab_a.time_last_active = base::Time::Now();
  tab_a.created_at = base::Time::Now();
  tab_a.chromium_session_id = 101;
  tab_a.chromium_window_id = 7;
  ASSERT_TRUE(db_->InsertSidebarItem(tab_a));

  SidebarItemRecord tab_b;
  tab_b.item_id = "tab-b";
  tab_b.space_id = "space-1";
  tab_b.profile_id = "prof-1";
  tab_b.parent_id = "split-node";
  tab_b.item_type = "tab";
  tab_b.section = "pinned";
  tab_b.title = "Pane B";
  tab_b.url = "https://b.com";
  tab_b.saved_title = "Saved B";
  tab_b.mute_status = "allowAudio";
  tab_b.sort_order = 2;
  tab_b.is_unread = false;
  tab_b.time_last_active = base::Time::Now();
  tab_b.created_at = base::Time::Now();
  tab_b.chromium_session_id = 102;
  tab_b.chromium_window_id = 7;
  ASSERT_TRUE(db_->InsertSidebarItem(tab_b));

  ASSERT_TRUE(db_->InsertSplitViewPane({"split-node", "tab-a", 0, 0.5}));
  ASSERT_TRUE(db_->InsertSplitViewPane({"split-node", "tab-b", 1, 0.5}));
  EXPECT_EQ(db_->GetSplitPanes("split-node").size(), 2u);

  // Delete tab-b from sidebar_items (cascades pane_b delete -> triggers atomic
  // promotion of tab-a onto split-node and purges child & split_view_panes)
  EXPECT_TRUE(db_->DeleteSidebarItem("tab-b"));

  auto updated_split = db_->GetSidebarItem("split-node");
  ASSERT_TRUE(updated_split.has_value());
  EXPECT_EQ(updated_split->item_type, "tab");
  ASSERT_TRUE(updated_split->url.has_value());
  EXPECT_EQ(*updated_split->url, "https://a.com");
  ASSERT_TRUE(updated_split->title.has_value());
  EXPECT_EQ(*updated_split->title, "Pane A");
  ASSERT_TRUE(updated_split->saved_title.has_value());
  EXPECT_EQ(*updated_split->saved_title, "Saved A");
  EXPECT_EQ(updated_split->mute_status, "playing");
  EXPECT_TRUE(updated_split->is_unread);
  ASSERT_TRUE(updated_split->chromium_session_id.has_value());
  EXPECT_EQ(*updated_split->chromium_session_id, 101);

  // Surviving child row was promoted into parent and deleted; no orphans remain
  EXPECT_FALSE(db_->GetSidebarItem("tab-a").has_value());
  EXPECT_TRUE(db_->GetChildItems("split-node").empty());
  EXPECT_TRUE(db_->GetSplitPanes("split-node").empty());
}

TEST_F(ArcDatabaseTest, SplitView_SpaceCascadeDeletesCleanly) {
  ProfileRecord profile{"prof-1", "Default", "Work", base::Time::Now()};
  ASSERT_TRUE(db_->InsertProfile(profile));
  SpaceRecord space{"space-1", "prof-1", "Engineering", "emoji",
                    "💻",      "{}",     1,             base::Time::Now()};
  ASSERT_TRUE(db_->InsertSpace(space));

  SidebarItemRecord split;
  split.item_id = "split-cascade";
  split.space_id = "space-1";
  split.profile_id = "prof-1";
  split.item_type = "split_view";
  split.section = "unpinned";
  split.time_last_active = base::Time::Now();
  split.created_at = base::Time::Now();
  ASSERT_TRUE(db_->InsertSidebarItem(split));

  SidebarItemRecord c1 = split;
  c1.item_id = "c1";
  c1.parent_id = "split-cascade";
  c1.item_type = "tab";
  c1.url = "https://one.com";
  c1.title = "One";
  ASSERT_TRUE(db_->InsertSidebarItem(c1));

  SidebarItemRecord c2 = c1;
  c2.item_id = "c2";
  c2.url = "https://two.com";
  c2.title = "Two";
  ASSERT_TRUE(db_->InsertSidebarItem(c2));

  ASSERT_TRUE(db_->InsertSplitViewPane({"split-cascade", "c1", 0, 0.5}));
  ASSERT_TRUE(db_->InsertSplitViewPane({"split-cascade", "c2", 1, 0.5}));

  EXPECT_TRUE(db_->DeleteSpace("space-1"));
  EXPECT_TRUE(db_->GetItemsForSpace("space-1").empty());
  EXPECT_TRUE(db_->GetSplitPanes("split-cascade").empty());
}

TEST_F(ArcDatabaseTest, AtomicArchiveAndRestoreTransactions) {
  ProfileRecord profile{"prof-1", "Default", "Work", base::Time::Now()};
  ASSERT_TRUE(db_->InsertProfile(profile));
  SpaceRecord space{"space-1", "prof-1", "Engineering", "emoji",
                    "💻",      "{}",     1,             base::Time::Now()};
  ASSERT_TRUE(db_->InsertSpace(space));

  base::Time now = base::Time::Now();
  SidebarItemRecord today_tab;
  today_tab.item_id = "today-1";
  today_tab.space_id = "space-1";
  today_tab.profile_id = "prof-1";
  today_tab.item_type = "tab";
  today_tab.section = "unpinned";
  today_tab.title = "RFC 9110 HTTP Semantics";
  today_tab.url = "https://httpwg.org/specs/rfc9110.html";
  today_tab.sort_order = 0;
  today_tab.time_last_active = now - base::Hours(14);
  today_tab.created_at = now - base::Hours(20);
  ASSERT_TRUE(db_->InsertSidebarItem(today_tab));

  ArchivedItemRecord archive;
  archive.archive_id = "arch-today-1";
  archive.space_id = "space-1";
  archive.item_id = "today-1";
  archive.url = *today_tab.url;
  archive.title = *today_tab.title;
  archive.reason = "auto";
  archive.created_at = today_tab.created_at;
  archive.archived_at = now;
  archive.item_snapshot_json = "{}";

  ASSERT_TRUE(db_->ArchiveTodayTab(archive));
  EXPECT_FALSE(db_->GetSidebarItem("today-1").has_value());

  auto archived_list = db_->GetArchivedItemsForSpace("space-1", 10, 0);
  ASSERT_EQ(archived_list.size(), 1u);
  EXPECT_EQ(archived_list[0].archive_id, "arch-today-1");

  auto search_hits = db_->SearchArchivedItems("RFC 9110", 10);
  ASSERT_EQ(search_hits.size(), 1u);
  EXPECT_EQ(search_hits[0].item_id, "today-1");

  today_tab.time_last_active = now;
  ASSERT_TRUE(db_->RestoreArchivedTab("arch-today-1", today_tab));
  EXPECT_TRUE(db_->GetSidebarItem("today-1").has_value());
  EXPECT_TRUE(db_->GetArchivedItemsForSpace("space-1", 10, 0).empty());
}

TEST_F(ArcDatabaseTest, DecayedTabs_Query) {
  ProfileRecord profile{"prof-1", "Default", "Work", base::Time::Now()};
  ASSERT_TRUE(db_->InsertProfile(profile));

  SpaceRecord space{"space-1", "prof-1", "Engineering", "emoji",
                    "💻",      "{}",     1,             base::Time::Now()};
  ASSERT_TRUE(db_->InsertSpace(space));

  base::Time now = base::Time::Now();
  base::Time cutoff = now - base::Hours(12);

  SidebarItemRecord active_today{
      "t1",          "space-1",   "prof-1",          std::nullopt, "tab",
      "unpinned",    "Active",    "https://active.com", "Active",   "allowAudio",
      1,             false,       now - base::Hours(1), now,        std::nullopt,
      std::nullopt,  std::nullopt};
  ASSERT_TRUE(db_->InsertSidebarItem(active_today));

  SidebarItemRecord decayed_today{
      "t2",          "space-1",    "prof-1",           std::nullopt, "tab",
      "unpinned",    "Decayed",    "https://decayed.com", "Decayed",  "allowAudio",
      2,             false,        now - base::Hours(15), now,        std::nullopt,
      std::nullopt,  std::nullopt};
  ASSERT_TRUE(db_->InsertSidebarItem(decayed_today));

  SidebarItemRecord pinned_old{
      "t3",          "space-1",    "prof-1",          std::nullopt, "tab",
      "pinned",      "Pinned Old", "https://pinned.com", "Pinned",   "allowAudio",
      3,             false,        now - base::Hours(48), now,        std::nullopt,
      std::nullopt,  std::nullopt};
  ASSERT_TRUE(db_->InsertSidebarItem(pinned_old));

  auto decayed = db_->GetDecayedTodayTabs(cutoff);
  ASSERT_EQ(decayed.size(), 1u);
  EXPECT_EQ(decayed[0].item_id, "t2");
}

TEST_F(ArcDatabaseTest, Acid_TransactionRollback) {
  EXPECT_TRUE(db_->BeginTransaction());

  ProfileRecord profile{"prof-tx", "Default-Tx", "Tx", base::Time::Now()};
  EXPECT_TRUE(db_->InsertProfile(profile));

  db_->RollbackTransaction();

  auto check = db_->GetProfile("prof-tx");
  EXPECT_FALSE(check.has_value());
}

TEST_F(ArcDatabaseTest, CorruptDatabase_BacksUpBeforeRazeAndRecovers) {
  const base::FilePath corrupt_path =
      temp_dir_.GetPath().AppendASCII("corrupt_arc_state.db");
  const std::string corrupt_payload =
      "CORRUPT_NOT_A_VALID_SQLITE3_HEADER_PAYLOAD_BYTES_12345";
  ASSERT_TRUE(base::WriteFile(corrupt_path, corrupt_payload));

  ArcDatabase recovered_db;
  ASSERT_TRUE(recovered_db.Init(corrupt_path));
  EXPECT_TRUE(recovered_db.IsOpen());

  const base::FilePath& backup_path = recovered_db.last_corrupt_backup_path();
  ASSERT_FALSE(backup_path.empty());
  EXPECT_TRUE(base::PathExists(backup_path));

  std::string backed_up_bytes;
  ASSERT_TRUE(base::ReadFileToString(backup_path, &backed_up_bytes));
  EXPECT_EQ(backed_up_bytes, corrupt_payload);

  // Verify the razed database is healthy and writable
  ProfileRecord profile{"prof-rec", "Default", "Recovered", base::Time::Now()};
  EXPECT_TRUE(recovered_db.InsertProfile(profile));
  EXPECT_TRUE(recovered_db.GetProfile("prof-rec").has_value());
  recovered_db.Close();
}

}  // namespace brave
