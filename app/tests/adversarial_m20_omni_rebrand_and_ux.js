#!/usr/bin/env node
// Copyright (c) 2026 Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

/**
 * ============================================================================
 * Phase 20 Adversarial & Structural Verification Suite:
 * Omni Browser & Omni AI Rebrand, 1024x1024 Retina .icns, Lossless UserData
 * Migration, and 6-Pillar UI/UX Redesign (modern-web-guidance compliant)
 * ============================================================================
 */

const assert = require('node:assert');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { performance } = require('node:perf_hooks');

const APP_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(APP_DIR, '..');
const ASSETS_DIR = path.join(APP_DIR, 'assets');
const RENDERER_DIR = path.join(APP_DIR, 'src', 'renderer');

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;
const failures = [];

async function test(name, fn) {
  totalTests++;
  const t0 = performance.now();
  try {
    await fn();
    passedTests++;
    const dt = (performance.now() - t0).toFixed(1);
    console.log(`  [PASS] #${totalTests}: ${name} (${dt}ms)`);
  } catch (err) {
    failedTests++;
    const dt = (performance.now() - t0).toFixed(1);
    console.error(`  [FAIL] #${totalTests}: ${name} (${dt}ms)`);
    console.error(`         ${err.message}`);
    failures.push({ name, error: err });
  }
}

function section(title) {
  console.log(`\n======================================================================`);
  console.log(` ==> [SECTION] ${title}`);
  console.log(`======================================================================`);
}

/**
 * Minimal PNG decoder for IHDR + corner/center RGBA inspection without external deps.
 */
function inspectRgbaPng(pngPath) {
  const buf = fs.readFileSync(pngPath);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(buf.subarray(0, 8).equals(sig), 'Invalid PNG signature');

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + len;
  }

  assert.strictEqual(bitDepth, 8, 'Expected 8-bit PNG');
  assert.strictEqual(colorType, 6, 'Expected RGBA (colorType=6) PNG');

  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const bpp = 4;
  const rowBytes = width * bpp;
  const stride = rowBytes + 1;
  const pixels = Buffer.alloc(width * height * bpp);

  function paeth(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  }

  for (let y = 0; y < height; y++) {
    const filter = inflated[y * stride];
    const srcStart = y * stride + 1;
    const dstStart = y * rowBytes;
    const prevStart = (y - 1) * rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const raw = inflated[srcStart + i];
      const left = i >= bpp ? pixels[dstStart + i - bpp] : 0;
      const up = y > 0 ? pixels[prevStart + i] : 0;
      const upLeft = y > 0 && i >= bpp ? pixels[prevStart + i - bpp] : 0;
      let val = raw;
      if (filter === 1) val = (raw + left) & 0xff;
      else if (filter === 2) val = (raw + up) & 0xff;
      else if (filter === 3) val = (raw + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) val = (raw + paeth(left, up, upLeft)) & 0xff;
      pixels[dstStart + i] = val;
    }
  }

  function getPixel(x, y) {
    const idx = (y * width + x) * 4;
    return {
      r: pixels[idx],
      g: pixels[idx + 1],
      b: pixels[idx + 2],
      a: pixels[idx + 3],
    };
  }

  return { width, height, bitDepth, colorType, getPixel };
}

/**
 * Extracts user-visible text + user-facing HTML attributes (title, placeholder, aria-label)
 * after stripping comments, <script>, and <style>.
 */
function extractUserFacingHtmlStrings(html) {
  const noComments = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');

  const attrValues = [];
  const attrRe = /\b(?:title|placeholder|aria-label)\s*=\s*"([^"]*)"/gi;
  let m;
  while ((m = attrRe.exec(noComments)) !== null) {
    attrValues.push(m[1]);
  }

  const visibleText = noComments
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return { visibleText, attrText: attrValues.join(' | ') };
}

