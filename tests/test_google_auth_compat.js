#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const layout = require(path.join(ROOT, 'app/src/spatial_window_layout.js'));
const mainSrc = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(ROOT, 'app/src/web_preload.js'), 'utf8');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test('isGoogleAuthHost matches canonical Google auth/consent endpoints and subdomains', () => {
  const positives = [
    'accounts.google.com',
    'ACCOUNTS.GOOGLE.COM.',
    'o.accounts.google.com',
    'accounts.youtube.com',
    'myaccount.google.com',
    'gds.google.com',
    'consent.google.com',
    'consent.youtube.com',
    'signin.google.com',
    'ogs.google.com',
  ];
  for (const host of positives) {
    assert.strictEqual(layout.isGoogleAuthHost(host), true, `Expected Google auth host: ${host}`);
    assert.strictEqual(layout.isFirstPartyAuthHost(host), true, `Expected first-party auth host: ${host}`);
  }
});

test('isGoogleAuthHost rejects non-auth, lookalike, and .onion hosts', () => {
  const negatives = [
    '',
    'null',
    'www.google.com',
    'mail.google.com',
    'drive.google.com',
    'www.youtube.com',
    'youtube.com',
    'accounts.google.com.evil.com',
    'evilaccounts.google.com',
    'accounts.google.com.onion',
    'onion',
    'login.microsoftonline.com',
  ];
  for (const host of negatives) {
    assert.strictEqual(layout.isGoogleAuthHost(host), false, `Expected NOT Google auth host: ${host}`);
  }
  assert.strictEqual(layout.isFirstPartyAuthHost('login.microsoftonline.com'), true);
  assert.strictEqual(layout.isFirstPartyAuthHost('accounts.google.com.evil.com'), false);
});

test('main.js keeps consistent Chromium UA + GREASE Sec-CH-UA and strips privacy headers on auth surfaces', () => {
  assert.ok(
    mainSrc.includes('const REDUCED_SEC_CH_UA = `"Not;A=Brand";v="8", "Chromium";v="${CHROME_MAJOR_VERSION}"`;'),
    'REDUCED_SEC_CH_UA must match Chromium JS navigator.userAgentData GREASE token'
  );
  assert.ok(
    !mainSrc.includes('"Not:A-Brand"'),
    'Legacy mismatched Not:A-Brand GREASE token must be removed'
  );
  assert.ok(
    mainSrc.includes('if (!isTor && (isFirstPartyAuthHost(topHost) || isGoogleAuthHost(reqHost)))'),
    'onBeforeRequest must bypass tracking-param stripping & adblock on clearnet/private first-party & Google auth hosts'
  );
  assert.ok(
    mainSrc.includes('(isGoogleAuthHost(reqHost) || isGoogleAuthHost(topHost) || isFirstPartyAuthHost(topHost))') &&
      mainSrc.includes("k === 'dnt' || k === 'sec-gpc' || k === 'save-data'"),
    'onBeforeSendHeaders must strip DNT/Sec-GPC/Save-Data on auth surfaces without spoofing non-Chromium UA'
  );
  // Private windows should also get isAuthSurface: true (only exclude Tor)
  const payloadStart = mainSrc.indexOf('const isAuthSurface =');
  assert.ok(payloadStart !== -1, 'isAuthSurface definition must exist');
  const payloadSlice = mainSrc.slice(payloadStart, payloadStart + 260);
  assert.ok(!payloadSlice.includes('!isEphemeral'), 'Private windows must allow isAuthSurface so Google Sign-In works in Private mode');
  assert.ok(payloadSlice.includes('!isTor'), 'Tor mode must remain excluded from clearnet auth surface bypass');
});

test('main.js skips cosmetic CSS/Boosts on auth hosts and enables preload in OAuth popup subframes', () => {
  assert.ok(
    mainSrc.includes('const isAuthHost = isFirstPartyAuthHost(host);') &&
      mainSrc.includes('!isAuthHost &&'),
    'dom-ready must skip COSMETIC_AD_HIDE_CSS and Boosts on first-party auth hosts'
  );
  const subframeMatches = mainSrc.match(/nodeIntegrationInSubFrames:\s*true/g) || [];
  assert.ok(
    subframeMatches.length >= 6,
    `Expected main tabs, Peek, Little Arc, and OAuth popups to enable nodeIntegrationInSubFrames (found ${subframeMatches.length})`
  );
});

test('web_preload.js populates missing window.chrome bindings on auth frames, protects /_/bscframe, and avoids TrustedHTML/Proxy tells', () => {
  assert.ok(
    preloadSrc.includes('function buildChromeAuthRuntimeCompatScript()') &&
      preloadSrc.includes('c.app = {') &&
      preloadSrc.includes('c.csi = function csi()') &&
      preloadSrc.includes('c.loadTimes = function loadTimes()') &&
      preloadSrc.includes('c.runtime = {'),
    'web_preload.js must populate missing standard Chromium window.chrome.{app, csi, loadTimes, runtime} on auth frames'
  );
  assert.ok(
    preloadSrc.includes('if (isAuthSurfaceNow && !chromeAuthRuntimeCompatInjected)'),
    'applyGuestDocumentShields must inject window.chrome compat on both main frame and BotGuard subframes'
  );
  assert.ok(
    preloadSrc.includes('function isFirstPartyAuthSurfaceNow()') &&
      preloadSrc.includes('window.location?.ancestorOrigins'),
    'web_preload.js must synchronously inspect location, ancestorOrigins, and referrer for auth surfaces'
  );
  assert.ok(
    preloadSrc.includes('} else if (!guestPolicy.isTor && isFirstPartyAuthSurfaceNow()) {'),
    'Subframe init must mark guestPolicy.isAuthSurface synchronously before applyGuestDocumentShields runs'
  );
  assert.ok(
    preloadSrc.includes('if (isAuthSurfaceNow && !guestPolicy.hasVaultPasskeysForSite) return;'),
    'setupGuestPasskeyWebAuthnBridge must leave navigator.credentials untouched on auth surfaces without vault passkeys'
  );
  assert.ok(
    preloadSrc.includes("host !== 'accounts.youtube.com'") &&
      preloadSrc.includes("host !== 'consent.youtube.com'"),
    'YouTube main-world ad-pruner must never execute on accounts.youtube.com or consent.youtube.com'
  );
  assert.ok(
    preloadSrc.includes('isFirstPartyAuthSurfaceNow()') &&
      preloadSrc.includes("document.createElementNS(svgNS, 'svg')"),
    'setupGuestDiaInlineWritingBridge must skip auth surfaces and construct SVG with createElementNS (zero TrustedHTML CSP error)'
  );
});

console.log(`\nALL ${passed}/${passed} GOOGLE AUTH COMPATIBILITY TESTS PASSED`);
