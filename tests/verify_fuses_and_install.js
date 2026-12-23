#!/usr/bin/env node
// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');

const SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');

const FUSE_INDICES = {
  RunAsNode: 0,
  EnableCookieEncryption: 1,
  EnableNodeOptionsEnvironmentVariable: 2,
  EnableNodeCliInspectArguments: 3,
  EnableEmbeddedAsarIntegrityValidation: 4,
  OnlyLoadAppFromAsar: 5,
};

function readFusesFromBundle(bundlePath) {
  const fwPath = path.join(
    bundlePath,
    'Contents',
    'Frameworks',
    'Electron Framework.framework',
    'Electron Framework'
  );
  if (!fs.existsSync(fwPath)) {
    throw new Error(`Framework binary not found at ${fwPath}`);
  }

  const fd = fs.openSync(fwPath, 'r');
  const stat = fs.fstatSync(fd);
  const CHUNK_SIZE = 4 * 1024 * 1024;
  const overlap = SENTINEL.length - 1;
  const buf = Buffer.alloc(CHUNK_SIZE + overlap);

  let offset = 0;
  let sentinelPos = -1;

  while (offset < stat.size) {
    const bytesToRead = Math.min(CHUNK_SIZE + overlap, stat.size - offset);
    fs.readSync(fd, buf, 0, bytesToRead, offset);
    const slice = buf.subarray(0, bytesToRead);
    const idx = slice.indexOf(SENTINEL);
    if (idx !== -1) {
      sentinelPos = offset + idx;
      break;
    }
    offset += CHUNK_SIZE;
  }

  if (sentinelPos === -1) {
    fs.closeSync(fd);
    throw new Error(`Sentinel not found in ${fwPath}`);
  }

  const wireHeaderBuf = Buffer.alloc(2);
  fs.readSync(fd, wireHeaderBuf, 0, 2, sentinelPos + SENTINEL.length);
  const version = wireHeaderBuf[0];
  const wireLength = wireHeaderBuf[1];

  const wireBytes = Buffer.alloc(wireLength);
  fs.readSync(fd, wireBytes, 0, wireLength, sentinelPos + SENTINEL.length + 2);
  fs.closeSync(fd);

  return {
    sentinelPos,
    version,
    wireLength,
    wireBytes,
    fuses: {
      RunAsNode: wireBytes[FUSE_INDICES.RunAsNode],
      EnableNodeCliInspectArguments: wireBytes[FUSE_INDICES.EnableNodeCliInspectArguments],
      EnableEmbeddedAsarIntegrityValidation: wireBytes[FUSE_INDICES.EnableEmbeddedAsarIntegrityValidation],
      OnlyLoadAppFromAsar: wireBytes[FUSE_INDICES.OnlyLoadAppFromAsar],
    },
  };
}

function verifyCodesign(bundlePath) {
  const result = cp.spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundlePath], {
    encoding: 'utf8',
  });
  return {
    valid: result.status === 0,
    stderr: result.stderr,
    stdout: result.stdout,
  };
}

function testBehavioralRunAsNode(bundlePath) {
  const execPath = path.join(bundlePath, 'Contents', 'MacOS', 'Omni Browser');
  try {
    const out = cp.execFileSync(execPath, ['-e', "console.log('FAIL')"], {
      // Pass RE_ARC_SMOKE_TEST=1 so when RunAsNode is securely ignored, Omni Browser exits headlessly
      // without opening any visible browser window or stealing focus!
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', RE_ARC_SMOKE_TEST: '1' },
      encoding: 'utf8',
      timeout: 18000,
    });
    return { exploited: out.includes('FAIL'), output: out.trim() };
  } catch (err) {
    // If it threw or failed to run node code, it did not execute arbitrary node code
    return { exploited: false, error: err.message };
  }
}

function testBehavioralInspect(bundlePath) {
  const execPath = path.join(bundlePath, 'Contents', 'MacOS', 'Omni Browser');
  try {
    const res = cp.spawnSync(execPath, ['--inspect=9229', '-e', 'process.exit(0)'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', RE_ARC_SMOKE_TEST: '1' },
      encoding: 'utf8',
      timeout: 18000,
    });
    const combined = (res.stdout || '') + (res.stderr || '');
    const debuggerOpened = combined.includes('Debugger listening on ws://') || combined.includes('9229');
    return { debuggerOpened, output: combined.trim() };
  } catch (err) {
    return { debuggerOpened: false, error: err.message };
  }
}

