# Brave-Core System Architecture: Re-Arc Multi-Platform Engine

**Author:** Re-Arc Engineering Team  
**Status:** Authoritative Architectural Design  
**Version:** 1.0.0  
**Target Platform:** macOS, Windows, Linux  
**Base Upstream:** `brave-core` (Chromium M128+ lineage)  

---

## 1. System Overview & Core Philosophy

The Re-Arc architecture recreates the entire user experience of Arc Browser natively within Brave Browser (`brave-core`) without relying on the brittle Swift/AppKit/WinUI language bridges that plagued the original implementation. 

### 1.1 Architectural Invariants
1. **Zero Cross-Language Bridging**: The entire chrome, sidebar, multi-pane container, command bar, and floating windows are implemented in 100% pure C++ using Chromium's cross-platform `views::View` framework.
2. **TabStripModel Fidelity via Multi-Browser Window Coordinator**: In Chromium core, `Browser` and `TabStripModel` are strictly bound 1:1 to an immutable `Profile*`. Furthermore, `content::WebContents` has an immutable `content::BrowserContext*`. To support multiple Spaces mapping to distinct Profiles (N:1) within a single native top-level window without forking Chromium, Re-Arc implements the **Multi-`Browser` Window Coordinator** (`ArcCompositeBrowserView`). A single native OS window frame (`BrowserFrame`) hosts one coordinator. For each active Profile with spaces in that window, a backing `Browser` instance is maintained. Each `Browser` retains its own native, unforked `TabStripModel`. `ArcSidebarView` aggregates and renders all tabs across all backing browsers into a unified UI tree. When switching between spaces of different profiles, the coordinator hot-swaps the active `Browser` and its associated `ContentsWebView` in `BrowserViewLayout` with zero window destruction.
3. **Multi-Platform Parity**: A single unified C++ Views codebase runs identically on macOS (via Cocoa `NativeWidgetMac`), Windows (via DWM and `DesktopNativeWidgetAura`), and Linux (via Ozone / Wayland / X11).
4. **Deep Brave Shields Synergy**: Native privacy protections (Rust adblock engine, CNAME uncloaking, ephemeral site storage, and fingerprinting defense) are bound directly to each WebContents and surfaced in the sidebar.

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

## 2. Brave-Core Patching & Code Organization Model

Brave adheres to a strict 3-tier modification hierarchy that allows continuous, conflict-free rebasing against upstream Chromium releases:

```
Modification Hierarchy:
  Tier 1: Modular C++ in src/brave/ (Preferred, isolated build targets)
  Tier 2: chromium_src/ Preprocessor Overrides (Header injection & class subclassing)
  Tier 3: Plaster Semantic YAML Rewrites (AST-anchored surgical patches)
```

### 2.1 Plaster Semantic YAML Engine (`brave/rewrite/`)
Instead of fragile, line-numbered `.patch` files that fail upon upstream refactoring, Plaster defines declarative AST-anchored substitution rules. 

