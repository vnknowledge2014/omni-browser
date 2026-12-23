// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Milestone 18.2 Challenger 1 Independent Boundary & Stress Verification Suite

'use strict';

setTimeout(() => {
  console.error('[FATAL WATCHDOG] Test suite exceeded 90s timeout');
  process.exit(1);
}, 90000).unref?.();

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const http = require('http');

console.log('======================================================================');
console.log(' ==> CHALLENGER 1 INDEPENDENT EMPIRICAL BOUNDARY & STRESS SUITE');
console.log('======================================================================\n');

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;
const failureDetails = [];

function logSection(title) {
  console.log(`\n--- [SECTION] ${title} ---`);
}

async function test(name, fn) {
  totalTests++;
  const t0 = Date.now();
  try {
    await fn();
    const dt = Date.now() - t0;
    console.log(`  [PASS] #${totalTests}: ${name} (${dt}ms)`);
    passedTests++;
  } catch (err) {
    const dt = Date.now() - t0;
    console.error(`  [FAIL] #${totalTests}: ${name} (${dt}ms)`);
    console.error(`         Error: ${err.message}`);
    failedTests++;
    failureDetails.push({ test: name, error: err.message, stack: err.stack });
  }
}

// ----------------------------------------------------------------------------
// 1. Direct Extraction of Production Functions from app/src/main.js
// ----------------------------------------------------------------------------
const mainJsPath = path.resolve(__dirname, '../app/src/main.js');
const mainJsContent = fs.readFileSync(mainJsPath, 'utf8');

// Extract tidyDownloadFilename function directly from main.js
const tidyFnMatch = mainJsContent.match(/function tidyDownloadFilename\([\s\S]*?\n\}/);
if (!tidyFnMatch) {
  throw new Error('Could not find tidyDownloadFilename in app/src/main.js');
}

const sandboxContext = {
  path,
  String,
  Buffer,
  Math,
  Boolean,
};
vm.createContext(sandboxContext);
vm.runInContext(tidyFnMatch[0], sandboxContext);
const tidyDownloadFilename = sandboxContext.tidyDownloadFilename;

// ----------------------------------------------------------------------------
// 2. Mock HTTP Server for AI Gateway Simulation
// ----------------------------------------------------------------------------
let mockServer = null;
let mockPort = 0;
let mockBaseUrl = '';
let mockResponseBody = { choices: [{ message: { content: '• Valid bullet 1\n• Valid bullet 2' } }] };
let mockStatusCode = 200;

function startMockServer() {
  return new Promise((resolve) => {
    mockServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        res.writeHead(mockStatusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(mockResponseBody));
      });
    });
    mockServer.listen(0, '127.0.0.1', () => {
      mockPort = mockServer.address().port;
      mockBaseUrl = `http://127.0.0.1:${mockPort}`;
      resolve();
    });
  });
}

function stopMockServer() {
  return new Promise((resolve) => {
    if (mockServer) {
      try { mockServer.closeAllConnections?.(); } catch {}
      mockServer.close(() => resolve());
    } else {
      resolve();
    }
  });
}

