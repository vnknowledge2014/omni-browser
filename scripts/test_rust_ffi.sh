#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Standalone C++20 FFI Test Runner for re_arc_rust_core under AddressSanitizer and UndefinedBehaviorSanitizer

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

OUT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/re_arc_rust_ffi_test.XXXXXX")"
cleanup() {
  rm -rf "${OUT_DIR}"
}
trap cleanup EXIT

echo "============================================================"
echo "Compiling & Running Standalone Re-Arc Rust FFI Test Suite"
echo "============================================================"

CXX="${CXX:-clang++}"
STATIC_LIB="${ROOT_DIR}/re_arc_rust_core/target/release/libre_arc_rust_core.a"

if [[ ! -f "${STATIC_LIB}" ]]; then
  echo "Building re_arc_rust_core in release mode (--no-default-features)..."
  cargo build --release --no-default-features --manifest-path "${ROOT_DIR}/re_arc_rust_core/Cargo.toml"
fi

echo "[1/2] Compiling standalone_re_arc_rust_ffi_test.cc with ASan + UBSan..."
"${CXX}" -std=c++20 \
  -O1 -g -fno-omit-frame-pointer \
  -Wall -Wextra -Werror \
  -fsanitize=address,undefined \
  -Isrc \
  -Ire_arc_rust_core/include \
  -Wl,-undefined,dynamic_lookup \
  "${ROOT_DIR}/tests/standalone_re_arc_rust_ffi_test.cc" \
  "${STATIC_LIB}" \
  -framework CoreFoundation \
  -framework Security \
  -lpthread -ldl \
  -o "${OUT_DIR}/test_rust_ffi"

echo "[2/2] Executing FFI test suite..."
"${OUT_DIR}/test_rust_ffi"

echo "============================================================"
echo "Rust C/C++ FFI verification completed successfully (ASAN/UBSAN CLEAN)."
echo "============================================================"
