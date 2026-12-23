#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Milestone 5 Adversarial Challenger Runner under Clang AddressSanitizer & UBSan

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${REPO_ROOT}"

OUT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/m5_challenger_test.XXXXXX")"
cleanup() {
  rm -rf "${OUT_DIR}"
}
trap cleanup EXIT

echo "======================================================================"
echo " ==> Compiling Milestone 5 Adversarial Challenger Stress Harness"
echo "======================================================================"

CXX="${CXX:-clang++}"
STATIC_LIB="${REPO_ROOT}/re_arc_rust_core/target/release/libre_arc_rust_core.a"

if [[ ! -f "${STATIC_LIB}" ]]; then
  echo "Building re_arc_rust_core staticlib in release mode..."
  cargo build --release --manifest-path "${REPO_ROOT}/re_arc_rust_core/Cargo.toml"
fi

echo "[1/2] Compiling adversarial_m5_rust_ffi_challenger.cc with ASan + UBSan (-O2)..."
"${CXX}" -std=c++20 \
  -O2 -g -fno-omit-frame-pointer \
  -Wall -Wextra -Werror \
  -fsanitize=address,undefined \
  -Isrc \
  -Ire_arc_rust_core/include \
  -Wl,-undefined,dynamic_lookup \
  "${REPO_ROOT}/tests/adversarial_m5_rust_ffi_challenger.cc" \
  "${STATIC_LIB}" \
  -framework CoreFoundation \
  -framework Security \
  -lpthread -ldl \
  -o "${OUT_DIR}/adversarial_m5_challenger"

echo "[2/2] Executing Adversarial Challenger Stress Harness..."
"${OUT_DIR}/adversarial_m5_challenger"
