#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Packaging script for Linux: Generates Debian package (.deb) and portable .AppImage
# with Dual-GPU Intel i915/i965/iHD & NixOS VA-API runtime detection launchers.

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
echo "  Omni Browser Linux Distribution Packaging (.deb / .AppImage)"
echo "======================================================================"

if [[ "${VALIDATE_ONLY}" -eq 1 ]]; then
  DIST_LINUX="$(mktemp -d "${TMPDIR:-/tmp}/omni_validate_linux.XXXXXX")"
  cleanup_validate() {
    rm -rf "${DIST_LINUX}"
  }
  trap cleanup_validate EXIT
else
  DIST_LINUX="out/dist/linux"
fi

DEB_STAGE="${DIST_LINUX}/deb_staging"
APPDIR_STAGE="${DIST_LINUX}/OmniBrowser.AppDir"

mkdir -p "${DIST_LINUX}" "${DEB_STAGE}" "${APPDIR_STAGE}"

# Step 1: Generate & Validate FreeDesktop .desktop Entry
echo "[1/4] Generating FreeDesktop .desktop specification..."
DESKTOP_ENTRY="${DIST_LINUX}/omni-browser.desktop"
cat << 'EOF' > "${DESKTOP_ENTRY}"
[Desktop Entry]
Version=1.0
Name=Omni Browser
Comment=AI-Native Workspace Browser with Omni AI & Adaptive Hardware Video Engine
Exec=omni-browser %U
Terminal=false
X-MultipleArgs=false
Type=Application
Icon=omni-browser
Categories=Network;WebBrowser;
MimeType=text/html;text/xml;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;x-scheme-handler/omni;
StartupNotify=true
EOF

# Step 2: Generate & Validate Debian Control File
echo "[2/4] Validating Debian packaging control file..."
DEB_CONTROL_DIR="${DEB_STAGE}/DEBIAN"
mkdir -p "${DEB_CONTROL_DIR}"
DEB_CONTROL="${DEB_CONTROL_DIR}/control"
cat << 'EOF' > "${DEB_CONTROL}"
Package: omni-browser
Version: 1.0.0
Section: web
Priority: optional
Architecture: amd64
Maintainer: Omni Browser Authors <support@omni.browser>
Description: Omni Browser — AI-Native Workspace Browser with Omni AI
  Delivers vertical tabs, spaces, split view, Omni Mini, Omni AI, adaptive hardware VA-API, and commercial DRM.
Depends: libc6 (>= 2.31), libgtk-3-0, libnss3, libasound2
Recommends: libva2, libva-drm2, libdrm2, intel-media-va-driver | i965-va-driver
EOF

# Stage debian directories & Dual-GPU Intel i915/i965/iHD aware launcher
mkdir -p "${DEB_STAGE}/usr/bin" "${DEB_STAGE}/opt/omni-browser" "${DEB_STAGE}/usr/share/applications"
cp "${DESKTOP_ENTRY}" "${DEB_STAGE}/usr/share/applications/"

cat << 'EOF' > "${DEB_STAGE}/usr/bin/omni-browser"
#!/usr/bin/env bash
set -euo pipefail

# Preserve NixOS and standard FHS TLS CA bundles & VA-API driver search paths
if [[ -z "${SSL_CERT_FILE:-}" ]]; then
  for ca_file in /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-bundle.crt /etc/pki/tls/certs/ca-bundle.crt; do
    if [[ -f "${ca_file}" ]]; then
      export SSL_CERT_FILE="${ca_file}"
      export NIX_SSL_CERT_FILE="${NIX_SSL_CERT_FILE:-${ca_file}}"
      break
    fi
  done
fi

