#!/usr/bin/env bash
# Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# ==============================================================================
# Omni Browser — Linux Native C++ brave-core Builder (VA-API + Dual-GPU + NixOS)
#
# Builds the native C++20 brave-core / Chromium Omni Browser for Linux (.deb &
# .AppImage) with hardware VA-API enabled (use_vaapi=true, proprietary_codecs=true,
# ffmpeg_branding="Chrome"), Adaptive 3-Tier Hardware Media Engine, and Intel
# Haswell i965 / Dual-GPU / NixOS GPU Sandbox C++ patches.
#
# Supports:
#   --build-root <dir>   Target Chromium/brave-core root (must contain no spaces)
#   --profile <mode>     release | dev | pgo (default: release)
#   --brave-tag <tag>    Upstream brave-core tag (default: v1.101.11)
#   --target-arch <arch> Target CPU architecture: x64 | arm64 (default: host)
#   --min-free-gb <gb>   Required free disk space in GiB (default: 150 fresh, 40 incremental)
#   --sync-only          Run Node 24/pnpm 11 setup + shallow brave-core/Chromium sync only
#   --prepare-only       Stage Omni C++/Rust files, apply patches & run gn gen only
#   --force-init         Force --init even if .brave_latest_successful_sync.json exists
#   --validate-only      Run preflight checks (patches, GN args, Rust FFI, overlay, packaging)
#   --dry-run            Print resolved configuration and 7 build stages without writing
# ==============================================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

DEFAULT_PARENT_DIR="$(cd "${ROOT_DIR}/.." && pwd)"
BUILD_ROOT="${OMNI_CHROMIUM_BUILD_ROOT:-${DEFAULT_PARENT_DIR}/omni-brave-core-build-linux}"
PROFILE="release"
BRAVE_TAG="v1.101.11"
HOST_UNAME="$(uname -m)"
if [[ "${HOST_UNAME}" == "aarch64" || "${HOST_UNAME}" == "arm64" ]]; then
  TARGET_ARCH="arm64"
else
  TARGET_ARCH="x64"
fi
MIN_FREE_GB=150
EXPLICIT_MIN_FREE_GB=0
SYNC_ONLY=0
PREPARE_ONLY=0
FORCE_INIT=0
VALIDATE_ONLY=0
DRY_RUN=0

usage() {
  cat <<EOF
Usage: $0 [options]

Options:
  --build-root <dir>   Target workspace for Chromium + brave-core (no spaces)
                       (default: ${DEFAULT_PARENT_DIR}/omni-brave-core-build-linux)
  --profile <mode>     Build profile: release | dev | pgo (default: release)
  --brave-tag <tag>    Target brave/brave-core release tag (default: v1.101.11)
  --target-arch <arch> Target architecture: x64 | arm64 (default: ${TARGET_ARCH})
  --min-free-gb <gb>   Required free disk space in GiB for fresh sync/build (default: 150)
  --sync-only          Stop after cloning brave-core, installing pnpm deps & syncing Chromium
  --prepare-only       Stage Omni C++/Rust files, apply patches & run gn gen (--prepare_only)
  --force-init         Pass --init to sync.ts even if previous sync marker exists
  --validate-only      Validate patches, Linux VA-API GN args, Rust FFI, overlay & Linux packaging
  --dry-run            Print exact execution plan without modifying disk
  -h, --help           Show this help message
EOF
  exit 0
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --build-root)
      [[ $# -ge 2 ]] || { echo "ERROR: --build-root requires a path" >&2; exit 1; }
      BUILD_ROOT="$2"
      shift 2
      ;;
    --profile)
      [[ $# -ge 2 ]] || { echo "ERROR: --profile requires release|dev|pgo" >&2; exit 1; }
      PROFILE="$2"
      shift 2
      ;;
    --brave-tag)
      [[ $# -ge 2 ]] || { echo "ERROR: --brave-tag requires a tag" >&2; exit 1; }
      BRAVE_TAG="$2"
      shift 2
      ;;
    --target-arch)
      [[ $# -ge 2 ]] || { echo "ERROR: --target-arch requires x64|arm64" >&2; exit 1; }
      TARGET_ARCH="$2"
      shift 2
      ;;
    --min-free-gb)
      [[ $# -ge 2 ]] || { echo "ERROR: --min-free-gb requires an integer" >&2; exit 1; }
      MIN_FREE_GB="$2"
      EXPLICIT_MIN_FREE_GB=1
      shift 2
      ;;
    --sync-only)
      SYNC_ONLY=1
      shift
      ;;
    --prepare-only)
      PREPARE_ONLY=1
      shift
      ;;
    --force-init)
      FORCE_INIT=1
      shift
      ;;
    --validate-only)
      VALIDATE_ONLY=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      ;;
    *)
      echo "ERROR: Unknown option '$1'" >&2
      exit 1
      ;;
  esac
done

if command -v python3 >/dev/null 2>&1; then
  BUILD_ROOT="$(python3 -c 'import os,sys; print(os.path.abspath(sys.argv[1]))' "${BUILD_ROOT}")"
fi

if [[ "${BUILD_ROOT}" == *" "* ]]; then
  echo "ERROR: BUILD_ROOT must not contain spaces (brave-core rootDir.cjs constraint): ${BUILD_ROOT}" >&2
  exit 1
fi

case "${TARGET_ARCH}" in
  x64|arm64) ;;
  *)
    echo "ERROR: Invalid --target-arch '${TARGET_ARCH}'. Expected x64 or arm64." >&2
    exit 1
    ;;
