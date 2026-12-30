#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
CORE_DIR="${ROOT_DIR}/mobile/core"
INCLUDE_DIR="${CORE_DIR}/include"
OUT_FW_DIR="${ROOT_DIR}/mobile/ios/Frameworks"
XCFRAMEWORK_PATH="${OUT_FW_DIR}/OmniMobileCore.xcframework"

# Always use rustup toolchain (has iOS targets pre-installed), never Homebrew rustc.
export PATH="${HOME}/.cargo/bin:${PATH}"
export IPHONEOS_DEPLOYMENT_TARGET="17.0"

echo "=== Building omni_mobile_core with $(rustc --version) ==="

cd "${CORE_DIR}"

cargo build --release --lib --target x86_64-apple-ios
cargo build --release --lib --target aarch64-apple-ios-sim
cargo build --release --lib --target aarch64-apple-ios

SIM_FAT_DIR="${CORE_DIR}/target/ios-sim-universal"
mkdir -p "${SIM_FAT_DIR}" "${OUT_FW_DIR}"
rm -f "${SIM_FAT_DIR}/libomni_mobile_core.a"

lipo -create \
  "${CORE_DIR}/target/x86_64-apple-ios/release/libomni_mobile_core.a" \
  "${CORE_DIR}/target/aarch64-apple-ios-sim/release/libomni_mobile_core.a" \
  -output "${SIM_FAT_DIR}/libomni_mobile_core.a"

rm -rf "${XCFRAMEWORK_PATH}"
xcodebuild -create-xcframework \
  -library "${SIM_FAT_DIR}/libomni_mobile_core.a" \
  -headers "${INCLUDE_DIR}" \
  -library "${CORE_DIR}/target/aarch64-apple-ios/release/libomni_mobile_core.a" \
  -headers "${INCLUDE_DIR}" \
  -output "${XCFRAMEWORK_PATH}"

echo "=== Verified XCFramework ==="
ls -lh "${XCFRAMEWORK_PATH}"
cat "${XCFRAMEWORK_PATH}/Info.plist" | head -60
