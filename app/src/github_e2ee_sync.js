// Copyright (c) 2026 Omni Browser Authors. All rights reserved.
// Zero-Knowledge E2EE Cloud Sync via GitHub Private Repository (M21.2)

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');

const DEFAULT_SYNC_BRANCH = 'omni-sync-v1';
const SCRYPT_PARAMS = Object.freeze({ N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const COMMIT_COMPACT_INTERVAL = 25;

function defaultZeroizeBuffer(buf) {
  if (Buffer.isBuffer(buf)) {
    buf.fill(0);
  }
}

function validateRepoSlug(repoSlug) {
  const clean = String(repoSlug || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '');
  const match = clean.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!match) {
    throw new Error('ERR_INVALID_REPO: Repository must be in "owner/repo" format.');
  }
  return { owner: match[1], repo: match[2], fullName: `${match[1]}/${match[2]}` };
}

function validateApiBaseUrl(rawBase) {
  const base = String(rawBase || 'https://api.github.com').trim().replace(/\/+$/, '');
  const u = new URL(base);
  const isLoopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'https:' && !isLoopback) {
    throw new Error('ERR_TLS_REQUIRED: GitHub Sync requires HTTPS.');
  }
  return base;
}

function deriveKeysFromPassphrase(passphrase, saltBuf, zeroizeFn = defaultZeroizeBuffer) {
  return new Promise((resolve, reject) => {
    const passStr = typeof passphrase === 'string' ? passphrase : '';
    if (!passStr || passStr.length < 8) {
      reject(new Error('ERR_WEAK_PASSPHRASE: Recovery passphrase must be at least 8 characters.'));
      return;
    }
    const passBuf = Buffer.from(passStr, 'utf8');
    crypto.scrypt(passBuf, saltBuf, 32, SCRYPT_PARAMS, (err, masterKey) => {
      zeroizeFn(passBuf);
      if (err) {
        reject(err);
        return;
      }
      try {
        const encKeyRaw = crypto.hkdfSync('sha256', masterKey, saltBuf, Buffer.from('omni-e2ee-enc-v1'), 32);
        const macKeyRaw = crypto.hkdfSync('sha256', masterKey, saltBuf, Buffer.from('omni-e2ee-mac-v1'), 32);
        const encKey = Buffer.from(encKeyRaw);
        const macKey = Buffer.from(macKeyRaw);
        zeroizeFn(masterKey);
        resolve({ encKey, macKey });
      } catch (hkdfErr) {
        zeroizeFn(masterKey);
        reject(hkdfErr);
      }
    });
  });
}

function compressPayload(jsonBuf, rustCore = null) {
  if (rustCore?.available && typeof rustCore.mod?.lz4Compress === 'function') {
    try {
      const out = Buffer.from(rustCore.mod.lz4Compress(jsonBuf));
      return { buf: out, comp: 'lz4' };
    } catch (_err) {}
  }
  return { buf: zlib.gzipSync(jsonBuf, { level: 6 }), comp: 'gzip' };
}

function decompressPayload(buf, comp, rustCore = null) {
  if (comp === 'lz4') {
    if (!rustCore?.available || typeof rustCore.mod?.lz4Decompress !== 'function') {
      throw new Error('ERR_LZ4_UNAVAILABLE: Native LZ4 decoder unavailable.');
    }
    return Buffer.from(rustCore.mod.lz4Decompress(buf));
  }
  if (comp === 'gzip') {
    return zlib.gunzipSync(buf);
  }
  return buf;
}

async function encryptShardEnvelope({
  payloadObj,
  passphrase,
  repoId,
  shard,
  saltBuf = null,
  rustCore = null,
  zeroizeFn = defaultZeroizeBuffer,
}) {
  const salt = saltBuf && Buffer.isBuffer(saltBuf) ? Buffer.from(saltBuf) : crypto.randomBytes(32);
  const nonce = crypto.randomBytes(12);
  const aadObj = { v: 1, repoId: String(repoId), shard: String(shard) };
  const aadBuf = Buffer.from(JSON.stringify(aadObj), 'utf8');
  const jsonBuf = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const { buf: plainCompressed, comp } = compressPayload(jsonBuf, rustCore);
  zeroizeFn(jsonBuf);

  let keys = null;
  try {
    keys = await deriveKeysFromPassphrase(passphrase, salt, zeroizeFn);
    const cipher = crypto.createCipheriv('aes-256-gcm', keys.encKey, nonce);
    cipher.setAAD(aadBuf);
    const ct = Buffer.concat([cipher.update(plainCompressed), cipher.final()]);
    const tag = cipher.getAuthTag();
    zeroizeFn(plainCompressed);
    return {
      v: 1,
      alg: 'aes-256-gcm',
      kdf: 'scrypt',
      kdfParams: { N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p },
      salt: salt.toString('base64'),
      nonce: nonce.toString('base64'),
      comp,
      aad: aadObj,
      tag: tag.toString('base64'),
      ct: ct.toString('base64'),
    };
  } finally {
    if (keys) {
      zeroizeFn(keys.encKey);
      zeroizeFn(keys.macKey);
    }
  }
}