esac

# Mandatory Linux hardware VA-API + proprietary media + PipeWire/Ozone + Omni Debloat (strip Brave Leo AI, Wallet, Rewards, News, VPN)
LINUX_MEDIA_GN_ARGS=(
  "--gn=use_vaapi:true"
  "--gn=proprietary_codecs:true"
  "--gn=ffmpeg_branding:\"Chrome\""
  "--gn=is_component_ffmpeg:true"
  "--gn=rtc_use_pipewire:true"
  "--gn=use_pulseaudio:true"
  "--gn=ozone_platform_x11:true"
  "--gn=ozone_platform_wayland:true"
  "--gn=enable_ai_chat:false"
  "--gn=enable_local_ai:false"
  "--gn=enable_brave_wallet:false"
  "--gn=enable_brave_rewards:false"
  "--gn=enable_brave_ads:false"
  "--gn=enable_brave_news:false"
  "--gn=enable_brave_vpn:false"
  "--gn=enable_playlist:false"
  "--gn=enable_commander:false"
  "--gn=is_brave_origin_branded:false"
)

LINUX_PERSISTENT_GN_LINES=(
  "use_vaapi = true"
  "proprietary_codecs = true"
  "ffmpeg_branding = \"Chrome\""
  "is_component_ffmpeg = true"
  "rtc_use_pipewire = true"
  "use_pulseaudio = true"
  "ozone_platform_x11 = true"
  "ozone_platform_wayland = true"
  "enable_ai_chat = false"
  "enable_local_ai = false"
  "enable_brave_wallet = false"
  "enable_brave_rewards = false"
  "enable_brave_ads = false"
  "enable_brave_news = false"
  "enable_brave_vpn = false"
  "enable_playlist = false"
  "enable_commander = false"
  "is_brave_origin_branded = false"
)

