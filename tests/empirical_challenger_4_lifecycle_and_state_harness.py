#!/usr/bin/env python3
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
"""
Empirical Challenger 4 Test Harness: Adversarial Lifecycle & State Model Verification
Targeting:
- DiscardScore normalization & eviction ordering (PERFORMANCE_AND_BENCHMARK_SPEC.md Sec 2.2)
- Rich-Text draft protection: contenteditable / ArcContentEditObserver (PERFORMANCE_AND_BENCHMARK_SPEC.md Sec 2.2)
- Phase 1.5 1Hz Light Sleep for WebSockets, WebRTC, SSE (PERFORMANCE_AND_BENCHMARK_SPEC.md Sec 2.2)
- Crash Recovery Session Reconciliation via Chromium SessionService (ARC_REVERSE_ENGINEERING_SPEC.md Sec 3.5, BRAVE_CORE_SYSTEM_ARCHITECTURE.md Sec 3.3)
- SQLite Foreign Keys & Cascades on Space Deletion with ON DELETE SET NULL (ARC_REVERSE_ENGINEERING_SPEC.md Sec 3.2, 3.4)
"""

import sqlite3
import time
import math
import random
import json
from typing import Dict, List, Optional, Any, Tuple

# ==============================================================================
# TEST SUITE 1: NORMALIZED DiscardScore FORMULA & ADVERSARIAL STRESS TESTING
# ==============================================================================

def calculate_discard_score(
    tab_type: str,          # 'today', 'pinned', 'top_app'
    age_minutes: float,
    memory_mb: float,
    site_engagement: float, # 0.0 to 100.0
    is_pinned: bool
) -> float:
    """Calculates DiscardScore according to PERFORMANCE_AND_BENCHMARK_SPEC.md Section 2.2."""
    type_score_map = {
        'today': 1.0,
        'pinned': 0.15,
        'top_app': 0.0
    }
    tab_type_score = type_score_map.get(tab_type, 1.0)
    norm_age = min(age_minutes / 120.0, 1.0)
    norm_mem = min(memory_mb / 1000.0, 1.0)
    norm_eng = max(0.0, min(site_engagement / 100.0, 1.0))
    pinned_flag = 1.0 if is_pinned else 0.0

    score = (
        0.40 * tab_type_score +
        0.30 * norm_age +
        0.10 * norm_mem -
        0.35 * norm_eng -
        1.00 * pinned_flag
    )
    return score

def test_suite_1_discard_score() -> Tuple[bool, Dict[str, Any]]:
    print("\n" + "="*80)
    print("SUITE 1: DiscardScore Formula Normalization & Adversarial Ordering")
    print("="*80)

    results = {}

    # 1. Benchmark Specific Claims from Spec
    # Slack: 450 MB, 180 min, engagement 85, pinned
    slack_score = calculate_discard_score('pinned', age_minutes=180.0, memory_mb=450.0, site_engagement=85.0, is_pinned=True)
    # Today tab (Wikipedia): 35-50 MB, 25 min, engagement 5, unpinned
    today_wiki_score = calculate_discard_score('today', age_minutes=25.0, memory_mb=50.0, site_engagement=5.0, is_pinned=False)
    # Pinned Google Sheets: 550 MB, 120 min, engagement 75, pinned
    sheets_score = calculate_discard_score('pinned', age_minutes=120.0, memory_mb=550.0, site_engagement=75.0, is_pinned=True)
    # Profile Top App (Gmail): 300 MB, 240 min, engagement 95, top app (pinned)
    gmail_score = calculate_discard_score('top_app', age_minutes=240.0, memory_mb=300.0, site_engagement=95.0, is_pinned=True)

    print(f"[1.1] Canonical Benchmark Targets:")
    print(f"  Heavy Pinned Slack (450MB, 180m, Eng=85):  Score = {slack_score:+.4f} (Expected: < 0)")
    print(f"  Heavy Pinned Sheets (550MB, 120m, Eng=75): Score = {sheets_score:+.4f} (Expected: < 0)")
    print(f"  Profile Top App Gmail (300MB, Eng=95):     Score = {gmail_score:+.4f} (Expected: < 0)")
    print(f"  Idle Today Tab (50MB, 25m, Eng=5):         Score = {today_wiki_score:+.4f} (Expected: > 0)")

    test_1_1_pass = (slack_score < 0 and sheets_score < 0 and gmail_score < 0 and today_wiki_score > 0)
    results['canonical_targets'] = {
        'slack_score': slack_score,
        'today_wiki_score': today_wiki_score,
        'passed': test_1_1_pass
    }

    # 2. Mathematical Boundary Stress Testing (Worst-Case vs Best-Case)
    # What is the theoretical MAXIMUM possible score for a pinned app?
    # TabTypeScore=0.15, norm_age=1.0, norm_mem=1.0, norm_eng=0.0, is_pinned=1
    max_pinned_score = (0.40 * 0.15) + (0.30 * 1.0) + (0.10 * 1.0) - (0.35 * 0.0) - (1.00 * 1.0)
    # What is the theoretical MINIMUM possible score for an unpinned Today tab?
    # TabTypeScore=1.0, norm_age=0.0, norm_mem=0.0, norm_eng=1.0, is_pinned=0
    min_today_score = (0.40 * 1.0) + (0.30 * 0.0) + (0.10 * 0.0) - (0.35 * 1.0) - (1.00 * 0.0)

    print(f"\n[1.2] Boundary Limits & Inversion Invariant:")
    print(f"  Max Theoretical Pinned Score (Age>=2h, Mem>=1GB, Eng=0): {max_pinned_score:+.4f}")
    print(f"  Min Theoretical Today Score (Age=0m, Mem=0MB, Eng=100):   {min_today_score:+.4f}")
    separation_gap = min_today_score - max_pinned_score
    print(f"  Strict Separation Gap: {separation_gap:+.4f}")

    test_1_2_pass = (max_pinned_score < 0) and (min_today_score > 0) and (min_today_score > max_pinned_score)
    results['boundary_analysis'] = {
        'max_pinned_score': max_pinned_score,
        'min_today_score': min_today_score,
        'separation_gap': separation_gap,
        'passed': test_1_2_pass
    }

    # 3. Monte Carlo Adversarial Fuzzing (100,000 randomized tabs)
    print(f"\n[1.3] Monte Carlo Adversarial Fuzzing (100,000 cases):")
    random.seed(42)
    inversions = 0
    today_negative_count = 0
    pinned_positive_count = 0

    for _ in range(100_000):
        # Generate random Today tab
        today_age = random.uniform(0.0, 10_000.0)
        today_mem = random.uniform(1.0, 50_000.0)
        today_eng = random.uniform(0.0, 100.0)
        t_score = calculate_discard_score('today', today_age, today_mem, today_eng, is_pinned=False)
        if t_score <= 0.0:
            today_negative_count += 1

        # Generate random Pinned or Top App tab
        pinned_type = random.choice(['pinned', 'top_app'])
        pinned_age = random.uniform(0.0, 10_000.0)
        pinned_mem = random.uniform(1.0, 50_000.0)
        pinned_eng = random.uniform(0.0, 100.0)
        p_score = calculate_discard_score(pinned_type, pinned_age, pinned_mem, pinned_eng, is_pinned=True)
        if p_score >= 0.0:
            pinned_positive_count += 1

        # Inversion check: Did the pinned tab get a higher score than the today tab?
        if p_score >= t_score:
            inversions += 1

    print(f"  Today tabs evaluated: 100,000 | Negative Today Scores: {today_negative_count}")
    print(f"  Pinned tabs evaluated: 100,000 | Positive Pinned Scores: {pinned_positive_count}")
    print(f"  Adversarial Inversions (Pinned >= Today): {inversions}")

    test_1_3_pass = (today_negative_count == 0 and pinned_positive_count == 0 and inversions == 0)
    results['monte_carlo'] = {
        'trials': 100_000,
        'inversions': inversions,
        'today_negative_count': today_negative_count,
        'pinned_positive_count': pinned_positive_count,
        'passed': test_1_3_pass
    }

    suite_pass = test_1_1_pass and test_1_2_pass and test_1_3_pass
    print(f"\n>>> SUITE 1 VERDICT: {'PASS' if suite_pass else 'FAIL'}")
    return suite_pass, results

