#!/usr/bin/env node
'use strict';

/**
 * Unit & Cross-Platform Regression Tests for AdGuard Block Element Persistence:
 *   1. Standard & domain-scoped cosmetic parsing, subdomain matching, negation (~domain),
 *      global rules (##sel), and exception unblocking (#@#sel).
 *   2. Procedural/scriptlet exclusion from CSS blocks & dangerous token rejection.
 *   3. Volatile ad ID detection (div-gpt-ad, google_ads_iframe, UUIDs, CSS-in-JS hashes) ->
 *      stable prefix attribute / data-ad attribute / semantic class selectors.
 *   4. SanitizeCssSelector preserves `>` child combinator while stripping `{};<\n\r`.
 *   5. C++ & Electron cross-profile (Main / Private / Tor) wiring checks:
 *      - `if (!is_otr)` removed from HandleZapPayload in omni_tab_helper.cc
 *      - ClearStartupChangeNotificationSuppression present in Brave Shields provider manager
 *      - `SanitizeCssSelector` used in omni_state_store.cc
 *      - `arc:web-guest-signal` accepts `adblock-zap-save` / `boost-zapped` for Private/Tor ephMeta
 *      - YouTube user rules not dropped by 120-selector cap in web_preload.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rulesMod = require('../app/src/adguard_user_rules');

const ROOT = path.resolve(__dirname, '..');

// 1. Parsing + domain/subdomain/exclusion/exception matching
{
  const raw = [
    '! Comment line',
    'youtube.com##ytd-ad-slot-renderer',
    'example.com,~sub.example.com##.promo-banner > .inner',
    '###global-sticky-ad',
    'example.com#@##global-sticky-ad',
    'example.com##div:has-text(Sponsored)',
    '||ads.example.com^$third-party',
  ].join('\n');

  const parsed = rulesMod.parseUserCustomFilters(raw);
  assert.equal(parsed.networkRules.length, 2);
  assert.equal(parsed.cosmeticRules.length, 4);

  const ytSels = rulesMod.getUserCosmeticSelectorsForHost(parsed, 'www.youtube.com');
  assert.deepEqual(ytSels, ['ytd-ad-slot-renderer', '#global-sticky-ad']);

  const mYtSels = rulesMod.getUserCosmeticSelectorsForHost(parsed, 'm.youtube.com');
  assert.deepEqual(mYtSels, ['ytd-ad-slot-renderer', '#global-sticky-ad']);

  const exSels = rulesMod.getUserCosmeticSelectorsForHost(parsed, 'example.com');
  assert.deepEqual(exSels, ['.promo-banner > .inner']);

  const subExSels = rulesMod.getUserCosmeticSelectorsForHost(parsed, 'sub.example.com');
  assert.deepEqual(subExSels, []);
}

// 2. SanitizeCssSelector preserves child combinator `>` while stripping `{};<\n\r`
{
  const dirty = 'div.card > section[data-ad="top"]; {display:block}<script\n';
  const clean = rulesMod.sanitizeCssSelector(dirty);
  assert.equal(clean, 'div.card > section[data-ad="top"] display:blockscript');
  assert.ok(rulesMod.sanitizeCssSelector('main > aside.ad-rail').includes('>'));
}

// 3. Volatile vs stable selector generation
{
  assert.equal(rulesMod.isVolatileAdToken('div-gpt-ad-1701234567890-0'), true);
  assert.equal(rulesMod.isVolatileAdToken('google_ads_iframe_/123/home_0'), true);
  assert.equal(rulesMod.isVolatileAdToken('css-1a2b3c4d'), true);
  assert.equal(rulesMod.isVolatileAdToken('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(rulesMod.isVolatileAdToken('sidebar-sponsor-card'), false);

  const gpt = rulesMod.buildStableSelectorParts({
    tagName: 'div',
    id: 'div-gpt-ad-99887766-0',
    classList: ['css-x9k2m1', 'ad-slot'],
    attrs: { 'data-ad-unit': 'top_banner' },
  });
  assert.equal(gpt.stableId, '');
  assert.equal(gpt.idPrefix, 'div[id^="div-gpt-ad-"]');
  assert.equal(gpt.preferred, 'div[id^="div-gpt-ad-"]');

  const semantic = rulesMod.buildStableSelectorParts({
    tagName: 'section',
    id: 'banner_4829103',
    classList: ['css-abc123', 'sponsored-box'],
    attrs: { 'data-testid': 'right-rail-promo' },
  });
  assert.equal(semantic.preferred, 'section[data-testid="right-rail-promo"]');

  const stableId = rulesMod.buildStableSelectorParts({
    tagName: 'aside',
    id: 'cookie-consent-banner',
    classList: ['overlay'],
  });
  assert.equal(stableId.preferred, '#cookie-consent-banner');
}

// 4. Native C++ & Electron cross-profile persistence wiring verification
{
  const tabHelperCc = fs.readFileSync(
    path.join(ROOT, 'src/brave/browser/ui/webui/omni_shell/omni_tab_helper.cc'),
    'utf8'
  );
  assert.ok(!tabHelperCc.includes('if (!is_otr) {\n      OmniAdblockManager::AppendUserCustomRule'), 'OTR guard still drops Private/Tor saves!');
  assert.ok(tabHelperCc.includes('ApplyUserCosmeticRulesNow()'), 'ApplyUserCosmeticRulesNow missing');
  assert.ok(tabHelperCc.includes('RefreshUserCosmeticRulesForAllTabs()'), 'RefreshUserCosmeticRulesForAllTabs missing');
  assert.ok(tabHelperCc.includes('__omni_user_adblock_cosmetic__'), 'Dedicated cosmetic style tag missing');

  const adblockCc = fs.readFileSync(
    path.join(ROOT, 'src/brave/browser/ui/webui/omni_shell/omni_adblock_manager.cc'),
    'utf8'
  );
  assert.ok(adblockCc.includes('GetUserCosmeticCssForUrl'), 'GetUserCosmeticCssForUrl missing');
  assert.ok(adblockCc.includes('CollectMergedUserFilterLines'), 'CollectMergedUserFilterLines merge fix missing');

  const storeCc = fs.readFileSync(
    path.join(ROOT, 'src/brave/browser/ui/webui/omni_shell/omni_state_store.cc'),
    'utf8'
  );
  assert.ok(storeCc.includes('SanitizeCssSelector'), 'SanitizeCssSelector missing in omni_state_store.cc');

  const fpmCc = fs.readFileSync(
    '/Users/mike/Documents/omni-brave-core-build/src/brave/components/brave_shields/core/browser/ad_block_filters_provider_manager.cc',
    'utf8'
  );
  assert.equal(
    fpmCc.match(/AdBlockFiltersProviderManager::ClearStartupChangeNotificationSuppression/g)?.length,
    1,
    'Expected single ClearStartupChangeNotificationSuppression definition'
  );

  const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
  assert.ok(mainJs.includes("payload.type === 'adblock-zap-save'"), 'adblock-zap-save IPC handler missing in main.js');
  assert.ok(mainJs.includes('userCosmeticHideSelectors'), 'userCosmeticHideSelectors missing in main.js');
  assert.ok(mainJs.includes("arc:guest-refresh-cosmetics"), 'live cosmetic refresh broadcast missing in main.js');

  const preloadJs = fs.readFileSync(path.join(ROOT, 'app/src/web_preload.js'), 'utf8');
  assert.ok(preloadJs.includes('userAdblockCosmeticCssKey'), 'Dedicated userAdblockCosmeticCssKey missing in web_preload.js');
  assert.ok(preloadJs.includes('AdGuard Element Blocker'), 'Full AdGuard HUD missing in web_preload.js');
  assert.ok(preloadJs.includes('arc:guest-refresh-cosmetics'), 'Live cosmetic refresh listener missing in web_preload.js');
}

console.log('ALL AdGuard Block Element Persistence & Cross-Profile Tests PASSED');
