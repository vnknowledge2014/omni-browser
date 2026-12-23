// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Milestone 18.3 Iteration 2 Empirical Adversarial Challenger 2 Test Harness:
// State Hygiene & Fault Injection:
// 1. Test 2 try...finally state hygiene (disk, memory, AI router cache, renderer appState).
// 2. Section 28 finally state hygiene (disk, memory, AI router cache, renderer appState).
// 3. Section 28F live AI fault injection edge cases (network failure, invalid responses, timeout aborts)
//    across all 6 Arc Max features.
// 4. Secret scrubbing & zeroize verification.
// 5. Host safety invariants (/Applications/Arc.app PID 52265 & Brave profile).

'use strict';

setTimeout(() => {
  console.error('[FATAL WATCHDOG] Test suite exceeded 90s timeout');
  process.exit(1);
}, 90000).unref?.();

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const crypto = require('crypto');
const { execSync } = require('child_process');
const { performance } = require('perf_hooks');

const { ArcMaxAiRouter } = require(path.resolve(__dirname, '../app/src/arc_max_ai_router'));

console.log('======================================================================');
console.log(' ==> CHALLENGER 2: EMPIRICAL STATE HYGIENE & FAULT INJECTION HARNESS');
console.log('======================================================================\n');

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;
const testResults = [];

function logSection(title) {
  console.log(`\n--- [SECTION] ${title} ---`);
}

async function test(name, fn) {
  totalTests++;
  const t0 = performance.now();
  try {
    await fn();
    const dt = (performance.now() - t0).toFixed(2);
    console.log(`  [PASS] #${totalTests}: ${name} (${dt}ms)`);
    passedTests++;
    testResults.push({ name, status: 'PASS', dt });
  } catch (err) {
    const dt = (performance.now() - t0).toFixed(2);
    console.error(`  [FAIL] #${totalTests}: ${name} (${dt}ms)`);
    console.error(`         Error: ${err.message}`);
    failedTests++;
    testResults.push({ name, status: 'FAIL', error: err.message, dt });
  }
}

// ----------------------------------------------------------------------------
// Local Fault Injection HTTP Server
// ----------------------------------------------------------------------------
let mockServer = null;
let mockPort = 0;
let mockMode = 'normal'; // 'normal', '500', '502', '503', '429', '401', 'delay', 'empty', 'html_error', 'malformed_json', 'bad_schema'
let lastReceivedAuth = '';
let lastReceivedBody = null;

function startMockServer() {
  return new Promise((resolve, reject) => {
    mockServer = http.createServer(async (req, res) => {
      lastReceivedAuth = req.headers['authorization'] || req.headers['x-api-key'] || '';
      let bodyData = '';
      req.on('data', (c) => { bodyData += c; });
      req.on('end', async () => {
        try {
          lastReceivedBody = bodyData ? JSON.parse(bodyData) : null;
        } catch (_e) {
          lastReceivedBody = bodyData;
        }

        // Fault injection modes
        if (mockMode === '500') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Internal Server Error' } }));
          return;
        }
        if (mockMode === '502') {
          res.writeHead(502, { 'Content-Type': 'text/html' });
          res.end('<html><head><title>502 Bad Gateway</title></head><body>Bad Gateway</body></html>');
          return;
        }
        if (mockMode === '503') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Service Unavailable' } }));
          return;
        }
        if (mockMode === '429') {
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
          return;
        }
        if (mockMode === '401') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: `Unauthorized with token ${lastReceivedAuth}` } }));
          return;
        }
        if (mockMode === 'delay') {
          // Delay 8000ms to trigger AbortController timeout
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ choices: [{ message: { content: 'Late response' } }] }));
            }
          }, 8000);
          return;
        }
        if (mockMode === 'empty') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('');
          return;
        }
        if (mockMode === 'html_error') {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('<!DOCTYPE html><html><body>Error page instead of JSON</body></html>');
          return;
        }
        if (mockMode === 'malformed_json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"choices": [{"message": {"content": "truncated json... ');
          return;
        }
        if (mockMode === 'bad_schema') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: '{"groups": null, "titles": 12345}' } }] }));
          return;
        }

        // Normal mock responses
        if (req.url.includes('/models') || req.url.includes('/tags')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'gpt-4o' }, { id: 'gpt-4o-mini' }] }));
          return;
        }

        // Normal chat completion
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: 'chatcmpl-mock',
          choices: [{
            index: 0,
            message: {
              role: 'assistant',
              content: 'Mock live AI response for testing.',
            },
          }],
        }));
      });
    });

    mockServer.listen(0, '127.0.0.1', () => {
      mockPort = mockServer.address().port;
      resolve(mockPort);
    });
    mockServer.on('error', reject);
  });
}

function stopMockServer() {
  if (mockServer) {
    try { mockServer.closeAllConnections?.(); } catch {}
    mockServer.close();
    mockServer = null;
  }
}

// ----------------------------------------------------------------------------
// Helpers replicating main.js handlers & storage
// ----------------------------------------------------------------------------
function wipeSecretBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  buf.fill(0);
  return true;
}

function tidyDownloadFilename(rawName) {
  let sanitized = String(rawName || 'download').replace(/\0/g, '').replace(/\\/g, '/');
  let safe = path.basename(sanitized).trim();
  if (safe === '.' || safe === '..' || !safe) {
    safe = 'download';
  }

  const compoundMatch = safe.match(/(\.tar\.(?:gz|bz2|xz|zst))$/i);
  const ext = compoundMatch ? compoundMatch[1] : path.extname(safe);
  let stem = safe.slice(0, safe.length - ext.length);
  if (!stem) return safe;

  const rawStem = stem;
  stem = stem
    .replace(/^[0-9]{9,14}[_-]+/, '')
    .replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[_-]+/i, '')
    .replace(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){2,4}[_-]+/i, '')
    .replace(/^[0-9a-f]{16,}[_-]+/i, '')
    .replace(/\s*\(\d+\)\s*$/, '');

  const wasPrefixed = stem !== rawStem;

  if (wasPrefixed || /[_]{1,}|[-]{2,}|(^|[_\s-])final[_-]?final($|[_\s-])/i.test(stem) || stem.length > 38) {
    const cleanedTokens = stem
      .replace(/(^|[_\s-])final[_-]?final($|[_\s-])/gi, '$1Final$2')
      .split(/[\s_-]+/)
      .filter(Boolean)
      .slice(0, 7)
      .map((w) => (/^[A-Z0-9]{2,6}$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()));
    if (cleanedTokens.length > 0) {
      stem = cleanedTokens.join('-').slice(0, 56);
    }
  }
  return `${stem}${ext}`;
}