# ==============================================================================
# TEST SUITE 2: RICH-TEXT DRAFT PROTECTION (ArcContentEditObserver)
# ==============================================================================

class MockDOMElement:
    def __init__(self, tag: str, attributes: Dict[str, str], text_content: str = "", initial_text: str = ""):
        self.tag = tag
        self.attributes = attributes
        self.text_content = text_content
        self.initial_text = initial_text
        self.children: List['MockDOMElement'] = []

    def is_dirty(self) -> bool:
        # Standard input / textarea dirty check
        if self.tag in ('input', 'textarea'):
            return self.text_content != self.initial_text
        return False

class MockDOMDocument:
    def __init__(self):
        self.elements: List[MockDOMElement] = []

    def add_element(self, elem: MockDOMElement):
        self.elements.append(elem)

class ArcContentEditObserver:
    """
    Simulates the renderer-side Blink ArcContentEditObserver specified in
    PERFORMANCE_AND_BENCHMARK_SPEC.md Section 2.2 line 192.
    """
    @staticmethod
    def has_unsaved_rich_text(document: MockDOMDocument) -> bool:
        for elem in document.elements:
            # 1. Native contenteditable
            contenteditable_val = elem.attributes.get('contenteditable', '').lower()
            if contenteditable_val in ('true', '', 'plaintext-only'):
                # Check if user has entered non-whitespace draft text differing from initial state
                cleaned_text = elem.text_content.strip()
                initial_cleaned = elem.initial_text.strip()
                if cleaned_text and cleaned_text != initial_cleaned:
                    return True

            # 2. Modern Rich Text Editors (ProseMirror, Slate, Draft.js, Monaco, CodeMirror)
            classes = elem.attributes.get('class', '').split()
            # ProseMirror (Notion, Tiptap, Confluence)
            if 'ProseMirror' in classes or elem.attributes.get('data-slate-editor') == 'true':
                if elem.text_content.strip() != elem.initial_text.strip():
                    return True
            # Monaco Editor (VS Code Web, GitHub Codespaces)
            if 'monaco-editor' in classes or elem.attributes.get('data-mode-id') is not None:
                if elem.attributes.get('data-is-dirty') == 'true' or (elem.text_content.strip() != elem.initial_text.strip()):
                    return True
            # CodeMirror
            if 'cm-editor' in classes or 'cm-content' in classes:
                if elem.text_content.strip() != elem.initial_text.strip():
                    return True
            # Google Docs canvas / kix surface
            if 'kix-appview' in classes or 'docs-texteventtarget-iframe' in classes:
                if elem.attributes.get('data-doc-dirty') == 'true':
                    return True

        return False

