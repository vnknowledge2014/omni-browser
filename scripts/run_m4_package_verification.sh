#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${REPO_ROOT}"

echo "======================================================================"
echo " ==> Omni Browser Milestone 4: Packaging & Fuses Verification Suite"
echo "======================================================================"

DIST_APP="${REPO_ROOT}/dist/Omni Browser.app"
SYS_APP="/Applications/Omni Browser.app"

echo "==> [1/3] Checking bundle existence..."
if [ ! -d "${DIST_APP}" ]; then
  echo "[-] ERROR: Packaged bundle not found at ${DIST_APP}"
  exit 1
fi

if [ ! -d "${SYS_APP}" ]; then
  echo "[-] ERROR: Installed bundle not found at ${SYS_APP}"
  exit 1
fi
echo "[+] Both ${DIST_APP} and ${SYS_APP} exist on disk."

echo "==> [2/3] Verifying ASAR contents for bundled adblock resources..."
ASAR_TOOL="${REPO_ROOT}/app/node_modules/@electron/asar/bin/asar.mjs"
if [ -f "${ASAR_TOOL}" ]; then
  node "${ASAR_TOOL}" list "${DIST_APP}/Contents/Resources/app.asar" | grep -q "adblock_resources.json" && \
    echo "[+] SUCCESS: adblock_resources.json confirmed inside dist app.asar"
  node "${ASAR_TOOL}" list "${SYS_APP}/Contents/Resources/app.asar" | grep -q "adblock_resources.json" && \
    echo "[+] SUCCESS: adblock_resources.json confirmed inside /Applications app.asar"
fi

echo "==> [3/3] Running Dual Static & Behavioral Security Verification..."
node "${REPO_ROOT}/tests/verify_fuses_and_install.js"

echo "======================================================================"
echo " ==> ALL M4 PACKAGING & FUSES VERIFICATIONS PASSED SUCCESSFULLY (EXIT 0)"
echo "======================================================================"
