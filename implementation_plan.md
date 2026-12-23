# Implementation Plan — Omni Browser Native (`brave-core`) Full UI & Feature Integration

## 1. Root Cause Analysis
1. **Electron Login Block (`Omni Browser.app`)**: The previous Electron 45 app ran web tabs in an Electron `WebContentsView` shell, failing Google's native browser integrity checks on `accounts.google.com` (`"Trình duyệt hoặc ứng dụng này có thể không an toàn"`).
2. **Stock Brave UI in `Omni Browser Native.app`**:
   - `brave/brave-core@v1.101.11` (`Chromium 157.0.8103.30`) was compiled and installed to `/Applications/Omni Browser Native.app`, solving the engine authenticity gap, **but** the stock Brave UI appeared (`brave://welcome`, horizontal tabs, Brave toolbar/Shields/Rewards/Wallet/sidebar).
   - Inspecting `src/brave/` and `scripts/build_native_brave_core_mac.sh` revealed that `src/brave/components/arc/` and `src/brave/browser/ui/arc/` were standalone M1–M4 mock/unit-test skeletons never wired into `brave/BUILD.gn`, `brave/browser/ui/BUILD.gn`, `BraveBrowserView`, or `BraveStartupTabProviderImpl`, and `rsync --ignore-existing` skipped overriding `chromium_src/chrome/browser/ui/views/frame/browser_view.*`.
   - Meanwhile, the complete, production-tested Omni Browser UI and feature suite (65k+ LOC across Spatial Sidebar, Spaces, Favorites, Split View, Command Bar, Omni AI `⌘E`, Omni Library `⌘Y`, Omni Settings `⌘,`, Boosts 2.0, Easels & Notes, Vault, Shields, Media Grabber, IDM/Torrent Player, Private/Tor spatial shells, `omni://start`) lives in `/Users/mike/Documents/re-arc/app/`.

## 2. Target Architecture

### Layer A — Native Omni Shell WebUI (`omni://` / `chrome://omni-*`)
- **Resource Packaging (`src/brave/components/omni_shell/resources/`)**:
  - Syncs completed UI assets from `/Users/mike/Documents/re-arc/app/src/renderer/` (`index.html`, `app.js`, `styles.css`, `spatial_shell.css`, `omni_start.html`, `omni_private.html`, `omni_workspace.html`, `omni_player.html`, `omni_player.js`, `omni_player.css`, `credential_bubble.html`) plus `spatial_window_layout.js`, `bang_router.js`, `arc_max_ai_router.js`, `dia_ai_engine.js`, and a new `chrome_omni_bridge.js` adapter into `brave_grit` -> `omni_shell_resources.pak` (packed into `brave_resources.pak` via `brave/brave_paks.gni`).
  - `chrome_omni_bridge.js` faithfully implements the complete `window.reArc` / `window.arc` / `window.omniBrowser` API contract over Chromium WebUI (`chrome.send('omniBridge', [requestId, method, payload])` + `window.__omniBridgeResolve` + `window.__omniBridgeEvent`), requiring **zero destructive rewrites** to `app/src/renderer/app.js` or `index.html`.
- **WebUI Controllers & URL Routing (`src/brave/browser/ui/webui/omni_shell/`)**:
  - `OmniShellUIConfig` & `OmniShellUI` serving `chrome://omni-shell/`, `chrome://omni-start/`, `chrome://omni-private/`, `chrome://omni-workspace/`, `chrome://omni-player/` with `DisableTrustedTypesCSP()` and CSP rules compatible with the renderer HTML/CSS/JS.
  - `BraveContentClient` + `BraveContentBrowserClient::HandleURLOverrideRewrite` register `omni://` and `rearc://` scheme rewrites (`omni://start` / `rearc://start` / `chrome://newtab` / `chrome://welcome` -> `chrome://omni-start/`, `omni://player` -> `chrome://omni-player/`).
  - `BraveStartupTabProviderImpl` suppresses Brave's `brave://welcome` onboarding tab and starts with restored Space tabs or `omni://start`.