function verifyAsarHeaderIntegrity(bundlePath) {
  try {
    const plistPath = path.join(bundlePath, 'Contents', 'Info.plist');
    const asarPath = path.join(bundlePath, 'Contents', 'Resources', 'app.asar');
    if (!fs.existsSync(plistPath) || !fs.existsSync(asarPath)) {
      return { valid: false, reason: 'Missing Info.plist or app.asar' };
    }
    const plistJson = JSON.parse(
      cp.execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath], {
        encoding: 'utf8',
      })
    );
    const entry = plistJson?.ElectronAsarIntegrity?.['Resources/app.asar'];
    if (!entry || entry.algorithm !== 'SHA256' || typeof entry.hash !== 'string') {
      return { valid: false, reason: 'Missing ElectronAsarIntegrity SHA256 entry in Info.plist' };
    }
    const fd = fs.openSync(asarPath, 'r');
    const prefix = Buffer.alloc(16);
    fs.readSync(fd, prefix, 0, 16, 0);
    const headerStrSize = prefix.readUInt32LE(12);
    const headerBuf = Buffer.alloc(headerStrSize);
    fs.readSync(fd, headerBuf, 0, headerStrSize, 16);
    fs.closeSync(fd);
    const computedHash = crypto.createHash('sha256').update(headerBuf).digest('hex');
    return {
      valid: computedHash.toLowerCase() === entry.hash.toLowerCase(),
      expectedHash: entry.hash.toLowerCase(),
      computedHash: computedHash.toLowerCase(),
    };
  } catch (err) {
    return { valid: false, reason: err.message };
  }
}

