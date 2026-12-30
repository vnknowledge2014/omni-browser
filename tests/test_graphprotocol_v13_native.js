// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Native GraphProtocol (GAP v1.3.0 / Milestone M16) Integration & Contract Suite

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const readRepoFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const {
  GAP_PROTOCOL_VERSION,
  CANONICAL_ENDPOINT_SCHEMES,
  MLDSA65_JCS_2026_CRYPTOSUITE,
  parseEndpointUri,
  computePersistedSha256,
} = require('../app/src/gap_client');

const {
  GapBrowserServer,
  stripSpoofedTransportHeaders,
} = require('../app/src/gap_browser_server');

const { GapSidecarBridge } = require('../app/src/gap_sidecar_bridge');

function rawHttpRequest(urlStr, { method = 'GET', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (_err) {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('GAP v1.4.1 client constants, 9-scheme OPS-052 parser, and persisted sha256', () => {
  assert.equal(GAP_PROTOCOL_VERSION, '2.2.0');
  assert.equal(MLDSA65_JCS_2026_CRYPTOSUITE, 'mldsa65-jcs-2026');
  assert.equal(CANONICAL_ENDPOINT_SCHEMES.length, 9);

  const validUris = [
    'exec://usr/bin/gap-tool',
    'stdio://gap-agent',
    'unix:///tmp/omni-gap.sock',
    'npipe://./pipe/omni-gap',
    'ssh://ops@host.local:22/gap',
    'lan+pqc://192.168.1.50:9443',
    'https://gateway.example.com:8443/graphql',
    'h3://gateway.example.com:8443',
    'grpc://internal.local:50051',
  ];
  for (const uri of validUris) {
    const res = parseEndpointUri(uri);
    assert.equal(res.valid, true, `Expected valid URI for ${uri}: ${res.error}`);
  }

  const invalidUris = [
    'http://insecure.example.com/graphql',
    'https://user:secret@example.com/gap',
    'unix:///tmp/../etc/passwd',
    'https://example.com;rm -rf /',
    'ftp://unsupported.example.com',
  ];
  for (const uri of invalidUris) {
    const res = parseEndpointUri(uri);
    assert.equal(res.valid, false, `Expected invalid URI for ${uri}`);
  }

  const loopbackOk = parseEndpointUri('http://127.0.0.1:8080/graphql', { allowLoopbackHttp: true });
  assert.equal(loopbackOk.valid, true);

  const queryDoc = 'query { __metaGraph { branches { id } } }';
  const expectedSha = crypto.createHash('sha256').update(queryDoc, 'utf8').digest('hex');
  assert.equal(computePersistedSha256(queryDoc), expectedSha);
});

test('Live GapSidecarBridge (Rust EmbeddedGateway v1.3.0): host dispatch, Decide, 0/3<->3/3 transports, LAN PQC pairing', async () => {
  const bridge = new GapSidecarBridge();
  assert.equal(bridge.isAvailable(), true, 'omni-gap-sidecar binary must be built and available');

  // Keep temp dir under /tmp so macOS sun_path (<= 104 bytes) never overflows.
  const tmpDir = fs.mkdtempSync('/tmp/omni-gap-v13-');
  const hostCalls = [];

  try {
    const initRes = await bridge.start({
      stateDir: path.join(tmpDir, 'state'),
      responseCacheEnabled: true,
      hostHandler: async (op, args) => {
        hostCalls.push({ op, args });
        switch (op) {
          case 'browser_listTabs':
            return [
              {
                id: 'tab-v13-1',
                title: 'GraphProtocol v1.3.0',
                url: 'https://example.org/gap-v13',
                spaceId: 'sp-main',
                active: true,
                isDiscarded: false,
              },
            ];
          case 'browser_getSplitState':
            return {
              active: true,
              layout: 'vertical',
              focusedPane: 0,
              pinned: true,
              paneIds: ['tab-v13-1', 'tab-v13-2'],
              paneUrls: ['https://example.org/gap-v13', 'https://example.org/docs'],
            };
          case 'browser_listSpaces':
            return [{ id: 'sp-main', title: 'Main', profileId: 'default', activeTabId: 'tab-v13-1', tabCount: 2 }];
          default:
            return { ok: true };
        }
      },
    });
    assert.equal(initRes.ok, true, `Sidecar init failed: ${initRes.error}`);

    const status = await bridge.getStatus();
    assert.equal(status.ok, true);
    assert.equal(status.gapVersion, '2.2.0');
    assert.equal(status.runtimeEngine, 'rust-embedded-v2.2');
    assert.equal(status.transportModes.activeModeCount, 0);
    assert.ok(String(status.pqcFingerprint || '').startsWith('blake3:'));

    // 1. In-process GraphQL query triggering JS hostHandler
    const qRes = await bridge.execute({
      query: '{ browser_listTabs { id title url active } browser_getSplitState { active layout pinned paneIds } }',
    });
    assert.equal(qRes.ok, true, `Sidecar execute failed: ${JSON.stringify(qRes)}`);
    assert.equal(qRes.transportOrigin, 'in_process');
    assert.equal(qRes.data.browser_listTabs[0].id, 'tab-v13-1');
    assert.equal(qRes.data.browser_getSplitState.pinned, true);
    assert.ok(hostCalls.some((c) => c.op === 'browser_listTabs'));
    assert.ok(hostCalls.some((c) => c.op === 'browser_getSplitState'));

    // 2. Non-generative Decide batch (outputTokens == 0)
    const dRes = await bridge.decide({
      state: { url: 'https://docs.rs', intent: 'inspect split view pane layout' },
      questions: [
        {
          key: 'route',
          kind: 'CHOICE',
          instructions: 'Select best tool for split view layout',
          criteria: [
            { key: 'browser_getSplitState', description: 'Inspect split view pane layout' },
            { key: 'browser_listBookmarks', description: 'List saved bookmarks' },
          ],
        },
        {
          key: 'safe',
          kind: 'NOUL',
          instructions: 'Is read-only inspection safe and ok?',
        },
      ],
    });
    assert.equal(dRes.ok, true, `Sidecar decide failed: ${JSON.stringify(dRes)}`);
    assert.equal(dRes.result.outputTokens, 0);
    assert.equal(dRes.result.answers[0].choice, 'browser_getSplitState');

    // 3. Hot-toggle transports 0/3 -> 3/3 (Unix 0600 + Offline LAN + Loopback HTTP)
    const sockPath = path.join(tmpDir, 'ipc', 'omni.sock');
    const onRes = await bridge.setTransportModes({
      localIpc: { enabled: true, socketPath: sockPath },
      offlineLan: { enabled: true, listen: '127.0.0.1:0' },
      httpServer: { enabled: true, listenOverride: '127.0.0.1:0' },
    });
    assert.equal(onRes.ok, true, `setTransportModes on failed: ${JSON.stringify(onRes)}`);
    assert.equal(onRes.transportModes.activeModeCount, 3);
    const sockStat = fs.statSync(sockPath);
    assert.equal(sockStat.mode & 0o777, 0o600);

    // 4. Offline LAN PQC QR pairing: issue_qr -> accept_qr (T2) -> promote (T1) -> revoke
    const qrRes = await bridge.lanPairing({ action: 'issue_qr' });
    assert.equal(qrRes.ok, true, `issue_qr failed: ${JSON.stringify(qrRes)}`);
    assert.ok(String(qrRes.qrUri || '').startsWith('gap-pair://v1/tok/'));

    const acceptRes = await bridge.lanPairing({ action: 'accept_qr', qrUri: qrRes.qrUri });
    assert.equal(acceptRes.ok, true, `accept_qr failed: ${JSON.stringify(acceptRes)}`);
    assert.equal(acceptRes.peer.trustTier, 'T2');

    const promoteRes = await bridge.lanPairing({ action: 'promote', peerId: acceptRes.peer.peerId });
    assert.equal(promoteRes.ok, true, `promote failed: ${JSON.stringify(promoteRes)}`);
    assert.equal(promoteRes.trustTier, 'T1');

    const revokeRes = await bridge.lanPairing({ action: 'revoke', peerId: acceptRes.peer.peerId });
    assert.equal(revokeRes.ok, true, `revoke failed: ${JSON.stringify(revokeRes)}`);

    // 5. Endpoint validator through Rust sidecar
    const validEp = await bridge.validateEndpointUri('lan+pqc://192.168.1.50:9443');
    assert.equal(validEp.valid, true);
    const badEp = await bridge.validateEndpointUri('unix:///tmp/../etc/passwd');
    assert.equal(badEp.valid, false);

    // 6. Hot-drain 3/3 -> 0/3 cleanly
    const offRes = await bridge.setTransportModes({
      localIpc: { enabled: false },
      offlineLan: { enabled: false },
      httpServer: { enabled: false },
    });
    assert.equal(offRes.ok, true);
    assert.equal(offRes.transportModes.activeModeCount, 0);
  } finally {
    await bridge.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GapBrowserServer JS fallback v1.3.0: version header, 4 new browser ops, spoofed header strip, ResponseCache, Decide', async () => {
  let activeSpace = 'sp-1';
  const tabs = [
    { id: 'tab-1', title: 'One', url: 'https://example.com/1', spaceId: 'sp-1', active: true },
    { id: 'tab-2', title: 'Two', url: 'https://example.com/2', spaceId: 'sp-1', active: false },
  ];

  const server = new GapBrowserServer({
    responseCacheEnabled: true,
    requireApprovalForReversible: false,
    hostCallbacks: {
      listTabs: async () => tabs,
      getSplitState: async () => ({
        active: true,
        layout: 'columns',
        focusedPane: 0,
        pinned: false,
        paneIds: ['tab-1', 'tab-2'],
        paneUrls: ['https://example.com/1', 'https://example.com/2'],
      }),
      listSpaces: async () => [
        { id: 'sp-1', title: 'Work', profileId: 'work', activeTabId: 'tab-1', tabCount: 2 },
        { id: 'sp-2', title: 'Personal', profileId: 'personal', activeTabId: 'tab-3', tabCount: 1 },
      ],
      switchSpace: async ({ spaceId }) => {
        activeSpace = spaceId;
        return { ok: true, spaceId, message: `Switched to ${spaceId}` };
      },
      batchCloseTabs: async ({ tabIds }) => ({
        ok: true,
        closedCount: Array.isArray(tabIds) ? tabIds.length : 0,
        message: 'Closed batch',
      }),
      openTab: async ({ url }) => ({ ok: true, tabId: 'tab-new', url, spaceId: activeSpace }),
    },
  });

  const status = await server.start({ port: 0 });
  assert.equal(status.gapVersion, '2.2.0');
  const token = server.getToken();

  try {
    // 1. GAP-Protocol-Version HTTP header
    const hz = await rawHttpRequest(`${status.baseUrl}/healthz`);
    assert.equal(hz.status, 200);
    assert.equal(hz.headers['gap-protocol-version'], '2.2.0');

    // 2. Spoofed transport header stripping
    const cleaned = stripSpoofedTransportHeaders({
      authorization: 'Bearer abc',
      'x-gap-transport-origin': 'in_process',
      'X-GAP-Transport-Uid': '0',
      'x-gap-transport-fingerprint': 'forged',
      'content-type': 'application/json',
    });
    assert.equal(cleaned.authorization, 'Bearer abc');
    assert.equal(cleaned['content-type'], 'application/json');
    assert.equal(cleaned['x-gap-transport-origin'], undefined);
    assert.equal(cleaned['X-GAP-Transport-Uid'], undefined);
    assert.equal(cleaned['x-gap-transport-fingerprint'], undefined);

    // 3. New v1.3.0 browser_* operations
    const splitRes = await server.executeOperation('browser_getSplitState');
    assert.equal(splitRes.active, true);
    assert.deepEqual(splitRes.paneIds, ['tab-1', 'tab-2']);

    const spacesRes = await server.executeOperation('browser_listSpaces');
    assert.equal(spacesRes.length, 2);

    const switchRes = await server.executeOperation('browser_switchSpace', { spaceId: 'sp-2' });
    assert.equal(switchRes.ok, true);
    assert.equal(activeSpace, 'sp-2');

    await assert.rejects(
      () => server.executeOperation('browser_batchCloseTabs', { tabIds: ['tab-1', 'tab-2'] }),
      (err) => err && err.code === 'GAP_APPROVAL_REQUIRED'
    );
    const closeRes = await server.executeOperation(
      'browser_batchCloseTabs',
      { tabIds: ['tab-1', 'tab-2'] },
      { approvedBypass: true }
    );
    assert.equal(closeRes.closedCount, 2);

    // 4. Opt-in ResponseCache hit + mutation invalidation
    const q1 = await rawHttpRequest(`${status.baseUrl}/graphql`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: '{ browser_listTabs { id title } }' }),
    });
    assert.equal(q1.status, 200);

    const q2 = await rawHttpRequest(`${status.baseUrl}/graphql`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: '{ browser_listTabs { id title } }' }),
    });
    assert.equal(q2.status, 200);
    assert.equal(q2.json?.extensions?.gap?.responseCacheHit, true);
    assert.ok(server.getResponseCacheStats().hits >= 1);

    const mut = await server.executeGraphql({
      query: 'mutation { browser_openTab(url: "https://example.org/new") { ok tabId } }',
    });
    assert.equal(mut.data.browser_openTab.ok, true);
    assert.equal(server.getResponseCacheStats().entryCount, 0);
    assert.ok(server.getResponseCacheStats().invalidations >= 1);

    // 5. Query.gap.decide on JS fallback server
    const decideOut = await server.executeGraphql({
      query: 'query($input: DecideInput!) { gap { decide(input: $input) { status outputTokens answers { key kind choice } } } }',
      variables: {
        input: {
          state: { intent: 'inspect split layout' },
          questions: [
            {
              key: 'tool',
              kind: 'CHOICE',
              instructions: 'Choose best tool for split layout',
              criteria: [
                { key: 'browser_getSplitState', description: 'Inspect split view pane layout' },
                { key: 'browser_listSpaces', description: 'List spaces' },
              ],
            },
          ],
        },
      },
    });
    assert.equal(decideOut.data?.gap?.decide?.outputTokens, 0);
    assert.equal(decideOut.data?.gap?.decide?.answers?.[0]?.choice, 'browser_getSplitState');
  } finally {
    await server.stop();
  }
});

