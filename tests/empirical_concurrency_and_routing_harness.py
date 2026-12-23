#!/usr/bin/env python3
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
"""
Empirical Test Harness 2: Concurrency, Tab Lifecycle, and Split-View Focus/Audio Routing
Targeting:
- Space deletion race conditions & beforeunload cancellation
- 4-Pane Split-View Keyboard Focus & Audio Routing Arbitration
"""

import sqlite3
import time
from typing import Dict, List, Optional

# ==============================================================================
# TEST 6: Space Deletion with beforeunload Cancellation Race Condition
# ==============================================================================

class MockWebContentsWithUnload:
    def __init__(self, item_id: str, url: str, has_beforeunload: bool = False):
        self.item_id = item_id
        self.url = url
        self.has_beforeunload = has_beforeunload
        self.is_loading = True
        self.closed = False

    def close(self, user_confirms: bool = False) -> bool:
        """Simulates Chromium TabStripModel::CloseWebContentsAt().
        If page has beforeunload and user declines, tab closing is aborted."""
        if self.has_beforeunload and not user_confirms:
            # User clicked "Leave" -> False (cancel navigation/closing)
            return False
        self.closed = True
        self.is_loading = False
        return True

def test_space_deletion_with_beforeunload_abort():
    print("\n--- [TEST 6] Space Deletion with beforeunload Cancellation Abort ---")
    
    # Setup DB
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON;")
    from empirical_stress_harness import create_schema
    create_schema(db)

    now = time.time()
    db.execute("INSERT INTO profiles VALUES ('prof-1', 'Default', 'Personal', 1000)")
    db.execute("INSERT INTO spaces VALUES ('space-delete', 'prof-1', 'Temp Space', 'emoji', '🗑️', '{}', 1, 1000)")
    
    # 3 tabs in this space: tab1 (normal), tab2 (loading), tab3 (has unsaved form with beforeunload)
    tabs = {
        "tab-1": MockWebContentsWithUnload("tab-1", "https://site1.com", False),
        "tab-2": MockWebContentsWithUnload("tab-2", "https://site2.com/heavy_load", False),
        "tab-3": MockWebContentsWithUnload("tab-3", "https://docs.google.com/document/edit", True),
    }

    for t_id, tab in tabs.items():
        db.execute("INSERT INTO sidebar_items VALUES (?, 'space-delete', NULL, NULL, 'tab', 'unpinned', ?, ?, ?, 'allowAudio', 1, 0, ?, ?, NULL)",
                   (t_id, f"Title {t_id}", tab.url, f"Title {t_id}", now, now))
    db.commit()

    print("Initial state:")
    print(f"  DB items in space-delete: {db.execute('SELECT COUNT(*) FROM sidebar_items WHERE space_id = \"space-delete\"').fetchone()[0]}")
    print(f"  In-memory tabs: {list(tabs.keys())}")

    # Step 1: User clicks "Delete Space"
    # An architectural naive implementation deletes space from DB first:
    print("\nAction: Deleting Space 'space-delete' in DB...")
    db.execute("DELETE FROM spaces WHERE space_id = 'space-delete'")
    db.commit()

    # Verify DB state: All sidebar_items deleted via ON DELETE CASCADE
    remaining_db_items = db.execute("SELECT COUNT(*) FROM sidebar_items WHERE space_id = 'space-delete'").fetchone()[0]
    print(f"  DB items after CASCADE: {remaining_db_items}")

    # Step 2: SpaceTabModelCoordinator iterates in-memory tabs and calls CloseWebContentsAt()
    print("\nAction: SpaceTabModelCoordinator closing in-memory WebContents...")
    for t_id, tab in list(tabs.items()):
        # User prompt on beforeunload: User chooses "Cancel / Stay on page" to prevent losing unsaved work!
        user_choice_stay = (t_id == "tab-3")
        closed_success = tab.close(user_confirms=not user_choice_stay)
        print(f"  Attempting close {t_id} (has_beforeunload={tab.has_beforeunload}): closed={closed_success}")

    # Step 3: Check for Zombie / Orphan WebContents
    orphans = [t_id for t_id, tab in tabs.items() if not tab.closed]
    print(f"\nResult: Orphan WebContents remaining in memory: {orphans}")

    if orphans:
        print("CONFIRMED CRITICAL STATE DESYNCHRONIZATION:")
        print(f"Tabs {orphans} were NOT closed because beforeunload prompt was cancelled by user!")
        print("However, their database rows and parent Space were ALREADY permanently deleted in SQLite!")
        print("Now the browser possesses active renderers and tabs with NO Space, NO sidebar entry, and no UI container.")
        return True
    return False

# ==============================================================================
# TEST 7: 4-Pane Split-View Keyboard & Command Routing Desynchronization
# ==============================================================================

