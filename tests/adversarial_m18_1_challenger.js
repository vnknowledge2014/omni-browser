// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Adversarial Empirical Challenger Test Harness for Milestone 18.1
// Focus: Secret Protection, Malformed Inputs Resilience, Latency Measurement Accuracy, and Timeout Clamping.

'use strict';

setTimeout(() => {
  console.error('[FATAL WATCHDOG] Test suite exceeded 90s timeout');
  process.exit(1);
}, 90000).unref?.();

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');
const { performance } = require('perf_hooks');

const { ArcMaxAiRouter, ArcMaxLruCache } = require('../app/src/arc_max_ai_router');

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;
const failureDetails = [];

function recordResult(testName, passed, details = '') {
  totalTests += 1;
  if (passed) {
    passedTests += 1;
    console.log(`  [PASS] ${testName}${details ? ` (${details})` : ''}`);
  } else {
    failedTests += 1;
    failureDetails.push({ testName, details });
    console.log(`  [FAIL] ${testName}${details ? ` (${details})` : ''}`);
  }
}

// ----------------------------------------------------------------------------
// Replicated Production Secret Security Logic from app/src/main.js
// ----------------------------------------------------------------------------

function getFallbackKeystoreKey(userDataDir) {
  const keyPath = path.join(userDataDir, '.rearc_keystore.bin');
  try {
    if (fs.existsSync(keyPath)) {
      const buf = fs.readFileSync(keyPath);
      if (buf.length === 32) return buf;
    }
  } catch (_err) {}
  const fresh = crypto.randomBytes(32);
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(keyPath, fresh, { mode: 0o600 });
  } catch (_err) {}
  return fresh;
}

function wipeSecretBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  buf.fill(0);
  return true;
}

function encryptSecretForDisk(plainSecret, userDataDir) {
  const text = String(plainSecret || '').trim();
  if (!text) return null;
  const key = getFallbackKeystoreKey(userDataDir);
  const plainBuf = Buffer.from(text, 'utf8');
  let iv = null;
  let enc = null;
  let tag = null;
  try {
    iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    enc = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
    tag = cipher.getAuthTag();
    return {
      scheme: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      payload: enc.toString('base64'),
    };
  } finally {
    wipeSecretBuffer(key);
    wipeSecretBuffer(plainBuf);
    if (iv) wipeSecretBuffer(iv);
    if (enc) wipeSecretBuffer(enc);
    if (tag) wipeSecretBuffer(tag);
  }
}

function decryptSecretFromDisk(envelope, userDataDir) {
  if (!envelope || typeof envelope !== 'object' || !envelope.payload) return '';
  if (envelope.scheme === 'aes-256-gcm') {
    const key = getFallbackKeystoreKey(userDataDir);
    let ivBuf = null;
    let tagBuf = null;
    let cipherBuf = null;
    let dec = null;
    try {
      ivBuf = Buffer.from(envelope.iv, 'base64');
      tagBuf = Buffer.from(envelope.tag, 'base64');
      cipherBuf = Buffer.from(envelope.payload, 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, ivBuf);
      decipher.setAuthTag(tagBuf);
      dec = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
      return dec.toString('utf8');
    } finally {
      wipeSecretBuffer(key);
      if (ivBuf) wipeSecretBuffer(ivBuf);
      if (tagBuf) wipeSecretBuffer(tagBuf);
      if (cipherBuf) wipeSecretBuffer(cipherBuf);
      if (dec) wipeSecretBuffer(dec);
    }
  }
  return '';
}

function sanitizeStateSecretsInPlace(stateObj, userDataDir) {
  if (!stateObj || typeof stateObj !== 'object') return stateObj;
  if (stateObj.arcMax && typeof stateObj.arcMax === 'object') {
    const rawKey = String(stateObj.arcMax.apiKey || '').trim();
    if (rawKey && rawKey !== '__ENCRYPTED__') {
      stateObj.arcMax.apiKeyEncrypted = encryptSecretForDisk(rawKey, userDataDir);
      stateObj.arcMax.hasApiKey = true;
      stateObj.arcMax.apiKey = '';
    } else if (rawKey === '__ENCRYPTED__') {
      stateObj.arcMax.apiKey = '';
      stateObj.arcMax.hasApiKey = Boolean(stateObj.arcMax.apiKeyEncrypted);
    } else if (stateObj.arcMax.clearApiKey === true) {
      delete stateObj.arcMax.apiKeyEncrypted;
      delete stateObj.arcMax.clearApiKey;
      stateObj.arcMax.hasApiKey = false;
      stateObj.arcMax.apiKey = '';
    } else {
      stateObj.arcMax.hasApiKey = Boolean(stateObj.arcMax.apiKeyEncrypted);
      stateObj.arcMax.apiKey = '';
    }
  }
  return stateObj;
}

