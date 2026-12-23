# Project: Re-Arc on Brave-Core

## Mission & Architecture Overview
A comprehensive technical blueprint and engineering architecture to reverse-engineer Arc Browser and faithfully recreate all its signature features natively on Brave Browser (`brave-core`) across macOS, Windows, and Linux. The system delivers superior performance (grounded 3-tier model: 76.2% idle minimum reduction to ~1,153 MB, 58%–61% steady-state reduction to 1,900–2,050 MB, <0.1% background CPU, ~520ms cold start) by eliminating Swift/AppKit IPC bridging in favor of native Chromium C++ `views::View`, Multi-`Browser` Window Coordination (`ArcCompositeBrowserView`), integrating Space-aware lifecycle policies (`PerformanceManager` over Mojo IPC), and leveraging native Brave Shields (adblock-rust, CNAME uncloaking, fingerprinting protection).

### High-Level Architecture Diagram
```
┌─────────────────────────────────────────────────────────────────────────────┐
│                       BrowserFrame (views::Widget)                         │
│  ┌───────────────────────────────────────────────────────────────────────┐  │
│  │ ArcCompositeBrowserView (Window Coordinator)                          │  │
│  │  ┌────────────────────────┬────────────────────────────────────────┐  │  │
│  │  │ ArcSidebarView (Views) │ ContentsContainerView                  │  │  │
│  │  │ ├─ Window Header       │ ┌────────────────────────────────────┐ │  │  │
│  │  │ ├─ Profile Top Apps    │ │ ArcMultiPaneContainerView          │ │  │  │
│  │  │ ├─ Spaces Carousel     │ │ (Hosts active WebViews)            │ │  │  │
│  │  │ ├─ Pinned Tabs Tree    │ └────────────────────────────────────┘ │  │  │
│  │  │ └─ Today Tabs List     │                                        │  │  │
│  │  └────────────────────────┴────────────────────────────────────────┘  │  │
│  └───────────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────────┘
                                  │
         ┌────────────────────────┴────────────────────────┐
         ▼                                                 ▼
┌──────────────────────────────────┐      ┌──────────────────────────────────┐
│ Backing Browser (Profile "Work")  │      │ Backing Browser (Profile "Pers") │
│ ├─ TabStripModel (Profile Work)  │      │ ├─ TabStripModel (Profile Pers)  │
│ ├─ StoragePartition "Work"       │      │ ├─ StoragePartition "Personal"   │
│ └─ Extensions & Keyed Services   │      │ └─ Extensions & Keyed Services   │
└──────────────────────────────────┘      └──────────────────────────────────┘
```

---