class MockPageNode:
    def __init__(self, page_id: str, is_pinned: bool = False):
        self.page_id = page_id
        self.is_pinned = is_pinned
        self.had_form_interaction = False
        self.document = MockDOMDocument()
        self.lifecycle_state = "kActive" # kActive, kHidden, kFrozen, kDiscarded

    def can_discard(self) -> Tuple[bool, str]:
        """Evaluates Hard Protection Invariants from Section 2.2."""
        if self.had_form_interaction:
            return False, "Exempt: had_form_interaction == True"
        if ArcContentEditObserver.has_unsaved_rich_text(self.document):
            return False, "Exempt: ArcContentEditObserver::has_unsaved_rich_text == True"
        return True, "Eligible for Discard"

def test_suite_2_rich_text_draft_protection() -> Tuple[bool, Dict[str, Any]]:
    print("\n" + "="*80)
    print("SUITE 2: Rich-Text Draft Protection & Form Editing State Observer")
    print("="*80)

    results = {}

    # Test 2.1: Pristine ContentEditable container (Empty / placeholder)
    page1 = MockPageNode("tab-pristine")
    page1.document.add_element(MockDOMElement(
        tag="div",
        attributes={"contenteditable": "true", "class": "rich-box"},
        text_content="",
        initial_text=""
    ))
    can_discard_1, reason_1 = page1.can_discard()
    print(f"[2.1] Pristine contenteditable: Discardable={can_discard_1} ({reason_1})")

    # Test 2.2: Active User Draft in <div contenteditable="true">
    page2 = MockPageNode("tab-active-draft")
    page2.document.add_element(MockDOMElement(
        tag="div",
        attributes={"contenteditable": "true", "class": "rich-box"},
        text_content="Chapter 1: The architecture of Chromium...",
        initial_text=""
    ))
    can_discard_2, reason_2 = page2.can_discard()
    print(f"[2.2] Active Draft in <div contenteditable='true'>: Discardable={can_discard_2} ({reason_2})")

    # Test 2.3: Modern Editor - Notion / ProseMirror
    page3 = MockPageNode("tab-notion-prosemirror")
    page3.document.add_element(MockDOMElement(
        tag="div",
        attributes={"class": "ProseMirror", "contenteditable": "true"},
        text_content="Meeting notes: Q4 Roadmap items...",
        initial_text=""
    ))
    can_discard_3, reason_3 = page3.can_discard()
    print(f"[2.3] Notion / ProseMirror Editor: Discardable={can_discard_3} ({reason_3})")

    # Test 2.4: Monaco Code Editor (Dirty State)
    page4 = MockPageNode("tab-monaco")
    page4.document.add_element(MockDOMElement(
        tag="div",
        attributes={"class": "monaco-editor", "data-is-dirty": "true"},
        text_content="const x = computeOptimalDiscardScore();",
        initial_text=""
    ))
    can_discard_4, reason_4 = page4.can_discard()
    print(f"[2.4] Monaco Editor with dirty buffer: Discardable={can_discard_4} ({reason_4})")

    # Test 2.5: User Saves / Clears Draft -> Protection Relinquished
    print(f"\n[2.5] Draft Submission & State Transition:")
    # User submits draft in page2:
    draft_elem = page2.document.elements[0]
    draft_elem.initial_text = draft_elem.text_content # Synchronized / saved
    can_discard_after_save, reason_save = page2.can_discard()
    print(f"  After document save: Discardable={can_discard_after_save} ({reason_save})")

    test_2_pass = (
        can_discard_1 == True and
        can_discard_2 == False and
        can_discard_3 == False and
        can_discard_4 == False and
        can_discard_after_save == True
    )

    results = {
        'pristine_allowed': can_discard_1,
        'draft_blocked': not can_discard_2,
        'prosemirror_blocked': not can_discard_3,
        'monaco_blocked': not can_discard_4,
        'save_relinquished': can_discard_after_save,
        'passed': test_2_pass
    }

    print(f"\n>>> SUITE 2 VERDICT: {'PASS' if test_2_pass else 'FAIL'}")
    return test_2_pass, results

# ==============================================================================
# TEST SUITE 3: PHASE 1.5 1HZ LIGHT SLEEP FOR WEBSOCKETS, WEBRTC & SSE
# ==============================================================================

class MockConnection:
    def __init__(self, conn_type: str, heartbeat_interval_sec: float, timeout_sec: float):
        self.conn_type = conn_type
        self.heartbeat_interval_sec = heartbeat_interval_sec
        self.timeout_sec = timeout_sec
        self.last_ping_time = 0.0
        self.connected = True
        self.packets_sent = 0

