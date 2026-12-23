#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
# ==============================================================================
# Re-Arc Build Environment & Toolchain Bootstrap Script (Task 1.0)
# ==============================================================================
set -euo pipefail

echo "==> [Re-Arc] Initializing Build Environment Bootstrap..."

# 1. Detect Operating System
OS="$(uname -s)"
ARCH="$(uname -m)"
echo "==> Host Platform: $OS ($ARCH)"

# 2. Verify Essential Dependencies
command -v git >/dev/null 2>&1 || { echo "Error: git is required."; exit 1; }
command -v python3 >/dev/null 2>&1 || { echo "Error: python3 is required."; exit 1; }
command -v node >/dev/null 2>&1 || { echo "Error: node is required."; exit 1; }

# 3. Setup depot_tools if not found
if ! command -v gclient >/dev/null 2>&1; then
  echo "==> depot_tools not detected on PATH."
  DEPOT_DIR="$HOME/depot_tools"
  if [ ! -d "$DEPOT_DIR" ]; then
    echo "==> Cloning depot_tools to $DEPOT_DIR..."
    git clone https://chromium.googlesource.com/chromium/tools/depot_tools.git "$DEPOT_DIR"
  fi
  export PATH="$DEPOT_DIR:$PATH"
  echo "==> Temporarily added depot_tools to PATH. Ensure this is persisted in ~/.zshrc or ~/.bashrc."
fi

# 4. Verify/Setup sccache
if command -v sccache >/dev/null 2>&1; then
  echo "==> Initializing sccache compiler cache..."
  export SCCACHE_DIR="${SCCACHE_DIR:-$HOME/.cache/sccache}"
  export SCCACHE_CACHE_SIZE="${SCCACHE_CACHE_SIZE:-100G}"
  sccache --start-server || true
  sccache -s || true
else
  echo "==> Warning: sccache is not installed. Recommended for fast compilation."
fi

# 5. Output Success Confirmation
echo "==> [Re-Arc] Environment bootstrap verified successfully!"
echo "==> Ready to configure GN args and trigger ninja compilation."
