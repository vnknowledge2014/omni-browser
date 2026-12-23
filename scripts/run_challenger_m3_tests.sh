#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Compiles and executes the Milestone 3 Adversarial Challenger Stress Harness
# under AddressSanitizer and UndefinedBehaviorSanitizer with -Wall -Wextra -Werror.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

BUILD_DIR="${BUILD_DIR:-build_challenger}"
mkdir -p "${BUILD_DIR}"

STATIC_LIB="${ROOT_DIR}/re_arc_rust_core/target/release/libre_arc_rust_core.a"
if [[ ! -f "${STATIC_LIB}" ]]; then
  echo "Building re_arc_rust_core in release mode..."
  cargo build --release --manifest-path "${ROOT_DIR}/re_arc_rust_core/Cargo.toml"
fi

CXX="${CXX:-clang++}"
CXXFLAGS=(
  -std=c++20
  -O1
  -g
  -fno-omit-frame-pointer
  -Wall
  -Wextra
  -Werror
  -fsanitize=address,undefined
  -Isrc
  -Ire_arc_rust_core/include
  -Itests/stubs
)

echo "=== [1/2] Compiling production dependencies for Challenger harness ==="
"${CXX}" "${CXXFLAGS[@]}" -c src/brave/components/arc/lifecycle/re_arc_low_spec_governor.cc -o "${BUILD_DIR}/re_arc_low_spec_governor.o"
"${CXX}" "${CXXFLAGS[@]}" -c src/brave/components/arc/lifecycle/arc_space_lifecycle_policy.cc -o "${BUILD_DIR}/arc_space_lifecycle_policy.o"
"${CXX}" "${CXXFLAGS[@]}" -c src/brave/components/arc/model/arc_tab_item.cc -o "${BUILD_DIR}/arc_tab_item.o"
"${CXX}" "${CXXFLAGS[@]}" -c src/brave/components/arc/model/arc_tab_user_data.cc -o "${BUILD_DIR}/arc_tab_user_data.o"

echo "=== [2/2] Compiling & linking challenger_m3_stress_harness ==="
"${CXX}" "${CXXFLAGS[@]}" \
  tests/challenger_m3_stress_harness.cc \
  "${BUILD_DIR}/re_arc_low_spec_governor.o" \
  "${BUILD_DIR}/arc_space_lifecycle_policy.o" \
  "${BUILD_DIR}/arc_tab_item.o" \
  "${BUILD_DIR}/arc_tab_user_data.o" \
  "${STATIC_LIB}" \
  -Wl,-undefined,dynamic_lookup \
  -framework CoreFoundation \
  -framework Security \
  -lpthread -ldl \
  -o "${BUILD_DIR}/challenger_m3_stress_harness"

echo "=== [3/3] Executing challenger_m3_stress_harness ==="
"${BUILD_DIR}/challenger_m3_stress_harness"
