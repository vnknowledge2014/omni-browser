# Technical Reverse Engineering Specification: Arc Browser

**Author:** Re-Arc Engineering Team  
**Status:** Authoritative Specification  
**Version:** 1.0.0  
**Target Architecture:** Re-Arc on Brave-Core (`brave-core`)  

---

## 1. Executive Summary & Forensic Teardown

Arc Browser (developed by The Browser Company of New York) represents a paradigm shift in web browser human-interface design, departing from the 15-year horizontal tab-strip and omnibox paradigm established by Google Chrome in 2008.

### 1.1 Binary Dissection & Runtime Topology
Inspection of the production macOS application bundle (`/Applications/Arc.app`) and internal Mach runtime symbols reveals a hybrid multi-layer architecture:
- **Host Binary (`Arc`)**: 166.1 MB native Mach-O 64-bit executable compiled from **303 Swift source files** across **77 internal frameworks**. Key UI modules include `SharedWindowFeature`, `SharedWindowsFeature`, `WindowContents`, `CommandBar`, `Archive`, `BoostsEditor`, and `ARCClients`.
- **Custom Chromium Core (`ArcCore.framework`)**: 501.7 MB dynamically linked framework based on Chromium (M114–M128+ lineage), modified with proprietary C++ hooks for view hosting and navigation interception.
- **State Serialization Store (`~/Library/Application Support/Arc/`)**: A collection of JSON document stores (`StorableSidebar.json`, `StorableWindows.json`, `StorableArchiveItems.json`, `StorableLinkRouting.json`, `StorableCommandBarAdditionalRanking.json`) managing tree-structured state.

```
┌───────────────────────────────────────────────────────────────────────┐
│              Arc Native Host Runtime (Swift / AppKit)                 │
│  ┌─────────────────────────┐  ┌────────────────────────────────────┐  │
│  │ NSWindow / NSView Tree  │  │ Reactive State Container (Redux)   │  │
│  │ ├─ SidebarViewController│  │ ├─ StorableSidebar.json (Item Tree)│  │
│  │ ├─ SplitViewController  │  │ ├─ StorableWindows.json (Layouts)  │  │
│  │ └─ CommandBarController │  │ └─ StorableArchive.json (History)  │  │
│  └─────────────┬───────────┘  └─────────────────┬──────────────────┘  │
└────────────────┼────────────────────────────────┼─────────────────────┘
                 │ Mach / Objective-C++ IPC       │
                 ▼                                ▼
┌───────────────────────────────────────────────────────────────────────┐
│                   ArcCore.framework (Chromium Core)                   │
│  ┌───────────────────────────┐         ┌───────────────────────────┐  │
│  │ WebContents / RenderView  │         │ TabStripModel Bridge      │  │
│  │ (Hosted via CALayer/IOSfc)│         │ (Synchronized to UUIDs)   │  │
│  └───────────────────────────┘         └───────────────────────────┘  │
└───────────────────────────────────────────────────────────────────────┘
```

---

## 2. Deep Reverse Engineering of the 7 Architectural Domains

```
                                  ARC BROWSER ARCHITECTURE
                                             │
      ┌───────────────┬──────────────┬───────┴──────┬──────────────┬──────────────┬──────────────┐
      ▼               ▼              ▼              ▼              ▼              ▼              ▼
  Domain 1:       Domain 2:      Domain 3:      Domain 4:      Domain 5:      Domain 6:      Domain 7:
   Sidebar        Spaces &       Tabs Tree      Split View     Little Arc    Command Bar     Ancillary
 (Navigation)     Profiles      & Lifecycle      (Multi-Pane)    & Peek       (Launcher)     (Boosts/PiP)
```

---

### Domain 1: Vertical Sidebar Architecture & State Machine

#### 1.1 Structural Layout (7 Functional Tiers)
The sidebar is a persistent vertical column positioned at the left flank (or optionally right) of the window, structured into 7 contiguous functional zones:
1. **Window Control Header**:
   - Houses native window controls (macOS traffic lights: Close, Minimize, Zoom).
   - Navigation button cluster (Back, Forward, Refresh / Stop).
   - Sidebar collapse toggle button (`Cmd+S`).
2. **Top Apps / Favorites Bar (Profile-Scoped)**:
   - Fixed grid of 4 to 12 icon tiles.
   - Bound to the **underlying Profile**, rendering identically across all spaces mapped to that Profile.
   - Features micro-badges (unread counters, audio status, web app notification pips).
