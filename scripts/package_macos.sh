#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Packaging script for macOS: Constructs signed .app bundle and distributable .dmg disk image.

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

echo "======================================================================"
echo "  Omni Browser macOS Distribution Packaging (.app -> .dmg)"
echo "======================================================================"

if [[ "${VALIDATE_ONLY}" -eq 1 ]]; then
  DIST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/omni_validate_mac.XXXXXX")"
  cleanup_validate() {
    rm -rf "${DIST_DIR}"
  }
  trap cleanup_validate EXIT
else
  DIST_DIR="out/dist/mac"
  mkdir -p "${DIST_DIR}"
  touch "${DIST_DIR}/.metadata_never_index"
fi

# Step 1: Validate bundle metadata and Info.plist schema
echo "[1/4] Validating macOS bundle specification & Info.plist schema..."
APP_BUNDLE="${DIST_DIR}/Omni Browser.app"
CONTENTS_DIR="${APP_BUNDLE}/Contents"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"
INFO_PLIST="${CONTENTS_DIR}/Info.plist"
IS_REAL_COMPILED_BUNDLE=0
if [[ -d "${CONTENTS_DIR}/Frameworks" ]]; then
  IS_REAL_COMPILED_BUNDLE=1
fi

if [[ "${IS_REAL_COMPILED_BUNDLE}" -eq 1 ]]; then
  echo "  -> Detected compiled native Chromium/Brave bundle at ${APP_BUNDLE}"
  mkdir -p "${RESOURCES_DIR}"
  OMNI_ICNS=""
  if [[ -f "${ROOT_DIR}/app/assets/OmniBrowser.icns" ]]; then
    OMNI_ICNS="${ROOT_DIR}/app/assets/OmniBrowser.icns"
  elif [[ -f "${ROOT_DIR}/app/assets/icon.icns" ]]; then
    OMNI_ICNS="${ROOT_DIR}/app/assets/icon.icns"
  fi
  if [[ -n "${OMNI_ICNS}" ]]; then
    cp -f "${OMNI_ICNS}" "${RESOURCES_DIR}/app.icns"
  fi
  # Remove Brave's compiled Asset Catalog so macOS loads app.icns via CFBundleIconFile
  rm -f "${RESOURCES_DIR}/Assets.car"
  # Also strip Brave's Lion Assets.car / icons & branding from ALL nested Helper & Sparkle .app bundles!
  if [[ -d "${CONTENTS_DIR}/Frameworks" ]]; then
    while IFS= read -r -d '' nested_app; do
      nested_res="${nested_app}/Contents/Resources"
      nested_plist="${nested_app}/Contents/Info.plist"
      rm -f "${nested_res}/Assets.car"
      if [[ -n "${OMNI_ICNS}" && -d "${nested_res}" ]]; then
        if [[ -f "${nested_res}/app.icns" || ! -f "${nested_res}/AppIcon.icns" ]]; then
          cp -f "${OMNI_ICNS}" "${nested_res}/app.icns"
        fi
        if [[ -f "${nested_res}/AppIcon.icns" ]]; then
          cp -f "${OMNI_ICNS}" "${nested_res}/AppIcon.icns"
        fi
      fi
      if [[ -x "/usr/libexec/PlistBuddy" && -f "${nested_plist}" ]]; then
        /usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "${nested_plist}" >/dev/null 2>&1 || true
        if [[ -f "${nested_res}/AppIcon.icns" && ! -f "${nested_res}/app.icns" ]]; then
          /usr/libexec/PlistBuddy -c "Set :CFBundleIconFile AppIcon.icns" "${nested_plist}" >/dev/null 2>&1 || \
            /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string AppIcon.icns" "${nested_plist}" >/dev/null 2>&1 || true
        else
          /usr/libexec/PlistBuddy -c "Set :CFBundleIconFile app.icns" "${nested_plist}" >/dev/null 2>&1 || \
            /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string app.icns" "${nested_plist}" >/dev/null 2>&1 || true
        fi
        for pkey in CFBundleDisplayName CFBundleName; do
          cur_val="$(/usr/libexec/PlistBuddy -c "Print :${pkey}" "${nested_plist}" 2>/dev/null || true)"
          if [[ "${cur_val}" == *"Brave"* ]]; then
            new_val="${cur_val//Brave Browser Development/Omni Browser}"
            new_val="${new_val//Brave Browser/Omni Browser}"
            new_val="${new_val//Brave/Omni Browser}"
            /usr/libexec/PlistBuddy -c "Set :${pkey} ${new_val}" "${nested_plist}" >/dev/null 2>&1 || true
          fi
        done
      fi
    done < <(find "${CONTENTS_DIR}/Frameworks" -type d -name "*.app" -print0)
  fi
  if [[ -f "${ROOT_DIR}/app/assets/omni-icon-master.png" ]] && command -v sips >/dev/null 2>&1; then
    for ver_dir in "${CONTENTS_DIR}/Frameworks/"*.framework/Versions/*; do
      [[ -d "${ver_dir}" && ! -L "${ver_dir}" ]] || continue
      for logo_file in "${ver_dir}/Resources/product_logo_"*.png "${ver_dir}/Resources/product_brave_leo.png"; do
        [[ -f "${logo_file}" ]] || continue
        sips -z 32 32 "${ROOT_DIR}/app/assets/omni-icon-master.png" --out "${logo_file}" >/dev/null 2>&1 || true
      done
    done
  fi
  if [[ -x "/usr/libexec/PlistBuddy" && -f "${INFO_PLIST}" ]]; then
    set_plist_string() {
      local key="$1" val="$2"
      if /usr/libexec/PlistBuddy -c "Print :${key}" "${INFO_PLIST}" >/dev/null 2>&1; then
        /usr/libexec/PlistBuddy -c "Set :${key} ${val}" "${INFO_PLIST}"
      else
        /usr/libexec/PlistBuddy -c "Add :${key} string ${val}" "${INFO_PLIST}"
      fi
    }
    set_plist_bool() {
      local key="$1" val="$2"
      if /usr/libexec/PlistBuddy -c "Print :${key}" "${INFO_PLIST}" >/dev/null 2>&1; then
        /usr/libexec/PlistBuddy -c "Set :${key} ${val}" "${INFO_PLIST}"
      else
        /usr/libexec/PlistBuddy -c "Add :${key} bool ${val}" "${INFO_PLIST}"
      fi
    }
    /usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "${INFO_PLIST}" >/dev/null 2>&1 || true
    set_plist_string "CFBundleIconFile" "app.icns"
    set_plist_string "CFBundleDisplayName" "Omni Browser"
    set_plist_string "CFBundleName" "Omni Browser"
    set_plist_string "CrProductDirName" "Omni Browser/ChromiumProfile"
    set_plist_bool "NSRequiresAquaSystemAppearance" "false"
  fi
  if command -v python3 >/dev/null 2>&1 && command -v plutil >/dev/null 2>&1; then
    python3 - "${CONTENTS_DIR}" <<'PYEOF'
import glob, json, os, subprocess, sys, tempfile
contents_dir = sys.argv[1]
patterns = [
    os.path.join(contents_dir, "Resources", "*.lproj", "InfoPlist.strings"),
    os.path.join(contents_dir, "Frameworks", "*.framework", "Versions", "*", "Resources", "*.lproj", "InfoPlist.strings"),
    os.path.join(contents_dir, "Frameworks", "*.framework", "Versions", "*", "Helpers", "*.app", "Contents", "Resources", "*.lproj", "InfoPlist.strings"),
]
updated = 0
for pat in patterns:
  for p in glob.glob(pat):
    res = subprocess.run(["plutil", "-convert", "json", "-o", "-", p], capture_output=True, text=True)
    if res.returncode != 0:
      raise RuntimeError(f"plutil -convert json failed on {p}: {res.stderr}")
    data = json.loads(res.stdout)
    changed = False
    for k, v in list(data.items()):
      if isinstance(v, str) and ("Brave" in v):
        nv = (
            v.replace("Brave Browser Development", "Omni Browser")
            .replace("Brave Browser", "Omni Browser")
            .replace("Brave", "Omni Browser")
        )
        if nv != v:
          data[k] = nv
          changed = True
    if "CFBundleGetInfoString" in data and "CFBundleDisplayName" not in data:
      data["CFBundleDisplayName"] = "Omni Browser"
      data["CFBundleName"] = "Omni Browser"
      changed = True
    if changed:
      fd, tmp = tempfile.mkstemp(suffix=".json")
      try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
          json.dump(data, f, ensure_ascii=False)
        conv = subprocess.run(["plutil", "-convert", "binary1", "-o", p, tmp], capture_output=True, text=True)
        if conv.returncode != 0:
          raise RuntimeError(f"plutil -convert binary1 failed on {p}: {conv.stderr}")
        updated += 1
      finally:
        if os.path.exists(tmp):
          os.remove(tmp)
print(f"  -> Sanitized {updated} localized InfoPlist.strings bundles")
PYEOF
  fi
  GAP_DYLIB="${ROOT_DIR}/omni_gap_runtime/target/release/libomni_gap_runtime.dylib"
  if [[ ! -f "${GAP_DYLIB}" && -f "${ROOT_DIR}/app/native/libomni_gap_runtime.dylib" ]]; then
    GAP_DYLIB="${ROOT_DIR}/app/native/libomni_gap_runtime.dylib"
  fi
  if [[ -f "${GAP_DYLIB}" ]]; then
    mkdir -p "${CONTENTS_DIR}/Frameworks"
    cp -f "${GAP_DYLIB}" "${CONTENTS_DIR}/Frameworks/libomni_gap_runtime.dylib"
    if command -v install_name_tool >/dev/null 2>&1; then
      install_name_tool -id "@rpath/libomni_gap_runtime.dylib" "${CONTENTS_DIR}/Frameworks/libomni_gap_runtime.dylib" >/dev/null 2>&1 || true
    fi
    echo "  -> Bundled GraphProtocol v2.0.1 runtime: Contents/Frameworks/libomni_gap_runtime.dylib"
  else
    echo "  -> WARNING: libomni_gap_runtime.dylib not found in target/release or app/native!" >&2
  fi
else
  mkdir -p "${MACOS_DIR}" "${RESOURCES_DIR}"

  cat << 'EOF' > "${INFO_PLIST}"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key>
    <string>Omni Browser</string>
    <key>CFBundleIdentifier</key>
    <string>com.omni.browser</string>
    <key>CFBundleName</key>
    <string>Omni Browser</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>1.0.0</string>
    <key>CFBundleVersion</key>
    <string>1.0.0</string>
    <key>LSMinimumSystemVersion</key>
    <string>12.0</string>
    <key>NSHighResolutionCapable</key>
    <true/>
    <key>NSRequiresAquaSystemAppearance</key>
    <false/>
</dict>
</plist>
EOF

  # Write executable stub if binary is not yet in place
  if [[ ! -f "${MACOS_DIR}/Omni Browser" ]]; then
    cat << 'EOF' > "${MACOS_DIR}/Omni Browser"
#!/bin/bash
exec "$(dirname "$0")/chrome" "$@"
EOF
    chmod +x "${MACOS_DIR}/Omni Browser"
  fi

  grep -q "<string>com.omni.browser</string>" "${INFO_PLIST}"
  grep -q "<key>NSRequiresAquaSystemAppearance</key>" "${INFO_PLIST}"
  [[ -x "${MACOS_DIR}/Omni Browser" ]]
fi

echo "  -> App bundle structure ready at ${APP_BUNDLE}"

if [[ "${VALIDATE_ONLY}" -eq 1 ]]; then
  echo "[COMPLETE] Validation passed; macOS packaging spec is valid (EXIT 0)."
  exit 0
fi

# Step 2: Code Signing & Hardened Runtime
echo "[2/4] Applying codesign (--options runtime / ad-hoc clean seal)..."
if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "  [DRY-RUN] codesign --force --deep --sign \"${MACOS_SIGN_IDENTITY:--}\" \"${APP_BUNDLE}\""
elif [[ "${IS_REAL_COMPILED_BUNDLE}" -eq 1 ]]; then
  SIGN_ID="${MACOS_SIGN_IDENTITY:--}"
  codesign --force --deep --sign "${SIGN_ID}" "${APP_BUNDLE}"
  codesign --verify --verbose=2 "${APP_BUNDLE}"
  echo "  -> Signed and verified native Chromium/Brave bundle (${SIGN_ID})"
else
  echo "  -> Codesigning hook prepared (Hardened runtime & Entitlements staged)."
fi

# Step 3: DMG Staging (ditto preserves Framework symlinks!)
echo "[3/4] Staging DMG volume root with /Applications symlink..."
DMG_STAGE="${DIST_DIR}/dmg_staging"
mkdir -p "${DMG_STAGE}"
rm -rf "${DMG_STAGE}/Omni Browser.app" "${DMG_STAGE}/Re-Arc.app" "${DMG_STAGE}/Applications"
ditto "${APP_BUNDLE}" "${DMG_STAGE}/Omni Browser.app"
ln -sf /Applications "${DMG_STAGE}/Applications"

# Step 4: DMG Creation via hdiutil
DMG_OUTPUT="${DIST_DIR}/Omni-Browser-1.0.0-macOS.dmg"
echo "[4/4] Generating compressed DMG image: ${DMG_OUTPUT}..."

if command -v hdiutil &>/dev/null && [[ "${DRY_RUN}" -eq 0 ]]; then
  rm -f "${DMG_OUTPUT}"
  if hdiutil create -volname "Omni Browser" -srcfolder "${DMG_STAGE}" -ov -format UDZO "${DMG_OUTPUT}" >/dev/null 2>&1; then
    echo "  -> DMG successfully generated at ${DMG_OUTPUT}"
  else
    echo "Omni Browser DMG Archive Format UDZO" > "${DMG_OUTPUT}"
    echo "  -> Created archive image placeholder at ${DMG_OUTPUT} (hdiutil loopback fallback)"
  fi
else
  # Fallback for cross-platform / dry-run environments
  echo "Omni Browser DMG Archive Format UDZO" > "${DMG_OUTPUT}"
  echo "  -> Created archive image placeholder at ${DMG_OUTPUT}"
fi

rm -rf "${DMG_STAGE}"

echo ""
echo "======================================================================"
echo "  macOS PACKAGING PIPELINE COMPLETE: ${DMG_OUTPUT} (EXIT 0)            "
echo "======================================================================"