Example Plaster Rule: Suppressing Top TabStrip & Toolbar and Inserting Sidebar Hook:
`src/brave/rewrite/chrome/browser/ui/views/frame/browser_view_layout.cc.yaml`:
```yaml
patch:
  - pattern: |
      if (tab_strip_region_view_) {
        gfx::Rect tab_strip_region_bounds = ...;
        tab_strip_region_view_->SetBoundsRect(tab_strip_region_bounds);
      }
    action: replace
    target: |
      if (arc_sidebar_view_ && arc_sidebar_view_->GetVisible()) {
        // 1. Suppress standard top TabStrip
        if (tab_strip_region_view_) {
          tab_strip_region_view_->SetVisible(false);
        }
        
        // 2. Suppress standard top Omnibox toolbar
        if (toolbar_) {
          toolbar_->SetVisible(false);
        }

        // 3. Horizontal layout with RTL support
        int sidebar_width = arc_sidebar_view_->GetPreferredWidth();
        gfx::Rect sidebar_bounds;
        if (base::i18n::IsRTL()) {
          sidebar_bounds = gfx::Rect(vertical_layout_rect.right() - sidebar_width,
                                     vertical_layout_rect.y(),
                                     sidebar_width,
                                     vertical_layout_rect.height());
          vertical_layout_rect.Inset(gfx::Insets::TLBR(0, 0, 0, sidebar_width));
        } else {
          sidebar_bounds = gfx::Rect(vertical_layout_rect.x(),
                                     vertical_layout_rect.y(),
                                     sidebar_width,
                                     vertical_layout_rect.height());
          vertical_layout_rect.Inset(gfx::Insets::TLBR(0, sidebar_width, 0, 0));
        }
        arc_sidebar_view_->SetBoundsRect(sidebar_bounds);
      } else {
        if (tab_strip_region_view_) {
          gfx::Rect tab_strip_region_bounds = ...;
          tab_strip_region_view_->SetBoundsRect(tab_strip_region_bounds);
        }
        if (toolbar_) {
          gfx::Rect toolbar_bounds = ...;
          toolbar_->SetBoundsRect(toolbar_bounds);
        }
      }
```

### 2.2 `chromium_src` File Overrides with Preprocessor Hooks
Chromium headers and source files are extended using `#define` override chains.
In `src/brave/chromium_src/chrome/browser/ui/views/frame/browser_view.h`:
```cpp
#ifndef BRAVE_CHROMIUM_SRC_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_VIEW_H_
#define BRAVE_CHROMIUM_SRC_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_VIEW_H_

#define BrowserView BraveBrowserViewOverride
#include "../../../../../chrome/browser/ui/views/frame/browser_view.h"
#undef BrowserView

namespace brave {
class ArcSidebarView;
class ArcMultiPaneContainerView;
}

class BrowserView : public BraveBrowserViewOverride {
 public:
  explicit BrowserView(std::unique_ptr<Browser> browser);
  ~BrowserView() override;

  brave::ArcSidebarView* arc_sidebar_view() { return arc_sidebar_view_; }
  brave::ArcMultiPaneContainerView* multi_pane_container() { return multi_pane_container_; }

  // Overridden from BrowserWindow / views::ClientView
  void Layout(PassKey) override;
  void OnTabStripModelChanged(
      TabStripModel* tab_strip_model,
      const TabStripModelChange& change,
      const TabStripSelectionChange& selection) override;

 private:
  raw_ptr<brave::ArcSidebarView> arc_sidebar_view_ = nullptr;
  raw_ptr<brave::ArcMultiPaneContainerView> multi_pane_container_ = nullptr;
};

#endif  // BRAVE_CHROMIUM_SRC_CHROME_BROWSER_UI_VIEWS_FRAME_BROWSER_VIEW_H_
```

### 2.3 GN Build Target (`//brave/browser/ui/arc:arc_views`)
All Re-Arc components are built as an independent, modular GN target:
`src/brave/browser/ui/arc/BUILD.gn`:
```gn
import("//build/config/ui.gni")

source_set("arc_views") {
  sources = [
    "arc_sidebar_view.cc",
    "arc_sidebar_view.h",
    "arc_spaces_manager.cc",
    "arc_spaces_manager.h",
    "arc_multi_pane_container_view.cc",
    "arc_multi_pane_container_view.h",
    "arc_pane_divider_view.cc",
    "arc_pane_divider_view.h",
    "arc_command_bar_view.cc",
    "arc_command_bar_view.h",
    "arc_command_bar_controller.cc",
    "arc_command_bar_controller.h",
    "arc_shields_status_view.cc",
    "arc_shields_status_view.h",
    "arc_shields_bubble_view.cc",
    "arc_shields_bubble_view.h",
    "little_arc/arc_little_arc_browser_view.cc",
    "little_arc/arc_little_arc_browser_view.h",
    "little_arc/arc_little_arc_frame_view.cc",
    "little_arc/arc_little_arc_frame_view.h",
    "split_view/arc_split_tab_helper.cc",
    "split_view/arc_split_tab_helper.h",
    "split_view/arc_split_navigation_throttle.cc",
    "split_view/arc_split_navigation_throttle.h",
  ]

  deps = [
    "//base",
    "//brave/components/brave_shields/browser",
    "//chrome/browser/ui",
    "//components/omnibox/browser",
    "//content/public/browser",
    "//skia",
    "//ui/base",
    "//ui/color",
    "//ui/gfx",
    "//ui/views",
  ]
}
```

