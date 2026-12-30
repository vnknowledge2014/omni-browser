// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Native GraphProtocol (GAP v2.2.0 / Milestone M21 Adaptive Engine & M20 r7..r12 Security Hardening) Suite

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const readRepoFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const {
  GAP_PROTOCOL_VERSION,
  ADAPTIVE_VECTOR_QUANT_MODES,
  ADAPTIVE_ENGINE_DEFAULTS,
  normalizeAdaptiveEngineConfig,
  validateAdaptiveEngineConfig,
} = require('../app/src/gap_client');
const { GapSidecarBridge } = require('../app/src/gap_sidecar_bridge');
const { GapBrowserServer } = require('../app/src/gap_browser_server');

test('GAP v2.2.0 M21 adaptive engine constants, normalization & validation', () => {
  assert.equal(GAP_PROTOCOL_VERSION, '2.2.0');
  assert.deepEqual(ADAPTIVE_VECTOR_QUANT_MODES, ['auto', 'float32', 'sq8', 'binary_1bit']);
  assert.equal(ADAPTIVE_ENGINE_DEFAULTS.bloomSemiJoin, true);
  assert.equal(ADAPTIVE_ENGINE_DEFAULTS.quantizedVectorMode, 'auto');
  assert.equal(ADAPTIVE_ENGINE_DEFAULTS.maxBloomBytes, 262144);

  const clamped = normalizeAdaptiveEngineConfig({
    quantizedVectorMode: 'BOGUS',
    semiJoinSelectivityThreshold: 9.0,
    bloomFpr: 0.99,
    maxBloomBytes: 12,
    bloomSemiJoin: false,
  });
  assert.equal(clamped.quantizedVectorMode, 'auto');
  assert.equal(clamped.semiJoinSelectivityThreshold, 1.0);
  assert.equal(clamped.bloomFpr, 0.5);
  assert.equal(clamped.maxBloomBytes, 1024);
  assert.equal(clamped.bloomSemiJoin, false);

  assert.equal(validateAdaptiveEngineConfig(ADAPTIVE_ENGINE_DEFAULTS).healthy, true);
  assert.equal(validateAdaptiveEngineConfig({ quantizedVectorMode: 'sq8', bloomFpr: 0.02, maxBloomBytes: 65536 }).healthy, true);
  assert.equal(validateAdaptiveEngineConfig({ quantizedVectorMode: 'bad' }).healthy, false);
  assert.equal(validateAdaptiveEngineConfig({ bloomFpr: 0.9 }).healthy, false);
  assert.equal(validateAdaptiveEngineConfig({ maxBloomBytes: 128 }).healthy, false);
  assert.equal(validateAdaptiveEngineConfig({ semiJoinSelectivityThreshold: 1.5 }).healthy, false);
});

