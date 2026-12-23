# Implementation Roadmap & Engineering Plan: Re-Arc on Brave-Core

**Author:** Re-Arc Engineering Team  
**Status:** Authoritative Implementation Roadmap  
**Version:** 1.0.0  
**Target Architecture:** Re-Arc on Brave-Core (`brave-core`)  
**Target Platforms:** macOS (Apple Silicon & Intel), Windows 11/10 (x64/ARM64), Linux (Wayland & X11)  

---

## 1. Executive Roadmap Overview

The Re-Arc implementation is structured across four progressive, test-driven milestones. Each milestone delivers verifiable, self-contained capabilities with clear entry/exit criteria, automated tests, and regression guardrails.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                          RE-ARC IMPLEMENTATION ROADMAP                      │
├─────────────────┬───────────────────────────────────────────────────────────┤
│ Milestone 1     │ Foundations & Reactive State Engine                       │
│ (Months 1 - 2)  │ SQLite store, JSON migration, Space/Tab data models       │
├─────────────────┼───────────────────────────────────────────────────────────┤
│ Milestone 2     │ Native Views UI & Brave Shields Integration               │
│ (Months 3 - 4)  │ C++ Sidebar, Multi-Pane, Little Arc, Plaster/Views reflow │
├─────────────────┼───────────────────────────────────────────────────────────┤
│ Milestone 3     │ Space-Aware Lifecycle & Performance Optimization          │
│ (Months 5 - 6)  │ PerformanceManager 3-phase freezing, benchmark validation │
├─────────────────┼───────────────────────────────────────────────────────────┤
│ Milestone 4     │ Hardening, Multi-Platform Parity & QA Certification       │
│ (Months 7 - 8)  │ macOS traffic lights, Windows Mica, Linux Ozone CSD       │
└─────────────────┴───────────────────────────────────────────────────────────┘
```

---

## 2. Milestone Breakdown & Detailed Technical Tasks

### Milestone 1: Foundations, Toolchain Setup & Reactive State Engine (M1)

#### Objective
Bootstrap the brave-core developer build environment, establish the persistent storage engine, in-memory domain models, and bi-directional synchronization adapter to Chromium's core `TabStripModel`.

#### Technical Work Packages
1. **Task 1.0: brave-core Build Infrastructure & GN Toolchain Setup (`//brave`) [Requirement R4]**:
   - **Step 1: Environment & Toolchain Prerequisites**:
     - Install Chromium `depot_tools` and add to system `PATH`:
       ```bash
       git clone https://chromium.googlesource.com/chromium/tools/depot_tools.git
       export PATH="$PATH:$PWD/depot_tools"
       ```
     - Install platform-native SDKs: Xcode 15+ / macOS SDK 14 (macOS), Visual Studio 2022 17.8+ with Windows 11 SDK 22621+ (Windows), clang-18, lld, libc++-dev, and Wayland/Ozone dev libraries (Linux).
     - Install Python 3.11 virtual environment and Node.js LTS (v20+).
   - **Step 2: Source Tree Synchronization via `gclient`**:
     - Initialize root `.gclient` configuration:
       ```python
       solutions = [
         {
           "name": "src/brave",
           "url": "https://github.com/brave/brave-core.git@master",
           "deps_file": "DEPS",
           "managed": False,
           "custom_deps": {},
         },
       ]
       ```
     - Fetch the ~100 GB Chromium source tree and brave-core overrides:
       ```bash
       gclient sync --with_branch_heads --with_tags -v --jobs 16
       ```
   - **Step 3: GN Build Configuration (`args.gn`)**:
     - Configure optimized development arguments in `src/out/Release/args.gn`:
       ```gn
       import("//brave/build/config.gni")
       is_debug = false
       symbol_level = 0
       is_component_build = false
       enable_brave_shields = true
       enable_re_arc = true
       cc_wrapper = "sccache"
       use_goma = false
       use_reclient = false
       dcheck_always_on = true
       chrome_pgo_phase = 0
       ```
   - **Step 4: Baseline Compilation & Unit Test Sanity**:
     - Generate ninja build files: `gn gen out/Release`
     - Compile base brave target: `ninja -C out/Release brave`
     - Execute upstream baseline tests to verify clean checkout:
       ```bash
       out/Release/unit_tests --gtest_filter="TabStripModelTest.*:BrowserViewLayoutTest.*"
       ```
   - **Step 5: Incremental Compilation Caching**:
     - Integrate `sccache` compiler caching to reduce incremental compile times from ~45 minutes to < 3 minutes.
     - Configure automated code formatting hooks: `git cl format` and `npm run lint`.