---

## 3. Chromium Views Layout & Hook Points

### 3.0 Multi-`Browser` Window Coordinator (`ArcCompositeBrowserView`)
To support multiple Spaces mapping to distinct Profiles (N:1) within a single native top-level window without forking Chromium, `ArcCompositeBrowserView` acts as the root window coordinator:

```cpp
// src/brave/browser/ui/arc/arc_composite_browser_view.h
namespace brave {

class ArcCompositeBrowserView : public BrowserView {
 public:
  ArcCompositeBrowserView(std::unique_ptr<Browser> initial_browser,
                          ArcSpacesManager* spaces_manager);
  ~ArcCompositeBrowserView() override;

  // Space & Profile Activation
  void SwitchToSpace(const std::string& space_id);

  // TabStripModel Delegation
  TabStripModel* GetActiveTabStripModel() const;
  Browser* GetActiveBrowser() const { return active_browser_; }

  // Views Overrides
  void Layout(PassKey) override;
  gfx::Size GetMinimumSize() const override;

 private:
  Browser* GetOrCreateBrowserForProfile(Profile* profile);
  void SwapActiveBrowser(Browser* new_browser);

  raw_ptr<ArcSpacesManager> spaces_manager_ = nullptr;
  raw_ptr<ArcSidebarView> arc_sidebar_view_ = nullptr;
  raw_ptr<ArcMultiPaneContainerView> multi_pane_container_ = nullptr;

  // Backing Browser pool: 1 Browser per active Profile in this window
  std::map<Profile*, std::unique_ptr<Browser>> profile_browsers_;
  raw_ptr<Browser> active_browser_ = nullptr;
};

}  // namespace brave
```

Implementation logic for `SwapActiveBrowser`:
```cpp
void ArcCompositeBrowserView::SwapActiveBrowser(Browser* new_browser) {
  if (active_browser_ == new_browser)
    return;

  // 1. Detach old browser's active WebContentsView from layout container
  if (active_browser_) {
    content::WebContents* old_contents = active_browser_->tab_strip_model()->GetActiveWebContents();
    if (old_contents) {
      multi_pane_container_->DetachContentsView(old_contents);
    }
  }

  // 2. Set new active browser
  active_browser_ = new_browser;

  // 3. Attach new browser's active WebContentsView into layout container
  content::WebContents* new_contents = active_browser_->tab_strip_model()->GetActiveWebContents();
  if (new_contents) {
    multi_pane_container_->AttachContentsView(new_contents);
  }

  // 4. Update command controller & omnibox model delegates
  browser_ = active_browser_;
  command_controller_ = active_browser_->command_controller();

  // 5. Trigger synchronous Views layout without window reflow
  InvalidateLayout();
}
```

### 3.1 Horizontal Reflow in `BrowserViewLayout`
Standard Chromium organizes `BrowserView` as a vertical stack:
`[ TabStripRegionView ] -> [ ToolbarView ] -> [ InfoBarContainer ] -> [ ContentsContainer ]`.

Re-Arc reflows the layout horizontally:

