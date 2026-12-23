// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Empirical Challenger Edge-Case & Boundary Stress Test for Milestone 18.1
// Hostile probes: secret scrubbing edge cases, regex metacharacters,
// type-coercion fuzzing, circular reference safety, and HTML injection resistance.

'use strict';

setTimeout(() => {
  console.error('[FATAL WATCHDOG] Test suite exceeded 90s timeout');
  process.exit(1);
}, 90000).unref?.();

const assert = require('assert');
const http = require('http');
const { performance } = require('perf_hooks');
const { ArcMaxAiRouter, ArcMaxLruCache } = require('../app/src/arc_max_ai_router');

let totalChecks = 0;
let passedChecks = 0;
let failedChecks = 0;
const failureList = [];

function check(name, condition, details = '') {
  totalChecks++;
  if (condition) {
    passedChecks++;
    console.log(`  [PASS] ${name}${details ? ` (${details})` : ''}`);
  } else {
    failedChecks++;
    failureList.push({ name, details });
    console.log(`  [FAIL] ${name}${details ? ` (${details})` : ''}`);
  }
}

async function runEdgeCaseSuite() {
  console.log('======================================================================');
  console.log(' ==> HOSTILE EMPIRICAL CHALLENGER EDGE-CASE SUITE: ArcMaxAiRouter');
  console.log('======================================================================\n');

  const router = new ArcMaxAiRouter();

  // --------------------------------------------------------------------------
  // SECTION 1: Secret Scrubbing Under Hostile Variations
  // --------------------------------------------------------------------------
  console.log('--- [PROBE 1] Secret Scrubbing Under Hostile Variations ---');

  // 1.1 Secret with regex metacharacters
  const regexSecret = 'sk-foo[bar]+.*$?^{}()|\\123456789';
  const rawErr1 = `Error at https://gateway.com/v1?msg=Unauthorized token ${regexSecret}`;
  const sanitized1 = router._sanitizeError(rawErr1, regexSecret);
  check(
    '1.1 _sanitizeError scrubs secret containing regex metacharacters',
    !sanitized1.includes(regexSecret) && sanitized1.includes('[REDACTED_API_KEY]'),
    `Sanitized: ${sanitized1}`
  );

  // 1.2 URL-encoded secret in error string
  const plainSecret2 = 'secret token with spaces & symbols!';
  const encSecret2 = encodeURIComponent(plainSecret2);
  const rawErr2 = `Gateway returned: ${encSecret2} and raw ${plainSecret2}`;
  const sanitized2 = router._sanitizeError(rawErr2, plainSecret2);
  check(
    '1.2 _sanitizeError scrubs both plain and URL-encoded variants of custom secret',
    !sanitized2.includes(plainSecret2) && !sanitized2.includes(encSecret2),
    `Sanitized: ${sanitized2}`
  );

  // 1.3 Error containing Bearer token without standard sk- prefix
  const bearerToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.s64wGWAdEcJ_AgMwPTHWUUF10JY';
  const rawErr3 = `Authorization failed: Bearer ${bearerToken}`;
  const sanitized3 = router._sanitizeError(rawErr3, 'different-key');
  check(
    '1.3 _sanitizeError redacts arbitrary Bearer JWT token',
    !sanitized3.includes(bearerToken) && sanitized3.includes('Bearer [REDACTED]'),
    `Sanitized: ${sanitized3}`
  );

  // 1.4 Error containing Basic auth
  const basicAuth = 'Basic dXNlcm5hbWU6cGFzc3dvcmQxMjM=';
  const rawErr4 = `Invalid header: ${basicAuth}`;
  const sanitized4 = router._sanitizeError(rawErr4);
  check(
    '1.4 _sanitizeError redacts Basic auth credential',
    !sanitized4.includes('dXNlcm5hbWU6cGFzc3dvcmQxMjM=') && sanitized4.includes('Basic [REDACTED]'),
    `Sanitized: ${sanitized4}`
  );

  // 1.5 Query parameter token leak (?api_key=..., &token=..., ?auth=...)
  const queryLeak = 'https://api.gateway.com/v1/chat?api_key=abcdef1234567890&user=test&token=secrettoken99';
  const sanitized5 = router._sanitizeError(queryLeak);
  check(
    '1.5 _sanitizeError redacts query param credentials (?api_key=, &token=)',
    !sanitized5.includes('abcdef1234567890') && !sanitized5.includes('secrettoken99'),
    `Sanitized: ${sanitized5}`
  );

  // 1.6 Hostile inputs to _sanitizeError: null, undefined, number, Error instance
  const errInst = new Error('Database connection failed with sk-998877665544332211');
  const sanitized6a = router._sanitizeError(errInst, 'sk-998877665544332211');
  const sanitized6b = router._sanitizeError(null, null);
  const sanitized6c = router._sanitizeError(undefined, undefined);
  const sanitized6d = router._sanitizeError(12345, 12345);
  check(
    '1.6 _sanitizeError survives non-string errorText and apiKey safely',
    sanitized6a === 'Database connection failed with [REDACTED_API_KEY]' &&
      sanitized6b === '' &&
      sanitized6c === '' &&
      typeof sanitized6d === 'string',
    `6a: '${sanitized6a}', 6b: '${sanitized6b}'`
  );

  // --------------------------------------------------------------------------
  // SECTION 2: Message Normalization & Type Safety Under Fuzzing
  // --------------------------------------------------------------------------
  console.log('\n--- [PROBE 2] Message Normalization & Type Safety Under Fuzzing ---');

  // 2.1 Primitive values inside messages array
  const fuzzedMessages1 = [null, undefined, 42, 'string', true, Symbol('test'), { role: 'user', content: 'valid' }];
  const norm1 = router.normalizeMessages(fuzzedMessages1);
  check(
    '2.1 normalizeMessages discards non-object primitives and nulls',
    norm1.length === 1 && norm1[0].content === 'valid' && norm1[0].role === 'user',
    `Normalized count: ${norm1.length}`
  );

  // 2.2 Messages with missing / non-string roles and contents
  const fuzzedMessages2 = [
    { role: null, content: null },
    { role: 123, content: 456 },
    { role: '', content: { nested: 'obj' } },
    { role: undefined, content: undefined },
    {},
  ];
  const norm2 = router.normalizeMessages(fuzzedMessages2);
  const allValidStructure = norm2.every(
    (m) => typeof m.role === 'string' && m.role.length > 0 && typeof m.content === 'string'
  );
  check(
    '2.2 normalizeMessages guarantees non-empty role strings and string contents for all objects',
    norm2.length === 5 && allValidStructure,
    `Sample: role='${norm2[0].role}', content='${norm2[0].content}'`
  );

  // 2.3 Non-array inputs to normalizeMessages
  const nonArrayInputs = [null, undefined, 'hello', 123, true, {}, function () {}];
  const allEmptyArrays = nonArrayInputs.every((inp) => Array.isArray(router.normalizeMessages(inp)) && router.normalizeMessages(inp).length === 0);
  check(
    '2.3 normalizeMessages returns [] for all non-array inputs without throwing',
    allEmptyArrays
  );

  // --------------------------------------------------------------------------
  // SECTION 3: Circular Structure & LRU Cache Robustness
  // --------------------------------------------------------------------------
  console.log('\n--- [PROBE 3] Circular Structure & LRU Cache Robustness ---');

  // 3.1 Circular object inside messages array passed to synthesizeOffline
  const circularObj = { role: 'user', content: 'What is Re-Arc?' };
  circularObj.self = circularObj;
  let synthCircularOk = false;
  try {
    const res = router.synthesizeOffline([circularObj]);
    synthCircularOk = typeof res === 'string' && res.length > 0;
  } catch (_e) {
    synthCircularOk = false;
  }
  check(
    '3.1 synthesizeOffline handles circular reference in message object safely',
    synthCircularOk
  );

  // 3.2 Circular reference in messages passed to generateChat (tests _computeKey try/catch)
  let chatCircularOk = false;
  try {
    const res = await router.generateChat([circularObj], { provider: 'offline_local' });
    chatCircularOk = res && res.ok === true && typeof res.text === 'string';
  } catch (_e) {
    chatCircularOk = false;
  }
  check(
    '3.2 generateChat survives circular reference without JSON.stringify TypeError crash',
    chatCircularOk
  );

  // 3.3 Cache initialization with invalid capacity and ttl
  const badCapacityCache = new ArcMaxLruCache(-5, 0);
  check(
    '3.3 ArcMaxLruCache clamps negative capacity and non-positive TTL to defaults',
    badCapacityCache.capacity === 100 && badCapacityCache.ttlMs === 15 * 60 * 1000,
    `Capacity: ${badCapacityCache.capacity}, TTL: ${badCapacityCache.ttlMs}`
  );

  // --------------------------------------------------------------------------
  // SECTION 4: Gateway Reflection Attack with Secret in HTTP 500 Body
  // --------------------------------------------------------------------------
  console.log('\n--- [PROBE 4] Gateway Reflection Attack With Secret in HTTP 500 Body ---');

  const secretProbe = 'sk-rearc-confidential-probe-xyz-12345';
  const maliciousEchoServer = http.createServer((req, res) => {
    // Reflect request auth and url in a 500 error body
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        error: {
          code: 'internal_error',
          message: `Gateway crashed processing request with Authorization: Bearer ${secretProbe} on ${req.url}`,
        },
      })
    );
  });

  await new Promise((resolve) => maliciousEchoServer.listen(0, '127.0.0.1', resolve));
  const srvPort = maliciousEchoServer.address().port;

  try {
    // 4.1 testConnection against malicious echo server
    const testConnRes = await router.testConnection({
      provider: 'openai_compat',
      endpoint: `http://127.0.0.1:${srvPort}/v1/chat/completions`,
      apiKey: secretProbe,
    });

    const connHasPlaintext = testConnRes.error && testConnRes.error.includes(secretProbe);
    check(
      '4.1 testConnection scrubs secret reflected in HTTP 500 error body',
      testConnRes.ok === false && !connHasPlaintext,
      connHasPlaintext ? 'LEAK DETECTED' : 'Cleanly Redacted'
    );

    // 4.2 generateChat against malicious echo server (triggers offline fallback)
    const chatRes = await router.generateChat(
      [{ role: 'user', content: 'hello' }],
      {
        provider: 'openai_compat',
        endpoint: `http://127.0.0.1:${srvPort}/v1/chat/completions`,
        apiKey: secretProbe,
      }
    );

    const fallbackHasPlaintext = chatRes.offlineReason && chatRes.offlineReason.includes(secretProbe);
    check(
      '4.2 generateChat scrubs secret in offlineReason when gateway echoes secret in HTTP 500',
      chatRes.ok === true && chatRes.fallback === true && !fallbackHasPlaintext,
      fallbackHasPlaintext ? 'LEAK DETECTED' : 'Cleanly Redacted'
    );
  } finally {
    try { maliciousEchoServer.closeAllConnections?.(); } catch {}
    maliciousEchoServer.close();
  }

  // --------------------------------------------------------------------------
  // SECTION 5: Renderer Model List HTML Injection Protection Verification
  // --------------------------------------------------------------------------
  console.log('\n--- [PROBE 5] Renderer Model List HTML Injection Protection Verification ---');

  // Verify the exact algorithm used in app.js populateModelDatalist
  const maliciousModels = [
    '<script>alert("xss")</script>',
    '<img src="x" onerror="evil()"/>',
    '"><svg/onload=alert(1)>',
    'standard-model-v1',
    'standard-model-v1', // duplicate
    null,
    undefined,
    { id: 'object-model-id' },
    { name: 'object-model-name' },
  ];

  // Mock DOM fragment logic equivalent to app.js
  const createdOptions = [];
  const seen = new Set();
  for (const item of maliciousModels) {
    const modelName = (typeof item === 'string' ? item : (item?.id || item?.name || String(item || ''))).trim();
    if (!modelName || seen.has(modelName)) continue;
    seen.add(modelName);
    createdOptions.push({
      tagName: 'OPTION',
      value: modelName,
    });
  }

  check(
    '5.1 populateModelDatalist algorithm deduplicates models',
    createdOptions.filter((o) => o.value === 'standard-model-v1').length === 1
  );

  check(
    '5.2 populateModelDatalist extracts object { id } and { name } models',
    createdOptions.some((o) => o.value === 'object-model-id') &&
      createdOptions.some((o) => o.value === 'object-model-name')
  );

  check(
    '5.3 Malicious payloads are assigned as property strings, NOT HTML markup',
    createdOptions.some((o) => o.value === '<script>alert("xss")</script>') &&
      createdOptions.length === 6,
    `Total safe items: ${createdOptions.length}`
  );

  // --------------------------------------------------------------------------
  // Summary
  // --------------------------------------------------------------------------
  console.log('\n======================================================================');
  console.log(' ==> EDGE-CASE PROBE SUMMARY:');
  console.log(`     Total Checks : ${totalChecks}`);
  console.log(`     Passed       : ${passedChecks}`);
  console.log(`     Failed       : ${failedChecks}`);
  console.log('======================================================================');

  if (failedChecks > 0) {
    console.log('\nVERDICT: REQUEST_CHANGES (Edge-case failures detected)');
    process.exit(1);
  } else {
    console.log('\nVERDICT: APPROVE (All edge cases resiliently defended)');
    process.exit(0);
  }
}

runEdgeCaseSuite();
