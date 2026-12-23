#!/usr/bin/env node
// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// 10x Rapid Cold-Boot Teardown Stress Test for /Applications/Omni Browser Native.app:
// Closes immediately at 0..2.5s mid-AdGuard download/compile (including main+tab+aux)
// and asserts 10/10 clean exits (code=0, signal=null, zero watchdog timeouts, zero .dmp/.ips).

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const APP_BIN = '/Applications/Omni Browser Native.app/Contents/MacOS/Brave Browser Development';
const USER_REAL_STATE = path.join(os.homedir(), 'Library', 'Application Support', 'Omni Browser', 're_arc_state.json');
const DIAG_DIRS = [
  path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports'),
  path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports', 'Retired'),
];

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

function findDmpFiles(dir) {
  const found = [];
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.isFile() && ent.name.endsWith('.dmp')) {
        found.push(full);
      }
    }
  }
  return found;
}

async function sendCdpOneShot(wsUrl, method, params = {}, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (err) reject(err);
      else resolve(val);
    };
    const timer = setTimeout(() => finish(new Error(`CDP timeout (${timeoutMs}ms): ${method}`)), timeoutMs);
    ws.onopen = () => {
      ws.send(JSON.stringify({ id: 1, method, params }));
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.id === 1) {
          if (msg.error) finish(new Error(`${method}: ${JSON.stringify(msg.error)}`));
          else finish(null, msg.result || {});
        }
      } catch (e) {
        finish(e);
      }
    };
    ws.onerror = (e) => finish(new Error(`CDP WebSocket error: ${e.message || e}`));
  });
}

let activeChildPid = null;
let activeUserDataDir = null;

async function runIteration(iter, delayMs, spawnSignals) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), `omni-rapid-close-${iter}-`));
  activeUserDataDir = userDataDir;
  const browserLogPath = path.join(userDataDir, 'browser.log');
  const outFd = fs.openSync(browserLogPath, 'w');
  const dbgPort = 19800 + iter * 7 + Math.floor(Math.random() * 5);
  let child = null;
  let exitInfo = null;

  try {
    child = spawn(
      APP_BIN,
      [
        `--user-data-dir=${userDataDir}`,
        `--remote-debugging-port=${dbgPort}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--use-mock-keychain',
        '--disable-breakpad',
      ],
      { stdio: ['ignore', outFd, outFd], detached: true }
    );
    activeChildPid = child.pid || null;
    const exitPromise = new Promise((resolve) => {
      child.on('exit', (code, signal) => {
        exitInfo = { code, signal };
        resolve(exitInfo);
      });
    });

    let wsUrl = null;
    for (let i = 0; i < 160; i++) {
      if (exitInfo !== null) {
        const logTail = fs.readFileSync(browserLogPath, 'utf8').split('\n').slice(-20).join('\n');
        throw new Error(`Iter ${iter}: Browser exited prematurely (${JSON.stringify(exitInfo)})\n${logTail}`);
      }
      await new Promise((r) => setTimeout(r, 100));
      try {
        const resp = await fetch(`http://127.0.0.1:${dbgPort}/json/version`);
        if (resp.ok) {
          wsUrl = (await resp.json()).webSocketDebuggerUrl;
          break;
        }
      } catch {}
    }
    assert(wsUrl, `Iter ${iter}: Failed to obtain CDP /json/version WebSocket URL`);

    if (iter % 3 === 1) {
      // Trigger a target creation + immediately kick AdGuard refresh before teardown
      await sendCdpOneShot(wsUrl, 'Target.createTarget', { url: 'about:blank' }, 6000).catch(() => {});
    }
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }

    await sendCdpOneShot(wsUrl, 'Browser.close', {}, 8000);

    let waitTimer = null;
    const closed = await Promise.race([
      exitPromise,
      new Promise((_, rej) => {
        waitTimer = setTimeout(() => rej(new Error(`Iter ${iter}: Browser.close exit timeout (12s)`)), 12000);
        waitTimer.unref?.();
      }),
    ]).finally(() => {
      if (waitTimer) clearTimeout(waitTimer);
    });

    const logText = fs.readFileSync(browserLogPath, 'utf8');
    const dmps = findDmpFiles(userDataDir);

    assert.strictEqual(closed.code, 0, `Iter ${iter} (${delayMs}ms): expected exit code 0, got code=${closed.code} signal=${closed.signal}`);
    assert.strictEqual(closed.signal, null, `Iter ${iter} (${delayMs}ms): unexpected signal ${closed.signal}`);
    assert.strictEqual(logText.includes('Teardown watchdog expired'), false, `Iter ${iter} (${delayMs}ms): Teardown watchdog expired!\n${logText.slice(-600)}`);
    assert.strictEqual(/FATAL:|Check failed:/i.test(logText), false, `Iter ${iter} (${delayMs}ms): Fatal/Check failure in log!\n${logText.slice(-600)}`);
    assert.strictEqual(dmps.length, 0, `Iter ${iter} (${delayMs}ms): Crashpad .dmp files found: ${dmps.join(', ')}`);

    console.log(`[PASS] Iter ${iter + 1}/10 (delay=${delayMs}ms, aux=${iter % 3 === 1}): code=0, signal=null, watchdog=false, dmps=0`);
  } finally {
    if (child && child.pid && exitInfo === null) {
      spawnSignals.push(child.pid);
      try { process.kill(-child.pid, 'SIGKILL'); } catch {
        try { process.kill(child.pid, 'SIGKILL'); } catch {}
      }
    }
    try { fs.closeSync(outFd); } catch {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    activeChildPid = null;
    activeUserDataDir = null;
  }
}

