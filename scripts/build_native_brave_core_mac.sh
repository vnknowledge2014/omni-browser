#!/usr/bin/env bash
# Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# ==============================================================================
# Omni Browser — macOS Native C++ brave-core Builder (Direct Google SSO Support)
#
# Builds the real native C++20 brave-core / Chromium Omni Browser.app & .dmg with
# libre_arc_rust_core.a staticlib staged alongside brave/components/arc & brave/browser/ui/arc.
#
# Supports:
#   --build-root <dir>   Target Chromium/brave-core root (must contain no spaces)
#   --profile <mode>     release | dev | pgo (default: release)
#   --brave-tag <tag>    Upstream brave-core tag (default: v1.101.11)
#   --min-free-gb <gb>   Required free disk space in GiB (default: 150 fresh, 40 incremental)
#   --sync-only          Run Node 24/pnpm 11 setup + shallow brave-core/Chromium gclient sync only
#   --prepare-only       Stage Omni C++/Rust files & run build.ts --prepare_only (gn gen) only
#   --force-init         Force --init even if .brave_latest_successful_sync.json already exists
#   --validate-only      Run preflight checks (toolchain, Rust FFI, overlay, packaging)
#   --dry-run            Print resolved configuration and 7 build stages without writing
# ==============================================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

DEFAULT_PARENT_DIR="$(cd "${ROOT_DIR}/.." && pwd)"
BUILD_ROOT="${OMNI_CHROMIUM_BUILD_ROOT:-${DEFAULT_PARENT_DIR}/omni-brave-core-build}"
PROFILE="release"
BRAVE_TAG="v1.101.11"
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
                       (default: ${DEFAULT_PARENT_DIR}/omni-brave-core-build)
  --profile <mode>     Build profile: release | dev | pgo (default: release)
  --brave-tag <tag>    Target brave/brave-core release tag (default: v1.101.11)
  --min-free-gb <gb>   Required free disk space in GiB for fresh sync/build (default: 150)
  --sync-only          Stop after cloning brave-core, installing pnpm deps & syncing Chromium
  --prepare-only       Stage Omni C++/Rust files & run gn gen (--prepare_only) then exit
  --force-init         Pass --init to sync.ts even if previous sync marker exists
  --validate-only      Validate SDK, Rust FFI (.a + .h), brave-core overlay, and macOS packaging spec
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

# Normalize BUILD_ROOT (remove .. segments for brave-core rootDir.cjs compatibility)
if command -v python3 >/dev/null 2>&1; then
  BUILD_ROOT="$(python3 -c 'import os,sys; print(os.path.abspath(sys.argv[1]))' "${BUILD_ROOT}")"
fi

if [[ "${BUILD_ROOT}" == *" "* ]]; then
  echo "ERROR: BUILD_ROOT must not contain spaces (brave-core rootDir.cjs constraint): ${BUILD_ROOT}" >&2
  exit 1
fi

HOST_UNAME="$(uname -m)"
if [[ "${HOST_UNAME}" == "x86_64" ]]; then
  TARGET_ARCH="x64"
else
  TARGET_ARCH="arm64"
fi