case "${PROFILE}" in
  release)
    BUILD_CFG="Static"
    OUT_DIR="Static"
    GN_TEMPLATE="${ROOT_DIR}/build_config/args.gn"
    EXTRA_BUILD_ARGS=(
      "--skip_signing"
      "--gn=dcheck_always_on:false"
      "--gn=use_thin_lto:false"
      "--gn=symbol_level:0"
      "--gn=blink_symbol_level:0"
      "--gn=v8_symbol_level:0"
      "${LINUX_MEDIA_GN_ARGS[@]}"
    )
    LINUX_PERSISTENT_GN_LINES+=(
      "dcheck_always_on = false"
      "use_thin_lto = false"
      "symbol_level = 0"
      "blink_symbol_level = 0"
      "v8_symbol_level = 0"
    )
    ;;
  dev)
    BUILD_CFG="Component"
    OUT_DIR="Component"
    GN_TEMPLATE="${ROOT_DIR}/build_config/args.dev.gn"
    EXTRA_BUILD_ARGS=(
      "--skip_signing"
      "--gn=symbol_level:0"
      "--gn=blink_symbol_level:0"
      "--gn=v8_symbol_level:0"
      "${LINUX_MEDIA_GN_ARGS[@]}"
    )
    ;;
  pgo)
    BUILD_CFG="Release"
    OUT_DIR="Release"
    GN_TEMPLATE="${ROOT_DIR}/build_config/args.pgo_phase2.gn"
    EXTRA_BUILD_ARGS=(
      "--channel=release"
      "--skip_signing"
      "${LINUX_MEDIA_GN_ARGS[@]}"
    )
    ;;
  *)
    echo "ERROR: Invalid --profile '${PROFILE}'. Expected release, dev, or pgo." >&2
    exit 1
    ;;
esac

if [[ ! "${MIN_FREE_GB}" =~ ^[0-9]+$ ]]; then
  echo "ERROR: --min-free-gb must be a non-negative integer (got '${MIN_FREE_GB}')" >&2
  exit 1
fi

REQUIRED_FREE_GB="${MIN_FREE_GB}"
if [[ "${EXPLICIT_MIN_FREE_GB}" -eq 0 && -f "${BUILD_ROOT}/src/chrome/VERSION" ]]; then
  REQUIRED_FREE_GB=40
fi

RUST_MANIFEST="${ROOT_DIR}/re_arc_rust_core/Cargo.toml"
RUST_STATICLIB="${ROOT_DIR}/re_arc_rust_core/target/release/libre_arc_rust_core.a"
RUST_HEADER_CORE="${ROOT_DIR}/re_arc_rust_core/include/re_arc_rust_core.h"
RUST_HEADER_ARC="${ROOT_DIR}/src/brave/components/arc/rust/re_arc_rust_core.h"

OMNI_SHELL_PATCH="${ROOT_DIR}/patches/brave-core/omni-native-shell.patch"
OMNI_MEDIA_PATCH="${ROOT_DIR}/patches/brave-core/omni-adaptive-media-tier.patch"
CHROMIUM_VAAPI_PATCH="${ROOT_DIR}/patches/chromium/omni-linux-vaapi-haswell-dualgpu.patch"

resolve_nearest_existing_dir() {
  local p="$1"
  while [[ ! -d "${p}" ]]; do
    local parent
    parent="$(dirname "${p}")"
    if [[ "${parent}" == "${p}" ]]; then
      echo "/"
      return
    fi
    p="${parent}"
  done
  (cd "${p}" && pwd)
}

get_free_gib_for_path() {
  local probe_dir
  probe_dir="$(resolve_nearest_existing_dir "$1")"
  local avail_kb
  avail_kb="$(df -Pk "${probe_dir}" | awk 'NR==2 {print $4}')"
  echo $(( avail_kb / 1024 / 1024 ))
}

apply_patch_idempotent() {
  local target_repo="$1"
  local patch_file="$2"
  local label="$3"
  if [[ ! -f "${patch_file}" ]]; then
    echo "ERROR: Missing required patch (${label}): ${patch_file}" >&2
    exit 1
  fi
  if git -C "${target_repo}" apply --check "${patch_file}" >/dev/null 2>&1; then
    echo "  -> Applying ${label}: ${patch_file}..."
    git -C "${target_repo}" apply "${patch_file}"
  elif git -C "${target_repo}" apply --reverse --check "${patch_file}" >/dev/null 2>&1; then
    echo "  -> ${label} already applied (${patch_file})."
  else
    echo "ERROR: Patch ${label} (${patch_file}) does not apply cleanly to ${target_repo}" >&2
    exit 1
  fi
}

