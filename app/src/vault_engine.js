// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RE_ARC_AAGUID = '72656172-632d-7661-756c-742d70617373';
const ZERO_AAGUID = '00000000-0000-0000-0000-000000000000';

// Curated AAGUID registry for UX hints only (never used for security decisions per WebAuthn guidance)
const AAGUID_REGISTRY = Object.freeze({
  [RE_ARC_AAGUID]: { name: 'Omni Encrypted Vault', badge: 'Omni Vault' },
  'fbfc3007-154e-4ecc-8c0b-6e020557d7bd': { name: 'iCloud Keychain', badge: 'Apple' },
  'dd4ec289-e01d-41c9-bb89-70fa845d4bf2': { name: 'iCloud Keychain (Managed)', badge: 'Apple' },
  'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': { name: 'Google Password Manager', badge: 'Google' },
  'bada5566-a7aa-401f-bd96-45619a55120d': { name: '1Password', badge: '1Password' },
  'd548826e-79b4-db40-a3d8-11116f7e8349': { name: 'Bitwarden', badge: 'Bitwarden' },
  'b5397666-4885-aa6b-cebf-e52262a439a2': { name: 'Proton Pass', badge: 'Proton' },
  'adce0002-35bc-c60a-648b-0b25f1f05503': { name: 'Chrome on Mac', badge: 'Chrome' },
  '08987058-cadc-4b81-b6e1-30de50dcbe96': { name: 'Windows Hello', badge: 'Microsoft' },
  '2fc0579f-8113-47ea-b116-bb5a8db9202a': { name: 'YubiKey 5 Series', badge: 'YubiKey' },
});

const PUBLIC_BARE_TLDS = new Set([
  'com',
  'org',
  'net',
  'edu',
  'gov',
  'mil',
  'int',
  'io',
  'co',
  'ai',
  'app',
  'dev',
  'me',
  'vn',
  'uk',
  'de',
  'fr',
  'jp',
  'au',
  'ca',
  'us',
  'co.uk',
  'com.vn',
  'com.au',
  'co.jp',
]);

function toBase64Url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(str) {
  const s = String(str || '')
    .trim()
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  return Buffer.from(s + pad, 'base64');
}

function uuidToBytes(uuid) {
  const hex = String(uuid || ZERO_AAGUID).replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) {
    return Buffer.alloc(16, 0);
  }
  return Buffer.from(hex, 'hex');
}

function resolvePasskeyProviderByAaguid(rawAaguid) {
  const normalized = String(rawAaguid || ZERO_AAGUID).trim().toLowerCase();
  if (!normalized || normalized === ZERO_AAGUID) {
    return {
      aaguid: ZERO_AAGUID,
      name: 'Device Passkey Provider',
      badge: 'Device',
      isZeroAaguid: true,
    };
  }
  const hit = AAGUID_REGISTRY[normalized];
  return {
    aaguid: normalized,
    name: hit?.name || 'Passkey Authenticator',
    badge: hit?.badge || 'FIDO2',
    isZeroAaguid: false,
  };
}

// Minimal deterministic RFC 8949 CBOR encoder for WebAuthn attestationObject & COSE_Key
function encodeCborHead(major, length) {
  const prefix = major << 5;
  if (length < 24) {
    return Buffer.from([prefix | length]);
  }
  if (length < 0x100) {
    return Buffer.from([prefix | 24, length]);
  }
  if (length < 0x10000) {
    const b = Buffer.allocUnsafe(3);
    b[0] = prefix | 25;
    b.writeUInt16BE(length, 1);
    return b;
  }
  const b = Buffer.allocUnsafe(5);
  b[0] = prefix | 26;
  b.writeUInt32BE(length >>> 0, 1);
  return b;
}

function encodeCbor(value) {
  if (typeof value === 'number' && Number.isInteger(value)) {
    if (value >= 0) return encodeCborHead(0, value);
    return encodeCborHead(1, -1 - value);
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const buf = Buffer.from(value);
    return Buffer.concat([encodeCborHead(2, buf.length), buf]);
  }
  if (typeof value === 'string') {
    const strBuf = Buffer.from(value, 'utf8');
    return Buffer.concat([encodeCborHead(3, strBuf.length), strBuf]);
  }
  if (Array.isArray(value)) {
    const parts = [encodeCborHead(4, value.length)];
    for (const item of value) parts.push(encodeCbor(item));
    return Buffer.concat(parts);
  }
  if (value instanceof Map) {
    const encodedEntries = [];
    for (const [k, v] of value.entries()) {
      encodedEntries.push({ kBuf: encodeCbor(k), vBuf: encodeCbor(v) });
    }
    encodedEntries.sort((a, b) => Buffer.compare(a.kBuf, b.kBuf));
    const parts = [encodeCborHead(5, encodedEntries.length)];
    for (const entry of encodedEntries) {
      parts.push(entry.kBuf, entry.vBuf);
    }
    return Buffer.concat(parts);
  }
  if (value && typeof value === 'object') {
    const map = new Map(Object.entries(value));
    return encodeCbor(map);
  }
  return Buffer.from([0xf6]); // CBOR null
}