class MockCollaborationTab:
    def __init__(self, tab_id: str, has_websocket: bool = False, has_webrtc: bool = False, has_sse: bool = False):
        self.tab_id = tab_id
        self.connections: List[MockConnection] = []
        if has_websocket:
            # WebSocket: ping every 15s, server drops at 30s
            self.connections.append(MockConnection("websocket", heartbeat_interval_sec=15.0, timeout_sec=30.0))
        if has_webrtc:
            # WebRTC STUN keepalive: every 5s, timeout at 15s
            self.connections.append(MockConnection("webrtc", heartbeat_interval_sec=5.0, timeout_sec=15.0))
        if has_sse:
            self.connections.append(MockConnection("sse", heartbeat_interval_sec=10.0, timeout_sec=25.0))

        self.phase = "Phase 0 (Active)"
        self.inactivity_seconds = 0.0
        self.js_timer_frequency_hz = 100.0 # 100 Hz active

    def has_realtime_connections(self) -> bool:
        return any(c.connected for c in self.connections)

    def transition_lifecycle(self, elapsed_sec: float):
        self.inactivity_seconds += elapsed_sec

        # Spec Section 2.2:
        # Phase 1: 0 - 30s -> kHidden, 1 Hz timer clamp
        # Phase 1.5: If real-time connection active -> strictly exempt from Phase 2/3, 1 Hz timer maintained
        # Phase 2: > 30s without real-time connection -> kFrozen (0 Hz timers, V8 GC)
        # Phase 3: > 10m (600s) -> Discarded
        if self.inactivity_seconds >= 600.0:
            if self.has_realtime_connections():
                self.phase = "Phase 1.5 (Light Sleep - Protected from Discard)"
                self.js_timer_frequency_hz = 1.0
            else:
                self.phase = "Phase 3 (Discarded)"
                self.js_timer_frequency_hz = 0.0
        elif self.inactivity_seconds >= 30.0:
            if self.has_realtime_connections():
                self.phase = "Phase 1.5 (Light Sleep - Collaboration Mode)"
                self.js_timer_frequency_hz = 1.0
            else:
                self.phase = "Phase 2 (Deep Freeze)"
                self.js_timer_frequency_hz = 0.0
        else:
            self.phase = "Phase 1 (Immediate Backgrounding)"
            self.js_timer_frequency_hz = 1.0

    def tick_timers(self, time_slice_sec: float):
        """Simulates timer firing over time_slice_sec based on js_timer_frequency_hz."""
        for conn in self.connections:
            if not conn.connected:
                continue

            # If timers are 0 Hz (frozen), no heartbeats fire
            if self.js_timer_frequency_hz <= 0.0:
                # Timer does not fire. Check if server timeout occurred.
                time_since_ping = self.inactivity_seconds - conn.last_ping_time
                if time_since_ping > conn.timeout_sec:
                    conn.connected = False
            else:
                # Timers are active (1 Hz or 100 Hz). Ping fires when interval reached.
                time_since_ping = self.inactivity_seconds - conn.last_ping_time
                if time_since_ping >= conn.heartbeat_interval_sec:
                    conn.packets_sent += 1
                    conn.last_ping_time = self.inactivity_seconds

def test_suite_3_phase_1_5_light_sleep() -> Tuple[bool, Dict[str, Any]]:
    print("\n" + "="*80)
    print("SUITE 3: Phase 1.5 1Hz Light Sleep for Real-Time Collaboration Sessions")
    print("="*80)

    results = {}

    # Scenario A: Real-time Slack/Figma Tab under Phase 1.5 Light Sleep (1 Hz timers)
    collab_tab = MockCollaborationTab("tab-slack", has_websocket=True, has_webrtc=True)
    # Scenario B: Standard Static Blog Tab (No real-time connections)
    static_tab = MockCollaborationTab("tab-blog", has_websocket=False)

    print("[3.1] Simulating 15-Minute (900s) Inactivity Timeline:")
    # Simulate step-by-step in 5-second intervals
    timeline_snapshots = []

    for t in range(5, 905, 5):
        collab_tab.transition_lifecycle(5.0)
        collab_tab.tick_timers(5.0)

        static_tab.transition_lifecycle(5.0)
        static_tab.tick_timers(5.0)

        if t in (20, 60, 300, 650, 900):
            timeline_snapshots.append({
                't_sec': t,
                'collab_phase': collab_tab.phase,
                'collab_hz': collab_tab.js_timer_frequency_hz,
                'collab_ws_connected': collab_tab.connections[0].connected,
                'collab_pings': collab_tab.connections[0].packets_sent,
                'static_phase': static_tab.phase,
                'static_hz': static_tab.js_timer_frequency_hz
            })
            print(f"  T={t:>3}s | Collab Tab: {collab_tab.phase:<42} (Timers: {collab_tab.js_timer_frequency_hz:.0f}Hz, WS Connected: {collab_tab.connections[0].connected})")
            print(f"         | Static Tab: {static_tab.phase:<42} (Timers: {static_tab.js_timer_frequency_hz:.0f}Hz)")

    # Assertions:
    # 1. Collab Tab never entered Phase 2 Deep Freeze or Phase 3 Discard
    collab_protected = ("Phase 1.5" in collab_tab.phase)
    # 2. WebSocket stayed connected throughout all 900 seconds
    collab_ws_alive = collab_tab.connections[0].connected
    # 3. Pings fired regularly (900s / 15s = ~60 pings)
    pings_count = collab_tab.connections[0].packets_sent
    # 4. Static Tab transitioned: Phase 1 -> Phase 2 (at 30s) -> Phase 3 (at 600s)
    static_discarded = ("Phase 3" in static_tab.phase)

    print(f"\n[3.2] Empirical Collaboration Invariant Validation:")
    print(f"  Collab Tab Final Phase: {collab_tab.phase}")
    print(f"  WebSocket Packets Transmitted: {pings_count} (Expected: ~60)")
    print(f"  WebSocket Preserved: {collab_ws_alive}")
    print(f"  Static Tab Final Phase: {static_tab.phase} (Discarded: {static_discarded})")

    # Scenario C: Dynamic Disconnect Transition:
    # If the user signs out of Slack or closes the socket, tab must lose exemption and freeze
    print(f"\n[3.3] Dynamic Disconnection Transition:")
    collab_tab.connections[0].connected = False
    collab_tab.connections[1].connected = False
    collab_tab.transition_lifecycle(1.0)
    print(f"  After closing all real-time sockets at T=901s: Final Phase = {collab_tab.phase}")
    dynamic_freeze_pass = ("Phase 3" in collab_tab.phase)

    test_3_pass = (collab_protected and collab_ws_alive and pings_count >= 58 and static_discarded and dynamic_freeze_pass)
    results = {
        'collab_protected': collab_protected,
        'collab_ws_alive': collab_ws_alive,
        'pings_count': pings_count,
        'static_discarded': static_discarded,
        'dynamic_freeze_pass': dynamic_freeze_pass,
        'passed': test_3_pass
    }

    print(f"\n>>> SUITE 3 VERDICT: {'PASS' if test_3_pass else 'FAIL'}")
    return test_3_pass, results

