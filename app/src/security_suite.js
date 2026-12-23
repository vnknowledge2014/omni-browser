'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');
const net = require('net');
const path = require('path');
const { URL, domainToUnicode } = require('url');

// 55+ tracking parameters stripped cleanly on navigation and URL copy (matches Brave/ClearURLs standards)
const TRACKING_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'utm_name',
  'utm_reader',
  'utm_viz_id',
  'utm_pubreferrer',
  'utm_swu',
  'fbclid',
  'fb_action_ids',
  'fb_action_types',
  'fb_source',
  'fb_ref',
  'gclid',
  'gclsrc',
  'dclid',
  'wbraid',
  'gbraid',
  'msclkid',
  'yclid',
  'ysclid',
  'twclid',
  'li_fat_id',
  'mc_cid',
  'mc_eid',
  'igshid',
  'igsh',
  '_hsenc',
  '_hsmi',
  'hsctatracking',
  'mkt_tok',
  'spm',
  'scm',
  'ref_src',
  'ref_url',
  'rb_clickid',
  'vero_id',
  'vero_conv',
  'oly_enc_id',
  'oly_anon_id',
  'wickedid',
  's_kwcid',
  'ef_id',
  'epik',
  'ttclid',
  'irclickid',
  'scid',
  '_ga',
  '_gl',
  'zanpid',
  'icid',
  'ncid',
  'sr_share',
  'ck_subscriber_id',
  'pk_campaign',
  'pk_kwd',
  'mtm_campaign',
  'mtm_source',
  'mtm_medium',
]);

const DOH_PROVIDERS = {
  system: { label: 'System Default DNS', mode: 'off', servers: [] },
  cloudflare: {
    label: 'Cloudflare (1.1.1.1)',
    mode: 'secure',
    servers: ['https://cloudflare-dns.com/dns-query'],
  },
  quad9: {
    label: 'Quad9 (Malware-Blocking)',
    mode: 'secure',
    servers: ['https://dns.quad9.net/dns-query'],
  },
  nextdns: {
    label: 'NextDNS',
    mode: 'secure',
    servers: ['https://dns.nextdns.io/'],
  },
  custom: {
    label: 'Custom DoH HTTPS',
    mode: 'secure',
    servers: [],
  },
};

function normalizeHostRaw(hostname) {
  let h = String(hostname || '').trim().toLowerCase();
  if (h.startsWith('[')) {
    const closeBracket = h.indexOf(']');
    if (closeBracket !== -1) {
      h = h.slice(1, closeBracket);
    } else {
      h = h.slice(1);
    }
  } else {
    const colonCount = (h.match(/:/g) || []).length;
    if (colonCount === 1) {
      h = h.split(':')[0];
    }
  }
  return h.replace(/\.+$/, '');
}

/**
 * Strips known ad/cross-site tracking parameters while preserving functional search params.
 * Also supports conditional params (`si` on YouTube/Spotify, `s`/`t` on Twitter/X).
 */
function stripTrackingParams(rawUrl) {
  const str = String(rawUrl || '');
  if (!str || !/^https?:\/\//i.test(str) || !str.includes('?')) return str;
  try {
    const parsed = new URL(str);
    const host = normalizeHostRaw(parsed.hostname);
    const isMediaShareHost =
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'youtu.be' ||
      host === 'open.spotify.com' ||
      host.endsWith('.spotify.com');
    const isXHost =
      host === 'x.com' ||
      host.endsWith('.x.com') ||
      host === 'twitter.com' ||
      host.endsWith('.twitter.com');

    let changed = false;
    for (const key of Array.from(parsed.searchParams.keys())) {
      const kLower = key.toLowerCase();
      if (
        TRACKING_QUERY_PARAMS.has(kLower) ||
        kLower.startsWith('utm_') ||
        kLower.startsWith('mtm_') ||
        (isMediaShareHost && kLower === 'si') ||
        (isXHost && (kLower === 's' || kLower === 't'))
      ) {
        parsed.searchParams.delete(key);
        changed = true;
      }
    }
    return changed ? parsed.toString() : str;
  } catch (_err) {
    return str;
  }
}

function isIpv4PrivateOrLoopback(ip) {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 0) return true; // 0.0.0.0/8 this network
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  return false;
}

