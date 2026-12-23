#!/usr/bin/env node
// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');

const APP_DIR = path.resolve(__dirname, '..');
const ELECTRON_BIN = (() => {
  try {
    const resolved = require(path.join(APP_DIR, 'node_modules', 'electron'));
    if (typeof resolved === 'string' && fs.existsSync(resolved)) return resolved;
  } catch {}
  return process.platform === 'win32'
    ? path.join(APP_DIR, 'node_modules', '.bin', 'electron.cmd')
    : path.join(APP_DIR, 'node_modules', '.bin', 'electron');
})();

function generateAiMockResponse(bodyText, headers) {
  let parsed = null;
  try {
    parsed = JSON.parse(bodyText);
  } catch (_e) {
    parsed = {};
  }

  let promptText = '';
  if (parsed.messages && Array.isArray(parsed.messages)) {
    promptText = parsed.messages.map((m) => `${m.role}: ${m.content}`).join('\n');
  }
  if (parsed.system) {
    promptText += '\nsystem: ' + parsed.system;
  }
  if (parsed.prompt) {
    promptText += '\nprompt: ' + parsed.prompt;
  }
  if (!promptText) {
    promptText = String(bodyText || '');
  }

  // Backward compatibility for Test 2: must check FIRST before generic prompt matchers
  if (promptText.includes('Verify encrypted key') || promptText.includes('E2E Spec')) {
    return '• E2E_ENCRYPTED_AUTH_OK';
  }

  // 1. Tidy Downloads
  if (promptText.includes('Rename this downloaded file') || promptText.includes('tidyDownloads')) {
    if (promptText.includes('payload.dmg') || promptText.includes('installer_payload')) {
      return 'Installer-Payload.dmg';
    }
    if (promptText.includes('quarterly_architecture_spec') || promptText.includes('spec.pdf')) {
      return 'Quarterly-Architecture-Spec-Final.pdf';
    }
    return 'Release-Notes-Final.txt';
  }

  // 2. Tidy Tabs: return valid JSON matching tab IDs in the prompt
  if (promptText.includes('tidyTabs') || promptText.includes('semantic clusters') || promptText.includes('"groups":')) {
    const tabIdMatches = Array.from(promptText.matchAll(/"id"\s*:\s*"([^"]+)"/g)).map((m) => m[1]);
    const uniqueIds = Array.from(new Set(tabIdMatches));
    if (uniqueIds.length >= 2) {
      const half = Math.ceil(uniqueIds.length / 2);
      return JSON.stringify({
        groups: [
          { name: 'Work & Development', tabIds: uniqueIds.slice(0, half) },
          { name: 'Research & Articles', tabIds: uniqueIds.slice(half) },
        ],
      });
    } else if (uniqueIds.length === 1) {
      return JSON.stringify({
        groups: [{ name: 'Active Workspace', tabIds: uniqueIds }],
      });
    }
    return JSON.stringify({
      groups: [
        { name: 'Work & Development', tabIds: ['tab_dev', 'tab-1'] },
        { name: 'Media & Entertainment', tabIds: ['tab_media', 'tab-2'] },
      ],
    });
  }

  // 3. Tidy Tab Titles: return valid JSON mapping tab IDs to clean names
  if (
    promptText.includes('tidyTabTitles') ||
    promptText.includes('Clean and shorten messy browser tab titles') ||
    promptText.includes('Clean Short Title')
  ) {
    const tabIdMatches = Array.from(promptText.matchAll(/"id"\s*:\s*"([^"]+)"/g)).map((m) => m[1]);
    const uniqueIds = Array.from(new Set(tabIdMatches));
    const titlesObj = {};
    for (let i = 0; i < uniqueIds.length; i++) {
      titlesObj[uniqueIds[i]] = `Clean Title ${i + 1}`;
    }
    if (Object.keys(titlesObj).length === 0) {
      titlesObj['tab_raw_1'] = 'Re-Arc Architecture Spec';
      titlesObj['tab-gh'] = 'Issue #412 Worker Leak';
      titlesObj['tab-yt'] = 'Never Gonna Give You Up';
    }
    return JSON.stringify({ titles: titlesObj });
  }

  // 4. Instant Links: return canonical URL
  if (
    promptText.includes('Instant Links') ||
    promptText.includes('canonical destination URL') ||
    promptText.includes('instantLinks')
  ) {
    if (promptText.toLowerCase().includes('react')) {
      return 'https://react.dev';
    }
    if (promptText.toLowerCase().includes('rust')) {
      return 'https://www.rust-lang.org';
    }
    if (promptText.toLowerCase().includes('brave')) {
      return 'https://github.com/brave/brave-browser';
    }
    if (promptText.toLowerCase().includes('github')) {
      return 'https://github.com';
    }
    return 'https://re-arc.dev/documentation';
  }

  // 5. 5-Second Previews: return concise bullet points
  if (promptText.includes('5-second preview') || promptText.includes('fiveSecondPreviews')) {
    return '• High-performance native Chromium architecture\n• Rust-native adblock & zero-freeze video playback\n• Multi-protocol Arc Max AI with offline fallback';
  }

  // 6. Ask on Page: return concise bullet points
  if (
    promptText.includes('Answer concisely in <= 4 bullet points') ||
    promptText.includes('askOnPage') ||
    promptText.includes('What is the browser architecture?') ||
    promptText.includes('What is Re-Arc?')
  ) {
    return '• Re-Arc delivers 100% Arc Browser UI/UX fidelity.\n• Multi-protocol AI router supports Ollama, OpenAI & Anthropic.\n• Zero plaintext credentials stored on disk.';
  }

  // 7. Backward compatibility for Test 2
  if (promptText.includes('Verify encrypted key')) {
    return '• E2E_ENCRYPTED_AUTH_OK';
  }

  return '• E2E_AI_PROTOCOL_OK';
}

