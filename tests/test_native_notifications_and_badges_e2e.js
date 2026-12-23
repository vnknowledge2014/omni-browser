#!/usr/bin/env node
// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// End-to-End CDP Verification Suite for /Applications/Omni Browser Native.app:
// - Web Push / GCM channel default enabled + Settings toggle persistence
// - Non-blocking #site-permission-popover for Notification.requestPermission()
// - Background Web Notification card in #omni-web-notif-region (no overlay lock) + click-to-focus
// - Badging API (navigator.setAppBadge / clearAppBadge) live updates on tab rows
// - Arc-style Telegram & Zalo circular in-place unread badges, clean titles & hover tooltip
// - Ephemeral data:image/ dynamic favicons never written into persisted re_arc_state.json
// - Zero new macOS .ips crash reports & graceful Browser.close shutdown

'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const APP_BIN = '/Applications/Omni Browser Native.app/Contents/MacOS/Brave Browser Development';
const USER_REAL_STATE = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'Omni Browser',
  're_arc_state.json'
);
const ARTIFACT_SHOT =
  process.env.OMNI_NOTIF_SCREENSHOT_PATH ||
  '/Users/mike/.gemini/antigravity/brain/2bb5b9f2-3429-473a-81d3-eee9eddad395/shot_notifications_and_telegram_badge.png';
const DIAG_DIRS = [
  path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports'),
  path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports', 'Retired'),
];

// 16x16 valid RGBA PNG (#29A9EB solid square) for testing dynamic data:image/png favicons
const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAIUlEQVR4nGNg+M9QzzCKARM1DAz/qW4wIyNj9GgMkwEAe3QDAZ9r06kAAAAASUVORK5CYII=';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function snapshotIpsFiles() {
  const out = new Set();
  for (const dir of DIAG_DIRS) {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (name.startsWith('Brave Browser Development') && name.endsWith('.ips')) {
          out.add(path.join(dir, name));
        }
      }
    } catch {}
  }
  return out;
}

function getFileFingerprint(p) {
  try {
    const st = fs.statSync(p);
    return `${st.size}:${Math.trunc(st.mtimeMs)}`;
  } catch {
    return null;
  }
}

function isDefaultProfileBrowserRunning() {
  try {
    const out = execFileSync('ps', ['-ax', '-o', 'command='], { encoding: 'utf8' });
    return out
      .split('\n')
      .some(
        (line) =>
          line.includes('/Contents/MacOS/Brave Browser Development') &&
          !line.includes('--type=') &&
          !line.includes('--user-data-dir=')
      );
  } catch {
    return false;
  }
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`${entry.method}: ${JSON.stringify(msg.error)}`));
        } else {
          entry.resolve(msg.result);
        }
      }
    };
  }

  async open() {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP WebSocket open timeout')), 6000);
      this.ws.onopen = () => {
        clearTimeout(t);
        resolve();
      };
      this.ws.onerror = (e) => {
        clearTimeout(t);
        reject(new Error(`CDP WebSocket error: ${e.message || e}`));
      };
    });
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout (${timeoutMs}ms): ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      const msg = { id, method, params };
      if (sessionId) msg.sessionId = sessionId;
      this.ws.send(JSON.stringify(msg));
    });
  }

  async eval(sessionId, expression, awaitPromise = true, timeoutMs = 20000) {
    const res = await this.send(
      'Runtime.evaluate',
      { expression, awaitPromise, returnByValue: true },
      sessionId,
      timeoutMs
    );
    if (res.exceptionDetails) {
      throw new Error(`JS exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('CDP client closed'));
    }
    this.pending.clear();
    try {
      this.ws.close();
    } catch {}
  }
}

async function pollUntil(fn, timeoutMs, intervalMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  let lastVal = undefined;
  while (Date.now() < deadline) {
    try {
      lastVal = await fn();
      if (lastVal) return lastVal;
      lastErr = null;
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timed out waiting for ${label} (${timeoutMs}ms)` +
      (lastErr ? `: ${lastErr.message}` : lastVal !== undefined ? ` (last=${JSON.stringify(lastVal)})` : '')
  );
}

async function listTargets(dbgPort) {
  const resp = await fetch(`http://127.0.0.1:${dbgPort}/json/list`);
  if (!resp.ok) throw new Error(`/json/list HTTP ${resp.status}`);
  return resp.json();
}

async function attachTarget(cdp, targetId) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Page.enable', {}, sessionId).catch(() => {});
  return sessionId;
}

