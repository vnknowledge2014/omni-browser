'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
const preloadJs = fs.readFileSync(path.join(ROOT, 'app/src/preload.js'), 'utf8');
const bridgeJs = fs.readFileSync(
  path.join(ROOT, 'src/brave/components/omni_shell/resources/chrome_omni_bridge.js'),
  'utf8'
);
const stylesCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/styles.css'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'app/src/renderer/app.js'), 'utf8');
const startHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/omni_start.html'), 'utf8');
const webPreloadJs = fs.readFileSync(path.join(ROOT, 'app/src/web_preload.js'), 'utf8');
const workspaceMgrJs = fs.readFileSync(path.join(ROOT, 'app/src/workspace_window_manager.js'), 'utf8');
const privateTorJs = fs.readFileSync(path.join(ROOT, 'app/src/private_tor_manager.js'), 'utf8');
const migrator = require(path.join(ROOT, 'app/src/browser_migrator.js'));

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    console.error(`  FAIL: ${name}\n   `, err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

console.log('Running Smooth UI, 4-Corner Frame, Multi-Browser Importer & Zen/Arc Welcome Studio tests...');

// 1. No Electric Blue Flash (#AARRGGBB bug), No Whole-Browser Load Flicker & Missing Adblock IPC Handlers Fixed
test('WebContentsView uses 6-digit opaque neutral canvas (ZERO #rrggbbff -> #AARRGGBB electric blue)', () => {
  for (const [label, src] of [
    ['main.js', mainJs],
    ['web_preload.js', webPreloadJs],
    ['workspace_window_manager.js', workspaceMgrJs],
    ['private_tor_manager.js', privateTorJs],
  ]) {
    const bad8DigitOpaque = src.match(/setBackgroundColor\(\s*['"]#[0-9a-fA-F]{6}ff['"]\s*\)/g) || [];
    assert.strictEqual(
      bad8DigitOpaque.length,
      0,
      `${label} must NEVER pass 8-digit #rrggbbff to Electron setBackgroundColor (parsed as #AARRGGBB electric blue): ${bad8DigitOpaque.join(', ')}`
    );
  }
  assert.ok(!mainJs.includes("'#1c223bff'"), 'main.js must not hardcode saturated blue #1c223bff');
  assert.ok(mainJs.includes("activeSpaceForBg?.theme?.mode === 'light' ? '#f8f9fb' : '#14151b'"));
  assert.ok(webPreloadJs.includes(':where(html){background-color:#ffffff;}'), 'Transparent-root light pages (Hacker News) must receive zero-specificity white canvas');
  assert.ok(stylesCss.includes('background: #14151b;'), '.web-pane-card must default to neutral dark canvas');
  assert.ok(stylesCss.includes('background: #f8f9fb;'), '.web-pane-card light mode must use neutral light canvas');
  assert.ok(stylesCss.includes('html[data-shell-layer="top"]:not([data-shell-on-top="false"]) .arc-window'), 'shellUiView at z=1 must paint opaque surfaces to stop X11 VRAM ghosting');
  assert.ok(startHtml.includes('--bg-obsidian: #12141c;'), 'omni_start.html must use neutral obsidian background');
});

test('Legacy Intel Haswell / Linux X11 zero-copy & mid-load setBackgroundColor guards active', () => {
  assert.ok(mainJs.includes('const IS_LINUX_X11 ='));
  assert.ok(
    /if\s*\(!IS_LINUX_LEGACY_INTEL\)\s*\{\s*app\.commandLine\.appendSwitch\('enable-zero-copy'\)/.test(mainJs),
    'enable-zero-copy must be gated behind !IS_LINUX_LEGACY_INTEL'
  );
  assert.ok(
    mainJs.includes('if (!IS_LINUX_X11)'),
    'runtime page-bg-color setBackgroundColor must be skipped on Linux X11'
  );
});

test('syncShellUiLayerOrder & syncViewport are idempotent and avoid redundant addChildView/setBounds', () => {
  assert.ok(mainJs.includes('let lastShellUiBounds = null;'));
  assert.ok(mainJs.includes('let lastContentViewOrder = null;'));
  assert.ok(mainJs.includes('if (!alreadyInOrder)'));
  assert.ok(mainJs.includes('entry.view.getBounds()'));
  assert.ok(mainJs.includes('entry.view.getVisible()'));
  assert.ok(mainJs.includes('entry.lastBorderRadius = 14;'), 'PiP must track borderRadius=14 so exit restores 10');
});

test('Missing Electron AdGuard allowlist & stealth IPC handlers are registered', () => {
  for (const ch of [
    'arc:adblock-get-allowlist',
    'arc:adblock-add-allowlist',
    'arc:adblock-remove-allowlist',
    'arc:adblock-clear-allowlist',
    'arc:adblock-toggle-site-allowlist',
    'arc:adblock-get-stealth',
    'arc:adblock-set-stealth',
    'arc:adblock-get-filtering-log',
    'arc:adblock-clear-filtering-log',
    'arc:adblock-export-config',
    'arc:adblock-import-config',
  ]) {
    assert.ok(mainJs.includes(`ipcMain.handle('${ch}'`), `Missing IPC handler: ${ch}`);
  }
  assert.ok(appJs.includes('function scheduleUrlPillAndShieldsUpdate('), 'URL pill + Shields updates must be debounced');
  assert.ok(appJs.includes("const isLinuxShell = document.documentElement?.dataset?.osPlatform === 'linux';"), 'Linux X11 sidebar toggle must avoid transparent z=2 glide ghosting');
});

test('YouTube thermal guards, subframe ipcNative guard, multi-camera PiP exclusion & go2rtc MSE zero-reload active', () => {
  assert.ok(webPreloadJs.includes("window.origin === 'null'"), 'Opaque/sandboxed subframes must exit before require(electron).ipcRenderer');
  assert.ok(!webPreloadJs.includes('pollTimer = setInterval(evaluateAutonav, 400);'), 'YouTube autonav must not run unconditional 400ms polling');
  assert.ok(
    webPreloadJs.includes('const maxCoolHeight = 1080;') &&
      webPreloadJs.includes('const maxAllowedFps = state.preferMax30Fps ? 30.5 : 60.5;'),
    'Tier-1 Auto must unlock 1080p60 HW H.264 while battery_music_saver caps to 1080p30'
  );
  assert.ok(mainJs.includes('const isMultiCameraOrLiveGrid = Boolean('), 'Multi-camera dashboards must never auto-pop into 60fps PiP bubble');
  assert.ok(webPreloadJs.includes('function isMseLiveVideo(v)'), 'go2rtc MSE streams must be detected');
  assert.ok(
    webPreloadJs.includes('if (isMseLiveVideo(v) || (isLanCam && (v.srcObject || isVideoLiveLike(v)))) continue;') ||
      webPreloadJs.includes('if (isMseLiveVideo(v)) continue;'),
    'MSE & LAN camera live streams must NOT be paused in background'
  );
  assert.ok(webPreloadJs.includes('omni-live-bg-yield-style'), 'Background live video paint yield CSS must exist');
  assert.ok(webPreloadJs.includes("Object.defineProperty(HTMLMediaElement.prototype, 'playbackRate'"), 'Multi-camera live MSE playbackRate surges must be clamped');
});

// 2. Seamless 4-Corner Picture-Frame Rounding When Opening Tab Bar
test('Anchored & floating sidebar 4-corner frame CSS & JS geometry are seamless', () => {
  assert.ok(stylesCss.includes('left: calc(var(--sidebar-width, 244px) + 6px);'));
  assert.ok(stylesCss.includes('padding: var(--frame-inset) var(--frame-inset) var(--frame-inset) 6px;'));
  assert.ok(
    /\.arc-window\[data-sidebar-state="floating"\]\s+\.arc-frame-perimeter\s*\{\s*display:\s*none\s*!important;/.test(
      stylesCss
    ),
    'Floating sidebar must hide .arc-frame-perimeter to prevent black square corner artifacts'
  );
  assert.ok(
    stylesCss.includes('left: 0;') &&
      stylesCss.includes('border-radius: 0 13px 13px 0;'),
    'Floating sidebar card must dock flush-left (0px left slit) with rounded inner right corners'
  );
  assert.ok(appJs.includes('const anchoredStageLeft = isFull ? sidebarW : sidebarW + 6;'));
  assert.ok(mainJs.includes('function darkenHexForFrame(hex, mixRatio = 0.86)'));
});

// 3. Universal Cross-Platform Multi-Browser Importer
test('Browser catalog covers Zen (zend), Chrome, Firefox, Helium, Dia, Opera, Brave, Edge, Vivaldi, Arc, Safari across Linux/macOS/Windows', () => {
  for (const platform of ['linux', 'darwin', 'win32']) {
    const cat = migrator.getBrowserCatalog({ platform, homeDir: '/fake/home' });
    const ids = new Set(cat.map((b) => b.id));
    for (const reqId of ['zen', 'chrome', 'chromium', 'firefox', 'librewolf', 'waterfox', 'helium', 'dia', 'opera', 'opera_gx', 'brave', 'edge', 'vivaldi', 'arc']) {
      assert.ok(ids.has(reqId), `Missing ${reqId} on ${platform}`);
    }
    const zen = cat.find((b) => b.id === 'zen');
    assert.ok(zen.aliases.includes('zend'), 'Zen browser must accept "zend" alias');
  }
  assert.ok(preloadJs.includes('detectInstalledBrowsers'));
  assert.ok(preloadJs.includes('importFromBrowser'));
  assert.ok(bridgeJs.includes('detectInstalledBrowsers'));
  assert.ok(bridgeJs.includes('importFromBrowser'));
  assert.ok(mainJs.includes("ipcMain.handle('arc:detect-installed-browsers'"));
  assert.ok(mainJs.includes("ipcMain.handle('arc:import-from-browser'"));
});

test('mozLz40 round-trip codec handles uncompressed and compressed LZ4 blocks accurately', () => {
  const sample = JSON.stringify({
    spaces: [{ name: 'Zen Research' }],
    essentials: [{ url: 'https://news.ycombinator.com', title: 'HN', zenEssential: true }],
    tabs: [{ entries: [{ url: 'https://nixos.org', title: 'NixOS' }] }],
  });
  const encoded = migrator.encodeMozLz4Uncompressed(sample);
  const decoded = migrator.decodeMozLz4(encoded).toString('utf8');
  assert.strictEqual(decoded, sample);

  // Also test genuine back-reference LZ4 match block ("abcabcabc")
  const rawMatch = Buffer.concat([
    Buffer.from('mozLz40\0', 'ascii'),
    (() => {
      const lenBuf = Buffer.alloc(4);
      lenBuf.writeUInt32LE(9, 0);
      return lenBuf;
    })(),
    // token: 3 literals (0x30) + matchLen 6 => (6-4)=2 => 0x32, literals "abc", offset 3 (0x03, 0x00)
    Buffer.from([0x32, 0x61, 0x62, 0x63, 0x03, 0x00]),
  ]);
  assert.strictEqual(migrator.decodeMozLz4(rawMatch).toString('utf8'), 'abcabcabc');
});

test('End-to-end synthetic Zen (SQLite+WAL+mozLz40), Chrome, Helium (History-only fallback) & Netscape HTML import + merge', () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-migrator-test-'));
  try {
    // 1) Synthetic Zen profile under ~/.config/zen/abc12345.default with WAL journal mode
    const zenRoot = path.join(tmpHome, '.config', 'zen');
    const zenProf = path.join(zenRoot, 'abc12345.default');
    fs.mkdirSync(zenProf, { recursive: true });
    fs.writeFileSync(
      path.join(zenRoot, 'profiles.ini'),
      '[Profile0]\nName=default\nIsRelative=1\nPath=abc12345.default\nDefault=1\n'
    );
    const zenDb = new DatabaseSync(path.join(zenProf, 'places.sqlite'));
    zenDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, hidden INTEGER, last_visit_date INTEGER);
      CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, guid TEXT);
      INSERT INTO moz_places VALUES (1, 'https://zen-browser.app/', 'Zen Browser', 12, 0, 1730000000000000);
      INSERT INTO moz_places VALUES (2, 'https://github.com/zen-browser/desktop', 'Zen GitHub', 8, 0, 1730000005000000);
      INSERT INTO moz_bookmarks VALUES (1, 2, NULL, 0, 0, '', 'root________');
      INSERT INTO moz_bookmarks VALUES (2, 2, NULL, 1, 0, 'menu', 'menu________');
      INSERT INTO moz_bookmarks VALUES (3, 2, NULL, 1, 1, 'toolbar', 'toolbar_____');
      INSERT INTO moz_bookmarks VALUES (4, 1, 1, 3, 0, 'Zen Home', 'bm1_________');
      INSERT INTO moz_bookmarks VALUES (5, 2, NULL, 2, 0, 'Open Source', 'fld1________');
      INSERT INTO moz_bookmarks VALUES (6, 1, 2, 5, 0, 'Zen Repo', 'bm2_________');
    `);
    zenDb.close();
    fs.writeFileSync(
      path.join(zenProf, 'zen-sessions.jsonlz4'),
      migrator.encodeMozLz4Uncompressed(
        JSON.stringify({
          spaces: [{ name: 'Design' }],
          essentials: [{ url: 'https://linear.app', title: 'Linear', zenEssential: true }],
        })
      )
    );

    // 2) Synthetic Helium profile with History ONLY (no Bookmarks file — exact NixOS real-world scenario!)
    const heliumProf = path.join(tmpHome, '.config', 'net.imput.helium', 'Default');
    fs.mkdirSync(heliumProf, { recursive: true });
    const hDb = new DatabaseSync(path.join(heliumProf, 'History'));
    hDb.exec(`
      CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, last_visit_time INTEGER);
      INSERT INTO urls VALUES (1, 'https://www.youtube.com/watch?v=test', 'YouTube 4K', 25, 13380000000000000);
      INSERT INTO urls VALUES (2, 'http://192.168.1.20:1984/stream.html', 'Home Cameras', 15, 13380000010000000);
    `);
    hDb.close();

    // 3) Synthetic Chrome profile with Bookmarks JSON + Local State
    const chromeRoot = path.join(tmpHome, '.config', 'google-chrome');
    const chromeProf = path.join(chromeRoot, 'Default');
    fs.mkdirSync(chromeProf, { recursive: true });
    fs.writeFileSync(
      path.join(chromeRoot, 'Local State'),
      JSON.stringify({ profile: { info_cache: { Default: { name: 'Work Chrome' } } } })
    );
    fs.writeFileSync(
      path.join(chromeProf, 'Bookmarks'),
      JSON.stringify({
        roots: {
          bookmark_bar: {
            type: 'folder',
            children: [
              { type: 'url', name: 'MDN', url: 'https://developer.mozilla.org/' },
              {
                type: 'folder',
                name: 'Dev Docs',
                children: [{ type: 'url', name: 'Rust', url: 'https://www.rust-lang.org/' }],
              },
            ],
          },
        },
      })
    );

    const detected = migrator.detectInstalledBrowsers({ platform: 'linux', homeDir: tmpHome });
    const detectedIds = detected.filter((b) => b.detected).map((b) => b.id);
    assert.ok(detectedIds.includes('zen'), 'Zen must be detected');
    assert.ok(detectedIds.includes('helium'), 'Helium must be detected');
    assert.ok(detectedIds.includes('chrome'), 'Chrome must be detected');

    // Import Zen via "zend" alias!
    const zenRes = migrator.importFromBrowser({
      browserId: 'zend',
      detectOptions: { platform: 'linux', homeDir: tmpHome },
    });
    assert.strictEqual(zenRes.ok, true);
    assert.strictEqual(zenRes.browserId, 'zen');
    assert.ok(zenRes.data.favorites.some((f) => f.url === 'https://linear.app'));
    assert.ok(zenRes.data.favorites.some((f) => f.url === 'https://zen-browser.app/'));
    assert.ok(zenRes.data.folders.some((fl) => fl.title === 'Open Source'));
    assert.ok(zenRes.data.history.length >= 2);

    // Import Helium (History-only fallback creates starter Favorites!)
    const helRes = migrator.importFromBrowser({
      browserId: 'helium',
      detectOptions: { platform: 'linux', homeDir: tmpHome },
    });
    assert.strictEqual(helRes.ok, true);
    assert.ok(helRes.data.favorites.length >= 2, 'Helium History-only fallback should populate starter favorites');
    assert.strictEqual(helRes.data.history.length, 2);

    // Import Netscape HTML bookmarks (and verify javascript: URLs are filtered out)
    const htmlRes = migrator.importFromBrowser({
      browserId: 'html',
      htmlContent: `<!DOCTYPE NETSCAPE-Bookmark-file-1>
        <DL><p>
          <DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Bookmarks Bar</H3>
          <DL><p>
            <DT><A HREF="https://arc.net/">Arc</A>
            <DT><A HREF="javascript:alert(1)">XSS</A>
          </DL><p>
          <DT><H3>Reading</H3>
          <DL><p>
            <DT><A HREF="https://web.dev/">web.dev &amp; Docs</A>
          </DL><p>
        </DL><p>`,
    });
    assert.strictEqual(htmlRes.ok, true);
    assert.strictEqual(htmlRes.data.favorites.length, 1);
    assert.strictEqual(htmlRes.data.favorites[0].url, 'https://arc.net/');
    assert.strictEqual(htmlRes.data.folders.length, 1);
    assert.strictEqual(htmlRes.data.folders[0].items[0].title, 'web.dev & Docs');

    // Merge into state + verify idempotent URL deduplication on second import
    const baseState = {
      activeSpaceId: 'space_work',
      spaces: [{ id: 'space_work', title: 'Work', profileId: 'work', favorites: [], pinned: [], today: [] }],
      history: [],
    };
    const merged1 = migrator.mergeBrowserImportIntoState(baseState, zenRes, { createDedicatedSpace: true });
    assert.strictEqual(merged1.stats.createdSpace, true);
    assert.ok(merged1.stats.bookmarksImported >= 3);
    assert.ok(merged1.stats.historyImported >= 2);
    const merged2 = migrator.mergeBrowserImportIntoState(merged1.state, zenRes, { createDedicatedSpace: true });
    assert.strictEqual(merged2.stats.createdSpace, false, 'Re-importing same browser+profile must reuse Space');
    assert.strictEqual(merged2.stats.bookmarksImported, 0, 'Duplicate URLs must be deduped');
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

// 4. Zen + Arc Welcome Theme Studio & E2E DOM Contracts
test('Welcome Step 03 OKLab studio, 10 presets, texture controls & existing E2E DOM contracts intact', () => {
  assert.ok(!/<dialog[^>]*id="welcome-dialog"[^>]*(role=|aria-modal=)/.test(indexHtml), '<dialog id="welcome-dialog"> must not have role or aria-modal');
  assert.ok(indexHtml.includes('id="welcome-zen-gradient-pad"'));
  assert.ok(indexHtml.includes('id="btn-zen-add-dot"'));
  assert.ok(indexHtml.includes('id="btn-zen-remove-dot"'));
  assert.ok(indexHtml.includes('id="welcome-theme-intensity"'));
  assert.ok(indexHtml.includes('id="welcome-texture-toggle"'));
  assert.ok(indexHtml.includes('data-glass-mode="auto"'));
  assert.ok(indexHtml.includes('id="settings-browser-migration-card"'));
  assert.ok(indexHtml.includes('id="btn-import-other-browsers"'));

  // Verify swatch [0]=#2F3B69 Indigo & [1]=#4D2F4E Rose & total 10 swatches
  const swatchMatches = [...indexHtml.matchAll(/class="welcome-swatch[^"]*"[^>]*data-p="(#[0-9A-Fa-f]{6})"/g)].map(
    (m) => m[1].toUpperCase()
  );
  assert.strictEqual(swatchMatches.length, 10, `Expected 10 Welcome theme presets, found ${swatchMatches.length}`);
  assert.strictEqual(swatchMatches[0], '#2F3B69', 'Swatch [0] must remain Indigo #2F3B69');
  assert.strictEqual(swatchMatches[1], '#4D2F4E', 'Swatch [1] must remain Rose #4D2F4E');

  // Verify OKLab conversion & multi-dot synthesis in app.js
  assert.ok(appJs.includes('const ZEN_MAX_DOTS = 3;'));
  assert.ok(appJs.includes('function rgbToOklab('));
  assert.ok(appJs.includes('function oklabToHex('));
  assert.ok(appJs.includes('function synthesizeThemeFromZenDots('));
});

console.log(`\nALL_SMOOTH_UI_CORNERS_IMPORTER_WELCOME_TESTS_PASSED (${passed} assertions)`);
