#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Unified packaging entrypoint for all target platforms: macOS, Windows, Linux.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

VALIDATE_ONLY=0
DRY_RUN=0

for arg in "$@"; do
  case "${arg}" in
    --validate-only)
      VALIDATE_ONLY=1
      ;;
    --dry-run)
      DRY_RUN=1
      ;;
    -h|--help)
      echo "Usage: $0 [--validate-only] [--dry-run]"
      exit 0
      ;;
  esac
done

FLAGS=()
if [[ "${VALIDATE_ONLY}" -eq 1 ]]; then
  FLAGS+=(--validate-only)
fi
if [[ "${DRY_RUN}" -eq 1 ]]; then
  FLAGS+=(--dry-run)
fi

echo "======================================================================"
echo "  Executing Unified Cross-Platform Packaging Pipeline"
echo "======================================================================"

if [[ ${#FLAGS[@]} -gt 0 ]]; then
  echo ""
  echo ">>> [1/3] Packaging macOS (.dmg)..."
  ./scripts/package_macos.sh "${FLAGS[@]}"

  echo ""
  echo ">>> [2/3] Packaging Windows (.exe / .msi)..."
  ./scripts/package_windows.sh "${FLAGS[@]}"

  echo ""
  echo ">>> [3/3] Packaging Linux (.deb / .AppImage)..."
  ./scripts/package_linux.sh "${FLAGS[@]}"
else
  echo ""
  echo ">>> [1/3] Packaging macOS (.dmg)..."
  ./scripts/package_macos.sh

  echo ""
  echo ">>> [2/3] Packaging Windows (.exe / .msi)..."
  ./scripts/package_windows.sh

  echo ""
  echo ">>> [3/3] Packaging Linux (.deb / .AppImage)..."
  ./scripts/package_linux.sh
fi

echo ""
echo "======================================================================"
echo "  ALL PLATFORM DISTRIBUTION PACKAGES GENERATED / VALIDATED (EXIT 0)   "
echo "======================================================================"