function buildRendererSafeStateClone(state) {
  const clone = JSON.parse(JSON.stringify(state || {}));
  if (clone.arcMax && typeof clone.arcMax === 'object') {
    clone.arcMax.hasApiKey = Boolean(state?.arcMax?.apiKeyEncrypted || state?.arcMax?.hasApiKey);
    clone.arcMax.apiKey = '';
    delete clone.arcMax.apiKeyEncrypted;
  }
  return clone;
}

// ----------------------------------------------------------------------------
// Test Suites
// ----------------------------------------------------------------------------

async function runSuite1_SecretSecurity() {
  console.log('\n--- SUITE 1: Secret Security & Zero Plaintext Leakage ---');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rearc-challenger-secret-'));
  const testSecret = 'sk-rearc-adversarial-secret-alpha-998877665544332211';

  try {
    // 1.1 In-place sanitization removes plaintext apiKey
    const state = {
      arcMax: {
        provider: 'openai_compat',
        model: 'openai/gpt-4o-mini',
        apiKey: testSecret,
      },
    };
    sanitizeStateSecretsInPlace(state, tmpDir);

    recordResult(
      '1.1 sanitizeStateSecretsInPlace zeroes plaintext apiKey property',
      state.arcMax.apiKey === '',
      `state.arcMax.apiKey is '${state.arcMax.apiKey}'`
    );

    recordResult(
      '1.2 sanitizeStateSecretsInPlace sets hasApiKey to true',
      state.arcMax.hasApiKey === true
    );

    recordResult(
      '1.3 sanitizeStateSecretsInPlace generates aes-256-gcm envelope',
      state.arcMax.apiKeyEncrypted &&
        state.arcMax.apiKeyEncrypted.scheme === 'aes-256-gcm' &&
        typeof state.arcMax.apiKeyEncrypted.payload === 'string'
    );

    // 1.4 Serialized disk state contains zero plaintext secret
    const diskJson = JSON.stringify(state);
    recordResult(
      '1.4 Serialized disk JSON does NOT contain plaintext secret key',
      !diskJson.includes(testSecret),
      `Found plaintext in JSON: ${diskJson.includes(testSecret)}`
    );

    // 1.5 Decryption roundtrip fidelity
    const recovered = decryptSecretFromDisk(state.arcMax.apiKeyEncrypted, tmpDir);
    recordResult(
      '1.5 Keystore encryption roundtrip fidelity matches original secret',
      recovered === testSecret,
      `Recovered: ${recovered.slice(0, 8)}...`
    );

    // 1.6 Renderer Safe State Clone guarantees
    const rendererClone = buildRendererSafeStateClone(state);
    recordResult(
      '1.6 buildRendererSafeStateClone strips apiKeyEncrypted entirely',
      !('apiKeyEncrypted' in rendererClone.arcMax) && rendererClone.arcMax.apiKeyEncrypted === undefined
    );
    recordResult(
      '1.7 buildRendererSafeStateClone guarantees empty apiKey string',
      rendererClone.arcMax.apiKey === ''
    );
    recordResult(
      '1.8 buildRendererSafeStateClone preserves hasApiKey boolean indicator',
      rendererClone.arcMax.hasApiKey === true
    );

    // 1.9 Secret buffer zeroization
    const buf = Buffer.from(testSecret, 'utf8');
    const wipeOk = wipeSecretBuffer(buf);
    const allZeroes = buf.every((b) => b === 0);
    recordResult(
      '1.9 wipeSecretBuffer completely zeroes all bytes in buffer',
      wipeOk && allZeroes,
      `All zero: ${allZeroes}`
    );

    // 1.10 Adversarial reflection attack: does error reporting scrub echoed secrets?
    const echoServer = http.createServer((req, res) => {
      const auth = req.headers['authorization'] || '';
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Unauthorized token provided: ${auth}` } }));
    });

    await new Promise((resolve) => echoServer.listen(0, '127.0.0.1', resolve));
    const port = echoServer.address().port;
    const router = new ArcMaxAiRouter();

    const connRes = await router.testConnection({
      provider: 'openai_compat',
      endpoint: `http://127.0.0.1:${port}/v1/chat/completions`,
      apiKey: testSecret,
    });

    const errorLeaksKey = connRes.error && connRes.error.includes(testSecret);
    recordResult(
      '1.10 testConnection scrubs reflected plaintext API key from error message',
      !errorLeaksKey,
      errorLeaksKey ? `LEAK DETECTED: Error message contains secret '${testSecret}'` : 'Scrubbed'
    );

    try { echoServer.closeAllConnections?.(); } catch {}
    echoServer.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runSuite2_MalformedInputs() {
  console.log('\n--- SUITE 2: Malformed Inputs & Boundary Stress ---');
  const router = new ArcMaxAiRouter();

  // 2.1 synthesizeOffline(null)
  let synthNullOk = false;
  try {
    const res = router.synthesizeOffline(null);
    synthNullOk = typeof res === 'string';
  } catch (err) {
    synthNullOk = false;
  }
  recordResult(
    '2.1 synthesizeOffline(null) handles null gracefully without throwing TypeError',
    synthNullOk,
    synthNullOk ? 'Safe' : 'THREW TypeError: messages is not iterable'
  );

  // 2.2 generateChat(null, { provider: 'offline_local' })
  let chatNullMsgOk = false;
  try {
    const res = await router.generateChat(null, { provider: 'offline_local' });
    chatNullMsgOk = res && res.ok === true;
  } catch (err) {
    chatNullMsgOk = false;
  }
  recordResult(
    '2.2 generateChat(null, options) handles null messages without throwing TypeError',
    chatNullMsgOk,
    chatNullMsgOk ? 'Safe' : 'THREW TypeError: messages is not iterable'
  );

  // 2.3 generateChat([], null)
  let chatNullOptOk = false;
  try {
    const res = await router.generateChat([], null);
    chatNullOptOk = res && res.ok === true;
  } catch (err) {
    chatNullOptOk = false;
  }
  recordResult(
    '2.3 generateChat(messages, null) handles null options without throwing TypeError',
    chatNullOptOk,
    chatNullOptOk ? 'Safe' : 'THREW TypeError: Cannot read properties of null'
  );

  // 2.4 testConnection(null)
  let testConnNullOk = false;
  try {
    const res = await router.testConnection(null);
    testConnNullOk = res && typeof res.ok === 'boolean';
  } catch (err) {
    testConnNullOk = false;
  }
  recordResult(
    '2.4 testConnection(null) handles null config without throwing TypeError',
    testConnNullOk,
    testConnNullOk ? 'Safe' : 'THREW TypeError: Cannot read properties of null'
  );

  // 2.5 listModels(null)
  let listModelsNullOk = false;
  try {
    const res = await router.listModels(null);
    listModelsNullOk = res && typeof res.ok === 'boolean';
  } catch (err) {
    listModelsNullOk = false;
  }
  recordResult(
    '2.5 listModels(null) handles null config without throwing TypeError',
    listModelsNullOk,
    listModelsNullOk ? 'Safe' : 'THREW TypeError: Cannot read properties of null'
  );

  // 2.6 generateChat([null])
  let chatArrayNullOk = false;
  try {
    const res = await router.generateChat([null], { provider: 'offline_local' });
    chatArrayNullOk = res && res.ok === true;
  } catch (err) {
    chatArrayNullOk = false;
  }
  recordResult(
    '2.6 generateChat([null]) handles array with null elements safely',
    chatArrayNullOk,
    chatArrayNullOk ? 'Safe' : 'THREW TypeError: Cannot read properties of null (reading role)'
  );

  // 2.7 Massive prompt text (150,000 chars)
  const hugeText = 'Re-Arc browser brings high performance native tab architecture. '.repeat(2500);
  const t0 = performance.now();
  const synthRes = router.synthesizeOffline([
    { role: 'user', content: `Context: ${hugeText}\nQuestion: What is Re-Arc?` },
  ]);
  const dur = performance.now() - t0;
  recordResult(
    '2.7 Massive text (160k chars) in synthesizeOffline completes under 200ms without ReDoS',
    dur < 200 && typeof synthRes === 'string',
    `Duration: ${dur.toFixed(2)}ms, result length: ${synthRes.length}`
  );

  // 2.8 Invalid URL handling in testConnection & generateChat
  const badUrlRes = await router.testConnection({
    provider: 'ollama_local',
    endpoint: 'not_a_valid_url',
  });
  recordResult(
    '2.8 testConnection with invalid URL returns error object without unhandled rejection',
    badUrlRes && badUrlRes.ok === false && typeof badUrlRes.error === 'string'
  );

  const badUrlChat = await router.generateChat(
    [{ role: 'user', content: 'test query' }],
    { provider: 'ollama_local', endpoint: 'not_a_valid_url' }
  );
  recordResult(
    '2.9 generateChat with invalid URL activates graceful offline fallback',
    badUrlChat && badUrlChat.ok === true && badUrlChat.fallback === true
  );

  // 2.10 ECONNREFUSED handling
  const connRefusedRes = await router.testConnection({
    provider: 'ollama_local',
    endpoint: 'http://127.0.0.1:59998',
  });
  recordResult(
    '2.10 testConnection on closed port (ECONNREFUSED) returns clean failure response',
    connRefusedRes && connRefusedRes.ok === false && typeof connRefusedRes.latencyMs === 'number'
  );

  // 2.11 LRU Cache capacity eviction
  const cache = new ArcMaxLruCache(3, 100000);
  cache.set('p', 'm', 'k1', 'e', 0.2, 'val1');
  cache.set('p', 'm', 'k2', 'e', 0.2, 'val2');
  cache.set('p', 'm', 'k3', 'e', 0.2, 'val3');
  // Access k1 to make k2 the oldest
  cache.get('p', 'm', 'k1', 'e', 0.2);
  cache.set('p', 'm', 'k4', 'e', 0.2, 'val4');

  recordResult(
    '2.11 ArcMaxLruCache evicts oldest unaccessed entry (k2) on capacity overflow',
    cache.get('p', 'm', 'k2', 'e', 0.2) === null &&
      cache.get('p', 'm', 'k1', 'e', 0.2) === 'val1' &&
      cache.get('p', 'm', 'k4', 'e', 0.2) === 'val4'
  );

  // 2.12 LRU Cache TTL expiration
  const shortTtlCache = new ArcMaxLruCache(3, 40);
  shortTtlCache.set('p', 'm', 'temp', 'e', 0.2, 'temp-val');
  await new Promise((r) => setTimeout(r, 60));
  recordResult(
    '2.12 ArcMaxLruCache purges entry after TTL expiration',
    shortTtlCache.get('p', 'm', 'temp', 'e', 0.2) === null
  );

  // 2.13 clearCache operation
  cache.set('p', 'm', 'k5', 'e', 0.2, 'val5');
  const clearRes = router.clearCache();
  recordResult(
    '2.13 clearCache flushes all cached entries and returns count',
    clearRes && clearRes.ok === true && typeof clearRes.clearedCount === 'number'
  );
}

async function runSuite3_LatencyAccuracy() {
  console.log('\n--- SUITE 3: Latency Measurement Accuracy & Timeouts ---');

  const router = new ArcMaxAiRouter();

  const mockServer = http.createServer((req, res) => {
    let delayMs = 100;
    if (req.url.includes('delay=')) {
      const match = req.url.match(/delay=(\d+)/);
      if (match) delayMs = parseInt(match[1], 10);
    }

    setTimeout(() => {
      if (req.url.startsWith('/api/tags')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'llama3.2' }] }));
      } else if (req.url.startsWith('/v1/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'openai/gpt-4o-mini' }] }));
      } else if (req.url.startsWith('/v1/messages')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ content: [{ text: 'pong' }] }));
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    }, delayMs);
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const port = mockServer.address().port;

  try {
    // 3.1 Ollama probe with 100ms artificial delay
    const ollamaRes = await router.testConnection({
      provider: 'ollama_local',
      endpoint: `http://127.0.0.1:${port}/api/tags?delay=100`,
    });
    const ollamaAccurate = ollamaRes.ok && ollamaRes.latencyMs >= 95 && ollamaRes.latencyMs <= 170;
    recordResult(
      '3.1 testConnection accurately measures Ollama latency within ±35ms',
      ollamaAccurate,
      `Reported: ${ollamaRes.latencyMs}ms for 100ms delay`
    );

    // 3.2 OpenAI probe with 120ms artificial delay
    const openaiRes = await router.testConnection({
      provider: 'openai_compat',
      endpoint: `http://127.0.0.1:${port}/v1/models?delay=120`,
    });
    // In openai_compat, endpoint.split('/v1/')[0] strips query params so default 100ms applies
    const openaiAccurate = openaiRes.ok && openaiRes.latencyMs >= 90 && openaiRes.latencyMs <= 160;
    recordResult(
      '3.2 testConnection accurately measures OpenAI-compatible roundtrip latency',
      openaiAccurate,
      `Reported: ${openaiRes.latencyMs}ms`
    );

    // 3.3 Anthropic probe with 75ms artificial delay
    const anthropicRes = await router.testConnection({
      provider: 'anthropic',
      endpoint: `http://127.0.0.1:${port}/v1/messages?delay=75`,
    });
    const anthropicAccurate = anthropicRes.ok && anthropicRes.latencyMs >= 70 && anthropicRes.latencyMs <= 140;
    recordResult(
      '3.3 testConnection accurately measures Anthropic roundtrip latency',
      anthropicAccurate,
      `Reported: ${anthropicRes.latencyMs}ms for 75ms delay`
    );

    // 3.4 Offline local instantaneous latency (1ms)
    const offlineRes = await router.testConnection({ provider: 'offline_local' });
    recordResult(
      '3.4 testConnection for offline_local reports immediate near-zero latency (<= 5ms)',
      offlineRes.ok && offlineRes.latencyMs <= 5,
      `Reported: ${offlineRes.latencyMs}ms`
    );
  } finally {
    try { mockServer.closeAllConnections?.(); } catch {}
    mockServer.close();
  }

  // 3.5 Timeout accuracy on hanging connection
  const hangingServer = http.createServer((_req, _res) => {
    // Intentionally never responds
  });
  await new Promise((resolve) => hangingServer.listen(0, '127.0.0.1', resolve));
  const hangPort = hangingServer.address().port;

  try {
    const tStart = performance.now();
    const hangRes = await router.testConnection({
      provider: 'ollama_local',
      endpoint: `http://127.0.0.1:${hangPort}`,
      timeoutMs: 2500,
    });
    const hangDur = performance.now() - tStart;
    const timeoutAccurate =
      hangRes.ok === false &&
      hangRes.error &&
      hangRes.error.includes('2500ms') &&
      hangDur >= 2400 &&
      hangDur <= 2800;

    recordResult(
      '3.5 testConnection aborts within ±15% of configured 2500ms timeout',
      timeoutAccurate,
      `Duration: ${hangDur.toFixed(1)}ms, Error: '${hangRes.error}'`
    );

    // 3.6 Timeout clamping enforcement: sub-2000ms clamped to 2000ms
    const tClampStart = performance.now();
    const clampRes = await router.testConnection({
      provider: 'ollama_local',
      endpoint: `http://127.0.0.1:${hangPort}`,
      timeoutMs: 300, // Should be clamped to 2000ms
    });
    const clampDur = performance.now() - tClampStart;
    const clampAccurate =
      clampRes.ok === false &&
      clampRes.error &&
      clampRes.error.includes('2000ms') &&
      clampDur >= 1900 &&
      clampDur <= 2300;

    recordResult(
      '3.6 testConnection clamps minimum timeout from 300ms to 2000ms',
      clampAccurate,
      `Duration: ${clampDur.toFixed(1)}ms, Error: '${clampRes.error}'`
    );
  } finally {
    try { hangingServer.closeAllConnections?.(); } catch {}
    hangingServer.close();
  }
}