function normalizeOriginInfo(rawUrlOrOrigin) {
  try {
    const candidate = String(rawUrlOrOrigin || '').trim();
    const withProto = /^[a-z]+:\/\//i.test(candidate) ? candidate : `https://${candidate}`;
    const u = new URL(withProto);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const hostname = u.hostname.toLowerCase();
    const isLocalhost =
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname === '127.0.0.1' ||
      hostname === '[::1]';
    const isSecure = u.protocol === 'https:' || isLocalhost;
    return {
      origin: u.origin,
      protocol: u.protocol,
      hostname,
      host: u.host.toLowerCase(),
      isLocalhost,
      isSecure,
    };
  } catch (_err) {
    return null;
  }
}

function normalizeOriginStrict(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(s)) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return u.origin;
  } catch (_err) {
    return '';
  }
}

function validateRpIdForOrigin(requestedRpId, pageOrigin) {
  const info = normalizeOriginInfo(pageOrigin);
  if (!info || !info.isSecure) {
    return {
      ok: false,
      errorCode: 'SecurityError',
      message: 'Passkeys require a Secure Context (HTTPS or http://localhost).',
    };
  }
  const effectiveRpId = requestedRpId
    ? String(requestedRpId).trim().toLowerCase()
    : info.hostname;

  if (
    !effectiveRpId ||
    effectiveRpId.includes('/') ||
    effectiveRpId.includes(':') ||
    effectiveRpId.startsWith('.') ||
    effectiveRpId.endsWith('.')
  ) {
    return {
      ok: false,
      errorCode: 'SecurityError',
      message: `Invalid Relying Party ID "${effectiveRpId}".`,
    };
  }

  const isIpHost = /^\d{1,3}(\.\d{1,3}){3}$/.test(info.hostname) || info.hostname.startsWith('[');
  if (isIpHost) {
    if (effectiveRpId !== info.hostname) {
      return {
        ok: false,
        errorCode: 'SecurityError',
        message: `RP ID "${effectiveRpId}" does not match origin host "${info.hostname}".`,
      };
    }
    return { ok: true, rpId: effectiveRpId, origin: info.origin, hostname: info.hostname };
  }

  if (PUBLIC_BARE_TLDS.has(effectiveRpId)) {
    return {
      ok: false,
      errorCode: 'SecurityError',
      message: `RP ID "${effectiveRpId}" cannot be a public registry suffix.`,
    };
  }

  const matchesExact = info.hostname === effectiveRpId;
  const matchesSuffix =
    effectiveRpId.includes('.') && info.hostname.endsWith(`.${effectiveRpId}`);
  if (!matchesExact && !matchesSuffix) {
    return {
      ok: false,
      errorCode: 'SecurityError',
      message: `The relying party ID "${effectiveRpId}" is not a registrable domain suffix of "${info.origin}".`,
    };
  }

  return { ok: true, rpId: effectiveRpId, origin: info.origin, hostname: info.hostname };
}

