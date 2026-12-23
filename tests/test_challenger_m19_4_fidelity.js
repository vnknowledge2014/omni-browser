// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const APP_JS_PATH = path.join(ROOT_DIR, 'app/src/renderer/app.js');
const INDEX_HTML_PATH = path.join(ROOT_DIR, 'app/src/renderer/index.html');
const STYLES_CSS_PATH = path.join(ROOT_DIR, 'app/src/renderer/styles.css');

const appJs = fs.readFileSync(APP_JS_PATH, 'utf-8');
const indexHtml = fs.readFileSync(INDEX_HTML_PATH, 'utf-8');
const stylesCss = fs.readFileSync(STYLES_CSS_PATH, 'utf-8');

const escapeHtml = (str) => String(str || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;');

const match = appJs.match(/function renderSafeMarkdown\([^)]*\) \{([\s\S]*?)\n  \}/);
assert.ok(match, 'renderSafeMarkdown found in app.js');
const renderSafeMarkdown = new Function('rawText', 'isStreaming', 'escapeHtml', match[1]);

console.log('======================================================================');
console.log(' ==> M19.4 CHALLENGER 2: EMPIRICAL HARNESS & VERIFICATION SUITE');
console.log('======================================================================\n');

// -----------------------------------------------------------------------------
// 1. Code Block Copy Button Clipboard Fidelity
// -----------------------------------------------------------------------------
console.log('--- [1] Code Block Copy Button Clipboard Fidelity ---');

const testCases = [
  {
    lang: 'html',
    raw: '<div class="test" data-val="1 & 2">\n  <span>Hello & Goodbye</span>\n</div>'
  },
  {
    lang: 'javascript',
    raw: 'if (a < b && c > d) {\n  const str = "foo" + \'bar\';\n  return a & b | c;\n}'
  },
  {
    lang: 'python',
    raw: 'def check(a, b):\n    return a < 10 and b > 20 and (a & b == 0)'
  },
  {
    lang: 'bash',
    raw: 'echo "foo > bar && cat < file | grep -E \'^[a-z]+\'"'
  },
  {
    lang: 'cpp',
    raw: '#include <iostream>\n#include <vector>\ntemplate<typename T>\nvoid f(std::vector<T>& v) { if (1 < 2 && 3 > 2) std::cout << "ok\\n"; }'
  }
];

for (const tc of testCases) {
  const md = `Here is some code:\n\`\`\`${tc.lang}\n${tc.raw}\n\`\`\`\nEnd of code.`;
  const html = renderSafeMarkdown(md, false, escapeHtml);

  // 1. Safe display in DOM
  const displayCodeMatch = html.match(/<code class="dia-code">([\s\S]*?)<\/code>/);
  assert.ok(displayCodeMatch, `Must find display code block for ${tc.lang}`);
  const displayHtml = displayCodeMatch[1];
  assert.ok(!displayHtml.includes('<div class="test"'), 'Display code must not contain unescaped <div>');
  if (tc.raw.includes('<')) {
    assert.ok(displayHtml.includes('&lt;'), 'Display code must escape < to &lt;');
  }

  // 2. Clipboard copy fidelity
  const btnMatch = html.match(/class="dia-code-copy-btn" data-code="([^"]+)"/);
  assert.ok(btnMatch, `Must find copy button with data-code for ${tc.lang}`);
  const clipboardPayload = decodeURIComponent(btnMatch[1]);

  console.log(`  [PASS] Lang: ${tc.lang.padEnd(10)} | Length: ${clipboardPayload.length} chars | Entities: NONE`);
  assert.strictEqual(clipboardPayload, tc.raw.trim(), `Clipboard payload must match original raw code for ${tc.lang}`);
  assert.ok(!clipboardPayload.includes('&lt;'), 'Clipboard must not contain &lt;');
  assert.ok(!clipboardPayload.includes('&gt;'), 'Clipboard must not contain &gt;');
  assert.ok(!clipboardPayload.includes('&amp;'), 'Clipboard must not contain &amp;');
  assert.ok(!clipboardPayload.includes('&quot;'), 'Clipboard must not contain &quot;');
}