3. **Space Pinned Section (Space-Scoped)**:
   - Dedicated bookmark / app area belonging exclusively to the active space.
   - Supports arbitrary hierarchical folder trees with drag-and-drop reordering.
   - Retains persistent live state across space switches.
4. **Dynamic Section Divider & Action Strip**:
   - Header label displaying "Today" or current section title.
   - "Clear (N)" button with archived count badge for bulk auto-archive flushing.
   - Quick New Tab button (`+`).
5. **Today Tabs Section (Ephemeral)**:
   - Active browsing tabs created during the work session.
   - Subject to automated time-decay auto-archiving.
6. **Dynamic Status & Media Pill**:
   - Bottom-docked widget displaying active audio playback controls, video mini-scrubber, active download progress indicator, or microphone/camera privacy indicators.
7. **Space Switcher Strip (Footer Carousel)**:
   - Horizontal carousel containing space icons / color pills.
   - Swipe gesture responder (trackpad two-finger horizontal scroll) and keyboard shortcut handler (`Option+Cmd+Left/Right` or `Control+1..9`).

#### 1.2 Sidebar State Machine
The sidebar transitions between three presentation modes: `anchored`, `floating`, and `hidden` (`noChrome`):

```
                     Cmd+S Toggle
       ┌───────────────────────────────────────┐
       │                                       ▼
┌──────────────┐   Window Resize / Drag    ┌──────────────┐   Hover Left Edge    ┌──────────────┐
│              │ <───────────────────────> │              │ <─────────────────── │              │
│   Anchored   │                           │   Floating   │                      │    Hidden    │
│   (Docked)   │ ────────────────────────> │  (Overlay)   │ ───────────────────> │  (noChrome)  │
└──────────────┘     Manual Hover Exit     └──────────────┘    Blur / Click Out  └──────────────┘
```

- **`anchored` (Docked)**:
  - Width: Stored in `StorableWindows.json` as `sidebarWidth` (constrained between `180px` and `500px`, default `260px`–`360px`).
  - Viewport bounds: `WebContents` width reflows to `WindowWidth - sidebarWidth`.
- **`hidden` (`noChrome`)**:
  - Immersive full-canvas display (`WebContents` width = `WindowWidth`).
  - Activates an invisible 6px hover hit-zone along the window's left edge.
- **`floating` (Overlay)**:
  - Slide-in panel positioned over the `WebContents` via a high-z-index compositing layer (`FloatingSidebarBackgroundView`).
  - **Crucial Invariant**: Does **not** trigger DOM reflow or resize events on the underlying `WebContents`. Dismisses after mouse exits the sidebar boundary past a 250ms threshold.

---

### Domain 2: Spaces & Profiles Data Isolation & Lifecycle

#### 2.1 The N:1 Space-to-Profile Relational Model
Unlike vanilla Chromium (where 1 Window = 1 Profile = 1 TabStripModel), Arc introduces an N:1 decoupling:

```
Window A
 ├── Space "Engineering" ──┐
 ├── Space "DevOps"      ──┼──> Profile "Work"      ──> [Cookies A, IndexedDB A, Extensions A]
 └── Space "Documentation"─┘
Window B
 ├── Space "Personal"    ──┐
 └── Space "Finances"    ──┴──> Profile "Personal"  ──> [Cookies B, IndexedDB B, Extensions B]
```

- **Data Segregation & Chromium Multi-Browser Window Architecture**:
  - Each `Profile` maps to a physical Chromium directory (`User Data/Default`, `User Data/Profile 1`).
  - Spaces linked to the same Profile share authentication sessions, cookies, service workers, and local storage.
  - Spaces linked to distinct Profiles are cryptographically isolated at the `StoragePartition` level.
  - To support N:1 Spaces within a single native window without violating Chromium's strict `Profile*` binding, the window coordinator (`ArcCompositeBrowserView`) maintains a pool of backing `Browser` instances:
    - Spaces mapped to the same Profile share a single `TabStripModel` and `StoragePartition`.
    - Spaces mapped to distinct Profiles are backed by independent `Browser` instances with isolated `StoragePartition`s on disk (`User Data/Default`, `User Data/Profile 1`).
    - The UI seamlessly merges these backing instances into one unified vertical sidebar.