## Feature Inventory
Every identified feature from the Survey phase is enumerated below with its assigned milestone:

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | Vertical Sidebar (Docked) | Persistent left-hand collapsible vertical panel with 7 functional tiers | M1, M2 | Survey 1, 2 |
| 2 | Vertical Sidebar (Floating) | Zero-reflow overlay mode revealing on left-edge hover, dismiss on blur | M1, M2 | Survey 1, 2 |
| 3 | Vertical Sidebar (Hidden) | Immersive borderless web canvas (`Cmd+S` toggle) | M1, M2 | Survey 1, 2 |
| 4 | Spaces Navigation | Multi-space workspaces within a single window, instant carousel switching | M1, M2 | Survey 1, 2 |
| 5 | Multi-Browser Space-Profile Binding | Multi-Browser Window Coordinator managing backing Browser instances per Profile | M1, M2 | Survey 1, 2 |
| 6 | Profile Top Apps (Favorites) | Fixed icon tiles (4-12) scoped to Profile, persistent across all child spaces | M1, M2 | Survey 1 |
| 7 | Space Pinned Tabs | Persistent bookmarks/apps unique to each space, supporting nested groups | M1, M2 | Survey 1 |
| 8 | Today Tabs & Auto-Archive | Ephemeral session tabs with automated archiving after 12h/24h inactivity | M1, M2, M3 | Survey 1, 3 |
| 9 | Archive Viewer & Recovery | Searchable database of archived tabs with 1-click restore to original space | M1 | Survey 1 |
| 10 | Split View (2-4 Panes) | Responsive layouts ($\ge 320\text{px}$) with focus/command sync (`Cmd+W`) and audio arbitration | M1, M2 | Survey 1, 2 |
| 11 | Little Arc Overlay Window | Lightweight frameless window with dual-path promotion (zero-reload or NavEntry clone) | M1, M2 | Survey 1, 2 |
| 12 | In-Page Peek Modal | Link preview overlay before opening or promoting to tab | M1, M2 | Survey 1 |
| 13 | Air Traffic Control | Declarative URL-matching rules routing domains to specific Spaces or Little Arc | M1, M2 | Survey 1 |
| 14 | Universal Command Bar | `Cmd+T`/`Cmd+L` unified quick launcher with tensor ranking across tabs/history | M1, M2 | Survey 1 |
| 15 | Native C++ Views Integration | Pure `views::View` implementation eliminating Swift/AppKit IPC bridging | M2, M3 | Survey 2, 3 |
| 16 | Lossless TabStripModel Sync | Non-invasive `TabStripModelObserver` and `SessionService` extra data sync | M1, M2 | Survey 2 |
| 17 | Multi-Platform Frame Parity | macOS traffic lights, Windows DWM/Mica, Linux Ozone/Wayland/X11 CSD | M2 | Survey 2 |
| 18 | Brave Shields Native Binding | Tab-level `BraveShieldsWebContentsObserver`, adblock-rust, Shields badge | M2, M3 | Survey 2, 3 |
| 19 | Space-Aware Page Lifecycle | 4-phase freezing (hidden -> Phase 1.5 light sleep -> deep freeze -> discard) via Mojo IPC | M3 | Survey 3 |
| 20 | Rapid Cold/Warm Startup | Realistic ~520ms cold start, `ArcSpaceStubView`, `AXVirtualView`, and deferred profile loading | M3 | Survey 3 |
| 21 | Automated Benchmark Harness | Quantitative Puppeteer/CDP suite measuring RAM, CPU, startup, and tab latency | M3 | Survey 3 |
| 22 | Engineering Roadmap & Mitigations | Multi-phase development roadmap (including Task 1.0 GN toolchain setup) and risk register | M1, M4 | Survey 1, 2, 3 |
| 23 | Arc Max (0-MB Idle RAM AI Suite) | Stateless HTTPS/SSE AI suite (5-Second Previews, Ask on Page, Tidy Titles/Downloads/Tabs) via BYOK/Cloud/Ollama | M2, M3 | ADR-001 v2 |
| 24 | Easels, Notes & Smart Live Captures | Native C++ Canvas2D Easels/Notes with WebP on-demand refresh Live Captures (0 background battery drain) | M2, M4 | ADR-001 v2 |
| 25 | Live Folders & Arc Library Drawer | ETag-polled dynamic folders (GitHub PRs/CI) and bottom-sidebar Media/Downloads/Spaces/Archive Library | M2, M4 | ADR-001 v2 |
| 26 | Low-Spec Governor, Full DRM & Dual-License | `ReArcLowSpecGovernor` (Helium-class 4GB-8GB RAM optimization), PlayReady SL2000/3000 + Widevine VMP + FairPlay DRM, and Dual-Licensing (`CLA.md`, `COMMERCIAL-LICENSE.md`, `TRADEMARKS.md`) | M1, M3, M4 | ADR-001 v2 |

---

## Milestones

| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| M1 | Arc Reverse Engineering & State Models | Reverse engineering of all Arc features, state machines, data flows, and SQLite/JSON schemas | none | COMPLETED |
| M2 | Brave-Core Multi-Platform Architecture | System design on brave-core, Views hooks, TabStripModel sync, Multi-Pane, Little Arc, Brave Shields | M1 | COMPLETED |
| M3 | Performance Optimization & Benchmarking | Space-aware lifecycle policies, PerformanceManager integration, startup tuning, automated benchmark suite | M1, M2 | COMPLETED |
| M4 | Native Multi-Platform Frameless Window, Commercial DRM & Packaging | Multi-platform frameless window views (Mac, Win, Linux), Commercial DRM clean-room (Widevine + PlayReady COM), PGO Phase 2 + ThinLTO packaging pipeline, and verification suites | M1, M2, M3 | COMPLETED |

---

## Interface Contracts

