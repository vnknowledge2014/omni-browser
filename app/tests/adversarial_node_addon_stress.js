// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

const path = require('path');
const assert = require('assert');
const crypto = require('crypto');

const addonPath = path.resolve(__dirname, '../native/re_arc_rust_core.node');
console.log(`[CHALLENGER NODE] Loading native addon from: ${addonPath}`);
const native = require(addonPath);

console.log('============================================================');
console.log('Starting Node-API Native Addon Adversarial Stress Suite');
console.log('============================================================');

// 1. RAM Sensing Under Live Load
console.log('[Node-API 1/5] Testing Mach Kernel RAM Sensing...');
const ram = native.getRamInfo();
console.log(`       RAM Info: Footprint=${(ram.physicalFootprintBytes / 1024 / 1024).toFixed(2)} MB, RSS=${(ram.residentSizeBytes / 1024 / 1024).toFixed(2)} MB, Pressure=${ram.memoryPressureLevel}`);
assert(ram.physicalFootprintBytes > 0, 'physicalFootprintBytes must be positive');
assert(ram.residentSizeBytes > 0, 'residentSizeBytes must be positive');
assert(ram.memoryPressureLevel >= 1 && ram.memoryPressureLevel <= 4, 'memoryPressureLevel must be 1..4');
console.log('       -> PASSED');

// 2. Fuzzy Search SIMD Ranking & Unicode Edge Cases
console.log('[Node-API 2/5] Testing SIMD Fuzzy Matcher with 10,000 candidates & unicode/emoji...');
const candidates = [];
for (let i = 0; i < 10000; i++) {
  if (i % 4 === 0) {
    candidates.push(`Tab ${i}: 🚀 Arc Spaces Space Launcher with Emojis 🦀 🎉`);
  } else if (i % 4 === 1) {
    candidates.push(`https://re-arc.browser.internal/workspace/session/${i}?query=ñoño_München_測試`);
  } else if (i % 4 === 2) {
    candidates.push(`Tab ${i}\tWith\nControl\rCharacters\x01\x1F`);
  } else {
    candidates.push(`Standard Bookmark Title ${i} - Documentation for Re-Arc Browser`);
  }
}

// Needle longer than haystack
const longNeedle = 'A'.repeat(500);
const longResults = native.fuzzySearch(longNeedle, ['short', 'haystack']);
assert.strictEqual(longResults.length, 0, 'Long needle should return 0 matches');

// Empty needle
const emptyResults = native.fuzzySearch('', candidates.slice(0, 50));
assert.strictEqual(emptyResults.length, 50, 'Empty needle should return candidates with 0 score');
assert.strictEqual(emptyResults[0].score, 0);

// Emoji search
const t0 = Date.now();
const emojiMatches = native.fuzzySearch('🚀', candidates);
const t1 = Date.now();
console.log(`       Fuzzy searched '🚀' across 10,000 strings in ${t1 - t0}ms (found ${emojiMatches.length} matches)`);
assert(emojiMatches.length > 0, 'Should find emoji matches');
for (let i = 0; i < emojiMatches.length; i++) {
  assert(candidates[emojiMatches[i].index].includes('🚀'));
  if (i > 0) {
    assert(emojiMatches[i].score <= emojiMatches[i - 1].score, 'Scores must be sorted descending');
  }
}
console.log('       -> PASSED');

// 3. LZ4 Compression 10MB Random & Corrupted Buffers
console.log('[Node-API 3/5] Testing LZ4 Compression 10MB Random & Corrupted Frames...');
const TEN_MB = 10 * 1024 * 1024;
console.log('       Generating 10MB random Buffer...');
const randomBuf = crypto.randomBytes(TEN_MB);

const tComp0 = Date.now();
const compressedRandom = native.lz4Compress(randomBuf);
const tComp1 = Date.now();
console.log(`       Compressed 10MB random buffer in ${tComp1 - tComp0}ms (${randomBuf.length} -> ${compressedRandom.length} bytes)`);

const tDecomp0 = Date.now();
const decompressedRandom = native.lz4Decompress(compressedRandom);
const tDecomp1 = Date.now();
console.log(`       Decompressed 10MB random buffer in ${tDecomp1 - tDecomp0}ms`);
assert.strictEqual(decompressedRandom.length, TEN_MB, 'Decompressed length must be 10MB');
assert(decompressedRandom.equals(randomBuf), 'Decompressed buffer must match 100% byte-for-byte');

// 10MB Repetitive all-zeros
console.log('       Testing 10MB all-zeros Buffer...');
const zerosBuf = Buffer.alloc(TEN_MB, 0);
const compZeros = native.lz4Compress(zerosBuf);
console.log(`       10MB all-zeros compressed to: ${compZeros.length} bytes (ratio: ${(compZeros.length / TEN_MB * 100).toFixed(4)}%)`);
assert(compZeros.length < 100 * 1024, '10MB zeros must compress to < 100KB');
const decompZeros = native.lz4Decompress(compZeros);
assert(decompZeros.equals(zerosBuf), 'Decompressed zeros must match');

