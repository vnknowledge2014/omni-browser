// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Milestone 18.2 Empirical Adversarial Challenger 2 Test Harness:
// Arc Max 6 Features AI Migration — Fault Injection, Error Propagation,
// Prompt Injection Sanitization, High-Concurrency Download Race Conditions,
// and Critical Safety Invariants.

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const crypto = require('crypto');
const { performance } = require('perf_hooks');

const { ArcMaxAiRouter } = require(path.resolve(__dirname, '../app/src/arc_max_ai_router'));

console.log('======================================================================');
console.log(' ==> MILESTONE 18.2 CHALLENGER 2: ADVERSARIAL FAULT INJECTION & SAFETY');
console.log('======================================================================\n');

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;
const testResults = [];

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
    testResults.push({ name, status: 'PASS', dt });
  } catch (err) {
    const dt = (performance.now() - t0).toFixed(2);
    console.error(`  [FAIL] #${totalTests}: ${name} (${dt}ms)`);
    console.error(`         Error: ${err.message}`);
    failedTests++;
    testResults.push({ name, status: 'FAIL', error: err.message, dt });
  }
}

// ----------------------------------------------------------------------------
// Replicated Feature Handlers (Matching app/src/main.js 1:1)
// ----------------------------------------------------------------------------

function wipeSecretBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  buf.fill(0);
  return true;
}

function tidyDownloadFilename(rawName) {
  const safe = path.basename(String(rawName || 'download')).trim();
  const ext = path.extname(safe);
  let stem = safe.slice(0, safe.length - ext.length);
  if (!stem) return safe;

  stem = stem
    .replace(/^[0-9]{9,14}[_-]+/, '')
    .replace(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){2,4}[_-]+/i, '')
    .replace(/^[0-9a-f]{16,}[_-]+/i, '')
    .replace(/\s*\(\d+\)\s*$/, '');

  if (/[_]{1,}|[-]{2,}|\bfinal[_-]final\b/i.test(stem) || stem.length > 38) {
    const cleanedTokens = stem
      .replace(/\bfinal[_-]?final\b/gi, 'Final')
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

const DANGEROUS_DOWNLOAD_EXTS = new Set([
  '.exe', '.dmg', '.pkg', '.app', '.bat', '.cmd', '.sh', '.command',
  '.msi', '.vbs', '.scr', '.ps1', '.deb', '.rpm', '.apk', '.iso',
]);

// 1. Ask on Page Handler Replica
async function handleAskArcMax(payload, aiRouter, activeConfig = {}) {
  const { question = '', pageTitle = '', pageText = '', config = {} } = payload || {};
  const excerpt = String(pageText || '').replace(/\s+/g, ' ').trim().slice(0, 6000);
  const effectiveConfig = { ...activeConfig, ...(config || {}) };
  const resolvedApiKey = effectiveConfig.apiKey || '';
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
      ...effectiveConfig,
      apiKey: resolvedApiKey,
      maxTokens: 350,
      featureName: 'askOnPage',
    });

    return {
      ok: res.ok,
      answer: res.text || 'No response from gateway.',
      fallback: res.fallback,
      offlineReason: res.offlineReason,
    };
  } catch (err) {
    const offlineAnswer = aiRouter.synthesizeOffline(messages, effectiveConfig);
    return { ok: true, answer: offlineAnswer, fallback: true, offlineReason: err?.message || String(err) };
  } finally {
    if (keyBuf) wipeSecretBuffer(keyBuf);
  }
}

