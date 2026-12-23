// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const PROCEDURAL_TOKEN_RE =
  /:has-text\(|:-abp-|:xpath\(|:matches-css\(|:upward\(|:remove\(|:style\(|:watch-attr\(|:min-text-length\(/i;

const VOLATILE_PREFIXES = [
  'div-gpt-ad-',
  'google_ads_iframe_',
  'aswift_',
  'ad_unit_',
  'taboola-',
  'outbrain_widget_',
  'gpt_unit_',
];

/**
 * Normalizes a host or filter domain token to lowercase without leading www. or trailing dots.
 */
function normalizeCosmeticHost(raw) {
  let host = String(raw || '')
    .trim()
    .toLowerCase();
  if (host.startsWith('www.')) host = host.slice(4);
  while (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

/**
 * Returns true if hostname matches domain exactly or is a strict subdomain of it.
 */
function hostMatchesDomain(host, dom) {
  if (!host || !dom) return false;
  if (host === dom) return true;
  if (host.length <= dom.length + 1) return false;
  return host[host.length - dom.length - 1] === '.' && host.endsWith(dom);
}

/**
 * Sanitizes a single CSS selector by stripping dangerous rule/block characters while preserving `>`.
 */
function sanitizeCssSelector(raw) {
  return String(raw || '')
    .replace(/[{};<\n\r]/g, '')
    .trim();
}

/**
 * Returns true when a selector can safely be injected inside a standard Chromium CSS style block.
 */
function isStandardCosmeticSelectorSafe(selector) {
  const sel = String(selector || '').trim();
  if (!sel || sel.length > 1024) return false;
  if (/[{};<\n\r]/.test(sel)) return false;
  if (PROCEDURAL_TOKEN_RE.test(sel)) return false;
  return true;
}

/**
 * Parses AdGuard / uBO user custom filter text into cosmetic rules and raw lines.
 */
function parseUserCustomFilters(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const cosmeticRules = [];
  const networkRules = [];
  const allLines = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    allLines.push(trimmed);
    if (trimmed.startsWith('!')) continue;

    let markerIdx = -1;
    let isException = false;
    let markerLen = 0;

    const exIdx = trimmed.indexOf('#@#');
    const hideIdx = trimmed.indexOf('##');
    if (exIdx !== -1 && (hideIdx === -1 || exIdx <= hideIdx)) {
      markerIdx = exIdx;
      isException = true;
      markerLen = 3;
    } else if (hideIdx !== -1) {
      const prevCh = hideIdx > 0 ? trimmed[hideIdx - 1] : '';
      const nextCh = trimmed[hideIdx + 2] || '';
      if (prevCh === '$' || prevCh === '?' || nextCh === '+' || nextCh === '^') {
        networkRules.push(trimmed);
        continue;
      }
      markerIdx = hideIdx;
      isException = false;
      markerLen = 2;
    } else {
      networkRules.push(trimmed);
      continue;
    }

    const lhs = trimmed.slice(0, markerIdx).trim();
    if (lhs.startsWith('#')) continue;
    const selector = trimmed.slice(markerIdx + markerLen).trim();
    if (!isStandardCosmeticSelectorSafe(selector)) {
      networkRules.push(trimmed);
      continue;
    }

    const domains = [];
    const excluded = [];
    if (lhs) {
      for (const tok of lhs.split(',')) {
        const cleanTok = tok.trim();
        if (!cleanTok) continue;
        if (cleanTok.startsWith('~')) {
          const dom = normalizeCosmeticHost(cleanTok.slice(1));
          if (dom) excluded.push(dom);
        } else {
          const dom = normalizeCosmeticHost(cleanTok);
          if (dom) domains.push(dom);
        }
      }
    }
    cosmeticRules.push({ domains, excluded, selector, isException });
  }

  return { cosmeticRules, networkRules, allLines };
}

/**
 * Resolves all active cosmetic selectors for a given hostname, applying domain,
 * subdomain, negated `~domain`, and `#@#` exception rules.
 */
function getUserCosmeticSelectorsForHost(parsed, rawHost) {
  const host = normalizeCosmeticHost(rawHost);
  if (!host || !parsed || !Array.isArray(parsed.cosmeticRules)) return [];

  const includeOrder = [];
  const includeSeen = new Set();
  const excludedSelectors = new Set();

  for (const r of parsed.cosmeticRules) {
    let matches = !r.domains || r.domains.length === 0;
    if (!matches) {
      for (const d of r.domains) {
        if (hostMatchesDomain(host, d)) {
          matches = true;
          break;
        }
      }
    }
    if (matches && Array.isArray(r.excluded) && r.excluded.length > 0) {
      for (const ex of r.excluded) {
        if (hostMatchesDomain(host, ex)) {
          matches = false;
          break;
        }
      }
    }
    if (!matches) continue;
    if (r.isException) {
      excludedSelectors.add(r.selector);
    } else if (!includeSeen.has(r.selector)) {
      includeSeen.add(r.selector);
      includeOrder.push(r.selector);
    }
  }

  return includeOrder.filter((sel) => !excludedSelectors.has(sel));
}

/**
 * Returns true if an ID or class token looks dynamically generated (GPT/UUID/random hash).
 */
function isVolatileAdToken(tok) {
  if (!tok || typeof tok !== 'string') return true;
  if (/^(?:div-gpt-ad|google_ads_iframe|aswift_|ad_unit|taboola-|outbrain_widget_|gpt_unit_|__next_)/i.test(tok)) {
    return true;
  }
  if (/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(tok)) return true;
  if (/\d{4,}/.test(tok)) return true;
  if (/(?:^|[-_])[0-9a-f]{6,}$/i.test(tok)) return true;
  if (/^(?:css|sc|jss|makeStyles|svelte|emotion)-[A-Za-z0-9_-]{4,}$/.test(tok)) {
    return true;
  }
  return false;
}

/**
 * Returns stable selector candidate parts from element metadata without volatile ad IDs.
 */
function buildStableSelectorParts({ tagName = 'div', id = '', classList = [], attrs = {} } = {}) {
  const tag = String(tagName || 'div').toLowerCase();
  const stableId = id && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(id) && !isVolatileAdToken(id) ? `#${id}` : '';
  let idPrefix = '';
  if (!stableId && id) {
    for (const p of VOLATILE_PREFIXES) {
      if (id.startsWith(p)) {
        idPrefix = `${tag}[id^="${p}"]`;
        break;
      }
    }
  }
  let attrSelector = '';
  for (const attr of ['data-ad-slot', 'data-ad-unit', 'data-ad-client', 'data-testid', 'data-qa', 'aria-label']) {
    const val = attrs && attrs[attr];
    if (val && typeof val === 'string' && val.length <= 64 && !isVolatileAdToken(val) && !/["\\\n\r]/.test(val)) {
      attrSelector = `[${attr}="${val}"]`;
      break;
    }
  }
  const stableClasses = (Array.isArray(classList) ? classList : [])
    .filter((c) => /^[A-Za-z_][A-Za-z0-9_-]{0,40}$/.test(c) && !isVolatileAdToken(c))
    .slice(0, 2);
  return {
    tag,
    stableId,
    idPrefix,
    attrSelector,
    stableClasses,
    preferred:
      stableId ||
      idPrefix ||
      (attrSelector ? `${tag}${attrSelector}` : stableClasses.length ? `${tag}.${stableClasses.join('.')}` : tag),
  };
}

module.exports = {
  normalizeCosmeticHost,
  hostMatchesDomain,
  sanitizeCssSelector,
  isStandardCosmeticSelectorSafe,
  parseUserCustomFilters,
  getUserCosmeticSelectorsForHost,
  isVolatileAdToken,
  buildStableSelectorParts,
};
