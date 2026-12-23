// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

/**
 * ============================================================================
 * Re-Arc Milestone 2: Verification Suite for Upstream Sync & Resource Updater
 * 
 * Verifies:
 * 1. Bundled offline fallback loading from app/assets/adblock_resources.json
 * 2. Schema validity (>50 genuine scriptlets/defusers, base64 content)
 * 3. HTTP ETag conditional caching (If-None-Match header generation)
 * 4. HTTP 304 Not Modified caching (0 bandwidth re-parse, cache retained)
 * 5. HTTP 200 OK cache update & adblocker_meta.json synchronization
 * 6. Brave filter lists updating (brave-specific.txt, brave-unbreak.txt)
 * 7. Offline fallback resilience during network outage
 * ============================================================================
 */

const assert = require('assert');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const {
  BRAVE_RESOURCES_URL,
  BRAVE_SPECIFIC_FILTER_URL,
  BRAVE_UNBREAK_FILTER_URL,
  DEFAULT_BRAVE_FILTER_LISTS,
  FALLBACK_RESOURCES_PATH,
  getFallbackResourcesPath,
  getUserDataResourcesPath,
  getMetaPath,
  readMeta,
  writeMeta,
  loadOfflineFallbackResources,
  loadActiveResources,
  validateResources,
  updateResources,
  updateBraveFilterLists,
  updateAll,
  getSurrogatesMap,
  ResourcesUpdater,
} = require('../src/resources_updater.js');

let passCount = 0;
let failCount = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passCount++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    failCount++;
  }
}

async function runAsyncTest(name, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    passCount++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    failCount++;
  }
}

async function createTempDir() {
  return await fsp.mkdtemp(path.join(os.tmpdir(), 're_arc_sync_test_'));
}

async function removeDir(dir) {
  try {
    await fsp.rm(dir, { recursive: true, force: true });
  } catch (_e) {}
}