async function runSuite4_SettingsUiAndClamping() {
  console.log('\n--- SUITE 4: Settings UI Auto-Population & Timeout Clamping ---');

  const router = new ArcMaxAiRouter();

  // 4.1 UI and router provider defaults match
  const providers = [
    { p: 'offline_local', endpoint: 'local://offline-synthesis', model: 'offline-synthesis' },
    { p: 'ollama_local', endpoint: 'http://localhost:11434', model: 'llama3.2' },
    { p: 'ollama_cloud', endpoint: 'https://ollama.com', model: 'llama3.2' },
    { p: 'openai_compat', endpoint: 'https://openrouter.ai/api/v1/chat/completions', model: 'openai/gpt-4o-mini' },
    { p: 'anthropic', endpoint: 'https://api.anthropic.com/v1/messages', model: 'claude-3-5-sonnet-20241022' },
  ];

  for (const item of providers) {
    const defaultEndpoint = router.getDefaultEndpoint(item.p);
    const defaultModel = router.getDefaultModel(item.p);
    const matches = defaultEndpoint === item.endpoint && defaultModel === item.model;
    recordResult(
      `4.1 Default config parity for '${item.p}'`,
      matches,
      `Endpoint: ${defaultEndpoint}, Model: ${defaultModel}`
    );
  }

  // 4.2 Provider normalization robustness
  const aliases = [
    { input: 'ollama', expected: 'ollama_local' },
    { input: 'OLLAMA_LOCAL', expected: 'ollama_local' },
    { input: 'ollama_cloud', expected: 'ollama_cloud' },
    { input: 'openai', expected: 'openai_compat' },
    { input: 'openrouter', expected: 'openai_compat' },
    { input: 'litellm', expected: 'openai_compat' },
    { input: '9router', expected: 'openai_compat' },
    { input: 'vllm', expected: 'openai_compat' },
    { input: 'lmstudio', expected: 'openai_compat' },
    { input: 'anthropic', expected: 'anthropic' },
    { input: 'claude', expected: 'anthropic' },
    { input: 'unknown_vendor', expected: 'offline_local' },
    { input: '', expected: 'offline_local' },
    { input: null, expected: 'offline_local' },
  ];

  for (const item of aliases) {
    const normalized = router.normalizeProvider(item.input);
    recordResult(
      `4.2 normalizeProvider('${item.input}') -> '${item.expected}'`,
      normalized === item.expected,
      `Got '${normalized}'`
    );
  }

  // 4.3 Timeout clamping values
  const clampingCases = [
    { in: 1000, expected: 2000 },
    { in: 2000, expected: 2000 },
    { in: 15000, expected: 15000 },
    { in: 60000, expected: 60000 },
    { in: 99999, expected: 60000 },
    { in: -500, expected: 10000 },
    { in: 0, expected: 10000 },
    { in: NaN, expected: 10000 },
    { in: Infinity, expected: 60000 },
    { in: 'invalid', expected: 10000 },
  ];

  for (const c of clampingCases) {
    const clamped = router.clampTimeout(c.in);
    recordResult(
      `4.3 clampTimeout(${c.in}) -> ${c.expected}`,
      clamped === c.expected,
      `Got ${clamped}`
    );
  }
}

