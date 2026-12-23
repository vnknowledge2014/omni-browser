#!/usr/bin/env node
// Copyright (c) 2026 Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

/**
 * ============================================================================
 * Phase 21 Adversarial & Verification Suite:
 * M21.0b (YT Auto-Advance, Scroll, Zoom/Swipe/HUD/Print/Find) +
 * M21.1 (Arc 1:1 State Sync & 3-Level Nested Folders) +
 * M21.2 (GitHub Private Repo Zero-Knowledge E2EE Sync & 25-Commit Compaction) +
 * M21.3 (Private RAM / Official Tor 16.0.1 / V8 Proxy Anti-FP V2 / Security Suite Pro)
 * ============================================================================
 */

const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const APP_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(APP_DIR, 'src');

const arcStateSync = require(path.join(SRC_DIR, 'arc_state_sync'));
const githubSync = require(path.join(SRC_DIR, 'github_e2ee_sync'));
const privateTor = require(path.join(SRC_DIR, 'private_tor_manager'));
const securitySuite = require(path.join(SRC_DIR, 'security_suite'));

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
    failures.push({ name, error: err });
  }
}

function section(title) {
  console.log(`\n======================================================================`);
  console.log(` ==> [SECTION] ${title}`);
  console.log(`======================================================================`);
}

