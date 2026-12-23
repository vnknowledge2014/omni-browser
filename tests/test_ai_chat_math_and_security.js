'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const {
  sanitizeTorBridgeLines,
  generateTorrcConfig,
} = require('../app/src/private_tor_manager');
const { computeFileSha256 } = require('../app/src/security_suite');

function loadAppHelpers() {
  const appJsPath = path.resolve(__dirname, '../app/src/renderer/app.js');
  const src = fs.readFileSync(appJsPath, 'utf8');

  const escapeMatch = src.match(/function escapeHtml\(str\) \{[\s\S]*?\n  \}/);
  assert(escapeMatch, 'Could not locate escapeHtml in app.js');

  const mathStart = src.indexOf('let mdRenderNonce = 0;');
  assert(mathStart !== -1, 'Could not locate mdRenderNonce in app.js');
  const mathEnd = src.indexOf('function buildGapChatMetaDom(', mathStart);
  assert(mathEnd !== -1, 'Could not locate end of renderSafeMarkdown in app.js');

  const torStart = src.indexOf('function computeTorSettingsViewState(ts) {');
  assert(torStart !== -1, 'Could not locate computeTorSettingsViewState in app.js');
  const torEnd = src.indexOf('async function syncArcSettingsUiFromState()', torStart);
  assert(torEnd !== -1, 'Could not locate end of computeTorSettingsViewState in app.js');

  const snippet = `
    ${escapeMatch[0]}
    ${src.slice(mathStart, mathEnd)}
    ${src.slice(torStart, torEnd)}
    module.exports = {
      escapeHtml,
      renderLatexToSafeHtml,
      renderSafeMarkdown,
      computeTorSettingsViewState,
    };
  `;

  const sandbox = { module: { exports: {} }, URL };
  vm.runInNewContext(snippet, sandbox, { filename: 'app-helpers-extract.js' });
  return sandbox.module.exports;
}