function testSmokeExecution(bundlePath) {
  const execPath = path.join(bundlePath, 'Contents', 'MacOS', 'Omni Browser');
  try {
    const out = cp.execFileSync(execPath, [], {
      env: { ...process.env, RE_ARC_SMOKE_TEST: '1' },
      encoding: 'utf8',
      timeout: 25000,
    });
    return {
      success: out.includes('[SMOKE PASS]') && out.includes('Phase7Parity=true'),
      hasRustCore: out.includes('[RUST CORE] Loaded native addon:'),
      output: out.trim(),
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function verifyUnpackedAddon(bundlePath) {
  const unpackedNodePath = path.join(
    bundlePath,
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'native',
    're_arc_rust_core.node'
  );
  const exists = fs.existsSync(unpackedNodePath);
  let size = 0;
  if (exists) {
    size = fs.statSync(unpackedNodePath).size;
  }
  return { exists, size, path: unpackedNodePath };
}

function runAudit(bundlePath, label) {
  console.log(`\n======================================================`);
  console.log(` AUDITING BUNDLE: ${label} (${bundlePath})`);
  console.log(`======================================================`);

  if (!fs.existsSync(bundlePath)) {
    console.error(`[FAIL] Bundle path does not exist: ${bundlePath}`);
    return false;
  }

  let passed = true;

  // 1. Codesign check
  const cs = verifyCodesign(bundlePath);
  console.log(`[1] Codesign Strict Verification: ${cs.valid ? 'PASS (Valid Seal)' : 'FAIL: ' + cs.stderr}`);
  if (!cs.valid) passed = false;

  // 2. Wire Fuses check
  const fuseData = readFusesFromBundle(bundlePath);
  const runAsNodeChar = String.fromCharCode(fuseData.fuses.RunAsNode);
  const inspectChar = String.fromCharCode(fuseData.fuses.EnableNodeCliInspectArguments);
  const asarIntegrityChar = String.fromCharCode(fuseData.fuses.EnableEmbeddedAsarIntegrityValidation);
  const onlyAsarChar = String.fromCharCode(fuseData.fuses.OnlyLoadAppFromAsar);

  const fusesMatch =
    fuseData.fuses.RunAsNode === 48 &&
    fuseData.fuses.EnableNodeCliInspectArguments === 48 &&
    fuseData.fuses.EnableEmbeddedAsarIntegrityValidation === 49 &&
    fuseData.fuses.OnlyLoadAppFromAsar === 49;

  console.log(`[2] Electron Fuses Wire Inspection:`);
  console.log(`    - Sentinel Offset: ${fuseData.sentinelPos}`);
  console.log(`    - Wire Version: ${fuseData.version}, Length: ${fuseData.wireLength}`);
  console.log(`    - RunAsNode: ${fuseData.fuses.RunAsNode === 48 ? '0 (DISABLED - SECURE)' : runAsNodeChar + ' (FAIL/UNHARDENED)'}`);
  console.log(`    - EnableNodeCliInspectArguments: ${fuseData.fuses.EnableNodeCliInspectArguments === 48 ? '0 (DISABLED - SECURE)' : inspectChar + ' (FAIL/UNHARDENED)'}`);
  console.log(`    - EnableEmbeddedAsarIntegrityValidation: ${fuseData.fuses.EnableEmbeddedAsarIntegrityValidation === 49 ? '1 (ENABLED - SECURE)' : asarIntegrityChar + ' (FAIL/UNHARDENED)'}`);
  console.log(`    - OnlyLoadAppFromAsar: ${fuseData.fuses.OnlyLoadAppFromAsar === 49 ? '1 (ENABLED - SECURE)' : onlyAsarChar + ' (FAIL/UNHARDENED)'}`);

  if (!fusesMatch) {
    console.error(`[FAIL] Fuses wire byte verification failed`);
    passed = false;
  }

  // 3. Unpacked Native Addon Check
  const unpacked = verifyUnpackedAddon(bundlePath);
  console.log(`[3] ASAR Unpacked Native Addon:`);
  console.log(`    - Path: ${unpacked.path}`);
  console.log(`    - Status: ${unpacked.exists && unpacked.size > 1000000 ? `PASS (${unpacked.size} bytes)` : 'FAIL'}`);
  if (!unpacked.exists || unpacked.size <= 1000000) {
    passed = false;
  }

  // 3b. Cryptographic ASAR Header Integrity Verification (Zero SIGTRAP Crash Popups!)
  const asarIntegrity = verifyAsarHeaderIntegrity(bundlePath);
  console.log(`[3b] Embedded ASAR Integrity SHA-256 Header Match:`);
  console.log(
    `    - Status: ${
      asarIntegrity.valid
        ? `PASS (${asarIntegrity.computedHash.slice(0, 16)}...)`
        : `FAIL (${asarIntegrity.reason || 'Hash mismatch'})`
    }`
  );
  if (!asarIntegrity.valid) {
    passed = false;
  }

  // 4. Behavioral tests
  const runAsNodeRes = testBehavioralRunAsNode(bundlePath);
  console.log(`[4] Behavioral Test: ELECTRON_RUN_AS_NODE=1:`);
  console.log(`    - Arbitrary script execution prevented: ${!runAsNodeRes.exploited ? 'PASS (Secure)' : 'FAIL (Executed arbitrary code: ' + runAsNodeRes.output + ')'}`);
  if (runAsNodeRes.exploited) passed = false;

  const inspectRes = testBehavioralInspect(bundlePath);
  console.log(`[5] Behavioral Test: --inspect=9229:`);
  console.log(`    - Remote inspector prevented: ${!inspectRes.debuggerOpened ? 'PASS (Secure)' : 'FAIL (Inspector opened: ' + inspectRes.output + ')'}`);
  if (inspectRes.debuggerOpened) passed = false;

  // 5. Smoke test
  const smokeRes = testSmokeExecution(bundlePath);
  console.log(`[6] Chromium Smoke Verification:`);
  console.log(`    - Launch & Phase7Parity: ${smokeRes.success ? 'PASS' : 'FAIL: ' + (smokeRes.error || smokeRes.output)}`);
  console.log(`    - Native Rust Core Loaded: ${smokeRes.hasRustCore ? 'PASS' : 'FAIL (Pure JS fallback)'}`);
  if (!smokeRes.success || !smokeRes.hasRustCore) passed = false;

  return passed;
}

function main() {
  const repoRoot = path.resolve(__dirname, '..');
  const distApp = path.join(repoRoot, 'dist', 'Omni Browser.app');
  const sysApp = '/Applications/Omni Browser.app';

  console.log('=== OMNI BROWSER M4 PACKAGING & FUSES AUDIT HARNESS ===');
  const distOk = runAudit(distApp, 'dist/Omni Browser.app');
  const sysOk = runAudit(sysApp, '/Applications/Omni Browser.app');

  console.log('\n======================================================');
  console.log(`SUMMARY: dist/Omni Browser.app:          ${distOk ? 'PASS (100% HARDENED & VERIFIED)' : 'FAIL'}`);
  console.log(`SUMMARY: /Applications/Omni Browser.app: ${sysOk ? 'PASS (100% HARDENED & VERIFIED)' : 'FAIL'}`);
  console.log('======================================================');

  if (distOk && sysOk) {
    console.log('\n[ALL TESTS PASSED] Omni Browser macOS package and system installation fully verified.');
    process.exit(0);
  } else {
    console.error('\n[AUDIT FAILED] One or more verification checks failed.');
    process.exit(1);
  }
}

main();