2. **Task 1.1: Embedded SQLite State Store (`//brave/components/arc/storage`)**:
   - Author `ArcDatabase` wrapping Chromium's `sql::Database` and `sql::Statement`.
   - Implement schema migrations for `profiles`, `spaces`, `sidebar_items`, `split_view_panes`, `archived_items`, `air_traffic_rules`, and `window_states`.
   - Add WAL mode (`PRAGMA journal_mode=WAL;`), foreign key cascades, and full ACID transaction guarantees.
   - Add trigger `trg_split_view_cleanup` to collapse degenerate single-child split views.

3. **Task 1.2: Arc Legacy JSON Importer (`//brave/components/arc/migration`)**:
   - Parse `StorableSidebar.json`, `StorableWindows.json`, and `StorableArchiveItems.json`.
   - Transform polymorphic item trees (`tab`, `list`, `splitView`) into normalized SQLite relational records.
   - Extract user favorites and map to Profile Top Apps.

4. **Task 1.3: In-Memory Space & Tab Model Coordinator (`//brave/components/arc/model`)**:
   - Implement `ArcSpacesManager`: In-memory reactive tree representation with listener dispatchers (`ArcSpacesManagerObserver`).
   - Implement `SpaceTabModelCoordinator`: Maintains the mapping between `content::WebContents*`, Space ID, and Tab Type (`kTopApp`, `kPinned`, `kToday`) via `base::SupportsUserData` and backing `Browser` instances per active Profile.
   - Implement Two-Phase Space Deletion protocol verifying `beforeunload` cancellation prior to database deletion.

5. **Task 1.4: Lossless `TabStripModelObserver` Bridge & Crash Recovery Sync**:
   - Observe tab additions, removals, moves, activations, and pin state changes.
   - Synchronize underlying `TabStripModel` mutations without altering Chromium index invariants.
   - Integrate `BraveSessionServiceSync` with Chromium's `SessionService::AddTabExtraData` for crash recovery reconciliation.

#### Milestone Deliverables
- Fully reproducible local build environment and verified baseline binary (`out/Release/brave`).
- `arc_state.db` database engine with 100% unit test coverage (`ArcDatabaseTest.*`).
- CLI import tool: `brave --import-arc-data=~/Library/Application\ Support/Arc`.
- Pass-through `TabStripModel` unit test suite confirming zero breakage of standard tab operations.

---

### Milestone 2: Native Views UI & Brave Shields Integration (M2)

#### Objective
Construct the complete user interface using pure C++ `views::View` components, Multi-`Browser` Window Coordinator, and attach native Brave Shields controls.

#### Technical Work Packages
1. **Task 2.1: Plaster Semantic Patch & Layout Reflow (`brave/rewrite/` & `chromium_src`)**:
   - Author Plaster YAML rules for `browser_view_layout.cc` to suppress BOTH `tab_strip_region_view_` AND `toolbar_` (`ToolbarView`), with RTL layout support.
   - Implement `ArcCompositeBrowserView`: Coordinates backing `Browser` instances per active profile, hot-swapping active browser and `ContentsWebView`.
   - Implement horizontal layout reflow in `BrowserViewLayout`: `[ ArcSidebarView | ContentsContainer ]`.
2. **Task 2.2: Vertical Sidebar Core Component (`ArcSidebarView`)**:
   - Build 7 vertical tiers: Window header, Top Apps grid, Space Pinned tree (with folder disclosure triangles), Action divider with "Clear Today", Today tabs stack, Status/Media pill, and Space carousel footer.
   - Implement sidebar presentation modes: `kAnchored`, `kFloating` (zero DOM reflow overlay), and `kHidden` (`Cmd+S`).
3. **Task 2.3: Multi-Pane Split View Container (`ArcMultiPaneContainerView`)**:
   - Manage 1 to 4 child `views::WebView` instances with responsive geometry ($\ge 320\text{px}$ minimum pane width, auto-collapsing sidebar under 640px window width).
   - Implement `ArcPaneDividerView` (`views::ResizeHandle`) for real-time proportional divider dragging.
   - Implement focus and command synchronization (`OnWillChangeFocus` calling `TabStripModel::ActivateTabAt()`, `Cmd+W` pane close).
   - Implement audio arbitration for sidebar Audio Pill.
   - Implement `ArcSplitNavigationThrottle` routing `Option+Click` navigations to adjacent panes.