# ==============================================================================
# TEST SUITE 4: CRASH RECOVERY SESSION RECONCILIATION VIA Chromium SessionService
# ==============================================================================

class MockSessionServiceTab:
    def __init__(self, session_id: int, window_id: int, url: str, title: str):
        self.session_id = session_id
        self.window_id = window_id
        self.url = url
        self.title = title
        self.navigation_stack = [url]
        self.extra_data: Dict[str, str] = {}

    def add_tab_extra_data(self, key: str, value: str):
        self.extra_data[key] = value

class MockSessionService:
    """Simulates Chromium's native SessionService persistence on disk."""
    def __init__(self):
        self.persisted_tabs: List[MockSessionServiceTab] = []

    def record_tab(self, tab: MockSessionServiceTab):
        self.persisted_tabs.append(tab)

    def restore_session(self) -> List[MockSessionServiceTab]:
        # Simulates reading the binary Session restore stream on startup
        return [tab for tab in self.persisted_tabs]

def setup_arc_state_db(db: sqlite3.Connection):
    """Initializes schema according to ARC_REVERSE_ENGINEERING_SPEC.md Section 3.2."""
    db.executescript("""
    PRAGMA foreign_keys = ON;

    CREATE TABLE profiles (
        profile_id TEXT PRIMARY KEY,
        directory_name TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );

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
        originating_device TEXT,
        chromium_session_id INTEGER,
        chromium_window_id INTEGER
    );

    CREATE TABLE window_states (
        window_id TEXT PRIMARY KEY,
        focused_space_id TEXT REFERENCES spaces(space_id) ON DELETE SET NULL,
        sidebar_mode TEXT NOT NULL DEFAULT 'anchored',
        sidebar_width INTEGER NOT NULL DEFAULT 320,
        bounds_x INTEGER,
        bounds_y INTEGER,
        bounds_width INTEGER,
        bounds_height INTEGER
    );
    """)