# Mandatory Omni Browser Brave-Core debloat flags (compile Brave Leo AI, Wallet, Rewards, News, VPN OUT)
OMNI_DEBLOAT_GN_ARGS=(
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

OMNI_DEBLOAT_GN_LINES=(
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
      "${OMNI_DEBLOAT_GN_ARGS[@]}"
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
      "${OMNI_DEBLOAT_GN_ARGS[@]}"
    )
    ;;
  pgo)
    BUILD_CFG="Release"
    OUT_DIR="Release"
    GN_TEMPLATE="${ROOT_DIR}/build_config/args.pgo_phase2.gn"
    EXTRA_BUILD_ARGS=(
      "--channel=release"
      "--skip_signing"
      "${OMNI_DEBLOAT_GN_ARGS[@]}"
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

# If Chromium is already synced on BUILD_ROOT and caller did not override --min-free-gb,
# require 40 GiB (build output + packaging) rather than 150 GiB (fresh Chromium clone).
REQUIRED_FREE_GB="${MIN_FREE_GB}"
if [[ "${EXPLICIT_MIN_FREE_GB}" -eq 0 && -f "${BUILD_ROOT}/src/chrome/VERSION" ]]; then
  REQUIRED_FREE_GB=40
fi

RUST_MANIFEST="${ROOT_DIR}/re_arc_rust_core/Cargo.toml"
RUST_STATICLIB="${ROOT_DIR}/re_arc_rust_core/target/release/libre_arc_rust_core.a"
RUST_HEADER_CORE="${ROOT_DIR}/re_arc_rust_core/include/re_arc_rust_core.h"
RUST_HEADER_ARC="${ROOT_DIR}/src/brave/components/arc/rust/re_arc_rust_core.h"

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

PROBE_DIR="$(resolve_nearest_existing_dir "${BUILD_ROOT}")"
FREE_GIB="$(get_free_gib_for_path "${BUILD_ROOT}")"

echo "======================================================================"
echo "  Omni Browser — Native C++ brave-core macOS Build Pipeline"
echo "======================================================================"
echo "Repo Root:       ${ROOT_DIR}"
echo "Build Root:      ${BUILD_ROOT} (probe: ${PROBE_DIR})"
echo "Target Arch:     ${TARGET_ARCH} (host: ${HOST_UNAME})"
echo "Free Disk Space: ${FREE_GIB} GiB (required: >= ${REQUIRED_FREE_GB} GiB)"
echo "Profile / Cfg:   ${PROFILE} (${BUILD_CFG} <- ${GN_TEMPLATE})"
echo "Brave Upstream:  ${BRAVE_TAG}"
echo "Rust Staticlib:  ${RUST_STATICLIB}"
echo "Rust Headers:    ${RUST_HEADER_CORE}"
echo "                 ${RUST_HEADER_ARC}"
echo "----------------------------------------------------------------------"

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[DRY-RUN] Execution Plan (no disk modifications):"
  echo "  [1/7] Scoped Node v24.x (ASDF_NODEJS_VERSION) + pnpm@11.x + libre_arc_rust_core.a"
  echo "  [2/7] Clone brave/brave-core@${BRAVE_TAG} into ${BUILD_ROOT}/src/brave & pnpm install"
  echo "  [3/7] Run lean Chromium + Brave sync (sync.ts --init --target_os=mac --target_arch=${TARGET_ARCH} --no-history)"
  echo "  [4/7] Stage Omni C++20 components/arc, browser/ui/arc, frame views & libre_arc_rust_core.a (preserving upstream BrowserView macros)"
  echo "  [5/7] Run GN prepare (build.ts ${BUILD_CFG} ${EXTRA_BUILD_ARGS[*]} --prepare_only)"
  echo "  [6/7] Compile native C++ Chromium/brave-core binary via build.ts ${BUILD_CFG} (Siso/autoninja)"
  echo "  [7/7] Preserve symlinks via ditto -> out/dist/mac/Omni Browser.app, sign & package .dmg -> /Applications/Omni Browser Native.app"
  echo "[DRY-RUN] Complete (EXIT 0)."
  exit 0
fi

# Full / stage builds enforce free disk space BEFORE heavy network/disk writes
if [[ "${VALIDATE_ONLY}" -ne 1 ]] && (( FREE_GIB < REQUIRED_FREE_GB )); then
  echo "" >&2
  echo "ERROR: Insufficient free disk space at ${PROBE_DIR}: ${FREE_GIB} GiB available, >= ${REQUIRED_FREE_GB} GiB required for Chromium + brave-core." >&2
  echo "Use an external SSD instead:" >&2
  echo "  ./scripts/build_native_brave_core_mac.sh --build-root /Volumes/<ExternalSSD>/omni-chromium --profile ${PROFILE} --brave-tag ${BRAVE_TAG}" >&2
  echo "Or trigger cloud CI via GitHub Actions workflow '.github/workflows/build_native_brave_core_macos.yml' with run_full_chromium_compile=true." >&2
  exit 2
fi

# Toolchain & artifact preflight (shared between --validate-only and real build)
echo "[Preflight 1/4] Checking macOS Xcode SDK & compiler toolchain..."
if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "ERROR: scripts/build_native_brave_core_mac.sh must run on macOS (Darwin)." >&2
  exit 1
fi
for cmd in clang++ node python3 cargo git; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "ERROR: Required tool '${cmd}' is not installed or not in PATH." >&2
    exit 1
  fi
done
SDK_PATH="$(xcrun --show-sdk-path 2>/dev/null || true)"
if [[ -z "${SDK_PATH}" || ! -d "${SDK_PATH}" ]]; then
  echo "ERROR: macOS SDK not found via xcrun --show-sdk-path. Run 'xcode-select --install'." >&2
  exit 1
fi
echo "  -> macOS SDK: ${SDK_PATH}"

echo "[Preflight 2/4] Verifying libre_arc_rust_core.a & C/C++20 FFI headers..."
LLVM_BIN_DIR="${BUILD_ROOT}/src/third_party/llvm-build/Release+Asserts/bin"
if [[ ! -f "${RUST_STATICLIB}" ]] || nm -u "${RUST_STATICLIB}" 2>/dev/null | grep -q "napi" || \
   { [[ -x "${LLVM_BIN_DIR}/llvm-nm" ]] && "${LLVM_BIN_DIR}/llvm-nm" --defined-only "${RUST_STATICLIB}" 2>/dev/null | grep -Eq "(^|[[:space:]])_rust_eh_personality$|[[:space:]]C[[:space:]]_aws_lc_"; }; then
  echo "  -> Building release staticlib libre_arc_rust_core.a (--no-default-features, -fno-common)..."
  AWS_LC_SYS_C_FLAGS="-fno-common -fvisibility=hidden" \
    CFLAGS="-fno-common -fvisibility=hidden" \
    MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-13.0}" \
    cargo build --release --no-default-features --manifest-path "${RUST_MANIFEST}"
  if [[ -x "${LLVM_BIN_DIR}/llvm-objcopy" && -x "${LLVM_BIN_DIR}/llvm-ar" ]]; then
    echo "  -> Sanitizing libre_arc_rust_core.a (__LLVM,__bitcode strip + _rust_eh_personality isolation)..."
    RUST_SANITIZE_TMP="$(mktemp -d "${TMPDIR:-/tmp}/re_arc_rust_sanitize.XXXXXX")"
    (
      cd "${RUST_SANITIZE_TMP}"
      "${LLVM_BIN_DIR}/llvm-ar" x "${RUST_STATICLIB}"
      for obj in *.o; do
        "${LLVM_BIN_DIR}/llvm-objcopy" --remove-section=__LLVM,__bitcode --remove-section=__LLVM,__cmdline "${obj}" 2>/dev/null || true
      done
      python3 - <<'PYEOF'
import glob, struct

OLD = b"_rust_eh_personality\x00"
NEW = b"_re_arc_eh_personal_\x00"
for path in sorted(glob.glob("*.o")):
    data = bytearray(open(path, "rb").read())
    if len(data) < 32 or struct.unpack_from("<I", data, 0)[0] != 0xFEEDFACF:
        continue
    ncmds = struct.unpack_from("<I", data, 16)[0]
    off = 32
    symtab = None
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from("<II", data, off)
        if cmd == 2:
            symtab = struct.unpack_from("<IIII", data, off + 8)
            break
        off += cmdsize
    if not symtab:
        continue
    symoff, nsyms, stroff, strsize = symtab
    changed = False
    for i in range(nsyms):
        n_strx = struct.unpack_from("<I", data, symoff + i * 16)[0]
        if n_strx == 0 or n_strx >= strsize:
            continue
        pos = stroff + n_strx
        if data[pos:pos + len(OLD)] == OLD:
            data[pos:pos + len(NEW)] = NEW
            changed = True
    if changed:
        open(path, "wb").write(data)
PYEOF
      "${LLVM_BIN_DIR}/llvm-ar" rcs "${RUST_SANITIZE_TMP}/clean.a" *.o
    )
    mv -f "${RUST_SANITIZE_TMP}/clean.a" "${RUST_STATICLIB}"
    rm -rf "${RUST_SANITIZE_TMP}"
  fi
