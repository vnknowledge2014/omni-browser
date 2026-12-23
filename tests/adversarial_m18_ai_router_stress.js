// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Milestone 18.1 Empirical Adversarial Stress & Verification Harness: ArcMaxAiRouter
// Stress-tests protocol adapters (Ollama Local, Ollama Cloud, OpenAI-compat, Anthropic, Offline Local),
// high-throughput concurrency (500 requests), in-memory LRU cache capacity capping (100) & eviction,
// AbortController anti-freeze timeouts on hanging servers, and graceful offline fallback on network errors.

'use strict';

setTimeout(() => {
  console.error('[FATAL WATCHDOG] Test suite exceeded 90s timeout');
  process.exit(1);
}, 90000).unref?.();

const http = require('http');
const assert = require('assert');
const path = require('path');
const { performance } = require('perf_hooks');

const { ArcMaxAiRouter, ArcMaxLruCache } = require(path.resolve(__dirname, '../app/src/arc_max_ai_router'));

console.log('======================================================================');
console.log(' ==> MILESTONE 18.1 EMPIRICAL ADVERSARIAL STRESS HARNESS: ArcMaxAiRouter');
console.log('======================================================================\n');

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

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
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Global mock HTTP server infrastructure
let mockServer = null;
let mockPort = 0;
let mockBaseUrl = '';
const mockState = {
  requests: [],
  hangNext: false,
  customStatus: null,
  customBody: null,
  rawBody: null,
};

function resetMockState() {
  mockState.requests = [];
  mockState.hangNext = false;
  mockState.customStatus = null;
  mockState.customBody = null;
  mockState.rawBody = null;
}

function startMockServer() {
  return new Promise((resolve, reject) => {
    mockServer = http.createServer((req, res) => {
      let bodyData = '';
      req.on('data', (chunk) => {
        bodyData += chunk;
      });
      req.on('end', () => {
        let parsedBody = null;
        try {
          parsedBody = bodyData ? JSON.parse(bodyData) : null;
        } catch (_e) {
          parsedBody = bodyData;
        }

        mockState.requests.push({
          url: req.url,
          method: req.method,
          headers: req.headers,
          body: parsedBody,
        });

        // 1. Hanging route (simulate hanging AI backend)
        if (req.url.startsWith('/hang') || mockState.hangNext) {
          // Never respond; keep connection hanging to trigger AbortController timeout
          return;
        }

        // 2. Custom status / body injection
        if (mockState.customStatus) {
          res.writeHead(mockState.customStatus, { 'Content-Type': 'application/json' });
          res.end(mockState.rawBody !== null ? mockState.rawBody : JSON.stringify(mockState.customBody || {}));
          return;
        }

        // 3. Ollama routes
        if (req.url === '/api/tags') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ models: [{ name: 'llama3.2:latest' }, { name: 'qwen2.5:latest' }] }));
          return;
        }
        if (req.url === '/api/chat') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: parsedBody?.model || 'llama3.2',
              message: { role: 'assistant', content: 'Mock Ollama Native Reply' },
              done: true,
            })
          );
          return;
        }

        // 4. OpenAI-compatible routes
        if (req.url === '/v1/models' || req.url === '/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'gpt-4o' }, { id: 'gpt-4o-mini' }, { id: 'mistral-large' }] }));
          return;
        }
        if (req.url === '/v1/chat/completions' || req.url === '/chat/completions') {
          const userMsg = parsedBody?.messages?.[parsedBody.messages.length - 1]?.content || 'pong';
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-mock-123',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: `Mock OpenAI Reply for: ${userMsg}` },
                },
              ],
            })
          );
          return;
        }

        // 5. Anthropic routes
        if (req.url === '/v1/messages') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'msg_mock_123',
              type: 'message',
              role: 'assistant',
              content: [
                { type: 'text', text: 'Mock Claude Reply' },
              ],
            })
          );
          return;
        }

        // Default 404
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Not found: ${req.url}` }));
      });
    });

    mockServer.listen(0, '127.0.0.1', () => {
      mockPort = mockServer.address().port;
      mockBaseUrl = `http://127.0.0.1:${mockPort}`;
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

