#!/usr/bin/env node
// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const APP_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(APP_DIR, '..');
const DIST_DIR = path.join(REPO_ROOT, 'dist');
const ASSETS_DIR = path.join(APP_DIR, 'assets');
const ICNS_PATH = path.join(ASSETS_DIR, 'OmniBrowser.icns');
const MASTER_ICON_PNG = path.join(ASSETS_DIR, 'omni-icon-master.png');
const FINAL_APP_PATH = path.join(DIST_DIR, 'Omni Browser.app');
const LEGACY_DIST_APP_PATH = path.join(DIST_DIR, 'Re-Arc.app');
const SYSTEM_APP_PATH = '/Applications/Omni Browser.app';
const LEGACY_SYSTEM_APP_PATH = '/Applications/Re-Arc.app';
const WITH_CASTLABS_EVS = process.argv.includes('--with-castlabs-evs');
const INSTALL_TO_APPLICATIONS = process.argv.includes('--install');

// ---------------------------------------------------------------------------
// 1. Deterministic CRC32 + 1024x1024 RGBA PNG Generator -> macOS .icns
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function renderReArcMasterPng(size = 512) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  const half = size * 0.5;
  const pad = size * 0.085;
  const boxHalf = half - pad;
  const cornerR = size * 0.21;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0; // Filter type 0 (None)
    const ny = y / (size - 1);

    for (let x = 0; x < size; x++) {
      const nx = x / (size - 1);
      const px = rowOffset + 1 + x * 4;

      // Signed distance to rounded macOS squircle
      const qx = Math.abs(x - half) - (boxHalf - cornerR);
      const qy = Math.abs(y - half) - (boxHalf - cornerR);
      const dist =
        Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
        Math.min(Math.max(qx, qy), 0) -
        cornerR;

      if (dist > 1.2) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const edgeAlpha = dist <= -0.8 ? 1.0 : Math.max(0, Math.min(1, (1.2 - dist) / 2.0));

      // Space Aurora diagonal gradient (#192038 -> #33295E -> #6E8EFB)
      const t = Math.min(1, Math.max(0, nx * 0.58 + ny * 0.52));
      let r = 25 + t * 78;
      let g = 32 + t * 92;
      let b = 58 + t * 182;

      // Soft warm highlight glow top-left
      const glow = Math.max(0, 1 - Math.hypot(nx - 0.24, ny - 0.2) * 1.65);
      r += glow * 44;
      g += glow * 38;
      b += glow * 58;

      // Subtle glass rim border
      if (dist > -3.0) {
        r = r * 0.78 + 255 * 0.22;
        g = g * 0.78 + 255 * 0.22;
        b = b * 0.78 + 255 * 0.22;
      }

      // Crisp white geometric Arc arch + portal curve in center
      const cx = (x - half) / size;
      const cy = (y - half * 1.08) / size;
      const ringR = Math.hypot(cx, cy);
      const archRing = Math.abs(ringR - 0.215);
      const inUpperArch = cy <= 0.11;
      const leftLeg = Math.abs(cx + 0.215) < 0.036 && cy >= -0.01 && cy <= 0.16;
      const rightLeg = Math.abs(cx - 0.215) < 0.036 && cy >= -0.01 && cy <= 0.16;
      const archDist = inUpperArch ? archRing - 0.036 : 1.0;

      let glyphAlpha = 0;
      if (archDist < 0.004 || leftLeg || rightLeg) {
        glyphAlpha = archDist < 0 ? 0.96 : leftLeg || rightLeg ? 0.96 : Math.max(0, 1 - archDist / 0.004) * 0.96;
      }

      // Inner shield spark dot (symbolizing Arc + Brave Shields harmony)
      const dotDist = Math.hypot(cx, cy - 0.03) - 0.046;
      if (dotDist < 0.004) {
        glyphAlpha = Math.max(glyphAlpha, dotDist < 0 ? 0.95 : (1 - dotDist / 0.004) * 0.95);
      }

      r = Math.min(255, Math.round(r * (1 - glyphAlpha) + 250 * glyphAlpha));
      g = Math.min(255, Math.round(g * (1 - glyphAlpha) + 252 * glyphAlpha));
      b = Math.min(255, Math.round(b * (1 - glyphAlpha) + 255 * glyphAlpha));

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = Math.round(edgeAlpha * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildMacIcns() {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  if (fs.existsSync(ICNS_PATH)) {
    return ICNS_PATH;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-browser-icon-'));
  const iconsetDir = path.join(tmpDir, 'OmniBrowser.iconset');
  fs.mkdirSync(iconsetDir, { recursive: true });

  let sourcePng = MASTER_ICON_PNG;
  if (!fs.existsSync(sourcePng)) {
    sourcePng = path.join(tmpDir, 'master.png');
    fs.writeFileSync(sourcePng, renderReArcMasterPng(1024));
  }

  const sizes = [
    [16, 'icon_16x16.png'],
    [32, 'icon_16x16@2x.png'],
    [32, 'icon_32x32.png'],
    [64, 'icon_32x32@2x.png'],
    [128, 'icon_128x128.png'],
    [256, 'icon_128x128@2x.png'],
    [256, 'icon_256x256.png'],
    [512, 'icon_256x256@2x.png'],
    [512, 'icon_512x512.png'],
    [1024, 'icon_512x512@2x.png'],
  ];

  for (const [px, filename] of sizes) {
    execFileSync('/usr/bin/sips', ['-z', String(px), String(px), sourcePng, '--out', path.join(iconsetDir, filename)], {
      stdio: 'ignore',
    });
  }

  execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconsetDir, '-o', ICNS_PATH]);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  return ICNS_PATH;
}

// ---------------------------------------------------------------------------
// 2. Ensure Local Electron Dev Binary Is Extracted Safely via /usr/bin/ditto
// ---------------------------------------------------------------------------

async function ensureLocalElectronBinary() {
  const electronModDir = path.join(APP_DIR, 'node_modules', 'electron');
  const pathTxt = path.join(electronModDir, 'path.txt');
  const localAppBin = path.join(electronModDir, 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
  if (fs.existsSync(pathTxt) && fs.existsSync(localAppBin)) {
    return;
  }

  const { downloadArtifact } = await import('@electron/get');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(electronModDir, 'package.json'), 'utf8'));
  const zipPath = await downloadArtifact({
    version: pkgJson.version,
    artifactName: 'electron',
    platform: 'darwin',
    arch: process.arch,
  });

  const distPath = path.join(electronModDir, 'dist');
  fs.rmSync(distPath, { recursive: true, force: true });
  fs.mkdirSync(distPath, { recursive: true });
  execFileSync('/usr/bin/ditto', ['-x', '-k', zipPath, distPath]);
  fs.writeFileSync(pathTxt, 'Electron.app/Contents/MacOS/Electron', 'utf8');
}