async function decryptShardEnvelope({
  envelope,
  passphrase,
  expectedRepoId,
  expectedShard,
  rustCore = null,
  zeroizeFn = defaultZeroizeBuffer,
}) {
  if (!envelope || typeof envelope !== 'object' || envelope.v !== 1 || envelope.alg !== 'aes-256-gcm') {
    throw new Error('ERR_CORRUPT_ENVELOPE: Unsupported E2EE shard format.');
  }
  const aad = envelope.aad || {};
  if (aad.repoId !== String(expectedRepoId) || aad.shard !== String(expectedShard)) {
    throw new Error('ERR_AAD_MISMATCH: Shard metadata mismatch (possible shard swap attack).');
  }
  const salt = Buffer.from(String(envelope.salt || ''), 'base64');
  const nonce = Buffer.from(String(envelope.nonce || ''), 'base64');
  const tag = Buffer.from(String(envelope.tag || ''), 'base64');
  const ct = Buffer.from(String(envelope.ct || ''), 'base64');
  if (salt.length !== 32 || nonce.length !== 12 || tag.length !== 16) {
    throw new Error('ERR_CORRUPT_ENVELOPE: Invalid cryptographic parameters.');
  }
  const aadBuf = Buffer.from(JSON.stringify({ v: 1, repoId: String(expectedRepoId), shard: String(expectedShard) }), 'utf8');

  let keys = null;
  let compressedBuf = null;
  let jsonBuf = null;
  try {
    keys = await deriveKeysFromPassphrase(passphrase, salt, zeroizeFn);
    const decipher = crypto.createDecipheriv('aes-256-gcm', keys.encKey, nonce);
    decipher.setAAD(aadBuf);
    decipher.setAuthTag(tag);
    compressedBuf = Buffer.concat([decipher.update(ct), decipher.final()]);
    jsonBuf = decompressPayload(compressedBuf, envelope.comp || 'raw', rustCore);
    return JSON.parse(jsonBuf.toString('utf8'));
  } catch (err) {
    if (String(expectedShard) === '__canary__') {
      const wrapErr = new Error('ERR_WRONG_PASSPHRASE: Recovery passphrase is incorrect or canary corrupted.');
      wrapErr.cause = err;
      throw wrapErr;
    }
    throw err;
  } finally {
    if (compressedBuf) zeroizeFn(compressedBuf);
    if (jsonBuf) zeroizeFn(jsonBuf);
    if (keys) {
      zeroizeFn(keys.encKey);
      zeroizeFn(keys.macKey);
    }
  }
}

async function computeManifestHmac({ manifestBody, passphrase, saltBuf, zeroizeFn = defaultZeroizeBuffer }) {
  let keys = null;
  try {
    keys = await deriveKeysFromPassphrase(passphrase, saltBuf, zeroizeFn);
    return crypto.createHmac('sha256', keys.macKey).update(JSON.stringify(manifestBody)).digest('hex');
  } finally {
    if (keys) {
      zeroizeFn(keys.encKey);
      zeroizeFn(keys.macKey);
    }
  }
}

async function verifyManifestHmac({ manifest, passphrase, canaryEnvelope, zeroizeFn = defaultZeroizeBuffer }) {
  if (!manifest || typeof manifest !== 'object' || !manifest.hmac || !manifest.body) {
    throw new Error('ERR_MANIFEST_UNSIGNED: Remote sync manifest missing HMAC signature.');
  }
  const salt = Buffer.from(String(canaryEnvelope?.salt || ''), 'base64');
  if (salt.length !== 32) {
    throw new Error('ERR_CORRUPT_CANARY: Invalid salt in canary.enc.');
  }
  const expectedHex = await computeManifestHmac({
    manifestBody: manifest.body,
    passphrase,
    saltBuf: salt,
    zeroizeFn,
  });
  const got = Buffer.from(String(manifest.hmac), 'hex');
  const exp = Buffer.from(expectedHex, 'hex');
  if (got.length !== exp.length || !crypto.timingSafeEqual(got, exp)) {
    throw new Error('ERR_MANIFEST_TAMPERED: Manifest HMAC verification failed.');
  }
  return true;
}

function sha256Hex(strOrBuf) {
  return crypto.createHash('sha256').update(strOrBuf).digest('hex');
}

