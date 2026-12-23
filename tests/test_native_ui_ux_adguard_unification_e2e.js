#!/usr/bin/env node
// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Wave 2 E2E & Visual Verification Suite for /Applications/Omni Browser Native.app:
// Verifies all 17 UI/UX & AdGuard Unification deliverables live via CDP:
// - Traffic Lights & Focus/Fullscreen state across Main, Private, Tor, Workspace, Little Arc
// - Unified 3-state hover sidebar drawer (anchored <-> hidden <-> floating) & top-edge reveal pill
// - URL Pill button (no <input> mousedown trap), Copy Clean Link, Shields popover,
//   Little Arc Forward/Inspect, floating Find Bar, Workspace Space tabs, Private/Tor Start Hub
// - Tor DevTools non-empty loading fix (TorNavigationThrottle)
// - Private DevTools dock mode switching (detach -> right -> bottom -> closed)
// - AdGuard Direction A (anchored extension popup, chrome.tabs.query active tab, incognito, co-op)
// - AdGuard Direction B (6/20 catalog across 7 categories, transpiler, stealth, allowlist,
//   filtering log, JSON config round-trip, Shadow DOM Element Blocker HUD, 6-tab Settings UI)
// - Captures 3 1280x820 full-window screenshots + asserts 0 .ips crashes & clean shutdown.

'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn, execFileSync } = require('child_process');

const APP_BIN = '/Applications/Omni Browser Native.app/Contents/MacOS/Brave Browser Development';
const USER_REAL_STATE = path.join(os.homedir(), 'Library', 'Application Support', 'Omni Browser', 're_arc_state.json');
const DIAG_DIRS = [
  path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports'),
  path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports', 'Retired'),
];
const SCREENSHOT_DIR =
  process.env.OMNI_E2E_SCREENSHOT_DIR ||
  '/Users/mike/.gemini/antigravity/brain/a481f2fd-d8fe-4f58-ab2b-786fe4c6ac4f';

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

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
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
      } else if (msg.method && (msg.method.startsWith('Target.') || msg.method.startsWith('Inspector.'))) {
        this.events.push({ method: msg.method, sessionId: msg.sessionId, params: msg.params });
        if (this.events.length > 50) this.events.shift();
      }
    };
  }

  async open() {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP WebSocket open timeout')), 8000);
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

  send(method, params = {}, sessionId = undefined, timeoutMs = 35000) {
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

  async eval(sessionId, expression, awaitPromise = true, timeoutMs = 40000) {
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

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function pollUntil(fn, timeoutMs = 10000, intervalMs = 100, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let lastVal;
  let lastErr = null;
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

async function resizeWindowTo1280x820(cdp, windowTargetId, sessionId, bringToFront = true) {
  let resized = false;
  if (windowTargetId) {
    try {
      const { windowId } = await cdp.send('Browser.getWindowForTarget', { targetId: windowTargetId });
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { left: 40, top: 40, width: 1280, height: 820, windowState: 'normal' },
      });
      resized = true;
    } catch (err) {
      console.warn(`[WARN] Browser.setWindowBounds failed for ${windowTargetId}: ${err.message}`);
    }
  }
  if (!resized) {
    await cdp
      .send(
        'Emulation.setDeviceMetricsOverride',
        { width: 1280, height: 820, deviceScaleFactor: 2, mobile: false },
        sessionId
      )
      .catch(() => {});
  }
  if (bringToFront) {
    await cdp.send('Page.bringToFront', {}, sessionId).catch(() => {});
  }
  await sleep(350);
}

async function captureWindowPng(cdp, windowTargetId, sessionId, filename) {
  await resizeWindowTo1280x820(cdp, windowTargetId, sessionId);
  const { data } = await cdp.send(
    'Page.captureScreenshot',
    { format: 'png', fromSurface: true },
    sessionId,
    20000
  );
  assert(data && data.length > 100, `Empty screenshot data for ${filename}`);
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const outPath = path.join(SCREENSHOT_DIR, filename);
  const buf = Buffer.from(data, 'base64');
  fs.writeFileSync(outPath, buf);
  assert(buf.length > 20 * 1024, `Screenshot ${outPath} too small (${buf.length} bytes <= 20KB)`);
  console.log(`[SCREENSHOT] ${outPath} (${buf.length} bytes)`);
  return outPath;
}

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function decodePngRgba(pngBuf) {
  assert(pngBuf.subarray(0, 8).equals(PNG_SIG), 'Invalid PNG signature');
  let pos = 8;
  let w = 0;
  let h = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (pos + 8 <= pngBuf.length) {
    const len = pngBuf.readUInt32BE(pos);
    const type = pngBuf.toString('ascii', pos + 4, pos + 8);
    const data = pngBuf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  assert.strictEqual(bitDepth, 8, `Unsupported PNG bit depth: ${bitDepth}`);
  assert(colorType === 6 || colorType === 2, `Unsupported PNG colorType: ${colorType}`);
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = 1 + w * bpp;
  const decoded = Buffer.alloc(h * w * bpp);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * stride];
    const row = raw.subarray(y * stride + 1, (y + 1) * stride);
    const dst = decoded.subarray(y * w * bpp, (y + 1) * w * bpp);
    const prev = y > 0 ? decoded.subarray((y - 1) * w * bpp, y * w * bpp) : null;
    for (let i = 0; i < w * bpp; i++) {
      const x = row[i];
      const a = i >= bpp ? dst[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      let p = x;
      if (ft === 1) p = (x + a) & 0xff;
      else if (ft === 2) p = (x + b) & 0xff;
      else if (ft === 3) p = (x + ((a + b) >> 1)) & 0xff;
      else if (ft === 4) {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        p = (x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      dst[i] = p;
    }
  }
  if (colorType === 6) return { w, h, rgba: decoded };
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0, j = 0; i < decoded.length; i += 3, j += 4) {
    rgba[j] = decoded[i];
    rgba[j + 1] = decoded[i + 1];
    rgba[j + 2] = decoded[i + 2];
    rgba[j + 3] = 255;
  }
  return { w, h, rgba };
}

function encodePngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = 1 + w * 4;
  const raw = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * w * 4, (y + 1) * w * 4);
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIG,
    encodePngChunk('IHDR', ihdr),
    encodePngChunk('IDAT', compressed),
    encodePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function blitScaledRgba(src, dst, dx, dy, dw, dh) {
  if (dw <= 0 || dh <= 0 || src.w <= 0 || src.h <= 0) return;
  for (let y = 0; y < dh; y++) {
    const dstY = dy + y;
    if (dstY < 0 || dstY >= dst.h) continue;
    const syFloat = ((y + 0.5) * src.h) / dh - 0.5;
    const sy0 = Math.max(0, Math.min(src.h - 1, Math.floor(syFloat)));
    const sy1 = Math.max(0, Math.min(src.h - 1, sy0 + 1));
    const fy = Math.max(0, Math.min(1, syFloat - sy0));
    for (let x = 0; x < dw; x++) {
      const dstX = dx + x;
      if (dstX < 0 || dstX >= dst.w) continue;
      const sxFloat = ((x + 0.5) * src.w) / dw - 0.5;
      const sx0 = Math.max(0, Math.min(src.w - 1, Math.floor(sxFloat)));
      const sx1 = Math.max(0, Math.min(src.w - 1, sx0 + 1));
      const fx = Math.max(0, Math.min(1, sxFloat - sx0));

      const i00 = (sy0 * src.w + sx0) * 4;
      const i10 = (sy0 * src.w + sx1) * 4;
      const i01 = (sy1 * src.w + sx0) * 4;
      const i11 = (sy1 * src.w + sx1) * 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const sr = src.rgba[i00] * w00 + src.rgba[i10] * w10 + src.rgba[i01] * w01 + src.rgba[i11] * w11;
      const sg = src.rgba[i00 + 1] * w00 + src.rgba[i10 + 1] * w10 + src.rgba[i01 + 1] * w01 + src.rgba[i11 + 1] * w11;
      const sb = src.rgba[i00 + 2] * w00 + src.rgba[i10 + 2] * w10 + src.rgba[i01 + 2] * w01 + src.rgba[i11 + 2] * w11;
      const sa = (src.rgba[i00 + 3] * w00 + src.rgba[i10 + 3] * w10 + src.rgba[i01 + 3] * w01 + src.rgba[i11 + 3] * w11) / 255;

      const doff = (dstY * dst.w + dstX) * 4;
      const invA = 1 - sa;
      dst.rgba[doff] = Math.round(sr * sa + dst.rgba[doff] * invA);
      dst.rgba[doff + 1] = Math.round(sg * sa + dst.rgba[doff + 1] * invA);
      dst.rgba[doff + 2] = Math.round(sb * sa + dst.rgba[doff + 2] * invA);
      dst.rgba[doff + 3] = 255;
    }
  }
}

function alphaCompositeOver(src, dst) {
  assert.strictEqual(src.w, dst.w);
  assert.strictEqual(src.h, dst.h);
  for (let i = 0; i < src.rgba.length; i += 4) {
    const sa = src.rgba[i + 3];
    if (sa === 0) continue;
    if (sa === 255) {
      dst.rgba[i] = src.rgba[i];
      dst.rgba[i + 1] = src.rgba[i + 1];
      dst.rgba[i + 2] = src.rgba[i + 2];
      dst.rgba[i + 3] = 255;
    } else {
      const a = sa / 255;
      const invA = 1 - a;
      dst.rgba[i] = Math.round(src.rgba[i] * a + dst.rgba[i] * invA);
      dst.rgba[i + 1] = Math.round(src.rgba[i + 1] * a + dst.rgba[i + 1] * invA);
      dst.rgba[i + 2] = Math.round(src.rgba[i + 2] * a + dst.rgba[i + 2] * invA);
      dst.rgba[i + 3] = 255;
    }
  }
}

async function captureCompositedStageAndShellPng(cdp, { windowTargetId, shellSid, stageSid, dtSid, filename }) {
  await resizeWindowTo1280x820(cdp, windowTargetId, shellSid);
  const layout = await cdp.eval(
    shellSid,
    `(() => {
      const stage = document.getElementById('arc-web-stage');
      const frame = document.querySelector('.arc-frame-perimeter');
      const frameRect = frame ? frame.getBoundingClientRect() : null;
      const r =
        frameRect && frameRect.width > 10 && frameRect.height > 10
          ? frameRect
          : stage
            ? stage.getBoundingClientRect()
            : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
      return {
        winW: window.innerWidth,
        winH: window.innerHeight,
        dpr: window.devicePixelRatio || 1,
        stageRect: { left: r.left, top: r.top, width: r.width, height: r.height },
      };
    })()`,
    false
  );
  assert(layout && layout.stageRect && layout.stageRect.width > 100, `Invalid stageRect for ${filename}`);

  const stageShot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true }, stageSid, 20000);
  const dtShot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true }, dtSid, 20000);
  const shellShot = await cdp.send(
    'Page.captureScreenshot',
    { format: 'png', fromSurface: true, omitBackground: true },
    shellSid,
    20000
  );

  const stageImg = decodePngRgba(Buffer.from(stageShot.data, 'base64'));
  const dtImg = decodePngRgba(Buffer.from(dtShot.data, 'base64'));
  const shellImg = decodePngRgba(Buffer.from(shellShot.data, 'base64'));

  const scaleX = shellImg.w / Math.max(1, layout.winW);
  const scaleY = shellImg.h / Math.max(1, layout.winH);
  const sx = Math.round(layout.stageRect.left * scaleX);
  const sy = Math.round(layout.stageRect.top * scaleY);
  const sw = Math.round(layout.stageRect.width * scaleX);
  const sh = Math.round(layout.stageRect.height * scaleY);

  // Verify the shell WebUI .arc-web-stage cutout is genuinely transparent in shellImg
  const cx = Math.min(shellImg.w - 1, Math.max(0, sx + Math.floor(sw * 0.65)));
  const cy = Math.min(shellImg.h - 1, Math.max(0, sy + Math.floor(sh * 0.5)));
  const centerAlpha = shellImg.rgba[(cy * shellImg.w + cx) * 4 + 3];
  assert(centerAlpha < 32, `${filename}: expected transparent .arc-web-stage cutout (alpha=${centerAlpha})`);

  const canvas = { w: shellImg.w, h: shellImg.h, rgba: Buffer.alloc(shellImg.w * shellImg.h * 4) };
  for (let i = 0; i < canvas.rgba.length; i += 4) {
    canvas.rgba[i] = 16;
    canvas.rgba[i + 1] = 16;
    canvas.rgba[i + 2] = 30;
    canvas.rgba[i + 3] = 255;
  }

  const dtH = dtImg.h > 40 && dtImg.h < Math.round(sh * 0.72) ? dtImg.h : Math.round(sh * 0.38);
  const topH = Math.max(1, sh - dtH);
  blitScaledRgba(stageImg, canvas, sx, sy, sw, topH);
  blitScaledRgba(dtImg, canvas, sx, sy + topH, sw, dtH);
  alphaCompositeOver(shellImg, canvas);

  const outBuf = encodePngRgba(canvas.w, canvas.h, canvas.rgba);
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const outPath = path.join(SCREENSHOT_DIR, filename);
  fs.writeFileSync(outPath, outBuf);
  assert(outBuf.length > 20 * 1024, `Screenshot ${outPath} too small (${outBuf.length} bytes <= 20KB)`);
  console.log(`[COMPOSITE SCREENSHOT] ${outPath} (${outBuf.length} bytes, ${canvas.w}x${canvas.h}, topH=${topH}, dtH=${dtH})`);
  return outPath;
}

