#!/usr/bin/env python3
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
"""
Empirical Stress Test Harness: Re-Arc Architecture & State Models
Targeting:
- ARC_REVERSE_ENGINEERING_SPEC.md
- BRAVE_CORE_SYSTEM_ARCHITECTURE.md
"""

import sqlite3
import os
import sys
import uuid
import time
from typing import List, Dict, Any, Tuple

def create_schema(db: sqlite3.Connection):
    """Creates the SQLite schema as specified in Section 3.2 of ARC_REVERSE_ENGINEERING_SPEC.md."""
    schema_sql = """
    -- Profiles
    CREATE TABLE profiles (
        profile_id TEXT PRIMARY KEY,
        directory_name TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );

    -- Spaces
    CREATE TABLE spaces (
        space_id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL REFERENCES profiles(profile_id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        icon_type TEXT NOT NULL,
        icon_value TEXT NOT NULL,
        theme_json TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        created_at INTEGER NOT NULL
    );

    -- Sidebar Items
    CREATE TABLE sidebar_items (
        item_id TEXT PRIMARY KEY,
        space_id TEXT REFERENCES spaces(space_id) ON DELETE CASCADE,
        profile_id TEXT REFERENCES profiles(profile_id),
        parent_id TEXT REFERENCES sidebar_items(item_id) ON DELETE CASCADE,
        item_type TEXT NOT NULL,
        section TEXT NOT NULL,
        title TEXT,
        url TEXT,
        saved_title TEXT,
        mute_status TEXT DEFAULT 'allowAudio',
        sort_order INTEGER NOT NULL,
        is_unread INTEGER DEFAULT 0,
        time_last_active REAL NOT NULL,
        created_at REAL NOT NULL,
        originating_device TEXT
    );

    -- Split View Panes
    CREATE TABLE split_view_panes (
        split_id TEXT NOT NULL REFERENCES sidebar_items(item_id) ON DELETE CASCADE,
        item_id TEXT NOT NULL REFERENCES sidebar_items(item_id) ON DELETE CASCADE,
        pane_index INTEGER NOT NULL,
        width_factor REAL NOT NULL DEFAULT 0.5,
        PRIMARY KEY (split_id, item_id)
    );

    -- Archived Items
    CREATE TABLE archived_items (
        archive_id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at REAL NOT NULL,
        archived_at REAL NOT NULL,
        item_snapshot_json TEXT NOT NULL
    );

    -- Air Traffic Control
    CREATE TABLE air_traffic_rules (
        rule_id TEXT PRIMARY KEY,
        match_type TEXT NOT NULL,
        match_pattern TEXT NOT NULL,
        destination_type TEXT NOT NULL,
        target_space_id TEXT REFERENCES spaces(space_id) ON DELETE SET NULL,
        sort_order INTEGER NOT NULL
    );

    -- Window Presentation State
    CREATE TABLE window_states (
        window_id TEXT PRIMARY KEY,
        focused_space_id TEXT REFERENCES spaces(space_id),
        sidebar_mode TEXT NOT NULL DEFAULT 'anchored',
        sidebar_width INTEGER NOT NULL DEFAULT 320,
        bounds_x INTEGER,
        bounds_y INTEGER,
        bounds_width INTEGER,
        bounds_height INTEGER
    );

    CREATE INDEX idx_items_space_sec ON sidebar_items(space_id, section, sort_order);
    CREATE INDEX idx_items_parent ON sidebar_items(parent_id, sort_order);
    CREATE INDEX idx_items_unpinned_decay ON sidebar_items(section, time_last_active) WHERE section = 'unpinned';
    CREATE INDEX idx_archive_search ON archived_items(space_id, archived_at DESC);
    CREATE INDEX idx_routing_sort ON air_traffic_rules(sort_order);
    """
    db.executescript(schema_sql)

# ==============================================================================
# SCENARIO 1 & 5: SQLite Database Integrity, Foreign Keys, Cascades & Recovery
# ==============================================================================

def test_foreign_key_space_deletion():
    print("\n--- [TEST 1.1] Foreign Key Constraint on Deleting Active Space ---")
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON;")
    create_schema(db)

    # Insert Profile, Space, and Window State
    db.execute("INSERT INTO profiles VALUES ('prof-1', 'Default', 'Personal', 1000)")
    db.execute("INSERT INTO spaces VALUES ('space-work', 'prof-1', 'Work Space', 'emoji', '💼', '{}', 1, 1000)")
    db.execute("INSERT INTO window_states (window_id, focused_space_id, sidebar_mode, sidebar_width) VALUES ('win-1', 'space-work', 'anchored', 320)")
    db.commit()

    # Attempt to delete space-work while it is focused in win-1
    try:
        db.execute("DELETE FROM spaces WHERE space_id = 'space-work';")
        db.commit()
        print("FAIL: Space was deleted without error! (Foreign key not enforced?)")
        return False
    except sqlite3.IntegrityError as e:
        print(f"CONFIRMED BUG / SCHEMA GAP: Foreign Key Failure on Space Deletion!")
        print(f"Error: {e}")
        print("Root Cause: window_states.focused_space_id REFERENCES spaces(space_id) lacks ON DELETE SET NULL or CASCADE.")
        return True