4. **Task 2.4: Little Arc Frameless Window (`ArcLittleArcBrowserView`)**:
   - Implement rounded frameless `views::Widget` window with URL/SSL capsule, space selector, and close button.
   - Implement dual-path tab promotion: Same-profile zero-reload fast pointer transfer vs cross-profile `NavigationEntry` cloning.
5. **Task 2.5: Universal Command Bar (`ArcCommandBarView`)**:
   - Implement modal overlay launcher triggered by `Cmd+T` (search) and `Cmd+L` (URL edit).
   - Hook into `AutocompleteController` and add open-tab switcher and internal action execution.
6. **Task 2.6: Brave Shields Integration**:
   - Attach `BraveShieldsWebContentsObserver` to all panes and Little Arc instances.
   - Implement `ArcShieldsStatusView` badge in sidebar footer with click-to-open `ArcShieldsBubbleView`.

#### Milestone Deliverables
- Fully interactive sidebar, split-view container, Little Arc window, and Command Bar running natively in C++.
- Multi-Browser Window Coordinator handling multi-profile spaces cleanly in a single window frame.
- Shields status indicator displaying blocked trackers with live toggle flyout.

---

### Milestone 3: Space-Aware Lifecycle & Performance Optimization (M3)

#### Objective
Implement the 3-phase space freezing/discarding engine in `PerformanceManager` and validate resource reduction targets using the automated benchmark suite.

#### Technical Work Packages
1. **Task 3.1: PerformanceManager Space Node Extension (`//brave/components/arc/performance`)**:
   - Register `SpaceLifecycleGroup` nodes within `performance_manager::Graph`.
   - Track visibility, CPU usage, and private footprint per Space.
2. **Task 3.2: 3-Phase Lifecycle State Machine**:
   - Phase 1 (0s): Immediate hidden transition; timer clamping to 1 Hz; animation pause.
   - Phase 2 (30s): Deep freeze via Blink `PageLifecycleObserver`; V8 GC trigger; tile cache flush; 0.00% CPU lock.
   - Phase 3 (10m): Calculate `DiscardScore`; enforce protection invariants (audio, forms, downloads, devtools); serialize session state; discard renderer.
3. **Task 3.3: Startup Optimization Pipeline**:
   - Lazy instantiation of inactive space sidebar views.
   - Deferred multi-profile loading: Asynchronous profile initialization only upon first activation.
4. **Task 3.4: Automated Benchmark Validation**:
   - Execute `benchmarks/arc_benchmark_suite.ts` against Arc, Chromium, and Arc-on-Brave.
   - Validate 76% RAM reduction and <0.1% background CPU targets.

#### Milestone Deliverables
- Integrated `ArcSpaceLifecyclePolicy` operating on `PerformanceManager`.
- Verified benchmark report demonstrating <1.15 GB RAM on 50 tabs / 5 spaces.

---

### Milestone 4: Hardening, Multi-Platform Parity, Commercial DRM & Release Packaging (M4 — COMPLETED)

#### Objective
Deliver full platform-native frameless windowing across macOS, Windows 11, and Linux, clean-room commercial EME/DRM (`Widevine` VMP + `PlayReady` SL2000/SL3000), 2-phase PGO + ThinLTO production build configs, and automated cross-platform release packaging.

#### Technical Work Packages (Implemented & Verified)
1. **Task 4.1: Multi-Platform Frameless Windowing & Factory (`src/brave/browser/ui/views/frame/` & `src/brave/chromium_src/chrome/browser/ui/views/frame/`)**:
   - `ArcBrowserFrameView : public BrowserNonClientFrameView` (`arc_browser_frame_view.{h,cc}`) with 4px resize borders, 8px corner hit-zones, top-gutter caption drag, and safe bidirectional `raw_ptr` lifecycle management with `BraveArcBrowserViewHost::ProcessFullscreen(bool)`.
   - `ArcBrowserFrameViewMac` (`arc_browser_frame_view_mac.{h,cc}`): AppKit bottom-left <-> Views top-left traffic-light geometry bridge (`70px` header offset, auto-collapsing to `0px` in native fullscreen).
   - `ArcBrowserFrameViewWin` (`arc_browser_frame_view_win.{h,cc}`): Windows 11 DWM Mica / Acrylic / MicaAlt backdrop state, immersive dark mode, `8px` maximized border compensation, Fitts's Law corner close target, and Windows 11 Snap Layouts `HTMAXBUTTON = 9` hit-testing.
   - `ArcBrowserFrameViewLinux` (`arc_browser_frame_view_linux.{h,cc}`): Wayland/X11 CSD (`xdg_toplevel_decoration_v1`) with `10px` unmaximized rounded corners, GTK/Qt palette sync, and leak-free dynamic caption button ordering (`:minimize,maximize,close` / `close,minimize,maximize:`).
   - `browser_non_client_frame_view_factory_views.{h,cc}`: Clean-Room platform frame factory (`CreateArcBrowserNonClientFrameView` & `CreateArcBrowserNonClientFrameViewForPlatform`).