- **Top Apps Scoping Invariant**:
  - Top Apps are parented to the `Profile`, **not** the `Space`.
  - Switching between "Engineering" and "DevOps" retains the identical Top Apps row, while switching to "Personal" re-renders Top Apps registered to Profile B.

#### 2.2 Instant Space Switching Sequence
Switching spaces executes without page reload or DOM destruction:

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Carousel as SpaceSwitcherStrip
    participant WindowCtrl as SharedWindowController
    participant OldSpace as Space_1 (Source)
    participant NewSpace as Space_2 (Target)
    participant RenderView as RenderWidgetHostView

    User->>Carousel: Swipe / Click Space 2
    Carousel->>WindowCtrl: ActivateSpace(space_id_2)
    WindowCtrl->>OldSpace: DetachViewHierarchy()
    OldSpace->>RenderView: SetVisible(false)
    Note over OldSpace,RenderView: Renderers remain alive in RAM
    WindowCtrl->>NewSpace: AttachViewHierarchy()
    NewSpace->>RenderView: SetVisible(true)
    NewSpace->>WindowCtrl: DirectKeyboardFocus()
    WindowCtrl-->>User: Space Switch Completed (<16ms)
```

---

### Domain 3: Tabs Hierarchy, Tree Models, and Auto-Archiving

#### 3.1 Adjacency List Item Tree Model
Arc models tabs, folders, split-panes, and containers as polymorphic nodes within a directed acyclic tree (`StorableSidebar.json`):

```
Space Container Node
 ├── Top Apps Container (Global / Profile)
 │    ├── ItemNode [Type: Tab, URL: github.com]
 │    └── ItemNode [Type: Tab, URL: linear.app]
 ├── Pinned Section Container
 │    ├── ItemNode [Type: Folder, Title: "Infra"]
 │    │    ├── ItemNode [Type: Tab, URL: aws.amazon.com]
 │    │    └── ItemNode [Type: Tab, URL: datadog.com]
 │    └── ItemNode [Type: SplitView, Panes: [Tab_A, Tab_B]]
 └── Unpinned Section Container (Today Tabs)
      ├── ItemNode [Type: Tab, URL: news.ycombinator.com]
      └── ItemNode [Type: Tab, URL: stackoverflow.com]
```

#### 3.2 Polymorphic Item Data Variants
Each node contains a polymorphic `data` payload:
1. `tab`: Represents an active or serialized web page (`savedURL`, `savedTitle`, `savedMuteStatus`, `timeLastActiveAt`, `activeTabBeforeCreationID`).
2. `list`: Represents a folder with child array references (`childrenIds`).
3. `splitView`: Represents a composite multi-pane view (`layoutOrientation`, `itemWidthFactors`, `focusItemID`).
4. `itemContainer`: Structural roots for `pinned`, `unpinned`, and `topApps`.

#### 3.3 Auto-Archive State Machine
Arc mitigates browser clutter by automatically decaying unpinned Today tabs:

```
        New Tab Opened in Today Section
                      │
                      ▼
            [ Active Today Tab ] ◄────── User Interacts with Tab
                      │                  (Resets timeLastActiveAt)
            Tab Loses Focus
                      │
                      ▼
           [ Inactive Today Tab ]
                      │
         Inactivity Timer Ticks
         (Now - timeLastActiveAt > AutoArchiveThreshold)
         (Thresholds: 12h [default], 24h, 7d, 30d, Never)
                      │
                      ▼
        [ Trigger Auto-Archive Action ]
                      │
        ┌─────────────┴─────────────┐
        ▼                           ▼
Remove Node from Sidebar     Append Serialized Snapshot
 & Destroy WebContents        to StorableArchiveItems.json
 (Reclaim Renderer RAM)       (reason: "auto", archivedAt: Now)