### Layer B — `BraveBrowserView`, Layout & macOS Frame Integration
- **`BraveBrowserView` (`brave/browser/ui/views/frame/brave_browser_view.*`)**:
  - For normal tabbed windows (`TYPE_NORMAL` across regular, Private/Incognito, and Tor profiles), embeds `omni_shell_web_view_` (`views::WebView`) loading `chrome://omni-shell/` (or `?mode=private` / `?mode=tor`).
  - Suppresses stock Brave horizontal tab strip (`GetTabStripVisible() == false`), toolbar (`IsToolbarVisible() == false`), bookmark bar (`IsBookmarkBarVisible() == false`), and Brave sidebar (`sidebar_container_view_` hidden).
  - Configures `omni_shell_web_view_` WebContents with `SK_ColorTRANSPARENT` background and `SetSupportsDraggableRegions(true)`.
  - Positions `multi_contents_view_` to the exact spatial viewport stage (`sidebarWidth`, `sidebarCollapsed`, `topInset = 8/0`, `diaRightInset`) with `10px` rounded corners (`0px` fullscreen) and Space matte frame perimeter background.
  - Implements zero-freeze 120Hz z-ordering (`ReorderChildView` + `GetWidget()->ReorderNativeViews()`): `omni_shell_web_view_` sits behind `multi_contents_view_` during normal browsing so web tabs get direct native Chromium input, and promotes above `multi_contents_view_` when modals/popovers/floating-sidebar/split-drag are active (`setOverlayActive`), plus hosts an inline `peek_web_view_` for Peek previews (`arc:tab-action` peek).
  - Routes Omni keyboard accelerators (`⌘T`, `⌘L`, `⌘S`, `⌘E`, `⌘Y`, `⌘,`, `⌘W`, `⌘D`, `⌘⇧C`, `⌘⇧N`, `⌥⇧⌘N`, `⌥⌘N`, `⌥⌘B`, `⌥⌘R`, `⌥⌘M`, `Ctrl+Tab`, `Ctrl+1..9`, `Esc`) while keeping native `DevTools` (`⌥⌘I`), `FindBar` (`⌘F`), `Print` (`⌘P`), `Zoom`, and `Back/Forward`.
