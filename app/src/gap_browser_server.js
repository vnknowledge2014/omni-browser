// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const {
  GAP_PROTOCOL_VERSION,
  GAP_WIRE_VERSION,
  GAP_MCP_PROTOCOL_VERSION,
  GAP_MCP_LEGACY_PROTOCOL_VERSION,
  A2A_PROTOCOL_VERSION,
  GAP_TOOL_DEFINITIONS,
  ADAPTIVE_ENGINE_DEFAULTS,
  FORBIDDEN_ARTIFACT_SCHEMES,
  ARTIFACT_LIMITS,
  validateArtifactRef,
  sealArtifactBufferToFile,
  wrapUntrustedEnvelope,
  blake3Hex,
  canonicalizeJcs,
  signExecutionReceipt,
  signAgentCard,
  bm25RouteFallback,
} = require('./gap_client');

const SPOOFED_ORIGIN_HEADER_KEYS = new Set([
  'transport_origin',
  'transport-origin',
  'x-transport-origin',
  'x_transport_origin',
  'gap-transport-origin',
  'gap_transport_origin',
  'x-gap-transport-origin',
  'x_gap_transport_origin',
  'transport_uid',
  'transport-uid',
  'x-transport-uid',
  'x_transport_uid',
  'x-gap-transport-uid',
  'x-gap-peer-uid',
  'transport_fingerprint',
  'transport-fingerprint',
  'x-transport-fingerprint',
  'x_transport_fingerprint',
  'x-gap-transport-fingerprint',
  'x-gap-peer-fingerprint',
]);

const SPOOFED_ORIGIN_BODY_KEYS = new Set([
  'transport_origin',
  'transportOrigin',
  'transport_uid',
  'transportUid',
  'transport_fingerprint',
  'transportFingerprint',
]);

function stripSpoofedTransportHeaders(headers = {}, bodyObj = null) {
  const cleanHeaders = {};
  if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      if (!SPOOFED_ORIGIN_HEADER_KEYS.has(String(k).toLowerCase())) {
        cleanHeaders[k] = v;
      }
    }
  }
  if (bodyObj && typeof bodyObj === 'object' && !Array.isArray(bodyObj)) {
    for (const key of SPOOFED_ORIGIN_BODY_KEYS) {
      if (Object.prototype.hasOwnProperty.call(bodyObj, key)) {
        delete bodyObj[key];
      }
    }
  }
  return cleanHeaders;
}

/**
 * Pure-Node Local Browser GAP Server (`127.0.0.1`, default OFF / opt-in).
 *
 * Exposes Omni Browser capabilities as a typed `browser` branch across:
 *   - GAP-QL: `POST /graphql`, `POST /graphql/stream` (`graphql-sse`), APQ `GET /graphql`
 *   - MCP: `POST /mcp` (`2026-07-28` + `2025-11-25`)
 *   - AG-UI v1.0: `GET /ag-ui/capabilities`, `POST /ag-ui` (SSE + interrupt/resume)
 *   - A2A v1.0: `GET /.well-known/agent-card.json` (Ed25519 JWS signed, excludes T2)
 *   - RFC 9728: `GET /.well-known/oauth-protected-resource`
 *   - NGC HTTP/JSON: `POST /gap/ngc/v1/{Describe,Query,Mutate,Health}`
 *   - Health: `GET /healthz`, `GET /readyz`
 *
 * Enforces Rule-of-Two (`SEC-084`), `<gap:untrusted>` spotlighting, first-party auth domain
 * exclusions, 25s fail-closed human approval gates (`INPUT_REQUIRED`), and Ed25519
 * `eddsa-jcs-2022` W3C VC v2.0 execution receipts (`REC-001`..`REC-005`).
 */

const DEFAULT_APPROVAL_TIMEOUT_MS = 25000;
const MAX_REQUEST_BYTES = 512 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_GRAPHQL_FRAGMENTS = 32;
const MAX_RECENT_RECEIPTS = 25;

const FIRST_PARTY_AUTH_EXACT_HOSTS = new Set([
  'accounts.google.com',
  'myaccount.google.com',
  'ogs.google.com',
  'accounts.youtube.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'checkout.stripe.com',
  'js.stripe.com',
  'paypal.com',
  'www.paypal.com',
]);

const FIRST_PARTY_AUTH_DOMAINS = [
  'okta.com',
  'auth0.com',
  'onelogin.com',
  'clerk.accounts.dev',
  'firebaseapp.com',
  'cloudflareaccess.com',
];

function isProtectedAuthUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return false;
  let parsed;
  try {
    parsed = new URL(s);
  } catch (_err) {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return true;
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
  if (!host || host === 'onion' || host.endsWith('.onion')) return true;
  if (FIRST_PARTY_AUTH_EXACT_HOSTS.has(host) || host.endsWith('.accounts.google.com')) {
    return true;
  }
  for (const dom of FIRST_PARTY_AUTH_DOMAINS) {
    if (host === dom || host.endsWith(`.${dom}`)) return true;
  }
  const path = parsed.pathname.toLowerCase();
  if (host === 'github.com' && (path.startsWith('/login') || path.startsWith('/sessions'))) {
    return true;
  }
  return false;
}