function isPrivateOrLoopbackHost(hostname) {
  const h = normalizeHostRaw(hostname);
  if (!h) return false;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  const ipVer = net.isIP(h);
  if (ipVer === 4) {
    return isIpv4PrivateOrLoopback(h);
  }
  if (ipVer === 6) {
    const clean = h.split('%')[0];
    if (clean === '::1' || clean === '::') return true;

    // IPv4-mapped IPv6 (::ffff:127.0.0.1 or ::ffff:7f00:1)
    // or IPv4-compatible IPv6 (::127.0.0.1 or ::7f00:1)
    const ipv4EmbeddedMatch = clean.match(/^(?:(?:0*:){5,6}|::)(?:ffff:)?(.+)$/i);
    if (ipv4EmbeddedMatch) {
      const rem = ipv4EmbeddedMatch[1];
      if (rem.includes('.')) {
        return isIpv4PrivateOrLoopback(rem);
      }
      const p = rem.split(':');
      if (p.length === 2) {
        const hi = parseInt(p[0], 16);
        const lo = parseInt(p[1], 16);
        if (!isNaN(hi) && !isNaN(lo) && hi >= 0 && hi <= 0xffff && lo >= 0 && lo <= 0xffff) {
          const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isIpv4PrivateOrLoopback(ipv4);
        }
      }
    }

    // Unique local (fc00::/7 -> fc.. / fd..) or link-local / site-local (fe80::/10 / fec0::/10)
    if (/^(fc|fd|fe[8-9a-f])/i.test(clean)) return true;
  }
  return false;
}

/**
 * Private Network Access (PNA) Firewall:
 * Blocks public web pages from making subresource/navigation requests to LAN/localhost services.
 */