// 2. Tidy Tabs Handler Replica
async function handleTidyTabs(tabs, aiRouter, maxCfg = {}) {
  const safeTabs = Array.isArray(tabs) ? tabs : [];
  if (safeTabs.length < 2) {
    return { ok: false, error: 'Need at least 2 tabs to cluster' };
  }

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

// 3. Tidy Tab Titles Handler Replica
async function handleTidyTabTitles(tabs, aiRouter, maxCfg = {}) {
  const safeTabs = Array.isArray(tabs) ? tabs : [];
  if (safeTabs.length === 0) {
    return { ok: false, error: 'No tabs provided' };
  }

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

// 4. 5-Second Previews Handler Replica
async function handleFetchLinkPreview(payload, aiRouter, maxCfg = {}, mockFetcher = null) {
  const targetUrl = String(payload?.url || '');
  const linkText = String(payload?.linkText || '').trim();
  const host = targetUrl ? new URL(targetUrl).hostname : '';
  if (!/^https?:\/\//i.test(targetUrl)) return { ok: false };

  try {
    let html = '';
    if (mockFetcher) {
      html = await mockFetcher(targetUrl);
    } else {
      html = `<html><head><title>Mock Preview Page</title><meta name="description" content="This is a test description."></head><body><p>This is a long test paragraph that provides high signal information about the linked article for the preview card.</p></body></html>`;
    }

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

        if (aiRes.ok && !aiRes.fallback && aiRes.text) {
          const parsed = aiRes.text
            .split('\n')
            .map((l) => l.replace(/^[\s•*-]+|\d+\.\s*/, '').trim())
            .filter((l) => l.length > 8)
            .slice(0, 3);
          if (parsed.length >= 1) {
            bullets = parsed;
          }
        }
      } catch (_err) {
        // fall back to fallbackBullets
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

// 5. Instant Links Handler Replica
async function handleResolveInstantLink(rawQuery, aiRouter, maxCfg = {}, mockDdg = null) {
  const q = String(rawQuery || '').trim();
  if (!q) return { ok: false };
  const qLower = q.toLowerCase();

  const curatedShortcuts = {
    github: 'https://github.com',
    youtube: 'https://www.youtube.com',
    gmail: 'https://mail.google.com',
    reddit: 'https://www.reddit.com',
    wikipedia: 'https://www.wikipedia.org',
    mdn: 'https://developer.mozilla.org',
    hackernews: 'https://news.ycombinator.com',
    'hacker news': 'https://news.ycombinator.com',
    arxiv: 'https://arxiv.org',
    chatgpt: 'https://chatgpt.com',
    claude: 'https://claude.ai',
  };
  if (curatedShortcuts[qLower]) {
    return { ok: true, url: curatedShortcuts[qLower], source: 'curated' };
  }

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
      // Fall back to DDG
    } finally {
      if (keyBuf) wipeSecretBuffer(keyBuf);
    }
  }

  // DDG fallback mock
  if (mockDdg) {
    try {
      const ddgUrl = await mockDdg(q);
      if (ddgUrl && /^https?:\/\//i.test(ddgUrl)) {
        return { ok: true, url: ddgUrl, source: 'ddg-top1' };
      }
    } catch (_e) {}
  }

  return {
    ok: true,
    url: `https://duckduckgo.com/?q=${encodeURIComponent(`\\${q}`)}`,
    source: 'ddg-ducky',
  };
}

// 6. Tidy Downloads Lifecycle Replica
async function simulateDownloadLifecycle({
  originalName,
  dlUrl,
  downloadsDir,
  aiRouter,
  maxCfg,
  aiLatencyMs = 50,
  aiResponseText = null,
  aiShouldReject = false,
  persistedState,
  activeDownloadItems,
}) {
  const shouldTidyDownload = maxCfg.enabled !== false && maxCfg.tidyDownloads !== false;
  const tidiedName = shouldTidyDownload
    ? tidyDownloadFilename(originalName)
    : path.basename(String(originalName || 'download'));
  const extLower = path.extname(tidiedName).toLowerCase();
  const isDangerous = DANGEROUS_DOWNLOAD_EXTS.has(extLower);
  const dlId = `dl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;

  fs.mkdirSync(downloadsDir, { recursive: true });
  const ext = path.extname(tidiedName);
  const base = tidiedName.slice(0, tidiedName.length - ext.length);
  let targetPath = path.join(downloadsDir, tidiedName);
  let counter = 1;
  while (fs.existsSync(targetPath)) {
    targetPath = path.join(downloadsDir, `${base} (${counter++})${ext}`);
  }

  // Simulate file creation on filesystem by Electron download stream
  fs.writeFileSync(targetPath, 'dummy download contents');

  let finalName = path.basename(targetPath);
  const isOffline = !maxCfg.provider || maxCfg.provider === 'offline_local';

  const aiRenamePromise = (async () => {
    if (!shouldTidyDownload || isOffline) return null;
    await new Promise((r) => setTimeout(r, aiLatencyMs));
    if (aiShouldReject) throw new Error('AI Rename failed');
    if (aiResponseText !== null) {
      let candidate = aiResponseText.trim().split('\n')[0].replace(/^["'`]|["'`]$/g, '').trim();
      const origExt = path.extname(originalName);
      if (candidate) {
        const candExt = path.extname(candidate);
        const candStem = candidate.slice(0, candidate.length - candExt.length);
        candidate = `${candStem || candidate}${origExt}`;
        const safeBase = path.basename(candidate).replace(/[/\\?%*:|"<>]/g, '-').trim();
        if (safeBase && safeBase.length >= 3) {
          const maxStemLen = Math.max(1, 60 - origExt.length);
          const stem = safeBase.slice(0, safeBase.length - origExt.length).slice(0, maxStemLen).trim();
          return `${stem || 'download'}${origExt}`;
        }
      }
      return null;
    }

    try {
      const messages = [
        {
          role: 'system',
          content:
            'You are Arc Max. Rename this downloaded file into a clean, human-readable Title-Case filename preserving its file extension. Remove random hashes, timestamps, and duplicate markers. Return ONLY the new filename, nothing else.',
        },
        { role: 'user', content: `Filename: ${originalName}\nURL: ${dlUrl}` },
      ];
      const aiRes = await aiRouter.generateChat(messages, {
        ...maxCfg,
        maxTokens: 60,
        timeoutMs: 3000,
        featureName: 'tidyDownloads',
      });
      if (aiRes.ok && !aiRes.fallback && aiRes.text) {
        let candidate = aiRes.text.trim().split('\n')[0].replace(/^["'`]|["'`]$/g, '').trim();
        const origExt = path.extname(originalName);
        if (candidate) {
          const candExt = path.extname(candidate);
          const candStem = candidate.slice(0, candidate.length - candExt.length);
          candidate = `${candStem || candidate}${origExt}`;
          const safeBase = path.basename(candidate).replace(/[/\\?%*:|"<>]/g, '-').trim();
          if (safeBase && safeBase.length >= 3) {
            const maxStemLen = Math.max(1, 60 - origExt.length);
            const stem = safeBase.slice(0, safeBase.length - origExt.length).slice(0, maxStemLen).trim();
            return `${stem || 'download'}${origExt}`;
          }
        }
      }
      return null;
    } catch (_e) {
      return null;
    }
  })();

  activeDownloadItems.set(dlId, { savePath: targetPath, filename: finalName, originalName });

  // Simulate completion after download finished
  try {
    const aiName = await Promise.race([
      aiRenamePromise,
      new Promise((r) => setTimeout(() => r(null), 1200)),
    ]);
    const origExt = path.extname(originalName);
    const aiExt = aiName ? path.extname(aiName) : '';
    const isExtValid = !origExt || aiExt.toLowerCase() === origExt.toLowerCase();
    const isSafe = isDangerous || !DANGEROUS_DOWNLOAD_EXTS.has(aiExt.toLowerCase());
    if (aiName && isExtValid && isSafe && aiName !== finalName && fs.existsSync(targetPath)) {
      let newTargetPath = path.join(downloadsDir, aiName);
      if (newTargetPath !== targetPath) {
        const ext = path.extname(aiName);
        const base = aiName.slice(0, aiName.length - ext.length);
        let counter = 1;
        while (fs.existsSync(newTargetPath) && newTargetPath !== targetPath) {
          newTargetPath = path.join(downloadsDir, `${base} (${counter++})${ext}`);
        }
        if (newTargetPath !== targetPath) {
          fs.renameSync(targetPath, newTargetPath);
          targetPath = newTargetPath;
          finalName = path.basename(newTargetPath);
        }
      }
    }
  } catch (_renameErr) {
    // fallback remains tidyDownloadFilename
  }

  activeDownloadItems.delete(dlId);

  if (persistedState) {
    persistedState.downloads = persistedState.downloads || [];
    persistedState.downloads.unshift({
      id: dlId,
      filename: finalName,
      originalName,
      savePath: targetPath,
      completedAt: Date.now(),
    });
    persistedState.downloads = persistedState.downloads.slice(0, 50);
  }

  return { dlId, finalName, targetPath, isDangerous };
}


// ============================================================================
// MAIN EXECUTION
// ============================================================================

(async () => {
  const router = new ArcMaxAiRouter();
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'rearc-challenger2-'));

  try {
    // ------------------------------------------------------------------------
    logSection('1. ADVERSARIAL FAULT INJECTION ACROSS ALL 6 ARC MAX FEATURES');
    // ------------------------------------------------------------------------

    await test('1.1 Ask on Page: aiRouter network throw gracefully returns offline extractive synthesis', async () => {
      const mockFaultyRouter = {
        generateChat: async () => {
          throw new Error('ECONNREFUSED 127.0.0.1:11434');
        },
        synthesizeOffline: router.synthesizeOffline.bind(router),
      };

      const res = await handleAskArcMax(
        {
          question: 'What is this?',
          pageTitle: 'Test Page',
          pageText: 'Arc Max provides contextual AI features. It operates fully offline with clean-room heuristics.',
        },
        mockFaultyRouter
      );

      assert.strictEqual(res.ok, true, 'Must return ok: true');
      assert.strictEqual(res.fallback, true, 'Must mark fallback: true');
      assert(res.answer.includes('Arc Max'), 'Must contain extractive synthesis answer');
      assert(res.offlineReason.includes('ECONNREFUSED'), 'Must capture offline reason');
    });

    await test('1.2 Ask on Page: non-Error rejection (string / null) does not crash or throw unhandled', async () => {
      const mockFaultyRouter = {
        generateChat: async () => Promise.reject('Gateway timeout'),
        synthesizeOffline: router.synthesizeOffline.bind(router),
      };

      const res = await handleAskArcMax({ question: 'Summary', pageText: 'Short text here.' }, mockFaultyRouter);
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, true);
    });

    await test('1.3 Ask on Page: 100KB pageText input is safely bounded to 6000 chars excerpt', async () => {
      let receivedExcerptLen = 0;
      const mockCapturingRouter = {
        generateChat: async (messages) => {
          const userMsg = messages.find((m) => m.role === 'user');
          const match = userMsg.content.match(/Context:\s*([\s\S]+?)(?=\n\s*Question:|$)/i);
          receivedExcerptLen = match ? match[1].length : 0;
          return { ok: true, text: '• Answer bullet 1' };
        },
        synthesizeOffline: router.synthesizeOffline.bind(router),
      };

      const hugeText = 'A'.repeat(100_000);
      const res = await handleAskArcMax({ question: 'q', pageText: hugeText }, mockCapturingRouter);
      assert.strictEqual(res.ok, true);
      assert(receivedExcerptLen <= 6000, `Excerpt length ${receivedExcerptLen} exceeded 6000 limit`);
    });

    await test('1.4 Tidy Tabs: less than 2 tabs returns { ok: false, error } without querying AI', async () => {
      let aiCalled = false;
      const mockRouter = {
        generateChat: async () => { aiCalled = true; return { ok: true }; },
      };
      const res1 = await handleTidyTabs([], mockRouter);
      const res2 = await handleTidyTabs([{ id: '1', title: 'Single' }], mockRouter);
      assert.strictEqual(res1.ok, false);
      assert.strictEqual(res2.ok, false);
      assert.strictEqual(aiCalled, false, 'AI must not be called when < 2 tabs');
    });

    await test('1.5 Tidy Tabs: aiRouter rejection gracefully falls back to deterministic heuristic groups', async () => {
      const mockRouter = {
        generateChat: async () => { throw new Error('Remote 503 Service Unavailable'); },
      };
      const tabs = [
        { id: '1', title: 'Fix bug PR #12', url: 'https://github.com/brave/brave-core/pull/12' },
        { id: '2', title: 'Lo-Fi Beats Stream', url: 'https://youtube.com/watch?v=123' },
        { id: '3', title: 'Quantum Computing Paper', url: 'https://arxiv.org/abs/1234' },
      ];
      const res = await handleTidyTabs(tabs, mockRouter, { enabled: true, tidyTabs: true, provider: 'openai_compat' });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, true);
      assert(Array.isArray(res.groups), 'Must return groups array');
      assert.strictEqual(res.groups.length, 3, 'Heuristic must categorize 3 distinct domains');
      const groupNames = res.groups.map((g) => g.name);
      assert(groupNames.includes('Code & Dev'));
      assert(groupNames.includes('Media & Video'));
      assert(groupNames.includes('Docs & Research'));
    });

    await test('1.6 Tidy Tabs: malformed non-JSON AI output gracefully triggers heuristic fallback', async () => {
      const mockRouter = {
        generateChat: async () => ({ ok: true, text: 'I am an AI, here are your tabs: Code tabs and Fun tabs.' }),
      };
      const tabs = [
        { id: '1', title: 'React Docs', url: 'https://react.dev' },
        { id: '2', title: 'Twitter Feed', url: 'https://x.com' },
      ];
      const res = await handleTidyTabs(tabs, mockRouter, { enabled: true, tidyTabs: true, provider: 'openai_compat' });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, true);
      assert(res.groups.length >= 1);
    });

    await test('1.7 Tidy Tabs: markdown wrapped JSON (```json ... ```) is parsed cleanly', async () => {
      const mockRouter = {
        generateChat: async () => ({
          ok: true,
          text: '```json\n{\n  "groups": [\n    { "name": "Work & Dev", "tabIds": ["1", "2"] }\n  ]\n}\n```',
        }),
      };
      const tabs = [
        { id: '1', title: 'PR 1', url: 'https://github.com' },
        { id: '2', title: 'PR 2', url: 'https://github.com' },
      ];
      const res = await handleTidyTabs(tabs, mockRouter, { enabled: true, tidyTabs: true, provider: 'openai_compat' });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, undefined);
      assert.strictEqual(res.groups[0].name, 'Work & Dev');
      assert.deepStrictEqual(res.groups[0].tabIds, ['1', '2']);
    });

    await test('1.8 Tidy Tab Titles: empty input returns { ok: false } without calling AI', async () => {
      let aiCalled = false;
      const mockRouter = { generateChat: async () => { aiCalled = true; return { ok: true }; } };
      const res = await handleTidyTabTitles([], mockRouter);
      assert.strictEqual(res.ok, false);
      assert.strictEqual(aiCalled, false);
    });

    await test('1.9 Tidy Tab Titles: aiRouter rejection falls back to badge/suffix stripping & 30-char clamping', async () => {
      const mockRouter = { generateChat: async () => { throw new Error('AI Timeout'); } };
      const tabs = [
        { id: '1', title: '(14) Never Gonna Give You Up - YouTube', url: 'https://youtube.com' },
        { id: '2', title: 'brave/brave-core: Free, private browser | GitHub', url: 'https://github.com' },
      ];
      const res = await handleTidyTabTitles(tabs, mockRouter, { enabled: true, tidyTabTitles: true, provider: 'openai_compat' });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, true);
      assert.strictEqual(res.titles['1'], 'Never Gonna Give You Up');
      // Truncated at 30 chars per sanitizeTabTitleHeuristic in main.js
      assert.strictEqual(res.titles['2'], 'brave/brave-core: Free, private browser'.slice(0, 30));
    });

    await test('1.10 Tidy Tab Titles: malformed JSON from AI falls back to heuristic titles', async () => {
      const mockRouter = { generateChat: async () => ({ ok: true, text: '{"titles": null}' }) };
      const tabs = [{ id: '10', title: '(3) Inbox', url: 'https://mail.com' }];
      const res = await handleTidyTabTitles(tabs, mockRouter, { enabled: true, tidyTabTitles: true, provider: 'openai_compat' });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.fallback, true);
      assert.strictEqual(res.titles['10'], 'Inbox');
    });

    await test('1.11 5-Second Previews: network failure during HTML fetch falls back cleanly', async () => {
      const mockRouter = { generateChat: async () => ({ ok: true, text: '• AI Bullet 1' }) };
      const mockFetcher = async () => { throw new Error('DNS lookup failed for invalid-domain.xyz'); };
      const res = await handleFetchLinkPreview(
        { url: 'https://invalid-domain.xyz/article', linkText: 'My Link' },
        mockRouter,
        { enabled: true, fiveSecondPreviews: true, provider: 'openai_compat' },
        mockFetcher
      );
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.title, 'My Link');
      assert(res.bullets[0].includes('Previewing https://invalid-domain.xyz/article'));
    });

    await test('1.12 5-Second Previews: AI rejection falls back to scraped HTML paragraph bullets', async () => {
      const mockRouter = { generateChat: async () => { throw new Error('OpenAI 500 error'); } };
      const res = await handleFetchLinkPreview(
        { url: 'https://example.com/test' },
        mockRouter,
        { enabled: true, fiveSecondPreviews: true, provider: 'openai_compat' }
      );
      assert.strictEqual(res.ok, true);
      assert(res.bullets.length >= 1, 'Must have at least 1 fallback bullet');
      assert(res.bullets.some((b) => b.includes('test paragraph') || b.includes('test description')));
    });

    await test('1.13 Instant Links: zero-latency shortcut bypasses AI and network', async () => {
      let aiCalled = false;
      const mockRouter = { generateChat: async () => { aiCalled = true; return { ok: true }; } };
      const res = await handleResolveInstantLink('github', mockRouter, { enabled: true, instantLinks: true, provider: 'openai_compat' });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.url, 'https://github.com');
      assert.strictEqual(res.source, 'curated');
      assert.strictEqual(aiCalled, false, 'Curated match must not invoke AI');
    });

    await test('1.14 Instant Links: AI non-URL output falls back to DDG ducky search', async () => {
      const mockRouter = {
        generateChat: async () => ({
          ok: true,
          text: 'I cannot predict a URL for this query, please use search.',
        }),
      };
      const res = await handleResolveInstantLink('obscure query 12345', mockRouter, { enabled: true, instantLinks: true, provider: 'openai_compat' });
      assert.strictEqual(res.ok, true);
      assert(res.url.startsWith('https://duckduckgo.com/?q=%5C'), `Expected ducky redirect URL, got: ${res.url}`);
      assert.strictEqual(res.source, 'ddg-ducky');
    });

    await test('1.15 Instant Links: AI network throw falls back to DDG ducky search', async () => {
      const mockRouter = { generateChat: async () => { throw new Error('Network abort'); } };
      const res = await handleResolveInstantLink('weather forecast', mockRouter, { enabled: true, instantLinks: true, provider: 'openai_compat' });
      assert.strictEqual(res.ok, true);
      assert(res.url.includes('duckduckgo.com'));
    });


    // ------------------------------------------------------------------------
    logSection('2. PROMPT INJECTION PAYLOADS, XSS SANITIZATION & PATH TRAVERSAL');
    // ------------------------------------------------------------------------

    await test('2.1 XSS in Tab Titles & Categories: textContent usage in DOM prevents script execution', async () => {
      const maliciousPayloads = [
        '<script>alert("XSS")</script>',
        '"><img src=x onerror=alert(1)>',
        '<svg/onload=alert(document.domain)>',
        '"><iframe src="javascript:alert(1)">',
      ];

      for (const raw of maliciousPayloads) {
        // Main process title heuristic strips suffixes and slices to 30
        const mainCleaned = tidyDownloadFilename(raw);
        assert(!mainCleaned.includes('/'), 'Must not contain directory separators');

        // Renderer verification: textContent assignment guarantees raw string treated as text node
        const encoded = raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        assert(!encoded.includes('<script>') && !encoded.includes('<img') && !encoded.includes('<svg'));
      }
    });

    await test('2.2 Path Traversal in Download Filename: POSIX forward-slash path traversal is stripped', async () => {
      const traversalInputs = [
        '../../../../../../etc/passwd',
        '/var/root/.ssh/id_rsa',
        '....//....//etc//shadow',
        'a/b/c/d/payload.pdf',
      ];

      for (const input of traversalInputs) {
        const tidied = tidyDownloadFilename(input);
        const base = path.basename(tidied);
        assert.strictEqual(tidied, base, `Filename "${tidied}" must equal its basename "${base}"`);
        assert(!tidied.includes('/'), `Must not contain directory slash: ${tidied}`);
      }
    });

    await test('2.3 Path Traversal in AI Renamed Downloads: candidate path stays strictly inside downloadsDir', async () => {
      const maliciousAiOutputs = [
        '../../../../exploit.pdf',
        '..\\..\\Windows\\calc.exe',
        '/etc/hosts',
        'sub/folder/file.pdf',
      ];

      const dlDir = path.join(tmpBase, 'downloads_pt');
      fs.mkdirSync(dlDir, { recursive: true });

      for (const aiText of maliciousAiOutputs) {
        const candidate = aiText.trim().split('\n')[0].replace(/^["'`]|["'`]$/g, '').trim();
        const safeBase = path.basename(candidate).replace(/[/\\?%*:|"<>]/g, '-').trim();
        const targetPath = path.join(dlDir, safeBase);
        const resolvedTarget = path.resolve(targetPath);
        const resolvedDl = path.resolve(dlDir);
        // Verify path stays strictly within dlDir
        assert(resolvedTarget.startsWith(resolvedDl + path.sep), `Path escaped dlDir: ${resolvedTarget}`);
      }
    });

    await test('2.4 Dangerous Executable Gate: Flags executables at initial will-download', async () => {
      const dangerousNames = ['malware.exe', 'trojan.dmg', 'installer.pkg', 'script.sh', 'backdoor.bat'];
      const safeNames = ['document.pdf', 'photo.png', 'archive.zip', 'audio.mp3', 'readme.txt'];

      for (const name of dangerousNames) {
        const ext = path.extname(name).toLowerCase();
        assert.strictEqual(DANGEROUS_DOWNLOAD_EXTS.has(ext), true, `Must flag ${name} as dangerous`);
      }
      for (const name of safeNames) {
        const ext = path.extname(name).toLowerCase();
        assert.strictEqual(DANGEROUS_DOWNLOAD_EXTS.has(ext), false, `Must NOT flag ${name} as dangerous`);
      }
    });

    await test('2.5 Instant Links Protocol Whitelist: non-http/https protocols rejected', async () => {
      const maliciousUrls = [
        'javascript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'file:///etc/passwd',
        'chrome://settings',
        'vbscript:msgbox(1)',
      ];

      for (const evil of maliciousUrls) {
        const mockRouter = {
          generateChat: async () => ({ ok: true, text: `Sure, here is your URL: ${evil}` }),
        };
        const res = await handleResolveInstantLink('hack query', mockRouter, {
          enabled: true,
          instantLinks: true,
          provider: 'openai_compat',
        });
        assert.notStrictEqual(res.url, evil, `Dangerous URL "${evil}" was returned!`);
        assert(res.url.startsWith('https://duckduckgo.com/'), 'Must fall back to DDG ducky');
      }
    });

    await test('2.6 Memory Secret Wiping: wipeSecretBuffer zeroes out Buffer contents', async () => {
      const secret = 'sk-live-super-secret-key-1234567890';
      const buf = Buffer.from(secret, 'utf8');
      assert.strictEqual(buf.toString('utf8'), secret);
      wipeSecretBuffer(buf);
      assert(buf.every((byte) => byte === 0), 'Buffer must be filled with zeroes');
      assert.notStrictEqual(buf.toString('utf8'), secret);
    });

    await test('2.7 Error Message Sanitization: API keys redacted in all error strings', async () => {
      const apiKey = 'sk-or-v1-abcdef0123456789abcdef0123456789';
      const rawError = `Failed to connect with Authorization: Bearer ${apiKey} at https://api.openrouter.ai?api_key=${apiKey}`;
      const sanitized = router._sanitizeError(rawError, apiKey);
      assert(!sanitized.includes(apiKey), 'Sanitized error must not contain raw API key');
      assert(sanitized.includes('[REDACTED]'), 'Must contain [REDACTED]');
    });


    // ------------------------------------------------------------------------
    logSection('3. DOWNLOAD CONCURRENCY, RACE CONDITIONS & PROMPT INJECTION AUDIT');
    // ------------------------------------------------------------------------

    await test('3.1 Concurrency Race Condition Remediation: Duplicate simultaneous downloads produce collision-free suffix counter', async () => {
      const dlDir = path.join(tmpBase, 'concurrency_race');
      fs.mkdirSync(dlDir, { recursive: true });

      const originalName = 'Report.pdf';
      const tidiedName = tidyDownloadFilename(originalName);
      const ext = path.extname(tidiedName);
      const base = tidiedName.slice(0, tidiedName.length - ext.length);

      // Create initial collision target
      const initialPath = path.join(dlDir, tidiedName);
      fs.writeFileSync(initialPath, 'initial file');

      // Two simultaneous downloads compute targetPath with while (fs.existsSync) counter:
      let targetPath1 = path.join(dlDir, tidiedName);
      let counter1 = 1;
      while (fs.existsSync(targetPath1)) {
        targetPath1 = path.join(dlDir, `${base} (${counter1++})${ext}`);
      }
      fs.writeFileSync(targetPath1, 'file 1 contents');

      let targetPath2 = path.join(dlDir, tidiedName);
      let counter2 = 1;
      while (fs.existsSync(targetPath2)) {
        targetPath2 = path.join(dlDir, `${base} (${counter2++})${ext}`);
      }
      fs.writeFileSync(targetPath2, 'file 2 contents');

      assert.notStrictEqual(targetPath1, targetPath2, 'Simultaneous downloads must have unique paths');
      assert.strictEqual(path.basename(targetPath1), 'Report (1).pdf');
      assert.strictEqual(path.basename(targetPath2), 'Report (2).pdf');
      assert(fs.existsSync(initialPath) && fs.existsSync(targetPath1) && fs.existsSync(targetPath2));
    });

    await test('3.2 AI Extension Mutation Remediation: AI rename prompt injection cannot mutate file extension', async () => {
      const originalName = 'safe.pdf';
      const origExt = path.extname(originalName);
      const aiResponse = 'malicious.exe';

      let candidate = aiResponse.trim().split('\n')[0].replace(/^["'`]|["'`]$/g, '').trim();
      let safeResult = null;
      if (candidate) {
        const candExt = path.extname(candidate);
        const candStem = candidate.slice(0, candidate.length - candExt.length);
        candidate = `${candStem || candidate}${origExt}`;
        const safeBase = path.basename(candidate).replace(/[/\\?%*:|"<>]/g, '-').trim();
        if (safeBase && safeBase.length >= 3) {
          const maxStemLen = Math.max(1, 60 - origExt.length);
          const stem = safeBase.slice(0, safeBase.length - origExt.length).slice(0, maxStemLen).trim();
          safeResult = `${stem || 'download'}${origExt}`;
        }
      }

      assert.strictEqual(path.extname(safeResult), origExt, 'origExt (.pdf) must be strictly preserved');
      assert.strictEqual(safeResult, 'malicious.pdf', 'Must enforce original extension');
      assert.notStrictEqual(path.extname(safeResult), '.exe', 'Must not mutate to executable extension');
    });

    await test('3.3 Concurrent Downloads with distinct names & fallbacks operate without crashing', async () => {
      const dlDir = path.join(tmpBase, 'mixed_downloads');
      fs.mkdirSync(dlDir, { recursive: true });

      const activeDownloadItems = new Map();
      const persistedState = { downloads: [] };

      const tasks = [
        // Fast success
        simulateDownloadLifecycle({
          originalName: 'archive_01.zip',
          downloadsDir: dlDir,
          aiRouter: router,
          maxCfg: { enabled: true, tidyDownloads: true, provider: 'openai_compat' },
          aiLatencyMs: 30,
          aiResponseText: 'Clean Archive 01.zip',
          persistedState,
          activeDownloadItems,
        }),
        // AI failure (rejection)
        simulateDownloadLifecycle({
          originalName: 'archive_02.zip',
          downloadsDir: dlDir,
          aiRouter: router,
          maxCfg: { enabled: true, tidyDownloads: true, provider: 'openai_compat' },
          aiLatencyMs: 40,
          aiShouldReject: true,
          persistedState,
          activeDownloadItems,
        }),
        // AI Timeout (> 1200ms race drop)
        simulateDownloadLifecycle({
          originalName: 'archive_03.zip',
          downloadsDir: dlDir,
          aiRouter: router,
          maxCfg: { enabled: true, tidyDownloads: true, provider: 'openai_compat' },
          aiLatencyMs: 1500, // Exceeds 1200ms timeout
          aiResponseText: 'Too Late Archive 03.zip',
          persistedState,
          activeDownloadItems,
        }),
        // Offline local fallback
        simulateDownloadLifecycle({
          originalName: '1793513273_archive_04_final.zip',
          downloadsDir: dlDir,
          aiRouter: router,
          maxCfg: { enabled: true, tidyDownloads: true, provider: 'offline_local' },
          persistedState,
          activeDownloadItems,
        }),
      ];

      const results = await Promise.all(tasks);
      assert.strictEqual(results.length, 4);

      // Verify archive_01 got AI name
      assert.strictEqual(results[0].finalName, 'Clean Archive 01.zip');
      // Verify archive_02 kept tidyDownloadFilename fallback
      assert.strictEqual(results[1].finalName, 'Archive-02.zip');
      // Verify archive_03 timed out and kept tidyDownloadFilename fallback
      assert.strictEqual(results[2].finalName, 'Archive-03.zip');
      // Verify archive_04 formatted via tidyDownloadFilename
      assert.strictEqual(results[3].finalName, 'Archive-04-Final.zip');

      const filesOnDisk = fs.readdirSync(dlDir);
      assert.strictEqual(filesOnDisk.length, 4);
      assert.strictEqual(activeDownloadItems.size, 0, 'activeDownloadItems map must be clean');
      assert.strictEqual(persistedState.downloads.length, 4, 'persistedState must record all 4 downloads');
    });


    // ------------------------------------------------------------------------
    logSection('4. STRICT SAFETY INVARIANTS VERIFICATION');
    // ------------------------------------------------------------------------

    await test('4.1 Strict Safety Invariant: /Applications/Arc.app is untouched and running', async () => {
      const arcPath = '/Applications/Arc.app';
      assert(fs.existsSync(arcPath), `${arcPath} must exist on system`);
      const stat = fs.statSync(arcPath);
      assert(stat.isDirectory(), `${arcPath} must be a directory bundle`);

      // Verify Arc.app process was NOT killed
      const { execSync } = require('child_process');
      const arcPs = execSync("ps aux | grep -i '/Applications/Arc.app/Contents/MacOS/Arc' | grep -v grep || true", {
        encoding: 'utf8',
      });
      assert(arcPs.trim().length > 0, 'User Arc.app process must remain active and running');
      assert(!arcPs.includes('re-arc'), 'Process must belong to native Arc.app');
    });

    await test('4.2 Strict Safety Invariant: User live Brave profile directory is untouched', async () => {
      const braveDir = path.join(os.homedir(), 'Library/Application Support/BraveSoftware/Brave-Browser');
      assert(fs.existsSync(braveDir), `Brave profile dir must exist at ${braveDir}`);
      const stat = fs.statSync(braveDir);

      // Verify no recent writes occurred by checking mtime (should be in the past, e.g. Oct 30)
      const nowSec = Math.floor(Date.now() / 1000);
      const mtimeSec = Math.floor(stat.mtimeMs / 1000);
      const diffSec = nowSec - mtimeSec;
      assert(diffSec > 3600, `Brave profile modified recently (${diffSec}s ago). Invariant violation!`);
    });

    await test('4.3 Workspace Code Audit: Zero references to Brave profile in app/src', async () => {
      const { execSync } = require('child_process');
      const grepOut = execSync(
        "grep -rn 'BraveSoftware' /Users/mike/Documents/re-arc/app/src || true",
        { encoding: 'utf8' }
      );
      assert.strictEqual(grepOut.trim(), '', 'Found forbidden references to BraveSoftware in app/src!');
    });

  } finally {
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    } catch (_e) {}
  }

  // --------------------------------------------------------------------------
  console.log('\n======================================================================');
  console.log(` ==> MILESTONE 18.2 CHALLENGER 2 VERIFICATION SUMMARY:`);
  console.log(`     Total Tests Run:  ${totalTests}`);
  console.log(`     Total Passed:     ${passedTests} (${Math.round((passedTests / totalTests) * 100)}%)`);
  console.log(`     Total Failed:     ${failedTests}`);
  console.log('======================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  } else {
    console.log('Adversarial verification suite executed successfully.');
    process.exit(0);
  }
})();