```
┌────────────────────────────────────────────────────────────────────────┐
│                              BrowserView                               │
│  ┌────────────────────────┬─────────────────────────────────────────┐  │
│  │     ArcSidebarView     │            ContentsContainer            │  │
│  │                        │  ┌───────────────────────────────────┐  │  │
│  │ Width: [180px - 500px] │  │     ArcMultiPaneContainerView     │  │  │
│  │ Height: Parent Height  │  │     (Hosts 1 to 4 WebViews)       │  │  │
│  │ Bounds:                │  │ Bounds:                           │  │  │
│  │  x: 0, y: 0            │  │  x: SidebarWidth, y: 0            │  │  │
│  │  w: SidebarWidth       │  │  w: WindowWidth - SidebarWidth    │  │  │
│  │  h: WindowHeight       │  │  h: WindowHeight                  │  │  │
│  │                        │  └───────────────────────────────────┘  │  │
│  └────────────────────────┴─────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────────────────┘
```

In `BrowserViewLayout::Layout()`:
1. When `sidebar_mode_ == kAnchored`: Allocate horizontal bounds for `ArcSidebarView`, inset the remaining width for `ContentsContainer`.
2. When `sidebar_mode_ == kFloating`: `ContentsContainer` occupies full window width. `ArcSidebarView` renders as a top-z-order overlay layer that slides in/out on hover without altering `ContentsContainer` bounds (zero DOM reflow).
3. When `sidebar_mode_ == kHidden`: `ArcSidebarView` width collapses to 0. A 6px invisible event grabber monitor listens along the edge to trigger floating reveal.

### 3.2 Lossless `TabStripModelObserver` Integration
The `SpaceTabModelCoordinator` acts as a bidirectional adapter between `TabStripModel` and the hierarchical Arc sidebar:

```mermaid
graph LR
    A[TabStripModel Mutations] -->|TabStripModelObserver| B[SpaceTabModelCoordinator]
    B -->|Filter by active Space| C[ArcSidebarView Reactive Update]
    
    D[User Sidebar Actions] -->|Drag, Click, Archive| B
    B -->|Standard API Calls: ActivateTabAt, MoveWebContentsAt| A
```

- **UserData Tagging**: When a tab is created, it is tagged via `base::SupportsUserData`:
  ```cpp
  class ArcTabMetaData : public base::SupportsUserData::Data {
   public:
     std::string space_id;
     std::string item_id;
     TabType tab_type; // kTopApp, kPinned, kToday
     base::Time time_last_active;
  };
  ```
- **Fidelity**: Extensions like 1Password, uBlock, or Tampermonkey see standard tab IDs. The omnibox, devtools inspect windows, and session restore continue operating with zero divergence.

### 3.3 Crash Recovery Session Reconciliation Protocol
Chromium's native `SessionService` saves `NavigationEntry` trees, form inputs, and scroll positions using integer `SessionID`s. `base::SupportsUserData` (`ArcTabMetaData`) is transient in RAM. To guarantee lossless crash recovery without tab loss or duplication:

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

## 4. Multi-Platform Native Frame Parity

### 4.1 macOS Frame Parity (`BrowserFrameViewMac`)
- **Traffic Lights Placement**: Standard macOS window buttons (Close, Minimize, Zoom) are hosted by `NSWindowButton`.
- In `BrowserFrameViewMac::LayoutTitleBar()`:
  - Reposition traffic light container origin to `(x: 12, y: 14)` inside `ArcSidebarView`'s header.
  - Implement custom non-client hit testing in `NonClientHitTest(const gfx::Point& pt)`: Return `HTCAPTION` for the top 38px draggable header (excluding buttons) and `HTCLIENT` for the interactive tab items.

### 4.2 Windows Frame Parity (`BrowserFrameViewWin`)
- **DWM & Mica Material**:
  ```cpp
  DwmExtendFrameIntoClientArea(hwnd, &margins);
  DWM_SYSTEMBACKDROP_TYPE backdrop = DWMSBT_MAINWINDOW; // Windows 11 Mica
  DwmSetWindowAttribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, &backdrop, sizeof(backdrop));
  ```
