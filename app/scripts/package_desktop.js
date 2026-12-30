#!/usr/bin/env node
// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Cross-platform Desktop packager for Omni Browser (Linux, Windows, macOS).
// Stages native Rust cores (re_arc_rust_core.node + omni-gap-sidecar), runs
// @electron/packager + @electron/fuses, and emits native installers/archives.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '../..');
const APP_DIR = path.join(REPO_ROOT, 'app');
const ASSETS_DIR = path.join(APP_DIR, 'assets');
const MASTER_ICON_PNG = path.join(ASSETS_DIR, 'omni-icon-master.png');

function parseArgs(argv) {
  const opts = {
    platform: process.platform,
    arch: process.arch === 'arm64' ? 'arm64' : 'x64',
    tag: 'v1.1.0',
    out: path.join(REPO_ROOT, 'out', 'dist', 'release'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--platform' && argv[i + 1]) opts.platform = argv[++i];
    else if (a === '--arch' && argv[i + 1]) opts.arch = argv[++i];
    else if (a === '--tag' && argv[i + 1]) opts.tag = argv[++i];
    else if (a === '--out' && argv[i + 1]) opts.out = path.resolve(argv[++i]);
  }
  return opts;
}

function buildPngWrappedIco(pngPath, icoPath) {
  const png = fs.readFileSync(pngPath);
  // 6-byte ICONDIR + 16-byte ICONDIRENTRY + raw PNG (valid Vista+ Windows ICO)
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = icon
  header.writeUInt16LE(1, 4); // 1 image
  header.writeUInt8(0, 6); // 0 => 256px (PNG payload carries full resolution)
  header.writeUInt8(0, 7);
  header.writeUInt8(0, 8);
  header.writeUInt8(0, 9);
  header.writeUInt16LE(1, 10); // color planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18); // image offset
  fs.writeFileSync(icoPath, Buffer.concat([header, png]));
}

function stageNativeBinaries(platform) {
  const nativeDir = path.join(APP_DIR, 'native');
  fs.mkdirSync(nativeDir, { recursive: true });

  const coreCandidates = platform === 'win32'
    ? [path.join(REPO_ROOT, 're_arc_rust_core', 'target', 'release', 're_arc_rust_core.dll')]
    : platform === 'darwin'
      ? [path.join(REPO_ROOT, 're_arc_rust_core', 'target', 'release', 'libre_arc_rust_core.dylib')]
      : [path.join(REPO_ROOT, 're_arc_rust_core', 'target', 'release', 'libre_arc_rust_core.so')];

  const foundCore = coreCandidates.find((p) => fs.existsSync(p));
  if (foundCore) {
    const dst = path.join(nativeDir, 're_arc_rust_core.node');
    fs.copyFileSync(foundCore, dst);
    console.log(`  -> Staged ${path.basename(foundCore)} => app/native/re_arc_rust_core.node`);
  } else {
    console.warn('  -> WARNING: release re_arc_rust_core library not found; continuing without staging');
  }

  const sidecarName = platform === 'win32' ? 'omni-gap-sidecar.exe' : 'omni-gap-sidecar';
  const sidecarSrc = path.join(REPO_ROOT, 'omni_gap_runtime', 'target', 'release', sidecarName);
  if (fs.existsSync(sidecarSrc)) {
    const dst = path.join(nativeDir, sidecarName);
    fs.copyFileSync(sidecarSrc, dst);
    if (platform !== 'win32') fs.chmodSync(dst, 0o755);
    console.log(`  -> Staged ${sidecarName} => app/native/${sidecarName}`);
  } else {
    console.warn(`  -> WARNING: release ${sidecarName} not found; continuing without staging`);
  }
}

function copyNativeExtrasIntoApp(appRoot, platform) {
  const resourcesDir = platform === 'darwin'
    ? path.join(appRoot, 'Contents', 'Resources', 'native')
    : path.join(appRoot, 'resources', 'native');
  fs.mkdirSync(resourcesDir, { recursive: true });
  const addonSrc = path.join(APP_DIR, 'native', 're_arc_rust_core.node');
  if (fs.existsSync(addonSrc)) {
    fs.copyFileSync(addonSrc, path.join(resourcesDir, 're_arc_rust_core.node'));
  }
  const sidecarName = platform === 'win32' ? 'omni-gap-sidecar.exe' : 'omni-gap-sidecar';
  const sidecarSrc = path.join(APP_DIR, 'native', sidecarName);
  if (fs.existsSync(sidecarSrc)) {
    const dst = path.join(resourcesDir, sidecarName);
    fs.copyFileSync(sidecarSrc, dst);
    if (platform !== 'win32') fs.chmodSync(dst, 0o755);
  }
}

function hasCommand(cmd) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function packageLinux(appDir, tag, ver, outDir) {
  const archDeb = 'amd64';
  const tarName = `Omni-Browser-${tag}-linux-x86_64.tar.gz`;
  const tarPath = path.join(outDir, tarName);
  console.log(`==> Packaging Linux portable tarball: ${tarName}`);
  execFileSync('tar', ['-C', path.dirname(appDir), '-czf', tarPath, path.basename(appDir)], { stdio: 'inherit' });

  if (hasCommand('dpkg-deb')) {
    console.log('==> Packaging Debian/Ubuntu .deb...');
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-deb-'));
    try {
      const optDir = path.join(stage, 'opt', 'omni-browser');
      const binDir = path.join(stage, 'usr', 'bin');
      const appsDir = path.join(stage, 'usr', 'share', 'applications');
      const iconDir = path.join(stage, 'usr', 'share', 'icons', 'hicolor', '512x512', 'apps');
      const debianDir = path.join(stage, 'DEBIAN');
      for (const d of [optDir, binDir, appsDir, iconDir, debianDir]) fs.mkdirSync(d, { recursive: true });
      fs.cpSync(appDir, optDir, { recursive: true, verbatimSymlinks: true });

      const launcher = [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'EXTRA_FLAGS=()',
        'if [[ -n "${WAYLAND_DISPLAY:-}" ]]; then',
        '  EXTRA_FLAGS+=(--ozone-platform-hint=auto)',
        'fi',
        'exec /opt/omni-browser/omni-browser "${EXTRA_FLAGS[@]}" "$@"',
        '',
      ].join('\n');
      const launcherPath = path.join(binDir, 'omni-browser');
      fs.writeFileSync(launcherPath, launcher, { mode: 0o755 });

      fs.writeFileSync(
        path.join(appsDir, 'omni-browser.desktop'),
        [
          '[Desktop Entry]',
          'Name=Omni Browser',
          'Comment=Spatial workspace browser with Rust Shields and GraphProtocol v2.2.0',
          'Exec=omni-browser %U',
          'Terminal=false',
          'Type=Application',
          'Icon=omni-browser',
          'Categories=Network;WebBrowser;',
          'MimeType=text/html;x-scheme-handler/http;x-scheme-handler/https;x-scheme-handler/omni;',
          '',
        ].join('\n'),
      );
      if (fs.existsSync(MASTER_ICON_PNG)) {
        fs.copyFileSync(MASTER_ICON_PNG, path.join(iconDir, 'omni-browser.png'));
      }
      fs.writeFileSync(
        path.join(debianDir, 'control'),
        [
          'Package: omni-browser',
          `Version: ${ver}`,
          'Section: web',
          'Priority: optional',
          `Architecture: ${archDeb}`,
          'Depends: libgtk-3-0, libnss3, libasound2 | libasound2t64, libgbm1, libxss1',
          'Maintainer: Omni Browser Authors <opensource@omni-browser.local>',
          'Description: Spatial workspace browser with Rust Shields, GAP v2.2.0, and E2EE Sync',
          '',
        ].join('\n'),
      );
      const debPath = path.join(outDir, `omni-browser_${ver}_${archDeb}.deb`);
      execFileSync('dpkg-deb', ['--build', '--root-owner-group', stage, debPath], { stdio: 'inherit' });
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }

  const appImageTool = process.env.APPIMAGETOOL_BIN || (hasCommand('appimagetool') ? 'appimagetool' : '');
  if (appImageTool) {
    console.log('==> Packaging portable .AppImage...');
    const appImageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-appdir-'));
    try {
      fs.chmodSync(appImageDir, 0o755);
      fs.cpSync(appDir, path.join(appImageDir, 'usr'), { recursive: true, verbatimSymlinks: true });
      fs.writeFileSync(
        path.join(appImageDir, 'AppRun'),
        '#!/usr/bin/env bash\nHERE="$(dirname "$(readlink -f "$0")")"\nexec "$HERE/usr/omni-browser" "$@"\n',
        { mode: 0o755 },
      );
      fs.writeFileSync(
        path.join(appImageDir, 'omni-browser.desktop'),
        [
          '[Desktop Entry]',
          'Name=Omni Browser',
          'Exec=omni-browser %U',
          'Icon=omni-browser',
          'Type=Application',
          'Categories=Network;WebBrowser;',
          '',
        ].join('\n'),
      );
      if (fs.existsSync(MASTER_ICON_PNG)) {
        fs.copyFileSync(MASTER_ICON_PNG, path.join(appImageDir, 'omni-browser.png'));
      }
      execFileSync('chmod', ['-R', 'a+rX', appImageDir], { stdio: 'inherit' });
      fs.chmodSync(path.join(appImageDir, 'AppRun'), 0o755);
      const appImageOut = path.join(outDir, `Omni-Browser-${tag}-x86_64.AppImage`);
      execFileSync(appImageTool, [appImageDir, appImageOut], {
        env: { ...process.env, ARCH: 'x86_64', APPIMAGE_EXTRACT_AND_RUN: '1' },
        stdio: 'inherit',
      });
    } finally {
      fs.rmSync(appImageDir, { recursive: true, force: true });
    }
  }
}

function packageWindows(appDir, tag, ver, outDir) {
  const zipPath = path.join(outDir, `Omni-Browser-${tag}-win-x64-portable.zip`);
  console.log(`==> Packaging Windows portable zip: ${path.basename(zipPath)}`);
  if (process.platform === 'win32') {
    execFileSync(
      'pwsh',
      ['-NoProfile', '-Command', `Compress-Archive -Path '${appDir}\\*' -DestinationPath '${zipPath}' -Force`],
      { stdio: 'inherit' },
    );
  } else if (hasCommand('zip')) {
    execFileSync('zip', ['-qry', zipPath, '.'], { cwd: appDir, stdio: 'inherit' });
  }

  if (hasCommand('makensis')) {
    console.log('==> Packaging Windows NSIS installer...');
    const setupPath = path.join(outDir, `Omni-Browser-${tag}-win-x64-setup.exe`);
    const nsisScript = path.join(os.tmpdir(), 'omni-installer.nsi');
    const escapedAppDir = appDir.replace(/\//g, '\\');
    const escapedOut = setupPath.replace(/\//g, '\\');
    fs.writeFileSync(
      nsisScript,
      [
        '!include "MUI2.nsh"',
        'Name "Omni Browser"',
        `OutFile "${escapedOut}"`,
        `InstallDir "$LOCALAPPDATA\\Programs\\Omni Browser"`,
        'RequestExecutionLevel user',
        'VIProductVersion "' + ver + '.0"',
        '!insertmacro MUI_PAGE_DIRECTORY',
        '!insertmacro MUI_PAGE_INSTFILES',
        '!insertmacro MUI_UNPAGE_CONFIRM',
        '!insertmacro MUI_UNPAGE_INSTFILES',
        '!insertmacro MUI_LANGUAGE "English"',
        'Section "Install"',
        '  SetOutPath "$INSTDIR"',
        `  File /r "${escapedAppDir}\\*.*"`,
        '  CreateShortcut "$DESKTOP\\Omni Browser.lnk" "$INSTDIR\\omni-browser.exe"',
        '  CreateDirectory "$SMPROGRAMS\\Omni Browser"',
        '  CreateShortcut "$SMPROGRAMS\\Omni Browser\\Omni Browser.lnk" "$INSTDIR\\omni-browser.exe"',
        '  WriteUninstaller "$INSTDIR\\Uninstall.exe"',
        'SectionEnd',
        'Section "Uninstall"',
        '  Delete "$DESKTOP\\Omni Browser.lnk"',
        '  RMDir /r "$SMPROGRAMS\\Omni Browser"',
        '  RMDir /r "$INSTDIR"',
        'SectionEnd',
        '',
      ].join('\n'),
    );
    execFileSync('makensis', [nsisScript], { stdio: 'inherit' });
    fs.rmSync(nsisScript, { force: true });
  }
}

function packageMacOS(appBundle, tag, arch, outDir) {
  console.log('==> Signing & creating macOS DMG...');
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appBundle], { stdio: 'inherit' });
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-dmg-'));
  try {
    execFileSync('ditto', [appBundle, path.join(stage, 'Omni Browser.app')], { stdio: 'inherit' });
    fs.symlinkSync('/Applications', path.join(stage, 'Applications'));
    const dmgName = arch === 'arm64'
      ? `Omni-Browser-${tag}-macOS-arm64.dmg`
      : `Omni-Browser-${tag}-macOS-x86_64.dmg`;
    const dmgPath = path.join(outDir, dmgName);
    fs.rmSync(dmgPath, { force: true });
    execFileSync('hdiutil', ['create', '-volname', 'Omni Browser', '-srcfolder', stage, '-ov', '-format', 'UDZO', dmgPath], { stdio: 'inherit' });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const ver = opts.tag.replace(/^v/, '');
  fs.mkdirSync(opts.out, { recursive: true });
  stageNativeBinaries(opts.platform);

  const electronPkg = require(path.join(APP_DIR, 'node_modules', 'electron', 'package.json'));
  const { packager } = await import('@electron/packager');

  const stagingOut = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-pack-'));
  let iconPath = undefined;
  let tempIco = '';
  if (opts.platform === 'darwin') {
    const icns = path.join(ASSETS_DIR, 'OmniBrowser.icns');
    if (fs.existsSync(icns)) iconPath = icns;
  } else if (opts.platform === 'win32' && fs.existsSync(MASTER_ICON_PNG)) {
    tempIco = path.join(stagingOut, 'omni-icon.ico');
    buildPngWrappedIco(MASTER_ICON_PNG, tempIco);
    iconPath = tempIco;
  } else if (fs.existsSync(MASTER_ICON_PNG)) {
    iconPath = MASTER_ICON_PNG;
  }

  try {
    console.log(`==> Running @electron/packager (${opts.platform}-${opts.arch}, Electron ${electronPkg.version})...`);
    const appPaths = await packager({
      dir: APP_DIR,
      name: opts.platform === 'darwin' ? 'Omni Browser' : 'omni-browser',
      executableName: opts.platform === 'darwin' ? 'Omni Browser' : 'omni-browser',
      asar: {
        unpack: '**/*.node',
        unpackDir: 'native',
      },
      appBundleId: 'com.omni.browser',
      appCategoryType: 'public.app-category.productivity',
      appCopyright: 'Copyright (c) 2026 The Omni Browser Authors (Apache-2.0)',
      platform: opts.platform,
      arch: opts.arch,
      electronVersion: electronPkg.version,
      ...(iconPath ? { icon: iconPath } : {}),
      out: stagingOut,
      overwrite: true,
      prune: true,
      quiet: true,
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

    const outFolder = appPaths[0];
    const targetPath = opts.platform === 'darwin'
      ? path.join(outFolder, 'Omni Browser.app')
      : outFolder;
    copyNativeExtrasIntoApp(targetPath, opts.platform);

    const exeForFuses = opts.platform === 'darwin'
      ? targetPath
      : path.join(targetPath, opts.platform === 'win32' ? 'omni-browser.exe' : 'omni-browser');
    console.log('==> Applying @electron/fuses...');
    const { flipFuses, FuseVersion, FuseV1Options } = await import('@electron/fuses');
    await flipFuses(exeForFuses, {
      version: FuseVersion.V1,
      resetAdHocDarwinSignature: opts.platform === 'darwin',
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    });

    if (opts.platform === 'linux') {
      packageLinux(targetPath, opts.tag, ver, opts.out);
    } else if (opts.platform === 'win32') {
      packageWindows(targetPath, opts.tag, ver, opts.out);
    } else if (opts.platform === 'darwin') {
      packageMacOS(targetPath, opts.tag, opts.arch, opts.out);
    }
    console.log('==> Done packaging', opts.platform, opts.arch);
  } finally {
    fs.rmSync(stagingOut, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
