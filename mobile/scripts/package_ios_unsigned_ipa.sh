#!/usr/bin/env bash
# Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
TAG="${1:-v1.0.0}"
OUT_DIR="${2:-${ROOT_DIR}/out/dist/release}"
# Resolve OUT_DIR to an absolute path so subshell cds write to the right place.
mkdir -p "${OUT_DIR}"
OUT_DIR="$(cd "${OUT_DIR}" && pwd)"

XCFRAMEWORK_DIR="${ROOT_DIR}/mobile/ios/Frameworks/OmniMobileCore.xcframework"
if [[ ! -f "${XCFRAMEWORK_DIR}/Info.plist" ]]; then
  echo "ERROR: Missing ${XCFRAMEWORK_DIR}/Info.plist. Run mobile/scripts/build_ios_core.sh first." >&2
  exit 1
fi

DERIVED_DIR="${ROOT_DIR}/out/dist/ios-derived"
rm -rf "${DERIVED_DIR}"

echo "=== Building OmniBrowserMobile (Release, iphoneos arm64, unsigned) ==="
xcodebuild \
  -project "${ROOT_DIR}/mobile/ios/OmniBrowserMobile.xcodeproj" \
  -scheme OmniBrowserMobile \
  -configuration Release \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -derivedDataPath "${DERIVED_DIR}" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  AD_HOC_CODE_SIGNING_ALLOWED=YES \
  build

APP_PATH="${DERIVED_DIR}/Build/Products/Release-iphoneos/OmniBrowserMobile.app"
BIN_PATH="${APP_PATH}/OmniBrowserMobile"
if [[ ! -f "${BIN_PATH}" ]]; then
  echo "ERROR: Expected built binary at ${BIN_PATH}" >&2
  exit 1
fi

echo "=== Verifying arm64 binary architecture ==="
ARCH_INFO="$(lipo -info "${BIN_PATH}")"
echo "${ARCH_INFO}"
if [[ "${ARCH_INFO}" != *"arm64"* ]]; then
  echo "ERROR: Built binary does not contain arm64 slice." >&2
  exit 1
fi

IPA_PATH="${OUT_DIR}/OmniBrowserMobile-${TAG}-ios-unsigned.ipa"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "${STAGE_DIR}"' EXIT
mkdir -p "${STAGE_DIR}/Payload"
ditto "${APP_PATH}" "${STAGE_DIR}/Payload/OmniBrowserMobile.app"
rm -f "${IPA_PATH}"
(
  cd "${STAGE_DIR}"
  zip -qry "${IPA_PATH}" Payload
)

FW_ZIP_PATH="${OUT_DIR}/OmniMobileCore-${TAG}.xcframework.zip"
rm -f "${FW_ZIP_PATH}"
(
  cd "${ROOT_DIR}/mobile/ios/Frameworks"
  zip -qry "${FW_ZIP_PATH}" OmniMobileCore.xcframework
)

echo "=== Packaged iOS release artifacts ==="
ls -lh "${IPA_PATH}" "${FW_ZIP_PATH}"