function shouldBlockPrivateNetworkRequest({
  url,
  initiatorUrl = '',
  resourceType = 'other',
  pnaEnabled = true,
  allowlistedHosts = [],
}) {
  if (!pnaEnabled) return false;
  if (!url || !/^(https?|wss?):\/\//i.test(url)) return false;

  let targetHost = '';
  try {
    targetHost = normalizeHostRaw(new URL(url).hostname);
  } catch (_err) {
    return false;
  }
  if (!isPrivateOrLoopbackHost(targetHost)) return false;

  // Browser shell UI navigations or direct user top-level typing are allowed
  if (!initiatorUrl) {
    return resourceType !== 'mainFrame';
  }
  if (/^(omni|rearc|devtools|file|chrome-extension):/i.test(initiatorUrl)) {
    return false;
  }

  let initHost = '';
  try {
    initHost = normalizeHostRaw(new URL(initiatorUrl).hostname);
  } catch (_err) {
    return true;
  }
  if (!initHost) return true;
  if (isPrivateOrLoopbackHost(initHost)) return false;

  const allowed = Array.isArray(allowlistedHosts)
    ? allowlistedHosts.some((h) => normalizeHostRaw(h) === initHost)
    : false;
  return !allowed;
}

/**
 * HTTPS-Only Upgrade Check: upgrades cleartext http:// mainFrame navigations to https://
 * unless loopback/localhost, .onion, or explicitly exempted by the user.
 */
function shouldUpgradeHttpsOnly({ url, httpsOnlyEnabled = true, exceptions = [] }) {
  if (!httpsOnlyEnabled) return null;
  if (!url || !/^http:\/\//i.test(url)) return null;
  try {
    const parsed = new URL(url);
    const host = normalizeHostRaw(parsed.hostname);
    if (!host) return null;
    if (isPrivateOrLoopbackHost(host)) return null;
    if (host.endsWith('.onion')) return null;
    if (Array.isArray(exceptions) && exceptions.some((h) => normalizeHostRaw(h) === host)) {
      return null;
    }
    parsed.protocol = 'https:';
    return parsed.toString();
  } catch (_err) {
    return null;
  }
}

function escapeHtmlAttr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildHttpsWarningDataUrl({ httpUrl, httpsUrl, reason = 'HTTPS connection failed' }) {
  const safeHttp = escapeHtmlAttr(httpUrl);
  const safeHost = escapeHtmlAttr((() => {
    try {
      return new URL(httpUrl).hostname;
    } catch (_e) {
      return httpUrl;
    }
  })());
  const safeReason = escapeHtmlAttr(reason);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>HTTPS-Only Warning — ${safeHost}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif; background:radial-gradient(110% 85% at 0% 0%, rgba(125,156,255,0.12), transparent 60%), linear-gradient(168deg, #161b30 0%, #0b0e18 100%); color:rgba(255,255,255,0.94); display:flex; align-items:center; justify-content:center; min-height:100vh; padding:24px; -webkit-font-smoothing:antialiased; }
  .card { max-width:520px; width:100%; background:rgba(23,28,48,0.86); border:1px solid rgba(255,255,255,0.12); border-radius:14px; padding:26px; box-shadow:0 22px 54px rgba(0,0,0,0.52), inset 0 0.5px 0 rgba(255,255,255,0.18); }
  .badge { display:inline-flex; align-items:center; gap:6px; font-size:11px; font-weight:700; letter-spacing:0.04em; text-transform:uppercase; padding:4px 10px; border-radius:999px; background:rgba(251,191,36,0.16); color:#fcd34d; border:1px solid rgba(251,191,36,0.32); margin-bottom:14px; }
  h1 { margin:0 0 10px; font-size:19px; font-weight:650; letter-spacing:-0.015em; }
  p { margin:0 0 12px; font-size:13.5px; line-height:1.55; color:rgba(255,255,255,0.72); }
  code { font-family:"SF Mono",ui-monospace,SFMono-Regular,Menlo,monospace; background:rgba(0,0,0,0.34); padding:2px 6px; border-radius:5px; color:#f8fafc; word-break:break-all; }
  .actions { display:flex; gap:10px; margin-top:20px; flex-wrap:wrap; }
  button { cursor:pointer; border-radius:10px; min-height:36px; padding:8px 16px; font-family:inherit; font-size:13px; font-weight:600; border:1px solid rgba(255,255,255,0.16); transition:background-color 0.14s ease, border-color 0.14s ease; }
  button:focus-visible { outline:2px solid #7d9cff; outline-offset:2px; }
  .btn-safe { background:#6366f1; color:#fff; border-color:#818cf8; }
  .btn-safe:hover { background:#4f46e5; }
  .btn-risk { background:rgba(255,255,255,0.06); color:#fca5a5; border-color:rgba(248,113,113,0.35); }
  .btn-risk:hover { background:rgba(248,113,113,0.14); }
</style>
</head>
<body>
  <main class="card" aria-label="HTTPS-Only Security Interstitial">
    <div class="badge">
      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2L3 4.2v3.6c0 3.2 2.1 5.6 5 6.4 2.9-.8 5-3.2 5-6.4V4.2L8 2z"/></svg>
      <span>HTTPS-Only Protection</span>
    </div>
    <h1>Encrypted HTTPS unavailable for ${safeHost}</h1>
    <p>Omni Browser upgraded this request to HTTPS to prevent eavesdropping and tampering, but <code>${safeHost}</code> could not establish a secure TLS connection.</p>
    <p>Details: <code>${safeReason}</code></p>
    <div class="actions">
      <button class="btn-safe" type="button" onclick="history.length > 1 ? history.go(-2) : history.back()">Go Back to Safety</button>
      <button class="btn-risk" type="button" data-omni-https-proceed="${safeHttp}" onclick="location.replace(this.dataset.omniHttpsProceed)">Continue to HTTP (Not Secure)</button>
    </div>
  </main>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * Validates & builds Electron `app.configureHostResolver` options for DoH.
 */
function resolveDohConfig({ provider = 'system', customUrl = '' } = {}) {
  const key = String(provider || 'system').trim().toLowerCase();
  if (key === 'system' || key === 'off') {
    return { provider: 'system', enableBuiltInResolver: false, secureDnsMode: 'off', secureDnsServers: [] };
  }
  if (key === 'custom' || (customUrl && !DOH_PROVIDERS[key])) {
    const raw = String(customUrl || '').trim();
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') {
      throw new Error('Custom DoH template URL must use https://');
    }
    return {
      provider: 'custom',
      enableBuiltInResolver: true,
      secureDnsMode: 'secure',
      secureDnsServers: [parsed.toString()],
    };
  }
  if (key === 'nextdns' && customUrl && /^https:\/\/dns\.nextdns\.io\//i.test(customUrl.trim())) {
    return {
      provider: 'nextdns',
      enableBuiltInResolver: true,
      secureDnsMode: 'secure',
      secureDnsServers: [customUrl.trim()],
    };
  }
  const spec = DOH_PROVIDERS[key];
  if (!spec) {
    return { provider: 'system', enableBuiltInResolver: false, secureDnsMode: 'off', secureDnsServers: [] };
  }
  return {
    provider: key,
    enableBuiltInResolver: true,
    secureDnsMode: spec.mode,
    secureDnsServers: [...spec.servers],
  };
}

/**
 * Detects IDN Punycode (`xn--`) homograph risks and surfaces exact ASCII punycode vs Unicode.
 */
function detectIdnHomograph(rawUrl) {
  const str = String(rawUrl || '').trim();
  if (!str) return { isPunycode: false, asciiHost: '', unicodeHost: '', warning: '' };
  try {
    const parsed = new URL(str);
    const asciiHost = String(parsed.hostname || '').toLowerCase();
    const labels = asciiHost.split('.').filter(Boolean);
    const hasPunycode = labels.some((lbl) => lbl.startsWith('xn--'));
    if (!hasPunycode) {
      return { isPunycode: false, asciiHost, unicodeHost: asciiHost, warning: '' };
    }
    let unicodeHost = asciiHost;
    try {
      unicodeHost = domainToUnicode(asciiHost) || asciiHost;
    } catch (_e) {}
    return {
      isPunycode: true,
      asciiHost,
      unicodeHost,
      warning: `Punycode IDN Domain (${asciiHost}) — verify against homograph lookalikes`,
    };
  } catch (_err) {
    return { isPunycode: false, asciiHost: '', unicodeHost: '', warning: '' };
  }
}

const MAX_HASH_FILE_BYTES = 4 * 1024 * 1024 * 1024; // 4 GiB safety cap

async function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    if (!filePath || typeof filePath !== 'string') {
      reject(new Error('File not found for SHA-256 verification'));
      return;
    }
    let st;
    try {
      st = fs.statSync(filePath);
    } catch (_err) {
      reject(new Error('File not found for SHA-256 verification'));
      return;
    }
    if (!st.isFile()) {
      reject(new Error('SHA-256 verification requires a regular file'));
      return;
    }
    if (st.size > MAX_HASH_FILE_BYTES) {
      reject(new Error('File exceeds 4 GiB SHA-256 verification limit'));
      return;
    }
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    let totalBytes = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      stream.destroy();
      reject(err);
    };
    stream.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_HASH_FILE_BYTES) {
        fail(new Error('File exceeds 4 GiB SHA-256 verification limit'));
        return;
      }
      hash.update(chunk);
    });
    stream.on('error', fail);
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(hash.digest('hex').toLowerCase());
    });
  });
}