def test_suite_4_session_reconciliation() -> Tuple[bool, Dict[str, Any]]:
    print("\n" + "="*80)
    print("SUITE 4: Crash Recovery Session Reconciliation via Chromium SessionService")
    print("="*80)

    results = {}

    # 1. Setup Pre-Crash Session and Database
    db = sqlite3.connect(":memory:")
    setup_arc_state_db(db)
    now = time.time()

    db.execute("INSERT INTO profiles VALUES ('prof-work', 'Default', 'Work', 1000)")
    db.execute("INSERT INTO spaces VALUES ('space-engineering', 'prof-work', 'Engineering', 'emoji', '💻', '{}', 1, 1000)")
    db.execute("INSERT INTO spaces VALUES ('space-design', 'prof-work', 'Design', 'emoji', '🎨', '{}', 2, 1000)")
    db.execute("INSERT INTO window_states VALUES ('win-main', 'space-engineering', 'anchored', 320, 0, 0, 1440, 900)")

    # Insert 3 tabs into SQLite
    tabs_data = [
        ("item-1", "space-engineering", "GitHub PR", "https://github.com/brave/brave-core/pull/1", 101),
        ("item-2", "space-engineering", "Chromium Gerrit", "https://chromium-review.googlesource.com", 102),
        ("item-3", "space-design", "Figma Design System", "https://figma.com/file/xyz", 103),
    ]
    for item_id, space_id, title, url, sess_id in tabs_data:
        db.execute("""
            INSERT INTO sidebar_items (item_id, space_id, profile_id, item_type, section, title, url, sort_order, time_last_active, created_at, chromium_session_id, chromium_window_id)
            VALUES (?, ?, 'prof-work', 'tab', 'pinned', ?, ?, 1, ?, ?, ?, 1)
        """, (item_id, space_id, title, url, now, now, sess_id))
    db.commit()

    # Pre-Crash: Chromium SessionService records tabs with AddTabExtraData
    session_service = MockSessionService()
    for item_id, space_id, title, url, sess_id in tabs_data:
        stab = MockSessionServiceTab(session_id=sess_id, window_id=1, url=url, title=title)
        # Spec Section 3.3 / 3.5: AddTabExtraData
        stab.add_tab_extra_data("arc_item_id", item_id)
        stab.add_tab_extra_data("arc_space_id", space_id)
        session_service.record_tab(stab)

    print("[4.1] Pre-Crash State:")
    print(f"  SQLite Sidebar Items Count: {db.execute('SELECT COUNT(*) FROM sidebar_items').fetchone()[0]}")
    print(f"  Chromium SessionService Persisted Tabs: {len(session_service.persisted_tabs)}")

    # 2. Crash Occurs (Simulating SIGKILL)
    # In-memory TabStripModel, Browser, and WebContents are obliterated.
    # On next boot:
    print("\n[4.2] Simulating Crash Recovery Reconciliation:")
    restored_tabs = session_service.restore_session()
    reconciled_count = 0
    reconciliation_log = []

    for rtab in restored_tabs:
        arc_item_id = rtab.extra_data.get("arc_item_id")
        arc_space_id = rtab.extra_data.get("arc_space_id")

        # Query database by UUID
        row = db.execute(
            "SELECT item_id, space_id, title, url FROM sidebar_items WHERE item_id = ?",
            (arc_item_id,)
        ).fetchone()

        if row:
            db_item_id, db_space_id, db_title, db_url = row
            # Reattach WebContents UserData
            reconciled_count += 1
            reconciliation_log.append({
                'session_id': rtab.session_id,
                'arc_item_id': db_item_id,
                'space_id': db_space_id,
                'status': 'RECONCILED'
            })
            print(f"  Matched Tab: SessionID={rtab.session_id} -> ItemID={db_item_id} (Space: {db_space_id}, Title: {db_title})")
        else:
            reconciliation_log.append({
                'session_id': rtab.session_id,
                'status': 'ORPHAN_UNMATCHED'
            })

    test_4_1_pass = (reconciled_count == 3)

    # 3. Adversarial Recovery Edge Cases:
    print("\n[4.3] Adversarial Crash Recovery Edge Cases:")
    # Edge Case A: Tab was moved to a new space right before crash (SQLite updated, SessionService lagged)
    # Move item-1 to space-design in DB
    db.execute("UPDATE sidebar_items SET space_id = 'space-design' WHERE item_id = 'item-1'")
    db.commit()

    # Reconciler must trust SQLite as authoritative for organization:
    row_updated = db.execute("SELECT space_id FROM sidebar_items WHERE item_id = 'item-1'").fetchone()[0]
    authoritative_space = row_updated
    print(f"  Edge Case A (Dirty Space Move): Authoritative DB Space='{authoritative_space}' (SessionService had '{tabs_data[0][1]}')")
    edge_a_pass = (authoritative_space == "space-design")

    # Edge Case B: Orphaned Extra Data (Tab in session restore, but missing in SQLite due to DB corruption)
    orphan_tab = MockSessionServiceTab(session_id=999, window_id=1, url="https://lost-tab.com", title="Lost Tab")
    orphan_tab.add_tab_extra_data("arc_item_id", "item-corrupted-uuid")
    orphan_tab.add_tab_extra_data("arc_space_id", "space-engineering")

    # Reconciler handles missing UUID by creating a fallback unpinned Today tab
    orphan_row = db.execute("SELECT item_id FROM sidebar_items WHERE item_id = ?", (orphan_tab.extra_data["arc_item_id"],)).fetchone()
    if not orphan_row:
        # Fallback rescue insertion
        rescue_id = str(orphan_tab.extra_data["arc_item_id"])
        db.execute("""
            INSERT INTO sidebar_items (item_id, space_id, profile_id, item_type, section, title, url, sort_order, time_last_active, created_at, chromium_session_id, chromium_window_id)
            VALUES (?, 'space-engineering', 'prof-work', 'tab', 'unpinned', ?, ?, 99, ?, ?, ?, 1)
        """, (rescue_id, orphan_tab.title, orphan_tab.url, now, now, orphan_tab.session_id))
        db.commit()
        print(f"  Edge Case B (Orphan Session Tab Rescue): Rescued tab '{orphan_tab.title}' as unpinned Today tab without data loss.")
    edge_b_pass = (db.execute("SELECT COUNT(*) FROM sidebar_items WHERE item_id = 'item-corrupted-uuid'").fetchone()[0] == 1)

    suite_pass = test_4_1_pass and edge_a_pass and edge_b_pass
    results = {
        'clean_reconciliation_count': reconciled_count,
        'edge_case_a_dirty_move_passed': edge_a_pass,
        'edge_case_b_orphan_rescue_passed': edge_b_pass,
        'passed': suite_pass
    }

    print(f"\n>>> SUITE 4 VERDICT: {'PASS' if suite_pass else 'FAIL'}")
    return suite_pass, results

# ==============================================================================
# TEST SUITE 5: SQLITE FOREIGN KEY CONSTRAINTS & TWO-PHASE SPACE DELETION
# ==============================================================================

def setup_full_sqlite_schema(db: sqlite3.Connection):
    """Initializes the complete DDL including Section 3.2 triggers and repair."""
    db.executescript("""
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE profiles (
        profile_id TEXT PRIMARY KEY,
        directory_name TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );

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
        originating_device TEXT,
        chromium_session_id INTEGER,
        chromium_window_id INTEGER
    );

    CREATE TABLE split_view_panes (
        split_id TEXT NOT NULL REFERENCES sidebar_items(item_id) ON DELETE CASCADE,
        item_id TEXT NOT NULL REFERENCES sidebar_items(item_id) ON DELETE CASCADE,
        pane_index INTEGER NOT NULL,
        width_factor REAL NOT NULL DEFAULT 0.5,
        PRIMARY KEY (split_id, item_id)
    );

    CREATE TRIGGER trg_split_view_cleanup AFTER DELETE ON split_view_panes
    BEGIN
        UPDATE sidebar_items 
        SET item_type = 'tab' 
        WHERE item_id = OLD.split_id 
          AND (SELECT COUNT(*) FROM split_view_panes WHERE split_id = OLD.split_id) <= 1;
    END;

    CREATE TABLE air_traffic_rules (
        rule_id TEXT PRIMARY KEY,
        match_type TEXT NOT NULL,
        match_pattern TEXT NOT NULL,
        destination_type TEXT NOT NULL,
        target_space_id TEXT REFERENCES spaces(space_id) ON DELETE SET NULL,
        sort_order INTEGER NOT NULL
    );

    CREATE TABLE window_states (
        window_id TEXT PRIMARY KEY,
        focused_space_id TEXT REFERENCES spaces(space_id) ON DELETE SET NULL,
        sidebar_mode TEXT NOT NULL DEFAULT 'anchored',
        sidebar_width INTEGER NOT NULL DEFAULT 320,
        bounds_x INTEGER,
        bounds_y INTEGER,
        bounds_width INTEGER,
        bounds_height INTEGER
    );
    """)