PROBE_DIR="$(resolve_nearest_existing_dir "${BUILD_ROOT}")"
FREE_GIB="$(get_free_gib_for_path "${BUILD_ROOT}")"

echo "======================================================================"
echo "  Omni Browser — Native C++ brave-core Linux Build Pipeline"
echo "======================================================================"
echo "Repo Root:       ${ROOT_DIR}"
echo "Build Root:      ${BUILD_ROOT} (probe: ${PROBE_DIR})"
echo "Target Arch:     ${TARGET_ARCH} (host: $(uname -s)/${HOST_UNAME})"
echo "Free Disk Space: ${FREE_GIB} GiB (required: >= ${REQUIRED_FREE_GB} GiB)"
echo "Profile / Cfg:   ${PROFILE} (${BUILD_CFG} <- ${GN_TEMPLATE})"
echo "Brave Upstream:  ${BRAVE_TAG}"
echo "Linux GN Args:   use_vaapi=true proprietary_codecs=true ffmpeg_branding=\"Chrome\""
echo "Patches:"
echo "  - brave-core:  ${OMNI_SHELL_PATCH}"
echo "  - brave-core:  ${OMNI_MEDIA_PATCH}"
echo "  - chromium:    ${CHROMIUM_VAAPI_PATCH}"
echo "----------------------------------------------------------------------"

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[DRY-RUN] Execution Plan (no disk modifications):"
  echo "  [1/7] Scoped Node v24.x + pnpm@11.x + Linux libre_arc_rust_core.a (--no-default-features)"
  echo "  [2/7] Clone brave/brave-core@${BRAVE_TAG} into ${BUILD_ROOT}/src/brave & pnpm install"
  echo "  [3/7] Run lean Chromium + Brave sync (sync.ts --init --target_os=linux --target_arch=${TARGET_ARCH} --no-history)"
  echo "  [4/7] Stage Omni WebUI, C++20 components/arc & omni_shell, apply:"
  echo "        - patches/brave-core/omni-native-shell.patch"
  echo "        - patches/brave-core/omni-adaptive-media-tier.patch"
  echo "        - patches/chromium/omni-linux-vaapi-haswell-dualgpu.patch"
  echo "  [5/7] Run GN prepare (build.ts ${BUILD_CFG} --target_os=linux --target_arch=${TARGET_ARCH} ${EXTRA_BUILD_ARGS[*]} --prepare_only)"
  echo "  [6/7] Compile native C++ Chromium/brave-core Linux binary via build.ts ${BUILD_CFG} (Siso/autoninja)"
  echo "  [7/7] Stage Dual-GPU Intel i915/i965/iHD launchers + package .deb & .AppImage via scripts/package_linux.sh"
  echo "[DRY-RUN] Complete (EXIT 0)."
  exit 0
fi

if [[ "${VALIDATE_ONLY}" -ne 1 ]]; then
  if [[ "$(uname -s)" != "Linux" ]]; then
    echo "ERROR: Full Linux native brave-core build must run on Linux (use --validate-only or --dry-run on macOS)." >&2
    exit 1
  fi
  if (( FREE_GIB < REQUIRED_FREE_GB )); then
    echo "" >&2
    echo "ERROR: Insufficient free disk space at ${PROBE_DIR}: ${FREE_GIB} GiB available, >= ${REQUIRED_FREE_GB} GiB required." >&2
    echo "Or dispatch .github/workflows/build_native_brave_core_linux.yml with run_full_chromium_compile=true." >&2
    exit 2
  fi
fi

# Toolchain & artifact preflight
echo "[Preflight 1/5] Checking Linux toolchain & required tools..."
for cmd in node python3 cargo git; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "ERROR: Required tool '${cmd}' is not installed or not in PATH." >&2
    exit 1
  fi