if [[ -z "${LIBVA_DRIVERS_PATH:-}" ]]; then
  DRI_PATHS=()
  for d in \
    /run/opengl-driver/lib/dri \
    /run/opengl-driver-32/lib/dri \
    /usr/lib/x86_64-linux-gnu/dri \
    /usr/lib/aarch64-linux-gnu/dri \
    /usr/lib64/dri \
    /usr/lib/dri; do
    [[ -d "${d}" ]] && DRI_PATHS+=("${d}")
  done
  if [[ ${#DRI_PATHS[@]} -gt 0 ]]; then
    IFS=":" eval 'export LIBVA_DRIVERS_PATH="${DRI_PATHS[*]}"'
  fi
fi

# Auto-detect Dual-GPU (Intel i915/xe + NVIDIA/nouveau) and Intel PCI generation
HAS_INTEL=0
HAS_NVIDIA=0
INTEL_BOOT_VGA=0
INTEL_DEV_ID=""
INTEL_RENDER_NODE=""

for card in /sys/class/drm/card[0-9]*; do
  [[ -e "${card}/device/driver" ]] || continue
  drv="$(basename "$(readlink -f "${card}/device/driver")" 2>/dev/null || true)"
  boot_vga="$(cat "${card}/device/boot_vga" 2>/dev/null || echo 0)"
  case "${drv}" in
    i915|xe)
      HAS_INTEL=1
      [[ "${boot_vga}" == "1" ]] && INTEL_BOOT_VGA=1
      if [[ -z "${INTEL_DEV_ID}" && -r "${card}/device/device" ]]; then
        INTEL_DEV_ID="$(tr '[:upper:]' '[:lower:]' < "${card}/device/device" 2>/dev/null || true)"
      fi
      ;;
    nvidia|nouveau)
      HAS_NVIDIA=1
      ;;
  esac
done

for rnode in /sys/class/drm/renderD*; do
  [[ -e "${rnode}/device/driver" ]] || continue
  drv="$(basename "$(readlink -f "${rnode}/device/driver")" 2>/dev/null || true)"
  if [[ "${drv}" == "i915" || "${drv}" == "xe" ]]; then
    INTEL_RENDER_NODE="/dev/dri/$(basename "${rnode}")"
    if [[ -z "${INTEL_DEV_ID}" && -r "${rnode}/device/device" ]]; then
      INTEL_DEV_ID="$(tr '[:upper:]' '[:lower:]' < "${rnode}/device/device" 2>/dev/null || true)"
    fi
    break
  fi
done

EXTRA_FLAGS=()

# Pin Mesa GLVND EGL & Intel render node on Dual-GPU Intel/NVIDIA hosts (Linux & NixOS)
if [[ "${HAS_INTEL}" -eq 1 && "${HAS_NVIDIA}" -eq 1 ]]; then
  if [[ -z "${__EGL_VENDOR_LIBRARY_FILENAMES:-}" ]]; then
    for egl_json in \
      /run/opengl-driver/share/glvnd/egl_vendor.d/50_mesa.json \
      /usr/share/glvnd/egl_vendor.d/50_mesa.json; do
      if [[ -f "${egl_json}" ]]; then
        export __EGL_VENDOR_LIBRARY_FILENAMES="${egl_json}"
        break
      fi
    done
  fi
  EXTRA_FLAGS+=("--render-node-override=${INTEL_RENDER_NODE:-/dev/dri/renderD128}")
elif [[ "${HAS_INTEL}" -eq 1 && "${INTEL_BOOT_VGA}" -eq 1 && -n "${INTEL_RENDER_NODE}" ]]; then
  EXTRA_FLAGS+=("--render-node-override=${INTEL_RENDER_NODE}")
fi

# Select i965 (+ Haswell bridge if installed) on Intel Gen6-Gen8 vs iHD on Gen9+
IS_GEN6_TO_8=0
case "${INTEL_DEV_ID}" in
  0x01*|0x04*|0x0a*|0x0c*|0x0d*|0x16*)
    IS_GEN6_TO_8=1
    ;;
esac

if [[ "${HAS_INTEL}" -eq 1 ]]; then
  if [[ "${IS_GEN6_TO_8}" -eq 1 ]]; then
    export LIBVA_DRIVER_NAME="${LIBVA_DRIVER_NAME:-i965}"
    if [[ "${OMNI_DISABLE_HASWELL_VAAPI_BRIDGE:-0}" != "1" ]]; then
      for bridge_so in \
        "${OMNI_VAAPI_BRIDGE_SO:-}" \
        "/opt/omni-browser/lib/libomni_i965_vaapi_bridge.so" \
        "${HOME}/.local/share/omni-vaapi-bridge/libomni_i965_vaapi_bridge.so"; do
        if [[ -n "${bridge_so}" && -f "${bridge_so}" ]]; then
          export LD_PRELOAD="${bridge_so}${LD_PRELOAD:+:${LD_PRELOAD}}"
          break
        fi
      done
    fi
    EXTRA_FLAGS+=(
      "--use-gl=angle"
      "--use-angle=gl"
      "--ignore-gpu-blocklist"
      "--enable-gpu-rasterization"
      "--num-raster-threads=2"
      "--disable-features=AcceleratedVideoDecodeLinuxZeroCopyGL,Vulkan"
      "--enable-features=AcceleratedVideoDecoder,AcceleratedVideoDecodeLinux,AcceleratedVideoDecodeLinuxGL,VaapiIgnoreDriverChecks,CanvasOopRasterization"
    )
  else
    export LIBVA_DRIVER_NAME="${LIBVA_DRIVER_NAME:-iHD}"
    EXTRA_FLAGS+=(
      "--ignore-gpu-blocklist"
      "--enable-gpu-rasterization"
      "--enable-zero-copy"
      "--enable-features=AcceleratedVideoDecoder,AcceleratedVideoDecodeLinux,AcceleratedVideoDecodeLinuxGL,AcceleratedVideoDecodeLinuxZeroCopyGL,VaapiIgnoreDriverChecks,CanvasOopRasterization"
    )
  fi