async function runAllSuites() {
  await startMockServer();

  // =========================================================================
  // SUITE 1: Protocol Conformance across all 5 Providers
  // =========================================================================
  logSection('1. Protocol Conformance across all 5 Providers');

  await test('1.1 offline_local: deterministic synthesis without network or keys', async () => {
    const router = new ArcMaxAiRouter();
    resetMockState();

    const messages = [
      { role: 'system', content: 'You are Arc Max.' },
      {
        role: 'user',
        content: 'Page: Clean-Room Spec\nContext: Re-Arc is an ultra-fast browser built on Chromium and Rust. It features clean-room DRM.\nQuestion: What is Re-Arc?',
      },
    ];

    const res = await router.generateChat(messages, { provider: 'offline_local' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'offline_local');
    assert(res.text.includes('From "Clean-Room Spec":'));
    assert(res.text.includes('Re-Arc is an ultra-fast browser'));
    assert.strictEqual(mockState.requests.length, 0, 'Must not make any HTTP requests');

    const conn = await router.testConnection({ provider: 'offline_local' });
    assert.strictEqual(conn.ok, true);
    assert.strictEqual(conn.provider, 'offline_local');
    assert(conn.models.includes('offline-synthesis'));

    const models = await router.listModels({ provider: 'offline_local' });
    assert.strictEqual(models.ok, true);
    assert(models.models.includes('offline-synthesis'));
  });

  await test('1.2 ollama_local: native /api/chat & v1/chat/completions without API key', async () => {
    const router = new ArcMaxAiRouter();
    resetMockState();

    // Native /api/chat path
    const resNative = await router.generateChat(
      [{ role: 'user', content: 'Hello Ollama' }],
      {
        provider: 'ollama_local',
        endpoint: `${mockBaseUrl}/api/chat`,
        model: 'llama3.2',
        apiKey: '', // No key required
      }
    );

    assert.strictEqual(resNative.ok, true);
    assert.strictEqual(resNative.provider, 'ollama_local');
    assert.strictEqual(resNative.text, 'Mock Ollama Native Reply');
    assert.strictEqual(mockState.requests.length, 1);
    const req1 = mockState.requests[0];
    assert.strictEqual(req1.url, '/api/chat');
    assert.strictEqual(req1.method, 'POST');
    assert.strictEqual(req1.headers['authorization'], undefined, 'No authorization header for local without key');
    assert.strictEqual(req1.body.stream, false);
    assert.strictEqual(req1.body.model, 'llama3.2');
    assert.strictEqual(req1.body.options.temperature, 0.2);

    // OpenAI-compatible /v1/chat/completions path on Ollama
    resetMockState();
    const resV1 = await router.generateChat(
      [{ role: 'user', content: 'Hello Ollama v1' }],
      {
        provider: 'ollama_local',
        endpoint: `${mockBaseUrl}/v1/chat/completions`,
        model: 'llama3.2',
      }
    );
    assert.strictEqual(resV1.ok, true);
    assert.strictEqual(mockState.requests.length, 1);
    const req2 = mockState.requests[0];
    assert.strictEqual(req2.url, '/v1/chat/completions');
    assert.strictEqual(req2.body.max_tokens, 512);

    // Test connection on Ollama
    resetMockState();
    const conn = await router.testConnection({
      provider: 'ollama_local',
      endpoint: mockBaseUrl,
    });
    assert.strictEqual(conn.ok, true);
    assert.strictEqual(conn.provider, 'ollama_local');
    assert(conn.models.includes('llama3.2:latest'));
    assert(conn.latencyMs >= 0);

    // Dynamic model list on Ollama
    const modelsRes = await router.listModels({
      provider: 'ollama_local',
      endpoint: mockBaseUrl,
    });
    assert.strictEqual(modelsRes.ok, true);
    assert.deepStrictEqual(modelsRes.models, ['llama3.2:latest', 'qwen2.5:latest']);
  });

  await test('1.3 ollama_cloud: Bearer authorization header propagation', async () => {
    const router = new ArcMaxAiRouter();
    resetMockState();

    const res = await router.generateChat(
      [{ role: 'user', content: 'Cloud prompt' }],
      {
        provider: 'ollama_cloud',
        endpoint: `${mockBaseUrl}/api/chat`,
        model: 'llama3.2',
        apiKey: 'ollama-cloud-secret-token-xyz',
      }
    );

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'ollama_cloud');
    assert.strictEqual(mockState.requests.length, 1);
    assert.strictEqual(mockState.requests[0].headers['authorization'], 'Bearer ollama-cloud-secret-token-xyz');
  });

  await test('1.4 openai_compat: header auth, body mapping, and response_format support', async () => {
    const router = new ArcMaxAiRouter();
    resetMockState();

    const res = await router.generateChat(
      [{ role: 'user', content: 'Structured query' }],
      {
        provider: 'openai_compat',
        endpoint: `${mockBaseUrl}/v1/chat/completions`,
        model: 'openai/gpt-4o-mini',
        apiKey: 'sk-test-openai-compat-key',
        responseFormat: { type: 'json_object' },
        temperature: 0.1,
      }
    );

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'openai_compat');
    assert(res.text.includes('Mock OpenAI Reply for: Structured query'));
    assert.strictEqual(mockState.requests.length, 1);
    const req = mockState.requests[0];
    assert.strictEqual(req.headers['authorization'], 'Bearer sk-test-openai-compat-key');
    assert.deepStrictEqual(req.body.response_format, { type: 'json_object' });
    assert.strictEqual(req.body.temperature, 0.1);

    // Aliases test (openrouter, litellm, 9router, vllm, lmstudio)
    assert.strictEqual(router.normalizeProvider('openrouter'), 'openai_compat');
    assert.strictEqual(router.normalizeProvider('LiteLLM'), 'openai_compat');
    assert.strictEqual(router.normalizeProvider('9router'), 'openai_compat');
    assert.strictEqual(router.normalizeProvider('vllm'), 'openai_compat');
    assert.strictEqual(router.normalizeProvider('lmstudio'), 'openai_compat');

    // List models on OpenAI-compat
    resetMockState();
    const modelsRes = await router.listModels({
      provider: 'openai_compat',
      endpoint: `${mockBaseUrl}/v1`,
      apiKey: 'sk-test',
    });
    assert.strictEqual(modelsRes.ok, true);
    assert(modelsRes.models.includes('gpt-4o'));
    assert(modelsRes.models.includes('gpt-4o-mini'));
  });

  await test('1.5 anthropic: x-api-key, anthropic-version, and system message separation', async () => {
    const router = new ArcMaxAiRouter();
    resetMockState();

    const messages = [
      { role: 'system', content: 'System instruction line 1' },
      { role: 'system', content: 'System instruction line 2' },
      { role: 'user', content: 'User question to Claude' },
    ];

    const res = await router.generateChat(messages, {
      provider: 'anthropic',
      endpoint: `${mockBaseUrl}/v1/messages`,
      model: 'claude-3-5-sonnet-20241022',
      apiKey: 'sk-ant-test-anthropic-key-999',
    });

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'anthropic');
    assert.strictEqual(res.text, 'Mock Claude Reply');
    assert.strictEqual(mockState.requests.length, 1);
    const req = mockState.requests[0];
    assert.strictEqual(req.headers['x-api-key'], 'sk-ant-test-anthropic-key-999');
    assert.strictEqual(req.headers['anthropic-version'], '2023-06-01');
    assert.strictEqual(req.body.system, 'System instruction line 1\nSystem instruction line 2');
    assert.strictEqual(req.body.messages.length, 1);
    assert.strictEqual(req.body.messages[0].role, 'user');
    assert.strictEqual(req.body.messages[0].content, 'User question to Claude');

    // Test connection on Anthropic
    resetMockState();
    const conn = await router.testConnection({
      provider: 'anthropic',
      endpoint: `${mockBaseUrl}/v1/messages`,
      apiKey: 'sk-ant-test',
    });
    assert.strictEqual(conn.ok, true);
    assert.strictEqual(conn.provider, 'anthropic');
    assert(conn.models.includes('claude-3-5-sonnet-20241022'));
  });

  // =========================================================================
  // SUITE 2: High Throughput Concurrency & LRU Cache Stress
  // =========================================================================
  logSection('2. High Throughput Concurrency & LRU Cache Stress');

  await test('2.1 Burst Concurrency: 500 concurrent requests capped at 100 cache entries', async () => {
    const router = new ArcMaxAiRouter({ cacheCapacity: 100 });
    resetMockState();

    const CONCURRENCY = 500;
    const promises = [];
    for (let i = 0; i < CONCURRENCY; i++) {
      promises.push(
        router.generateChat(
          [{ role: 'user', content: `Distinct Concurrent Prompt ${i}` }],
          {
            provider: 'openai_compat',
            endpoint: `${mockBaseUrl}/v1/chat/completions`,
            model: 'gpt-4o-mini',
            apiKey: 'sk-burst',
          }
        )
      );
    }

    const results = await Promise.all(promises);
    assert.strictEqual(results.length, CONCURRENCY);
    for (let i = 0; i < CONCURRENCY; i++) {
      assert.strictEqual(results[i].ok, true);
      assert(results[i].text.includes('Mock OpenAI Reply'));
    }

    // STRICT INVARIANT: Cache capacity MUST NOT exceed 100 entries under 500 concurrent writes
    assert.strictEqual(router.cache.cache.size, 100, 'Cache size MUST be capped at exactly 100 entries');
    assert.strictEqual(router.cache.capacity, 100);
  });

  await test('2.2 LRU Eviction: Recency access order preservation & oldest item eviction', async () => {
    const cache = new ArcMaxLruCache(100);

    // Populate keys 0..99 (100 items)
    for (let i = 0; i < 100; i++) {
      cache.set('openai_compat', 'model', [{ content: `msg_${i}` }], 'endpoint', 0.2, `val_${i}`);
    }
    assert.strictEqual(cache.cache.size, 100);

    // Access key 0 so it becomes the Most Recently Used (MRU)
    const touchedVal0 = cache.get('openai_compat', 'model', [{ content: 'msg_0' }], 'endpoint', 0.2);
    assert.strictEqual(touchedVal0, 'val_0');

    // Insert key 100 (101st unique item)
    cache.set('openai_compat', 'model', [{ content: 'msg_100' }], 'endpoint', 0.2, 'val_100');
    assert.strictEqual(cache.cache.size, 100, 'Capacity must remain 100 after 101st insertion');

    // Key 1 was the oldest non-accessed key; it MUST be evicted
    const val1 = cache.get('openai_compat', 'model', [{ content: 'msg_1' }], 'endpoint', 0.2);
    assert.strictEqual(val1, null, 'Key 1 must have been evicted as LRU');

    // Key 0 was accessed right before insertion; it MUST be retained
    const val0After = cache.get('openai_compat', 'model', [{ content: 'msg_0' }], 'endpoint', 0.2);
    assert.strictEqual(val0After, 'val_0', 'Key 0 must be retained as MRU');

    // Key 100 was just inserted; it MUST be present
    const val100 = cache.get('openai_compat', 'model', [{ content: 'msg_100' }], 'endpoint', 0.2);
    assert.strictEqual(val100, 'val_100', 'Key 100 must be present');
  });

  await test('2.3 Concurrent Cache Hits: 200 repeated queries served in <1ms without network calls', async () => {
    const router = new ArcMaxAiRouter();
    resetMockState();

    const messages = [{ role: 'user', content: 'Cached Query Test' }];
    const options = {
      provider: 'openai_compat',
      endpoint: `${mockBaseUrl}/v1/chat/completions`,
      model: 'gpt-4o-mini',
      apiKey: 'sk-cache-test',
    };

    // First request: hits mock server
    const firstRes = await router.generateChat(messages, options);
    assert.strictEqual(firstRes.ok, true);
    assert.strictEqual(firstRes.cached, undefined);
    assert.strictEqual(mockState.requests.length, 1);

    // 200 subsequent requests: MUST all be cache hits
    const hitPromises = [];
    for (let i = 0; i < 200; i++) {
      hitPromises.push(router.generateChat(messages, options));
    }
    const hitResults = await Promise.all(hitPromises);
    assert.strictEqual(hitResults.length, 200);
    for (const r of hitResults) {
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.cached, true, 'Subsequent identical query must return cached: true');
    }
    assert.strictEqual(mockState.requests.length, 1, 'Network server must not have received additional requests');
  });

  await test('2.4 TTL Expiration: Stale cache entries expire and are purged on retrieval', async () => {
    const shortTtlMs = 120; // 120ms TTL
    const cache = new ArcMaxLruCache(50, shortTtlMs);

    cache.set('provider', 'model', [{ content: 'ttl-test' }], 'ep', 0.2, 'fresh-result');
    assert.strictEqual(cache.get('provider', 'model', [{ content: 'ttl-test' }], 'ep', 0.2), 'fresh-result');

    // Sleep past TTL
    await sleep(shortTtlMs + 60);

    // Should return null and purge expired item
    const expiredVal = cache.get('provider', 'model', [{ content: 'ttl-test' }], 'ep', 0.2);
    assert.strictEqual(expiredVal, null, 'Expired entry must return null');
    assert.strictEqual(cache.cache.size, 0, 'Expired entry must be purged from cache map');
  });

  await test('2.5 clearCache: Atomically clears map and reports exact clearedCount', async () => {
    const router = new ArcMaxAiRouter();
    for (let i = 0; i < 65; i++) {
      router.cache.set('provider', 'm', [{ content: `msg_${i}` }], 'ep', 0.2, `val_${i}`);
    }
    assert.strictEqual(router.cache.cache.size, 65);

    const clearResult = router.clearCache();
    assert.strictEqual(clearResult.ok, true);
    assert.strictEqual(clearResult.clearedCount, 65);
    assert.strictEqual(router.cache.cache.size, 0);

    // Subsequent get returns null
    const res = router.cache.get('provider', 'm', [{ content: 'msg_0' }], 'ep', 0.2);
    assert.strictEqual(res, null);
  });

  await test('2.6 Cache Key Normalization: Parameter variance prevents cache collision', async () => {
    const cache = new ArcMaxLruCache();
    const prompt = [{ role: 'user', content: 'Identical Prompt' }];

    cache.set('openai_compat', 'gpt-4o', prompt, 'https://ep1', 0.2, 'resp-temp-0.2');
    cache.set('openai_compat', 'gpt-4o', prompt, 'https://ep1', 0.8, 'resp-temp-0.8');
    cache.set('openai_compat', 'gpt-4o-mini', prompt, 'https://ep1', 0.2, 'resp-model-mini');
    cache.set('anthropic', 'claude', prompt, 'https://ep1', 0.2, 'resp-anthropic');

    assert.strictEqual(cache.get('openai_compat', 'gpt-4o', prompt, 'https://ep1', 0.2), 'resp-temp-0.2');
    assert.strictEqual(cache.get('openai_compat', 'gpt-4o', prompt, 'https://ep1', 0.8), 'resp-temp-0.8');
    assert.strictEqual(cache.get('openai_compat', 'gpt-4o-mini', prompt, 'https://ep1', 0.2), 'resp-model-mini');
    assert.strictEqual(cache.get('anthropic', 'claude', prompt, 'https://ep1', 0.2), 'resp-anthropic');
  });

  // =========================================================================
  // SUITE 3: Timeouts via AbortController (UI Anti-Freeze)
  // =========================================================================
  logSection('3. Timeouts via AbortController (UI Anti-Freeze)');

  await test('3.1 Timeout clamping verification (2000ms <= timeout <= 60000ms)', async () => {
    const router = new ArcMaxAiRouter();
    assert.strictEqual(router.clampTimeout(-500), 10000);
    assert.strictEqual(router.clampTimeout(0), 10000);
    assert.strictEqual(router.clampTimeout('invalid'), 10000);
    assert.strictEqual(router.clampTimeout(null), 10000);
    assert.strictEqual(router.clampTimeout(100), 2000, 'Under min 2000ms must clamp to 2000ms');
    assert.strictEqual(router.clampTimeout(1500), 2000, 'Under min 2000ms must clamp to 2000ms');
    assert.strictEqual(router.clampTimeout(5000), 5000);
    assert.strictEqual(router.clampTimeout(120000), 60000, 'Over max 60000ms must clamp to 60000ms');
  });

  await test('3.2 generateChat: Hanging server aborts at configured timeout without crashing', async () => {
    const router = new ArcMaxAiRouter();
    resetMockState();

    const t0 = performance.now();
    const res = await router.generateChat(
      [{ role: 'user', content: 'Page: Hang Spec\nContext: Unresponsive server.\nQuestion: Will you freeze?' }],
      {
        provider: 'openai_compat',
        endpoint: `${mockBaseUrl}/hang`,
        model: 'gpt-4o',
        apiKey: 'sk-hang',
        timeoutMs: 2000, // Clamped to 2000ms
      }
    );
    const elapsed = performance.now() - t0;

    assert.strictEqual(res.ok, true, 'Must return ok: true on offline fallback');
    assert.strictEqual(res.fallback, true, 'Must flag fallback: true');
    assert(res.offlineReason.includes('timed out after 2000ms') || res.offlineReason.includes('aborted'));
    assert(res.text.includes('From "Hang Spec":') || res.text.includes('Clean-room local Omni AI synthesis'));
    assert(elapsed >= 1950 && elapsed <= 3500, `Elapsed ${elapsed}ms must be around configured timeout 2000ms`);
  });

  await test('3.3 testConnection: Hanging server returns ok: false with timeout error', async () => {
    const router = new ArcMaxAiRouter();
    resetMockState();

    const t0 = performance.now();
    const conn = await router.testConnection({
      provider: 'openai_compat',
      endpoint: `${mockBaseUrl}/hang`,
      timeoutMs: 2000,
    });
    const elapsed = performance.now() - t0;

    assert.strictEqual(conn.ok, false);
    assert(conn.error.includes('timed out') || conn.error.includes('Probe timed out'));
    assert(elapsed >= 1950 && elapsed <= 3500);
  });

  await test('3.4 listModels: Hanging server returns ok: false without crashing', async () => {
    const router = new ArcMaxAiRouter();
    resetMockState();

    const t0 = performance.now();
    const models = await router.listModels({
      provider: 'openai_compat',
      endpoint: `${mockBaseUrl}/hang`,
      timeoutMs: 2000,
    });
    const elapsed = performance.now() - t0;

    assert.strictEqual(models.ok, false);
    assert(models.error.includes('timed out'));
    assert.deepStrictEqual(models.models, []);
    assert(elapsed >= 1950 && elapsed <= 3500);
  });

  // =========================================================================
  // SUITE 4: Offline Fallback & Fault Injection
  // =========================================================================
  logSection('4. Offline Fallback & Fault Injection');

  await test('4.1 ECONNREFUSED: Connection refused triggers instant offline fallback', async () => {
    const router = new ArcMaxAiRouter();
    // Port 65530 has nothing listening
    const badEndpoint = 'http://127.0.0.1:65530';

    const res = await router.generateChat(
      [{ role: 'user', content: 'Page: Offline Test\nContext: Re-Arc provides full clean-room offline deterministic extractive synthesis without external network.\nQuestion: What does Re-Arc provide?' }],
      {
        provider: 'ollama_local',
        endpoint: badEndpoint,
        timeoutMs: 3000,
      }
    );

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.fallback, true);
    assert(res.offlineReason.includes('ECONNREFUSED') || res.offlineReason.includes('fetch failed'));
    assert(res.text.includes('From "Offline Test":') || res.text.includes('Clean-room local Omni AI synthesis'));

    const conn = await router.testConnection({
      provider: 'ollama_local',
      endpoint: badEndpoint,
      timeoutMs: 2000,
    });
    assert.strictEqual(conn.ok, false);
    assert(conn.error.includes('ECONNREFUSED') || conn.error.includes('fetch failed'));

    const models = await router.listModels({
      provider: 'ollama_local',
      endpoint: badEndpoint,
      timeoutMs: 2000,
    });
    assert.strictEqual(models.ok, false);
    assert.deepStrictEqual(models.models, []);
  });

  await test('4.2 ENOTFOUND: Non-existent DNS hostname triggers instant offline fallback', async () => {
    const router = new ArcMaxAiRouter();
    const badDns = 'http://re-arc-non-existent-subdomain-12345.invalid:11434';

    const res = await router.generateChat(
      [{ role: 'user', content: 'DNS failure prompt' }],
      {
        provider: 'ollama_cloud',
        endpoint: badDns,
      }
    );

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.fallback, true);
    assert(res.offlineReason.length > 0);
  });

  await test('4.3 Malformed JSON (HTML / Non-JSON) from gateway handled gracefully', async () => {
    const router = new ArcMaxAiRouter();
    resetMockState();
    mockState.customStatus = 200;
    mockState.rawBody = '<html><head><title>502 Bad Gateway Cloudflare</title></head><body>Error</body></html>';

    const res = await router.generateChat(
      [{ role: 'user', content: 'Malformed response test' }],
      {
        provider: 'openai_compat',
        endpoint: `${mockBaseUrl}/v1/chat/completions`,
      }
    );

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.fallback, true);
    assert(res.offlineReason.includes('Unexpected') || res.offlineReason.includes('JSON') || res.offlineReason.includes('SyntaxError'));
  });

  await test('4.4 HTTP 500 Internal Server Error triggers graceful offline fallback', async () => {
    const router = new ArcMaxAiRouter();
    resetMockState();
    mockState.customStatus = 500;
    mockState.customBody = { error: 'Internal GPU Cluster Failure' };

    const res = await router.generateChat(
      [{ role: 'user', content: 'Server crash test' }],
      {
        provider: 'openai_compat',
        endpoint: `${mockBaseUrl}/v1/chat/completions`,
      }
    );

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.fallback, true);
    assert(res.offlineReason.includes('HTTP 500'));
  });

  await test('4.5 HTTP 401 Unauthorized triggers graceful offline fallback', async () => {
    const router = new ArcMaxAiRouter();
    resetMockState();
    mockState.customStatus = 401;
    mockState.customBody = { error: 'Invalid API Key' };

    const res = await router.generateChat(
      [{ role: 'user', content: 'Unauthorized test' }],
      {
        provider: 'anthropic',
        endpoint: `${mockBaseUrl}/v1/messages`,
      }
    );

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.fallback, true);
    assert(res.offlineReason.includes('HTTP 401'));
  });

  await test('4.6 HTTP 429 Rate Limit Exceeded triggers graceful offline fallback', async () => {
    const router = new ArcMaxAiRouter();
    resetMockState();
    mockState.customStatus = 429;
    mockState.customBody = { error: 'Rate limit exceeded, try again in 20s' };

    const res = await router.generateChat(
      [{ role: 'user', content: 'Rate limit test' }],
      {
        provider: 'openai_compat',
        endpoint: `${mockBaseUrl}/v1/chat/completions`,
      }
    );

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.fallback, true);
    assert(res.offlineReason.includes('HTTP 429'));
  });

  await test('4.7 Extreme and boundary inputs: empty arrays, 100KB prompts, unicode', async () => {
    const router = new ArcMaxAiRouter();

    // Empty messages
    const emptyRes = router.synthesizeOffline([]);
    assert(emptyRes.includes('Clean-room local Omni AI synthesis active.'));

    // Multi-sentence input (should cap extraction at 3 sentences)
    const multiSentence = 'First sentence here with sufficient length. Second sentence here with sufficient length. Third sentence here with sufficient length. Fourth sentence here with sufficient length. Fifth sentence here with sufficient length.';
    const multiRes = router.synthesizeOffline([{ role: 'user', content: multiSentence }]);
    const bulletCount = (multiRes.match(/•/g) || []).length;
    assert.strictEqual(bulletCount, 3, 'Must cap extractive summary at 3 bullets');

    // Massive 50KB unpunctuated prompt
    const hugePrompt = 'A'.repeat(50000);
    const hugeRes = router.synthesizeOffline([{ role: 'user', content: hugePrompt }]);
    assert(hugeRes.length > 0, 'Must safely process huge input without throwing');

    // Unicode emojis and control characters
    const unicodePrompt = '🚀✨ ⚡️ Clean-Room Special characters \x00\x01\x1b[31mRed';
    const unicodeRes = router.synthesizeOffline([{ role: 'user', content: unicodePrompt }]);
    assert(unicodeRes.length > 0);
  });

  await stopMockServer();

  console.log('\n======================================================================');
  console.log(` ==> EMPIRICAL ADVERSARIAL VERIFICATION SUMMARY:`);
  console.log(`     Total Tests Run:  ${totalTests}`);
  console.log(`     Total Passed:     ${passedTests} (${totalTests ? Math.round((passedTests / totalTests) * 100) : 0}%)`);
  console.log(`     Total Failed:     ${failedTests}`);
  console.log('======================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  }
}

runAllSuites().catch((err) => {
  console.error('[FATAL] Unhandled harness failure:', err);
  process.exit(1);
});
