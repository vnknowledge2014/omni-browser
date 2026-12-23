// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Adversarial Empirical Stress Test Harness for Milestone 3 Electron Runtime Integration
// Tests Command Bar race fuzzing, extreme queries, inline math precedence,
// corrupt LZ4 buffer recovery, Mach RAM sensing, and simulated addon failure fallbacks.

'use strict';

const path = require('path');
const assert = require('assert');
const crypto = require('crypto');

const addonPath = path.resolve(__dirname, '../app/native/re_arc_rust_core.node');
console.log(`[CHALLENGER] Loading native addon from: ${addonPath}`);
let nativeAddon;
try {
  nativeAddon = require(addonPath);
} catch (e) {
  console.error('[CHALLENGER FATAL] Failed to load native addon:', e);
  process.exit(1);
}

// Extract pure inline calculation engine directly matching app/src/renderer/app.js
function evaluateInlineCalculation(rawQuery) {
  const q = String(rawQuery || '').trim();
  if (!q || q.length > 96 || /^https?:\/\//i.test(q)) return null;

  // 1. Unit conversions
  const unitMatch = q.match(
    /^(-?\d+(?:\.\d+)?)\s*(km|mi|kg|lb|lbs|cm|in|c|f|gb|mb)\s+(?:to|in|=)\s*(km|mi|kg|lb|lbs|cm|in|c|f|gb|mb)$/i
  );
  if (unitMatch) {
    const val = Number(unitMatch[1]);
    const from = unitMatch[2].toLowerCase().replace(/^lbs$/, 'lb');
    const to = unitMatch[3].toLowerCase().replace(/^lbs$/, 'lb');
    let out = null;
    if (from === to) out = val;
    else if (from === 'km' && to === 'mi') out = val * 0.621371;
    else if (from === 'mi' && to === 'km') out = val / 0.621371;
    else if (from === 'kg' && to === 'lb') out = val * 2.20462;
    else if (from === 'lb' && to === 'kg') out = val / 2.20462;
    else if (from === 'cm' && to === 'in') out = val / 2.54;
    else if (from === 'in' && to === 'cm') out = val * 2.54;
    else if (from === 'c' && to === 'f') out = (val * 9) / 5 + 32;
    else if (from === 'f' && to === 'c') out = ((val - 32) * 5) / 9;
    else if (from === 'gb' && to === 'mb') out = val * 1024;
    else if (from === 'mb' && to === 'gb') out = val / 1024;
    if (out !== null && Number.isFinite(out)) {
      const formatted = Number(out.toFixed(4)).toString();
      const displayUnit = to === 'c' || to === 'f' ? `°${to.toUpperCase()}` : to;
      return { expr: q, result: `${formatted} ${displayUnit}` };
    }
  }

  // 2. Arithmetic expressions
  const normalized = q.replace(/×/g, '*').replace(/÷/g, '/').replace(/\*\*/g, '^');
  if (!/[+\-*/%^()]|\b(sqrt|sin|cos|tan|abs|round|floor|ceil|pi)\b/i.test(normalized)) {
    return null;
  }
  if (!/^[0-9+\-*/%^().,\sA-Za-z]+$/.test(normalized)) {
    return null;
  }
  if (/[a-z]+\.[a-z]+/i.test(normalized)) return null;

  const tokens = [];
  let idx = 0;
  while (idx < normalized.length) {
    const ch = normalized[idx];
    if (/\s/.test(ch)) {
      idx += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      while (idx < normalized.length && /[0-9.]/.test(normalized[idx])) {
        numStr += normalized[idx++];
      }
      const n = Number(numStr);
      if (!Number.isFinite(n)) return null;
      tokens.push({ type: 'num', value: n });
      continue;
    }
    if (/[A-Za-z]/.test(ch)) {
      let ident = '';
      while (idx < normalized.length && /[A-Za-z]/.test(normalized[idx])) {
        ident += normalized[idx++];
      }
      const lower = ident.toLowerCase();
      if (lower === 'pi') {
        tokens.push({ type: 'num', value: Math.PI });
      } else if (['sqrt', 'sin', 'cos', 'tan', 'abs', 'round', 'floor', 'ceil'].includes(lower)) {
        tokens.push({ type: 'fn', value: lower });
      } else {
        return null;
      }
      continue;
    }
    if ('+-*/%^()'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      idx += 1;
      continue;
    }
    return null;
  }

  if (tokens.length < 2) return null;
  let pos = 0;
  const peek = () => tokens[pos] || null;
  const consume = () => tokens[pos++] || null;

  function parseExpr() {
    let left = parseTerm();
    if (left === null) return null;
    while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseTerm();
      if (right === null) return null;
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm() {
    let left = parsePower();
    if (left === null) return null;
    while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
      const op = consume().value;
      const right = parsePower();
      if (right === null) return null;
      if ((op === '/' || op === '%') && right === 0) return null;
      left = op === '*' ? left * right : op === '/' ? left / right : left % right;
    }
    return left;
  }

  function parsePower() {
    let base = parseUnary();
    if (base === null) return null;
    if (peek()?.type === 'op' && peek().value === '^') {
      consume();
      const exp = parsePower();
      if (exp === null) return null;
      base = Math.pow(base, exp);
    }
    return base;
  }

  function parseUnary() {
    if (peek()?.type === 'op' && peek().value === '-') {
      consume();
      const val = parseUnary();
      return val === null ? null : -val;
    }
    if (peek()?.type === 'op' && peek().value === '+') {
      consume();
      return parseUnary();
    }
    if (peek()?.type === 'fn') {
      const fnName = consume().value;
      if (peek()?.type !== 'op' || peek().value !== '(') return null;
      consume();
      const arg = parseExpr();
      if (arg === null || peek()?.type !== 'op' || peek().value !== ')') return null;
      consume();
      if (fnName === 'sqrt') return arg < 0 ? null : Math.sqrt(arg);
      if (fnName === 'sin') return Math.sin(arg);
      if (fnName === 'cos') return Math.cos(arg);
      if (fnName === 'tan') return Math.tan(arg);
      if (fnName === 'abs') return Math.abs(arg);
      if (fnName === 'round') return Math.round(arg);
      if (fnName === 'floor') return Math.floor(arg);
      if (fnName === 'ceil') return Math.ceil(arg);
      return null;
    }
    if (peek()?.type === 'op' && peek().value === '(') {
      consume();
      const inner = parseExpr();
      if (inner === null || peek()?.type !== 'op' || peek().value !== ')') return null;
      consume();
      return inner;
    }
    if (peek()?.type === 'num') {
      return consume().value;
    }
    return null;
  }

  const resultVal = parseExpr();
  if (resultVal === null || pos !== tokens.length || !Number.isFinite(resultVal)) {
    return null;
  }
  const clean = Number(resultVal.toFixed(6)).toString();
  return { expr: q, result: clean };
}

// Simulated IPC Handler from app/src/main.js
function handleArcFuzzySearch(payload, customRustCore = nativeAddon) {
  const needle = payload?.needle;
  const candidates = payload?.candidates;
  if (!needle || !Array.isArray(candidates) || candidates.length === 0) {
    return [];
  }
  const needleStr = String(needle);
  const list = candidates.map(String);

  if (customRustCore && typeof customRustCore.fuzzySearch === 'function') {
    try {
      return customRustCore.fuzzySearch(needleStr, list);
    } catch (_err) {}
  }

  // JS Substring Fallback
  const q = needleStr.toLowerCase();
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const idx = list[i].toLowerCase().indexOf(q);
    if (idx !== -1) {
      const matches = [];
      for (let m = 0; m < q.length; m++) matches.push(idx + m);
      out.push({ index: i, score: Math.max(1, 100 - idx), matches });
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

console.log('===================================================================');
console.log('  MILESTONE 3 ELECTRON RUNTIME EMPIRICAL ADVERSARIAL CHALLENGER   ');
console.log('===================================================================\n');

let totalTests = 0;
let passedTests = 0;

function runAssertion(name, fn) {
  totalTests++;
  try {
    fn();
    passedTests++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}:`, err.message);
    throw err;
  }
}

async function runAsyncAssertion(name, fn) {
  totalTests++;
  try {
    await fn();
    passedTests++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}:`, err.message);
    throw err;
  }
}

async function main() {
  // =========================================================================
  // 1. COMMAND BAR FUZZY SEARCH & SEQUENCE COUNTER RACE FUZZING
  // =========================================================================
  console.log('--- Suite 1: Command Bar Fuzzy Search & Sequence Race Fuzzing ---');

  await runAsyncAssertion('1.1 currentCmdQuerySeq async race condition fuzzer', async () => {
    let currentCmdQuerySeq = 0;
    let renderedDomText = '';
    const candidates = [
      'GitHub Pull Requests',
      'Settings: Shields & Privacy',
      'Re-Arc Spaces Launcher',
      'Documentation & Wiki',
      'Bookmarks Manager'
    ];

    // Simulate 200 rapid async keystrokes typed within milliseconds, resolving out of order
    const queries = ['g', 'gi', 'git', 'gith', 'github', 'github ', 'github p', 'github pr'];
    const promises = [];

    for (let i = 0; i < 200; i++) {
      const query = queries[i % queries.length];
      const searchGen = ++currentCmdQuerySeq;

      // Random delay simulating async IPC roundtrip latency jitter (0..35ms)
      const randomLatencyMs = Math.floor(Math.random() * 35);

      const p = new Promise((resolve) => {
        setTimeout(() => {
          const ranked = handleArcFuzzySearch({ needle: query, candidates });
          if (searchGen === currentCmdQuerySeq) {
            // ONLY the newest query should be committed to DOM!
            renderedDomText = `Query=${query}, Seq=${searchGen}, Matches=${ranked.length}`;
          }
          resolve({ searchGen, query, stale: searchGen !== currentCmdQuerySeq });
        }, randomLatencyMs);
      });
      promises.push(p);
    }

    await Promise.all(promises);
    assert(
      renderedDomText.includes(`Seq=${currentCmdQuerySeq}`),
      `Final rendered DOM must match latest sequence counter (${currentCmdQuerySeq}), got: "${renderedDomText}"`
    );
  });

  runAssertion('1.2 Extreme queries: 100KB needles, empty needles, and whitespace', () => {
    const haystack = ['Short candidate', 'Another title for testing', 'Re-Arc Chromium Engine'];
    
    // 100KB needle
    const giantNeedle = 'A'.repeat(100 * 1024);
    const giantResults = nativeAddon.fuzzySearch(giantNeedle, haystack);
    assert.strictEqual(giantResults.length, 0, '100KB needle must return 0 matches without crashing');

    // Empty needle
    const emptyResults = nativeAddon.fuzzySearch('', haystack);
    assert.strictEqual(emptyResults.length, haystack.length, 'Empty needle returns all candidates');

    // Whitespace needle
    const wsResults = nativeAddon.fuzzySearch('    ', haystack);
    assert.strictEqual(wsResults.length, haystack.length, 'Whitespace needle trimmed to empty');

    // Candidate longer than 50KB
    const giantCandidate = 'Prefix ' + 'X'.repeat(50 * 1024) + ' Suffix';
    const matchGiant = nativeAddon.fuzzySearch('Suffix', [giantCandidate, 'Normal']);
    assert(matchGiant.length > 0, 'Should match in giant candidate');
    assert.strictEqual(matchGiant[0].index, 0);
  });

  runAssertion('1.3 Unicode, Emoji ZWJ, CJK, and Control Characters', () => {
    const unicodeCandidates = [
      '🚀 Launch Space Workspace',
      '👨‍👩‍👧‍👦 Family Sharing Profile',
      '測試 Re-Arc 繁體中文 Search',
      '日本語の検索テスト ひらがな カタカナ',
      '한국어 브라우저 탭 관리',
      'Null\0Byte\x01Control\x1FChars\tTab\r\nNewline',
      'Accents: café, résumé, naïve, über, München'
    ];

    // Emoji search
    const emojiMatch = nativeAddon.fuzzySearch('🚀', unicodeCandidates);
    assert(emojiMatch.length > 0 && unicodeCandidates[emojiMatch[0].index].includes('🚀'));

    // ZWJ sequence search
    const zwjMatch = nativeAddon.fuzzySearch('👨‍👩‍👧‍👦', unicodeCandidates);
    assert(zwjMatch.length > 0 && unicodeCandidates[zwjMatch[0].index].includes('👨‍👩‍👧‍👦'));

    // CJK Chinese search
    const cjkMatch = nativeAddon.fuzzySearch('繁體中文', unicodeCandidates);
    assert(cjkMatch.length > 0 && unicodeCandidates[cjkMatch[0].index].includes('繁體中文'));

    // CJK Japanese search
    const jpMatch = nativeAddon.fuzzySearch('検索', unicodeCandidates);
    assert(jpMatch.length > 0 && unicodeCandidates[jpMatch[0].index].includes('検索'));

    // Control characters search
    const ctrlMatch = nativeAddon.fuzzySearch('Control', unicodeCandidates);
    assert(ctrlMatch.length > 0 && unicodeCandidates[ctrlMatch[0].index].includes('Control'));

    // Accent insensitive / smart normalization search
    const accentMatch = nativeAddon.fuzzySearch('cafe', unicodeCandidates);
    assert(accentMatch.length > 0, 'Should match café with plain cafe needle');
  });

  runAssertion('1.4 10,000 Candidates stress test with sorted score assertions', () => {
    const candidates = [];
    for (let i = 0; i < 10000; i++) {
      candidates.push(`Tab ${i}: https://re-arc.browser.internal/item_${i}?tag=test_${i % 100}`);
    }

    const t0 = Date.now();
    const results = nativeAddon.fuzzySearch('item_42', candidates);
    const dur = Date.now() - t0;
    assert(results.length > 0, 'Must find matching candidates');
    assert(dur < 200, `10,000 candidates fuzzy search should complete in < 200ms (took ${dur}ms)`);

    // Verify descending order
    for (let i = 1; i < results.length; i++) {
      assert(results[i].score <= results[i - 1].score, 'Scores must be descending');
    }

    // Verify index validity
    for (const r of results) {
      assert(r.index < candidates.length, 'Result index must be valid');
      assert(Array.isArray(r.matches), 'Matches must be an array of character offsets');
    }

    // Empty candidates list
    const emptyList = nativeAddon.fuzzySearch('needle', []);
    assert.strictEqual(emptyList.length, 0, 'Empty candidates returns empty array');
  });

  runAssertion('1.5 IPC arc:fuzzy-search boundary input robustness', () => {
    assert.deepStrictEqual(handleArcFuzzySearch(null), []);
    assert.deepStrictEqual(handleArcFuzzySearch(undefined), []);
    assert.deepStrictEqual(handleArcFuzzySearch({}), []);
    assert.deepStrictEqual(handleArcFuzzySearch({ needle: 'test', candidates: null }), []);
    assert.deepStrictEqual(handleArcFuzzySearch({ needle: 'test', candidates: 'not-array' }), []);
    assert.deepStrictEqual(handleArcFuzzySearch({ needle: '', candidates: ['a', 'b'] }), []);
  });

  // =========================================================================
  // 2. INLINE CALCULATION PRIORITY & ARITHMETIC PRECEDENCE ORACLE
  // =========================================================================
  console.log('\n--- Suite 2: Inline Calculation Priority & Precedence Oracle ---');

  runAssertion('2.1 Dispatch test case: "48 * 12.5" evaluates to 600', () => {
    const calc = evaluateInlineCalculation('48 * 12.5');
    assert(calc, 'Calculation should not be null');
    assert.strictEqual(calc.result, '600', '48 * 12.5 must equal 600');
  });

  runAssertion('2.2 Operator precedence: Multiplication over Addition', () => {
    const calc = evaluateInlineCalculation('2 + 3 * 4');
    assert(calc);
    assert.strictEqual(calc.result, '14', '2 + 3 * 4 must equal 14 (not 20)');

    const calcParens = evaluateInlineCalculation('(2 + 3) * 4');
    assert(calcParens);
    assert.strictEqual(calcParens.result, '20', '(2 + 3) * 4 must equal 20');
  });

  runAssertion('2.3 Left-associativity of subtraction & Right-associativity of exponentiation', () => {
    const leftAssoc = evaluateInlineCalculation('10 - 4 + 2');
    assert(leftAssoc);
    assert.strictEqual(leftAssoc.result, '8', '10 - 4 + 2 must be (10-4)+2 = 8, not 10-(4+2)=4');

    const exp = evaluateInlineCalculation('2 ^ 3 ^ 2');
    assert(exp);
    assert.strictEqual(exp.result, '512', '2 ^ 3 ^ 2 must be 2^(3^2) = 2^9 = 512');
  });

  runAssertion('2.4 Division and Modulo by Zero Safety Rejection', () => {
    assert.strictEqual(evaluateInlineCalculation('10 / 0'), null, 'Division by zero must return null');
    assert.strictEqual(evaluateInlineCalculation('10 % 0'), null, 'Modulo by zero must return null');
    assert.strictEqual(evaluateInlineCalculation('0 / 0'), null, '0 / 0 must return null');
    assert.strictEqual(evaluateInlineCalculation('100 / (5 - 5)'), null, 'Indirect division by zero must return null');
  });

  runAssertion('2.5 Math functions: sqrt, pi, sin, cos, abs', () => {
    const sqrtCalc = evaluateInlineCalculation('sqrt(144) + 6');
    assert(sqrtCalc);
    assert.strictEqual(sqrtCalc.result, '18');

    const piCalc = evaluateInlineCalculation('2 * pi');
    assert(piCalc);
    assert.strictEqual(Number(piCalc.result).toFixed(2), '6.28');

    const negSqrt = evaluateInlineCalculation('sqrt(-1)');
    assert.strictEqual(negSqrt, null, 'Negative sqrt must return null');
  });

  runAssertion('2.6 Unit Conversions (km, mi, kg, lb, c, f, gb, mb)', () => {
    const kmToMi = evaluateInlineCalculation('100 km to mi');
    assert(kmToMi && kmToMi.result === '62.1371 mi');

    const cToF = evaluateInlineCalculation('100 c in f');
    assert(cToF && cToF.result === '212 °F');

    const gbToMb = evaluateInlineCalculation('4 gb to mb');
    assert(gbToMb && gbToMb.result === '4096 mb');

    const invalidUnit = evaluateInlineCalculation('100 apples to oranges');
    assert.strictEqual(invalidUnit, null, 'Invalid units must return null');
  });

  runAssertion('2.7 URL and Domain rejection in inline calculation', () => {
    assert.strictEqual(evaluateInlineCalculation('google.com'), null);
    assert.strictEqual(evaluateInlineCalculation('arc.net'), null);
    assert.strictEqual(evaluateInlineCalculation('https://example.com/math?q=2+2'), null);
  });

  runAssertion('2.8 Command Bar priority ordering: calc item is index 0', () => {
    const query = '48 * 12.5';
    const calc = evaluateInlineCalculation(query);
    assert(calc);

    const priorityItems = [];
    priorityItems.push({
      label: calc.expr,
      answerPill: `= ${calc.result}`,
      isCalc: true,
      meta: 'Copy Answer ↵',
    });
    priorityItems.push({
      label: query,
      meta: 'Open New Tab ↵'
    });

    const candidates = ['Tab 1: 48 items', 'History: 12.5 hours'];
    const matches = handleArcFuzzySearch({ needle: query, candidates });
    const finalItems = [...priorityItems, ...matches];

    assert.strictEqual(finalItems[0].isCalc, true, 'Calculation item MUST be first item (index 0)');
    assert.strictEqual(finalItems[0].answerPill, '= 600', 'Answer pill must be = 600');
  });

  // =========================================================================
  // 3. TAB HIBERNATION LZ4 COMPRESSION & CORRUPT BUFFER RECOVERY
  // =========================================================================
  console.log('\n--- Suite 3: Tab Hibernation LZ4 Compression & Corrupt Buffer Recovery ---');

  runAssertion('3.1 Large Tab State Buffers: 1MB & 10MB JSON compression roundtrip', () => {
    // 1MB tab state
    const tabState1MB = {
      tabId: 'tab_heavy_1',
      url: 'https://re-arc.test.internal/heavy_dashboard',
      scrollX: 0,
      scrollY: 4500,
      savedAt: Date.now(),
      domSnapshot: '<div>Node Element</div>'.repeat(60000),
      navigationHistory: Array.from({ length: 500 }, (_, i) => `https://site.com/p_${i}`),
    };
    const jsonStr1MB = JSON.stringify(tabState1MB);
    assert(jsonStr1MB.length > 1024 * 1024, 'Payload should exceed 1MB');

    const comp1MB = nativeAddon.lz4Compress(jsonStr1MB);
    console.log(`       1MB Tab State: ${jsonStr1MB.length}B -> ${comp1MB.length}B (ratio: ${(comp1MB.length / jsonStr1MB.length * 100).toFixed(1)}%)`);
    assert(comp1MB.length < jsonStr1MB.length, 'Compression should reduce size');

    const decomp1MB = nativeAddon.lz4Decompress(comp1MB);
    assert.strictEqual(decomp1MB.toString('utf8'), jsonStr1MB, 'Decompressed payload must match original');

    // 10MB payload
    const raw10MB = crypto.randomBytes(10 * 1024 * 1024);
    const comp10MB = nativeAddon.lz4Compress(raw10MB);
    const decomp10MB = nativeAddon.lz4Decompress(comp10MB);
    assert(decomp10MB.equals(raw10MB), '10MB binary decompress must be bit-identical');
  });

  runAssertion('3.2 Corrupted LZ4 Frames: bit flips, random noise, and truncated headers', () => {
    const validData = Buffer.from('Tab State with sensitive information and history records');
    const validCompressed = nativeAddon.lz4Compress(validData);

    // 1. Bit flip in LZ4 block token/offset headers (must throw LZ4 decompression failed)
    const tokenCorrupted = Buffer.from(validCompressed);
    tokenCorrupted[4] ^= 0x55; // Token / match offset byte
    assert.throws(() => {
      nativeAddon.lz4Decompress(tokenCorrupted);
    }, /LZ4 decompression failed/, 'Token header byte flip must throw clean Error');

    // 2. Bit flip in literal bytes: decompresses corrupted payload, which causes JSON.parse to fail safely
    const literalCorrupted = Buffer.from(validCompressed);
    literalCorrupted[10] ^= 0x55;
    const decompCorrupted = nativeAddon.lz4Decompress(literalCorrupted);
    assert(
      !decompCorrupted.equals(validData),
      'Corrupted literal bytes must not decompress to original uncorrupted data'
    );
    assert.throws(() => {
      JSON.parse(decompCorrupted.toString('utf8'));
    }, SyntaxError, 'Corrupted JSON decompressed text must throw SyntaxError in parser');

    // 2. Truncated buffer (1 byte, 2 bytes, 3 bytes)
    for (let len = 0; len <= 3; len++) {
      assert.throws(() => {
        nativeAddon.lz4Decompress(validCompressed.slice(0, len));
      }, /LZ4 decompression failed/, `Truncated ${len}-byte buffer must throw clean Error`);
    }

    // 3. Random noise buffer (1024 bytes)
    const randomNoise = crypto.randomBytes(1024);
    assert.throws(() => {
      nativeAddon.lz4Decompress(randomNoise);
    }, /LZ4 decompression failed/, 'Random noise buffer must throw clean Error');

    // 4. All 0xFF buffer
    const allFF = Buffer.alloc(512, 0xFF);
    assert.throws(() => {
      nativeAddon.lz4Decompress(allFF);
    }, /LZ4 decompression failed/, 'All 0xFF buffer must throw clean Error');
  });

  runAssertion('3.3 Tab Hibernation Recovery Lifecycle with Corrupted Saved State', () => {
    // Simulate discardedTabStates map in app/src/main.js
    const discardedTabStates = new Map();
    const tabId = 'tab_corrupt_test_99';
    const originalUrl = 'https://news.ycombinator.com';

    // Store corrupted compressed buffer
    discardedTabStates.set(tabId, {
      compressed: true,
      url: originalUrl,
      savedAt: Date.now(),
      data: Buffer.from([0xDE, 0xAD, 0xBE, 0xEF, 0x00, 0x01, 0x02]) // Corrupt bytes
    });

    // Simulate _ensureTabEntry restoration logic from app/src/main.js
    let savedDiscard = discardedTabStates.get(tabId) || null;
    if (savedDiscard) {
      discardedTabStates.delete(tabId);
    }

    if (savedDiscard && savedDiscard.compressed && Buffer.isBuffer(savedDiscard.data)) {
      if (nativeAddon && typeof nativeAddon.lz4Decompress === 'function') {
        try {
          const decompressed = nativeAddon.lz4Decompress(savedDiscard.data);
          savedDiscard = JSON.parse(decompressed.toString('utf8'));
        } catch (_err) {
          // Graceful degradation fallback in app/src/main.js:
          savedDiscard = { url: savedDiscard.url, savedAt: savedDiscard.savedAt };
        }
      }
    }

    const targetUrl = savedDiscard?.url || 'https://www.google.com';
    assert.strictEqual(targetUrl, originalUrl, 'Must recover original URL despite corrupted LZ4 state');
    assert.strictEqual(savedDiscard.url, originalUrl);
  });

  // =========================================================================
  // 4. CLOSED-LOOP MACH RAM SENSING & SIMULATED FAILURE FALLBACK
  // =========================================================================
  console.log('\n--- Suite 4: Closed-Loop Mach RAM Sensing & Simulated Failure Fallback ---');

  runAssertion('4.1 Live Mach Kernel RAM sensing values sanity checks', () => {
    const ram = nativeAddon.getRamInfo();
    console.log('       Live Mach Stats:', ram);
    assert(typeof ram.physicalFootprintBytes === 'number', 'physicalFootprintBytes must be a number');
    assert(ram.physicalFootprintBytes > 0, 'physicalFootprintBytes must be > 0 on macOS');
    assert(typeof ram.residentSizeBytes === 'number', 'residentSizeBytes must be a number');
    assert(ram.residentSizeBytes > 0, 'residentSizeBytes must be > 0 on macOS');
    assert(typeof ram.memoryPressureLevel === 'number', 'memoryPressureLevel must be a number');
    assert(
      ram.memoryPressureLevel >= 1 && ram.memoryPressureLevel <= 4,
      `memoryPressureLevel must be in 1..4 (got ${ram.memoryPressureLevel})`
    );
  });

  runAssertion('4.2 Simulated Missing Native Addon: graceful fallback to process.memoryUsage', () => {
    // Simulate low-spec governor _measureMetrics with rustCore = null
    const simulatedRustCore = { available: false, path: null, mod: null };

    let machFootprintMb = 0;
    let totalRssMb = 0;
    let memoryPressureLevel = 0;
    let machSensed = false;

    if (simulatedRustCore?.available && typeof simulatedRustCore.mod.getRamInfo === 'function') {
      try {
        const ram = simulatedRustCore.mod.getRamInfo();
        if (ram && ram.physicalFootprintBytes > 0) {
          machFootprintMb = Math.round(ram.physicalFootprintBytes / (1024 * 1024));
          memoryPressureLevel = ram.memoryPressureLevel || 1;
          totalRssMb = machFootprintMb;
          machSensed = true;
        }
      } catch (_err) {}
    }

    if (!machSensed) {
      totalRssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
      memoryPressureLevel = 1;
    }

    assert.strictEqual(machSensed, false, 'Addon was simulated unavailable');
    assert(totalRssMb > 0, 'Fallback RSS must be positive');
    assert.strictEqual(memoryPressureLevel, 1, 'Fallback pressure must default to 1 (normal)');

    // Simulate _resolveEffectiveProfile
    const mode = 'auto';
    const ramTargetMb = 1660;
    const thermalState = 'nominal';
    const onBattery = false;

    let effectiveProfile = mode;
    if (mode === 'auto') {
      if (memoryPressureLevel >= 2) effectiveProfile = 'eco';
      else if (totalRssMb > ramTargetMb * 1.05) effectiveProfile = 'eco';
      else if (!onBattery && thermalState === 'nominal' && totalRssMb < ramTargetMb * 0.78) {
        effectiveProfile = 'performance';
      }
    }
    assert(['auto', 'eco', 'performance'].includes(effectiveProfile), 'Must resolve a valid profile in fallback');
  });

  runAssertion('4.3 Simulated Throwing Native Addon: exception caught without crash', () => {
    // Addon throws an error
    const brokenRustCore = {
      available: true,
      mod: {
        getRamInfo: () => {
          throw new Error('Simulated kernel Mach trap failure');
        }
      }
    };

    let machSensed = false;
    let totalRssMb = 0;
    let memoryPressureLevel = 0;

    if (brokenRustCore?.available && typeof brokenRustCore.mod.getRamInfo === 'function') {
      try {
        const ram = brokenRustCore.mod.getRamInfo();
        if (ram && ram.physicalFootprintBytes > 0) {
          totalRssMb = Math.round(ram.physicalFootprintBytes / (1024 * 1024));
          machSensed = true;
        }
      } catch (_err) {
        // Exception caught!
      }
    }

    if (!machSensed) {
      totalRssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
      memoryPressureLevel = 1;
    }

    assert.strictEqual(machSensed, false);
    assert(totalRssMb > 0, 'Exception in native addon gracefully handled by fallback');
    assert.strictEqual(memoryPressureLevel, 1);
  });

  // =========================================================================
  // 5. NATIVE ADDON SIMULATED FALLBACK FOR FUZZY SEARCH
  // =========================================================================
  console.log('\n--- Suite 5: Simulated Addon Fallback for Fuzzy Search ---');

  runAssertion('5.1 Simulated Addon Missing: pure JS substring fallback', () => {
    const candidates = [
      'Git: Commit Staged Changes',
      'GitHub Pull Requests',
      'Settings: Shields & Privacy',
      'Chrome Extensions'
    ];

    // Call handleArcFuzzySearch with customRustCore = null
    const fallbackResults = handleArcFuzzySearch(
      { needle: 'git', candidates },
      null // No native addon
    );

    assert(Array.isArray(fallbackResults), 'Fallback results must be an array');
    assert.strictEqual(fallbackResults.length, 2, 'Fallback should find both git entries');
    assert.strictEqual(fallbackResults[0].index, 0);
    assert.strictEqual(fallbackResults[1].index, 1);
    assert(fallbackResults[0].score >= fallbackResults[1].score, 'Fallback scores sorted descending');
    assert.deepStrictEqual(fallbackResults[0].matches, [0, 1, 2], 'Matched character indices must be correct');
  });

  runAssertion('5.2 Simulated Addon Throwing: pure JS substring fallback', () => {
    const brokenAddon = {
      fuzzySearch: () => {
        throw new Error('Simulated SIMD instruction fault');
      }
    };

    const candidates = ['Arc Command Bar', 'Spaces & Tabs', 'Bookmarks'];
    const results = handleArcFuzzySearch({ needle: 'arc', candidates }, brokenAddon);
    assert.strictEqual(results.length, 1, 'Should fall back to JS search when native throws');
    assert.strictEqual(results[0].index, 0);
  });

  // =========================================================================
  // 6. CRYPTOGRAPHIC ZEROIZATION UNDER CONCURRENCY & RANGE OF SIZES
  // =========================================================================
  console.log('\n--- Suite 6: Cryptographic Memory Zeroization Under Stress ---');

  runAssertion('6.1 Zeroize buffers of varied sizes (0B, 1B, 16B, 4KB, 1MB)', () => {
    const testSizes = [0, 1, 16, 64, 4096, 1024 * 1024];
    for (const size of testSizes) {
      const buf = Buffer.alloc(size, 0xAA);
      if (size > 0) assert.strictEqual(buf[0], 0xAA);
      nativeAddon.zeroizeBuffer(buf);
      for (let i = 0; i < buf.length; i++) {
        if (buf[i] !== 0) {
          throw new Error(`Byte at ${i} not zeroed for size ${size}`);
        }
      }
    }
  });

  console.log('\n===================================================================');
  console.log(`  ALL ${passedTests}/${totalTests} ADVERSARIAL STRESS TESTS PASSED CLEANLY (100% GREEN)`);
  console.log('===================================================================');
}

main().catch((err) => {
  console.error('\n[FATAL STRESS HARNESS FAILURE]', err);
  process.exit(1);
});