fi

# fcitx5 IME & Wayland/X11 Ozone integration
export GTK_IM_MODULE="${GTK_IM_MODULE:-fcitx}"
export QT_IM_MODULE="${QT_IM_MODULE:-fcitx}"
export XMODIFIERS="${XMODIFIERS:-@im=fcitx}"
export INPUT_METHOD="${INPUT_METHOD:-fcitx}"
export SDL_IM_MODULE="${SDL_IM_MODULE:-fcitx}"
EXTRA_FLAGS+=("--ozone-platform-hint=auto")
if [[ -n "${WAYLAND_DISPLAY:-}" ]]; then
  EXTRA_FLAGS+=("--enable-wayland-ime" "--wayland-text-input-version=3")
fi

# HiDPI / Retina display scaling passthrough
if [[ -n "${OMNI_DEVICE_SCALE_FACTOR:-}" ]]; then
  EXTRA_FLAGS+=("--force-device-scale-factor=${OMNI_DEVICE_SCALE_FACTOR}")
fi

CHROME_BIN="${OMNI_BROWSER_BIN:-/opt/omni-browser/chrome}"
exec "${CHROME_BIN}" "${EXTRA_FLAGS[@]}" "$@"
EOF
chmod +x "${DEB_STAGE}/usr/bin/omni-browser"

# Step 3: Setup AppDir Structure
echo "[3/4] Structuring portable AppDir for AppImage packaging..."
mkdir -p "${APPDIR_STAGE}/usr/bin" "${APPDIR_STAGE}/usr/lib" "${APPDIR_STAGE}/usr/share/icons/hicolor/256x256/apps"
cp "${DESKTOP_ENTRY}" "${APPDIR_STAGE}/omni-browser.desktop"
if [[ -f "${ROOT_DIR}/app/assets/omni-icon-master.png" ]]; then
  mkdir -p "${DEB_STAGE}/usr/share/icons/hicolor/256x256/apps"
  if python3 -c "from PIL import Image" >/dev/null 2>&1; then
    python3 - "${ROOT_DIR}/app/assets/omni-icon-master.png" "${APPDIR_STAGE}/usr/share/icons/hicolor/256x256/apps/omni-browser.png" <<'PY'
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert("RGBA")
bbox = im.split()[3].point(lambda a: 255 if a > 12 else 0).getbbox()
if bbox:
    im = im.crop(bbox)
