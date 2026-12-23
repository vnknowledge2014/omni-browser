// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const path = require('path');
const assert = require('assert');

const addonPath = path.resolve(__dirname, '..', 'native', 're_arc_rust_core.node');
console.log(`[TEST] Loading native addon from: ${addonPath}`);
const core = require(addonPath);

// 1. RAM INFO
console.log('[TEST 1/5] Testing getRamInfo()...');
const ram = core.getRamInfo();
console.log('       RAM Stats:', ram);
assert(typeof ram.physicalFootprintBytes === 'number', 'physicalFootprintBytes must be a number');
assert(ram.physicalFootprintBytes > 0, 'physicalFootprintBytes must be > 0 on macOS');
assert(typeof ram.residentSizeBytes === 'number', 'residentSizeBytes must be a number');
assert(typeof ram.compressedBytes === 'number', 'compressedBytes must be a number');
assert(typeof ram.memoryPressureLevel === 'number', 'memoryPressureLevel must be a number');
assert(ram.memoryPressureLevel >= 0, 'memoryPressureLevel must be >= 0');
console.log('       -> getRamInfo() PASSED');

// 2. FUZZY SEARCH
console.log('[TEST 2/5] Testing fuzzySearch()...');
const candidates = [
  'Chrome Web Store Extensions',
  'Git: Commit Staged Changes',
  'GitHub Pull Requests',
  'Re-Arc Spaces & Pinned Tabs',
  'YouTube Anti-Adblock Bypass',
];
const matches = core.fuzzySearch('git', candidates);
console.log('       Fuzzy Matches for "git":', matches);
assert(Array.isArray(matches), 'Matches must be an array');
assert(matches.length >= 2, 'Should match both Git items');
assert.strictEqual(matches[0].index, 1, 'Top item should be Git: Commit Staged Changes');
assert(matches[0].score > 0, 'Score must be positive');
assert(Array.isArray(matches[0].matches), 'Matched character indices must be an array');
console.log('       -> fuzzySearch() PASSED');

// 3. LZ4 COMPRESSION
console.log('[TEST 3/5] Testing lz4Compress() & lz4Decompress()...');
const originalPayload = JSON.stringify({
  url: 'https://brave.com/arc-browser-clean-room',
  title: 'Arc Browser Comparison',
  dom: '<html>' + '<div>Tab Content Element</div>'.repeat(300) + '</html>',
  scroll: { x: 0, y: 1250 },
});
const compressed = core.lz4Compress(originalPayload);
console.log(`       Compression: ${originalPayload.length}B -> ${compressed.length}B (${((compressed.length / originalPayload.length) * 100).toFixed(1)}%)`);
assert(Buffer.isBuffer(compressed), 'Compressed output must be a Buffer');
assert(compressed.length < originalPayload.length, 'Compressed size should be smaller than original');

const decompressed = core.lz4Decompress(compressed);
assert(Buffer.isBuffer(decompressed), 'Decompressed output must be a Buffer');
assert.strictEqual(decompressed.toString('utf8'), originalPayload, 'Decompressed payload must exactly match original');
console.log('       -> lz4Compress() / lz4Decompress() PASSED');

// 4. MEMORY ZEROIZATION
console.log('[TEST 4/5] Testing zeroizeBuffer()...');
const secretKey = Buffer.from('SUPER_CONFIDENTIAL_DRM_PLAYREADY_SL3000_KEY_BLOCK');
assert.notStrictEqual(secretKey[0], 0, 'Initial buffer must contain non-zero data');
core.zeroizeBuffer(secretKey);
assert(secretKey.every((b) => b === 0), 'Every byte in the buffer must be zeroed out in-place');
console.log('       -> zeroizeBuffer() PASSED');

// 5. ADBLOCK ENGINE + BRAVE 229 SCRIPTLET/REDIRECT RESOURCES
console.log('[TEST 5/5] Testing adblockInit(), adblockLoadResources(), $redirect & Serialization...');
const fs = require('fs');
const resourcesJsonPath = path.resolve(__dirname, '..', 'assets', 'adblock_resources.json');
const resourcesJson = fs.readFileSync(resourcesJsonPath, 'utf8');
const loadedResCount = core.adblockLoadResources(resourcesJson);
console.log(`       Loaded Brave adblock_resources.json: ${loadedResCount} defusers/surrogates`);
assert(loadedResCount >= 200, 'Expected >= 200 Brave adblock resources');
assert.strictEqual(core.adblockResourceCount(), loadedResCount, 'adblockResourceCount() must match loaded count');