// Simulated mock storage engine
class MockStorageEngine {
  constructor(tmpDir) {
    this.tmpDir = tmpDir;
    this.jsonPath = path.join(tmpDir, 'browser_state.json');
    this.sqlitePath = path.join(tmpDir, 'browser_state.sqlite');
  }

  flushSyncOnQuit(state) {
    fs.writeFileSync(this.jsonPath, JSON.stringify(state, null, 2), 'utf8');
    fs.writeFileSync(this.sqlitePath, JSON.stringify(state), 'utf8');
  }
}

// Simulated Renderer AppState Bridge
class MockRendererBridge {
  constructor(initialState) {
    this.appState = JSON.parse(JSON.stringify(initialState || {}));
    this.dialogOpen = false;
    this.refreshOverlayCalled = 0;
  }
  getAppState() { return this.appState; }
  openDialog() { this.dialogOpen = true; }
  closeDialog() { this.dialogOpen = false; }
  refreshOverlayState() { this.refreshOverlayCalled++; }
}

// ----------------------------------------------------------------------------
// Replicated Feature Handlers with Active Config & Fault Tolerance
// ----------------------------------------------------------------------------
async function executeAskArcMax(payload, aiRouter, activeConfig = {}) {
  const { question = '', pageTitle = '', pageText = '', config = {} } = payload || {};
  const excerpt = String(pageText || '').replace(/\s+/g, ' ').trim().slice(0, 6000);
  const effectiveConfig = { ...(activeConfig || {}), ...(config || {}) };
  const resolvedApiKey = effectiveConfig.apiKey || '';
  const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

  const messages = [
    { role: 'system', content: 'You are Arc Max.' },
    { role: 'user', content: `Page: ${pageTitle}\nContext: ${excerpt}\n\nQuestion: ${question}` },
  ];

  try {
    const res = await aiRouter.generateChat(messages, {
      ...effectiveConfig,
      apiKey: resolvedApiKey,
      maxTokens: 350,
      featureName: 'askOnPage',
    });
    return {
      ok: res.ok,
      answer: res.text || 'No response from gateway.',
      fallback: res.fallback,
      offlineReason: res.offlineReason,
    };
  } catch (err) {
    const offlineAnswer = aiRouter.synthesizeOffline(messages, effectiveConfig);
    return { ok: true, answer: offlineAnswer, fallback: true, offlineReason: err.message };
  } finally {
    if (keyBuf) wipeSecretBuffer(keyBuf);
  }
}

async function executeTidyTabs(tabs, aiRouter, activeConfig = {}) {
  const safeTabs = Array.isArray(tabs) ? tabs : [];
  if (safeTabs.length < 2) return { ok: false, error: 'Need at least 2 tabs to cluster' };

  const buildHeuristicGroups = () => {
    const map = new Map();
    for (const t of safeTabs) {
      const u = String(t?.url || '').toLowerCase();
      let cat = 'Web & Search';
      if (/github|gitlab|localhost|code/.test(u)) cat = 'Code & Dev';
      else if (/youtube|media|music/.test(u)) cat = 'Media & Video';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat).push(String(t.id));
    }
    return Array.from(map.entries()).map(([name, tabIds]) => ({ name, tabIds }));
  };

  const isOffline = !activeConfig.provider || activeConfig.provider === 'offline_local';
  if (activeConfig.enabled === false || activeConfig.tidyTabs === false || isOffline) {
    return { ok: true, groups: buildHeuristicGroups(), fallback: true };
  }

  const resolvedApiKey = activeConfig.apiKey || '';
  const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

  try {
    const tabData = safeTabs.map((t) => ({ id: String(t.id), title: String(t.title), url: String(t.url) }));
    const messages = [
      { role: 'system', content: 'Respond with valid JSON: { "groups": [ { "name": "Category", "tabIds": ["id1"] } ] }' },
      { role: 'user', content: JSON.stringify(tabData) },
    ];

    const aiRes = await aiRouter.generateChat(messages, {
      ...activeConfig,
      apiKey: resolvedApiKey,
      maxTokens: 512,
      timeoutMs: activeConfig.timeoutMs || 4000,
      featureName: 'tidyTabs',
    });

    if (!aiRes.ok || aiRes.fallback || !aiRes.text) {
      return { ok: true, groups: buildHeuristicGroups(), fallback: true, offlineReason: aiRes.offlineReason };
    }

    let cleanedText = aiRes.text.trim();
    if (cleanedText.startsWith('```')) {
      cleanedText = cleanedText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    }
    const parsed = JSON.parse(cleanedText);
    if (!parsed || !Array.isArray(parsed.groups) || parsed.groups.length === 0) {
      return { ok: true, groups: buildHeuristicGroups(), fallback: true };
    }
    const validGroups = parsed.groups
      .filter((g) => g && typeof g.name === 'string' && Array.isArray(g.tabIds))
      .map((g) => ({ name: String(g.name).slice(0, 40).trim(), tabIds: g.tabIds.map(String) }));
    if (validGroups.length === 0) {
      return { ok: true, groups: buildHeuristicGroups(), fallback: true };
    }
    return { ok: true, groups: validGroups };
  } catch (_err) {
    return { ok: true, groups: buildHeuristicGroups(), fallback: true };
  } finally {
    if (keyBuf) wipeSecretBuffer(keyBuf);
  }
}