// -----------------------------------------------------------------------------
// 2. Asterisk Markdown Lists & Italics Non-Corruption
// -----------------------------------------------------------------------------
console.log('\n--- [2] Asterisk Markdown Lists & Italics Non-Corruption ---');

const listTests = [
  {
    name: 'Standard asterisk list grouping',
    input: '* Item 1\n* Item 2\n* Item 3',
    verify: (html) => {
      assert.ok(!html.includes('<em>'), 'Asterisks in list items must not become <em>');
      const ulCount = (html.match(/<ul class="dia-ul">/g) || []).length;
      assert.strictEqual(ulCount, 1, 'All items must be coalesced into exactly one <ul>');
      const liCount = (html.match(/<li class="dia-li">/g) || []).length;
      assert.strictEqual(liCount, 3, 'Must contain 3 <li> elements');
    }
  },
  {
    name: 'Dash list grouping',
    input: '- Item A\n- Item B',
    verify: (html) => {
      const ulCount = (html.match(/<ul class="dia-ul">/g) || []).length;
      assert.strictEqual(ulCount, 1, 'Dash items must be coalesced into one <ul>');
    }
  },
  {
    name: 'Asterisk list with inline italics preserved within item',
    input: '* Normal item\n* Item with *italic* text\n* Another item with *more italics*',
    verify: (html) => {
      const ulCount = (html.match(/<ul class="dia-ul">/g) || []).length;
      assert.strictEqual(ulCount, 1, 'Must still be a single <ul>');
      const emMatches = html.match(/<em>([^<]+)<\/em>/g);
      assert.ok(emMatches, 'Must have <em> tags for inline italics');
      assert.strictEqual(emMatches.length, 2, 'Must have exactly 2 inline <em> tags');
      assert.ok(html.includes('<em>italic</em>'), 'Must contain <em>italic</em>');
      assert.ok(html.includes('<em>more italics</em>'), 'Must contain <em>more italics</em>');
    }
  },
  {
    name: 'Paragraph followed by asterisk list',
    input: 'Summary:\n\n* Point 1\n* Point 2',
    verify: (html) => {
      const ulCount = (html.match(/<ul class="dia-ul">/g) || []).length;
      assert.strictEqual(ulCount, 1, 'Must have a single <ul>');
      assert.ok(html.includes('<li class="dia-li">Point 1</li>'), 'Must render Point 1');
      assert.ok(html.includes('<li class="dia-li">Point 2</li>'), 'Must render Point 2');
    }
  }
];

for (const lt of listTests) {
  const html = renderSafeMarkdown(lt.input, false, escapeHtml);
  lt.verify(html);
  console.log(`  [PASS] ${lt.name}`);
}

// -----------------------------------------------------------------------------
// 3. CRLF Line Endings in Code Fences
// -----------------------------------------------------------------------------
console.log('\n--- [3] CRLF Line Endings in Code Fences ---');

const crlfTests = [
  {
    name: 'Code block with Windows \\r\\n line endings',
    input: '```javascript\r\nconst x = 42;\r\nconsole.log(x);\r\n```',
    verify: (html) => {
      assert.ok(html.includes('class="dia-code-block"'), 'Must parse as code block');
      assert.ok(html.includes('const x = 42;'), 'Must contain code content');
      const btnMatch = html.match(/data-code="([^"]+)"/);
      assert.ok(btnMatch, 'Must have copy button');
      const decoded = decodeURIComponent(btnMatch[1]);
      assert.strictEqual(decoded, 'const x = 42;\r\nconsole.log(x);', 'Clipboard code must match');
    }
  },
  {
    name: 'Mixed \\r\\n and \\n code blocks in single message',
    input: 'Text before\r\n```python\r\ndef foo():\r\n    return 1\r\n```\r\nText middle\n```bash\necho "unix"\n```',
    verify: (html) => {
      const blocks = (html.match(/class="dia-code-block"/g) || []).length;
      assert.strictEqual(blocks, 2, 'Must parse both CRLF and LF blocks');
    }
  }
];

