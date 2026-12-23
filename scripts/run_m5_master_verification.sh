#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${REPO_ROOT}"

echo "======================================================================"
echo " ==> OMNI BROWSER MILESTONE 5: COMPREHENSIVE 7-TIER MASTER VERIFICATION"
echo "======================================================================"

T_START=$(date +%s)

tier_banner() {
  echo ""
  echo "======================================================================"
  echo " ==> [Tier $1/7] $2"
  echo "======================================================================"
}

# -----------------------------------------------------------------------------
# Tier 1: Rust Native Core Unit & Integration Tests
# -----------------------------------------------------------------------------
tier_banner "1" "Rust Native Core Unit & Integration Tests (re_arc_rust_core)"
cargo test --manifest-path re_arc_rust_core/Cargo.toml

# -----------------------------------------------------------------------------
# Tier 2: Rust C/C++ FFI Memory Safety & AddressSanitizer/UBSan Harness
# -----------------------------------------------------------------------------
tier_banner "2" "Rust C/C++ FFI Memory Safety Harness (ASan + UBSan Clean)"
./scripts/test_rust_ffi.sh

# -----------------------------------------------------------------------------
# Tier 3: C++ Milestone 1-4 Production & Adversarial Non-Regression Suites
# -----------------------------------------------------------------------------
tier_banner "3" "C++ Milestone 1-4 Non-Regression Suites (ASan + UBSan Clean)"

echo "--> [Tier 3.1] Running Milestone 1 C++ Suites (Storage & Model)..."
./scripts/run_m1_tests.sh

echo "--> [Tier 3.2] Running Milestone 2 C++ Suites (Theme, UI & Importer)..."
./scripts/run_m2_tests.sh

echo "--> [Tier 3.3] Running Milestone 3 C++ Suites (Lifecycle, Max, Boosts, Easel)..."
./scripts/run_m3_tests.sh

echo "--> [Tier 3.4] Running Milestone 4 C++ Suites (Frameless Frames & DRM)..."
./scripts/run_m4_tests.sh

# -----------------------------------------------------------------------------
# Tier 4: Electron & Chromium 70-Assertion Real-Chromium E2E + M19 Adversarial Suite
# -----------------------------------------------------------------------------
tier_banner "4" "Electron 45 & Chromium 156 Real-Chromium E2E Suite (70 Assertions) + M19 Dia/Perf Suite"
node app/tests/adversarial_m19_dia_and_perf.js
npm run test:e2e --prefix app

# -----------------------------------------------------------------------------
# Tier 5: Offline Visual Sandbox 10-Phase Empirical Audit & WCAG AA Solver
# -----------------------------------------------------------------------------
tier_banner "5" "Offline Visual Sandbox 10-Phase Empirical Audit & WCAG AA Solver"
node tests/audit_sandbox.js

# -----------------------------------------------------------------------------
# Tier 6: Brave Upstream Sync & Resource Auto-Updater Suite (229 Defusers)
# -----------------------------------------------------------------------------
tier_banner "6" "Brave Upstream Sync & Resource Auto-Updater Suite (10 Test Cases)"
./tests/test_sync_brave_upstream.sh

# -----------------------------------------------------------------------------
# Tier 7: Packaging, Electron Fuses Hardening & Installed Live Smoke Launches
# -----------------------------------------------------------------------------
tier_banner "7" "Release Packaging, Electron Fuses Hardening, Benchmark Typecheck & Live Smoke Launches"

echo "--> [Tier 7.0] TypeScript Benchmark Suite Static Verification..."
npm test --prefix benchmarks

echo "--> [Tier 7.1] Packaging & Fuses Verification Harness..."
./scripts/run_m4_package_verification.sh

echo "--> [Tier 7.2] Live Smoke Launch on /Applications/Omni Browser.app..."
RE_ARC_SMOKE_TEST=1 "/Applications/Omni Browser.app/Contents/MacOS/Omni Browser"

echo "--> [Tier 7.3] Live Smoke Launch on dist/Omni Browser.app..."
RE_ARC_SMOKE_TEST=1 "${REPO_ROOT}/dist/Omni Browser.app/Contents/MacOS/Omni Browser"

T_END=$(date +%s)
ELAPSED=$((T_END - T_START))

echo ""
echo "======================================================================"
echo " ==> ALL 7 VERIFICATION TIERS PASSED 100% GREEN IN ${ELAPSED}s (EXIT 0)"
echo " ==> OMNI BROWSER FULLY VERIFIED, HARDENED & OPERATIONAL"
echo "======================================================================"