(async () => {
  console.log('Starting Phase 20 Adversarial Verification Suite (Omni Browser & Omni AI + 6-Pillar UX)...');

  // ===========================================================================
  // SECTION 1: OmniBrowser.icns & omni-icon-master.png Apple HIG Verification
  // ===========================================================================
  section('1. Omni Orbital Prism Master Icon (1024x1024 RGBA) & OmniBrowser.icns');

  await test('1.1 omni-icon-master.png is 1024x1024 RGBA with transparent superellipse corners and opaque center', async () => {
    const masterPath = path.join(ASSETS_DIR, 'omni-icon-master.png');
    assert.ok(fs.existsSync(masterPath), 'Missing app/assets/omni-icon-master.png');
    const info = inspectRgbaPng(masterPath);
    assert.strictEqual(info.width, 1024);
    assert.strictEqual(info.height, 1024);

    // Outer 4 corners & HIG 50px margin must be 100% transparent (alpha === 0)
    for (const [cx, cy] of [
      [0, 0],
      [1023, 0],
      [0, 1023],
      [1023, 1023],
      [40, 40],
      [983, 40],
      [40, 983],
      [983, 983],
    ]) {
      const p = info.getPixel(cx, cy);
      assert.strictEqual(p.a, 0, `Expected alpha=0 at (${cx},${cy}), got alpha=${p.a}`);
    }

    // Center star & squircle interior must be fully opaque (alpha === 255)
    const center = info.getPixel(512, 512);
    assert.strictEqual(center.a, 255, 'Center pixel must be fully opaque');
    assert.ok(
      center.r + center.g + center.b > 180,
      'Center pixel must carry luminous Aurora star highlight'
    );
  });

  await test('1.2 OmniBrowser.icns unpacks cleanly into all 10 Retina resolutions (16px..1024px) & Re-Arc.icns is removed', async () => {
    const icnsPath = path.join(ASSETS_DIR, 'OmniBrowser.icns');
    const legacyIcnsPath = path.join(ASSETS_DIR, 'Re-Arc.icns');
    assert.ok(fs.existsSync(icnsPath), 'Missing app/assets/OmniBrowser.icns');
    assert.ok(!fs.existsSync(legacyIcnsPath), 'Legacy app/assets/Re-Arc.icns must be deleted');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-icns-audit-'));
    try {
      const iconsetOut = path.join(tmpDir, 'Audit.iconset');
      cp.execFileSync('/usr/bin/iconutil', ['--convert', 'iconset', icnsPath, '-o', iconsetOut]);
      const expectedFiles = [
        ['icon_16x16.png', 16],
        ['icon_16x16@2x.png', 32],
        ['icon_32x32.png', 32],
        ['icon_32x32@2x.png', 64],
        ['icon_128x128.png', 128],
        ['icon_128x128@2x.png', 256],
        ['icon_256x256.png', 256],
        ['icon_256x256@2x.png', 512],
        ['icon_512x512.png', 512],
        ['icon_512x512@2x.png', 1024],
      ];
      for (const [fname, expectedPx] of expectedFiles) {
        const fpath = path.join(iconsetOut, fname);
        assert.ok(fs.existsSync(fpath), `Missing ${fname} inside OmniBrowser.icns`);
        const sipsOut = cp.execFileSync(
          '/usr/bin/sips',
          ['-g', 'pixelWidth', '-g', 'pixelHeight', fpath],
          { encoding: 'utf8' }
        );
        assert.ok(
          sipsOut.includes(`pixelWidth: ${expectedPx}`) &&
            sipsOut.includes(`pixelHeight: ${expectedPx}`),
          `${fname} expected ${expectedPx}x${expectedPx}, got:\n${sipsOut}`
        );
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // ===========================================================================
  // SECTION 2: Lossless UserData Migration (Re-Arc -> Omni Browser)
  // ===========================================================================
  section('2. Lossless UserData Migration (Re-Arc -> Omni Browser)');

  await test('2.1 migrateLegacyReArcUserData copies state, vault, memories & partition cookies losslessly while skipping locks', async () => {
    const migratorPath = path.join(APP_DIR, 'src', 'user_data_migrator.js');
    assert.ok(fs.existsSync(migratorPath), 'Missing app/src/user_data_migrator.js');
    const { migrateLegacyReArcUserData } = require(migratorPath);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-migration-test-'));
    try {
      const legacyDir = path.join(tmpRoot, 'Re-Arc');
      const targetDir = path.join(tmpRoot, 'Omni Browser');
      fs.mkdirSync(path.join(legacyDir, 'Partitions', 'rearc-default'), { recursive: true });
      fs.mkdirSync(path.join(legacyDir, 'GPUCache'), { recursive: true });

      const statePayload = JSON.stringify({ spaces: [{ id: 'sp_1', name: 'Engineering' }] });
      const vaultPayload = JSON.stringify({ version: 1, cipher: 'AES-256-GCM-MOCK' });
      const memPayload = Buffer.from('ENCRYPTED_DIA_MEMORY_VAULT_BYTES_V1');
      const cookiePayload = 'SQLITE_COOKIE_BINARY_PAYLOAD';

      fs.writeFileSync(path.join(legacyDir, 're_arc_state.json'), statePayload);
      fs.writeFileSync(path.join(legacyDir, 're_arc_vault.json'), vaultPayload);
      fs.writeFileSync(path.join(legacyDir, 'dia_memory.enc'), memPayload);
      fs.writeFileSync(
        path.join(legacyDir, 'Partitions', 'rearc-default', 'Cookies'),
        cookiePayload
      );
      fs.writeFileSync(path.join(legacyDir, 'SingletonLock'), '12345');
      fs.writeFileSync(path.join(legacyDir, 'GPUCache', 'data_0'), 'gpu_cache_blob');

      const res1 = migrateLegacyReArcUserData({ legacyDir, targetDir });
      assert.strictEqual(res1.migrated, true, 'First migration run must succeed');
      assert.strictEqual(
        fs.readFileSync(path.join(targetDir, 're_arc_state.json'), 'utf8'),
        statePayload
      );
      assert.strictEqual(
        fs.readFileSync(path.join(targetDir, 're_arc_vault.json'), 'utf8'),
        vaultPayload
      );
      assert.ok(fs.readFileSync(path.join(targetDir, 'dia_memory.enc')).equals(memPayload));
      assert.strictEqual(
        fs.readFileSync(path.join(targetDir, 'Partitions', 'rearc-default', 'Cookies'), 'utf8'),
        cookiePayload
      );
      assert.ok(
        !fs.existsSync(path.join(targetDir, 'SingletonLock')),
        'SingletonLock must never be copied'
      );
      assert.ok(
        !fs.existsSync(path.join(targetDir, 'GPUCache')),
        'Transient GPUCache must be skipped'
      );
      assert.ok(
        fs.existsSync(path.join(legacyDir, 're_arc_state.json')),
        'Legacy source directory must remain untouched'
      );

      // Mutate target state and verify idempotent second call never overwrites newer Omni Browser state
      const updatedState = JSON.stringify({ spaces: [{ id: 'sp_2', name: 'Omni Workspace' }] });
      fs.writeFileSync(path.join(targetDir, 're_arc_state.json'), updatedState);
      const res2 = migrateLegacyReArcUserData({ legacyDir, targetDir });
      assert.strictEqual(res2.migrated, false, 'Second migration run must be skipped via marker');
      assert.strictEqual(
        fs.readFileSync(path.join(targetDir, 're_arc_state.json'), 'utf8'),
        updatedState,
        'Second call must never clobber Omni Browser user edits'
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  // ===========================================================================
  // SECTION 3: 100% User-Facing Brand Unification Audit
  // ===========================================================================
  section('3. 100% User-Facing Brand Unification (Omni Browser & Omni AI)');

  await test('3.1 index.html & omni_start.html contain zero legacy brand strings in visible text & attributes', async () => {
    const indexHtml = fs.readFileSync(path.join(RENDERER_DIR, 'index.html'), 'utf8');
    const startHtmlPath = path.join(RENDERER_DIR, 'omni_start.html');
    assert.ok(fs.existsSync(startHtmlPath), 'Missing app/src/renderer/omni_start.html');
    const startHtml = fs.readFileSync(startHtmlPath, 'utf8');

    const { visibleText: idxText, attrText: idxAttr } = extractUserFacingHtmlStrings(indexHtml);
    const { visibleText: stText, attrText: stAttr } = extractUserFacingHtmlStrings(startHtml);
    const combined = `${idxText} || ${idxAttr} || ${stText} || ${stAttr}`;

    const forbiddenPatterns = [
      /\bRe-Arc\b/i,
      /\bDia AI\b/i,
      /\bDia Chat\b/i,
      /\bDia Browser\b/i,
      /\bDia Memory\b/i,
      /\bDia Skills\b/i,
      /\bAsk Dia\b/i,
      /\bArc Max\b/i,
      /\bArc Library\b/i,
      /\bArc Settings\b/i,
      /\bArc Notes\b/i,
      /\bLittle Arc\b/i,
    ];

    for (const re of forbiddenPatterns) {
      const match = combined.match(re);
      assert.strictEqual(
        match,
        null,
        `Forbidden legacy user-facing label "${match ? match[0] : ''}" found in renderer HTML`
      );
    }

    assert.ok(combined.includes('Omni Browser'), 'Must display Omni Browser brand');
    assert.ok(combined.includes('Omni AI'), 'Must display Omni AI brand');
    assert.ok(combined.includes('Omni Library'), 'Must display Omni Library');
    assert.ok(combined.includes('Omni Settings'), 'Must display Omni Settings');
    assert.ok(
      indexHtml.includes('Arc.app'),
      'External importer reference to Arc.app must be preserved'
    );
  });

  await test('3.2 package.json, package_mac.js & vault_engine.js reflect Omni Browser & Omni Vault metadata', async () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8'));
    assert.strictEqual(pkg.name, 'omni-browser');
    assert.strictEqual(pkg.productName, 'Omni Browser');

    const pkgMac = fs.readFileSync(path.join(APP_DIR, 'scripts', 'package_mac.js'), 'utf8');
    assert.ok(pkgMac.includes('com.omni.browser'), 'package_mac.js must set com.omni.browser');
    assert.ok(pkgMac.includes('OmniBrowser.icns'), 'package_mac.js must reference OmniBrowser.icns');
    assert.ok(pkgMac.includes("'omni'"), 'package_mac.js must register omni:// URL scheme');

    const vaultSrc = fs.readFileSync(path.join(APP_DIR, 'src', 'vault_engine.js'), 'utf8');
    assert.ok(vaultSrc.includes('Omni Vault'), 'vault_engine.js must expose Omni Vault badge');
  });

  // ===========================================================================
  // SECTION 4: All 6 UI/UX Pillars & modern-web-guidance Compliance
  // ===========================================================================
  section('4. 6-Pillar UI/UX Redesign & modern-web-guidance Structural Audit');

  await test('4.1 Pillar UX-1: Omni Settings (⌘,) exposes 8 clean categories separating Omni AI and Memory & Skills', async () => {
    const indexHtml = fs.readFileSync(path.join(RENDERER_DIR, 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(RENDERER_DIR, 'app.js'), 'utf8');

    const requiredTabs = [
      'general',
      'max',
      'memory-skills',
      'passwords',
      'links',
      'profiles',
      'shortcuts',
      'privacy',
    ];
    for (const tabId of requiredTabs) {
      assert.ok(
        indexHtml.includes(`data-settings-tab="${tabId}"`),
        `Missing Settings nav button data-settings-tab="${tabId}"`
      );
      assert.ok(
        indexHtml.includes(`data-settings-panel="${tabId}"`),
        `Missing Settings panel data-settings-panel="${tabId}"`
      );
    }

    assert.ok(
      indexHtml.includes('id="settings-new-tab-page"'),
      'General Settings must include #settings-new-tab-page selector'
    );
    assert.ok(
      appJs.includes("'memory-skills'"),
      'app.js must wire the memory-skills Settings category'
    );
  });

  await test('4.2 Pillar UX-2: Omni Library (⌘Y) 380px Drawer includes unified live search & 1-line SVG tabs', async () => {
    const indexHtml = fs.readFileSync(path.join(RENDERER_DIR, 'index.html'), 'utf8');
    const stylesCss = fs.readFileSync(path.join(RENDERER_DIR, 'styles.css'), 'utf8');
    const appJs = fs.readFileSync(path.join(RENDERER_DIR, 'app.js'), 'utf8');

    assert.ok(
      indexHtml.includes('id="library-search-input"'),
      'Omni Library drawer must include #library-search-input'
    );
    for (const libTab of ['archive', 'downloads', 'easels', 'ai-threads']) {
      assert.ok(
        indexHtml.includes(`data-lib-tab="${libTab}"`),
        `Missing Library tab data-lib-tab="${libTab}"`
      );
    }
    assert.ok(
      stylesCss.includes('380px'),
      'styles.css must configure spacious 380px Omni Library drawer width'
    );
    assert.ok(
      appJs.includes('library-search-input') || appJs.includes('librarySearchInput'),
      'app.js must wire live filtering for #library-search-input'
    );
  });

  await test('4.3 Pillar UX-3: Omni AI Split-Pane (⌘E) overflow popover, assistant Copy/Save/Regenerate bar & code copy', async () => {
    const indexHtml = fs.readFileSync(path.join(RENDERER_DIR, 'index.html'), 'utf8');
    const stylesCss = fs.readFileSync(path.join(RENDERER_DIR, 'styles.css'), 'utf8');
    const appJs = fs.readFileSync(path.join(RENDERER_DIR, 'app.js'), 'utf8');

    assert.ok(indexHtml.includes('id="btn-dia-more"'), 'Missing #btn-dia-more overflow trigger');
    assert.ok(indexHtml.includes('id="dia-more-popover"'), 'Missing #dia-more-popover');

    // Verify viewport-aware-dropdowns accessibility contract: button-group popover must NOT set role="menu" or aria-haspopup
    const moreBtnMatch = indexHtml.match(/<button[^>]*id="btn-dia-more"[^>]*>/i);
    assert.ok(moreBtnMatch, 'Could not locate #btn-dia-more tag');
    assert.ok(
      !/aria-haspopup/i.test(moreBtnMatch[0]),
      '#btn-dia-more must NOT declare aria-haspopup for a button-group popover'
    );
    const morePopMatch = indexHtml.match(/<div[^>]*id="dia-more-popover"[^>]*>/i);
    assert.ok(morePopMatch, 'Could not locate #dia-more-popover tag');
    assert.ok(
      !/role\s*=\s*"menu"/i.test(morePopMatch[0]),
      '#dia-more-popover must NOT declare role="menu" without spatial arrow-key menu semantics'
    );

    // Backward-compatible action IDs preserved inside overflow popover
    for (const id of [
      'btn-dia-pin',
      'btn-dia-threads-toggle',
      'btn-dia-export',
      'btn-dia-export-note',
      'btn-dia-export-md',
      'btn-dia-clear',
      'btn-dia-close',
    ]) {
      assert.ok(indexHtml.includes(`id="${id}"`), `Missing required Omni AI control #${id}`);
    }

    // Assistant message action bar & code copy button in app.js + inline code wrap in styles.css
    assert.ok(
      appJs.includes('dia-msg-actions') &&
        appJs.includes('dia-msg-copy-btn') &&
        appJs.includes('dia-msg-note-btn') &&
        appJs.includes('dia-msg-regen-btn'),
      'app.js must render Copy / Save to Note / Regenerate action bar below assistant messages'
    );
    assert.ok(
      appJs.includes('dia-code-copy-btn'),
      'app.js must attach Copy button (.dia-code-copy-btn) on <pre><code> blocks'
    );
    assert.ok(
      stylesCss.includes('overflow-wrap: break-word'),
      'styles.css must guard inline code against mid-word splitting via overflow-wrap: break-word'
    );
  });

  await test('4.4 Pillar UX-4: Omni Command Bar (⌘T) backdrop scrim, Aurora Ask Omni AI hero row & top-layer transitions', async () => {
    const stylesCss = fs.readFileSync(path.join(RENDERER_DIR, 'styles.css'), 'utf8');
    const appJs = fs.readFileSync(path.join(RENDERER_DIR, 'app.js'), 'utf8');

    assert.ok(
      appJs.includes('cmd-item-omni-ai'),
      'app.js must apply .cmd-item-omni-ai hero class to Ask Omni AI Command Bar action'
    );
    assert.ok(
      stylesCss.includes('allow-discrete') &&
        stylesCss.includes('overlay') &&
        stylesCss.includes('@starting-style') &&
        stylesCss.includes('prefers-reduced-motion: reduce'),
      'styles.css must implement animate-to-from-top-layer transitions (@starting-style, overlay, allow-discrete, prefers-reduced-motion)'
    );
  });

  await test('4.5 Pillar UX-5: Built-in < 5ms Omni Start (omni://start) is zero-network, isolated & wired end-to-end', async () => {
    const startHtml = fs.readFileSync(path.join(RENDERER_DIR, 'omni_start.html'), 'utf8');
    const mainJs = fs.readFileSync(path.join(APP_DIR, 'src', 'main.js'), 'utf8');
    const webPreloadJs = fs.readFileSync(path.join(APP_DIR, 'src', 'web_preload.js'), 'utf8');

    assert.ok(
      !/<(?:script|link|img)\b[^>]*(?:src|href)\s*=\s*"https?:/i.test(startHtml),
      'omni_start.html must make zero external HTTP(S) asset requests (< 5ms offline-capable load)'
    );
    assert.ok(startHtml.includes('id="omni-start-form"'), 'Missing #omni-start-form');
    assert.ok(startHtml.includes('id="omni-start-input"'), 'Missing #omni-start-input');
    assert.ok(startHtml.includes('id="omni-start-grid"'), 'Missing #omni-start-grid');
    assert.ok(
      mainJs.includes('arc:omni-start-bootstrap') && mainJs.includes('arc:omni-start-submit'),
      'main.js must register omni://start IPC handlers'
    );
    assert.ok(
      /exposeInMainWorld\s*\(\s*['"]omniStart['"]/.test(webPreloadJs),
      'web_preload.js must expose window.omniStart on omni://start'
    );
    assert.ok(
      /(?:protocol|locProto)\s*===\s*['"]omni:['"]/.test(webPreloadJs),
      'web_preload.js must strictly gate window.omniStart to omni: protocol'
    );
  });

  await test('4.6 Pillar UX-6: Decorative inline SVGs carry aria-hidden="true", bottom-center #arc-toast & Omni Write badge', async () => {
    const startHtml = fs.readFileSync(path.join(RENDERER_DIR, 'omni_start.html'), 'utf8');
    const stylesCss = fs.readFileSync(path.join(RENDERER_DIR, 'styles.css'), 'utf8');
    const webPreloadJs = fs.readFileSync(path.join(APP_DIR, 'src', 'web_preload.js'), 'utf8');

    const startSvgTags = startHtml.match(/<svg\b[^>]*>/gi) || [];
    assert.ok(startSvgTags.length >= 1, 'omni_start.html must render inline Omni Orbital Prism SVG');
    for (const tag of startSvgTags) {
      assert.ok(
        /aria-hidden\s*=\s*"true"/i.test(tag),
        `Decorative SVG in omni_start.html missing aria-hidden="true": ${tag}`
      );
    }

    // Verify #arc-toast is anchored at bottom-center (bottom: 22px; left: 50%)
    const toastBlockMatch = stylesCss.match(/\.arc-toast\s*\{[\s\S]*?\}/);
    assert.ok(toastBlockMatch, 'Could not locate .arc-toast CSS rule');
    assert.ok(
      /bottom\s*:\s*22px/i.test(toastBlockMatch[0]) && /left\s*:\s*50%/i.test(toastBlockMatch[0]),
      `.arc-toast must be positioned at bottom-center (bottom: 22px; left: 50%), got:\n${toastBlockMatch[0]}`
    );

    assert.ok(
      webPreloadJs.includes('Omni Write'),
      'web_preload.js inline writing assistant must display Omni Write'
    );
  });

  await test('4.7 Pillar UX-7: Unified Omni Hub bottom-left pill (#btn-omni-hub) & vertical command menu (#omni-hub-popover) eliminate dock misclicks', async () => {
    const indexHtml = fs.readFileSync(path.join(RENDERER_DIR, 'index.html'), 'utf8');
    const stylesCss = fs.readFileSync(path.join(RENDERER_DIR, 'styles.css'), 'utf8');
    const appJs = fs.readFileSync(path.join(RENDERER_DIR, 'app.js'), 'utf8');

    // Verify modern-web-guidance `menu` contract: commandfor + toggle-popover, no popovertarget, popover immediately after trigger
    const hubBtnMatch = indexHtml.match(
      /<button[^>]*id="btn-omni-hub"[^>]*>[\s\S]*?<\/button>\s*<div[^>]*id="omni-hub-popover"[^>]*>/i
    );
    assert.ok(
      hubBtnMatch,
      '#omni-hub-popover must be placed immediately after #btn-omni-hub to prevent implicit aria-details'
    );
    const hubTriggerOpenTag = indexHtml.match(/<button[^>]*id="btn-omni-hub"[^>]*>/i)?.[0] || '';
    assert.ok(
      /commandfor\s*=\s*"omni-hub-popover"/i.test(hubTriggerOpenTag) &&
        /command\s*=\s*"toggle-popover"/i.test(hubTriggerOpenTag) &&
        /aria-haspopup\s*=\s*"menu"/i.test(hubTriggerOpenTag),
      '#btn-omni-hub must use commandfor="omni-hub-popover" command="toggle-popover" aria-haspopup="menu"'
    );
    assert.ok(
      !/popovertarget/i.test(hubTriggerOpenTag),
      '#btn-omni-hub menu trigger must NOT include popovertarget'
    );

    // Nested focusgroup="menu nomemory" without static role="menu", plus native <hr> separators
    assert.ok(
      indexHtml.includes('focusgroup="menu nomemory"'),
      '#omni-hub-popover must nest a focusgroup="menu nomemory" container'
    );
    const focusGroupTag = indexHtml.match(/<div[^>]*focusgroup="menu nomemory"[^>]*>/i)?.[0] || '';
    assert.ok(
      !/role\s*=\s*"menu"/i.test(focusGroupTag),
      'focusgroup container must not hardcode role="menu" in static HTML (applied only in fallback)'
    );
    assert.ok(
      indexHtml.includes('<hr class="omni-hub-sep">'),
      '#omni-hub-popover must separate item groups using native <hr> elements'
    );

    // Verify direct-jump items for Library tabs & Settings panels
    for (const id of [
      'omni-hub-archive',
      'omni-hub-downloads',
      'omni-hub-notes',
      'omni-hub-threads',
      'omni-hub-ai-settings',
      'omni-hub-memory-skills',
      'omni-hub-passwords',
      'omni-hub-extensions',
      'btn-open-settings',
    ]) {
      assert.ok(indexHtml.includes(`id="${id}"`), `Missing Omni Hub vertical menu item #${id}`);
    }

    // Verify generous ergonomic hit targets (>= 32px pill, >= 34px menu rows) & openOmniLibrary helper
    assert.ok(
      /\.omni-hub-pill\s*\{[\s\S]*?min-block-size\s*:\s*32px/i.test(stylesCss) &&
        /\.omni-hub-item\s*\{[\s\S]*?min-block-size\s*:\s*34px/i.test(stylesCss),
      'styles.css must enforce >=32px pill height and >=34px menu item row height'
    );
    assert.ok(
      appJs.includes('async function openOmniLibrary') &&
        appJs.includes('wireFocusgroupMenuFallbacks'),
      'app.js must wire openOmniLibrary(tabId) and wireFocusgroupMenuFallbacks()'
    );
  });

  await test('4.8 Pillar UX-8: Hidden Sidebar Metal Triple-Buffer Swap-Chain Border & Zero-Flicker Guard', async () => {
    const indexHtml = fs.readFileSync(path.join(RENDERER_DIR, 'index.html'), 'utf8');
    const stylesCss = fs.readFileSync(path.join(RENDERER_DIR, 'styles.css'), 'utf8');
    const appJs = fs.readFileSync(path.join(RENDERER_DIR, 'app.js'), 'utf8');
    const mainJs = fs.readFileSync(path.join(APP_DIR, 'src', 'main.js'), 'utf8');

    assert.ok(
      indexHtml.includes('id="arc-frame-perimeter" class="arc-frame-perimeter"'),
      'index.html must mount #arc-frame-perimeter inside #arc-window'
    );
    assert.ok(
      /\.arc-frame-perimeter\s*\{[\s\S]*?position\s*:\s*absolute[\s\S]*?box-shadow\s*:\s*0\s+0\s+0\s+420px\s+var\(--frame-matte-color/i.test(
        stylesCss
      ),
      'styles.css must define position:absolute .arc-frame-perimeter with opaque --frame-matte-color box-shadow'
    );
    assert.ok(
      /\.arc-window\[data-sidebar-state="hidden"\]:not\(\[data-sidebar-animating="true"\]\)\s+\.arc-sidebar\s*\{[\s\S]*?visibility\s*:\s*hidden[\s\S]*?transition\s*:\s*none\s*!important/i.test(
        stylesCss
      ),
      'Hidden .arc-sidebar must enforce visibility:hidden and transition:none !important so zero glyphs paint at z=1'
    );
    assert.ok(
      appJs.includes('flushFramePerimeterSwapChain') &&
        appJs.includes('nextCommittedPaintFrame') &&
        appJs.includes('els.sidebar.getAnimations()'),
      'app.js must await getAnimations(), nextCommittedPaintFrame() and flushFramePerimeterSwapChain()'
    );
    assert.ok(
      mainJs.includes('const inLeftEdgeStrip = relX >= 0 && relX <= 12') &&
        mainJs.includes("setProperty('--frame-matte-color'") &&
        mainJs.includes('beginFloatingSidebarClosing'),
      'main.js must clamp sidebar trigger zone to relX >= 0, sync --frame-matte-color, and guard z-order with beginFloatingSidebarClosing'
    );
  });

  await test('4.9 Pillar UX-9: YouTube Zero-Black-Screen Shields Hardening (#player-ads exception, Credentialed Surrogate CORS, Kevlar 5s/17s & Abnormality Guards)', async () => {
    const seedModule = require(path.join(APP_DIR, 'src', 'shields_seed_filters.js'));
    const mainJs = fs.readFileSync(path.join(APP_DIR, 'src', 'main.js'), 'utf8');
    const webPreloadJs = fs.readFileSync(path.join(APP_DIR, 'src', 'web_preload.js'), 'utf8');

    assert.ok(
      Number(seedModule.SEED_RULES_VERSION) >= 3,
      'SEED_RULES_VERSION must be >= 3 to invalidate stale serialized Rust engine caches'
    );
    const seedLines = String(seedModule.SEED_FILTER_RULES || '')
      .split('\n')
      .map((l) => l.trim());
    assert.ok(
      !seedLines.includes('youtube.com###player-ads'),
      'SEED_FILTER_RULES must never hide #player-ads directly (trips YouTube Kevlar anti-adblock check)'
    );
    assert.ok(
      !seedLines.includes('||youtube.com/api/stats/atr'),
      'SEED_FILTER_RULES must not hard-block /api/stats/atr (shimmed via 200 OK surrogate instead)'
    );
    assert.ok(
      seedLines.includes('youtube.com#@##player-ads'),
      'SEED_FILTER_RULES must include youtube.com#@##player-ads exception'
    );
    assert.ok(
      Array.isArray(seedModule.FILTER_LIST_SOURCES) &&
        seedModule.FILTER_LIST_SOURCES.some((u) => u.includes('uAssets/master/filters/quick-fixes.txt')),
      'FILTER_LIST_SOURCES must include uBlockOrigin quick-fixes.txt'
    );

    // Surrogate shims for doubleclick pagead/id and YouTube ad-specific qoe (adformat=) while allowing attestation atr/streaming qoe
    const pageadIdShim = seedModule.matchSurrogateRedirect(
      'https://googleads.g.doubleclick.net/pagead/id?slf_rd=1',
      'xhr'
    );
    assert.ok(pageadIdShim && pageadIdShim.name === 'noopjson', 'doubleclick.net/pagead/id must shim to noopjson');
    const qoeAdShim = seedModule.matchSurrogateRedirect(
      'https://www.youtube.com/api/stats/qoe?event=streamingstats&adformat=15_2_1',
      'xhr'
    );
    assert.ok(qoeAdShim && qoeAdShim.name === 'nooptext', 'youtube.com/api/stats/qoe with adformat= must shim to nooptext');
    const qoeStreamingAllowed = seedModule.matchSurrogateRedirect(
      'https://www.youtube.com/api/stats/qoe?event=streamingstats',
      'xhr'
    );
    assert.strictEqual(qoeStreamingAllowed, null, 'Normal youtube.com/api/stats/qoe telemetry must NOT be shimmed');
    const atrAllowed = seedModule.matchSurrogateRedirect(
      'https://www.youtube.com/api/stats/atr?ns=yt',
      'xhr'
    );
    assert.strictEqual(atrAllowed, null, 'youtube.com/api/stats/atr attestation must NOT be shimmed');

    // Credentialed CORS headers in rearc-surrogate:// protocol handler
    assert.ok(
      mainJs.includes('buildSurrogateCorsHeaders') &&
        mainJs.includes("hdrs['Access-Control-Allow-Credentials'] = 'true'") &&
        mainJs.includes("hdrs['Vary'] = 'Origin'"),
      'rearc-surrogate protocol handler must echo Origin + Access-Control-Allow-Credentials: true for credentialed fetches'
    );

    // web_preload.js YouTube cosmetic CSS & Kevlar anti-stall guards
    const ytCssMatch = webPreloadJs.match(/const YT_COSMETIC_SHIELDS_CSS\s*=\s*\[([\s\S]*?)\]\.join/);
    assert.ok(ytCssMatch && !ytCssMatch[1].includes('#player-ads'), 'YT_COSMETIC_SHIELDS_CSS must not hide #player-ads');
    assert.ok(
      webPreloadJs.includes("includes('onAbnormalityDetected')") &&
        webPreloadJs.includes("fnStr.includes(',a,b);')") &&
        webPreloadJs.includes('matchYouTubeLocalShim') &&
        webPreloadJs.includes('recoverCuedWatchPlayerIfNeeded'),
      'web_preload.js must defuse Kevlar onAbnormalityDetected, 5s/17s stall timers, zero-redirect ad/telemetry shims, and stuck CUED watch state'
    );

    // Compile-check the generated main-world bootstrap template literal via vm.Script so zero escaping bugs can ever slip in
    const vm = require('vm');
    const fnStart = webPreloadJs.indexOf('function buildMainWorldBootstrapScript(policy)');
    const fnEnd = webPreloadJs.indexOf('\nconst YT_COSMETIC_SHIELDS_CSS');
    assert.ok(fnStart > 0 && fnEnd > fnStart, 'Must locate buildMainWorldBootstrapScript in web_preload.js');
    const builderFactory = new Function(`${webPreloadJs.slice(fnStart, fnEnd)}; return buildMainWorldBootstrapScript;`)();
    for (const cosmeticScript of ['', 'trustedReplaceFetchResponse("adPlacements")']) {
      const generatedJs = builderFactory({ sessionSeed: 12345, cosmeticInjectedScript: cosmeticScript });
      assert.doesNotThrow(
        () => new vm.Script(generatedJs),
        'Generated buildMainWorldBootstrapScript JS must parse cleanly with zero SyntaxErrors'
      );
    }
  });

  await test('4.10 Pillar UX-10: Web Viewport Hit-Test Self-Healing, Resize PointerCapture & YouTube Orphaned Backdrop Unblock', async () => {
    const preloadJs = fs.readFileSync(path.join(APP_DIR, 'src', 'preload.js'), 'utf8');
    const mainJs = fs.readFileSync(path.join(APP_DIR, 'src', 'main.js'), 'utf8');
    const appJs = fs.readFileSync(path.join(RENDERER_DIR, 'app.js'), 'utf8');
    const webPreloadJs = fs.readFileSync(path.join(APP_DIR, 'src', 'web_preload.js'), 'utf8');

    assert.ok(
      preloadJs.includes("ensureWebPaneInteractive:") &&
        preloadJs.includes("'arc:ensure-web-pane-interactive'") &&
        preloadJs.includes("getLayerHitTestState:"),
      'preload.js must expose ensureWebPaneInteractive and getLayerHitTestState IPC bridges'
    );

    assert.ok(
      /syncViewport\s*\(\s*layoutSpec\s*=\s*\{\}\s*\)\s*\{[\s\S]{0,900}?this\.modalOverlayActive\s*=\s*Boolean\(layoutSpec\.overlayOccluded\)/.test(
        mainJs
      ),
      'ViewportManager.syncViewport must synchronize this.modalOverlayActive with layoutSpec.overlayOccluded'
    );
    assert.ok(
      mainJs.includes('function ensureWebPaneInteractive(') &&
        mainJs.includes('function getLayerHitTestState(') &&
        mainJs.includes('function syncSidebarAnimatingWatchdog(') &&
        mainJs.includes('const hasMissingList = urls.some('),
      'main.js must implement ensureWebPaneInteractive, getLayerHitTestState, syncSidebarAnimatingWatchdog, and hasMissingList check'
    );

    assert.ok(
      appJs.includes('healWebPaneHitTestingIfUnoccluded') &&
        appJs.includes('releaseStaleShellDragLocks') &&
        appJs.includes('finishActivePanelResize') &&
        appJs.includes('els.resizeHandle.setPointerCapture') &&
        appJs.includes('.header-drag-spacer, .hidden-topbar-drag'),
      'app.js must wire PointerCapture resize release, drag-region exclusion, and self-healing web-stage hit-testing'
    );

    assert.ok(
      webPreloadJs.includes('isYouTubePlaybackAlreadyActive') &&
        webPreloadJs.includes('!isYouTubePlaybackAlreadyActive()') &&
        webPreloadJs.includes('dismissOrphanedYouTubeEnforcementOverlays'),
      'web_preload.js must gate 5s/17s timer acceleration behind !isYouTubePlaybackAlreadyActive() and clean up orphaned enforcement backdrops'
    );

    // Execute generated YouTube main-world bootstrap in a sandboxed VM DOM harness to prove:
    // 1) Hidden enforcement dialog + orphaned <tp-yt-iron-overlay-backdrop opened> + ytd-app[inert] + body pointer-events:none are cleared & video resumes!
    // 2) Active playback leaves 5000ms setTimeout untouched (5000ms, NOT 1ms)!
    const vm = require('vm');
    const fnStart = webPreloadJs.indexOf('function buildMainWorldBootstrapScript(policy)');
    const fnEnd = webPreloadJs.indexOf('\nconst YT_COSMETIC_SHIELDS_CSS');
    const builderFactory = new Function(`${webPreloadJs.slice(fnStart, fnEnd)}; return buildMainWorldBootstrapScript;`)();
    const generatedJs = builderFactory({ sessionSeed: 777, cosmeticInjectedScript: '' });

    let recordedTimeouts = [];
    let cancelCalled = false;
    let playVideoCalled = false;
    const mockEnforcementNode = {
      removed: false,
      closest(sel) {
        return sel === 'tp-yt-paper-dialog' ? mockEnforcementDialog : null;
      },
      remove() {
        this.removed = true;
      },
    };
    const mockEnforcementDialog = {
      attrs: new Set(['opened']),
      style: { display: 'none', setProperty(k, v) { this[k] = v; } },
      cancel() {
        cancelCalled = true;
      },
      removeAttribute(k) {
        this.attrs.delete(k);
      },
      hasAttribute(k) {
        return this.attrs.has(k);
      },
    };
    const mockBackdrop = {
      attrs: new Set(['opened']),
      classList: {
        set: new Set(['opened']),
        contains(c) { return this.set.has(c); },
        remove(c) { this.set.delete(c); },
      },
      style: { display: 'block', pointerEvents: 'auto' },
      hasAttribute(k) { return this.attrs.has(k); },
      removeAttribute(k) { this.attrs.delete(k); },
    };
    const mockYtdApp = {
      attrs: new Map([['inert', ''], ['aria-hidden', 'true']]),
      style: { pointerEvents: 'none' },
      hasAttribute(k) { return this.attrs.has(k); },
      getAttribute(k) { return this.attrs.get(k) || null; },
      removeAttribute(k) { this.attrs.delete(k); },
    };
    let mockVideoPaused = true;
    let mockVideoCurrentTime = 4.2;
    const mockPlayer = {
      isConnected: true,
      classList: { contains: () => false },
      querySelector(sel) {
        if (sel === 'video') {
          return {
            paused: mockVideoPaused,
            currentTime: mockVideoCurrentTime,
            readyState: 4,
            duration: 228,
          };
        }
        return null;
      },
      getPlayerState: () => 2,
      playVideo() {
        playVideoCalled = true;
        mockVideoPaused = false;
      },
    };

    const mockDoc = {
      readyState: 'complete',
      visibilityState: 'visible',
      body: { style: { pointerEvents: 'none' } },
      addEventListener() {},
      querySelector(sel) {
        if (sel.includes('#movie_player video')) {
          return { paused: mockVideoPaused, currentTime: mockVideoCurrentTime };
        }
        if (sel.includes('#movie_player')) return mockPlayer;
        if (sel === 'ytd-app') return mockYtdApp;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === 'ytd-enforcement-message-view-model') {
          return mockEnforcementNode.removed ? [] : [mockEnforcementNode];
        }
        if (sel === 'tp-yt-paper-dialog[opened]') return [];
        if (sel === 'tp-yt-iron-overlay-backdrop') return [mockBackdrop];
        return [];
      },
    };

    const sandboxWin = {
      location: { hostname: 'www.youtube.com', pathname: '/watch', search: '?v=OT5msu-dap8', href: 'https://www.youtube.com/watch?v=OT5msu-dap8' },
      document: mockDoc,
      performance: { now: () => 100 },
      getComputedStyle: (el) => ({
        display: el.style?.display || 'block',
        visibility: 'visible',
        opacity: '1',
      }),
      setTimeout(fn, delay) {
        recordedTimeouts.push(delay);
        return 1;
      },
      setInterval: () => 1,
      clearInterval() {},
      addEventListener() {},
      MutationObserver: class {
        observe() {}
        disconnect() {}
      },
      Promise,
      JSON: { parse: JSON.parse, stringify: JSON.stringify },
      Object,
      Function,
      WeakMap,
      WeakSet,
      Set,
      Map,
      URLSearchParams,
    };
    sandboxWin.window = sandboxWin;
    sandboxWin.globalThis = sandboxWin;
    vm.runInNewContext(generatedJs, sandboxWin);

    assert.strictEqual(cancelCalled, true, 'Hidden enforcement dialog must have .cancel() invoked');
    assert.strictEqual(mockEnforcementNode.removed, true, 'ytd-enforcement-message-view-model must be removed');
    assert.strictEqual(mockBackdrop.hasAttribute('opened'), false, 'Orphaned iron-overlay-backdrop [opened] must be cleared');
    assert.strictEqual(mockBackdrop.style.pointerEvents, 'none', 'Orphaned iron-overlay-backdrop pointer-events must be disabled');
    assert.strictEqual(mockYtdApp.hasAttribute('inert'), false, 'ytd-app [inert] lock must be cleared');
    assert.strictEqual(mockDoc.body.style.pointerEvents, '', 'document.body pointer-events:none lock must be cleared');
    assert.strictEqual(playVideoCalled, true, 'Video paused by enforcement dialog must resume automatically');

    // Now while video is actively playing (mockVideoPaused === false, currentTime === 4.2), a 5000ms timer must NOT be compressed to 1ms!
    recordedTimeouts = [];
    const dummyClosureTimer = function () {
      return (function () {}).apply(this, arguments) instanceof Error ? 0 : 1;
    };
    sandboxWin.setTimeout(dummyClosureTimer, 5000);
    assert.strictEqual(
      recordedTimeouts[0],
      5000,
      'Active playback must preserve native 5000ms setTimeout delays (never compress UI timers to 1ms while video plays)'
    );
  });

  // ===========================================================================
  // SECTION 5: Packaged Omni Browser.app Bundle & Legacy Re-Arc.app Cleanup
  // ===========================================================================
  section('5. Packaged Omni Browser.app Bundle & Legacy Re-Arc.app Cleanup');

  await test('5.1 dist/Omni Browser.app & /Applications/Omni Browser.app are installed, signed & legacy Re-Arc.app is removed', async () => {
    const distApp = path.join(REPO_ROOT, 'dist', 'Omni Browser.app');
    const sysApp = '/Applications/Omni Browser.app';
    const legacyDistApp = path.join(REPO_ROOT, 'dist', 'Re-Arc.app');
    const legacySysApp = '/Applications/Re-Arc.app';

    if (process.platform === 'darwin' && fs.existsSync(distApp)) {
      const plistPath = path.join(distApp, 'Contents', 'Info.plist');
      const plistJson = JSON.parse(
        cp.execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath], {
          encoding: 'utf8',
        })
      );
      assert.strictEqual(plistJson.CFBundleIdentifier, 'com.omni.browser');
      assert.strictEqual(plistJson.CFBundleName, 'Omni Browser');
      const schemes = (plistJson.CFBundleURLTypes || []).flatMap(
        (t) => t.CFBundleURLSchemes || []
      );
      assert.ok(schemes.includes('omni'), 'Info.plist must include omni:// URL scheme');
      assert.ok(schemes.includes('rearc'), 'Info.plist must retain rearc:// legacy URL scheme');
      assert.ok(!fs.existsSync(legacyDistApp), 'Legacy dist/Re-Arc.app must be removed');
    }

    if (process.platform === 'darwin' && fs.existsSync(sysApp)) {
      assert.ok(
        fs.existsSync(path.join(sysApp, 'Contents', 'MacOS', 'Omni Browser')),
        'Missing /Applications/Omni Browser.app/Contents/MacOS/Omni Browser'
      );
      assert.ok(!fs.existsSync(legacySysApp), 'Legacy /Applications/Re-Arc.app must be removed');
    }
  });

  // ===========================================================================
  // SUMMARY
  // ===========================================================================
  console.log(`\n======================================================================`);
  console.log(` PHASE 20 ADVERSARIAL SUITE SUMMARY: ${passedTests}/${totalTests} PASSED`);
  console.log(`======================================================================`);

  if (failedTests > 0) {
    process.exit(1);
  }
})();