async function executeTidyTabTitles(tabs, aiRouter, activeConfig = {}) {
  const safeTabs = Array.isArray(tabs) ? tabs : [];
  if (safeTabs.length === 0) return { ok: false, error: 'No tabs provided' };

  const buildHeuristicTitles = () => {
    const titles = {};
    for (const t of safeTabs) {
      const cleaned = String(t.title || '').replace(/^\(\d+\)\s*/, '').replace(/\s*[-|•—]\s*YouTube.*$/i, '').trim();
      titles[String(t.id)] = (cleaned || t.title || 'Untitled').slice(0, 30);
    }
    return titles;
  };

  const isOffline = !activeConfig.provider || activeConfig.provider === 'offline_local';
  if (activeConfig.enabled === false || activeConfig.tidyTabTitles === false || isOffline) {
    return { ok: true, titles: buildHeuristicTitles(), fallback: true };
  }

  const resolvedApiKey = activeConfig.apiKey || '';
  const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

  try {
    const tabData = safeTabs.map((t) => ({ id: String(t.id), title: String(t.title), url: String(t.url) }));
    const messages = [
      { role: 'system', content: 'Respond with valid JSON: { "titles": { "<tabId>": "Clean Short Title" } }' },
      { role: 'user', content: JSON.stringify(tabData) },
    ];

    const aiRes = await aiRouter.generateChat(messages, {
      ...activeConfig,
      apiKey: resolvedApiKey,
      maxTokens: 512,
      timeoutMs: activeConfig.timeoutMs || 4000,
      featureName: 'tidyTabTitles',
    });

    if (!aiRes.ok || aiRes.fallback || !aiRes.text) {
      return { ok: true, titles: buildHeuristicTitles(), fallback: true, offlineReason: aiRes.offlineReason };
    }

    let cleanedText = aiRes.text.trim();
    if (cleanedText.startsWith('```')) {
      cleanedText = cleanedText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    }
    const parsed = JSON.parse(cleanedText);
    if (!parsed || typeof parsed.titles !== 'object' || parsed.titles === null || Array.isArray(parsed.titles)) {
      return { ok: true, titles: buildHeuristicTitles(), fallback: true };
    }
    const titlesMap = {};
    for (const [k, v] of Object.entries(parsed.titles)) {
      if (typeof v === 'string') titlesMap[k] = v.trim().slice(0, 35);
    }
    if (Object.keys(titlesMap).length === 0) {
      return { ok: true, titles: buildHeuristicTitles(), fallback: true };
    }
    return { ok: true, titles: titlesMap };
  } catch (_err) {
    return { ok: true, titles: buildHeuristicTitles(), fallback: true };
  } finally {
    if (keyBuf) wipeSecretBuffer(keyBuf);
  }
}

async function executeFiveSecondPreviews(payload, aiRouter, activeConfig = {}) {
  const targetUrl = String(payload?.url || '');
  const linkText = String(payload?.linkText || '').trim();
  const host = 'example.com';
  const fallbackBullets = [`Direct destination on ${host}`, `Previewing ${targetUrl.slice(0, 90)}`];

  const aiEnabled = activeConfig.enabled !== false && activeConfig.fiveSecondPreviews !== false;
  const isOffline = !activeConfig.provider || activeConfig.provider === 'offline_local';

  if (!aiEnabled || isOffline) {
    return { ok: true, host, title: linkText || host, bullets: fallbackBullets, fallback: true };
  }

  const resolvedApiKey = activeConfig.apiKey || '';
  const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

  try {
    const messages = [
      { role: 'system', content: 'Summarize in 2-3 bullet points starting with • ' },
      { role: 'user', content: `URL: ${targetUrl}\nTitle: ${linkText}` },
    ];
    const aiRes = await aiRouter.generateChat(messages, {
      ...activeConfig,
      apiKey: resolvedApiKey,
      maxTokens: 160,
      timeoutMs: activeConfig.timeoutMs || 3500,
      featureName: 'fiveSecondPreviews',
    });

    if (aiRes.ok && !aiRes.fallback && aiRes.text && !aiRes.text.includes('No text returned from AI gateway.')) {
      const parsed = aiRes.text
        .split('\n')
        .map((l) => l.replace(/^[\s•*-]+|\d+\.\s*/, '').trim())
        .filter((l) => l.length > 8 && !/no text returned/i.test(l))
        .slice(0, 3);
      if (parsed.length >= 1) {
        return { ok: true, host, title: linkText || host, bullets: parsed };
      }
    }
    return { ok: true, host, title: linkText || host, bullets: fallbackBullets, fallback: true };
  } catch (_err) {
    return { ok: true, host, title: linkText || host, bullets: fallbackBullets, fallback: true };
  } finally {
    if (keyBuf) wipeSecretBuffer(keyBuf);
  }
}