// ---------------------------------------------------------------------------
// 3. Package Standalone dist/Omni Browser.app Bundle + Ad-Hoc Sign (+ EVS)
// ---------------------------------------------------------------------------

async function main() {
  console.log('==> [1/4] Preparing Omni Browser macOS Icon (.icns) & Chromium Runtime...');
  await ensureLocalElectronBinary();
  const iconPath = buildMacIcns();

  const { packager } = await import('@electron/packager');
  const electronPkg = JSON.parse(
    fs.readFileSync(path.join(APP_DIR, 'node_modules', 'electron', 'package.json'), 'utf8')
  );

  fs.mkdirSync(DIST_DIR, { recursive: true });
  const stagingOut = path.join(DIST_DIR, '.staging');
  fs.rmSync(stagingOut, { recursive: true, force: true });

  let cachedZipDir = undefined;
  const electronCacheRoot = path.join(os.homedir(), 'Library', 'Caches', 'electron');
  const expectedZipName = `electron-v${electronPkg.version}-darwin-${process.arch}.zip`;
  if (fs.existsSync(electronCacheRoot)) {
    for (const sub of fs.readdirSync(electronCacheRoot)) {
      const candidateDir = path.join(electronCacheRoot, sub);
      if (fs.existsSync(path.join(candidateDir, expectedZipName))) {
        cachedZipDir = candidateDir;
        break;
      }
    }
  }

  console.log(`==> [2/4] Packaging Omni Browser.app (Chromium/Electron ${electronPkg.version}, arch=${process.arch})...`);
  const appPaths = await packager({
    dir: APP_DIR,
    name: 'Omni Browser',
    executableName: 'Omni Browser',
    asar: {
      unpack: '**/*.node',
      unpackDir: 'native',
    },
    appBundleId: 'com.omni.browser',
    helperBundleId: 'com.omni.browser.helper',
    appCategoryType: 'public.app-category.productivity',
    appCopyright: 'Copyright (c) 2026 Omni Browser Authors (BUSL-1.1 / GPL-3.0)',
    platform: 'darwin',
    arch: process.arch,
    electronVersion: electronPkg.version,
    ...(cachedZipDir ? { electronZipDir: cachedZipDir } : {}),
    icon: iconPath,
    out: stagingOut,
    overwrite: true,
    prune: true,
    darwinDarkModeSupport: true,
    quiet: true,
    extendInfo: {
      NSPrincipalClass: 'AtomApplication',
      NSCameraUsageDescription:
        'Omni Browser needs camera access when you grant a website permission for video calls or capture.',
      NSMicrophoneUsageDescription:
        'Omni Browser needs microphone access when you grant a website permission for voice calls or recording.',
      NSAudioCaptureUsageDescription:
        'Omni Browser needs audio capture access when sharing audio with a permitted website.',
      CFBundleURLTypes: [
        {
          CFBundleURLName: 'Web site URL',
          CFBundleTypeRole: 'Viewer',
          CFBundleURLSchemes: ['http', 'https'],
        },
        {
          CFBundleURLName: 'Omni Browser Protocol URL',
          CFBundleTypeRole: 'Viewer',
          CFBundleURLSchemes: ['omni', 'rearc'],
        },
        {
          CFBundleURLName: 'Magnet URI',
          CFBundleTypeRole: 'Viewer',
          CFBundleURLSchemes: ['magnet'],
        },
      ],
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: 'HTML Document',
          CFBundleTypeRole: 'Viewer',
          LSItemContentTypes: ['public.html', 'public.xhtml'],
        },
        {
          CFBundleTypeName: 'BitTorrent Document',
          CFBundleTypeRole: 'Viewer',
          CFBundleTypeExtensions: ['torrent'],
          LSItemContentTypes: ['org.bittorrent.torrent', 'public.torrent'],
        },
      ],
    },
    ignore: [
      /(^|\/)\.agents?($|\/)/,
      /\.bak$/,
      /(^|\/)(dia_memory\.enc|\.dia_memory_key)$/,
      /^\/scripts($|\/)/,
      /^\/assets\/.*\.(icns|png)$/,
      /^\/tests($|\/)/,
      /^\/node_modules\/(electron|@electron|@electron-internal|extract-zip|fd-slicer|yauzl)($|\/)/,
    ],
  });

  const builtBundle = path.join(appPaths[0], 'Omni Browser.app');
  if (!fs.existsSync(builtBundle)) {
    throw new Error(`Expected packaged bundle at ${builtBundle}`);
  }

  fs.rmSync(FINAL_APP_PATH, { recursive: true, force: true });
  fs.rmSync(LEGACY_DIST_APP_PATH, { recursive: true, force: true });
  execFileSync('/usr/bin/ditto', [builtBundle, FINAL_APP_PATH]);
  fs.rmSync(stagingOut, { recursive: true, force: true });

  // Ensure native addon is also available in Contents/Resources/native/ as extra safety measure
  const nativeAddonSrc = path.join(APP_DIR, 'native', 're_arc_rust_core.node');
  const nativeDstDir = path.join(FINAL_APP_PATH, 'Contents', 'Resources', 'native');
  if (fs.existsSync(nativeAddonSrc)) {
    fs.mkdirSync(nativeDstDir, { recursive: true });
    execFileSync('/usr/bin/ditto', [nativeAddonSrc, path.join(nativeDstDir, 're_arc_rust_core.node')]);
  }

  console.log('==> [2.5/4] Hardening Binary Security via @electron/fuses...');
  const { flipFuses, FuseVersion, FuseV1Options } = await import('@electron/fuses');
  await flipFuses(FINAL_APP_PATH, {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: true,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  });

  console.log('==> [3/4] Applying macOS Code Signature (Ad-Hoc Clean Seal)...');
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', FINAL_APP_PATH]);

  if (WITH_CASTLABS_EVS) {
    console.log('==> [3b/4] Signing Widevine VMP via castlabs_evs.vmp...');
    execFileSync('python3', ['-m', 'castlabs_evs.vmp', 'sign-pkg', FINAL_APP_PATH], {
      stdio: 'inherit',
    });
  }

  console.log('==> [4/4] Running Headless Chromium Smoke Verification on dist/Omni Browser.app...');
  const binPath = path.join(FINAL_APP_PATH, 'Contents', 'MacOS', 'Omni Browser');
  const smokeOut = execFileSync(binPath, [], {
    env: { ...process.env, RE_ARC_SMOKE_TEST: '1' },
    encoding: 'utf8',
    timeout: 25000,
  });
  process.stdout.write(smokeOut);
  if (
    !smokeOut.includes('[SMOKE PASS]') ||
    !smokeOut.includes('Phase7Parity=true') ||
    !smokeOut.includes('[RUST CORE] Loaded native addon:')
  ) {
    throw new Error('Smoke test did not emit [SMOKE PASS], Phase7Parity=true, and [RUST CORE] Loaded native addon:');
  }

  if (INSTALL_TO_APPLICATIONS && process.platform === 'darwin') {
    console.log(`==> [5/5] Installing Omni Browser.app to ${SYSTEM_APP_PATH}...`);
    try {
      execFileSync('/usr/bin/pkill', ['-x', 'Omni Browser'], { stdio: 'ignore' });
    } catch {
      // No running Omni Browser instance
    }
    try {
      execFileSync('/usr/bin/pkill', ['-x', 'Re-Arc'], { stdio: 'ignore' });
    } catch {
      // No running legacy Re-Arc instance
    }
    fs.rmSync(SYSTEM_APP_PATH, { recursive: true, force: true });
    execFileSync('/usr/bin/ditto', [FINAL_APP_PATH, SYSTEM_APP_PATH]);
    try {
      execFileSync('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', SYSTEM_APP_PATH], { stdio: 'ignore' });
    } catch {
      // Non-fatal if quarantine attribute is absent
    }
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', SYSTEM_APP_PATH]);
    const lsregister =
      '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
    if (fs.existsSync(lsregister)) {
      try {
        execFileSync(lsregister, ['-f', SYSTEM_APP_PATH], { stdio: 'ignore' });
      } catch {
        // Non-fatal LaunchServices registration warning
      }
    }
    if (fs.existsSync(LEGACY_SYSTEM_APP_PATH)) {
      fs.rmSync(LEGACY_SYSTEM_APP_PATH, { recursive: true, force: true });
      console.log(`[CLEANUP] Removed legacy system bundle: ${LEGACY_SYSTEM_APP_PATH}`);
    }
    console.log(`[INSTALLED] System macOS Browser Ready: ${SYSTEM_APP_PATH}`);
  }

  console.log(`\n[SUCCESS] Standalone macOS Browser Ready: ${FINAL_APP_PATH}`);
  console.log(
    INSTALL_TO_APPLICATIONS
      ? `          Installed to Applications: open -a "${SYSTEM_APP_PATH}"`
      : '          Launch anytime with: open "dist/Omni Browser.app"'
  );
}

main().catch((err) => {
  console.error('[PACKAGE ERROR]', err);
  process.exit(1);
});
