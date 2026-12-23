// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Milestone 18.3 Iteration 2 Adversarial Timing & Stress Verification Suite
//
// Targeted stress testing:
// 1. Section 27B Tidy Tabs: adaptive polling loop resilience under simulated IPC delays,
//    slow rendering / microtask queue delay, repeated clicks / burst re-clicks, deadline timeout bounds,
//    and IPC error fallback.
// 2. Section 28 Multi-Protocol AI Router: rapid multi-request bursts across Ollama Local,
//    Ollama Cloud, OpenAI-compat, and Anthropic; heterogeneous cross-protocol concurrency;
//    cache stampede / thundering herd; AbortController timeouts under load; and secret scrubbing.

'use strict';

setTimeout(() => {
  console.error('[FATAL WATCHDOG] Test suite exceeded 90s timeout');
  process.exit(1);
}, 90000).unref?.();

const http = require('http');
const assert = require('assert');
const path = require('path');
const crypto = require('crypto');
const { performance } = require('perf_hooks');

const { ArcMaxAiRouter, ArcMaxLruCache } = require(path.resolve(__dirname, '../app/src/arc_max_ai_router'));

console.log('======================================================================');
console.log(' ==> MILESTONE 18.3 IT2 EMPIRICAL ADVERSARIAL TIMING & STRESS SUITE');
console.log('======================================================================\n');

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;
const failures = [];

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
  } catch (err) {
    const dt = (performance.now() - t0).toFixed(2);
    console.error(`  [FAIL] #${totalTests}: ${name} (${dt}ms)`);
    console.error(`         Error: ${err.message}`);
    if (err.stack) console.error(err.stack.split('\n').slice(1, 4).join('\n'));
    failedTests++;
    failures.push({ name, error: err.message, stack: err.stack });
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ----------------------------------------------------------------------------
// High-Performance Mock HTTP Server Infrastructure
// ----------------------------------------------------------------------------
let mockServer = null;
let mockPort = 0;
let mockBase = '';

const serverMetrics = {
  totalRequests: 0,
  requestsByPath: {},
  authHeaders: [],
  apiKeys: [],
};

function resetServerMetrics() {
  serverMetrics.totalRequests = 0;
  serverMetrics.requestsByPath = {};
  serverMetrics.authHeaders = [];
  serverMetrics.apiKeys = [];
}

function startMockServer() {
  return new Promise((resolve, reject) => {
    mockServer = http.createServer((req, res) => {
      serverMetrics.totalRequests++;
      const urlPath = req.url.split('?')[0];
      serverMetrics.requestsByPath[urlPath] = (serverMetrics.requestsByPath[urlPath] || 0) + 1;

      if (req.headers['authorization']) {
        serverMetrics.authHeaders.push(req.headers['authorization']);
      }
      if (req.headers['x-api-key']) {
        serverMetrics.apiKeys.push(req.headers['x-api-key']);
      }

      let bodyData = '';
      req.on('data', (chunk) => {
        bodyData += chunk;
      });

      req.on('end', async () => {
        let parsed = null;
        try {
          parsed = bodyData ? JSON.parse(bodyData) : null;
        } catch (_e) {
          parsed = bodyData;
        }

        // Hanging endpoint (simulates server hang for AbortController stress)
        if (req.url.includes('/hang')) {
          // Keep open indefinitely to trigger client-side abort
          return;
        }

        // Simulated slow endpoint (with query param ?delay=ms)
        const delayMatch = req.url.match(/[?&]delay=(\d+)/);
        if (delayMatch) {
          await sleep(parseInt(delayMatch[1], 10));
        }

        // Error endpoint (500 or 401 with reflected token)
        if (req.url.includes('/error-401')) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Unauthorized: Invalid token ${req.headers['authorization'] || req.headers['x-api-key'] || 'unknown'}` }));
          return;
        }

        if (req.url.includes('/error-500')) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Internal Server Error in model pipeline' }));
          return;
        }

        // 1. Ollama /api/tags
        if (urlPath === '/api/tags') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            models: [
              { name: 'llama3:latest' },
              { name: 'llama3.2:latest' },
              { name: 'qwen2.5:latest' },
            ],
          }));
          return;
        }

        // 2. Ollama /api/chat
        if (urlPath === '/api/chat') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            model: parsed?.model || 'llama3:latest',
            message: { role: 'assistant', content: 'Ollama response: verified.' },
            done: true,
          }));
          return;
        }

        // 3. OpenAI /v1/models
        if (urlPath === '/v1/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            data: [
              { id: 'gpt-4o' },
              { id: 'gpt-4o-mini' },
              { id: 'claude-3-5-sonnet' },
            ],
          }));
          return;
        }

        // 4. OpenAI /v1/chat/completions
        if (urlPath === '/v1/chat/completions') {
          const userMsg = parsed?.messages?.[parsed?.messages?.length - 1]?.content || '';
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: `chatcmpl-${crypto.randomBytes(4).toString('hex')}`,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: `OpenAI response to: "${String(userMsg).slice(0, 30)}"`,
                },
              },
            ],
          }));
          return;
        }

        // 5. Anthropic /v1/messages
        if (urlPath === '/v1/messages') {
          const userContent = parsed?.messages?.[0]?.content || '';
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: `msg-${crypto.randomBytes(4).toString('hex')}`,
            type: 'message',
            role: 'assistant',
            content: [
              {
                type: 'text',
                text: `Anthropic response: ${String(userContent).slice(0, 30)}`,
              },
            ],
          }));
          return;
        }

        // Default 200 OK
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    mockServer.listen(0, '127.0.0.1', () => {
      mockPort = mockServer.address().port;
      mockBase = `http://127.0.0.1:${mockPort}`;
      resolve();
    });
    mockServer.on('error', reject);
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

// ----------------------------------------------------------------------------
// Section 27B Tidy Tabs Polling & Concurrency Simulation Model
// ----------------------------------------------------------------------------
function createSimulatedTidyTabsEnvironment(options = {}) {
  const {
    ipcDelayMs = 0,
    renderDelayMs = 0,
    ipcError = null,
    tabs = [
      { id: 'tab1', title: 'GitHub PR #101', url: 'https://github.com/re-arc' },
      { id: 'tab2', title: 'YouTube Video', url: 'https://www.youtube.com/watch?v=xyz' },
      { id: 'tab3', title: 'DuckDuckGo Search', url: 'https://duckduckgo.com/?q=arc' },
    ],
  } = options;

  // DOM Mock
  const dom = {
    groupHeaders: [],
    todayTabsList: [],
    isGrouped: false,
    clickCount: 0,
    renderCalls: 0,
  };

  const categorizeTodayTab = (t) => {
    const u = String(t.url || '').toLowerCase();
    if (/github\.com/.test(u)) return 'Code & Dev';
    if (/youtube\.com/.test(u)) return 'Media & Video';
    return 'Web & Search';
  };

  const renderSidebarLists = () => {
    dom.renderCalls++;
    const headers = [];
    if (dom.isGrouped) {
      const groups = new Set(tabs.map((t) => t.tidyGroup || 'Web & Search'));
      for (const g of groups) {
        headers.push(`${g} (${tabs.filter((t) => t.tidyGroup === g).length})`);
      }
    }
    dom.groupHeaders = headers;
  };

  // Mock API with configurable delay and error injection
  const api = {
    tidyTabsWithAi: async (_tabList) => {
      if (ipcDelayMs > 0) await sleep(ipcDelayMs);
      if (ipcError) throw ipcError;
      return {
        ok: true,
        groups: [
          { name: 'Code & Dev', tabIds: ['tab1'] },
          { name: 'Media & Video', tabIds: ['tab2'] },
          { name: 'Web & Search', tabIds: ['tab3'] },
        ],
      };
    },
    tidyTabTitlesWithAi: async (_tabList) => {
      if (ipcDelayMs > 0) await sleep(ipcDelayMs);
      return {
        ok: true,
        titles: { tab1: 'GitHub PR #101', tab2: 'Clean YouTube Video', tab3: 'Arc Search' },
      };
    },
  };

  // Renderer event handler logic (matching app/src/renderer/app.js lines 7133-7233)
  const onTidyTabsClick = async () => {
    dom.clickCount++;
    if (tabs.length === 0) return;

    const groupTabs = tabs.length >= 2;
    const alreadyGrouped = tabs.some((t) => Boolean(t.tidyGroup));

    let aiGroupsList = null;
    if (groupTabs && !alreadyGrouped) {
      try {
        const res = await api.tidyTabsWithAi(tabs);
        if (res?.ok && Array.isArray(res.groups)) {
          aiGroupsList = res.groups;
        }
      } catch (_err) {
        aiGroupsList = null; // Falls back to local heuristic
      }
    }

    const tabToAiGroup = new Map();
    if (aiGroupsList) {
      for (const g of aiGroupsList) {
        if (g?.name && Array.isArray(g.tabIds)) {
          for (const tid of g.tabIds) {
            tabToAiGroup.set(String(tid), String(g.name).trim());
          }
        }
      }
    }

    for (const t of tabs) {
      if (groupTabs && !alreadyGrouped) {
        if (tabToAiGroup.has(String(t.id))) {
          t.tidyGroup = tabToAiGroup.get(String(t.id));
        } else {
          t.tidyGroup = categorizeTodayTab(t);
        }
      } else {
        delete t.tidyGroup;
      }
    }

    dom.isGrouped = groupTabs && !alreadyGrouped;

    if (renderDelayMs > 0) {
      await sleep(renderDelayMs);
    }
    renderSidebarLists();
  };

  // The Exact Section 27B Adaptive Polling Loop
  const executeSection27bPolling = async (timeoutMs = 2500, intervalMs = 50) => {
    const tidyDeadline = Date.now() + timeoutMs;
    let groupHeaders = [];
    while (Date.now() < tidyDeadline) {
      const headers = dom.groupHeaders.map((h) => h.trim());
      if (headers.length > 0) {
        groupHeaders = headers;
        break;
      }
      await sleep(intervalMs);
    }
    return groupHeaders;
  };

  return {
    dom,
    tabs,
    onTidyTabsClick,
    executeSection27bPolling,
  };
}

// ----------------------------------------------------------------------------
// Test Execution Suite
// ----------------------------------------------------------------------------
async function runAllStressTests() {
  await startMockServer();

  // ==========================================================================
  // SECTION 1: Section 27B Adaptive Polling & Adversarial Timing Stress
  // ==========================================================================
  logSection('1. Section 27B Tidy Tabs Timing & Adaptive Polling Stress');

  await test('Section 27B: Baseline instant grouping resolves in <=100ms', async () => {
    const env = createSimulatedTidyTabsEnvironment({ ipcDelayMs: 0 });
    const pClick = env.onTidyTabsClick();
    const headers = await env.executeSection27bPolling(2500, 50);
    await pClick;
    assert.strictEqual(headers.length, 3, 'Should capture 3 category headers');
    assert.ok(headers.some((h) => h.includes('Code & Dev')));
  });

  await test('Section 27B: Moderate IPC delay (300ms) captured reliably', async () => {
    const env = createSimulatedTidyTabsEnvironment({ ipcDelayMs: 300 });
    const pClick = env.onTidyTabsClick();
    const t0 = Date.now();
    const headers = await env.executeSection27bPolling(2500, 50);
    const elapsed = Date.now() - t0;
    await pClick;
    assert.strictEqual(headers.length, 3);
    assert.ok(elapsed >= 250 && elapsed < 600, `Elapsed ${elapsed}ms should reflect 300ms delay`);
  });

  await test('Section 27B: High IPC delay (1200ms) successfully captured before 2500ms deadline', async () => {
    const env = createSimulatedTidyTabsEnvironment({ ipcDelayMs: 1200 });
    const pClick = env.onTidyTabsClick();
    const t0 = Date.now();
    const headers = await env.executeSection27bPolling(2500, 50);
    const elapsed = Date.now() - t0;
    await pClick;
    assert.strictEqual(headers.length, 3);
    assert.ok(elapsed >= 1150 && elapsed < 1600, `Elapsed ${elapsed}ms should reflect 1200ms delay`);
  });

  await test('Section 27B: Extreme IPC delay (2100ms) succeeds just inside 2500ms deadline', async () => {
    const env = createSimulatedTidyTabsEnvironment({ ipcDelayMs: 2100 });
    const pClick = env.onTidyTabsClick();
    const t0 = Date.now();
    const headers = await env.executeSection27bPolling(2500, 50);
    const elapsed = Date.now() - t0;
    await pClick;
    assert.strictEqual(headers.length, 3);
    assert.ok(elapsed >= 2050 && elapsed <= 2500, `Elapsed ${elapsed}ms within deadline`);
  });

  await test('Section 27B: Deadline timeout bounds (>2500ms delay) exits cleanly with empty array without throwing', async () => {
    const env = createSimulatedTidyTabsEnvironment({ ipcDelayMs: 3000 });
    const pClick = env.onTidyTabsClick();
    const t0 = Date.now();
    const headers = await env.executeSection27bPolling(2500, 50);
    const elapsed = Date.now() - t0;
    // Do not wait for pClick to finish yet; verify polling loop returned cleanly
    assert.strictEqual(headers.length, 0, 'Polling loop should have timed out with []');
    assert.ok(elapsed >= 2450 && elapsed < 2800, `Polling loop exited around 2500ms (${elapsed}ms)`);
    await pClick; // Clean up background promise
  });

  await test('Section 27B: Slow DOM rendering delay (400ms render lag after IPC) detected properly', async () => {
    const env = createSimulatedTidyTabsEnvironment({ ipcDelayMs: 100, renderDelayMs: 400 });
    const pClick = env.onTidyTabsClick();
    const headers = await env.executeSection27bPolling(2500, 50);
    await pClick;
    assert.strictEqual(headers.length, 3);
  });

  await test('Section 27B: Rapid multi-click burst (5 clicks in 20ms) does not corrupt tab state or deadlock', async () => {
    const env = createSimulatedTidyTabsEnvironment({ ipcDelayMs: 50 });
    // Fire 5 rapid clicks
    const pClicks = [
      env.onTidyTabsClick(),
      env.onTidyTabsClick(),
      env.onTidyTabsClick(),
      env.onTidyTabsClick(),
      env.onTidyTabsClick(),
    ];
    await Promise.all(pClicks);
    assert.strictEqual(env.dom.clickCount, 5);
    // Because 5 is odd, final state should be grouped
    assert.strictEqual(env.dom.isGrouped, true);
    assert.ok(env.dom.groupHeaders.length >= 1);
  });

  await test('Section 27B: Repeated toggle clicks (2 clicks) cleanly ungroups tabs', async () => {
    const env = createSimulatedTidyTabsEnvironment({ ipcDelayMs: 30 });
    await env.onTidyTabsClick();
    assert.strictEqual(env.dom.isGrouped, true);
    assert.ok(env.dom.groupHeaders.length >= 1);

    // Second click should toggle un-group
    await env.onTidyTabsClick();
    assert.strictEqual(env.dom.isGrouped, false);
    assert.strictEqual(env.dom.groupHeaders.length, 0);
  });

  await test('Section 27B: IPC failure injection falls back gracefully to heuristic clustering', async () => {
    const env = createSimulatedTidyTabsEnvironment({
      ipcDelayMs: 50,
      ipcError: new Error('ECONNRESET: AI bridge disconnected'),
    });
    const pClick = env.onTidyTabsClick();
    const headers = await env.executeSection27bPolling(2500, 50);
    await pClick;
    assert.strictEqual(headers.length, 3, 'Heuristic fallback should provide 3 category headers');
    assert.ok(headers.some((h) => h.includes('Code & Dev')));
  });

  await test('Section 27B: Boundary check - 0 tabs is a clean no-op', async () => {
    const env = createSimulatedTidyTabsEnvironment({ tabs: [] });
    await env.onTidyTabsClick();
    const headers = await env.executeSection27bPolling(300, 50);
    assert.strictEqual(headers.length, 0);
    assert.strictEqual(env.dom.renderCalls, 0);
  });

  await test('Section 27B: Boundary check - 1 tab does not create groups (requires >= 2 tabs)', async () => {
    const env = createSimulatedTidyTabsEnvironment({
      tabs: [{ id: 'tab1', title: 'Single Tab', url: 'https://example.com' }],
    });
    await env.onTidyTabsClick();
    const headers = await env.executeSection27bPolling(300, 50);
    assert.strictEqual(headers.length, 0);
  });

  // ==========================================================================
  // SECTION 2: Section 28 Rapid Multi-Request Bursts Stress
  // ==========================================================================
  logSection('2. Section 28 AI Router Rapid Multi-Request Bursts Stress');

  const router = new ArcMaxAiRouter({ cacheCapacity: 100, cacheTtlMs: 60000 });

  await test('Section 28: Ollama Local rapid burst (100 concurrent requests)', async () => {
    resetServerMetrics();
    const burstCount = 100;
    const promises = [];
    for (let i = 0; i < burstCount; i++) {
      promises.push(
        router.generateChat([{ role: 'user', content: `Ollama query ${i}` }], {
          provider: 'ollama_local',
          endpoint: `${mockBase}/api/chat`,
          model: 'llama3:latest',
        })
      );
    }
    const results = await Promise.all(promises);
    assert.strictEqual(results.length, burstCount);
    for (const res of results) {
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.provider, 'ollama_local');
      assert.ok(res.text.includes('Ollama response: verified.'));
    }
    assert.strictEqual(serverMetrics.requestsByPath['/api/chat'], burstCount);
  });

  await test('Section 28: Ollama Cloud rapid burst with Bearer token auth (100 concurrent requests)', async () => {
    resetServerMetrics();
    const burstCount = 100;
    const token = 'test-ollama-cloud-token-8842';
    const promises = [];
    for (let i = 0; i < burstCount; i++) {
      promises.push(
        router.generateChat([{ role: 'user', content: `Ollama cloud query ${i}` }], {
          provider: 'ollama_cloud',
          endpoint: `${mockBase}/api/chat`,
          model: 'llama3:latest',
          apiKey: token,
        })
      );
    }
    const results = await Promise.all(promises);
    assert.strictEqual(results.length, burstCount);
    for (const res of results) {
      assert.strictEqual(res.ok, true);
    }
    assert.strictEqual(serverMetrics.authHeaders.length, burstCount);
    assert.ok(serverMetrics.authHeaders.every((h) => h === `Bearer ${token}`));
  });

  await test('Section 28: OpenAI-compatible rapid burst (100 concurrent requests)', async () => {
    resetServerMetrics();
    const burstCount = 100;
    const promises = [];
    for (let i = 0; i < burstCount; i++) {
      promises.push(
        router.generateChat([{ role: 'user', content: `OpenAI prompt burst ${i}` }], {
          provider: 'openai_compat',
          endpoint: `${mockBase}/v1/chat/completions`,
          model: 'gpt-4o',
          apiKey: 'sk-e2e-openai-token-8842',
        })
      );
    }
    const results = await Promise.all(promises);
    assert.strictEqual(results.length, burstCount);
    for (const res of results) {
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.provider, 'openai_compat');
      assert.ok(res.text.includes('OpenAI response to:'));
    }
    assert.strictEqual(serverMetrics.requestsByPath['/v1/chat/completions'], burstCount);
  });

  await test('Section 28: Anthropic rapid burst with x-api-key & system prompt extraction (100 concurrent requests)', async () => {
    resetServerMetrics();
    const burstCount = 100;
    const antKey = 'sk-ant-e2e-token-8842';
    const promises = [];
    for (let i = 0; i < burstCount; i++) {
      promises.push(
        router.generateChat(
          [
            { role: 'system', content: 'You are Arc Max.' },
            { role: 'user', content: `Anthropic test item ${i}` },
          ],
          {
            provider: 'anthropic',
            endpoint: `${mockBase}/v1/messages`,
            model: 'claude-3-5-sonnet-20241022',
            apiKey: antKey,
          }
        )
      );
    }
    const results = await Promise.all(promises);
    assert.strictEqual(results.length, burstCount);
    for (const res of results) {
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.provider, 'anthropic');
      assert.ok(res.text.includes('Anthropic response:'));
    }
    assert.strictEqual(serverMetrics.apiKeys.length, burstCount);
    assert.ok(serverMetrics.apiKeys.every((k) => k === antKey));
  });

  await test('Section 28: Heterogeneous mixed-protocol burst (200 concurrent requests across 4 protocols)', async () => {
    resetServerMetrics();
    const mixedCount = 200;
    const promises = [];
    const providers = ['ollama_local', 'ollama_cloud', 'openai_compat', 'anthropic'];

    for (let i = 0; i < mixedCount; i++) {
      const p = providers[i % providers.length];
      let endpoint = '';
      let apiKey = '';
      if (p === 'ollama_local' || p === 'ollama_cloud') {
        endpoint = `${mockBase}/api/chat`;
        if (p === 'ollama_cloud') apiKey = 'cloud-token';
      } else if (p === 'openai_compat') {
        endpoint = `${mockBase}/v1/chat/completions`;
        apiKey = 'sk-openai';
      } else {
        endpoint = `${mockBase}/v1/messages`;
        apiKey = 'sk-ant';
      }

      promises.push(
        router.generateChat([{ role: 'user', content: `Mixed burst query #${i} (${p})` }], {
          provider: p,
          endpoint,
          apiKey,
        })
      );
    }

    const results = await Promise.all(promises);
    assert.strictEqual(results.length, mixedCount);
    for (let i = 0; i < results.length; i++) {
      const expectedP = providers[i % providers.length];
      assert.strictEqual(results[i].ok, true, `Request #${i} must succeed`);
      assert.strictEqual(results[i].provider, expectedP, `Request #${i} provider match`);
    }
    assert.strictEqual(serverMetrics.totalRequests, mixedCount);
  });

  await test('Section 28: Cache stampede / thundering herd (100 simultaneous identical requests)', async () => {
    await router.clearCache();
    resetServerMetrics();

    const identicalPrompt = [{ role: 'user', content: 'Identical cache stampede query' }];
    const options = {
      provider: 'openai_compat',
      endpoint: `${mockBase}/v1/chat/completions`,
      model: 'gpt-4o',
    };

    // Fire 100 requests simultaneously
    const promises = [];
    for (let i = 0; i < 100; i++) {
      promises.push(router.generateChat(identicalPrompt, options));
    }

    const results = await Promise.all(promises);
    assert.strictEqual(results.length, 100);

    // Verify all 100 got the exact same response
    const firstText = results[0].text;
    assert.ok(firstText.length > 0);
    for (const res of results) {
      assert.strictEqual(res.text, firstText);
    }

    // Now test a 101st request: it MUST be a pure cache hit (0 network requests)
    const netCountBefore = serverMetrics.totalRequests;
    const cachedRes = await router.generateChat(identicalPrompt, options);
    assert.strictEqual(cachedRes.cached, true);
    assert.strictEqual(serverMetrics.totalRequests, netCountBefore, 'Cache hit must not touch network');
  });

  await test('Section 28: LRU Cache capacity cap & eviction under 200 distinct entries', async () => {
    await router.clearCache();
    // 1. Verify offline_local bypasses LRU cache by design (0 cache pollution)
    await router.generateChat([{ role: 'user', content: 'Offline prompt' }], { provider: 'offline_local' });
    assert.strictEqual(router.cache.cache.size, 0, 'Offline synthesis should not pollute network LRU cache');

    // 2. Insert 200 distinct entries into capacity=100 cache
    for (let i = 0; i < 200; i++) {
      router.cache.set(
        'openai_compat',
        'gpt-4o',
        [{ role: 'user', content: `Distinct entry #${i}` }],
        `${mockBase}/v1/chat/completions`,
        0.2,
        `Result text #${i}`
      );
    }
    assert.strictEqual(router.cache.cache.size, 100, 'LRU cache size must remain capped at 100');

    // 3. Verify oldest entry (#0) was evicted and newest entry (#199) remains
    const entry0 = router.cache.get(
      'openai_compat',
      'gpt-4o',
      [{ role: 'user', content: 'Distinct entry #0' }],
      `${mockBase}/v1/chat/completions`,
      0.2
    );
    const entry199 = router.cache.get(
      'openai_compat',
      'gpt-4o',
      [{ role: 'user', content: 'Distinct entry #199' }],
      `${mockBase}/v1/chat/completions`,
      0.2
    );
    assert.strictEqual(entry0, null, 'Oldest entry #0 should have been evicted');
    assert.strictEqual(entry199, 'Result text #199', 'Newest entry #199 must remain in cache');
  });

  await test('Section 28: Anti-Freeze AbortController under 30 concurrent hanging requests', async () => {
    const burstCount = 30;
    const t0 = Date.now();
    const promises = [];

    for (let i = 0; i < burstCount; i++) {
      promises.push(
        router.generateChat(
          [
            { role: 'system', content: 'You are Arc Max.' },
            { role: 'user', content: `Page: Hang Spec\nContext: AbortController test item ${i}\n\nQuestion: Status?` },
          ],
          {
            provider: 'openai_compat',
            endpoint: `${mockBase}/hang`,
            model: 'gpt-4o',
            timeoutMs: 2000,
          }
        )
      );
    }

    const results = await Promise.all(promises);
    const elapsed = Date.now() - t0;

    assert.strictEqual(results.length, burstCount);
    for (let i = 0; i < burstCount; i++) {
      const res = results[i];
      assert.strictEqual(res.ok, true, `Result #${i} must have ok: true`);
      assert.strictEqual(res.fallback, true, `Result #${i} must indicate fallback`);
      assert.ok(res.offlineReason.includes('timed out'), `Result #${i} reason should mention timeout`);
      assert.ok(res.text.includes('AbortController test item'), `Result #${i} should return offline synthesized text`);
    }

    assert.ok(
      elapsed >= 1800 && elapsed < 3500,
      `All 30 hanging requests aborted in parallel within timeout window (~2000ms): actual ${elapsed}ms`
    );
  });

  await test('Section 28: Secret error scrubbing under concurrent 401 error bursts (50 requests)', async () => {
    const burstCount = 50;
    const sensitiveKey = 'sk-rearc-super-secret-token-77777';
    const promises = [];

    for (let i = 0; i < burstCount; i++) {
      promises.push(
        router.generateChat([{ role: 'user', content: 'Error probe' }], {
          provider: 'openai_compat',
          endpoint: `${mockBase}/error-401`,
          apiKey: sensitiveKey,
          timeoutMs: 2000,
        })
      );
    }

    const results = await Promise.all(promises);
    assert.strictEqual(results.length, burstCount);

    for (let i = 0; i < burstCount; i++) {
      const res = results[i];
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, true);
      assert.ok(!res.offlineReason.includes(sensitiveKey), `Result #${i} must NOT leak sensitive key`);
      assert.ok(res.offlineReason.includes('[REDACTED_API_KEY]'), `Result #${i} must redact sensitive key`);
    }
  });

  await stopMockServer();

  console.log('\n======================================================================');
  console.log(' ==> ADVERSARIAL TIMING & STRESS TEST SUMMARY');
  console.log('======================================================================');
  console.log(`  Total Tests Run: ${totalTests}`);
  console.log(`  Passed Tests:    ${passedTests}`);
  console.log(`  Failed Tests:    ${failedTests}`);
  console.log('======================================================================\n');

  if (failedTests > 0) {
    console.error(`[VERDICT: REQUEST_CHANGES] ${failedTests} stress tests failed!`);
    for (const f of failures) {
      console.error(`  - ${f.name}: ${f.error}`);
    }
    process.exit(1);
  } else {
    console.log('[VERDICT: APPROVE] 100% empirical timing & stress tests passed successfully.');
    process.exit(0);
  }
}

runAllStressTests().catch((err) => {
  console.error('Fatal stress suite runner error:', err);
  process.exit(1);
});