async function runTests() {
  const {
    escapeHtml,
    renderLatexToSafeHtml,
    renderSafeMarkdown,
    computeTorSettingsViewState,
  } = loadAppHelpers();

  // 1. escapeHtml escapes single quotes as well
  assert.strictEqual(escapeHtml(`a&b<c>d"e'f`), 'a&amp;b&lt;c&gt;d&quot;e&#39;f');

  // 2. Exact user screenshot sentence with $\leftrightarrow$
  const screenshotLine =
    "Tóm lại: Đây là một cuộc chiến \"tam giác\" giữa Nhà xuất bản $\\leftrightarrow$ Thư viện lậu (Anna's Archive) $\\leftrightarrow$ Công ty AI.";
  const screenshotHtml = renderSafeMarkdown(screenshotLine, false);
  assert(!screenshotHtml.includes('$\\leftrightarrow$'), `Raw LaTeX leaked: ${screenshotHtml}`);
  assert(screenshotHtml.includes('↔'), `Expected ↔ symbol in: ${screenshotHtml}`);
  assert(
    screenshotHtml.includes('Anna&#39;s Archive'),
    `Expected apostrophe preserved/escaped cleanly: ${screenshotHtml}`
  );
  assert(
    (screenshotHtml.match(/dia-math-inline/g) || []).length === 2,
    `Expected 2 inline math spans: ${screenshotHtml}`
  );

  // 3. Display math, fractions, roots, scripts, blackboard bold, \text{}
  const displayHtml = renderSafeMarkdown('$$E = mc^2$$', false);
  assert(displayHtml.includes('dia-math-block'), displayHtml);
  assert(displayHtml.includes('<sup class="dia-math-sup">2</sup>'), displayHtml);

  const bracketHtml = renderSafeMarkdown(
    '\\[\\frac{a+b}{c} = \\sqrt{x^2 + y^2}\\]',
    false
  );
  assert(bracketHtml.includes('dia-math-block'), bracketHtml);
  assert(bracketHtml.includes('dia-math-frac'), bracketHtml);
  assert(bracketHtml.includes('dia-math-num">a+b<'), bracketHtml);
  assert(bracketHtml.includes('dia-math-den">c<'), bracketHtml);
  assert(bracketHtml.includes('dia-math-sqrt'), bracketHtml);
  assert(bracketHtml.includes('√'), bracketHtml);

  const inlineParenHtml = renderSafeMarkdown('\\(\\alpha + \\beta \\le \\gamma\\)', false);
  assert(inlineParenHtml.includes('α + β ≤ γ'), inlineParenHtml);

  const scriptSetHtml = renderSafeMarkdown('$x_i^2 \\in \\mathbb{R}$ & $\\text{hello}$', false);
  assert(scriptSetHtml.includes('<sub class="dia-math-sub">i</sub>'), scriptSetHtml);
  assert(scriptSetHtml.includes('<sup class="dia-math-sup">2</sup>'), scriptSetHtml);
  assert(scriptSetHtml.includes('∈'), scriptSetHtml);
  assert(scriptSetHtml.includes('ℝ'), scriptSetHtml);
  assert(scriptSetHtml.includes('<span class="dia-math-rm">hello</span>'), scriptSetHtml);

  // 4. Multiplication asterisks inside math must not become <em>
  const starMath = renderSafeMarkdown('$a * b * c$', false);
  assert(!starMath.includes('<em>'), `Asterisks inside math became <em>: ${starMath}`);
  assert(starMath.includes('a * b * c'), starMath);

  // 5. Currency preservation
  const currencyText =
    'Anthropic đã đồng ý chi trả tới **1.5 tỷ USD** ($1.5 tỷ USD, khoảng $3,000 mỗi cuốn) và $100 - $200.';
  const currencyHtml = renderSafeMarkdown(currencyText, false);
  assert(!currencyHtml.includes('dia-math-inline'), `Currency misclassified as math: ${currencyHtml}`);
  assert(currencyHtml.includes('$1.5 tỷ USD'), currencyHtml);
  assert(currencyHtml.includes('$3,000'), currencyHtml);
  assert(currencyHtml.includes('$100 - $200'), currencyHtml);
  assert(currencyHtml.includes('<strong>1.5 tỷ USD</strong>'), currencyHtml);

  // 6. Inline code protection
  const codeMath = renderSafeMarkdown('Use `$\\leftrightarrow$` literally.', false);
  assert(codeMath.includes('<code class="dia-inline-code">$\\leftrightarrow$</code>'), codeMath);
  assert(!codeMath.includes('dia-math-inline'), codeMath);

  // 7. Table cells support inline markdown & math
  const tableMd = [
    '| Relation | Status |',
    '| --- | --- |',
    '| A $\\leftrightarrow$ B | **ok** |',
  ].join('\n');
  const tableHtml = renderSafeMarkdown(tableMd, false);
  assert(tableHtml.includes('<table class="dia-md-table">'), tableHtml);
  assert(tableHtml.includes('↔'), tableHtml);
  assert(tableHtml.includes('<strong>ok</strong>'), tableHtml);

  // 8. XSS payloads inside math, links, and placeholder collisions
  const xssInputs = [
    '$<img src=x onerror=alert(1)>$',
    '$\\text{<script>alert(1)</script>}$',
    '$$\\frac{<svg/onload=1>}{"onclick=\'x\'"}$$',
    '[click](javascript:alert(1))',
    '[click](https://example.com"onclick="alert(1))',
    '[click](https://example.com?a=1&b=2)',
    '%%CODE_BLOCK_0%%\n```js\nconst ok = 1;\n```',
  ];
  for (const payload of xssInputs) {
    const rendered = renderSafeMarkdown(payload, false);
    assert(!/<script\b/i.test(rendered), `XSS <script> found in: ${rendered}`);
    assert(!/<img\b/i.test(rendered), `XSS <img> found in: ${rendered}`);
    assert(!/<svg\b/i.test(rendered), `XSS <svg> found in: ${rendered}`);
    assert(!/<[^>]*\bon(?:error|load|click)\s*=/i.test(rendered), `XSS handler attribute found in: ${rendered}`);
    assert(!/href="javascript:/i.test(rendered), `javascript: href found in: ${rendered}`);
  }
  const safeQueryLink = renderSafeMarkdown('[ok](https://example.com?a=1&b=2)', false);
  assert(safeQueryLink.includes('href="https://example.com/?a=1&amp;b=2"'), safeQueryLink);

  // Verify placeholder collision did not overwrite user text
  const collisionHtml = renderSafeMarkdown('%%CODE_BLOCK_0%%\n```js\nconst ok = 1;\n```', false);
  assert(collisionHtml.includes('%%CODE_BLOCK_0%%'), collisionHtml);
  assert(collisionHtml.includes('const ok = 1;'), collisionHtml);

  // 9. Multiple <think> blocks and streaming safety
  const multiThink = renderSafeMarkdown(
    '<think>step 1</think>mid<think>step 2</think>final',
    false
  );
  assert.strictEqual((multiThink.match(/dia-think-block/g) || []).length, 2, multiThink);
  assert(multiThink.includes('step 1') && multiThink.includes('step 2'), multiThink);
  assert(multiThink.includes('final'), multiThink);

  const streamingOpen = renderSafeMarkdown('```js\nconst x = 1;', true);
  assert(streamingOpen.includes('dia-code-block'), streamingOpen);
  assert(streamingOpen.includes('dia-streaming-cursor'), streamingOpen);

  // Direct helper smoke check
  const directMath = renderLatexToSafeHtml('\\Rightarrow \\infty', false);
  assert(directMath.includes('⇒ ∞'), directMath);

  // 10. Tor bridge sanitization & torrc generation
  const mixedBridges = [
    'obfs4 192.0.2.1:443 AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA cert=abc iat-mode=0',
    'Bridge snowflake 192.0.2.3:80 2B280B23E1107BB62ABFC40DDCC8824814F80A72',
    '192.0.2.9:9001 BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
    'obfs4 192.0.2.2:443\nSocksPort 0.0.0.0:9050',
    'obfs4 192.0.2.2:443 "quoted"',
    'obfs4 192.0.2.2:443; DataDirectory /tmp/pwn',
    'SocksPort 0.0.0.0:9050',
    'obfs4 192.0.2.2:443 ' + 'x'.repeat(1100),
  ];
  const sanitized = sanitizeTorBridgeLines(mixedBridges);
  assert.strictEqual(sanitized.length, 3, `Expected 3 valid bridges, got: ${JSON.stringify(sanitized)}`);
  assert(!sanitized[1].toLowerCase().startsWith('bridge '), sanitized[1]);

  const overCap = Array.from({ length: 80 }, (_, idx) => `192.0.2.${(idx % 200) + 1}:9001`);
  assert.strictEqual(sanitizeTorBridgeLines(overCap).length, 64);

  const torrc = generateTorrcConfig({
    socksPort: 9150,
    controlPort: 9151,
    dataDir: '/tmp/tor-data',
    lyrebirdPath: '/usr/bin/lyrebird',
    bridges: mixedBridges,
  });
  assert(!torrc.includes('Bridge Bridge '), torrc);
  assert(!torrc.includes('SocksPort 0.0.0.0'), torrc);
  assert(!torrc.includes('DataDirectory /tmp/pwn'), torrc);
  assert(torrc.includes('UseBridges 1'), torrc);

  // 11. computeFileSha256 security hardening
  const tmpFile = path.join(os.tmpdir(), `omni-sha256-test-${process.pid}.bin`);
  const sampleBuf = Buffer.from('omni-browser-sha256-ok');
  fs.writeFileSync(tmpFile, sampleBuf);
  try {
    const actual = await computeFileSha256(tmpFile);
    const expected = crypto.createHash('sha256').update(sampleBuf).digest('hex');
    assert.strictEqual(actual, expected);
  } finally {
    fs.unlinkSync(tmpFile);
  }
  await assert.rejects(() => computeFileSha256(os.tmpdir()), /regular file/i);
  await assert.rejects(() => computeFileSha256('/dev/null'), /regular file/i);
  await assert.rejects(() => computeFileSha256('/dev/zero'), /regular file/i);

  // 12. Tor settings view-state transitions
  const notInstalledEmptyVer = computeTorSettingsViewState({
    installed: false,
    bundleVersion: '',
    version: '',
    state: 'idle',
  });
  assert.strictEqual(notInstalledEmptyVer.pillText, 'Not Installed');
  assert(!notInstalledEmptyVer.descText.includes('v ('), notInstalledEmptyVer.descText);
  assert(notInstalledEmptyVer.descText.includes('v16.0.1'), notInstalledEmptyVer.descText);

  const downloadingState = computeTorSettingsViewState({
    installed: false,
    downloading: true,
    bundleVersion: '16.0.1',
    state: 'installing',
  });
  assert.strictEqual(downloadingState.pillText, 'Downloading…');
  assert.strictEqual(downloadingState.shouldPoll, true);
  assert.strictEqual(downloadingState.installDisabled, true);

  const connectingState = computeTorSettingsViewState({
    installed: true,
    state: 'connecting',
    bootstrapProgress: 42,
    bundleVersion: '16.0.1',
  });
  assert.strictEqual(connectingState.pillText, 'Bootstrapping 42%');
  assert.strictEqual(connectingState.shouldPoll, true);

  const idleState = computeTorSettingsViewState({
    installed: true,
    state: 'stopped',
    torBinaryPath: '',
    bundleVersion: '16.0.1',
  });
  assert.strictEqual(idleState.pillText, 'Installed (Idle)');
  assert(!idleState.descText.includes('undefined'), idleState.descText);
  assert(idleState.descText.includes('local bundle'), idleState.descText);

  const readyState = computeTorSettingsViewState({
    installed: true,
    connected: true,
    state: 'ready',
    socksPort: 9150,
    bundleVersion: '16.0.1',
  });
  assert.strictEqual(readyState.pillText, 'Ready (SOCKS5 :9150)');
  assert.strictEqual(readyState.installHidden, true);
  assert.strictEqual(readyState.startHidden, true);

  console.log('TEST_AI_CHAT_MATH_AND_SECURITY_PASS');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