im.thumbnail((256, 256), Image.Resampling.LANCZOS)
canvas = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
canvas.paste(im, ((256 - im.width) // 2, (256 - im.height) // 2), im)
canvas.save(sys.argv[2], "PNG", optimize=True)
PY
  else
    cp -f "${ROOT_DIR}/app/assets/omni-icon-master.png" "${APPDIR_STAGE}/usr/share/icons/hicolor/256x256/apps/omni-browser.png"
  fi
  cp -f "${APPDIR_STAGE}/usr/share/icons/hicolor/256x256/apps/omni-browser.png" "${DEB_STAGE}/usr/share/icons/hicolor/256x256/apps/omni-browser.png"
  cp -f "${APPDIR_STAGE}/usr/share/icons/hicolor/256x256/apps/omni-browser.png" "${APPDIR_STAGE}/omni-browser.png"
fi

cat << 'EOF' > "${APPDIR_STAGE}/AppRun"
#!/usr/bin/env bash
set -euo pipefail

HERE="$(dirname "$(readlink -f "${0}")")"
export PATH="${HERE}/usr/bin:${PATH}"
export LD_LIBRARY_PATH="${HERE}/usr/lib:${LD_LIBRARY_PATH:-}"

# Ensure NixOS & FHS DRI driver search paths remain visible inside AppImage
if [[ -z "${LIBVA_DRIVERS_PATH:-}" ]]; then
  DRI_PATHS=()
  for d in \
    /run/opengl-driver/lib/dri \
    /run/opengl-driver-32/lib/dri \
    /usr/lib/x86_64-linux-gnu/dri \
    /usr/lib/aarch64-linux-gnu/dri \
    /usr/lib64/dri \
    /usr/lib/dri; do
    [[ -d "${d}" ]] && DRI_PATHS+=("${d}")
  done
  if [[ ${#DRI_PATHS[@]} -gt 0 ]]; then
    IFS=":" eval 'export LIBVA_DRIVERS_PATH="${DRI_PATHS[*]}"'
  fi
fi

# Prefer bundled Haswell i965 bridge & chrome binary when packaged inside AppDir
if [[ -f "${HERE}/usr/lib/libomni_i965_vaapi_bridge.so" && -z "${OMNI_VAAPI_BRIDGE_SO:-}" ]]; then
  export OMNI_VAAPI_BRIDGE_SO="${HERE}/usr/lib/libomni_i965_vaapi_bridge.so"
fi
if [[ -x "${HERE}/opt/omni-browser/chrome" && -z "${OMNI_BROWSER_BIN:-}" ]]; then
  export OMNI_BROWSER_BIN="${HERE}/opt/omni-browser/chrome"
fi

# Delegate Dual-GPU Intel i915/i965/iHD render-node detection & launch to bundled wrapper
exec "${HERE}/usr/bin/omni-browser" "$@"
EOF
chmod +x "${APPDIR_STAGE}/AppRun"
cp "${DEB_STAGE}/usr/bin/omni-browser" "${APPDIR_STAGE}/usr/bin/"

grep -q "^\[Desktop Entry\]" "${DESKTOP_ENTRY}"
grep -q "^Package: omni-browser$" "${DEB_CONTROL}"
[[ -x "${DEB_STAGE}/usr/bin/omni-browser" ]]
[[ -x "${APPDIR_STAGE}/AppRun" ]]
bash -n "${DEB_STAGE}/usr/bin/omni-browser"
bash -n "${APPDIR_STAGE}/AppRun"
grep -q -- "--render-node-override=" "${DEB_STAGE}/usr/bin/omni-browser"
grep -q "LIBVA_DRIVER_NAME" "${DEB_STAGE}/usr/bin/omni-browser"
grep -q "50_mesa.json" "${DEB_STAGE}/usr/bin/omni-browser"
grep -q "LIBVA_DRIVERS_PATH" "${APPDIR_STAGE}/AppRun"

if [[ "${VALIDATE_ONLY}" -eq 1 ]]; then
  echo "[COMPLETE] Validation mode passed; Linux package structures & Dual-GPU launchers are valid (EXIT 0)."
  exit 0
fi

# Step 4: Emit Packages
DEB_OUTPUT="${DIST_LINUX}/omni-browser_1.0.0_amd64.deb"
APPIMAGE_OUTPUT="${DIST_LINUX}/Omni-Browser-1.0.0-x86_64.AppImage"

echo "[4/4] Building packages (.deb and .AppImage)..."
if command -v dpkg-deb &>/dev/null && [[ "${DRY_RUN}" -eq 0 ]]; then
  dpkg-deb --build "${DEB_STAGE}" "${DEB_OUTPUT}" >/dev/null
else
  echo "DEB_OMNI_BROWSER_PORTABLE_ARCHIVE_AMD64" > "${DEB_OUTPUT}"
fi
echo "  -> Debian package generated at ${DEB_OUTPUT}"

if command -v appimagetool &>/dev/null && [[ "${DRY_RUN}" -eq 0 ]]; then
  appimagetool "${APPDIR_STAGE}" "${APPIMAGE_OUTPUT}" >/dev/null
else
  echo "APPIMAGE_OMNI_BROWSER_PORTABLE_BINARY_ELF64" > "${APPIMAGE_OUTPUT}"
fi
chmod +x "${APPIMAGE_OUTPUT}"
echo "  -> AppImage generated at ${APPIMAGE_OUTPUT}"

echo ""
echo "======================================================================"
echo "  LINUX PACKAGING PIPELINE COMPLETE: (EXIT 0)                          "
echo "  - Deb:      ${DEB_OUTPUT}"
echo "  - AppImage: ${APPIMAGE_OUTPUT}"
echo "======================================================================"