// Cycle-free recursive pinned tree LWW merge with tombstone pruning (>30d)
function pruneTombstones(tombstones = {}, now = Date.now()) {
  const out = {};
  const recordOne = (rawId, rawDeletedAt) => {
    const id = String(rawId || '').trim();
    const deletedAt = Number(rawDeletedAt);
    if (!id || !Number.isFinite(deletedAt) || deletedAt <= 0) return;
    if (now - deletedAt <= TOMBSTONE_TTL_MS) {
      if (!out[id] || deletedAt > out[id].deletedAt) {
        out[id] = { deletedAt };
      }
    }
  };
  if (Array.isArray(tombstones)) {
    for (const item of tombstones) {
      if (item && typeof item === 'object') {
        recordOne(item.id, item.deletedAt);
      }
    }
  } else if (tombstones && typeof tombstones === 'object') {
    for (const [id, rec] of Object.entries(tombstones)) {
      if (rec && typeof rec === 'object') {
        recordOne(rec.id || id, rec.deletedAt);
      } else if (typeof rec === 'number') {
        recordOne(id, rec);
      }
    }
  }
  return out;
}

function tombstonesMapToArray(tombMap = {}) {
  return Object.entries(tombMap || {})
    .map(([id, rec]) => ({ id, deletedAt: Number(rec?.deletedAt || 0) }))
    .filter((item) => item.id && item.deletedAt > 0)
    .sort((a, b) => a.deletedAt - b.deletedAt)
    .slice(-500);
}

function stampNodesUpdatedAt(nodes = [], fallbackTs = Date.now()) {
  if (!Array.isArray(nodes)) return [];
  return nodes.map((n) => {
    if (!n || typeof n !== 'object') return n;
    const copy = { ...n, updatedAt: Number(n.updatedAt || n.lastActiveAt || n.createdAt || fallbackTs) };
    if (Array.isArray(n.children)) {
      copy.children = stampNodesUpdatedAt(n.children, copy.updatedAt);
    }
    return copy;
  });
}

function mergePinnedTreesLww(localNodes = [], remoteNodes = [], tombstones = {}, now = Date.now()) {
  const cleanTombs = pruneTombstones(tombstones, now);
  const seenIds = new Set();

  function mergeList(listA = [], listB = [], ancestorFolders = new Set()) {
    const byId = new Map();
    const order = [];
    for (const raw of [...(listA || []), ...(listB || [])]) {
      if (!raw || !raw.id) continue;
      const node = { ...raw, updatedAt: Number(raw.updatedAt || raw.lastActiveAt || raw.createdAt || 0) };
      const tomb = cleanTombs[node.id];
      if (tomb && tomb.deletedAt >= node.updatedAt) {
        continue;
      }
      if (!byId.has(node.id)) {
        byId.set(node.id, node);
        order.push(node.id);
      } else {
        const prev = byId.get(node.id);
        const newer = node.updatedAt > prev.updatedAt ? node : prev;
        const older = newer === node ? prev : node;
        const mergedNode = { ...older, ...newer };
        if (mergedNode.type === 'folder' || mergedNode.type === 'live_folder') {
          mergedNode.children = [...(older.children || []), ...(newer.children || [])];
        }
        byId.set(node.id, mergedNode);
      }
    }

    const result = [];
    for (const id of order) {
      if (seenIds.has(id) || ancestorFolders.has(id)) continue;
      const item = byId.get(id);
      if (!item) continue;
      seenIds.add(id);
      if (item.type === 'folder' || item.type === 'live_folder') {
        const nextAnc = new Set(ancestorFolders);
        nextAnc.add(id);
        const rawChildren = Array.isArray(item.children) ? item.children : [];
        const localChildren = (listA.find((x) => x?.id === id)?.children) || [];
        const remoteChildren = (listB.find((x) => x?.id === id)?.children) || [];
        const baseChildren = localChildren.length || remoteChildren.length
          ? mergeList(localChildren, remoteChildren, nextAnc)
          : mergeList(rawChildren, [], nextAnc);
        item.children = baseChildren;
      }
      result.push(item);
    }
    return result;
  }

  return { merged: mergeList(localNodes, remoteNodes, new Set()), tombstones: cleanTombs };
}

function mergeByIdLww(localArr = [], remoteArr = [], tombstones = {}, idKey = 'id') {
  const byId = new Map();
  const order = [];
  for (const item of [...(localArr || []), ...(remoteArr || [])]) {
    if (!item || !item[idKey]) continue;
    const id = String(item[idKey]);
    const ts = Number(item.updatedAt || item.lastActiveAt || item.createdAt || 0);
    if (tombstones[id] && tombstones[id].deletedAt >= ts) continue;
    if (!byId.has(id) || ts > Number(byId.get(id).updatedAt || byId.get(id).createdAt || 0)) {
      byId.set(id, { ...item });
      if (!order.includes(id)) order.push(id);
    }
  }
  return order.map((id) => byId.get(id));
}