- **`BraveBrowserFrameViewMac` (`brave/browser/ui/views/frame/brave_browser_frame_view_mac.mm`)**:
  - Returns `GetTopInset() == 0`, hides redundant native `NSWindow` traffic-light buttons when Omni Shell is active (letting Omni's integrated Retina traffic lights & hover reveal handle close/minimize/fullscreen), and honors `-webkit-app-region: drag` `SkRegion` (`HTCAPTION` + `ShouldDescendIntoChildForEventHandling`).

### Layer C — Native C++ Backend Bridge & User Data Compatibility (`~/Library/Application Support/Omni Browser`)
- **User Data & Profile Isolation**:
  - `Info.plist` sets `CrProductDirName` = `Omni Browser/ChromiumProfile` so Chromium's `Default/`, `Local State`, and native `Cookies` sit cleanly inside `~/Library/Application Support/Omni Browser/ChromiumProfile` without colliding with legacy top-level Electron files.
  - `OmniStateService` reads & atomically writes `~/Library/Application Support/Omni Browser/re_arc_state.json` (preserving all existing Spaces, Favorites, Pinned/Today tabs, Archive, Boosts, Easels, Notes, Settings, AI config, ATC rules, Cloud Sync, Security settings, Locked Spaces), reads `re_arc.sqlite` (`favicon_cache`), reads/writes `re_arc_vault.json` & `dia_memory.enc` (with macOS Keychain `"Omni Browser Safe Storage"` & `re_arc_keystore.key` AES-256-GCM decrypt/encrypt compatibility), and supports `~/Library/Application Support/Arc/StorableSidebar.json` import.
- **Tab, Split View, Shields, Boosts, AI, Vault, Extensions, Transfers & Security Bridge (`OmniShellHandler` + `OmniTabHelper`)**:
  - Syncs Chromium `TabStripModel` tabs (`Browser` + `WebContents`) 1:1 with Omni's tab IDs (`create`, `activate`, `close`, `navigate`, `reload`, `back`, `forward`, `mute`, `hibernate`, `set-split`, `peek`, `promote-little-arc`, `new-window`, `private`, `tor`).
  - Integrates Brave's native `BraveShieldsDataController` & `HostContentSettingsMap` for per-host Shields counts/toggles & Site Permissions.
  - Implements `OmniTabHelper` (`WebContentsObserver`) to inject per-host **Boosts 2.0** CSS/JS, extract DOM text/selection for Omni AI `@` mentions, and report load/title/favicon/security updates.
  - Implements C++ streaming HTTP/SSE proxy (`arc:ai-fetch` / `arc:dia-chat-stream-start`) via `network::SimpleURLLoader` so Ollama/OpenAI/Anthropic work without CORS limits, plus `TransferEngine` / `DownloadManager` / `libre_arc_rust_core.a` fuzzy search (`re_arc_fuzzy_match`), `HistoryService` query, `ExtensionService` list/toggle/remove/load, and `shell_integration` default-browser setting.

### Layer D — Reproducible Build & Packaging in `/Users/mike/Documents/re-arc/`
- Track all Omni C++ source files, `BUILD.gn` / `patches/brave-core/` updates, and resource sync logic in `/Users/mike/Documents/re-arc/`.
- Update `scripts/build_native_brave_core_mac.sh` & `scripts/package_macos.sh` to stage Omni Shell resources + C++ modules + `patches/brave-core/`, compile `out/Static`, configure `CrProductDirName`, codesign cleanly, build `out/dist/mac/Omni-Browser-1.0.0-macOS.dmg`, and install `/Applications/Omni Browser Native.app` (never recreating `/Applications/Omni Browser.app`).

## 3. Verification Plan
1. **Preflight & Resource Sync Check**: Verify all `app/src/renderer/*` assets and bridge JS pack cleanly into `omni_shell_resources.pak` without missing references.
2. **Chromium C++ Build & Unit/Browser Tests**: Compile `brave` target in `/Users/mike/Documents/omni-brave-core-build/src/out/Static` via `build.ts Static` and verify zero compile/link errors; run unit/integration checks on `OmniStateService` / `OmniShell` / existing `app/tests/`.
3. **Live Runtime Verification of `/Applications/Omni Browser Native.app`**:
   - Launch with `--remote-debugging-port` or inspect live UI/logs/screenshots & CDP targets:
     - Verify stock Brave UI (`brave://welcome`, horizontal tab strip, Brave toolbar) is completely gone.
     - Verify Omni Browser Spatial Sidebar, 7 Spaces loaded from `~/Library/Application Support/Omni Browser/re_arc_state.json`, Favorites, `omni://start`, Command Bar (`⌘T`/`⌘L`), Omni Settings (`⌘,`), Omni Library (`⌘Y`), Omni AI (`⌘E`), Boosts, Split View, Private (`⌘⇧N`), and Tor (`⌥⇧⌘N`) all render and operate inside `/Applications/Omni Browser Native.app`.
     - Verify `https://accounts.google.com` loads cleanly as genuine Chromium 157 without `"This browser or app may not be secure"` blocking.
4. **Packaging Verification**: Run `scripts/package_macos.sh` and verify `/Users/mike/Documents/re-arc/out/dist/mac/Omni-Browser-1.0.0-macOS.dmg`, codesign signature, `OmniBrowser.icns`, `CrProductDirName`, and `/Applications/Omni Browser Native.app`.