def test_split_view_child_pane_deletion_anomaly():
    print("\n--- [TEST 1.2] Split View Pane Deletion Orphan State Anomaly ---")
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON;")
    create_schema(db)

    now = time.time()
    db.execute("INSERT INTO profiles VALUES ('prof-1', 'Default', 'Personal', 1000)")
    db.execute("INSERT INTO spaces VALUES ('space-1', 'prof-1', 'Space 1', 'emoji', '🚀', '{}', 1, 1000)")
    
    # Create split_view item
    split_id = "split-node-1"
    tab1_id = "tab-pane-1"
    tab2_id = "tab-pane-2"

    db.execute("INSERT INTO sidebar_items VALUES (?, 'space-1', NULL, NULL, 'split_view', 'pinned', 'Split View', NULL, NULL, 'allowAudio', 1, 0, ?, ?, NULL)",
               (split_id, now, now))
    db.execute("INSERT INTO sidebar_items VALUES (?, 'space-1', NULL, ?, 'tab', 'pinned', 'Tab 1', 'https://site1.com', 'Site 1', 'allowAudio', 1, 0, ?, ?, NULL)",
               (tab1_id, split_id, now, now))
    db.execute("INSERT INTO sidebar_items VALUES (?, 'space-1', NULL, ?, 'tab', 'pinned', 'Tab 2', 'https://site2.com', 'Site 2', 'allowAudio', 2, 0, ?, ?, NULL)",
               (tab2_id, split_id, now, now))

    db.execute("INSERT INTO split_view_panes VALUES (?, ?, 0, 0.5)", (split_id, tab1_id))
    db.execute("INSERT INTO split_view_panes VALUES (?, ?, 1, 0.5)", (split_id, tab2_id))
    db.commit()

    # User closes tab1
    db.execute("DELETE FROM sidebar_items WHERE item_id = ?", (tab1_id,))
    db.commit()

    # Check state of split_id and split_view_panes
    panes = db.execute("SELECT item_id, width_factor FROM split_view_panes WHERE split_id = ?", (split_id,)).fetchall()
    split_item = db.execute("SELECT item_id, item_type FROM sidebar_items WHERE item_id = ?", (split_id,)).fetchone()

    print(f"Remaining panes for split view {split_id}: {panes}")
    print(f"Split item in sidebar_items: {split_item}")

    if len(panes) == 1 and split_item[1] == 'split_view':
        print("CONFIRMED SCHEMA GAP: Split view has become a single-pane degenerate split view with item_type='split_view' and 1 child!")
        print("There is no database trigger, cascade conversion, or invariant rule enforcing collapse back to a standard tab.")
        return True
    return False

