#!/usr/bin/env bash
# Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <X.Y.Z>" >&2
  exit 1
fi

NEW_VER="$1"
if [[ ! "${NEW_VER}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "ERROR: Version must match semver X.Y.Z (got: ${NEW_VER})" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
NEW_TAG="v${NEW_VER}"

echo "=== Bumping Omni Browser version to ${NEW_TAG} ==="

# 1. app/package.json
node -e '
const fs = require("fs");
const p = process.argv[1];
const ver = process.argv[2];
const data = JSON.parse(fs.readFileSync(p, "utf8"));
data.version = ver;
fs.writeFileSync(p, JSON.stringify(data, null, 2) + "\n");
' "${ROOT_DIR}/app/package.json" "${NEW_VER}"

# 2. mobile/core/Cargo.toml (only [package] version line)
python3 - "${ROOT_DIR}/mobile/core/Cargo.toml" "${NEW_VER}" <<'PY'
import re, sys
path, ver = sys.argv[1], sys.argv[2]
with open(path, "r", encoding="utf-8") as f:
    text = f.read()
new_text, count = re.subn(
    r'(^\[package\][^\[]*?^version\s*=\s*")[^"]+(")',
    rf'\g<1>{ver}\g<2>',
    text,
    count=1,
    flags=re.MULTILINE | re.DOTALL,
)
if count != 1:
    sys.exit("ERROR: Could not locate [package] version in mobile/core/Cargo.toml")
with open(path, "w", encoding="utf-8") as f:
    f.write(new_text)
PY

# 3. mobile/ios/OmniBrowserMobile/Info.plist (CFBundleShortVersionString)
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString ${NEW_VER}" \
  "${ROOT_DIR}/mobile/ios/OmniBrowserMobile/Info.plist" 2>/dev/null || \
python3 - "${ROOT_DIR}/mobile/ios/OmniBrowserMobile/Info.plist" "${NEW_VER}" <<'PY'
import plistlib, sys
path, ver = sys.argv[1], sys.argv[2]
with open(path, "rb") as f:
    data = plistlib.load(f)
data["CFBundleShortVersionString"] = ver
with open(path, "wb") as f:
    plistlib.dump(data, f, sort_keys=False)
PY

# 4. mobile/android/app/build.gradle.kts (versionName + idempotent versionCode bump)
python3 - "${ROOT_DIR}/mobile/android/app/build.gradle.kts" "${NEW_VER}" <<'PY'
import re, sys
path, ver = sys.argv[1], sys.argv[2]
with open(path, "r", encoding="utf-8") as f:
    text = f.read()
m_name = re.search(r'(versionName\s*=\s*")([^"]+)(")', text)
if not m_name:
    sys.exit("ERROR: Could not locate versionName in mobile/android/app/build.gradle.kts")
old_ver = m_name.group(2)
text = text[:m_name.start()] + f'{m_name.group(1)}{ver}{m_name.group(3)}' + text[m_name.end():]
if old_ver != ver:
    m_code = re.search(r'(versionCode\s*=\s*)(\d+)', text)
    if not m_code:
        sys.exit("ERROR: Could not locate versionCode in mobile/android/app/build.gradle.kts")
    new_code = int(m_code.group(2)) + 1
    text = text[:m_code.start()] + f'{m_code.group(1)}{new_code}' + text[m_code.end():]
with open(path, "w", encoding="utf-8") as f:
    f.write(text)
PY

# 5. site/release-manifest.json
node -e '
const fs = require("fs");
const p = process.argv[1];
const ver = process.argv[2];
const tag = "v" + ver;
const data = JSON.parse(fs.readFileSync(p, "utf8"));
data.version = ver;
data.tag = tag;
data.name = "Omni Browser " + tag;
data.url = "https://github.com/vnknowledge2014/omni-browser/releases/tag/" + tag;
fs.writeFileSync(p, JSON.stringify(data, null, 2) + "\n");
' "${ROOT_DIR}/site/release-manifest.json" "${NEW_VER}"

echo "Updated:"
echo "  - app/package.json"
echo "  - mobile/core/Cargo.toml"
echo "  - mobile/ios/OmniBrowserMobile/Info.plist"
echo "  - mobile/android/app/build.gradle.kts"
echo "  - site/release-manifest.json"
echo ""
echo "Next steps:"
echo "  git add app/package.json mobile/core/Cargo.toml mobile/ios/OmniBrowserMobile/Info.plist mobile/android/app/build.gradle.kts site/release-manifest.json"
echo "  git commit -m \"chore(release): bump version to ${NEW_TAG}\""
echo "  git tag -a ${NEW_TAG} -m \"Omni Browser ${NEW_TAG}\""
echo "  git push origin main && git push origin ${NEW_TAG}"