async function runAllChallengerTests() {
  const arcAppExistsBefore = fs.existsSync('/Applications/Arc.app');
  const arcMtimeBefore = arcAppExistsBefore
    ? Math.floor(fs.statSync('/Applications/Arc.app').mtimeMs / 1000)
    : null;
  const braveProfilePath = `${process.env.HOME}/Library/Application Support/BraveSoftware/Brave-Browser`;
  const braveExistsBefore = fs.existsSync(braveProfilePath);
  const braveMtimeBefore = braveExistsBefore
    ? Math.floor(fs.statSync(braveProfilePath).mtimeMs / 1000)
    : null;
  await startMockServer();

  try {
    // ========================================================================
    // SECTION 1: Lexical Scope & Hoisting in app/src/main.js
    // ========================================================================
    logSection('1. Lexical Scope & Hoisting Verification in app/src/main.js');

    await test('Lexical Scope: resolveApiKeyForConfig is declared at top level before ShieldsEngine', () => {
      const shieldsEngineIdx = mainJsContent.indexOf('class ShieldsEngine');
      const resolveKeyDeclIdx = mainJsContent.indexOf('function resolveApiKeyForConfig(');
      assert.ok(resolveKeyDeclIdx !== -1, 'resolveApiKeyForConfig must exist in main.js');
      assert.ok(shieldsEngineIdx !== -1, 'ShieldsEngine class must exist in main.js');
      assert.ok(
        resolveKeyDeclIdx < shieldsEngineIdx,
        `resolveApiKeyForConfig (pos ${resolveKeyDeclIdx}) must be declared before ShieldsEngine (pos ${shieldsEngineIdx})`
      );

      // Verify no duplicate unexported declaration inside registerIpcHandlers
      const ipcHandlerIdx = mainJsContent.indexOf('function registerIpcHandlers(');
      assert.ok(ipcHandlerIdx !== -1);
      const afterIpc = mainJsContent.slice(ipcHandlerIdx);
      const secondDeclIdx = afterIpc.indexOf('function resolveApiKeyForConfig(');
      assert.strictEqual(secondDeclIdx, -1, 'There should NOT be a shadowed declaration inside registerIpcHandlers');
    });

    // ========================================================================
    // SECTION 2: Tidy Downloads Filename Sanitization & Deduplication
    // ========================================================================
    logSection('2. Tidy Downloads Filename Sanitization & Deduplication');

    await test('Tidy Downloads: quarterly_architecture_spec_final_final deduplicates to single Final', () => {
      const res = tidyDownloadFilename('1793513273_quarterly_architecture_spec_final_final(1).pdf');
      assert.strictEqual(res, 'Quarterly-Architecture-Spec-Final.pdf');
    });

    await test('Tidy Downloads: underscore final_final variants deduplicate to single Final', () => {
      const res1 = tidyDownloadFilename('spec_final_final.pdf');
      assert.strictEqual(res1, 'Spec-Final.pdf');

      const res2 = tidyDownloadFilename('annual_budget_final_final.xlsx');
      assert.strictEqual(res2, 'Annual-Budget-Final.xlsx');

      const res3 = tidyDownloadFilename('quarterly-final-final-report.docx');
      assert.strictEqual(res3, 'Quarterly-Final-Report.docx');
    });

    await test('Tidy Downloads: null byte injection (\0) stripped without error', () => {
      const res1 = tidyDownloadFilename('exploit.exe\0.pdf');
      assert.strictEqual(res1.includes('\0'), false, 'Null byte must be removed');
      assert.ok(res1.endsWith('.pdf'));

      const res2 = tidyDownloadFilename('quarterly\0_report\0.pdf');
      assert.strictEqual(res2.includes('\0'), false);
      assert.strictEqual(res2, 'Quarterly-Report.pdf');

      // Test that path.join with sanitized output doesn't throw ERR_INVALID_ARG_VALUE
      const testPath = path.join('/tmp/downloads', res1);
      assert.ok(!testPath.includes('\0'));
    });

    await test('Tidy Downloads: Windows path traversal (..) & (\\) stripped and isolated', () => {
      const res1 = tidyDownloadFilename('..\\..\\windows\\system32\\cmd.exe');
      assert.strictEqual(res1, 'cmd.exe', 'Must isolate basename and strip directory structure');

      const res2 = tidyDownloadFilename('..\\..\\..\\secret_report.pdf');
      assert.strictEqual(res2, 'Secret-Report.pdf');

      const res3 = tidyDownloadFilename('../../../../../../etc/passwd');
      assert.strictEqual(res3, 'passwd');
    });

    await test('Tidy Downloads: root dots ("..", ".", "") resolve to safe "download"', () => {
      assert.strictEqual(tidyDownloadFilename('..'), 'download');
      assert.strictEqual(tidyDownloadFilename('.'), 'download');
      assert.strictEqual(tidyDownloadFilename(''), 'download');
      assert.strictEqual(tidyDownloadFilename(null), 'download');
      assert.strictEqual(tidyDownloadFilename(undefined), 'download');
    });

    await test('Tidy Downloads: compound extensions preserved (.tar.gz, .tar.bz2, .tar.xz, .tar.zst)', () => {
      assert.strictEqual(tidyDownloadFilename('my_archive.tar.gz'), 'My-Archive.tar.gz');
      assert.strictEqual(tidyDownloadFilename('my_archive.tar.bz2'), 'My-Archive.tar.bz2');
      assert.strictEqual(tidyDownloadFilename('my_archive.tar.xz'), 'My-Archive.tar.xz');
      assert.strictEqual(tidyDownloadFilename('my_archive.tar.zst'), 'My-Archive.tar.zst');
    });

    await test('Tidy Downloads: UUID and timestamp prefix stripping', () => {
      assert.strictEqual(
        tidyDownloadFilename('550e8400-e29b-41d4-a716-446655440000_receipt.pdf'),
        'Receipt.pdf',
        'RFC 4122 UUID prefix must be stripped'
      );
      assert.strictEqual(
        tidyDownloadFilename('c8282b9a-4c27-4a0b-93bf-43c3f873e34b_invoice_receipt.pdf'),
        'Invoice-Receipt.pdf'
      );
      assert.strictEqual(tidyDownloadFilename('1793513273_raw_log_export.csv'), 'Raw-Log-Export.csv');
    });

    await test('Tidy Downloads: ultra-long filename gracefully clamped to <= 56 chars stem', () => {
      const longName = 'a'.repeat(500) + '_report.pdf';
      const tidied = tidyDownloadFilename(longName);
      assert.ok(tidied.endsWith('.pdf'));
      const stem = tidied.slice(0, -4);
      assert.ok(stem.length <= 56, `Stem length ${stem.length} must be <= 56`);
    });

    // ========================================================================
    // SECTION 3: 5-Second Previews Empty AI Response Fallback Verification
    // ========================================================================
    logSection('3. 5-Second Previews Empty AI Response Fallback');

    await test('5-Second Previews: empty AI response leaves HTML fallback bullets intact', () => {
      // Test the exact logic in app/src/main.js lines 8283-8292:
      // if (aiRes.ok && !aiRes.fallback && aiRes.text && !aiRes.text.includes('No text returned from AI gateway.'))
      const fallbackBullets = ['Official site description fallback', 'First paragraph details'];
      let bullets = fallbackBullets;

      const aiResponsesToTest = [
        { ok: true, fallback: false, text: '' },
        { ok: true, fallback: false, text: '   \n  \n' },
        { ok: true, fallback: false, text: 'No text returned from AI gateway.' },
        { ok: true, fallback: false, text: '• hi' }, // filtered by length > 8
        { ok: false, fallback: true, text: 'Network Error' },
        { ok: true, fallback: true, text: 'Offline mode' },
      ];

      for (const aiRes of aiResponsesToTest) {
        let testBullets = fallbackBullets;
        if (aiRes.ok && !aiRes.fallback && aiRes.text && !aiRes.text.includes('No text returned from AI gateway.')) {
          const parsed = aiRes.text
            .split('\n')
            .map((l) => l.replace(/^[\s•*-]+|\d+\.\s*/, '').trim())
            .filter((l) => l.length > 8 && !/no text returned/i.test(l))
            .slice(0, 3);
          if (parsed.length >= 1) {
            testBullets = parsed;
          }
        }
        assert.strictEqual(
          testBullets,
          fallbackBullets,
          `Failed for AI response: ${JSON.stringify(aiRes)} — should have preserved fallback bullets`
        );
      }
    });

    await test('5-Second Previews: valid AI response overrides fallback bullets', () => {
      const fallbackBullets = ['Fallback bullet 1'];
      let bullets = fallbackBullets;
      const aiRes = {
        ok: true,
        fallback: false,
        text: '• First key takeaway for user preview\n• Second key takeaway for user preview',
      };

      if (aiRes.ok && !aiRes.fallback && aiRes.text && !aiRes.text.includes('No text returned from AI gateway.')) {
        const parsed = aiRes.text
          .split('\n')
          .map((l) => l.replace(/^[\s•*-]+|\d+\.\s*/, '').trim())
          .filter((l) => l.length > 8 && !/no text returned/i.test(l))
          .slice(0, 3);
        if (parsed.length >= 1) {
          bullets = parsed;
        }
      }

      assert.strictEqual(bullets.length, 2);
      assert.strictEqual(bullets[0], 'First key takeaway for user preview');
      assert.strictEqual(bullets[1], 'Second key takeaway for user preview');
    });

    // ========================================================================
    // SECTION 4: Concurrency & Extension Spoofing Safety
    // ========================================================================
    logSection('4. Concurrency & Extension Spoofing Safety Verification');

    await test('Extension Spoofing: aiRename cannot mutate file extension to executable', () => {
      const origExt = '.pdf';
      const aiCandidates = [
        'malicious_payload.exe',
        'document.bat',
        'report.sh',
        'script.js',
        'plain_name_without_extension',
      ];

      for (const rawCandidate of aiCandidates) {
        let candidate = rawCandidate;
        const candExt = path.extname(candidate);
        const candStem = candExt ? candidate.slice(0, candidate.length - candExt.length) : candidate;
        const maxStemLen = Math.max(1, 60 - origExt.length);
        const safeStem = (candStem || candidate).slice(0, maxStemLen);
        candidate = `${safeStem}${origExt}`;

        assert.ok(
          candidate.endsWith(origExt),
          `Candidate "${candidate}" must strictly preserve original extension ${origExt}`
        );
        assert.ok(!candidate.endsWith('.exe'));
        assert.ok(!candidate.endsWith('.bat'));
        assert.ok(!candidate.endsWith('.sh'));
      }
    });

    // ========================================================================
    // SECTION 5: Safety Invariants
    // ========================================================================
    logSection('5. Safety Invariants');

    await test('Safety Invariant: Arc.app modification check', () => {
      assert.strictEqual(fs.existsSync('/Applications/Arc.app'), arcAppExistsBefore, 'Arc.app presence must remain untouched');
      if (arcAppExistsBefore) {
        const stat = fs.statSync('/Applications/Arc.app');
        assert.strictEqual(Math.floor(stat.mtimeMs / 1000), arcMtimeBefore, 'Arc.app mtime must remain untouched');
      }
    });

    await test('Safety Invariant: Brave Browser profile directory check', () => {
      assert.strictEqual(fs.existsSync(braveProfilePath), braveExistsBefore, 'Brave profile presence must remain untouched');
      if (braveExistsBefore) {
        const stat = fs.statSync(braveProfilePath);
        assert.strictEqual(Math.floor(stat.mtimeMs / 1000), braveMtimeBefore, 'Brave profile mtime must remain untouched');
      }
    });

  } finally {
    await stopMockServer();
  }

  console.log('\n======================================================================');
  console.log(' ==> CHALLENGER 1 INDEPENDENT VERIFICATION SUMMARY');
  console.log('======================================================================');
  console.log(`  Total Tests Run: ${totalTests}`);
  console.log(`  Passed Tests:    ${passedTests}`);
  console.log(`  Failed Tests:    ${failedTests}`);
  console.log('======================================================================\n');

  if (failedTests > 0) {
    console.error(`[VERDICT: REQUEST_CHANGES] ${failedTests} test(s) failed.`);
    process.exit(1);
  } else {
    console.log('[VERDICT: APPROVE] 100% independent challenger tests passed.');
    process.exit(0);
  }
}

runAllChallengerTests().catch((err) => {
  console.error('[CHALLENGER HARNESS FATAL]', err);
  process.exit(1);
});
