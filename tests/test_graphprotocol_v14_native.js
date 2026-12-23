// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Native GraphProtocol (GAP v1.4.1 / Milestone M17 LMAX Fast-Path, GAPB v1 & Thread-per-Core) Suite

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const readRepoFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const {
  GAP_PROTOCOL_VERSION,
  GAPB_MAGIC,
  GAPB_VERSION_V1,
  GAPB_HEADER_LEN,
  GAPB_FLAG_BATCH,
  GAPB_FLAG_REQUEST,
  GAPB_FLAG_RESPONSE,
  GAPB_DEFAULT_MAX_FRAME_BYTES,
  encodeGapbHeader,
  parseGapbHeader,
} = require('../app/src/gap_client');

const { GapSidecarBridge } = require('../app/src/gap_sidecar_bridge');
const { GapBrowserServer } = require('../app/src/gap_browser_server');

test('GAP v1.4.1 GAPB v1 binary header codec & fail-closed validation', () => {
  assert.equal(GAP_PROTOCOL_VERSION, '2.0.1');
  assert.equal(GAPB_MAGIC, 'GAPB');
  assert.equal(GAPB_VERSION_V1, 1);
  assert.equal(GAPB_HEADER_LEN, 10);

  const reqHdr = encodeGapbHeader(128, GAPB_FLAG_REQUEST);
  assert.equal(reqHdr.length, 10);
  const parsedReq = parseGapbHeader(reqHdr);
  assert.equal(parsedReq.valid, true);
  assert.equal(parsedReq.magic, 'GAPB');
  assert.equal(parsedReq.version, 1);
  assert.equal(parsedReq.isRequest, true);
  assert.equal(parsedReq.isBatch, false);
  assert.equal(parsedReq.isResponse, false);
  assert.equal(parsedReq.payloadLen, 128);

  const batchHdr = encodeGapbHeader(2048, GAPB_FLAG_BATCH | GAPB_FLAG_RESPONSE);
  const parsedBatch = parseGapbHeader(batchHdr);
  assert.equal(parsedBatch.valid, true);
  assert.equal(parsedBatch.isBatch, true);
  assert.equal(parsedBatch.isResponse, true);
  assert.equal(parsedBatch.payloadLen, 2048);

  // Fail-closed guards (`OPS-057`)
  assert.equal(parseGapbHeader(Buffer.from('GAPB')).valid, false);
  assert.equal(parseGapbHeader(Buffer.from('NOPE\x01\x02\x00\x00\x00\x08')).valid, false);
  assert.equal(parseGapbHeader(Buffer.from('GAPB\x02\x02\x00\x00\x00\x08')).valid, false);
  assert.equal(parseGapbHeader(Buffer.from('GAPB\x01\x02\x00\x00\x00\x00')).valid, false);
  const tooLarge = encodeGapbHeader(1024, GAPB_FLAG_REQUEST);
  assert.equal(parseGapbHeader(tooLarge, 512).valid, false);
  assert.throws(() => encodeGapbHeader(0), RangeError);
  assert.throws(() => encodeGapbHeader(GAPB_DEFAULT_MAX_FRAME_BYTES + 1), RangeError);
});