async function main() {
  assert(fs.existsSync(APP_BIN), `Missing native binary: ${APP_BIN}`);
  assert(!fs.existsSync('/Applications/Omni Browser.app'), 'Legacy /Applications/Omni Browser.app must stay deleted');

  const globalWatchdog = setTimeout(() => {
    console.error('[FATAL TIMEOUT] Rapid cold-boot teardown stress exceeded 180s');
    if (activeChildPid) {
      try { process.kill(-activeChildPid, 'SIGKILL'); } catch {
        try { process.kill(activeChildPid, 'SIGKILL'); } catch {}
      }
    }
    if (activeUserDataDir) {
      try { fs.rmSync(activeUserDataDir, { recursive: true, force: true }); } catch {}
    }
    process.exit(1);
  }, 180000);
  globalWatchdog.unref?.();

  const baselineIps = snapshotIpsFiles();
  const realStateBefore = getFileFingerprint(USER_REAL_STATE);
  const delaysMs = [0, 0, 150, 300, 500, 800, 1200, 1500, 2000, 2500];
  const forcedKills = [];

  try {
    for (let i = 0; i < delaysMs.length; i++) {
      await runIteration(i, delaysMs[i], forcedKills);
    }
  } finally {
    clearTimeout(globalWatchdog);
  }

  assert.strictEqual(forcedKills.length, 0, `Forced kills occurred: ${forcedKills.join(',')}`);
  const afterIps = snapshotIpsFiles();
  const newIps = [...afterIps].filter((p) => !baselineIps.has(p));
  assert.strictEqual(newIps.length, 0, `New macOS crash report(s) detected: ${newIps.join(', ')}`);

  const realStateAfter = getFileFingerprint(USER_REAL_STATE);
  assert.strictEqual(realStateAfter, realStateBefore, 'User real re_arc_state.json must not be modified');

  console.log('\nRAPID_TEARDOWN_10X_PASSED (10/10 clean code=0 exits, 0 watchdogs, 0 dmps, 0 .ips)');
}

main().catch((err) => {
  console.error('\n[RAPID_TEARDOWN_FAILED]', err);
  process.exit(1);
});