function parseCsvRows(csvText) {
  const text = String(csvText || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((v) => v.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((v) => v.trim() !== '')) rows.push(row);
  return rows;
}

function escapeCsvCell(val) {
  const str = String(val ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

class VaultEngine {
  constructor(opts = {}) {
    this.userDataDir = opts.userDataDir || process.cwd();
    this.vaultPath = path.join(this.userDataDir, 're_arc_vault.json');
    this.wipeBuffer =
      typeof opts.wipeBuffer === 'function'
        ? opts.wipeBuffer
        : (buf) => {
            if (Buffer.isBuffer(buf)) buf.fill(0);
          };

    this._localKey = null;
    this.encryptSecret =
      typeof opts.encryptSecret === 'function'
        ? opts.encryptSecret
        : (plain) => this._fallbackEncrypt(plain);
    this.decryptSecret =
      typeof opts.decryptSecret === 'function'
        ? opts.decryptSecret
        : (env) => this._fallbackDecrypt(env);

    this.data = {
      version: 1,
      passwords: [],
      passkeys: [],
      neverSaveHosts: [],
      contacts: [],
    };
    this._loadSync();
  }

  _getFallbackKey() {
    if (this._localKey) return this._localKey;
    const keyPath = path.join(this.userDataDir, '.re_arc_vault_key');
    try {
      if (fs.existsSync(keyPath)) {
        const raw = Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'base64');
        if (raw.length === 32) {
          this._localKey = raw;
          return raw;
        }
      }
    } catch (_err) {}
    const generated = crypto.randomBytes(32);
    try {
      fs.mkdirSync(this.userDataDir, { recursive: true });
      fs.writeFileSync(keyPath, generated.toString('base64'), { mode: 0o600 });
    } catch (_err) {}
    this._localKey = generated;
    return generated;
  }

  _fallbackEncrypt(plainText) {
    const key = this._getFallbackKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plainBuf = Buffer.from(String(plainText || ''), 'utf8');
    try {
      const enc = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
      const tag = cipher.getAuthTag();
      return {
        scheme: 'aes-256-gcm',
        iv: iv.toString('base64'),
        tag: tag.toString('base64'),
        payload: enc.toString('base64'),
      };
    } finally {
      this.wipeBuffer(plainBuf);
    }
  }

  _fallbackDecrypt(envelope) {
    if (!envelope || !envelope.payload) return '';
    const key = this._getFallbackKey();
    const iv = Buffer.from(envelope.iv, 'base64');
    const tag = Buffer.from(envelope.tag, 'base64');
    const enc = Buffer.from(envelope.payload, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const dec = Buffer.concat([decipher.update(enc), decipher.final()]);
    try {
      return dec.toString('utf8');
    } finally {
      this.wipeBuffer(dec);
    }
  }

  _loadSync() {
    try {
      if (!fs.existsSync(this.vaultPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.vaultPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        this.data.passwords = Array.isArray(parsed.passwords) ? parsed.passwords : [];
        this.data.passkeys = Array.isArray(parsed.passkeys) ? parsed.passkeys : [];
        this.data.neverSaveHosts = Array.isArray(parsed.neverSaveHosts) ? parsed.neverSaveHosts : [];
        this.data.contacts = Array.isArray(parsed.contacts) ? parsed.contacts : [];
      }
    } catch (_err) {}
  }

  _saveSync() {
    try {
      fs.mkdirSync(this.userDataDir, { recursive: true });
      const tmp = `${this.vaultPath}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.vaultPath);
    } catch (_err) {}
  }

  getSummary(filterQuery = '') {
    const q = String(filterQuery || '').trim().toLowerCase();
    const mappedPasswords = this.data.passwords
      .map((item) => ({
        id: item.id,
        origin: item.origin,
        host: item.host,
        username: item.username,
        notes: item.notes || '',
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        lastUsedAt: item.lastUsedAt || null,
      }))
      .filter((item) => {
        if (!q) return true;
        return (
          String(item.host || '').toLowerCase().includes(q) ||
          String(item.origin || '').toLowerCase().includes(q) ||
          String(item.username || '').toLowerCase().includes(q)
        );
      });

    const mappedPasskeys = this.data.passkeys
      .map((pk) => {
        const provider = resolvePasskeyProviderByAaguid(pk.aaguid);
        return {
          id: pk.id,
          rpId: pk.rpId,
          origin: pk.origin,
          userId: pk.userId,
          userName: pk.userName,
          userDisplayName: pk.userDisplayName || pk.userName,
          nickname: pk.nickname || '',
          label: pk.nickname || '',
          aaguid: provider.aaguid,
          provider,
          providerName: provider.name,
          providerBadge: provider.badge,
          isZeroAaguid: provider.isZeroAaguid,
          signCount: pk.signCount || 0,
          createdAt: pk.registeredAt,
          registeredAt: pk.registeredAt,
          lastUsedAt: pk.lastUsedAt || null,
        };
      })
      .filter((pk) => {
        if (!q) return true;
        return (
          String(pk.rpId || '').toLowerCase().includes(q) ||
          String(pk.userName || '').toLowerCase().includes(q) ||
          String(pk.userDisplayName || '').toLowerCase().includes(q) ||
          String(pk.nickname || '').toLowerCase().includes(q)
        );
      });

    return {
      ok: true,
      counts: {
        passwords: this.data.passwords.length,
        passkeys: this.data.passkeys.length,
        contacts: Array.isArray(this.data.contacts) ? this.data.contacts.length : 0,
      },
      passwords: mappedPasswords,
      passkeys: mappedPasskeys,
      neverSaveHosts: [...this.data.neverSaveHosts],
    };
  }

  generateStrongPassword(length = 20) {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghijkmnopqrstuvwxyz';
    const digits = '23456789';
    const symbols = '!@#$%^&*-_+=';
    const all = upper + lower + digits + symbols;
    const len = Math.max(14, Math.min(48, Number(length) || 20));
    const chars = [
      upper[crypto.randomInt(upper.length)],
      lower[crypto.randomInt(lower.length)],
      digits[crypto.randomInt(digits.length)],
      symbols[crypto.randomInt(symbols.length)],
    ];
    while (chars.length < len) {
      chars.push(all[crypto.randomInt(all.length)]);
    }
    for (let i = chars.length - 1; i > 0; i -= 1) {
      const j = crypto.randomInt(i + 1);
      const t = chars[i];
      chars[i] = chars[j];
      chars[j] = t;
    }
    return chars.join('');
  }

  generatePassword(optsOrLength = 20) {
    const len =
      optsOrLength && typeof optsOrLength === 'object'
        ? Number(optsOrLength.length) || 20
        : Number(optsOrLength) || 20;
    return this.generateStrongPassword(len);
  }

  isNeverSaveHost(host) {
    const clean = String(host || '')
      .trim()
      .toLowerCase()
      .replace(/^www\./, '');
    return Boolean(clean && this.data.neverSaveHosts.includes(clean));
  }

  isNeverSaveForOrigin(originOrHost) {
    const info = normalizeOriginInfo(originOrHost);
    const host = (info?.hostname || String(originOrHost || ''))
      .trim()
      .toLowerCase()
      .replace(/^www\./, '');
    return this.isNeverSaveHost(host);
  }

  setNeverSaveHost(host, blocked = true) {
    const clean = String(host || '')
      .trim()
      .toLowerCase()
      .replace(/^www\./, '');
    if (!clean) {
      return { ok: false, neverSaveHosts: [...this.data.neverSaveHosts] };
    }
    const idx = this.data.neverSaveHosts.indexOf(clean);
    if (blocked && idx === -1) {
      this.data.neverSaveHosts.push(clean);
      this._saveSync();
    } else if (!blocked && idx !== -1) {
      this.data.neverSaveHosts.splice(idx, 1);
      this._saveSync();
    }
    return { ok: true, neverSaveHosts: [...this.data.neverSaveHosts] };
  }

  hasIdenticalSavedPassword(origin, username, plainPassword) {
    const info = normalizeOriginInfo(origin);
    if (!info) return false;
    const userNorm = String(username || '').trim();
    const match = this.data.passwords.find(
      (p) => p.origin === info.origin && p.username === userNorm
    );
    if (!match) return false;
    const existingPlain = this.decryptSecret(match.passwordEnvelope);
    return existingPlain === String(plainPassword || '');
  }

  savePassword({ id, origin, username, password, notes }) {
    const info = normalizeOriginInfo(origin);
    if (!info) {
      return { ok: false, error: 'Please enter a valid website URL (e.g. https://github.com).' };
    }
    const cleanUser = String(username || '').trim();
    const rawPass = String(password ?? '');
    if (!cleanUser) {
      return { ok: false, error: 'Username or email is required.' };
    }

    const now = Date.now();
    let target = id ? this.data.passwords.find((p) => p.id === id) : null;
    if (!target) {
      target = this.data.passwords.find(
        (p) => p.origin === info.origin && p.username.toLowerCase() === cleanUser.toLowerCase()
      );
    }

    if (target) {
      target.origin = info.origin;
      target.host = info.hostname;
      target.username = cleanUser;
      if (rawPass) {
        target.passwordEnvelope = this.encryptSecret(rawPass);
      }
      if (notes !== undefined) {
        target.notes = String(notes || '').slice(0, 500);
      }
      target.updatedAt = now;
      this._saveSync();
      return { ok: true, id: target.id, updated: true };
    }

    if (!rawPass) {
      return { ok: false, error: 'Password is required for a new entry.' };
    }

    const newId = `pwd_${now.toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    this.data.passwords.unshift({
      id: newId,
      origin: info.origin,
      host: info.hostname,
      username: cleanUser,
      passwordEnvelope: this.encryptSecret(rawPass),
      notes: String(notes || '').slice(0, 500),
      createdAt: now,
      updatedAt: now,
      lastUsedAt: null,
    });
    this._saveSync();
    return { ok: true, id: newId, updated: false };
  }

  getPasswordSecret(id) {
    const found = this.data.passwords.find((p) => p.id === id);
    if (!found) return { ok: false, error: 'Credential not found.' };
    const password = this.decryptSecret(found.passwordEnvelope);
    if (!password) return { ok: false, error: 'Failed to decrypt credential.' };
    return {
      ok: true,
      id: found.id,
      origin: found.origin,
      host: found.host,
      username: found.username,
      password,
    };
  }

  getDecryptedPassword(id) {
    return this.getPasswordSecret(id);
  }

  touchPasswordUsed(id) {
    const found = this.data.passwords.find((p) => p.id === id);
    if (!found) return false;
    found.lastUsedAt = Date.now();
    this._saveSync();
    return true;
  }

  deletePassword(id) {
    const idx = this.data.passwords.findIndex((p) => p.id === id);
    if (idx === -1) return { ok: false };
    this.data.passwords.splice(idx, 1);
    this._saveSync();
    return { ok: true };
  }

  queryAutofillCandidates(pageOrigin) {
    const info = normalizeOriginInfo(pageOrigin);
    if (!info || !info.isSecure) return [];
    return this.data.passwords
      .filter((p) => p.origin === info.origin)
      .map((p) => ({
        id: p.id,
        username: p.username,
        host: p.host,
        origin: p.origin,
      }));
  }

  listPasswordsForOrigin(pageOrigin) {
    return this.queryAutofillCandidates(pageOrigin);
  }

  resolveAutofillSecret(id, pageOrigin) {
    const info = normalizeOriginInfo(pageOrigin);
    if (!info || !info.isSecure) return null;
    const found = this.data.passwords.find((p) => p.id === id && p.origin === info.origin);
    if (!found) return null;
    const password = this.decryptSecret(found.passwordEnvelope);
    if (!password) return null;
    found.lastUsedAt = Date.now();
    this._saveSync();
    return {
      username: found.username,
      password,
    };
  }

  importPasswordsCsv(csvText) {
    const rows = parseCsvRows(csvText);
    if (rows.length < 2) {
      return { ok: false, imported: 0, error: 'CSV file contains no credential rows.' };
    }
    const headers = rows[0].map((h) => h.trim().toLowerCase());
    const idxUrl = headers.findIndex((h) => ['url', 'origin', 'website', 'login_uri'].includes(h));
    const idxUser = headers.findIndex((h) =>
      ['username', 'user', 'email', 'login_username'].includes(h)
    );
    const idxPass = headers.findIndex((h) => ['password', 'pass', 'login_password'].includes(h));
    const idxNote = headers.findIndex((h) => ['note', 'notes', 'extra', 'comment'].includes(h));

    if (idxUrl === -1 || idxUser === -1 || idxPass === -1) {
      return {
        ok: false,
        imported: 0,
        error: 'CSV header must include url, username, and password columns.',
      };
    }

    let imported = 0;
    for (let i = 1; i < rows.length; i += 1) {
      const r = rows[i];
      const urlVal = r[idxUrl] || '';
      const userVal = r[idxUser] || '';
      const passVal = r[idxPass] || '';
      const noteVal = idxNote >= 0 ? r[idxNote] || '' : '';
      if (!urlVal || !userVal || !passVal) continue;
      const res = this.savePassword({
        origin: urlVal,
        username: userVal,
        password: passVal,
        notes: noteVal,
      });
      if (res.ok) imported += 1;
    }
    return { ok: true, imported };
  }

  exportPasswordsCsv() {
    const lines = ['name,url,username,password,note'];
    let count = 0;
    for (const item of this.data.passwords) {
      const plain = this.decryptSecret(item.passwordEnvelope);
      if (!plain) continue;
      count += 1;
      lines.push(
        [
          escapeCsvCell(item.host),
          escapeCsvCell(item.origin),
          escapeCsvCell(item.username),
          escapeCsvCell(plain),
          escapeCsvCell(item.notes || ''),
        ].join(',')
      );
    }
    return {
      ok: true,
      count,
      csv: lines.join('\n') + '\n',
    };
  }

  // ==========================================================================
  // FIDO2 / WebAuthn Level 3 Passkey Provider (NIST P-256 / ES256 + Signal API)
  // ==========================================================================

  validateRpIdForOrigin(pageOrigin, rpId) {
    const check = validateRpIdForOrigin(rpId, pageOrigin);
    if (!check.ok) {
      return {
        ...check,
        errorName: check.errorCode || 'SecurityError',
        reason: check.message,
      };
    }
    return check;
  }

  findPasskeysForRp(rpId, allowCredentialIds = []) {
    const cleanRp = String(rpId || '').trim().toLowerCase();
    if (!cleanRp) return [];
    const allowSet =
      Array.isArray(allowCredentialIds) && allowCredentialIds.length > 0
        ? new Set(allowCredentialIds.map((x) => String(x || '').trim()).filter(Boolean))
        : null;
    return this.data.passkeys
      .filter((pk) => {
        if (pk.rpId !== cleanRp) return false;
        if (allowSet && !allowSet.has(pk.id)) return false;
        return true;
      })
      .map((pk) => {
        const provider = resolvePasskeyProviderByAaguid(pk.aaguid);
        return {
          id: pk.id,
          credentialIdB64Url: pk.id,
          rpId: pk.rpId,
          userId: pk.userId,
          userName: pk.userName,
          userDisplayName: pk.userDisplayName || pk.userName,
          label: pk.nickname || pk.userDisplayName || pk.userName || provider.name,
          nickname: pk.nickname || provider.name,
          providerName: provider.name,
          registeredAt: pk.registeredAt,
          lastUsedAt: pk.lastUsedAt,
        };
      });
  }

  hasPasskeysForHost(rawUrlOrHost) {
    let host = String(rawUrlOrHost || '').trim().toLowerCase();
    if (!host) return false;
    if (host.includes('://')) {
      try {
        host = new URL(host).hostname.toLowerCase();
      } catch (_err) {
        return false;
      }
    }
    host = host.replace(/\.+$/, '');
    if (!host) return false;
    return this.data.passkeys.some(
      (pk) => pk && pk.rpId && (host === pk.rpId || host.endsWith(`.${pk.rpId}`))
    );
  }

  findMatchingPasskeys({ pageOrigin, rpId, allowCredentialIds }) {
    const check = validateRpIdForOrigin(rpId, pageOrigin);
    if (!check.ok) return { ...check, errorName: check.errorCode || 'SecurityError' };
    const matches = this.findPasskeysForRp(check.rpId, allowCredentialIds);
    return { ok: true, rpId: check.rpId, origin: check.origin, matches };
  }

  createPasskey(opts = {}) {
    const {
      pageOrigin,
      origin,
      rpId,
      rpName,
      userIdB64Url,
      userName,
      userDisplayName,
      challengeB64Url,
      excludeCredentialIds,
    } = opts;
    const effectiveOrigin = pageOrigin || origin;
    const check = validateRpIdForOrigin(rpId, effectiveOrigin);
    if (!check.ok) {
      return { ...check, errorName: check.errorCode || 'SecurityError' };
    }
    if (!challengeB64Url || !userIdB64Url || !userName) {
      return {
        ok: false,
        errorCode: 'TypeError',
        errorName: 'TypeError',
        message: 'Missing required WebAuthn creation parameters (challenge, user.id, user.name).',
      };
    }

    if (Array.isArray(excludeCredentialIds) && excludeCredentialIds.length > 0) {
      const exSet = new Set(excludeCredentialIds.map((x) => String(x || '').trim()));
      const duplicate = this.data.passkeys.find(
        (pk) => pk.rpId === check.rpId && exSet.has(pk.id)
      );
      if (duplicate) {
        return {
          ok: false,
          errorCode: 'InvalidStateError',
          errorName: 'InvalidStateError',
          message: 'A passkey matching excludeCredentials already exists in Omni Vault.',
        };
      }
    }

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
    });
    const jwk = publicKey.export({ format: 'jwk' });
    const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
    const pkcs8Der = privateKey.export({ type: 'pkcs8', format: 'der' });
    const pkcs8B64 = pkcs8Der.toString('base64');

    let privateKeyEnvelope = null;
    try {
      privateKeyEnvelope = this.encryptSecret(pkcs8B64);
    } finally {
      this.wipeBuffer(pkcs8Der);
    }

    const credIdBuf = crypto.randomBytes(16);
    const credIdB64Url = toBase64Url(credIdBuf);
    const xBuf = fromBase64Url(jwk.x);
    const yBuf = fromBase64Url(jwk.y);

    // COSE_Key EC2 ES256 (kty=2, alg=-7, crv=1, x=-2, y=-3)
    const coseMap = new Map([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, xBuf],
      [-3, yBuf],
    ]);
    const cosePublicKeyBuf = encodeCbor(coseMap);

    const rpIdHash = crypto.createHash('sha256').update(check.rpId, 'utf8').digest();
    const flags = Buffer.from([0x5d]); // UP(0x01) | UV(0x04) | BE(0x08) | BS(0x10) | AT(0x40)
    const signCountBuf = Buffer.alloc(4, 0);
    const aaguidBuf = uuidToBytes(RE_ARC_AAGUID);
    const credLenBuf = Buffer.allocUnsafe(2);
    credLenBuf.writeUInt16BE(credIdBuf.length, 0);

    const authDataBuf = Buffer.concat([
      rpIdHash,
      flags,
      signCountBuf,
      aaguidBuf,
      credLenBuf,
      credIdBuf,
      cosePublicKeyBuf,
    ]);

    const attestationMap = new Map([
      ['fmt', 'none'],
      ['attStmt', new Map()],
      ['authData', authDataBuf],
    ]);
    const attestationObjectBuf = encodeCbor(attestationMap);

    const clientDataObj = {
      type: 'webauthn.create',
      challenge: String(challengeB64Url),
      origin: check.origin,
      crossOrigin: false,
    };
    const clientDataBuf = Buffer.from(JSON.stringify(clientDataObj), 'utf8');

    const now = Date.now();
    // Replace existing passkey for same (rpId, userId) so account stays clean
    this.data.passkeys = this.data.passkeys.filter(
      (pk) => !(pk.rpId === check.rpId && pk.userId === String(userIdB64Url))
    );
    this.data.passkeys.unshift({
      id: credIdB64Url,
      rpId: check.rpId,
      rpName: String(rpName || check.rpId).slice(0, 120),
      origin: check.origin,
      userId: String(userIdB64Url),
      userName: String(userName).slice(0, 160),
      userDisplayName: String(userDisplayName || userName).slice(0, 160),
      nickname: '',
      aaguid: RE_ARC_AAGUID,
      alg: -7,
      publicKeySpkiB64: spkiDer.toString('base64'),
      privateKeyEnvelope,
      signCount: 0,
      transports: ['internal', 'hybrid'],
      registeredAt: now,
      lastUsedAt: now,
    });
    this._saveSync();

    const responseFields = {
      clientDataJSONB64Url: toBase64Url(clientDataBuf),
      attestationObjectB64Url: toBase64Url(attestationObjectBuf),
      authenticatorDataB64Url: toBase64Url(authDataBuf),
      publicKeySpkiB64Url: toBase64Url(spkiDer),
      publicKeyAlgorithm: -7,
      transports: ['internal', 'hybrid'],
    };

    return {
      ok: true,
      credential: {
        id: credIdB64Url,
        rawIdB64Url: credIdB64Url,
        type: 'public-key',
        authenticatorAttachment: 'platform',
        ...responseFields,
        response: responseFields,
      },
    };
  }

  signPasskeyAssertion(opts = {}) {
    const { pageOrigin, origin, rpId, credentialId, passkeyId, challengeB64Url } = opts;
    const effectiveOrigin = pageOrigin || origin;
    const effectiveCredId = credentialId || passkeyId;
    const check = validateRpIdForOrigin(rpId, effectiveOrigin);
    if (!check.ok) {
      return { ...check, errorName: check.errorCode || 'SecurityError' };
    }
    if (!challengeB64Url) {
      return {
        ok: false,
        errorCode: 'TypeError',
        errorName: 'TypeError',
        message: 'Missing WebAuthn assertion challenge.',
      };
    }

    const pk = effectiveCredId
      ? this.data.passkeys.find((x) => x.rpId === check.rpId && x.id === effectiveCredId)
      : this.data.passkeys.find((x) => x.rpId === check.rpId);
    if (!pk) {
      return {
        ok: false,
        errorCode: 'NotAllowedError',
        errorName: 'NotAllowedError',
        message: 'No matching passkey found for this site.',
      };
    }

    const pkcs8B64 = this.decryptSecret(pk.privateKeyEnvelope);
    if (!pkcs8B64) {
      return {
        ok: false,
        errorCode: 'UnknownError',
        errorName: 'UnknownError',
        message: 'Could not unlock passkey private key from vault.',
      };
    }

    const pkcs8Buf = Buffer.from(pkcs8B64, 'base64');
    let signatureBuf = null;
    let authDataBuf = null;
    let clientDataBuf = null;
    try {
      const privKeyObj = crypto.createPrivateKey({
        key: pkcs8Buf,
        format: 'der',
        type: 'pkcs8',
      });
      pk.signCount = (Number(pk.signCount) || 0) + 1;
      pk.lastUsedAt = Date.now();
      this._saveSync();

      const rpIdHash = crypto.createHash('sha256').update(check.rpId, 'utf8').digest();
      const flags = Buffer.from([0x1d]); // UP(0x01) | UV(0x04) | BE(0x08) | BS(0x10)
      const signCountBuf = Buffer.allocUnsafe(4);
      signCountBuf.writeUInt32BE(pk.signCount >>> 0, 0);
      authDataBuf = Buffer.concat([rpIdHash, flags, signCountBuf]);

      const clientDataObj = {
        type: 'webauthn.get',
        challenge: String(challengeB64Url),
        origin: check.origin,
        crossOrigin: false,
      };
      clientDataBuf = Buffer.from(JSON.stringify(clientDataObj), 'utf8');
      const clientDataHash = crypto.createHash('sha256').update(clientDataBuf).digest();
      const signedPayload = Buffer.concat([authDataBuf, clientDataHash]);
      signatureBuf = crypto.sign('sha256', signedPayload, privKeyObj);
    } finally {
      this.wipeBuffer(pkcs8Buf);
    }

    const responseFields = {
      clientDataJSONB64Url: toBase64Url(clientDataBuf),
      authenticatorDataB64Url: toBase64Url(authDataBuf),
      signatureB64Url: toBase64Url(signatureBuf),
      userHandleB64Url: pk.userId,
    };

    return {
      ok: true,
      assertion: {
        id: pk.id,
        rawIdB64Url: pk.id,
        type: 'public-key',
        authenticatorAttachment: 'platform',
        ...responseFields,
        response: responseFields,
      },
    };
  }

  renamePasskey(id, nickname) {
    const pk = this.data.passkeys.find((x) => x.id === id);
    if (!pk) return { ok: false };
    pk.nickname = String(nickname || '').trim().slice(0, 100);
    this._saveSync();
    return { ok: true };
  }

  deletePasskey(id) {
    const idx = this.data.passkeys.findIndex((x) => x.id === id);
    if (idx === -1) return { ok: false };
    this.data.passkeys.splice(idx, 1);
    this._saveSync();
    return { ok: true };
  }

  listContacts() {
    const src = Array.isArray(this.data.contacts) ? this.data.contacts : [];
    const contacts = [];
    for (const entry of src) {
      if (!entry || !entry.id) continue;
      let profile = {};
      if (entry.encryptedProfile) {
        try {
          const dec = this.decryptSecret(entry.encryptedProfile);
          if (dec) {
            const parsed = JSON.parse(dec);
            if (parsed && typeof parsed === 'object') profile = parsed;
          }
        } catch (_err) {}
      }
      contacts.push({
        id: entry.id,
        label: entry.label || profile.fullName || 'Contact',
        isDefault: Boolean(entry.isDefault),
        createdAt: entry.createdAt || 0,
        updatedAt: entry.updatedAt || 0,
        fullName: String(profile.fullName || ''),
        firstName: String(profile.firstName || ''),
        lastName: String(profile.lastName || ''),
        email: String(profile.email || ''),
        phone: String(profile.phone || ''),
        organization: String(profile.organization || ''),
        street: String(profile.street || ''),
        city: String(profile.city || ''),
        state: String(profile.state || ''),
        postalCode: String(profile.postalCode || ''),
        country: String(profile.country || ''),
      });
    }
    return { ok: true, contacts };
  }

  saveContact(payload = {}) {
    if (!Array.isArray(this.data.contacts)) this.data.contacts = [];
    const trimMax = (val, maxLen) => String(val ?? '').trim().slice(0, maxLen);
    let id = trimMax(payload.id, 64);
    if (!id) {
      id = `cnt_${crypto.randomBytes(6).toString('hex')}`;
    }
    let fullName = trimMax(payload.fullName, 160);
    let firstName = trimMax(payload.firstName, 80);
    let lastName = trimMax(payload.lastName, 80);
    if (fullName && !firstName && !lastName) {
      const spIdx = fullName.indexOf(' ');
      if (spIdx === -1) {
        firstName = fullName;
      } else {
        firstName = fullName.slice(0, spIdx);
        lastName = fullName.slice(spIdx + 1).trim();
      }
    } else if (!fullName && (firstName || lastName)) {
      fullName = `${firstName} ${lastName}`.trim();
    }
    const label = trimMax(payload.label, 80) || fullName || 'Personal';
    const isDefault =
      typeof payload.isDefault === 'boolean'
        ? payload.isDefault
        : this.data.contacts.length === 0;
    const now = Date.now();
    const profile = {
      fullName,
      firstName,
      lastName,
      email: trimMax(payload.email, 160),
      phone: trimMax(payload.phone, 64),
      organization: trimMax(payload.organization, 160),
      street: trimMax(payload.street, 240),
      city: trimMax(payload.city, 120),
      state: trimMax(payload.state, 120),
      postalCode: trimMax(payload.postalCode, 40),
      country: trimMax(payload.country, 120),
    };
    const encryptedProfile = this.encryptSecret(JSON.stringify(profile));
    if (isDefault) {
      for (const existing of this.data.contacts) {
        if (existing) existing.isDefault = false;
      }
    }
    const existingIdx = this.data.contacts.findIndex((c) => c && c.id === id);
    const createdAt =
      existingIdx !== -1 ? this.data.contacts[existingIdx].createdAt || now : now;
    const stored = {
      id,
      label,
      isDefault,
      createdAt,
      updatedAt: now,
      encryptedProfile,
    };
    if (existingIdx !== -1) this.data.contacts[existingIdx] = stored;
    else this.data.contacts.push(stored);
    this._saveSync();
    return {
      ok: true,
      contact: { id, label, isDefault, createdAt, updatedAt: now, ...profile },
    };
  }

  deleteContact(id) {
    if (!Array.isArray(this.data.contacts)) return { ok: false };
    const idx = this.data.contacts.findIndex((c) => c && c.id === String(id || ''));
    if (idx === -1) return { ok: false };
    this.data.contacts.splice(idx, 1);
    this._saveSync();
    return { ok: true };
  }

  // WebAuthn Signal API synchronization handlers
  applySignal(opts = {}) {
    const {
      type,
      pageOrigin,
      origin,
      rpId,
      userId,
      userIdB64Url,
      allAcceptedCredentialIds,
      allAcceptedCredentialIdsB64Url,
      credentialId,
      credentialIdB64Url,
      name,
      displayName,
    } = opts;
    const check = validateRpIdForOrigin(rpId, pageOrigin || origin);
    if (!check.ok) {
      return { ...check, errorName: check.errorCode || 'SecurityError', reason: check.message };
    }

    const effectiveCredId = credentialId || credentialIdB64Url;
    const effectiveUserId = userId || userIdB64Url;
    const effectiveAccepted = allAcceptedCredentialIds || allAcceptedCredentialIdsB64Url;

    if ((type === 'signalUnknownCredential' || type === 'unknownCredential') && effectiveCredId) {
      const before = this.data.passkeys.length;
      this.data.passkeys = this.data.passkeys.filter(
        (pk) => !(pk.rpId === check.rpId && pk.id === String(effectiveCredId))
      );
      if (this.data.passkeys.length !== before) this._saveSync();
      return { ok: true, removed: before - this.data.passkeys.length };
    }

    if (
      (type === 'signalAllAcceptedCredentials' || type === 'allAccepted') &&
      effectiveUserId &&
      Array.isArray(effectiveAccepted)
    ) {
      const accepted = new Set(effectiveAccepted.map((x) => String(x || '')));
      const before = this.data.passkeys.length;
      this.data.passkeys = this.data.passkeys.filter((pk) => {
        if (pk.rpId !== check.rpId || pk.userId !== String(effectiveUserId)) return true;
        return accepted.has(pk.id);
      });
      if (this.data.passkeys.length !== before) this._saveSync();
      return { ok: true, removed: before - this.data.passkeys.length };
    }

    if ((type === 'signalCurrentUserDetails' || type === 'currentUserDetails') && effectiveUserId) {
      let updated = 0;
      for (const pk of this.data.passkeys) {
        if (pk.rpId === check.rpId && pk.userId === String(effectiveUserId)) {
          if (typeof name === 'string' && name.trim()) pk.userName = name.trim().slice(0, 160);
          if (typeof displayName === 'string' && displayName.trim()) {
            pk.userDisplayName = displayName.trim().slice(0, 160);
          }
          updated += 1;
        }
      }
      if (updated > 0) this._saveSync();
      return { ok: true, updated };
    }

    return {
      ok: false,
      errorCode: 'TypeError',
      errorName: 'TypeError',
      reason: 'Unsupported WebAuthn signal payload.',
      message: 'Unsupported WebAuthn signal payload.',
    };
  }
}

module.exports = {
  VaultEngine,
  RE_ARC_AAGUID,
  ZERO_AAGUID,
  resolvePasskeyProviderByAaguid,
  validateRpIdForOrigin,
  normalizeOriginInfo,
  normalizeOriginStrict,
  toBase64Url,
  fromBase64Url,
  encodeCbor,
};
