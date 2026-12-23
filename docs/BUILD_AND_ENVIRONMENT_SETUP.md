# Re-Arc Build & Environment Setup Guide

**Author:** Re-Arc Core Team  
**Milestone:** Milestone 1 (M1: Foundations & Reactive State Engine)  
**Target:** macOS (Apple Silicon / Intel), Linux (x64 / ARM64), Windows 11 (x64)

---

## 1. Overview

Re-Arc is built directly on top of `brave-core` and Chromium using Google's `depot_tools`, GN (Generate Ninja), and the Ninja build system.

This guide provides the definitive instructions to:
1. Install prerequisites across platforms.
2. Install and configure `depot_tools`.
3. Synchronize the `brave-core` + Chromium source tree using `gclient`.
4. Configure Mozilla's `sccache` compiler cache for fast incremental compilation.
5. Apply Re-Arc's GN build profiles (`args.gn` and `args.dev.gn`).
6. Build and verify the browser binary and unit test targets.

---

## 2. Platform Prerequisites

### 2.1 macOS (Apple Silicon M1/M2/M3/M4 & Intel)
1. **Xcode 15+**:
   ```bash
   xcode-select --install
   sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
   sudo xcodebuild -license accept
   ```
2. Verify macOS SDK 14+:
   ```bash
   xcrun --show-sdk-path
   ```
3. Install package dependencies via Homebrew:
   ```bash
   brew install node@20 python@3.11 sccache ninja coreutils
   ```

### 2.2 Linux (Ubuntu 22.04 LTS / 24.04 LTS)
```bash
sudo apt-get update && sudo apt-get install -y \
  build-essential clang-18 lld-18 libc++-18-dev libc++abi-18-dev \
  python3 python3-pip python3-venv nodejs npm git curl pkg-config \
  libglib2.0-dev libgtk-3-dev libx11-dev libxcomposite-dev \
  libxdamage-dev libxext-dev libxfixes-dev libxi-dev libxrandr-dev \
  libwayland-dev wayland-protocols libxkbcommon-dev libdrm-dev \
  libdbus-1-dev libnss3-dev libasound2-dev sccache ninja-build
```

### 2.3 Windows 11 (x64 / ARM64)
1. Install **Visual Studio 2022 (v17.8+)** with workloads:
   - "Desktop development with C++"
   - Windows 11 SDK (10.0.22621.0+)
   - C++ Clang Compiler for Windows
   - MSVC v143 toolset
2. Install dependencies via winget:
   ```powershell
   winget install Git.Git Python.Python.3.11 OpenJS.NodeJS.LTS Mozilla.sccache Ninja-build.Ninja
   ```

---

## 3. Installing `depot_tools`

Chromium and brave-core utilize Google's `depot_tools` suite (`gclient`, `gn`, `ninja`, `git-cl`).

```bash
# 1. Clone depot_tools to your home directory
cd "$HOME"
git clone https://chromium.googlesource.com/chromium/tools/depot_tools.git

# 2. Prepend depot_tools to PATH in your shell configuration (~/.zshrc or ~/.bashrc)
export PATH="$HOME/depot_tools:$PATH"
echo 'export PATH="$HOME/depot_tools:$PATH"' >> ~/.zshrc

# 3. Enable Python 3 mode
export DEPOT_TOOLS_UPDATE=1
export GCLIENT_PY3=1
```

---

## 4. Source Tree Synchronization via `gclient`

1. Create a dedicated directory on an SSD with at least 150 GB of free space:
   ```bash
   mkdir -p ~/re-arc-build
   cd ~/re-arc-build
   ```

2. Configure `.gclient` solutions file:
   ```python
   solutions = [
     {
       "name": "src/brave",
       "url": "https://github.com/brave/brave-core.git@master",
       "deps_file": "DEPS",
       "managed": False,
       "custom_deps": {},
       "custom_vars": {
         "checkout_pgo_profiles": True,
       },
     },
   ]
   target_os = ["mac"]  # or "win", "linux"
   ```

3. Sync the Chromium and brave-core sources:
   ```bash
   gclient sync --with_branch_heads --with_tags -v --jobs 16
   ```

4. Sync real PGO profiles for release builds:
   ```bash
   cd src/brave
   export BRAVE_IS_BRAVE_RELEASE_BUILD=1
   npm run sync
   ```

---

## 5. Compiler Cache Setup (`sccache`)

`sccache` caches C++ compilation artifacts, dropping incremental compilation times from 45 minutes to under 3 minutes:

```bash
export SCCACHE_DIR="$HOME/.cache/sccache"
export SCCACHE_CACHE_SIZE="100G"
export SCCACHE_IDLE_TIMEOUT="0"

sccache --start-server
sccache -s  # Display cache statistics
```

---

## 6. GN Build Configurations

Re-Arc provides two standard GN argument templates in `build_config/`:

### 6.1 Production Release (`build_config/args.gn`)
Optimized for distribution:
- `is_official_build = true`, `chrome_pgo_phase = 2`, `use_thin_lto = true`, `thin_lto_enable_optimizations = true`.
- Strips Brave commercial bloat (`enable_brave_wallet = false`, `enable_brave_rewards = false`, `enable_brave_ads = false`, `enable_ai_chat = false`, `enable_tor = false`).
- Preserves `is_brave_origin_branded = false` to avoid the Brave Origin SKU paywall.
- Preserves `safe_browsing_mode = 1` for clean C++ compilation.
- Enables Widevine DRM (`enable_widevine = true`) and dynamically linked component FFmpeg (`is_component_ffmpeg = true`) for LGPL-2.1 compliance.
- macOS: `enable_dsyms = true` to pass upstream build assertions.

To generate:
```bash
cd ~/re-arc-build/src
mkdir -p out/Release
cp /path/to/re-arc/build_config/args.gn out/Release/args.gn
gn gen out/Release
```

### 6.2 Fast Developer Profile (`build_config/args.dev.gn`)
Optimized for local testing:
- `is_official_build = false`, `is_debug = false`, `dcheck_always_on = true`, `symbol_level = 0`.
- Fast linking with ThinLTO and PGO disabled.

To generate:
```bash
cd ~/re-arc-build/src
mkdir -p out/Dev
cp /path/to/re-arc/build_config/args.dev.gn out/Dev/args.gn
gn gen out/Dev
```

---

## 7. Compiling Targets with Ninja

Compile the browser binary:
```bash
# Main application
ninja -C out/Release brave

# Unit test suite
ninja -C out/Release unit_tests

# Browser integration test suite
ninja -C out/Release browser_tests
```

Output locations:
- **macOS**: `out/Release/Brave Browser.app/Contents/MacOS/Brave Browser`
- **Linux**: `out/Release/brave`
- **Windows**: `out/Release/brave.exe`

---

## 8. Automated Bootstrap Script

You can run `scripts/bootstrap_environment.sh` to automatically verify toolchain dependencies:
```bash
./scripts/bootstrap_environment.sh
```

---

## 9. One-Command Native C++ `brave-core` macOS Builder & Cloud CI (Direct Google SSO Support)

Unlike the standalone Electron build (which Google's `accounts.google.com` restricts as an embedded webview at the platform policy level), the full native C++ `brave-core` + Chromium build compiles as a first-party Chromium browser binary (`Omni Browser.app` with `src/brave/` C++20 Views + `libre_arc_rust_core.a`) and supports direct in-tab Google login natively.

### 9.1 Local Preflight & External SSD Build (Needs `>= 150 GiB` Free)

Run local validation first (uses ~0 extra disk space):
```bash
./scripts/build_native_brave_core_mac.sh --validate-only
./scripts/build_native_brave_core_mac.sh --dry-run
```

If your internal macOS volume has less than `150 GiB` free, point `--build-root` to an APFS-formatted external SSD:
```bash
./scripts/build_native_brave_core_mac.sh \
  --build-root "/Volumes/<ExternalSSD>/omni-chromium" \
  --profile release \
  --brave-tag v1.101.11
```

### 9.2 GitHub Actions Cloud Build (`.github/workflows/build_native_brave_core_macos.yml`)

When compiling locally is impractical due to disk constraints, trigger the `workflow_dispatch` workflow in GitHub Actions to validate the Rust FFI staticlib + `src/brave/` overlay and build the distributable `Omni-Browser-1.0.0-macOS.dmg` artifact in CI:
```bash
# 1. Run lightweight FFI + overlay validation only
gh workflow run build_native_brave_core_macos.yml \
  -f profile=release \
  -f brave_tag=v1.101.11 \
  -f run_full_chromium_compile=false

# 2. Full native C++ brave-core macOS DMG build (on >= 180 GB macOS runner)
gh workflow run build_native_brave_core_macos.yml \
  -f profile=release \
  -f brave_tag=v1.101.11 \
  -f run_full_chromium_compile=true \
  -f runner_label=macos-15-xlarge
```