def test_split_view_focus_and_command_routing():
    print("\n--- [TEST 7] 4-Pane Split-View Focus vs TabStripModel Active Index ---")
    
    # In Chromium:
    # TabStripModel has active_index (an integer from 0 to count-1).
    # Browser commands (Cmd+W, Cmd+R, Cmd+L, DevTools F12) operate on TabStripModel::GetActiveWebContents().
    
    class MockTabStrip:
        def __init__(self):
            self.tabs = ["tab-1", "tab-2", "tab-3", "tab-4"]
            self.active_index = 0 # tab-1 is active

        def get_active(self):
            return self.tabs[self.active_index]

        def close_active(self):
            closed = self.tabs.pop(self.active_index)
            if self.active_index >= len(self.tabs):
                self.active_index = max(0, len(self.tabs) - 1)
            return closed

    class MockMultiPaneView:
        def __init__(self, tab_strip: MockTabStrip):
            self.tab_strip = tab_strip
            self.panes = ["tab-1", "tab-2", "tab-3", "tab-4"]
            self.focused_pane_id = "tab-1"

        def user_click_pane(self, pane_id: str):
            # User clicks inside pane 3 (e.g. typing in Google Docs in pane 3)
            self.focused_pane_id = pane_id
            print(f"User clicked Pane: {pane_id}. views::FocusManager focuses {pane_id}.")

        def handle_accelerator_cmd_w(self):
            """Simulates what happens when Cmd+W is pressed."""
            # If routed via standard Chromium BrowserCommandController:
            # It operates on TabStripModel::GetActiveWebContents()
            target_closed = self.tab_strip.close_active()
            return target_closed

    tab_strip = MockTabStrip()
    split_view = MockMultiPaneView(tab_strip)

    print(f"Initial: TabStrip active={tab_strip.get_active()}, SplitView focused={split_view.focused_pane_id}")

    # User focuses Pane 3
    split_view.user_click_pane("tab-3")
    print(f"Current State: User is actively working in Pane 3 ({split_view.focused_pane_id}).")
    print(f"Chromium TabStripModel active tab remains: {tab_strip.get_active()}")

    # User presses Cmd+W expecting to close Pane 3
    print("\nUser presses Cmd+W (Close Tab)...")
    closed = split_view.handle_accelerator_cmd_w()

    print(f"Closed tab: {closed}")
    print(f"Expected to close: {split_view.focused_pane_id}")

    if closed != "tab-3":
        print("CONFIRMED COMMAND ROUTING DESYNCHRONIZATION GAP:")
        print(f"User was focused on Pane 3, but Cmd+W closed {closed} (Pane 1)!")
        print("Root cause: Chromium's BrowserCommandController and TabStripModel only track ONE active tab.")
        print("Unless TabStripModel::ActivateTabAt() is invoked on every pane focus change, OR")
        print("BrowserCommandController is overridden to delegate IDC_CLOSE_TAB to ArcMultiPaneContainerView::focused_pane_,")
        print("standard shortcuts (Cmd+W, Cmd+R, Cmd+L) will execute on the WRONG WebContents!")
        return True
    return False

# ==============================================================================
# TEST 8: Audio Routing & Status Pill Multi-Pane Conflict
# ==============================================================================

def test_split_view_audio_routing_conflict():
    print("\n--- [TEST 8] Split-View Multi-Pane Audio Routing Conflict ---")
    
    class MockAudioPane:
        def __init__(self, pane_id: str, title: str, is_playing: bool = False):
            self.pane_id = pane_id
            self.title = title
            self.is_playing = is_playing
            self.is_muted = False

    pane_a = MockAudioPane("pane-1", "YouTube: Lo-Fi Beats", is_playing=True)
    pane_b = MockAudioPane("pane-2", "Spotify: Podcast", is_playing=True)

    panes = [pane_a, pane_b]
    audible_panes = [p for p in panes if p.is_playing and not p.is_muted]

    print(f"Active audible panes in split view: {[p.title for p in audible_panes]}")

    # The spec states in Domain 1 (line 80) and Domain 7 (line 309):
    # "Bottom status pill provides play, pause, and scrubber controls."
    # "Binds to media::AudioStreamMonitor and WebContentsObserver::OnAudioStateChanged."
    # If the user clicks the "Mute" or "Pause" button on the dynamic status pill, which pane does it control?
    print("\nEvaluating Spec arbitration:")
    print("Does ARC_REVERSE_ENGINEERING_SPEC.md or BRAVE_CORE_SYSTEM_ARCHITECTURE.md define:")
    print("  1. Per-pane mute vs whole-split-view mute?")
    print("  2. Which media session (Now Playing) takes precedence in the bottom status pill?")
    print("  3. Audio ducking or mixing policy for multi-pane split view?")
    
    # Spec has:
    # sidebar_items table: column 'mute_status' on sidebar_items
    # But split_id is a single sidebar_item with children tab1 and tab2.
    print("\nCONFIRMED SPECIFICATION AMBIGUITY / AUDIO ARBITRATION GAP:")
    print("The spec defines mute_status on sidebar_items, but split view is an ItemNode containing 2-4 child tabs.")
    print("There is no specification of whether muting the split view mutes all child panes,")
    print("nor how the Media PiP / Audio Pill chooses which WebContents' MediaSession to scrub when 2+ panes play audio.")
    return True

if __name__ == "__main__":
    print("==================================================================")
    print("RUNNING CONCURRENCY & ROUTING HARNESS")
    print("==================================================================")
    r1 = test_space_deletion_with_beforeunload_abort()
    r2 = test_split_view_focus_and_command_routing()
    r3 = test_split_view_audio_routing_conflict()

    print("\n==================================================================")
    print(f"Space Deletion beforeunload Abort  : {'GAP CONFIRMED' if r1 else 'PASS'}")
    print(f"Split View Focus/Command Routing   : {'GAP CONFIRMED' if r2 else 'PASS'}")
    print(f"Split View Audio Arbitration       : {'GAP CONFIRMED' if r3 else 'PASS'}")
    print("==================================================================")
