#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Compiles and executes all Milestone 2 production C++ unit, standalone, and
# adversarial verification suites with AddressSanitizer + UndefinedBehaviorSanitizer
# directly against src/brave/browser/ui/arc/**.cc, src/brave/components/arc/**.cc,
# and system libsqlite3.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

OUT_DIR="${BUILD_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/re_arc_m2_build.XXXXXX")}"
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
LDFLAGS=(
  -lsqlite3
  "${STATIC_LIB}"
  -Wl,-undefined,dynamic_lookup
  -framework CoreFoundation
  -framework Security
  -lpthread
  -ldl
)

ARC_PROD_SOURCES=(
  # Milestone 1 Production Sources
  src/brave/components/arc/storage/arc_database_constants.cc
  src/brave/components/arc/storage/arc_database.cc
  src/brave/components/arc/storage/arc_storage_service.cc
  src/brave/components/arc/model/arc_tab_item.cc
  src/brave/components/arc/model/arc_tab_user_data.cc
  src/brave/components/arc/model/arc_split_view_model.cc
  src/brave/components/arc/model/arc_space_model.cc
  src/brave/components/arc/model/arc_sidebar_model.cc
  src/brave/components/arc/model/space_tab_model_coordinator.cc

  # Milestone 2 Theme Engine & Importer
  src/brave/components/arc/theme/arc_space_theme.cc
  src/brave/components/arc/theme/arc_space_theme_engine.cc
  src/brave/components/arc/theme/arc_sidebar_transition_animator.cc
  src/brave/components/arc/importer/arc_json_value.cc
  src/brave/components/arc/importer/arc_legacy_importer.cc

  # Milestone 2 Core Native Views UI, Session Sync & BrowserView Override
  src/brave/browser/ui/arc/arc_sidebar_view.cc
  src/brave/browser/ui/arc/brave_shields_arc_binding.cc
  src/brave/browser/ui/arc/arc_multi_pane_container_view.cc
  src/brave/browser/ui/arc/arc_little_arc_window_view.cc
  src/brave/browser/ui/arc/arc_command_bar_view.cc
  src/brave/browser/ui/arc/arc_composite_browser_view.cc
  src/brave/browser/ui/arc/arc_air_traffic_control_router.cc
  src/brave/browser/ui/arc/arc_peek_modal_view.cc
  src/brave/browser/ui/arc/arc_library_drawer_view.cc
  src/brave/browser/ui/arc/arc_session_sync_observer.cc
  src/brave/chromium_src/chrome/browser/ui/views/frame/browser_view.cc
)

echo "[1/5] Compiling shared production object files (ASan + UBSan + -Werror)..."
PROD_OBJS=()
for src in "${ARC_PROD_SOURCES[@]}"; do
  obj="${OUT_DIR}/$(basename "${src%.cc}").o"
  if [[ ! -f "${obj}" || "${src}" -nt "${obj}" ]]; then
    "${CXX}" "${CXXFLAGS[@]}" -c "${src}" -o "${obj}"
  fi
  PROD_OBJS+=("${obj}")
done

echo "[2/5] Building & running arc_m2_unit_tests (GTest suite)..."
"${CXX}" "${CXXFLAGS[@]}" \
  tests/arc_m2_unit_tests.cc \
  tests/gtest_main.cc \
  "${PROD_OBJS[@]}" \
  "${LDFLAGS[@]}" \
  -o "${OUT_DIR}/arc_m2_unit_tests"
"${OUT_DIR}/arc_m2_unit_tests"

echo "[3/5] Building & running standalone_m2_test_runner (Suites 1-5)..."
"${CXX}" "${CXXFLAGS[@]}" \
  tests/standalone_m2_test_runner.cc \
  "${PROD_OBJS[@]}" \
  "${LDFLAGS[@]}" \
  -o "${OUT_DIR}/standalone_m2_test_runner"
"${OUT_DIR}/standalone_m2_test_runner"

echo "[4/5] Building & running adversarial_m2_challenger_harness (Stress & Edge Cases)..."
"${CXX}" "${CXXFLAGS[@]}" \
  tests/adversarial_m2_challenger_harness.cc \
  "${PROD_OBJS[@]}" \
  "${LDFLAGS[@]}" \
  -o "${OUT_DIR}/adversarial_m2_challenger_harness"
"${OUT_DIR}/adversarial_m2_challenger_harness"

echo "[5/5] Building & running adversarial_m2_empirical_challenger (Boundary & Invariants)..."
"${CXX}" "${CXXFLAGS[@]}" \
  tests/adversarial_m2_empirical_challenger.cc \
  "${PROD_OBJS[@]}" \
  "${LDFLAGS[@]}" \
  -o "${OUT_DIR}/adversarial_m2_empirical_challenger"
"${OUT_DIR}/adversarial_m2_empirical_challenger"

echo "ALL MILESTONE 2 C++ PRODUCTION & ADVERSARIAL SUITES PASSED (ASAN/UBSAN CLEAN)."