done
if [[ "$(uname -s)" == "Linux" ]]; then
  if ! command -v clang++ >/dev/null 2>&1 && ! command -v g++ >/dev/null 2>&1; then
    echo "ERROR: Neither clang++ nor g++ found in PATH." >&2
    exit 1
  fi
  echo "  -> Linux host detected; C++ compiler available."
else
  echo "  -> Non-Linux host ($(uname -s)) running --validate-only; verifying patches, GN config, FFI headers & packaging."
fi

echo "[Preflight 2/5] Verifying brave-core & Chromium VA-API patch files..."
for pfile in "${OMNI_SHELL_PATCH}" "${OMNI_MEDIA_PATCH}" "${CHROMIUM_VAAPI_PATCH}"; do
  if [[ ! -s "${pfile}" ]]; then
    echo "ERROR: Missing or empty required patch: ${pfile}" >&2
    exit 1
  fi
  if ! grep -q "^diff --git " "${pfile}"; then
    echo "ERROR: Invalid unified diff format (missing 'diff --git'): ${pfile}" >&2
    exit 1
  fi
done
grep -q "vaapi_wrapper.cc" "${CHROMIUM_VAAPI_PATCH}" || { echo "ERROR: VA-API patch missing vaapi_wrapper.cc" >&2; exit 1; }
grep -q "gpu_pre_sandbox_hook_linux.cc" "${CHROMIUM_VAAPI_PATCH}" || { echo "ERROR: VA-API patch missing gpu_pre_sandbox_hook_linux.cc" >&2; exit 1; }
grep -q "omni.media.codec_policy" "${OMNI_MEDIA_PATCH}" || { echo "ERROR: Adaptive media patch missing omni.media.codec_policy" >&2; exit 1; }
echo "  -> All 3 patches verified (omni-native-shell, omni-adaptive-media-tier, omni-linux-vaapi-haswell-dualgpu)."

echo "[Preflight 3/5] Verifying Rust FFI headers & staticlib readiness..."
for hdr in "${RUST_HEADER_CORE}" "${RUST_HEADER_ARC}"; do
  if [[ ! -s "${hdr}" ]]; then
    echo "ERROR: Missing or empty C++20 FFI header at ${hdr}" >&2
    exit 1
  fi
done
if [[ "$(uname -s)" == "Linux" ]]; then
  if [[ ! -s "${RUST_STATICLIB}" ]]; then
    echo "  -> Building Linux release staticlib libre_arc_rust_core.a (--no-default-features)..."
    CFLAGS="-fno-common -fvisibility=hidden" \
      cargo build --release --no-default-features --manifest-path "${RUST_MANIFEST}"
  fi
  [[ -s "${RUST_STATICLIB}" ]] || { echo "ERROR: Missing ${RUST_STATICLIB}" >&2; exit 1; }
  echo "  -> Staticlib ready ($(du -h "${RUST_STATICLIB}" | awk '{print $1}'))"
else
  echo "  -> FFI headers verified (Linux ELF staticlib builds on Linux CI/host)."
fi

echo "[Preflight 4/5] Running Brave upstream overlay, Plaster TOML & C++20 ABI audit..."
CHROMIUM_SRC_DIR="${BUILD_ROOT}/src" "${ROOT_DIR}/scripts/sync_brave_upstream.sh" --tag "${BRAVE_TAG}" --offline --check

echo "[Preflight 5/5] Verifying GN templates, Nix flake & Linux packaging specs..."
[[ -f "${GN_TEMPLATE}" ]] || { echo "ERROR: Missing GN template ${GN_TEMPLATE}" >&2; exit 1; }
[[ -s "${ROOT_DIR}/flake.nix" ]] || { echo "ERROR: Missing ${ROOT_DIR}/flake.nix" >&2; exit 1; }
"${ROOT_DIR}/scripts/build_pgo_pipeline.sh" --validate-only
"${ROOT_DIR}/scripts/package_linux.sh" --validate-only

