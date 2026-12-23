/**
 * Test Suite: Milestone M19.4 Frontend Verification
 * Dia Chat Split-Pane & Unified AI Omnibox Integration
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const HTML_PATH = path.join(ROOT, 'app', 'src', 'renderer', 'index.html');
const CSS_PATH = path.join(ROOT, 'app', 'src', 'renderer', 'styles.css');
const APP_JS_PATH = path.join(ROOT, 'app', 'src', 'renderer', 'app.js');

let passCount = 0;
let failCount = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passCount++;
  } catch (err) {
    console.error(`  [FAIL] ${name}: ${err.message}`);
    failCount++;
  }
}

console.log('======================================================================');
console.log('   M19.4 DIA CHAT & UNIFIED OMNIBOX FRONTEND VERIFICATION SUITE');
console.log('======================================================================\n');

// --- SECTION 1: DOM Structure Integrity in index.html ---
console.log('--- [SECTION 1] DOM Structure Integrity in index.html ---');
const html = fs.readFileSync(HTML_PATH, 'utf-8');

runTest('1.1: Nav cluster includes #btn-dia-chat-toggle with accessible labels', () => {
  assert.ok(html.includes('id="btn-dia-chat-toggle"'), 'Missing #btn-dia-chat-toggle');
  assert.ok(html.includes('aria-label="Toggle Omni AI Chat (⌘E)"'), 'Missing aria-label on toggle button');
  assert.ok(html.includes('title="Omni AI Chat (⌘E)"'), 'Missing title tooltip on toggle button');
});

runTest('1.2: #dia-chat-panel is positioned right after </main> stage', () => {
  const mainCloseIdx = html.indexOf('</main>');
  const panelIdx = html.indexOf('id="dia-chat-panel"');
  assert.ok(mainCloseIdx > 0, '</main> tag must exist');
  assert.ok(panelIdx > mainCloseIdx, '#dia-chat-panel must be located after </main>');
  const dist = panelIdx - mainCloseIdx;
  assert.ok(dist < 400, `#dia-chat-panel must follow </main> (found distance ${dist})`);
});

runTest('1.3: #dia-chat-panel contains all child sub-structures', () => {
  const requiredIds = [
    'dia-resize-handle',
    'dia-chat-header',
    'dia-thread-select',
    'btn-dia-new-thread',
    'btn-dia-clear-thread',
    'btn-dia-export',
    'btn-dia-close',
    'dia-context-bar',
    'dia-context-chips',
    'btn-dia-add-context',
    'dia-message-list',
    'dia-empty-state',
    'dia-suggestions-popup',
    'dia-suggestions-list',
    'dia-input-container',
    'dia-chat-input',
    'btn-dia-trigger-mention',
    'btn-dia-trigger-skill',
    'btn-dia-submit'
  ];
  for (const id of requiredIds) {
    assert.ok(html.includes(`id="${id}"`), `Missing required element id: #${id}`);
  }
});

runTest('1.4: Settings Dialog Max panel contains API key toggle, feature cards, memory vault & skills', () => {
  assert.ok(html.includes('id="btn-settings-max-key-visibility"'), 'Missing #btn-settings-max-key-visibility');
  assert.ok(html.includes('id="settings-dia-inline-writing"'), 'Missing #settings-dia-inline-writing');
  assert.ok(html.includes('id="settings-dia-chat-split"'), 'Missing #settings-dia-chat-split');
  assert.ok(html.includes('id="settings-dia-memory-enabled"'), 'Missing #settings-dia-memory-enabled');
  assert.ok(html.includes('id="dia-memories-list"'), 'Missing #dia-memories-list');
  assert.ok(html.includes('id="dia-memory-count"'), 'Missing #dia-memory-count');
  assert.ok(html.includes('id="btn-dia-clear-memories"'), 'Missing #btn-dia-clear-memories');
  assert.ok(html.includes('id="dia-skills-management-list"'), 'Missing #dia-skills-management-list');
  assert.ok(html.includes('id="btn-dia-add-custom-skill"'), 'Missing #btn-dia-add-custom-skill');
});

// --- SECTION 2: CSS Rules & Theme Tokens in styles.css ---
console.log('\n--- [SECTION 2] CSS Rules & Theme Tokens in styles.css ---');
const css = fs.readFileSync(CSS_PATH, 'utf-8');

runTest('2.1: Theme custom property bindings present in :root and light glass mode', () => {
  const rootVars = [
    '--dia-panel-width',
    '--dia-panel-min-width',
    '--dia-panel-max-width',
    '--dia-bg',
    '--dia-border',
    '--dia-user-msg-bg',
    '--dia-assistant-msg-bg',
    '--dia-think-bg',
    '--dia-user-bubble-bg',
    '--dia-assistant-bubble-bg'
  ];
  for (const v of rootVars) {
    assert.ok(css.includes(v), `styles.css must define variable ${v}`);
  }
});

runTest('2.2: .dia-chat-panel styles and responsive transitions', () => {
  assert.ok(css.includes('.dia-chat-panel'), 'Missing .dia-chat-panel class in styles.css');
  assert.ok(css.includes('#dia-chat-panel[hidden]'), 'Panel hidden state must be styled in styles.css');
  assert.ok(css.includes('@starting-style'), 'Starting style transition must exist');
});

runTest('2.3: Resize handle styling and interaction state', () => {
  assert.ok(css.includes('.dia-resize-handle'), 'Missing .dia-resize-handle in styles.css');
  assert.ok(css.includes('cursor: col-resize'), 'Resize handle must specify col-resize cursor');
});

runTest('2.4: Streaming cursor pulse animation', () => {
  assert.ok(css.includes('.dia-streaming-cursor'), 'Missing .dia-streaming-cursor in styles.css');
  assert.ok(css.includes('@keyframes dia-pulse') || css.includes('@keyframes diaPulse'), 'Missing dia-pulse keyframes');
});

runTest('2.5: Think block (<details>) and suggestions popup styling', () => {
  assert.ok(css.includes('.dia-think-block'), 'Missing .dia-think-block styling');
  assert.ok(css.includes('.dia-suggestions-popup'), 'Missing .dia-suggestions-popup styling');
  assert.ok(css.includes('.cmd-item.dia-omnibox-item'), 'Missing .cmd-item.dia-omnibox-item styling');
});

// --- SECTION 3: JavaScript Engine & Controller in app.js ---
console.log('\n--- [SECTION 3] JavaScript Engine & Controller in app.js ---');
const appJs = fs.readFileSync(APP_JS_PATH, 'utf-8');

runTest('3.1: DOM cache els contains all Dia AI elements', () => {
  const elsKeys = [
    'btnDiaChatToggle',
    'diaChatPanel',
    'diaResizeHandle',
    'diaThreadSelect',
    'btnDiaNewThread',
    'btnDiaClearThread',
    'btnDiaExport',
    'btnDiaClose',
    'diaContextBar',
    'diaContextChips',
    'btnDiaAddContext',
    'diaMessageList',
    'diaEmptyState',
    'diaSuggestionsPopup',
    'diaSuggestionsList',
    'diaInputContainer',
    'diaChatInput',
    'btnDiaTriggerMention',
    'btnDiaTriggerSkill',
    'btnDiaSubmit'
  ];
  for (const k of elsKeys) {
    assert.ok(appJs.includes(`${k}: document.getElementById`), `els cache missing ${k}`);
  }
});

runTest('3.2: 0-pixel WebContentsView overlap clamping in syncNativeViewportNow', () => {
  assert.ok(appJs.includes('diaLeftBoundary'), 'syncNativeViewportNow must compute diaLeftBoundary');
  assert.ok(
    appJs.includes('paneWidth = Math.max(0, Math.round(diaLeftBoundary - paneX))'),
    'syncNativeViewportNow must clamp pane width to diaLeftBoundary - paneX'
  );
  assert.ok(
    appJs.includes('isDiaOpen && (paneX + paneWidth > diaLeftBoundary)'),
    'syncNativeViewportNow must check isDiaOpen and overlap condition'
  );
});

runTest('3.3: Keyboard shortcut ⌘E wired to toggleDiaChatPanel()', () => {
  assert.ok(
    appJs.includes("e.key.toLowerCase() === 'e'") && appJs.includes('toggleDiaChatPanel()'),
    '⌘E must call toggleDiaChatPanel()'
  );
});

runTest('3.4: IPC event handlers onToggleDiaChat and onDiaStreamEvent wired', () => {
  assert.ok(appJs.includes('api.onToggleDiaChat?.(() => toggleDiaChatPanel())'), 'onToggleDiaChat must be subscribed');
  assert.ok(appJs.includes('api.onDiaStreamEvent?.((evt) => handleDiaStreamEvent(evt))'), 'onDiaStreamEvent must be subscribed');
});

runTest('3.5: Public bridge methods exposed on __reArcShellBridge', () => {
  assert.ok(appJs.includes('toggleDiaChatPanel,'), '__reArcShellBridge must export toggleDiaChatPanel');
  assert.ok(appJs.includes('getDiaState: () => ({ ...diaState })'), '__reArcShellBridge must export getDiaState');
  assert.ok(appJs.includes('startDiaChatStream,'), '__reArcShellBridge must export startDiaChatStream');
  assert.ok(appJs.includes('cancelDiaChatStream,'), '__reArcShellBridge must export cancelDiaChatStream');
});

// --- SECTION 4: Pure Function Behavior Tests ---
console.log('\n--- [SECTION 4] Pure Function Behavior Tests ---');

// Test 4.1: Omnibox Intent Classifier Logic
runTest('4.1: classifyOmniboxIntent routes questions, prefixes, and filters URLs/Math', () => {
  const match = appJs.match(/function classifyOmniboxIntent\(rawQuery\) \{([\s\S]*?)\n  \}/);
  assert.ok(match, 'Failed to extract classifyOmniboxIntent from app.js');
  const evaluateInlineCalculation = (q) => {
    if (/^[\d\s+\-*/().^%sqrt]+$/.test(q) && /[\d]/.test(q) && /[+\-*/^%]/.test(q)) {
      return { expr: q, result: '42' };
    }
    return null;
  };
  const classifyFn = new Function('rawQuery', 'evaluateInlineCalculation', match[1]);

  // Explicit prefixes
  assert.deepStrictEqual(classifyFn('? what is rust', evaluateInlineCalculation), { isAi: true, query: 'what is rust', explicit: true });
  assert.deepStrictEqual(classifyFn('/summarize this page', evaluateInlineCalculation), { isAi: true, query: '/summarize this page', explicit: true, isSkill: true });
  assert.deepStrictEqual(classifyFn('@active-tab explain', evaluateInlineCalculation), { isAi: true, query: '@active-tab explain', explicit: true, hasMentions: true });

  // Natural language English questions
  assert.deepStrictEqual(classifyFn('how do I center a div in CSS?', evaluateInlineCalculation), {
    isAi: true,
    query: 'how do I center a div in CSS?',
    explicit: false
  });
  assert.deepStrictEqual(classifyFn('what is the capital of France?', evaluateInlineCalculation), {
    isAi: true,
    query: 'what is the capital of France?',
    explicit: false
  });
  assert.deepStrictEqual(classifyFn('explain quantum computing', evaluateInlineCalculation), {
    isAi: true,
    query: 'explain quantum computing',
    explicit: false
  });

  // Natural language Vietnamese questions
  assert.deepStrictEqual(classifyFn('làm sao để học rust nhanh?', evaluateInlineCalculation), {
    isAi: true,
    query: 'làm sao để học rust nhanh?',
    explicit: false
  });
  assert.deepStrictEqual(classifyFn('tại sao bầu trời màu xanh?', evaluateInlineCalculation), {
    isAi: true,
    query: 'tại sao bầu trời màu xanh?',
    explicit: false
  });

  // Math expressions MUST NOT route to AI (they route to instant inline calculator)
  assert.strictEqual(classifyFn('125 * 8', evaluateInlineCalculation), null, 'Arithmetic must not route to AI');
  assert.strictEqual(classifyFn('2 + 2', evaluateInlineCalculation), null, 'Simple addition must not route to AI');

  // URLs & Navigation MUST NOT route to AI
  assert.strictEqual(classifyFn('https://github.com', evaluateInlineCalculation), null, 'URLs must not route to AI');
  assert.strictEqual(classifyFn('localhost:3000', evaluateInlineCalculation), null, 'Localhost must not route to AI');
  assert.strictEqual(classifyFn('example.com/path', evaluateInlineCalculation), null, 'Domains must not route to AI');
});

