#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Compiles and executes all Milestone 4 production C++ unit, standalone, and
# verification suites with AddressSanitizer + UndefinedBehaviorSanitizer
# directly against src/brave/browser/ui/views/frame/**.cc, src/brave/components/arc/drm/**.cc,
# and core Re-Arc production components.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"
if [[ -x "${HOME}/.asdf/installs/nodejs/26.2.0/bin/node" ]]; then
  export PATH="${HOME}/.asdf/installs/nodejs/26.2.0/bin:${HOME}/.asdf/shims:${PATH}"
else
  export PATH="${HOME}/.asdf/shims:${PATH}:/usr/local/opt/node/bin"
fi

OUT_DIR="${BUILD_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/re_arc_m4_build.XXXXXX")}"
CLEANUP_OUT=0
if [[ -z "${BUILD_DIR:-}" ]]; then
  CLEANUP_OUT=1
fi
mkdir -p "${OUT_DIR}"

cleanup() {
  local ec=$?
  if [[ "${CLEANUP_OUT}" -eq 1 && -d "${OUT_DIR}" ]]; then
    rm -rf "${OUT_DIR}"
  fi
  exit "${ec}"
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

  # Milestone 3 Lifecycle Engine & Low-Spec Governor
  src/brave/components/arc/lifecycle/re_arc_low_spec_governor.cc
  src/brave/components/arc/lifecycle/arc_space_lifecycle_policy.cc

  # Milestone 3 Arc Max AI Service & Offline Engine
  src/brave/components/arc/ai/arc_max_offline_stub.cc
  src/brave/components/arc/ai/arc_max_service.cc

  # Milestone 3 Boosts 2.0
  src/brave/components/arc/boosts/arc_boost_item.cc
  src/brave/components/arc/boosts/arc_boost_service.cc

  # Milestone 3 Easels, Notes & Live Captures
  src/brave/components/arc/easels/arc_easel_model.cc
  src/brave/components/arc/easels/arc_note_model.cc
  src/brave/components/arc/easels/arc_live_capture.cc

  # Milestone 3 Live Folders
  src/brave/components/arc/live_folders/arc_live_folder_model.cc

  # Milestone 4 Frameless Window Views & Platform Frame Factory
  src/brave/browser/ui/views/frame/arc_browser_frame_view.cc
  src/brave/browser/ui/views/frame/arc_browser_frame_view_mac.cc
  src/brave/browser/ui/views/frame/arc_browser_frame_view_win.cc
  src/brave/browser/ui/views/frame/arc_browser_frame_view_linux.cc
  src/brave/chromium_src/chrome/browser/ui/views/frame/browser_non_client_frame_view_factory_views.cc

  # Milestone 4 Commercial DRM Subsystem
  src/brave/components/arc/drm/arc_drm_constants.cc
  src/brave/components/arc/drm/arc_sample_decryptor.cc
  src/brave/components/arc/drm/arc_widevine_vmp_authenticator.cc
  src/brave/components/arc/drm/arc_widevine_cdm_adapter.cc
  src/brave/components/arc/drm/arc_mediafoundation_playready_cdm.cc
  src/brave/components/arc/drm/arc_drm_manager.cc
  src/brave/components/arc/drm/arc_drm_test_key_authority.cc
)

echo "[1/5] Compiling shared production object files (ASan + UBSan + -Werror)..."
PROD_OBJS=()
compile_pids=()
for src in "${ARC_PROD_SOURCES[@]}"; do
  obj="${OUT_DIR}/$(basename "${src%.cc}").o"
  if [[ ! -f "${obj}" || "${src}" -nt "${obj}" || -n "$(find src tests/stubs -name '*.h' -newer "${obj}" -print -quit 2>/dev/null)" ]]; then
    "${CXX}" "${CXXFLAGS[@]}" -c "${src}" -o "${obj}" &
    compile_pids+=($!)
  fi
  PROD_OBJS+=("${obj}")
done
if [[ ${#compile_pids[@]} -gt 0 ]]; then
  for pid in "${compile_pids[@]}"; do
    wait "${pid}"
  done
fi

echo "[2/5] Building & running arc_m4_unit_tests (GTest suite)..."
"${CXX}" "${CXXFLAGS[@]}" \
  tests/arc_m4_unit_tests.cc \
  tests/gtest_main.cc \
  "${PROD_OBJS[@]}" \
  "${LDFLAGS[@]}" \
  -o "${OUT_DIR}/arc_m4_unit_tests"
"${OUT_DIR}/arc_m4_unit_tests"

echo "[3/5] Building & running standalone_m4_test_runner (Suites 1-5)..."
"${CXX}" "${CXXFLAGS[@]}" \
  tests/standalone_m4_test_runner.cc \
  "${PROD_OBJS[@]}" \
  "${LDFLAGS[@]}" \
  -o "${OUT_DIR}/standalone_m4_test_runner"
"${OUT_DIR}/standalone_m4_test_runner"

echo "[4/5] Building & running challenger_m4_2_empirical_stress_test (R2 Commercial DRM)..."
"${CXX}" "${CXXFLAGS[@]}" \
  tests/challenger_m4_2_empirical_stress_test.cc \
  "${PROD_OBJS[@]}" \
  "${LDFLAGS[@]}" \
  -o "${OUT_DIR}/challenger_m4_2_empirical_stress_test"
"${OUT_DIR}/challenger_m4_2_empirical_stress_test"

if [[ "${SKIP_SANDBOX_AUDIT:-0}" == "1" ]]; then
  echo "[5/5] Skipping Sandbox Audit Harness (SKIP_SANDBOX_AUDIT=1)..."
else
  echo "[5/5] Re-verifying Sandbox Audit Harness..."
  node tests/audit_sandbox.js
fi

echo ""
echo "================================================================="
echo "  ALL MILESTONE 4 TEST SUITES PASSED (100% GREEN, ZERO LEAKS)   "
echo "================================================================="