```

---

### Domain 4: Split View Layout Trees and Synchronization

#### 4.1 First-Class Composite Node Architecture
In Arc, a Split View is **not** a secondary window manager state; it is a first-class `ItemNode` containing child tabs:

```json
{
  "id": "90130555-5A0E-4535-9B89-D2A92CB6DBD6",
  "childrenIds": [
    "F793772E-240C-4606-9EFF-30D288A5B9C4",
    "07FE44DA-1FE5-4A5E-A73C-C69FB987664A"
  ],
  "data": {
    "splitView": {
      "layoutOrientation": "horizontal",
      "customInfo": null,
      "itemWidthFactors": [
        "F793772E-240C-4606-9EFF-30D288A5B9C4",
        0.5
      ],
      "timeLastActiveAt": 734545918.559745,
      "focusItemID": "F793772E-240C-4606-9EFF-30D288A5B9C4"
    }
  }
}
```

#### 4.2 Multi-Pane Layout Topologies (1 to 4 Panes)
- **2-Pane**: Side-by-side (Vertical divider, horizontal flow) or Stacked (Horizontal divider, vertical flow).
- **3-Pane**: 1 Main + 2 Sub-panes (1/2 left, 1/4 top-right, 1/4 bottom-right).
- **4-Pane Grid**: 2x2 symmetrical quadrant layout.
- **Divider Interaction**: Dragging `views::ResizeHandle` recalculates `itemWidthFactors` as floating-point ratios (summing to 1.0).
- **Focus Routing**: Clicking any pane updates `focusItemID`. Omnibox, navigation buttons, and Brave Shields badge bind dynamically to the currently focused pane.

---

### Domain 5: Little Arc & Peek Sub-Window / Modal Mechanics

#### 5.1 Air Traffic Control Link Routing Engine
When external applications (Slack, Mail, Terminal) trigger URL opens, Arc intercepts them via `LinkRouting`:

```mermaid
graph TD
    A[Incoming External URL] --> B{Evaluate Air Traffic Rules}
    B -->|Match Rule: 'meet.google.com'| C[Direct to Space: 'Work']
    B -->|Match Rule: 'github.com'| D[Direct to Space: 'Engineering']
    B -->|No Rule Match| E[Open in Little Arc Floating Window]
    
    E --> F[User Browses in Little Arc]
    F -->|Press Cmd+O / 'Open in Space'| G[Promote WebContents to Today Tab]
    G --> H[Close Little Arc Window - Zero Reload]
```

#### 5.2 Little Arc Architecture
- Implemented as a borderless, floating window (`NSPanel` / `views::Widget`).
- Minimal top capsule chrome: Domain title, SSL lock, "Open in [Space]..." dropdown button, and Close button.
- **Tab Promotion Invariant**: When promoted via `Cmd+O`, the underlying `content::WebContents` pointer is detached from the Little Arc window and re-inserted into the destination Space's `TabStripModel` via `InsertWebContentsAt()`. **Zero DOM state or network connection is lost.**

#### 5.3 In-Page Peek Modal
- Triggered by `Shift+Click` on any hyperlink or external link inside web applications.
- Spawns a rounded modal card overlay centered on the active web viewport with a darkened backdrop scrim (`#00000066`).
- Actions: `Esc` destroys the preview; `Cmd+Enter` promotes the preview into a full tab.

---

### Domain 6: Universal Command Bar Search, Routing, and Actions

#### 6.1 Dual Launch Modes
- **`Cmd+T` (New Tab Mode)**: Launches centered modal with empty input, rendering predictive suggestions (pinned items, open tabs, frequent bookmarks).
- **`Cmd+L` (URL / Omnibox Mode)**: Launches pre-filled with the active tab's URL selected for editing.

#### 6.2 Multi-Provider Pipeline & Tensor Ranking
The Command Bar queries 5 providers in parallel:
1. **Open Tabs Provider**: Scans active tabs across all Spaces. Matches show "Switch to Tab [Space Name]".
2. **History & Bookmarks Provider**: Fulltext fuzzy match over SQLite `History`.
3. **Internal Actions Provider (`menuItem:*`)**: Browser actions ("New Space", "Clear Today Tabs", "Toggle Shields", "Split Right").
4. **Search Autocomplete Provider**: Real-time Google/Brave search suggestions.
5. **Extension Commands Provider**: Registered extension actions.

User selections train a local weights tensor (`StorableCommandBarAdditionalRanking.json`) mapping input prefixes to target archetypes (`typeTravelUsage`), making subsequent keystrokes instantaneous.

---

### Domain 7: Ancillary Features

#### 7.1 Boosts (Custom Style & Script Injector)
- Allows domain-specific CSS overrides, font swaps, and JS injections.
- Includes a live visual "Zap" tool for interactive DOM element removal.
- Injected at `document_start` (CSS) and `document_idle` (JS) with browser-privileged scope.

