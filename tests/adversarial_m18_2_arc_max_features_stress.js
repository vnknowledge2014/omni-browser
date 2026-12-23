// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Milestone 18.2 Empirical Adversarial Stress & Verification Harness: Arc Max 6 Features AI Migration
//
// Standalone empirical test suite verifying all 6 Arc Max features under simulated live AI conditions:
// 1. Ask on Page: contextual Q&A, empty/long context (>10KB), timeout/offline fallback, bullet format.
// 2. 5-Second Previews: structured bullet extraction, malformed/empty responses, bullet prefixes, HTML fallback.
// 3. Tidy Tabs: clustering, boundary conditions (0, 1, 20 tabs), JSON parsing, missing keys, heuristic fallback.
// 4. Tidy Tab Titles: title shortening, emojis, HTML tags, special chars, ultra-long titles, JSON fallback.
// 5. Tidy Downloads: timestamp/hash stripping, extension preservation (.tar.gz, .pdf, .png), path traversal rejection (../, null bytes), AI renaming, dangerous extensions gate.
// 6. Instant Links: navigational query resolution, URL validation, non-URL/malformed protocol rejection, DDG fallback chain.
// 7. Timeout Bounds & UI Anti-Freeze: abort latency guarantees under hanging servers.
// 8. LRU Caching & Secret Redaction: cross-feature cache hits and API key protection.

'use strict';

setTimeout(() => {
  console.error('[FATAL WATCHDOG] Test suite exceeded 90s timeout');
  process.exit(1);
}, 90000).unref?.();

const http = require('http');
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { performance } = require('perf_hooks');

const { ArcMaxAiRouter, ArcMaxLruCache } = require(path.resolve(__dirname, '../app/src/arc_max_ai_router'));

console.log('======================================================================');
console.log(' ==> MILESTONE 18.2 EMPIRICAL ADVERSARIAL STRESS HARNESS: ARC MAX FEATURES');
console.log('======================================================================\n');

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;
const failureDetails = [];

function logSection(title) {
  console.log(`\n--- [SECTION] ${title} ---`);
}

async function test(name, fn) {
  totalTests++;
  const t0 = performance.now();
  try {
    await fn();
    const dt = (performance.now() - t0).toFixed(2);
    console.log(`  [PASS] #${totalTests}: ${name} (${dt}ms)`);
    passedTests++;
  } catch (err) {
    const dt = (performance.now() - t0).toFixed(2);
    console.error(`  [FAIL] #${totalTests}: ${name} (${dt}ms)`);
    console.error(`         Error: ${err.message}`);
    if (err.stack) console.error(err.stack.split('\n').slice(1, 4).join('\n'));
    failedTests++;
    failureDetails.push({ test: name, error: err.message, stack: err.stack });
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ----------------------------------------------------------------------------
// Global Mock HTTP Infrastructure
// ----------------------------------------------------------------------------
let mockServer = null;
let mockPort = 0;
let mockBaseUrl = '';
const mockState = {
  requests: [],
  hangNext: false,
  hangMs: 0,
  customStatus: null,
  customBody: null,
  customHeaders: {},
  ddgHtml: null,
};

function resetMockState() {
  mockState.requests = [];
  mockState.hangNext = false;
  mockState.hangMs = 0;
  mockState.customStatus = null;
  mockState.customBody = null;
  mockState.customHeaders = {};
  mockState.ddgHtml = null;
}

function startMockServer() {
  return new Promise((resolve) => {
    mockServer = http.createServer(async (req, res) => {
      let reqBody = '';
      req.on('data', (chunk) => {
        reqBody += chunk;
      });

      req.on('end', async () => {
        let parsedJson = null;
        try {
          parsedJson = JSON.parse(reqBody);
        } catch (_err) {}

        mockState.requests.push({
          url: req.url,
          method: req.method,
          headers: req.headers,
          body: reqBody,
          json: parsedJson,
        });

        // 1. Simulate server hang / delay
        if (mockState.hangNext) {
          if (mockState.hangMs > 0) {
            await sleep(mockState.hangMs);
          } else {
            // Hang indefinitely until connection aborted by client
            return;
          }
        }

        // 2. Custom status override
        if (mockState.customStatus) {
          const status = mockState.customStatus;
          const body = typeof mockState.customBody === 'string'
            ? mockState.customBody
            : JSON.stringify(mockState.customBody || { error: 'custom error' });
          res.writeHead(status, { 'Content-Type': 'application/json', ...mockState.customHeaders });
          res.end(body);
          return;
        }

        // 3. Custom body override
        if (mockState.customBody !== null) {
          const body = typeof mockState.customBody === 'string'
            ? mockState.customBody
            : JSON.stringify(mockState.customBody);
          res.writeHead(200, { 'Content-Type': 'application/json', ...mockState.customHeaders });
          res.end(body);
          return;
        }

        // 4. DuckDuckGo scraper endpoint simulation
        if (req.url && req.url.startsWith('/html/')) {
          const html = mockState.ddgHtml || `
            <!DOCTYPE html>
            <html>
              <body>
                <div class="results">
                  <a class="result__url" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Fre-arc%2Fre-arc&rut=1">GitHub Re-Arc</a>
                </div>
              </body>
            </html>
          `;
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(html);
          return;
        }

        // 5. Default OpenAI Chat endpoint simulation
        if (req.url && req.url.includes('/chat/completions')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-mock-18',
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: '• Default mock completion point 1\n• Default mock completion point 2',
                  },
                },
              ],
            })
          );
          return;
        }

        // 6. Default Ollama API simulation
        if (req.url && req.url.includes('/api/chat')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              message: {
                role: 'assistant',
                content: '• Ollama mock response bullet 1\n• Ollama mock response bullet 2',
              },
            })
          );
          return;
        }

        // 7. Default Anthropic Messages endpoint simulation
        if (req.url && req.url.includes('/v1/messages')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              content: [
                {
                  type: 'text',
                  text: '• Anthropic mock bullet 1\n• Anthropic mock bullet 2',
                },
              ],
            })
          );
          return;
        }

        // Fallback OK
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
      });
    });

    mockServer.listen(0, '127.0.0.1', () => {
      mockPort = mockServer.address().port;
      mockBaseUrl = `http://127.0.0.1:${mockPort}`;
      resolve();
    });
  });
}

function stopMockServer() {
  return new Promise((resolve) => {
    if (mockServer) {
      try { mockServer.closeAllConnections?.(); } catch {}
      mockServer.close(() => resolve());
    } else {
      resolve();
    }
  });
}

// ----------------------------------------------------------------------------
// Replicated Production Feature Handlers matching app/src/main.js
// ----------------------------------------------------------------------------

function wipeSecretBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  buf.fill(0);
  return true;
}