function isLoopbackOrigin(origin) {
  const raw = String(origin || '').trim();
  if (/^omni:\/\/[a-z0-9._-]+$/i.test(raw) || /^chrome:\/\/omni-[a-z0-9._-]+$/i.test(raw)) {
    return true;
  }
  let rest = '';
  if (raw.startsWith('http://')) rest = raw.slice(7);
  else if (raw.startsWith('https://')) rest = raw.slice(8);
  else return false;

  if (!rest || /[/?#@\s]/.test(rest)) return false;
  if (rest.startsWith('[::1]')) {
    const tail = rest.slice(5);
    if (!tail) return true;
    return /^:\d{1,5}$/.test(tail) && Number(tail.slice(1)) > 0 && Number(tail.slice(1)) <= 65535;
  }
  const colonIdx = rest.lastIndexOf(':');
  const host = colonIdx === -1 ? rest : rest.slice(0, colonIdx);
  if (colonIdx !== -1) {
    const portStr = rest.slice(colonIdx + 1);
    const p = Number(portStr);
    if (!/^\d{1,5}$/.test(portStr) || p <= 0 || p > 65535) return false;
  }
  return host.toLowerCase() === 'localhost' || host === '127.0.0.1';
}

function isValidLoopbackHostHeader(hostHeader, expectedPort) {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw || raw.includes('/') || raw.includes('@')) return false;
  const allowed = new Set([
    `127.0.0.1:${expectedPort}`,
    `localhost:${expectedPort}`,
    `[::1]:${expectedPort}`,
  ]);
  return allowed.has(raw);
}

function timingSafeCompareToken(presented, expected) {
  if (typeof presented !== 'string' || typeof expected !== 'string' || !expected) return false;
  const h1 = crypto.createHash('sha256').update(presented, 'utf8').digest();
  const h2 = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(h1, h2);
}

// ============================================================================
// Browser Branch Operations Catalog
// ============================================================================

const BROWSER_OPERATIONS = Object.freeze([
  {
    name: 'browser_listTabs',
    shortName: 'listTabs',
    kind: 'QUERY',
    sideEffect: 'NONE',
    trustTier: 'T1',
    synopsis: 'List open non-private, non-auth tabs',
    description: 'List open non-private, non-auth browser tabs (id, title, url, spaceId, active)',
    examples: [
      { intent: 'List open tabs', gapql: 'query { browser_listTabs { id title url spaceId active } }', negative: false },
    ],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'browser_getTabContent',
    shortName: 'getTabContent',
    kind: 'QUERY',
    sideEffect: 'NONE',
    trustTier: 'T2',
    setsTaint: 'A',
    untrustedEnvelope: true,
    synopsis: 'Extract spotlighted tab text',
    description: 'Extract readable text content from a webpage tab (wrapped in <gap:untrusted>; sets taint A)',
    examples: [
      { intent: 'Read active webpage text', gapql: 'query { browser_getTabContent { tabId title url content untrusted } }', negative: false },
    ],
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'string', description: 'Optional tab ID; defaults to active tab' } },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_queryDom',
    shortName: 'queryDom',
    kind: 'QUERY',
    sideEffect: 'NONE',
    trustTier: 'T2',
    setsTaint: 'A',
    untrustedEnvelope: true,
    synopsis: 'Query DOM nodes by CSS selector',
    description: 'Query DOM elements in a tab via CSS selector (wrapped in <gap:untrusted>; sets taint A)',
    examples: [
      { intent: 'Extract links from current page', gapql: 'query { browser_queryDom(selector: "a[href]", limit: 15) { tabId nodes { tag text href } } }', negative: false },
    ],
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string', description: 'Optional tab ID; defaults to active tab' },
        selector: { type: 'string', minLength: 1, description: 'CSS selector' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'Max matching DOM nodes (1..=100)' },
      },
      required: ['selector'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_searchHistory',
    shortName: 'searchHistory',
    kind: 'QUERY',
    sideEffect: 'NONE',
    trustTier: 'T1',
    setsTaint: 'B',
    synopsis: 'Search non-auth browsing history',
    description: 'Search local non-auth browsing history (sets taint B)',
    examples: [
      { intent: 'Search history for GraphProtocol', gapql: 'query { browser_searchHistory(query: "GraphProtocol", limit: 5) { url title visitedAt } }', negative: false },
    ],
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search keyword' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 10, description: 'Max history items (1..=100)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_listBookmarks',
    shortName: 'listBookmarks',
    kind: 'QUERY',
    sideEffect: 'NONE',
    trustTier: 'T1',
    synopsis: 'List favorites and pinned bookmarks',
    description: 'List favorites and pinned bookmarks across spaces',
    examples: [
      { intent: 'List saved bookmarks', gapql: 'query { browser_listBookmarks { id title url spaceId kind } }', negative: false },
    ],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'browser_getActiveSpace',
    shortName: 'getActiveSpace',
    kind: 'QUERY',
    sideEffect: 'NONE',
    trustTier: 'T1',
    synopsis: 'Inspect active Omni Space',
    description: 'Get active Omni Space metadata and tab counts',
    examples: [
      { intent: 'Get active Space', gapql: 'query { browser_getActiveSpace { id title profileId activeTabId tabCount } }', negative: false },
    ],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'browser_getSplitState',
    shortName: 'getSplitState',
    kind: 'QUERY',
    sideEffect: 'NONE',
    trustTier: 'T1',
    synopsis: 'Inspect split-view pane layout',
    description: 'Inspect active split view pane layout, pinned status, and URLs',
    examples: [
      { intent: 'Inspect split view', gapql: 'query { browser_getSplitState { active layout focusedPane pinned paneIds paneUrls } }', negative: false },
    ],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'browser_listSpaces',
    shortName: 'listSpaces',
    kind: 'QUERY',
    sideEffect: 'NONE',
    trustTier: 'T1',
    synopsis: 'List configured Omni Spaces',
    description: 'List configured Omni Spaces',
    examples: [
      { intent: 'List Spaces', gapql: 'query { browser_listSpaces { id title profileId tabCount } }', negative: false },
    ],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'browser_listTabGroups',
    shortName: 'listTabGroups',
    kind: 'QUERY',
    sideEffect: 'NONE',
    trustTier: 'T1',
    synopsis: 'List Today tab group cards',
    description: 'List Dia/Comet-style Today Tab Group Cards',
    examples: [
      { intent: 'List tab groups', gapql: 'query { browser_listTabGroups { name color collapsed tabCount tabIds } }', negative: false },
    ],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'browser_snapshotAxTree',
    shortName: 'snapshotAxTree',
    kind: 'QUERY',
    sideEffect: 'NONE',
    trustTier: 'T2',
    setsTaint: 'A',
    untrustedEnvelope: true,
    synopsis: 'Capture masked semantic AXTree snapshot',
    description: 'Capture semantic Accessibility tree snapshot (masks secrets; wrapped in <gap:untrusted>; sets taint A)',
    examples: [
      { intent: 'Snapshot active tab accessibility tree', gapql: 'query { browser_snapshotAxTree(includeDiff: false, maxNodes: 120) { tabId nodeCount wrappedContent } }', negative: false },
    ],
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string', description: 'Optional tab ID; defaults to active tab' },
        includeDiff: { type: 'boolean', default: false, description: 'Include diff against prior snapshot' },
        maxNodes: { type: 'integer', minimum: 1, maximum: 1000, default: 250, description: 'Max AX nodes returned (1..=1000)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_discoverWebMcp',
    shortName: 'discoverWebMcp',
    kind: 'QUERY',
    sideEffect: 'NONE',
    trustTier: 'T2',
    setsTaint: 'A',
    untrustedEnvelope: true,
    synopsis: 'Discover page-declared WebMCP tools',
    description: 'Discover WebMCP tools declared by the active tab page (sets taint A)',
    examples: [
      { intent: 'Discover WebMCP tools on current tab', gapql: 'query { browser_discoverWebMcp { tabId policyAllowed tools { name readOnly destructive } } }', negative: false },
    ],
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'string', description: 'Optional tab ID; defaults to active tab' } },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_groupTabs',
    shortName: 'groupTabs',
    kind: 'MUTATION',
    sideEffect: 'REVERSIBLE',
    trustTier: 'T1',
    synopsis: 'Group tabs into Today Group Card',
    description: 'Group browser tabs into a Dia/Comet-style Today Group Card',
    examples: [
      { intent: 'Group tabs into an amber Research card', gapql: 'mutation { browser_groupTabs(tabIds: ["tab-1", "tab-2"], groupName: "Research", color: "amber") { ok groupName color } }', negative: false },
      { intent: 'Do not pass unsupported color names', gapql: 'mutation { browser_groupTabs(tabIds: ["tab-1"], groupName: "Bad", color: "neon-pink") { ok } }', negative: true },
    ],
    inputSchema: {
      type: 'object',
      properties: {
        tabIds: { type: 'array', minItems: 1, items: { type: 'string' }, description: 'Non-empty list of tab IDs to group' },
        groupName: { type: 'string', minLength: 1, description: 'Group card title' },
        color: {
          type: 'string',
          enum: ['neutral', 'amber', 'rose', 'violet', 'blue', 'emerald'],
          default: 'neutral',
          description: 'Group card accent color',
        },
      },
      required: ['tabIds', 'groupName'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_compileMacro',
    shortName: 'compileMacro',
    kind: 'MUTATION',
    sideEffect: 'NONE',
    trustTier: 'T2',
    synopsis: 'Compile trace into secret-free macro',
    description: 'Distill verified browser action traces into a deterministic secret-free macro graph (CUA-012)',
    examples: [
      { intent: 'Compile a verified navigate trace', gapql: 'mutation { browser_compileMacro(name: "open_docs", traceJson: "[{\\"op\\":\\"browserNavigate\\",\\"url\\":\\"https://docs.rs\\",\\"verified\\":true}]") { ok macroId stepCount trustTier } }', negative: false },
    ],
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Macro identifier' },
        traceJson: {
          type: 'string',
          minLength: 2,
          description: 'JSON array of verified ActionTraceEntry objects (e.g. [{"op":"browserNavigate","url":"https://example.com","verified":true}])',
        },
      },
      required: ['name', 'traceJson'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_openTab',
    shortName: 'openTab',
    kind: 'MUTATION',
    sideEffect: 'REVERSIBLE',
    trustTier: 'T1',
    compensationOperation: 'browser_closeTab',
    synopsis: 'Open non-auth HTTP/HTTPS URL in tab',
    description: 'Open a new browser tab to an http/https URL',
    examples: [
      { intent: 'Open docs page in a new tab', gapql: 'mutation { browser_openTab(url: "https://docs.rs") { ok tabId url } }', negative: false },
      { intent: 'Do not open forbidden file:// or auth URLs', gapql: 'mutation { browser_openTab(url: "file:///etc/passwd") { ok } }', negative: true },
    ],
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', pattern: '^https?://', description: 'Non-auth http:// or https:// URL' },
        title: { type: 'string', description: 'Optional initial tab title' },
        spaceId: { type: 'string', description: 'Optional target Space ID' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_navigate',
    shortName: 'navigate',
    kind: 'MUTATION',
    sideEffect: 'REVERSIBLE',
    trustTier: 'T1',
    compensationOperation: 'browser_navigate',
    synopsis: 'Navigate tab to non-auth URL',
    description: 'Navigate a tab to an http/https URL',
    examples: [
      { intent: 'Navigate active tab to example.org', gapql: 'mutation { browser_navigate(url: "https://example.org") { ok tabId url } }', negative: false },
      { intent: 'Do not navigate to javascript: URIs', gapql: 'mutation { browser_navigate(url: "javascript:alert(1)") { ok } }', negative: true },
    ],
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string', description: 'Optional tab ID; defaults to active tab' },
        url: { type: 'string', pattern: '^https?://', description: 'Non-auth http:// or https:// URL' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_click',
    shortName: 'click',
    kind: 'MUTATION',
    sideEffect: 'REVERSIBLE',
    trustTier: 'T1',
    synopsis: 'Click element by CSS selector',
    description: 'Click an element matching selector in a non-auth tab',
    examples: [
      { intent: 'Click primary submit button', gapql: 'mutation { browser_click(selector: "button[type=\'submit\']") { ok message } }', negative: false },
    ],
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string', description: 'Optional tab ID; defaults to active tab' },
        selector: { type: 'string', minLength: 1, description: 'CSS selector of element to click' },
      },
      required: ['selector'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_closeTab',
    shortName: 'closeTab',
    kind: 'MUTATION',
    sideEffect: 'IRREVERSIBLE',
    trustTier: 'T1',
    synopsis: 'Close a single tab (approval required)',
    description: 'Close a browser tab (IRREVERSIBLE; requires approval)',
    examples: [
      { intent: 'Close tab-42 after approval', gapql: 'mutation { browser_closeTab(tabId: "tab-42") { ok tabId message } }', negative: false },
      { intent: 'Do not invoke without user ApprovalGate', gapql: 'mutation { browser_closeTab(tabId: "tab-42") { ok } }', negative: true },
    ],
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'string', minLength: 1, description: 'Target tab ID to close' } },
      required: ['tabId'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_fillForm',
    shortName: 'fillForm',
    kind: 'MUTATION',
    sideEffect: 'IRREVERSIBLE',
    trustTier: 'T1',
    synopsis: 'Fill non-auth form input (approval required)',
    description: 'Fill a form field in a non-auth tab (IRREVERSIBLE; requires approval)',
    examples: [
      { intent: 'Fill search box after approval', gapql: 'mutation { browser_fillForm(selector: "input[name=\'q\']", value: "GraphProtocol") { ok message } }', negative: false },
      { intent: 'Never pass passwords or secrets as literal value', gapql: 'mutation { browser_fillForm(selector: "input[type=\'password\']", value: "secret") { ok } }', negative: true },
    ],
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string', description: 'Optional tab ID; defaults to active tab' },
        selector: { type: 'string', minLength: 1, description: 'CSS selector for input/textarea' },
        value: { type: 'string', description: 'Non-secret text value to fill' },
      },
      required: ['selector', 'value'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_switchSpace',
    shortName: 'switchSpace',
    kind: 'MUTATION',
    sideEffect: 'REVERSIBLE',
    trustTier: 'T1',
    compensationOperation: 'browser_switchSpace',
    synopsis: 'Switch active Omni Space',
    description: 'Switch active Omni Space',
    examples: [
      { intent: 'Switch to work space', gapql: 'mutation { browser_switchSpace(spaceId: "space_work") { ok spaceId message } }', negative: false },
    ],
    inputSchema: {
      type: 'object',
      properties: { spaceId: { type: 'string', minLength: 1, description: 'Target Space ID from browser_listSpaces' } },
      required: ['spaceId'],
      additionalProperties: false,
    },
  },
  {
    name: 'browser_captureScreenshot',
    shortName: 'captureScreenshot',
    kind: 'QUERY',
    sideEffect: 'NONE',
    trustTier: 'T2',
    setsTaint: 'A',
    synopsis: 'Capture non-auth tab screenshot as ArtifactRef',
    description: 'Capture viewport or full-page PNG into sandboxed local storage and return a validated ArtifactRef (BLAKE3 + TTL, zero inline base64; sets taint A)',
    examples: [
      { intent: 'Capture active tab viewport as ArtifactRef', gapql: 'query { browser_captureScreenshot(fullPage: false, ttlSecs: 300) { ok tabId artifact { artifactId uri mimeType byteSize blake3Digest width height ttlSecs trustTier expiresAt } untrusted } }', negative: false },
      { intent: 'Do not return inline base64 data: URIs (MED-002)', gapql: 'query { browser_captureScreenshot(fullPage: false, ttlSecs: 0) { ok } }', negative: true },
    ],
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string', description: 'Optional tab ID; defaults to active tab' },
        fullPage: { type: 'boolean', default: false },
        ttlSecs: { type: 'integer', minimum: 10, maximum: 3600, default: 300 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_batchCloseTabs',
    shortName: 'batchCloseTabs',
    kind: 'MUTATION',
    sideEffect: 'IRREVERSIBLE',
    trustTier: 'T1',
    synopsis: 'Close multiple tabs at once (approval required)',
    description: 'Close multiple selected browser tabs at once (IRREVERSIBLE; requires approval)',
    examples: [
      { intent: 'Batch close two tabs after approval', gapql: 'mutation { browser_batchCloseTabs(tabIds: ["tab-1", "tab-2"]) { ok closedCount message } }', negative: false },
      { intent: 'Do not pass an empty tabIds list', gapql: 'mutation { browser_batchCloseTabs(tabIds: []) { ok } }', negative: true },
    ],
    inputSchema: {
      type: 'object',
      properties: {
        tabIds: { type: 'array', minItems: 1, items: { type: 'string' }, description: 'Non-empty list of tab IDs to close' },
      },
      required: ['tabIds'],
      additionalProperties: false,
    },
  },
]);

const BROWSER_OP_BY_NAME = new Map();
for (const op of BROWSER_OPERATIONS) {
  BROWSER_OP_BY_NAME.set(op.name, op);
  BROWSER_OP_BY_NAME.set(op.shortName, op);
}

const BROWSER_BRANCH_SDL = `
enum SideEffectLevel { NONE REVERSIBLE IRREVERSIBLE UNKNOWN }
enum TrustTier { T0 T1 T2 }
enum TaskState { SUBMITTED WORKING INPUT_REQUIRED AUTH_REQUIRED COMPLETED FAILED CANCELED REJECTED }
enum ResolveOutcome { CONFIDENT AMBIGUOUS ABSTAINED }
enum ApprovalDecision { APPROVE DENY }

type BrowserTab {
  id: ID!
  title: String!
  url: String!
  spaceId: String
  active: Boolean!
  isDiscarded: Boolean
}

type BrowserTabContent {
  tabId: ID!
  title: String!
  url: String!
  content: String!
  untrusted: Boolean!
}

type BrowserDomNode {
  tag: String!
  text: String!
  href: String
  id: String
  role: String
}

type BrowserDomResult {
  tabId: ID!
  selector: String!
  nodes: [BrowserDomNode!]!
  wrappedContent: String!
}

type BrowserHistoryItem {
  url: String!
  title: String!
  visitedAt: String
}

type BrowserBookmark {
  id: ID!
  title: String!
  url: String!
  spaceId: String
  kind: String!
}

type BrowserSpace {
  id: ID!
  title: String!
  profileId: String!
  activeTabId: String
  tabCount: Int!
}

type BrowserSplitState {
  active: Boolean!
  layout: String
  focusedPane: Int
  pinned: Boolean
  paneIds: [String!]!
  paneUrls: [String!]!
}

type BrowserTabGroup {
  name: String!
  color: String
  collapsed: Boolean!
  tabCount: Int!
  tabIds: [String!]!
}

type BrowserAxNode {
  nodeId: ID!
  role: String!
  name: String!
  value: String
  masked: Boolean!
  bounds: String
}

type BrowserAxSnapshot {
  tabId: ID!
  url: String!
  title: String!
  nodeCount: Int!
  nodes: [BrowserAxNode!]!
  wrappedContent: String!
  includeDiff: Boolean!
}

type BrowserWebMcpTool {
  name: String!
  description: String
  readOnly: Boolean!
  consequential: Boolean!
  destructive: Boolean!
  untrustedContent: Boolean!
}

type BrowserWebMcpResult {
  tabId: ID!
  url: String!
  policyAllowed: Boolean!
  tools: [BrowserWebMcpTool!]!
}

type BrowserMacroResult {
  ok: Boolean!
  macroId: String!
  digestBlake3: String
  stepCount: Int!
  requiresApproval: Boolean!
  trustTier: String!
  macroJson: String!
  error: String
}

type BrowserActionResult {
  ok: Boolean!
  tabId: String
  spaceId: String
  url: String
  message: String
  closedCount: Int
  groupName: String
  color: String
}

type BrowserArtifactRef {
  artifactId: ID!
  uri: String!
  mimeType: String!
  byteSize: Int!
  blake3Digest: String!
  width: Int
  height: Int
  ttlSecs: Int!
  trustTier: String!
  expiresAt: String!
}

type BrowserScreenshotResult {
  ok: Boolean!
  tabId: ID!
  url: String!
  title: String!
  fullPage: Boolean!
  artifact: BrowserArtifactRef
  untrusted: Boolean!
  error: String
}

type BrowserQuery {
  listTabs: [BrowserTab!]!
  listTabGroups: [BrowserTabGroup!]!
  getTabContent(tabId: ID): BrowserTabContent!
  queryDom(tabId: ID, selector: String!, limit: Int = 20): BrowserDomResult!
  snapshotAxTree(tabId: ID, includeDiff: Boolean = false, maxNodes: Int = 250): BrowserAxSnapshot!
  discoverWebMcp(tabId: ID): BrowserWebMcpResult!
  captureScreenshot(tabId: ID, fullPage: Boolean = false, ttlSecs: Int = 300): BrowserScreenshotResult!
  searchHistory(query: String, limit: Int = 10): [BrowserHistoryItem!]!
  listBookmarks: [BrowserBookmark!]!
  getActiveSpace: BrowserSpace
  getSplitState: BrowserSplitState!
  listSpaces: [BrowserSpace!]!
}

type BrowserMutation {
  openTab(url: String!, title: String, spaceId: String): BrowserActionResult!
  navigate(tabId: ID, url: String!): BrowserActionResult!
  click(tabId: ID, selector: String!): BrowserActionResult!
  closeTab(tabId: ID!): BrowserActionResult!
  fillForm(tabId: ID, selector: String!, value: String!): BrowserActionResult!
  switchSpace(spaceId: ID!): BrowserActionResult!
  groupTabs(tabIds: [ID!]!, groupName: String!, color: String): BrowserActionResult!
  compileMacro(name: String!, traceJson: String!): BrowserMacroResult!
  batchCloseTabs(tabIds: [ID!]!): BrowserActionResult!
}
`.trim();

// ============================================================================
// Lightweight Zero-Dependency GraphQL Parser (GAP-QL September 2025 Subset)
// ============================================================================

function tokenizeGraphql(source) {
  const tokens = [];
  const src = String(source || '');
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',') {
      i += 1;
      continue;
    }
    if (ch === '#') {
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i += 1;
      continue;
    }
    if (src.startsWith('...', i)) {
      tokens.push({ kind: 'SPREAD', value: '...' });
      i += 3;
      continue;
    }
    if ('{}():[]!@$='.includes(ch)) {
      tokens.push({ kind: ch, value: ch });
      i += 1;
      continue;
    }
    if (ch === '"') {
      if (src.startsWith('"""', i)) {
        i += 3;
        let val = '';
        while (i < src.length && !src.startsWith('"""', i)) {
          val += src[i];
          i += 1;
        }
        i += 3;
        tokens.push({ kind: 'STRING', value: val });
        continue;
      }
      i += 1;
      let val = '';
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && i + 1 < src.length) {
          const esc = src[i + 1];
          if (esc === 'n') val += '\n';
          else if (esc === 'r') val += '\r';
          else if (esc === 't') val += '\t';
          else val += esc;
          i += 2;
        } else {
          val += src[i];
          i += 1;
        }
      }
      i += 1;
      tokens.push({ kind: 'STRING', value: val });
      continue;
    }
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      let numStr = ch;
      i += 1;
      let isFloat = false;
      while (i < src.length && /[0-9.eE+-]/.test(src[i])) {
        if (src[i] === '.' || src[i] === 'e' || src[i] === 'E') isFloat = true;
        numStr += src[i];
        i += 1;
      }
      tokens.push({ kind: isFloat ? 'FLOAT' : 'INT', value: Number(numStr) });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let name = ch;
      i += 1;
      while (i < src.length && /[A-Za-z0-9_]/.test(src[i])) {
        name += src[i];
        i += 1;
      }
      tokens.push({ kind: 'NAME', value: name });
      continue;
    }
    throw new Error(`Unexpected GraphQL character '${ch}' at offset ${i}`);
  }
  return tokens;
}

function parseGraphqlDocument(source) {
  const tokens = tokenizeGraphql(source);
  let pos = 0;
  const peek = () => tokens[pos] || null;
  const next = () => tokens[pos++] || null;
  const expect = (kind) => {
    const t = next();
    if (!t || t.kind !== kind) {
      throw new Error(`Expected ${kind}, got ${t ? t.kind : 'EOF'}`);
    }
    return t;
  };

  function parseValue(vars) {
    const t = peek();
    if (!t) throw new Error('Unexpected EOF in GraphQL value');
    if (t.kind === '$') {
      next();
      const vName = expect('NAME').value;
      return { __var: vName };
    }
    if (t.kind === 'STRING' || t.kind === 'INT' || t.kind === 'FLOAT') {
      next();
      return t.value;
    }
    if (t.kind === 'NAME') {
      next();
      if (t.value === 'true') return true;
      if (t.value === 'false') return false;
      if (t.value === 'null') return null;
      return t.value; // enum literal
    }
    if (t.kind === '[') {
      next();
      const arr = [];
      while (peek() && peek().kind !== ']') {
        arr.push(parseValue(vars));
      }
      expect(']');
      return arr;
    }
    if (t.kind === '{') {
      next();
      const obj = {};
      while (peek() && peek().kind !== '}') {
        const k = expect('NAME').value;
        expect(':');
        obj[k] = parseValue(vars);
      }
      expect('}');
      return obj;
    }
    throw new Error(`Unexpected token in GraphQL value: ${t.kind}`);
  }

  function parseArguments() {
    const args = {};
    if (peek()?.kind !== '(') return args;
    next();
    while (peek() && peek().kind !== ')') {
      const argName = expect('NAME').value;
      expect(':');
      args[argName] = parseValue();
    }
    expect(')');
    return args;
  }

  function parseDirectives() {
    const dirs = [];
    while (peek()?.kind === '@') {
      next();
      const name = expect('NAME').value;
      const args = parseArguments();
      dirs.push({ name, args });
    }
    return dirs;
  }

  function parseSelectionSet() {
    expect('{');
    const fields = [];
    while (peek() && peek().kind !== '}') {
      if (peek().kind === 'SPREAD') {
        next();
        if (peek()?.kind === 'NAME' && peek().value === 'on') {
          next();
          expect('NAME');
        } else if (peek()?.kind === 'NAME') {
          const fragName = next().value;
          parseDirectives();
          fields.push({ spreadFragment: fragName });
          continue;
        }
        parseDirectives();
        const inner = parseSelectionSet();
        fields.push(...inner);
        continue;
      }
      const first = expect('NAME').value;
      let alias = null;
      let name = first;
      if (peek()?.kind === ':') {
        next();
        alias = first;
        name = expect('NAME').value;
      }
      const args = parseArguments();
      const directives = parseDirectives();
      const selections = peek()?.kind === '{' ? parseSelectionSet() : [];
      fields.push({ alias, name, args, directives, selections });
    }
    expect('}');
    return fields;
  }

  function parseTypeRef() {
    if (peek()?.kind === '[') {
      next();
      parseTypeRef();
      expect(']');
    } else {
      expect('NAME');
    }
    if (peek()?.kind === '!') next();
  }

  const operations = [];
  const fragments = new Map();

  while (peek()) {
    const t = peek();
    if (t.kind === 'NAME' && t.value === 'fragment') {
      next();
      const fragName = expect('NAME').value;
      expect('NAME'); // on
      expect('NAME'); // TypeName
      parseDirectives();
      if (fragments.size >= MAX_GRAPHQL_FRAGMENTS) {
        throw new Error('GAP_DEPTH_LIMIT: too many fragments');
      }
      fragments.set(fragName, parseSelectionSet());
      continue;
    }
    let opType = 'query';
    let opName = null;
    const varDefs = [];
    if (t.kind === 'NAME' && ['query', 'mutation', 'subscription'].includes(t.value)) {
      opType = next().value;
      if (peek()?.kind === 'NAME') {
        opName = next().value;
      }
      if (peek()?.kind === '(') {
        next();
        while (peek() && peek().kind !== ')') {
          expect('$');
          const vName = expect('NAME').value;
          expect(':');
          parseTypeRef();
          let defaultValue = undefined;
          if (peek()?.kind === '=') {
            next();
            defaultValue = parseValue();
          }
          parseDirectives();
          varDefs.push({ name: vName, defaultValue });
        }
        expect(')');
      }
    }
    const directives = parseDirectives();
    const selections = parseSelectionSet();
    operations.push({ opType, opName, varDefs, directives, selections });
  }

  return { operations, fragments };
}