### 1. `brave::SpaceTabModelCoordinator` ↔ `TabStripModel` (Multi-Browser Support)
- **`RegisterBrowserForProfile(Profile* profile, Browser* browser)`**: Registers backing browser instances for each active profile in the window.
- **`SyncTabToSpace(content::WebContents* contents, const std::string& space_id, TabType type)`**: Tags `WebContents` via `base::SupportsUserData` and writes `arc_item_id` into `SessionService` extra data.
- **`RequestCloseSpace(const std::string& space_id)`**: Executes Two-Phase Space Deletion: checks `beforeunload` cancellation across all tabs before committing database deletion.
- **`ActivateSpace(const std::string& space_id)`**: Resolves space profile; if profile changes, commands `ArcCompositeBrowserView` to hot-swap active `Browser` and `ContentsWebView`.
- **`ArchiveInactiveTodayTabs(base::TimeDelta threshold)`**: Queries Today tabs, moves expired tabs to SQLite Archive store, and cleanly closes `WebContents` via `TabStripModel::CloseWebContentsAt()`.

### 2. `ArcSidebarView` ↔ `BrowserViewLayout`
- **`GetPreferredSidebarWidth()`**: Returns current width constraint (`180px - 500px`) depending on `sidebar_mode_`.
- **`SetSidebarMode(SidebarMode mode)`**: Transitions between `kAnchored`, `kFloating`, `kHidden`. Notifies `BrowserViewLayout` to update `contents_container_` bounds.
- **`OnTrafficLightsPositionChanged(gfx::Point origin)`**: macOS-specific callback communicating frame bounds to `BrowserFrameViewMac`.

### 3. `ArcMultiPaneContainerView` ↔ `content::WebContents` (Split View Management)
- **`AttachSplitPane(content::WebContents* contents, SplitOrientation orientation)`**: Enforces $kMinSplitPaneWidth = 320\text{px}$; configures `ResizeHandle` divider.
- **`OnWillChangeFocus(views::View* focused_now)`**: Synchronizes focused split pane with `TabStripModel::ActivateTabAt()`.
- **`CloseFocusedPane()`**: Closes active split pane via `Cmd+W` without closing sibling panes.
- **`GetAudioArbitrationPane()`**: Returns the focused or last-audible pane for global Audio Pill binding.

### 4. `ArcSpaceLifecyclePolicy` ↔ `performance_manager::Graph` (Over Mojo IPC)
- **`OnSpaceVisibilityChanged(const std::string& space_id, bool is_visible)`**: Transitions all `PageNode` instances in space:
  - `is_visible == false`: 0s -> `PageLifecycleState::kHidden` (or Phase 1.5 1Hz Light Sleep for active WebSockets/WebRTC/SSE); 30s -> `PageLifecycleState::kFrozen` via Mojo `SetMemoryPressureLevel(kModerate)`; 10m -> `PageDiscardingHelper::Discard()`.
  - `is_visible == true`: Instant unfreeze (<35ms) or background tab reload on demand.

### 5. `brave::BraveSessionServiceSync` ↔ Chromium `SessionService`
- **`PersistTabMetadata(SessionID tab_id, const std::string& item_id, const std::string& space_id)`**: Writes Arc UUIDs into Chromium session restore stream via `AddTabExtraData`.
- **`ReconcileRestoredTabs(std::vector<content::WebContents*> restored_tabs)`**: Restores Space tags and links to `arc_state.db` on crash recovery.

---

## Code Layout

```
/Users/mike/Documents/re-arc/
├── PROJECT.md                                         # This master project contract
├── docs/
│   ├── ARC_REVERSE_ENGINEERING_SPEC.md                # Reverse engineering analysis, schemas, state models
│   ├── BRAVE_CORE_SYSTEM_ARCHITECTURE.md              # Brave-core system design, Views hooks, Shields
│   ├── PERFORMANCE_AND_BENCHMARK_SPEC.md              # Lifecycle policies, memory analysis, metrics
│   └── IMPLEMENTATION_ROADMAP_AND_PLAN.md             # 4-Phase execution roadmap, risk register, QA matrix
├── benchmarks/
│   ├── arc_benchmark_suite.ts                         # Executable Puppeteer/CDP benchmark runner
│   ├── package.json                                   # Benchmark suite package definition
│   └── tsconfig.json                                  # Benchmark TypeScript configuration
└── src/brave/ (Target brave-core source tree)
    ├── browser/ui/arc/                                # C++ Views: Sidebar, MultiPane, LittleArc, CommandBar
    ├── components/arc/                                # State engines, SQLite models, lifecycle coordinator
    ├── chromium_src/                                  # Upstream Chromium class header/source overrides
    └── rewrite/                                       # Plaster YAML semantic patching rules
```