for (const ct of crlfTests) {
  const html = renderSafeMarkdown(ct.input, false, escapeHtml);
  ct.verify(html);
  console.log(`  [PASS] ${ct.name}`);
}

// -----------------------------------------------------------------------------
// 4. Leading Whitespace in <think> Blocks
// -----------------------------------------------------------------------------
console.log('\n--- [4] Leading Whitespace in <think> Blocks ---');

const thinkTests = [
  {
    name: 'Unclosed think block with leading newlines during streaming',
    input: '\n\n<think>Analyzing user question...',
    isStreaming: true,
    verify: (html) => {
      assert.ok(html.includes('class="dia-think-block" open'), 'Must render as open details block');
      assert.ok(html.includes('class="dia-think-pulse"'), 'Must render think pulse');
      assert.ok(html.includes('Analyzing user question...'), 'Must render partial think content');
    }
  },
  {
    name: 'Closed think block with leading whitespace',
    input: '   \n  <think>\nInternal reasoning here\n</think>\nFinal answer to user.',
    isStreaming: false,
    verify: (html) => {
      assert.ok(html.includes('class="dia-think-block"'), 'Must render think block');
      assert.ok(!html.includes('class="dia-think-block" open'), 'Closed think block should not be open by default');
      assert.ok(html.includes('Internal reasoning here'), 'Must contain think body');
      assert.ok(html.includes('Final answer to user.'), 'Must contain main response body');
    }
  }
];

for (const tt of thinkTests) {
  const html = renderSafeMarkdown(tt.input, tt.isStreaming, escapeHtml);
  tt.verify(html);
  console.log(`  [PASS] ${tt.name}`);
}

// -----------------------------------------------------------------------------
// 5. Omnibox Intent Routing & DiaAiEngine Contract Compatibility
// -----------------------------------------------------------------------------
console.log('\n--- [5] Omnibox Intent Routing & DiaAiEngine Compatibility ---');

const classifyMatch = appJs.match(/function classifyOmniboxIntent\(rawQuery\) \{([\s\S]*?)\n  \}/);
assert.ok(classifyMatch, 'classifyOmniboxIntent found in app.js');

// 5.1 Test with window.DiaAiEngine present (Testing Enum compatibility)
global.window = {
  DiaAiEngine: {
    classifyOmniboxQuery: (q) => {
      if (q === '2+2') return { type: 'calculation', query: '2+2' };
      if (q === '125 * 8') return { type: 'calculation', query: '125 * 8' };
      if (q === 'calc-legacy') return { type: 'calculator', query: 'calc-legacy' };
      if (q === 'https://github.com') return { type: 'url', query: 'https://github.com' };
      if (q === 'nav-legacy') return { type: 'navigate', query: 'nav-legacy' };
      if (q === 'google search') return { type: 'search', query: 'google search' };
      if (q === 'empty') return { type: 'empty', query: '' };
      if (q === 'what is rust') return { type: 'ai_chat', query: 'what is rust', isAi: true };
      if (q === '/summarize') return { type: 'skill', query: '/summarize', isAi: true };
      return null;
    }
  }
};

const classifyFnWithEngine = new Function('rawQuery', 'evaluateInlineCalculation', classifyMatch[1]);

assert.strictEqual(classifyFnWithEngine('2+2'), null, 'type "calculation" must NOT route to AI');
assert.strictEqual(classifyFnWithEngine('125 * 8'), null, 'type "calculation" must NOT route to AI');
assert.strictEqual(classifyFnWithEngine('calc-legacy'), null, 'type "calculator" must NOT route to AI');
assert.strictEqual(classifyFnWithEngine('https://github.com'), null, 'type "url" must NOT route to AI');
assert.strictEqual(classifyFnWithEngine('nav-legacy'), null, 'type "navigate" must NOT route to AI');
assert.strictEqual(classifyFnWithEngine('google search'), null, 'type "search" must NOT route to AI');
assert.strictEqual(classifyFnWithEngine('empty'), null, 'type "empty" must NOT route to AI');