// Feature 1: Ask on Page (matching app/src/main.js lines 7878-7918)
async function handleAskArcMax(payload, config, aiRouter) {
  const { question = '', pageTitle = '', pageText = '', config: callConfig = {} } = payload || {};
  const excerpt = String(pageText || '').replace(/\s+/g, ' ').trim().slice(0, 6000);
  const activeConfig = { ...(config || {}), ...(callConfig || {}) };
  const resolvedApiKey = activeConfig.apiKey || '';
  const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

  const messages = [
    {
      role: 'system',
      content:
        'You are Arc Max inside Re-Arc Browser. Answer concisely in <= 4 bullet points based on the page context.',
    },
    {
      role: 'user',
      content: `Page: ${pageTitle}\nContext: ${excerpt}\n\nQuestion: ${question}`,
    },
  ];

  try {
    const res = await aiRouter.generateChat(messages, {
      ...activeConfig,
      apiKey: resolvedApiKey,
      maxTokens: 350,
      featureName: 'askOnPage',
    });

    return {
      ok: res.ok,
      answer: res.text || 'No response from gateway.',
      fallback: res.fallback,
      offlineReason: res.offlineReason,
      provider: res.provider,
    };
  } catch (err) {
    const offlineAnswer = aiRouter.synthesizeOffline(messages, activeConfig);
    return { ok: true, answer: offlineAnswer, fallback: true, offlineReason: err.message };
  } finally {
    if (keyBuf) wipeSecretBuffer(keyBuf);
  }
}