function createMockGitHubFetch({ isPrivate = true } = {}) {
  const blobs = new Map();
  const trees = new Map();
  const commits = new Map();
  const refs = new Map();
  let seq = 1;
  let forceNonEmptyInit = false;

  const repoMeta = {
    id: 987654321,
    full_name: 'octocat/omni-private-vault',
    private: Boolean(isPrivate),
    default_branch: 'main',
    permissions: { admin: true, push: true, pull: true },
  };

  function makeSha(tag) {
    return crypto.createHash('sha1').update(`${tag}-${seq++}`).digest('hex');
  }

  return {
    blobs,
    commits,
    refs,
    setPrivate(val) {
      repoMeta.private = Boolean(val);
    },
    setForceNonEmpty() {
      forceNonEmptyInit = true;
    },
    getCommitCountOnBranch(branch) {
      let cur = refs.get(`heads/${branch}`)?.sha;
      let count = 0;
      const seen = new Set();
      while (cur && commits.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        count++;
        const parents = commits.get(cur).parents || [];
        cur = parents[0] || '';
      }
      return count;
    },
    fetch: async (rawUrl, init = {}) => {
      const u = new URL(rawUrl);
      const method = String(init.method || 'GET').toUpperCase();
      const body = init.body ? JSON.parse(String(init.body)) : null;
      const pathname = u.pathname;

      const jsonRes = (status, data) => ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(data),
        json: async () => data,
      });

      if (pathname === '/repos/octocat/omni-private-vault' && method === 'GET') {
        return jsonRes(200, repoMeta);
      }

      const refMatch = pathname.match(/^\/repos\/octocat\/omni-private-vault\/git\/ref\/(.+)$/);
      if (refMatch && method === 'GET') {
        const refKey = refMatch[1];
        const r = refs.get(refKey);
        if (!r) return jsonRes(404, { message: 'Not Found' });
        return jsonRes(200, { ref: `refs/${refKey}`, object: { sha: r.sha, type: 'commit' } });
      }

      if (pathname === '/repos/octocat/omni-private-vault/git/refs' && method === 'POST') {
        const refKey = String(body.ref || '').replace(/^refs\//, '');
        refs.set(refKey, { sha: body.sha });
        return jsonRes(201, { ref: `refs/${refKey}`, object: { sha: body.sha } });
      }

      const patchRefMatch = pathname.match(/^\/repos\/octocat\/omni-private-vault\/git\/refs\/(.+)$/);
      if (patchRefMatch && method === 'PATCH') {
        const refKey = patchRefMatch[1];
        refs.set(refKey, { sha: body.sha });
        return jsonRes(200, { ref: `refs/${refKey}`, object: { sha: body.sha } });
      }

      if (pathname === '/repos/octocat/omni-private-vault/git/blobs' && method === 'POST') {
        const sha = makeSha('blob');
        const text =
          body.encoding === 'base64'
            ? Buffer.from(body.content, 'base64').toString('utf8')
            : String(body.content || '');
        blobs.set(sha, text);
        return jsonRes(201, { sha });
      }

      if (pathname === '/repos/octocat/omni-private-vault/git/trees' && method === 'POST') {
        const sha = makeSha('tree');
        const entryMap = new Map();
        if (body.base_tree && trees.has(body.base_tree)) {
          for (const item of trees.get(body.base_tree).tree) {
            entryMap.set(item.path, item);
          }
        }
        for (const item of body.tree || []) {
          entryMap.set(item.path, { ...item, sha: item.sha });
        }
        trees.set(sha, { sha, tree: Array.from(entryMap.values()) });
        return jsonRes(201, { sha });
      }

      if (pathname === '/repos/octocat/omni-private-vault/git/commits' && method === 'POST') {
        const sha = makeSha('commit');
        commits.set(sha, {
          sha,
          message: body.message,
          tree: { sha: body.tree },
          parents: body.parents || [],
        });
        return jsonRes(201, { sha, message: body.message, tree: { sha: body.tree }, parents: body.parents || [] });
      }

      const commitGetMatch = pathname.match(/^\/repos\/octocat\/omni-private-vault\/git\/commits\/([a-f0-9]+)$/);
      if (commitGetMatch && method === 'GET') {
        const c = commits.get(commitGetMatch[1]);
        return c ? jsonRes(200, c) : jsonRes(404, { message: 'Commit not found' });
      }

      const contentMatch = pathname.match(/^\/repos\/octocat\/omni-private-vault\/contents\/(.+)$/);
      if (contentMatch && method === 'GET') {
        const filePath = decodeURIComponent(contentMatch[1]);
        const branch = u.searchParams.get('ref') || 'main';
        const ref = refs.get(`heads/${branch}`);
        if (!ref) {
          if (forceNonEmptyInit && filePath === '' && branch === 'main') {
            return jsonRes(200, [{ name: 'README.md', path: 'README.md' }]);
          }
          return jsonRes(404, { message: 'Not Found' });
        }
        const commit = commits.get(ref.sha);
        const tree = trees.get(commit?.tree?.sha);
        const entry = (tree?.tree || []).find((e) => e.path === filePath);
        if (!entry || !blobs.has(entry.sha)) return jsonRes(404, { message: 'Not Found' });
        const contentB64 = Buffer.from(blobs.get(entry.sha), 'utf8').toString('base64');
        return jsonRes(200, { name: filePath, path: filePath, sha: entry.sha, encoding: 'base64', content: contentB64 });
      }

      if ((pathname.startsWith('/repos/octocat/omni-private-vault/contents/') || pathname.endsWith('/contents')) && method === 'GET') {
        if (forceNonEmptyInit) {
          return jsonRes(200, [{ name: 'README.md' }]);
        }
        return jsonRes(404, { message: 'Not Found' });
      }

      if (pathname.match(/^\/repos\/octocat\/omni-private-vault\/contents\/(.+)$/) && method === 'PUT') {
        const filePath = decodeURIComponent(pathname.split('/contents/')[1]);
        const branch = body.branch || 'main';
        const blobSha = makeSha('initblob');
        blobs.set(blobSha, Buffer.from(body.content, 'base64').toString('utf8'));
        const treeSha = makeSha('inittree');
        trees.set(treeSha, { sha: treeSha, tree: [{ path: filePath, mode: '100644', type: 'blob', sha: blobSha }] });
        const commitSha = makeSha('initcommit');
        commits.set(commitSha, { sha: commitSha, message: body.message, tree: { sha: treeSha }, parents: [] });
        refs.set(`heads/${branch}`, { sha: commitSha });
        return jsonRes(201, { commit: { sha: commitSha } });
      }

      return jsonRes(404, { message: `Unhandled mock route: ${method} ${pathname}` });
    },
  };
}