function resolveAstValue(val, variables) {
  if (val && typeof val === 'object' && !Array.isArray(val) && Object.prototype.hasOwnProperty.call(val, '__var')) {
    return variables && Object.prototype.hasOwnProperty.call(variables, val.__var)
      ? variables[val.__var]
      : undefined;
  }
  if (Array.isArray(val)) return val.map((item) => resolveAstValue(item, variables));
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      const resolved = resolveAstValue(v, variables);
      if (resolved !== undefined) out[k] = resolved;
    }
    return out;
  }
  return val;
}

function formatAsColumnar(value, selectionFields = []) {
  const isWrapperHitField =
    selectionFields.length === 1 &&
    ['hits', 'nodes', 'rows'].includes(selectionFields[0]?.name) &&
    Array.isArray(selectionFields[0]?.selections) &&
    selectionFields[0].selections.length > 0;
  const effectiveSel = isWrapperHitField ? selectionFields[0].selections : selectionFields;

  const rowsArr = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && Array.isArray(value.rows)
      ? value.rows
      : value && typeof value === 'object' && Array.isArray(value.nodes)
        ? value.nodes
        : value && typeof value === 'object' && Array.isArray(value.hits)
          ? value.hits
          : value && typeof value === 'object'
            ? [value]
            : [];

  let columns = effectiveSel
    .filter((f) => f && f.name && !f.spreadFragment)
    .map((f) => f.alias || f.name);
  if (columns.length === 0 && rowsArr.length > 0 && rowsArr[0] && typeof rowsArr[0] === 'object') {
    columns = Object.keys(rowsArr[0]);
  }
  const rows = rowsArr.map((item) =>
    columns.map((col) => (item && typeof item === 'object' ? item[col] ?? null : null))
  );
  return { columns, rows };
}

// ============================================================================
// GapBrowserServer Class
// ============================================================================

class GapBrowserServer {
  constructor(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    this.hostCallbacks = opts.hostCallbacks || {};
    this.stateDir = typeof opts.stateDir === 'string' && opts.stateDir.trim()
      ? opts.stateDir.trim()
      : path.join(os.tmpdir(), 'omni-gap-artifacts');
    this.allowedOrigins = Array.isArray(opts.allowedOrigins) ? [...opts.allowedOrigins] : [];
    this.requireApprovalForReversible = opts.requireApprovalForReversible !== false;
    this.approvalTimeoutMs =
      typeof opts.approvalTimeoutMs === 'number' && opts.approvalTimeoutMs > 0
        ? opts.approvalTimeoutMs
        : DEFAULT_APPROVAL_TIMEOUT_MS;
    this.onApprovalRequired = typeof opts.onApprovalRequired === 'function' ? opts.onApprovalRequired : null;
    this.onApprovalResolved = typeof opts.onApprovalResolved === 'function' ? opts.onApprovalResolved : null;
    this.onReceiptRecorded = typeof opts.onReceiptRecorded === 'function' ? opts.onReceiptRecorded : null;
    this.onStatusChanged = typeof opts.onStatusChanged === 'function' ? opts.onStatusChanged : null;

    this._token = typeof opts.token === 'string' && opts.token.trim() ? opts.token.trim() : '';
    if (!this._token) {
      this._token = crypto.randomBytes(32).toString('base64url');
    }

    if (opts.privateKey && opts.publicKeyBase64) {
      this._privateKey = opts.privateKey;
      this._publicKeyBase64 = opts.publicKeyBase64;
    } else {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
      this._privateKey = privateKey;
      this._publicKeyBase64 = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
    }

    this._server = null;
    this._localIpcServer = null;
    this._localIpcSocketPath = '';
    this._running = false;
    this._draining = false;
    this._port = 0;
    this._generation = 1;
    this._auditSeq = 0;
    this._auditPrevHash = '0'.repeat(64);
    this._taintState = { A: false, B: false, C: false };
    this._recentReceipts = [];
    this._tasks = new Map();
    this._pendingApprovals = new Map();
    this._persistedQueries = new Map();
    this._mcpLegacySessions = new Set();
    this._responseCacheEnabled = Boolean(opts.responseCacheEnabled);
    this._responseCacheTtlMs = Number(opts.responseCacheTtlMs) > 0 ? Number(opts.responseCacheTtlMs) : 30000;
    this._responseCache = new Map();
    this._responseCacheStats = { hits: 0, misses: 0, inserts: 0, invalidations: 0 };
  }

  setResponseCacheConfig(enabled, ttlMs = 30000) {
    this._responseCacheEnabled = Boolean(enabled);
    if (Number(ttlMs) > 0) this._responseCacheTtlMs = Number(ttlMs);
    if (!this._responseCacheEnabled) this.invalidateResponseCache();
    this._emitStatusChanged();
  }

  invalidateResponseCache() {
    const count = this._responseCache.size;
    this._responseCache.clear();
    if (count > 0) this._responseCacheStats.invalidations += count;
    return count;
  }

  getResponseCacheStats() {
    return {
      enabled: this._responseCacheEnabled,
      ttlMs: this._responseCacheTtlMs,
      entryCount: this._responseCache.size,
      ...this._responseCacheStats,
    };
  }

  async executeOperation(opName, args = {}, opts = {}) {
    const { result } = await this._invokeHostOperation(opName, args, opts);
    return result;
  }