test('Live GapSidecarBridge (GAP v1.4.1 M17): ThreadPerCore, OperationCache, PreParse ResponseCache & MicroBatch', async () => {
  const bridge = new GapSidecarBridge();
  assert.equal(bridge.isAvailable(), true, 'omni-gap-sidecar v1.4.1 binary must exist');

  const tmpDir = fs.mkdtempSync('/tmp/omni-gap-v14-');
  let listCalls = 0;

  try {
    const initRes = await bridge.start({
      stateDir: path.join(tmpDir, 'state'),
      responseCacheEnabled: true,
      runtimeProfile: {
        topology: 'thread_per_core',
        shards: 2,
        waitStrategy: 'adaptive',
        tcpNodelay: true,
        listenBacklog: 512,
      },
      fastPath: {
        operationCacheEnabled: true,
        operationCacheMaxEntries: 1024,
        preParseResponseCache: true,
      },
      microBatch: {
        enabled: true,
        windowUs: 250,
        maxBatch: 32,
        ringCapacity: 512,
      },
      hostHandler: async (op) => {
        if (op === 'browser_listTabs') {
          listCalls += 1;
          return [
            {
              id: 'tab-v14-1',
              title: 'LMAX Disruptor Tab',
              url: 'https://example.org/m17',
              spaceId: 'sp-main',
              active: true,
              isDiscarded: false,
            },
          ];
        }
        return { ok: true };
      },
    });
    assert.equal(initRes.ok, true, `Sidecar v1.4.1 init failed: ${initRes.error}`);

    const status = await bridge.getStatus();
    assert.equal(status.ok, true);
    assert.equal(status.gapVersion, '2.0.1');
    assert.equal(status.runtimeEngine, 'rust-embedded-v2.0');
    assert.equal(status.runtimeProfile.topology, 'thread_per_core');
    assert.equal(status.runtimeProfile.effectiveShards, 2);
    assert.equal(status.runtimeProfile.waitStrategy, 'adaptive');
    assert.equal(status.fastPath.operationCache.enabled, true);
    assert.equal(status.fastPath.preParseResponseCache, true);
    assert.equal(status.microBatch.enabled, true);
    assert.equal(status.microBatch.ringCapacity, 512);
    assert.equal(status.wireFraming.gapbMagic, 'GAPB');
    assert.equal(status.wireFraming.gapbVersion, 1);
    assert.equal(status.wireFraming.autoNegotiatedDualFraming, true);

    // Execute repeat read queries to populate OperationCache + ResponseCache
    const q1 = await bridge.execute({ query: '{ browser_listTabs { id title url active } }' });
    assert.equal(q1.ok, true, JSON.stringify(q1));
    assert.equal(q1.data.browser_listTabs[0].id, 'tab-v14-1');
    const q2 = await bridge.execute({ query: '{ browser_listTabs { id title url active } }' });
    assert.equal(q2.ok, true, JSON.stringify(q2));
    assert.equal(listCalls, 1, 'Repeated query should hit pre-parse ResponseCache without extra host call');

    const postExecStatus = await bridge.getStatus();
    assert.equal(postExecStatus.fastPath.operationCache.enabled, true);
    assert.ok(postExecStatus.fastPath.operationCache.misses >= 1);
    assert.ok(postExecStatus.responseCache.hits >= 1);
    assert.ok(postExecStatus.responseCache.inserts >= 1);

    // Hot-toggle httpServer under ThreadPerCore SO_REUSEPORT shards (0/3 -> 1/3 -> 0/3)
    const onRes = await bridge.setTransportModes({
      httpServer: { enabled: true, listenOverride: '127.0.0.1:0' },
    });
    assert.equal(onRes.ok, true);
    assert.equal(onRes.transportModes.activeModeCount, 1);
    assert.ok(String(onRes.transportModes.httpServer.boundEndpoint || '').startsWith('http'));

    const offRes = await bridge.setTransportModes({
      httpServer: { enabled: false },
    });
    assert.equal(offRes.ok, true);
    assert.equal(offRes.transportModes.activeModeCount, 0);
  } finally {
    await bridge.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GapBrowserServer fallback & Cross-Platform UI / C++ GAP v1.4.1 Contracts', async () => {
  const srv = new GapBrowserServer({
    hostCallbacks: { listTabs: async () => [] },
  });
  const srvStatus = srv.getStatus();
  assert.equal(srvStatus.gapVersion, '2.0.1');
  assert.equal(srvStatus.wireFraming.gapbMagic, 'GAPB');
  assert.equal(srvStatus.wireFraming.gapbVersion, 1);

  const stateStoreCc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_state_store.cc');
  const bridgeCc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_gap_runtime_bridge.cc');
  const managerCc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_gap_manager.cc');
  const mainJs = readRepoFile('app/src/main.js');
  const html = readRepoFile('app/src/renderer/index.html');
  const appJs = readRepoFile('app/src/renderer/app.js');
  const stagedHtml = readRepoFile('src/brave/components/omni_shell/resources/staged/index.html');
  const stagedJs = readRepoFile('src/brave/components/omni_shell/resources/staged/app.js');

  for (const key of ['runtimeProfile', 'fastPath', 'microBatch']) {
    assert.ok(stateStoreCc.includes(`"${key}"`), `omni_state_store.cc missing ${key}`);
    assert.ok(managerCc.includes(`"${key}"`), `omni_gap_manager.cc missing ${key}`);
    assert.ok(mainJs.includes(`${key}:`), `app/src/main.js missing ${key}`);
  }
  assert.ok(managerCc.includes('BuildRuntimeExtraConfig'));
  assert.ok(managerCc.includes('HasRuntimeTuningPatch'));
  assert.ok(bridgeCc.includes('RAW_PTR_EXCLUSION void* dl'));
  assert.ok(bridgeCc.includes('RAW_PTR_EXCLUSION void* engine_handle'));

  for (const domId of [
    'gap-opcache-badge',
    'gap-wire-framing-badge',
    'gap-opcache-stats',
    'settings-gap-runtime-topology',
    'settings-gap-wait-strategy',
    'settings-gap-runtime-shards',
    'gap-opcache-enabled',
    'gap-preparse-cache-enabled',
    'gap-microbatch-enabled',
    'btn-settings-gap-lmax-save',
  ]) {
    assert.ok(html.includes(domId), `index.html missing #${domId}`);
    assert.ok(stagedHtml.includes(domId), `staged index.html missing #${domId}`);
  }
  assert.equal(stagedJs, appJs, 'Staged app.js must match app/src/renderer/app.js');
});