fi
if [[ ! -s "${RUST_STATICLIB}" ]]; then
  echo "ERROR: Missing or empty Rust static library at ${RUST_STATICLIB}" >&2
  exit 1
fi
for hdr in "${RUST_HEADER_CORE}" "${RUST_HEADER_ARC}"; do
  if [[ ! -s "${hdr}" ]]; then
    echo "ERROR: Missing or empty C++20 FFI header at ${hdr}" >&2
    exit 1
  fi
done
echo "  -> Staticlib ready ($(du -h "${RUST_STATICLIB}" | awk '{print $1}'))"

echo "[Preflight 3/4] Running Brave upstream overlay, Plaster TOML & C++20 ABI audit..."
CHROMIUM_SRC_DIR="${BUILD_ROOT}/src" "${ROOT_DIR}/scripts/sync_brave_upstream.sh" --tag "${BRAVE_TAG}" --offline --check

echo "[Preflight 4/4] Verifying PGO & macOS packaging specs..."
[[ -f "${GN_TEMPLATE}" ]] || { echo "ERROR: Missing GN template ${GN_TEMPLATE}" >&2; exit 1; }
"${ROOT_DIR}/scripts/build_pgo_pipeline.sh" --validate-only
"${ROOT_DIR}/scripts/package_macos.sh" --validate-only