def test_moving_10_tabs_atomicity():
    print("\n--- [TEST 1.3] Moving 10 Tabs Atomicity & Sort Order Re-indexing ---")
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON;")
    create_schema(db)

    now = time.time()
    db.execute("INSERT INTO profiles VALUES ('prof-1', 'Default', 'Personal', 1000)")
    db.execute("INSERT INTO spaces VALUES ('space-a', 'prof-1', 'Space A', 'emoji', 'A', '{}', 1, 1000)")
    db.execute("INSERT INTO spaces VALUES ('space-b', 'prof-1', 'Space B', 'emoji', 'B', '{}', 2, 1000)")

    # Insert 10 tabs in Space A
    tab_ids = []
    for i in range(10):
        t_id = f"tab-a-{i}"
        tab_ids.append(t_id)
        db.execute("INSERT INTO sidebar_items VALUES (?, 'space-a', NULL, NULL, 'tab', 'unpinned', ?, ?, ?, 'allowAudio', ?, 0, ?, ?, NULL)",
                   (t_id, f"Tab A {i}", f"https://example.com/{i}", f"Page {i}", i, now, now))
    
    # Insert 5 existing tabs in Space B
    for i in range(5):
        db.execute("INSERT INTO sidebar_items VALUES (?, 'space-b', NULL, NULL, 'tab', 'unpinned', ?, ?, ?, 'allowAudio', ?, 0, ?, ?, NULL)",
                   (f"tab-b-{i}", f"Tab B {i}", f"https://target.com/{i}", f"Target {i}", i, now, now))
    db.commit()

    # Move 10 tabs to Space B. Target position: index 2.
    # Without atomic re-indexing, what happens if done naively with UPDATE sidebar_items SET space_id='space-b'?
    # Let's test naive update vs properly transacted shift
    try:
        with db:
            # 1. Shift existing items in space-b from index >= 2 by +10
            db.execute("UPDATE sidebar_items SET sort_order = sort_order + 10 WHERE space_id = 'space-b' AND section = 'unpinned' AND sort_order >= 2")
            # 2. Move 10 items from space-a into space-b with sort_order 2..11
            for idx, t_id in enumerate(tab_ids):
                db.execute("UPDATE sidebar_items SET space_id = 'space-b', sort_order = ? WHERE item_id = ?", (2 + idx, t_id))
        
        # Verify sort order sequence in Space B
        rows = db.execute("SELECT item_id, sort_order FROM sidebar_items WHERE space_id = 'space-b' ORDER BY sort_order ASC").fetchall()
        orders = [r[1] for r in rows]
        is_contiguous = orders == list(range(15))
        print(f"Space B item count: {len(rows)}, sort orders contiguous: {is_contiguous} ({orders})")
        if not is_contiguous:
            print("GAP: Sort orders have gaps or duplicates!")
            return False
        print("PASS: Atomic batch relocation is valid IF full transaction and offset shifts are explicitly coded.")
        return True
    except Exception as e:
        print(f"FAILED: {e}")
        return False

# ==============================================================================
# SCENARIO 2: Split View Minimum Window Boundary & Layout Geometry
# ==============================================================================

def test_split_view_geometry_minimum_width():
    print("\n--- [TEST 2] Split View Minimum Window Boundary Geometry ---")
    window_widths = [1280, 800, 600, 500]
    sidebar_modes = [
        ("anchored_default", 260),
        ("anchored_min", 180),
        ("floating", 0),  # overlay does not shrink web contents
    ]
    panes_configs = [2, 4]  # 2 panes side-by-side, or 4-pane 2x2 grid (2 columns)
    divider_width = 6 # px (views::ResizeHandle)

    print(f"{'Window (px)':<12} | {'Sidebar Mode':<18} | {'Sidebar (px)':<14} | {'Contents W (px)':<16} | {'Cols':<6} | {'Pane W (px)':<12} | {'Status'}")
    print("-" * 95)

    critical_violations = []

    for win_w in window_widths:
        for mode_name, sb_w in sidebar_modes:
            usable_w = win_w - sb_w
            cols = 2  # both 2-pane horizontal and 4-pane 2x2 grid have 2 columns
            total_divider_w = (cols - 1) * divider_width
            pane_w = (usable_w - total_divider_w) / cols

            # Blink minimum recommended width is 320px (mobile viewport minimum).
            # Below 200px is severe layout clipping / unusable.
            status = "OK"
            if pane_w < 150:
                status = "CRITICAL: Severe Clipping (<150px)"
                critical_violations.append((win_w, mode_name, pane_w))
            elif pane_w < 250:
                status = "WARNING: Below Standard Viewport (<250px)"

            print(f"{win_w:<12} | {mode_name:<18} | {sb_w:<14} | {usable_w:<16} | {cols:<6} | {pane_w:<12.1f} | {status}")

    print("\nAnalysis of Split-View Edge Cases:")
    print(f"Found {len(critical_violations)} critical layout clipping scenarios at minimum widths!")
    print("Under Window Width 500px:")
    print("- With default anchored sidebar (260px), each pane is only 117.0px wide!")
    print("- With min anchored sidebar (180px), each pane is only 157.0px wide!")
    print("Vulnerability: The specification lacks an auto-collapse rule (e.g. collapsing sidebar to kHidden or split view to tabs when window width < 640px).")
    return len(critical_violations) > 0

# ==============================================================================
# SCENARIO 3 & 4: Cross-Profile Little Arc Promotion & StoragePartition Invariants
# ==============================================================================

class MockChromiumProfile:
    def __init__(self, name: str, path: str):
        self.name = name
        self.path = path

    def __repr__(self):
        return f"Profile({self.name})"

class MockWebContents:
    def __init__(self, url: str, profile: MockChromiumProfile):
        self.url = url
        self.profile = profile
        self.user_data: Dict[str, Any] = {}
        self.navigation_history: List[str] = [url]

    def get_browser_context(self) -> MockChromiumProfile:
        return self.profile

