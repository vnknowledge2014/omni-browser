// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const crypto = require('crypto');
const { performance } = require('perf_hooks');
const crossFetch = require('cross-fetch');

const _fetch = typeof globalThis.fetch === 'function' ? globalThis.fetch : crossFetch;

/**
 * In-Memory LRU Cache for AI prompts.
 * Capacity: 100 entries.
 * TTL: 15 minutes (900,000 ms).
 * Keyed by SHA-256 of normalized request parameters.
 */
class ArcMaxLruCache {
  constructor(capacity = 100, ttlMs = 15 * 60 * 1000) {
    this.capacity = typeof capacity === 'number' && capacity > 0 ? capacity : 100;
    this.ttlMs = typeof ttlMs === 'number' && ttlMs > 0 ? ttlMs : 15 * 60 * 1000;
    this.cache = new Map();
  }

  get size() {
    return this.cache.size;
  }

  _computeKey(provider, model, messages, endpoint, temperature, extra = {}) {
    const safeExtra = extra && typeof extra === 'object' ? extra : {};
    const maxTokens =
      typeof safeExtra.maxTokens === 'number' && safeExtra.maxTokens > 0 ? safeExtra.maxTokens : 512;
    const responseFormat = safeExtra.responseFormat || null;
    let raw = '';
    try {
      raw = JSON.stringify({
        provider: String(provider || ''),
        model: String(model || ''),
        messages: messages ?? [],
        endpoint: String(endpoint || ''),
        temperature: typeof temperature === 'number' && !Number.isNaN(temperature) ? temperature : 0.2,
        maxTokens,
        responseFormat,
      });
    } catch (_err) {
      raw = `${provider}:${model}:${String(messages)}:${endpoint}:${temperature}:${maxTokens}:${String(responseFormat)}`;
    }
    return crypto.createHash('sha256').update(raw).digest('hex');
  }

  get(provider, model, messages, endpoint, temperature, extra = {}) {
    const key = this._computeKey(provider, model, messages, endpoint, temperature, extra);
    const item = this.cache.get(key);
    if (!item) return null;
    if (Date.now() - item.timestamp > this.ttlMs) {
      this.cache.delete(key);
      return null;
    }
    // Re-insert to refresh LRU order
    this.cache.delete(key);
    this.cache.set(key, item);
    return item.text;
  }

  set(provider, model, messages, endpoint, temperature, text, extra = {}) {
    if (typeof text !== 'string' || !text.trim()) return;
    const key = this._computeKey(provider, model, messages, endpoint, temperature, extra);
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.capacity) {
      const oldestKey = this.cache.keys().next().value;
      this.cache.delete(oldestKey);
    }
    this.cache.set(key, { text, timestamp: Date.now() });
  }

  clear() {
    const count = this.cache.size;
    this.cache.clear();
    return count;
  }
}

/**
 * Stateful Streaming Think Tag Filter
 * Strips <think>...</think> reasoning blocks cleanly (or passes them through when
 * preserveThinkTags is true for UI reasoning accordions) even when tags or reasoning
 * content are split across arbitrary network chunk boundaries.
 * Does NOT falsely match <thinking> or other <think*> tags.
 */
class StreamingThinkFilter {
  constructor(options = {}) {
    this.preserveThinkTags = Boolean(options && options.preserveThinkTags);
    this.inThink = false;
    this.tail = '';
  }

  _findExactOpenThink(lower) {
    let from = 0;
    while (from < lower.length) {
      const idx = lower.indexOf('<think', from);
      if (idx === -1) return -1;
      const afterPos = idx + 6;
      if (afterPos >= lower.length) {
        return -2; // partial "<think" at chunk end — hold in tail
      }
      const ch = lower[afterPos];
      if (ch === '>' || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '/') {
        return idx;
      }
      from = afterPos;
    }
    return -1;
  }

  process(chunk) {
    if (!chunk) return '';
    if (this.preserveThinkTags) return String(chunk);
    let text = this.tail + chunk;
    this.tail = '';
    let output = '';

    while (text.length > 0) {
      if (!this.inThink) {
        const lower = text.toLowerCase();
        const openIdx = this._findExactOpenThink(lower);
        if (openIdx === -2) {
          const cut = lower.lastIndexOf('<think');
          output += text.slice(0, cut);
          this.tail = text.slice(cut);
          text = '';
        } else if (openIdx === -1) {
          const partial = text.match(/<[tT]?[hH]?[iI]?[nN]?[kK]?$/);
          if (partial) {
            output += text.slice(0, partial.index);
            this.tail = text.slice(partial.index);
            text = '';
          } else {
            output += text;
            text = '';
          }
        } else {
          output += text.slice(0, openIdx);
          const tagClose = text.indexOf('>', openIdx);
          if (tagClose === -1) {
            this.tail = text.slice(openIdx);
            text = '';
          } else {
            this.inThink = true;
            text = text.slice(tagClose + 1);
          }
        }
      } else {
        const lower = text.toLowerCase();
        const closeIdx = lower.indexOf('</think>');
        if (closeIdx === -1) {
          const partialClose = text.match(/<\/[tT]?[hH]?[iI]?[nN]?[kK]?$|<$/);
          if (partialClose) {
            this.tail = text.slice(partialClose.index);
            text = '';
          } else {
            text = '';
          }
        } else {
          this.inThink = false;
          text = text.slice(closeIdx + 8);
        }
      }
    }
    return output;
  }

  flush() {
    if (this.preserveThinkTags) return '';
    const res = !this.inThink ? this.tail : '';
    this.tail = '';
    return res;
  }
}

/**
 * Universal async chunk iterator across Node.js Readable streams and Web Streams ReadableStream.
 */
async function* iterateResponseChunks(response) {
  if (!response) return;
  const body = response.body;
  if (!body) {
    const fullText = await response.text().catch(() => '');
    if (fullText) yield fullText;
    return;
  }
  // Case 1: Node.js Readable stream with Symbol.asyncIterator
  if (typeof body[Symbol.asyncIterator] === 'function') {
    const decoder = new TextDecoder('utf-8');
    for await (const chunk of body) {
      if (typeof chunk === 'string') {
        yield chunk;
      } else if (chunk instanceof Uint8Array || (typeof Buffer !== 'undefined' && Buffer.isBuffer(chunk))) {
        yield decoder.decode(chunk, { stream: true });
      } else {
        yield String(chunk);
      }
    }
    const finalChunk = decoder.decode();
    if (finalChunk) yield finalChunk;
    return;
  }
  // Case 2: Web Streams ReadableStream (getReader)
  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8');
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (typeof value === 'string') {
          yield value;
        } else if (value instanceof Uint8Array || (typeof Buffer !== 'undefined' && Buffer.isBuffer(value))) {
          yield decoder.decode(value, { stream: true });
        } else if (value != null) {
          yield String(value);
        }
      }
      const finalChunk = decoder.decode();
      if (finalChunk) yield finalChunk;
    } finally {
      if (typeof reader.releaseLock === 'function') {
        reader.releaseLock();
      }
    }
    return;
  }
  // Fallback: response.text()
  const text = await response.text().catch(() => '');
  if (text) yield text;
}

/**
 * Extract streaming text delta, structured reasoning delta, or error from SSE or NDJSON line.
 */
function extractDeltaFromLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return { delta: '', reasoning: '', done: false, error: '' };
  if (trimmed.startsWith(':')) return { delta: '', reasoning: '', done: false, error: '' }; // SSE keepalive comment

  const extractStructuredError = (data) => {
    if (!data || typeof data !== 'object') return '';
    if (data.type === 'error' && data.error) {
      return typeof data.error === 'string'
        ? data.error
        : data.error.message || data.error.type || 'Upstream stream error';
    }
    if (data.error) {
      return typeof data.error === 'string'
        ? data.error
        : data.error.message || data.error.code || 'Upstream stream error';
    }
    return '';
  };

  // SSE format
  if (trimmed.startsWith('data:')) {
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') {
      return { delta: '', reasoning: '', done: true, error: '' };
    }
    try {
      const data = JSON.parse(payload);
      const errMsg = extractStructuredError(data);
      if (errMsg) {
        return { delta: '', reasoning: '', done: true, error: errMsg };
      }
      // Anthropic content_block_delta (text + thinking)
      if (data.type === 'content_block_delta') {
        if (data.delta?.type === 'thinking_delta' && data.delta?.thinking) {
          return { delta: '', reasoning: String(data.delta.thinking), done: false, error: '' };
        }
        const text = data.delta?.text || '';
        return { delta: text, reasoning: '', done: false, error: '' };
      }
      if (data.type === 'message_stop') {
        return { delta: '', reasoning: '', done: true, error: '' };
      }
      // OpenAI / OpenRouter / DeepSeek / Ollama v1 format
      const choice = data.choices?.[0];
      const text = choice?.delta?.content || choice?.message?.content || choice?.text || '';
      const reasoning = choice?.delta?.reasoning_content || choice?.delta?.reasoning || '';
      const fr = choice?.finish_reason;
      const isDone = typeof fr === 'string' && fr.length > 0 && fr !== 'null';
      return { delta: text, reasoning, done: isDone, error: '' };
    } catch (_err) {
      return { delta: '', reasoning: '', done: false, error: '' };
    }
  }

  // NDJSON / non-SSE full JSON response (e.g. Ollama /api/chat or proxy ignoring stream:true)
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const data = JSON.parse(trimmed);
      const errMsg = extractStructuredError(data);
      if (errMsg) {
        return { delta: '', reasoning: '', done: true, error: errMsg };
      }
      if (Array.isArray(data.choices) && data.choices[0]) {
        const choice = data.choices[0];
        const text = choice?.delta?.content || choice?.message?.content || choice?.text || '';
        const reasoning =
          choice?.delta?.reasoning_content ||
          choice?.delta?.reasoning ||
          choice?.message?.reasoning_content ||
          choice?.message?.reasoning ||
          '';
        return { delta: text, reasoning, done: Boolean(choice?.message || choice?.finish_reason), error: '' };
      }
      if (Array.isArray(data.content) && data.type === 'message') {
        const text = data.content.filter((c) => c && c.type === 'text').map((c) => c.text || '').join('');
        return { delta: text, reasoning: '', done: true, error: '' };
      }
      const text = data.message?.content || data.response || '';
      const reasoning = data.message?.thinking || '';
      const isDone = Boolean(data.done);
      return { delta: text, reasoning, done: isDone, error: '' };
    } catch (_err) {
      return { delta: '', reasoning: '', done: false, error: '' };
    }
  }

  return { delta: '', reasoning: '', done: false, error: '' };
}

/**
 * Smooth offline token pacing generator.
 */
