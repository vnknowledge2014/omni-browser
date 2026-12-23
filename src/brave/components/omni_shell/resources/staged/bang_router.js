(function(globalScope) {
  const module = { exports: {} };
  const exports = module.exports;
// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

/**
 * Helium-inspired deterministic !bang search router for instant keyboard navigation
 * across main Command Bar, Omni Mini, Workspace Windows, and Private/Tor Windows.
 */

const BANG_CATALOG = Object.freeze([
  { bang: 'g', name: 'Google', category: 'Search', template: 'https://www.google.com/search?q={q}', home: 'https://www.google.com', slash: true },
  { bang: 'b', name: 'Bing', category: 'Search', template: 'https://www.bing.com/search?q={q}', home: 'https://www.bing.com', slash: true },
  { bang: 'gm', name: 'Google Maps', category: 'Maps', template: 'https://www.google.com/maps/search/?api=1&query={q}', home: 'https://maps.google.com', slash: true },
  { bang: 'br', name: 'Brave Search', category: 'Search', template: 'https://search.brave.com/search?q={q}', home: 'https://search.brave.com', slash: true },
  { bang: 'ddg', name: 'DuckDuckGo', category: 'Search', template: 'https://duckduckgo.com/?q={q}', home: 'https://duckduckgo.com', slash: true },
  { bang: 'px', name: 'Perplexity', category: 'AI', template: 'https://www.perplexity.ai/search?q={q}', home: 'https://www.perplexity.ai' },
  { bang: 'ai', name: 'Omni AI Split', category: 'AI', internalAction: 'ask-ai-split', template: 'omni://ask?q={q}', home: 'omni://start' },
  { bang: 'gap', name: 'GraphProtocol Query', category: 'ai', aliases: ['gql'], internalAction: 'gap-query', template: 'omni://gap?q={q}', home: 'omni://gap' },
  { bang: 'graph', name: 'GAP Graph Inspector', category: 'ai', aliases: ['gapui'], internalAction: 'gap-inspector', template: 'omni://gap?inspector=1&q={q}', home: 'omni://gap' },
  { bang: 'gpt', name: 'ChatGPT', category: 'AI', template: 'https://chatgpt.com/?q={q}', home: 'https://chatgpt.com', slash: true },
  { bang: 'chatgpt', name: 'ChatGPT', category: 'AI', template: 'https://chatgpt.com/?q={q}', home: 'https://chatgpt.com' },
  { bang: 'w', name: 'Wikipedia', category: 'Reference', template: 'https://en.wikipedia.org/wiki/Special:Search?search={q}', home: 'https://en.wikipedia.org', slash: true },
  { bang: 'yt', name: 'YouTube', category: 'Video', template: 'https://www.youtube.com/results?search_query={q}', home: 'https://www.youtube.com', slash: true },
  { bang: 'gh', name: 'GitHub', category: 'Code', template: 'https://github.com/search?q={q}', home: 'https://github.com', slash: true },
  { bang: 'mdn', name: 'MDN Web Docs', category: 'Docs', template: 'https://developer.mozilla.org/en-US/search?q={q}', home: 'https://developer.mozilla.org', slash: true },
  { bang: 'npm', name: 'npm Registry', category: 'Code', template: 'https://www.npmjs.com/search?q={q}', home: 'https://www.npmjs.com' },
  { bang: 'rs', name: 'crates.io', category: 'Code', template: 'https://crates.io/search?q={q}', home: 'https://crates.io' },
  { bang: 'py', name: 'PyPI', category: 'Code', template: 'https://pypi.org/search/?q={q}', home: 'https://pypi.org' },
  { bang: 'so', name: 'Stack Overflow', category: 'Code', template: 'https://stackoverflow.com/search?q={q}', home: 'https://stackoverflow.com', slash: true },
  { bang: 'r', name: 'Reddit', category: 'Community', template: 'https://www.reddit.com/search/?q={q}', home: 'https://www.reddit.com' },
  { bang: 'hn', name: 'Hacker News (Algolia)', category: 'Community', template: 'https://hn.algolia.com/?q={q}', home: 'https://news.ycombinator.com' },
  { bang: 'tr', name: 'Google Translate', category: 'Tools', template: 'https://translate.google.com/?sl=auto&tl=vi&text={q}', home: 'https://translate.google.com', slash: true },
  { bang: 'maps', name: 'Google Maps', category: 'Maps', template: 'https://www.google.com/maps/search/?api=1&query={q}', home: 'https://maps.google.com', slash: true },
  { bang: 'imdb', name: 'IMDb', category: 'Media', template: 'https://www.imdb.com/find/?q={q}', home: 'https://www.imdb.com' },
  { bang: 'amz', name: 'Amazon', category: 'Shopping', template: 'https://www.amazon.com/s?k={q}', home: 'https://www.amazon.com' },
  { bang: 'caniuse', name: 'Can I use', category: 'Docs', template: 'https://caniuse.com/?search={q}', home: 'https://caniuse.com' },
  { bang: 'arch', name: 'ArchWiki', category: 'Docs', template: 'https://wiki.archlinux.org/index.php?search={q}', home: 'https://wiki.archlinux.org' },
]);

const BANG_MAP = new Map();
for (const entry of BANG_CATALOG) {
  BANG_MAP.set(entry.bang, entry);
  if (Array.isArray(entry.aliases)) {
    for (const alias of entry.aliases) {
      if (alias && !BANG_MAP.has(alias)) {
        BANG_MAP.set(alias, entry);
      }
    }
  }
}
const SLASH_SEARCH_PROVIDERS = Object.freeze(
  BANG_CATALOG.filter((entry) => Boolean(entry.slash))
);
const SLASH_PROVIDER_MAP = new Map(SLASH_SEARCH_PROVIDERS.map((entry) => [entry.bang, entry]));

function isSlashSearchProvider(slug) {
  return SLASH_PROVIDER_MAP.has(String(slug || '').trim().toLowerCase());
}

/**
 * Parse explicit slash search provider syntax (e.g. "/g rust", "/b news", "/gm coffee near me").
 * Never wildcards arbitrary "/word" so Omni AI /skill commands remain intact.
 */
function parseSlashSearchQuery(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed || !trimmed.startsWith('/')) return null;
  const m = trimmed.match(/^\/([a-zA-Z0-9_-]{1,16})(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  const slug = m[1].toLowerCase();
  const known = SLASH_PROVIDER_MAP.get(slug);
  if (!known) return null;
  const query = String(m[2] || '').trim();
  const url = known.internalAction
    ? null
    : query
      ? known.template.replace('{q}', encodeURIComponent(query))
      : known.home;
  return {
    matched: true,
    prefix: '/',
    bang: slug,
    name: known.name,
    category: known.category,
    query,
    url,
    internalAction: known.internalAction || null,
    fallback: false,
  };
}

/**
 * Parse prefix or suffix !bang syntax (e.g. "!yt lo-fi" or "lo-fi !yt" or "!gh")
 * AND explicit slash search providers (e.g. "/g rust", "/b weather", "/gm pho hanoi").
 * Never misclassifies full URLs or AI /skill commands as search bangs.
 */
function parseBangQuery(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return null;

  if (trimmed.startsWith('/')) {
    return parseSlashSearchQuery(trimmed);
  }

  let bang = '';
  let query = '';

  const prefixMatch = trimmed.match(/^!([a-zA-Z0-9_-]{1,24})(?:\s+([\s\S]*))?$/);
  if (prefixMatch) {
    bang = prefixMatch[1].toLowerCase();
    query = String(prefixMatch[2] || '').trim();
  } else {
    const suffixMatch = trimmed.match(/^([\s\S]+?)\s+!([a-zA-Z0-9_-]{1,24})$/);
    if (!suffixMatch) return null;
    query = String(suffixMatch[1] || '').trim();
    bang = suffixMatch[2].toLowerCase();
  }

  const known = BANG_MAP.get(bang) || null;
  if (known) {
    const url = known.internalAction
      ? null
      : query
        ? known.template.replace('{q}', encodeURIComponent(query))
        : known.home;
    return {
      matched: true,
      prefix: '!',
      bang,
      name: known.name,
      category: known.category,
      query,
      url,
      internalAction: known.internalAction || null,
      fallback: false,
    };
  }

  // Fallback through DuckDuckGo bangs (handles 13,000+ community !bangs)
  const ddgExpr = query ? `!${bang} ${query}` : `!${bang}`;
  return {
    matched: true,
    prefix: '!',
    bang,
    name: `DuckDuckGo !${bang}`,
    category: 'Bang Fallback',
    query,
    url: `https://duckduckgo.com/?q=${encodeURIComponent(ddgExpr)}`,
    internalAction: null,
    fallback: true,
  };
}

/**
 * Suggest matching bangs ("!" / "!g...") or slash search providers ("/" / "/g" / "/b" / "/gm").
 */
function suggestBangs(rawInput, limit = 6) {
  const trimmed = String(rawInput || '').trim().toLowerCase();
  if (trimmed.startsWith('/')) {
    const token = trimmed.slice(1).split(/\s+/)[0] || '';
    const hasArgs = /\s/.test(trimmed);
    if (hasArgs) {
      const resolved = parseSlashSearchQuery(rawInput);
      return resolved ? [resolved] : [];
    }
    const matches = SLASH_SEARCH_PROVIDERS.filter(
      (entry) =>
        !token ||
        entry.bang.startsWith(token) ||
        entry.name.toLowerCase().includes(token)
    ).slice(0, limit);
    return matches.map((entry) => ({
      prefix: '/',
      bang: entry.bang,
      name: entry.name,
      category: entry.category,
      home: entry.home,
      internalAction: entry.internalAction || null,
    }));
  }
  if (!trimmed.startsWith('!')) return [];
  const token = trimmed.slice(1).split(/\s+/)[0] || '';
  const hasArgs = /\s/.test(trimmed);
  if (hasArgs) {
    const resolved = parseBangQuery(rawInput);
    return resolved ? [resolved] : [];
  }
  const matches = BANG_CATALOG.filter(
    (entry) =>
      !token ||
      entry.bang.startsWith(token) ||
      (Array.isArray(entry.aliases) && entry.aliases.some((a) => a.startsWith(token))) ||
      entry.name.toLowerCase().includes(token)
  ).slice(0, limit);

  return matches.map((entry) => ({
    prefix: '!',
    bang: entry.bang,
    name: entry.name,
    category: entry.category,
    home: entry.home,
    internalAction: entry.internalAction || null,
  }));
}

module.exports = {
  BANG_CATALOG,
  SLASH_SEARCH_PROVIDERS,
  isSlashSearchProvider,
  parseSlashSearchQuery,
  parseBangQuery,
  suggestBangs,
};
  globalScope.__omniBangRouter = module.exports;
})(typeof globalThis !== 'undefined' ? globalThis : window);
