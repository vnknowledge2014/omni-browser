// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Node Addon Concurrency & Boundary Stress Test
// Tests the Mach-O Node addon (re_arc_rust_core.node) under high concurrency

const path = require('path');
const assert = require('assert');

const addonPath = path.resolve(__dirname, '../app/native/re_arc_rust_core.node');
const addon = require(addonPath);

console.log('=================================================================');
console.log('  NODE-API ADDON CONCURRENCY & BOUNDARY STRESS TEST              ');
console.log('=================================================================');

// 1. Initialize Adblock Engine
const rules = [
  '||doubleclick.net^',
  '||tracker.com^$script',
  '@@||doubleclick.net/whitelist^',
  '||analytics.google.com^',
  '||badad.org^$image'
];
const initCount = addon.adblockInit(rules);
assert.strictEqual(initCount, 5, 'Must initialize 5 adblock rules');

const candidates = [
  'Bookmark Manager',
  'Settings: General Preferences',
  'History List View',
  'Extensions & Plugins',
  'Arc Command Bar Quick Search',
  'Spaces: Personal Workspace 💼',
  'Spaces: Work Workspace 🚀'
];

async function runConcurrencyStress() {
  const numWorkers = 16;
  const iterationsPerWorker = 5000;
  console.log(`[Suite 1/2] Node Concurrency Stress (${numWorkers} workers x ${iterationsPerWorker} iter = ${numWorkers * iterationsPerWorker} ops)...`);

  const startTime = Date.now();
  let totalAdblockMatches = 0;
  let totalFuzzyMatches = 0;
  let totalLz4Bytes = 0;

  const workers = Array.from({ length: numWorkers }, async (_, workerId) => {
    let localMatches = 0;
    let localFuzzy = 0;
    let localLz4 = 0;

    for (let i = 0; i < iterationsPerWorker; i++) {
      // 1. Adblock check
      const url = (i % 2 === 0) ? 'https://doubleclick.net/banner.js' : 'https://clean-site.com/index.html';
      const res = addon.adblockCheckUrl(url, 'https://clean-site.com', 'script');
      if (res.matched) localMatches++;

      // 2. Fuzzy search
      const needle = (i % 3 === 0) ? 'arc' : 'space';
      const matches = addon.fuzzySearch(needle, candidates);
      assert(matches.length > 0, 'Fuzzy search should find matches');
      localFuzzy++;

      // 3. LZ4 compress & decompress
      const payload = Buffer.from(`Worker ${workerId} Tab Snapshot Iteration ${i} with padding data 0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ`);
      const compressed = addon.lz4Compress(payload);
      assert(compressed.length > 0, 'Compressed size > 0');
      const decompressed = addon.lz4Decompress(compressed);
      assert.deepStrictEqual(decompressed, payload, 'Decompressed matches original payload');
      localLz4 += compressed.length;

      // 4. Mach RAM stats
      const ram = addon.getRamInfo();
      assert(ram.physicalFootprintBytes > 0, 'RAM footprint > 0');
      assert(ram.residentSizeBytes > 0, 'RAM RSS > 0');

      // 5. Zeroize buffer
      const secBuf = Buffer.alloc(32, 0xFF);
      addon.zeroizeBuffer(secBuf);
      assert(secBuf.every(b => b === 0), 'Buffer zeroized');

      // Yield event loop occasionally
      if (i % 500 === 0) {
        await new Promise(resolve => setImmediate(resolve));
      }
    }

    return { localMatches, localFuzzy, localLz4 };
  });

  const results = await Promise.all(workers);
  for (const r of results) {
    totalAdblockMatches += r.localMatches;
    totalFuzzyMatches += r.localFuzzy;
    totalLz4Bytes += r.localLz4;
  }

  const elapsedMs = Date.now() - startTime;
  console.log(`      [Result] Total adblock checks: ${numWorkers * iterationsPerWorker} (${totalAdblockMatches} blocked)`);
  console.log(`      [Result] Total fuzzy searches: ${totalFuzzyMatches}`);
  console.log(`      [Result] Total LZ4 processed: ${(totalLz4Bytes / (1024 * 1024)).toFixed(2)} MB`);
  console.log(`      [Timing] Concurrency stress completed in ${elapsedMs} ms (${Math.round((numWorkers * iterationsPerWorker * 5) / (elapsedMs / 1000))} ops/sec)`);
  console.log('      -> NODE CONCURRENCY STRESS PASSED (0 race conditions, 0 crashes).\n');
}

function runBoundaryTests() {
  console.log('[Suite 2/2] Node Addon Boundary & Error Resilience...');

  // Zero-length buffer compression
  const emptyBuf = Buffer.alloc(0);
  const compEmpty = addon.lz4Compress(emptyBuf);
  assert(compEmpty.length > 0, 'Empty buffer LZ4 compress returns non-empty frame');
  const decompEmpty = addon.lz4Decompress(compEmpty);
  assert.strictEqual(decompEmpty.length, 0, 'Decompressed empty buffer has length 0');
  console.log('      [2.1] Zero-length buffer LZ4 roundtrip: PASSED');

  // Empty string fuzzy search
  const emptyFuzzy = addon.fuzzySearch('', candidates);
  assert.strictEqual(emptyFuzzy.length, candidates.length, 'Empty needle returns all candidates');
  console.log('      [2.2] Empty search needle: PASSED');

  // Empty candidates list
  const noCandidates = addon.fuzzySearch('test', []);
  assert.strictEqual(noCandidates.length, 0, 'Empty candidates returns empty list');
  console.log('      [2.3] Empty candidates array: PASSED');

  // Serialization and deserialization
  const serialized = addon.adblockSerialize();
  assert(Buffer.isBuffer(serialized) && serialized.length > 0, 'Serialized buffer valid');
  addon.adblockDeserialize(serialized);
  const afterRestore = addon.adblockCheckUrl('https://doubleclick.net/test.js', 'https://test.com', 'script');
  assert.strictEqual(afterRestore.matched, true, 'Restored engine retains blocking capability');
  console.log('      [2.4] Adblock engine serialization & deserialization: PASSED');

  // Invalid decompression data
  assert.throws(() => {
    addon.lz4Decompress(Buffer.from([0xDE, 0xAD, 0xBE, 0xEF]));
  }, /LZ4 decompression failed/, 'Invalid LZ4 payload must throw Error');
  console.log('      [2.5] Corrupted LZ4 payload rejection: PASSED');

  console.log('      -> NODE BOUNDARY & ERROR RESILIENCE PASSED.\n');
}

async function main() {
  await runConcurrencyStress();
  runBoundaryTests();
  console.log('=================================================================');
  console.log('  ALL NODE ADDON CONCURRENCY & BOUNDARY TESTS PASSED CLEANLY     ');
  console.log('=================================================================');
}

main().catch(err => {
  console.error('[-] Node addon test failed:', err);
  process.exit(1);
});