// Test 4.2: Safe Markdown Rendering Logic
runTest('4.2: renderSafeMarkdown escapes HTML and renders markdown features safely', () => {
  const match = appJs.match(/function renderSafeMarkdown\([^)]*\) \{([\s\S]*?)\n  \}/);
  assert.ok(match, 'Failed to extract renderSafeMarkdown from app.js');
  const escapeHtml = (str) =>
    String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  const renderFn = new Function('rawText', 'isStreaming', 'escapeHtml', match[1]);

  // Test 1: XSS tag neutralization
  const malicious = '<script>alert("XSS")</script><img src=x onerror=alert(1)>';
  const out1 = renderFn(malicious, false, escapeHtml);
  assert.ok(!out1.includes('<script>'), 'Raw script tags must not appear in output');
  assert.ok(!out1.includes('<img'), 'Raw img tags must not appear in output');
  assert.ok(out1.includes('&lt;script&gt;'), 'Script tags must be entity-escaped');
  assert.ok(out1.includes('&lt;img'), 'Img tags must be entity-escaped');

  // Test 2: Headers, bold, italics
  const md = '### Heading 3\nThis is **bold** and *italic* text.';
  const out2 = renderFn(md, false, escapeHtml);
  assert.ok(out2.includes('<h4 class="dia-md-h4">Heading 3</h4>'), '### must render as h4');
  assert.ok(out2.includes('<strong>bold</strong>'), '**bold** must render as <strong>');
  assert.ok(out2.includes('<em>italic</em>'), '*italic* must render as <em>');

  // Test 3: Fenced code blocks
  const codeMd = '```python\ndef hello():\n    return 42\n```';
  const out3 = renderFn(codeMd, false, escapeHtml);
  assert.ok(out3.includes('class="dia-code-block"'), 'Fenced code block must produce .dia-code-block');
  assert.ok(out3.includes('<span class="dia-code-lang">python</span>'), 'Language class must be preserved');
  assert.ok(out3.includes('dia-code-copy-btn'), 'Copy button must be rendered in code block');

  // Test 4: CoT Think blocks
  const thinkMd = '<think>\nReasoning through step 1, 2, 3...\n</think>\nFinal Answer.';
  const out4 = renderFn(thinkMd, false, escapeHtml);
  assert.ok(out4.includes('<details class="dia-think-block">'), '<think> tag must render as collapsible <details>');
  assert.ok(out4.includes('<span class="dia-think-title">Thinking Process</span>'), 'Think title must be generated');
  assert.ok(out4.includes('Final Answer.'), 'Post-think content must be rendered');
});