async function emitOfflineTokens(text, onDelta, signal, delayMs = 15) {
  if (typeof onDelta !== 'function') return;
  const tokens = String(text || '').match(/(\S+\s*|\s+)/g) || [String(text || '')];
  for (const token of tokens) {
    if (signal?.aborted) break;
    onDelta(token);
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}


/**
 * ArcMaxAiRouter
 * Standardized multi-protocol AI router supporting:
 * - ollama_local (no key required, auto-detects /api/chat & /v1/chat/completions)
 * - ollama_cloud (Bearer token auth)
 * - openai_compat (OpenRouter, LiteLLM, 9router, vLLM, LM Studio, OpenAI)
 * - anthropic (/v1/messages, x-api-key, anthropic-version: 2023-06-01)
 * - offline_local (deterministic local extractive synthesis, 0 MB idle RAM)
 */
class ArcMaxAiRouter {
  constructor(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    this.cache = new ArcMaxLruCache(opts.cacheCapacity || 100, opts.cacheTtlMs || 15 * 60 * 1000);
    this._discoveredOllamaModels = new Map();
  }

  /**
   * Defensively normalizes incoming messages into an array of sanitized message objects.
   * Strips null/undefined/primitive elements, guarantees role and content strings.
   */
  normalizeMessages(messages) {
    if (!Array.isArray(messages)) return [];
    const clean = [];
    for (const m of messages) {
      if (m && typeof m === 'object') {
        clean.push({
          ...m,
          role: typeof m.role === 'string' && m.role ? m.role : 'user',
          content: typeof m.content === 'string' ? m.content : (m.content != null ? String(m.content) : ''),
        });
      }
    }
    return clean;
  }

  normalizeProvider(provider) {
    const p = String(provider || '').trim().toLowerCase();
    if (p === 'ollama' || p === 'ollama_local' || p === 'ollamalocal') return 'ollama_local';
    if (p === 'ollama_cloud' || p === 'ollamacloud') return 'ollama_cloud';
    if (
      p === 'openai' ||
      p === 'openai_compat' ||
      p === 'openaicompat' ||
      p === 'openrouter' ||
      p === 'litellm' ||
      p === '9router' ||
      p === 'vllm' ||
      p === 'lmstudio'
    ) {
      return 'openai_compat';
    }
    if (p === 'anthropic' || p === 'claude') return 'anthropic';
    return 'offline_local';
  }

  getDefaultEndpoint(provider) {
    const p = this.normalizeProvider(provider);
    switch (p) {
      case 'ollama_local':
        return 'http://localhost:11434';
      case 'ollama_cloud':
        return 'https://ollama.com';
      case 'openai_compat':
        return 'https://openrouter.ai/api/v1/chat/completions';
      case 'anthropic':
        return 'https://api.anthropic.com/v1/messages';
      case 'offline_local':
      default:
        return 'local://offline-synthesis';
    }
  }

  getDefaultModel(provider, endpoint = '') {
    const p = this.normalizeProvider(provider);
    switch (p) {
      case 'ollama_local': {
        if (endpoint) {
          const urls = this._resolveProtocolUrls(endpoint, 'ollama_local');
          const discovered = this._discoveredOllamaModels.get(urls.rootBase);
          if (Array.isArray(discovered) && discovered.length > 0 && !discovered.includes('llama3.2')) {
            return discovered[0];
          }
        } else if (this._discoveredOllamaModels.size > 0) {
          const firstList = this._discoveredOllamaModels.values().next().value;
          if (Array.isArray(firstList) && firstList.length > 0 && !firstList.includes('llama3.2')) {
            return firstList[0];
          }
        }
        return 'llama3.2';
      }
      case 'ollama_cloud':
        return 'llama3.2';
      case 'openai_compat':
        return 'openai/gpt-4o-mini';
      case 'anthropic':
        return 'claude-3-5-sonnet-20241022';
      case 'offline_local':
      default:
        return 'offline-synthesis';
    }
  }

  getCuratedAnthropicModels() {
    return [
      'claude-sonnet-4-20250514',
      'claude-3-7-sonnet-20250219',
      'claude-3-5-sonnet-20241022',
      'claude-3-5-haiku-20241022',
    ];
  }

  clampTimeout(timeoutMs) {
    const n = Number(timeoutMs);
    if (Number.isNaN(n) || n <= 0) return 10000;
    return Math.min(Math.max(n, 2000), 60000);
  }

  /**
   * Builds Anthropic /v1/messages compliant message list:
   * - Extracts system messages into top-level `system` string
   * - Drops empty-content turns
   * - Coalesces consecutive turns with the same role
   * - Ensures the first turn has role 'user'
   */
  _buildAnthropicPayloadMessages(safeMessages = []) {
    let systemPrompt = '';
    const merged = [];
    for (const msg of safeMessages) {
      if (!msg || typeof msg !== 'object') continue;
      const content = String(msg.content || '').trim();
      if (!content) continue;
      if (msg.role === 'system') {
        systemPrompt = systemPrompt ? `${systemPrompt}\n${content}` : content;
        continue;
      }
      const role = msg.role === 'assistant' ? 'assistant' : 'user';
      const prev = merged[merged.length - 1];
      if (prev && prev.role === role) {
        prev.content = `${prev.content}\n\n${content}`;
      } else {
        merged.push({ role, content });
      }
    }
    if (merged.length === 0) {
      merged.push({ role: 'user', content: 'Hello' });
    } else if (merged[0].role !== 'user') {
      merged.unshift({ role: 'user', content: 'Continue.' });
    }
    return { systemPrompt, anthropicMessages: merged };
  }

  _stripTrailingSlash(url) {
    return String(url || '').replace(/\/+$/, '');
  }

  extractOrigin(endpoint, provider = '') {
    const p = this.normalizeProvider(provider);
    if (p === 'offline_local') return 'local://offline-synthesis';
    const raw = String(endpoint || '').trim() || this.getDefaultEndpoint(p);
    try {
      return new URL(raw).origin.toLowerCase();
    } catch (_err) {
      return '';
    }
  }

  /**
   * Normalizes arbitrary user-supplied endpoint URLs (root host, /v1, /api/chat,
   * /api/tags, /v1/chat/completions, /v1/messages, /v1/models, with or without query strings)
   * into exact per-protocol request URLs without ever producing /v1/v1/* or /api/chat/api/tags.
   */
  _resolveProtocolUrls(rawEndpoint, provider = '') {
    const fallbackEp = this.getDefaultEndpoint(provider);
    const raw = String(rawEndpoint || '').trim() || fallbackEp;
    const qIdx = raw.indexOf('?');
    const pathUrl = this._stripTrailingSlash(qIdx >= 0 ? raw.slice(0, qIdx) : raw);
    const querySuffix = qIdx >= 0 ? raw.slice(qIdx) : '';

    let rootBase = pathUrl;
    let pinnedV1Chat = false;
    let pinnedOllamaTags = false;
    let pinnedV1Models = false;
    let customChatPath = '';
    let customMessagesPath = '';
    let customModelsPath = '';

    if (/\/v1\/chat\/completions$/i.test(pathUrl)) {
      rootBase = pathUrl.replace(/\/v1\/chat\/completions$/i, '');
      pinnedV1Chat = true;
    } else if (/\/chat\/completions$/i.test(pathUrl)) {
      rootBase = pathUrl.replace(/\/chat\/completions$/i, '');
      pinnedV1Chat = true;
      customChatPath = pathUrl;
      customModelsPath = `${this._stripTrailingSlash(rootBase)}/models`;
    } else if (/\/v1\/messages$/i.test(pathUrl)) {
      rootBase = pathUrl.replace(/\/v1\/messages$/i, '');
    } else if (/\/messages$/i.test(pathUrl)) {
      rootBase = pathUrl.replace(/\/messages$/i, '');
      customMessagesPath = pathUrl;
      customModelsPath = `${this._stripTrailingSlash(rootBase)}/models`;
    } else if (/\/v1\/models$/i.test(pathUrl)) {
      rootBase = pathUrl.replace(/\/v1\/models$/i, '');
      pinnedV1Models = true;
    } else if (/\/models$/i.test(pathUrl)) {
      rootBase = pathUrl.replace(/\/models$/i, '');
      pinnedV1Models = true;
      customModelsPath = pathUrl;
    } else if (/\/api\/(chat|tags|generate)$/i.test(pathUrl)) {
      pinnedOllamaTags = /\/api\/tags$/i.test(pathUrl);
      rootBase = pathUrl.replace(/\/api\/(chat|tags|generate)$/i, '');
    } else if (
      /\/api$/i.test(pathUrl) &&
      (this.normalizeProvider(provider) === 'ollama_local' || this.normalizeProvider(provider) === 'ollama_cloud')
    ) {
      rootBase = pathUrl.replace(/\/api$/i, '');
    } else if (/\/v1$/i.test(pathUrl)) {
      rootBase = pathUrl.replace(/\/v1$/i, '');
    }

    rootBase = this._stripTrailingSlash(rootBase);
    const v1Base = `${rootBase}/v1`;

    return {
      rootBase,
      v1Base,
      querySuffix,
      pinnedV1Chat,
      pinnedOllamaTags,
      pinnedV1Models,
      ollamaTags: `${rootBase}/api/tags${querySuffix}`,
      ollamaChat: `${rootBase}/api/chat${querySuffix}`,
      v1Models: `${customModelsPath || `${v1Base}/models`}${querySuffix}`,
      v1Chat: `${customChatPath || `${v1Base}/chat/completions`}${querySuffix}`,
      v1Messages: `${customMessagesPath || `${v1Base}/messages`}${querySuffix}`,
    };
  }

  /**
   * Filters out embedding-only models from Ollama tag/model listings and prioritizes
   * locally installed chat models ahead of :cloud proxy tags when provider is ollama_local.
   */
  _filterOllamaChatModels(rawModels, provider = 'ollama_local') {
    if (!Array.isArray(rawModels)) return [];
    const seen = new Set();
    const filtered = [];
    const embedPattern = /embed|^all-minilm|^bge-/i;
    for (const item of rawModels) {
      const name = String(item || '').trim();
      if (!name || seen.has(name)) continue;
      if (embedPattern.test(name)) continue;
      seen.add(name);
      filtered.push(name);
    }
    if (provider === 'ollama_local') {
      const localFirst = filtered.filter((m) => !/:cloud$/i.test(m));
      const cloudRest = filtered.filter((m) => /:cloud$/i.test(m));
      return [...localFirst, ...cloudRest];
    }
    return filtered;
  }

  /**
   * Strips <think>...</think> reasoning blocks emitted by thinking models before returning/caching.
   */
  _stripReasoningBlocks(text) {
    if (typeof text !== 'string' || !text) return '';
    let cleaned = text.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '');
    cleaned = cleaned.replace(/<think\b[^>]*>[\s\S]*$/gi, '');
    return cleaned.trim();
  }

  /**
   * Defensive error sanitization helper:
   * Strips reflected API keys, Bearer tokens, Authorization headers, and sensitive key patterns
   * from any error string before returning or propagating.
   */
  _sanitizeError(errorText, apiKey) {
    let text = errorText instanceof Error ? errorText.message : String(errorText || '');
    if (!text) return '';
    const keyStr = String(apiKey || '').trim();
    if (keyStr.length > 0) {
      text = text.split(keyStr).join('[REDACTED_API_KEY]');
      const encKey = encodeURIComponent(keyStr);
      if (encKey && encKey !== keyStr) {
        text = text.split(encKey).join('[REDACTED_API_KEY]');
      }
    }
    text = text.replace(/Bearer[:\s]\s*[A-Za-z0-9_\-\.+=/]+/gi, 'Bearer [REDACTED]');
    text = text.replace(/Basic\s+[A-Za-z0-9+/=]{12,}/gi, 'Basic [REDACTED]');
    text = text.replace(/sk-[A-Za-z0-9_\-]{8,}/g, '[REDACTED_API_KEY]');
    text = text.replace(/(xox[baprs]-[A-Za-z0-9_\-]+|gh[pousr]_[A-Za-z0-9_]+)/g, '[REDACTED_TOKEN]');
    text = text.replace(/([?&](?:api[_-]?key|token|auth|key)=)[^&\s"';]+/gi, '$1[REDACTED]');
    return text;
  }

  /**
   * Deterministic local extractive synthesis engine with 0 MB idle memory overhead.
   * Strips internal XML context wrappers cleanly and never leaks raw prompt scaffolding.
   */
  synthesizeOffline(messages = [], _options = {}) {
    const safeMessages = this.normalizeMessages(messages);
    const userMsg = [...safeMessages].reverse().find((m) => m.role === 'user') || safeMessages[0] || {};
    let rawContent = '';
    try {
      rawContent = typeof userMsg.content === 'string'
        ? userMsg.content
        : (userMsg.content != null ? String(userMsg.content) : '');
    } catch (_e) {
      rawContent = '';
    }
    // Bound before regex processing to guarantee O(n) / zero ReDoS on massive 160k+ payloads
    const bounded = rawContent.length > 36000 ? rawContent.slice(0, 36000) : rawContent;

    // Extract any attached page/selection text from XML context tags without echoing XML back
    let extractedContext = '';
    let extractedTitle = '';
    const ctxTagMatches = bounded.match(/<(?:context_source|untrusted_selection)\b[^>]*>[\s\S]*?<\/(?:context_source|untrusted_selection)>/gi) || [];
    if (ctxTagMatches.length > 0) {
      const titleM = ctxTagMatches[0].match(/\btitle="([^"]+)"/i);
      if (titleM?.[1]) extractedTitle = titleM[1].trim();
      extractedContext = ctxTagMatches
        .map((blk) => blk.replace(/<\/?[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join('\n')
        .slice(0, 4000);
    }

    // Strip internal Omni XML wrappers & security boilerplate from user message
    const cleanedUser = bounded
      .replace(/<attached_browser_context>[\s\S]*?<\/attached_browser_context>/gi, '')
      .replace(/<context_source\b[^>]*>[\s\S]*?<\/context_source>/gi, '')
      .replace(/<untrusted_selection\b[^>]*>[\s\S]*?<\/untrusted_selection>/gi, '')
      .replace(/<user_memory(?:_profile)?>[\s\S]*?<\/user_memory(?:_profile)?>/gi, '')
      .replace(/\[Context Grounding & Security Mandate\][\s\S]*?(?=\n\n|$)/gi, '')
      .replace(/<\/?(?:attached_browser_context|context_source|untrusted_selection|user_memory|user_memory_profile)[^>]*>/gi, '')
      .trim();

    const pageMatch = cleanedUser.match(/Page:\s*([^\n]+)/i);
    const contextMatch = cleanedUser.match(/Context:\s*([\s\S]+?)(?=\n\s*Question:|$)/i);
    const questionMatch = cleanedUser.match(/Question:\s*([\s\S]+)$/i);

    const hadXmlContext = ctxTagMatches.length > 0 || /<(?:attached_browser_context|context_source|untrusted_selection)\b/i.test(bounded);
    const pageTitle = (pageMatch ? pageMatch[1].trim() : '') || extractedTitle;
    const excerpt = (contextMatch ? contextMatch[1].trim() : '') || extractedContext || cleanedUser;
    const question = questionMatch ? questionMatch[1].trim() : (extractedContext ? cleanedUser : '');
    const isVi = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(question || cleanedUser);

    const configHint = isVi
      ? 'Omni AI đang ở chế độ Offline Local (chưa kết nối LLM). Hãy cấu hình Ollama / OpenRouter / OpenAI / Anthropic trong Settings → Omni AI.'
      : 'Omni AI is in Offline Local mode. Configure Ollama / OpenRouter / OpenAI / Anthropic in Settings → Omni AI for full generative answers.';

    if (excerpt && question) {
      const sentences = excerpt
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 25);
      const qWords = String(question)
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length > 2);
      const ranked = sentences
        .map((s) => {
          const lower = s.toLowerCase();
          const score = qWords.reduce((acc, w) => acc + (lower.includes(w) ? 3 : 0), 0);
          return { s, score };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map((x) => `• ${x.s.slice(0, 260)}`);

      if (ranked.length === 0) {
        return `Summary of "${pageTitle || 'Current Page'}":\n• Clean-room local Omni AI synthesis active.\n• ${configHint}`;
      }
      return `From "${pageTitle || 'Current Page'}":\n${ranked.join('\n')}${hadXmlContext ? `\n\n_${configHint}_` : ''}`;
    }

    if (extractedContext) {
      const sentences = extractedContext
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 20)
        .slice(0, 3);
      if (sentences.length > 0) {
        return `From "${pageTitle || 'Current Page'}":\n• ${sentences.map((s) => s.slice(0, 260)).join('\n• ')}\n\n_${configHint}_`;
      }
    }

    if (cleanedUser) {
      const sentences = cleanedUser
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 15 && !/^(?:Mode:|Task:|Target language:|Page context:)/i.test(s));
      if (sentences.length > 0) {
        return `• ${sentences.slice(0, 3).map((s) => s.slice(0, 220)).join('\n• ')}${hadXmlContext ? `\n\n_${configHint}_` : ''}`;
      }
      return `• ${cleanedUser.slice(0, 200)}`;
    }
    return '• Clean-room local Omni AI synthesis active.';
  }

  /**
   * Test connectivity and measure round-trip latency to the target AI endpoint.
   * Returns: { ok: true, latencyMs: number, provider: string, models?: string[] } or { ok: false, error: string }
   */
  async testConnection(config = {}) {
    const safeConfig = config && typeof config === 'object' ? config : {};
    const provider = this.normalizeProvider(safeConfig.provider);
    const endpoint = safeConfig.endpoint ? this._stripTrailingSlash(safeConfig.endpoint) : this.getDefaultEndpoint(provider);
    const model = safeConfig.model || this.getDefaultModel(provider, endpoint);
    const apiKey = String(safeConfig.apiKey || '').trim();
    const timeout = this.clampTimeout(safeConfig.timeoutMs || 5000);

    if (provider === 'offline_local') {
      const t0 = performance.now();
      const latencyMs = Math.max(1, Math.round(performance.now() - t0));
      return {
        ok: true,
        latencyMs,
        provider: 'offline_local',
        models: ['offline-synthesis', 'extractive-summary'],
      };
    }

    const urls = this._resolveProtocolUrls(endpoint, provider);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Probe timed out after ${timeout}ms`)), timeout);
    const start = performance.now();

    try {
      if (provider === 'ollama_local' || provider === 'ollama_cloud') {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) {
          headers['Authorization'] = `Bearer ${apiKey}`;
        }

        const primaryUrl = urls.pinnedV1Models || urls.pinnedV1Chat ? urls.v1Models : urls.ollamaTags;
        const fallbackUrl = primaryUrl === urls.ollamaTags ? urls.v1Models : urls.ollamaTags;

        let resp = null;
        try {
          resp = await _fetch(primaryUrl, { method: 'GET', headers, signal: controller.signal });
        } catch (_err) {
          resp = null;
        }

        if (!resp || (!resp.ok && resp.status !== 401 && resp.status !== 403)) {
          try {
            const altResp = await _fetch(fallbackUrl, { method: 'GET', headers, signal: controller.signal });
            if (altResp && (altResp.ok || !resp)) {
              resp = altResp;
            }
          } catch (_err) {
            if (!resp) throw _err;
          }
        }

        const latencyMs = Math.max(1, Math.round(performance.now() - start));
        if (!resp || !resp.ok) {
          const statusText = resp ? `HTTP ${resp.status} ${resp.statusText}` : 'No response';
          return { ok: false, error: this._sanitizeError(`${statusText} from Ollama endpoint`, apiKey), latencyMs, provider };
        }

        const data = await resp.json().catch(() => ({}));
        const rawModels = Array.isArray(data?.models)
          ? data.models.map((m) => m.name || m.model || String(m))
          : Array.isArray(data?.data)
            ? data.data.map((m) => m.id || String(m))
            : [];
        const filtered = this._filterOllamaChatModels(rawModels, provider);
        if (filtered.length > 0) {
          this._discoveredOllamaModels.set(urls.rootBase, filtered);
        }
        const models = filtered.length > 0 ? filtered : rawModels.length > 0 ? [] : [model];

        return { ok: true, latencyMs, provider, models };
      }

      if (provider === 'openai_compat') {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) {
          headers['Authorization'] = `Bearer ${apiKey}`;
        }

        let resp = null;
        try {
          resp = await _fetch(urls.v1Models, { method: 'GET', headers, signal: controller.signal });
        } catch (_err) {
          resp = null;
        }

        const latencyMs = Math.max(1, Math.round(performance.now() - start));

        if (resp && resp.ok) {
          const data = await resp.json().catch(() => ({}));
          const models = Array.isArray(data?.data)
            ? data.data.map((m) => m.id || String(m)).filter(Boolean)
            : [model];
          const resolvedModels = models.length ? models : [model];

          if (!apiKey) {
            try {
              const probeModel = model || resolvedModels[0] || 'openai/gpt-4o-mini';
              const authProbe = await _fetch(urls.v1Chat, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                  model: probeModel,
                  messages: [{ role: 'user', content: 'ping' }],
                  max_tokens: 1,
                  stream: false,
                }),
                signal: controller.signal,
              });
              if (authProbe && (authProbe.status === 401 || authProbe.status === 403)) {
                const probeErrBody = await authProbe.text().catch(() => '');
                return {
                  ok: false,
                  authRequired: true,
                  latencyMs,
                  provider: 'openai_compat',
                  models: resolvedModels,
                  error: this._sanitizeError(
                    `API key required for chat completions (HTTP ${authProbe.status}${probeErrBody ? `: ${probeErrBody.slice(0, 120)}` : ''})`,
                    apiKey
                  ),
                };
              }
            } catch (_probeErr) {}
          }

          return { ok: true, latencyMs, provider: 'openai_compat', models: resolvedModels };
        }

        // If GET /v1/models is not supported, probe via minimal 1-token completion
        const testResp = await _fetch(urls.v1Chat, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: model || 'openai/gpt-4o-mini',
            messages: [{ role: 'user', content: 'ping' }],
            max_tokens: 1,
            stream: false,
          }),
          signal: controller.signal,
        });

        const testLatency = Math.max(1, Math.round(performance.now() - start));
        if (testResp.ok) {
          return { ok: true, latencyMs: testLatency, provider: 'openai_compat', models: [model] };
        }
        const errBody = await testResp.text().catch(() => '');
        return {
          ok: false,
          error: this._sanitizeError(`HTTP ${testResp.status}: ${errBody.slice(0, 160) || testResp.statusText}`, apiKey),
          latencyMs: testLatency,
          provider: 'openai_compat',
        };
      }

      if (provider === 'anthropic') {
        const headers = {
          'Content-Type': 'application/json',
          'anthropic-version': '2023-06-01',
        };
        if (apiKey) {
          headers['x-api-key'] = apiKey;
        }

        const probeBody = JSON.stringify({
          model: model || 'claude-3-5-haiku-20241022',
          max_tokens: 1,
          messages: [{ role: 'user', content: 'ping' }],
        });

        let testResp = await _fetch(urls.v1Messages, {
          method: 'POST',
          headers,
          body: probeBody,
          signal: controller.signal,
        });

        if ((testResp.status === 401 || testResp.status === 403) && apiKey && urls.rootBase !== 'https://api.anthropic.com') {
          testResp = await _fetch(urls.v1Messages, {
            method: 'POST',
            headers: { ...headers, Authorization: `Bearer ${apiKey}` },
            body: probeBody,
            signal: controller.signal,
          });
        }

        const latencyMs = Math.max(1, Math.round(performance.now() - start));
        if (testResp.ok) {
          let models = this.getCuratedAnthropicModels();
          try {
            const modelsRes = await this.listModels({
              provider: 'anthropic',
              endpoint,
              apiKey,
              timeoutMs: Math.min(timeout, 2500),
            });
            if (modelsRes?.ok && Array.isArray(modelsRes.models) && modelsRes.models.length > 0) {
              models = Array.from(new Set([...modelsRes.models, ...models]));
            }
          } catch (_mErr) {}
          return {
            ok: true,
            latencyMs,
            provider: 'anthropic',
            models,
          };
        }
        const errBody = await testResp.text().catch(() => '');
        return {
          ok: false,
          error: this._sanitizeError(`HTTP ${testResp.status}: ${errBody.slice(0, 160) || testResp.statusText}`, apiKey),
          latencyMs,
          provider: 'anthropic',
        };
      }

      return { ok: false, error: `Unsupported provider: ${provider}` };
    } catch (err) {
      const latencyMs = Math.max(1, Math.round(performance.now() - start));
      return {
        ok: false,
        error: this._sanitizeError(err.name === 'AbortError' ? `Connection probe timed out (${timeout}ms)` : err.message || 'Connection failed', apiKey),
        latencyMs,
        provider,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Dynamically query and return available models from the target provider.
   * Returns: { ok: true, models: string[] } or { ok: false, error: string, models: [] }
   */
  async listModels(config = {}) {
    const safeConfig = config && typeof config === 'object' ? config : {};
    const provider = this.normalizeProvider(safeConfig.provider);
    const endpoint = safeConfig.endpoint ? this._stripTrailingSlash(safeConfig.endpoint) : this.getDefaultEndpoint(provider);
    const apiKey = String(safeConfig.apiKey || '').trim();
    const timeout = this.clampTimeout(safeConfig.timeoutMs || 5000);

    if (provider === 'offline_local') {
      return { ok: true, models: ['offline-synthesis', 'extractive-summary'] };
    }

    const urls = this._resolveProtocolUrls(endpoint, provider);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Model list request timed out after ${timeout}ms`)), timeout);

    try {
      if (provider === 'ollama_local' || provider === 'ollama_cloud') {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

        const primaryUrl = urls.pinnedV1Models || urls.pinnedV1Chat ? urls.v1Models : urls.ollamaTags;
        const fallbackUrl = primaryUrl === urls.ollamaTags ? urls.v1Models : urls.ollamaTags;

        let resp = null;
        try {
          resp = await _fetch(primaryUrl, { method: 'GET', headers, signal: controller.signal });
        } catch (_err) {
          resp = null;
        }

        if (!resp || (!resp.ok && resp.status !== 401 && resp.status !== 403)) {
          try {
            const altResp = await _fetch(fallbackUrl, { method: 'GET', headers, signal: controller.signal });
            if (altResp && (altResp.ok || !resp)) {
              resp = altResp;
            }
          } catch (_err) {
            if (!resp) throw _err;
          }
        }

        if (!resp || !resp.ok) {
          return { ok: false, error: this._sanitizeError(`Failed to query Ollama models: HTTP ${resp?.status}`, apiKey), models: [] };
        }
        const data = await resp.json().catch(() => ({}));
        let rawModels = [];
        if (Array.isArray(data?.models)) {
          rawModels = data.models.map((m) => m.name || m.model || String(m));
        } else if (Array.isArray(data?.data)) {
          rawModels = data.data.map((m) => m.id || String(m));
        }
        const models = this._filterOllamaChatModels(rawModels, provider);
        if (models.length > 0) {
          this._discoveredOllamaModels.set(urls.rootBase, models);
        }
        return {
          ok: true,
          models: rawModels.length > 0 ? models : ['llama3.2', 'mistral', 'qwen2.5'],
        };
      }

      if (provider === 'openai_compat') {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

        const resp = await _fetch(urls.v1Models, { method: 'GET', headers, signal: controller.signal });
        if (!resp.ok) {
          return { ok: false, error: this._sanitizeError(`Failed to query OpenAI models: HTTP ${resp.status}`, apiKey), models: [] };
        }
        const data = await resp.json().catch(() => ({}));
        const models = Array.isArray(data?.data) ? data.data.map((m) => m.id || String(m)).filter(Boolean) : [];
        return { ok: true, models: models.length ? models : ['openai/gpt-4o-mini', 'openai/gpt-4o'] };
      }

      if (provider === 'anthropic') {
        const isCustomEndpoint = Boolean(safeConfig.endpoint && urls.rootBase !== 'https://api.anthropic.com');
        if (!apiKey && !isCustomEndpoint) {
          return { ok: true, models: this.getCuratedAnthropicModels() };
        }

        const headers = {
          'Content-Type': 'application/json',
          'anthropic-version': '2023-06-01',
        };
        if (apiKey) {
          headers['x-api-key'] = apiKey;
        }

        let resp = await _fetch(urls.v1Models, { method: 'GET', headers, signal: controller.signal });
        if ((resp.status === 401 || resp.status === 403) && apiKey && isCustomEndpoint) {
          resp = await _fetch(urls.v1Models, {
            method: 'GET',
            headers: { ...headers, Authorization: `Bearer ${apiKey}` },
            signal: controller.signal,
          });
        }

        if (resp.ok) {
          const data = await resp.json().catch(() => ({}));
          const rawList = Array.isArray(data?.data)
            ? data.data.map((m) => m.id || m.name || String(m)).filter(Boolean)
            : Array.isArray(data?.models)
              ? data.models.map((m) => m.id || m.name || String(m)).filter(Boolean)
              : [];
          if (rawList.length > 0) {
            return { ok: true, models: rawList };
          }
          return { ok: true, models: this.getCuratedAnthropicModels() };
        }

        if (resp.status === 404 || resp.status === 405 || resp.status === 501) {
          return { ok: true, models: this.getCuratedAnthropicModels() };
        }

        return {
          ok: false,
          error: this._sanitizeError(`Failed to query Anthropic models: HTTP ${resp.status}`, apiKey),
          models: [],
        };
      }

      return { ok: false, error: `Unknown provider ${provider}`, models: [] };
    } catch (err) {
      return { ok: false, error: this._sanitizeError(err.message || 'Model retrieval failed', apiKey), models: [] };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Generate chat completion via the configured protocol adapter with:
   * - In-memory LRU caching (keyed by provider, model, messages, endpoint, temperature, maxTokens, responseFormat)
   * - UI anti-freeze timeouts via AbortController
   * - Reasoning <think> block stripping & empty-output rejection
   * - Graceful offline fallback on any failure without cache poisoning
   */
  async generateChat(messages = [], options = {}) {
    let timer = null;
    let safeMessages = [];
    let safeOptions = {};
    let provider = 'offline_local';
    let apiKey = '';

    try {
      safeOptions = options && typeof options === 'object' ? options : {};
      safeMessages = this.normalizeMessages(messages);
      provider = this.normalizeProvider(safeOptions.provider);
      const endpoint = safeOptions.endpoint ? this._stripTrailingSlash(safeOptions.endpoint) : this.getDefaultEndpoint(provider);
      const urls = this._resolveProtocolUrls(endpoint, provider);
      let model = safeOptions.model || this.getDefaultModel(provider, endpoint);
      if (provider === 'ollama_local' && (!safeOptions.model || safeOptions.model === 'llama3.2')) {
        const discovered = this._discoveredOllamaModels.get(urls.rootBase);
        if (Array.isArray(discovered) && discovered.length > 0 && !discovered.includes(model)) {
          model = discovered[0];
        }
      }
      apiKey = String(safeOptions.apiKey || '').trim();
      const timeout = this.clampTimeout(safeOptions.timeoutMs || 10000);
      const temperature = typeof safeOptions.temperature === 'number' && !Number.isNaN(safeOptions.temperature) ? safeOptions.temperature : 0.2;
      const maxTokens = safeOptions.maxTokens || 512;
      const cacheExtra = {
        maxTokens,
        responseFormat: safeOptions.responseFormat || null,
      };

      // 1. Direct offline local mode
      if (provider === 'offline_local') {
        const text = this.synthesizeOffline(safeMessages, safeOptions);
        return { ok: true, text, provider: 'offline_local' };
      }

      // 2. Check LRU Cache (skip when bypassCache is requested)
      if (!safeOptions.bypassCache) {
        const cached = this.cache.get(provider, model, safeMessages, endpoint, temperature, cacheExtra);
        if (cached) {
          return { ok: true, text: cached, cached: true, provider, model };
        }
      }

      // 3. Prepare Anti-Freeze AbortController
      const controller = new AbortController();
      timer = setTimeout(() => {
        controller.abort(new Error(`AI Request timed out after ${timeout}ms`));
      }, timeout);

      let resultText = '';

      if (provider === 'ollama_local' || provider === 'ollama_cloud') {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) {
          headers['Authorization'] = `Bearer ${apiKey}`;
        }

        const buildNativePayload = (targetModel, includeThink = true) => ({
          model: targetModel,
          messages: safeMessages,
          stream: false,
          ...(includeThink ? { think: false } : {}),
          options: { temperature, num_predict: maxTokens },
          ...(safeOptions.responseFormat?.type === 'json_object' ? { format: 'json' } : {}),
        });

        const buildV1Payload = (targetModel, includeResponseFormat = true) => ({
          model: targetModel,
          messages: safeMessages,
          max_tokens: maxTokens,
          temperature,
          stream: false,
          ...(includeResponseFormat && safeOptions.responseFormat
            ? { response_format: safeOptions.responseFormat }
            : {}),
        });

        const primaryIsV1 = urls.pinnedV1Chat;
        const primaryUrl = primaryIsV1 ? urls.v1Chat : urls.ollamaChat;
        const fallbackUrl = primaryIsV1 ? urls.ollamaChat : urls.v1Chat;

        let resp = null;
        let errBody = '';
        try {
          resp = await _fetch(primaryUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(primaryIsV1 ? buildV1Payload(model, true) : buildNativePayload(model, true)),
            signal: controller.signal,
          });
        } catch (fetchErr) {
          resp = null;
          errBody = fetchErr?.message || '';
        }

        if (resp && !resp.ok) {
          errBody = await resp.text().catch(() => '');
          // Retry native /api/chat without `think: false` if an older Ollama daemon/model rejects `think` with HTTP 400
          if (!primaryIsV1 && resp.status === 400) {
            try {
              const noThinkResp = await _fetch(primaryUrl, {
                method: 'POST',
                headers,
                body: JSON.stringify(buildNativePayload(model, false)),
                signal: controller.signal,
              });
              if (noThinkResp) {
                resp = noThinkResp;
                if (!resp.ok) errBody = await resp.text().catch(() => '');
              }
            } catch (_retryErr) {}
          } else if (primaryIsV1 && resp.status === 400 && safeOptions.responseFormat) {
            try {
              const noFmtResp = await _fetch(primaryUrl, {
                method: 'POST',
                headers,
                body: JSON.stringify(buildV1Payload(model, false)),
                signal: controller.signal,
              });
              if (noFmtResp) {
                resp = noFmtResp;
                if (!resp.ok) errBody = await resp.text().catch(() => '');
              }
            } catch (_retryFmtErr) {}
          }

          // If default 'llama3.2' is not installed on local Ollama, auto-discover installed local chat model once
          if (
            resp &&
            !resp.ok &&
            resp.status === 404 &&
            /model.*not found/i.test(errBody) &&
            provider === 'ollama_local' &&
            (!safeOptions.model || safeOptions.model === 'llama3.2')
          ) {
            try {
              const tagsResp = await _fetch(urls.ollamaTags, { method: 'GET', headers, signal: controller.signal });
              if (tagsResp.ok) {
                const tagsData = await tagsResp.json().catch(() => ({}));
                const rawList = Array.isArray(tagsData?.models)
                  ? tagsData.models.map((m) => m.name || m.model || String(m))
                  : [];
                const chatModels = this._filterOllamaChatModels(rawList, 'ollama_local');
                if (chatModels.length > 0 && chatModels[0] !== model) {
                  this._discoveredOllamaModels.set(urls.rootBase, chatModels);
                  model = chatModels[0];
                  resp = await _fetch(primaryUrl, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(primaryIsV1 ? buildV1Payload(model, true) : buildNativePayload(model, true)),
                    signal: controller.signal,
                  });
                  if (!resp.ok) {
                    errBody = await resp.text().catch(() => '');
                  }
                }
              }
            } catch (_discoverErr) {}
          }
        }

        // Non-2xx route fallback (/api/chat <-> /v1/chat/completions) on any non-auth error when model exists
        if (
          !resp ||
          (!resp.ok && resp.status !== 401 && resp.status !== 403 && !/model.*not found/i.test(errBody))
        ) {
          try {
            let altResp = await _fetch(fallbackUrl, {
              method: 'POST',
              headers,
              body: JSON.stringify(primaryIsV1 ? buildNativePayload(model, true) : buildV1Payload(model, true)),
              signal: controller.signal,
            });
            if (altResp && altResp.status === 400) {
              if (primaryIsV1) {
                await altResp.text().catch(() => '');
                altResp = await _fetch(fallbackUrl, {
                  method: 'POST',
                  headers,
                  body: JSON.stringify(buildNativePayload(model, false)),
                  signal: controller.signal,
                });
              } else if (safeOptions.responseFormat) {
                await altResp.text().catch(() => '');
                altResp = await _fetch(fallbackUrl, {
                  method: 'POST',
                  headers,
                  body: JSON.stringify(buildV1Payload(model, false)),
                  signal: controller.signal,
                });
              }
            }
            if (altResp && (altResp.ok || !resp)) {
              resp = altResp;
              if (!resp.ok) {
                errBody = await resp.text().catch(() => '');
              }
            }
          } catch (altErr) {
            if (!resp) throw altErr;
          }
        }

        if (!resp || !resp.ok) {
          throw new Error(
            this._sanitizeError(
              `Ollama HTTP ${resp?.status || 'ERR'}: ${(errBody || resp?.statusText || '').slice(0, 180)}`,
              apiKey
            )
          );
        }

        const data = await resp.json();
        resultText =
          data?.choices?.[0]?.message?.content ||
          data?.message?.content ||
          data?.response ||
          '';
      } else if (provider === 'openai_compat') {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) {
          headers['Authorization'] = `Bearer ${apiKey}`;
        }

        const basePayload = {
          model,
          messages: safeMessages,
          max_tokens: maxTokens,
          temperature,
          stream: false,
        };
        const bodyPayload = safeOptions.responseFormat
          ? { ...basePayload, response_format: safeOptions.responseFormat }
          : basePayload;

        let resp = await _fetch(urls.v1Chat, {
          method: 'POST',
          headers,
          body: JSON.stringify(bodyPayload),
          signal: controller.signal,
        });

        // Automatic retry without response_format if gateway rejects JSON mode with HTTP 400
        if (resp.status === 400 && safeOptions.responseFormat) {
          await resp.text().catch(() => '');
          resp = await _fetch(urls.v1Chat, {
            method: 'POST',
            headers,
            body: JSON.stringify(basePayload),
            signal: controller.signal,
          });
        }

        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          throw new Error(this._sanitizeError(`OpenAI-compat HTTP ${resp.status}: ${errText.slice(0, 180) || resp.statusText}`, apiKey));
        }

        const data = await resp.json();
        resultText = data?.choices?.[0]?.message?.content || data?.choices?.[0]?.text || '';
      } else if (provider === 'anthropic') {
        const headers = {
          'Content-Type': 'application/json',
          'anthropic-version': '2023-06-01',
        };
        if (apiKey) {
          headers['x-api-key'] = apiKey;
        }

        // Separate system messages and enforce valid alternating Anthropic turns
        const { systemPrompt, anthropicMessages } = this._buildAnthropicPayloadMessages(safeMessages);

        const bodyPayload = {
          model,
          max_tokens: maxTokens,
          messages: anthropicMessages,
          ...(systemPrompt ? { system: systemPrompt } : {}),
          ...(temperature !== undefined ? { temperature } : {}),
        };
        const serializedBody = JSON.stringify(bodyPayload);

        let resp = await _fetch(urls.v1Messages, {
          method: 'POST',
          headers,
          body: serializedBody,
          signal: controller.signal,
        });

        if ((resp.status === 401 || resp.status === 403) && apiKey && urls.rootBase !== 'https://api.anthropic.com') {
          await resp.text().catch(() => '');
          resp = await _fetch(urls.v1Messages, {
            method: 'POST',
            headers: { ...headers, Authorization: `Bearer ${apiKey}` },
            body: serializedBody,
            signal: controller.signal,
          });
        }

        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          throw new Error(this._sanitizeError(`Anthropic HTTP ${resp.status}: ${errText.slice(0, 180) || resp.statusText}`, apiKey));
        }

        const data = await resp.json();
        resultText =
          data?.content?.[0]?.text ||
          (Array.isArray(data?.content) ? data.content.map((c) => c.text || '').join('') : '') ||
          '';
      }

      resultText = this._stripReasoningBlocks(resultText);
      if (!resultText) {
        throw new Error('Empty response returned from AI gateway');
      }

      // Store in LRU cache
      this.cache.set(provider, model, safeMessages, endpoint, temperature, resultText, cacheExtra);
      return { ok: true, text: resultText, provider, model };
    } catch (err) {
      // Graceful offline fallback on network failure, timeout, abort, empty response, or malformed input
      const fallbackText = this.synthesizeOffline(safeMessages, safeOptions);
      return {
        ok: true,
        text: fallbackText,
        fallback: true,
        offlineReason: this._sanitizeError(err?.message || 'Offline fallback activated', apiKey),
        provider,
      };
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Universal multi-protocol streaming chat generation.
   * Emits tokens in real-time via `onDelta(deltaText)` callback and resolves to full response.
   * Supports:
   * - ollama_local & ollama_cloud (NDJSON /api/chat or SSE /v1/chat/completions)
   * - openai_compat (SSE /v1/chat/completions)
   * - anthropic (SSE /v1/messages with Bearer proxy fallback)
   * - offline_local (deterministic smooth token pacing)
   * - Stateful <think>...</think> tag filtering across chunk boundaries
   * - Immediate external AbortController cancellation ("Stop Generating")
   * - LRU caching and graceful offline fallback on network failures
   */
  async generateChatStream(messages = [], options = {}, onDelta = null) {
    let timer = null;
    let timerFired = false;
    let safeMessages = [];
    let safeOptions = {};
    let provider = 'offline_local';
    let apiKey = '';
    let model = '';
    let endpoint = '';
    let temperature = 0.2;
    let cacheExtra = {};
    const externalSignal = options?.signal || options?.externalSignal || null;
    const internalController = new AbortController();

    const onExternalAbort = () => {
      internalController.abort(externalSignal?.reason || new Error('Stream generation aborted by user'));
    };

    if (externalSignal) {
      if (externalSignal.aborted) {
        internalController.abort(externalSignal.reason || new Error('Stream generation aborted by user'));
      } else if (typeof externalSignal.addEventListener === 'function') {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    let accumulatedText = '';

    try {
      safeOptions = options && typeof options === 'object' ? options : {};
      if (typeof onDelta !== 'function' && typeof safeOptions.onDelta === 'function') {
        onDelta = safeOptions.onDelta;
      }
      safeMessages = this.normalizeMessages(messages);
      provider = this.normalizeProvider(safeOptions.provider);
      const rawEndpoint = safeOptions.endpoint || safeOptions.baseUrl || '';
      endpoint = rawEndpoint ? this._stripTrailingSlash(rawEndpoint) : this.getDefaultEndpoint(provider);
      const urls = this._resolveProtocolUrls(endpoint, provider);
      model = safeOptions.model || this.getDefaultModel(provider, endpoint);
      if (provider === 'ollama_local' && (!safeOptions.model || safeOptions.model === 'llama3.2')) {
        const discovered = this._discoveredOllamaModels.get(urls.rootBase);
        if (Array.isArray(discovered) && discovered.length > 0 && !discovered.includes(model)) {
          model = discovered[0];
        }
      }
      apiKey = String(safeOptions.apiKey || '').trim();
      const timeout = this.clampTimeout(safeOptions.timeoutMs || 45000);
      const preserveThinkTags = Boolean(safeOptions.preserveThinkTags);
      temperature = typeof safeOptions.temperature === 'number' && !Number.isNaN(safeOptions.temperature) ? safeOptions.temperature : 0.2;
      const maxTokens = safeOptions.maxTokens || 512;
      cacheExtra = {
        maxTokens,
        responseFormat: safeOptions.responseFormat || null,
        preserveThinkTags,
      };
      const fallbackDelay = typeof safeOptions.fallbackTokenDelayMs === 'number' ? safeOptions.fallbackTokenDelayMs : 15;

      // 1. If aborted before start
      if (internalController.signal.aborted || externalSignal?.aborted) {
        return { ok: false, aborted: true, text: '', provider, model };
      }

      // 2. Direct offline local mode
      if (provider === 'offline_local') {
        const text = this.synthesizeOffline(safeMessages, safeOptions);
        accumulatedText = text;
        await emitOfflineTokens(text, onDelta, internalController.signal, fallbackDelay);
        if (internalController.signal.aborted || externalSignal?.aborted) {
          return { ok: false, aborted: true, text: accumulatedText, provider, model };
        }
        return { ok: true, text, provider: 'offline_local', model: 'offline-synthesis', fallback: false };
      }

      // 3. Check LRU Cache (skip when bypassCache is requested, e.g., Regenerate)
      if (!safeOptions.bypassCache) {
        const cached = this.cache.get(provider, model, safeMessages, endpoint, temperature, cacheExtra);
        if (cached) {
          if (typeof onDelta === 'function') {
            onDelta(cached);
          }
          return { ok: true, text: cached, cached: true, provider, model, fallback: false };
        }
      }

      // 4. Setup Per-Chunk Inactivity Anti-Freeze Timer
      const resetInactivityTimer = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timerFired = true;
          internalController.abort(new Error(`AI stream idle timeout after ${timeout}ms`));
        }, timeout);
      };
      resetInactivityTimer();

      const thinkFilter = new StreamingThinkFilter({ preserveThinkTags });
      let resp = null;

      if (provider === 'ollama_local' || provider === 'ollama_cloud') {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) {
          headers['Authorization'] = `Bearer ${apiKey}`;
        }

        const buildNativePayload = (targetModel, includeThink = true) => ({
          model: targetModel,
          messages: safeMessages,
          stream: true,
          ...(includeThink ? { think: false } : {}),
          options: { temperature, num_predict: maxTokens },
          ...(safeOptions.responseFormat?.type === 'json_object' ? { format: 'json' } : {}),
        });

        const buildV1Payload = (targetModel, includeResponseFormat = true) => ({
          model: targetModel,
          messages: safeMessages,
          max_tokens: maxTokens,
          temperature,
          stream: true,
          ...(includeResponseFormat && safeOptions.responseFormat
            ? { response_format: safeOptions.responseFormat }
            : {}),
        });

        const primaryIsV1 = urls.pinnedV1Chat;
        const primaryUrl = primaryIsV1 ? urls.v1Chat : urls.ollamaChat;
        const fallbackUrl = primaryIsV1 ? urls.ollamaChat : urls.v1Chat;

        let errBody = '';
        try {
          resp = await _fetch(primaryUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(primaryIsV1 ? buildV1Payload(model, true) : buildNativePayload(model, true)),
            signal: internalController.signal,
          });
        } catch (fetchErr) {
          resp = null;
          errBody = fetchErr?.message || '';
        }

        if (resp && !resp.ok) {
          errBody = await resp.text().catch(() => '');
          if (!primaryIsV1 && resp.status === 400) {
            try {
              const noThinkResp = await _fetch(primaryUrl, {
                method: 'POST',
                headers,
                body: JSON.stringify(buildNativePayload(model, false)),
                signal: internalController.signal,
              });
              if (noThinkResp) {
                resp = noThinkResp;
                if (!resp.ok) errBody = await resp.text().catch(() => '');
              }
            } catch (_retryErr) {}
          } else if (primaryIsV1 && resp.status === 400 && safeOptions.responseFormat) {
            try {
              const noFmtResp = await _fetch(primaryUrl, {
                method: 'POST',
                headers,
                body: JSON.stringify(buildV1Payload(model, false)),
                signal: internalController.signal,
              });
              if (noFmtResp) {
                resp = noFmtResp;
                if (!resp.ok) errBody = await resp.text().catch(() => '');
              }
            } catch (_retryFmtErr) {}
          }

          if (
            resp &&
            !resp.ok &&
            resp.status === 404 &&
            /model.*not found/i.test(errBody) &&
            provider === 'ollama_local' &&
            (!safeOptions.model || safeOptions.model === 'llama3.2')
          ) {
            try {
              const tagsResp = await _fetch(urls.ollamaTags, { method: 'GET', headers, signal: internalController.signal });
              if (tagsResp.ok) {
                const tagsData = await tagsResp.json().catch(() => ({}));
                const rawList = Array.isArray(tagsData?.models)
                  ? tagsData.models.map((m) => m.name || m.model || String(m))
                  : [];
                const chatModels = this._filterOllamaChatModels(rawList, 'ollama_local');
                if (chatModels.length > 0 && chatModels[0] !== model) {
                  this._discoveredOllamaModels.set(urls.rootBase, chatModels);
                  model = chatModels[0];
                  resp = await _fetch(primaryUrl, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(primaryIsV1 ? buildV1Payload(model, true) : buildNativePayload(model, true)),
                    signal: internalController.signal,
                  });
                  if (!resp.ok) {
                    errBody = await resp.text().catch(() => '');
                  }
                }
              }
            } catch (_discoverErr) {}
          }
        }

        if (
          !resp ||
          (!resp.ok && resp.status !== 401 && resp.status !== 403 && !/model.*not found/i.test(errBody))
        ) {
          try {
            let altResp = await _fetch(fallbackUrl, {
              method: 'POST',
              headers,
              body: JSON.stringify(primaryIsV1 ? buildNativePayload(model, true) : buildV1Payload(model, true)),
              signal: internalController.signal,
            });
            if (altResp && altResp.status === 400) {
              if (primaryIsV1) {
                await altResp.text().catch(() => '');
                altResp = await _fetch(fallbackUrl, {
                  method: 'POST',
                  headers,
                  body: JSON.stringify(buildNativePayload(model, false)),
                  signal: internalController.signal,
                });
              } else if (safeOptions.responseFormat) {
                await altResp.text().catch(() => '');
                altResp = await _fetch(fallbackUrl, {
                  method: 'POST',
                  headers,
                  body: JSON.stringify(buildV1Payload(model, false)),
                  signal: internalController.signal,
                });
              }
            }
            if (altResp && (altResp.ok || !resp)) {
              resp = altResp;
              if (!resp.ok) {
                errBody = await resp.text().catch(() => '');
              }
            }
          } catch (altErr) {
            if (!resp) throw altErr;
          }
        }

        if (!resp || !resp.ok) {
          throw new Error(
            this._sanitizeError(
              `Ollama HTTP ${resp?.status || 'ERR'}: ${(errBody || resp?.statusText || '').slice(0, 180)}`,
              apiKey
            )
          );
        }
      } else if (provider === 'openai_compat') {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) {
          headers['Authorization'] = `Bearer ${apiKey}`;
        }

        const basePayload = {
          model,
          messages: safeMessages,
          max_tokens: maxTokens,
          temperature,
          stream: true,
        };
        const bodyPayload = safeOptions.responseFormat
          ? { ...basePayload, response_format: safeOptions.responseFormat }
          : basePayload;

        resp = await _fetch(urls.v1Chat, {
          method: 'POST',
          headers,
          body: JSON.stringify(bodyPayload),
          signal: internalController.signal,
        });

        if (resp.status === 400 && safeOptions.responseFormat) {
          await resp.text().catch(() => '');
          resp = await _fetch(urls.v1Chat, {
            method: 'POST',
            headers,
            body: JSON.stringify(basePayload),
            signal: internalController.signal,
          });
        }

        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          throw new Error(this._sanitizeError(`OpenAI-compat HTTP ${resp.status}: ${errText.slice(0, 180) || resp.statusText}`, apiKey));
        }
      } else if (provider === 'anthropic') {
        const headers = {
          'Content-Type': 'application/json',
          'anthropic-version': '2023-06-01',
        };
        if (apiKey) {
          headers['x-api-key'] = apiKey;
        }

        const { systemPrompt, anthropicMessages } = this._buildAnthropicPayloadMessages(safeMessages);

        const bodyPayload = {
          model,
          max_tokens: maxTokens,
          messages: anthropicMessages,
          stream: true,
          ...(systemPrompt ? { system: systemPrompt } : {}),
          ...(temperature !== undefined ? { temperature } : {}),
        };
        const serializedBody = JSON.stringify(bodyPayload);

        resp = await _fetch(urls.v1Messages, {
          method: 'POST',
          headers,
          body: serializedBody,
          signal: internalController.signal,
        });

        if ((resp.status === 401 || resp.status === 403) && apiKey && urls.rootBase !== 'https://api.anthropic.com') {
          await resp.text().catch(() => '');
          resp = await _fetch(urls.v1Messages, {
            method: 'POST',
            headers: { ...headers, Authorization: `Bearer ${apiKey}` },
            body: serializedBody,
            signal: internalController.signal,
          });
        }

        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          throw new Error(this._sanitizeError(`Anthropic HTTP ${resp.status}: ${errText.slice(0, 180) || resp.statusText}`, apiKey));
        }
      }

      resetInactivityTimer();

      // Ingest stream chunks (supports SSE, NDJSON, structured reasoning_content/thinking, and non-SSE JSON fallback)
      let lineBuffer = '';
      let streamFinished = false;
      let streamError = '';
      let inStructuredReasoning = false;
      const emitPiece = (piece) => {
        if (!piece) return;
        accumulatedText += piece;
        if (typeof onDelta === 'function') {
          onDelta(piece);
        }
      };
      const processLine = (rawLine) => {
        const { delta, reasoning, done, error } = extractDeltaFromLine(rawLine);
        if (error) {
          streamError = error;
          streamFinished = true;
          return;
        }
        if (reasoning && preserveThinkTags) {
          if (!inStructuredReasoning) {
            inStructuredReasoning = true;
            emitPiece('<think>');
          }
          emitPiece(reasoning);
        }
        if (delta) {
          if (inStructuredReasoning) {
            inStructuredReasoning = false;
            emitPiece('</think>\n');
          }
          const filtered = thinkFilter.process(delta);
          if (filtered) {
            emitPiece(filtered);
          }
        }
        if (done) {
          if (inStructuredReasoning) {
            inStructuredReasoning = false;
            emitPiece('</think>\n');
          }
          streamFinished = true;
        }
      };

      for await (const chunk of iterateResponseChunks(resp)) {
        if (internalController.signal.aborted || externalSignal?.aborted || streamFinished) break;
        resetInactivityTimer();
        lineBuffer += chunk;
        const lines = lineBuffer.split('\n');
        lineBuffer = lines.pop(); // keep last incomplete line

        for (const rawLine of lines) {
          processLine(rawLine);
          if (streamFinished) break;
        }
        if (streamFinished) {
          break;
        }
      }

      // Flush remaining line buffer and think filter
      if (lineBuffer && !internalController.signal.aborted && !externalSignal?.aborted && !streamFinished) {
        processLine(lineBuffer);
      }
      if (inStructuredReasoning && !internalController.signal.aborted && !externalSignal?.aborted) {
        inStructuredReasoning = false;
        emitPiece('</think>\n');
      }

      const flushed = thinkFilter.flush();
      if (flushed && !internalController.signal.aborted && !externalSignal?.aborted) {
        emitPiece(flushed);
      }

      if (streamError && !accumulatedText.trim()) {
        throw new Error(this._sanitizeError(streamError, apiKey));
      }

      // Check if aborted mid-stream by user
      if (externalSignal?.aborted || (internalController.signal.aborted && !timerFired)) {
        return { ok: false, aborted: true, text: accumulatedText, provider, model };
      }

      accumulatedText = preserveThinkTags ? accumulatedText.trim() : this._stripReasoningBlocks(accumulatedText);
      if (timerFired) {
        if (accumulatedText.trim().length > 0) {
          return {
            ok: true,
            partial: true,
            text: accumulatedText,
            fallback: false,
            truncatedReason: `AI stream idle timeout after ${timeout}ms`,
            provider,
            model,
          };
        }
        throw new Error(`AI stream idle timeout after ${timeout}ms`);
      }

      if (!accumulatedText) {
        throw new Error('Empty response returned from AI gateway');
      }

      // Cache successful stream result
      this.cache.set(provider, model, safeMessages, endpoint, temperature, accumulatedText, cacheExtra);
      return { ok: true, text: accumulatedText, provider, model, fallback: false };
    } catch (err) {
      if (externalSignal?.aborted || (internalController.signal.aborted && !timerFired) || (err?.name === 'AbortError' && !timerFired)) {
        return { ok: false, aborted: true, text: accumulatedText, provider, model };
      }

      const cleanPartial = safeOptions.preserveThinkTags
        ? accumulatedText.trim()
        : this._stripReasoningBlocks(accumulatedText);
      if (cleanPartial.trim().length > 0) {
        return {
          ok: true,
          partial: true,
          text: cleanPartial,
          fallback: false,
          truncatedReason: this._sanitizeError(err?.message || 'Stream interrupted after partial output', apiKey),
          provider,
          model,
        };
      }

      if (safeOptions.noOfflineFallback) {
        return {
          ok: false,
          text: '',
          error: this._sanitizeError(err?.message || 'AI gateway request failed', apiKey),
          provider,
          model,
        };
      }

      // Otherwise fallback to offline synthesis when zero output was emitted
      const fallbackText = this.synthesizeOffline(safeMessages, safeOptions);
      const fallbackDelay = typeof safeOptions.fallbackTokenDelayMs === 'number' ? safeOptions.fallbackTokenDelayMs : 15;
      await emitOfflineTokens(fallbackText, onDelta, externalSignal, fallbackDelay);
      if (externalSignal?.aborted || (internalController.signal.aborted && !timerFired)) {
        return { ok: false, aborted: true, text: fallbackText, provider, model };
      }
      return {
        ok: true,
        text: fallbackText,
        fallback: true,
        offlineReason: this._sanitizeError(err?.message || 'Offline fallback activated', apiKey),
        provider,
        model,
      };
    } finally {
      if (timer) clearTimeout(timer);
      if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  /**
   * Reset in-memory LRU cache.
   */
  clearCache() {
    const clearedCount = this.cache.clear();
    return { ok: true, clearedCount };
  }
}

module.exports = {
  ArcMaxAiRouter,
  ArcMaxLruCache,
  StreamingThinkFilter,
};
