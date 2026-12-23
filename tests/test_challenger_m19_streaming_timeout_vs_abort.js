// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

/**
 * ============================================================================
 * Challenger Empirical Harness: Streaming Timeout vs User Abort Separation
 * ============================================================================
 * Stress-tests ArcMaxAiRouter.generateChatStream across all protocols:
 * 1. Hanging Mock Gateway + Anti-Freeze Timeout -> ok: true, fallback: true, aborted: falsy
 * 2. Active User Abort via AbortController -> ok: false, aborted: true, fallback: falsy
 * 3. Pre-aborted Signal -> ok: false, aborted: true
 * 4. Mid-stream Active Abort -> ok: false, aborted: true (no fallback override)
 * 5. Mid-stream Hanging Freeze -> ok: true, fallback: true (recovers cleanly)
 * 6. High-concurrency Race Stress (interleaved timeouts and user aborts)
 * ============================================================================
 */

const assert = require('assert');
const http = require('http');
const path = require('path');
const { performance } = require('perf_hooks');

const { ArcMaxAiRouter } = require('../app/src/arc_max_ai_router');

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;
const failures = [];

async function test(name, fn) {
  totalTests++;
  const t0 = performance.now();
  try {
    await fn();
    passedTests++;
    const dt = (performance.now() - t0).toFixed(1);
    console.log(`  [PASS] #${totalTests}: ${name} (${dt}ms)`);
  } catch (err) {
    failedTests++;
    const dt = (performance.now() - t0).toFixed(1);
    console.error(`  [FAIL] #${totalTests}: ${name} (${dt}ms)`);
    console.error(`         ${err.message}`);
    if (err.stack) console.error(err.stack.split('\n').slice(1, 4).join('\n'));
    failures.push({ name, error: err });
  }
}

function createMockHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        server,
        port,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((res) => {
          try { server.closeAllConnections?.(); } catch {}
          server.close(res);
        }),
      });
    });
    server.on('error', reject);
  });
}