async function main() {
  console.log('=================================================================');
  console.log('  RE-ARC MILESTONE 2: UPSTREAM SYNC & RESOURCE UPDATER VERIFIER  ');
  console.log('=================================================================\n');

  // -------------------------------------------------------------------------
  // SUITE 1: Bundled Offline Fallback Asset Verification
  // -------------------------------------------------------------------------
  console.log('[Suite 1] Auditing bundled offline fallback asset in app/assets/adblock_resources.json...');

  runTest('Offline fallback file exists and is readable', () => {
    assert(fs.existsSync(FALLBACK_RESOURCES_PATH), `File must exist at ${FALLBACK_RESOURCES_PATH}`);
    const stat = fs.statSync(FALLBACK_RESOURCES_PATH);
    assert(stat.size > 10000, `File size (${stat.size} bytes) must be substantial (>10KB)`);
  });

  let fallbackResources;
  runTest('Offline fallback parses as valid JSON array with >50 defusers', () => {
    fallbackResources = loadOfflineFallbackResources();
    assert(Array.isArray(fallbackResources), 'Must be an array');
    assert(
      fallbackResources.length > 50,
      `Must contain >50 defusers/scriptlets, found: ${fallbackResources.length}`
    );
  });

  runTest('Validate resources schema structure across entries', () => {
    const validation = validateResources(fallbackResources);
    assert.strictEqual(validation.valid, true, `Validation failed: ${validation.error}`);
    assert(validation.count > 50);

    for (let i = 0; i < Math.min(fallbackResources.length, 50); i++) {
      const item = fallbackResources[i];
      assert(typeof item.name === 'string' && item.name.length > 0, `Item ${i} must have name`);
      assert(typeof item.content === 'string' && item.content.length > 0, `Item ${i} must have content`);
      assert(item.kind && typeof item.kind.mime === 'string', `Item ${i} must have kind.mime`);
    }
  });

  runTest('Verify presence of genuine Brave anti-adblock defusers', () => {
    const names = new Set(fallbackResources.map((r) => r.name));
    const knownBraveDefusers = [
      'brave-yt-sabr-fix.js',
      'brave-auto-pip.js',
      'brave-youtube-navigation-fix.js',
    ];

    let foundBrave = 0;
    for (const d of knownBraveDefusers) {
      if (names.has(d)) foundBrave++;
    }
    assert(foundBrave > 0, 'Must contain authentic Brave anti-adblock defusers');
  });

  runTest('Verify base64 decode produces non-empty executable code', () => {
    let decodedValid = 0;
    for (const item of fallbackResources.slice(0, 30)) {
      const raw = Buffer.from(item.content, 'base64').toString('utf8');
      assert(raw.length > 0, `Decoded content for ${item.name} should not be empty`);
      decodedValid++;
    }
    assert.strictEqual(decodedValid, 30);
  });

  runTest('Verify instant 0ms cold-boot availability', () => {
    const start = process.hrtime.bigint();
    const resources = loadOfflineFallbackResources();
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    assert(resources.length > 50);
    assert(durationMs < 50, `Cold-boot load must be instantaneous (<50ms), took ${durationMs}ms`);
  });

  // -------------------------------------------------------------------------
  // SUITE 2: Active Resource Loading & Fallback Switching
  // -------------------------------------------------------------------------
  console.log('\n[Suite 2] Testing active resource resolution and user cache priority...');

  const tempDir1 = await createTempDir();
  try {
    runTest('Returns offline fallback when user cache does not exist', () => {
      const active = loadActiveResources(tempDir1);
      assert(Array.isArray(active));
      assert.strictEqual(active.length, fallbackResources.length);
    });

    await runAsyncTest('Prioritizes user cache in userDataDir when present', async () => {
      const customCachePath = getUserDataResourcesPath(tempDir1);
      const customList = [
        ...fallbackResources,
        {
          name: 'custom-test-defuser.js',
          aliases: [],
          kind: { mime: 'application/javascript' },
          content: Buffer.from('console.log("custom test");', 'utf8').toString('base64'),
        },
      ];
      await fsp.writeFile(customCachePath, JSON.stringify(customList), 'utf8');

      const active = loadActiveResources(tempDir1);
      assert.strictEqual(active.length, customList.length);
      assert.strictEqual(active[active.length - 1].name, 'custom-test-defuser.js');
    });

    runTest('Surrogates map decodes all scriptlets to memory map', () => {
      const map = getSurrogatesMap(tempDir1);
      assert(map instanceof Map);
      assert(map.size > 50, `Surrogates map should have >50 keys, got ${map.size}`);
      assert(map.has('custom-test-defuser.js'));
      assert.strictEqual(map.get('custom-test-defuser.js'), 'console.log("custom test");');
    });
  } finally {
    await removeDir(tempDir1);
  }

  // -------------------------------------------------------------------------
  // SUITE 3: HTTP ETag Conditional Fetching & HTTP 200 Update
  // -------------------------------------------------------------------------
  console.log('\n[Suite 3] Testing HTTP 200 update and ETag recording in adblocker_meta.json...');

  const tempDir2 = await createTempDir();
  try {
    let requestedHeaders = null;
    const mock200Fetch = async (url, options) => {
      requestedHeaders = options.headers || {};
      const payload = JSON.stringify(fallbackResources);
      return {
        status: 200,
        ok: true,
        headers: {
          get: (header) => {
            if (header.toLowerCase() === 'etag') return '"test-etag-hash-999"';
            return null;
          },
        },
        text: async () => payload,
      };
    };

    await runAsyncTest('HTTP 200 updates cached file and records ETag in meta', async () => {
      const result = await updateResources({
        userDataDir: tempDir2,
        resourcesUrl: BRAVE_RESOURCES_URL,
        customFetch: mock200Fetch,
        force: true,
      });

      assert.strictEqual(result.status, 200);
      assert.strictEqual(result.modified, true);
      assert.strictEqual(result.notModified, false);
      assert.strictEqual(result.etag, '"test-etag-hash-999"');
      assert.strictEqual(result.count, fallbackResources.length);

      // Verify cached file exists in userDataDir
      const cachePath = getUserDataResourcesPath(tempDir2);
      assert(fs.existsSync(cachePath), 'Cached adblock_resources.json must be written');

      // Verify meta file has recorded ETag
      const meta = readMeta(tempDir2);
      assert.strictEqual(meta.etags[BRAVE_RESOURCES_URL], '"test-etag-hash-999"');
      assert(meta.lastCheckedAt > 0);
    });

    // -------------------------------------------------------------------------
    // SUITE 4: HTTP 304 Not Modified Caching (0 Bandwidth)
    // -------------------------------------------------------------------------
    console.log('\n[Suite 4] Testing HTTP 304 Not Modified caching (0 bandwidth, no re-parse)...');

    let receivedIfNoneMatch = null;
    const mock304Fetch = async (url, options) => {
      receivedIfNoneMatch = options.headers ? options.headers['If-None-Match'] : null;
      return {
        status: 304,
        ok: false,
        headers: {
          get: (h) => (h.toLowerCase() === 'etag' ? '"test-etag-hash-999"' : null),
        },
        text: async () => {
          throw new Error('Should not read body on HTTP 304');
        },
      };
    };

    await runAsyncTest('Sends If-None-Match header matching cached ETag', async () => {
      const result = await updateResources({
        userDataDir: tempDir2,
        resourcesUrl: BRAVE_RESOURCES_URL,
        customFetch: mock304Fetch,
        force: false,
      });

      assert.strictEqual(receivedIfNoneMatch, '"test-etag-hash-999"');
      assert.strictEqual(result.status, 304);
      assert.strictEqual(result.modified, false);
      assert.strictEqual(result.notModified, true);
      assert.strictEqual(result.etag, '"test-etag-hash-999"');
      assert.strictEqual(result.count, fallbackResources.length);
    });
  } finally {
    await removeDir(tempDir2);
  }

  // -------------------------------------------------------------------------
  // SUITE 5: Brave Filter Lists Updater
  // -------------------------------------------------------------------------
  console.log('\n[Suite 5] Testing Brave filter lists updater (brave-specific.txt, brave-unbreak.txt)...');

  const tempDir3 = await createTempDir();
  try {
    const mockFilterFetch = async (url, options) => {
      const ifNoneMatch = options.headers ? options.headers['If-None-Match'] : null;
      if (ifNoneMatch === '"filter-etag-v1"') {
        return { status: 304, ok: false };
      }
      return {
        status: 200,
        ok: true,
        headers: {
          get: (h) => (h.toLowerCase() === 'etag' ? '"filter-etag-v1"' : null),
        },
        text: async () => `! Brave filter list for ${url}\n||ads-example.com^\n`,
      };
    };

    await runAsyncTest('First fetch downloads and caches filter lists (HTTP 200)', async () => {
      const result = await updateBraveFilterLists({
        userDataDir: tempDir3,
        customFetch: mockFilterFetch,
        force: true,
      });

      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.updatedCount, 2);
      assert.strictEqual(result.notModifiedCount, 0);

      const meta = readMeta(tempDir3);
      assert.strictEqual(meta.etags[BRAVE_SPECIFIC_FILTER_URL], '"filter-etag-v1"');
      assert.strictEqual(meta.etags[BRAVE_UNBREAK_FILTER_URL], '"filter-etag-v1"');
    });

    await runAsyncTest('Second fetch uses ETag and gets HTTP 304 Not Modified', async () => {
      const result = await updateBraveFilterLists({
        userDataDir: tempDir3,
        customFetch: mockFilterFetch,
        force: false,
      });

      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.updatedCount, 0);
      assert.strictEqual(result.notModifiedCount, 2);
    });
  } finally {
    await removeDir(tempDir3);
  }

  // -------------------------------------------------------------------------
  // SUITE 6: Offline Resilience & Network Error Handling
  // -------------------------------------------------------------------------
  console.log('\n[Suite 6] Testing offline resilience during network errors...');

  const tempDir4 = await createTempDir();
  try {
    const errorFetch = async () => {
      throw new Error('ENOTFOUND githubusercontent.com');
    };

    await runAsyncTest('Network error does not crash and falls back gracefully', async () => {
      const result = await updateResources({
        userDataDir: tempDir4,
        customFetch: errorFetch,
      });

      assert.strictEqual(result.modified, false);
      assert.strictEqual(result.offlineFallback, true);
      assert(result.error.includes('ENOTFOUND'));
      assert(result.count > 50);
    });
  } finally {
    await removeDir(tempDir4);
  }

  // -------------------------------------------------------------------------
  // SUITE 7: ResourcesUpdater Class & Lifecycle
  // -------------------------------------------------------------------------
  console.log('\n[Suite 7] Testing ResourcesUpdater class lifecycle...');

  const tempDir5 = await createTempDir();
  try {
    const updater = new ResourcesUpdater(tempDir5);
    await runAsyncTest('Initialize creates user cache from fallback', async () => {
      const res = await updater.initialize();
      assert(Array.isArray(res));
      assert(res.length > 50);
      assert(fs.existsSync(getUserDataResourcesPath(tempDir5)));
    });

    runTest('GetResources returns populated list', () => {
      const res = updater.getResources();
      assert(res.length > 50);
    });

    runTest('Destroy cleans up timers cleanly', () => {
      updater.schedulePeriodicUpdates(60000);
      updater.destroy();
      assert.strictEqual(updater._timer, null);
    });
  } finally {
    await removeDir(tempDir5);
  }

  // -------------------------------------------------------------------------
  // SUMMARY
  // -------------------------------------------------------------------------
  console.log('\n=================================================================');
  console.log(`  VERIFICATION RESULTS: ${passCount} PASSED, ${failCount} FAILED`);
  console.log('=================================================================');

  if (failCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal error running verify_upstream_sync.js:', err);
  process.exit(1);
});