async function assertDockPillGeometry(cdp, sid, label) {
  const geom = await pollUntil(
    () =>
      cdp.eval(
        sid,
        `(() => {
          const pill = document.getElementById('dt-dock-pill');
          const closeBtn = document.getElementById('dt-dock-close');
          if (!pill || !closeBtn || pill.hidden) return null;
          const pr = pill.getBoundingClientRect();
          const cr = closeBtn.getBoundingClientRect();
          if (pr.width <= 0 || cr.width <= 0) return null;
          return {
            inlineSidebar: pill.dataset.inlineSidebar === 'true',
            pillRect: { left: pr.left, right: pr.right, width: pr.width, height: pr.height },
            closeRect: { left: cr.left, right: cr.right, width: cr.width, height: cr.height },
          };
        })()`,
        false
      ),
    5000,
    100,
    `${label} #dt-dock-pill visible geometry`
  );
  const { inlineSidebar, pillRect, closeRect } = geom;
  assert(
    closeRect.width >= 20 &&
      closeRect.right <= pillRect.right + 0.5 &&
      closeRect.right <= (inlineSidebar ? 244.5 : 1280),
    `${label} #dt-dock-close clipped or malformed: ${JSON.stringify(geom)}`
  );
  return geom;
}

function createTempAdguardExtensionDir(baseDir) {
  const extDir = path.join(baseDir, 'mock-adguard-ext');
  fs.mkdirSync(extDir, { recursive: true });
  fs.writeFileSync(
    path.join(extDir, 'manifest.json'),
    JSON.stringify(
      {
        manifest_version: 3,
        name: 'AdGuard E2E Helper',
        version: '1.0.0',
        description: 'MV3 test extension for anchored popup and co-op checks',
        permissions: ['tabs'],
        action: {
          default_title: 'AdGuard E2E Helper',
          default_popup: 'popup.html',
        },
        options_page: 'options.html',
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(extDir, 'popup.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body style="min-width:280px;padding:12px;font-family:system-ui"><h3>AdGuard Helper</h3><div id="active-url">loading</div><script src="popup.js"></script></body></html>'
  );
  fs.writeFileSync(
    path.join(extDir, 'popup.js'),
    'chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => { const u = (tabs && tabs[0] && tabs[0].url) || "NO_ACTIVE_TAB"; document.getElementById("active-url").textContent = u; });\n'
  );
  fs.writeFileSync(
    path.join(extDir, 'options.html'),
    '<!doctype html><html><body><h1>AdGuard E2E Options</h1></body></html>'
  );
  return extDir;
}

async function verifyTrafficLightsAndState(cdp, sid, modeLabel, { checkUnfocusedClass = true, focusSid = sid } = {}) {
  await cdp.send('Page.bringToFront', {}, focusSid).catch(() => {});
  await sleep(180);
  const res = await cdp.eval(
    sid,
    `(async () => {
      const root = document.getElementById('arc-window');
      const allLights = Array.from(document.querySelectorAll('.window-traffic-lights'));
      const tlGroup =
        allLights.find((el) => {
          if (el.closest('[hidden], .top-edge-reveal-pill, .floating-traffic-pill, dialog:not([open])')) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        }) || allLights[0];
      const closeBtn = tlGroup ? tlGroup.querySelector('.tl-close') : null;
      const minBtn = tlGroup ? tlGroup.querySelector('.tl-minimize') : null;
      const zoomBtn = tlGroup ? tlGroup.querySelector('.tl-zoom') : null;
      const st = await window.arc.windowControl('get-state');
      const rect = tlGroup ? tlGroup.getBoundingClientRect() : null;
      return {
        hasRoot: Boolean(root),
        unfocusedClass: Boolean(root && root.classList.contains('window-unfocused')),
        windowFocusedAttr: root ? root.dataset.windowFocused : null,
        hasButtons: Boolean(tlGroup && closeBtn && minBtn && zoomBtn),
        rectW: rect ? rect.width : 0,
        rectH: rect ? rect.height : 0,
        st,
      };
    })()`
  );
  assert.strictEqual(res.hasRoot, true, `${modeLabel}: missing #arc-window`);
  assert.strictEqual(res.hasButtons, true, `${modeLabel}: missing .window-traffic-lights buttons`);
  assert(res.rectW > 10 && res.rectH > 6, `${modeLabel}: traffic lights must have rendered size, got ${res.rectW}x${res.rectH}`);
  assert.strictEqual(res.st?.ok, true, `${modeLabel}: windowControl('get-state') must return ok: true`);
  assert.strictEqual(typeof res.st?.focused, 'boolean', `${modeLabel}: get-state must return boolean focused`);
  assert.strictEqual(typeof res.st?.fullscreen, 'boolean', `${modeLabel}: get-state must return boolean fullscreen`);
  assert.strictEqual(typeof res.st?.fullScreen, 'boolean', `${modeLabel}: get-state must return boolean fullScreen`);
  assert.strictEqual(typeof res.st?.maximized, 'boolean', `${modeLabel}: get-state must return boolean maximized`);
  if (res.st.focused) {
    if (checkUnfocusedClass) {
      assert.strictEqual(res.unfocusedClass, false, `${modeLabel}: must NOT have .window-unfocused when focused`);
    }
    assert.notStrictEqual(res.windowFocusedAttr, 'false', `${modeLabel}: dataset.windowFocused must not be 'false' when focused`);
  } else {
    assert.strictEqual(res.windowFocusedAttr, 'false', `${modeLabel}: dataset.windowFocused must sync to 'false' when backgrounded`);
    const focusedSync = await cdp.eval(
      sid,
      `(() => {
        window.__omniBridgeEvent('arc:command', 'window-focus-state', { focused: true });
        const root = document.getElementById('arc-window');
        return {
          unfocusedClass: Boolean(root && root.classList.contains('window-unfocused')),
          windowFocusedAttr: root ? root.dataset.windowFocused : null,
        };
      })()`,
      false
    );
    if (checkUnfocusedClass) {
      assert.strictEqual(focusedSync.unfocusedClass, false, `${modeLabel}: .window-unfocused must clear on window-focus-state`);
    }
    assert.strictEqual(focusedSync.windowFocusedAttr, 'true', `${modeLabel}: dataset.windowFocused must become 'true' on window-focus-state`);
  }
  return res;
}

async function verifyHoverSidebarAndTopPill(cdp, sid, modeLabel, options = {}) {
  const { collapseFn, expandFn, topPillId, findRowId } = options;

  await cdp.eval(sid, `(${collapseFn})()`);
  await pollUntil(
    () =>
      cdp.eval(
        sid,
        `(async () => {
          const w = document.getElementById('arc-window');
          const sb = document.querySelector('.arc-sidebar');
          const hit = await window.arc.getLayerHitTestState();
          return Boolean(
            w &&
            w.dataset.sidebarState === 'hidden' &&
            w.dataset.sidebarClosing !== 'true' &&
            sb &&
            getComputedStyle(sb).display !== 'none' &&
            hit &&
            hit.floatingOpen === false &&
            hit.overlayActive === false &&
            hit.topOverlay === false &&
            hit.mcvAboveShell === true &&
            hit.stageW > 300 &&
            hit.stageH > 300
          );
        })()`
      ),
    6000,
    80,
    `${modeLabel} sidebar hidden (still in DOM, mcvAboveShell=true)`
  );

  // Trigger edge-hover-enter -> floating
  await cdp.eval(
    sid,
    `window.__omniBridgeEvent('arc:command', 'edge-hover-enter', { relX: 4, relY: 200 }); true;`,
    false
  );
  await pollUntil(
    () =>
      cdp.eval(
        sid,
        `(async () => {
          const w = document.getElementById('arc-window');
          const hit = await window.arc.getLayerHitTestState();
          return Boolean(
            w &&
            w.dataset.sidebarState === 'floating' &&
            hit &&
            hit.floatingOpen === true &&
            hit.topOverlay === true &&
            hit.mcvAboveShell === false
          );
        })()`
      ),
    6000,
    80,
    `${modeLabel} sidebar floating + floatingOpen === true + topOverlay === true`
  );

  // Trigger edge-hover-leave -> retracted back to hidden
  await cdp.eval(
    sid,
    `window.__omniBridgeEvent('arc:command', 'edge-hover-leave', { relX: 520, relY: 320 }); true;`,
    false
  );
  let edgeLeaveTicks = 0;
  await pollUntil(
    () => {
      edgeLeaveTicks++;
      return cdp.eval(
        sid,
        `(async () => {
          const w = document.getElementById('arc-window');
          if (${edgeLeaveTicks === 12 || edgeLeaveTicks === 30} && w && w.dataset.sidebarState === 'floating') {
            window.__omniBridgeEvent('arc:command', 'edge-hover-leave', { relX: 520, relY: 320 });
          }
          const hit = await window.arc.getLayerHitTestState();
          return Boolean(
            w &&
            w.dataset.sidebarState === 'hidden' &&
            w.dataset.sidebarClosing !== 'true' &&
            hit &&
            hit.floatingOpen === false &&
            hit.overlayActive === false &&
            hit.topOverlay === false &&
            hit.mcvAboveShell === true &&
            hit.stageW > 300 &&
            hit.stageH > 300
          );
        })()`
      );
    },
    6000,
    80,
    `${modeLabel} sidebar retracted to hidden (mcvAboveShell=true)`
  );

  // Top-edge hover enter -> pill appears, then leave -> hides
  await cdp.eval(
    sid,
    `window.__omniBridgeEvent('arc:command', 'top-edge-hover-enter', { relX: 200, relY: 2 }); true;`,
    false
  );
  await pollUntil(
    () =>
      cdp.eval(
        sid,
        `(() => {
          const pill = document.getElementById(${JSON.stringify(topPillId)});
          if (!pill || pill.hidden) return false;
          const st = getComputedStyle(pill);
          return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity || '1') > 0.05;
        })()`,
        false
      ),
    5000,
    80,
    `${modeLabel} #${topPillId} visible on top-edge-hover-enter`
  );
  await cdp.eval(
    sid,
    `window.__omniBridgeEvent('arc:command', 'top-edge-hover-leave', { relX: 520, relY: 320 }); true;`,
    false
  );
  let topLeaveTicks = 0;
  await pollUntil(
    async () => {
      topLeaveTicks++;
      return cdp.eval(
        sid,
        `(async () => {
          const w = document.getElementById('arc-window');
          const pill = document.getElementById(${JSON.stringify(topPillId)});
          if (!pill) return false;
          const hiddenOk = (${JSON.stringify(topPillId)} === 'top-edge-reveal-pill')
            ? Boolean(pill.hidden && w?.dataset?.topEdgePeek !== 'true')
            : (Boolean(pill.hidden) || w?.dataset?.topEdgeReveal !== 'true');
          if (!hiddenOk) {
            if (${topLeaveTicks === 12 || topLeaveTicks === 30}) {
              window.__omniBridgeEvent('arc:command', 'top-edge-hover-leave', { relX: 520, relY: 320 });
            }
            return false;
          }
          const hit = await window.arc.getLayerHitTestState();
          return Boolean(hit && hit.overlayActive === false && hit.topOverlay === false && hit.mcvAboveShell === true);
        })()`
      );
    },
    5000,
    80,
    `${modeLabel} #${topPillId} hidden after top-edge-hover-leave (mcvAboveShell=true)`
  );

  // Floating Find Bar while sidebar is hidden
  if (findRowId) {
    await cdp.eval(
      sid,
      `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true, bubbles: true, cancelable: true })); true;`,
      false
    );
    await pollUntil(
      () =>
        cdp.eval(
          sid,
          `(() => {
            const fr = document.getElementById(${JSON.stringify(findRowId)});
            return Boolean(fr && !fr.hidden && getComputedStyle(fr).display !== 'none');
          })()`,
          false
        ),
      4000,
      80,
      `${modeLabel} floating #${findRowId} opens while sidebar hidden`
    );
    await cdp.eval(
      sid,
      `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); true;`,
      false
    );
    await pollUntil(
      () =>
        cdp.eval(
          sid,
          `Boolean(document.getElementById(${JSON.stringify(findRowId)})?.hidden)`,
          false
        ),
      4000,
      80,
      `${modeLabel} floating #${findRowId} closes on Esc`
    );
  }

  // Re-expand sidebar cleanly
  await cdp.eval(sid, `(${expandFn})()`);
  await pollUntil(
    () =>
      cdp.eval(
        sid,
        `(async () => {
          const w = document.getElementById('arc-window');
          const hit = await window.arc.getLayerHitTestState();
          return Boolean(
            w &&
            w.dataset.sidebarState === 'anchored' &&
            hit &&
            hit.floatingOpen === false &&
            hit.overlayActive === false &&
            hit.topOverlay === false &&
            hit.mcvAboveShell === true &&
            hit.stageW > 300 &&
            hit.stageH > 300
          );
        })()`
      ),
    5000,
    80,
    `${modeLabel} sidebar re-anchored (mcvAboveShell=true)`
  );
}

async function dispatchRealWheelAndAssertScroll(cdp, stageSid, label) {
  await pollUntil(
    () =>
      cdp.eval(
        stageSid,
        `(() => {
          const de = document.documentElement;
          return Boolean(
            document.readyState === 'complete' &&
            de &&
            de.clientWidth > 200 &&
            de.clientHeight > 200 &&
            de.scrollHeight > window.innerHeight + 300
          );
        })()`,
        false
      ),
    8000,
    100,
    `${label} scrollable webpage layout`
  );
  await cdp.eval(stageSid, 'window.scrollTo(0, 0); true;', false);
  await pollUntil(
    () => cdp.eval(stageSid, 'window.scrollY < 5', false),
    3000,
    50,
    `${label} scroll reset to top`
  );
  for (let i = 0; i < 3; i++) {
    await cdp.send(
      'Input.dispatchMouseEvent',
      {
        type: 'mouseWheel',
        x: 240,
        y: 260,
        deltaX: 0,
        deltaY: 280,
      },
      stageSid
    );
    await sleep(60);
  }
  return pollUntil(
    () =>
      cdp.eval(
        stageSid,
        `(() => {
          const y = window.scrollY;
          return y > 150 ? { scrollY: y, innerH: window.innerHeight, scrollH: document.documentElement.scrollHeight } : null;
        })()`,
        false
      ),
    5000,
    80,
    `${label} mouseWheel webpage scroll (scrollY > 150)`
  );
}

async function verifyAuxiliaryWebpageScroll(cdp, shellSid, stageSid, modeLabel, options = {}) {
  const { collapseFn, expandFn, expectedStageX } = options;
  const hitAnchored = await pollUntil(
    () =>
      cdp.eval(
        shellSid,
        `(async () => {
          const hit = await window.arc.getLayerHitTestState();
          return hit &&
            hit.topOverlay === false &&
            hit.mcvAboveShell === true &&
            hit.overlayActive === false &&
            hit.floatingOpen === false &&
            hit.stageW > 300 &&
            hit.stageH > 300
            ? hit
            : null;
        })()`
      ),
    6000,
    80,
    `${modeLabel} initial z-order (mcvAboveShell=true, topOverlay=false)`
  );
  if (expectedStageX !== undefined) {
    assert.strictEqual(
      hitAnchored.stageX,
      expectedStageX,
      `${modeLabel} expected stageX=${expectedStageX}, got ${hitAnchored.stageX}`
    );
  }
  const s1 = await dispatchRealWheelAndAssertScroll(cdp, stageSid, `${modeLabel} anchored`);

  if (collapseFn && expandFn) {
    await cdp.eval(shellSid, `(${collapseFn})()`);
    await pollUntil(
      () =>
        cdp.eval(
          shellSid,
          `(async () => {
            const w = document.getElementById('arc-window');
            const hit = await window.arc.getLayerHitTestState();
            return w &&
              w.dataset.sidebarState === 'hidden' &&
              w.dataset.sidebarClosing !== 'true' &&
              hit &&
              hit.topOverlay === false &&
              hit.mcvAboveShell === true &&
              hit.floatingOpen === false &&
              hit.overlayActive === false &&
              hit.stageW > 300 &&
              hit.stageH > 300
              ? hit
              : null;
          })()`
        ),
      6000,
      80,
      `${modeLabel} collapsed z-order (mcvAboveShell=true, topOverlay=false)`
    );
    const s2 = await dispatchRealWheelAndAssertScroll(cdp, stageSid, `${modeLabel} collapsed`);

    await cdp.eval(shellSid, `(${expandFn})()`);
    await pollUntil(
      () =>
        cdp.eval(
          shellSid,
          `(async () => {
            const w = document.getElementById('arc-window');
            const hit = await window.arc.getLayerHitTestState();
            return w &&
              w.dataset.sidebarState === 'anchored' &&
              hit &&
              hit.topOverlay === false &&
              hit.mcvAboveShell === true &&
              hit.floatingOpen === false &&
              hit.overlayActive === false &&
              hit.stageW > 300 &&
              hit.stageH > 300
              ? hit
              : null;
          })()`
        ),
      6000,
      80,
      `${modeLabel} re-expanded z-order (mcvAboveShell=true, topOverlay=false)`
    );
    return { hitAnchored, scrollAnchored: s1.scrollY, scrollCollapsed: s2.scrollY };
  }

  return { hitAnchored, scrollAnchored: s1.scrollY };
}

async function main() {
  assert(fs.existsSync(APP_BIN), `Missing native binary: ${APP_BIN}`);
  assert(!fs.existsSync('/Applications/Omni Browser.app'), 'Legacy /Applications/Omni Browser.app must stay deleted');

  let passedChecks = 0;
  const recordPass = (msg) => {
    passedChecks++;
    console.log(`[PASS #${passedChecks}] ${msg}`);
  };

  let server = null;
  let child = null;
  let cdp = null;
  let shSid = null;
  let exitInfo = null;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-unification-e2e-'));
  const browserLogPath = path.join(userDataDir, 'browser.log');
  const outFd = fs.openSync(browserLogPath, 'w');
  const dbgPort = await getFreePort();

  const globalWatchdog = setTimeout(() => {
    console.error('[FATAL TIMEOUT] Unification E2E exceeded 240s watchdog');
    try {
      if (cdp) cdp.close();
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
  }, 360000);
  globalWatchdog.unref?.();

  const baselineIps = snapshotIpsFiles();
  const realStateBefore = getFileFingerprint(USER_REAL_STATE);

  const hits = {
    page: 0,
    page2: 0,
    allowPage: 0,
    adsbygoogle: 0,
    adBanner: 0,
    regionalCustom: 0,
  };

  let testFailed = true;
  try {
    server = http.createServer((req, res) => {
      const host = String(req.headers.host || '').split(':')[0].toLowerCase();
      const urlPath = req.url.split('?')[0];
      const srvPort = server.address().port;

      if (urlPath === '/page') {
        hits.page++;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Omni Unification Target</title>
</head>
<body>
  <h1>Omni Unification Page</h1>
  <a id="next-link" href="/page2">Go to Page 2</a>
  <div id="find-needle">OMNI_UNIFICATION_FIND_NEEDLE</div>
  <div id="zap-wrapper">
    <div id="zap-card" class="promo-card">
      <span id="zap-target" class="ad-chip">Sponsored Ad Element</span>
    </div>
  </div>
  <div id="scroll-spacer" style="height: 3400px; padding-top: 24px;">Scrollable Content</div>
  <script src="http://pagead2.googlesyndication.com:${srvPort}/pagead/js/adsbygoogle.js"></script>
  <script src="http://ads.rearc-test.local:${srvPort}/ad-banner.js"></script>
</body>
</html>`);
        return;
      }
      if (urlPath === '/page2') {
        hits.page2++;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>Omni Page Two</title></head><body><h1>Page Two</h1></body></html>');
        return;
      }
      if (urlPath === '/allow-page') {
        hits.allowPage++;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html><head><title>Allowlist Test</title></head>
<body>
  <h1>Allowlist Test Page</h1>
  <script src="http://ads.rearc-test.local:${srvPort}/ad-banner.js"></script>
</body></html>`);
        return;
      }
      if (urlPath === '/pagead/js/adsbygoogle.js' || host.includes('googlesyndication')) {
        hits.adsbygoogle++;
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end('window.__adsbyGoogleLoaded = true;');
        return;
      }
      if (urlPath === '/ad-banner.js') {
        hits.adBanner++;
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end('window.__adBannerLoaded = true;');
        return;
      }
      if (urlPath === '/regional-custom.txt') {
        hits.regionalCustom++;
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('! Title: E2E Regional KR\n||ads.regional-kr-e2e.local^\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>OK</body></html>');
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;

    const hostRules = [
      'MAP unification.rearc-test.local 127.0.0.1',
      'MAP ads.rearc-test.local 127.0.0.1',
      'MAP allow-test.local 127.0.0.1',
      'MAP pagead2.googlesyndication.com 127.0.0.1',
    ].join(',');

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
        `--host-resolver-rules=${hostRules}`,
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
    let lastFetchErr = '';
    for (let i = 0; i < 360; i++) {
      if (exitInfo !== null) {
        let logTail = '';
        try {
          logTail = fs.readFileSync(browserLogPath, 'utf8').split('\n').slice(-25).join('\n');
        } catch {}
        throw new Error(`Browser exited prematurely before CDP ready: ${JSON.stringify(exitInfo)}\n${logTail}`);
      }
      await sleep(250);
      try {
        const resp = await fetch(`http://127.0.0.1:${dbgPort}/json/version`);
        if (resp.ok) {
          wsUrl = (await resp.json()).webSocketDebuggerUrl;
          break;
        }
        lastFetchErr = `HTTP ${resp.status}`;
      } catch (e) {
        lastFetchErr = e?.message || String(e);
      }
    }
    if (!wsUrl) {
      let logTail = '';
      try {
        logTail = fs.readFileSync(browserLogPath, 'utf8').split('\n').slice(-35).join('\n');
      } catch {}
      assert(wsUrl, `Failed to obtain CDP /json/version WebSocket URL on port ${dbgPort} (lastErr=${lastFetchErr}).\n${logTail}`);
    }

    cdp = new CdpClient(wsUrl);
    await cdp.open();

    const initTargets = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        const sh = list.find((t) => t.url.startsWith('chrome://omni-shell'));
        const st = list.find((t) => t.url.startsWith('chrome://omni-start'));
        return sh && st ? { list, sh, st } : null;
      },
      12000,
      200,
      'initial omni-shell and omni-start targets'
    );

    const shellTarget = initTargets.sh;
    const startTarget = initTargets.st;
    shSid = await attachTarget(cdp, shellTarget.id);
    const stSid = await attachTarget(cdp, startTarget.id);

    await pollUntil(
      () =>
        cdp.eval(
          shSid,
          'Boolean(window.arc && typeof window.arc.getAdblockState === "function" && document.getElementById("btn-site-controls"))',
          false
        ),
      10000,
      150,
      'Main shell window.arc readiness'
    );

    await resizeWindowTo1280x820(cdp, startTarget.id, shSid, false);

    // -----------------------------------------------------------------------
    // 1. Main Traffic Lights & Focus/Fullscreen State
    // -----------------------------------------------------------------------
    const mainTl = await verifyTrafficLightsAndState(cdp, shSid, 'Main', { focusSid: stSid });
    recordPass(`Main Traffic Lights & windowControl('get-state') verified (focused=${mainTl.st.focused})`);

    // Seed temporary Space with favorites/pinned/today for Workspace window test
    const seedPageUrl = `http://unification.rearc-test.local:${port}/page`;
    const seedPage2Url = `http://unification.rearc-test.local:${port}/page2`;
    await cdp.eval(
      shSid,
      `(async () => {
        const st = await window.arc.loadState();
        const space = {
          id: 'space_e2e_ws',
          name: 'E2E Verification Space',
          profileId: 'work',
          icon: 'sparkles',
          color: '#7d9cff',
          favorites: [{ id: 'fav_e2e_1', title: 'E2E Favorite', pinnedTitle: 'E2E Favorite', url: ${JSON.stringify(seedPageUrl)}, pinnedUrl: ${JSON.stringify(seedPageUrl)} }],
          pinned: [{ id: 'pin_e2e_1', title: 'E2E Pinned', pinnedTitle: 'E2E Pinned', url: ${JSON.stringify(seedPage2Url)}, pinnedUrl: ${JSON.stringify(seedPage2Url)} }],
          today: [{ id: 'today_e2e_1', title: 'E2E Space Today', url: ${JSON.stringify(seedPageUrl)} }],
          activeTabId: 'today_e2e_1',
        };
        const spaces = Array.isArray(st.spaces) ? st.spaces.filter((s) => s.id !== 'space_e2e_ws') : [];
        spaces.push(space);
        st.spaces = spaces;
        st.topToolbarVisible = false;
        await window.arc.saveState(st);
        const btnTopHide = document.getElementById('btn-top-hide');
        const topBar = document.getElementById('top-dev-toolbar');
        if (topBar && !topBar.hidden && btnTopHide) btnTopHide.click();
        return true;
      })()`
    );

    // Navigate Main active tab to a real HTTP page (triggers adblock & gives real URL for popup/zap)
    const testPageUrl = `http://unification.rearc-test.local:${port}/page?utm_source=tracker&fbclid=abc`;
    await cdp.send('Page.navigate', { url: testPageUrl }, stSid, 20000);
    await pollUntil(
      () =>
        cdp.eval(
          stSid,
          'document.readyState === "complete" && location.href.includes("/page")',
          false
        ),
      10000,
      150,
      'Main active tab navigation to /page'
    );
    await sleep(400);

    // -----------------------------------------------------------------------
    // 2. Main Unified 3-State Hover Sidebar Drawer + Top-Edge Reveal Pill
    // -----------------------------------------------------------------------
    await verifyHoverSidebarAndTopPill(cdp, shSid, 'Main', {
      collapseFn: `() => {
        const bar = document.getElementById('top-dev-toolbar');
        if (bar && !bar.hidden) document.getElementById('btn-top-hide')?.click();
        window.__omniBridgeEvent('arc:command', 'toggle-sidebar', {});
      }`,
      expandFn: `() => window.__omniBridgeEvent('arc:command', 'toggle-sidebar', {})`,
      topPillId: 'top-edge-reveal-pill',
      findRowId: null,
    });
    recordPass('Main 3-state hover sidebar drawer (anchored <-> hidden <-> floating) & #top-edge-reveal-pill verified');

    // -----------------------------------------------------------------------
    // 3. AdGuard Direction A (Anchored Extension Popup + Incognito + Co-op)
    // -----------------------------------------------------------------------
    const extDir = createTempAdguardExtensionDir(userDataDir);
    const loadExtRes = await cdp.eval(
      shSid,
      `window.arc.loadUnpackedExtension('work', ${JSON.stringify(extDir)})`
    );
    assert.strictEqual(loadExtRes?.ok, true, `loadUnpackedExtension failed: ${JSON.stringify(loadExtRes)}`);
    const extId = loadExtRes.id;
    assert(extId && extId.length === 32, `Unexpected extension id: ${extId}`);
    assert.strictEqual(loadExtRes.isAdGuardExtension, true, 'Mock AdGuard helper should trigger isAdGuardExtension');

    const openPopRes = await cdp.eval(
      shSid,
      `window.arc.openExtensionPopup({ extId: ${JSON.stringify(extId)} })`
    );
    assert.strictEqual(openPopRes?.ok, true, `openExtensionPopup failed: ${JSON.stringify(openPopRes)}`);

    const popupTarget = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        assert.strictEqual(
          list.some((t) => t.url.includes('mode=little-arc')),
          false,
          `Extension popup MUST NOT open mode=little-arc window! Targets: ${JSON.stringify(list.map((t) => t.url))}`
        );
        return list.find((t) => t.url === `chrome-extension://${extId}/popup.html`) || null;
      },
      8000,
      100,
      'chrome-extension popup target'
    );

    const popSid = await attachTarget(cdp, popupTarget.id);
    const popupActiveUrl = await pollUntil(
      () =>
        cdp.eval(
          popSid,
          `(() => {
            const el = document.getElementById('active-url');
            const txt = el ? el.textContent.trim() : '';
            return txt && txt !== 'loading' ? txt : null;
          })()`,
          false
        ),
      6000,
      100,
      'popup.html chrome.tabs.query active URL'
    );
    assert(
      popupActiveUrl.includes(`unification.rearc-test.local:${port}/page`),
      `Popup chrome.tabs.query must return Main active tab URL, got: ${popupActiveUrl}`
    );

    await cdp.eval(shSid, 'window.arc.closeExtensionPopup()');
    const incogRes = await cdp.eval(shSid, `window.arc.extSetIncognito(${JSON.stringify(extId)}, true)`);
    assert.strictEqual(incogRes?.ok, true);
    assert.strictEqual(incogRes?.incognitoEnabled, true, 'extSetIncognito must enable incognito');

    const extList = await cdp.eval(shSid, `window.arc.listExtensions('work')`);
    assert.strictEqual(extList?.ok, true);
    assert.strictEqual(extList?.adguardExtensionDetected, true);
    assert.strictEqual(extList?.adguardExtensionCoop, true);
    const extEntry = (extList.extensions || []).find((e) => e.id === extId);
    assert(extEntry, 'Loaded extension missing from listExtensions()');
    assert.strictEqual(extEntry.enabled, true, 'Loaded unpacked extension must be enabled');
    assert.strictEqual(extEntry.incognitoEnabled, true, 'listExtensions() must reflect incognitoEnabled === true');
    assert.strictEqual(extEntry.hasPopup, true);

    const coopOff = await cdp.eval(shSid, 'window.arc.extSetCoop(false)');
    assert.strictEqual(coopOff?.adguardExtensionCoop, false);
    const coopOn = await cdp.eval(shSid, 'window.arc.extSetCoop(true)');
    assert.strictEqual(coopOn?.adguardExtensionCoop, true);

    recordPass(`AdGuard Direction A verified (anchored popup active-url=${popupActiveUrl}, incognito=true, co-op toggled)`);

    // Cleanly remove test extension so Direction B native engine runs at full force
    await cdp.eval(shSid, `window.arc.removeExtension('work', ${JSON.stringify(extId)})`);

    // -----------------------------------------------------------------------
    // 4. AdGuard Direction B (Full Native Suite + Settings Privacy 6-Tab UI)
    // -----------------------------------------------------------------------
    const adState = await cdp.eval(shSid, 'window.arc.getAdblockState()');
    assert.strictEqual(adState?.ok, true);
    assert.strictEqual(adState.adguardActiveCount, 6, `Expected adguardActiveCount === 6, got ${adState.adguardActiveCount}`);
    assert.strictEqual(adState.availableCatalog?.length, 21, `Expected 21 catalog lists, got ${adState.availableCatalog?.length}`);
    const cats = new Set(adState.availableCatalog.map((item) => item.category));
    for (const expectedCat of ['Ads', 'Privacy', 'Social', 'Annoyances', 'Security', 'Regional', 'YouTube']) {
      assert(cats.has(expectedCat), `Missing AdGuard category in availableCatalog: ${expectedCat}`);
    }
    recordPass('AdGuard catalog verified (adguardActiveCount=6, availableCatalog=21 across all 7 categories)');

    assert.strictEqual(
      adState.regionalCatalog?.length,
      55,
      `Expected 55 regionalCatalog lists, got ${adState.regionalCatalog?.length}`
    );
    for (const [fid, expectedLang] of [[214, 'vi'], [224, 'zh'], [227, 'ko'], [202, 'th']]) {
      const entry = adState.regionalCatalog.find((item) => Number(item.filterId) === fid);
      assert(entry, `Missing filterId ${fid} in adState.regionalCatalog`);
      assert(
        String(entry.languages || '').toLowerCase().includes(expectedLang),
        `Expected filterId ${fid} languages to include "${expectedLang}", got "${entry.languages}"`
      );
    }
    recordPass('AdGuard regionalCatalog verified (55 official language lists incl. filterId 214/224/227/202)');

    const rawAdGuardRules =
      "example.org#%#//scriptlet('set-constant', 'ads', 'false')\nexample.org#$#.ad-banner { display: none !important; }";
    const savedRules = await cdp.eval(
      shSid,
      `window.arc.saveCustomAdblockFilters(${JSON.stringify(rawAdGuardRules)})`
    );
    assert.strictEqual(savedRules?.ok, true);
    assert.strictEqual(savedRules.userCustomFilters.trim(), rawAdGuardRules, 'Raw userCustomFilters must be preserved');
    assert(
      savedRules.transpiledRules.includes('example.org##+js(set-constant, ads, false)'),
      `Missing transpiled scriptlet rule in: ${savedRules.transpiledRules}`
    );
    assert(
      savedRules.transpiledRules.includes('example.org##.ad-banner:style(display: none !important;)'),
      `Missing transpiled #$# style rule in: ${savedRules.transpiledRules}`
    );
    recordPass(`AdGuard rule transpiler verified (transpiledRuleCount=${savedRules.transpiledRuleCount})`);

    const stealthSet = await cdp.eval(
      shSid,
      'window.arc.setAdblockStealth({ enabled: true, stripTrackingParams: true, hideReferrer: true, sendGpcAndDnt: true, preventWebRtcLeak: true, blockThirdPartyCookies: true })'
    );
    assert.strictEqual(stealthSet?.ok, true);
    const stealthGet = await cdp.eval(shSid, 'window.arc.getAdblockStealth()');
    assert.strictEqual(stealthGet?.enabled, true);
    assert.strictEqual(stealthGet?.stripTrackingParams, true);
    assert.strictEqual(stealthGet?.hideReferrer, true);
    assert.strictEqual(stealthGet?.sendGpcAndDnt, true);
    assert.strictEqual(stealthGet?.preventWebRtcLeak, true);
    assert.strictEqual(stealthGet?.blockThirdPartyCookies, true);
    await cdp.eval(shSid, 'window.arc.setAdblockStealth({ hideReferrer: false, blockThirdPartyCookies: false })');
    recordPass('AdGuard Stealth Mode persistence verified');

    const alAdd = await cdp.eval(shSid, "window.arc.addAdblockAllowlist('allow-test.local')");
    assert.strictEqual(alAdd?.ok, true);
    assert((alAdd.domains || []).includes('allow-test.local'), 'allow-test.local must be added to allowlist');
    const alRm = await cdp.eval(shSid, "window.arc.removeAdblockAllowlist('allow-test.local')");
    assert.strictEqual(alRm?.ok, true);
    assert(!(alRm.domains || []).includes('allow-test.local'), 'allow-test.local must be removed from allowlist');
    recordPass('AdGuard Allowlist add/remove verified');

    // Drain queued AdGuard engine rebuilds from custom filters / allowlist before reload navigation
    await cdp.eval(shSid, 'window.arc.getAdblockState()', true, 30000);

    // Trigger blocked ad requests & verify Filtering Log
    const prevPageHits = hits.page;
    await cdp.send('Page.navigate', { url: `${testPageUrl}&logcheck=1` }, stSid, 25000);
    await pollUntil(
      () => (hits.page > prevPageHits ? true : null),
      30000,
      150,
      'HTTP /page hit for filtering log reload'
    );
    await sleep(300);
    await pollUntil(
      () => cdp.eval(stSid, 'document.readyState === "complete" && location.href.includes("logcheck=1")', false, 5000),
      20000,
      200,
      'navigate /page for filtering log'
    );
    const logRes = await pollUntil(
      async () => {
        const res = await cdp.eval(shSid, 'window.arc.getAdblockFilteringLog()');
        return res && Array.isArray(res.entries) && res.entries.length >= 1 ? res : null;
      },
      6000,
      150,
      'AdGuard filtering log entries'
    );
    assert.strictEqual(hits.adsbygoogle, 0, 'adsbygoogle.js must be blocked before hitting local HTTP server');
    assert(
      logRes.entries.some((e) => (e.requestUrl || '').includes('googlesyndication') || (e.requestUrl || '').includes('ad-banner')),
      `Filtering log should capture blocked test ad request, got: ${JSON.stringify(logRes.entries.slice(0, 5))}`
    );
    recordPass(`AdGuard Filtering Log verified (entries=${logRes.entries.length}, server hits adsbygoogle=0)`);

    // Export/Import round-trip
    const exported = await cdp.eval(shSid, "window.arc.exportAdblockConfig({ format: 'json' })");
    assert.strictEqual(exported?.ok, true);
    assert.strictEqual(exported?.config?.['protocol-version'], '1.0');
    await cdp.eval(shSid, "window.arc.addAdblockAllowlist('temp-before-import.local')");
    const imported = await cdp.eval(
      shSid,
      `window.arc.importAdblockConfig({ content: ${JSON.stringify(exported.content)}, format: 'json' })`
    );
    assert.strictEqual(imported?.ok, true);
    const alAfterImport = await cdp.eval(shSid, 'window.arc.getAdblockAllowlist()');
    assert(
      !(alAfterImport.domains || []).includes('temp-before-import.local'),
      'Import must restore allowlist cleanly from exported snapshot'
    );
    await cdp.eval(shSid, 'window.arc.getAdblockState()', true, 30000);
    recordPass('AdGuard JSON config export/import round-trip verified (protocol-version === "1.0")');

    // Shadow DOM Zap HUD
    let activeTabSid = stSid;
    await pollUntil(
      async () => {
        try {
          return await cdp.eval(activeTabSid, 'document.readyState === "complete"', false, 15000);
        } catch (err) {
          if (String(err.message).includes('Session with given id not found')) {
            const preZapTargets = await listTargets(dbgPort);
            const activePageTarget =
              preZapTargets.find((t) => t.type === 'page' && t.url.includes('/page')) || startTarget;
            activeTabSid = await attachTarget(cdp, activePageTarget.id);
          }
          return false;
        }
      },
      45000,
      250,
      'active page target ready before start-zap'
    );
    const zapRes = await cdp.eval(shSid, "window.arc.tabAction({ action: 'start-zap' })");
    assert.strictEqual(zapRes?.ok, true, `start-zap failed: ${JSON.stringify(zapRes)}`);
    await pollUntil(
      () => cdp.eval(activeTabSid, 'Boolean(document.getElementById("__omni_zap_hud_host__"))', false, 5000),
      15000,
      150,
      '#__omni_zap_hud_host__ injection'
    );
    const targetPt = await cdp.eval(
      activeTabSid,
      `(() => {
        const el = document.getElementById('zap-target');
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`,
      false,
      3000
    );
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: targetPt.x, y: targetPt.y, button: 'left', clickCount: 1 }, activeTabSid);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: targetPt.x, y: targetPt.y, button: 'left', clickCount: 1 }, activeTabSid);
    await cdp.send('DOM.enable', {}, activeTabSid);
    const domDoc = await cdp.send('DOM.getDocument', { depth: -1, pierce: true }, activeTabSid);
    const findNode = (node, pred) => {
      if (!node) return null;
      if (pred(node)) return node;
      for (const child of node.children || []) {
        const hit = findNode(child, pred);
        if (hit) return hit;
      }
      for (const sr of node.shadowRoots || []) {
        const hit = findNode(sr, pred);
        if (hit) return hit;
      }
      return null;
    };
    const hudNode = findNode(
      domDoc.root,
      (n) => (n.attributes || []).includes('__omni_zap_hud_host__')
    );
    assert(hudNode && Array.isArray(hudNode.shadowRoots) && hudNode.shadowRoots.length > 0, 'Zap HUD must mount ShadowRoot');
    const sliderNode = findNode(hudNode.shadowRoots[0], (n) => {
      if ((n.localName || '').toLowerCase() !== 'input') return false;
      const attrs = n.attributes || [];
      const typeIdx = attrs.indexOf('type');
      return typeIdx !== -1 && attrs[typeIdx + 1] === 'range';
    });
    assert(sliderNode, 'Zap Shadow DOM HUD must render range depth slider after clicking element');
    await cdp.send('Page.bringToFront', {}, activeTabSid).catch(() => {});
    await cdp.eval(activeTabSid, 'window.focus(); true;', false).catch(() => {});
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, activeTabSid);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, activeTabSid);
    let zapEscTicks = 0;
    await pollUntil(
      async () => {
        zapEscTicks++;
        const gone = await cdp.eval(activeTabSid, '!document.getElementById("__omni_zap_hud_host__")', false, 3000);
        if (gone) return true;
        if (zapEscTicks === 6) {
          await cdp.eval(
            activeTabSid,
            `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true })); true;`,
            false,
            3000
          ).catch(() => {});
        }
        return false;
      },
      4000,
      100,
      'Zap HUD Esc cleanup'
    );
    recordPass('AdGuard Shadow DOM #__omni_zap_hud_host__ with range depth slider verified');

    // Open Settings AdGuard Control Center -> verify 6-tab #adguard-subnav + accordions + capture Screenshot 1
    const settingsUi = await cdp.eval(
      shSid,
      `(async () => {
        document.getElementById('btn-site-controls')?.click();
        await new Promise((r) => setTimeout(r, 200));
        document.getElementById('scc-btn-adguard-settings')?.click();
        for (let i = 0; i < 90; i++) {
          await new Promise((r) => setTimeout(r, 200));
          const dlg = document.getElementById('arc-settings-dialog');
          const subnav = document.getElementById('adguard-subnav');
          const rows = document.querySelectorAll('#settings-adguard-lists .adguard-list-row').length;
          if (dlg?.open && subnav && rows >= 21) break;
        }
        const adguardTabActive = Boolean(document.querySelector('#arc-settings-dialog [data-settings-tab="adguard"].active'));
        document.querySelector('#adguard-subnav .adguard-subtab-btn[data-adguard-tab="filters"]')?.click();
        await new Promise((r) => setTimeout(r, 120));
        const subTabs = Array.from(document.querySelectorAll('#adguard-subnav .adguard-subtab-btn')).map((b) => b.dataset.adguardTab);
        const accordions = document.querySelectorAll('#settings-adguard-lists details.adguard-cat-accordion').length;
        const rows = document.querySelectorAll('#settings-adguard-lists .adguard-list-row').length;
        return { open: Boolean(document.getElementById('arc-settings-dialog')?.open), adguardTabActive, subTabs, accordions, rows };
      })()`
    );
    assert.strictEqual(settingsUi.open, true);
    assert.strictEqual(settingsUi.adguardTabActive, true, 'Dedicated AdGuard settings tab must be active');
    assert.deepStrictEqual(settingsUi.subTabs, ['general', 'filters', 'stealth', 'allowlist', 'rules', 'log']);
    assert(settingsUi.accordions >= 7, `Expected >= 7 category accordions in Filters tab, got ${settingsUi.accordions}`);
    assert(settingsUi.rows >= 21, `Expected >= 21 catalog rows in Settings UI, got ${settingsUi.rows}`);
    await captureWindowPng(cdp, startTarget.id, shSid, 'shot_main_adguard.png');

    // Open AdGuard Regional picker modal (#adguard-regional-dialog), search 55 lists, and add custom Regional URL
    const customRegionalUrl = `http://127.0.0.1:${port}/regional-custom.txt`;
    await cdp.eval(shSid, "document.getElementById('btn-open-regional-catalog')?.click(); true;", false);
    const regionalRowsCount = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(() => {
            const dlg = document.getElementById('adguard-regional-dialog');
            const rows = document.querySelectorAll('#adguard-regional-catalog-list .adguard-list-row').length;
            return dlg?.open && rows >= 55 ? rows : null;
          })()`,
          false
        ),
      10000,
      100,
      '#adguard-regional-dialog open with >= 55 rows'
    );
    assert(regionalRowsCount >= 55, `Expected >= 55 regional rows in modal, got ${regionalRowsCount}`);

    const koreanMatches = await cdp.eval(
      shSid,
      `(() => {
        const inp = document.getElementById('adguard-regional-search');
        inp.value = 'korean';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        return Array.from(document.querySelectorAll('#adguard-regional-catalog-list .adguard-list-row')).map((r) => ({
          url: r.dataset.filterUrl || '',
          text: r.textContent || '',
        }));
      })()`,
      false
    );
    assert(
      koreanMatches.length >= 1 && koreanMatches.length < 15,
      `Expected 1..14 Korean search matches, got ${koreanMatches.length}`
    );
    assert(
      koreanMatches.some((r) => /227\.txt|list-kr|korean/i.test(`${r.url} ${r.text}`)),
      `Expected Korean match (227.txt / List-KR / Korean), got: ${JSON.stringify(koreanMatches)}`
    );

    await cdp.eval(
      shSid,
      `(() => {
        const titleInp = document.getElementById('adguard-regional-custom-title');
        const urlInp = document.getElementById('adguard-regional-custom-url');
        const form = document.getElementById('adguard-regional-custom-form');
        titleInp.value = 'E2E Regional KR';
        urlInp.value = ${JSON.stringify(customRegionalUrl)};
        form.requestSubmit();
        return true;
      })()`,
      false
    );

    const addedRegionalCheck = await pollUntil(
      async () => {
        const st = await cdp.eval(shSid, 'window.arc.getAdblockState()');
        const sub = (st?.subscriptions || []).find((s) => s.url === customRegionalUrl);
        if (!sub || sub.category !== 'Regional') return null;
        const domCat = await cdp.eval(
          shSid,
          `(() => {
            const row = document.querySelector('#settings-adguard-lists [data-filter-url=' + JSON.stringify(${JSON.stringify(customRegionalUrl)}) + ']');
            if (!row) return null;
            const cat = row.closest('details.adguard-cat-accordion')?.querySelector('.adguard-cat-title')?.textContent?.trim() || '';
            return { cat, hasRemove: Boolean(row.querySelector('button.danger-text')) };
          })()`,
          false
        );
        return domCat && domCat.cat === 'Regional' ? { sub, domCat } : null;
      },
      12000,
      150,
      'custom Regional subscription added and rendered under Regional accordion'
    );
    assert.strictEqual(addedRegionalCheck.sub.category, 'Regional');
    assert.strictEqual(addedRegionalCheck.domCat.cat, 'Regional');
    assert.strictEqual(addedRegionalCheck.domCat.hasRemove, true);

    await cdp.eval(
      shSid,
      `document.querySelector('#settings-adguard-lists [data-filter-url=' + JSON.stringify(${JSON.stringify(customRegionalUrl)}) + '] button.danger-text')?.click(); true;`,
      false
    );
    await pollUntil(
      async () => {
        const st = await cdp.eval(shSid, 'window.arc.getAdblockState()');
        const stillInState = (st?.subscriptions || []).some((s) => s.url === customRegionalUrl);
        if (stillInState) return null;
        const stillInDom = await cdp.eval(
          shSid,
          `Boolean(document.querySelector('#settings-adguard-lists [data-filter-url=' + JSON.stringify(${JSON.stringify(customRegionalUrl)}) + ']'))`,
          false
        );
        return !stillInDom ? true : null;
      },
      10000,
      150,
      'custom Regional subscription removal'
    );

    await cdp.eval(shSid, "document.getElementById('btn-close-adguard-regional')?.click(); true;", false);
    const settingsStillOpen = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(() => {
            const regOpen = Boolean(document.getElementById('adguard-regional-dialog')?.open);
            const setOpen = Boolean(document.getElementById('arc-settings-dialog')?.open);
            return !regOpen ? setOpen : null;
          })()`,
          false
        ),
      6000,
      100,
      '#adguard-regional-dialog closed while Settings remains open'
    );
    assert.strictEqual(settingsStillOpen, true, 'Closing #adguard-regional-dialog must keep #arc-settings-dialog open');
    recordPass('AdGuard Regional picker modal (#adguard-regional-dialog: 55 languages, search, custom Regional URL & removal) verified');

    await cdp.eval(shSid, "document.getElementById('btn-close-arc-settings')?.click(); true;", false);
    recordPass('Settings AdGuard Control Center (6-tab #adguard-subnav + accordions) & shot_main_adguard.png verified');

    // -----------------------------------------------------------------------
    // 5. Private Window (Traffic Lights, Hover Sidebar, URL Pill, Find, DevTools Dock Switching, Screenshot 2)
    // -----------------------------------------------------------------------
    await cdp.eval(shSid, "window.arc.openPrivateWindow('')");
    const privTargets = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        const shell = list.find((t) => t.url.startsWith('chrome://omni-private') && t.url.includes('mode=private'));
        const start = list.find((t) => t.url.startsWith('chrome://omni-start') && t.url.includes('mode=private'));
        return shell && start ? { shell, start } : null;
      },
      10000,
      150,
      'Private shell + chrome://omni-start/?mode=private targets'
    );

    const privSid = await attachTarget(cdp, privTargets.shell.id);
    const privStartSid = await attachTarget(cdp, privTargets.start.id);
    await resizeWindowTo1280x820(cdp, privTargets.start.id, privSid);

    await pollUntil(
      () => cdp.eval(privSid, 'Boolean(window.arc && window.omniPrivate && document.getElementById("btn-url-omnibox"))', false),
      8000,
      100,
      'Private shell readiness'
    );

    await verifyTrafficLightsAndState(cdp, privSid, 'Private');
    recordPass('Private Traffic Lights & windowControl("get-state") verified');

    const privStartHero = await pollUntil(
      () =>
        cdp.eval(
          privStartSid,
          `(() => {
            const card = document.getElementById('omni-mode-hero-card');
            const heading = document.getElementById('omni-greeting-heading')?.textContent || '';
            return card && !card.hidden && document.documentElement.dataset.startMode === 'private' ? { heading } : null;
          })()`,
          false
        ),
      8000,
      100,
      'Private start hub hero card'
    );
    assert(privStartHero.heading.includes('Private'), `Unexpected Private Start Hub heading: ${privStartHero.heading}`);

    const privPillCheck = await cdp.eval(
      privSid,
      `(() => {
        const pillWrap = document.querySelector('.sidebar-url-pill');
        const btn = document.getElementById('btn-url-omnibox');
        const copyBtn = document.getElementById('btn-copy-url');
        const shieldsPop = document.getElementById('shields-popover');
        return {
          hasInputTrap: Boolean(pillWrap && pillWrap.querySelector('input')),
          isButton: Boolean(btn && btn.tagName === 'BUTTON'),
          hasCopyBtn: Boolean(copyBtn),
          popoverAttr: shieldsPop ? shieldsPop.getAttribute('popover') : null,
        };
      })()`,
      false
    );
    assert.strictEqual(privPillCheck.hasInputTrap, false, 'Private URL pill must NOT have <input> trap');
    assert.strictEqual(privPillCheck.isButton, true, 'Private URL pill must use clickable <button>');
    assert.strictEqual(privPillCheck.hasCopyBtn, true);
    assert.strictEqual(privPillCheck.popoverAttr, 'auto');
    recordPass('Private URL pill button, Copy Clean Link, popover="auto" Shields & Start Hub hero verified');

    await verifyHoverSidebarAndTopPill(cdp, privSid, 'Private', {
      collapseFn: `() => { document.getElementById('btn-toggle-sidebar')?.click(); return true; }`,
      expandFn: `() => { document.getElementById('btn-toggle-sidebar')?.click(); return true; }`,
      topPillId: 'floating-top-pill',
      findRowId: 'find-row',
    });
    recordPass('Private 3-state hover sidebar drawer, #floating-top-pill & floating #find-row verified');

    // Private DevTools Dock Mode Switching: detach -> right -> bottom -> closed
    await cdp.eval(privSid, "window.omniPrivate.action({ type: 'devtools-mode', mode: 'detach' })");
    const dtDetach = await pollUntil(
      async () => {
        const st = await cdp.eval(privSid, 'window.arc.getDevToolsState()');
        return st?.open && st?.mode === 'detach' ? st : null;
      },
      10000,
      150,
      'Private DevTools detach state'
    );
    assert.strictEqual(dtDetach.isDocked, false);

    // Wait for DevTools target ready before docking
    await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        return list.find((t) => t.url.startsWith('devtools://devtools/bundled/devtools_app.html')) || null;
      },
      10000,
      150,
      'Private DevTools target'
    );

    await cdp.eval(privSid, "document.getElementById('dt-dock-right')?.click(); true;", false);
    const dtRight = await pollUntil(
      async () => {
        const st = await cdp.eval(privSid, 'window.arc.getDevToolsState()');
        return st?.open && st?.mode === 'right' && st?.isDocked === true ? st : null;
      },
      8000,
      150,
      'Private DevTools docked right'
    );
    assert.strictEqual(dtRight.isDocked, true);

    await cdp.eval(privSid, "document.getElementById('dt-dock-bottom')?.click(); true;", false);
    const dtBottom = await pollUntil(
      async () => {
        const st = await cdp.eval(privSid, 'window.arc.getDevToolsState()');
        return st?.open && st?.mode === 'bottom' && st?.isDocked === true ? st : null;
      },
      8000,
      150,
      'Private DevTools docked bottom'
    );
    assert.strictEqual(dtBottom.isDocked, true);
    await assertDockPillGeometry(cdp, privSid, 'Private anchored bottom');

    const privDockedDtTarget = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        return list.find((t) => t.url.startsWith('devtools://devtools/bundled/devtools_app.html')) || null;
      },
      10000,
      150,
      'Private docked DevTools target'
    );
    const privDtSid = await attachTarget(cdp, privDockedDtTarget.id);
    await pollUntil(
      () =>
        cdp.eval(
          privDtSid,
          'document.readyState === "complete" && (document.body ? document.body.innerHTML.length : 0) > 100',
          false
        ),
      12000,
      150,
      'Private DevTools non-empty DOM load'
    );

    // Trigger floating hover sidebar briefly so Screenshot 2 showcases Traffic Lights + Hover Sidebar + Docked DevTools
    await cdp.eval(privSid, "document.getElementById('btn-toggle-sidebar')?.click(); true;", false);
    await pollUntil(
      () => cdp.eval(privSid, "document.getElementById('arc-window')?.dataset?.sidebarState === 'hidden'", false),
      5000,
      80,
      'Private sidebar collapsed before hover shot'
    );
    await cdp.eval(privSid, "window.__omniBridgeEvent('arc:command', 'edge-hover-enter', { relX: 4, relY: 200 }); true;", false);
    await pollUntil(
      () => cdp.eval(privSid, "document.getElementById('arc-window')?.dataset?.sidebarState === 'floating'", false),
      5000,
      80,
      'Private hover sidebar floating for shot'
    );
    await assertDockPillGeometry(cdp, privSid, 'Private floating bottom');
    await sleep(300);
    await captureCompositedStageAndShellPng(cdp, {
      windowTargetId: privTargets.start.id,
      shellSid: privSid,
      stageSid: privStartSid,
      dtSid: privDtSid,
      filename: 'shot_private_docked_devtools.png',
    });

    // Close Private DevTools cleanly & close Private window
    await cdp.eval(privSid, "window.omniPrivate.action({ type: 'devtools-mode', mode: 'closed' })");
    await pollUntil(
      async () => {
        const st = await cdp.eval(privSid, 'window.arc.getDevToolsState()');
        return st && st.open === false && st.mode === 'closed' ? st : null;
      },
      6000,
      150,
      'Private DevTools closed state'
    );
    recordPass('Private DevTools dock switching (detach -> right -> bottom -> closed) & shot_private_docked_devtools.png verified');

    // Retract floating hover drawer -> re-anchor, navigate to scrollable /page, verify z-order & real wheel scroll
    await cdp.eval(privSid, "window.__omniBridgeEvent('arc:command', 'edge-hover-leave', { relX: 440, relY: 200 }); true;", false);
    await pollUntil(
      () =>
        cdp.eval(
          privSid,
          `(async () => {
            const w = document.getElementById('arc-window');
            const hit = await window.arc.getLayerHitTestState();
            return Boolean(w && w.dataset.sidebarState === 'hidden' && hit && hit.floatingOpen === false && hit.mcvAboveShell === true && hit.topOverlay === false);
          })()`
        ),
      6000,
      80,
      'Private hover drawer retracted to mcvAboveShell=true'
    );
    await cdp.eval(privSid, "document.getElementById('btn-toggle-sidebar')?.click(); true;", false);
    await pollUntil(
      () => cdp.eval(privSid, "document.getElementById('arc-window')?.dataset?.sidebarState === 'anchored'", false),
      5000,
      80,
      'Private sidebar anchored before scroll test'
    );
    const privScrollUrl = `${seedPageUrl}?scroll_mode=private`;
    await cdp.eval(privSid, `window.omniPrivate.action({ type: 'navigate', input: ${JSON.stringify(privScrollUrl)} })`);
    const privPageTarget = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        return list.find((t) => t.url.includes('scroll_mode=private')) || null;
      },
      10000,
      100,
      'Private /page scroll target'
    );
    const privPageSid = await attachTarget(cdp, privPageTarget.id);
    const privScrollRes = await verifyAuxiliaryWebpageScroll(cdp, privSid, privPageSid, 'Private', {
      collapseFn: `() => { document.getElementById('btn-toggle-sidebar')?.click(); return true; }`,
      expandFn: `() => { document.getElementById('btn-toggle-sidebar')?.click(); return true; }`,
    });
    recordPass(`Private webpage z-order & wheel scroll verified (anchoredY=${privScrollRes.scrollAnchored}, collapsedY=${privScrollRes.scrollCollapsed})`);

    await cdp.eval(privSid, 'setTimeout(() => { void window.arc.windowControl("close"); }, 10); true;', false);
    await pollUntil(
      async () => !(await listTargets(dbgPort)).some((t) => t.id === privTargets.shell.id),
      8000,
      150,
      'Private window close'
    );

    // -----------------------------------------------------------------------
    // 6. Tor Window (Traffic Lights, Hover Sidebar, URL Pill, Find, Non-Empty DevTools, Screenshot 3)
    // -----------------------------------------------------------------------
    await cdp.eval(shSid, "window.arc.openTorWindow('')");
    const torTargets = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        const shell = list.find((t) => t.url.startsWith('chrome://omni-private') && t.url.includes('mode=tor'));
        const start = list.find((t) => t.url.startsWith('chrome://omni-start') && t.url.includes('mode=tor'));
        return shell && start ? { shell, start } : null;
      },
      10000,
      150,
      'Tor shell + chrome://omni-start/?mode=tor targets'
    );

    const torSid = await attachTarget(cdp, torTargets.shell.id);
    const torStartSid = await attachTarget(cdp, torTargets.start.id);
    await resizeWindowTo1280x820(cdp, torTargets.start.id, torSid);

    await pollUntil(
      () => cdp.eval(torSid, 'Boolean(window.arc && window.omniPrivate && document.getElementById("btn-url-omnibox"))', false),
      8000,
      100,
      'Tor shell readiness'
    );

    await verifyTrafficLightsAndState(cdp, torSid, 'Tor');
    recordPass('Tor Traffic Lights & windowControl("get-state") verified');

    const torStartHero = await pollUntil(
      () =>
        cdp.eval(
          torStartSid,
          `(() => {
            const card = document.getElementById('omni-mode-hero-card');
            const heading = document.getElementById('omni-greeting-heading')?.textContent || '';
            return card && !card.hidden && document.documentElement.dataset.startMode === 'tor' ? { heading } : null;
          })()`,
          false
        ),
      8000,
      100,
      'Tor start hub hero card'
    );
    assert(torStartHero.heading.includes('Tor'), `Unexpected Tor Start Hub heading: ${torStartHero.heading}`);

    const torPillCheck = await cdp.eval(
      torSid,
      `(() => {
        const pillWrap = document.querySelector('.sidebar-url-pill');
        const btn = document.getElementById('btn-url-omnibox');
        const copyBtn = document.getElementById('btn-copy-url');
        const shieldsPop = document.getElementById('shields-popover');
        return {
          hasInputTrap: Boolean(pillWrap && pillWrap.querySelector('input')),
          isButton: Boolean(btn && btn.tagName === 'BUTTON'),
          hasCopyBtn: Boolean(copyBtn),
          popoverAttr: shieldsPop ? shieldsPop.getAttribute('popover') : null,
        };
      })()`,
      false
    );
    assert.strictEqual(torPillCheck.hasInputTrap, false, 'Tor URL pill must NOT have <input> trap');
    assert.strictEqual(torPillCheck.isButton, true);
    assert.strictEqual(torPillCheck.hasCopyBtn, true);
    assert.strictEqual(torPillCheck.popoverAttr, 'auto');
    recordPass('Tor URL pill button, Copy Clean Link, popover="auto" Shields & Start Hub hero verified');

    await verifyHoverSidebarAndTopPill(cdp, torSid, 'Tor', {
      collapseFn: `() => { document.getElementById('btn-toggle-sidebar')?.click(); return true; }`,
      expandFn: `() => { document.getElementById('btn-toggle-sidebar')?.click(); return true; }`,
      topPillId: 'floating-top-pill',
      findRowId: 'find-row',
    });
    recordPass('Tor 3-state hover sidebar drawer, #floating-top-pill & floating #find-row verified');

    // Tor DevTools non-empty fix
    await cdp.eval(torSid, "window.omniPrivate.action({ type: 'devtools-mode', mode: 'bottom' })");
    const torDtTarget = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        return list.find((t) => t.url.startsWith('devtools://devtools/bundled/devtools_app.html')) || null;
      },
      12000,
      150,
      'Tor DevTools devtools_app.html target'
    );
    const torDtSid = await attachTarget(cdp, torDtTarget.id);
    const torDtLoaded = await pollUntil(
      () =>
        cdp.eval(
          torDtSid,
          `(() => {
            const len = document.body ? document.body.innerHTML.length : 0;
            return document.readyState === 'complete' && len > 100 ? { readyState: document.readyState, len } : null;
          })()`,
          false
        ),
      15000,
      150,
      'Tor DevTools non-empty DOM load'
    );
    assert(torDtLoaded.len > 100, `Tor DevTools body too short: ${torDtLoaded.len}`);
    await assertDockPillGeometry(cdp, torSid, 'Tor anchored bottom');
    await sleep(350);
    await captureCompositedStageAndShellPng(cdp, {
      windowTargetId: torTargets.start.id,
      shellSid: torSid,
      stageSid: torStartSid,
      dtSid: torDtSid,
      filename: 'shot_tor_devtools_loaded.png',
    });
    recordPass(`Tor DevTools non-empty load (bodyLen=${torDtLoaded.len}) & shot_tor_devtools_loaded.png verified`);

    await cdp.eval(torSid, "window.omniPrivate.action({ type: 'devtools-mode', mode: 'closed' })");
    // Tor process is slower — allow extra time for DevTools to close
    await new Promise(r => setTimeout(r, 500));
    await pollUntil(
      async () => {
        try {
          const st = await cdp.eval(torSid, 'window.arc.getDevToolsState()');
          return st && st.open === false && st.mode === 'closed' ? st : null;
        } catch (_) { return null; }
      },
      15000,
      200,
      'Tor DevTools closed state'
    );

    const torScrollUrl = 'chrome://omni-start/?mode=tor&scroll_mode=tor';
    await cdp.eval(torSid, `window.omniPrivate.action({ type: 'navigate', input: ${JSON.stringify(torScrollUrl)} })`);
    const torPageTarget = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        return list.find((t) => t.url.includes('scroll_mode=tor')) || null;
      },
      10000,
      100,
      'Tor chrome://omni-start scroll target'
    );
    const torPageSid = await attachTarget(cdp, torPageTarget.id);
    await pollUntil(
      () =>
        cdp.eval(
          torPageSid,
          `(() => {
            if (document.readyState !== 'complete' || !document.body) return false;
            if (!document.getElementById('tor-scroll-spacer')) {
              const d = document.createElement('div');
              d.id = 'tor-scroll-spacer';
              d.style.height = '3400px';
              d.textContent = 'Tor Scrollable Content';
              document.body.appendChild(d);
            }
            return document.documentElement.scrollHeight > window.innerHeight + 300;
          })()`,
          false
        ),
      8000,
      100,
      'Tor scrollable spacer injected'
    );
    const torScrollRes = await verifyAuxiliaryWebpageScroll(cdp, torSid, torPageSid, 'Tor', {
      collapseFn: `() => { document.getElementById('btn-toggle-sidebar')?.click(); return true; }`,
      expandFn: `() => { document.getElementById('btn-toggle-sidebar')?.click(); return true; }`,
    });
    recordPass(`Tor webpage z-order & wheel scroll verified (anchoredY=${torScrollRes.scrollAnchored}, collapsedY=${torScrollRes.scrollCollapsed})`);

    await cdp.eval(torSid, 'setTimeout(() => { void window.arc.windowControl("close"); }, 10); true;', false);
    await pollUntil(
      async () => !(await listTargets(dbgPort)).some((t) => t.id === torTargets.shell.id),
      8000,
      150,
      'Tor window close'
    );

    // -----------------------------------------------------------------------
    // 7. Workspace Window (Traffic Lights, Hover Sidebar, Real Space Tabs, Floating Find)
    // -----------------------------------------------------------------------
    await cdp.eval(
      shSid,
      `(async () => {
        const st = await window.arc.loadState();
        const space = {
          id: 'space_e2e_ws',
          name: 'E2E Verification Space',
          profileId: 'work',
          icon: 'sparkles',
          color: '#7d9cff',
          favorites: [{ id: 'fav_e2e_1', title: 'E2E Favorite', pinnedTitle: 'E2E Favorite', url: ${JSON.stringify(seedPageUrl)}, pinnedUrl: ${JSON.stringify(seedPageUrl)} }],
          pinned: [{ id: 'pin_e2e_1', title: 'E2E Pinned', pinnedTitle: 'E2E Pinned', url: ${JSON.stringify(seedPage2Url)}, pinnedUrl: ${JSON.stringify(seedPage2Url)} }],
          today: [{ id: 'today_e2e_1', title: 'E2E Space Today', url: ${JSON.stringify(seedPageUrl)} }],
          activeTabId: 'today_e2e_1',
        };
        const spaces = Array.isArray(st.spaces) ? st.spaces.filter((s) => s.id !== 'space_e2e_ws') : [];
        spaces.push(space);
        st.spaces = spaces;
        await window.arc.saveState(st);
        return true;
      })()`
    );
    await cdp.eval(shSid, "window.arc.openNewWindow({ spaceId: 'space_e2e_ws' })");
    const wsTarget = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        return list.find((t) => t.url.startsWith('chrome://omni-workspace')) || null;
      },
      10000,
      150,
      'Workspace shell target'
    );
    const wsSid = await attachTarget(cdp, wsTarget.id);
    await pollUntil(
      () => cdp.eval(wsSid, 'Boolean(window.arc && window.omniWorkspace && document.getElementById("ws-pinned-list"))', false),
      8000,
      100,
      'Workspace shell readiness'
    );

    await verifyTrafficLightsAndState(cdp, wsSid, 'Workspace');
    recordPass('Workspace Traffic Lights & windowControl("get-state") verified');

    const wsSpaceData = await pollUntil(
      () =>
        cdp.eval(
          wsSid,
          `(() => {
            const favLabels = Array.from(document.querySelectorAll('#ws-favorites-grid [aria-label]')).map((el) => el.getAttribute('aria-label') || '');
            const pinned = document.getElementById('ws-pinned-list')?.textContent || '';
            const today = document.getElementById('ws-space-today-list')?.textContent || '';
            return favLabels.some((l) => l.includes('E2E Favorite')) && pinned.includes('E2E Pinned') && today.includes('E2E Space Today')
              ? { favLabels, pinned: pinned.trim(), today: today.trim() }
              : null;
          })()`,
          false
        ),
      8000,
      150,
      'Workspace Space favorites/pinned/spaceTodayTabs from OmniStateStore'
    );
    recordPass(`Workspace Space pinnedTabs/favorites/spaceTodayTabs verified (${wsSpaceData.pinned})`);

    await verifyHoverSidebarAndTopPill(cdp, wsSid, 'Workspace', {
      collapseFn: `() => { document.getElementById('ws-toggle-sidebar')?.click(); return true; }`,
      expandFn: `() => { document.getElementById('ws-toggle-sidebar')?.click(); return true; }`,
      topPillId: 'floating-top-pill',
      findRowId: 'ws-find-row',
    });
    recordPass('Workspace 3-state hover sidebar drawer, #floating-top-pill & floating #ws-find-row verified');

    const wsScrollUrl = `${seedPageUrl}?scroll_mode=workspace`;
    await cdp.eval(wsSid, `window.omniWorkspace.action(null, 'navigate', { input: ${JSON.stringify(wsScrollUrl)} })`);
    const wsPageTarget = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        return list.find((t) => t.url.includes('scroll_mode=workspace')) || null;
      },
      10000,
      100,
      'Workspace /page scroll target'
    );
    const wsPageSid = await attachTarget(cdp, wsPageTarget.id);
    const wsScrollRes = await verifyAuxiliaryWebpageScroll(cdp, wsSid, wsPageSid, 'Workspace', {
      collapseFn: `() => { document.getElementById('ws-toggle-sidebar')?.click(); return true; }`,
      expandFn: `() => { document.getElementById('ws-toggle-sidebar')?.click(); return true; }`,
    });
    recordPass(`Workspace webpage z-order & wheel scroll verified (anchoredY=${wsScrollRes.scrollAnchored}, collapsedY=${wsScrollRes.scrollCollapsed})`);

    await cdp.eval(wsSid, 'setTimeout(() => { void window.arc.windowControl("close"); }, 10); true;', false);
    await pollUntil(
      async () => !(await listTargets(dbgPort)).some((t) => t.id === wsTarget.id),
      8000,
      150,
      'Workspace window close'
    );

    // -----------------------------------------------------------------------
    // 8. Little Arc Window (Traffic Lights, #la-forward & #btn-little-inspect)
    // -----------------------------------------------------------------------
    await cdp.eval(shSid, `window.arc.openLittleArc(${JSON.stringify(seedPageUrl)})`);
    const laTarget = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        return list.find((t) => t.url.startsWith('chrome://omni-shell') && t.url.includes('mode=little-arc')) || null;
      },
      10000,
      150,
      'Little Arc shell target'
    );
    const laSid = await attachTarget(cdp, laTarget.id);
    await pollUntil(
      () => cdp.eval(laSid, 'Boolean(window.arc && document.getElementById("la-forward") && document.getElementById("btn-little-inspect"))', false),
      8000,
      100,
      'Little Arc shell readiness'
    );

    await verifyTrafficLightsAndState(cdp, laSid, 'Little Arc', { checkUnfocusedClass: false });
    const laControls = await cdp.eval(
      laSid,
      `({
        hasForward: Boolean(document.getElementById('la-forward')),
        hasInspect: Boolean(document.getElementById('btn-little-inspect')),
        hasDockBar: Boolean(document.getElementById('la-devtools-dock-bar')),
      })`,
      false
    );
    assert.strictEqual(laControls.hasForward, true, 'Little Arc must have #la-forward');
    assert.strictEqual(laControls.hasInspect, true, 'Little Arc must have #btn-little-inspect');
    assert.strictEqual(laControls.hasDockBar, true, 'Little Arc must have #la-devtools-dock-bar');

    // Wait for initial Little Arc page load to commit, then navigate to page2 so back/forward history has 2 entries
    await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        return list.find((t) => t.url.includes('/page') && !t.url.includes('omni-shell'));
      },
      6000,
      100,
      'Little Arc initial /page target'
    );
    await sleep(300);
    await cdp.eval(laSid, `window.arc.syncLittleArc({ action: 'navigate', url: ${JSON.stringify(seedPage2Url)} })`);
    await pollUntil(
      () => cdp.eval(laSid, 'document.getElementById("btn-little-back")?.disabled === false', false),
      6000,
      100,
      '#btn-little-back enabled after navigating to /page2 in Little Arc'
    );
    await cdp.eval(laSid, "document.getElementById('btn-little-back')?.click(); true;", false);
    await pollUntil(
      () => cdp.eval(laSid, 'document.getElementById("la-forward")?.disabled === false', false),
      6000,
      100,
      '#la-forward enabled after navigating back in Little Arc'
    );
    await cdp.eval(laSid, "document.getElementById('la-forward')?.click(); true;", false);
    await sleep(300);
    await cdp.eval(laSid, "document.getElementById('btn-little-inspect')?.click(); true;", false);
    await pollUntil(
      () => cdp.eval(laSid, 'document.getElementById("la-devtools-dock-bar")?.hidden === false', false),
      6000,
      100,
      '#la-devtools-dock-bar visible after clicking #btn-little-inspect'
    );
    await cdp.eval(laSid, "document.getElementById('btn-la-dt-close')?.click(); true;", false);
    await pollUntil(
      async () => {
        const st = await cdp.eval(laSid, 'window.arc.getDevToolsState()');
        return st && st.open === false && st.mode === 'closed' ? st : null;
      },
      6000,
      100,
      'Little Arc DevTools closed state'
    );

    const laScrollUrl = `${seedPageUrl}?scroll_mode=little_arc`;
    await cdp.eval(laSid, `window.arc.syncLittleArc({ action: 'navigate', url: ${JSON.stringify(laScrollUrl)} })`);
    const laPageTarget = await pollUntil(
      async () => {
        const list = await listTargets(dbgPort);
        return list.find((t) => t.url.includes('scroll_mode=little_arc')) || null;
      },
      10000,
      100,
      'Little Arc /page scroll target'
    );
    const laPageSid = await attachTarget(cdp, laPageTarget.id);
    const laScrollRes = await verifyAuxiliaryWebpageScroll(cdp, laSid, laPageSid, 'Little Arc', {
      expectedStageX: 8,
    });
    recordPass(`Little Arc Traffic Lights, #la-forward, #btn-little-inspect, z-order (stageX=8) & wheel scroll verified (scrollY=${laScrollRes.scrollAnchored})`);

    await cdp.eval(laSid, 'setTimeout(() => { void window.arc.windowControl("close"); }, 10); true;', false);
    await pollUntil(
      async () => !(await listTargets(dbgPort)).some((t) => t.id === laTarget.id),
      8000,
      150,
      'Little Arc window close'
    );

    // -----------------------------------------------------------------------
    // 9. Graceful Shutdown
    // -----------------------------------------------------------------------
    await cdp.send('Browser.close', {}, undefined, 10000);
    cdp.close();
    cdp = null;

    let exitWaitTimer = null;
    const closed = await Promise.race([
      exitPromise,
      new Promise((_, rej) => {
        exitWaitTimer = setTimeout(() => rej(new Error('Browser.close exit timeout (12s)')), 12000);
        exitWaitTimer.unref?.();
      }),
    ]).finally(() => {
      if (exitWaitTimer) clearTimeout(exitWaitTimer);
    });

    assert.strictEqual(closed.code, 0, `Browser must exit cleanly with code 0, got code=${closed.code} signal=${closed.signal}`);
    assert.strictEqual(closed.signal, null, `Browser must NOT terminate via signal, got ${closed.signal}`);
    const browserLogText = fs.readFileSync(browserLogPath, 'utf8');
    assert.strictEqual(
      browserLogText.includes('Teardown watchdog expired'),
      false,
      `Teardown watchdog expired during shutdown:\n${browserLogText.slice(-800)}`
    );
    recordPass('Graceful Browser.close shutdown verified (code=0, signal=null, watchdog=false)');
    testFailed = false;
  } finally {
    if (testFailed) {
      try {
        console.error('[HTTP HITS]', JSON.stringify(hits));
        const liveTargets = await listTargets(dbgPort).catch((e) => ({ error: e.message }));
        console.error('[LIVE TARGETS]', JSON.stringify(liveTargets));
        if (cdp && Array.isArray(liveTargets)) {
          const shPing = await cdp.eval(shSid, '1+1', false, 2000).catch((e) => `ERR:${e.message}`);
          const pgT = liveTargets.find((t) => t.type === 'page' && t.url.includes('/page'));
          let freshPgPing = 'NO_PAGE_TARGET';
          if (pgT) {
            try {
              const { sessionId: tmpSid } = await cdp.send('Target.attachToTarget', { targetId: pgT.id, flatten: true }, undefined, 3000);
              freshPgPing = await cdp.eval(tmpSid, 'document.readyState + "|" + Boolean(document.getElementById("__omni_zap_hud_host__"))', false, 3000);
            } catch (e) {
              freshPgPing = `ERR:${e.message}`;
            }
          }
          console.error('[DIAG PINGS]', JSON.stringify({ shPing, freshPgPing }));
        }
      } catch {}
      try {
        console.error('[CDP EVENTS TAIL]', JSON.stringify(cdp?.events || []));
      } catch {}
      try {
        const logText = fs.readFileSync(browserLogPath, 'utf8');
        console.error('[BROWSER LOG TAIL]\n' + logText.split('\n').slice(-40).join('\n'));
      } catch {}
    }
    clearTimeout(globalWatchdog);
    try {
      if (cdp) cdp.close();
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
    if (server) {
      try {
        server.closeAllConnections?.();
      } catch {}
      try {
        server.close();
      } catch {}
    }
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
  if (isDefaultProfileBrowserRunning()) {
    const realRaw = fs.existsSync(USER_REAL_STATE) ? fs.readFileSync(USER_REAL_STATE, 'utf8') : '';
    assert(
      !realRaw.includes('space_e2e_ws') && !realRaw.includes('unification.rearc-test.local'),
      'E2E data must not leak into user real re_arc_state.json'
    );
  } else {
    assert.strictEqual(realStateAfter, realStateBefore, 'User real re_arc_state.json must not be modified');
  }

  console.log(`\nUNIFICATION_E2E_ALL_PASSED (${passedChecks}/${passedChecks} checks passed, 0 new .ips crash reports, isolated profile clean)`);
}

main().catch((err) => {
  console.error('\n[UNIFICATION_E2E_FAILED]', err);
  process.exit(1);
});