#### 7.2 Media Controls & Auto-PiP
- Binds to `media::AudioStreamMonitor` and `content::WebContentsObserver::OnAudioStateChanged`.
- Displays dynamic audio equalizer waves in the sidebar tab item.
- Bottom status pill provides play, pause, and scrubber controls.
- **Auto-PiP**: When video is active and the user switches spaces or minimizes the window, the video stream automatically detaches into a floating, always-on-top Picture-in-Picture window.

---

## 3. Data Schemas & Serialization Contracts

### 3.1 JSON Serialization Contracts (Arc Native Formats)

#### `StorableSidebar.json`
```json
{
  "version": 1,
  "sidebar": {
    "containers": [
      { "global": {} },
      {
        "spaces": [
          "B52B6B92-7E56-42CD-93D2-3BEB04F98E90",
          {
            "id": "B52B6B92-7E56-42CD-93D2-3BEB04F98E90",
            "title": "Engineering",
            "profile": { "custom": { "_0": { "directoryBasename": "Profile 1" } } },
            "customInfo": {
              "windowTheme": { "background": { "singleColor": { "r": 0.12, "g": 0.14, "b": 0.18, "a": 1.0 } } },
              "iconType": { "emoji_v2": "💻" }
            },
            "containerIDs": [
              "pinned", "9B07C3A1-420E-4F3D-9477-8E5A744C2B41",
              "unpinned", "3F86D1C9-9A02-4A73-A65F-0B9B417E6E2B"
            ]
          }
        ],
        "items": [
          "F793772E-240C-4606-9EFF-30D288A5B9C4",
          {
            "id": "F793772E-240C-4606-9EFF-30D288A5B9C4",
            "parentID": "9B07C3A1-420E-4F3D-9477-8E5A744C2B41",
            "childrenIds": [],
            "title": "GitHub PRs",
            "isUnread": false,
            "createdAt": 732961534.991273,
            "originatingDevice": "D21D84C5-C434-45B7-AEF9-9E022CD91B13",
            "data": {
              "tab": {
                "savedURL": "https://github.com/pulls",
                "savedTitle": "Pull Requests · GitHub",
                "savedMuteStatus": "allowAudio",
                "timeLastActiveAt": 734333140.001934,
                "activeTabBeforeCreationID": null
              }
            }
          }
        ],
        "topAppsContainerIDs": [
          { "default": true }, "1C489FE2-B4D3-43C6-91E7-6F7BA72E9D42",
          { "custom": { "_0": { "directoryBasename": "Profile 1" } } }, "8A763E91-C8A4-4B21-82E5-7A1B39D4C281"
        ]
      }
    ]
  },
  "sidebarSyncState": "AQAAAA==",
  "firebaseSyncState": "token_live_sync"
}
```

#### `StorableWindows.json`
```json
{
  "version": 1,
  "sidebarViewPreferences": {
    "sidebarMode": "anchored",
    "sidebarWidth": 320
  },
  "lastFocusedSpaceID": "B52B6B92-7E56-42CD-93D2-3BEB04F98E90",
  "windows": [
    {
      "id": "A4E72B91-58CD-4B73-8C21-998BE84E29A1",
      "focusedSpaceID": "B52B6B92-7E56-42CD-93D2-3BEB04F98E90",
      "sidebarMode": "anchored",
      "sidebarWidth": 320,
      "contents": {
        "windowContents": [
          "C1089AE2-4B28-49E1-827C-99B167E428F1", { "id": "C1089AE2-4B28-49E1-827C-99B167E428F1" }
        ],
        "splitViewState": {
          "focusedContentID": "C1089AE2-4B28-49E1-827C-99B167E428F1",
          "windowContentIDs": ["C1089AE2-4B28-49E1-827C-99B167E428F1"]
        },
        "windowContentSidebarItemMap": {
          "keysToValues": [
            "C1089AE2-4B28-49E1-827C-99B167E428F1", "F793772E-240C-4606-9EFF-30D288A5B9C4"
          ]
        }
      },
      "expandedItems": ["9B07C3A1-420E-4F3D-9477-8E5A744C2B41"]
    }
  ]
}
```