if [[ "${VALIDATE_ONLY}" -eq 1 ]]; then
  echo ""
  echo "======================================================================"
  echo "  VALIDATION PASSED (EXIT 0)"
  if (( FREE_GIB < MIN_FREE_GB )); then
    echo "  Note: ${PROBE_DIR} currently has ${FREE_GIB} GiB free (< ${MIN_FREE_GB} GiB)."
    echo "  To compile the full C++ brave-core tree without filling internal disk:"
    echo "    1) Attach an external APFS SSD (>= 200 GB free) and run:"
    echo "       ./scripts/build_native_brave_core_mac.sh --build-root /Volumes/<ExternalSSD>/omni-chromium"
    echo "    2) Or dispatch .github/workflows/build_native_brave_core_macos.yml in GitHub Actions."
  fi
  echo "======================================================================"
  exit 0
fi

# ------------------------------------------------------------------------------
# Helper: Run long-lived command with bounded log + 30s heartbeat & <4 GiB safety abort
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

echo "[1/7] Bootstrapping scoped Node 24 + pnpm 11 & refreshing libre_arc_rust_core.a..."
export PATH="${ASDF_DATA_DIR:-${HOME}/.asdf}/shims:${PATH}"
CURRENT_NODE_VER="$(node -v 2>/dev/null || true)"
if [[ ! "${CURRENT_NODE_VER}" =~ ^v24\. ]]; then
  if command -v asdf >/dev/null 2>&1; then
    NODE24_VER="$(asdf list nodejs 2>/dev/null | grep -E '^\s*\*?\s*24\.' | sed 's/[*[:space:]]//g' | tail -1 || true)"
    if [[ -z "${NODE24_VER}" ]]; then
      NODE24_VER="24.22.3"
      echo "  -> Installing scoped Node.js ${NODE24_VER} via asdf..."
      asdf install nodejs "${NODE24_VER}"
    fi
    export ASDF_NODEJS_VERSION="${NODE24_VER}"
  fi
fi
CURRENT_NODE_VER="$(node -v 2>/dev/null || true)"
if [[ ! "${CURRENT_NODE_VER}" =~ ^v24\. ]]; then
  echo "ERROR: brave-core@${BRAVE_TAG} requires Node >=24.16.0 <25.0.0 (active: ${CURRENT_NODE_VER})." >&2
  exit 1
fi
echo "  -> Scoped Node.js: ${CURRENT_NODE_VER}"

LOCAL_PNPM_BIN="${BUILD_ROOT}/tools/node_modules/.bin/pnpm"
if [[ ! -x "${LOCAL_PNPM_BIN}" ]] || [[ ! "$("${LOCAL_PNPM_BIN}" -v 2>/dev/null || true)" =~ ^11\. ]]; then
  echo "  -> Installing scoped pnpm@11.28.12 under ${BUILD_ROOT}/tools..."
  npm install --prefix "${BUILD_ROOT}/tools" --no-audit --no-fund pnpm@11.28.12
fi
export PATH="${BUILD_ROOT}/tools/node_modules/.bin:${PATH}"
echo "  -> Scoped pnpm: $(pnpm -v)"

MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-13.0}" cargo build --release --no-default-features --manifest-path "${RUST_MANIFEST}"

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

echo "[3/7] Running Chromium + brave-core dependency sync (lean --no-history)..."
unset BRAVE_IS_BRAVE_RELEASE_BUILD
export DEPOT_TOOLS_METRICS=0
if [[ -f "${BUILD_ROOT}/.brave_latest_successful_sync.json" && "${SYNC_ONLY}" -eq 0 && "${FORCE_INIT}" -eq 0 ]]; then
  echo "  -> Existing sync marker found; skipping redundant gclient sync (pass --force-init to re-sync)."
else
  SYNC_ARGS=(./build/commands/scripts/sync.ts "--target_os=mac" "--target_arch=${TARGET_ARCH}" "--no-history")
  if [[ "${FORCE_INIT}" -eq 1 || ! -f "${BUILD_ROOT}/.brave_latest_successful_sync.json" ]]; then
    SYNC_ARGS=("${SYNC_ARGS[0]}" "--init" "${SYNC_ARGS[@]:1}")
  fi
  run_with_heartbeat "sync" "${BUILD_ROOT}/logs/sync.log" node "${SYNC_ARGS[@]}"
fi
popd >/dev/null

# Ensure Intel x64 macOS has Brave's wasm32-unknown-unknown Rust stdlib + native x86_64 rust-lld
# (Brave EXTRA_DEPS publishes rust-toolchain-aux for mac-arm64/linux-x64/win only; wasm32 stdlib rlibs
# are host-arch-independent and pair cleanly with Chromium's x86_64 LLVM 24 lld -flavor wasm).
ensure_intel_mac_wasm32_rust_target() {
  local toolchain_dir="${CHROMIUM_SRC_DIR}/third_party/rust-toolchain"
  local wasm_lib_dir="${toolchain_dir}/lib/rustlib/wasm32-unknown-unknown/lib"
  local lld_bin="${CHROMIUM_SRC_DIR}/third_party/llvm-build/Release+Asserts/bin/lld"
  local extra_deps_file="${BRAVE_SRC_DIR}/EXTRA_DEPS"
  if [[ "${TARGET_ARCH}" != "x64" || ! -d "${toolchain_dir}" || ! -x "${lld_bin}" ]]; then
    return 0
  fi
  if [[ ! -d "${wasm_lib_dir}" && -f "${extra_deps_file}" ]]; then
    echo "  -> Provisioning wasm32-unknown-unknown Rust stdlib for Intel x64 macOS from brave-core EXTRA_DEPS..."
    local tmp_tar
    tmp_tar="$(mktemp "${TMPDIR:-/tmp}/brave-wasm-aux.XXXXXX.tar.xz")"
    python3 - "${extra_deps_file}" "${tmp_tar}" << 'PYEOF'
import ast, hashlib, sys, urllib.request
extra_deps_path, out_tar = sys.argv[1], sys.argv[2]
with open(extra_deps_path, "r", encoding="utf-8") as f:
    tree = ast.parse(f.read())
extra_deps = None
for node in tree.body:
    if isinstance(node, ast.Assign) and len(node.targets) == 1 and getattr(node.targets[0], "id", "") == "extra_deps":
        extra_deps = ast.literal_eval(node.value)
        break
entry = (extra_deps or {}).get("src/third_party/rust-toolchain", {})
bucket = entry.get("bucket", "")
arm_obj = next((o for o in entry.get("objects", []) if "mac-arm64" in o.get("object_name", "")), None)
if not bucket or not arm_obj:
    sys.exit("Unable to locate mac-arm64 rust-toolchain-aux entry in EXTRA_DEPS")
url = bucket + arm_obj["object_name"]
expected_sha = arm_obj["sha256sum"]
urllib.request.urlretrieve(url, out_tar)
h = hashlib.sha256()
with open(out_tar, "rb") as f:
    for chunk in iter(lambda: f.read(1024 * 1024), b""):
        h.update(chunk)
if h.hexdigest() != expected_sha:
    sys.exit(f"SHA256 mismatch for {url}: got {h.hexdigest()} expected {expected_sha}")
PYEOF
    tar -xJf "${tmp_tar}" -C "${toolchain_dir}" lib/rustlib/wasm32-unknown-unknown
    rm -f "${tmp_tar}"
  fi
  if [[ -d "${wasm_lib_dir}" ]]; then
    mkdir -p "${toolchain_dir}/lib/rustlib/x86_64-apple-darwin/bin"
    ln -sf "${lld_bin}" "${toolchain_dir}/bin/rust-lld"
    ln -sf "${lld_bin}" "${toolchain_dir}/lib/rustlib/x86_64-apple-darwin/bin/rust-lld"
  fi
}
ensure_intel_mac_wasm32_rust_target

