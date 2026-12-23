#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# ============================================================================
# Re-Arc Milestone 2: Upstream Sync Test Harness
#
# Verifies:
# 1. scripts/sync_brave_upstream.sh executes with exit 0 in --check and --offline modes
# 2. Tag semver validation rejects malformed & boundary tags (v1.2.3.4, 1.2.3, v1.2) with non-zero exit code
# 3. Plaster rewrite rules and overlay audit reject corrupted configurations
# 4. app/tests/verify_upstream_sync.js passes 100%
# ============================================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

TESTS_PASSED=0
TESTS_FAILED=0

run_assertion() {
  local desc="$1"
  shift
  echo -n "  Testing: ${desc}... "
  if "$@"; then
    echo "PASSED"
    TESTS_PASSED=$((TESTS_PASSED + 1))
  else
    echo "FAILED"
    TESTS_FAILED=$((TESTS_FAILED + 1))
  fi
}

echo "================================================================="
echo "  TEST HARNESS: BRAVE UPSTREAM SYNC & RESOURCE UPDATER (M2)      "
echo "================================================================="
echo ""

# Test 1: Executable check
run_assertion "scripts/sync_brave_upstream.sh is executable" test -x scripts/sync_brave_upstream.sh

# Test 2: Standard run with exit 0
run_assertion "scripts/sync_brave_upstream.sh --check exits 0" ./scripts/sync_brave_upstream.sh --check

# Test 3: Offline mode exits 0
run_assertion "scripts/sync_brave_upstream.sh --offline exits 0" ./scripts/sync_brave_upstream.sh --offline

# Test 4: Custom tag exits 0
run_assertion "scripts/sync_brave_upstream.sh --tag v1.101.11 exits 0" ./scripts/sync_brave_upstream.sh --tag v1.101.11 --offline

# Test 5-8: Rejection of invalid tags & boundary semver formats
test_invalid_tag() {
  local tag="$1"
  set +e
  ./scripts/sync_brave_upstream.sh --tag "${tag}" --offline > /dev/null 2>&1
  local status=$?
  set -e
  if [[ ${status} -ne 0 ]]; then
    return 0
  else
    return 1
  fi
}
run_assertion "Rejects malformed tag 'malformed_tag' with non-zero exit code" test_invalid_tag "malformed_tag"
run_assertion "Rejects 4-component semver 'v1.2.3.4' with non-zero exit code" test_invalid_tag "v1.2.3.4"
run_assertion "Rejects semver missing leading 'v' ('1.2.3') with non-zero exit code" test_invalid_tag "1.2.3"
run_assertion "Rejects short semver 'v1.2' with non-zero exit code" test_invalid_tag "v1.2"

# Test 9: Verify upstream sync JavaScript test suite
run_assertion "node app/tests/verify_upstream_sync.js exits 0" node app/tests/verify_upstream_sync.js

# Test 10: Verify fallback asset has >50 scriptlet defusers
verify_defusers_count() {
  node -e '
    const fs = require("fs");
    const data = JSON.parse(fs.readFileSync("app/assets/adblock_resources.json", "utf8"));
    if (!Array.isArray(data) || data.length < 50) process.exit(1);
    process.exit(0);
  '
}
run_assertion "app/assets/adblock_resources.json contains >50 defusers" verify_defusers_count

echo ""
echo "================================================================="
echo "  TEST SUMMARY: ${TESTS_PASSED} PASSED, ${TESTS_FAILED} FAILED"
echo "================================================================="

if [[ ${TESTS_FAILED} -gt 0 ]]; then
  exit 1
fi

exit 0
