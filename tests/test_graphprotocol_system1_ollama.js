// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// GraphProtocol System-1 Ollama & Auto Decision AI Parity Suite (learned from Omni Music)

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const readRepoFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const {
  DEFAULT_OLLAMA_SYSTEM1_URL,
  DEFAULT_OLLAMA_SYSTEM1_MODEL,
  DEFAULT_OLLAMA_SYSTEM1_TIMEOUT_MS,
  GAP_APPROVAL_PROOF_DOMAIN,
  SYSTEM1_PROVIDERS,
  SYSTEM1_PROVIDER_ALIASES,
  normalizeSystem1Provider,
  normalizeOllamaBaseUrl,
  parseOllamaTagsDecisionModels,
  discoverOllamaDecisionModels,
  isWebMcpPermissionsPolicyAllowed,
  system1Route,
} = require('../app/src/gap_client');

const { GapBrowserServer } = require('../app/src/gap_browser_server');

async function startMockServer(handler) {
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let bodyJson = null;
      try {
        bodyJson = rawBody ? JSON.parse(rawBody) : null;
      } catch (_e) {}
      handler(req, res, { rawBody, bodyJson });
    });
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => srv.close(resolve)),
  };
}

test('Ollama & Auto System-1 constants, URL normalization, and priority sorting', () => {
  assert.equal(DEFAULT_OLLAMA_SYSTEM1_URL, 'http://127.0.0.1:11434');
  assert.equal(DEFAULT_OLLAMA_SYSTEM1_MODEL, 'laya:322m-multilingual-bf16');
  assert.equal(DEFAULT_OLLAMA_SYSTEM1_TIMEOUT_MS, 5000);
  assert.equal(GAP_APPROVAL_PROOF_DOMAIN, 'gap-approval-v2');
  assert.equal(isWebMcpPermissionsPolicyAllowed(null), true);
  assert.equal(isWebMcpPermissionsPolicyAllowed('tools=()'), false);
  assert.equal(isWebMcpPermissionsPolicyAllowed('tools=*, tools=()'), false);
  assert.equal(isWebMcpPermissionsPolicyAllowed(['tools=*', 'tools=()'], 'https://ok.example'), false);
  assert.equal(isWebMcpPermissionsPolicyAllowed('tools=(self "https://ok.example")', 'https://ok.example'), true);
  assert.equal(isWebMcpPermissionsPolicyAllowed('tools=("https://ok.example")', 'https://evil.example'), false);
  assert.equal(isWebMcpPermissionsPolicyAllowed('tools=(unclosed', 'https://ok.example'), false);
  assert.equal(SYSTEM1_PROVIDERS.ollama.endpointPath, '/v1/systemone');
  assert.equal(SYSTEM1_PROVIDERS.ollama.requiresApiKey, false);
  assert.equal(SYSTEM1_PROVIDERS.auto.endpointPath, '/v1/systemone');
  assert.equal(SYSTEM1_PROVIDER_ALIASES.ollama_decision, 'ollama');
  assert.equal(SYSTEM1_PROVIDER_ALIASES.ollama_laya, 'ollama');

  assert.equal(normalizeSystem1Provider('ollama').canonical, 'ollama');
  assert.equal(normalizeSystem1Provider('ollama_laya').canonical, 'ollama');
  assert.equal(normalizeSystem1Provider('auto').canonical, 'auto');

  assert.equal(normalizeOllamaBaseUrl('http://127.0.0.1:11434/api/tags'), 'http://127.0.0.1:11434');
  assert.equal(normalizeOllamaBaseUrl('http://127.0.0.1:11434/v1/systemone/'), 'http://127.0.0.1:11434');
  assert.equal(normalizeOllamaBaseUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434');

  const tagsPayload = {
    models: [
      { name: 'llama3:latest', size: 4000000000, details: { family: 'llama' }, capabilities: ['completion', 'tools'] },
      { name: 'clef:27b-cloud', size: 320, details: { family: '' }, capabilities: ['decision', 'vision'] },
      { name: 'custom-dec:1b', size: 900000000, details: { family: 'bert' }, capabilities: ['decision'] },
      { name: 'tev1:1.5b', size: 1500000000, details: { family: 'qwen' }, capabilities: ['decision'] },
      { name: 'd3:2b-q8_0', size: 3223742935, details: { family: 'qwen35' }, capabilities: ['decision', 'vision'] },
      { name: 'kev:0.8b-q8_0', size: 812429182, details: { family: 'qwen35' }, capabilities: ['decision'] },
      { name: 'laya:322m-multilingual-bf16', size: 658415141, details: { family: 'modern-bert' }, capabilities: ['decision'] },
      { name: 'laya:legacy-no-caps', size: 700000000 },
    ],
  };
  const parsed = parseOllamaTagsDecisionModels(tagsPayload);
  assert.deepEqual(
    parsed.map((m) => m.name),
    [
      'laya:322m-multilingual-bf16',
      'laya:legacy-no-caps',
      'kev:0.8b-q8_0',
      'd3:2b-q8_0',
      'tev1:1.5b',
      'custom-dec:1b',
      'clef:27b-cloud',
    ]
  );
});

test('Live mock Ollama /api/tags discovery and system1Route (ollama & auto)', async () => {
  let lastReq = null;
  const mockOllama = await startMockServer((req, res, { bodyJson }) => {
    if (req.method === 'GET' && req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        models: [
          { name: 'gemma4:e4b', size: 5000000000, capabilities: ['completion'] },
          { name: 'd3:2b-q8_0', size: 3223742935, capabilities: ['decision', 'vision'] },
          { name: 'laya:322m-multilingual-bf16', size: 658415141, capabilities: ['decision'] },
        ],
      }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/systemone') {
      lastReq = bodyJson;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: bodyJson.model,
        answers: {
          route: {
            type: 'choice',
            choice: 'browser_listTabs',
            confidence: 0.91,
            probabilities: {
              browser_listTabs: 0.93,
              browser_navigate: 0.05,
              __gap_sink_none__: 0.02,
            },
          },
        },
        usage: { input_tokens: 18, output_tokens: 0 },
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const disc = await discoverOllamaDecisionModels(`${mockOllama.baseUrl}/api/tags`);
    assert.equal(disc.reachable, true);
    assert.equal(disc.models.length, 2);
    assert.equal(disc.models[0].name, 'laya:322m-multilingual-bf16');

    const candidates = [
      { id: 'browser_listTabs', description: 'List open browser tabs' },
      { id: 'browser_navigate', description: 'Navigate to URL' },
    ];

    const ollamaRes = await system1Route({
      intent: 'show open tabs',
      candidates,
      config: {
        enabled: true,
        provider: 'ollama',
        endpoint: mockOllama.baseUrl,
        model: '',
        timeoutMs: 1200,
      },
    });
    assert.equal(ollamaRes.ok, true);
    assert.equal(ollamaRes.degraded, false);
    assert.equal(ollamaRes.effectiveProvider, 'ollama');
    assert.equal(ollamaRes.model, 'laya:322m-multilingual-bf16');
    assert.equal(ollamaRes.chosen.id, 'browser_listTabs');
    assert.equal(typeof lastReq.state, 'string');
    assert.equal(lastReq.model, 'laya:322m-multilingual-bf16');
    assert.equal(Object.prototype.hasOwnProperty.call(lastReq.questions.route.criteria, '__none_of_the_above__'), false, 'Ollama MUST omit synthetic sink option');

    const autoRes = await system1Route({
      intent: 'list tabs',
      candidates,
      config: {
        enabled: true,
        provider: 'auto',
        endpoint: mockOllama.baseUrl,
        model: '',
        timeoutMs: 1200,
      },
    });
    assert.equal(autoRes.ok, true);
    assert.equal(autoRes.effectiveProvider, 'ollama');
    assert.equal(autoRes.model, 'laya:322m-multilingual-bf16');

    // Auto with unreachable endpoint degrades cleanly to INV-17 BM25 fallback
    const offlineAuto = await system1Route({
      intent: 'list open browser tabs',
      candidates,
      config: {
        enabled: true,
        provider: 'auto',
        endpoint: 'http://127.0.0.1:1',
        timeoutMs: 300,
        offlineBm25Fallback: true,
      },
    });
    assert.equal(offlineAuto.ok, true);
    assert.equal(offlineAuto.degraded, true);
    assert.equal(offlineAuto.effectiveProvider, 'bm25-fallback');
  } finally {
    await mockOllama.close();
  }
});

test('Cross-platform Ollama System-1 contracts (Rust, C++, Preload, WebUI, Staged)', () => {
  const srv = new GapBrowserServer({ hostCallbacks: { listTabs: async () => [] } });
  const ids = (srv.getStatus().system1Capabilities?.providers || []).map((p) => p.id);
  assert.ok(ids.includes('auto'));
  assert.ok(ids.includes('ollama'));

  const runtimeRs = readRepoFile('omni_gap_runtime/src/runtime.rs');
  assert.ok(runtimeRs.includes('"id": "auto"'));
  assert.ok(runtimeRs.includes('"id": "ollama"'));
  assert.ok(runtimeRs.includes('laya:322m-multilingual-bf16'));

  const managerH = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_gap_manager.h');
  const managerCc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_gap_manager.cc');
  const handlerCc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_shell_handler.cc');
  const preloadJs = readRepoFile('app/src/preload.js');
  const omniBridge = readRepoFile('src/brave/components/omni_shell/resources/chrome_omni_bridge.js');
  const html = readRepoFile('app/src/renderer/index.html');
  const stagedHtml = readRepoFile('src/brave/components/omni_shell/resources/staged/index.html');
  const appJs = readRepoFile('app/src/renderer/app.js');
  const stagedJs = readRepoFile('src/brave/components/omni_shell/resources/staged/app.js');

  assert.ok(managerH.includes('void GetSystem1Status'));
  assert.ok(managerCc.includes('ParseOllamaTagsDecisionModels'));
  assert.ok(managerCc.includes('OmniGapManager::GetSystem1Status'));
  assert.ok(managerCc.includes('body.Set("state", state_json)'));
  assert.ok(managerCc.includes('body.Set("input", state_json)'));
  assert.ok(handlerCc.includes('"arc:gap-system1-status"'));
  assert.ok(preloadJs.includes('gapSystem1Status'));
  assert.ok(omniBridge.includes('gapSystem1Status'));

  for (const id of [
    'value="auto"',
    'value="ollama"',
    'settings-gap-s1-live-pill',
    'settings-gap-s1-discovery-hint',
    'btn-settings-gap-s1-check',
    'btn-settings-gap-s1-guide',
    'settings-gap-s1-guide-panel',
    'settings-gap-s1-ollama-chips',
    'settings-gap-s1-model-select',
  ]) {
    assert.ok(html.includes(id), `index.html missing ${id}`);
    assert.ok(stagedHtml.includes(id), `staged index.html missing ${id}`);
  }
  assert.equal(stagedJs, appJs);
});