if [[ "${SYNC_ONLY}" -eq 1 ]]; then
  FREE_AFTER_SYNC="$(get_free_gib_for_path "${BUILD_ROOT}")"
  echo "======================================================================"
  echo "  SYNC COMPLETE (--sync-only, EXIT 0) — Free space remaining: ${FREE_AFTER_SYNC} GiB"
  echo "  Log: ${BUILD_ROOT}/logs/sync.log"
  echo "======================================================================"
  exit 0
fi

echo "[4/7] Staging Omni Shell WebUI, C++20 native modules & brave-core patches..."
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
# Never overwrite upstream brave-core BrowserView overrides
rsync -a --ignore-existing "${ROOT_DIR}/src/brave/chromium_src/" "${BRAVE_SRC_DIR}/chromium_src/"
rsync -a --ignore-existing "${ROOT_DIR}/src/brave/rewrite/" "${BRAVE_SRC_DIR}/rewrite/"

OMNI_PATCH="${ROOT_DIR}/patches/brave-core/omni-native-shell.patch"
if [[ -f "${OMNI_PATCH}" ]]; then
  if git -C "${BRAVE_SRC_DIR}" apply --check "${OMNI_PATCH}" >/dev/null 2>&1; then
    echo "  -> Applying ${OMNI_PATCH}..."
    git -C "${BRAVE_SRC_DIR}" apply "${OMNI_PATCH}"
  elif git -C "${BRAVE_SRC_DIR}" apply --reverse --check "${OMNI_PATCH}" >/dev/null 2>&1; then
    echo "  -> ${OMNI_PATCH} already applied."
  else
    echo "ERROR: ${OMNI_PATCH} does not apply cleanly to ${BRAVE_SRC_DIR}" >&2
    exit 1
  fi
fi

OMNI_MEDIA_PATCH="${ROOT_DIR}/patches/brave-core/omni-adaptive-media-tier.patch"
if [[ -f "${OMNI_MEDIA_PATCH}" ]]; then
  if git -C "${BRAVE_SRC_DIR}" apply --check "${OMNI_MEDIA_PATCH}" >/dev/null 2>&1; then
    echo "  -> Applying ${OMNI_MEDIA_PATCH}..."
    git -C "${BRAVE_SRC_DIR}" apply "${OMNI_MEDIA_PATCH}"
  elif git -C "${BRAVE_SRC_DIR}" apply --reverse --check "${OMNI_MEDIA_PATCH}" >/dev/null 2>&1; then
    echo "  -> ${OMNI_MEDIA_PATCH} already applied."
  else
    echo "ERROR: ${OMNI_MEDIA_PATCH} does not apply cleanly to ${BRAVE_SRC_DIR}" >&2
    exit 1
  fi
fi

OMNI_PAGE_METRICS_PATCH="${ROOT_DIR}/patches/brave-core/omni-page-metrics-bookmark-guard.patch"
if [[ -f "${OMNI_PAGE_METRICS_PATCH}" ]]; then
  if git -C "${BRAVE_SRC_DIR}" apply --check "${OMNI_PAGE_METRICS_PATCH}" >/dev/null 2>&1; then
    echo "  -> Applying ${OMNI_PAGE_METRICS_PATCH}..."
    git -C "${BRAVE_SRC_DIR}" apply "${OMNI_PAGE_METRICS_PATCH}"
  elif git -C "${BRAVE_SRC_DIR}" apply --reverse --check "${OMNI_PAGE_METRICS_PATCH}" >/dev/null 2>&1; then
    echo "  -> ${OMNI_PAGE_METRICS_PATCH} already applied."
  else
    echo "ERROR: ${OMNI_PAGE_METRICS_PATCH} does not apply cleanly to ${BRAVE_SRC_DIR}" >&2
    exit 1
  fi