test('Live Rust omni-gap-sidecar v2.0.1: M21 adaptiveEngine, hardwareProfile, adaptive_doctor & M20 r7..r12 guards', async () => {
  const bridge = new GapSidecarBridge();
  assert.equal(bridge.isAvailable(), true, 'omni-gap-sidecar v2.0.1 binary must exist');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-gap-v201-'));
  try {
    const initRes = await bridge.start({
      stateDir: tmpDir,
      bearerToken: 'tok_v201_test',
      responseCacheEnabled: false,
      adaptiveEngine: {
        bloomSemiJoin: false,
        idempotencyShield: true,
        quantizedVectorMode: 'sq8',
        redactorAutomaton: true,
        cedarBitsetEval: true,
        slotPoolRing: false,
        semiJoinSelectivityThreshold: 0.15,
        bloomFpr: 0.02,
        maxBloomBytes: 65536,
      },
    });
    assert.equal(initRes.ok, true, `Sidecar v2.0.1 init failed: ${initRes.error}`);
    assert.equal(initRes.gapVersion, '2.2.0');
    assert.equal(initRes.runtimeEngine, 'rust-embedded-v2.2');
    assert.equal(initRes.securityHardening?.milestone, 'M20');
    assert.equal(initRes.securityHardening?.revision, 'M20-r7..r12');
    assert.equal(initRes.securityHardening?.fragmentBombGuard, true);
    assert.equal(initRes.securityHardening?.skipIncludeAuthzGuard, true);
    assert.equal(initRes.securityHardening?.submitTaskBounded, true);
    assert.equal(initRes.securityHardening?.facadeLimitsPropagated, true);
    assert.equal(initRes.securityHardening?.foreachPersistedLimits, true);

    assert.ok(initRes.hardwareProfile?.logicalCores >= 1);
    assert.ok(initRes.hardwareProfile?.cacheLineBytes >= 64);
    assert.equal(initRes.hardwareProfile?.unsafePolicy, 'forbid');

    assert.equal(initRes.adaptiveEngine?.bloomSemiJoin, false);
    assert.equal(initRes.adaptiveEngine?.idempotencyShield, true);
    assert.equal(initRes.adaptiveEngine?.quantizedVectorMode, 'sq8');
    assert.equal(initRes.adaptiveEngine?.slotPoolRing, false);
    assert.equal(initRes.adaptiveEngine?.maxBloomBytes, 65536);

    const docOk = await bridge.cuaDoctor({ action: 'adaptive_doctor' });
    assert.equal(docOk.ok, true);
    assert.equal(docOk.healthy, true);
    assert.equal(docOk.milestone, 'M21');
    assert.equal(docOk.checks?.[0]?.id, 'engine.adaptive');
    assert.equal(docOk.checks?.[0]?.ok, true);

    const docBad = await bridge.cuaDoctor({
      action: 'adaptive_doctor',
      adaptiveEngine: { bloomFpr: 0.9, maxBloomBytes: 128 },
    });
    assert.equal(docBad.ok, true);
    assert.equal(docBad.healthy, false);
    assert.equal(docBad.checks?.[0]?.id, 'engine.adaptive');
    assert.equal(docBad.checks?.[0]?.ok, false);

    const fullDoc = await bridge.cuaDoctor({ action: 'doctor', profile: 'dev' });
    assert.equal(fullDoc.ok, true);
    assert.equal(
      fullDoc.checks?.some((c) => c.id === 'engine.adaptive' && c.ok === true),
      true,
      'standard doctor must include passing engine.adaptive check'
    );

    const cyclic = await bridge.execute({
      query: 'fragment A on Query { ...B } fragment B on Query { ...A } query { ...A }',
    });
    assert.equal(cyclic.ok, false, 'cyclic fragment bomb must be rejected');
    assert.ok(Array.isArray(cyclic.errors) && cyclic.errors.length > 0);

    const missing = await bridge.execute({
      query: 'query { ...DoesNotExist }',
    });
    assert.equal(missing.ok, false, 'undefined fragment must be rejected');
    assert.ok(Array.isArray(missing.errors) && missing.errors.length > 0);
  } finally {
    await bridge.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GapBrowserServer fallback & Cross-Platform UI / Native C++ GAP v2.2.0 Contracts', () => {
  const srv = new GapBrowserServer({});
  const status = srv.getStatus();
  assert.equal(status.gapVersion, '2.2.0');
  assert.equal(status.securityHardening?.revision, 'M20-r7..r12');
  assert.equal(status.securityHardening?.fragmentBombGuard, true);
  assert.equal(status.adaptiveEngine?.quantizedVectorMode, 'auto');
  assert.ok(status.hardwareProfile?.logicalCores >= 1);

  const cargoToml = readRepoFile('omni_gap_runtime/Cargo.toml');
  assert.ok(cargoToml.includes('version = "2.2.0"'));

  const storeCc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_state_store.cc');
  assert.ok(storeCc.includes('gap.Set("protocolVersion", "2.2.0")'));
  assert.ok(storeCc.includes('gap.Set("adaptiveEngine", std::move(adaptive_engine))'));

  const managerCc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_gap_manager.cc');
  assert.ok(managerCc.includes('partial.contains("adaptiveEngine")'));
  assert.ok(managerCc.includes('extra.Set("adaptiveEngine"'));

  const html = readRepoFile('app/src/renderer/index.html');
  assert.ok(html.includes('GAP v2.2.0'));
  assert.ok(html.includes('gap-adaptive-status-pill'));
  assert.ok(html.includes('settings-gap-engine-quant-mode'));
  assert.ok(html.includes('btn-settings-gap-engine-save'));
  assert.ok(html.includes('btn-settings-gap-engine-doctor'));

  const appJs = readRepoFile('app/src/renderer/app.js');
  assert.ok(appJs.includes("String(rt?.runtimeEngine || '').startsWith('rust-embedded-v2.')"));
  assert.ok(appJs.includes("action: 'adaptive_doctor'"));
  assert.ok(appJs.includes('btn-settings-gap-engine-save'));
});
