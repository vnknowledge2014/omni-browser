// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Native GraphProtocol (GAP v1.4.1 / Milestone M18 System-1 Decision Models v2) Suite

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const readRepoFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const {
  GAP_PROTOCOL_VERSION,
  LAYA_SERVE_VEGA_MAX_LEN,
  SYSTEM1_PQC_TLS_MODES,
  SYSTEM1_PROVIDERS,
  normalizeSystem1Provider,
  system1Route,
} = require('../app/src/gap_client');

const { GapSidecarBridge } = require('../app/src/gap_sidecar_bridge');
const { GapBrowserServer } = require('../app/src/gap_browser_server');

async function startMockJsonServer(handler) {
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

test('GAP v1.4.1 M18 System-1 v2 constants & provider normalization', () => {
  assert.equal(GAP_PROTOCOL_VERSION, '2.2.0');
  assert.equal(LAYA_SERVE_VEGA_MAX_LEN, 73728);
  assert.deepEqual(SYSTEM1_PQC_TLS_MODES, [
    'hybrid_preferred',
    'hybrid_strict',
    'classical_only',
  ]);
  assert.equal(SYSTEM1_PROVIDERS.laya_serve.endpointPath, '/v1/systemone');
  assert.equal(SYSTEM1_PROVIDERS.receptron_laya.endpointPath, '/systemOne');
  assert.equal(SYSTEM1_PROVIDERS.jev_lts.defaultModel, 'jev-1.16.0');
  assert.equal(SYSTEM1_PROVIDERS.gemini_decisions.defaultModel, 'gemini-decision-2');

  assert.equal(normalizeSystem1Provider('laya').canonical, 'receptron_laya');
  assert.equal(normalizeSystem1Provider('laya').endpointPath, '/systemOne');
  assert.equal(normalizeSystem1Provider('laya_vega').canonical, 'laya_serve');
  assert.equal(normalizeSystem1Provider('jev_ltsafe').canonical, 'jev_lts');
  assert.equal(normalizeSystem1Provider('gemini_decision_2').canonical, 'gemini_decisions');
});

test('system1Route (GAP v1.4.1 M18): laya_serve Vega-U, jev_lts, gemini_decisions & receptron_laya', async () => {
  const candidates = [
    { id: 'browser_listTabs', name: 'browser_listTabs', description: 'List open browser tabs' },
    { id: 'browser_getSplitState', name: 'browser_getSplitState', description: 'Inspect split view pane layout' },
  ];

  let layaCall = 0;
  const layaServeSrv = await startMockJsonServer((req, res, { bodyJson }) => {
    layaCall += 1;
    assert.equal(req.url, '/v1/systemone');
    assert.equal(req.headers.authorization, undefined);
    assert.equal(bodyJson.model, 'vega');
    assert.equal(bodyJson.min_confidence, 0.7);
    assert.equal(bodyJson.max_len, 73728);
    assert.ok(typeof bodyJson.state === 'string');

    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (layaCall === 1) {
      res.end(
        JSON.stringify({
          model: 'vega',
          routing: { model: 'nandakishorm/vega-U' },
          usage: { input_tokens: 42, output_tokens: 0, truncated: true, state_tokens_dropped: 12 },
          answers: {
            route: {
              answer_confidence: 0.94,
              confidence: 0.31,
              abstain: false,
              unbound: true, // Informational OOD flag MUST NOT override CONFIDENT
              abstention: 'passed',
              prediction_set: ['browser_getSplitState'],
              probabilities: {
                browser_listTabs: 0.04,
                browser_getSplitState: 0.95,
                __gap_sink_none__: 0.01,
              },
            },
          },
        })
      );
      return;
    }

    // Call 2: provider-side conformal abstention overrides outcome
    res.end(
      JSON.stringify({
        model: 'vega',
        routing: { model: 'nandakishorm/vega-U' },
        answers: {
          route: {
            answer_confidence: 0.41,
            abstain: true,
            abstention: 'abstained',
            route_reason: 'CONFORMAL_SET_EXCEEDED_THRESHOLD',
            probabilities: {
              browser_listTabs: 0.09,
              browser_getSplitState: 0.90,
              __gap_sink_none__: 0.01,
            },
          },
        },
      })
    );
  });

  const jevLtsSrv = await startMockJsonServer((req, res, { bodyJson }) => {
    assert.equal(req.url, '/v1/systemone');
    assert.equal(req.headers.authorization, 'Bearer jev-lts-tok');
    assert.equal(bodyJson.model, 'jev-1.16.0');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        model: 'jev-1.16.0',
        answers: {
          route: {
            probabilities: {
              browser_listTabs: 0.92,
              browser_getSplitState: 0.06,
              __gap_sink_none__: 0.02,
            },
          },
        },
      })
    );
  });

  const gemV2Srv = await startMockJsonServer((req, res, { bodyJson }) => {
    assert.equal(req.url, '/v1beta/decisions');
    assert.equal(req.headers['x-goog-api-key'], 'gem-v2-key');
    assert.equal(bodyJson.model, 'gemini-decision-2');
    assert.ok(typeof bodyJson.input === 'string');
    assert.equal(bodyJson.state, undefined);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        model: 'gemini-decision-2',
        answers: {
          route: {
            probabilities: {
              browser_listTabs: 0.06,
              browser_getSplitState: 0.91,
              __gap_sink_none__: 0.03,
            },
          },
        },
      })
    );
  });

  const receptronSrv = await startMockJsonServer((req, res, { bodyJson }) => {
    assert.equal(req.url, '/systemOne');
    assert.equal(bodyJson.model, 'convaiinnovations/laya');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        answers: {
          route: {
            probabilities: {
              browser_listTabs: 0.89,
              browser_getSplitState: 0.09,
              __gap_sink_none__: 0.02,
            },
          },
        },
      })
    );
  });

  try {
    const rVega = await system1Route({
      intent: 'inspect split panes',
      candidates,
      config: {
        enabled: true,
        provider: 'laya_serve',
        model: 'vega',
        endpoint: layaServeSrv.baseUrl,
        minConfidence: 0.7,
        maxLen: 73728,
        confidenceThreshold: 0.6,
      },
    });
    assert.equal(rVega.ok, true);
    assert.equal(rVega.outcome, 'CONFIDENT');
    assert.equal(rVega.chosen.id, 'browser_getSplitState');
    assert.equal(rVega.canonicalProvider, 'laya_serve');
    assert.equal(rVega.routingModel, 'nandakishorm/vega-U');
    assert.equal(rVega.answerConfidence, 0.94);
    assert.equal(rVega.unbound, true);
    assert.equal(rVega.truncated, true);
    assert.equal(rVega.stateTokensDropped, 12);
    assert.deepEqual(rVega.predictionSet, ['browser_getSplitState']);

    const rVegaAbstain = await system1Route({
      intent: 'ambiguous request',
      candidates,
      config: {
        enabled: true,
        provider: 'laya_serve',
        model: 'vega',
        endpoint: layaServeSrv.baseUrl,
        minConfidence: 0.7,
        maxLen: 73728,
        confidenceThreshold: 0.6,
      },
    });
    assert.equal(rVegaAbstain.outcome, 'ABSTAINED');
    assert.equal(rVegaAbstain.chosen, null);
    assert.equal(rVegaAbstain.abstain, true);
    assert.equal(rVegaAbstain.reason, 'CONFORMAL_SET_EXCEEDED_THRESHOLD');

    const rJevLts = await system1Route({
      intent: 'list open tabs',
      candidates,
      config: {
        enabled: true,
        provider: 'jev_lts',
        endpoint: jevLtsSrv.baseUrl,
        apiKey: 'jev-lts-tok',
        confidenceThreshold: 0.6,
      },
    });
    assert.equal(rJevLts.outcome, 'CONFIDENT');
    assert.equal(rJevLts.chosen.id, 'browser_listTabs');
    assert.equal(rJevLts.model, 'jev-1.16.0');

    const rGemV2 = await system1Route({
      intent: 'inspect split panes',
      candidates,
      config: {
        enabled: true,
        provider: 'gemini_decisions',
        endpoint: gemV2Srv.baseUrl,
        apiKey: 'gem-v2-key',
        confidenceThreshold: 0.6,
      },
    });
    assert.equal(rGemV2.outcome, 'CONFIDENT');
    assert.equal(rGemV2.chosen.id, 'browser_getSplitState');
    assert.equal(rGemV2.model, 'gemini-decision-2');

    const rRec = await system1Route({
      intent: 'list tabs',
      candidates,
      config: {
        enabled: true,
        provider: 'receptron_laya',
        endpoint: receptronSrv.baseUrl,
        confidenceThreshold: 0.6,
      },
    });
    assert.equal(rRec.outcome, 'CONFIDENT');
    assert.equal(rRec.chosen.id, 'browser_listTabs');
  } finally {
    await Promise.all([layaServeSrv.close(), jevLtsSrv.close(), gemV2Srv.close(), receptronSrv.close()]);
  }
});