const rules = [
  '||doubleclick.net^',
  '||tracking.analytics.com^$script,third-party',
  '@@||allowed.doubleclick.net^',
  '||doubleclick.net/instream/ad_status.js$script,redirect=noopjs,important',
  'publisher.com##+js(set-constant, adsBlocked, false)',
  'publisher.com##.ad-slot-banner',
  '##.adsbygoogle',
  '###generic-ad-banner',
  'whitelisted.publisher.com#@#.adsbygoogle',
];
const initResult = core.adblockInit(rules);
console.log('       Initialized adblock rules. Result:', initResult);
assert.strictEqual(core.adblockResourceCount(), loadedResCount, 'adblockInit() must preserve cached Brave resources');

const resBlocked = core.adblockCheckUrl('https://doubleclick.net/ad.js', 'https://publisher.com', 'script');
console.log('       Check doubleclick.net:', resBlocked);
assert.strictEqual(resBlocked.matched, true, 'doubleclick.net should be blocked');

const resRedirect = core.adblockCheckUrl(
  'https://doubleclick.net/instream/ad_status.js',
  'https://publisher.com/watch',
  'script'
);
assert.strictEqual(resRedirect.matched, true, '$redirect rule should match');
assert(
  typeof resRedirect.redirect === 'string' && resRedirect.redirect.startsWith('data:'),
  '$redirect=noopjs must return a data: surrogate URI'
);

const cosmetics = core.adblockCosmeticResources('https://publisher.com/article');
assert(cosmetics.hideSelectors.includes('.ad-slot-banner'), 'hideSelectors must include .ad-slot-banner');
assert(Array.isArray(cosmetics.exceptions), 'cosmetics.exceptions must be an Array');
assert(
  typeof cosmetics.injectedScript === 'string' && cosmetics.injectedScript.trim().length > 0,
  '+js(set-constant, ...) must generate non-empty injectedScript'
);

// Generic class/ID cosmetic selector lookup + #@#.adsbygoogle exception handling
const genericSelectors = core.adblockHiddenClassIdSelectors(
  ['adsbygoogle', 'clean-article'],
  ['generic-ad-banner', 'hero'],
  cosmetics.exceptions
);
assert(genericSelectors.includes('.adsbygoogle'), 'Generic ##.adsbygoogle must match observed class');
assert(genericSelectors.includes('#generic-ad-banner'), 'Generic ###generic-ad-banner must match observed id');

const wlCosmetics = core.adblockCosmeticResources('https://whitelisted.publisher.com/article');
assert(wlCosmetics.exceptions.includes('.adsbygoogle'), 'Cosmetic exception #@#.adsbygoogle must be returned');
const wlGenericSelectors = core.adblockHiddenClassIdSelectors(
  ['adsbygoogle'],
  ['generic-ad-banner'],
  wlCosmetics.exceptions
);
assert(!wlGenericSelectors.includes('.adsbygoogle'), '#@#.adsbygoogle exception must suppress .adsbygoogle');
assert(wlGenericSelectors.includes('#generic-ad-banner'), 'Unexcepted generic ID must still match');

const resAllowed = core.adblockCheckUrl('https://allowed.doubleclick.net/pixel.gif', 'https://publisher.com', 'image');
console.log('       Check allowed.doubleclick.net:', resAllowed);
assert.strictEqual(resAllowed.matched, false, 'allowed.doubleclick.net should be whitelisted by exception rule');

const resClean = core.adblockCheckUrl('https://wikipedia.org/index.html', 'https://wikipedia.org', 'document');
console.log('       Check wikipedia.org:', resClean);
assert.strictEqual(resClean.matched, false, 'wikipedia.org should not be blocked');

// Serialization verification (including resource retention & corrupt buffer rejection)
const serializedEngine = core.adblockSerialize();
assert(Buffer.isBuffer(serializedEngine) && serializedEngine.length > 0, 'Serialized engine must be non-empty Buffer');

let corruptRejected = false;
try {
  core.adblockDeserialize(serializedEngine.subarray(0, Math.floor(serializedEngine.length / 4)));
} catch (_err) {
  corruptRejected = true;
}
assert.strictEqual(corruptRejected, true, 'Truncated binary cache must throw cleanly without corrupting active engine');

core.adblockDeserialize(serializedEngine);
assert.strictEqual(core.adblockResourceCount(), loadedResCount, 'adblockDeserialize() must retain cached Brave resources');
const afterRestore = core.adblockCheckUrl(
  'https://doubleclick.net/instream/ad_status.js',
  'https://publisher.com/watch',
  'script'
);
assert.strictEqual(afterRestore.matched, true, 'Restored engine must retain blocking capabilities');
assert(
  typeof afterRestore.redirect === 'string' && afterRestore.redirect.startsWith('data:'),
  'Restored engine must retain $redirect surrogate capabilities'
);
console.log('       -> adblock Engine, Generic Cosmetics, Brave Resources & Serialization PASSED');

console.log('\n[SUCCESS] ALL 5 NATIVE NODE-API TESTS PASSED WITH 0 ERRORS');