fi

OMNI_BOOKMARK_COUNTER_PATCH="${ROOT_DIR}/patches/chromium/omni-bookmark-counter-invalidate-weakptrs.patch"
if [[ -f "${OMNI_BOOKMARK_COUNTER_PATCH}" ]]; then
  if git -C "${CHROMIUM_SRC_DIR}" apply --check "${OMNI_BOOKMARK_COUNTER_PATCH}" >/dev/null 2>&1; then
    echo "  -> Applying ${OMNI_BOOKMARK_COUNTER_PATCH}..."
    git -C "${CHROMIUM_SRC_DIR}" apply "${OMNI_BOOKMARK_COUNTER_PATCH}"
  elif git -C "${CHROMIUM_SRC_DIR}" apply --reverse --check "${OMNI_BOOKMARK_COUNTER_PATCH}" >/dev/null 2>&1; then
    echo "  -> ${OMNI_BOOKMARK_COUNTER_PATCH} already applied."
  else
    echo "ERROR: ${OMNI_BOOKMARK_COUNTER_PATCH} does not apply cleanly to ${CHROMIUM_SRC_DIR}" >&2
    exit 1
  fi
fi

python3 "${ROOT_DIR}/scripts/stamp_omni_branding.py" "${BRAVE_SRC_DIR}"

mkdir -p "${BRAVE_SRC_DIR}/vendor/re_arc_rust_core/lib" "${BRAVE_SRC_DIR}/vendor/re_arc_rust_core/include"
cp -f "${RUST_STATICLIB}" "${BRAVE_SRC_DIR}/vendor/re_arc_rust_core/lib/libre_arc_rust_core.a"
cp -f "${RUST_HEADER_CORE}" "${BRAVE_SRC_DIR}/vendor/re_arc_rust_core/include/re_arc_rust_core.h"
cp -f "${RUST_HEADER_ARC}" "${BRAVE_SRC_DIR}/components/arc/rust/re_arc_rust_core.h"

pushd "${BRAVE_SRC_DIR}" >/dev/null

echo "[5/7] Generating Ninja/GN files (--prepare_only + persistent args.gn: ${BUILD_CFG} / ${TARGET_ARCH})..."
run_with_heartbeat "gn prepare" "${BUILD_ROOT}/logs/gn_prepare.log" \
  node ./build/commands/scripts/build.ts "${BUILD_CFG}" \
    "--target_os=mac" \
    "--target_arch=${TARGET_ARCH}" \
    "${EXTRA_BUILD_ARGS[@]}" \
    --prepare_only

ARGS_GN_FILE="${CHROMIUM_SRC_DIR}/out/${OUT_DIR}/args.gn"
if [[ -f "${ARGS_GN_FILE}" ]]; then
  for gn_line in "${OMNI_DEBLOAT_GN_LINES[@]}"; do
    key="${gn_line%% =*}"
    if ! grep -Eq "^[[:space:]]*${key}[[:space:]]*=" "${ARGS_GN_FILE}"; then
      printf '%s\n' "${gn_line}" >> "${ARGS_GN_FILE}"
    fi
  done
  if [[ "${PROFILE}" == "release" ]]; then
    for gn_line in \
      "dcheck_always_on = false" \
      "use_thin_lto = false" \
      "symbol_level = 0" \
      "blink_symbol_level = 0" \
      "v8_symbol_level = 0"; do
      key="${gn_line%% =*}"
      if ! grep -Eq "^[[:space:]]*${key}[[:space:]]*=" "${ARGS_GN_FILE}"; then
        printf '%s\n' "${gn_line}" >> "${ARGS_GN_FILE}"
      fi
    done
  fi
fi