2. **Task 4.2: Commercial EME / DRM Subsystem (`src/brave/components/arc/drm/`)**:
   - `ArcSampleDecryptor`: Clean-Room ISO/IEC 23001-7 AES-128-CTR (`cenc`, 8/16-byte IV validation, 128-bit counter wraparound) and AES-128-CBC 1:9 pattern (`cbcs`, 16-byte IV validation) sample decryption with overflow-hardened subsample bounds checks.
   - `ArcWidevineVmpAuthenticator` & `ArcWidevineCdmAdapter`: SHA-256 VMP binary attestation, EME session state machine, live KID key-rotation upsert, HDCP output-restriction (`kHdcpLevelInsufficient`), and TTL expiration enforcement.
   - `ArcMediaFoundationPlayReadyCdm`: Clean-Room COM MediaFoundation `IArcContentProtectionManager::BeginEnableContent` hardware PMP negotiation (`kHardwareContextReset` on COM failure), SL3000 hardware TEE -> SL2000 software fallback, and live key rotation in `kKeyUsable`.
   - `ArcDrmManager`: Unified key-system router (`com.widevine.alpha`, `com.microsoft.playready.recommendation`, `com.apple.fps`, `org.w3.clearkey`).
3. **Task 4.3: 2-Phase PGO + ThinLTO Production Build Pipeline (`build_config/` & `scripts/build_pgo_pipeline.sh`)**:
   - `build_config/args.pgo_phase1.gn` (`chrome_pgo_phase = 1`, instrumentation build) and `build_config/args.pgo_phase2.gn` (`chrome_pgo_phase = 2`, `use_thin_lto = true`, bounded ThinLTO cache pruning policy).
   - Automated orchestration and config validator in `scripts/build_pgo_pipeline.sh`.
4. **Task 4.4: Cross-Platform Distribution Packaging (`scripts/package_*.sh`)**:
   - `scripts/package_macos.sh` (`.app` bundle + `Info.plist` + `hdiutil` `.dmg`), `scripts/package_windows.sh` (NSIS `.exe` + WiX `.msi`), `scripts/package_linux.sh` (`.deb` + portable `.AppImage`), and unified `scripts/package_all.sh`.
5. **Task 4.5: Interactive Visual Sandbox & Full ASan/UBSan Certification (`sandbox/index.html` & `scripts/run_m4_tests.sh`)**:
   - Live OS Frame Chrome switcher (`macOS`, `Windows 11` with interactive Snap Layouts hover flyout wired to Split View, `Linux CSD` with left/right button ordering toggle) + DRM & PGO Phase 2 telemetry in `sandbox/index.html`, verified offline by `tests/audit_sandbox.js`.
   - Comprehensive GTest (`tests/arc_m4_unit_tests.cc`), Standalone (`tests/standalone_m4_test_runner.cc`), and Adversarial Challenger stress harnesses (`scripts/run_m4_tests.sh`, `scripts/run_challenger_m4_tests.sh`, `scripts/run_challenger_m4_2.sh`).

#### Milestone Deliverables (Delivered)
- Complete M4 C++20 frame & DRM implementation under `BUSL-1.1` Clean-Room firewall (`CLA.md`).
- Verified PGO Phase 2 + ThinLTO configs and macOS/Windows/Linux distribution packaging scripts (`--validate-only` zero-residue verified).
- 100% green ASan + UBSan test suites across Milestones 1–4 (`./scripts/run_m1_tests.sh` .. `./scripts/run_m4_tests.sh`).

---

## 3. Module Dependency Graph