// ----------------------------------------------------------------------------
// Main Execution
// ----------------------------------------------------------------------------

async function main() {
  console.log('================================================================');
  console.log('ADVERSARIAL EMPIRICAL CHALLENGER: MILESTONE 18.1');
  console.log('Target: Settings UI, IPC & Secret Protection Verification');
  console.log('================================================================');

  const startAll = performance.now();

  try {
    await runSuite1_SecretSecurity();
    await runSuite2_MalformedInputs();
    await runSuite3_LatencyAccuracy();
    await runSuite4_SettingsUiAndClamping();
  } catch (fatalErr) {
    console.error('\n[FATAL RUNTIME ERROR]:', fatalErr);
    process.exit(2);
  }

  const elapsedTotal = performance.now() - startAll;

  console.log('\n================================================================');
  console.log('CHALLENGER VERIFICATION SUMMARY:');
  console.log(`Total Scenarios Tested : ${totalTests}`);
  console.log(`Passed                 : ${passedTests}`);
  console.log(`Failed                 : ${failedTests}`);
  console.log(`Execution Time         : ${elapsedTotal.toFixed(2)}ms`);
  console.log('================================================================');

  if (failureDetails.length > 0) {
    console.log('\nCONFIRMED ADVERSARIAL VULNERABILITIES & FAILURE MODES:');
    for (const [idx, fail] of failureDetails.entries()) {
      console.log(`  ${idx + 1}. ${fail.testName}`);
      if (fail.details) console.log(`     Details: ${fail.details}`);
    }
    console.log('\nADVERSARIAL VERDICT: REQUEST_CHANGES');
    process.exit(1);
  } else {
    console.log('\nADVERSARIAL VERDICT: APPROVE');
    process.exit(0);
  }
}

main();