function verifySha256Match(actualHex, expectedHex) {
  const a = String(actualHex || '').trim().toLowerCase();
  const e = String(expectedHex || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(a) || !/^[a-f0-9]{64}$/.test(e)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(e, 'utf8'));
}

/**
 * Have I Been Pwned k-Anonymity Password Audit:
 * Strictly computes SHA-1 locally, sends ONLY the first 5 hex characters to `/range/<prefix>`,
 * and never transmits full hashes or plaintext credentials.
 */
async function auditPasswordsHibpKAnonymity({
  items = [],
  resolvePassword,
  fetchImpl = globalThis.fetch,
}) {
  if (typeof resolvePassword !== 'function') {
    throw new Error('resolvePassword callback is required');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch implementation is unavailable');
  }

  const byPrefix = new Map();
  const byHashCount = new Map();
  const weakIds = [];
  const auditedRecords = [];

  for (const entry of items || []) {
    if (!entry || !entry.id) continue;
    const secret = String(await resolvePassword(entry.id) || '');
    if (!secret) continue;
    if (secret.length < 10) {
      weakIds.push({ id: entry.id, host: entry.host || '', username: entry.username || '', reason: 'Short (< 10 chars)' });
    }
    const sha1Hex = crypto.createHash('sha1').update(secret, 'utf8').digest('hex').toUpperCase();
    const prefix = sha1Hex.slice(0, 5);
    const suffix = sha1Hex.slice(5);

    byHashCount.set(sha1Hex, (byHashCount.get(sha1Hex) || 0) + 1);
    if (!byPrefix.has(prefix)) byPrefix.set(prefix, []);
    byPrefix.get(prefix).push({ entry, suffix, sha1Hex });
    auditedRecords.push({ entry, sha1Hex });
  }

  const prefixResults = new Map();
  const requestedPrefixes = [];
  for (const prefix of byPrefix.keys()) {
    requestedPrefixes.push(prefix);
    const res = await fetchImpl(`https://api.pwnedpasswords.com/range/${prefix}`, {
      method: 'GET',
      headers: {
        'Add-Padding': 'true',
        'User-Agent': 'Omni-Browser-Vault-Audit',
      },
    });
    if (!res.ok) {
      throw new Error(`HIBP range API HTTP ${res.status}`);
    }
    const text = await res.text();
    const suffixMap = new Map();
    for (const rawLine of String(text || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || !line.includes(':')) continue;
      const [sfx, cntStr] = line.split(':');
      const count = Number.parseInt(cntStr, 10) || 0;
      if (sfx && count > 0) {
        suffixMap.set(sfx.trim().toUpperCase(), count);
      }
    }
    prefixResults.set(prefix, suffixMap);
  }

  const compromised = [];
  for (const [prefix, rows] of byPrefix.entries()) {
    const suffixMap = prefixResults.get(prefix) || new Map();
    for (const { entry, suffix } of rows) {
      const breachCount = suffixMap.get(suffix) || 0;
      if (breachCount > 0) {
        compromised.push({
          id: entry.id,
          host: entry.host || '',
          username: entry.username || '',
          breachCount,
        });
      }
    }
  }

  const reused = [];
  for (const { entry, sha1Hex } of auditedRecords) {
    if ((byHashCount.get(sha1Hex) || 0) > 1) {
      reused.push({ id: entry.id, host: entry.host || '', username: entry.username || '' });
    }
  }

  return {
    ok: true,
    auditedCount: auditedRecords.length,
    queriedPrefixCount: requestedPrefixes.length,
    queriedPrefixes: requestedPrefixes,
    compromised,
    reused,
    weak: weakIds,
    zeroPlaintextSent: true,
  };
}