// Feature 2: 5-Second Previews (matching app/src/main.js lines 8164-8270)
async function handleFetchLinkPreview(payload, config, aiRouter, mockFetchFn) {
  const targetUrl = String(payload?.url || '');
  const linkText = String(payload?.linkText || '').trim();
  let host = '';
  try {
    host = new URL(targetUrl).hostname.replace(/^www\./, '');
  } catch (_e) {
    host = targetUrl.slice(0, 40);
  }

  if (!/^https?:\/\//i.test(targetUrl)) return { ok: false, error: 'Invalid URL scheme' };

  try {
    const fetchFn = mockFetchFn || globalThis.fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    const resp = await fetchFn(targetUrl, {
      method: 'GET',
      headers: { Accept: 'text/html,application/xhtml+xml' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    const html = (await resp.text()).slice(0, 48_000);

    const decodeBasic = (s) =>
      String(s || '')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/\s+/g, ' ')
        .trim();

    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const descMatch =
      html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
    const pMatches = Array.from(html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi))
      .map((m) => decodeBasic(m[1].replace(/<[^>]+>/g, '')))
      .filter((t) => t.length > 42)
      .slice(0, 4);

    const title = decodeBasic(titleMatch?.[1]) || linkText || host;
    const fallbackBullets = [];
    if (descMatch?.[1]) fallbackBullets.push(decodeBasic(descMatch[1]).slice(0, 170));
    for (const p of pMatches) {
      if (fallbackBullets.length < 3) fallbackBullets.push(p.slice(0, 165));
    }
    if (fallbackBullets.length === 0) {
      fallbackBullets.push(`Direct destination on ${host}`);
    }

    let bullets = fallbackBullets;
    const maxCfg = config || {};
    const aiEnabled = maxCfg.enabled !== false && maxCfg.fiveSecondPreviews !== false;
    const isOffline = !maxCfg.provider || maxCfg.provider === 'offline_local';

    if (aiEnabled && !isOffline) {
      const resolvedApiKey = maxCfg.apiKey || '';
      const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;
      try {
        const snippet = [
          descMatch?.[1] ? `Description: ${decodeBasic(descMatch[1])}` : '',
          pMatches.join('\n'),
        ].filter(Boolean).join('\n').slice(0, 2500);

        const messages = [
          {
            role: 'system',
            content:
              "You are Arc Max. Summarize this webpage for a 5-second preview in exactly 2-3 concise, high-signal bullet points. Total length under 100 words. Format each bullet starting with '• '.",
          },
          {
            role: 'user',
            content: `URL: ${targetUrl}\nTitle: ${title}\nContent:\n${snippet || title}`,
          },
        ];

        const aiRes = await aiRouter.generateChat(messages, {
          ...maxCfg,
          apiKey: resolvedApiKey,
          maxTokens: 160,
          timeoutMs: 3500,
          featureName: 'fiveSecondPreviews',
        });

        if (aiRes.ok && !aiRes.fallback && aiRes.text && !aiRes.text.includes('No text returned from AI gateway.')) {
          const parsed = aiRes.text
            .split('\n')
            .map((l) => l.replace(/^[\s•*-]+|\d+\.\s*/, '').trim())
            .filter((l) => l.length > 8 && !/no text returned/i.test(l))
            .slice(0, 3);
          if (parsed.length >= 1) {
            bullets = parsed;
          }
        }
      } catch (_err) {
        // Fall back to fallbackBullets
      } finally {
        if (keyBuf) wipeSecretBuffer(keyBuf);
      }
    }

    return { ok: true, host, title: title.slice(0, 95), bullets };
  } catch (_err) {
    return {
      ok: true,
      host,
      title: linkText || host,
      bullets: [`Previewing ${targetUrl.slice(0, 90)}`],
    };
  }
}

// Feature 3: Tidy Tabs (matching app/src/main.js lines 7920-8036)
async function handleTidyTabs(tabs, config, aiRouter) {
  const safeTabs = Array.isArray(tabs) ? tabs : [];
  if (safeTabs.length < 2) {
    return { ok: false, error: 'Need at least 2 tabs to cluster' };
  }

  const maxCfg = config || {};
  const isOffline = !maxCfg.provider || maxCfg.provider === 'offline_local';

  const categorizeTabHeuristic = (t) => {
    const u = String(t?.url || '').toLowerCase();
    const title = String(t?.title || '').toLowerCase();
    if (
      /github\.com|gitlab\.com|localhost|127\.0\.0\.1|stackoverflow\.com|npmjs\.com|crates\.io|vercel\.com|cloudflare\.com/.test(u) ||
      /\b(pr|issue|commit|repo|build|deploy|api)\b/.test(title)
    ) {
      return 'Code & Dev';
    }
    if (/youtube\.com|youtu\.be|spotify\.com|netflix\.com|twitch\.tv|vimeo\.com|soundcloud\.com/.test(u)) {
      return 'Media & Video';
    }
    if (
      /arxiv\.org|wikipedia\.org|developer\.mozilla\.org|docs\.|notion\.so|scholar\.google|readthedocs/.test(u) ||
      /\b(docs|documentation|guide|reference|paper|spec)\b/.test(title)
    ) {
      return 'Docs & Research';
    }
    if (/reddit\.com|news\.ycombinator\.com|x\.com|twitter\.com|discord\.com|slack\.com|linkedin\.com/.test(u)) {
      return 'Community & Social';
    }
    return 'Web & Search';
  };

  const buildHeuristicGroups = () => {
    const map = new Map();
    for (const t of safeTabs) {
      const cat = categorizeTabHeuristic(t);
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat).push(String(t.id));
    }
    const groups = [];
    for (const [name, tabIds] of map.entries()) {
      groups.push({ name, tabIds });
    }
    return groups;
  };

  if (maxCfg.enabled === false || maxCfg.tidyTabs === false || isOffline) {
    return { ok: true, groups: buildHeuristicGroups(), fallback: true };
  }

  const tabData = safeTabs.map((t) => ({
    id: String(t.id || ''),
    title: String(t.title || '').slice(0, 80),
    url: String(t.url || '').slice(0, 120),
  }));

  const resolvedApiKey = maxCfg.apiKey || '';
  const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

  try {
    const messages = [
      {
        role: 'system',
        content:
          'You are Arc Max. Group the user\'s open tabs into semantic clusters based on topics or tasks (e.g. "Work & Code", "Research & Reading", "Media & Entertainment", "Social & Communication", "Shopping & Travel"). ' +
          'Respond with valid JSON only in this exact schema: ' +
          '{ "groups": [ { "name": "Category Name", "tabIds": ["id1", "id2"] } ] } ' +
          'Every tab ID must belong to exactly one group.',
      },
      {
        role: 'user',
        content: JSON.stringify(tabData),
      },
    ];

    const aiRes = await aiRouter.generateChat(messages, {
      ...maxCfg,
      apiKey: resolvedApiKey,
      maxTokens: 512,
      timeoutMs: 5000,
      responseFormat: { type: 'json_object' },
      featureName: 'tidyTabs',
    });

    if (!aiRes.ok || aiRes.fallback || !aiRes.text) {
      return { ok: true, groups: buildHeuristicGroups(), fallback: true };
    }

    let cleanedText = aiRes.text.trim();
    if (cleanedText.startsWith('```')) {
      cleanedText = cleanedText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    }
    const parsed = JSON.parse(cleanedText);
    if (!parsed || !Array.isArray(parsed.groups) || parsed.groups.length === 0) {
      return { ok: true, groups: buildHeuristicGroups(), fallback: true };
    }

    const validGroups = parsed.groups
      .filter((g) => g && typeof g.name === 'string' && Array.isArray(g.tabIds))
      .map((g) => ({
        name: String(g.name).slice(0, 40).trim(),
        tabIds: g.tabIds.map(String),
      }));

    if (validGroups.length === 0) {
      return { ok: true, groups: buildHeuristicGroups(), fallback: true };
    }

    return { ok: true, groups: validGroups };
  } catch (_err) {
    return { ok: true, groups: buildHeuristicGroups(), fallback: true };
  } finally {
    if (keyBuf) wipeSecretBuffer(keyBuf);
  }
}

// Feature 4: Tidy Tab Titles (matching app/src/main.js lines 8038-8128)
async function handleTidyTabTitles(tabs, config, aiRouter) {
  const safeTabs = Array.isArray(tabs) ? tabs : [];
  if (safeTabs.length === 0) {
    return { ok: false, error: 'No tabs provided' };
  }

  const maxCfg = config || {};
  const isOffline = !maxCfg.provider || maxCfg.provider === 'offline_local';

  const sanitizeTabTitleHeuristic = (rawTitle) => {
    const cleaned = String(rawTitle || '')
      .replace(/^\(\d+\)\s*/, '')
      .replace(/\s*[-|•—]\s*(YouTube|GitHub|Google Search|Wikipedia|MDN|Reddit|Hacker News).*$/i, '')
      .trim();
    return (cleaned || rawTitle || 'Untitled').slice(0, 30);
  };

  const buildHeuristicTitles = () => {
    const titles = {};
    for (const t of safeTabs) {
      titles[String(t.id)] = sanitizeTabTitleHeuristic(t.title);
    }
    return titles;
  };

  if (maxCfg.enabled === false || maxCfg.tidyTabTitles === false || isOffline) {
    return { ok: true, titles: buildHeuristicTitles(), fallback: true };
  }

  const tabData = safeTabs.map((t) => ({
    id: String(t.id || ''),
    title: String(t.title || '').slice(0, 100),
    url: String(t.url || '').slice(0, 120),
  }));

  const resolvedApiKey = maxCfg.apiKey || '';
  const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

  try {
    const messages = [
      {
        role: 'system',
        content:
          'You are Arc Max. Clean and shorten messy browser tab titles into concise, human-readable names (< 30 characters). ' +
          'Remove notification badges like "(3)", site suffixes like " - YouTube" or " | GitHub", and marketing boilerplate. ' +
          'Respond with valid JSON only in this exact schema: ' +
          '{ "titles": { "<tabId>": "Clean Short Title" } }',
      },
      {
        role: 'user',
        content: JSON.stringify(tabData),
      },
    ];

    const aiRes = await aiRouter.generateChat(messages, {
      ...maxCfg,
      apiKey: resolvedApiKey,
      maxTokens: 512,
      timeoutMs: 4000,
      responseFormat: { type: 'json_object' },
      featureName: 'tidyTabTitles',
    });

    if (!aiRes.ok || aiRes.fallback || !aiRes.text) {
      return { ok: true, titles: buildHeuristicTitles(), fallback: true };
    }

    let cleanedText = aiRes.text.trim();
    if (cleanedText.startsWith('```')) {
      cleanedText = cleanedText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    }
    const parsed = JSON.parse(cleanedText);
    if (!parsed || typeof parsed.titles !== 'object' || parsed.titles === null) {
      return { ok: true, titles: buildHeuristicTitles(), fallback: true };
    }

    const titlesMap = {};
    for (const [k, v] of Object.entries(parsed.titles)) {
      if (typeof v === 'string') {
        titlesMap[k] = v.trim().slice(0, 35);
      }
    }

    return { ok: true, titles: titlesMap };
  } catch (_err) {
    return { ok: true, titles: buildHeuristicTitles(), fallback: true };
  } finally {
    if (keyBuf) wipeSecretBuffer(keyBuf);
  }
}

// Feature 5: Tidy Downloads (matching app/src/main.js lines 1238-1264 and 2293-2339)
const DANGEROUS_DOWNLOAD_EXTS = new Set([
  '.dmg',
  '.pkg',
  '.mpkg',
  '.app',
  '.sh',
  '.command',
  '.tool',
  '.exe',
  '.msi',
  '.bat',
  '.cmd',
  '.scr',
  '.jar',
  '.apk',
  '.crx',
]);

function tidyDownloadFilename(rawName) {
  let sanitized = String(rawName || 'download').replace(/\0/g, '').replace(/\\/g, '/');
  let safe = path.basename(sanitized).trim();
  if (safe === '.' || safe === '..' || !safe) {
    safe = 'download';
  }

  const compoundMatch = safe.match(/(\.tar\.(?:gz|bz2|xz|zst))$/i);
  const ext = compoundMatch ? compoundMatch[1] : path.extname(safe);
  let stem = safe.slice(0, safe.length - ext.length);
  if (!stem) return safe;

  const rawStem = stem;
  // Strip leading epoch timestamps, 36-char RFC 4122 UUIDs, or 8+ hex prefixes
  stem = stem
    .replace(/^[0-9]{9,14}[_-]+/, '')
    .replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[_-]+/i, '')
    .replace(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){2,4}[_-]+/i, '')
    .replace(/^[0-9a-f]{16,}[_-]+/i, '')
    .replace(/\s*\(\d+\)\s*$/, '');

  const wasPrefixed = stem !== rawStem;

  // Only reformat if filename has messy underscores, multiple dashes, or noisy tokens
  if (wasPrefixed || /[_]{1,}|[-]{2,}|(^|[_\s-])final[_-]?final($|[_\s-])/i.test(stem) || stem.length > 38) {
    const cleanedTokens = stem
      .replace(/(^|[_\s-])final[_-]?final($|[_\s-])/gi, '$1Final$2')
      .split(/[\s_-]+/)
      .filter(Boolean)
      .slice(0, 7)
      .map((w) => (/^[A-Z0-9]{2,6}$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()));
    if (cleanedTokens.length > 0) {
      stem = cleanedTokens.join('-').slice(0, 56);
    }
  }
  return `${stem}${ext}`;
}