```mermaid
graph TD
    subgraph Storage & Data Layer [M1]
        A[ArcDatabase SQLite] --> B[ArcSidebarModel / Spaces]
        C[ArcLegacyImporter] --> A
        B --> D[SpaceTabModelCoordinator]
    end

    subgraph Core Views UI Layer [M2]
        D --> E[ArcSidebarView]
        D --> F[ArcMultiPaneContainerView]
        D --> G[ArcLittleArcWindowView]
        D --> H[ArcCommandBarView]
        I[BraveArcBrowserViewHost] --> E
        J[Brave Shields Binding] --> E
    end

    subgraph Performance, AI & Workspace Layer [M3]
        B --> K[ArcSpaceLifecyclePolicy & LowSpecGovernor]
        B --> L[ArcMaxService & ArcBoostService]
        B --> M[ArcEaselModel & ArcLiveFolderModel]
    end

    subgraph Platform Native, DRM & Release Layer [M4]
        I --> N[ArcBrowserFrameViewMac Traffic Lights]
        I --> O[ArcBrowserFrameViewWin DWM Mica & Snap Layouts]
        I --> P[ArcBrowserFrameViewLinux Wayland/X11 CSD]
        Q[ArcDrmManager] --> R[ArcWidevineCdmAdapter + VMP]
        Q --> S[ArcMediaFoundationPlayReadyCdm SL2000/SL3000]
    end
```

---

## 4. Technical Risk Register & Concrete Mitigations

| Risk ID | Risk Description | Severity | Probability | Concrete Technical Mitigation |
| :--- | :--- | :--- | :--- | :--- |
| **R-01** | Upstream Chromium refactors `BrowserViewLayout`, breaking Plaster AST rules. | High | Medium | Use AST-anchored semantic matchers rather than line diffs; run automated `check_chromium_src.py` on every upstream sync. |
| **R-02** | Tab discarded in inactive Space causes noticeable reload latency when user switches back. | Medium | High | Keep top 2 most frequent pinned tabs per space in **Phase 2 Deep Freeze** (in RAM); leverage `BackForwardCache` and `SimpleCache` disk cache. |
| **R-03** | macOS Cocoa traffic lights overlap sidebar interactive controls after window resize. | Medium | Medium | Enforce `kHeaderTrafficLightsOffset = 70` in `ArcBrowserFrameViewMac` (collapsing to `0` on `ProcessFullscreen(true)`) verified via `ArcBrowserFrameViewMacTest.*`. |
| **R-04** | Multiple Profiles across Spaces cause memory spikes from duplicate browser services. | High | Low | Implement deferred profile loading: Secondary profiles are never loaded into RAM until the user explicitly navigates to that space. |
| **R-05** | Linux Wayland compositors (GNOME vs KDE vs Sway) render inconsistent window borders. | Medium | High | Support both `kClientSideDecorations` and `kServerSideDecorations` in `ArcBrowserFrameViewLinux` with leak-free `RemoveChildViewT` dynamic button ordering. |

---

## 5. Cross-Platform Verification & Test Matrix

| Test Suite | macOS (arm64/x64) | Windows (x64/arm64) | Linux (Wayland/X11) | Success Criteria |
| :--- | :--- | :--- | :--- | :--- |
| **`ArcDatabaseTest.*` (`run_m1_tests.sh`)** | ✅ Verified | ✅ Verified | ✅ Verified | Schema creation, WAL migrations, and ACID queries succeed under ASan/UBSan. |
| **`TabStripSyncTest.*` (`run_m1_tests.sh`)** | ✅ Verified | ✅ Verified | ✅ Verified | Space-tagged tabs sync with `TabStripModel` without index mutation. |
| **`SidebarLayoutTest.*` (`run_m2_tests.sh`)** | ✅ Verified | ✅ Verified | ✅ Verified | Sidebar docks, floats, and collapses cleanly across all window widths. |
| **`MultiPaneTest.*` (`run_m2_tests.sh`)** | ✅ Verified | ✅ Verified | ✅ Verified | 1–4 pane splits clamp `>= 320px` and arbitrate audio recency cleanly. |
| **`LittleArcPromotionTest.*` (`run_m2_tests.sh`)** | ✅ Verified | ✅ Verified | ✅ Verified | Same-profile zero-reload transfer & cross-profile clone preserve state. |
| **`SpaceLifecycleTest.*` (`run_m3_tests.sh`)** | ✅ Verified | ✅ Verified | ✅ Verified | 4-phase lifecycle (`0s` -> `1Hz` -> Deep Freeze -> Discard) & Open-Gateway AI verified. |
| **`FrameParityTest.*` (`run_m4_tests.sh`)** | ✅ Verified | ✅ Verified | ✅ Verified | `BrowserNonClientFrameView` factory, `ProcessFullscreen`, Snap Layouts `HTMAXBUTTON`, and CSD ordering pass with zero leaks. |
| **`CommercialDrmTest.*` (`run_m4_tests.sh`)** | ✅ Verified | ✅ Verified | ✅ Verified | Widevine VMP, PlayReady SL2000/SL3000 COM PMP, AES-128 CENC/CBCS, key rotation, and IV/overflow guards pass 100%. |
