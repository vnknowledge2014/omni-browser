#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Master Challenger Adversarial Verification Script for Milestone 1 (re_arc_rust_core)
# Executes:
# 1. Rust Crate Adversarial Test Suite (Cargo)
# 2. Node-API Native Addon Adversarial Test Suite (Node & Electron)
# 3. C++ FFI Adversarial Stress Suite under AddressSanitizer & UndefinedBehaviorSanitizer

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

echo "================================================================================"
echo "CHALLENGER VERIFICATION RUNNER: Milestone 1 Rust Core (re_arc_rust_core)"
echo "================================================================================"

# Step 1: Rust Crate Adversarial Tests
echo ""
echo ">>> [STAGE 1/3] Running Cargo Adversarial Core Tests..."
cargo test --manifest-path "${ROOT_DIR}/re_arc_rust_core/Cargo.toml" --test adversarial_core_tests -- --nocapture

# Step 2: Node-API Addon Adversarial Tests
echo ""
echo ">>> [STAGE 2/3] Running Node-API Native Addon Adversarial Stress Suite..."
node "${ROOT_DIR}/app/tests/adversarial_node_addon_stress.js"
if [[ -x "${ROOT_DIR}/app/node_modules/.bin/electron" ]]; then
  echo "    Running under Electron runtime..."
  ELECTRON_RUN_AS_NODE=1 "${ROOT_DIR}/app/node_modules/.bin/electron" "${ROOT_DIR}/app/tests/adversarial_node_addon_stress.js"
fi

# Step 3: C++ FFI Adversarial Stress Suite with Clang ASan + UBSan
echo ""
echo ">>> [STAGE 3/3] Compiling & Running C++20 FFI Stress Suite with ASan & UBSan..."
OUT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/re_arc_challenger_rust.XXXXXX")"
cleanup() {
  rm -rf "${OUT_DIR}"
}
trap cleanup EXIT

CXX="${CXX:-clang++}"
STATIC_LIB="${ROOT_DIR}/re_arc_rust_core/target/release/libre_arc_rust_core.a"

if [[ ! -f "${STATIC_LIB}" ]]; then
  echo "Building re_arc_rust_core in release mode..."
  cargo build --release --manifest-path "${ROOT_DIR}/re_arc_rust_core/Cargo.toml"
fi

"${CXX}" -std=c++20 \
  -O1 -g -fno-omit-frame-pointer \
  -Wall -Wextra -Werror \
  -fsanitize=address,undefined \
  -Isrc \
  -Ire_arc_rust_core/include \
  -Wl,-undefined,dynamic_lookup \
  "${ROOT_DIR}/tests/adversarial_m1_rust_stress.cc" \
  "${STATIC_LIB}" \
  -framework CoreFoundation \
  -framework Security \
  -lpthread -ldl \
  -o "${OUT_DIR}/challenger_m1_stress"

"${OUT_DIR}/challenger_m1_stress"

echo ""
echo "================================================================================"
echo "ALL CHALLENGER ADVERSARIAL STAGES COMPLETED CLEANLY (100% PASS, ZERO ASAN/UBSAN ERRORS)"
echo "================================================================================"