if [[ "${VALIDATE_ONLY}" -eq 1 ]]; then
  echo ""
  echo "======================================================================"
  echo "  LINUX BUILD PIPELINE VALIDATION PASSED (EXIT 0)"
  echo "  - Patches:   omni-native-shell + omni-adaptive-media-tier + omni-linux-vaapi-haswell-dualgpu"
  echo "  - GN Args:   use_vaapi=true, proprietary_codecs=true, ffmpeg_branding=\"Chrome\""
  echo "  - Packaging: .deb + .AppImage Dual-GPU launchers verified"
  echo "======================================================================"
  exit 0
fi

# ------------------------------------------------------------------------------
# Helper: Run long-lived command with bounded log + 30s heartbeat & <4 GiB guard
# ------------------------------------------------------------------------------
run_with_heartbeat() {
  local label="$1"
  local log_file="$2"
  shift 2
  local start_ts
  start_ts="$(date +%s)"
  : > "${log_file}"
  "$@" > "${log_file}" 2>&1 &
  local cmd_pid=$!

  while kill -0 "${cmd_pid}" 2>/dev/null; do
    sleep 30 || true
    if ! kill -0 "${cmd_pid}" 2>/dev/null; then
      break
    fi
    local now_ts elapsed free_now progress_tag last_msg
    now_ts="$(date +%s)"
    elapsed=$(( now_ts - start_ts ))
    free_now="$(get_free_gib_for_path "${BUILD_ROOT}")"
    progress_tag="$(grep -oE '\[[0-9]+/[0-9]+\]' "${log_file}" 2>/dev/null | tail -1 || true)"
    last_msg="$(tail -n 1 "${log_file}" 2>/dev/null | tr -cd '[:print:]' | cut -c1-110 || true)"
    echo "  [${label}] elapsed=${elapsed}s free=${free_now}GiB ${progress_tag} ${last_msg}"
    if (( free_now < 4 )); then
      echo "ERROR: Free disk space dropped to ${free_now} GiB (< 4 GiB safety floor). Aborting ${label}!" >&2
      kill -TERM "${cmd_pid}" 2>/dev/null || true
      wait "${cmd_pid}" 2>/dev/null || true
      exit 3
    fi
  done

  if ! wait "${cmd_pid}"; then
    echo "ERROR: ${label} failed. Last 60 lines of ${log_file}:" >&2
    tail -n 60 "${log_file}" >&2 || true
    exit 1
  fi
}

mkdir -p "${BUILD_ROOT}/logs" "${BUILD_ROOT}/tools"
CHROMIUM_SRC_DIR="${BUILD_ROOT}/src"
BRAVE_SRC_DIR="${CHROMIUM_SRC_DIR}/brave"

echo "[1/7] Bootstrapping scoped Node 24 + pnpm 11 & Linux libre_arc_rust_core.a..."
export PATH="${ASDF_DATA_DIR:-${HOME}/.asdf}/shims:${PATH}"
CURRENT_NODE_VER="$(node -v 2>/dev/null || true)"
if [[ ! "${CURRENT_NODE_VER}" =~ ^v24\. ]]; then
  echo "ERROR: brave-core@${BRAVE_TAG} requires Node >=24.16.0 <25.0.0 (active: ${CURRENT_NODE_VER})." >&2
  exit 1
fi

LOCAL_PNPM_BIN="${BUILD_ROOT}/tools/node_modules/.bin/pnpm"
if [[ ! -x "${LOCAL_PNPM_BIN}" ]] || [[ ! "$("${LOCAL_PNPM_BIN}" -v 2>/dev/null || true)" =~ ^11\. ]]; then
  npm install --prefix "${BUILD_ROOT}/tools" --no-audit --no-fund pnpm@11.28.12
fi
export PATH="${BUILD_ROOT}/tools/node_modules/.bin:${PATH}"

CFLAGS="-fno-common -fvisibility=hidden" \
  cargo build --release --no-default-features --manifest-path "${RUST_MANIFEST}"

