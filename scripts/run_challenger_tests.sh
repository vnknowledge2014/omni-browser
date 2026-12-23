#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

BUILD_DIR="${BUILD_DIR:-/tmp/re_arc_m2_cache}"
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
  src/brave/components/arc/storage/arc_database_constants.cc
  src/brave/components/arc/storage/arc_database.cc
  src/brave/components/arc/storage/arc_storage_service.cc
  src/brave/components/arc/model/arc_tab_item.cc
  src/brave/components/arc/model/arc_tab_user_data.cc
  src/brave/components/arc/model/arc_split_view_model.cc
  src/brave/components/arc/model/arc_space_model.cc
  src/brave/components/arc/model/arc_sidebar_model.cc
  src/brave/components/arc/model/space_tab_model_coordinator.cc
  src/brave/components/arc/theme/arc_space_theme.cc
  src/brave/components/arc/theme/arc_space_theme_engine.cc
  src/brave/components/arc/theme/arc_sidebar_transition_animator.cc
  src/brave/components/arc/importer/arc_json_value.cc
  src/brave/components/arc/importer/arc_legacy_importer.cc
  src/brave/browser/ui/arc/arc_sidebar_view.cc
  src/brave/browser/ui/arc/brave_shields_arc_binding.cc
  src/brave/browser/ui/arc/arc_multi_pane_container_view.cc
  src/brave/browser/ui/arc/arc_little_arc_window_view.cc
  src/brave/browser/ui/arc/arc_command_bar_view.cc
  src/brave/browser/ui/arc/arc_composite_browser_view.cc
  src/brave/browser/ui/arc/arc_air_traffic_control_router.cc
  src/brave/browser/ui/arc/arc_peek_modal_view.cc
  src/brave/browser/ui/arc/arc_library_drawer_view.cc
)

echo "Compiling production objects into ${BUILD_DIR}..."
PROD_OBJS=()
for src in "${ARC_PROD_SOURCES[@]}"; do
  obj="${BUILD_DIR}/$(basename "${src%.cc}").o"
  if [[ ! -f "${obj}" || "${src}" -nt "${obj}" ]]; then
    "${CXX}" "${CXXFLAGS[@]}" -c "${src}" -o "${obj}" &
  fi
  PROD_OBJS+=("${obj}")
done
wait

echo "Linking challenger_m2_verification..."
"${CXX}" "${CXXFLAGS[@]}" \
  tests/challenger_m2_verification.cc \
  "${PROD_OBJS[@]}" \
  "${LDFLAGS[@]}" \
  -o "${BUILD_DIR}/challenger_m2_verification"

echo "Executing challenger_m2_verification..."
"${BUILD_DIR}/challenger_m2_verification"