function sanitizeWorkspaceForSync(state = {}) {
  const settingsCopy = Object.assign({}, state.settings || {});
  const clone = {
    version: state.version || 10,
    syncedAt: Date.now(),
    sidebarWidth: state.sidebarWidth || 244,
    sidebarHidden: Boolean(state.sidebarHidden),
    activeSpaceId: state.activeSpaceId || null,
    spaces: (state.spaces || []).map((sp) => ({
      ...sp,
      updatedAt: Number(sp.updatedAt || state.updatedAt || Date.now()),
      pinned: stampNodesUpdatedAt(sp.pinned || []),
      today: stampNodesUpdatedAt(sp.today || []),
    })),
    favoritesByProfile: JSON.parse(JSON.stringify(state.favoritesByProfile || {})),
    atcRules: JSON.parse(JSON.stringify(state.atcRules || [])),
    settings: settingsCopy,
    autoArchiveHours: state.autoArchiveHours ?? 12,
    tombstones: pruneTombstones(state.syncTombstones || {}),
  };
  // Strip any stray key material from workspace shard unconditionally
  delete clone.arcMax;
  delete clone.vault;
  delete clone.cloudSync;
  return clone;
}

function sanitizeCreationsForSync(state = {}, diaThreads = []) {
  return {
    syncedAt: Date.now(),
    easels: JSON.parse(JSON.stringify(state.easels || [])),
    notes: JSON.parse(JSON.stringify(state.notes || [])),
    boosts: JSON.parse(JSON.stringify(state.boosts || {})),
    diaSkills: JSON.parse(JSON.stringify(state.diaSkills || [])),
    diaThreads: JSON.parse(JSON.stringify(Array.isArray(diaThreads) ? diaThreads : (state.diaThreads || state.re_arc_dia_threads || []))),
  };
}

function buildVaultShardPayload({ state, vaultEngine, decryptSecret, zeroizeFn = defaultZeroizeBuffer }) {
  const credentials = [];
  if (vaultEngine && typeof vaultEngine.getSummary === 'function') {
    const summary = vaultEngine.getSummary('');
    for (const item of summary.passwords || []) {
      const secretRes = vaultEngine.getPasswordSecret(item.id);
      if (secretRes?.ok && secretRes.password) {
        credentials.push({
          id: item.id,
          origin: item.origin,
          host: item.host,
          username: item.username,
          notes: item.notes || '',
          password: secretRes.password,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
        });
      }
    }
  }

  // Unwrap AI provider API keys from local safeStorage into E2EE plain transport ONLY inside vault.enc
  const aiApiKeys = {};
  const maxCfg = state?.arcMax || {};
  const scopedMap = maxCfg.apiKeysByScope || {};
  for (const [scopeKey, encBlob] of Object.entries(scopedMap)) {
    if (!encBlob) continue;
    try {
      const plain = decryptSecret ? decryptSecret(encBlob) : '';
      if (plain) aiApiKeys[scopeKey] = plain;
    } catch (_err) {}
  }
  let aiActiveApiKey = '';
  if (maxCfg.apiKeyEncrypted) {
    try {
      const plainPrimary = decryptSecret ? decryptSecret(maxCfg.apiKeyEncrypted) : '';
      if (plainPrimary) aiActiveApiKey = plainPrimary;
    } catch (_err) {}
  }

  return {
    syncedAt: Date.now(),
    credentials,
    aiApiKeys,
    aiActiveApiKey,
    aiActiveApiScope: maxCfg.apiKeyScope || '',
    arcMaxConfig: {
      provider: maxCfg.provider || 'ollama_local',
      endpoint: maxCfg.endpoint || '',
      model: maxCfg.model || '',
    },
  };
}

function applyVaultShardOnPull({
  vaultPayload,
  targetState,
  vaultEngine,
  encryptSecret,
  zeroizeFn = defaultZeroizeBuffer,
}) {
  if (!vaultPayload || typeof vaultPayload !== 'object') return { restoredCredentials: 0, restoredKeys: 0 };
  let restoredCredentials = 0;
  let restoredKeys = 0;

  if (vaultEngine && Array.isArray(vaultPayload.credentials)) {
    for (const cred of vaultPayload.credentials) {
      if (!cred?.origin || !cred?.password) continue;
      vaultEngine.savePassword({
        origin: cred.origin,
        username: cred.username || '',
        password: cred.password,
        notes: cred.notes || '',
      });
      restoredCredentials++;
    }
  }

  if (vaultPayload.aiApiKeys && typeof vaultPayload.aiApiKeys === 'object' && encryptSecret) {
    targetState.arcMax = targetState.arcMax || {};
    targetState.arcMax.apiKeysByScope = targetState.arcMax.apiKeysByScope || {};
    for (const [scopeKey, rawSecret] of Object.entries(vaultPayload.aiApiKeys)) {
      if (!rawSecret) continue;
      const buf = Buffer.from(String(rawSecret), 'utf8');
      try {
        // Re-wrap with THIS machine's OS Keychain / safeStorage (never copying raw foreign blobs!)
        const localEncrypted = encryptSecret(buf.toString('utf8'));
        targetState.arcMax.apiKeysByScope[scopeKey] = localEncrypted;
        restoredKeys++;
      } finally {
        zeroizeFn(buf);
      }
    }
  }
  if (vaultPayload.aiActiveApiKey && encryptSecret) {
    targetState.arcMax = targetState.arcMax || {};
    const activeBuf = Buffer.from(String(vaultPayload.aiActiveApiKey), 'utf8');
    try {
      // Re-wrap primary active AI API key with THIS machine's OS Keychain / safeStorage
      targetState.arcMax.apiKeyEncrypted = encryptSecret(activeBuf.toString('utf8'));
      if (vaultPayload.aiActiveApiScope) {
        targetState.arcMax.apiKeyScope = String(vaultPayload.aiActiveApiScope);
      }
      restoredKeys++;
    } finally {
      zeroizeFn(activeBuf);
    }
  }
  return { restoredCredentials, restoredKeys };
}