echo "[2/7] Cloning brave/brave-core@${BRAVE_TAG} & installing JS workspace..."
if [[ ! -d "${BRAVE_SRC_DIR}/.git" ]]; then
  mkdir -p "${CHROMIUM_SRC_DIR}"
  git clone --branch "${BRAVE_TAG}" --depth 1 https://github.com/brave/brave-core.git "${BRAVE_SRC_DIR}"
fi
pushd "${BRAVE_SRC_DIR}" >/dev/null
if [[ -d "${BRAVE_SRC_DIR}/node_modules/.pnpm" && -f "${BUILD_ROOT}/.brave_latest_successful_sync.json" && "${SYNC_ONLY}" -eq 0 && "${FORCE_INIT}" -eq 0 ]]; then
  echo "  -> Existing pnpm workspace found; skipping redundant pnpm install."
else
  run_with_heartbeat "pnpm install" "${BUILD_ROOT}/logs/pnpm_install.log" pnpm install --frozen-lockfile --yes
fi

echo "[3/7] Running Chromium + brave-core dependency sync (Linux ${TARGET_ARCH}, --no-history)..."
unset BRAVE_IS_BRAVE_RELEASE_BUILD
export DEPOT_TOOLS_METRICS=0
if [[ -f "${BUILD_ROOT}/.brave_latest_successful_sync.json" && "${SYNC_ONLY}" -eq 0 && "${FORCE_INIT}" -eq 0 ]]; then
  echo "  -> Existing sync marker found; skipping redundant gclient sync (pass --force-init to re-sync)."
else
  SYNC_ARGS=(./build/commands/scripts/sync.ts "--target_os=linux" "--target_arch=${TARGET_ARCH}" "--no-history")
  if [[ "${FORCE_INIT}" -eq 1 || ! -f "${BUILD_ROOT}/.brave_latest_successful_sync.json" ]]; then
    SYNC_ARGS=("${SYNC_ARGS[0]}" "--init" "${SYNC_ARGS[@]:1}")
  fi
  run_with_heartbeat "sync" "${BUILD_ROOT}/logs/sync.log" node "${SYNC_ARGS[@]}"
fi
popd >/dev/null

if [[ "${SYNC_ONLY}" -eq 1 ]]; then
  echo "======================================================================"
  echo "  LINUX SYNC COMPLETE (--sync-only, EXIT 0)"
  echo "======================================================================"
  exit 0
fi

echo "[4/7] Staging Omni Shell WebUI, C++20 native modules & applying all 3 patches..."
python3 "${ROOT_DIR}/scripts/stage_omni_shell_resources.py"
mkdir -p "${BRAVE_SRC_DIR}/components/arc" "${BRAVE_SRC_DIR}/browser/ui/arc" \
  "${BRAVE_SRC_DIR}/browser/ui/views/frame" \
  "${BRAVE_SRC_DIR}/components/omni_shell" \
  "${BRAVE_SRC_DIR}/browser/ui/omni_shell" \
  "${BRAVE_SRC_DIR}/browser/ui/webui/omni_shell"
rsync -a "${ROOT_DIR}/src/brave/components/arc/" "${BRAVE_SRC_DIR}/components/arc/"
rsync -a "${ROOT_DIR}/src/brave/browser/ui/arc/" "${BRAVE_SRC_DIR}/browser/ui/arc/"
rsync -a "${ROOT_DIR}/src/brave/browser/ui/views/frame/"arc_browser_frame_view* "${BRAVE_SRC_DIR}/browser/ui/views/frame/"
rsync -a --delete "${ROOT_DIR}/src/brave/components/omni_shell/" "${BRAVE_SRC_DIR}/components/omni_shell/"
rsync -a --delete "${ROOT_DIR}/src/brave/browser/ui/omni_shell/" "${BRAVE_SRC_DIR}/browser/ui/omni_shell/"
rsync -a --delete "${ROOT_DIR}/src/brave/browser/ui/webui/omni_shell/" "${BRAVE_SRC_DIR}/browser/ui/webui/omni_shell/"
rsync -a --ignore-existing "${ROOT_DIR}/src/brave/chromium_src/" "${BRAVE_SRC_DIR}/chromium_src/"
rsync -a --ignore-existing "${ROOT_DIR}/src/brave/rewrite/" "${BRAVE_SRC_DIR}/rewrite/"