  async startLocalIpc(socketPath) {
    await this.stopLocalIpc();
    if (process.platform === 'win32') {
      throw new Error('localIpc unix:// socket listener is POSIX-only');
    }
    const raw = String(socketPath || '').replace(/^unix:\/\//, '').trim();
    if (!raw || raw.includes('..') || !raw.startsWith('/')) {
      throw new Error('Invalid localIpc Unix domain socket path');
    }
    fs.mkdirSync(path.dirname(raw), { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(path.dirname(raw), 0o700);
    } catch (_err) {}
    try {
      const st = fs.lstatSync(raw);
      if (st.isSymbolicLink()) throw new Error('Symlink rejected at Unix socket path');
      fs.unlinkSync(raw);
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err;
    }

    const srv = net.createServer((sock) => {
      let buf = '';
      sock.setEncoding('utf8');
      sock.on('data', (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          let parsed;
          try {
            parsed = JSON.parse(line);
          } catch (_err) {
            sock.write(`${JSON.stringify({ errors: [{ message: 'Malformed JSON' }] })}\n`);
            continue;
          }
          stripSpoofedTransportHeaders({}, parsed);
          this.executeGraphql({
            ...parsed,
            transportOrigin: 'local_unix_socket',
          })
            .then((out) => sock.write(`${JSON.stringify(out)}\n`))
            .catch((e) => sock.write(`${JSON.stringify({ errors: [{ message: e.message }] })}\n`));
        }
      });
    });

    await new Promise((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(raw, () => {
        try {
          fs.chmodSync(raw, 0o600);
        } catch (_err) {}
        resolve();
      });
    });
    this._localIpcServer = srv;
    this._localIpcSocketPath = raw;
    this._emitStatusChanged();
    return { ok: true, boundEndpoint: `unix://${raw}` };
  }

  async stopLocalIpc() {
    if (this._localIpcServer) {
      const srv = this._localIpcServer;
      this._localIpcServer = null;
      await new Promise((resolve) => {
        try {
          srv.close(() => resolve());
        } catch (_err) {
          resolve();
        }
      });
    }
    if (this._localIpcSocketPath) {
      try {
        fs.unlinkSync(this._localIpcSocketPath);
      } catch (_err) {}
      this._localIpcSocketPath = '';
    }
  }

  getToken() {
    return this._token;
  }

  rotateToken() {
    this._token = crypto.randomBytes(32).toString('base64url');
    this._emitStatusChanged();
    return this._token;
  }

  getPublicKeyBase64() {
    return this._publicKeyBase64;
  }

  getTaintState() {
    return { ...this._taintState };
  }

  resetTaintState() {
    this._taintState = { A: false, B: false, C: false };
    this._emitStatusChanged();
  }

  getStatus() {
    const port = this._port || 0;
    const baseUrl = this._running && port > 0 ? `http://127.0.0.1:${port}` : '';
    const pendingApprovals = Array.from(this._pendingApprovals.values()).map((rec) => ({
      approvalId: rec.approvalId,
      taskId: rec.taskId,
      action: rec.action,
      summary: rec.summary,
      sideEffect: rec.sideEffect,
      taintState: { ...rec.taintState },
      expiresAt: rec.expiresAt,
    }));
    return {
      gapVersion: GAP_PROTOCOL_VERSION,
      running: this._running,
      host: '127.0.0.1',
      port,
      baseUrl,
      graphqlUrl: baseUrl ? `${baseUrl}/graphql` : '',
      graphqlStreamUrl: baseUrl ? `${baseUrl}/graphql/stream` : '',
      mcpUrl: baseUrl ? `${baseUrl}/mcp` : '',
      aguiUrl: baseUrl ? `${baseUrl}/ag-ui` : '',
      agentCardUrl: baseUrl ? `${baseUrl}/.well-known/agent-card.json` : '',
      ngcUrl: baseUrl ? `${baseUrl}/gap/ngc/v1` : '',
      localIpcEndpoint: this._localIpcSocketPath ? `unix://${this._localIpcSocketPath}` : '',
      responseCache: this.getResponseCacheStats(),
      wireFraming: {
        gapbMagic: 'GAPB',
        gapbVersion: 1,
        autoNegotiatedDualFraming: false,
        supportedModes: ['ndjson'],
        pipelinedBatch: false,
      },
      system1Capabilities: {
        protocolRevision: 'm18-s1-decision-v2',
        noulCriteriaExactTrueFalse: true,
        vegaMaxLen: 73728,
        pqcTlsModes: ['hybrid_preferred', 'hybrid_strict', 'classical_only'],
        providers: [
          {
            id: 'auto',
            endpointPath: '/v1/systemone',
            defaultEndpoint: 'http://127.0.0.1:11434',
            defaultModel: 'laya:322m-multilingual-bf16',
          },
          {
            id: 'ollama',
            endpointPath: '/v1/systemone',
            defaultEndpoint: 'http://127.0.0.1:11434',
            defaultModel: 'laya:322m-multilingual-bf16',
          },
          { id: 'laya_serve', endpointPath: '/v1/systemone', defaultModel: 'convaiinnovations/laya' },
          { id: 'receptron_laya', endpointPath: '/systemOne', defaultModel: 'convaiinnovations/laya' },
          { id: 'jev_lts', endpointPath: '/v1/systemone', defaultModel: 'jev-1.16.0' },
          { id: 'jev', endpointPath: '/v1/systemone', defaultModel: 'jev-latest' },
          { id: 'gemini_decisions', endpointPath: '/v1beta/decisions', defaultModel: 'gemini-decision-2' },
          { id: 'gemini_decision_1', endpointPath: '/v1beta/decisions', defaultModel: 'gemini-decision-1' },
        ],
      },
      cuaCapabilities: {
        specVersion: 'CUA-001..CUA-016',
        milestone: 'M19',
        executionTierOrder: [
          'structured_api',
          'webmcp',
          'browser_ax',
          'computer_ax',
          'screenshot_fallback',
        ],
        forbiddenSchemes: ['file:', 'javascript:', 'data:', 'chrome:', 'about:'],
        browserBranchEnabled: true,
        computerBranchEnabled: false,
      },
      securityHardening: {
        milestone: 'M20',
        revision: 'M20-r7..r12',
        version: GAP_PROTOCOL_VERSION,
        zeroUnsafeProduction: true,
        approvalProofDomain: 'gap-approval-v2',
        permissionsPolicyWebMcp: true,
        fragmentBombGuard: true,
        skipIncludeAuthzGuard: true,
        submitTaskBounded: true,
        facadeLimitsPropagated: true,
        foreachPersistedLimits: true,
        m22A2aLiteProfile: true,
        m22ArtifactRefEnabled: true,
        maxResponseBytes: MAX_RESPONSE_BYTES,
      },
      a2a: {
        runtimeProfile: 'lite',
        fleetIntrospectionEnabled: false,
        specVersion: 'PROF-001..PROF-008',
        milestone: 'M22',
      },
      artifactPolicy: {
        specVersion: 'MED-001..MED-003',
        allowedSchemes: ['file:///', 'artifact://', 'https://'],
        forbiddenSchemes: [...FORBIDDEN_ARTIFACT_SCHEMES],
        ...ARTIFACT_LIMITS,
        digestAlgorithm: 'blake3',
        trustTier: 'T2',
      },
      hardwareProfile: {
        simdTier: 'scalar',
        logicalCores: Math.max(1, Number(os.cpus()?.length) || 1),
        cacheLineBytes: process.arch === 'arm64' && process.platform === 'darwin' ? 128 : 64,
        recommendedHotShards: 1,
        recommendedBgThreads: 1,
        isAarch64Macos: process.arch === 'arm64' && process.platform === 'darwin',
        unsafePolicy: 'forbid',
      },
      adaptiveEngine: { ...ADAPTIVE_ENGINE_DEFAULTS },
      publicKeyBase64: this._publicKeyBase64,
      taintState: { ...this._taintState },
      recentReceipts: [...this._recentReceipts],
      pendingApprovals,
    };
  }

  _emitStatusChanged() {
    if (this.onStatusChanged) {
      try {
        this.onStatusChanged(this.getStatus());
      } catch (_err) {}
    }
  }

  async start(opts = {}) {
    if (opts.allowedOrigins !== undefined && Array.isArray(opts.allowedOrigins)) {
      this.allowedOrigins = [...opts.allowedOrigins];
    }
    if (opts.requireApprovalForReversible !== undefined) {
      this.requireApprovalForReversible = Boolean(opts.requireApprovalForReversible);
    }
    if (typeof opts.token === 'string' && opts.token.trim()) {
      this._token = opts.token.trim();
    }

    const requestedPort =
      opts.port !== undefined && opts.port !== null && Number.isFinite(Number(opts.port))
        ? Math.max(0, Math.min(65535, Math.trunc(Number(opts.port))))
        : 0;

    if (this._running) {
      if (opts.port === undefined || requestedPort === this._port) {
        return this.getStatus();
      }
      await this.stop();
    }

    this._draining = false;
    this._server = http.createServer((req, res) => {
      this._handleHttpRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          this._sendJson(res, 500, {
            errors: [{ message: String(err?.message || 'Internal error').slice(0, 300) }],
          });
        } else {
          try {
            res.end();
          } catch (_e) {}
        }
      });
    });

    await new Promise((resolve, reject) => {
      const onError = (err) => {
        this._server?.removeListener('listening', onListen);
        reject(err);
      };
      const onListen = () => {
        this._server?.removeListener('error', onError);
        resolve();
      };
      this._server.once('error', onError);
      this._server.once('listening', onListen);
      this._server.listen(requestedPort, '127.0.0.1');
    });

    const addr = this._server.address();
    this._port = typeof addr === 'object' && addr ? addr.port : requestedPort;
    this._running = true;
    this._emitStatusChanged();
    return this.getStatus();
  }

  async stop() {
    this._draining = true;
    // Fail-closed: cancel any open approval gates
    for (const [approvalId, rec] of this._pendingApprovals.entries()) {
      clearTimeout(rec.timer);
      this._pendingApprovals.delete(approvalId);
      const task = this._tasks.get(rec.taskId);
      if (task) {
        task.state = 'CANCELED';
        task.updatedAt = new Date().toISOString();
      }
    }
    await this.stopLocalIpc();
    if (!this._server) {
      this._running = false;
      this._port = 0;
      this._emitStatusChanged();
      return this.getStatus();
    }
    const srv = this._server;
    this._server = null;
    await new Promise((resolve) => {
      try {
        srv.close(() => resolve());
        if (typeof srv.closeAllConnections === 'function') {
          srv.closeAllConnections();
        }
      } catch (_err) {
        resolve();
      }
    });
    this._running = false;
    this._port = 0;
    this._draining = false;
    this._emitStatusChanged();
    return this.getStatus();
  }

  async restart(opts = {}) {
    await this.stop();
    return this.start(opts);
  }

  // ---- HTTP Framing & Auth Perimeter ----

  _sendJson(res, status, obj, extraHeaders = {}) {
    let body = Buffer.from(JSON.stringify(obj), 'utf8');
    let outStatus = status;
    if (body.length > MAX_RESPONSE_BYTES) {
      outStatus = 413;
      body = Buffer.from(
        JSON.stringify({
          error: 'GAP_RESPONSE_TOO_LARGE',
          message: `Response payload exceeds ${MAX_RESPONSE_BYTES} byte cap (RUN-060)`,
        }),
        'utf8'
      );
    }
    res.writeHead(outStatus, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'GAP-Protocol-Version': GAP_PROTOCOL_VERSION,
      ...extraHeaders,
    });
    res.end(body);
  }

  async _readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX_REQUEST_BYTES) {
          reject(Object.assign(new Error('Request payload exceeds maximum size'), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  _checkHostAndOrigin(req) {
    if (!isValidLoopbackHostHeader(req.headers.host, this._port)) {
      return { ok: false, status: 403, error: 'Forbidden Host header' };
    }
    const originHeader = req.headers.origin;
    if (originHeader !== undefined) {
      const origins = Array.isArray(originHeader) ? originHeader : [originHeader];
      if (origins.length > 1) {
        return { ok: false, status: 403, error: 'Duplicate Origin header' };
      }
      const origin = String(origins[0] || '').trim();
      if (origin) {
        const explicitAllowed = this.allowedOrigins.includes(origin);
        if (!explicitAllowed && !isLoopbackOrigin(origin)) {
          return { ok: false, status: 403, error: 'Origin is not allowed' };
        }
      }
    }
    return { ok: true };
  }

  _checkBearerAuth(req) {
    const authHdr = req.headers.authorization;
    const apiKeyHdr = req.headers['x-api-key'];
    if (authHdr && apiKeyHdr) {
      return {
        ok: false,
        status: 400,
        code: 'GAP_BAD_REQUEST',
        reason: 'Authorization and X-API-Key are mutually exclusive',
      };
    }
    let token = '';
    if (typeof authHdr === 'string' && /^Bearer\s+/i.test(authHdr)) {
      token = authHdr.replace(/^Bearer\s+/i, '').trim();
    } else if (typeof apiKeyHdr === 'string') {
      token = apiKeyHdr.trim();
    }
    if (!token || !timingSafeCompareToken(token, this._token)) {
      return { ok: false, reason: 'authentication required' };
    }
    return { ok: true };
  }

  async _handleHttpRequest(req, res) {
    const guard = this._checkHostAndOrigin(req);
    if (!guard.ok) {
      return this._sendJson(res, guard.status, {
        errors: [{ message: guard.error, extensions: { code: 'GAP_FORBIDDEN' } }],
      });
    }

    const baseUrl = `http://127.0.0.1:${this._port}`;
    const parsedUrl = new URL(req.url || '/', baseUrl);
    const pathname = parsedUrl.pathname;
    const method = String(req.method || 'GET').toUpperCase();

    // Public liveness / discovery routes
    if (pathname === '/healthz') {
      if (method !== 'GET') return this._sendJson(res, 405, { error: 'Method Not Allowed' }, { Allow: 'GET' });
      return this._sendJson(res, 200, {
        status: 'ok',
        service: 'omni-browser-gap',
        version: GAP_PROTOCOL_VERSION,
        wireVersion: GAP_WIRE_VERSION,
      });
    }
    if (pathname === '/readyz') {
      if (method !== 'GET') return this._sendJson(res, 405, { error: 'Method Not Allowed' }, { Allow: 'GET' });
      if (this._draining) {
        return this._sendJson(res, 503, { status: 'draining', generation: this._generation });
      }
      return this._sendJson(res, 200, { status: 'ready', generation: this._generation });
    }
    if (
      pathname === '/.well-known/oauth-protected-resource' ||
      pathname === '/.well-known/oauth-protected-resource/mcp'
    ) {
      if (method !== 'GET') return this._sendJson(res, 405, { error: 'Method Not Allowed' }, { Allow: 'GET' });
      return this._sendJson(res, 200, {
        resource: pathname.endsWith('/mcp') ? `${baseUrl}/mcp` : baseUrl,
        authorization_servers: [],
        bearer_methods_supported: ['header'],
        scopes_supported: ['gap:read', 'gap:mutate', 'browser:read', 'browser:control'],
      });
    }
    if (pathname === '/.well-known/agent-card.json') {
      if (method !== 'GET') return this._sendJson(res, 405, { error: 'Method Not Allowed' }, { Allow: 'GET' });
      return this._sendJson(res, 200, this._buildAgentCard(baseUrl), {
        'A2A-Version': A2A_PROTOCOL_VERSION,
      });
    }
    if (pathname === '/ag-ui/capabilities') {
      if (method !== 'GET') return this._sendJson(res, 405, { error: 'Method Not Allowed' }, { Allow: 'GET' });
      return this._sendJson(res, 200, {
        protocol: 'ag-ui',
        version: '1.0',
        mountPath: '/ag-ui',
        transport: 'sse',
        interrupts: true,
        streamCompaction: true,
        spotlighting: true,
        supportedEvents: [
          'RUN_STARTED',
          'STEP_STARTED',
          'TOOL_CALL_START',
          'TOOL_CALL_ARGS',
          'TOOL_CALL_END',
          'TOOL_CALL_RESULT',
          'STATE_SNAPSHOT',
          'STATE_DELTA',
          'TEXT_MESSAGE_START',
          'TEXT_MESSAGE_CONTENT',
          'TEXT_MESSAGE_END',
          'STEP_FINISHED',
          'RUN_FINISHED',
          'RUN_ERROR',
        ],
        protocolAxes: ['MCP 2026-07-28', 'A2A 1.0', 'AG-UI 1.0'],
      });
    }

    // All execution endpoints require 256-bit Bearer token
    const auth = this._checkBearerAuth(req);
    if (!auth.ok) {
      const authStatus = auth.status || 401;
      return this._sendJson(
        res,
        authStatus,
        { error: auth.reason || 'authentication required', code: auth.code || 'GAP_UNAUTHENTICATED' },
        authStatus === 401
          ? { 'WWW-Authenticate': `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"` }
          : {}
      );
    }

    if (pathname === '/graphql' || pathname === '/graphql/stream') {
      return this._handleGraphqlHttp(req, res, pathname === '/graphql/stream', parsedUrl);
    }
    if (pathname === '/mcp') {
      return this._handleMcpHttp(req, res);
    }
    if (pathname === '/ag-ui') {
      return this._handleAgUiHttp(req, res);
    }
    if (pathname.startsWith('/gap/ngc/v1/')) {
      return this._handleNgcHttp(req, res, pathname.slice('/gap/ngc/v1/'.length));
    }

    return this._sendJson(res, 404, { error: `Unknown GAP endpoint: ${pathname}` });
  }

  _buildAgentCard(baseUrl) {
    // CMP-020: NEVER advertise T2 operations in AgentCard.skills[]
    const skills = BROWSER_OPERATIONS.filter((op) => op.trustTier !== 'T2').map((op) => ({
      id: op.name,
      name: op.name,
      description: op.description,
      tags: ['browser', op.kind.toLowerCase(), op.sideEffect.toLowerCase()],
    }));
    const unsigned = {
      name: 'omni-browser-gap',
      description: 'Omni Browser local typed GraphProtocol gateway',
      version: GAP_PROTOCOL_VERSION,
      runtimeProfile: 'lite',
      fleetIntrospection: false,
      defaultInputModes: ['application/json', 'text/plain'],
      defaultOutputModes: ['application/json', 'text/event-stream'],
      supportedInterfaces: [
        { url: baseUrl, protocolBinding: 'HTTP+JSON', protocolVersion: A2A_PROTOCOL_VERSION },
        { url: `${baseUrl}/graphql`, protocolBinding: 'GAP-QL', protocolVersion: GAP_WIRE_VERSION },
        { url: `${baseUrl}/mcp`, protocolBinding: 'MCP', protocolVersion: GAP_MCP_PROTOCOL_VERSION },
        { url: `${baseUrl}/ag-ui`, protocolBinding: 'AG-UI', protocolVersion: '1.0' },
      ],
      capabilities: {
        streaming: true,
        pushNotifications: false,
        stateTransitionHistory: true,
        extendedAgentCard: false,
        extensions: [
          { uri: 'https://gap-protocol.org/ext/trace/v1', required: false },
          { uri: 'https://gap-protocol.org/ext/ag-ui/v1', required: false },
        ],
      },
      skills,
      provider: {
        organization: 'Omni Browser',
        url: baseUrl,
      },
    };
    return signAgentCard(unsigned, { privateKey: this._privateKey, kid: 'omni-browser-ed25519' });
  }

  // ---- MetaGraph, Search & Schema Introspection ----

  _describeOperationForScope(op) {
    const requiresApproval = this._doesOperationRequireApproval(op);
    const approvalGate =
      op.kind !== 'MUTATION'
        ? 'NONE'
        : op.sideEffect === 'IRREVERSIBLE'
          ? 'ALWAYS'
          : op.sideEffect === 'REVERSIBLE'
            ? requiresApproval
              ? 'ALWAYS'
              : 'CONDITIONAL'
            : 'NONE';
    const lanPeerAllowed = op.kind === 'QUERY' && op.sideEffect === 'NONE';
    const setsTaint = op.setsTaint || (op.kind === 'MUTATION' ? 'C' : 'NONE');
    return {
      name: op.name,
      kind: op.kind,
      synopsis: op.synopsis || op.description,
      description: op.description,
      inputSchema: op.inputSchema,
      examples: Array.isArray(op.examples) ? op.examples : [],
      sideEffect: op.sideEffect,
      sideEffectLevel: op.sideEffect,
      sideEffectHint: `SE_${op.sideEffect}`,
      idempotentHint: op.kind === 'QUERY',
      supportsDryRun: true,
      requiresApproval,
      approvalGate,
      approvalProofDomain: 'gap-approval-v2',
      setsTaint,
      trustTier: op.trustTier,
      compensationOperation: op.compensationOperation || '',
      policy: {
        localAllowed: true,
        lanPeerAllowed,
        desktopHostRestricted: false,
      },
      annotations: {
        synopsis: op.synopsis || op.description,
        side_effect_level: op.sideEffect,
        requires_approval: requiresApproval ? 'true' : approvalGate === 'CONDITIONAL' ? 'conditional' : 'false',
        approval_gate: approvalGate,
        approval_proof_domain: 'gap-approval-v2',
        trust_tier: op.trustTier,
        sets_taint: setsTaint,
        lan_peer_allowed: lanPeerAllowed ? 'true' : 'false',
      },
    };
  }

  _buildMetaGraph() {
    const readOnlyCount = BROWSER_OPERATIONS.filter((o) => o.kind === 'QUERY').length;
    const mutatingCount = BROWSER_OPERATIONS.filter((o) => o.kind === 'MUTATION').length;
    const capabilities = BROWSER_OPERATIONS.map((op) => this._describeOperationForScope(op));
    return {
      generation: this._generation,
      groupCount: 2,
      tokensEstimate: 420,
      branches: [
        {
          id: 'browser',
          name: 'Omni Local Browser GAP',
          protocol: 'CUSTOM',
          trust: 'T1',
          trustTier: 'T1',
          status: 'ACTIVE',
          synopsis: 'Omni Browser tabs, isolated DOM queries, bookmarks, history, and consent-gated page actions',
          nodeCategories: ['Tab', 'TabGroup', 'Space', 'SplitView', 'Bookmark', 'HistoryEntry', 'DomNode', 'AxNode', 'WebMcpTool', 'ArtifactRef'],
          edgePredicates: ['IN_SPACE', 'IN_GROUP', 'CONTAINS_NODE', 'SPLIT_WITH', 'EXPOSES_TOOL', 'PRODUCED_ARTIFACT'],
          operationCount: BROWSER_OPERATIONS.length,
          readOnlyCount,
          mutatingCount,
          capabilities,
        },
      ],
      joins: [],
    };
  }

  _searchSchema({ query = '', kinds = null, limit = 5 } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const kindSet = Array.isArray(kinds) && kinds.length > 0 ? new Set(kinds.map((k) => String(k).toLowerCase())) : null;
    const items = [];
    for (const op of BROWSER_OPERATIONS) {
      items.push({
        kind: 'operation',
        id: op.name,
        name: op.name,
        branch: 'browser',
        typeName: op.kind === 'QUERY' ? 'BrowserQuery' : 'BrowserMutation',
        sideEffect: op.sideEffect,
        trust: op.trustTier,
        description: op.description,
      });
    }
    const types = [
      { id: 'BrowserTab', name: 'BrowserTab', description: 'Open browser tab record' },
      { id: 'BrowserTabContent', name: 'BrowserTabContent', description: 'Spotlit tab content (T2)' },
      { id: 'BrowserDomResult', name: 'BrowserDomResult', description: 'Spotlit DOM query result (T2)' },
      { id: 'BrowserBookmark', name: 'BrowserBookmark', description: 'Saved bookmark or pinned tab' },
      { id: 'BrowserHistoryItem', name: 'BrowserHistoryItem', description: 'History entry' },
      { id: 'BrowserSpace', name: 'BrowserSpace', description: 'Active Omni Space summary' },
    ];
    for (const t of types) {
      items.push({
        kind: 'type',
        id: t.id,
        name: t.name,
        branch: 'browser',
        typeName: t.name,
        description: t.description,
      });
    }

    const filtered = items.filter((it) => !kindSet || kindSet.has(it.kind));
    const scored = filtered
      .map((it) => {
        if (!q) return { score: 1, item: it };
        const hay = `${it.name} ${it.description} ${it.branch}`.toLowerCase();
        const toks = q.split(/\s+/).filter(Boolean);
        let s = hay.includes(q) ? 10 : 0;
        for (const tok of toks) {
          if (hay.includes(tok)) s += 3;
        }
        return { score: s, item: it };
      })
      .filter((x) => !q || x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(1, Math.min(20, Number(limit) || 5)));

    return {
      hits: scored.map((s) => ({ ...s.item, score: s.score })),
      totalCount: scored.length,
      tokensEstimate: scored.length * 42,
    };
  }

  _describeSchema({ overview = false, types = null, operations = false } = {}) {
    if (overview) {
      return {
        metaGraph: this._buildMetaGraph(),
        protocol: GAP_WIRE_VERSION,
        taintState: { ...this._taintState },
      };
    }
    if (operations) {
      return {
        operations: BROWSER_OPERATIONS.map((op) => ({
          id: op.name,
          branch: 'browser',
          kind: op.kind,
          sideEffect: op.sideEffect,
          trust: op.trustTier,
          description: op.description,
          inputSchema: op.inputSchema,
        })),
      };
    }
    if (Array.isArray(types) && types.length > 0) {
      return {
        sdl: BROWSER_BRANCH_SDL,
        requestedTypes: types,
      };
    }
    return {
      metaGraph: this._buildMetaGraph(),
      sdl: BROWSER_BRANCH_SDL,
    };
  }

  // ---- Browser Branch Execution, Rule-of-Two & Approval Gate ----

  async _invokeHostOperation(opName, args = {}, { approvedBypass = false } = {}) {
    const op = BROWSER_OP_BY_NAME.get(opName);
    if (!op) {
      throw Object.assign(new Error(`Unknown browser operation: ${opName}`), {
        code: 'GAP_NOT_FOUND',
      });
    }

    const needsApproval = this._doesOperationRequireApproval(op);
    if (needsApproval && !approvedBypass) {
      const approval = this._createPendingApproval(op, args);
      const err = new Error(
        `Approval required (${approval.sideEffect}) before executing ${op.name}: ${approval.summary}`
      );
      err.code = 'GAP_APPROVAL_REQUIRED';
      err.approval = approval;
      throw err;
    }

    const result = await this._runOperationRaw(op, args);
    if (op.kind === 'MUTATION') {
      this._taintState.C = true;
      this._emitStatusChanged();
    }
    return { op, result };
  }

  _doesOperationRequireApproval(op) {
    if (op.kind !== 'MUTATION') return false;
    if (op.sideEffect === 'IRREVERSIBLE') return true;
    if (this._taintState.A || this._taintState.B) return true; // Rule-of-Two (SEC-084)
    if (op.sideEffect === 'REVERSIBLE' && this.requireApprovalForReversible) return true;
    return false;
  }

  _buildApprovalSummary(op, args = {}) {
    const argPreview = Object.entries(args || {})
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}=${String(v).slice(0, 60)}`)
      .join(', ');
    return argPreview ? `${op.name}(${argPreview})` : op.name;
  }

  _createPendingApproval(op, args = {}, existingTaskId = '') {
    const approvalId = `apr_${crypto.randomUUID()}`;
    const taskId = existingTaskId || `task_${crypto.randomUUID()}`;
    const nowMs = Date.now();
    const expiresAt = new Date(nowMs + this.approvalTimeoutMs).toISOString();
    const summary = this._buildApprovalSummary(op, args);
    const argsSummary = Object.entries(args || {})
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}=${String(v).slice(0, 60)}`)
      .join(', ');
    let origin = '127.0.0.1';
    if (args?.url) {
      try {
        origin = new URL(String(args.url)).origin;
      } catch (_e) {}
    }
    const taintSnapshot = { ...this._taintState };

    const pendingApproval = {
      id: approvalId,
      approvalId,
      taskId,
      action: op.name,
      operation: op.name,
      summary,
      argsSummary,
      origin,
      sideEffect: op.sideEffect,
      sideEffectLevel: op.sideEffect,
      taintState: taintSnapshot,
      approvalProofDomain: 'gap-approval-v2',
      branch: 'browser',
      expiresAt,
    };

    const task = {
      id: taskId,
      operation: op.name,
      sideEffectLevel: op.sideEffect,
      state: 'INPUT_REQUIRED',
      strategy: 'SINGLE',
      steps: [{ id: 'step_1', state: 'INPUT_REQUIRED', result: null, error: null }],
      artifacts: [],
      pendingApproval,
      createdAt: new Date(nowMs).toISOString(),
      updatedAt: new Date(nowMs).toISOString(),
      deadlineAt: expiresAt,
      lastSeq: 1,
      error: null,
    };
    this._tasks.set(taskId, task);

    const timer = setTimeout(() => {
      if (!this._pendingApprovals.has(approvalId)) return;
      this._pendingApprovals.delete(approvalId);
      const t = this._tasks.get(taskId);
      if (t) {
        t.state = 'REJECTED';
        t.updatedAt = new Date().toISOString();
        t.pendingApproval = null;
        t.error = { code: 'GAP_APPROVAL_TIMEOUT', message: 'Approval timed out after 25s (fail-closed)' };
        t.steps[0].state = 'REJECTED';
        t.steps[0].error = t.error;
      }
      if (this.onApprovalResolved) {
        try {
          this.onApprovalResolved({
            approvalId,
            taskId,
            status: 'REJECTED',
            decision: 'timeout',
          });
        } catch (_err) {}
      }
      this._emitStatusChanged();
    }, this.approvalTimeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    this._pendingApprovals.set(approvalId, {
      ...pendingApproval,
      op,
      args,
      timer,
    });

    if (this.onApprovalRequired) {
      try {
        this.onApprovalRequired(pendingApproval);
      } catch (_err) {}
    }
    this._emitStatusChanged();
    return pendingApproval;
  }

  async decideApproval({ approvalId, taskId, decision, note = '' } = {}) {
    let rec = approvalId ? this._pendingApprovals.get(approvalId) : null;
    if (!rec && taskId) {
      for (const candidate of this._pendingApprovals.values()) {
        if (candidate.taskId === taskId) {
          rec = candidate;
          break;
        }
      }
    }
    if (!rec) {
      return {
        ok: false,
        approvalId: approvalId || '',
        taskId: taskId || '',
        status: 'EXPIRED_OR_NOT_FOUND',
        error: 'Approval request not found or already expired/resolved',
      };
    }

    clearTimeout(rec.timer);
    this._pendingApprovals.delete(rec.approvalId);
    const task = this._tasks.get(rec.taskId);
    const normalizedDecision = String(decision || 'deny').trim().toLowerCase();

    if (normalizedDecision !== 'approve' && normalizedDecision !== 'approved') {
      if (task) {
        task.state = 'REJECTED';
        task.updatedAt = new Date().toISOString();
        task.pendingApproval = null;
        task.error = { code: 'GAP_APPROVAL_DENIED', message: note || 'Denied by user' };
        task.steps[0].state = 'REJECTED';
        task.steps[0].error = task.error;
        task.lastSeq += 1;
      }
      const out = {
        ok: true,
        taskId: rec.taskId,
        approvalId: rec.approvalId,
        status: 'REJECTED',
      };
      if (this.onApprovalResolved) {
        try {
          this.onApprovalResolved({ ...out, decision: 'deny' });
        } catch (_err) {}
      }
      this._emitStatusChanged();
      return out;
    }

    try {
      const { result } = await this._invokeHostOperation(rec.op.name, rec.args, {
        approvedBypass: true,
      });
      const receipt = this._recordReceipt({
        operationId: `browser.${rec.op.name}`,
        trustTier: rec.op.trustTier,
        args: rec.args,
        response: { data: result, errors: null },
        approvalProofRef: {
          approvalId: rec.approvalId,
          decidedBy: 'human:omni-shell-user',
          decidedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
          approvalSignatureHash: blake3Hex(
            canonicalizeJcs({
              approvalId: rec.approvalId,
              action: rec.op.name,
              argsHash: blake3Hex(canonicalizeJcs(rec.args || {})),
            })
          ),
        },
      });
      if (task) {
        task.state = 'COMPLETED';
        task.updatedAt = new Date().toISOString();
        task.pendingApproval = null;
        task.steps[0].state = 'COMPLETED';
        task.steps[0].result = result;
        task.artifacts = [
          {
            id: `art_${crypto.randomUUID()}`,
            name: 'execution-receipt.vc.json',
            mediaType: 'application/vc+ld+json',
            data: receipt,
            sha256: crypto.createHash('sha256').update(JSON.stringify(receipt)).digest('hex'),
          },
        ];
        task.lastSeq += 1;
      }
      const out = {
        ok: true,
        taskId: rec.taskId,
        approvalId: rec.approvalId,
        status: 'COMPLETED',
        result,
        receipt,
      };
      if (this.onApprovalResolved) {
        try {
          this.onApprovalResolved({ ...out, decision: 'approve' });
        } catch (_err) {}
      }
      this._emitStatusChanged();
      return out;
    } catch (err) {
      if (task) {
        task.state = 'FAILED';
        task.updatedAt = new Date().toISOString();
        task.pendingApproval = null;
        task.error = { code: err.code || 'GAP_EXEC_ERROR', message: err.message };
        task.steps[0].state = 'FAILED';
        task.steps[0].error = task.error;
        task.lastSeq += 1;
      }
      const out = {
        ok: false,
        taskId: rec.taskId,
        approvalId: rec.approvalId,
        status: 'FAILED',
        error: err.message,
      };
      if (this.onApprovalResolved) {
        try {
          this.onApprovalResolved({ ...out, decision: 'approve' });
        } catch (_err) {}
      }
      this._emitStatusChanged();
      return out;
    }
  }

  async _runOperationRaw(op, args = {}) {
    const cb = this.hostCallbacks || {};
    switch (op.name) {
      case 'browser_listTabs': {
        const tabs = typeof cb.listTabs === 'function' ? await cb.listTabs() : [];
        return (Array.isArray(tabs) ? tabs : [])
          .filter((t) => t && !t.isPrivate && !t.isTor && !isProtectedAuthUrl(t.url))
          .map((t) => ({
            id: String(t.id || ''),
            title: String(t.title || 'Untitled'),
            url: String(t.url || ''),
            spaceId: String(t.spaceId || ''),
            active: Boolean(t.active),
            isDiscarded: Boolean(t.isDiscarded),
          }));
      }
      case 'browser_getTabContent': {
        if (typeof cb.getTabContent !== 'function') {
          throw new Error('Host getTabContent callback not registered');
        }
        const raw = await cb.getTabContent(args?.tabId);
        if (!raw) throw new Error('Tab unavailable or blocked');
        if (raw.isPrivate || raw.isTor || isProtectedAuthUrl(raw.url)) {
          throw new Error('Refused: tab content is protected (auth or Private/Tor domain)');
        }
        this._taintState.A = true;
        this._emitStatusChanged();
        const wrapped = wrapUntrustedEnvelope('browser/getTabContent', String(raw.content || raw.text || ''));
        return {
          tabId: String(raw.tabId || args?.tabId || ''),
          title: String(raw.title || ''),
          url: String(raw.url || ''),
          content: wrapped,
          untrusted: true,
        };
      }
      case 'browser_queryDom': {
        if (typeof cb.queryDom !== 'function') {
          throw new Error('Host queryDom callback not registered');
        }
        const raw = await cb.queryDom(args?.tabId, String(args?.selector || ''), Number(args?.limit) || 20);
        if (!raw) throw new Error('Tab unavailable or blocked');
        if (raw.isPrivate || raw.isTor || isProtectedAuthUrl(raw.url)) {
          throw new Error('Refused: DOM query is blocked on protected auth or Private/Tor pages');
        }
        this._taintState.A = true;
        this._emitStatusChanged();
        const nodes = Array.isArray(raw.nodes) ? raw.nodes : [];
        const wrappedContent = wrapUntrustedEnvelope('browser/queryDom', JSON.stringify(nodes));
        return {
          tabId: String(raw.tabId || args?.tabId || ''),
          selector: String(args?.selector || ''),
          nodes,
          wrappedContent,
        };
      }
      case 'browser_searchHistory': {
        const list =
          typeof cb.searchHistory === 'function'
            ? await cb.searchHistory(String(args?.query || ''), Number(args?.limit) || 10)
            : [];
        this._taintState.B = true;
        this._emitStatusChanged();
        return (Array.isArray(list) ? list : [])
          .filter((h) => h && !isProtectedAuthUrl(h.url))
          .map((h) => ({
            url: String(h.url || ''),
            title: String(h.title || ''),
            visitedAt: h.visitedAt ? new Date(h.visitedAt).toISOString() : '',
          }));
      }
      case 'browser_listBookmarks': {
        const list = typeof cb.listBookmarks === 'function' ? await cb.listBookmarks() : [];
        return (Array.isArray(list) ? list : []).filter((b) => b && !isProtectedAuthUrl(b.url));
      }
      case 'browser_getActiveSpace': {
        return typeof cb.getActiveSpace === 'function' ? await cb.getActiveSpace() : null;
      }
      case 'browser_getSplitState': {
        return typeof cb.getSplitState === 'function'
          ? await cb.getSplitState()
          : { active: false, layout: null, focusedPane: null, pinned: false, paneIds: [], paneUrls: [] };
      }
      case 'browser_listSpaces': {
        return typeof cb.listSpaces === 'function' ? await cb.listSpaces() : [];
      }
      case 'browser_listTabGroups': {
        return typeof cb.listTabGroups === 'function' ? await cb.listTabGroups() : [];
      }
      case 'browser_groupTabs': {
        if (typeof cb.groupTabs !== 'function') {
          return {
            ok: false,
            error: 'Host groupTabs callback not registered',
          };
        }
        return cb.groupTabs({
          tabIds: Array.isArray(args?.tabIds) ? args.tabIds.map(String) : [],
          groupName: String(args?.groupName || '').trim(),
          color: args?.color ? String(args.color) : 'neutral',
        });
      }
      case 'browser_snapshotAxTree': {
        if (typeof cb.snapshotAxTree === 'function') {
          return await cb.snapshotAxTree({
            tabId: args?.tabId ? String(args.tabId) : '',
            includeDiff: Boolean(args?.includeDiff),
            maxNodes: Math.max(1, Math.min(1000, Number(args?.maxNodes) || 250)),
          });
        }
        return {
          tabId: String(args?.tabId || ''),
          url: '',
          title: '',
          nodeCount: 0,
          nodes: [],
          wrappedContent: '<gap:untrusted source="browser-ax"></gap:untrusted>',
          includeDiff: Boolean(args?.includeDiff),
        };
      }
      case 'browser_discoverWebMcp': {
        if (typeof cb.discoverWebMcp === 'function') {
          return await cb.discoverWebMcp({
            tabId: args?.tabId ? String(args.tabId) : '',
          });
        }
        return {
          tabId: String(args?.tabId || ''),
          url: '',
          policyAllowed: true,
          tools: [],
        };
      }
      case 'browser_captureScreenshot': {
        const tabId = args?.tabId ? String(args.tabId) : '';
        const fullPage = Boolean(args?.fullPage);
        const ttlSecs = Math.min(
          ARTIFACT_LIMITS.maxTtlSecs,
          Math.max(ARTIFACT_LIMITS.minTtlSecs, Math.floor(Number(args?.ttlSecs) || ARTIFACT_LIMITS.defaultTtlSecs))
        );
        if (typeof cb.captureScreenshot !== 'function') {
          return {
            ok: false,
            tabId,
            url: '',
            title: '',
            fullPage,
            artifact: null,
            untrusted: true,
            error: 'Host captureScreenshot callback not registered',
          };
        }
        const raw = await cb.captureScreenshot({ tabId, fullPage, ttlSecs });
        if (!raw || raw.ok === false) {
          return {
            ok: false,
            tabId: String(raw?.tabId || tabId),
            url: '',
            title: '',
            fullPage,
            artifact: null,
            untrusted: true,
            error: raw?.error || 'Screenshot capture failed',
          };
        }
        const pageUrl = String(raw.url || '');
        if (pageUrl && (!/^https?:\/\//i.test(pageUrl) || isProtectedAuthUrl(pageUrl))) {
          return {
            ok: false,
            tabId: String(raw.tabId || tabId),
            url: '',
            title: '',
            fullPage,
            artifact: null,
            untrusted: true,
            error: 'Auth or non-HTTP(S) domain screenshot capture blocked by GAP policy',
          };
        }
        this._taintState.A = true;
        let artifact = null;
        if (raw.artifact && typeof raw.artifact === 'object') {
          const v = validateArtifactRef(raw.artifact);
          if (!v.valid) {
            return {
              ok: false,
              tabId: String(raw.tabId || tabId),
              url: pageUrl,
              title: '',
              fullPage,
              artifact: null,
              untrusted: true,
              error: v.reason || 'Invalid ArtifactRef returned by host',
            };
          }
          artifact = raw.artifact;
        } else {
          let pngBuf = null;
          if (Buffer.isBuffer(raw.pngBuffer)) {
            pngBuf = raw.pngBuffer;
          } else if (typeof raw.pngBase64 === 'string' || typeof raw.dataUrl === 'string') {
            const rawB64 = String(raw.pngBase64 || raw.dataUrl || '').trim();
            const stripped = rawB64.replace(/^data:image\/png;base64,/i, '');
            pngBuf = Buffer.from(stripped, 'base64');
          } else if (typeof raw.filePath === 'string' && raw.filePath.trim()) {
            const resolvedDir = path.resolve(path.join(this.stateDir, 'artifacts'));
            const candidate = path.resolve(raw.filePath);
            if (!candidate.startsWith(resolvedDir + path.sep)) {
              return {
                ok: false,
                tabId: String(raw.tabId || tabId),
                url: pageUrl,
                title: '',
                fullPage,
                artifact: null,
                untrusted: true,
                error: 'filePath escapes sandboxed artifacts directory',
              };
            }
            pngBuf = fs.readFileSync(candidate);
          }
          if (!pngBuf) {
            return {
              ok: false,
              tabId: String(raw.tabId || tabId),
              url: pageUrl,
              title: '',
              fullPage,
              artifact: null,
              untrusted: true,
              error: 'No PNG payload returned by captureScreenshot callback',
            };
          }
          try {
            artifact = sealArtifactBufferToFile({
              artifactsDir: path.join(this.stateDir, 'artifacts'),
              pngBuffer: pngBuf,
              width: raw.width,
              height: raw.height,
              ttlSecs,
            });
          } catch (err) {
            return {
              ok: false,
              tabId: String(raw.tabId || tabId),
              url: pageUrl,
              title: '',
              fullPage,
              artifact: null,
              untrusted: true,
              error: err.message || String(err),
            };
          }
        }
        return {
          ok: true,
          tabId: String(raw.tabId || tabId),
          url: pageUrl,
          title: wrapUntrustedEnvelope('browser/captureScreenshot', String(raw.title || '')),
          fullPage,
          artifact,
          untrusted: true,
        };
      }
      case 'browser_compileMacro': {
        const name = String(args?.name || 'macro').trim() || 'macro';
        let trace = [];
        try {
          trace = typeof args?.traceJson === 'string' ? JSON.parse(args.traceJson) : (Array.isArray(args?.trace) ? args.trace : []);
        } catch (_err) {
          return { ok: false, macroId: name, stepCount: 0, requiresApproval: false, trustTier: 'T2', macroJson: '{}', error: 'invalid traceJson' };
        }
        const safeSteps = (Array.isArray(trace) ? trace : [])
          .filter((entry) => entry && entry.verified !== false)
          .map((entry, idx) => ({
            index: idx,
            op: String(entry.op || 'browserAct'),
            nodeId: entry.nodeId || null,
            action: entry.action || null,
            url: entry.url || null,
            secretRef: entry.valueIsSecret ? (entry.secretRef || null) : null,
            literalValue: entry.valueIsSecret ? null : (entry.literalValue || null),
            requiresApproval: Boolean(entry.destructive),
          }));
        const compiled = {
          macroId: name,
          trustTier: 'T2',
          requiresApproval: safeSteps.some((s) => s.requiresApproval),
          steps: safeSteps,
        };
        return {
          ok: safeSteps.length > 0,
          macroId: name,
          stepCount: safeSteps.length,
          requiresApproval: compiled.requiresApproval,
          trustTier: 'T2',
          macroJson: JSON.stringify(compiled),
        };
      }
      case 'browser_switchSpace': {
        if (typeof cb.switchSpace !== 'function') {
          throw new Error('Host switchSpace callback not registered');
        }
        return cb.switchSpace({ spaceId: String(args?.spaceId || '') });
      }
      case 'browser_batchCloseTabs': {
        if (typeof cb.batchCloseTabs !== 'function') {
          throw new Error('Host batchCloseTabs callback not registered');
        }
        return cb.batchCloseTabs({
          tabIds: Array.isArray(args?.tabIds) ? args.tabIds.map(String) : [],
        });
      }
      case 'browser_openTab': {
        if (typeof cb.openTab !== 'function') throw new Error('Host openTab callback not registered');
        const targetUrl = String(args?.url || '').trim();
        if (!/^https?:\/\//i.test(targetUrl) || isProtectedAuthUrl(targetUrl)) {
          throw new Error('Refused: openTab only accepts non-auth http/https URLs');
        }
        return cb.openTab({ url: targetUrl, title: args?.title, spaceId: args?.spaceId });
      }
      case 'browser_navigate': {
        if (typeof cb.navigate !== 'function') throw new Error('Host navigate callback not registered');
        const targetUrl = String(args?.url || '').trim();
        if (!/^https?:\/\//i.test(targetUrl) || isProtectedAuthUrl(targetUrl)) {
          throw new Error('Refused: navigate only accepts non-auth http/https URLs');
        }
        return cb.navigate({ tabId: args?.tabId, url: targetUrl });
      }
      case 'browser_closeTab': {
        if (typeof cb.closeTab !== 'function') throw new Error('Host closeTab callback not registered');
        return cb.closeTab({ tabId: String(args?.tabId || '') });
      }
      case 'browser_click': {
        if (typeof cb.click !== 'function') throw new Error('Host click callback not registered');
        return cb.click({ tabId: args?.tabId, selector: String(args?.selector || '') });
      }
      case 'browser_fillForm': {
        if (typeof cb.fillForm !== 'function') throw new Error('Host fillForm callback not registered');
        return cb.fillForm({
          tabId: args?.tabId,
          selector: String(args?.selector || ''),
          value: String(args?.value ?? ''),
        });
      }
      default:
        throw new Error(`Unsupported operation: ${op.name}`);
    }
  }

  // ---- Receipt Signing & Audit Log ----

  _recordReceipt({ operationId, trustTier = 'T1', args = {}, response = {}, approvalProofRef = null } = {}) {
    this._auditSeq += 1;
    const seqStr = String(this._auditSeq);
    const argsHash = blake3Hex(canonicalizeJcs({ operationId, args }));
    const resultHash = blake3Hex(canonicalizeJcs({ data: response.data ?? null, errors: response.errors ?? null }));
    const prevHash = this._auditPrevHash;
    const recordHash = blake3Hex(canonicalizeJcs({ seq: seqStr, prevHash, argsHash, resultHash, operationId }));
    this._auditPrevHash = recordHash;

    const requestId = crypto.randomUUID();
    const specHash = blake3Hex(BROWSER_BRANCH_SDL);
    const opDescHash = blake3Hex(operationId);

    const receipt = signExecutionReceipt(
      {
        issuer: `did:omni:browser-gap:${this._port || 'local'}`,
        credentialSubject: {
          id: `urn:gap:exec:${requestId}`,
          auditChainCommitment: blake3Hex('omni-browser-local-chain'),
          requestId,
          snapshotGeneration: String(this._generation),
          branchSetHash: blake3Hex('browser'),
          planHash: blake3Hex(operationId + ':' + argsHash),
          policyVersionU64: '1',
          policyVersionHex: blake3Hex('omni-browser-rule-of-two-v1'),
          decision: 'ALLOW',
          actorChain: ['agent:local-client', 'human:omni-browser-user'],
          approvalProofRef,
          branches: [
            {
              branchUid: '00000000-0000-7000-8000-000000000001',
              branchId: 'browser',
              trustTier,
              specHash,
              pinnedDescHash: specHash,
              operationId,
              operationDescHash: opDescHash,
            },
          ],
          argsHash,
          resultHash,
          taintSummary: {
            untrustedInput: this._taintState.A,
            sensitiveAccess: this._taintState.B,
            sideEffect: this._taintState.C,
          },
          auditSeq: seqStr,
          auditPrevHash: prevHash,
          auditRecordHash: recordHash,
        },
      },
      {
        privateKey: this._privateKey,
        verificationMethod: `did:omni:browser-gap:${this._port || 'local'}#omni-ed25519-1`,
      }
    );

    this._recentReceipts.unshift(receipt);
    if (this._recentReceipts.length > MAX_RECENT_RECEIPTS) {
      this._recentReceipts.length = MAX_RECENT_RECEIPTS;
    }
    if (this.onReceiptRecorded) {
      try {
        this.onReceiptRecorded(receipt);
      } catch (_err) {}
    }
    return receipt;
  }

  // ---- GraphQL Execution ----

  async _handleGraphqlHttp(req, res, isStreamEndpoint, parsedUrl) {
    const method = String(req.method || 'GET').toUpperCase();
    let payload = null;

    if (method === 'GET') {
      const extStr = parsedUrl.searchParams.get('extensions') || '';
      const varsStr = parsedUrl.searchParams.get('variables') || '';
      const opName = parsedUrl.searchParams.get('operationName') || undefined;
      if (!extStr) {
        return this._sendJson(res, 400, { errors: [{ message: 'GET /graphql requires APQ extensions' }] });
      }
      try {
        payload = {
          extensions: JSON.parse(extStr),
          variables: varsStr ? JSON.parse(varsStr) : {},
          operationName: opName,
        };
      } catch (_err) {
        return this._sendJson(res, 400, { errors: [{ message: 'Invalid APQ query parameters' }] });
      }
    } else if (method === 'POST') {
      let bodyText = '';
      try {
        bodyText = await this._readBody(req);
      } catch (err) {
        return this._sendJson(res, err.status || 413, { errors: [{ message: err.message }] });
      }
      try {
        payload = JSON.parse(bodyText);
      } catch (_err) {
        return this._sendJson(res, 400, { errors: [{ message: 'Malformed JSON body' }] });
      }
      // GQL-063: Reject JSON batch arrays with HTTP 422
      if (Array.isArray(payload)) {
        return this._sendJson(res, 422, {
          errors: [
            {
              message: 'GraphQL JSON batch arrays are rejected (GQL-063)',
              extensions: { code: 'GAP_BATCH_REJECTED' },
            },
          ],
        });
      }
      if (!payload || typeof payload !== 'object') {
        return this._sendJson(res, 400, { errors: [{ message: 'GraphQL body must be a JSON object' }] });
      }
    } else {
      return this._sendJson(res, 405, { errors: [{ message: 'Method Not Allowed' }] }, { Allow: 'GET, POST' });
    }

    const accept = String(req.headers.accept || '').toLowerCase();
    const wantsSse = isStreamEndpoint || accept.includes('text/event-stream');
    req.headers = stripSpoofedTransportHeaders(req.headers, payload);
    const gqlResponse = await this.executeGraphql({
      ...payload,
      originHeader: req.headers.origin || '',
      transportOrigin: 'http_server',
    });

    if (wantsSse) {
      let closed = false;
      req.on('close', () => {
        closed = true;
      });
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store',
        Connection: 'keep-alive',
      });
      if (!closed) {
        res.write(`event: next\ndata: ${JSON.stringify(gqlResponse)}\n\n`);
        res.write('event: complete\ndata: \n\n');
      }
      res.end();
      return;
    }

    const respCt = accept.includes('application/graphql-response+json')
      ? 'application/graphql-response+json; charset=utf-8'
      : 'application/json; charset=utf-8';
    const status = !gqlResponse.data && gqlResponse.errors?.length ? 422 : 200;
    return this._sendJson(res, status, gqlResponse, { 'Content-Type': respCt });
  }

  async executeGraphql({
    query,
    variables = {},
    operationName,
    extensions = {},
    transportOrigin = 'in_process',
    originHeader = '',
  } = {}) {
    // Handle APQ persisted query lookup/registration
    const apqHash = extensions?.persistedQuery?.sha256Hash;
    let effectiveQuery = query;
    if (!effectiveQuery && apqHash) {
      effectiveQuery = this._persistedQueries.get(apqHash) || '';
      if (!effectiveQuery) {
        return {
          data: null,
          errors: [
            {
              message: 'PersistedQueryNotFound',
              extensions: { code: 'PERSISTED_QUERY_NOT_FOUND' },
            },
          ],
        };
      }
    } else if (effectiveQuery && apqHash) {
      const computed = crypto.createHash('sha256').update(String(effectiveQuery), 'utf8').digest('hex');
      if (computed === apqHash) {
        this._persistedQueries.set(apqHash, String(effectiveQuery));
      }
    }

    if (!effectiveQuery || typeof effectiveQuery !== 'string') {
      return {
        data: null,
        errors: [{ message: 'Missing GraphQL query string', extensions: { code: 'GAP_PARSE_ERROR' } }],
      };
    }

    let ast;
    try {
      ast = parseGraphqlDocument(effectiveQuery);
    } catch (err) {
      return {
        data: null,
        errors: [{ message: err.message, extensions: { code: 'GAP_PARSE_ERROR' } }],
      };
    }

    const op =
      (operationName && ast.operations.find((o) => o.opName === operationName)) ||
      ast.operations[0];
    if (!op) {
      return {
        data: null,
        errors: [{ message: 'No executable GraphQL operation found', extensions: { code: 'GAP_VALIDATION_ERROR' } }],
      };
    }

    const effVars = { ...(variables && typeof variables === 'object' ? variables : {}) };
    for (const vd of op.varDefs || []) {
      if (effVars[vd.name] === undefined && vd.defaultValue !== undefined) {
        effVars[vd.name] = resolveAstValue(vd.defaultValue, effVars);
      }
    }

    const canCacheQuery =
      this._responseCacheEnabled &&
      op.opType === 'query' &&
      !this._taintState.A &&
      !this._taintState.B;
    const cacheKey = canCacheQuery
      ? blake3Hex(
          canonicalizeJcs({
            q: effectiveQuery,
            v: effVars,
            op: operationName || '',
            origin: originHeader || '',
            transportOrigin,
            gen: this._generation,
          })
        )
      : '';
    if (cacheKey && this._responseCache.has(cacheKey)) {
      const hit = this._responseCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        this._responseCacheStats.hits += 1;
        return {
          ...hit.response,
          extensions: {
            ...(hit.response.extensions || {}),
            gap: {
              ...(hit.response.extensions?.gap || {}),
              responseCacheHit: true,
              transportOrigin,
            },
          },
        };
      }
      this._responseCache.delete(cacheKey);
    }
    if (cacheKey) this._responseCacheStats.misses += 1;

    const errors = [];
    const data = {};
    const touchedOps = [];
    const dryRun = Boolean(extensions?.gap?.dryRun) || op.directives.some((d) => d.name === 'dryRun');

    const projectSelection = (val, selections) => {
      if (val === null || val === undefined) return null;
      if (Array.isArray(val)) return val.map((item) => projectSelection(item, selections));
      if (typeof val !== 'object') return val;
      if (!Array.isArray(selections) || selections.length === 0) return val;
      const out = {};
      for (const sel of selections) {
        if (!sel || sel.spreadFragment) continue;
        const key = sel.alias || sel.name;
        if (sel.name === '__typename') {
          out[key] = 'GapNode';
          continue;
        }
        const raw = val[sel.name];
        out[key] = sel.selections?.length ? projectSelection(raw, sel.selections) : raw ?? null;
      }
      return out;
    };

    const resolveFieldValue = async (parentType, field) => {
      const fName = field.name;
      const args = resolveAstValue(field.args, effVars);
      const formatDir = field.directives?.find((d) => d.name === 'format');
      const wantsColumnar = String(resolveAstValue(formatDir?.args?.as, effVars) || '').toUpperCase() === 'COLUMNAR';

      if (fName === '__typename') return parentType === 'mutation' ? 'Mutation' : 'Query';
      if (fName === '__schema' || fName === '__type') {
        throw Object.assign(new Error('Schema introspection disabled on GAP endpoint; use __metaGraph or __search'), {
          code: 'GAP_FORBIDDEN',
        });
      }
      if (fName === '__metaGraph') {
        touchedOps.push('__metaGraph');
        const mg = this._buildMetaGraph();
        return field.selections.length ? projectSelection(mg, field.selections) : mg;
      }
      if (fName === '__search') {
        touchedOps.push('__search');
        const sr = this._searchSchema({
          query: args.query,
          kinds: args.kinds,
          limit: args.first ?? args.limit ?? 5,
        });
        if (wantsColumnar) return formatAsColumnar(sr, field.selections);
        return field.selections.length ? projectSelection(sr, field.selections) : sr;
      }
      if (fName === 'gap') {
        const sub = {};
        for (const child of field.selections) {
          const cKey = child.alias || child.name;
          sub[cKey] = await resolveGapSubfield(parentType, child);
        }
        return sub;
      }
      if (fName === 'browser') {
        const sub = {};
        for (const child of field.selections) {
          const cKey = child.alias || child.name;
          const opName = child.name.startsWith('browser_') ? child.name : `browser_${child.name}`;
          sub[cKey] = await execBrowserField(opName, child);
        }
        return sub;
      }
      if (BROWSER_OP_BY_NAME.has(fName)) {
        return execBrowserField(fName, field);
      }
      throw new Error(`Unknown root field '${fName}'`);
    };

    const execBrowserField = async (opName, field) => {
      const args = resolveAstValue(field.args, effVars);
      const opDef = BROWSER_OP_BY_NAME.get(opName);
      if (opDef.kind === 'MUTATION' && op.opType !== 'mutation') {
        throw Object.assign(new Error(`Operation ${opDef.name} is a mutation and cannot run in a query`), {
          code: 'GAP_VALIDATION_ERROR',
        });
      }
      if (dryRun && opDef.kind === 'MUTATION') {
        return { ok: true, dryRun: true, message: `Dry-run validated ${opDef.name}` };
      }
      touchedOps.push(`browser.${opDef.name}`);
      const approvedByExt = Boolean(
        extensions?.gap?.approval?.approvalId &&
        this._pendingApprovals.get(extensions.gap.approval.approvalId)
      );
      const { result } = await this._invokeHostOperation(opDef.name, args, {
        approvedBypass: approvedByExt,
      });
      const formatDir = field.directives?.find((d) => d.name === 'format');
      const wantsColumnar = String(resolveAstValue(formatDir?.args?.as, effVars) || '').toUpperCase() === 'COLUMNAR';
      const projected = field.selections?.length ? projectSelection(result, field.selections) : result;
      if (wantsColumnar) return formatAsColumnar(projected, field.selections);
      return projected;
    };

    const resolveGapSubfield = async (parentType, field) => {
      const name = field.name;
      const args = resolveAstValue(field.args, effVars);
      touchedOps.push(`gap.${name}`);

      if (name === 'metaGraph') {
        const mg = this._buildMetaGraph();
        return field.selections.length ? projectSelection(mg, field.selections) : mg;
      }
      if (name === 'resolve') {
        const s1 = bm25RouteFallback(String(args.intent || ''), BROWSER_OPERATIONS.map((o) => ({
          id: o.name,
          name: o.name,
          description: o.description,
          op: o,
        })));
        const candidates = (s1.scores || [])
          .filter((s) => s.score > 0.05)
          .slice(0, args?.constraints?.maxCandidates || 5)
          .map((s) => ({
            groupId: s.id,
            score: s.score,
            probability: s.probability,
            operation: { id: s.id, branch: 'browser', kind: s.candidate.op.kind },
            skeleton: `${s.candidate.op.kind.toLowerCase()} { ${s.id} }`,
            variablesSchema: s.candidate.op.inputSchema,
            sdl: BROWSER_BRANCH_SDL,
            sideEffect: s.candidate.op.sideEffect,
            trust: s.candidate.op.trustTier,
            why: 'BM25 deterministic match',
          }));
        const res = {
          outcome: s1.outcome,
          candidates,
          abstentionReason: s1.outcome === 'ABSTAINED' ? s1.reason || 'LOW_CONFIDENCE' : null,
          calibrationId: null,
          router: 'baseline',
          tokensEstimate: 120,
        };
        return field.selections.length ? projectSelection(res, field.selections) : res;
      }
      if (name === 'task') {
        const t = this._tasks.get(String(args.id || '')) || null;
        return t && field.selections.length ? projectSelection(t, field.selections) : t;
      }
      if (name === 'tasks') {
        const formatDir = field.directives?.find((d) => d.name === 'format');
        const wantsColumnar = String(resolveAstValue(formatDir?.args?.as, effVars) || '').toUpperCase() === 'COLUMNAR';
        const list = Array.from(this._tasks.values()).slice(0, args.first || 20);
        if (wantsColumnar) {
          const nodesSel = field.selections?.find((f) => f?.name === 'nodes');
          const colSel = nodesSel?.selections?.length ? nodesSel.selections : field.selections;
          return formatAsColumnar(list, colSel);
        }
        const conn = { nodes: list, pageInfo: { hasNextPage: false, endCursor: null } };
        return field.selections.length ? projectSelection(conn, field.selections) : conn;
      }
      if (name === 'explain') {
        const plan = {
          plan: { engine: 'omni-browser-gap', document: args.document || '' },
          branchesTouched: ['browser'],
          estimatedCost: 10,
          pushdowns: [],
          warnings: [],
        };
        return field.selections.length ? projectSelection(plan, field.selections) : plan;
      }
      if (name === 'decide') {
        const input = args.input || {};
        const stateText = JSON.stringify(input.state || {}).toLowerCase();
        const questions = Array.isArray(input.questions) ? input.questions.slice(0, 64) : [];
        const answers = questions.map((q, idx) => {
          const key = String(q?.key || `q_${idx}`);
          const kind = String(q?.kind || 'CHOICE').toUpperCase();
          const instr = `${q?.instructions || ''} ${stateText}`;
          if (kind === 'NOUL') {
            const rawCriteria = Array.isArray(q?.criteria) ? q.criteria : [];
            let pos;
            if (rawCriteria.length > 0) {
              const keys = new Set(rawCriteria.map((c) => String(c?.key || '')));
              if (rawCriteria.length !== 2 || keys.size !== 2 || !keys.has('true') || !keys.has('false')) {
                throw new Error(
                  `questions[${idx}].criteria for NOUL must be omitted/empty or contain exact 2 keys \`true\` and \`false\` (\`GQL-025\`, \`RTE-047\`)`
                );
              }
              const ranked = bm25RouteFallback(
                instr,
                rawCriteria.map((c) => ({
                  id: String(c?.key || ''),
                  name: String(c?.key || ''),
                  description: String(c?.description || ''),
                })),
                { confidenceThreshold: 0.05 }
              );
              const tEntry = (ranked.scores || []).find((s) => s.id === 'true');
              pos = tEntry ? Math.min(1, Math.max(0, Number(tEntry.probability))) : 0.5;
            } else {
              pos = /\b(ok|safe|allow|true|yes|ready|valid)\b/i.test(instr) ? 0.85 : 0.45;
            }
            return {
              key,
              kind,
              choice: null,
              score: null,
              noul: pos,
              yes: pos >= 0.5,
              confidence: Math.max(pos, 1 - pos),
              probabilities: [
                { key: 'true', probability: pos },
                { key: 'false', probability: 1 - pos },
              ],
            };
          }
          const criteria = Array.isArray(q?.criteria) ? q.criteria : [];
          const ranked = bm25RouteFallback(
            instr,
            criteria.map((c) => ({
              id: String(c?.key || ''),
              name: String(c?.key || ''),
              description: String(c?.description || ''),
            }))
          );
          const probs = (ranked.scores || []).map((s) => ({
            key: s.id,
            probability: s.probability,
          }));
          const top = probs[0] || { key: '', probability: 0 };
          return {
            key,
            kind,
            choice: kind === 'CHOICE' ? top.key : null,
            score: kind === 'SCORE' ? top.probability * 5 : null,
            noul: null,
            yes: null,
            confidence: top.probability,
            probabilities: probs,
          };
        });
        const decideRes = {
          status: 'COMPLETED',
          model: 'gap-local-calibrated-s1',
          router: 's1:gap-local-calibrated',
          inputTokens: Math.max(1, Math.ceil(JSON.stringify(input).length / 4)),
          outputTokens: 0,
          answers,
          warning: null,
        };
        return field.selections.length ? projectSelection(decideRes, field.selections) : decideRes;
      }
      if (parentType === 'mutation' && name === 'submitTask') {
        const input = args.input || {};
        const step = Array.isArray(input.steps) ? input.steps[0] : null;
        if (!step) throw new Error('submitTask requires at least one step');
        const opName = step.operation || '';
        const stepOp = BROWSER_OP_BY_NAME.get(opName);
        if (dryRun) {
          const now = new Date().toISOString();
          const simTask = {
            id: `dry_run_${crypto.randomUUID()}`,
            contextId: input.contextId || null,
            operation: opName || 'gapql',
            sideEffectLevel: stepOp?.sideEffect || 'READ_ONLY',
            state: 'COMPLETED',
            strategy: input.strategy || 'SINGLE',
            steps: [{ id: step.id || 'step_1', state: 'COMPLETED', result: { dryRun: true }, error: null }],
            artifacts: [],
            pendingApproval: null,
            createdAt: now,
            updatedAt: now,
            deadlineAt: null,
            lastSeq: 1,
            error: null,
          };
          return field.selections.length ? projectSelection(simTask, field.selections) : simTask;
        }
        if (stepOp && this._doesOperationRequireApproval(stepOp)) {
          const approval = this._createPendingApproval(stepOp, step.variables || {});
          const task = this._tasks.get(approval.taskId);
          return field.selections.length ? projectSelection(task, field.selections) : task;
        }
        const taskId = `task_${crypto.randomUUID()}`;
        let stepRes = null;
        if (stepOp) {
          ({ result: stepRes } = await this._invokeHostOperation(stepOp.name, step.variables || {}, {}));
        } else if (step.gapql) {
          stepRes = await this.executeGraphql({ query: step.gapql, variables: step.variables || {} });
        }
        const now = new Date().toISOString();
        const task = {
          id: taskId,
          contextId: input.contextId || null,
          operation: opName || 'gapql',
          sideEffectLevel: stepOp?.sideEffect || 'READ_ONLY',
          state: 'COMPLETED',
          strategy: input.strategy || 'SINGLE',
          steps: [{ id: step.id || 'step_1', state: 'COMPLETED', result: stepRes, error: null }],
          artifacts: [],
          pendingApproval: null,
          createdAt: now,
          updatedAt: now,
          deadlineAt: null,
          lastSeq: 1,
          error: null,
        };
        this._tasks.set(taskId, task);
        return field.selections.length ? projectSelection(task, field.selections) : task;
      }
      if (parentType === 'mutation' && name === 'cancelTask') {
        if (dryRun) {
          const simTask = {
            id: String(args.id || 'demo'),
            state: 'CANCELED',
            pendingApproval: null,
            updatedAt: new Date().toISOString(),
          };
          return field.selections.length ? projectSelection(simTask, field.selections) : simTask;
        }
        const task = this._tasks.get(String(args.id || ''));
        if (!task) throw new Error(`Task not found: ${args.id}`);
        if (task.pendingApproval) {
          const rec = this._pendingApprovals.get(task.pendingApproval.approvalId);
          if (rec) {
            clearTimeout(rec.timer);
            this._pendingApprovals.delete(rec.approvalId);
          }
          task.pendingApproval = null;
        }
        task.state = 'CANCELED';
        task.updatedAt = new Date().toISOString();
        return field.selections.length ? projectSelection(task, field.selections) : task;
      }
      if (parentType === 'mutation' && name === 'decideApproval') {
        if (dryRun) {
          const simTask = {
            id: String(args.taskId || args.approvalId || 'demo'),
            state: /^approve/i.test(String(args.decision || '')) ? 'COMPLETED' : 'REJECTED',
            pendingApproval: null,
            updatedAt: new Date().toISOString(),
          };
          return field.selections.length ? projectSelection(simTask, field.selections) : simTask;
        }
        const dec = await this.decideApproval({
          taskId: args.taskId,
          approvalId: args.approvalId,
          decision: args.decision,
          note: args.note,
        });
        const task = this._tasks.get(dec.taskId) || { id: dec.taskId, state: dec.status };
        return field.selections.length ? projectSelection(task, field.selections) : task;
      }
      throw new Error(`Unknown gap field '${name}'`);
    };

    for (const sel of op.selections) {
      const key = sel.alias || sel.name;
      try {
        data[key] = await resolveFieldValue(op.opType, sel);
      } catch (err) {
        data[key] = null;
        const ext = { code: err.code || 'GAP_EXECUTION_ERROR' };
        if (err.approval) {
          ext.taskId = err.approval.taskId;
          ext.approvalId = err.approval.approvalId;
          ext.state = 'INPUT_REQUIRED';
          ext.sideEffect = err.approval.sideEffect;
          ext.expiresAt = err.approval.expiresAt;
        }
        errors.push({
          message: String(err.message || 'Execution error').slice(0, 300),
          path: [key],
          extensions: ext,
        });
      }
    }

    const wantsReceipt =
      !Array.isArray(extensions?.gap?.features) ||
      extensions.gap.features.includes('executionReceipt');

    let receipt = undefined;
    if (wantsReceipt && errors.length === 0) {
      receipt = this._recordReceipt({
        operationId: touchedOps[0] || op.opType,
        trustTier: 'T1',
        args: effVars,
        response: { data, errors: null },
      });
    }

    const out = {
      data: errors.length > 0 && Object.values(data).every((v) => v === null) ? null : data,
      ...(errors.length > 0 ? { errors } : {}),
      extensions: {
        gap: {
          protocolVersion: GAP_PROTOCOL_VERSION,
          transportOrigin,
          generation: this._generation,
          features: ['tokensEstimate', ...(receipt ? ['executionReceipt'] : [])],
          tokensEstimate: Math.ceil(JSON.stringify(data).length / 4),
          taintState: { ...this._taintState },
          ...(receipt ? { receipt } : {}),
        },
      },
    };
    if (op.opType === 'mutation' && errors.length === 0) {
      this.invalidateResponseCache();
    } else if (cacheKey && errors.length === 0 && !this._taintState.A && !this._taintState.B) {
      this._responseCache.set(cacheKey, {
        response: out,
        expiresAt: Date.now() + this._responseCacheTtlMs,
      });
      this._responseCacheStats.inserts += 1;
    }
    return out;
  }

  // ---- MCP 2026-07-28 + 2025-11-25 ----

  async _handleMcpHttp(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'DELETE') {
      const sid = String(req.headers['mcp-session-id'] || '').trim();
      if (sid && this._mcpLegacySessions.delete(sid)) {
        res.writeHead(200);
        res.end();
        return;
      }
      return this._sendJson(res, 405, { error: 'Method Not Allowed' }, { Allow: 'POST' });
    }
    if (method !== 'POST') {
      return this._sendJson(res, 405, { error: 'Method Not Allowed' }, { Allow: 'POST' });
    }

    let bodyText = '';
    try {
      bodyText = await this._readBody(req);
    } catch (err) {
      return this._sendJson(res, err.status || 413, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: err.message },
      });
    }

    let rpc;
    try {
      rpc = JSON.parse(bodyText);
    } catch (_err) {
      return this._sendJson(res, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      });
    }

    const rpcId = rpc?.id ?? null;
    const rpcMethod = String(rpc?.method || '');
    const params = rpc?.params && typeof rpc.params === 'object' ? rpc.params : {};
    const headerProto = String(req.headers['mcp-protocol-version'] || '').trim();
    const metaProto = params?._meta?.['io.modelcontextprotocol/protocolVersion'];
    const isModern = Boolean(metaProto || headerProto === GAP_MCP_PROTOCOL_VERSION);

    if (rpcMethod === 'initialize' && !isModern) {
      const reqVer = String(params.protocolVersion || '');
      if (reqVer !== GAP_MCP_LEGACY_PROTOCOL_VERSION) {
        return this._sendJson(res, 400, {
          jsonrpc: '2.0',
          id: rpcId,
          error: {
            code: -32022,
            message: 'Unsupported MCP protocol version',
            data: { supported: [GAP_MCP_PROTOCOL_VERSION, GAP_MCP_LEGACY_PROTOCOL_VERSION], requested: reqVer },
          },
        });
      }
      const sid = `mcp_${crypto.randomUUID()}`;
      this._mcpLegacySessions.add(sid);
      return this._sendJson(
        res,
        200,
        {
          jsonrpc: '2.0',
          id: rpcId,
          result: {
            protocolVersion: GAP_MCP_LEGACY_PROTOCOL_VERSION,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
            },
            serverInfo: { name: 'omni-browser-gap', version: GAP_PROTOCOL_VERSION },
          },
        },
        { 'MCP-Session-Id': sid }
      );
    }

    if (!isModern && rpcMethod !== 'initialize') {
      const sid = String(req.headers['mcp-session-id'] || '').trim();
      if (!sid || !this._mcpLegacySessions.has(sid)) {
        return this._sendJson(res, sid ? 404 : 400, {
          jsonrpc: '2.0',
          id: rpcId,
          error: { code: -32600, message: sid ? 'Unknown MCP-Session-Id' : 'Missing MCP-Session-Id or MCP-Protocol-Version: 2026-07-28' },
        });
      }
    }

    if (isModern) {
      const mcpMethodHdr = String(req.headers['mcp-method'] || '').trim();
      if (mcpMethodHdr && mcpMethodHdr !== rpcMethod) {
        return this._sendJson(res, 400, {
          jsonrpc: '2.0',
          id: rpcId,
          error: { code: -32020, message: 'Mcp-Method header does not match JSON-RPC method' },
        });
      }
      if (metaProto && metaProto !== GAP_MCP_PROTOCOL_VERSION) {
        return this._sendJson(res, 400, {
          jsonrpc: '2.0',
          id: rpcId,
          error: { code: -32022, message: 'Unsupported MCP protocol version' },
        });
      }
      if (rpcMethod === 'tools/call' || rpcMethod === 'resources/read') {
        const expectedTarget = rpcMethod === 'tools/call' ? params.name : params.uri;
        const mcpNameHdr = String(req.headers['mcp-name'] || '').trim();
        if (mcpNameHdr && expectedTarget && mcpNameHdr !== expectedTarget) {
          return this._sendJson(res, 400, {
            jsonrpc: '2.0',
            id: rpcId,
            error: { code: -32020, message: 'Mcp-Name header does not match target' },
          });
        }
      }
    }

    const eraMeta = isModern
      ? {
          resultType: 'complete',
          ttlMs: 60000,
          cacheScope: 'public',
          _meta: {
            'io.modelcontextprotocol/serverInfo': { name: 'omni-browser-gap', version: GAP_PROTOCOL_VERSION },
          },
        }
      : {};

    try {
      let result;
      if (rpcMethod === 'server/discover') {
        result = {
          ...eraMeta,
          supportedVersions: [GAP_MCP_PROTOCOL_VERSION, GAP_MCP_LEGACY_PROTOCOL_VERSION],
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
        };
      } else if (rpcMethod === 'ping') {
        result = isModern ? { resultType: 'complete', ...eraMeta } : {};
      } else if (rpcMethod === 'tools/list') {
        result = { ...eraMeta, tools: GAP_TOOL_DEFINITIONS };
      } else if (rpcMethod === 'tools/call') {
        result = await this._handleMcpToolCall(params.name, params.arguments || {});
      } else if (rpcMethod === 'resources/list') {
        result = {
          ...eraMeta,
          resources: [
            { uri: 'gap://meta', name: 'meta', description: 'L0 supergraph branch overview', mimeType: 'application/json' },
            { uri: 'gap://operations', name: 'operations', description: 'Registered browser GAP-QL operations', mimeType: 'application/json' },
          ],
        };
      } else if (rpcMethod === 'resources/templates/list') {
        result = {
          ...eraMeta,
          resourceTemplates: [
            { uriTemplate: 'gap://schema/{type}', name: 'schema_type', mimeType: 'application/graphql' },
            { uriTemplate: 'gap://task/{id}', name: 'task_snapshot', mimeType: 'application/json' },
            { uriTemplate: 'gap://receipts/{id}', name: 'execution_receipt', mimeType: 'application/json' },
          ],
        };
      } else if (rpcMethod === 'resources/read') {
        const uri = String(params.uri || '');
        const readPayload = this._readMcpResource(uri);
        result = {
          ...(isModern ? { resultType: 'complete', ttlMs: 0, cacheScope: 'private', _meta: eraMeta._meta } : {}),
          contents: [readPayload],
        };
      } else {
        return this._sendJson(res, 404, {
          jsonrpc: '2.0',
          id: rpcId,
          error: { code: -32601, message: `Method not found: ${rpcMethod}` },
        });
      }
      return this._sendJson(res, 200, { jsonrpc: '2.0', id: rpcId, result });
    } catch (err) {
      return this._sendJson(res, 400, {
        jsonrpc: '2.0',
        id: rpcId,
        error: { code: -32602, message: String(err.message || 'Invalid params') },
      });
    }
  }

  async _handleMcpToolCall(toolName, args = {}) {
    let structuredContent = null;
    let isError = false;
    switch (toolName) {
      case 'gap_search':
        structuredContent = this._searchSchema({
          query: args.query,
          kinds: args.kinds,
          limit: args.limit,
        });
        break;
      case 'gap_describe':
        structuredContent = this._describeSchema({
          overview: Boolean(args.overview),
          types: args.types,
          operations: Boolean(args.operations),
        });
        break;
      case 'gap_query': {
        if (/^\s*mutation\b/i.test(String(args.query || ''))) {
          structuredContent = {
            errors: [{ message: 'gap_query is read-only; use gap_mutate for mutations', extensions: { code: 'GAP_VALIDATION_ERROR' } }],
          };
          isError = true;
        } else {
          structuredContent = await this.executeGraphql({
            query: args.query,
            variables: args.variables || {},
            operationName: args.operation_name,
          });
          isError = Boolean(structuredContent.errors?.length);
        }
        break;
      }
      case 'gap_mutate': {
        structuredContent = await this.executeGraphql({
          query: args.query,
          variables: args.variables || {},
          extensions: {
            gap: {
              dryRun: Boolean(args.dry_run),
              idempotencyKey: args.idempotency_key,
            },
          },
        });
        isError = Boolean(structuredContent.errors?.length);
        break;
      }
      case 'gap_task': {
        const action = String(args.action || '');
        if (action === 'list') {
          structuredContent = { tasks: Array.from(this._tasks.values()) };
        } else if (action === 'get') {
          structuredContent = this._tasks.get(String(args.id || '')) || { error: 'Not found' };
          if (structuredContent.error) isError = true;
        } else if (action === 'cancel') {
          const gRes = await this.executeGraphql({
            query: 'mutation($id: ID!) { gap { cancelTask(id: $id) { id state } } }',
            variables: { id: args.id },
          });
          structuredContent = gRes.data?.gap?.cancelTask || gRes;
        } else if (action === 'decide') {
          structuredContent = await this.decideApproval({
            taskId: args.id,
            approvalId: args.id,
            decision: args.decision,
            note: args.note,
          });
        } else if (action === 'submit') {
          const gRes = await this.executeGraphql({
            query: 'mutation($input: SubmitTaskInput!) { gap { submitTask(input: $input) { id state pendingApproval { id approvalId action summary sideEffect expiresAt } } } }',
            variables: { input: args.input || {} },
          });
          structuredContent = gRes.data?.gap?.submitTask || gRes;
        } else {
          throw new Error(`Unsupported gap_task action: ${action}`);
        }
        break;
      }
      default:
        throw new Error(`Unknown MCP tool: ${toolName}`);
    }

    return {
      content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
      structuredContent,
      isError,
    };
  }

  _readMcpResource(uri) {
    if (uri === 'gap://meta') {
      return { uri, mimeType: 'application/json', text: JSON.stringify(this._buildMetaGraph()) };
    }
    if (uri === 'gap://operations') {
      return {
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(this._describeSchema({ operations: true })),
      };
    }
    if (uri.startsWith('gap://schema/')) {
      return { uri, mimeType: 'application/graphql', text: BROWSER_BRANCH_SDL };
    }
    if (uri.startsWith('gap://task/')) {
      const id = uri.slice('gap://task/'.length);
      const t = this._tasks.get(id);
      if (!t) throw new Error(`Unknown task resource: ${uri}`);
      return { uri, mimeType: 'application/json', text: JSON.stringify(t) };
    }
    if (uri.startsWith('gap://receipts/')) {
      const id = uri.slice('gap://receipts/'.length);
      const r = this._recentReceipts.find((x) => x.id === id || x.credentialSubject?.requestId === id);
      if (!r) throw new Error(`Unknown receipt resource: ${uri}`);
      return { uri, mimeType: 'application/json', text: JSON.stringify(r) };
    }
    throw new Error(`Unknown resource URI: ${uri}`);
  }

  // ---- AG-UI v1.0 ----

  async _handleAgUiHttp(req, res) {
    if (String(req.method || '').toUpperCase() !== 'POST') {
      return this._sendJson(res, 405, { error: 'Method Not Allowed' }, { Allow: 'POST' });
    }
    let bodyText = '';
    try {
      bodyText = await this._readBody(req);
    } catch (err) {
      return this._sendJson(res, err.status || 413, { error: err.message });
    }
    let input;
    try {
      input = JSON.parse(bodyText);
    } catch (_err) {
      return this._sendJson(res, 400, { error: 'Invalid AG-UI RunAgentInput JSON' });
    }

    const threadId = String(input?.threadId || crypto.randomUUID());
    const runId = String(input?.runId || crypto.randomUUID());
    const messageId = `msg_${runId}`;
    const events = [];
    const ts = () => Date.now();

    events.push({
      type: 'RUN_STARTED',
      threadId,
      runId,
      timestamp: ts(),
      metadata: { generation: this._generation },
    });

    const writeSseAndEnd = () => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store',
        Connection: 'keep-alive',
      });
      for (const ev of events) {
        res.write(`data: ${JSON.stringify(ev)}\n\n`);
      }
      res.end();
    };

    const resumeList = Array.isArray(input?.resume) ? input.resume : [];
    if (resumeList.length > 0) {
      const item = resumeList[0];
      const decision = /^approve/i.test(String(item?.status || '')) ? 'approve' : 'deny';
      events.push({ type: 'STEP_STARTED', stepName: 'gap.interrupt_resume', timestamp: ts() });
      const resDec = await this.decideApproval({
        approvalId: item.interruptId,
        taskId: item.interruptId,
        decision,
        note: item?.payload?.note || '',
      });
      events.push({
        type: 'STATE_SNAPSHOT',
        snapshot: {
          generation: this._generation,
          resumedInterruptId: item.interruptId,
          decision,
          status: resDec.status,
          taintState: { ...this._taintState },
        },
        timestamp: ts(),
      });
      if (resDec?.receipt) {
        events.push({
          type: 'STATE_DELTA',
          delta: [{ op: 'add', path: '/lastReceipt', value: resDec.receipt }],
          receipt: resDec.receipt,
          timestamp: ts(),
        });
      }
      const msgText =
        decision === 'approve'
          ? `Approved and executed ${resDec.taskId}.`
          : `Denied interrupt ${item.interruptId}; no mutation executed.`;
      events.push({ type: 'TEXT_MESSAGE_START', messageId, role: 'assistant', timestamp: ts() });
      events.push({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta: msgText, timestamp: ts() });
      events.push({ type: 'TEXT_MESSAGE_END', messageId, timestamp: ts() });
      events.push({ type: 'STEP_FINISHED', stepName: 'gap.interrupt_resume', timestamp: ts() });
      events.push({
        type: 'RUN_FINISHED',
        threadId,
        runId,
        outcome: { type: 'success' },
        result: resDec,
        timestamp: ts(),
      });
      return writeSseAndEnd();
    }

    const gapql = input?.forwardedProps?.gapql;
    if (gapql) {
      const toolCallId = `tc_${crypto.randomUUID()}`;
      events.push({ type: 'STEP_STARTED', stepName: 'gap.execute_gapql', timestamp: ts() });
      events.push({
        type: 'TOOL_CALL_START',
        toolCallId,
        toolCallName: 'gap_execute',
        messageId,
        timestamp: ts(),
      });
      events.push({
        type: 'TOOL_CALL_ARGS',
        toolCallId,
        delta: JSON.stringify({ query: gapql, variables: input?.forwardedProps?.variables || {} }),
        timestamp: ts(),
      });
      events.push({ type: 'TOOL_CALL_END', toolCallId, timestamp: ts() });

      const gqlRes = await this.executeGraphql({
        query: gapql,
        variables: input?.forwardedProps?.variables || {},
        operationName: input?.forwardedProps?.operationName,
        extensions: input?.forwardedProps?.extensions,
      });

      const approvalErr = (gqlRes.errors || []).find((e) => e?.extensions?.code === 'GAP_APPROVAL_REQUIRED');
      if (approvalErr) {
        const aprId = approvalErr.extensions.approvalId;
        const aprRec = this._pendingApprovals.get(aprId);
        events.push({
          type: 'TOOL_CALL_RESULT',
          messageId,
          toolCallId,
          role: 'tool',
          content: JSON.stringify({ status: 'INPUT_REQUIRED', approvalId: aprId }),
          timestamp: ts(),
        });
        events.push({ type: 'STEP_FINISHED', stepName: 'gap.execute_gapql', timestamp: ts() });
        events.push({
          type: 'RUN_FINISHED',
          threadId,
          runId,
          outcome: {
            type: 'interrupt',
            interrupts: [
              {
                id: aprId,
                reason: 'approval_required',
                payload: {
                  taskId: approvalErr.extensions.taskId,
                  approvalId: aprId,
                  action: aprRec?.action || '',
                  summary: aprRec?.summary || approvalErr.message,
                  sideEffect: approvalErr.extensions.sideEffect,
                  expiresAt: approvalErr.extensions.expiresAt,
                  taintState: { ...this._taintState },
                },
              },
            ],
          },
          timestamp: ts(),
        });
        return writeSseAndEnd();
      }

      events.push({
        type: 'TOOL_CALL_RESULT',
        messageId,
        toolCallId,
        role: 'tool',
        content: JSON.stringify(gqlRes),
        timestamp: ts(),
      });
      events.push({
        type: 'STATE_SNAPSHOT',
        snapshot: { generation: this._generation, taintState: { ...this._taintState } },
        timestamp: ts(),
      });
      if (gqlRes?.extensions?.gap?.receipt) {
        events.push({
          type: 'STATE_DELTA',
          delta: [{ op: 'add', path: '/lastReceipt', value: gqlRes.extensions.gap.receipt }],
          receipt: gqlRes.extensions.gap.receipt,
          timestamp: ts(),
        });
      }
      events.push({ type: 'TEXT_MESSAGE_START', messageId, role: 'assistant', timestamp: ts() });
      events.push({
        type: 'TEXT_MESSAGE_CONTENT',
        messageId,
        delta: JSON.stringify(gqlRes.data ?? gqlRes.errors),
        timestamp: ts(),
      });
      events.push({ type: 'TEXT_MESSAGE_END', messageId, timestamp: ts() });
      events.push({ type: 'STEP_FINISHED', stepName: 'gap.execute_gapql', timestamp: ts() });
      events.push({
        type: 'RUN_FINISHED',
        threadId,
        runId,
        outcome: { type: 'success' },
        result: gqlRes,
        timestamp: ts(),
      });
      return writeSseAndEnd();
    }

    // Natural-language advisory discovery (ARC-002: never mutates)
    const userMsg = (Array.isArray(input?.messages) ? [...input.messages].reverse() : []).find(
      (m) => m && m.role === 'user' && typeof m.content === 'string'
    );
    const intent = userMsg?.content || '';
    events.push({ type: 'STEP_STARTED', stepName: 'gap.discover', timestamp: ts() });
    const route = bm25RouteFallback(
      intent,
      BROWSER_OPERATIONS.map((o) => ({ id: o.name, name: o.name, description: o.description }))
    );
    events.push({
      type: 'STATE_SNAPSHOT',
      snapshot: { discovery: route, taintState: { ...this._taintState } },
      timestamp: ts(),
    });
    events.push({ type: 'TEXT_MESSAGE_START', messageId, role: 'assistant', timestamp: ts() });
    events.push({
      type: 'TEXT_MESSAGE_CONTENT',
      messageId,
      delta: route.chosen
        ? `Matched capability: ${route.chosen.id} (${route.outcome})`
        : 'No confident GAP browser capability matched your intent.',
      timestamp: ts(),
    });
    events.push({ type: 'TEXT_MESSAGE_END', messageId, timestamp: ts() });
    events.push({ type: 'STEP_FINISHED', stepName: 'gap.discover', timestamp: ts() });
    events.push({
      type: 'RUN_FINISHED',
      threadId,
      runId,
      outcome: { type: 'success' },
      result: route,
      timestamp: ts(),
    });
    return writeSseAndEnd();
  }

  // ---- NGC HTTP/JSON (/gap/ngc/v1/{Describe,Query,Mutate,Health}) ----

  async _handleNgcHttp(req, res, rpcName) {
    if (String(req.method || '').toUpperCase() !== 'POST') {
      return this._sendJson(res, 405, { error: 'Method Not Allowed' }, { Allow: 'POST' });
    }
    let bodyText = '{}';
    try {
      bodyText = (await this._readBody(req)) || '{}';
    } catch (err) {
      return this._sendJson(res, err.status || 413, { code: 'RESOURCE_EXHAUSTED', message: err.message });
    }
    let payload = {};
    try {
      payload = JSON.parse(bodyText);
    } catch (_err) {
      return this._sendJson(res, 400, { code: 'INVALID_ARGUMENT', message: 'Invalid JSON body' });
    }

    if (rpcName === 'Health') {
      return this._sendJson(res, 200, {
        status: this._draining ? 'NOT_SERVING' : 'SERVING',
        taintState: { ...this._taintState },
        generation: this._generation,
      });
    }
    if (rpcName === 'Describe') {
      const peerReadOnly =
        payload?.scope === 'peer' ||
        payload?.readOnly === true ||
        payload?.filter?.sideEffect === 'NONE';
      const visibleOps = peerReadOnly
        ? BROWSER_OPERATIONS.filter((op) => op.kind === 'QUERY' && op.sideEffect === 'NONE')
        : BROWSER_OPERATIONS;
      const hiddenCount = BROWSER_OPERATIONS.length - visibleOps.length;
      return this._sendJson(res, 200, {
        notModified: false,
        approvalPolicy: {
          requireApprovalForReversible: this.requireApprovalForReversible,
          taintState: { ...this._taintState },
          irreversibleAlwaysGated: true,
          approvalProofDomain: 'gap-approval-v2',
          approvalTimeoutMs: this.approvalTimeoutMs,
        },
        policyFilter: {
          applied: peerReadOnly,
          scope: peerReadOnly ? 'peer' : 'local',
          hiddenCount,
          totalBeforeFilter: BROWSER_OPERATIONS.length,
          reason: peerReadOnly ? 'INV-05' : 'none',
        },
        description: {
          connectorId: 'browser',
          connectorVersion: GAP_PROTOCOL_VERSION,
          ngcVersion: GAP_WIRE_VERSION,
          protocol: 'CUSTOM',
          specHash: blake3Hex(BROWSER_BRANCH_SDL),
          capabilities: {
            foreachBatch: true,
            predicateOps: ['P_EQ', 'P_CONTAINS'],
            orderBy: false,
            pagination: 'PAGINATION_NONE',
            nativeTraverse: false,
            subscribe: false,
            tasks: true,
            dryRun: true,
            idempotency: true,
            sketch: false,
            explain: true,
            asOf: false,
          },
          limits: {
            maxBatchSize: 32,
            maxInFlight: 16,
            maxPageSize: 100,
            defaultTimeoutMs: 5000,
            maxResponseBytes: MAX_REQUEST_BYTES,
          },
          schemaSdl: BROWSER_BRANCH_SDL,
          operations: visibleOps.map((op) => this._describeOperationForScope(op)),
          meta: {
            nodeCategories: ['Tab', 'TabGroup', 'Space', 'SplitView', 'Bookmark', 'HistoryEntry', 'DomNode', 'AxNode', 'WebMcpTool'],
            edgePredicates: ['IN_SPACE', 'IN_GROUP', 'CONTAINS_NODE', 'SPLIT_WITH', 'EXPOSES_TOOL'],
            synopsisHint: 'Omni Browser tabs, AXTree, WebMCP, spaces, and ApprovalGate-guarded actions',
          },
        },
      });
    }
    if (rpcName === 'Query') {
      const opName = String(payload.operation || '');
      const opDef = BROWSER_OP_BY_NAME.get(opName);
      if (!opDef || opDef.kind !== 'QUERY') {
        return this._sendJson(res, 400, { code: 'INVALID_ARGUMENT', message: `Unknown NGC Query op: ${opName}` });
      }
      const foreachList = Array.isArray(payload.foreach) && payload.foreach.length > 0 ? payload.foreach : [null];
      const frames = [];
      for (let i = 0; i < foreachList.length; i += 1) {
        const mergedArgs = { ...(payload.arguments || {}), ...(foreachList[i]?.values || {}) };
        const { result } = await this._invokeHostOperation(opDef.name, mergedArgs);
        frames.push({ rows: { variableIndex: i, items: Array.isArray(result) ? result : [result] } });
      }
      frames.push({ complete: { totalRows: frames.length } });
      const accept = String(req.headers.accept || '').toLowerCase();
      if (accept.includes('application/x-ndjson')) {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
        res.end(frames.map((f) => JSON.stringify(f)).join('\n') + '\n');
        return;
      }
      return this._sendJson(res, 200, { chunks: frames });
    }
    if (rpcName === 'Mutate') {
      const opName = String(payload.operation || '');
      const opDef = BROWSER_OP_BY_NAME.get(opName);
      if (!opDef || opDef.kind !== 'MUTATION') {
        return this._sendJson(res, 400, { code: 'INVALID_ARGUMENT', message: `Unknown NGC Mutate op: ${opName}` });
      }
      try {
        const { result } = await this._invokeHostOperation(opDef.name, payload.arguments || {});
        const receipt = this._recordReceipt({
          operationId: `browser.${opDef.name}`,
          trustTier: opDef.trustTier,
          args: payload.arguments || {},
          response: { data: result, errors: null },
        });
        return this._sendJson(res, 200, { data: result, receipt });
      } catch (err) {
        if (err.code === 'GAP_APPROVAL_REQUIRED') {
          return this._sendJson(res, 202, {
            state: 'INPUT_REQUIRED',
            approval: err.approval,
            message: err.message,
          });
        }
        return this._sendJson(res, 400, { code: err.code || 'INTERNAL', message: err.message });
      }
    }
    return this._sendJson(res, 404, { code: 'UNIMPLEMENTED', message: `Unknown NGC RPC: ${rpcName}` });
  }
}

module.exports = {
  GapBrowserServer,
  BROWSER_OPERATIONS,
  BROWSER_BRANCH_SDL,
  stripSpoofedTransportHeaders,
  isProtectedAuthUrl,
  isLoopbackOrigin,
  isValidLoopbackHostHeader,
  parseGraphqlDocument,
};