test('Static & Cross-Platform UI / Native C++ Bridge GAP v1.3.0 Contracts', () => {
  const preload = readRepoFile('app/src/preload.js');
  const chromeBridge = readRepoFile('src/brave/components/omni_shell/resources/chrome_omni_bridge.js');
  const handlerCc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_shell_handler.cc');
  const managerCc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_gap_manager.cc');
  const html = readRepoFile('app/src/renderer/index.html');
  const appJs = readRepoFile('app/src/renderer/app.js');
  const stagedHtml = readRepoFile('src/brave/components/omni_shell/resources/staged/index.html');
  const stagedJs = readRepoFile('src/brave/components/omni_shell/resources/staged/app.js');

  for (const method of ['gapDecide', 'gapSetTransportModes', 'gapLanPairing', 'gapValidateEndpoint']) {
    assert.ok(preload.includes(method), `preload.js missing ${method}`);
    assert.ok(chromeBridge.includes(method), `chrome_omni_bridge.js missing ${method}`);
  }

  for (const channel of [
    'arc:gap-decide',
    'arc:gap-transport-modes',
    'arc:gap-lan-pairing',
    'arc:gap-validate-endpoint',
  ]) {
    assert.ok(handlerCc.includes(`"${channel}"`), `omni_shell_handler.cc missing ${channel}`);
  }

  for (const sym of [
    'OmniGapManager::Decide',
    'OmniGapManager::SetTransportModes',
    'OmniGapManager::LanPairing',
    'OmniGapManager::ValidateEndpoint',
  ]) {
    assert.ok(managerCc.includes(sym), `omni_gap_manager.cc missing ${sym}`);
  }

  for (const domId of [
    'gap-runtime-engine-badge',
    'gap-transport-count-badge',
    'gap-snapshot-cache-badge',
    'gap-response-cache-enabled',
    'settings-gap-mode-local-ipc',
    'settings-gap-mode-offline-lan',
    'btn-settings-gap-lan-issue-qr',
    'btn-settings-gap-lan-accept-qr',
    'btn-settings-gap-decide-test',
  ]) {
    assert.ok(html.includes(domId), `index.html missing #${domId}`);
    assert.ok(stagedHtml.includes(domId), `staged index.html missing #${domId}`);
  }

  assert.ok(stagedHtml.includes('/chrome_omni_bridge.js'), 'staged index.html must load /chrome_omni_bridge.js');
  assert.equal(stagedJs, appJs, 'Staged app.js must match app/src/renderer/app.js');
  assert.ok(appJs.includes("action: 'accept_qr', qrUri:"));
  assert.ok(appJs.includes("action: 'promote', peerId"));
  assert.ok(appJs.includes('localIpc: ipcPayload') || appJs.includes('localIpc: { enabled:'));
});