apply_patch_idempotent "${BRAVE_SRC_DIR}" "${OMNI_SHELL_PATCH}" "brave-core/omni-native-shell"
apply_patch_idempotent "${BRAVE_SRC_DIR}" "${OMNI_MEDIA_PATCH}" "brave-core/omni-adaptive-media-tier"
apply_patch_idempotent "${CHROMIUM_SRC_DIR}" "${CHROMIUM_VAAPI_PATCH}" "chromium/omni-linux-vaapi-haswell-dualgpu"

python3 "${ROOT_DIR}/scripts/stamp_omni_branding.py" "${BRAVE_SRC_DIR}"

mkdir -p "${BRAVE_SRC_DIR}/vendor/re_arc_rust_core/lib" "${BRAVE_SRC_DIR}/vendor/re_arc_rust_core/include"
cp -f "${RUST_STATICLIB}" "${BRAVE_SRC_DIR}/vendor/re_arc_rust_core/lib/libre_arc_rust_core.a"
cp -f "${RUST_HEADER_CORE}" "${BRAVE_SRC_DIR}/vendor/re_arc_rust_core/include/re_arc_rust_core.h"
cp -f "${RUST_HEADER_ARC}" "${BRAVE_SRC_DIR}/components/arc/rust/re_arc_rust_core.h"

pushd "${BRAVE_SRC_DIR}" >/dev/null

echo "[5/7] Generating Linux Ninja/GN files (--prepare_only + VA-API args.gn)..."
run_with_heartbeat "gn prepare" "${BUILD_ROOT}/logs/gn_prepare.log" \
  node ./build/commands/scripts/build.ts "${BUILD_CFG}" \
    "--target_os=linux" \
    "--target_arch=${TARGET_ARCH}" \
    "${EXTRA_BUILD_ARGS[@]}" \
    --prepare_only

ARGS_GN_FILE="${CHROMIUM_SRC_DIR}/out/${OUT_DIR}/args.gn"
if [[ -f "${ARGS_GN_FILE}" ]]; then
  for gn_line in "${LINUX_PERSISTENT_GN_LINES[@]}"; do
    key="${gn_line%% =*}"
    if ! grep -Eq "^[[:space:]]*${key}[[:space:]]*=" "${ARGS_GN_FILE}"; then
      printf '%s\n' "${gn_line}" >> "${ARGS_GN_FILE}"
    fi
  done
fi

if [[ "${PREPARE_ONLY}" -eq 1 ]]; then
  popd >/dev/null
  echo "======================================================================"
  echo "  LINUX GN PREPARE COMPLETE (--prepare-only, EXIT 0)"
  echo "  Ninja dir: ${CHROMIUM_SRC_DIR}/out/${OUT_DIR}"
  echo "======================================================================"
  exit 0
fi

echo "[6/7] Compiling native C++ brave-core Linux browser binary (${BUILD_CFG})..."
run_with_heartbeat "compile" "${BUILD_ROOT}/logs/build.log" \
  node ./build/commands/scripts/build.ts "${BUILD_CFG}" \
    "--target_os=linux" \
    "--target_arch=${TARGET_ARCH}" \
    "${EXTRA_BUILD_ARGS[@]}"

popd >/dev/null

echo "[7/7] Packaging Linux .deb & .AppImage with Dual-GPU VA-API launchers..."
"${ROOT_DIR}/scripts/package_linux.sh"

echo "======================================================================"
echo "  COMPLETE: Native C++ brave-core Linux build & packaging succeeded!"
echo "  Output dir: ${ROOT_DIR}/out/dist/linux"
echo "======================================================================"
