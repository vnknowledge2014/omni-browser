#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Build & Package Omni Browser into a standalone runnable macOS bundle:
#   ./scripts/build_app.sh [--install] [--with-castlabs-evs]
#
# Output:
#   dist/Omni Browser.app           (Launch via `open "dist/Omni Browser.app"`)
#   /Applications/Omni Browser.app  (When `--install` is passed)

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="${REPO_ROOT}/app"

echo "================================================================"
echo " Omni Browser — Standalone macOS App Builder"
echo "================================================================"

if command -v cargo >/dev/null 2>&1 && [[ -f "${REPO_ROOT}/re_arc_rust_core/Cargo.toml" ]]; then
  echo "==> Building native Rust core (re_arc_rust_core --release)..."
  cargo build --release --manifest-path "${REPO_ROOT}/re_arc_rust_core/Cargo.toml"
  mkdir -p "${APP_DIR}/native"
  cp "${REPO_ROOT}/re_arc_rust_core/target/release/libre_arc_rust_core.dylib" "${APP_DIR}/native/re_arc_rust_core.node"
fi

if [[ ! -d "${APP_DIR}/node_modules/@ghostery/adblocker-electron" ]]; then
  echo "==> Installing Omni Browser runtime dependencies..."
  (cd "${APP_DIR}" && npm install --no-audit --no-fund)
fi

(cd "${APP_DIR}" && node scripts/package_mac.js "$@")

BUNDLE_SIZE="$(du -sh "${REPO_ROOT}/dist/Omni Browser.app" | awk '{print $1}')"
echo "================================================================"
echo " Build Complete: ${REPO_ROOT}/dist/Omni Browser.app (${BUNDLE_SIZE})"
echo " Run now:        open \"${REPO_ROOT}/dist/Omni Browser.app\""
echo "================================================================"