function extractCleanHostFast(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const schemeIdx = rawUrl.indexOf('://');
  if (schemeIdx === -1) return '';
  let start = schemeIdx + 3;
  const len = rawUrl.length;
  // Skip optional `userinfo@` inside the authority section (before /, ?, or #)
  let authEnd = len;
  for (let i = start; i < len; i++) {
    const code = rawUrl.charCodeAt(i);
    if (code === 47 || code === 63 || code === 35) {
      authEnd = i;
      break;
    }
  }
  const atIdx = rawUrl.indexOf('@', start);
  if (atIdx !== -1 && atIdx < authEnd) {
    start = atIdx + 1;
  }
  let end = len;
  if (rawUrl.charCodeAt(start) === 91) {
    const closeBracket = rawUrl.indexOf(']', start);
    if (closeBracket !== -1) {
      end = closeBracket + 1;
    }
  } else {
    for (let i = start; i < len; i++) {
      const code = rawUrl.charCodeAt(i);
      if (code === 47 || code === 58 || code === 63 || code === 35) {
        end = i;
        break;
      }
    }
  }
  if (end <= start) return '';
  let host = rawUrl.slice(start, end).toLowerCase();
  if (host.startsWith('www.')) host = host.slice(4);
  while (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

function resolveSafeDownloadTarget(downloadsDir, requestedFilename) {
  if (!downloadsDir || typeof downloadsDir !== 'string') {
    throw new Error('Invalid downloadsDir');
  }
  if (!requestedFilename || typeof requestedFilename !== 'string') {
    requestedFilename = 'download';
  }

  // Reject null-bytes or control characters on raw input
  if (/[\0\x00-\x1F\x7F]/.test(requestedFilename) || /%00/i.test(requestedFilename)) {
    throw new Error('Filename contains illegal control characters or null bytes');
  }

  // Decode URL percent-encoding to catch ..%2F and encoded null/control attacks
  let decoded = requestedFilename;
  try {
    decoded = decodeURIComponent(requestedFilename);
  } catch (_e) {
    try {
      decoded = unescape(requestedFilename);
    } catch (_e2) {}
  }

  // Reject null-bytes or control characters on decoded string
  if (/[\0\x00-\x1F\x7F]/.test(decoded)) {
    throw new Error('Filename contains illegal control characters or null bytes');
  }

  // Strip path traversal prefixes (../../ or absolute leading slashes)
  let cleanName = path.basename(decoded);
  // Remove Windows-style drive letters (C:)
  cleanName = cleanName.replace(/^[a-zA-Z]:/, '');
  // Sanitize Windows reserved device names (CON, PRN, AUX, NUL, COM1..9, LPT1..9)
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(cleanName)) {
    cleanName = `_${cleanName}`;
  }
  // Trim trailing dots or spaces
  cleanName = cleanName.replace(/[\.\s]+$/, '');
  if (!cleanName || cleanName === '.' || cleanName === '..') {
    cleanName = 'download';
  }

  const resolveWithExistingAncestor = (candidatePath) => {
    let checkPath = candidatePath;
    while (true) {
      try {
        fs.lstatSync(checkPath);
        const realAncestor = fs.realpathSync(checkPath);
        const suffix = path.relative(checkPath, candidatePath);
        return suffix ? path.resolve(realAncestor, suffix) : realAncestor;
      } catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
          const parent = path.dirname(checkPath);
          if (parent === checkPath) {
            throw err;
          }
          checkPath = parent;
          continue;
        }
        throw err;
      }
    }
  };

  const resolvedBase = path.resolve(downloadsDir);
  const realBase = resolveWithExistingAncestor(resolvedBase);
  const targetPath = path.resolve(resolvedBase, cleanName);

  // Path containment check
  const rel = path.relative(resolvedBase, targetPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Path traversal outside downloadsDir detected');
  }

  const realBaseWithSep = realBase.endsWith(path.sep) ? realBase : realBase + path.sep;
  const isInsideBaseDir = (candidateRealPath, { allowBaseItself = false } = {}) => {
    if (allowBaseItself && candidateRealPath === realBase) return true;
    return candidateRealPath.startsWith(realBaseWithSep);
  };

  // Walk each component from resolvedBase -> targetPath to reject symlinked parent directories too
  const relParts = rel.split(path.sep).filter(Boolean);
  let walkPath = resolvedBase;
  for (let i = 0; i < relParts.length; i++) {
    walkPath = path.join(walkPath, relParts[i]);
    let st;
    try {
      st = fs.lstatSync(walkPath);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        // Verify deepest existing parent resolves within realBase
        const realWalkAncestor = resolveWithExistingAncestor(path.dirname(walkPath));
        if (!isInsideBaseDir(realWalkAncestor, { allowBaseItself: true })) {
          throw new Error('Symlink traversal outside downloadsDir detected');
        }
        break;
      }
      throw new Error(`Failed checking download target safety: ${err.message || err}`);
    }

    if (st.isSymbolicLink()) {
      // Follow symlink chain (including dangling targets) and enforce containment within realBase
      let current = walkPath;
      let depth = 0;
      while (depth < 40) {
        let linkSt;
        try {
          linkSt = fs.lstatSync(current);
        } catch (err) {
          if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
            const realDangling = resolveWithExistingAncestor(current);
            if (!isInsideBaseDir(realDangling)) {
              throw new Error('Symlink traversal outside downloadsDir detected');
            }
            break;
          }
          throw new Error(`Failed verifying download symlink: ${err.message || err}`);
        }
        if (!linkSt.isSymbolicLink()) {
          const realFinal = fs.realpathSync(current);
          if (!isInsideBaseDir(realFinal)) {
            throw new Error('Symlink traversal outside downloadsDir detected');
          }
          break;
        }
        depth++;
        const linkTarget = fs.readlinkSync(current);
        const resolvedLink = path.resolve(path.dirname(current), linkTarget);
        const realLinkResolved = resolveWithExistingAncestor(resolvedLink);
        if (!isInsideBaseDir(realLinkResolved)) {
          throw new Error('Symlink traversal outside downloadsDir detected');
        }
        current = resolvedLink;
      }
      if (depth >= 40) {
        throw new Error('Symlink traversal outside downloadsDir detected: cyclic symlink');
      }
    } else if (i < relParts.length - 1) {
      const realDir = fs.realpathSync(walkPath);
      if (!isInsideBaseDir(realDir, { allowBaseItself: true })) {
        throw new Error('Symlink traversal outside downloadsDir detected');
      }
    }
  }

  return targetPath;
}

module.exports = {
  TRACKING_QUERY_PARAMS,
  DOH_PROVIDERS,
  normalizeHostRaw,
  stripTrackingParams,
  isPrivateOrLoopbackHost,
  shouldBlockPrivateNetworkRequest,
  shouldUpgradeHttpsOnly,
  buildHttpsWarningDataUrl,
  resolveDohConfig,
  detectIdnHomograph,
  computeFileSha256,
  verifySha256Match,
  auditPasswordsHibpKAnonymity,
  extractCleanHostFast,
  resolveSafeDownloadTarget,
};