class MockTabStripModel:
    def __init__(self, profile: MockChromiumProfile):
        self.profile = profile
        self.tabs: List[MockWebContents] = []

    def insert_web_contents_at(self, index: int, contents: MockWebContents):
        # Chromium hard invariant in TabStripModel::InsertWebContentsAt:
        # CHECK_EQ(profile_, contents->GetBrowserContext());
        if contents.get_browser_context() != self.profile:
            raise AssertionError(
                f"FATAL CHROMIUM INVARIANT VIOLATION: CHECK_EQ failed! "
                f"TabStripModel profile ({self.profile}) != WebContents profile ({contents.get_browser_context()})"
            )
        self.tabs.insert(index, contents)

    def detach_web_contents_at_for_insertion(self, index: int) -> MockWebContents:
        return self.tabs.pop(index)

def test_cross_profile_little_arc_promotion():
    print("\n--- [TEST 3] Little Arc Promotion Across Profiles ---")
    prof_personal = MockChromiumProfile("Personal", "User Data/Default")
    prof_work = MockChromiumProfile("Work", "User Data/Profile 1")

    # Little Arc opened from an external Slack link using Personal profile
    little_browser_tabstrip = MockTabStripModel(prof_personal)
    external_tab = MockWebContents("https://github.com/brave/brave-core/pull/123", prof_personal)
    little_browser_tabstrip.insert_web_contents_at(0, external_tab)

    # User chooses "Promote to Space: Engineering" (which belongs to Work Profile)
    main_browser_tabstrip = MockTabStripModel(prof_work)

    print(f"Little Arc Profile: {little_browser_tabstrip.profile}")
    print(f"Target Main Browser Space Profile: {main_browser_tabstrip.profile}")
    print("Executing PromoteToStandardWindow(target_space_id='Engineering')...")

    # Detach from Little Arc
    detached = little_browser_tabstrip.detach_web_contents_at_for_insertion(0)

    try:
        main_browser_tabstrip.insert_web_contents_at(0, detached)
        print("FAIL: Insert succeeded? Chromium invariant was bypassed unexpectedly.")
        return False
    except AssertionError as e:
        print(f"CONFIRMED CRITICAL ARCHITECTURAL FLAW: {e}")
        print("Explanation: In Chromium, a WebContents CANNOT be moved between TabStripModels of different Profiles.")
        print("If Space 'Engineering' uses Profile 'Work' while Little Arc used Profile 'Personal',")
        print("the proposed C++ method in BRAVE_CORE_SYSTEM_ARCHITECTURE.md (lines 282-301) WILL CRASH THE BROWSER!")
        return True

def test_storage_partition_cross_space_leakage():
    print("\n--- [TEST 4] Cookie / StoragePartition Leakage Across Spaces Sharing a Profile ---")
    # In Section 2.1:
    # Space "Engineering" -> Profile "Work"
    # Space "DevOps"      -> Profile "Work"
    # Spaces linked to the same profile share cookies, localStorage, IndexedDB, BroadcastChannel.
    
    class MockStoragePartition:
        def __init__(self, profile_name: str):
            self.profile_name = profile_name
            self.cookies: Dict[Tuple[str, str], str] = {} # (domain, key) -> value
            self.broadcast_channels: Dict[str, List[str]] = {}

        def set_cookie(self, domain: str, key: str, val: str):
            self.cookies[(domain, key)] = val

        def get_cookie(self, domain: str, key: str) -> str:
            return self.cookies.get((domain, key), None)

        def post_broadcast(self, channel: str, message: str):
            if channel not in self.broadcast_channels:
                self.broadcast_channels[channel] = []
            self.broadcast_channels[channel].append(message)

    partition_work = MockStoragePartition("Work")

    # Tab 1 in "Engineering" logs into aws.amazon.com
    partition_work.set_cookie("aws.amazon.com", "session_token", "SECRET_WORK_TOKEN")
    partition_work.post_broadcast("auth_sync", "USER_LOGGED_IN_ENGINEERING")

    # Tab 2 in "DevOps" opens aws.amazon.com
    cookie_in_devops = partition_work.get_cookie("aws.amazon.com", "session_token")
    broadcasts = partition_work.broadcast_channels.get("auth_sync", [])

    print(f"Cookie in DevOps space for aws.amazon.com: {cookie_in_devops}")
    print(f"BroadcastChannel messages received in DevOps space: {broadcasts}")

    if cookie_in_devops == "SECRET_WORK_TOKEN":
        print("VERIFIED ARCHITECTURAL BEHAVIOR: Spaces sharing a Profile are NOT isolated sandboxes.")
        print("Any tab in 'DevOps' shares all cookies, service workers, and BroadcastChannels with 'Engineering'.")
        print("This is as designed for N:1 spaces, but poses a security/privacy pitfall if users assume spaces isolate accounts.")
        return True
    return False

