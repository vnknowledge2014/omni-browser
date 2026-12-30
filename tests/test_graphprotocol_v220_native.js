// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Native GraphProtocol (GAP v2.2.0: Lean Core + A2A Lite Profile + Screenshot ArtifactRef) Suite

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const readRepoFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const {
  GAP_PROTOCOL_VERSION,
  GAP_PROTOCOL_REV,
  FORBIDDEN_ARTIFACT_SCHEMES,
  ARTIFACT_LIMITS,
  blake3Hex,
  validateArtifactUri,
  validateArtifactRef,
  sealArtifactBufferToFile,
} = require('../app/src/gap_client');
const { GapSidecarBridge } = require('../app/src/gap_sidecar_bridge');
const { GapBrowserServer } = require('../app/src/gap_browser_server');

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_PNG_BUF = Buffer.from(TINY_PNG_B64, 'base64');

function postJson(url, token, body) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const payload = JSON.stringify(body ?? {});
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          Authorization: `Bearer ${token}`,
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(raw) }));
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(raw) }));
    }).on('error', reject);
  });
}

test('GAP v2.2.0 constants & ArtifactRef URI/schema validation (MED-001..MED-003)', () => {
  assert.equal(GAP_PROTOCOL_VERSION, '2.2.0');
  assert.equal(GAP_PROTOCOL_REV, 'cf8fba4a');
  assert.deepEqual(FORBIDDEN_ARTIFACT_SCHEMES, ['data:', 'javascript:', 'about:', 'blob:']);
  assert.equal(ARTIFACT_LIMITS.defaultTtlSecs, 300);

  assert.equal(validateArtifactUri('file:///tmp/shot_1.png').valid, true);
  assert.equal(validateArtifactUri('artifact://default/shots/a.png').valid, true);
  assert.equal(validateArtifactUri('https://example.org/shot.png').valid, true);

  for (const bad of [
    `data:image/png;base64,${TINY_PNG_B64}`,
    'javascript:alert(1)',
    'about:blank',
    'blob:https://example.org/1234',
    'file:///tmp/../etc/passwd',
    'file:///tmp/%2e%2e/etc/passwd',
    'file:///tmp/shot.png?token=1',
    'https://user:pass@example.org/shot.png',
    'http://example.org/shot.png',
    '',
  ]) {
    assert.equal(validateArtifactUri(bad).valid, false, `expected rejection for URI: ${bad}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-gap-v220-art-'));
  try {
    const sealed = sealArtifactBufferToFile({
      artifactsDir: path.join(tmpDir, 'artifacts'),
      pngBuffer: TINY_PNG_BUF,
      ttlSecs: 120,
    });
    assert.equal(sealed.mimeType, 'image/png');
    assert.equal(sealed.byteSize, TINY_PNG_BUF.length);
    assert.equal(sealed.blake3Digest, blake3Hex(TINY_PNG_BUF));
    assert.equal(sealed.width, 1);
    assert.equal(sealed.height, 1);
    assert.equal(sealed.ttlSecs, 120);
    assert.equal(sealed.trustTier, 'T2');
    assert.equal(validateArtifactRef(sealed).valid, true);

    assert.equal(validateArtifactRef({ ...sealed, blake3Digest: 'bad' }).valid, false);
    assert.equal(validateArtifactRef({ ...sealed, ttlSecs: 0 }).valid, false);
    assert.equal(validateArtifactRef({ ...sealed, uri: `data:image/png;base64,${TINY_PNG_B64}` }).valid, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Live Rust omni-gap-sidecar v2.2.0: A2A lite, browser_captureScreenshot ArtifactRef, seal_artifact & validate_artifact_ref', async () => {
  const bridge = new GapSidecarBridge();
  assert.equal(bridge.isAvailable(), true, 'omni-gap-sidecar v2.2.0 binary must exist');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-gap-v220-sc-'));
  try {
    const initRes = await bridge.start({
      stateDir: tmpDir,
      bearerToken: 'tok_v220_test',
      responseCacheEnabled: false,
      hostHandler: async (op, args) => {
        if (op === 'browser_captureScreenshot') {
          return {
            ok: true,
            tabId: args?.tabId || 'tab-7',
            url: 'https://example.org',
            title: 'Example',
            fullPage: Boolean(args?.fullPage),
            pngBase64: `data:image/png;base64,${TINY_PNG_B64}`,
            untrusted: true,
          };
        }
        return { ok: true };
      },
    });
    assert.equal(initRes.ok, true, `Sidecar v2.2.0 init failed: ${initRes.error}`);
    assert.equal(initRes.gapVersion, '2.2.0');
    assert.equal(initRes.runtimeEngine, 'rust-embedded-v2.2');
    assert.equal(initRes.securityHardening?.graphProtocolRev, 'cf8fba4a');
    assert.equal(initRes.securityHardening?.m22A2aLiteProfile, true);
    assert.equal(initRes.securityHardening?.m22ArtifactRefEnabled, true);
    assert.equal(initRes.securityHardening?.windowsUdsStubParity, true);
    assert.equal(initRes.a2a?.runtimeProfile, 'lite');
    assert.equal(initRes.a2a?.fleetIntrospectionEnabled, false);

    const doc = await bridge.cuaDoctor({ action: 'doctor', profile: 'dev' });
    assert.equal(doc.ok, true);
    assert.equal(doc.healthy, true);
    assert.ok(doc.checks?.some((c) => c.id === 'a2a.profile' && c.ok === true));
    assert.ok(doc.checks?.some((c) => c.id === 'artifact.policy' && c.ok === true));

    const gq = await bridge.execute({
      query: 'query { browser_captureScreenshot(tabId: "tab-7", fullPage: false, ttlSecs: 180) { ok tabId url title fullPage untrusted artifact { artifactId uri mimeType byteSize blake3Digest width height ttlSecs trustTier expiresAt } } }',
    });
    assert.equal(gq.ok, true, JSON.stringify(gq));
    const wireStr = JSON.stringify(gq);
    assert.equal(wireStr.includes('data:image/png'), false, 'zero inline data: URIs on wire');
    assert.equal(wireStr.includes(TINY_PNG_B64), false, 'zero inline base64 on wire');

    const row = gq.data?.browser_captureScreenshot;
    assert.equal(row?.ok, true);
    assert.equal(row?.artifact?.blake3Digest, blake3Hex(TINY_PNG_BUF));
    assert.equal(row?.artifact?.byteSize, TINY_PNG_BUF.length);
    assert.equal(row?.artifact?.mimeType, 'image/png');
    assert.equal(row?.artifact?.width, 1);
    assert.equal(row?.artifact?.height, 1);
    assert.equal(row?.artifact?.ttlSecs, 180);
    assert.equal(row?.artifact?.trustTier, 'T2');
    assert.ok(String(row?.artifact?.uri || '').startsWith('file:///'));

    const valOk = await bridge.validateArtifactRef(row.artifact);
    assert.equal(valOk.ok, true);
    assert.equal(valOk.valid, true);

    const valBad = await bridge.validateArtifactRef({
      ...row.artifact,
      uri: `data:image/png;base64,${TINY_PNG_B64}`,
    });
    assert.equal(valBad.ok, true);
    assert.equal(valBad.valid, false);

    const sealed = await bridge.sealArtifact({ pngBase64: TINY_PNG_B64, ttlSecs: 90 });
    assert.equal(sealed.ok, true);
    assert.equal(sealed.artifact?.blake3Digest, blake3Hex(TINY_PNG_BUF));
    assert.equal(sealed.artifact?.ttlSecs, 90);
  } finally {
    await bridge.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GapBrowserServer JS fallback v2.2.0: A2A lite AgentCard & browser_captureScreenshot ArtifactRef', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-gap-v220-srv-'));
  const srv = new GapBrowserServer({
    stateDir: tmpDir,
    hostCallbacks: {
      captureScreenshot: async ({ tabId, fullPage }) => ({
        ok: true,
        tabId: tabId || 't1',
        url: 'https://example.org',
        title: 'Example',
        fullPage,
        pngBuffer: TINY_PNG_BUF,
      }),
    },
  });
  const status = await srv.start({ port: 0 });
  const token = srv.getToken();
  try {
    assert.equal(status.gapVersion, '2.2.0');
    assert.equal(status.a2a?.runtimeProfile, 'lite');
    assert.equal(status.securityHardening?.m22ArtifactRefEnabled, true);

    const card = await getJson(`${status.baseUrl}/.well-known/agent-card.json`);
    assert.equal(card.status, 200);
    assert.equal(card.json.version, '2.2.0');
    assert.equal(card.json.runtimeProfile, 'lite');
    assert.equal(card.json.fleetIntrospection, false);

    const desc = await postJson(`${status.baseUrl}/gap/ngc/v1/Describe`, token, {});
    assert.equal(desc.status, 200);
    assert.ok(desc.json.description.operations.some((o) => o.name === 'browser_captureScreenshot'));

    const gq = await postJson(`${status.baseUrl}/graphql`, token, {
      query: 'query { browser_captureScreenshot(tabId: "t1", ttlSecs: 150) { ok tabId artifact { artifactId uri mimeType byteSize blake3Digest width height ttlSecs trustTier } untrusted } }',
    });
    assert.equal(gq.status, 200);
    const wireStr = JSON.stringify(gq.json);
    assert.equal(wireStr.includes(TINY_PNG_B64), false);
    const shot = gq.json.data?.browser_captureScreenshot;
    assert.equal(shot?.ok, true);
    assert.equal(shot?.artifact?.blake3Digest, blake3Hex(TINY_PNG_BUF));
    assert.equal(shot?.artifact?.mimeType, 'image/png');
    assert.equal(shot?.artifact?.ttlSecs, 150);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v2.2.0 C++/Rust/UI contracts stay synchronized', () => {
  const cargoToml = readRepoFile('omni_gap_runtime/Cargo.toml');
  assert.ok(cargoToml.includes('version = "2.2.0"'));
  assert.ok(cargoToml.includes('cf8fba4a3fd1e5311958b3b6ab36a3f45e7bcc7f'));
  assert.equal(cargoToml.includes('adapter-code'), false);
  assert.equal(cargoToml.includes('adapter-docs'), false);
  assert.equal(cargoToml.includes('adapter-media'), false);
  assert.equal(cargoToml.includes('adapter-lsp'), false);

  const ffiRs = readRepoFile('omni_gap_runtime/src/ffi.rs');
  assert.ok(ffiRs.includes('omni_gap_seal_artifact'));
  assert.ok(ffiRs.includes('omni_gap_validate_artifact_ref'));

  const bridgeCc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_gap_runtime_bridge.cc');
  assert.ok(bridgeCc.includes('omni_gap_seal_artifact'));
  assert.ok(bridgeCc.includes('omni_gap_validate_artifact_ref'));

  const serverCc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_gap_server.cc');
  assert.ok(serverCc.includes('browser_captureScreenshot'));
  assert.ok(serverCc.includes('card.Set("runtimeProfile", "lite")'));
  assert.ok(serverCc.includes('mg.Set("protocolVersion", "2.2.0")'));
});