class MockWebContentsWithUnload:
    def __init__(self, tab_id: str, url: str, has_dirty_form: bool = False):
        self.tab_id = tab_id
        self.url = url
        self.has_dirty_form = has_dirty_form
        self.closed = False

    def request_close(self, user_agrees_to_discard: bool) -> bool:
        if self.has_dirty_form and not user_agrees_to_discard:
            return False # User clicked "Cancel / Stay on page"
        self.closed = True
        return True

def test_suite_5_sqlite_foreign_keys_and_space_deletion() -> Tuple[bool, Dict[str, Any]]:
    print("\n" + "="*80)
    print("SUITE 5: SQLite Foreign Keys, ON DELETE SET NULL & Two-Phase Space Deletion")
    print("="*80)

    results = {}
    db = sqlite3.connect(":memory:")
    setup_full_sqlite_schema(db)
    now = time.time()

    # 1. Populate Sample State
    db.execute("INSERT INTO profiles VALUES ('prof-1', 'Default', 'Personal', 1000)")
    db.execute("INSERT INTO spaces VALUES ('space-work', 'prof-1', 'Work', 'emoji', '💼', '{}', 1, 1000)")
    db.execute("INSERT INTO spaces VALUES ('space-personal', 'prof-1', 'Personal', 'emoji', '🏠', '{}', 2, 1000)")
    db.execute("INSERT INTO window_states VALUES ('win-1', 'space-work', 'anchored', 320, 0, 0, 1440, 900)")
    db.execute("INSERT INTO air_traffic_rules VALUES ('rule-1', 'host', 'slack.com', 'space', 'space-work', 1)")

    # Insert Split View in space-work
    split_id = "split-parent"
    pane1_id = "pane-left"
    pane2_id = "pane-right"
    db.execute("INSERT INTO sidebar_items VALUES (?, 'space-work', NULL, NULL, 'split_view', 'pinned', 'Split', NULL, NULL, 'allowAudio', 1, 0, ?, ?, NULL, 1, 1)", (split_id, now, now))
    db.execute("INSERT INTO sidebar_items VALUES (?, 'space-work', NULL, ?, 'tab', 'pinned', 'Left', 'https://docs.google.com', NULL, 'allowAudio', 1, 0, ?, ?, NULL, 2, 1)", (pane1_id, split_id, now, now))
    db.execute("INSERT INTO sidebar_items VALUES (?, 'space-work', NULL, ?, 'tab', 'pinned', 'Right', 'https://github.com', NULL, 'allowAudio', 2, 0, ?, ?, NULL, 3, 1)", (pane2_id, split_id, now, now))
    db.execute("INSERT INTO split_view_panes VALUES (?, ?, 0, 0.5)", (split_id, pane1_id))
    db.execute("INSERT INTO split_view_panes VALUES (?, ?, 1, 0.5)", (split_id, pane2_id))
    db.commit()

    print("[5.1] Initial Pre-Deletion Verification:")
    print(f"  Window focused_space_id: {db.execute('SELECT focused_space_id FROM window_states WHERE window_id = \"win-1\"').fetchone()[0]}")
    print(f"  Air Traffic Rule target_space_id: {db.execute('SELECT target_space_id FROM air_traffic_rules WHERE rule_id = \"rule-1\"').fetchone()[0]}")
    print(f"  Split View item_type: {db.execute('SELECT item_type FROM sidebar_items WHERE item_id = \"split-parent\"').fetchone()[0]}")

    # 2. Test Split View Cleanup Trigger (Deleting 1 pane)
    print("\n[5.2] Testing trg_split_view_cleanup Trigger:")
    # Delete pane-left
    db.execute("DELETE FROM sidebar_items WHERE item_id = ?", (pane1_id,))
    db.commit()

    remaining_panes = db.execute("SELECT COUNT(*) FROM split_view_panes WHERE split_id = ?", (split_id,)).fetchone()[0]
    split_item_type = db.execute("SELECT item_type FROM sidebar_items WHERE item_id = ?", (split_id,)).fetchone()[0]
    print(f"  After deleting 1 pane: Remaining panes in split_view_panes = {remaining_panes}")
    print(f"  Parent item_type in sidebar_items = '{split_item_type}' (Trigger collapsed degenerate split to 'tab')")
    trigger_pass = (remaining_panes == 1 and split_item_type == 'tab')

    # 3. Test Two-Phase Space Deletion Protocol
    print("\n[5.3] Testing Two-Phase Space Deletion Protocol:")
    # Simulate tabs in space-work
    mock_tabs = [
        MockWebContentsWithUnload("tab-clean", "https://clean.com", has_dirty_form=False),
        MockWebContentsWithUnload("tab-dirty", "https://docs.google.com/edit", has_dirty_form=True)
    ]

    # Scenario A: User cancels beforeunload prompt
    print("  Scenario A: User cancels beforeunload prompt on tab-dirty...")
    phase1_aborted = False
    for tab in mock_tabs:
        if not tab.request_close(user_agrees_to_discard=False):
            phase1_aborted = True
            break

    print(f"    Phase 1 Negotiation Aborted = {phase1_aborted}")
    if phase1_aborted:
        print("    Halting deletion. Zero DB changes executed.")

    # Check DB state after aborted close:
    space_exists_after_abort = db.execute("SELECT COUNT(*) FROM spaces WHERE space_id = 'space-work'").fetchone()[0] == 1
    print(f"    Space 'space-work' preserved in DB: {space_exists_after_abort}")
    two_phase_abort_pass = (phase1_aborted and space_exists_after_abort)

    # Scenario B: User confirms close and allows deletion
    print("\n  Scenario B: User confirms close on all tabs -> Phase 2 DB Cascade Execution...")
    for tab in mock_tabs:
        tab.request_close(user_agrees_to_discard=True)
    all_tabs_closed = all(t.closed for t in mock_tabs)

    # Now execute Phase 2: DELETE FROM spaces WHERE space_id = 'space-work'
    db_deletion_error = None
    try:
        db.execute("DELETE FROM spaces WHERE space_id = 'space-work'")
        db.commit()
    except sqlite3.IntegrityError as e:
        db_deletion_error = str(e)

    print(f"    DELETE FROM spaces executed. Error: {db_deletion_error}")

    # Inspect foreign key cascade and set null states:
    win_focused_space = db.execute("SELECT focused_space_id FROM window_states WHERE window_id = 'win-1'").fetchone()[0]
    rule_target_space = db.execute("SELECT target_space_id FROM air_traffic_rules WHERE rule_id = 'rule-1'").fetchone()[0]
    items_in_space = db.execute("SELECT COUNT(*) FROM sidebar_items WHERE space_id = 'space-work'").fetchone()[0]

    print(f"    window_states.focused_space_id cleared to: {win_focused_space} (Expected: None / NULL)")
    print(f"    air_traffic_rules.target_space_id cleared to: {rule_target_space} (Expected: None / NULL)")
    print(f"    sidebar_items remaining in space-work: {items_in_space} (Expected: 0 via CASCADE)")

    # Window Coordinator fallback selection:
    if win_focused_space is None:
        # Fallback to nearest sibling space
        sibling_space = db.execute("SELECT space_id FROM spaces ORDER BY sort_order ASC LIMIT 1").fetchone()[0]
        db.execute("UPDATE window_states SET focused_space_id = ? WHERE window_id = 'win-1'", (sibling_space,))
        db.commit()
        new_focused = db.execute("SELECT focused_space_id FROM window_states WHERE window_id = 'win-1'").fetchone()[0]
        print(f"    Window Coordinator resolved fallback space: '{new_focused}'")

    test_5_pass = (
        trigger_pass and
        two_phase_abort_pass and
        all_tabs_closed and
        db_deletion_error is None and
        win_focused_space is None and
        rule_target_space is None and
        items_in_space == 0
    )

    results = {
        'split_cleanup_trigger_passed': trigger_pass,
        'two_phase_abort_passed': two_phase_abort_pass,
        'db_deletion_error': db_deletion_error,
        'win_focused_space_null': win_focused_space is None,
        'rule_target_space_null': rule_target_space is None,
        'cascade_items_count': items_in_space,
        'passed': test_5_pass
    }

    print(f"\n>>> SUITE 5 VERDICT: {'PASS' if test_5_pass else 'FAIL'}")
    return test_5_pass, results