test('Live GapSidecarBridge (GAP v1.4.1 M18): system1Capabilities & exact 2-key {"true","false"} NOUL criteria', async () => {
  const bridge = new GapSidecarBridge();
  assert.equal(bridge.isAvailable(), true, 'omni-gap-sidecar v1.4.1 binary must exist');

  const tmpDir = fs.mkdtempSync('/tmp/omni-gap-v141-');
  try {
    const initRes = await bridge.start({
      stateDir: path.join(tmpDir, 'state'),
      hostHandler: async () => ({ ok: true }),
    });
    assert.equal(initRes.ok, true, `Sidecar v1.4.1 init failed: ${initRes.error}`);

    const status = await bridge.getStatus();
    assert.equal(status.ok, true);
    assert.equal(status.gapVersion, '2.2.0');
    assert.equal(status.system1Capabilities?.protocolRevision, 'm18-s1-decision-v2');
    assert.equal(status.system1Capabilities?.noulCriteriaExactTrueFalse, true);
    assert.equal(status.system1Capabilities?.vegaMaxLen, 73728);

    const decOk = await bridge.decide({
      state: { mode: 'readonly_local_inspect', verified: true },
      questions: [
        {
          key: 'safe_check',
          kind: 'NOUL',
          instructions: 'Is readonly_local_inspect active?',
          criteria: [
            { key: 'true', description: 'readonly_local_inspect verified active' },
            { key: 'false', description: 'destructive remote mutation blocked' },
          ],
        },
      ],
    });
    assert.equal(decOk.ok, true, JSON.stringify(decOk));
    assert.equal(decOk.result.outputTokens, 0);
    assert.equal(decOk.result.answers[0].kind, 'NOUL');
    assert.equal(decOk.result.answers[0].yes, true);

    const decBad1Key = await bridge.decide({
      state: { x: 1 },
      questions: [
        {
          key: 'invalid_noul',
          kind: 'NOUL',
          instructions: 'Should reject 1-key NOUL criteria',
          criteria: [{ key: 'true', description: 'only true' }],
        },
      ],
    });
    assert.equal(decBad1Key.ok, false, 'Sidecar must reject 1-key NOUL criteria');

    const decBadNames = await bridge.decide({
      state: { x: 1 },
      questions: [
        {
          key: 'invalid_keys',
          kind: 'NOUL',
          instructions: 'Should reject non-true/false keys',
          criteria: [
            { key: 'yes', description: 'affirmative' },
            { key: 'no', description: 'negative' },
          ],
        },
      ],
    });
    assert.equal(decBadNames.ok, false, 'Sidecar must reject yes/no keys on NOUL criteria');
  } finally {
    await bridge.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GapBrowserServer fallback & Cross-Platform UI / C++ GAP v1.4.1 M18 Contracts', async () => {
  const srv = new GapBrowserServer({
    hostCallbacks: { listTabs: async () => [] },
  });
  const srvStatus = srv.getStatus();
  assert.equal(srvStatus.gapVersion, '2.2.0');
  assert.equal(srvStatus.system1Capabilities?.protocolRevision, 'm18-s1-decision-v2');
  assert.equal(srvStatus.system1Capabilities?.noulCriteriaExactTrueFalse, true);
  assert.equal(srvStatus.system1Capabilities?.vegaMaxLen, 73728);

  const gqlOk = await srv.executeGraphql({
    query: 'query($input: DecideInput!) { gap { decide(input: $input) { outputTokens answers { key kind yes noul } } } }',
    variables: {
      input: {
        state: { mode: 'readonly_local_inspect', verified: true },
        questions: [
          {
            key: 'safe_check',
            kind: 'NOUL',
            instructions: 'Is readonly_local_inspect active?',
            criteria: [
              { key: 'true', description: 'readonly_local_inspect verified active' },
              { key: 'false', description: 'destructive mutation' },
            ],
          },
        ],
      },
    },
  });
  assert.ok(!gqlOk.errors?.length, JSON.stringify(gqlOk.errors));
  assert.equal(gqlOk.data.gap.decide.outputTokens, 0);
  assert.equal(gqlOk.data.gap.decide.answers[0].yes, true);

  const gqlBad = await srv.executeGraphql({
    query: 'query($input: DecideInput!) { gap { decide(input: $input) { outputTokens } } }',
    variables: {
      input: {
        state: { a: 1 },
        questions: [
          {
            key: 'bad',
            kind: 'NOUL',
            instructions: 'Bad keys',
            criteria: [
              { key: 'allow', description: 'allow' },
              { key: 'deny', description: 'deny' },
            ],
          },
        ],
      },
    },
  });
  assert.ok(Array.isArray(gqlBad.errors) && gqlBad.errors.length > 0, 'JS fallback must reject invalid NOUL criteria keys');

  const stateStoreCc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_state_store.cc');
  const managerCc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_gap_manager.cc');
  const html = readRepoFile('app/src/renderer/index.html');
  const appJs = readRepoFile('app/src/renderer/app.js');
  const stagedHtml = readRepoFile('src/brave/components/omni_shell/resources/staged/index.html');
  const stagedJs = readRepoFile('src/brave/components/omni_shell/resources/staged/app.js');

  for (const sym of ['laya_serve', 'jev_lts', 'gemini_decisions', 'receptron_laya']) {
    assert.ok(managerCc.includes(sym), `omni_gap_manager.cc missing ${sym}`);
  }
  assert.ok(stateStoreCc.includes('"pqcTlsMode"'));
  assert.ok(stateStoreCc.includes('"useSystemCaBundle"'));

  for (const domId of [
    'settings-gap-s1-maxlen',
    'settings-gap-s1-minconf',
    'settings-gap-s1-pqc-tls',
    'settings-gap-s1-sys-ca',
  ]) {
    assert.ok(html.includes(domId), `index.html missing #${domId}`);
    assert.ok(stagedHtml.includes(domId), `staged index.html missing #${domId}`);
  }
  assert.equal(stagedJs, appJs, 'Staged app.js must match app/src/renderer/app.js');
});