async function main() {
  assert(fs.existsSync(APP_BIN), `Missing native binary: ${APP_BIN}`);
  assert(!fs.existsSync('/Applications/Omni Browser.app'), 'Legacy /Applications/Omni Browser.app must stay deleted');

  let server = null;
  let child = null;
  let cdp = null;
  let exitInfo = null;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-notif-e2e-'));
  const browserLogPath = path.join(userDataDir, 'browser.log');
  const outFd = fs.openSync(browserLogPath, 'w');
  const dbgPort = 19550 + Math.floor(Math.random() * 350);

  const globalWatchdog = setTimeout(() => {
    console.error('[FATAL TIMEOUT] Notifications & Badges E2E exceeded 180s watchdog');
    try {
      cdp?.close();
    } catch {}
    if (child && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          process.kill(child.pid, 'SIGKILL');
        } catch {}
      }
    }
    try {
      server?.closeAllConnections?.();
      server?.close();
    } catch {}
    try {
      fs.closeSync(outFd);
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
    process.exit(1);
  }, 180000);
  globalWatchdog.unref?.();

  const baselineIps = snapshotIpsFiles();
  const realStateBefore = getFileFingerprint(USER_REAL_STATE);

  let passedChecks = 0;
  function recordPass(msg) {
    passedChecks++;
    console.log(`[PASS #${passedChecks}] ${msg}`);
  }

  let shSid = null;
  let testFailed = true;

  try {
    // Secure Context: http://localhost:<port> is a Potentially Trustworthy Origin for Notification & Badging APIs
    server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/app-a') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Workspace Chat</title>
  <link id="dyn-icon" rel="icon" type="image/png" href="data:image/png;base64,${TINY_PNG_B64}">
</head>
<body style="background:#0f172a;color:#e2e8f0;font-family:system-ui;padding:32px;">
  <h1>App A (Localhost Secure Context)</h1>
  <p id="status">ready</p>
</body>
</html>`);
        return;
      }
      if (urlPath === '/app-b') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Foreground Focus Tab</title>
</head>
<body style="background:#111827;color:#e5e7eb;font-family:system-ui;padding:32px;">
  <h1>App B (Foreground)</h1>
</body>
</html>`);
        return;
      }
      if (urlPath === '/telegram') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Telegram Web - Chat and Messaging Platform</title>
</head>
<body style="background:#17212b;color:#f5f5f5;font-family:system-ui;padding:32px;">
  <h1>Telegram Web</h1>
  <p>Design Channel — 2 unread messages</p>