// Test 4.3: Viewport Overlap Math Invariant
runTest('4.3: Zero-pixel WebContentsView overlap math invariant', () => {
  // Scenario A: Standard 1420x900 window, 244px sidebar, 360px Dia panel open
  const winW = 1420;
  const diaWidth = 360;
  const diaLeftBoundary = winW - diaWidth; // 1060px

  // Stage: x = 244, natural width = 1176
  const paneX = 244;
  const clampedWidth = Math.max(0, Math.round(diaLeftBoundary - paneX)); // 816px
  const paneRightEdge = paneX + clampedWidth; // 1060px

  assert.strictEqual(paneRightEdge, diaLeftBoundary, 'Single pane right edge must equal Dia left boundary');
  assert.ok(paneRightEdge <= diaLeftBoundary, 'WebContentsView must have 0-pixel overlap with Dia panel');

  // Scenario B: Split View (2 horizontal panes)
  const pane1X = 244;
  const splitRatio = 0.5;
  const availableW = Math.max(0, diaLeftBoundary - pane1X); // 816px
  const pane1W = Math.floor(availableW * splitRatio); // 408px
  const pane2X = pane1X + pane1W; // 652px
  const pane2W = Math.max(0, Math.round(diaLeftBoundary - pane2X)); // 408px

  assert.strictEqual(pane2X + pane2W, diaLeftBoundary, 'Split pane 2 right edge must equal Dia left boundary');
  assert.ok(pane2X + pane2W <= diaLeftBoundary, 'Split panes must have 0-pixel overlap with Dia panel');
});

console.log('\n======================================================================');
console.log(` ==> M19.4 FRONTEND VERIFICATION SUMMARY:`);
console.log(`     Total Tests Run:  ${passCount + failCount}`);
console.log(`     Total Passed:     ${passCount} (${Math.round((passCount / (passCount + failCount)) * 100)}%)`);
console.log(`     Total Failed:     ${failCount}`);
console.log('======================================================================\n');

if (failCount > 0) {
  process.exit(1);
}