if [[ "${PREPARE_ONLY}" -eq 1 ]]; then
  run_with_heartbeat "gn gen" "${BUILD_ROOT}/logs/gn_gen.log" \
    node --input-type=module -e '
      import config from "./build/commands/lib/config.ts";
      import util from "./build/commands/lib/util.ts";
      const [buildCfg, targetArch, ...gnOverrides] = process.argv.slice(1);
      config.buildConfig = buildCfg;
      config.update({
        target_os: "mac",
        target_arch: targetArch,
        skip_signing: true,
        gn: gnOverrides,
      });
      await util.generateNinjaFiles();
    ' "${BUILD_CFG}" "${TARGET_ARCH}" \
      "dcheck_always_on:false" \
      "use_thin_lto:false" \
      "symbol_level:0" \
      "blink_symbol_level:0" \
      "v8_symbol_level:0" \
      "enable_ai_chat:false" \
      "enable_local_ai:false" \
      "enable_brave_wallet:false" \
      "enable_brave_rewards:false" \
      "enable_brave_ads:false" \
      "enable_brave_news:false" \
      "enable_brave_vpn:false" \
      "enable_playlist:false" \
      "enable_commander:false" \
      "is_brave_origin_branded:false"
  if [[ ! -f "${CHROMIUM_SRC_DIR}/out/${OUT_DIR}/build.ninja" ]]; then
    echo "ERROR: Expected Ninja file missing at ${CHROMIUM_SRC_DIR}/out/${OUT_DIR}/build.ninja" >&2
    exit 1
  fi
  popd >/dev/null
  echo "======================================================================"
  echo "  GN PREPARE COMPLETE (--prepare-only, EXIT 0)"
  echo "  Ninja dir: ${CHROMIUM_SRC_DIR}/out/${OUT_DIR}"
  echo "  Free disk: $(get_free_gib_for_path "${BUILD_ROOT}") GiB"
  echo "======================================================================"
  exit 0
fi

echo "[6/7] Compiling native C++ brave-core browser binary (${BUILD_CFG})..."
run_with_heartbeat "compile" "${BUILD_ROOT}/logs/build.log" \
  node ./build/commands/scripts/build.ts "${BUILD_CFG}" \
    "--target_os=mac" \
    "--target_arch=${TARGET_ARCH}" \
    "${EXTRA_BUILD_ARGS[@]}"

popd >/dev/null

echo "[7/7] Packaging Omni Browser.app + DMG (preserving Framework symlinks via ditto)..."
OUT_PATH="${CHROMIUM_SRC_DIR}/out/${OUT_DIR}"
COMPILED_APP=""
for candidate in \
  "${OUT_PATH}/Brave Browser.app" \
  "${OUT_PATH}/Brave Browser Development.app" \
  "${OUT_PATH}/Chromium.app"; do
  if [[ -d "${candidate}" ]]; then
    COMPILED_APP="${candidate}"
    break
  fi
done
if [[ -z "${COMPILED_APP}" ]]; then
  echo "ERROR: Could not locate compiled Chromium/Brave .app bundle in ${OUT_PATH}" >&2
  exit 1
fi

DIST_APP="${ROOT_DIR}/out/dist/mac/Omni Browser.app"
mkdir -p "${ROOT_DIR}/out/dist/mac"
rm -rf "${DIST_APP}"
ditto "${COMPILED_APP}" "${DIST_APP}"

"${ROOT_DIR}/scripts/package_macos.sh"

INSTALLED_NATIVE_APP="/Applications/Omni Browser Native.app"
rm -rf "${INSTALLED_NATIVE_APP}"
ditto "${DIST_APP}" "${INSTALLED_NATIVE_APP}"
touch "${INSTALLED_NATIVE_APP}"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [[ -x "${LSREGISTER}" ]]; then
  "${LSREGISTER}" -u "${DIST_APP}" >/dev/null 2>&1 || true
  "${LSREGISTER}" -f "${INSTALLED_NATIVE_APP}" >/dev/null 2>&1 || true
fi
rm -rf "${DIST_APP}"

echo "======================================================================"
echo "  COMPLETE: Native C++ brave-core macOS build & packaging succeeded!"
echo "  App:       ${INSTALLED_NATIVE_APP}"
echo "  DMG:       ${ROOT_DIR}/out/dist/mac/Omni-Browser-1.0.0-macOS.dmg"
echo "  Free Disk: $(get_free_gib_for_path "${BUILD_ROOT}") GiB"
echo "======================================================================"