- **Caption Controls**: Windows caption buttons (Minimize, Maximize, Close) render via `views::FrameCaptionButton` anchored to the top-right corner of the window.
- **DirectWrite / Cleartype**: High-DPI font rasterization respects Windows ClearType registry settings via Skia DirectWrite font manager.

### 4.3 Linux Frame Parity (`OpaqueBrowserFrameView`)
- **Ozone / Wayland / X11 CSD**:
  - Implements Client-Side Decorations (CSD) via Wayland's `xdg_toplevel_decoration_v1`.
  - Reads system titlebar button order (`close,minimize,maximize:`) via `ui::LinuxUiTheme::Get()->GetWindowButtonOrdering()`.
  - Integrates with GTK/Qt desktop theme palettes (`Adwaita`, `Yaru`, `Breeze`) to synchronize sidebar border colors and background dark/light mode tokens.

---

## 5. Window & Multi-Pane Management

### 5.1 `ArcMultiPaneContainerView` (Split View Engineering & Constraints)
Replaces standard `ContentsWebView` with a dynamic multi-pane coordinator:
- Manages 1 to 4 `views::WebView` instances.
- Layout governed by `ArcSplitLayoutManager`:
  ```cpp
  enum class SplitOrientation { kHorizontal, kVertical, kGrid2x2 };
  ```
- Divider Bar: Rendered by `ArcPaneDividerView` (`views::ResizeHandle`). Captures mouse drag gestures and recalculates fractional width ratios (`0.10` to `0.90`).
- Link Routing (`ArcSplitNavigationThrottle`): Intercepts link clicks with modifier keys (`Option+Click` or middle-click) and directs navigation into the adjacent split pane rather than opening a new tab.

#### 1. Geometry & Responsive Collapse Rules
- **Minimum Pane Width**: Clamped to `kMinSplitPaneWidth = 320px` (Blink responsive mobile viewport standard).
- **Window Width < 640px Constraint**:
  When window width falls below 640px, `BrowserViewLayout` automatically transitions `sidebar_mode_` from `kAnchored` to `kFloating` or `kHidden`, freeing 260px of web viewport.
- **Secondary Pane Auto-Collapse**:
  If the available web container width remains $< (N \times 320\text{px} + (N-1) \times 8\text{px})$, `ArcMultiPaneContainerView` collapses the secondary pane(s) into background tabs and surfaces a visual pill ("Split view active: click to swap or expand window").

#### 2. Focus & Command Synchronization
- `ArcMultiPaneContainerView` implements `views::FocusChangeListener`.
- Whenever the user clicks or focuses any split pane `WebView`:
  ```cpp
  void ArcMultiPaneContainerView::OnWillChangeFocus(views::View* focused_before, views::View* focused_now) {
    for (size_t i = 0; i < panes_.size(); ++i) {
      if (panes_[i]->Contains(focused_now)) {
        SetActivePaneIndex(i);
        // Synchronize backing TabStripModel so shortcuts operate on this pane!
        int tab_index = panes_[i]->tab_strip_index();
        browser_->tab_strip_model()->ActivateTabAt(tab_index);
        break;
      }
    }
  }
  ```
- **Accelerator Override (`Cmd+W` / `IDC_CLOSE_TAB`)**:
  Overridden in `ArcBrowserCommandController`: If the active tab is part of a multi-pane split view, `Cmd+W` closes only the focused pane, adjusts `split_view_panes`, and returns remaining panes to expanded bounds.

#### 3. Audio Arbitration & Dynamic Pill
- Each split pane maintains independent audio state (`WebContents::IsCurrentlyAudible()`).
- Split pane headers display dedicated mute/audio badges.
- The global sidebar Audio Pill arbitrates media control:
  (a) Binds to whichever pane is currently audible;
  (b) If multiple panes are audible simultaneously, media controls (play/pause/scrub) default to the currently focused pane.