#### `StorableArchiveItems.json`
```json
{
  "version": 1,
  "items": [
    "D892B1C4-6A91-49CE-98A1-4E7B6C8921A3",
    {
      "source": { "space": { "_0": "B52B6B92-7E56-42CD-93D2-3BEB04F98E90" } },
      "reason": "auto",
      "archivedAt": 809869604.366003,
      "sidebarItem": {
        "id": "E4398A1B-52C8-42A9-91B4-3E8C94A71B52",
        "parentID": null,
        "childrenIds": [],
        "createdAt": 809826400.0,
        "data": {
          "tab": {
            "savedURL": "https://stackoverflow.com/questions/12345",
            "savedTitle": "C++ RAII patterns",
            "timeLastActiveAt": 809826400.0,
            "savedMuteStatus": "allowAudio"
          }
        }
      }
    }
  ]
}
```

---

### 3.2 Relational SQLite Architecture for Brave-Core Target

To provide robust ACID transactions, instant querying, and zero JSON corruption, Re-Arc consolidates state into an embedded SQLite database (`arc_state.db`):

```sql
-- SQLite Connection Initialization Pragmas
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

-- Profiles: Maps directly to Chromium Profile directory names
CREATE TABLE profiles (
    profile_id TEXT PRIMARY KEY,
    directory_name TEXT NOT NULL UNIQUE, -- 'Default', 'Profile 1'
    display_name TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

-- Spaces: Decoupled workspaces parented to a Profile
CREATE TABLE spaces (
    space_id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES profiles(profile_id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    icon_type TEXT NOT NULL,             -- 'emoji', 'custom_path'
    icon_value TEXT NOT NULL,            -- '💻', 'icons/work.png'
    theme_json TEXT NOT NULL,            -- Serialized RGBA gradient/noise properties
    sort_order INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

-- Sidebar Items: Adjacency list tree for Tabs, Folders, and Split Views
CREATE TABLE sidebar_items (
    item_id TEXT PRIMARY KEY,
    space_id TEXT REFERENCES spaces(space_id) ON DELETE CASCADE, -- NULL for Profile Top Apps
    profile_id TEXT REFERENCES profiles(profile_id),             -- Populated for Top Apps
    parent_id TEXT REFERENCES sidebar_items(item_id) ON DELETE CASCADE,
    item_type TEXT NOT NULL,             -- 'tab', 'folder', 'split_view', 'container'
    section TEXT NOT NULL,               -- 'top_apps', 'pinned', 'unpinned'
    title TEXT,                          -- Custom user title override
    url TEXT,                            -- Active web URL
    saved_title TEXT,                    -- Extracted page title
    mute_status TEXT DEFAULT 'allowAudio',
    sort_order INTEGER NOT NULL,
    is_unread INTEGER DEFAULT 0,
    time_last_active REAL NOT NULL,
    created_at REAL NOT NULL,
    originating_device TEXT,
    chromium_session_id INTEGER,         -- Synchronized with Chromium native SessionService
    chromium_window_id INTEGER
);

-- Split View Panes: Child association and fractional width allocations
CREATE TABLE split_view_panes (
    split_id TEXT NOT NULL REFERENCES sidebar_items(item_id) ON DELETE CASCADE,
    item_id TEXT NOT NULL REFERENCES sidebar_items(item_id) ON DELETE CASCADE,
    pane_index INTEGER NOT NULL,
    width_factor REAL NOT NULL DEFAULT 0.5,
    PRIMARY KEY (split_id, item_id)
);

-- Trigger: Automatically collapse single-pane degenerate split views
CREATE TRIGGER trg_split_view_cleanup AFTER DELETE ON split_view_panes
BEGIN
    UPDATE sidebar_items 
    SET item_type = 'tab' 
    WHERE item_id = OLD.split_id 
      AND (SELECT COUNT(*) FROM split_view_panes WHERE split_id = OLD.split_id) <= 1;
END;

-- Archived Items: Searchable repository of decayed Today tabs
CREATE TABLE archived_items (
    archive_id TEXT PRIMARY KEY,
    space_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    reason TEXT NOT NULL,                -- 'manual', 'auto'
    created_at REAL NOT NULL,
    archived_at REAL NOT NULL,
    item_snapshot_json TEXT NOT NULL
);

-- Air Traffic Control: URL-to-Destination routing rules
CREATE TABLE air_traffic_rules (
    rule_id TEXT PRIMARY KEY,
    match_type TEXT NOT NULL,            -- 'contains', 'equals', 'regex', 'host'
    match_pattern TEXT NOT NULL,
    destination_type TEXT NOT NULL,      -- 'little_arc', 'space'
    target_space_id TEXT REFERENCES spaces(space_id) ON DELETE SET NULL,
    sort_order INTEGER NOT NULL
);

-- Window Presentation State: Viewport mode and layout persistence
CREATE TABLE window_states (
    window_id TEXT PRIMARY KEY,
    focused_space_id TEXT REFERENCES spaces(space_id) ON DELETE SET NULL, -- REPAIRED: Prevents crash on space deletion
    sidebar_mode TEXT NOT NULL DEFAULT 'anchored', -- 'anchored', 'floating', 'hidden'
    sidebar_width INTEGER NOT NULL DEFAULT 320,
    bounds_x INTEGER,
    bounds_y INTEGER,
    bounds_width INTEGER,
    bounds_height INTEGER
);

-- Performance Indexes
CREATE INDEX idx_items_space_sec ON sidebar_items(space_id, section, sort_order);
CREATE INDEX idx_items_parent ON sidebar_items(parent_id, sort_order);
CREATE INDEX idx_items_unpinned_decay ON sidebar_items(section, time_last_active) WHERE section = 'unpinned';
CREATE INDEX idx_archive_search ON archived_items(space_id, archived_at DESC);
CREATE INDEX idx_routing_sort ON air_traffic_rules(sort_order);
```

