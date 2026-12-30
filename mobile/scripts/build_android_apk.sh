#!/usr/bin/env bash
# Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
CORE_DIR="${ROOT_DIR}/mobile/core"
ANDROID_DIR="${ROOT_DIR}/mobile/android"
JNILIBS_DIR="${ANDROID_DIR}/app/src/main/jniLibs"

TAG="${1:-v1.1.0}"
OUT_DIR="${2:-${ROOT_DIR}/out/dist/release}"
mkdir -p "${OUT_DIR}"
OUT_DIR="$(cd "${OUT_DIR}" && pwd)"

if ! command -v cargo-ndk >/dev/null 2>&1; then
  echo "ERROR: cargo-ndk is required (install via cargo install cargo-ndk or release tarball)." >&2
  exit 1
fi

echo "=== Building omni_mobile_core Android JNI libraries (.so) ==="
rm -rf "${JNILIBS_DIR}"
mkdir -p "${JNILIBS_DIR}"

cargo ndk \
  -t arm64-v8a \
  -t armeabi-v7a \
  -t x86_64 \
  -o "${JNILIBS_DIR}" \
  build \
  --manifest-path "${CORE_DIR}/Cargo.toml" \
  --release \
  --lib \
  --features android-jni

echo "=== Built JNI libraries ==="
find "${JNILIBS_DIR}" -name '*.so' -exec ls -lh {} \;

echo "=== Building Android Release APK ==="
cd "${ANDROID_DIR}"
if [[ -x "./gradlew" ]]; then
  ./gradlew assembleRelease --no-daemon
elif command -v gradle >/dev/null 2>&1; then
  gradle assembleRelease --no-daemon
else
  echo "ERROR: Neither ./gradlew nor gradle found on PATH." >&2
  exit 1
fi

SRC_APK="${ANDROID_DIR}/app/build/outputs/apk/release/app-release.apk"
if [[ ! -f "${SRC_APK}" ]]; then
  echo "ERROR: Expected APK at ${SRC_APK}" >&2
  exit 1
fi

DST_APK="${OUT_DIR}/OmniBrowserMobile-${TAG}-android.apk"
cp -f "${SRC_APK}" "${DST_APK}"

echo "=== Verifying native .so libraries inside APK ==="
unzip -l "${DST_APK}" | grep 'libomni_mobile_core.so'
ls -lh "${DST_APK}"