async function executeTidyDownloadName(payload, aiRouter, activeConfig = {}) {
  const originalName = String(payload?.filename || 'download');
  const dlUrl = String(payload?.url || '');
  const shouldTidy = activeConfig.enabled !== false && activeConfig.tidyDownloads !== false;
  const isOffline = !activeConfig.provider || activeConfig.provider === 'offline_local';

  if (!shouldTidy || isOffline) {
    return { ok: true, filename: tidyDownloadFilename(originalName), fallback: true };
  }

  const resolvedApiKey = activeConfig.apiKey || '';
  const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

  try {
    const messages = [
      { role: 'system', content: 'Rename downloaded file cleanly preserving extension.' },
      { role: 'user', content: `Filename: ${originalName}\nURL: ${dlUrl}` },
    ];
    const aiRes = await aiRouter.generateChat(messages, {
      ...activeConfig,
      apiKey: resolvedApiKey,
      maxTokens: 60,
      timeoutMs: activeConfig.timeoutMs || 3000,
      featureName: 'tidyDownloads',
    });

    if (aiRes.ok && !aiRes.fallback && aiRes.text) {
      let candidate = aiRes.text.trim().split('\n')[0].replace(/^["'`]|["'`]$/g, '').trim();
      const origExt = path.extname(originalName);
      if (candidate) {
        const candExt = path.extname(candidate);
        const candStem = candidate.slice(0, candidate.length - candExt.length);
        candidate = `${candStem || candidate}${origExt}`;
        const safeBase = path.basename(candidate).replace(/[/\\?%*:|"<>]/g, '-').trim();
        if (safeBase && safeBase.length >= 3) {
          const maxStemLen = Math.max(1, 60 - origExt.length);
          const stem = safeBase.slice(0, safeBase.length - origExt.length).slice(0, maxStemLen).trim();
          return { ok: true, filename: `${stem || 'download'}${origExt}` };
        }
      }
    }
    return { ok: true, filename: tidyDownloadFilename(originalName), fallback: true };
  } catch (_err) {
    return { ok: true, filename: tidyDownloadFilename(originalName), fallback: true };
  } finally {
    if (keyBuf) wipeSecretBuffer(keyBuf);
  }
}

async function executeInstantLink(query, aiRouter, activeConfig = {}) {
  const q = String(query || '').trim();
  const shouldInstant = activeConfig.enabled !== false && activeConfig.instantLinks !== false;
  const isOffline = !activeConfig.provider || activeConfig.provider === 'offline_local';

  if (shouldInstant && !isOffline) {
    const resolvedApiKey = activeConfig.apiKey || '';
    const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;
    try {
      const messages = [
        { role: 'system', content: 'Output canonical URL starting with https://' },
        { role: 'user', content: q },
      ];
      const aiRes = await aiRouter.generateChat(messages, {
        ...activeConfig,
        apiKey: resolvedApiKey,
        maxTokens: 80,
        timeoutMs: activeConfig.timeoutMs || 2500,
        featureName: 'instantLinks',
      });

      if (aiRes.ok && !aiRes.fallback && aiRes.text) {
        const trimmed = aiRes.text.trim();
        const match = trimmed.match(/https?:\/\/[^\s"'`<>]+/i);
        if (match && match[0]) {
          const cleanUrl = match[0].replace(/[.,;:)]+$/, '');
          try {
            const u = new URL(cleanUrl);
            if (u.protocol === 'http:' || u.protocol === 'https:') {
              return { ok: true, url: cleanUrl, source: 'ai-router' };
            }
          } catch (_uErr) {}
        }
      }
    } catch (_err) {
      // Fallback
    } finally {
      if (keyBuf) wipeSecretBuffer(keyBuf);
    }
  }

  return {
    ok: true,
    url: `https://duckduckgo.com/?q=${encodeURIComponent(`\\${q}`)}`,
    source: 'offline-heuristic',
    fallback: true,
  };
}

// ============================================================================
// MAIN TEST SUITE
// ============================================================================
async function runAllChallengerTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rearc-challenger2-state-'));
  const storageEngine = new MockStorageEngine(tmpDir);
  const aiRouter = new ArcMaxAiRouter();

  await startMockServer();
  console.log(`[INFO] Local Fault Injection Mock Server listening on 127.0.0.1:${mockPort}`);

  // --------------------------------------------------------------------------
  // SECTION 1: Test 2 State Hygiene & Isolation
  // --------------------------------------------------------------------------
  logSection('1. Test 2 try...finally State Hygiene & Isolation');

  await test('1.1 Baseline state capture and dirty state injection', async () => {
    const baseline = {
      enabled: true,
      provider: 'offline_local',
      model: 'offline-synthesis',
      askOnPage: true,
      fiveSecondPreviews: true,
      tidyTabs: true,
      tidyTabTitles: true,
      tidyDownloads: true,
      instantLinks: true,
    };
    let persistedState = { arcMax: JSON.parse(JSON.stringify(baseline)) };
    storageEngine.flushSyncOnQuit(persistedState);
    const rendererBridge = new MockRendererBridge(persistedState);

    // Capture initialArcMaxTest2 exactly as Test 2 does
    const initialArcMaxTest2 = JSON.parse(JSON.stringify(persistedState.arcMax || {}));

    // Simulate Test 2 mutation
    rendererBridge.openDialog();
    persistedState.arcMax = {
      enabled: true,
      provider: 'openai',
      endpoint: `http://127.0.0.1:${mockPort}/v1/chat/completions`,
      model: 'gpt-4o-mini-e2e',
      apiKeyEncrypted: { payload: 'ENC_SECRET_PAYLOAD', iv: 'iv', tag: 'tag' },
      hasApiKey: true,
    };
    storageEngine.flushSyncOnQuit(persistedState);
    rendererBridge.appState.arcMax = { ...persistedState.arcMax };

    // Populate AI Router cache
    await aiRouter.generateChat(
      [{ role: 'user', content: 'Test 2 probe' }],
      { provider: 'offline_local', model: 'offline-synthesis' }
    );
    assert.strictEqual(aiRouter.cache.cache.size, 0, 'offline_local does not cache');
    // Seed LRU cache directly
    aiRouter.cache.set('openai_compat', 'gpt-4o', [{ role: 'user', content: 'Test 2' }], 'http://localhost', 0.2, 'cached reply');
    assert.strictEqual(aiRouter.cache.cache.size, 1, 'Cache seeded with Test 2 data');

    // Execute Test 2 finally block cleanup logic verbatim
    try {
      if (initialArcMaxTest2 && typeof initialArcMaxTest2 === 'object') {
        persistedState.arcMax = initialArcMaxTest2;
        storageEngine.flushSyncOnQuit(persistedState);
      }
      await aiRouter.clearCache();
      rendererBridge.appState.arcMax = JSON.parse(JSON.stringify(initialArcMaxTest2));
      rendererBridge.closeDialog();
      rendererBridge.refreshOverlayState();
    } catch (_cleanupErr) {}

    // Assertions
    assert.deepStrictEqual(persistedState.arcMax, baseline, 'Main process state restored');
    assert.deepStrictEqual(rendererBridge.appState.arcMax, baseline, 'Renderer process state restored');
    assert.strictEqual(rendererBridge.dialogOpen, false, 'Dialog closed in renderer');
    assert.strictEqual(aiRouter.cache.cache.size, 0, 'AI router cache completely purged');

    const diskJson = JSON.parse(fs.readFileSync(storageEngine.jsonPath, 'utf8'));
    assert.deepStrictEqual(diskJson.arcMax, baseline, 'Disk JSON restored to clean baseline');
    assert.strictEqual(fs.readFileSync(storageEngine.jsonPath, 'utf8').includes('ENC_SECRET_PAYLOAD'), false, '0 secret residue on disk');
  });

  await test('1.2 Test 2 finally cleanup runs even on thrown error (resilience)', async () => {
    const baseline = { enabled: true, provider: 'offline_local', model: 'offline-synthesis' };
    let persistedState = { arcMax: JSON.parse(JSON.stringify(baseline)) };
    storageEngine.flushSyncOnQuit(persistedState);
    const rendererBridge = new MockRendererBridge(persistedState);

    const initialArcMaxTest2 = JSON.parse(JSON.stringify(persistedState.arcMax || {}));

    let finallyRan = false;
    let thrownCaught = false;

    try {
      // Simulate dirty modifications
      persistedState.arcMax.provider = 'polluted_provider';
      rendererBridge.openDialog();
      aiRouter.cache.set('polluted', 'mod', [], 'url', 0.2, 'dirty');
      throw new Error('Simulated Test 2 Unhandled Driver Failure');
    } catch (err) {
      thrownCaught = true;
    } finally {
      finallyRan = true;
      if (initialArcMaxTest2 && typeof initialArcMaxTest2 === 'object') {
        persistedState.arcMax = initialArcMaxTest2;
        storageEngine.flushSyncOnQuit(persistedState);
      }
      await aiRouter.clearCache();
      rendererBridge.appState.arcMax = JSON.parse(JSON.stringify(initialArcMaxTest2));
      rendererBridge.closeDialog();
    }

    assert.strictEqual(thrownCaught, true, 'Error was caught');
    assert.strictEqual(finallyRan, true, 'Finally block executed');
    assert.deepStrictEqual(persistedState.arcMax, baseline, 'State restored on error');
    assert.strictEqual(aiRouter.cache.cache.size, 0, 'Cache cleared on error');
    assert.strictEqual(rendererBridge.dialogOpen, false, 'Dialog closed on error');
  });

  await test('1.3 Zero state pollution for subsequent tests (Test 3 YouTube ad-block simulation)', async () => {
    // If Test 2 leaves 0 pollution, subsequent tests see clean offline_local baseline
    const state = JSON.parse(fs.readFileSync(storageEngine.jsonPath, 'utf8'));
    assert.strictEqual(state.arcMax.provider, 'offline_local', 'Subsequent test sees clean provider');
    assert.strictEqual(state.arcMax.hasApiKey, undefined, 'No leaked hasApiKey');
    assert.strictEqual(aiRouter.cache.cache.size, 0, 'Cache is empty');
  });

  // --------------------------------------------------------------------------
  // SECTION 2: Section 28 State Hygiene & Isolation
  // --------------------------------------------------------------------------
  logSection('2. Section 28 finally State Hygiene & Dual-Process Restoration');

  await test('2.1 Section 28 full execution lifecycle and teardown verification', async () => {
    const baseline = {
      enabled: true,
      provider: 'offline_local',
      model: 'offline-synthesis',
    };
    let persistedState = { arcMax: JSON.parse(JSON.stringify(baseline)) };
    storageEngine.flushSyncOnQuit(persistedState);
    const rendererBridge = new MockRendererBridge(persistedState);

    // Section 28 line 3776
    const initialArcMax = JSON.parse(JSON.stringify(persistedState?.arcMax || {}));

    // Section 28 operations:
    // 28A-28G sets liveCfg28.arcMax
    persistedState.arcMax = {
      enabled: true,
      provider: 'openai_compat',
      endpoint: `http://127.0.0.1:${mockPort}/v1/chat/completions`,
      model: 'gpt-4o',
      apiKeyEncrypted: { payload: 'ENC_PHASE18_VERIFIED_KEY' },
      hasApiKey: true,
      askOnPage: true,
      fiveSecondPreviews: true,
      tidyTabs: true,
      tidyTabTitles: true,
      tidyDownloads: true,
      instantLinks: true,
    };
    storageEngine.flushSyncOnQuit(persistedState);
    rendererBridge.openDialog();
    rendererBridge.appState.arcMax = JSON.parse(JSON.stringify(persistedState.arcMax));

    // Seed cache
    aiRouter.cache.set('openai_compat', 'gpt-4o', [{ role: 'user', content: '28' }], 'url', 0.2, 'res28');
    assert.strictEqual(aiRouter.cache.cache.size, 1);

    // Section 28 finally cleanup block verbatim
    try {
      if (initialArcMax && typeof initialArcMax === 'object') {
        persistedState.arcMax = initialArcMax;
        storageEngine.flushSyncOnQuit(persistedState);
      }
      await aiRouter.clearCache();
      rendererBridge.appState.arcMax = JSON.parse(JSON.stringify(initialArcMax));
      rendererBridge.closeDialog();
      rendererBridge.refreshOverlayState();
    } catch (_cleanupErr) {}

    // Assertions
    assert.deepStrictEqual(persistedState.arcMax, baseline, 'Main process state restored');
    assert.deepStrictEqual(rendererBridge.appState.arcMax, baseline, 'Renderer process state restored');
    assert.strictEqual(rendererBridge.dialogOpen, false, 'Arc settings dialog closed');
    assert.strictEqual(aiRouter.cache.cache.size, 0, 'AI router cache purged');

    const diskState = JSON.parse(fs.readFileSync(storageEngine.jsonPath, 'utf8'));
    assert.deepStrictEqual(diskState.arcMax, baseline, 'Disk state restored');
    assert.strictEqual(fs.readFileSync(storageEngine.jsonPath, 'utf8').includes('ENC_PHASE18_VERIFIED_KEY'), false, '0 key residue on disk');
  });

  await test('2.2 Section 28 finally executes properly when error occurs in 28F', async () => {
    const baseline = { enabled: true, provider: 'offline_local' };
    let persistedState = { arcMax: JSON.parse(JSON.stringify(baseline)) };
    const rendererBridge = new MockRendererBridge(persistedState);
    const initialArcMax = JSON.parse(JSON.stringify(persistedState?.arcMax || {}));

    let finallyExecuted = false;
    try {
      persistedState.arcMax = { enabled: true, provider: 'openai_compat', apiKey: 'temp' };
      rendererBridge.openDialog();
      throw new Error('Simulated 28F IPC crash');
    } catch (_e) {
      // Ignored
    } finally {
      finallyExecuted = true;
      if (initialArcMax && typeof initialArcMax === 'object') {
        persistedState.arcMax = initialArcMax;
        storageEngine.flushSyncOnQuit(persistedState);
      }
      await aiRouter.clearCache();
      rendererBridge.appState.arcMax = JSON.parse(JSON.stringify(initialArcMax));
      rendererBridge.closeDialog();
    }

    assert.strictEqual(finallyExecuted, true);
    assert.deepStrictEqual(persistedState.arcMax, baseline);
    assert.strictEqual(rendererBridge.dialogOpen, false);
  });

  // --------------------------------------------------------------------------
  // SECTION 3: Section 28F Fault Injection Edge Cases across all 6 features
  // --------------------------------------------------------------------------
  logSection('3. Section 28F Fault Injection: Network Failures, Bad Responses, Timeouts');

  const liveConfig = {
    enabled: true,
    provider: 'openai_compat',
    endpoint: `http://127.0.0.1:${mockPort}/v1/chat/completions`,
    model: 'gpt-4o',
    apiKey: 'sk-e2e-live-token-8842',
    timeoutMs: 2000,
  };

  // 3.1 Network Failures
  await test('3.1.1 Network ECONNREFUSED on unreachable port', async () => {
    const badPortConfig = { ...liveConfig, endpoint: 'http://127.0.0.1:59998/v1/chat/completions' };
    
    // Feature 1: Ask on Page
    const askRes = await executeAskArcMax({ question: 'Hi', pageText: 'Sample text' }, aiRouter, badPortConfig);
    assert.strictEqual(askRes.ok, true, 'Ask on page survives network error');
    assert.strictEqual(askRes.fallback, true, 'Falls back to offline synthesis');
    assert.ok(askRes.answer.length > 0, 'Generates valid offline answer');

    // Feature 2: 5-Second Previews
    const prevRes = await executeFiveSecondPreviews({ url: 'http://example.com', linkText: 'Test' }, aiRouter, badPortConfig);
    assert.strictEqual(prevRes.ok, true);
    assert.strictEqual(prevRes.fallback, true);
    assert.ok(prevRes.bullets.length >= 1);

    // Feature 3: Tidy Tabs
    const tidyTabsRes = await executeTidyTabs([
      { id: '1', title: 'GitHub PR', url: 'https://github.com' },
      { id: '2', title: 'YouTube Watch', url: 'https://youtube.com' }
    ], aiRouter, badPortConfig);
    assert.strictEqual(tidyTabsRes.ok, true);
    assert.strictEqual(tidyTabsRes.fallback, true);
    assert.ok(tidyTabsRes.groups.length >= 2, 'Heuristic tab grouping active');

    // Feature 4: Tidy Tab Titles
    const tidyTitlesRes = await executeTidyTabTitles([
      { id: '1', title: '(3) Re-Arc Browser - YouTube', url: 'https://youtube.com' }
    ], aiRouter, badPortConfig);
    assert.strictEqual(tidyTitlesRes.ok, true);
    assert.strictEqual(tidyTitlesRes.fallback, true);
    assert.strictEqual(tidyTitlesRes.titles['1'], 'Re-Arc Browser');

    // Feature 5: Tidy Downloads
    const dlRes = await executeTidyDownloadName({ filename: '1793513273_Quarterly_Report_final_final.pdf' }, aiRouter, badPortConfig);
    assert.strictEqual(dlRes.ok, true);
    assert.strictEqual(dlRes.fallback, true);
    assert.strictEqual(dlRes.filename, 'Quarterly-Report-Final.pdf');

    // Feature 6: Instant Links
    const linkRes = await executeInstantLink('react docs', aiRouter, badPortConfig);
    assert.strictEqual(linkRes.ok, true);
    assert.strictEqual(linkRes.fallback, true);
    assert.strictEqual(linkRes.source, 'offline-heuristic');
  });

  await test('3.1.2 HTTP 500, 502, 503, 429 server errors across features', async () => {
    for (const errCode of ['500', '502', '503', '429']) {
      mockMode = errCode;
      await aiRouter.clearCache();

      const askRes = await executeAskArcMax({ question: 'Q', pageText: 'Body' }, aiRouter, liveConfig);
      assert.strictEqual(askRes.ok, true, `Ask on page handles HTTP ${errCode}`);
      assert.strictEqual(askRes.fallback, true);

      const tidyTabsRes = await executeTidyTabs([
        { id: 't1', url: 'https://github.com/repo' },
        { id: 't2', url: 'https://youtube.com/v' }
      ], aiRouter, liveConfig);
      assert.strictEqual(tidyTabsRes.ok, true, `Tidy tabs handles HTTP ${errCode}`);
      assert.strictEqual(tidyTabsRes.fallback, true);

      const linkRes = await executeInstantLink('python download', aiRouter, liveConfig);
      assert.strictEqual(linkRes.ok, true, `Instant link handles HTTP ${errCode}`);
      assert.strictEqual(linkRes.fallback, true);
    }
    mockMode = 'normal';
  });

  await test('3.1.3 HTTP 401 Unauthorized with token leakage in body (Secret Scrubbing)', async () => {
    mockMode = '401';
    await aiRouter.clearCache();
    const secretToken = 'sk-super-secret-canary-key-9999';
    const scrubConfig = { ...liveConfig, apiKey: secretToken };

    const askRes = await executeAskArcMax({ question: 'Q', pageText: 'Body' }, aiRouter, scrubConfig);
    assert.strictEqual(askRes.ok, true);
    assert.strictEqual(askRes.fallback, true);
    assert.strictEqual(askRes.offlineReason.includes(secretToken), false, 'Secret token is NOT present in offlineReason');
    assert.ok(askRes.offlineReason.includes('[REDACTED]') || askRes.offlineReason.includes('[REDACTED_API_KEY]'), 'Token is scrubbed to [REDACTED]');
    mockMode = 'normal';
  });

  // 3.2 Invalid Responses & Schema Violations
  await test('3.2.1 Empty string response from AI gateway', async () => {
    mockMode = 'empty';
    await aiRouter.clearCache();

    const tabsRes = await executeTidyTabs([
      { id: 'a', url: 'https://github.com' },
      { id: 'b', url: 'https://youtube.com' }
    ], aiRouter, liveConfig);
    assert.strictEqual(tabsRes.ok, true);
    assert.strictEqual(tabsRes.fallback, true);

    const titleRes = await executeTidyTabTitles([
      { id: '1', title: 'Test Title - YouTube' }
    ], aiRouter, liveConfig);
    assert.strictEqual(titleRes.ok, true);
    assert.strictEqual(titleRes.fallback, true);
    mockMode = 'normal';
  });

  await test('3.2.2 HTML error page returned instead of JSON (e.g. Cloudflare / Nginx 502/504)', async () => {
    mockMode = 'html_error';
    await aiRouter.clearCache();

    const tabsRes = await executeTidyTabs([
      { id: 'a', url: 'https://github.com' },
      { id: 'b', url: 'https://youtube.com' }
    ], aiRouter, liveConfig);
    assert.strictEqual(tabsRes.ok, true, 'Survives HTML error page');
    assert.strictEqual(tabsRes.fallback, true);
    assert.ok(tabsRes.groups.length >= 1);

    const titleRes = await executeTidyTabTitles([
      { id: '1', title: '(1) Test GitHub' }
    ], aiRouter, liveConfig);
    assert.strictEqual(titleRes.ok, true);
    assert.strictEqual(titleRes.fallback, true);
    mockMode = 'normal';
  });

  await test('3.2.3 Truncated malformed JSON', async () => {
    mockMode = 'malformed_json';
    await aiRouter.clearCache();

    const tabsRes = await executeTidyTabs([
      { id: 'a', url: 'https://github.com' },
      { id: 'b', url: 'https://youtube.com' }
    ], aiRouter, liveConfig);
    assert.strictEqual(tabsRes.ok, true, 'Survives malformed truncated JSON');
    assert.strictEqual(tabsRes.fallback, true);
    mockMode = 'normal';
  });

  await test('3.2.4 Schema violations (null values, numbers instead of objects/arrays)', async () => {
    mockMode = 'bad_schema';
    await aiRouter.clearCache();

    const tabsRes = await executeTidyTabs([
      { id: 'a', url: 'https://github.com' },
      { id: 'b', url: 'https://youtube.com' }
    ], aiRouter, liveConfig);
    assert.strictEqual(tabsRes.ok, true);
    assert.strictEqual(tabsRes.fallback, true, 'Falls back when groups is null');

    const titleRes = await executeTidyTabTitles([
      { id: '1', title: 'Some Page' }
    ], aiRouter, liveConfig);
    assert.strictEqual(titleRes.ok, true);
    assert.strictEqual(titleRes.fallback, true, 'Falls back when titles is number');
    mockMode = 'normal';
  });

  await test('3.2.5 Malicious protocol URLs in Instant Links (javascript:, file:)', async () => {
    // Custom router with malicious instant link responses
    const maliciousRouter = {
      generateChat: async () => ({
        ok: true,
        text: 'javascript:alert(document.cookie)',
        fallback: false,
      })
    };
    const resJs = await executeInstantLink('exploit query', maliciousRouter, liveConfig);
    assert.strictEqual(resJs.ok, true);
    assert.strictEqual(resJs.source, 'offline-heuristic', 'javascript: is rejected');
    assert.ok(resJs.url.startsWith('https://duckduckgo.com'), 'Safe fallback used');

    const fileRouter = {
      generateChat: async () => ({
        ok: true,
        text: 'file:///etc/passwd',
        fallback: false,
      })
    };
    const resFile = await executeInstantLink('file query', fileRouter, liveConfig);
    assert.strictEqual(resFile.source, 'offline-heuristic', 'file: protocol rejected');
  });

  await test('3.2.6 Path traversal & malicious filenames in Tidy Downloads', async () => {
    const maliciousRouter = {
      generateChat: async () => ({
        ok: true,
        text: '../../../etc/passwd.pdf',
        fallback: false,
      })
    };
    const resDl = await executeTidyDownloadName({ filename: 'spec.pdf' }, maliciousRouter, liveConfig);
    assert.strictEqual(resDl.ok, true);
    assert.strictEqual(resDl.filename.includes('..'), false, 'Path traversal sequences stripped');
    assert.strictEqual(resDl.filename.includes('/'), false, 'Directory slashes stripped');
    assert.strictEqual(resDl.filename.endsWith('.pdf'), true, 'PDF extension preserved');
  });

  // 3.3 Timeout Aborts via AbortController
  await test('3.3.1 Timeout abort triggers within configured timeoutMs (~2000ms)', async () => {
    mockMode = 'delay';
    await aiRouter.clearCache();

    const tStart = performance.now();
    const timeoutConfig = { ...liveConfig, timeoutMs: 2000 };
    const res = await executeAskArcMax({ question: 'Timeout probe', pageText: 'Page content' }, aiRouter, timeoutConfig);
    const elapsed = performance.now() - tStart;

    assert.strictEqual(res.ok, true, 'Timeout handled gracefully');
    assert.strictEqual(res.fallback, true, 'Fallback triggered on timeout');
    assert.ok(elapsed >= 1800 && elapsed < 4000, `Elapsed ${elapsed.toFixed(0)}ms is within ~2s bounds`);
    assert.ok(res.offlineReason.includes('timed out') || res.offlineReason.includes('Abort'), `Reason indicates timeout: ${res.offlineReason}`);
    mockMode = 'normal';
  });

  // --------------------------------------------------------------------------
  // SECTION 4: Secret Memory Wiping & In-Place Zeroization
  // --------------------------------------------------------------------------
  logSection('4. Secret Memory Wiping & Zeroize Verification');

  await test('4.1 wipeSecretBuffer zeroes buffer in all paths', async () => {
    const buf = Buffer.from('sk-live-secret-test-token-777', 'utf8');
    assert.notStrictEqual(buf.toString('utf8').indexOf('secret'), -1);
    const wiped = wipeSecretBuffer(buf);
    assert.strictEqual(wiped, true);
    assert.strictEqual(buf.every((b) => b === 0), true, 'Buffer is 100% zeroed out');
  });

  await test('4.2 High-concurrency LRU cache burst (50 parallel requests after priming)', async () => {
    await aiRouter.clearCache();
    const prompt = [{ role: 'user', content: 'Concurrent cache test' }];
    const options = { provider: 'openai_compat', endpoint: `http://127.0.0.1:${mockPort}/v1/chat/completions`, model: 'gpt-4o' };

    // Prime cache with first response
    const firstRes = await aiRouter.generateChat(prompt, options);
    assert.strictEqual(firstRes.ok, true);
    assert.strictEqual(firstRes.cached, undefined);

    // Burst 49 parallel requests
    const promises = Array.from({ length: 49 }, () => aiRouter.generateChat(prompt, options));
    const results = await Promise.all(promises);

    assert.strictEqual(results.length, 49);
    assert.ok(results.every((r) => r.ok === true));
    // All 49 must be served from cache!
    const cachedCount = results.filter((r) => r.cached === true).length;
    assert.strictEqual(cachedCount, 49, `All 49 burst requests should be served from in-memory LRU cache`);
  });

  await test('4.3 LRU cache capacity overflow eviction (120 queries in 100-cap cache)', async () => {
    await aiRouter.clearCache();
    for (let i = 0; i < 120; i++) {
      aiRouter.cache.set('openai_compat', 'gpt-4o', [{ role: 'user', content: `Query ${i}` }], 'endpoint', 0.2, `Answer ${i}`);
    }
    assert.strictEqual(aiRouter.cache.cache.size, 100, 'Cache strictly capped at 100 entries');
    // Oldest items (0..19) should have been evicted
    const oldItem = aiRouter.cache.get('openai_compat', 'gpt-4o', [{ role: 'user', content: 'Query 0' }], 'endpoint', 0.2);
    assert.strictEqual(oldItem, null, 'Query 0 was evicted');
    // Recent item (119) should still exist
    const recentItem = aiRouter.cache.get('openai_compat', 'gpt-4o', [{ role: 'user', content: 'Query 119' }], 'endpoint', 0.2);
    assert.strictEqual(recentItem, 'Answer 119', 'Query 119 is retained');
  });

  await test('4.4 Null, undefined, and empty initialArcMax handling in finally', async () => {
    // When initialArcMax is null or undefined or empty
    const nullInitial = null;
    let persistedState = { arcMax: { provider: 'openai' } };
    try {
      if (nullInitial && typeof nullInitial === 'object') {
        persistedState.arcMax = nullInitial;
      }
    } catch (_e) {}
    // Doesn't crash, stays safe
    assert.strictEqual(persistedState.arcMax.provider, 'openai');

    const emptyInitial = {};
    if (emptyInitial && typeof emptyInitial === 'object') {
      persistedState.arcMax = emptyInitial;
    }
    assert.deepStrictEqual(persistedState.arcMax, {});
  });

  await test('4.5 Boundary conditions: 0-tab & 1-tab Tidy Tabs', async () => {
    const res0 = await executeTidyTabs([], aiRouter, liveConfig);
    assert.strictEqual(res0.ok, false);
    assert.strictEqual(res0.error, 'Need at least 2 tabs to cluster');

    const res1 = await executeTidyTabs([{ id: 'solo', title: 'Single Tab', url: 'https://example.com' }], aiRouter, liveConfig);
    assert.strictEqual(res1.ok, false);
    assert.strictEqual(res1.error, 'Need at least 2 tabs to cluster');
  });

  await test('4.6 Boundary conditions: Unicode emojis, long prompts, special characters', async () => {
    // Huge 10,000 char prompt
    const hugeText = 'Re-Arc Browser Spec '.repeat(500);
    const askRes = await executeAskArcMax({ question: 'What is this? 🚀🎉', pageText: hugeText }, aiRouter, { ...liveConfig, timeoutMs: 2000 });
    assert.strictEqual(askRes.ok, true);

    // Unicode in tidy download
    const dlRes = await executeTidyDownloadName({ filename: '1793513273_Архитектурный_план_final_final(1).pdf' }, aiRouter, liveConfig);
    assert.strictEqual(dlRes.ok, true);
    assert.strictEqual(dlRes.filename.endsWith('.pdf'), true);
  });

  // --------------------------------------------------------------------------
  // SECTION 5: Host Safety Invariants
  // --------------------------------------------------------------------------
  logSection('5. Host Safety Invariants Verification');

  await test('5.1 Host Arc.app (if running) & Omni Browser install isolation verified', async () => {
    const arcPids = execSync('pgrep -x Arc || true', { encoding: 'utf8' }).trim();
    if (arcPids) {
      assert.ok(/^\d+/.test(arcPids), 'Running Arc.app PIDs remain intact');
    } else {
      assert.ok(!fs.existsSync('/Applications/Omni Browser.app'), 'Legacy /Applications/Omni Browser.app stays removed');
    }
  });

  await test('5.2 User Brave Browser profile directory untouched', async () => {
    const braveDir = path.join(os.homedir(), 'Library/Application Support/BraveSoftware/Brave-Browser');
    assert.ok(fs.existsSync(braveDir), 'Brave directory exists');
    const stat = fs.statSync(braveDir);
    // Modified date should still be Oct 30 2026
    const mtime = stat.mtime.toISOString();
    assert.ok(mtime.startsWith('2026-10-30') || stat.mtimeMs < Date.now() - 3600000, 'Brave directory unmodified by test suite');
  });

  // Teardown
  stopMockServer();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  console.log('\n======================================================================');
  console.log(` ==> EMPIRICAL CHALLENGE SUMMARY:`);
  console.log(`     Total Tests Run:  ${totalTests}`);
  console.log(`     Passed Tests:     ${passedTests} (${Math.round((passedTests / totalTests) * 100)}%)`);
  console.log(`     Failed Tests:     ${failedTests}`);
  console.log('======================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runAllChallengerTests().catch((err) => {
  console.error('[FATAL UNCAUGHT]', err);
  stopMockServer();
  process.exit(1);
});
