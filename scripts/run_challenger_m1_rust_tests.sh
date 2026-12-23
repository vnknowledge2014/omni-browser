#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Milestone 1 Empirical Challenger Adversarial FFI & Concurrency Test Runner
# Compiles with Clang C++20 under AddressSanitizer and UndefinedBehaviorSanitizer

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

BUILD_DIR="${TMPDIR:-/tmp}/re_arc_m1_challenger_build"
mkdir -p "${BUILD_DIR}"

CXX="${CXX:-clang++}"
STATIC_LIB="${ROOT_DIR}/re_arc_rust_core/target/release/libre_arc_rust_core.a"

if [[ ! -f "${STATIC_LIB}" ]]; then
  echo "Building re_arc_rust_core in release mode..."
  cargo build --release --manifest-path "${ROOT_DIR}/re_arc_rust_core/Cargo.toml"
fi

echo "================================================================="
echo "Compiling Challenger M1 Adversarial Suite with ASan + UBSan..."
echo "================================================================="

"${CXX}" -std=c++20 \
  -O2 -g -fno-omit-frame-pointer \
  -Wall -Wextra -Werror \
  -fsanitize=address,undefined \
  -Isrc \
  -Ire_arc_rust_core/include \
  -Wl,-undefined,dynamic_lookup \
  "${ROOT_DIR}/tests/adversarial_m1_rust_ffi_challenger_test.cc" \
  "${STATIC_LIB}" \
  -framework CoreFoundation \
  -framework Security \
  -lpthread -ldl \
  -o "${BUILD_DIR}/adversarial_m1_rust_ffi_challenger_test"

echo "================================================================="
echo "Executing Challenger M1 Adversarial Verification Harness..."
echo "================================================================="

"${BUILD_DIR}/adversarial_m1_rust_ffi_challenger_test"

echo "================================================================="
echo "Milestone 1 Empirical Challenger Verification PASSED (ASAN/UBSAN CLEAN)"
echo "================================================================="
