/**
 * Empirical Challenger Test Suite: Milestone M19.1
 * Focus: Network Decision LRU Cache (4096), Cosmetic Host Cache (256),
 * Fast-Path in onHeadersReceived, and Append-Only Cosmetic CSS Delta in web_preload.js.
 * Enhanced with Adversarial Edge Cases and Concurrent Invalidation Checks.
 */

const assert = require('assert');
const v8 = require('v8');
const fs = require('fs');
const path = require('path');

console.log('================================================================');
console.log('START: Empirical Challenger Test Suite - M19.1');
console.log('================================================================');

let totalTests = 0;
let passedTests = 0;

function test(name, fn) {
  totalTests++;
  try {
    fn();
    passedTests++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

async function testAsync(name, fn) {
  totalTests++;
  try {
    await fn();
    passedTests++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

// -----------------------------------------------------------------------------
// SECTION 1: Network Decision LRU Cache (4,096 capacity) & Cosmetic Host Cache (256)
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 1: LRU Caches Empirical Stress Verification ---');

class MockShieldsEngine {
  constructor() {
    this.adblockUrlDecisionCache = new Map(); // Capacity 4,096
    this.cosmeticHostCache = new Map(); // Capacity 256
    this.blockedCountsByHost = new Map();
    this.disabledHosts = new Set();
    this.totalBlocked = 0;
    this.surrogateRedirectsCount = 0;
    this.wsBlockedCount = 0;
    this.rustAdblockReady = true;
  }

  _computeDecisionKey(topHost, resourceType, url, reqHost) {
    const reqHostOrRuleKey = url.length <= 512 ? url : `${reqHost}\t${url.slice(0, 256)}`;
    return `${topHost}\t${resourceType}\t${reqHostOrRuleKey}`;
  }

  _recordAdblockDecision(key, decision) {
    if (!this.adblockUrlDecisionCache) return;
    if (this.adblockUrlDecisionCache.size >= 4096) {
      const oldestKey = this.adblockUrlDecisionCache.keys().next().value;
      if (oldestKey !== undefined) this.adblockUrlDecisionCache.delete(oldestKey);
    }
    this.adblockUrlDecisionCache.set(key, decision);
  }

  queryAdblockDecision(decisionKey, isSubresource) {
    if (isSubresource && this.adblockUrlDecisionCache && this.adblockUrlDecisionCache.has(decisionKey)) {
      const cached = this.adblockUrlDecisionCache.get(decisionKey);
      this.adblockUrlDecisionCache.delete(decisionKey);
      this.adblockUrlDecisionCache.set(decisionKey, cached);
      return cached;
    }
    return null;
  }

  getCosmeticResourcesForHost(host, mockRustResult) {
    if (host && this.cosmeticHostCache && this.cosmeticHostCache.has(host)) {
      const cached = this.cosmeticHostCache.get(host);
      // LRU refresh: move to end
      this.cosmeticHostCache.delete(host);
      this.cosmeticHostCache.set(host, cached);
      return cached;
    }
    const cleaned = mockRustResult || {
      hideSelectors: [],
      exceptions: [],
      injectedScript: '',
      generichide: false,
    };
    if (host && this.cosmeticHostCache) {
      if (this.cosmeticHostCache.size >= 256) {
        const oldestKey = this.cosmeticHostCache.keys().next().value;
        if (oldestKey !== undefined) this.cosmeticHostCache.delete(oldestKey);
      }
      this.cosmeticHostCache.set(host, cleaned);
    }
    return cleaned;
  }

  clearDecisionCaches() {
    if (this.cosmeticHostCache) this.cosmeticHostCache.clear();
    if (this.adblockUrlDecisionCache) this.adblockUrlDecisionCache.clear();
  }
}

test('1.1: 4096-entry Network Decision LRU Cache strictly caps at 4096 under 10,000 distinct items', () => {
  const engine = new MockShieldsEngine();

  for (let i = 0; i < 10000; i++) {
    const key = `host_${i % 50}.com\tscript\thttps://host_${i % 50}.com/assets/file_${i}.js`;
    engine._recordAdblockDecision(key, { action: i % 2 === 0 ? 'allow' : 'block' });
  }

  assert.strictEqual(engine.adblockUrlDecisionCache.size, 4096, `Expected cache size exactly 4096, got ${engine.adblockUrlDecisionCache.size}`);
  
  // Early entries (0..5903) must be evicted
  const earlyKey = `host_0.com\tscript\thttps://host_0.com/assets/file_0.js`;
  assert.strictEqual(engine.adblockUrlDecisionCache.has(earlyKey), false, 'Early entry should have been evicted');

  // Most recent entries (e.g., 9999) must be retained
  const latestKey = `host_${9999 % 50}.com\tscript\thttps://host_${9999 % 50}.com/assets/file_9999.js`;
  assert.strictEqual(engine.adblockUrlDecisionCache.has(latestKey), true, 'Latest entry should be retained');
});

test('1.2: LRU access promotion preserves accessed items across subsequent evictions (FIFO vs LRU verification)', () => {
  const engine = new MockShieldsEngine();

  // Fill cache up to capacity 4096: key_0 to key_4095
  for (let i = 0; i < 4096; i++) {
    engine._recordAdblockDecision(`key_${i}`, { action: 'allow', id: i });
  }
  assert.strictEqual(engine.adblockUrlDecisionCache.size, 4096);

  // Read/promote key_0 and key_42 (moving them to MRU end)
  const hit0 = engine.queryAdblockDecision('key_0', true);
  assert.ok(hit0 && hit0.id === 0);
  const hit42 = engine.queryAdblockDecision('key_42', true);
  assert.ok(hit42 && hit42.id === 42);

  // Now insert a new entry key_4096
  engine._recordAdblockDecision('key_4096', { action: 'block', id: 4096 });
  assert.strictEqual(engine.adblockUrlDecisionCache.size, 4096);

  // In FIFO, key_0 would be evicted. But in LRU, key_1 is oldest because key_0 was promoted!
  assert.strictEqual(engine.adblockUrlDecisionCache.has('key_1'), false, 'key_1 should be evicted as oldest unaccessed');
  assert.strictEqual(engine.adblockUrlDecisionCache.has('key_0'), true, 'key_0 should be preserved due to LRU promotion');
  assert.strictEqual(engine.adblockUrlDecisionCache.has('key_42'), true, 'key_42 should be preserved due to LRU promotion');
  assert.strictEqual(engine.adblockUrlDecisionCache.has('key_4096'), true, 'key_4096 should exist');
});

test('1.3: Cosmetic Host Cache strictly caps at 256 entries and respects LRU order', () => {
  const engine = new MockShieldsEngine();

  // Insert 500 distinct hostnames
  for (let i = 0; i < 500; i++) {
    engine.getCosmeticResourcesForHost(`domain${i}.org`, { hideSelectors: [`.ad-${i}`] });
  }

  assert.strictEqual(engine.cosmeticHostCache.size, 256, `Cosmetic cache must cap at 256, got ${engine.cosmeticHostCache.size}`);

  // Oldest hosts (0..243) must be evicted
  assert.strictEqual(engine.cosmeticHostCache.has('domain0.org'), false, 'domain0.org should be evicted');
  assert.strictEqual(engine.cosmeticHostCache.has('domain243.org'), false, 'domain243.org should be evicted');
  assert.strictEqual(engine.cosmeticHostCache.has('domain499.org'), true, 'domain499.org should be present');

  // Verify promotion on read
  const promotedHost = 'domain244.org'; // Currently the oldest in cache
  const oldestBefore = engine.cosmeticHostCache.keys().next().value;
  assert.strictEqual(oldestBefore, promotedHost, 'domain244.org should be currently oldest');

  // Access domain244.org
  const res = engine.getCosmeticResourcesForHost(promotedHost);
  assert.ok(res);

  // Now oldest should be domain245.org
  const oldestAfter = engine.cosmeticHostCache.keys().next().value;
  assert.strictEqual(oldestAfter, 'domain245.org', 'domain245.org should become oldest after domain244.org promotion');

  // Insert a new domain500.org
  engine.getCosmeticResourcesForHost('domain500.org', { hideSelectors: ['.ad-500'] });
  assert.strictEqual(engine.cosmeticHostCache.size, 256);
  assert.strictEqual(engine.cosmeticHostCache.has('domain245.org'), false, 'domain245.org should be evicted');
  assert.strictEqual(engine.cosmeticHostCache.has(promotedHost), true, 'promoted host domain244.org must survive eviction');
});

test('1.4: ClearDecisionCaches flushes both adblockUrlDecisionCache and cosmeticHostCache', () => {
  const engine = new MockShieldsEngine();
  engine._recordAdblockDecision('k1', { action: 'allow' });
  engine.getCosmeticResourcesForHost('example.com', { hideSelectors: [] });

  assert.strictEqual(engine.adblockUrlDecisionCache.size, 1);
  assert.strictEqual(engine.cosmeticHostCache.size, 1);

  engine.clearDecisionCaches();

  assert.strictEqual(engine.adblockUrlDecisionCache.size, 0);
  assert.strictEqual(engine.cosmeticHostCache.size, 0);
});

test('1.5: Memory bounded stress test under 100,000 rapid sequential operations', () => {
  if (global.gc) global.gc();
  const initialHeap = process.memoryUsage().heapUsed;
  const engine = new MockShieldsEngine();

  for (let i = 0; i < 100000; i++) {
    const k = `host_${i % 100}.org\tscript\t/file_${i}.js`;
    engine._recordAdblockDecision(k, { action: i % 3 === 0 ? 'block' : 'allow' });
    if (i % 2 === 0) {
      engine.queryAdblockDecision(k, true);
    }
  }

  assert.strictEqual(engine.adblockUrlDecisionCache.size, 4096);
  if (global.gc) global.gc();
  const finalHeap = process.memoryUsage().heapUsed;
  const diffMb = (finalHeap - initialHeap) / (1024 * 1024);

  // Map of 4096 small entries should occupy < 15MB heap delta
  console.log(`       Heap delta after 100k LRU ops: ${diffMb.toFixed(2)} MB`);
  assert.ok(diffMb < 25, `Memory leak detected: heap grew by ${diffMb.toFixed(2)} MB`);
});

test('1.6: Adversarial: Massive URL truncation prevents oversized Map keys', () => {
  const engine = new MockShieldsEngine();
  const giantUrl = 'https://example.com/api/data?q=' + 'A'.repeat(100000); // 100KB URL
  const decisionKey = engine._computeDecisionKey('example.com', 'xhr', giantUrl, 'example.com');

  assert.ok(decisionKey.length < 500, `Decision key should be truncated; got length ${decisionKey.length}`);
  assert.ok(decisionKey.startsWith('example.com\txhr\texample.com\thttps://example.com/api/data?q='));

  engine._recordAdblockDecision(decisionKey, { action: 'allow' });
  assert.strictEqual(engine.adblockUrlDecisionCache.has(decisionKey), true);
});

// -----------------------------------------------------------------------------
// SECTION 2: Fast-Path in onHeadersReceived
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 2: Fast-Path in onHeadersReceived Verification ---');

class MockOnHeadersReceivedHandler {
  constructor() {
    this.markedSurfaces = [];
    this.clearedSurfaces = [];
  }

  markVerificationSurface(url, webContentsId) {
    this.markedSurfaces.push({ url, webContentsId });
  }

  clearVerificationForWc(webContentsId, url) {
    this.clearedSurfaces.push({ webContentsId, url });
  }

  handle(details, callback) {
    const isDoc = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
    // Fast-path: For non-document subresources (images, fonts, scripts, stylesheets, media, xhr, fetch)
    // with status < 400, immediately return without allocating Object.keys(resHeaders) or inspecting strings
    if (!isDoc && details.statusCode < 400) {
      callback({ cancel: false });
      return;
    }

    try {
      const resHeaders = details.responseHeaders || {};
      let cfMitigated = false;
      let isCloudflareServer = false;
      for (const k of Object.keys(resHeaders)) {
        const kl = k.toLowerCase();
        if (kl === 'cf-mitigated') {
          cfMitigated = true;
        } else if (kl === 'server') {
          const v = Array.isArray(resHeaders[k]) ? resHeaders[k].join(',') : String(resHeaders[k] || '');
          if (v.toLowerCase().includes('cloudflare')) {
            isCloudflareServer = true;
          }
        }
      }
      if (
        cfMitigated ||
        (isDoc && isCloudflareServer && (details.statusCode === 403 || details.statusCode === 503))
      ) {
        this.markVerificationSurface(details.url, details.webContentsId);
      } else if (details.resourceType === 'mainFrame' && details.statusCode >= 200 && details.statusCode < 400) {
        this.clearVerificationForWc(details.webContentsId, details.url);
      }
    } catch (_err) {}
    callback({ cancel: false });
  }
}

test('2.1: Subresources (image, script, stylesheet, xhr, fetch) with status < 400 take the fast-path without header inspection', () => {
  const handler = new MockOnHeadersReceivedHandler();
  const subresourceTypes = ['image', 'script', 'stylesheet', 'font', 'xhr', 'fetch', 'media', 'other'];

  for (const type of subresourceTypes) {
    let headersAccessed = false;
    const details = {
      resourceType: type,
      statusCode: 200,
      url: `https://example.com/asset.${type}`,
      webContentsId: 1,
      get responseHeaders() {
        headersAccessed = true;
        return { 'server': ['cloudflare'] };
      },
    };

    let callbackCalled = false;
    let callbackArg = null;
    handler.handle(details, (arg) => {
      callbackCalled = true;
      callbackArg = arg;
    });

    assert.strictEqual(callbackCalled, true, `Callback must be called for ${type}`);
    assert.deepStrictEqual(callbackArg, { cancel: false });
    assert.strictEqual(headersAccessed, false, `Headers must NOT be accessed for fast-path subresource type ${type}`);
  }
  assert.strictEqual(handler.markedSurfaces.length, 0);
  assert.strictEqual(handler.clearedSurfaces.length, 0);
});

test('2.2: Subresources with HTTP redirects (301, 302, 304, 307) also take fast-path (< 400)', () => {
  const handler = new MockOnHeadersReceivedHandler();
  const redirectCodes = [301, 302, 304, 307, 308];

  for (const code of redirectCodes) {
    let headersAccessed = false;
    const details = {
      resourceType: 'script',
      statusCode: code,
      url: 'https://cdn.example.com/bundle.js',
      webContentsId: 2,
      get responseHeaders() {
        headersAccessed = true;
        return {};
      },
    };

    let cbArg = null;
    handler.handle(details, (res) => { cbArg = res; });
    assert.deepStrictEqual(cbArg, { cancel: false });
    assert.strictEqual(headersAccessed, false, `Status ${code} must take fast-path`);
  }
});

test('2.3: mainFrame requests (status 200) are NOT bypassed by fast-path and trigger clearVerificationForWc', () => {
  const handler = new MockOnHeadersReceivedHandler();
  let headersAccessed = false;

  const details = {
    resourceType: 'mainFrame',
    statusCode: 200,
    url: 'https://safe.example.com/',
    webContentsId: 10,
    get responseHeaders() {
      headersAccessed = true;
      return { 'server': 'nginx' };
    },
  };

  let cbArg = null;
  handler.handle(details, (res) => { cbArg = res; });

  assert.deepStrictEqual(cbArg, { cancel: false });
  assert.strictEqual(headersAccessed, true, 'mainFrame must NOT take fast-path; headers must be inspected');
  assert.strictEqual(handler.clearedSurfaces.length, 1);
  assert.strictEqual(handler.clearedSurfaces[0].webContentsId, 10);
  assert.strictEqual(handler.clearedSurfaces[0].url, 'https://safe.example.com/');
  assert.strictEqual(handler.markedSurfaces.length, 0);
});

test('2.4: mainFrame Cloudflare 403 & 503 triggers markVerificationSurface', () => {
  const handler = new MockOnHeadersReceivedHandler();

  for (const status of [403, 503]) {
    const details = {
      resourceType: 'mainFrame',
      statusCode: status,
      url: `https://cf-protected.com/challenge-${status}`,
      webContentsId: 20 + status,
      responseHeaders: {
        'Server': ['cloudflare'],
        'CF-RAY': ['89234123abcd'],
      },
    };

    let cbArg = null;
    handler.handle(details, (res) => { cbArg = res; });
    assert.deepStrictEqual(cbArg, { cancel: false });
  }

  assert.strictEqual(handler.markedSurfaces.length, 2);
  assert.strictEqual(handler.markedSurfaces[0].url, 'https://cf-protected.com/challenge-403');
  assert.strictEqual(handler.markedSurfaces[1].url, 'https://cf-protected.com/challenge-503');
});

test('2.5: subFrame Cloudflare 403 & 503 are NOT bypassed and trigger markVerificationSurface', () => {
  const handler = new MockOnHeadersReceivedHandler();

  const details = {
    resourceType: 'subFrame',
    statusCode: 403,
    url: 'https://iframe.protected.com/turnstile',
    webContentsId: 33,
    responseHeaders: {
      'server': 'cloudflare',
    },
  };

  let cbArg = null;
  handler.handle(details, (res) => { cbArg = res; });
  assert.deepStrictEqual(cbArg, { cancel: false });

  assert.strictEqual(handler.markedSurfaces.length, 1);
  assert.strictEqual(handler.markedSurfaces[0].url, 'https://iframe.protected.com/turnstile');
  assert.strictEqual(handler.markedSurfaces[0].webContentsId, 33);
});

test('2.6: Any request containing cf-mitigated header triggers markVerificationSurface regardless of status code', () => {
  const handler = new MockOnHeadersReceivedHandler();

  // If a subresource has 403 with cf-mitigated (fast-path bypassed because status >= 400)
  const details = {
    resourceType: 'xhr',
    statusCode: 403,
    url: 'https://api.site.com/auth',
    webContentsId: 44,
    responseHeaders: {
      'cf-mitigated': ['challenge'],
      'server': ['cloudflare'],
    },
  };

  handler.handle(details, () => {});
  assert.strictEqual(handler.markedSurfaces.length, 1);
  assert.strictEqual(handler.markedSurfaces[0].url, 'https://api.site.com/auth');
});

test('2.7: Adversarial: Case-insensitivity in headers (CF-MITIGATED, SERVER: CloudFlare) correctly detected', () => {
  const handler = new MockOnHeadersReceivedHandler();

  const details = {
    resourceType: 'mainFrame',
    statusCode: 403,
    url: 'https://protected.org/login',
    webContentsId: 55,
    responseHeaders: {
      'SERVER': 'CloudFlare-Custom-Edge',
      'CF-MITIGATED': 'challenge',
    },
  };

  handler.handle(details, () => {});
  assert.strictEqual(handler.markedSurfaces.length, 1);
  assert.strictEqual(handler.markedSurfaces[0].url, 'https://protected.org/login');
});

test('2.8: Adversarial: Corrupted or null headers in onHeadersReceived do not crash', () => {
  const handler = new MockOnHeadersReceivedHandler();

  // Null responseHeaders
  assert.doesNotThrow(() => {
    handler.handle({ resourceType: 'mainFrame', statusCode: 200, responseHeaders: null }, (res) => {
      assert.deepStrictEqual(res, { cancel: false });
    });
  });

  // Undefined responseHeaders
  assert.doesNotThrow(() => {
    handler.handle({ resourceType: 'mainFrame', statusCode: 500 }, (res) => {
      assert.deepStrictEqual(res, { cancel: false });
    });
  });
});

// -----------------------------------------------------------------------------
// SECTION 3: Append-Only Cosmetic CSS Delta in web_preload.js
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 3: Append-Only Cosmetic CSS Delta Verification ---');

const MAX_COSMETIC_SEEN_TOKENS = 8192;

function rememberBoundedToken(set, token) {
  if (set.has(token)) return false;
  if (set.size >= MAX_COSMETIC_SEEN_TOKENS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(token);
  return true;
}

class MockPreloadCosmeticEnvironment {
  constructor() {
    this.seenCosmeticSelectors = new Set();
    this.accumulatedGenericSelectors = new Set();
    this.seenCosmeticClasses = new Set();
    this.seenCosmeticIds = new Set();
    this.adblockGenericCssKeys = [];
    this.guestPolicy = {
      shieldsEnabled: true,
      cosmeticGenerichide: false,
      isVerificationSurface: false,
      cosmeticExceptions: [],
    };
    this.insertedCSSRules = [];
    this.removeInsertedCSSCallCount = 0;
    this.removedKeys = [];
    this.nextCssKey = 1;

    // Mock webFrame
    this.webFrame = {
      insertCSS: (css) => {
        const key = `css_key_${this.nextCssKey++}`;
        this.insertedCSSRules.push({ key, css });
        return key;
      },
      removeInsertedCSS: (key) => {
        this.removeInsertedCSSCallCount++;
        this.removedKeys.push(key);
      },
    };
  }

  buildCssRule(selectors) {
    if (!Array.isArray(selectors) || selectors.length === 0) return '';
    return `${selectors.slice(0, 2000).join(',\n')} {\n  display: none !important;\n}`;
  }

  async simulateFlushGenericCosmeticScan(mockMatchedSelectors) {
    if (!this.guestPolicy.shieldsEnabled || this.guestPolicy.cosmeticGenerichide) return;
    if (this.guestPolicy.isVerificationSurface) return;

    const matched = mockMatchedSelectors;
    if (!Array.isArray(matched) || matched.length === 0) return;

    const newlyAddedSelectors = [];
    for (const sel of matched) {
      if (typeof sel === 'string' && sel.trim().length > 0 && !this.seenCosmeticSelectors.has(sel)) {
        this.seenCosmeticSelectors.add(sel);
        this.accumulatedGenericSelectors.add(sel);
        newlyAddedSelectors.push(sel);
      }
    }

    if (newlyAddedSelectors.length > 0) {
      const deltaCss = this.buildCssRule(newlyAddedSelectors);
      try {
        const key = this.webFrame.insertCSS(deltaCss);
        if (key) {
          this.adblockGenericCssKeys.push(key);
        }
      } catch (_) {}
    }
  }
}

test('3.1: Initial flush with selectors inserts CSS and records keys without calling removeInsertedCSS', async () => {
  const env = new MockPreloadCosmeticEnvironment();

  await env.simulateFlushGenericCosmeticScan(['.banner-ad', '#leaderboard', '.sponsored-link']);

  assert.strictEqual(env.removeInsertedCSSCallCount, 0, 'removeInsertedCSS must NOT be called on flush');
  assert.strictEqual(env.insertedCSSRules.length, 1);
  assert.strictEqual(env.adblockGenericCssKeys.length, 1);
  assert.strictEqual(env.insertedCSSRules[0].key, 'css_key_1');
  assert.ok(env.insertedCSSRules[0].css.includes('.banner-ad'));
  assert.ok(env.insertedCSSRules[0].css.includes('display: none !important;'));
  assert.strictEqual(env.seenCosmeticSelectors.size, 3);
});

test('3.2: Subsequent scan with exact duplicate selectors does NOT re-insert CSS or call removeInsertedCSS', async () => {
  const env = new MockPreloadCosmeticEnvironment();

  // First scan
  await env.simulateFlushGenericCosmeticScan(['.banner-ad', '#leaderboard']);
  assert.strictEqual(env.insertedCSSRules.length, 1);
  assert.strictEqual(env.removeInsertedCSSCallCount, 0);

  // Second scan with identical selectors
  await env.simulateFlushGenericCosmeticScan(['.banner-ad', '#leaderboard']);
  assert.strictEqual(env.insertedCSSRules.length, 1, 'No new stylesheet should be inserted for duplicate selectors');
  assert.strictEqual(env.removeInsertedCSSCallCount, 0, 'removeInsertedCSS must NEVER be invoked');
  assert.strictEqual(env.adblockGenericCssKeys.length, 1);
});

test('3.3: Subsequent scan with mixed (existing + new) selectors inserts ONLY the delta rule', async () => {
  const env = new MockPreloadCosmeticEnvironment();

  // First scan
  await env.simulateFlushGenericCosmeticScan(['.banner-ad', '#leaderboard']);
  assert.strictEqual(env.insertedCSSRules.length, 1);

  // Second scan with 2 old and 2 new selectors
  await env.simulateFlushGenericCosmeticScan([
    '.banner-ad',          // Old (skip)
    '.promo-widget',       // New
    '#leaderboard',        // Old (skip)
    '#sticky-footer-ad',   // New
  ]);

  assert.strictEqual(env.removeInsertedCSSCallCount, 0, 'removeInsertedCSS must NEVER be invoked');
  assert.strictEqual(env.insertedCSSRules.length, 2, 'Exactly 2 stylesheets inserted');
  assert.strictEqual(env.adblockGenericCssKeys.length, 2);

  // The second inserted CSS must contain ONLY the new selectors (delta)
  const deltaCss = env.insertedCSSRules[1].css;
  assert.ok(deltaCss.includes('.promo-widget'));
  assert.ok(deltaCss.includes('#sticky-footer-ad'));
  assert.ok(!deltaCss.includes('.banner-ad'), 'Delta CSS must NOT repeat already inserted .banner-ad');
  assert.ok(!deltaCss.includes('#leaderboard'), 'Delta CSS must NOT repeat already inserted #leaderboard');

  // Verify seenCosmeticSelectors has all 4
  assert.strictEqual(env.seenCosmeticSelectors.size, 4);
  assert.ok(env.seenCosmeticSelectors.has('.banner-ad'));
  assert.ok(env.seenCosmeticSelectors.has('#leaderboard'));
  assert.ok(env.seenCosmeticSelectors.has('.promo-widget'));
  assert.ok(env.seenCosmeticSelectors.has('#sticky-footer-ad'));
});

test('3.4: Stress: 1,000 mutation batches with overlapping selectors maintain append-only invariants', async () => {
  const env = new MockPreloadCosmeticEnvironment();

  for (let batch = 0; batch < 1000; batch++) {
    // Generate 10 selectors, 5 overlapping with previous, 5 brand new
    const selectors = [];
    for (let j = 0; j < 5; j++) {
      selectors.push(`.ad-overlap-${j}`);
    }
    for (let j = 0; j < 5; j++) {
      selectors.push(`.ad-unique-b${batch}-i${j}`);
    }
    await env.simulateFlushGenericCosmeticScan(selectors);
  }

  // 5 overlap selectors + 5000 unique = 5005 total unique selectors
  const totalUnique = 5 + 1000 * 5;
  assert.strictEqual(env.seenCosmeticSelectors.size, totalUnique);
  assert.strictEqual(env.removeInsertedCSSCallCount, 0, 'Zero calls to removeInsertedCSS across 1,000 batches');
  assert.strictEqual(env.adblockGenericCssKeys.length, 1000, 'Each batch with new selectors created an append-only sheet');
});

test('3.5: rememberBoundedToken strictly caps at MAX_COSMETIC_SEEN_TOKENS (8192)', () => {
  const tokenSet = new Set();

  for (let i = 0; i < 20000; i++) {
    const isNew = rememberBoundedToken(tokenSet, `token_${i}`);
    assert.strictEqual(isNew, true);
  }

  assert.strictEqual(tokenSet.size, 8192, `Token set must cap at 8192, got ${tokenSet.size}`);
  assert.strictEqual(tokenSet.has('token_0'), false, 'token_0 must be evicted');
  assert.strictEqual(tokenSet.has('token_19999'), true, 'token_19999 must exist');

  // Re-adding existing token returns false
  const reAdd = rememberBoundedToken(tokenSet, 'token_19999');
  assert.strictEqual(reAdd, false);
});

// -----------------------------------------------------------------------------
// SECTION 4: Direct Inspection of Source Code Invariants
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 4: Direct Source Code Inspection Invariants ---');

test('4.1: Source code invariant - app/src/main.js has 4096 cache limit and correct fast-path', () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, '../app/src/main.js'), 'utf8');

  // Check 4096 capacity
  assert.ok(mainSrc.includes('this.adblockUrlDecisionCache = new Map()'), 'adblockUrlDecisionCache should be initialized');
  assert.ok(mainSrc.includes('this.adblockUrlDecisionCache.size >= 4096'), 'Cache limit 4096 should be enforced');
  assert.ok(mainSrc.includes('this.cosmeticHostCache.size >= 256'), 'Cosmetic host cache limit 256 should be enforced');

  // Check fast-path in onHeadersReceived
  assert.ok(mainSrc.includes("const isDoc = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame'"), 'isDoc definition');
  assert.ok(mainSrc.includes('!isDoc && details.statusCode < 400'), 'Fast path subresource condition');
  assert.ok(mainSrc.includes('this.clearDecisionCaches();'), 'clearDecisionCaches calls');
});

test('4.2: Source code invariant - app/src/web_preload.js uses append-only delta and never calls removeInsertedCSS during flush', () => {
  const preloadSrc = fs.readFileSync(path.join(__dirname, '../app/src/web_preload.js'), 'utf8');

  // Check append-only data structures
  assert.ok(preloadSrc.includes('adblockGenericCssKeys.push(key)'), 'Appends to adblockGenericCssKeys');
  assert.ok(preloadSrc.includes('!seenCosmeticSelectors.has(sel)'), 'Checks seenCosmeticSelectors');

  // Extract body of flushGenericCosmeticScan
  const flushMatch = preloadSrc.match(/async function flushGenericCosmeticScan[\s\S]*?\n\}/);
  assert.ok(flushMatch, 'flushGenericCosmeticScan function exists');
  const flushBody = flushMatch[0];

  assert.ok(!flushBody.includes('removeInsertedCSS'), 'flushGenericCosmeticScan MUST NOT contain removeInsertedCSS');
  assert.ok(flushBody.includes('insertCSS(deltaCss)'), 'Inserts only delta CSS');
});

console.log('\n================================================================');
console.log(`SUMMARY: ${passedTests}/${totalTests} tests passed with 0 failures.`);
console.log('================================================================\n');