(async () => {
  const globalWatchdog = setTimeout(() => {
    console.error('[TIMEOUT] test_challenger_m19_streaming_timeout_vs_abort exceeded 60s');
    process.exit(1);
  }, 60000);
  globalWatchdog.unref();
  console.log('======================================================================');
  console.log(' ==> CHALLENGER EMPIRICAL SUITE: STREAMING TIMEOUT VS USER ABORT');
  console.log('======================================================================\n');

  // ---------------------------------------------------------------------------
  // 1. Hanging Gateway + Timeout Fallback Across All Protocols
  // ---------------------------------------------------------------------------
  console.log('--- [1] Hanging Gateway + Timeout Fallback ---');

  const hangingServer = await createMockHttpServer((req, res) => {
    req.on('data', () => {});
    // Never send headers or body: simulate completely dead/hanging gateway
  });

  try {
    for (const provider of ['openai_compat', 'ollama_local', 'anthropic']) {
      await test(`1. Hanging gateway timeout fallback (${provider})`, async () => {
        const router = new ArcMaxAiRouter();
        router.clampTimeout = (ms) => Math.max(20, Number(ms) || 100);

        const deltas = [];
        const endpoint = provider === 'anthropic'
          ? `${hangingServer.url}/v1/messages`
          : (provider === 'ollama_local' ? `${hangingServer.url}/api/chat` : `${hangingServer.url}/v1/chat/completions`);

        const res = await router.generateChatStream([
          { role: 'user', content: 'Explain quantum computing in one sentence.' }
        ], {
          provider,
          endpoint,
          timeoutMs: 120,
          fallbackTokenDelayMs: 2,
          apiKey: provider === 'openai_compat' || provider === 'anthropic' ? 'test-key-123' : undefined,
          onDelta: (d) => deltas.push(d),
        });

        assert.strictEqual(res.ok, true, `Expected res.ok === true on timeout for ${provider}`);
        assert.strictEqual(res.fallback, true, `Expected res.fallback === true on timeout for ${provider}`);
        assert.strictEqual(!res.aborted, true, `Expected res.aborted to be falsy on timeout for ${provider}`);
        assert.ok(deltas.length > 0, `Expected streaming deltas to be emitted during fallback for ${provider}`);
        assert.ok(res.text && res.text.length > 0, `Expected non-empty synthesized fallback text for ${provider}`);
      });
    }

    // ---------------------------------------------------------------------------
    // 2. Explicit User Abort Before Timeout Across All Protocols
    // ---------------------------------------------------------------------------
    console.log('\n--- [2] Explicit User Abort via AbortController ---');

    for (const provider of ['openai_compat', 'ollama_local', 'anthropic']) {
      await test(`2. Explicit user abort before timeout (${provider})`, async () => {
        const router = new ArcMaxAiRouter();
        router.clampTimeout = (ms) => Math.max(20, Number(ms) || 100);

        const ac = new AbortController();
        const deltas = [];
        const endpoint = provider === 'anthropic'
          ? `${hangingServer.url}/v1/messages`
          : (provider === 'ollama_local' ? `${hangingServer.url}/api/chat` : `${hangingServer.url}/v1/chat/completions`);

        // Trigger user abort after 40ms, well before the 2000ms timeout
        const abortTimer = setTimeout(() => {
          ac.abort();
        }, 40);

        const res = await router.generateChatStream([
          { role: 'user', content: 'Explain quantum computing in one sentence.' }
        ], {
          provider,
          endpoint,
          timeoutMs: 2000,
          signal: ac.signal,
          fallbackTokenDelayMs: 2,
          apiKey: provider === 'openai_compat' || provider === 'anthropic' ? 'test-key-123' : undefined,
          onDelta: (d) => deltas.push(d),
        });

        clearTimeout(abortTimer);

        assert.strictEqual(res.ok, false, `Expected res.ok === false on user abort for ${provider}`);
        assert.strictEqual(res.aborted, true, `Expected res.aborted === true on user abort for ${provider}`);
        assert.strictEqual(res.fallback, undefined, `Expected res.fallback to not be true on user abort for ${provider}`);
      });
    }

    // ---------------------------------------------------------------------------
    // 3. Pre-aborted Signal Handled Immediately
    // ---------------------------------------------------------------------------
    console.log('\n--- [3] Pre-aborted Signal Handled Immediately ---');

    await test('3. Pre-aborted signal yields immediate aborted response', async () => {
      const router = new ArcMaxAiRouter();
      const ac = new AbortController();
      ac.abort(); // already aborted before call

      const deltas = [];
      const res = await router.generateChatStream([
        { role: 'user', content: 'Hello' }
      ], {
        provider: 'openai_compat',
        endpoint: `${hangingServer.url}/v1/chat/completions`,
        timeoutMs: 2000,
        signal: ac.signal,
        onDelta: (d) => deltas.push(d),
      });

      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.aborted, true);
      assert.strictEqual(deltas.length, 0);
    });

  } finally {
    await hangingServer.close();
  }

  // ---------------------------------------------------------------------------
  // 4. Mid-stream Active User Abort
  // ---------------------------------------------------------------------------
  console.log('\n--- [4] Mid-stream Active User Abort ---');

  const chunkingServer = await createMockHttpServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('data: {"choices":[{"delta":{"content":"Chunk1"}}]}\n\n');
      setTimeout(() => {
        res.write('data: {"choices":[{"delta":{"content":" Chunk2"}}]}\n\n');
      }, 50);
      setTimeout(() => {
        res.write('data: {"choices":[{"delta":{"content":" Chunk3"}}]}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      }, 300);
    });
  });

  try {
    await test('4. User abort mid-stream preserves partial text and returns aborted: true', async () => {
      const router = new ArcMaxAiRouter();
      const ac = new AbortController();
      const deltas = [];

      let abortScheduled = false;
      const res = await router.generateChatStream([
        { role: 'user', content: 'Generate stream' }
      ], {
        provider: 'openai_compat',
        endpoint: `${chunkingServer.url}/v1/chat/completions`,
        timeoutMs: 3000,
        signal: ac.signal,
        onDelta: (d) => {
          deltas.push(d);
          if (deltas.length >= 1 && !abortScheduled) {
            abortScheduled = true;
            setTimeout(() => ac.abort(), 20);
          }
        },
      });

      assert.strictEqual(res.ok, false, 'Mid-stream user abort must yield res.ok === false');
      assert.strictEqual(res.aborted, true, 'Mid-stream user abort must yield res.aborted === true');
      assert.strictEqual(res.fallback, undefined, 'Mid-stream user abort must not trigger fallback');
      assert.ok(deltas.length >= 1, 'Should have received initial chunks before abort');
      assert.ok(res.text.includes('Chunk1'), 'Partial text should be captured');
    });

  } finally {
    await chunkingServer.close();
  }

  // ---------------------------------------------------------------------------
  // 5. Mid-stream Hanging Freeze (Server pauses halfway, then times out)
  // ---------------------------------------------------------------------------
  console.log('\n--- [5] Mid-stream Freeze & Timeout Fallback ---');

  const stallingServer = await createMockHttpServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('data: {"choices":[{"delta":{"content":"Initial partial"}}]}\n\n');
      // Intentionally never send further chunks or close response
    });
  });

  try {
    await test('5. Mid-stream server freeze recovers via timeout fallback', async () => {
      const router = new ArcMaxAiRouter();
      router.clampTimeout = (ms) => Math.max(20, Number(ms) || 100);

      const deltas = [];
      const res = await router.generateChatStream([
        { role: 'user', content: 'Stall test' }
      ], {
        provider: 'openai_compat',
        endpoint: `${stallingServer.url}/v1/chat/completions`,
        timeoutMs: 140,
        fallbackTokenDelayMs: 2,
        onDelta: (d) => deltas.push(d),
      });

      assert.strictEqual(res.ok, true, 'Frozen mid-stream must resolve partial stream with ok: true');
      assert.strictEqual(res.partial, true, 'Partial flag must be true when stalled mid-stream after output');
      assert.strictEqual(res.fallback, false, 'Fallback flag must be false for partial stream');
      assert.strictEqual(!res.aborted, true, 'Aborted flag must not be true on timeout');
      assert.ok(String(res.truncatedReason || '').includes('idle timeout'), 'Must record idle timeout truncatedReason');
      assert.ok(res.text && res.text.length > 0, 'Fallback text must be provided');
    });

  } finally {
    await stallingServer.close();
  }

  // ---------------------------------------------------------------------------
  // 6. High-concurrency Race Stress (Interleaved Timeouts and Aborts)
  // ---------------------------------------------------------------------------
  console.log('\n--- [6] High-concurrency Race Stress ---');

  const stressHangingServer = await createMockHttpServer((req, res) => {
    req.on('data', () => {});
    // Hang forever
  });

  try {
    await test('6. 20 concurrent requests interleaved timeouts and user aborts', async () => {
      const router = new ArcMaxAiRouter();
      router.clampTimeout = (ms) => Math.max(20, Number(ms) || 100);

      const tasks = [];
      for (let i = 0; i < 20; i++) {
        const isAbort = i % 2 === 1;
        const ac = new AbortController();
        const provider = (i % 3 === 0) ? 'openai_compat' : ((i % 3 === 1) ? 'ollama_local' : 'anthropic');
        const endpoint = provider === 'anthropic'
          ? `${stressHangingServer.url}/v1/messages`
          : (provider === 'ollama_local' ? `${stressHangingServer.url}/api/chat` : `${stressHangingServer.url}/v1/chat/completions`);

        if (isAbort) {
          setTimeout(() => ac.abort(), 30 + (i * 2));
        }

        const task = router.generateChatStream([
          { role: 'user', content: `Concurrent query #${i}` }
        ], {
          provider,
          endpoint,
          timeoutMs: isAbort ? 2000 : 120,
          signal: isAbort ? ac.signal : undefined,
          fallbackTokenDelayMs: 1,
          apiKey: 'stress-test-key',
        }).then((res) => {
          if (isAbort) {
            assert.strictEqual(res.ok, false, `Task #${i} (abort) must have ok: false`);
            assert.strictEqual(res.aborted, true, `Task #${i} (abort) must have aborted: true`);
            assert.strictEqual(res.fallback, undefined, `Task #${i} (abort) must have fallback: undefined`);
          } else {
            assert.strictEqual(res.ok, true, `Task #${i} (timeout) must have ok: true`);
            assert.strictEqual(res.fallback, true, `Task #${i} (timeout) must have fallback: true`);
            assert.strictEqual(!res.aborted, true, `Task #${i} (timeout) must not be aborted`);
          }
          return res;
        });

        tasks.push(task);
      }

      const results = await Promise.all(tasks);
      assert.strictEqual(results.length, 20);
    });

  } finally {
    await stressHangingServer.close();
  }

  // ---------------------------------------------------------------------------
  // Summary
  // ---------------------------------------------------------------------------
  console.log('\n======================================================================');
  console.log(`Challenger Empirical Suite Completed: ${passedTests}/${totalTests} Passed.`);
  if (failedTests > 0) {
    console.error(`FAILED: ${failedTests} test(s) failed.`);
    for (const f of failures) {
      console.error(`  - ${f.name}: ${f.error.message}`);
    }
    process.exit(1);
  } else {
    console.log('ALL CHALLENGE TESTS PASSED (100% GREEN). EXIT 0.');
    process.exit(0);
  }
})();