function startLocalTestServer() {
  const telemetry = {
    lastAuthHeader: '',
    lastApiKeyHeader: '',
    lastAnthropicVersion: '',
    lastOllamaAuth: null,
    secGpcHeaderSeen: false,
    saveDataHeaderSeen: false,
    wsConnectionsAccepted: 0,
    aiRequestsCount: 0,
    aiRequests: [],
  };

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    let pathname = parsed.pathname;

    if (req.headers['sec-gpc'] === '1') {
      telemetry.secGpcHeaderSeen = true;
    }
    if (req.headers['save-data'] === 'on') {
      telemetry.saveDataHeaderSeen = true;
    }

    // Telemetry inspection & reset endpoint
    if (pathname === '/server-telemetry') {
      if (parsed.searchParams.get('reset') === '1' || req.method === 'POST') {
        telemetry.aiRequestsCount = 0;
        telemetry.aiRequests = [];
        telemetry.lastAuthHeader = '';
        telemetry.lastApiKeyHeader = '';
        telemetry.lastModelsApiKeyHeader = '';
        telemetry.lastAnthropicVersion = '';
        telemetry.lastOllamaAuth = null;
        telemetry.lastOllamaBody = null;
        telemetry.rebindCanaryHits = 0;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(telemetry));
      return;
    }

    if (pathname === '/rebind-canary') {
      telemetry.rebindCanaryHits = (telemetry.rebindCanaryHits || 0) + 1;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<title>Rebind Canary</title>');
      return;
    }

    // Output & Protocol Simulation Modifiers: /empty-ai/..., /think-ai/..., /no-json-mode/..., /reject-think/..., /api-chat-500/...
    let simulateEmptyAi = false;
    let simulateThinkAi = false;
    let simulateNoJsonMode = false;
    let simulateRejectThink = false;
    let simulateApiChat500 = false;
    if (pathname.startsWith('/empty-ai/')) {
      pathname = pathname.slice('/empty-ai'.length);
      simulateEmptyAi = true;
    } else if (pathname.startsWith('/think-ai/')) {
      pathname = pathname.slice('/think-ai'.length);
      simulateThinkAi = true;
    } else if (pathname.startsWith('/no-json-mode/')) {
      pathname = pathname.slice('/no-json-mode'.length);
      simulateNoJsonMode = true;
    } else if (pathname.startsWith('/reject-think/')) {
      pathname = pathname.slice('/reject-think'.length);
      simulateRejectThink = true;
    } else if (pathname.startsWith('/api-chat-500/')) {
      pathname = pathname.slice('/api-chat-500'.length);
      simulateApiChat500 = true;
    }

    // Custom non-/v1 OpenAI-compatible path prefix (e.g. Gemini /v1beta/openai/*)
    if (pathname === '/v1beta/openai/models') {
      pathname = '/v1/models';
    } else if (pathname === '/v1beta/openai/chat/completions') {
      pathname = '/v1/chat/completions';
    }

    // Network Simulation Modifiers: Connection drop, 401/500/503 errors
    if (pathname.startsWith('/drop/') || parsed.searchParams.get('action') === 'drop') {
      req.socket.destroy();
      return;
    }
    if (pathname.startsWith('/error-500/') || parsed.searchParams.get('status') === '500') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Simulated 500 Internal AI Server Error' } }));
      return;
    }
    if (pathname.startsWith('/error-503/') || pathname.startsWith('/offline/') || parsed.searchParams.get('status') === '503') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Simulated 503 Service Unavailable' } }));
      return;
    }
    if (pathname.startsWith('/error-401/') || parsed.searchParams.get('status') === '401') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Simulated 401 Unauthorized API Key' } }));
      return;
    }

    // Latency Simulation Modifiers: /slow/..., /delay/:ms/..., ?delay=ms, x-mock-delay
    let delayMs = 0;
    if (pathname.startsWith('/slow/')) {
      pathname = pathname.slice('/slow'.length);
      delayMs = 4000;
    } else if (pathname.startsWith('/delay/')) {
      const parts = pathname.split('/');
      delayMs = parseInt(parts[2], 10) || 3000;
      pathname = '/' + parts.slice(3).join('/');
    }
    if (parsed.searchParams.has('delay')) {
      delayMs = parseInt(parsed.searchParams.get('delay'), 10) || delayMs || 3000;
    }
    if (req.headers['x-mock-delay']) {
      delayMs = parseInt(req.headers['x-mock-delay'], 10) || delayMs || 3000;
    }

    // 1. OpenAI-Compatible & Ollama v1 Chat Completions
    if (pathname === '/v1/chat/completions' && req.method === 'POST') {
      const auth = String(req.headers.authorization || '');
      telemetry.lastAuthHeader = auth;
      telemetry.aiRequestsCount++;
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        telemetry.aiRequests.push({
          path: '/v1/chat/completions',
          method: 'POST',
          auth,
          bodySnippet: body.slice(0, 180),
          timestamp: Date.now(),
        });
        if (telemetry.aiRequests.length > 30) telemetry.aiRequests.shift();

        const sendResponse = () => {
          let parsedBody = {};
          try {
            parsedBody = JSON.parse(body);
          } catch (_e) {}
          if (simulateNoJsonMode && parsedBody.response_format) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'response_format is not supported by this backend' } }));
            return;
          }
          const baseContent = generateAiMockResponse(body, req.headers);
          const content = simulateEmptyAi
            ? '   '
            : simulateThinkAi
              ? `<think>\nPrivate chain-of-thought reasoning step 1...\n</think>\n${baseContent}`
              : baseContent;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-e2e-' + Date.now(),
              object: 'chat.completion',
              created: Math.floor(Date.now() / 1000),
              model: parsedBody.model || 'gpt-4o',
              choices: [{ index: 0, message: { role: 'assistant', content } }],
            })
          );
        };

        if (delayMs > 0) {
          const timer = setTimeout(sendResponse, delayMs);
          req.on('close', () => {
            clearTimeout(timer);
          });
        } else {
          sendResponse();
        }
      });
      return;
    }

    // 2. Ollama Dynamic Model Tags
    if (pathname === '/api/tags' && req.method === 'GET') {
      telemetry.aiRequestsCount++;
      telemetry.lastOllamaAuth = req.headers.authorization ? String(req.headers.authorization) : null;
      const sendResponse = () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [
              { name: 'nomic-embed-text:latest', model: 'nomic-embed-text:latest', size: 274000000 },
              { name: 'llama3:latest', model: 'llama3:latest', size: 2019393189 },
              { name: 'llama3.2:latest', model: 'llama3.2:latest', size: 2019393189 },
              { name: 'qwen2.5:latest', model: 'qwen2.5:latest', size: 4700000000 },
              { name: 'deepseek-r1:latest', model: 'deepseek-r1:latest', size: 4900000000 },
              { name: 'mistral:latest', model: 'mistral:latest', size: 4100000000 },
            ],
          })
        );
      };
      if (delayMs > 0) {
        const timer = setTimeout(sendResponse, delayMs);
        req.on('close', () => clearTimeout(timer));
      } else {
        sendResponse();
      }
      return;
    }

    // 3. Ollama Native Chat
    if (pathname === '/api/chat' && req.method === 'POST') {
      telemetry.aiRequestsCount++;
      telemetry.lastOllamaAuth = req.headers.authorization ? String(req.headers.authorization) : null;
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        telemetry.aiRequests.push({
          path: '/api/chat',
          method: 'POST',
          auth: telemetry.lastOllamaAuth || '',
          bodySnippet: body.slice(0, 180),
          timestamp: Date.now(),
        });
        if (telemetry.aiRequests.length > 30) telemetry.aiRequests.shift();

        const sendResponse = () => {
          let parsedBody = {};
          try {
            parsedBody = JSON.parse(body);
          } catch (_e) {}
          telemetry.lastOllamaBody = parsedBody;
          if (simulateApiChat500) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Simulated /api/chat 500 error' }));
            return;
          }
          if (simulateRejectThink && Object.prototype.hasOwnProperty.call(parsedBody, 'think')) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'unknown field "think" on legacy ollama daemon' }));
            return;
          }
          const baseContent = generateAiMockResponse(body, req.headers);
          const content = simulateEmptyAi
            ? ''
            : simulateThinkAi
              ? `<think>Hidden ollama thought</think>${baseContent}`
              : baseContent;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: parsedBody.model || 'llama3:latest',
              created_at: new Date().toISOString(),
              message: { role: 'assistant', content },
              done: true,
            })
          );
        };

        if (delayMs > 0) {
          const timer = setTimeout(sendResponse, delayMs);
          req.on('close', () => clearTimeout(timer));
        } else {
          sendResponse();
        }
      });
      return;
    }

    // 4. OpenAI & Anthropic Dynamic Model Listing
    if (pathname === '/v1/models' && req.method === 'GET') {
      telemetry.aiRequestsCount++;
      telemetry.lastAuthHeader = String(req.headers.authorization || '');
      telemetry.lastModelsApiKeyHeader = String(req.headers['x-api-key'] || '');
      telemetry.lastAnthropicVersion = String(req.headers['anthropic-version'] || telemetry.lastAnthropicVersion || '');
      const sendResponse = () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            object: 'list',
            data: [
              { id: 'gpt-4o', object: 'model' },
              { id: 'gpt-4o-mini', object: 'model' },
              { id: 'claude-sonnet-4-20250514', object: 'model' },
              { id: 'claude-3-5-sonnet-20241022', object: 'model' },
              { id: 'deepseek/deepseek-r1', object: 'model' },
            ],
          })
        );
      };
      if (delayMs > 0) {
        const timer = setTimeout(sendResponse, delayMs);
        req.on('close', () => clearTimeout(timer));
      } else {
        sendResponse();
      }
      return;
    }

    // 5. Anthropic Native Messages
    if (pathname === '/v1/messages' && req.method === 'POST') {
      const apiKey = String(req.headers['x-api-key'] || '');
      const antVer = String(req.headers['anthropic-version'] || '');
      telemetry.lastApiKeyHeader = apiKey;
      telemetry.lastAnthropicVersion = antVer;
      telemetry.aiRequestsCount++;
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        telemetry.aiRequests.push({
          path: '/v1/messages',
          method: 'POST',
          apiKey,
          antVer,
          bodySnippet: body.slice(0, 180),
          timestamp: Date.now(),
        });
        if (telemetry.aiRequests.length > 30) telemetry.aiRequests.shift();

        const sendResponse = () => {
          const content = generateAiMockResponse(body, req.headers);
          let parsedBody = {};
          try {
            parsedBody = JSON.parse(body);
          } catch (_e) {}
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'msg_e2e_' + Date.now(),
              type: 'message',
              role: 'assistant',
              content: [{ type: 'text', text: content }],
              model: parsedBody.model || 'claude-3-5-sonnet-20241022',
              stop_reason: 'end_turn',
            })
          );
        };

        if (delayMs > 0) {
          const timer = setTimeout(sendResponse, delayMs);
          req.on('close', () => clearTimeout(timer));
        } else {
          sendResponse();
        }
      });
      return;
    }

    if (pathname === '/youtube/watch') {
      const port = server.address().port;
      const shieldsOff = parsed.searchParams.get('shieldsOff') === '1';
      const imaTag = shieldsOff
        ? ''
        : '<script nonce="yt123" src="https://imasdk.googleapis.com/js/sdkloader/ima3.js"></script>';
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "script-src 'nonce-yt123' https://imasdk.googleapis.com; style-src 'nonce-yt123'",
      });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><title>YouTube E2E Watch</title>
        ${imaTag}
        <script nonce="yt123">
          window.ytInitialPlayerResponse = {
            videoDetails: { videoId: 'e2e_video', title: 'Clean Watch Video' },
            adPlacements: [{ adPlacementRenderer: { id: 'preroll_1' } }],
            playerAds: [{ playerLegacyDesktopWatchAdsRenderer: { id: 'midroll_1' } }],
            adSlots: [{ adSlotRenderer: { id: 'slot_1' } }]
          };
          window.ytplayer = {
            config: {
              args: {
                raw_player_response: {
                  videoDetails: { videoId: 'e2e_video' },
                  adPlacements: [{ id: 'ytplayer_raw_ad' }],
                  playerAds: [{ id: 'ytplayer_raw_pad' }]
                }
              }
            }
          };
        </script>
      </head><body>
        <ytd-ad-slot-renderer id="yt-sponsor-slot">Sponsored Ad Banner</ytd-ad-slot-renderer>
        <div id="player">Clean Video Player</div>
        <iframe id="yt-embed" src="http://embed.rearc-test.local:${port}/youtube/embed/e2e_embed"></iframe>
        <script nonce="yt123">
          (async () => {
            const embedPromise = new Promise((resolve) => {
              const t = setTimeout(() => resolve({ videoId: null, adPlacementsType: 'timeout' }), 2500);
              window.addEventListener('message', (ev) => {
                if (ev.data && ev.data.type === 'yt-embed-audit') {
                  clearTimeout(t);
                  resolve(ev.data);
                }
              });
            });

            const wsPromise = new Promise((resolve) => {
              let settled = false;
              const done = (blocked) => {
                if (!settled) { settled = true; resolve(blocked); }
              };
              const timer = setTimeout(() => done(true), 1200);
              try {
                const ws = new WebSocket('ws://ad-telemetry.example:${port}/ads-ws');
                ws.onopen = () => { clearTimeout(timer); ws.close(); done(false); };
                ws.onerror = () => { clearTimeout(timer); done(true); };
                ws.onclose = () => { clearTimeout(timer); done(true); };
              } catch (_e) {
                clearTimeout(timer);
                done(true);
              }
            });

            const fetchResp = await fetch(new Request('/youtubei/v1/player?key=e2e'));
            window.__ytFetchResult = await fetchResp.json();

            window.__ytShortsResult = await new Promise((resolve) => {
              const xhr = new XMLHttpRequest();
              xhr.open('GET', '/youtubei/v1/reel/reel_watch_sequence?key=e2e');
              xhr.onload = () => {
                try { resolve(JSON.parse(xhr.responseText)); } catch (_e) { resolve(null); }
              };
              xhr.onerror = () => resolve(null);
              xhr.send();
            });

            window.__ytEmbedResult = await embedPromise;
            window.__wsAdBlocked = await wsPromise;
            window.__ytTestReady = true;
          })();
        </script>
      </body></html>`);
      return;
    }

    if (pathname.startsWith('/youtube/embed/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><meta charset="utf-8">
        <script>
          window.ytInitialPlayerResponse = {
            videoDetails: { videoId: 'e2e_embed', title: 'Clean Embed' },
            adPlacements: [{ adPlacementRenderer: { id: 'embed_ad_1' } }],
            playerAds: [{ id: 'embed_pad_1' }]
          };
          window.addEventListener('DOMContentLoaded', () => {
            if (window.parent) {
              window.parent.postMessage({
                type: 'yt-embed-audit',
                videoId: window.ytInitialPlayerResponse?.videoDetails?.videoId || null,
                adPlacementsType: typeof window.ytInitialPlayerResponse?.adPlacements,
                noNodeInEmbed: typeof window.require === 'undefined' && typeof window.process === 'undefined'
              }, '*');
            }
          });
        </script>
      </head><body>Embedded Player</body></html>`);
      return;
    }

    if (pathname === '/youtubei/v1/player') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          videoDetails: { videoId: 'e2e_video', title: 'Clean Watch Video' },
          adPlacements: [{ adPlacementRenderer: { id: 'api_preroll' } }],
          playerAds: [{ id: 'api_player_ad' }],
          adSlots: [{ adSlotRenderer: { id: 'api_slot' } }],
        })
      );
      return;
    }

    if (pathname === '/youtubei/v1/reel/reel_watch_sequence') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          entries: [
            { videoId: 'short_clean_1', title: 'Organic Short' },
            { reelWatchEndpoint: { adClientParams: { isAd: true } } },
            { adSlotRenderer: { id: 'shorts_sponsored_card' } },
          ],
        })
      );
      return;
    }

    if (pathname === '/filters/custom.txt') {
      const etag = '"e2e-filter-v1"';
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        ETag: etag,
      });
      res.end(
        [
          '! Custom E2E Adblock Filter',
          '||app.rearc-test.local^*/custom-e2e-ad-pixel.png',
          'app.rearc-test.local##.e2e-rust-cosmetic-ad',
          '##.e2e-generic-ad-unit',
          '###e2e-generic-ad-id',
          'app.rearc-test.local##+js(set-constant, __e2eBraveScriptletDefused, true)',
          '||app.rearc-test.local^*/e2e-noopjs-probe.js$script,redirect=noopjs',
          '',
        ].join('\n')
      );
      return;
    }

    if (pathname === '/brave/resources.json') {
      const etag = '"e2e-brave-resources-v1"';
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304);
        res.end();
        return;
      }
      const resourcesRaw = fs.readFileSync(
        path.join(APP_DIR, 'assets', 'adblock_resources.json'),
        'utf8'
      );
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        ETag: etag,
      });
      res.end(resourcesRaw);
      return;
    }

    if (pathname === '/e2e-noopjs-probe.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end('window.__e2eNoopProbeExecutedFromServer = true;\n');
      return;
    }

    if (pathname === '/adblock-scriptlet-page') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "script-src 'self' 'unsafe-inline'",
      });
      res.end(`<!doctype html><html><head><title>Brave Adblock Scriptlet E2E</title></head><body>
        <div id="e2e-organic-box" style="width:120px;height:40px;">Organic Content</div>
        <div id="e2e-cosmetic-ad" class="e2e-rust-cosmetic-ad" style="width:300px;height:250px;">Sponsored Banner</div>
        <div id="e2e-generic-cosmetic-ad" class="e2e-generic-ad-unit" style="width:300px;height:120px;">Generic AdSense Unit</div>
        <script src="/e2e-noopjs-probe.js" onload="window.__e2eNoopProbeLoaded=true" onerror="window.__e2eNoopProbeError=true"></script>
      </body></html>`);
      return;
    }

    if (pathname === '/filters/list-b.txt') {
      const etag = '"e2e-filter-b-v1"';
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', ETag: etag });
      res.end('! List B\n||app.rearc-test.local^*/list-b-ad-pixel.png\n');
      return;
    }

    if (pathname === '/filters/list-c-dynamic.txt') {
      telemetry.dynamicFilterHits = (telemetry.dynamicFilterHits || 0) + 1;
      const version = telemetry.dynamicFilterHits >= 2 ? 2 : 1;
      const etag = `"e2e-filter-c-v${version}"`;
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', ETag: etag });
      res.end(
        version === 1
          ? '! List C v1\n||app.rearc-test.local^*/list-c-v1-ad.png\n'
          : '! List C v2\n||app.rearc-test.local^*/list-c-v2-ad.png\n'
      );
      return;
    }

    if (
      pathname === '/custom-e2e-ad-pixel.png' ||
      pathname === '/list-b-ad-pixel.png' ||
      pathname === '/list-c-v2-ad.png'
    ) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*' });
      res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
      return;
    }

    if (pathname === '/oauth-host') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>App Login Host</title></head><body><h1>Sign In Host</h1></body></html>');
      return;
    }

    if (pathname === '/oauth2/authorize') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>OAuth Authorize</title></head><body>
        <script>
          const hasOpener = Boolean(window.opener);
          if (window.opener) {
            window.opener.postMessage({
              type: 'oauth-e2e-done',
              hasOpener,
              code: 'auth_code_777'
            }, '*');
          }
          setTimeout(() => window.close(), 60);
        </script>
      </body></html>`);
      return;
    }

    if (pathname === '/pip-video') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Arc Floating Video Bubble Test</title></head><body>
        <h1>Video Lecture</h1>
        <canvas id="pip-cv" width="640" height="360" style="display:none"></canvas>
        <video id="pip-vid" controls autoplay muted playsinline width="640" height="360" data-arc-pip-eligible="true"></video>
        <script>
          const cv = document.getElementById('pip-cv');
          const ctx = cv.getContext('2d');
          let frame = 0;
          function renderFrame() {
            frame++;
            ctx.fillStyle = frame % 2 === 0 ? '#3b5bdb' : '#0ca678';
            ctx.fillRect(0, 0, 640, 360);
          }
          renderFrame();
          setInterval(renderFrame, 16);
          const vid = document.getElementById('pip-vid');
          vid.srcObject = cv.captureStream(60);
          vid.play().catch(() => {});
        </script>
      </body></html>`);
      return;
    }

    if (pathname === '/video60fps') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>60fps Live Video</title></head><body>
        <canvas id="cv" width="160" height="90"></canvas>
        <video id="live-vid" autoplay muted playsinline width="160" height="90"></video>
        <script>
          const cv = document.getElementById('cv');
          const ctx = cv.getContext('2d');
          let frame = 0;
          function tick() {
            frame++;
            ctx.fillStyle = frame % 2 === 0 ? '#2b5cff' : '#18b279';
            ctx.fillRect(0, 0, 160, 90);
          }
          tick();
          setInterval(tick, 16);
          const vid = document.getElementById('live-vid');
          vid.srcObject = cv.captureStream(60);
          vid.play().catch(() => {});
        </script>
      </body></html>`);
      return;
    }

    if (pathname === '/long-scroll') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Long Scroll</title></head><body style="margin:0"><div style="height:5200px;background:linear-gradient(#111,#555)">Scroll Content</div></body></html>');
      return;
    }

    if (pathname === '/dirty-form') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Dirty Form</title></head><body><form><textarea id="draft-box"></textarea></form></body></html>');
      return;
    }

    if (pathname === '/clean-active') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Clean Active Page</title></head><body><main><h1>Clean Foreground Tab</h1></main></body></html>');
      return;
    }

    if (pathname === '/pure-dark') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Pure Dark Page</title><style>html,body{background:#000000;color:#888888;margin:0;height:100%;}</style></head><body><main><h1>Pure Dark Canvas</h1></main></body></html>');
      return;
    }

    if (pathname === '/unstyled-legacy') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Unstyled Legacy Page</title></head><body>Plain Legacy HTML</body></html>');
      return;
    }

    if (pathname === '/audible-stream') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Continuous Audible Stream</title></head><body>
        <h1>Audible Tab Stream</h1>
        <script>
          (async () => {
            try {
              const AudioCtx = window.AudioContext || window.webkitAudioContext;
              const ctx = new AudioCtx();
              if (ctx.state === 'suspended') {
                await ctx.resume();
              }
              const osc = ctx.createOscillator();
              const gain = ctx.createGain();
              osc.type = 'sine';
              osc.frequency.value = 440;
              gain.gain.value = 0.02;
              osc.connect(gain);
              gain.connect(ctx.destination);
              osc.start();
              window.__audibleCtx = ctx;
              window.__audibleOsc = osc;
              window.__audibleReady = true;
            } catch (err) {
              window.__audibleError = String(err);
            }
          })();
        </script>
      </body></html>`);
      return;
    }

    if (pathname === '/article') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'self'; style-src 'nonce-art123'",
      });
      res.end(`<!doctype html><html><head><title>Deep Engineering Article</title><style nonce="art123">.spacer { height: 2800px; }</style></head><body>
        <article>
          <h1>Zero-Freeze Compositor Architecture</h1>
          <video id="hero-vid" src="/media.mp4" width="640" height="360"></video>
          <p>Modern multi-process browsers separate shell chrome from hardware-decoded video surfaces so overlays open in sub-millisecond time without stalling playback.</p>
          <p>By pairing network-layer ad filtering with document_start response pruning and deterministic surrogates, video players start cleanly on the first frame.</p>
          <p>Lossless background tab discarding preserves scroll offsets, navigation history, and form drafts while reclaiming hundreds of megabytes of resident memory.</p>
        </article>
        <div class="spacer"></div>
        <video id="below-fold-vid" src="/media2.mp4" width="640" height="360"></video>
      </body></html>`);
      return;
    }

    if (pathname === '/media.mp4' || pathname === '/media2.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '0' });
      res.end();
      return;
    }

    if (pathname === '/feed.xml') {
      const etag = '"e2e-rss-v1"';
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/rss+xml; charset=utf-8',
        ETag: etag,
      });
      res.end(`<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel>
          <title>Re-Arc Releases</title>
          <item><title>Release v1.9.0 — Zero-Freeze 120Hz</title><link>http://app.rearc-test.local/r1</link></item>
          <item><title>Release v1.9.1 — 100% YouTube Shields</title><link>http://app.rearc-test.local/r2</link></item>
        </channel></rss>`);
      return;
    }

    if (pathname === '/download/1793513273_installer_payload.dmg') {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="1793513273_installer_payload.dmg"',
      });
      res.end(Buffer.from('FAKE_DMG_BINARY_PAYLOAD'));
      return;
    }

    if (pathname === '/download/1793513273_release_notes_final(1).txt') {
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': 'attachment; filename="1793513273_release_notes_final(1).txt"',
      });
      res.end('Re-Arc Phase 9 Verified Release Notes\n');
      return;
    }

    if (pathname === '/fp-subframe-child') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><title>FP Child</title></head><body>
        <canvas id="c" width="64" height="32"></canvas>
        <script>
          window.__fpProbe = (() => {
            const c = document.getElementById('c');
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#4f46e5';
            ctx.fillRect(0, 0, 64, 32);
            ctx.fillStyle = '#ffffff';
            ctx.font = '12px sans-serif';
            ctx.fillText('OmniFP', 4, 18);
            return {
              gpc: navigator.globalPrivacyControl,
              dnt: navigator.doNotTrack,
              hw: navigator.hardwareConcurrency,
              mem: navigator.deviceMemory,
              toDataUrlLen: c.toDataURL().length,
              getImageDataToString: Function.prototype.toString.call(CanvasRenderingContext2D.prototype.getImageData),
              toDataUrlToString: Function.prototype.toString.call(HTMLCanvasElement.prototype.toDataURL),
              pluginsLen: navigator.plugins ? navigator.plugins.length : -1,
            };
          })();
        </script></body></html>`);
      return;
    }

    if (pathname === '/fp-subframe-test') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><title>FP Main</title></head><body>
        <h1>OmniFPSubframeMarker</h1>
        <canvas id="c" width="64" height="32"></canvas>
        <iframe id="fp-child" src="/fp-subframe-child"></iframe>
        <script>
          window.__fpProbe = (() => {
            const c = document.getElementById('c');
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#4f46e5';
            ctx.fillRect(0, 0, 64, 32);
            ctx.fillStyle = '#ffffff';
            ctx.font = '12px sans-serif';
            ctx.fillText('OmniFP', 4, 18);
            return {
              gpc: navigator.globalPrivacyControl,
              dnt: navigator.doNotTrack,
              hw: navigator.hardwareConcurrency,
              mem: navigator.deviceMemory,
              toDataUrlLen: c.toDataURL().length,
              getImageDataToString: Function.prototype.toString.call(CanvasRenderingContext2D.prototype.getImageData),
              toDataUrlToString: Function.prototype.toString.call(HTMLCanvasElement.prototype.toDataURL),
              pluginsLen: navigator.plugins ? navigator.plugins.length : -1,
            };
          })();
        </script></body></html>`);
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  server.on('upgrade', (req, socket) => {
    telemetry.wsConnectionsAccepted += 1;
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    socket.end();
  });

  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, telemetry });
    });
    server.on('error', reject);
  });
}