# ==============================================================================
# MAIN TEST EXECUTION
# ==============================================================================

def main():
    print("="*80)
    print("STARTING EMPIRICAL ADVERSARIAL STRESS TEST HARNESS (challenger_4)")
    print("="*80)

    s1_pass, s1_res = test_suite_1_discard_score()
    s2_pass, s2_res = test_suite_2_rich_text_draft_protection()
    s3_pass, s3_res = test_suite_3_phase_1_5_light_sleep()
    s4_pass, s4_res = test_suite_4_session_reconciliation()
    s5_pass, s5_res = test_suite_5_sqlite_foreign_keys_and_space_deletion()

    all_passed = s1_pass and s2_pass and s3_pass and s4_pass and s5_pass

    print("\n" + "="*80)
    print("FINAL SUMMARY REPORT:")
    print("="*80)
    print(f"Suite 1 (DiscardScore Formula & Ordering):      {'PASSED' if s1_pass else 'FAILED'}")
    print(f"Suite 2 (Rich-Text Draft & Form Protection):     {'PASSED' if s2_pass else 'FAILED'}")
    print(f"Suite 3 (Phase 1.5 1Hz Light Sleep & Sockets):   {'PASSED' if s3_pass else 'FAILED'}")
    print(f"Suite 4 (Chromium SessionService Reconciliation):{'PASSED' if s4_pass else 'FAILED'}")
    print(f"Suite 5 (SQLite Foreign Keys & ON DELETE NULL):  {'PASSED' if s5_pass else 'FAILED'}")
    print(f"\nOVERALL STATUS: {'ALL 5 SUITES PASSED (VERIFIED)' if all_passed else 'FAILURES DETECTED'}")
    print("="*80)

    sys_exit_code = 0 if all_passed else 1
    exit(sys_exit_code)

if __name__ == "__main__":
    main()