</body>
</html>`);
        return;
      }
      if (urlPath === '/zalo') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Zalo Chat</title>
</head>
<body style="background:#0f172a;color:#f8fafc;font-family:system-ui;padding:32px;">
  <h1>Zalo Chat</h1>
</body>
</html>`);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><title>OK</title><body>ok</body></html>');
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const appAUrl = `http://localhost:${port}/app-a`;
    const appBUrl = `http://127.0.0.1:${port}/app-b`;
    const telegramUrl = `http://telegram.rearc-test.local:${port}/telegram`;
    const zaloUrl = `http://zalo.rearc-test.local:${port}/zalo`;

    child = spawn(
      APP_BIN,
      [
        `--user-data-dir=${userDataDir}`,
        `--remote-debugging-port=${dbgPort}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--use-mock-keychain',
        '--disable-breakpad',
        '--disable-features=CalculateNativeWinOcclusion',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--host-resolver-rules=MAP telegram.rearc-test.local 127.0.0.1,MAP zalo.rearc-test.local 127.0.0.1',
      ],
      { stdio: ['ignore', outFd, outFd], detached: true }
    );

    const exitPromise = new Promise((resolve) => {
      child.on('exit', (code, signal) => {
        exitInfo = { code, signal };
        resolve(exitInfo);
      });
    });

    let wsUrl = null;
    for (let i = 0; i < 240; i++) {
      if (exitInfo !== null) {
        throw new Error(`Browser exited before CDP ready: ${JSON.stringify(exitInfo)}`);
      }
      await sleep(250);
      try {
        const resp = await fetch(`http://127.0.0.1:${dbgPort}/json/version`);
        if (resp.ok) {
          wsUrl = (await resp.json()).webSocketDebuggerUrl;
          break;
        }
      } catch {}
    }
    assert(wsUrl, 'Failed to obtain CDP WebSocket URL');

    cdp = new CdpClient(wsUrl);
    await cdp.open();

    const initTargets = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        const sh = list.find((t) => t.url.startsWith('chrome://omni-shell'));
        const st = list.find((t) => t.url.startsWith('chrome://omni-start'));
        return sh && st ? { list, sh, st } : null;
      },
      15000,
      150,
      'initial omni-shell & omni-start targets'
    );

    shSid = await attachTarget(cdp, initTargets.sh.id);
    const appASid = await attachTarget(cdp, initTargets.st.id);

    await pollUntil(
      () =>
        cdp.eval(
          shSid,
          'Boolean(window.arc && typeof window.arc.getPushMessaging === "function" && typeof window.arc.setPushMessaging === "function")',
          false
        ),
      10000,
      100,
      'window.arc.getPushMessaging readiness'
    );

    // Resize window so sidebar & cards have deterministic geometry
    try {
      const { windowId } = await cdp.send('Browser.getWindowForTarget', { targetId: initTargets.st.id });
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { left: 40, top: 40, width: 1280, height: 820, windowState: 'normal' },
      });
      await sleep(300);
    } catch {}

    // -----------------------------------------------------------------------
    // 1. Web Push / GCM channel default ON + Settings UI toggle persistence
    // -----------------------------------------------------------------------
    const pushDefault = await cdp.eval(shSid, 'window.arc.getPushMessaging()');
    assert.strictEqual(pushDefault?.enabled, true, `Web Push / GCM must be enabled by default: ${JSON.stringify(pushDefault)}`);

    const toggleRes = await cdp.eval(
      shSid,
      `(async () => {
        document.getElementById('omni-hub-ai-settings')?.click();
        await new Promise((r) => setTimeout(r, 180));
        const privBtn = document.querySelector('#arc-settings-dialog [data-settings-tab="privacy"]');
        privBtn?.click();
        await new Promise((r) => setTimeout(r, 150));
        const cb = document.getElementById('settings-web-push-enabled');
        const initialChecked = Boolean(cb?.checked);
        cb.click();
        await new Promise((r) => setTimeout(r, 250));
        const afterOff = await window.arc.getPushMessaging();
        cb.click();
        await new Promise((r) => setTimeout(r, 250));
        const afterOn = await window.arc.getPushMessaging();
        document.getElementById('btn-close-arc-settings')?.click();
        const dlg = document.getElementById('arc-settings-dialog');
        if (dlg?.open) dlg.close();
        return { initialChecked, afterOff: afterOff?.enabled, afterOn: afterOn?.enabled };
      })()`
    );
    assert.strictEqual(toggleRes.initialChecked, true, '#settings-web-push-enabled must default checked');
    assert.strictEqual(toggleRes.afterOff, false, 'Clicking toggle OFF must disable GCM');
    assert.strictEqual(toggleRes.afterOn, true, 'Clicking toggle ON must re-enable GCM');
    recordPass('Web Push / GCM default enabled & #settings-web-push-enabled toggle verified');

    // -----------------------------------------------------------------------
    // 2. Dynamic data:image/png favicon (ephemeral, NOT persisted to disk)
    // -----------------------------------------------------------------------
    await cdp.send('Page.navigate', { url: appAUrl }, appASid, 20000);
    await pollUntil(
      () => cdp.eval(appASid, 'document.readyState === "complete" && location.href.includes("/app-a")', false),
      10000,
      100,
      '/app-a ready'
    );

    const dynFavCheck = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(() => {
            const img = document.querySelector('.tab-row .tab-favicon img.tab-favicon-dynamic');
            if (!img) return null;
            const src = img.getAttribute('src') || '';
            return src.startsWith('data:image/') ? { srcLen: src.length } : null;
          })()`,
          false
        ),
      10000,
      120,
      'dynamic data:image/ favicon on tab row'
    );
    assert(dynFavCheck.srcLen > 60, `Expected non-empty data:image/ favicon, got len=${dynFavCheck.srcLen}`);

    const persistedStateCheck = await cdp.eval(
      shSid,
      `(async () => {
        const st = await window.arc.loadState();
        const json = JSON.stringify(st || {});
        return { containsDataImage: json.includes('data:image/') };
      })()`
    );
    assert.strictEqual(
      persistedStateCheck.containsDataImage,
      false,
      'Ephemeral data:image/ favicons must NEVER be written into persistent state'
    );
    recordPass(`Dynamic data:image/png favicon rendered (len=${dynFavCheck.srcLen}) & excluded from persisted state`);

    // -----------------------------------------------------------------------
    // 3. Live Notification.requestPermission() -> #site-permission-popover -> Always Allow
    // -----------------------------------------------------------------------
    await cdp.eval(
      appASid,
      `window.__e2ePermPromise = Notification.requestPermission(); true;`,
      false
    );

    const permOpen = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(async () => {
            const pop = document.getElementById('site-permission-popover');
            const open = Boolean(pop && pop.matches(':popover-open'));
            if (!open) return null;
            const hit = await window.arc.getLayerHitTestState();
            const txt = pop.textContent || '';
            return hit?.overlayActive ? { open, overlayActive: hit.overlayActive, txt } : null;
          })()`
        ),
      10000,
      100,
      '#site-permission-popover open for Notification.requestPermission'
    );
    assert.strictEqual(permOpen.open, true);
    assert.strictEqual(permOpen.overlayActive, true, 'Permission popover must raise shell overlay above webpage');

    await cdp.eval(shSid, `document.getElementById('btn-site-perm-always')?.click(); true;`, false);
    const permGranted = await pollUntil(
      () => cdp.eval(appASid, `Promise.resolve(window.__e2ePermPromise)`),
      8000,
      100,
      'Notification.requestPermission resolution'
    );
    assert.strictEqual(permGranted, 'granted', `Expected granted permission, got ${permGranted}`);

    const postPermHit = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(async () => {
            const hit = await window.arc.getLayerHitTestState();
            return hit && hit.overlayActive === false ? hit : null;
          })()`
        ),
      5000,
      100,
      'overlayActive cleared after resolving permission prompt'
    );
    assert.strictEqual(postPermHit.overlayActive, false);
    recordPass('Live Notification.requestPermission() bridged to #site-permission-popover -> granted');

    // -----------------------------------------------------------------------
    // 4. Background Web Notification card + unread increment + click-to-focus
    // -----------------------------------------------------------------------
    const prevTargets = await listTargets(dbgPort);
    const prevIds = new Set(prevTargets.map((t) => t.id));
    await cdp.eval(
      shSid,
      `window.__omniBridgeEvent('arc:command', 'promote-from-little-arc', { url: ${JSON.stringify(appBUrl)} }); true;`,
      false
    );

    const secondTabTarget = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        return list.find((t) => t.type === 'page' && !prevIds.has(t.id) && !t.url.startsWith('chrome://omni-shell')) || null;
      },
      10000,
      120,
      'second tab WebContents target'
    );
    const appBSid = await attachTarget(cdp, secondTabTarget.id);
    const appBReadyEarly = await cdp
      .eval(appBSid, 'document.readyState === "complete" && location.href.includes("/app-b")', false)
      .catch(() => false);
    if (!appBReadyEarly) {
      await cdp.send('Page.navigate', { url: appBUrl }, appBSid, 20000).catch(() => {});
    }
    await pollUntil(
      () => cdp.eval(appBSid, 'document.readyState === "complete" && location.href.includes("/app-b")', false),
      10000,
      100,
      '/app-b ready in foreground'
    );
    await sleep(300);

    // Ensure appA is backgrounded in shell UI before firing Web Notification
    const activeBeforeNotif = await cdp.eval(
      shSid,
      `(() => {
        const active = document.querySelector('#today-tabs-list .tab-row.active .tab-title');
        return active ? active.textContent : '';
      })()`,
      false
    );
    assert(activeBeforeNotif.includes('Foreground Focus Tab'), `Expected /app-b active, got: ${activeBeforeNotif}`);

    await cdp.eval(
      appASid,
      `window.__lastNotif = new Notification('Pavel Durov', { body: 'Built clean badge UI for Omni!' }); true;`,
      false
    );

    const notifCardCheck = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(async () => {
            const card = document.querySelector('#omni-web-notif-region .omni-web-notif-card');
            if (!card) return null;
            const hit = await window.arc.getLayerHitTestState();
            const bgBadge = document.querySelector('#today-tabs-list .tab-row:not(.active) .tab-unread-avatar');
            return {
              text: card.textContent || '',
              overlayActive: hit?.overlayActive,
              bgBadgeText: bgBadge ? bgBadge.textContent.trim() : '',
            };
          })()`
        ),
      10000,
      100,
      '.omni-web-notif-card in #omni-web-notif-region + background tab badge'
    );
    assert(notifCardCheck.text.includes('Pavel Durov'), `Unexpected notif card text: ${notifCardCheck.text}`);
    assert.strictEqual(
      notifCardCheck.overlayActive,
      false,
      'Web notification card in docked sidebar must NOT set overlayActive=true or block webpage'
    );
    assert(Number(notifCardCheck.bgBadgeText) >= 1, `Expected background unread >= 1, got ${notifCardCheck.bgBadgeText}`);

    // Clicking the notification card focuses the source tab (/app-a)
    await cdp.eval(shSid, `document.querySelector('#omni-web-notif-region .omni-web-notif-card')?.click(); true;`, false);
    const activeAfterClick = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(() => {
            const active = document.querySelector('#today-tabs-list .tab-row.active .tab-title');
            return active && active.textContent.includes('Workspace Chat') ? active.textContent : null;
          })()`,
          false
        ),
      8000,
      100,
      'clicking notification card switches focus back to Workspace Chat (/app-a)'
    );
    assert(activeAfterClick.includes('Workspace Chat'));
    recordPass('Background Web Notification rendered in sidebar without overlay lock & click focused tab');

    // -----------------------------------------------------------------------
    // 5. Badging API (navigator.setAppBadge(7) / clearAppBadge())
    // -----------------------------------------------------------------------
    await cdp.eval(appASid, `navigator.setAppBadge(7)`, true);
    const badgeSeven = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(() => {
            const b = document.querySelector('#today-tabs-list .tab-row.active .tab-unread-avatar');
            return b && b.textContent.trim() === '7' ? '7' : null;
          })()`,
          false
        ),
      8000,
      100,
      'navigator.setAppBadge(7) reflected as .tab-unread-avatar == 7'
    );
    assert.strictEqual(badgeSeven, '7');

    await cdp.eval(appASid, `navigator.clearAppBadge()`, true);
    const badgeCleared = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(() => {
            const b = document.querySelector('#today-tabs-list .tab-row.active .tab-unread-avatar');
            return !b ? 'cleared' : null;
          })()`,
          false
        ),
      8000,
      100,
      'navigator.clearAppBadge() cleared .tab-unread-avatar'
    );
    assert.strictEqual(badgeCleared, 'cleared');
    recordPass('Badging API navigator.setAppBadge(7) & clearAppBadge() live tab updates verified');

    // -----------------------------------------------------------------------
    // 6. Telegram Pinned & Zalo Favorite Arc-style circular badges, clean titles & hover tooltip
    // -----------------------------------------------------------------------
    const beforeTgIds = new Set((await listTargets(dbgPort)).map((t) => t.id));
    await cdp.eval(
      shSid,
      `window.__omniBridgeEvent('arc:command', 'promote-from-little-arc', { url: ${JSON.stringify(telegramUrl)} }); true;`,
      false
    );
    const tgTarget = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        return list.find((t) => t.type === 'page' && !beforeTgIds.has(t.id) && !t.url.startsWith('chrome://omni-shell')) || null;
      },
      10000,
      120,
      'Telegram tab WebContents target'
    );
    const tgSid = await attachTarget(cdp, tgTarget.id);
    await pollUntil(
      () => cdp.eval(tgSid, 'document.readyState === "complete" && location.href.includes("/telegram")', false),
      10000,
      100,
      '/telegram ready'
    );
    const tgTabId = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(() => {
            const r = document.querySelector('#today-tabs-list .tab-row.active');
            const title = r?.querySelector('.tab-title')?.textContent?.trim() || '';
            return title === 'Telegram Web - Chat and Messaging Platform' ? r.dataset.tabId : null;
          })()`,
          false
        ),
      8000,
      100,
      'Telegram tab active in Today list'
    );

    await cdp.eval(shSid, `window.__omniBridgeEvent('arc:command', 'toggle-pin-tab', {}); true;`, false);
    await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `Boolean(document.querySelector('#pinned-tabs-list [data-tab-id=' + ${JSON.stringify(JSON.stringify(tgTabId))} + ']'))`,
          false
        ),
      8000,
      100,
      'Telegram tab pinned in #pinned-tabs-list'
    );

    const beforeZaloIds = new Set((await listTargets(dbgPort)).map((t) => t.id));
    await cdp.eval(
      shSid,
      `window.__omniBridgeEvent('arc:command', 'promote-from-little-arc', { url: ${JSON.stringify(zaloUrl)} }); true;`,
      false
    );
    const zaloTarget = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        return list.find((t) => t.type === 'page' && !beforeZaloIds.has(t.id) && !t.url.startsWith('chrome://omni-shell')) || null;
      },
      10000,
      120,
      'Zalo tab WebContents target'
    );
    const zaloSid = await attachTarget(cdp, zaloTarget.id);
    await pollUntil(
      () => cdp.eval(zaloSid, 'document.readyState === "complete" && location.href.includes("/zalo")', false),
      10000,
      100,
      '/zalo ready'
    );
    const zaloTabId = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(() => {
            const r = document.querySelector('#today-tabs-list .tab-row.active');
            const title = r?.querySelector('.tab-title')?.textContent?.trim() || '';
            return title === 'Zalo Chat' ? r.dataset.tabId : null;
          })()`,
          false
        ),
      8000,
      100,
      'Zalo tab active in Today list'
    );

    await cdp.eval(
      shSid,
      `(() => {
        const r = document.querySelector('#today-tabs-list [data-tab-id=' + ${JSON.stringify(JSON.stringify(zaloTabId))} + ']');
        r?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 320 }));
        return true;
      })()`,
      false
    );
    await pollUntil(
      () => cdp.eval(shSid, `Boolean(document.getElementById('tab-context-popover')?.matches?.(':popover-open'))`, false),
      5000,
      80,
      '#tab-context-popover open for Zalo'
    );
    await cdp.eval(shSid, `document.getElementById('ctx-favorite-toggle')?.click(); true;`, false);
    await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `Boolean(document.querySelector('#favorites-grid [data-tab-id=' + ${JSON.stringify(JSON.stringify(zaloTabId))} + ']'))`,
          false
        ),
      8000,
      100,
      'Zalo tab promoted to #favorites-grid'
    );

    // Real Chromium document.title updates -> native TitleWasSet -> shell badge morph
    await cdp.eval(tgSid, `document.title = '(2) Telegram Web - Chat and Messaging Platform'; true;`, false);
    await cdp.eval(zaloSid, `document.title = '(5) Zalo Chat'; true;`, false);

    await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `Boolean(
            document.querySelector('#pinned-tabs-list [data-tab-id=' + ${JSON.stringify(JSON.stringify(tgTabId))} + '] .tab-unread-avatar') &&
            document.querySelector('#favorites-grid [data-tab-id=' + ${JSON.stringify(JSON.stringify(zaloTabId))} + '] .favorite-unread-badge')
          )`,
          false
        ),
      10000,
      100,
      'Telegram Pinned badge & Zalo Favorite badge rendered'
    );

    const visualMetrics = await cdp.eval(
      shSid,
      `(() => {
        const tgRow = document.querySelector('#pinned-tabs-list [data-tab-id=' + ${JSON.stringify(JSON.stringify(tgTabId))} + ']');
        const tgTitle = tgRow?.querySelector('.tab-title')?.textContent || '';
        const tgBadge = tgRow?.querySelector('.tab-unread-avatar');
        const tgBadgeStyle = tgBadge ? getComputedStyle(tgBadge) : null;
        const zaloTile = document.querySelector('#favorites-grid [data-tab-id=' + ${JSON.stringify(JSON.stringify(zaloTabId))} + ']');
        const zaloBadge = zaloTile?.querySelector('.favorite-unread-badge');
        const zaloStyle = zaloBadge ? getComputedStyle(zaloBadge) : null;
        const rect = tgRow.getBoundingClientRect();
        return {
          tgTitle,
          tgBadgeText: tgBadge?.textContent?.trim() || '',
          tgBg: tgBadgeStyle?.backgroundColor || '',
          tgBorderRadius: tgBadgeStyle?.borderRadius || '',
          zaloBadgeText: zaloBadge?.textContent?.trim() || '',
          zaloBg: zaloStyle?.backgroundColor || '',
          tgCenter: { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) },
        };
      })()`,
      false
    );
    assert.strictEqual(
      visualMetrics.tgTitle,
      'Telegram Web - Chat and Messaging Platform',
      `Pinned title must strip "(2) " prefix, got: ${visualMetrics.tgTitle}`
    );
    assert.strictEqual(visualMetrics.tgBadgeText, '2');
    assert.strictEqual(visualMetrics.tgBg, 'rgb(41, 169, 235)', `Expected Telegram blue rgb(41, 169, 235), got ${visualMetrics.tgBg}`);
    assert.strictEqual(visualMetrics.zaloBadgeText, '5');
    assert.strictEqual(visualMetrics.zaloBg, 'rgb(0, 104, 255)', `Expected Zalo blue rgb(0, 104, 255), got ${visualMetrics.zaloBg}`);

    // Trigger one live notification preview in the docked sidebar first so both notification card & hover tooltip appear cleanly in screenshot
    await cdp.eval(
      appASid,
      `new Notification('Telegram', { body: '2 unread messages from Design Channel' }); true;`,
      false
    ).catch(() => {});
    await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `Boolean(document.querySelector('#omni-web-notif-region .omni-web-notif-card'))`,
          false
        ),
      5000,
      100,
      'Telegram live notification card rendered before screenshot'
    ).catch(() => {});

    // Dispatch CDP mouseMoved + bubbling mouseover on Telegram pinned row to verify Arc-style hover tooltip + capture screenshot
    await cdp.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', x: visualMetrics.tgCenter.x, y: visualMetrics.tgCenter.y },
      shSid
    );
    await cdp.eval(
      shSid,
      `(() => {
        const row = document.querySelector('#pinned-tabs-list [data-tab-id=' + ${JSON.stringify(JSON.stringify(tgTabId))} + ']');
        row?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        return true;
      })()`,
      false
    );

    const tooltipState = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(() => {
            const tip = document.getElementById('omni-tab-tooltip');
            if (!tip || !tip.matches?.(':popover-open')) return null;
            const title = tip.querySelector('span:not(.omni-tab-tooltip-badge)')?.textContent?.trim() || '';
            const badge = tip.querySelector('.omni-tab-tooltip-badge')?.textContent?.trim() || '';
            return { title, badge };
          })()`,
          false
        ),
      5000,
      80,
      '#omni-tab-tooltip visible on Telegram pinned hover'
    );
    assert.strictEqual(tooltipState.title, 'Telegram Web - Chat and Messaging Platform');
    assert.strictEqual(tooltipState.badge, '2 new');
    recordPass('Telegram Pinned (blue circle 2 + clean title + hover tooltip) & Zalo Favorite (circle 5) verified');
    await sleep(250);

    const shot = await cdp.send(
      'Page.captureScreenshot',
      { format: 'png', fromSurface: true },
      shSid,
      20000
    );
    fs.mkdirSync(path.dirname(ARTIFACT_SHOT), { recursive: true });
    const shotBuf = Buffer.from(shot.data, 'base64');
    fs.writeFileSync(ARTIFACT_SHOT, shotBuf);
    assert(shotBuf.length > 20 * 1024, `Screenshot too small (${shotBuf.length} bytes)`);
    console.log(`[SCREENSHOT] ${ARTIFACT_SHOT} (${shotBuf.length} bytes)`);

    // -----------------------------------------------------------------------
    // 7. Graceful Browser.close shutdown
    // -----------------------------------------------------------------------
    await cdp.send('Browser.close');
    let exitWaitTimer = null;
    const closed = await Promise.race([
      exitPromise,
      new Promise((_, rej) => {
        exitWaitTimer = setTimeout(() => rej(new Error('Browser.close timeout (12s)')), 12000);
        exitWaitTimer.unref?.();
      }),
    ]).finally(() => {
      if (exitWaitTimer) clearTimeout(exitWaitTimer);
    });
    assert.strictEqual(closed.code, 0, `Expected exit code 0, got ${JSON.stringify(closed)}`);
    assert.strictEqual(closed.signal, null, `Expected null signal, got ${closed.signal}`);
    recordPass('Graceful Browser.close shutdown verified (code=0, signal=null)');
    testFailed = false;
  } finally {
    if (testFailed) {
      try {
        const logText = fs.readFileSync(browserLogPath, 'utf8');
        console.error('[BROWSER LOG TAIL]\n' + logText.split('\n').slice(-40).join('\n'));
      } catch {}
    }
    clearTimeout(globalWatchdog);
    try {
      cdp?.close();
    } catch {}
    if (child && child.pid && exitInfo === null) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          process.kill(child.pid, 'SIGKILL');
        } catch {}
      }
    }
    try {
      server?.closeAllConnections?.();
      server?.close();
    } catch {}
    try {
      fs.closeSync(outFd);
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }

  const afterIps = snapshotIpsFiles();
  const newIps = [...afterIps].filter((p) => !baselineIps.has(p));
  assert.strictEqual(newIps.length, 0, `New macOS crash report(s) detected: ${newIps.join(', ')}`);

  const realStateAfter = getFileFingerprint(USER_REAL_STATE);
  if (!isDefaultProfileBrowserRunning()) {
    assert.strictEqual(realStateAfter, realStateBefore, 'User real re_arc_state.json must not be modified');
  }

  console.log(`\nNOTIFICATIONS_AND_BADGES_E2E_ALL_PASSED (${passedChecks}/${passedChecks} checks, 0 new .ips crash reports)`);
}

main().catch((err) => {
  console.error('\n[NOTIFICATIONS_BADGES_E2E_FAILED]', err);
  process.exit(1);
});
