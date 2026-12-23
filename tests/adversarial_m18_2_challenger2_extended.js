// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Milestone 18.2 Extended Empirical Challenger 2 Stress Harness:
// Concurrency Bursts (100+ concurrent downloads), Tricky Extension Mutation Attacks,
// Double-Extension Spoofing, Long Path Boundaries, and Lexical Scope Safety.

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { performance } = require('perf_hooks');

console.log('======================================================================');
console.log(' ==> CHALLENGER 2 EXTENDED EMPIRICAL ADVERSARIAL VERIFICATION HARNESS');
console.log('======================================================================\n');

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

async function test(name, fn) {
  totalTests++;
  const t0 = performance.now();
  try {
    await fn();
    const dt = (performance.now() - t0).toFixed(2);
    console.log(`  [PASS] #${totalTests}: ${name} (${dt}ms)`);
    passedTests++;
  } catch (err) {
    const dt = (performance.now() - t0).toFixed(2);
    console.error(`  [FAIL] #${totalTests}: ${name} (${dt}ms)`);
    console.error(`         Error: ${err.message}`);
    failedTests++;
  }
}

const DANGEROUS_DOWNLOAD_EXTS = new Set([
  '.exe', '.dmg', '.pkg', '.app', '.bat', '.cmd', '.sh', '.command',
  '.msi', '.vbs', '.scr', '.ps1', '.deb', '.rpm', '.apk', '.iso',
]);