# ==============================================================================
# SCENARIO 5: Crash Recovery & Session Restore State Disconnect
# ==============================================================================

def test_crash_recovery_session_disconnect():
    print("\n--- [TEST 5] Crash Recovery: SQLite vs Chromium SessionService Desynchronization ---")
    
    # 1. Simulate Chromium native SessionService storing SessionID (integer)
    chromium_session_tabs = [
        {"session_id": 101, "url": "https://github.com", "title": "GitHub", "history_index": 2},
        {"session_id": 102, "url": "https://linear.app", "title": "Linear", "history_index": 1},
        {"session_id": 103, "url": "https://news.ycombinator.com", "title": "HN", "history_index": 5},
    ]

    # 2. Simulate Re-Arc SQLite database storing item_id (UUID string)
    db = sqlite3.connect(":memory:")
    create_schema(db)
    now = time.time()
    db.execute("INSERT INTO profiles VALUES ('prof-1', 'Default', 'Personal', 1000)")
    db.execute("INSERT INTO spaces VALUES ('space-1', 'prof-1', 'Engineering', 'emoji', '💻', '{}', 1, 1000)")
    
    sqlite_items = [
        ("uuid-git-1", "space-1", "pinned", "GitHub PRs", "https://github.com", "GitHub", 1),
        ("uuid-lin-2", "space-1", "pinned", "Linear Tasks", "https://linear.app", "Linear", 2),
        ("uuid-hn-3", "space-1", "unpinned", "Hacker News", "https://news.ycombinator.com", "HN", 3),
    ]
    for item in sqlite_items:
        db.execute("INSERT INTO sidebar_items VALUES (?, ?, NULL, NULL, 'tab', ?, ?, ?, ?, 'allowAudio', ?, 0, ?, ?, NULL)",
                   (item[0], item[1], item[2], item[3], item[4], item[5], item[6], now, now))
    db.commit()

    # Browser crashes!
    # On restart, Chromium's SessionService restores 3 WebContents instances.
    # What data does restored WebContents have?
    # - SessionID, URL, NavigationEntry history, form data, scroll pos.
    # What does it NOT have?
    # - It does NOT have 'uuid-git-1', nor does it have 'space-1'!
    # Because ArcTabMetaData was stored via base::SupportsUserData (transient in-memory)!
    
    # Check if there is any foreign key or column linking session_id to item_id in SQLite schema:
    columns = [col[1] for col in db.execute("PRAGMA table_info(sidebar_items)").fetchall()]
    print(f"Columns in sidebar_items: {columns}")
    
    has_session_id = "session_id" in columns
    print(f"Does sidebar_items have a session_id column for SessionService reconciliation? {has_session_id}")

    if not has_session_id:
        print("CONFIRMED CRITICAL CRASH RECOVERY GAP:")
        print("Chromium SessionService restores tabs by integer SessionID, whereas Re-Arc tracks tabs by item_id (UUID).")
        print("Because base::SupportsUserData is NOT persisted by SessionService, after a crash restore,")
        print("the browser CANNOT reliably map restored WebContents to their respective Space or sidebar item")
        print("if URLs are duplicated, modified by redirects, or opened as blank/session restored pages!")
        return True
    return False

if __name__ == "__main__":
    print("==================================================================")
    print("RUNNING EMPIRICAL STRESS TESTS ON ARC RE-ENGINEERING ARCHITECTURE")
    print("==================================================================")
    
    results = {
        "FK Constraint on Space Deletion": test_foreign_key_space_deletion(),
        "Split View Pane Deletion Orphan State": test_split_view_child_pane_deletion_anomaly(),
        "Atomic Tab Relocation": test_moving_10_tabs_atomicity(),
        "Split View Min Width Geometry": test_split_view_geometry_minimum_width(),
        "Cross-Profile Little Arc Promotion Invariant": test_cross_profile_little_arc_promotion(),
        "StoragePartition Isolation Boundary": test_storage_partition_cross_space_leakage(),
        "Crash Recovery Session Reconciliation": test_crash_recovery_session_disconnect(),
    }

    print("\n==================================================================")
    print("EMPIRICAL HARNESS SUMMARY")
    print("==================================================================")
    for test_name, res in results.items():
        print(f"  {test_name:<45}: {'CRITICAL FINDING / GAP IDENTIFIED' if res else 'PASS / NO GAP'}")
    print("==================================================================")