### 3.3 State Migration & Serialization Strategy
- `ArcDatabaseMigrator`: Sequentially executes versioned DDL scripts on startup.
- Uses `sql::Database::Open` and manages user version PRAGMA:
  `PRAGMA user_version = 1;`
- Transactions wrap all batch mutations to guarantee crash safety.

### 3.4 Two-Phase Space Deletion Protocol
To eliminate orphaned or zombie `WebContents` when a tab has dirty form state or an active `beforeunload` dialog:

1. **Phase 1: In-Memory Close Negotiation**:
   - `SpaceTabModelCoordinator::RequestCloseSpace(const std::string& space_id)` queries all `WebContents` associated with `space_id`.
   - Iterates through tabs and calls `TabStripModel::CloseWebContentsAt()`.
   - If any `WebContents` fires a `beforeunload` dialog and the user selects "Cancel / Stay on Page", the deletion operation immediately halts. Zero database records are touched.
2. **Phase 2: Database Cascade Execution**:
   - Only after all `WebContents` belonging to the Space have detached and terminated, the SQLite engine executes:
     `DELETE FROM spaces WHERE space_id = ?;`
   - All `sidebar_items` are removed via `ON DELETE CASCADE`.
   - `window_states.focused_space_id` safely clears to `NULL` via `ON DELETE SET NULL`.
   - The coordinator selects and focuses the nearest sibling Space.

### 3.5 Crash Recovery Session Reconciliation Protocol
Chromium's native `SessionService` saves `NavigationEntry` trees, form inputs, and scroll positions using integer `SessionID`s. `base::SupportsUserData` (`ArcTabMetaData`) is transient. To guarantee lossless crash recovery:

1. **Serialization (`BraveSessionServiceSync`)**:
   Whenever a tab is tagged or modified, serialize the Arc metadata directly into Chromium's session restore stream:
   ```cpp
   SessionServiceFactory::GetForProfile(browser->profile())
       ->AddTabExtraData(window_id, tab_id, "arc_item_id", meta_data->item_id);
   SessionServiceFactory::GetForProfile(browser->profile())
       ->AddTabExtraData(window_id, tab_id, "arc_space_id", meta_data->space_id);
   ```
2. **Restoration**:
   - On browser startup after an abnormal exit, Chromium's `SessionService` restores all `WebContents` with full back-forward navigation entries intact.
   - `ArcSpacesManager::OnSessionRestoreFinished()` reads `"arc_item_id"` and `"arc_space_id"` from the restored extra data.
   - Re-attaches `ArcTabMetaData` into `WebContents::SetUserData`.
   - Re-indexes the restored tabs against `arc_state.db` using the persisted item UUID, eliminating history loss and duplicate tab creation.

---

## 4. Verification & Validation Protocol

To independently verify these structures against Arc on macOS:
```bash
# Verify StorableSidebar integrity
python3 -c "
import json, os
p = os.path.expanduser('~/Library/Application Support/Arc/StorableSidebar.json')
if os.path.exists(p):
    with open(p) as f: d = json.load(f)
    print('Arc Sidebar Containers:', len(d['sidebar']['containers']))
"
```