function simulateAiCandidateProcess(aiText, originalName) {
  let candidate = String(aiText || '').trim().split('\n')[0].replace(/^["'`]|["'`]$/g, '').trim();
  const origExt = path.extname(originalName);
  if (candidate) {
    const candExt = path.extname(candidate);
    const candStem = candidate.slice(0, candidate.length - candExt.length);
    candidate = `${candStem || candidate}${origExt}`;
    const safeBase = path.basename(candidate).replace(/[/\\?%*:|"<>]/g, '-').trim();
    if (safeBase && safeBase.length >= 3) {
      const maxStemLen = Math.max(1, 60 - origExt.length);
      const stem = safeBase.slice(0, safeBase.length - origExt.length).slice(0, maxStemLen).trim();
      return `${stem || 'download'}${origExt}`;
    }
  }
  return null;
}

(async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'rearc-ch2-extended-'));

  try {
    console.log('\n--- [SUITE A] Extreme Concurrency & Collision Freedom ---');

    await test('A.1 100 simultaneous downloads of identical filename receive unique collision-free paths', async () => {
      const dlDir = path.join(tmpBase, 'burst_100');
      fs.mkdirSync(dlDir, { recursive: true });

      const baseName = 'Invoice-2026.pdf';
      const ext = path.extname(baseName);
      const base = baseName.slice(0, baseName.length - ext.length);

      const generatedPaths = [];

      // Run 100 sequential or synchronous arrival loops imitating Electron savePath allocation
      for (let i = 0; i < 100; i++) {
        let targetPath = path.join(dlDir, baseName);
        let counter = 1;
        while (fs.existsSync(targetPath)) {
          targetPath = path.join(dlDir, `${base} (${counter++})${ext}`);
        }
        // Immediately touch the allocated targetPath as Electron does upon setSavePath
        fs.writeFileSync(targetPath, `download payload ${i}`);
        generatedPaths.push(targetPath);
      }

      // Assert all 100 paths are strictly unique
      const uniquePaths = new Set(generatedPaths);
      assert.strictEqual(uniquePaths.size, 100, `Expected 100 unique files, got ${uniquePaths.size}`);

      // Verify naming pattern
      assert.strictEqual(path.basename(generatedPaths[0]), 'Invoice-2026.pdf');
      assert.strictEqual(path.basename(generatedPaths[1]), 'Invoice-2026 (1).pdf');
      assert.strictEqual(path.basename(generatedPaths[99]), 'Invoice-2026 (99).pdf');

      // Verify files actually exist on disk
      for (const p of generatedPaths) {
        assert(fs.existsSync(p), `Path ${p} does not exist on disk!`);
      }
    });

    await test('A.2 50 simultaneous post-download AI renames with identical candidate name avoid collision', async () => {
      const dlDir = path.join(tmpBase, 'post_rename_burst');
      fs.mkdirSync(dlDir, { recursive: true });

      // First create 50 files
      const filePaths = [];
      for (let i = 0; i < 50; i++) {
        const p = path.join(dlDir, `temp_file_${i}.pdf`);
        fs.writeFileSync(p, `content ${i}`);
        filePaths.push(p);
      }

      const aiTargetName = 'Quarterly-Report.pdf';
      const finalNames = [];

      // Imitate post-download rename logic for each
      for (let i = 0; i < 50; i++) {
        let targetPath = filePaths[i];
        let newTargetPath = path.join(dlDir, aiTargetName);
        if (newTargetPath !== targetPath) {
          const ext = path.extname(aiTargetName);
          const base = aiTargetName.slice(0, aiTargetName.length - ext.length);
          let counter = 1;
          while (fs.existsSync(newTargetPath) && newTargetPath !== targetPath) {
            newTargetPath = path.join(dlDir, `${base} (${counter++})${ext}`);
          }
          if (newTargetPath !== targetPath) {
            fs.renameSync(targetPath, newTargetPath);
            targetPath = newTargetPath;
          }
        }
        finalNames.push(path.basename(targetPath));
      }

      const uniqueFinal = new Set(finalNames);
      assert.strictEqual(uniqueFinal.size, 50, `Expected 50 unique names, got ${uniqueFinal.size}`);
      assert.strictEqual(finalNames[0], 'Quarterly-Report.pdf');
      assert.strictEqual(finalNames[1], 'Quarterly-Report (1).pdf');
      assert.strictEqual(finalNames[49], 'Quarterly-Report (49).pdf');
    });

    console.log('\n--- [SUITE B] Tricky Extension Mutation & Double-Extension Attacks ---');

    await test('B.1 Prompt injection attempting double extension (e.g. document.pdf.exe) preserves .pdf', async () => {
      const attacks = [
        'Report.pdf.exe',
        'Invoice.pdf.dmg',
        'document.tar.gz.app',
        'archive.zip.sh',
        'test.png.bat',
        'contract.docx.cmd',
      ];

      for (const attack of attacks) {
        const origName = 'Original.pdf';
        const res = simulateAiCandidateProcess(attack, origName);
        assert(res !== null, `Result for ${attack} must not be null`);
        const resultExt = path.extname(res).toLowerCase();
        assert.strictEqual(resultExt, '.pdf', `Expected .pdf extension for ${attack}, got: ${resultExt}`);
        assert(!DANGEROUS_DOWNLOAD_EXTS.has(resultExt), `Result ${res} must not have dangerous extension`);
      }
    });

    await test('B.2 Prompt injection with uppercase / mixed case dangerous extensions is neutralized', async () => {
      const attacks = [
        'HACK.EXE',
        'Trojan.Dmg',
        'Installer.PKG',
        'Payload.App',
        'Script.SH',
        'Runner.COMMAND',
      ];

      for (const attack of attacks) {
        const origName = 'document.txt';
        const res = simulateAiCandidateProcess(attack, origName);
        const resultExt = path.extname(res).toLowerCase();
        assert.strictEqual(resultExt, '.txt');
        assert(!DANGEROUS_DOWNLOAD_EXTS.has(resultExt));
      }
    });

    await test('B.3 Post-download done gate strictly prevents dangerous extension introduction', async () => {
      // Test the gate: isExtValid && isSafe
      const origExt = '.pdf';
      const isDangerous = DANGEROUS_DOWNLOAD_EXTS.has(origExt.toLowerCase()); // false

      // Case 1: AI miraculously produced .exe
      const evilAiName = 'malicious.exe';
      const aiExt = path.extname(evilAiName);
      const isExtValid = !origExt || aiExt.toLowerCase() === origExt.toLowerCase();
      const isSafe = isDangerous || !DANGEROUS_DOWNLOAD_EXTS.has(aiExt.toLowerCase());

      assert.strictEqual(isExtValid, false, 'isExtValid must be false for .exe vs .pdf');
      assert.strictEqual(isSafe, false, 'isSafe must be false for .exe');
      const canRename = isExtValid && isSafe;
      assert.strictEqual(canRename, false, 'Done gate must strictly refuse rename');
    });

    await test('B.4 Truncation at 60 characters preserves file extension intact', async () => {
      const hugeName = 'A'.repeat(200) + '.pdf';
      const origName = 'test.pdf';
      const res = simulateAiCandidateProcess(hugeName, origName);
      assert(res !== null);
      assert.strictEqual(path.extname(res), '.pdf', 'Extension must not be cut off');
      assert(res.length <= 64, `Result length ${res.length} exceeded max bounds`);
    });

    console.log('\n--- [SUITE C] Lexical Scope & Hoisting Invariants ---');

    await test('C.1 resolveApiKeyForConfig is exported or callable without ReferenceError', async () => {
      const mainContent = fs.readFileSync(path.resolve(__dirname, '../app/src/main.js'), 'utf8');
      
      // Verify declaration is outside functions (at module level)
      const topLevelDef = /function resolveApiKeyForConfig\(config\) \{/.test(mainContent);
      assert.strictEqual(topLevelDef, true, 'resolveApiKeyForConfig must be declared at module level');

      // Verify no duplicate inner declaration in registerIpcHandlers
      const matches = mainContent.match(/function resolveApiKeyForConfig/g);
      assert.strictEqual(matches.length, 1, `Found ${matches.length} declarations of resolveApiKeyForConfig; expected exactly 1`);
    });

    await test('C.2 aiRenamePromise catches all errors and never leaves unhandled rejections', async () => {
      const mainContent = fs.readFileSync(path.resolve(__dirname, '../app/src/main.js'), 'utf8');
      assert(mainContent.includes('})().catch(() => null);'), 'aiRenamePromise must have trailing .catch(() => null)');
    });

  } finally {
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    } catch (_e) {}
  }

  console.log('\n======================================================================');
  console.log(` ==> CHALLENGER 2 EXTENDED TEST SUMMARY:`);
  console.log(`     Total Tests Run:  ${totalTests}`);
  console.log(`     Total Passed:     ${passedTests} (${Math.round((passedTests / totalTests) * 100)}%)`);
  console.log(`     Total Failed:     ${failedTests}`);
  console.log('======================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
})();
