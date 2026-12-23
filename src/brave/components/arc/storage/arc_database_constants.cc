// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/storage/arc_database_constants.h"

namespace brave {

const int kArcDatabaseCurrentVersion = 2;
const int kArcDatabaseCompatibleVersion = 1;

const char kCreateProfilesTableSql[] =
    "CREATE TABLE IF NOT EXISTS profiles ("
    "    profile_id TEXT PRIMARY KEY,"
    "    directory_name TEXT NOT NULL UNIQUE,"
    "    display_name TEXT NOT NULL,"
    "    created_at INTEGER NOT NULL"
    ");";

const char kCreateSpacesTableSql[] =
    "CREATE TABLE IF NOT EXISTS spaces ("
    "    space_id TEXT PRIMARY KEY,"
    "    profile_id TEXT NOT NULL REFERENCES profiles(profile_id) ON DELETE CASCADE,"
    "    title TEXT NOT NULL,"
    "    icon_type TEXT NOT NULL,"
    "    icon_value TEXT NOT NULL,"
    "    theme_json TEXT NOT NULL,"
    "    sort_order INTEGER NOT NULL,"
    "    created_at INTEGER NOT NULL"
    ");";

const char kCreateSidebarItemsTableSql[] =
    "CREATE TABLE IF NOT EXISTS sidebar_items ("
    "    item_id TEXT PRIMARY KEY,"
    "    space_id TEXT REFERENCES spaces(space_id) ON DELETE CASCADE,"
    "    profile_id TEXT REFERENCES profiles(profile_id) ON DELETE CASCADE,"
    "    parent_id TEXT REFERENCES sidebar_items(item_id) ON DELETE CASCADE,"
    "    item_type TEXT NOT NULL,"
    "    section TEXT NOT NULL,"
    "    title TEXT,"
    "    url TEXT,"
    "    saved_title TEXT,"
    "    mute_status TEXT DEFAULT 'allowAudio',"
    "    sort_order INTEGER NOT NULL,"
    "    is_unread INTEGER DEFAULT 0,"
    "    time_last_active REAL NOT NULL,"
    "    created_at REAL NOT NULL,"
    "    originating_device TEXT,"
    "    chromium_session_id INTEGER,"
    "    chromium_window_id INTEGER"
    ");";

const char kCreateSplitViewPanesTableSql[] =
    "CREATE TABLE IF NOT EXISTS split_view_panes ("
    "    split_id TEXT NOT NULL REFERENCES sidebar_items(item_id) ON DELETE CASCADE,"
    "    item_id TEXT NOT NULL REFERENCES sidebar_items(item_id) ON DELETE CASCADE,"
    "    pane_index INTEGER NOT NULL,"
    "    width_factor REAL NOT NULL DEFAULT 0.5,"
    "    PRIMARY KEY (split_id, item_id)"
    ");";

// When a split view drops to a single surviving pane (while the container item
// itself still exists and is not mid-cascade-delete), promote the surviving
// child pane's navigation metadata onto the container item so its tree position
// and sort_order are preserved, then remove the child row and lingering pane
// record so zero URL-less tabs or orphaned child records remain.
const char kCreateSplitViewCleanupTriggerSql[] =
    "CREATE TRIGGER IF NOT EXISTS trg_split_view_cleanup "
    "AFTER DELETE ON split_view_panes "
    "WHEN (SELECT COUNT(*) FROM split_view_panes WHERE split_id = OLD.split_id) = 1 "
    " AND EXISTS (SELECT 1 FROM sidebar_items WHERE item_id = OLD.split_id) "
    "BEGIN "
    "    UPDATE sidebar_items "
    "    SET item_type = 'tab',"
    "        title = (SELECT title FROM sidebar_items "
    "                 WHERE item_id = (SELECT item_id FROM split_view_panes "
    "                                  WHERE split_id = OLD.split_id LIMIT 1)),"
    "        url = (SELECT url FROM sidebar_items "
    "               WHERE item_id = (SELECT item_id FROM split_view_panes "
    "                                WHERE split_id = OLD.split_id LIMIT 1)),"
    "        saved_title = (SELECT saved_title FROM sidebar_items "
    "                       WHERE item_id = (SELECT item_id FROM split_view_panes "
    "                                        WHERE split_id = OLD.split_id LIMIT 1)),"
    "        mute_status = (SELECT mute_status FROM sidebar_items "
    "                       WHERE item_id = (SELECT item_id FROM split_view_panes "
    "                                        WHERE split_id = OLD.split_id LIMIT 1)),"
    "        is_unread = (SELECT is_unread FROM sidebar_items "
    "                     WHERE item_id = (SELECT item_id FROM split_view_panes "
    "                                      WHERE split_id = OLD.split_id LIMIT 1)),"
    "        time_last_active = (SELECT time_last_active FROM sidebar_items "
    "                            WHERE item_id = (SELECT item_id FROM split_view_panes "
    "                                             WHERE split_id = OLD.split_id LIMIT 1)),"
    "        chromium_session_id = (SELECT chromium_session_id FROM sidebar_items "
    "                               WHERE item_id = (SELECT item_id FROM split_view_panes "
    "                                                WHERE split_id = OLD.split_id LIMIT 1)),"
    "        chromium_window_id = (SELECT chromium_window_id FROM sidebar_items "
    "                              WHERE item_id = (SELECT item_id FROM split_view_panes "
    "                                               WHERE split_id = OLD.split_id LIMIT 1)) "
    "    WHERE item_id = OLD.split_id;"
    "    DELETE FROM sidebar_items "
    "    WHERE item_id = (SELECT item_id FROM split_view_panes "
    "                     WHERE split_id = OLD.split_id LIMIT 1);"
    "    DELETE FROM split_view_panes WHERE split_id = OLD.split_id;"
    "END;";

const char kCreateArchivedItemsTableSql[] =
    "CREATE TABLE IF NOT EXISTS archived_items ("
    "    archive_id TEXT PRIMARY KEY,"
    "    space_id TEXT NOT NULL,"
    "    item_id TEXT NOT NULL,"
    "    url TEXT NOT NULL,"
    "    title TEXT NOT NULL,"
    "    reason TEXT NOT NULL,"
    "    created_at REAL NOT NULL,"
    "    archived_at REAL NOT NULL,"
    "    item_snapshot_json TEXT NOT NULL"
    ");";

const char kCreateAirTrafficRulesTableSql[] =
    "CREATE TABLE IF NOT EXISTS air_traffic_rules ("
    "    rule_id TEXT PRIMARY KEY,"
    "    match_type TEXT NOT NULL,"
    "    match_pattern TEXT NOT NULL,"
    "    destination_type TEXT NOT NULL,"
    "    target_space_id TEXT REFERENCES spaces(space_id) ON DELETE SET NULL,"
    "    sort_order INTEGER NOT NULL"
    ");";

const char kCreateWindowStatesTableSql[] =
    "CREATE TABLE IF NOT EXISTS window_states ("
    "    window_id TEXT PRIMARY KEY,"
    "    focused_space_id TEXT REFERENCES spaces(space_id) ON DELETE SET NULL,"
    "    sidebar_mode TEXT NOT NULL DEFAULT 'anchored',"
    "    sidebar_width INTEGER NOT NULL DEFAULT 320,"
    "    bounds_x INTEGER,"
    "    bounds_y INTEGER,"
    "    bounds_width INTEGER,"
    "    bounds_height INTEGER"
    ");";

const char kCreateIndexesSql[] =
    "CREATE INDEX IF NOT EXISTS idx_items_space_sec ON sidebar_items(space_id, section, sort_order);"
    "CREATE INDEX IF NOT EXISTS idx_items_parent ON sidebar_items(parent_id, sort_order);"
    "CREATE INDEX IF NOT EXISTS idx_items_unpinned_decay ON sidebar_items(section, time_last_active) WHERE section = 'unpinned';"
    "CREATE INDEX IF NOT EXISTS idx_archive_search ON archived_items(space_id, archived_at DESC);"
    "CREATE INDEX IF NOT EXISTS idx_routing_sort ON air_traffic_rules(sort_order);";

const char kCreateBoostsTableSql[] =
    "CREATE TABLE IF NOT EXISTS boosts ("
    "    id TEXT PRIMARY KEY,"
    "    space_id TEXT REFERENCES spaces(space_id) ON DELETE CASCADE,"
    "    domain_pattern TEXT NOT NULL,"
    "    css_content TEXT,"
    "    js_content TEXT,"
    "    is_active INTEGER NOT NULL DEFAULT 1,"
    "    created_at REAL NOT NULL,"
    "    updated_at REAL NOT NULL"
    ");";

const char kCreateBoostsIndexesSql[] =
    "CREATE INDEX IF NOT EXISTS idx_boosts_domain ON boosts(domain_pattern, is_active);"
    "CREATE INDEX IF NOT EXISTS idx_boosts_space ON boosts(space_id);";

}  // namespace brave