function runCorruptDatabaseBackupPhase() {
  console.log('==> [Phase A] Verifying Corrupt SQLite (+ WAL) & JSON .corrupt.<ts>.bak Backup Recovery...');
  const corruptDir = fs.mkdtempSync(path.join(os.tmpdir(), 're-arc-e2e-corrupt-'));
  const corruptSqliteBytes = Buffer.from('NOT_A_VALID_SQLITE_DB_HEADER_E2E_TEST_999');
  const corruptWalBytes = Buffer.from('UNFLUSHED_CORRUPT_SQLITE_WAL_FRAMES_E2E_999');
  const corruptJsonText = '{"spaces": [BROKEN_JSON_E2E';

  fs.writeFileSync(path.join(corruptDir, 're_arc.sqlite'), corruptSqliteBytes);
  fs.writeFileSync(path.join(corruptDir, 're_arc.sqlite-wal'), corruptWalBytes);
  fs.writeFileSync(path.join(corruptDir, 're_arc_state.json'), corruptJsonText, 'utf8');

  const res = spawnSync(ELECTRON_BIN, ['.'], {
    cwd: APP_DIR,
    env: {
      ...process.env,
      RE_ARC_SMOKE_TEST: '1',
      RE_ARC_SMOKE_TIMEOUT_MS: '90000',
      RE_ARC_USER_DATA_DIR: corruptDir,
    },
    encoding: 'utf8',
    timeout: 100000,
    killSignal: 'SIGKILL',
  });

  const files = fs.readdirSync(corruptDir);
  const sqliteBak = files.find((f) => /^re_arc\.sqlite\.corrupt\.\d+\.bak$/.test(f));
  const walBak = files.find((f) => /^re_arc\.sqlite-wal\.corrupt\.\d+\.bak$/.test(f));
  const jsonBak = files.find((f) => /^re_arc_state\.json\.corrupt\.\d+\.bak$/.test(f));
  const sqlitePreserved =
    sqliteBak &&
    fs.readFileSync(path.join(corruptDir, sqliteBak)).equals(corruptSqliteBytes);
  const walPreserved =
    walBak &&
    fs.readFileSync(path.join(corruptDir, walBak)).equals(corruptWalBytes);
  const jsonPreserved =
    jsonBak &&
    fs.readFileSync(path.join(corruptDir, jsonBak), 'utf8') === corruptJsonText;
  const freshSqliteHealthy =
    !res.error &&
    res.status === 0 &&
    res.signal === null &&
    String(res.stdout || '').includes('[SMOKE PASS]') &&
    String(res.stdout || '').includes('SQLite=true');

  fs.rmSync(corruptDir, { recursive: true, force: true });

  if (!sqlitePreserved || !walPreserved || !jsonPreserved || !freshSqliteHealthy) {
    console.error('[E2E FAIL] Corrupt database backup/recovery verification failed:', {
      exitCode: res.status,
      signal: res.signal,
      error: res.error ? (res.error.code || res.error.message) : null,
      sqliteBak,
      walBak,
      jsonBak,
      sqlitePreserved,
      walPreserved,
      jsonPreserved,
      stdout: res.stdout,
      stderr: res.stderr,
    });
    process.exit(1);
  }
  console.log(
    `[E2E PASS] Corrupt SQLite, WAL & JSON backed up (${sqliteBak}, ${walBak}, ${jsonBak}) before clean Raze/re-init`
  );
}