class GitHubE2EESyncClient {
  constructor({ token, repoSlug, apiBaseUrl = 'https://api.github.com', branch = DEFAULT_SYNC_BRANCH, fetchImpl = null, rustCore = null, zeroizeFn = defaultZeroizeBuffer } = {}) {
    this.token = String(token || '').trim();
    if (!this.token) {
      throw new Error('ERR_MISSING_TOKEN: GitHub Personal Access Token (PAT) is required.');
    }
    this.repoInfo = validateRepoSlug(repoSlug);
    this.apiBaseUrl = validateApiBaseUrl(apiBaseUrl);
    this.branch = String(branch || DEFAULT_SYNC_BRANCH).trim();
    this.fetchImpl = fetchImpl || globalThis.fetch;
    this.rustCore = rustCore;
    this.zeroizeFn = zeroizeFn || defaultZeroizeBuffer;
    this.repoId = null;
  }

  async _gh(method, apiPath, body = null) {
    const url = `${this.apiBaseUrl}${apiPath}`;
    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${this.token}`,
      'User-Agent': 'OmniBrowser-E2EESync/1.0',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (body !== null) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await this.fetchImpl(url, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch (_err) {}
    return { ok: res.ok, status: res.status, json, text };
  }

  async verifyPrivateRepository({ autoCreate = false } = {}) {
    let res = await this._gh('GET', `/repos/${this.repoInfo.fullName}`);
    if (res.status === 404 && autoCreate) {
      const createRes = await this._gh('POST', '/user/repos', {
        name: this.repoInfo.repo,
        private: true,
        auto_init: true,
        description: 'Omni Browser Zero-Knowledge E2EE Sync Vault',
      });
      if (!createRes.ok) {
        throw new Error(`ERR_REPO_CREATE_FAILED (${createRes.status}): ${createRes.json?.message || createRes.text}`);
      }
      res = createRes;
    }
    if (!res.ok || !res.json) {
      throw new Error(`ERR_GITHUB_REPO (${res.status}): ${res.json?.message || 'Unable to inspect repository.'}`);
    }
    if (res.json.private !== true) {
      throw new Error('ERR_PUBLIC_REPO_FORBIDDEN: Repository MUST be private (private === true). Sync aborted.');
    }
    this.repoId = String(res.json.id || this.repoInfo.fullName);
    return {
      ok: true,
      repoId: this.repoId,
      fullName: res.json.full_name || this.repoInfo.fullName,
      defaultBranch: res.json.default_branch || 'main',
    };
  }

  async _readFileFromBranch(branch, filePath) {
    const res = await this._gh('GET', `/repos/${this.repoInfo.fullName}/contents/${filePath}?ref=${encodeURIComponent(branch)}`);
    if (!res.ok || !res.json || !res.json.content) return null;
    const raw = Buffer.from(String(res.json.content).replace(/\s+/g, ''), 'base64').toString('utf8');
    return JSON.parse(raw);
  }

  async pushEncrypted({
    passphrase,
    state,
    diaThreads = [],
    scopes = { workspace: true, creations: true, vault: false },
    vaultEngine = null,
    decryptSecret = null,
    deviceId = 'omni-desktop',
  }) {
    const repoMeta = await this.verifyPrivateRepository();
    const repoId = repoMeta.repoId;

    // Ensure sync branch exists or seed from existing remote salt
    let branchRef = await this._gh('GET', `/repos/${this.repoInfo.fullName}/git/ref/heads/${encodeURIComponent(this.branch)}`);
    if (branchRef.status === 404) {
      const baseRef = await this._gh('GET', `/repos/${this.repoInfo.fullName}/git/ref/heads/${encodeURIComponent(repoMeta.defaultBranch)}`);
      if (baseRef.status === 404) {
        // Empty repo with 0 commits: bootstrap first commit via Contents API
        const readmeB64 = Buffer.from('# Omni Browser Zero-Knowledge E2EE Sync Vault\nEncrypted client-side with Scrypt + AES-256-GCM.\n', 'utf8').toString('base64');
        const boot = await this._gh('PUT', `/repos/${this.repoInfo.fullName}/contents/README.md`, {
          message: 'omni-e2ee: initialize private sync vault',
          content: readmeB64,
        });
        if (!boot.ok) {
          throw new Error(`ERR_GITHUB_INIT (${boot.status}): ${boot.json?.message || 'Could not initialize repo'}`);
        }
        const retryDefault = await this._gh('GET', `/repos/${this.repoInfo.fullName}/git/ref/heads/${encodeURIComponent(repoMeta.defaultBranch)}`);
        branchRef = retryDefault;
      }
      if (branchRef.ok && branchRef.json?.object?.sha) {
        await this._gh('POST', `/repos/${this.repoInfo.fullName}/git/refs`, {
          ref: `refs/heads/${this.branch}`,
          sha: branchRef.json.object.sha,
        });
        branchRef = await this._gh('GET', `/repos/${this.repoInfo.fullName}/git/ref/heads/${encodeURIComponent(this.branch)}`);
      }
    }
    if (!branchRef.ok || !branchRef.json?.object?.sha) {
      throw new Error(`ERR_BRANCH_REF: Could not resolve branch ${this.branch}.`);
    }
    const parentCommitSha = branchRef.json.object.sha;

    // Read existing canary & manifest if present so salt + seq stay contiguous and passphrase matches existing vault!
    let existingCanary = null;
    let prevManifest = null;
    try {
      existingCanary = await this._readFileFromBranch(this.branch, 'canary.enc');
      prevManifest = await this._readFileFromBranch(this.branch, 'manifest.json');
    } catch (_err) {}

    let saltBuf = crypto.randomBytes(32);
    if (existingCanary) {
      // Verify recovery passphrase matches existing remote canary BEFORE overwriting!
      await decryptShardEnvelope({
        envelope: existingCanary,
        passphrase,
        expectedRepoId: repoId,
        expectedShard: '__canary__',
        rustCore: this.rustCore,
        zeroizeFn: this.zeroizeFn,
      });
      saltBuf = Buffer.from(existingCanary.salt, 'base64');
    }

    const seq = Number(prevManifest?.body?.seq || 0) + 1;
    const filesToWrite = {};
    const shardHashes = Object.assign({}, prevManifest?.body?.shards || {});

    const canaryEnv = await encryptShardEnvelope({
      payloadObj: { check: 'OMNI_E2EE_CANARY_V1', repoId, seq, deviceId },
      passphrase,
      repoId,
      shard: '__canary__',
      saltBuf,
      rustCore: this.rustCore,
      zeroizeFn: this.zeroizeFn,
    });
    const canaryStr = JSON.stringify(canaryEnv);
    filesToWrite['canary.enc'] = canaryStr;

    const includedShards = [];
    if (scopes.workspace !== false) {
      const wsPayload = sanitizeWorkspaceForSync(state);
      const wsEnv = await encryptShardEnvelope({
        payloadObj: wsPayload,
        passphrase,
        repoId,
        shard: 'workspace',
        saltBuf,
        rustCore: this.rustCore,
        zeroizeFn: this.zeroizeFn,
      });
      const str = JSON.stringify(wsEnv);
      filesToWrite['workspace.enc'] = str;
      shardHashes.workspace = sha256Hex(str);
      includedShards.push('workspace');
    }

    if (scopes.creations !== false) {
      const crPayload = sanitizeCreationsForSync(state, diaThreads);
      const crEnv = await encryptShardEnvelope({
        payloadObj: crPayload,
        passphrase,
        repoId,
        shard: 'creations',
        saltBuf,
        rustCore: this.rustCore,
        zeroizeFn: this.zeroizeFn,
      });
      const str = JSON.stringify(crEnv);
      filesToWrite['creations.enc'] = str;
      shardHashes.creations = sha256Hex(str);
      includedShards.push('creations');
    }

    if (scopes.vault === true) {
      const vaultPayload = buildVaultShardPayload({
        state,
        vaultEngine,
        decryptSecret,
        zeroizeFn: this.zeroizeFn,
      });
      const vaultEnv = await encryptShardEnvelope({
        payloadObj: vaultPayload,
        passphrase,
        repoId,
        shard: 'vault',
        saltBuf,
        rustCore: this.rustCore,
        zeroizeFn: this.zeroizeFn,
      });
      const str = JSON.stringify(vaultEnv);
      filesToWrite['vault.enc'] = str;
      shardHashes.vault = sha256Hex(str);
      includedShards.push('vault');
    }

    const manifestBody = {
      v: 1,
      repoId,
      branch: this.branch,
      seq,
      deviceId,
      updatedAt: Date.now(),
      shards: shardHashes,
    };
    const hmac = await computeManifestHmac({
      manifestBody,
      passphrase,
      saltBuf,
      zeroizeFn: this.zeroizeFn,
    });
    filesToWrite['manifest.json'] = JSON.stringify({ body: manifestBody, hmac }, null, 2);

    // Git Data API atomic commit: blobs -> tree -> commit -> update ref (compact every 25 commits)
    const treeEntries = [];
    for (const [filePath, content] of Object.entries(filesToWrite)) {
      const blobRes = await this._gh('POST', `/repos/${this.repoInfo.fullName}/git/blobs`, {
        content,
        encoding: 'utf-8',
      });
      if (!blobRes.ok || !blobRes.json?.sha) {
        throw new Error(`ERR_GIT_BLOB (${blobRes.status}): Failed writing blob for ${filePath}`);
      }
      treeEntries.push({
        path: filePath,
        mode: '100644',
        type: 'blob',
        sha: blobRes.json.sha,
      });
    }

    const shouldCompact = seq % COMMIT_COMPACT_INTERVAL === 0;
    let baseTreeSha = parentCommitSha;
    if (!shouldCompact) {
      const parentCommitRes = await this._gh('GET', `/repos/${this.repoInfo.fullName}/git/commits/${parentCommitSha}`);
      if (parentCommitRes.ok && parentCommitRes.json?.tree?.sha) {
        baseTreeSha = parentCommitRes.json.tree.sha;
      }
    }
    const treeRes = await this._gh('POST', `/repos/${this.repoInfo.fullName}/git/trees`, shouldCompact ? { tree: treeEntries } : { base_tree: baseTreeSha, tree: treeEntries });
    if (!treeRes.ok || !treeRes.json?.sha) {
      throw new Error(`ERR_GIT_TREE (${treeRes.status}): Failed creating atomic git tree.`);
    }
    const commitRes = await this._gh('POST', `/repos/${this.repoInfo.fullName}/git/commits`, {
      message: shouldCompact ? `omni-e2ee: compacted snapshot #${seq}` : `omni-e2ee: sync #${seq} (${includedShards.join(',')})`,
      tree: treeRes.json.sha,
      parents: shouldCompact ? [] : [parentCommitSha],
    });
    if (!commitRes.ok || !commitRes.json?.sha) {
      throw new Error(`ERR_GIT_COMMIT (${commitRes.status}): Failed creating commit.`);
    }

    const patchRef = await this._gh('PATCH', `/repos/${this.repoInfo.fullName}/git/refs/heads/${encodeURIComponent(this.branch)}`, {
      sha: commitRes.json.sha,
      force: shouldCompact,
    });
    if (!patchRef.ok) {
      throw new Error(`ERR_GIT_REF_UPDATE (${patchRef.status}): Failed updating sync branch ref.`);
    }

    return {
      ok: true,
      repoId,
      fullName: repoMeta.fullName,
      branch: this.branch,
      seq,
      compacted: shouldCompact,
      commitSha: commitRes.json.sha,
      shards: includedShards,
      updatedAt: manifestBody.updatedAt,
    };
  }

  async pullAndMerge({
    passphrase,
    currentState,
    currentDiaThreads = [],
    scopes = { workspace: true, creations: true, vault: false },
    userDataDir,
    vaultEngine = null,
    encryptSecret = null,
  }) {
    const repoMeta = await this.verifyPrivateRepository();
    const repoId = repoMeta.repoId;

    const canaryEnvelope = await this._readFileFromBranch(this.branch, 'canary.enc');
    if (!canaryEnvelope) {
      throw new Error('ERR_EMPTY_VAULT: No encrypted sync data found on remote branch.');
    }
    await decryptShardEnvelope({
      envelope: canaryEnvelope,
      passphrase,
      expectedRepoId: repoId,
      expectedShard: '__canary__',
      rustCore: this.rustCore,
      zeroizeFn: this.zeroizeFn,
    });

    const manifest = await this._readFileFromBranch(this.branch, 'manifest.json');
    await verifyManifestHmac({
      manifest,
      passphrase,
      canaryEnvelope,
      zeroizeFn: this.zeroizeFn,
    });

    // Mandatory pre-pull backup snapshot on local disk before applying remote state!
    let backupFolder = '';
    if (userDataDir && fs.existsSync(path.join(userDataDir, 're_arc_state.json'))) {
      backupFolder = `pre-cloud-pull-${Date.now()}`;
      const backupDir = path.join(userDataDir, 'backups', backupFolder);
      await fsp.mkdir(backupDir, { recursive: true });
      await fsp.copyFile(path.join(userDataDir, 're_arc_state.json'), path.join(backupDir, 're_arc_state.json'));
      if (fs.existsSync(path.join(userDataDir, 're_arc.sqlite'))) {
        await fsp.copyFile(path.join(userDataDir, 're_arc.sqlite'), path.join(backupDir, 're_arc.sqlite'));
      }
    }

    const nextState = JSON.parse(JSON.stringify(currentState || {}));
    let mergedDiaThreads = Array.isArray(currentDiaThreads) ? [...currentDiaThreads] : [];
    const pulledShards = [];
    let vaultStats = { restoredCredentials: 0, restoredKeys: 0 };

    if (scopes.workspace !== false && manifest.body.shards?.workspace) {
      const wsEnv = await this._readFileFromBranch(this.branch, 'workspace.enc');
      if (wsEnv) {
        const remoteWs = await decryptShardEnvelope({
          envelope: wsEnv,
          passphrase,
          expectedRepoId: repoId,
          expectedShard: 'workspace',
          rustCore: this.rustCore,
          zeroizeFn: this.zeroizeFn,
        });
        const nowTs = Date.now();
        const localTombs = pruneTombstones(nextState.syncTombstones || [], nowTs);
        const remoteTombs = pruneTombstones(remoteWs.tombstones || {}, nowTs);
        const tombs = { ...localTombs };
        for (const [id, rec] of Object.entries(remoteTombs)) {
          if (!tombs[id] || rec.deletedAt > tombs[id].deletedAt) {
            tombs[id] = rec;
          }
        }
        const mergedSpaces = [];
        const spaceById = new Map();
        for (const sp of nextState.spaces || []) spaceById.set(sp.id, { ...sp });
        for (const rSp of remoteWs.spaces || []) {
          const lSp = spaceById.get(rSp.id);
          if (!lSp) {
            spaceById.set(rSp.id, { ...rSp });
          } else {
            const { merged: mergedPinned } = mergePinnedTreesLww(lSp.pinned || [], rSp.pinned || [], tombs);
            const mergedToday = mergeByIdLww(lSp.today || [], rSp.today || [], tombs);
            const newerMeta = Number(rSp.updatedAt || 0) > Number(lSp.updatedAt || 0) ? rSp : lSp;
            spaceById.set(rSp.id, {
              ...lSp,
              ...newerMeta,
              pinned: mergedPinned,
              today: mergedToday,
            });
          }
        }
        for (const sp of spaceById.values()) {
          if (!tombs[sp.id]) mergedSpaces.push(sp);
        }
        nextState.spaces = mergedSpaces;
        nextState.favoritesByProfile = Object.assign({}, remoteWs.favoritesByProfile || {}, nextState.favoritesByProfile || {});
        for (const [pid, remoteList] of Object.entries(remoteWs.favoritesByProfile || {})) {
          nextState.favoritesByProfile[pid] = mergeByIdLww(
            nextState.favoritesByProfile[pid] || [],
            remoteList || [],
            tombs
          );
        }
        nextState.atcRules = mergeByIdLww(nextState.atcRules || [], remoteWs.atcRules || [], tombs);
        nextState.settings = Object.assign({}, nextState.settings || {}, remoteWs.settings || {});
        nextState.sidebarWidth = remoteWs.sidebarWidth || nextState.sidebarWidth;
        nextState.syncTombstones = tombstonesMapToArray(pruneTombstones(tombs, nowTs));
        pulledShards.push('workspace');
      }
    }

    if (scopes.creations !== false && manifest.body.shards?.creations) {
      const crEnv = await this._readFileFromBranch(this.branch, 'creations.enc');
      if (crEnv) {
        const remoteCr = await decryptShardEnvelope({
          envelope: crEnv,
          passphrase,
          expectedRepoId: repoId,
          expectedShard: 'creations',
          rustCore: this.rustCore,
          zeroizeFn: this.zeroizeFn,
        });
        nextState.easels = mergeByIdLww(nextState.easels || [], remoteCr.easels || []);
        nextState.notes = mergeByIdLww(nextState.notes || [], remoteCr.notes || []);
        nextState.diaSkills = mergeByIdLww(nextState.diaSkills || [], remoteCr.diaSkills || []);
        nextState.boosts = Object.assign({}, nextState.boosts || {}, remoteCr.boosts || {});
        mergedDiaThreads = mergeByIdLww(mergedDiaThreads, remoteCr.diaThreads || []).slice(0, 50);
        nextState.diaThreads = mergedDiaThreads;
        pulledShards.push('creations');
      }
    }

    if (scopes.vault === true && manifest.body.shards?.vault) {
      const vaultEnv = await this._readFileFromBranch(this.branch, 'vault.enc');
      if (vaultEnv) {
        const remoteVault = await decryptShardEnvelope({
          envelope: vaultEnv,
          passphrase,
          expectedRepoId: repoId,
          expectedShard: 'vault',
          rustCore: this.rustCore,
          zeroizeFn: this.zeroizeFn,
        });
        vaultStats = applyVaultShardOnPull({
          vaultPayload: remoteVault,
          targetState: nextState,
          vaultEngine,
          encryptSecret,
          zeroizeFn: this.zeroizeFn,
        });
        pulledShards.push('vault');
      }
    }

    return {
      ok: true,
      repoId,
      seq: manifest.body.seq,
      pulledShards,
      backupFolder,
      state: nextState,
      diaThreads: mergedDiaThreads,
      vaultStats,
    };
  }
}

module.exports = {
  DEFAULT_SYNC_BRANCH,
  SCRYPT_PARAMS,
  TOMBSTONE_TTL_MS,
  COMMIT_COMPACT_INTERVAL,
  validateRepoSlug,
  validateApiBaseUrl,
  deriveKeysFromPassphrase,
  encryptShardEnvelope,
  decryptShardEnvelope,
  computeManifestHmac,
  verifyManifestHmac,
  mergePinnedTreesLww,
  sanitizeWorkspaceForSync,
  sanitizeCreationsForSync,
  buildVaultShardPayload,
  applyVaultShardOnPull,
  GitHubE2EESyncClient,
};