// Corrupted frame handling (MUST throw Error, NEVER abort or segfault)
console.log('       Testing corrupted frames and truncated headers...');
const corrupted = Buffer.from(compressedRandom.slice(0, 1024));
corrupted[10] ^= 0xFF; // Bit flip
assert.throws(() => {
  native.lz4Decompress(corrupted);
}, /LZ4 decompression failed/, 'Corrupted buffer must throw clean Error');

// Truncated buffer (1 byte)
assert.throws(() => {
  native.lz4Decompress(Buffer.from([0x42]));
}, /LZ4 decompression failed/, '1-byte buffer must throw clean Error');
console.log('       -> PASSED');

// 4. Cryptographic Zeroize Buffer In-Place
console.log('[Node-API 4/5] Testing Cryptographic zeroizeBuffer()...');
const secretBuf = Buffer.alloc(1024 * 1024, 0xEF); // 1MB non-zero
assert.strictEqual(secretBuf[0], 0xEF);
assert.strictEqual(secretBuf[secretBuf.length - 1], 0xEF);

native.zeroizeBuffer(secretBuf);
let allZero = true;
for (let i = 0; i < secretBuf.length; i++) {
  if (secretBuf[i] !== 0) {
    allZero = false;
    break;
  }
}
assert(allZero, 'zeroizeBuffer must zero every single byte in the buffer');
console.log('       -> PASSED');

// 5. Adblock 10,000 Rules & Throughput
console.log('[Node-API 5/5] Testing Adblock Engine with 10,000 rules & serialization...');
const rules = [];
for (let i = 0; i < 2500; i++) rules.push(`||adserver${i}.network.com^$script,image`);
for (let i = 0; i < 2000; i++) rules.push(`/(banner|tracker|telemetry)${i}\\.[a-z]{2,4}/$script,third-party`);
for (let i = 0; i < 1500; i++) rules.push(`@@||adserver${i}.network.com/safe^$image`);
for (let i = 0; i < 1000; i++) rules.push(`||critical${i}.tracker.com^$important`);
for (let i = 0; i < 1000; i++) rules.push(`news${i}.com###ad-banner-${i}`);
for (let i = 0; i < 1000; i++) rules.push(`site${i}.com##+js(set, ads_${i}, 0)`);
for (let i = 0; i < 1000; i++) rules.push(`! comment rule ${i}`);

assert.strictEqual(rules.length, 10000);
const tInit0 = Date.now();
const count = native.adblockInit(rules);
const tInit1 = Date.now();
console.log(`       Initialized 10,000 rules in ${tInit1 - tInit0}ms (rule count=${count})`);

// Check URL Decisions
const check1 = native.adblockCheckUrl('https://adserver100.network.com/ad.js', 'https://news.com', 'script');
assert.strictEqual(check1.matched, true, 'adserver100 should be blocked');

const check2 = native.adblockCheckUrl('https://adserver100.network.com/safe/img.png', 'https://news.com', 'image');
assert.strictEqual(check2.matched, false, 'whitelisted URL should be allowed');

const check3 = native.adblockCheckUrl('https://wikipedia.org/page', 'https://google.com', 'document');
assert.strictEqual(check3.matched, false, 'Wikipedia should be allowed');

// Throughput check
const tCheck0 = Date.now();
const checkCount = 5000;
for (let i = 0; i < checkCount; i++) {
  const url = i % 2 === 0 ? `https://adserver${i % 2500}.network.com/img.png` : `https://clean-${i}.com/page`;
  native.adblockCheckUrl(url, 'https://initiator.com', 'image');
}
const tCheck1 = Date.now();
const checkDur = tCheck1 - tCheck0;
console.log(`       5,000 URL checks processed in ${checkDur}ms (${((checkCount / (checkDur / 1000))).toFixed(0)} ops/sec)`);

// Serialization roundtrip
console.log('       Testing adblockSerialize() and adblockDeserialize()...');
const serializedBuf = native.adblockSerialize();
assert(Buffer.isBuffer(serializedBuf), 'Serialized output must be a Buffer');
assert(serializedBuf.length > 0, 'Serialized buffer must not be empty');
console.log(`       Serialized size: ${(serializedBuf.length / 1024).toFixed(1)} KB`);

native.adblockDeserialize(serializedBuf);
const postDeserCheck = native.adblockCheckUrl('https://adserver100.network.com/ad.js', 'https://news.com', 'script');
assert.strictEqual(postDeserCheck.matched, true, 'Restored engine must still block adserver100');
console.log('       -> PASSED');

console.log('============================================================');
console.log('[SUCCESS] ALL 5 ADVERSARIAL NODE-API STRESS SUITES PASSED CLEANLY');
console.log('============================================================');