async function main() {
  runCorruptDatabaseBackupPhase();

  console.log('==> [Phase B] Starting Local HTTP + RFC-6455 WebSocket E2E Server & Real Electron 45.2.1...');
  const { server, port } = await startLocalTestServer();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 're-arc-e2e-live-'));
  const userDataDir = path.join(tempRoot, 'userData');
  const downloadsDir = path.join(tempRoot, 'downloads');
  const reportPath = path.join(tempRoot, 'e2e_report.json');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(downloadsDir, { recursive: true });
  // Seed a truncated/corrupt Rust adblock binary cache to verify crash-safe boot recovery & atomic rewrite
  fs.writeFileSync(
    path.join(userDataDir, 'adblocker_rust_engine.bin'),
    Buffer.from('CORRUPT_TRUNCATED_RUST_ENGINE_CACHE_E2E_SIGKILL')
  );

  const hostRules = [
    'MAP yt.rearc-test.local 127.0.0.1',
    'MAP embed.rearc-test.local 127.0.0.1',
    'MAP ad-telemetry.example 127.0.0.1',
    'MAP sso.rearc-test.local 127.0.0.1',
    'MAP app.rearc-test.local 127.0.0.1',
    'MAP enterprise-git.local 127.0.0.1',
    'MAP imasdk.googleapis.com 127.0.0.1',
  ].join(',');

  let stderrLog = '';
  const exitCode = await new Promise((resolve) => {
    const child = spawn(ELECTRON_BIN, ['.'], {
      cwd: APP_DIR,
      env: {
        ...process.env,
        RE_ARC_E2E_TEST: '1',
        RE_ARC_E2E_PORT: String(port),
        RE_ARC_E2E_REPORT_PATH: reportPath,
        RE_ARC_USER_DATA_DIR: userDataDir,
        RE_ARC_DOWNLOADS_DIR: downloadsDir,
        RE_ARC_HOST_RESOLVER_RULES: hostRules,
        RE_ARC_TEST_DANGEROUS_DL_POLICY: 'block',
        RE_ARC_TEST_PERMISSION_POLICY: 'block',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });

    const killer = setTimeout(() => {
      console.error('[E2E TIMEOUT] Electron E2E run exceeded 480s.');
      try { process.kill(-child.pid, 'SIGKILL'); } catch {
        try { child.kill('SIGKILL'); } catch {}
      }
    }, 480000);

    child.stdout.on('data', (chunk) => process.stdout.write(chunk));
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderrLog += text;
      if (!text.includes('DevTools listening')) {
        process.stderr.write(text);
      }
    });

    let exitedInfo = null;
    let pipeCloseTimer = null;
    child.on('exit', (code, signal) => {
      exitedInfo = { code, signal };
      pipeCloseTimer = setTimeout(() => {
        console.error('[E2E PIPE_CLOSE_TIMEOUT] Electron main exited cleanly but descendant still holds stdio; killing process group.', exitedInfo);
        try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      }, 3000);
      pipeCloseTimer.unref?.();
    });

    child.on('close', (code, signal) => {
      clearTimeout(killer);
      if (pipeCloseTimer) clearTimeout(pipeCloseTimer);
      const finalCode = exitedInfo ? (exitedInfo.signal ? 1 : (exitedInfo.code ?? 1)) : (signal ? 1 : (code ?? 1));
      resolve(finalCode);
    });
  });

  try { server.closeAllConnections?.(); } catch {}
  server.close();

  let report = null;
  if (fs.existsSync(reportPath)) {
    report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  }
  fs.rmSync(tempRoot, { recursive: true, force: true });

  const hasMainProcessCrash = /Uncaught Exception:|TypeError: Object has been destroyed/i.test(stderrLog);
  if (!report || exitCode !== 0 || report.failed > 0 || hasMainProcessCrash) {
    console.error('\n[E2E SUITE FAILED]', {
      exitCode,
      hasMainProcessCrash,
      passed: report?.passed || 0,
      failed: report?.failed ?? 'no-report',
      failures: (report?.assertions || []).filter((a) => !a.passed),
    });
    process.exit(1);
  }

  console.log(
    `\n[E2E SUITE PASSED] 100% Green — ${report.passed + 1}/${report.total + 1} Real-Chromium E2E Assertions Verified (Electron ${report.electronVersion} / Chromium ${report.chromiumVersion})`
  );
}

main().catch((err) => {
  console.error('[E2E FATAL]', err);
  process.exit(1);
});