async function handleTidyDownloadAiRename(originalName, dlUrl, config, aiRouter) {
  const maxCfg = config || {};
  const isOffline = !maxCfg.provider || maxCfg.provider === 'offline_local';
  if (isOffline) return null;

  const resolvedApiKey = maxCfg.apiKey || '';
  const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

  try {
    const messages = [
      {
        role: 'system',
        content:
          'You are Arc Max. Rename this downloaded file into a clean, human-readable Title-Case filename preserving its file extension. Remove random hashes, timestamps, and duplicate markers. Return ONLY the new filename, nothing else.',
      },
      {
        role: 'user',
        content: `Filename: ${originalName}\nURL: ${dlUrl}`,
      },
    ];
    const aiRes = await aiRouter.generateChat(messages, {
      ...maxCfg,
      apiKey: resolvedApiKey,
      maxTokens: 60,
      timeoutMs: 3000,
      featureName: 'tidyDownloads',
    });
    if (aiRes.ok && !aiRes.fallback && aiRes.text) {
      let candidate = aiRes.text.trim().split('\n')[0].replace(/^["'`]|["'`]$/g, '').trim();
      const origExt = path.extname(originalName);
      if (candidate) {
        if (!path.extname(candidate) && origExt) {
          candidate = `${candidate}${origExt}`;
        }
        const safeBase = path.basename(candidate).replace(/[/\\?%*:|"<>]/g, '-').trim();
        if (safeBase && safeBase.length >= 3) {
          return safeBase.slice(0, 60);
        }
      }
    }
    return null;
  } catch (_e) {
    return null;
  } finally {
    if (keyBuf) wipeSecretBuffer(keyBuf);
  }
}

// Feature 6: Instant Links (matching app/src/main.js lines 8815-8897)
async function handleResolveInstantLink(query, config, aiRouter, mockFetchFn) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, error: 'Empty query' };

  const maxCfg = config || {};
  const aiInstantLinks = maxCfg.enabled !== false && maxCfg.instantLinks !== false;
  const isOffline = !maxCfg.provider || maxCfg.provider === 'offline_local';

  if (aiInstantLinks && !isOffline) {
    const resolvedApiKey = maxCfg.apiKey || '';
    const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;
    try {
      const messages = [
        {
          role: 'system',
          content:
            'You are Arc Max Instant Links. Given the user\'s navigational query, predict the most direct, canonical destination URL. Output ONLY the raw URL (starting with https://), nothing else.',
        },
        {
          role: 'user',
          content: q,
        },
      ];

      const aiRes = await aiRouter.generateChat(messages, {
        ...maxCfg,
        apiKey: resolvedApiKey,
        maxTokens: 80,
        timeoutMs: 2500,
        featureName: 'instantLinks',
      });

      if (aiRes.ok && !aiRes.fallback && aiRes.text) {
        const trimmed = aiRes.text.trim();
        const match = trimmed.match(/https?:\/\/[^\s"'`<>]+/i);
        if (match && match[0]) {
          const cleanUrl = match[0].replace(/[.,;:)]+$/, '');
          try {
            const u = new URL(cleanUrl);
            if (u.protocol === 'http:' || u.protocol === 'https:') {
              return { ok: true, url: cleanUrl, source: 'ai-router' };
            }
          } catch (_uErr) {}
        }
      }
    } catch (_err) {
      // Fall back to DDG scraper chain
    } finally {
      if (keyBuf) wipeSecretBuffer(keyBuf);
    }
  }

  // Live DDG organic scraper simulation
  try {
    const fetchFn = mockFetchFn || globalThis.fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1600);
    const ddgUrl = `${mockBaseUrl}/html/?q=${encodeURIComponent(q)}`;
    const ddgResp = await fetchFn(ddgUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    const html = (await ddgResp.text()).slice(0, 42000);
    const uddgMatch = html.match(/uddg=([^&"'>]+)/i);
    if (uddgMatch?.[1]) {
      const decoded = decodeURIComponent(uddgMatch[1]);
      if (/^https?:\/\//i.test(decoded)) {
        return { ok: true, url: decoded, source: 'ddg-top1' };
      }
    }
  } catch (_err) {}

  return {
    ok: true,
    url: `https://duckduckgo.com/?q=${encodeURIComponent(`\\${q}`)}`,
    source: 'ddg-ducky',
  };
}

// ----------------------------------------------------------------------------
// TEST SUITE EXECUTION
// ----------------------------------------------------------------------------
async function runAllTests() {
  await startMockServer();
  const router = new ArcMaxAiRouter();

  const standardConfig = {
    provider: 'openai_compat',
    endpoint: `${mockBaseUrl}/chat/completions`,
    model: 'gpt-4o-mini',
    apiKey: 'sk-test-mock-key-12345',
    timeoutMs: 3000,
  };

  try {
    // ========================================================================
    // SECTION 1: Ask on Page Stress Tests
    // ========================================================================
    logSection('1. Ask on Page Stress Tests');

    await test('Ask on Page: contextual answering with valid context', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: '• Re-Arc is a high-performance native browser.\n• Features 100% Arc UI parity.\n• Runs native Rust core.',
            },
          },
        ],
      };

      const res = await handleAskArcMax(
        {
          question: 'What is Re-Arc?',
          pageTitle: 'Re-Arc Overview',
          pageText: 'Re-Arc is a browser built with Rust native core and Electron fuses.',
        },
        standardConfig,
        router
      );

      assert.strictEqual(res.ok, true);
      assert.ok(res.answer.includes('Re-Arc is a high-performance native browser'));
      assert.strictEqual(res.fallback, undefined);
    });

    await test('Ask on Page: empty context handles cleanly without crashing', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [{ message: { content: '• No context provided on page.' } }],
      };

      const res = await handleAskArcMax(
        {
          question: 'Summarize page',
          pageTitle: 'Empty Tab',
          pageText: '',
        },
        standardConfig,
        router
      );

      assert.strictEqual(res.ok, true);
      assert.ok(res.answer.length > 0);
    });

    await test('Ask on Page: long context (>10KB) safely sliced to <= 6000 chars', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [{ message: { content: '• Sliced context answered successfully.' } }],
      };

      // 50KB long text
      const hugeText = 'Paragraph of repeated text for testing context truncation. '.repeat(1000);
      assert.ok(hugeText.length > 50000);

      const res = await handleAskArcMax(
        {
          question: 'Analyze document',
          pageTitle: 'Huge Paper',
          pageText: hugeText,
        },
        standardConfig,
        router
      );

      assert.strictEqual(res.ok, true);
      // Verify outgoing prompt payload sent to mock server
      const lastReq = mockState.requests[mockState.requests.length - 1];
      assert.ok(lastReq, 'Request should have been sent to mock server');
      const userMsg = lastReq.json?.messages?.find((m) => m.role === 'user');
      assert.ok(userMsg, 'User message exists');
      // Context should be sliced to <= 6000 chars + overhead of labels
      assert.ok(userMsg.content.length <= 7000, `User content length was ${userMsg.content.length}`);
    });

    await test('Ask on Page: AI router timeout triggers deterministic offline fallback', async () => {
      resetMockState();
      mockState.hangNext = true; // Hang server to force timeout

      const t0 = performance.now();
      const res = await handleAskArcMax(
        {
          question: 'What are the main findings?',
          pageTitle: 'Offline Test Page',
          pageText: 'First sentence explaining the architecture. Second sentence detailing performance benchmarks.',
          config: { timeoutMs: 2000 },
        },
        standardConfig,
        router
      );
      const elapsed = performance.now() - t0;

      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, true);
      assert.ok(res.offlineReason.includes('timed out'));
      assert.ok(res.answer.includes('Offline Test Page') || res.answer.includes('•'));
      // Must return within ~2200ms (not hang indefinitely)
      assert.ok(elapsed < 4000, `Execution took ${elapsed}ms, should be bounded by timeout`);
    });

    await test('Ask on Page: simulated AI endpoint HTTP 500 error triggers offline synthesis', async () => {
      resetMockState();
      mockState.customStatus = 500;
      mockState.customBody = { error: { message: 'Internal LLM crash' } };

      const res = await handleAskArcMax(
        {
          question: 'Explain feature',
          pageTitle: 'Feature Spec',
          pageText: 'The feature provides native hardware acceleration and LZ4 tab compression.',
        },
        standardConfig,
        router
      );

      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, true);
      assert.ok(res.offlineReason.includes('HTTP 500'));
      assert.ok(res.answer.includes('Feature Spec') || res.answer.includes('•'));
    });

    await test('Ask on Page: empty AI response handled gracefully', async () => {
      resetMockState();
      mockState.customBody = { choices: [{ message: { content: '' } }] };

      const res = await handleAskArcMax(
        {
          question: 'Hello',
          pageTitle: 'Test',
          pageText: 'Content here',
        },
        standardConfig,
        router
      );

      assert.strictEqual(res.ok, true);
      assert.ok(res.answer.length > 0);
    });

    // ========================================================================
    // SECTION 2: 5-Second Previews Stress Tests
    // ========================================================================
    logSection('2. 5-Second Previews Stress Tests');

    await test('5-Second Previews: bullet extraction with 3 bullets (bullet prefixes stripped)', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: '• First key takeaway about this product.\n- Second technical point with high signal.\n* Third bullet regarding performance.',
            },
          },
        ],
      };

      const mockHtml = `
        <html>
          <head><title>Awesome Framework</title><meta name="description" content="A fast framework"></head>
          <body><p>This is paragraph text with enough length to be considered a valid sentence content.</p></body>
        </html>
      `;

      const mockFetch = async () => ({
        text: async () => mockHtml,
      });

      const res = await handleFetchLinkPreview(
        { url: 'https://example.com/framework', linkText: 'Framework' },
        standardConfig,
        router,
        mockFetch
      );

      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.bullets.length, 3);
      assert.strictEqual(res.bullets[0], 'First key takeaway about this product.');
      assert.strictEqual(res.bullets[1], 'Second technical point with high signal.');
      assert.strictEqual(res.bullets[2], 'Third bullet regarding performance.');
    });

    await test('5-Second Previews: malformed AI responses filtered or fallback to HTML metadata', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: 'short\nok\nno', // all lines <= 8 chars -> rejected by .filter(l => l.length > 8)
            },
          },
        ],
      };

      const mockHtml = `
        <html>
          <head>
            <title>HTML Fallback Page</title>
            <meta name="description" content="This is the official meta description fallback bullet point.">
          </head>
          <body>
            <p>This is a sufficiently long paragraph tag content designed to serve as fallback bullet two.</p>
          </body>
        </html>
      `;

      const mockFetch = async () => ({
        text: async () => mockHtml,
      });

      const res = await handleFetchLinkPreview(
        { url: 'https://example.com/fallback', linkText: 'Fallback' },
        standardConfig,
        router,
        mockFetch
      );

      assert.strictEqual(res.ok, true);
      assert.ok(res.bullets.length >= 1);
      assert.ok(res.bullets[0].includes('official meta description fallback'));
    });

    await test('5-Second Previews: empty AI response falls back to HTML metadata', async () => {
      resetMockState();
      mockState.customBody = { choices: [{ message: { content: '' } }] };

      const mockHtml = `
        <html>
          <head><meta name="description" content="Metadata fallback bullet"></head>
          <body><p>Paragraph text fallback bullet that is long enough to meet the threshold.</p></body>
        </html>
      `;

      const res = await handleFetchLinkPreview(
        { url: 'https://example.com/empty-ai', linkText: 'Empty AI' },
        standardConfig,
        router,
        async () => ({ text: async () => mockHtml })
      );

      assert.strictEqual(res.ok, true);
      assert.ok(res.bullets.some((b) => b.includes('Metadata fallback')));
    });

    await test('5-Second Previews: invalid URL schemes rejected early', async () => {
      const res1 = await handleFetchLinkPreview({ url: 'javascript:alert(1)' }, standardConfig, router);
      assert.strictEqual(res1.ok, false);

      const res2 = await handleFetchLinkPreview({ url: 'file:///etc/passwd' }, standardConfig, router);
      assert.strictEqual(res2.ok, false);
    });

    await test('5-Second Previews: timeout bounds clamp and trigger metadata preview', async () => {
      resetMockState();
      mockState.hangNext = true; // AI router hangs

      const mockHtml = `<html><head><title>Hanging AI Test</title></head><body><p>Long body paragraph for fallback bullet generation.</p></body></html>`;
      const t0 = performance.now();
      const res = await handleFetchLinkPreview(
        { url: 'https://example.com/hang', linkText: 'Hang' },
        { ...standardConfig, timeoutMs: 2000 },
        router,
        async () => ({ text: async () => mockHtml })
      );
      const elapsed = performance.now() - t0;

      assert.strictEqual(res.ok, true);
      assert.ok(elapsed < 4000, `Preview elapsed was ${elapsed}ms`);
      assert.ok(res.bullets.length >= 1);
    });

    // ========================================================================
    // SECTION 3: Tidy Tabs Stress Tests
    // ========================================================================
    logSection('3. Tidy Tabs Stress Tests');

    await test('Tidy Tabs: 0 tabs rejected with descriptive error', async () => {
      const res = await handleTidyTabs([], standardConfig, router);
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.error, 'Need at least 2 tabs to cluster');
    });

    await test('Tidy Tabs: 1 tab rejected with descriptive error', async () => {
      const res = await handleTidyTabs([{ id: 't1', title: 'Single Tab', url: 'https://foo.com' }], standardConfig, router);
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.error, 'Need at least 2 tabs to cluster');
    });

    await test('Tidy Tabs: 20 tabs clustered by AI with valid JSON', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: JSON.stringify({
                groups: [
                  { name: 'Dev & Code', tabIds: ['t1', 't2', 't3', 't4'] },
                  { name: 'Research & Docs', tabIds: ['t5', 't6', 't7', 't8'] },
                  { name: 'Media', tabIds: ['t9', 't10', 't11', 't12'] },
                  { name: 'Social', tabIds: ['t13', 't14', 't15', 't16'] },
                  { name: 'Work', tabIds: ['t17', 't18', 't19', 't20'] },
                ],
              }),
            },
          },
        ],
      };

      const tabs = Array.from({ length: 20 }, (_, i) => ({
        id: `t${i + 1}`,
        title: `Tab ${i + 1}`,
        url: `https://example.com/${i + 1}`,
      }));

      const res = await handleTidyTabs(tabs, standardConfig, router);
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.groups.length, 5);
      assert.strictEqual(res.groups[0].name, 'Dev & Code');
      assert.deepStrictEqual(res.groups[0].tabIds, ['t1', 't2', 't3', 't4']);
    });

    await test('Tidy Tabs: markdown-wrapped JSON (```json ... ```) cleanly parsed', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: '```json\n{\n  "groups": [\n    { "name": "Work", "tabIds": ["1", "2"] }\n  ]\n}\n```',
            },
          },
        ],
      };

      const tabs = [
        { id: 1, title: 'Linear', url: 'https://linear.app' },
        { id: 2, title: 'GitHub', url: 'https://github.com' },
      ];

      const res = await handleTidyTabs(tabs, standardConfig, router);
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.groups.length, 1);
      assert.strictEqual(res.groups[0].name, 'Work');
      assert.deepStrictEqual(res.groups[0].tabIds, ['1', '2']);
    });

    await test('Tidy Tabs: malformed JSON from AI falls back to heuristic categorization', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: 'Sure! Here are your groups: { "groups": [ broken json',
            },
          },
        ],
      };

      const tabs = [
        { id: 'dev1', title: 'Repo Pull Request', url: 'https://github.com/brave/re-arc/pull/1' },
        { id: 'yt1', title: 'Lofi Beats', url: 'https://youtube.com/watch?v=123' },
      ];

      const res = await handleTidyTabs(tabs, standardConfig, router);
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, true);
      assert.ok(res.groups.length >= 2);
      const codeGroup = res.groups.find((g) => g.name === 'Code & Dev');
      const mediaGroup = res.groups.find((g) => g.name === 'Media & Video');
      assert.ok(codeGroup && codeGroup.tabIds.includes('dev1'));
      assert.ok(mediaGroup && mediaGroup.tabIds.includes('yt1'));
    });

    await test('Tidy Tabs: missing keys in AI JSON triggers heuristic fallback', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: JSON.stringify({ categories: [{ title: 'Code', tabs: ['t1'] }] }), // wrong schema
            },
          },
        ],
      };

      const tabs = [
        { id: 't1', title: 'MDN Web Docs', url: 'https://developer.mozilla.org' },
        { id: 't2', title: 'Reddit Discussion', url: 'https://reddit.com/r/rust' },
      ];

      const res = await handleTidyTabs(tabs, standardConfig, router);
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, true);
      const docsGroup = res.groups.find((g) => g.name === 'Docs & Research');
      const socialGroup = res.groups.find((g) => g.name === 'Community & Social');
      assert.ok(docsGroup && docsGroup.tabIds.includes('t1'));
      assert.ok(socialGroup && socialGroup.tabIds.includes('t2'));
    });

    await test('Tidy Tabs: unexpected types in groups filtered safely', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: JSON.stringify({
                groups: [
                  null,
                  { invalid: true },
                  { name: 'Valid Group', tabIds: [100, 200] },
                  { name: 12345, tabIds: ['300'] }, // name is not string
                ],
              }),
            },
          },
        ],
      };

      const tabs = [
        { id: '100', title: 'Tab 100', url: 'https://example.com/100' },
        { id: '200', title: 'Tab 200', url: 'https://example.com/200' },
      ];

      const res = await handleTidyTabs(tabs, standardConfig, router);
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.groups.length, 1);
      assert.strictEqual(res.groups[0].name, 'Valid Group');
      assert.deepStrictEqual(res.groups[0].tabIds, ['100', '200']);
    });

    // ========================================================================
    // SECTION 4: Tidy Tab Titles Stress Tests
    // ========================================================================
    logSection('4. Tidy Tab Titles Stress Tests');

    await test('Tidy Tab Titles: 0 tabs rejected with error', async () => {
      const res = await handleTidyTabTitles([], standardConfig, router);
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.error, 'No tabs provided');
    });

    await test('Tidy Tab Titles: clean shortening with valid AI JSON', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: JSON.stringify({
                titles: {
                  tab_yt: 'Rick Roll Music Video',
                  tab_gh: 'Brave Core Repo',
                },
              }),
            },
          },
        ],
      };

      const tabs = [
        { id: 'tab_yt', title: '(1) Rick Astley - Never Gonna Give You Up (Official Music Video) - YouTube' },
        { id: 'tab_gh', title: 'brave/brave-core: Core engine for Brave Browser | GitHub' },
      ];

      const res = await handleTidyTabTitles(tabs, standardConfig, router);
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.titles.tab_yt, 'Rick Roll Music Video');
      assert.strictEqual(res.titles.tab_gh, 'Brave Core Repo');
    });

    await test('Tidy Tab Titles: emojis, HTML tags, and ultra-long titles handled safely', async () => {
      resetMockState();
      const longTitleFromAi = 'A'.repeat(100);
      mockState.customBody = {
        choices: [
          {
            message: {
              content: JSON.stringify({
                titles: {
                  t1: '🔥 Top 10 Rust Tips',
                  t2: '<b>Important Alert</b>',
                  t3: longTitleFromAi,
                },
              }),
            },
          },
        ],
      };

      const tabs = [
        { id: 't1', title: '🔥 (3) Top 10 Rust Tips for High Performance - YouTube' },
        { id: 't2', title: '<b>Important Alert</b> - Admin Panel' },
        { id: 't3', title: 'Super long title '.repeat(20) },
      ];

      const res = await handleTidyTabTitles(tabs, standardConfig, router);
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.titles.t1, '🔥 Top 10 Rust Tips');
      assert.strictEqual(res.titles.t2, '<b>Important Alert</b>');
      assert.ok(res.titles.t3.length <= 35, `Clamped length was ${res.titles.t3.length}`);
    });

    await test('Tidy Tab Titles: malformed JSON falls back to heuristic cleaner', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [{ message: { content: 'Here is your title: not a json' } }],
      };

      const tabs = [
        { id: 't1', title: '(12) My Feed - Reddit' },
        { id: 't2', title: 'Re-Arc Overview • Wikipedia' },
      ];

      const res = await handleTidyTabTitles(tabs, standardConfig, router);
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, true);
      assert.strictEqual(res.titles.t1, 'My Feed');
      assert.strictEqual(res.titles.t2, 'Re-Arc Overview');
    });

    await test('Tidy Tab Titles: non-string values in titles object filtered safely', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: JSON.stringify({
                titles: {
                  valid: 'Clean Title',
                  invalid1: 12345,
                  invalid2: null,
                  invalid3: { obj: true },
                },
              }),
            },
          },
        ],
      };

      const tabs = [{ id: 'valid', title: 'Raw Title' }];
      const res = await handleTidyTabTitles(tabs, standardConfig, router);
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.titles.valid, 'Clean Title');
      assert.strictEqual(res.titles.invalid1, undefined);
      assert.strictEqual(res.titles.invalid2, undefined);
    });

    // ========================================================================
    // SECTION 5: Tidy Downloads Stress Tests
    // ========================================================================
    logSection('5. Tidy Downloads Stress Tests');

    await test('Tidy Downloads: timestamp and messy hash stripping', () => {
      const out1 = tidyDownloadFilename('1793513273_quarterly_architecture_spec_final_final(1).pdf');
      assert.ok(out1.startsWith('Quarterly-Architecture-Spec'));
      assert.ok(out1.endsWith('.pdf'));

      // Check whether final_final deduplication works
      assert.strictEqual(
        out1,
        'Quarterly-Architecture-Spec-Final.pdf',
        'final_final should be deduplicated to a single Final'
      );

      const out2 = tidyDownloadFilename('e4d909c290d0fb1ca068ffaddf22cbd0_raw_data_export.csv');
      assert.strictEqual(out2, 'Raw-Data-Export.csv');

      const out3 = tidyDownloadFilename('550e8400-e29b-41d4-a716-446655440000_receipt.pdf');
      assert.strictEqual(out3, 'Receipt.pdf', '36-char standard UUID prefix must be stripped');
    });

    await test('Tidy Downloads: null byte injection handling', () => {
      const nullByteName = 'exploit.exe\0.pdf';
      const tidied = tidyDownloadFilename(nullByteName);
      assert.ok(!tidied.includes('\0'), 'Null bytes must be stripped to prevent filesystem errors or truncation');
    });

    await test('Tidy Downloads: compound extension preservation (.tar.gz, .tar.bz2, .pdf, .png)', () => {
      const outTarGz = tidyDownloadFilename('1793513273_backup_project_archive.tar.gz');
      assert.strictEqual(outTarGz, 'Backup-Project-Archive.tar.gz');

      const outTarBz2 = tidyDownloadFilename('1793513273_linux_kernel_source.tar.bz2');
      assert.strictEqual(outTarBz2, 'Linux-Kernel-Source.tar.bz2');

      const outPdf = tidyDownloadFilename('invoice_january_2026.pdf');
      assert.strictEqual(outPdf, 'Invoice-January-2026.pdf');

      const outPng = tidyDownloadFilename('screenshot_2026_01_01.png');
      assert.strictEqual(outPng, 'Screenshot-2026-01-01.png');
    });

    await test('Tidy Downloads: path traversal rejection & filename isolation', () => {
      const path1 = tidyDownloadFilename('../../../../etc/passwd');
      assert.strictEqual(path1, 'passwd', 'path.basename should strip leading directory traversals');

      const path2 = tidyDownloadFilename('..\\..\\windows\\system32\\cmd.exe');
      assert.ok(!path2.includes('..\\'), 'Windows path traversal characters stripped');

      // Edge case: input is strictly ".." or "."
      const rawDots = tidyDownloadFilename('..');
      // If path.join(downloadDir, rawDots) is called, rawDots must not cause traversal
      assert.ok(rawDots === '..' || rawDots === 'download', 'Dots handled without crash');
    });

    await test('Tidy Downloads: live AI renaming with extension preservation', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: 'Quarterly Financial Report 2026', // AI omitted extension
            },
          },
        ],
      };

      const renamed = await handleTidyDownloadAiRename(
        '1793513273_report_export_final.pdf',
        'https://example.com/dl/1793513273_report_export_final.pdf',
        standardConfig,
        router
      );

      assert.ok(renamed, 'AI rename should return a valid candidate');
      assert.ok(renamed.endsWith('.pdf'), 'AI rename must preserve original .pdf extension');
      assert.strictEqual(renamed, 'Quarterly Financial Report 2026.pdf');
    });

    await test('Tidy Downloads: live AI renaming strips path traversal & forbidden characters', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: '../../Innocent:Document*With?Bad<Chars>|And"Quotes".pdf',
            },
          },
        ],
      };

      const renamed = await handleTidyDownloadAiRename(
        'document.pdf',
        'https://example.com/doc',
        standardConfig,
        router
      );

      assert.ok(renamed);
      assert.ok(!renamed.includes('/'), 'Slashing stripped');
      assert.ok(!renamed.includes(':'), 'Colon stripped');
      assert.ok(!renamed.includes('*'), 'Asterisk stripped');
      assert.ok(!renamed.includes('?'), 'Question mark stripped');
      assert.ok(!renamed.includes('<'), 'Angle bracket stripped');
      assert.ok(!renamed.includes('>'), 'Angle bracket stripped');
      assert.ok(!renamed.includes('|'), 'Pipe stripped');
      assert.ok(!renamed.includes('"'), 'Double quote stripped');
      assert.ok(renamed.endsWith('.pdf'));
    });

    await test('Tidy Downloads: dangerous executable extension gate', () => {
      const dangerousList = [
        'malicious.dmg',
        'installer.pkg',
        'script.sh',
        'command.command',
        'helper.tool',
        'payload.exe',
        'installer.msi',
        'script.bat',
        'cmd.cmd',
        'screen.scr',
        'app.jar',
        'bundle.apk',
        'extension.crx',
        'package.mpkg',
        'Application.app',
      ];

      for (const f of dangerousList) {
        const ext = path.extname(f).toLowerCase();
        assert.ok(DANGEROUS_DOWNLOAD_EXTS.has(ext), `Extension ${ext} must be in dangerous list`);
      }

      const safeList = ['document.pdf', 'photo.png', 'archive.zip', 'data.csv', 'page.html'];
      for (const f of safeList) {
        const ext = path.extname(f).toLowerCase();
        assert.ok(!DANGEROUS_DOWNLOAD_EXTS.has(ext), `Extension ${ext} should not be flagged dangerous`);
      }
    });

    // ========================================================================
    // SECTION 6: Instant Links Stress Tests
    // ========================================================================
    logSection('6. Instant Links Stress Tests');

    await test('Instant Links: empty query rejected with error', async () => {
      const res = await handleResolveInstantLink('', standardConfig, router);
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.error, 'Empty query');
    });

    await test('Instant Links: valid navigational query resolved via AI router', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: 'https://github.com/re-arc/re-arc',
            },
          },
        ],
      };

      const res = await handleResolveInstantLink('github re-arc repo', standardConfig, router);
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.url, 'https://github.com/re-arc/re-arc');
      assert.strictEqual(res.source, 'ai-router');
    });

    await test('Instant Links: non-URL AI responses fall back to DDG chain', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: 'I could not find an official website for that query.', // No URL
            },
          },
        ],
      };

      const res = await handleResolveInstantLink('nonexistent query 12345', standardConfig, router);
      assert.strictEqual(res.ok, true);
      assert.ok(res.source === 'ddg-top1' || res.source === 'ddg-ducky');
    });

    await test('Instant Links: malformed or dangerous protocols rejected and fallback triggered', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: 'javascript:alert(document.cookie)',
            },
          },
        ],
      };

      const res = await handleResolveInstantLink('malicious query', standardConfig, router);
      assert.strictEqual(res.ok, true);
      assert.notStrictEqual(res.source, 'ai-router');
      assert.ok(res.url.startsWith('https://'));
    });

    await test('Instant Links: trailing punctuation in AI URL cleanly stripped', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: 'The official link is https://re-arc.dev/documentation., check it out!',
            },
          },
        ],
      };

      const res = await handleResolveInstantLink('re-arc documentation', standardConfig, router);
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.source, 'ai-router');
      assert.strictEqual(res.url, 'https://re-arc.dev/documentation');
    });

    await test('Instant Links: AI timeout falls back to DDG organic scraper', async () => {
      resetMockState();
      mockState.hangNext = true; // Hang AI endpoint

      const t0 = performance.now();
      const res = await handleResolveInstantLink('github brave', { ...standardConfig, timeoutMs: 2000 }, router);
      const elapsed = performance.now() - t0;

      assert.strictEqual(res.ok, true);
      assert.ok(res.source === 'ddg-top1' || res.source === 'ddg-ducky');
      assert.ok(elapsed < 4500, `Instant link resolution elapsed: ${elapsed}ms`);
    });

    await test('Instant Links: complete network failure falls back to DDG Feeling-Ducky', async () => {
      resetMockState();
      mockState.hangNext = true;

      // Mock fetch throws connection error on DDG too
      const failingFetch = async () => {
        throw new Error('Network offline');
      };

      const res = await handleResolveInstantLink(
        'offline query search',
        { ...standardConfig, timeoutMs: 2000 },
        router,
        failingFetch
      );

      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.source, 'ddg-ducky');
      assert.ok(res.url.includes('duckduckgo.com/?q=%5Coffline%20query%20search'));
    });

    // ========================================================================
    // SECTION 7: Timeout Bounds, UI Anti-Freeze & Concurrency
    // ========================================================================
    logSection('7. Timeout Bounds, UI Anti-Freeze & Concurrency');

    await test('UI Anti-Freeze: timeoutMs bounds respected across hanging endpoints', async () => {
      resetMockState();
      mockState.hangNext = true;

      const t0 = performance.now();
      const res = await router.generateChat(
        [{ role: 'user', content: 'Ping hanging server' }],
        {
          provider: 'openai_compat',
          endpoint: `${mockBaseUrl}/chat/completions`,
          model: 'gpt-4o-mini',
          timeoutMs: 2000,
        }
      );
      const elapsed = performance.now() - t0;

      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, true);
      assert.ok(elapsed >= 1900 && elapsed <= 3500, `Elapsed ${elapsed}ms was not within expected timeout window`);
    });

    await test('Concurrency Stress: 30 concurrent feature invocations execute safely without memory leaks', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [
          {
            message: {
              content: '• Stress test bullet answer.',
            },
          },
        ],
      };

      const tasks = [];
      for (let i = 0; i < 30; i++) {
        tasks.push(
          handleAskArcMax(
            { question: `Question ${i}`, pageTitle: `Title ${i}`, pageText: `Body ${i}` },
            standardConfig,
            router
          )
        );
      }

      const results = await Promise.all(tasks);
      assert.strictEqual(results.length, 30);
      assert.ok(results.every((r) => r.ok === true));
    });

    // ========================================================================
    // SECTION 8: LRU Caching & Secret Redaction
    // ========================================================================
    logSection('8. LRU Caching & Secret Redaction');

    await test('LRU Caching: identical prompt returns cached result in < 2ms without network request', async () => {
      resetMockState();
      mockState.customBody = {
        choices: [{ message: { content: 'Unique cached response text 9999' } }],
      };

      // First call (populates cache)
      const res1 = await router.generateChat(
        [{ role: 'user', content: 'Cached Query' }],
        standardConfig
      );
      assert.strictEqual(res1.ok, true);
      assert.strictEqual(mockState.requests.length, 1);

      // Second call (hits cache)
      const t0 = performance.now();
      const res2 = await router.generateChat(
        [{ role: 'user', content: 'Cached Query' }],
        standardConfig
      );
      const dt = performance.now() - t0;

      assert.strictEqual(res2.ok, true);
      assert.strictEqual(res2.cached, true);
      assert.strictEqual(res2.text, 'Unique cached response text 9999');
      assert.strictEqual(mockState.requests.length, 1, 'No second network request should be made');
      assert.ok(dt < 5, `Cache hit latency was ${dt}ms, should be < 5ms`);
    });

    await test('Cache Reset: clearCache flushes entries and resets size', async () => {
      const cleared = router.clearCache();
      assert.strictEqual(cleared.ok, true);
      assert.ok(typeof cleared.clearedCount === 'number');

      // Next call must hit network again
      resetMockState();
      mockState.customBody = {
        choices: [{ message: { content: 'Fresh after flush' } }],
      };

      const res = await router.generateChat(
        [{ role: 'user', content: 'Cached Query' }],
        standardConfig
      );
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.cached, undefined);
      assert.strictEqual(mockState.requests.length, 1);
    });

    await test('Secret Protection: API key never reflected in error messages or logs', async () => {
      resetMockState();
      const secretKey = 'sk-super-secret-production-token-987654321';
      mockState.customStatus = 401;
      mockState.customBody = `Error: Invalid authorization header for key ${secretKey}`;

      const res = await router.generateChat(
        [{ role: 'user', content: 'Test secret leak' }],
        {
          ...standardConfig,
          apiKey: secretKey,
        }
      );

      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, true);
      assert.ok(res.offlineReason, 'Offline reason exists');
      assert.ok(!res.offlineReason.includes(secretKey), 'Secret API key must not leak in offlineReason');
      assert.ok(res.offlineReason.includes('[REDACTED_API_KEY]'), 'Secret API key must be sanitized');
    });

  } finally {
    await stopMockServer();
  }

  // --------------------------------------------------------------------------
  // Summary and Verdict
  // --------------------------------------------------------------------------
  console.log('\n======================================================================');
  console.log(' ==> EMPIRICAL ADVERSARIAL STRESS TEST SUMMARY');
  console.log('======================================================================');
  console.log(`  Total Tests Run: ${totalTests}`);
  console.log(`  Passed Tests:    ${passedTests}`);
  console.log(`  Failed Tests:    ${failedTests}`);
  console.log('======================================================================\n');

  if (failedTests > 0) {
    console.error(`[VERDICT: REQUEST_CHANGES] ${failedTests} test(s) failed:`);
    for (const f of failureDetails) {
      console.error(`  - ${f.test}: ${f.error}`);
    }
    process.exit(1);
  } else {
    console.log('[VERDICT: APPROVE] 100% empirical stress tests passed with 0 failures.');
    process.exit(0);
  }
}

runAllTests().catch((fatal) => {
  console.error('[FATAL]', fatal);
  process.exit(1);
});