const aiRes = classifyFnWithEngine('what is rust');
assert.strictEqual(aiRes?.isAi, true, 'type "ai_chat" MUST route to AI');
assert.strictEqual(aiRes?.type, 'ai_chat');

const skillRes = classifyFnWithEngine('/summarize');
assert.strictEqual(skillRes?.isAi, true, 'type "skill" MUST route to AI');

console.log('  [PASS] classifyOmniboxIntent with DiaAiEngine enums: calculation, calculator, url, navigate, search, empty -> null');
console.log('  [PASS] classifyOmniboxIntent with DiaAiEngine: ai_chat, skill -> isAi: true');

// 5.2 Test without window.DiaAiEngine (Fallback regexes & math eval)
delete global.window;
const mockEval = (q) => (/^[\d\s+\-*/()]+$/.test(q) && /[\d]/.test(q) && /[+\-*/]/.test(q)) ? { result: 42 } : null;
const classifyFnFallback = new Function('rawQuery', 'evaluateInlineCalculation', classifyMatch[1]);

assert.strictEqual(classifyFnFallback('2+2', mockEval), null, 'Math without engine must route to null');
assert.strictEqual(classifyFnFallback('https://example.com', mockEval), null, 'URL without engine must route to null');
assert.strictEqual(classifyFnFallback('example.com/path', mockEval), null, 'Domain without engine must route to null');

const qRes = classifyFnFallback('how to implement quicksort in C?', mockEval);
assert.strictEqual(qRes?.isAi, true, 'Question without engine must route to AI');
assert.strictEqual(qRes?.explicit, false);

const prefixRes = classifyFnFallback('? what is the borrow checker', mockEval);
assert.strictEqual(prefixRes?.isAi, true, '? prefix must route to AI');
assert.strictEqual(prefixRes?.query, 'what is the borrow checker');

console.log('  [PASS] classifyOmniboxIntent standalone fallback: Math, URLs, Domains, Questions, Prefixes');

// -----------------------------------------------------------------------------
// 6. Dia Export Menu UI & Action Bindings
// -----------------------------------------------------------------------------
console.log('\n--- [6] Dia Export Menu UI & Action Bindings ---');

assert.ok(indexHtml.includes('id="dia-export-menu"'), 'index.html must include #dia-export-menu');
assert.ok(indexHtml.includes('id="btn-dia-export"'), 'index.html must include #btn-dia-export');
assert.ok(indexHtml.includes('id="btn-dia-export-note"'), 'index.html must include #btn-dia-export-note');
assert.ok(indexHtml.includes('id="btn-dia-export-md"'), 'index.html must include #btn-dia-export-md');
assert.ok(stylesCss.includes('.dia-export-menu'), 'styles.css must style .dia-export-menu');
assert.ok(appJs.includes('toggleDiaExportMenu'), 'app.js must implement toggleDiaExportMenu');
assert.ok(appJs.includes('saveThreadToArcNote'), 'app.js must implement saveThreadToArcNote');
assert.ok(appJs.includes('exportThreadAsMarkdown'), 'app.js must implement exportThreadAsMarkdown');
assert.ok(appJs.includes('btnDiaExportNote'), 'app.js must bind btnDiaExportNote click');
assert.ok(appJs.includes('btnDiaExportMd'), 'app.js must bind btnDiaExportMd click');

console.log('  [PASS] #dia-export-menu HTML structure, CSS rules, and JS click event bindings verified');

console.log('\n======================================================================');
console.log(' ==> ALL EMPIRICAL CHALLENGER 2 VERIFICATION TESTS PASSED (100%)');
console.log('======================================================================\n');
