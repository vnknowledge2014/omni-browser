#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Milestone 3 C++ Chromium FFI Adversarial Concurrency & Leak Stress Test Runner
# Compiles and executes tests/adversarial_m3_rust_ffi_concurrency_stress_test.cc
# under Clang C++20 with AddressSanitizer and UndefinedBehaviorSanitizer.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

OUT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/re_arc_m3_ffi_stress.XXXXXX")"
cleanup() {
  rm -rf "${OUT_DIR}"
}
trap cleanup EXIT

echo "============================================================"
echo "Compiling Re-Arc M3 C++ FFI Concurrency & Leak Test Suite"
echo "============================================================"

CXX="${CXX:-clang++}"
STATIC_LIB="${ROOT_DIR}/re_arc_rust_core/target/release/libre_arc_rust_core.a"

if [[ ! -f "${STATIC_LIB}" ]]; then
  echo "Building re_arc_rust_core in release mode..."
  cargo build --release --manifest-path "${ROOT_DIR}/re_arc_rust_core/Cargo.toml"
fi

echo "[1/2] Compiling adversarial_m3_rust_ffi_concurrency_stress_test.cc with ASan + UBSan..."
"${CXX}" -std=c++20 \
  -O2 -g -fno-omit-frame-pointer \
  -Wall -Wextra -Werror \
  -fsanitize=address,undefined \
  -Isrc \
  -Ire_arc_rust_core/include \
  -Wl,-undefined,dynamic_lookup \
  "${ROOT_DIR}/tests/adversarial_m3_rust_ffi_concurrency_stress_test.cc" \
  "${STATIC_LIB}" \
  -framework CoreFoundation \
  -framework Security \
  -lpthread -ldl \
  -o "${OUT_DIR}/m3_ffi_concurrency_stress"

echo "[2/2] Executing M3 FFI Concurrency & 100k Leak Stress Test..."
"${OUT_DIR}/m3_ffi_concurrency_stress"

echo "============================================================"
echo "M3 C++ Chromium FFI Verification Complete (ASan/UBSan Clean)"
echo "============================================================"