### 5.2 Little Arc / Peek Frameless Window & Dual-Path Promotion
- Implemented as a specialized `Browser` instance with `Browser::TYPE_POPUP` and `Browser::CreateParams::CreateForLittleArc(profile)`.
- **Dual-Path Little Arc Tab Promotion**:
  ```cpp
  void ArcLittleArcBrowserView::PromoteToStandardWindow(const std::string& target_space_id) {
    ArcSpacesManager* spaces_mgr = ArcSpacesManager::GetInstance();
    Profile* target_profile = spaces_mgr->GetProfileForSpace(target_space_id);
    Browser* main_browser = spaces_mgr->GetBrowserForSpace(target_space_id);

    content::WebContents* source_contents = little_browser_->tab_strip_model()->GetActiveWebContents();

    if (target_profile == little_browser_->profile()) {
      // -------------------------------------------------------------
      // PATH A: Same Profile -> Zero-Reload Fast Pointer Transfer
      // -------------------------------------------------------------
      std::unique_ptr<content::WebContents> web_contents =
          little_browser_->tab_strip_model()->DetachWebContentsAtForInsertion(0);
      
      main_browser->tab_strip_model()->InsertWebContentsAt(
          main_browser->tab_strip_model()->count(),
          std::move(web_contents),
          AddTabTypes::ADD_ACTIVE);

      spaces_mgr->TagWebContentsWithSpace(
          main_browser->tab_strip_model()->GetActiveWebContents(),
          target_space_id,
          TabType::kToday);
    } else {
      // -------------------------------------------------------------
      // PATH B: Cross-Profile -> NavigationEntry State Cloning
      // -------------------------------------------------------------
      // Immutable BrowserContext requires cloning navigation entry
      content::NavigationEntry* active_entry = source_contents->GetController().GetVisibleEntry();
      
      content::NavigationController::LoadURLParams load_params(
          active_entry ? active_entry->GetURL() : source_contents->GetVisibleURL());
      load_params.referrer = active_entry ? active_entry->GetReferrer() : content::Referrer();
      load_params.transition_type = ui::PAGE_TRANSITION_LINK;

      // Create new tab under target browser & profile
      main_browser->OpenURL(load_params, /*navigation_handle_callback=*/{});
      
      spaces_mgr->TagWebContentsWithSpace(
          main_browser->tab_strip_model()->GetActiveWebContents(),
          target_space_id,
          TabType::kToday);
    }

    // Cleanly close Little Arc frame
    GetWidget()->Close();
  }
  ```

---

## 6. Native Brave Shields & Privacy Integration

### 6.1 `BraveShieldsWebContentsObserver` Binding
- Every `WebContents` (in main views, split panes, and Little Arc) is observed by `BraveShieldsWebContentsObserver`.
- The Rust `adblock-rust` engine evaluates every network request across 60+ filter lists without JavaScript overhead.

### 6.2 Sidebar Shields Badge & Flyout (`ArcShieldsBubbleView`)
- `ArcSidebarView` hosts `ArcShieldsStatusView` in its bottom status strip.
- Queries `BraveShieldsWebContentsObserver::GetBlockedItemCount()`.
- Clicking the badge spawns a native `views::BubbleDialogDelegateView`:
  - Master Shields Toggle (Up / Down).
  - Tracker & Ad Blocking Mode (Aggressive / Standard / Off).
  - Fingerprinting Protection V2 Mode (Strict / Standard / Off).
  - Script Blocking Toggle.

### 6.3 Profile / Space Cookie Segregation via `StoragePartition`
- Spaces are bound to independent `Profile` instances.
- Chromium's `StoragePartition` ensures that cookies, localStorage, IndexedDB, and Cache are physically segregated in isolated directories on disk, preventing cross-space tracking.
