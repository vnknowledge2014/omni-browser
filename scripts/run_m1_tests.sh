#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Compiles and executes all Milestone 1 production C++ unit, standalone, and
# adversarial verification suites with AddressSanitizer + UndefinedBehaviorSanitizer
# directly against src/brave/components/arc/**.cc and system libsqlite3.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

OUT_DIR="${BUILD_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/re_arc_m1_build.XXXXXX")}"
CLEANUP_OUT=0
if [[ -z "${BUILD_DIR:-}" ]]; then
  CLEANUP_OUT=1
fi
mkdir -p "${OUT_DIR}"

cleanup() {
  if [[ "${CLEANUP_OUT}" -eq 1 && -d "${OUT_DIR}" ]]; then
    rm -rf "${OUT_DIR}"
  fi
}
trap cleanup EXIT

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
  -Itests/stubs
)
LDFLAGS=(-lsqlite3)

ARC_PROD_SOURCES=(
  src/brave/components/arc/storage/arc_database_constants.cc
  src/brave/components/arc/storage/arc_database.cc
  src/brave/components/arc/storage/arc_storage_service.cc
  src/brave/components/arc/model/arc_tab_item.cc
  src/brave/components/arc/model/arc_tab_user_data.cc
  src/brave/components/arc/model/arc_split_view_model.cc
  src/brave/components/arc/model/arc_space_model.cc
  src/brave/components/arc/model/arc_sidebar_model.cc
  src/brave/components/arc/model/space_tab_model_coordinator.cc
)

echo "[1/4] Compiling shared production object files (ASan + UBSan + -Werror)..."
PROD_OBJS=()
for src in "${ARC_PROD_SOURCES[@]}"; do
  obj="${OUT_DIR}/$(basename "${src%.cc}").o"
  if [[ ! -f "${obj}" || "${src}" -nt "${obj}" ]]; then
    "${CXX}" "${CXXFLAGS[@]}" -c "${src}" -o "${obj}"
  fi
  PROD_OBJS+=("${obj}")
done

echo "[2/4] Building & running arc_unit_tests (GTest suite)..."
"${CXX}" "${CXXFLAGS[@]}" \
  src/brave/components/arc/storage/arc_database_unittest.cc \
  src/brave/components/arc/model/arc_model_unittest.cc \
  tests/gtest_main.cc \
  "${PROD_OBJS[@]}" \
  "${LDFLAGS[@]}" \
  -o "${OUT_DIR}/arc_unit_tests"
"${OUT_DIR}/arc_unit_tests"

echo "[3/4] Building & running standalone_m1_test_runner (Suites 1-4)..."
"${CXX}" "${CXXFLAGS[@]}" \
  tests/standalone_m1_test_runner.cc \
  "${PROD_OBJS[@]}" \
  "${LDFLAGS[@]}" \
  -o "${OUT_DIR}/standalone_m1_test_runner"
"${OUT_DIR}/standalone_m1_test_runner"

echo "[4/4] Building & running adversarial_m1_challenger_harness (Stress & Edge Cases)..."
"${CXX}" "${CXXFLAGS[@]}" \
  tests/adversarial_m1_challenger_harness.cc \
  "${PROD_OBJS[@]}" \
  "${LDFLAGS[@]}" \
  -o "${OUT_DIR}/adversarial_m1_challenger_harness"
"${OUT_DIR}/adversarial_m1_challenger_harness"

echo "ALL MILESTONE 1 C++ PRODUCTION & ADVERSARIAL SUITES PASSED (ASAN/UBSAN CLEAN)."