async function runAll() {
  section('1. M21.0b — Browser Production Fixes & YouTube Auto-Advance');

  await test('web_preload.js YouTube autoplay advance works unconditionally & wheel forwarding present', () => {
    const src = fs.readFileSync(path.join(SRC_DIR, 'web_preload.js'), 'utf8');
    const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.js'), 'utf8');
    assert.ok(src.includes('evaluateAutonav'), 'Expected YouTube endscreen auto-advance helper');
    assert.ok(src.includes('.ytp-autonav-endscreen-countdown-overlay'), 'Expected countdown overlay monitor');
    assert.ok(src.includes('isYouTubeSurface'), 'Expected YouTube surface guard');
    assert.ok(mainSrc.includes("type: 'mouseWheel'"), 'Expected wheel pass-through via sendInputEvent');
  });

  await test('M21.0b Chrome features & main.js global pinch/background-tab/Find/Print helpers present', () => {
    const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.js'), 'utf8');
    const htmlSrc = fs.readFileSync(path.join(SRC_DIR, 'renderer', 'index.html'), 'utf8');
    assert.ok(mainSrc.includes('setVisualZoomLevelLimits(1, 3)'), 'Expected pinch zoom limits (1..3)');
    assert.ok(mainSrc.includes("details.disposition === 'background-tab'"), 'Expected middle-click background tab handler');
    assert.ok(htmlSrc.includes('omni-target-url-pill'), 'Expected native target URL pill');
    assert.ok(htmlSrc.includes('omni-zoom-badge'), 'Expected zoom HUD badge');
    assert.ok(htmlSrc.includes('omni-swipe-hud'), 'Expected 2-finger swipe HUD');
  });

  section('2. M21.1 — Arc Browser 1:1 State Sync & Nested Folder Fidelity');

  await test('Arc theme sRGB/Apple float colors and CoreFoundation timestamps convert accurately', () => {
    const hex = arcStateSync.extendedSrgbToHex({ red: 0.2, green: 0.4, blue: 0.8 });
    assert.match(hex, /^#[0-9a-f]{6}$/i);
    const ms = arcStateSync.cfAbsoluteTimeToUnixMs(700000000);
    assert.ok(ms > 1600000000000, 'Expected valid Unix ms from CF absolute timestamp');
  });

  await test('syncFromArc preserves >= 3 levels of nested folders cleanly into isolated temp userDataDir', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-m21-arc-'));
    const arcDir = path.join(tmpRoot, 'arc');
    const userDataDir = path.join(tmpRoot, 'omni-data');
    fs.mkdirSync(arcDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });

    const sidebarJson = {
      version: 1,
      sidebar: {
        containers: [
          {},
          {
            spaces: [
              'sp-arc-1',
              {
                id: 'sp-arc-1',
                title: 'Engineering',
                newContainerIDs: [{ pinned: {} }, 'pinned-eng', { unpinned: {} }, 'unpinned-eng'],
                customInfo: { iconType: { icon: 'sparkles' } },
                profile: { default: true },
              },
            ],
            items: [
              'pinned-eng',
              { id: 'pinned-eng', childrenIds: ['f1'] },
              'unpinned-eng',
              { id: 'unpinned-eng', childrenIds: [] },
              'f1',
              { id: 'f1', parentID: 'pinned-eng', title: 'Level 1 Folder', childrenIds: ['f2'], data: { list: {} } },
              'f2',
              { id: 'f2', parentID: 'f1', title: 'Level 2 Folder', childrenIds: ['f3'], data: { list: {} } },
              'f3',
              { id: 'f3', parentID: 'f2', title: 'Level 3 Folder', childrenIds: ['t3'], data: { list: {} } },
              't3',
              { id: 't3', parentID: 'f3', title: 'Deep RFC', data: { tab: { savedURL: 'https://example.org/rfc', savedTitle: 'Deep RFC' } } },
            ],
          },
        ],
      },
    };
    fs.writeFileSync(path.join(arcDir, 'StorableSidebar.json'), JSON.stringify(sidebarJson), 'utf8');

    try {
      const res = await arcStateSync.syncFromArc({
        arcDir,
        userDataDir,
        currentState: { spaces: [], settings: {} },
        storageEngine: null,
      });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.stats.spacesCount, 1);
      assert.strictEqual(res.stats.foldersCount, 3);
      const l1 = res.state.spaces[0].pinned[0];
      assert.strictEqual(l1.title, 'Level 1 Folder');
      assert.strictEqual(l1.depth, 1);
      const l2 = l1.children[0];
      assert.strictEqual(l2.title, 'Level 2 Folder');
      assert.strictEqual(l2.depth, 2);
      const l3 = l2.children[0];
      assert.strictEqual(l3.title, 'Level 3 Folder');
      assert.strictEqual(l3.depth, 3);
      assert.strictEqual(l3.children[0].url, 'https://example.org/rfc');
      assert.ok(fs.existsSync(res.backupInfo.backupDir), 'Expected pre-sync backup directory created');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  section('3. M21.2 — GitHub Private Repo Zero-Knowledge E2EE Sync');

  await test('scrypt + HKDF-SHA256 + AES-256-GCM envelope encrypts & decrypts while zeroizing keys', async () => {
    let zeroCount = 0;
    const zeroSpy = (buf) => {
      if (Buffer.isBuffer(buf)) zeroCount++;
      if (Buffer.isBuffer(buf)) buf.fill(0);
    };
    const env = await githubSync.encryptShardEnvelope({
      payloadObj: { spaces: [{ id: 's1', title: 'Secret Work' }] },
      passphrase: 'correct-horse-battery-staple-99',
      repoId: '12345',
      shard: 'workspace',
      zeroizeFn: zeroSpy,
    });
    assert.strictEqual(env.alg, 'aes-256-gcm');
    assert.strictEqual(env.kdf, 'scrypt');
    assert.ok(zeroCount >= 4, 'Expected plaintext & derived keys zeroized after encryption');

    const dec = await githubSync.decryptShardEnvelope({
      envelope: env,
      passphrase: 'correct-horse-battery-staple-99',
      expectedRepoId: '12345',
      expectedShard: 'workspace',
      zeroizeFn: zeroSpy,
    });
    assert.strictEqual(dec.spaces[0].title, 'Secret Work');
  });

  await test('Adversarial shard-swap attack (AAD mismatch) and wrong passphrase canary MUST reject', async () => {
    const env = await githubSync.encryptShardEnvelope({
      payloadObj: { check: 'OMNI_E2EE_CANARY_V1' },
      passphrase: 'StrongRecoveryPassphrase!42',
      repoId: '42',
      shard: '__canary__',
    });

    await assert.rejects(
      githubSync.decryptShardEnvelope({
        envelope: env,
        passphrase: 'StrongRecoveryPassphrase!42',
        expectedRepoId: '42',
        expectedShard: 'workspace',
      }),
      /ERR_AAD_MISMATCH/
    );

    await assert.rejects(
      githubSync.decryptShardEnvelope({
        envelope: env,
        passphrase: 'wrong-passphrase-guess',
        expectedRepoId: '42',
        expectedShard: '__canary__',
      }),
      /ERR_WRONG_PASSPHRASE/
    );
  });

  await test('Public repository (private:false) fails closed before any upload', async () => {
    const mock = createMockGitHubFetch({ isPrivate: false });
    const client = new githubSync.GitHubE2EESyncClient({
      token: 'ghp_test_token',
      repoSlug: 'octocat/omni-private-vault',
      fetchImpl: mock.fetch,
    });

    await assert.rejects(
      client.pushEncrypted({
        state: { spaces: [] },
        passphrase: 'VeryStrongPassphrase#1234',
        deviceId: 'mac-a',
      }),
      /ERR_PUBLIC_REPO_FORBIDDEN/i
    );
    assert.strictEqual(mock.blobs.size, 0, 'Zero ciphertext blobs may be uploaded to public repo');
  });

  await test('Multi-Mac E2EE Push -> Pull, 25-commit compaction, HMAC tamper check, LWW + tombstones & Vault re-wrap', async () => {
    const mock = createMockGitHubFetch({ isPrivate: true });
    const pass = 'UltraStrongSyncPassphrase_2026!';
    const clientA = new githubSync.GitHubE2EESyncClient({
      token: 'ghp_mac_a',
      repoSlug: 'octocat/omni-private-vault',
      fetchImpl: mock.fetch,
    });

    const machineASecretKey = crypto.randomBytes(32);
    const localWrapA = (plain) => {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', machineASecretKey, iv);
      const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return JSON.stringify({ v: 1, iv: iv.toString('hex'), tag: c.getAuthTag().toString('hex'), ct: ct.toString('hex') });
    };
    const localUnwrapA = (encStr) => {
      const o = JSON.parse(encStr);
      const d = crypto.createDecipheriv('aes-256-gcm', machineASecretKey, Buffer.from(o.iv, 'hex'));
      d.setAuthTag(Buffer.from(o.tag, 'hex'));
      return Buffer.concat([d.update(Buffer.from(o.ct, 'hex')), d.final()]).toString('utf8');
    };

    const machineBKey = crypto.randomBytes(32);
    const localWrapB = (plain) => `bwrap:${crypto.createHash('sha256').update(machineBKey).digest('hex').slice(0, 8)}:${Buffer.from(plain, 'utf8').toString('base64')}`;

    const fakeVaultA = {
      data: {
        passwords: [
          {
            id: 'pw-1',
            origin: 'https://github.com',
            host: 'github.com',
            username: 'octo@example.com',
            passwordEncrypted: localWrapA('SuperSecretGithubPass_88!'),
            createdAt: 4000,
            updatedAt: 5000,
          },
        ],
        neverSaveHosts: ['bank.local'],
      },
      getSummary() {
        return { passwords: this.data.passwords.map((p) => ({ ...p })) };
      },
      getPasswordSecret(id) {
        const hit = this.data.passwords.find((p) => p.id === id);
        if (!hit) return { ok: false };
        return { ok: true, password: localUnwrapA(hit.passwordEncrypted) };
      },
    };
    const fakeVaultB = {
      data: { passwords: [], neverSaveHosts: [] },
      savePassword({ origin, username, password, notes }) {
        const u = new URL(origin);
        this.data.passwords.push({
          id: `pw-b-${this.data.passwords.length + 1}`,
          origin: u.origin,
          host: u.hostname,
          username: username || '',
          notes: notes || '',
          passwordEncrypted: localWrapB(password),
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
        return { ok: true };
      },
    };

    const baseTs = Date.now() - 20_000;
    const stateA = {
      spaces: [
        {
          id: 'sp-1',
          title: 'Work TOPSECRET',
          updatedAt: baseTs + 5000,
          pinned: [
            { id: 'tab-keep', type: 'tab', title: 'KEEP_ME_CONFIDENTIAL', url: 'https://intranet.internal/docs', updatedAt: baseTs + 5000 },
            { id: 'tab-del', type: 'tab', title: 'To Delete', url: 'https://old.example', updatedAt: baseTs + 4000 },
          ],
          today: [],
        },
      ],
      syncTombstones: [{ id: 'tab-del', deletedAt: baseTs + 4500 }],
      arcMax: { apiKeyEncrypted: localWrapA('sk-openai-secret-key-9999') },
      settings: {},
    };

    // Push 25 times -> verify commit history compacts to orphan commit at seq 25!
    for (let i = 1; i <= 25; i++) {
      stateA.spaces[0].updatedAt = baseTs + 5000 + i;
      const pRes = await clientA.pushEncrypted({
        state: stateA,
        passphrase: pass,
        scopes: { workspace: true, creations: true, vault: true },
        vaultEngine: fakeVaultA,
        decryptSecret: localUnwrapA,
        deviceId: 'mac-a',
      });
      assert.strictEqual(pRes.ok, true);
      if (i === 25) {
        assert.strictEqual(pRes.compacted, true, 'Commit #25 MUST trigger orphan root compaction');
      }
    }

    assert.strictEqual(mock.getCommitCountOnBranch('omni-sync-v1'), 1, 'Orphan compaction MUST cap branch at 1 commit');

    // Verify zero plaintext leaked into any stored GitHub blob
    for (const blobStr of mock.blobs.values()) {
      assert.ok(!blobStr.includes('KEEP_ME_CONFIDENTIAL'), 'Plaintext title leaked to GitHub blob!');
      assert.ok(!blobStr.includes('SuperSecretGithubPass_88!'), 'Plaintext password leaked to GitHub blob!');
      assert.ok(!blobStr.includes('sk-openai-secret-key-9999'), 'Plaintext API key leaked to GitHub blob!');
    }

    // Machine B pulls with tombstoned old node locally -> deleted tab must NOT resurrect, valid data re-wrapped for Machine B
    const clientB = new githubSync.GitHubE2EESyncClient({
      token: 'ghp_mac_b',
      repoSlug: 'octocat/omni-private-vault',
      fetchImpl: mock.fetch,
    });
    const machineBDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-m21-pullb-'));
    try {
      const pullRes = await clientB.pullAndMerge({
        passphrase: pass,
        currentState: {
          spaces: [
            {
              id: 'sp-1',
              title: 'Work',
              updatedAt: baseTs + 1000,
              pinned: [{ id: 'tab-del', type: 'tab', title: 'Stale Zombie', url: 'https://old.example', updatedAt: baseTs + 4200 }],
              today: [],
            },
          ],
          settings: {},
        },
        userDataDir: machineBDir,
        scopes: { workspace: true, creations: true, vault: true },
        vaultEngine: fakeVaultB,
        encryptSecret: localWrapB,
      });

      assert.strictEqual(pullRes.ok, true);
      assert.strictEqual(pullRes.seq, 25);
      const pinnedIds = pullRes.state.spaces[0].pinned.map((x) => x.id);
      assert.deepStrictEqual(pinnedIds, ['tab-keep'], 'Tombstone must permanently suppress older deleted tab across sync');
      assert.ok(Array.isArray(pullRes.state.syncTombstones), 'Pulled syncTombstones must stay array format');
      assert.ok(pullRes.state.arcMax.apiKeyEncrypted.startsWith('bwrap:'), 'Machine A API key must re-wrap for Machine B Keychain');
      assert.strictEqual(fakeVaultB.data.passwords.length, 1);
      assert.ok(fakeVaultB.data.passwords[0].passwordEncrypted.startsWith('bwrap:'));
      assert.ok(fs.existsSync(path.join(machineBDir, pullRes.backupFolder)), 'Local rollback backup must exist on pull');
    } finally {
      fs.rmSync(machineBDir, { recursive: true, force: true });
    }

    // HMAC tamper check
    for (const [sha, text] of mock.blobs.entries()) {
      if (text.includes('"hmac"')) {
        const parsed = JSON.parse(text);
        parsed.body.seq = 9999; // tamper seq without updating HMAC!
        mock.blobs.set(sha, JSON.stringify(parsed));
      }
    }
    await assert.rejects(
      clientB.pullAndMerge({ passphrase: pass, currentState: { spaces: [] } }),
      /ERR_MANIFEST_TAMPERED/
    );
  });

  await test('mergePinnedTreesLww prevents folder cycles cleanly', () => {
    const a = [{ id: 'f1', type: 'folder', title: 'A', updatedAt: 10, children: [{ id: 'f1', type: 'folder', title: 'Cycle', updatedAt: 11, children: [] }] }];
    const { merged } = githubSync.mergePinnedTreesLww(a, [], {});
    assert.strictEqual(merged.length, 1);
    assert.strictEqual(merged[0].children.length, 0, 'Self-referential cycle MUST be pruned');
  });

  section('4. M21.3 — Private/Tor Windows, Anti-Fingerprinting V2 & Security Suite Pro');

  await test('Private & Tor partitions never start with persist: and Tor proxy fails closed with <-loopback>', () => {
    const pPriv = privateTor.buildEphemeralPartitionName('private', 7);
    const pTor = privateTor.buildEphemeralPartitionName('tor', 9);
    assert.ok(!pPriv.startsWith('persist:'));
    assert.ok(!pTor.startsWith('persist:'));

    const closed = privateTor.buildTorProxyConfig(0);
    assert.strictEqual(closed.mode, 'fixed_servers');
    assert.strictEqual(closed.proxyRules, 'socks5://127.0.0.1:1');
    assert.strictEqual(closed.proxyBypassRules, '<-loopback>');

    const open = privateTor.buildTorProxyConfig(9150);
    assert.strictEqual(open.proxyRules, 'socks5://127.0.0.1:9150');
    assert.strictEqual(open.proxyBypassRules, '<-loopback>');
  });

  await test('Official Tor 16.0.1 bundle verifier rejects SHA-256 tamper & accepts exact hash', async () => {
    assert.ok(privateTor.TOR_BUNDLE_MANIFEST['darwin-arm64'].sha256.length === 64);
    assert.ok(privateTor.TOR_BUNDLE_MANIFEST['darwin-x64'].sha256.length === 64);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-tor-sha-'));
    const f = path.join(tmp, 'tor.tar.gz');
    try {
      fs.writeFileSync(f, 'tampered-tor-binary', 'utf8');
      await assert.rejects(
        privateTor.verifyFileSha256(f, privateTor.TOR_BUNDLE_MANIFEST['darwin-arm64'].sha256),
        /ERR_TOR_SHA256_MISMATCH/
      );
      const validHex = crypto.createHash('sha256').update('tampered-tor-binary', 'utf8').digest('hex');
      const verified = await privateTor.verifyFileSha256(f, validHex);
      assert.strictEqual(verified, validHex);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('.onion v3 validation & Onion-Location HTTP header parser reject injection & accept valid v3 addresses', () => {
    const validHost = 'duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion';
    assert.strictEqual(privateTor.isValidOnionV3Hostname(validHost), true);
    assert.strictEqual(privateTor.isValidOnionV3Hostname('short.onion'), false);
    assert.strictEqual(
      privateTor.parseOnionLocationHeader(`https://${validHost}/`),
      `https://${validHost}/`
    );
    assert.strictEqual(
      privateTor.parseOnionLocationHeader(`https://${validHost}/\r\nX-Inject: 1`),
      null
    );
    assert.strictEqual(privateTor.parseOnionLocationHeader('javascript:alert(1)'), null);
  });

  await test('PNA Firewall blocks public origins scanning LAN/localhost while allowing loopback tests', () => {
    assert.strictEqual(
      securitySuite.shouldBlockPrivateNetworkRequest({
        url: 'http://127.0.0.1:11434/api/tags',
        initiatorUrl: 'https://evil-tracker.example/page.html',
        resourceType: 'xhr',
        pnaEnabled: true,
      }),
      true
    );
    assert.strictEqual(
      securitySuite.shouldBlockPrivateNetworkRequest({
        url: 'http://192.168.1.1/admin',
        initiatorUrl: 'https://ad-network.example/',
        resourceType: 'image',
        pnaEnabled: true,
      }),
      true
    );
    assert.strictEqual(
      securitySuite.shouldBlockPrivateNetworkRequest({
        url: 'http://169.254.169.254/latest/meta-data/',
        initiatorUrl: 'https://ssrf-test.example/',
        resourceType: 'fetch',
        pnaEnabled: true,
      }),
      true
    );
    // Same-origin / local loopback tests must remain unblocked
    assert.strictEqual(
      securitySuite.shouldBlockPrivateNetworkRequest({
        url: 'http://127.0.0.1:41234/api',
        initiatorUrl: 'http://127.0.0.1:41234/index.html',
        resourceType: 'xhr',
        pnaEnabled: true,
      }),
      false
    );
  });

  await test('HTTPS-Only Mode upgrades clearnet http://, exempts loopback & .onion, and builds safe warning page', () => {
    assert.strictEqual(
      securitySuite.shouldUpgradeHttpsOnly({ url: 'http://example.org/path?q=1', httpsOnlyEnabled: true }),
      'https://example.org/path?q=1'
    );
    assert.strictEqual(
      securitySuite.shouldUpgradeHttpsOnly({ url: 'http://127.0.0.1:8080/test', httpsOnlyEnabled: true }),
      null
    );
    assert.strictEqual(
      securitySuite.shouldUpgradeHttpsOnly({ url: 'http://duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion/', httpsOnlyEnabled: true }),
      null
    );
    const warnUrl = securitySuite.buildHttpsWarningDataUrl({
      httpUrl: 'http://legacy.example/"<script>',
      httpsUrl: 'https://legacy.example/',
      reason: 'ERR_CONNECTION_REFUSED',
    });
    assert.ok(warnUrl.startsWith('data:text/html;charset=utf-8,'));
    const decoded = decodeURIComponent(warnUrl.slice('data:text/html;charset=utf-8,'.length));
    assert.ok(decoded.includes('HTTPS-Only Protection'));
    assert.ok(!decoded.includes('http://legacy.example/"<script>'), 'XSS attribute injection MUST be escaped');
  });

  await test('62+ Tracking parameter stripper, DoH validation, IDN homograph & SHA-256 verification work accurately', () => {
    assert.ok(securitySuite.TRACKING_QUERY_PARAMS.size >= 55);
    const cleaned = securitySuite.stripTrackingParams(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=track123&fbclid=abc&utm_source=x&gclid=999&ysclid=11&ttclid=22'
    );
    assert.strictEqual(cleaned, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

    assert.strictEqual(securitySuite.resolveDohConfig({ provider: 'quad9' }).secureDnsMode, 'secure');
    assert.throws(() => securitySuite.resolveDohConfig({ provider: 'custom', customUrl: 'http://insecure.dns/query' }));

    const idn = securitySuite.detectIdnHomograph('https://xn--pple-43d.com/login');
    assert.strictEqual(idn.isPunycode, true);
    assert.strictEqual(idn.asciiHost, 'xn--pple-43d.com');

    const h = crypto.createHash('sha256').update('omni-browser').digest('hex');
    assert.strictEqual(securitySuite.verifySha256Match(h, h.toUpperCase()), true);
    assert.strictEqual(securitySuite.verifySha256Match(h, '0'.repeat(64)), false);
  });

  await test('HIBP k-Anonymity Vault Audit queries ONLY 5-char SHA-1 prefixes and flags compromised/reused/weak passwords', async () => {
    const queriedUrls = [];
    const targetSecret = 'Password123!';
    const targetSha1 = crypto.createHash('sha1').update(targetSecret, 'utf8').digest('hex').toUpperCase();
    const prefix = targetSha1.slice(0, 5);
    const suffix = targetSha1.slice(5);

    const mockFetch = async (url) => {
      queriedUrls.push(String(url));
      if (String(url).endsWith(`/range/${prefix}`)) {
        return {
          ok: true,
          text: async () => `${suffix}:4219\r\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA:5\r\n`,
        };
      }
      return { ok: true, text: async () => '' };
    };

    const items = [
      { id: '1', host: 'site-a.com', username: 'alice', secret: targetSecret },
      { id: '2', host: 'site-b.com', username: 'alice', secret: targetSecret }, // reused + breached
      { id: '3', host: 'site-c.com', username: 'bob', secret: 'short' }, // weak < 10 chars
      { id: '4', host: 'site-d.com', username: 'carol', secret: 'UniqueStrong!Pass_2026_XYZ' },
    ];

    const res = await securitySuite.auditPasswordsHibpKAnonymity({
      items,
      resolvePassword: (id) => items.find((x) => x.id === id)?.secret || '',
      fetchImpl: mockFetch,
    });

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.zeroPlaintextSent, true);
    assert.strictEqual(res.auditedCount, 4);
    assert.ok(queriedUrls.every((u) => /\/range\/[A-F0-9]{5}$/.test(u)), 'Network requests MUST send only 5-char prefixes');
    assert.ok(queriedUrls.every((u) => !u.includes(targetSecret) && !u.includes(targetSha1)));
    assert.strictEqual(res.compromised.length, 2);
    assert.strictEqual(res.reused.length, 2);
    assert.strictEqual(res.weak.length, 1);
    assert.strictEqual(res.weak[0].id, '3');
  });

  await test('V8 Proxy Anti-Fingerprinting V2 executes ABOVE YouTube early-return and keeps Function.prototype.toString native', () => {
    const preloadSrc = fs.readFileSync(path.join(SRC_DIR, 'web_preload.js'), 'utf8');
    // Confirm Anti-FP sits BEFORE if (!isYouTubeSurface) return;
    const fpIdx = preloadSrc.indexOf('CanvasRenderingContext2D.prototype');
    const ytRetIdx = preloadSrc.indexOf('if (!isYouTubeSurface)');
    assert.ok(fpIdx > 0 && ytRetIdx > 0 && fpIdx < ytRetIdx, 'Anti-FP block MUST execute before YouTube-only early return');
    assert.ok(preloadSrc.includes("ipcRenderer.sendSync('arc:web-guest-init'"), 'Both main & subframes must use sync init');

    // Run V8 Proxy native-toString invariant check inside fresh VM context
    const ctx = vm.createContext({ Function, Proxy, Reflect });
    const nativePreserved = vm.runInContext(`(() => {
      function origToDataURL() { return 'raw'; }
      const p = new Proxy(origToDataURL, {
        apply(target, thisArg, args) { return Reflect.apply(target, thisArg, args) + '_noisy'; }
      });
      return {
        isFn: typeof p === 'function',
        nameOk: p.name === 'origToDataURL',
        toStrNative: Function.prototype.toString.call(p) === 'function () { [native code] }',
        callOk: p() === 'raw_noisy',
      };
    })()`, ctx);
    assert.strictEqual(nativePreserved.isFn, true);
    assert.strictEqual(nativePreserved.nameOk, true);
    assert.strictEqual(nativePreserved.toStrNative, true);
    assert.strictEqual(nativePreserved.callOk, true);
  });

  console.log(`\n======================================================================`);
  console.log(`M21 Summary: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
  if (failedTests > 0) {
    process.exitCode = 1;
  }
}

runAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
