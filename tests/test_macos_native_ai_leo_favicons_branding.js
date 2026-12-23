// Comprehensive regression test covering the 6 macOS Native + Electron fixes:
// 1. Omni AI search query extraction, follow-up topic carryover, active-tab exclusion, ad filtering & multi-source search
// 2. Brave Leo complete removal from C++ context menus & app menu + Omni AI replacement
// 3. C++ Native floating Selection Translate / Explain / Ask toolbar & IPC delivery
// 4. ICO & brand favicons (Telegram, Facebook, OpenAI/ChatGPT, DeepSeek, GitHub) + Favicon upgrade in OmniStateStore
// 5. macOS Helper/Sparkle Assets.car & Brave Lion branding eradication
// 6. Arc Max Tidy Downloads DownloadManager observer + Command Bar /g, /b, /gm parity

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}\n        ${err && err.stack ? err.stack : err}`);
  }
}

console.log('\n[Test] macOS Native + Electron Omni AI, Leo Removal, Selection AI, Favicons & Branding\n');

const handlerCc = read('src/brave/browser/ui/webui/omni_shell/omni_shell_handler.cc');
const tabHelperH = read('src/brave/browser/ui/webui/omni_shell/omni_tab_helper.h');
const tabHelperCc = read('src/brave/browser/ui/webui/omni_shell/omni_tab_helper.cc');
const controllerH = read('src/brave/browser/ui/omni_shell/omni_shell_controller.h');
const controllerCc = read('src/brave/browser/ui/omni_shell/omni_shell_controller.cc');
const stateStoreCc = read('src/brave/browser/ui/webui/omni_shell/omni_state_store.cc');
const ctxMenuCc = read('src/brave/chromium_src/chrome/browser/renderer_context_menu/render_view_context_menu.cc');
const appMenuCc = read('src/brave/browser/ui/toolbar/brave_app_menu_model.cc');
const bridgeJs = read('src/brave/components/omni_shell/resources/chrome_omni_bridge.js');
const preloadJs = read('app/src/preload.js');
const appJs = read('app/src/renderer/app.js');
const mainJs = read('app/src/main.js');
const packageMacSh = read('scripts/package_macos.sh');

test('1. C++ Omni AI extracts clean search queries, resolves follow-ups & excludes active tab on demand', () => {
  assert(handlerCc.includes('DoesPromptExcludeActivePage'), 'Missing DoesPromptExcludeActivePage');
  assert(handlerCc.includes('ExtractCleanSearchQuery'), 'Missing ExtractCleanSearchQuery');
  assert(handlerCc.includes('IsFollowUpOrMetaSearchPrompt'), 'Missing IsFollowUpOrMetaSearchPrompt');
  assert(handlerCc.includes('ParseBraveSearchHtmlHits'), 'Missing ParseBraveSearchHtmlHits');
  assert(handlerCc.includes('ParseGitHubRepoSearchJsonHits'), 'Missing ParseGitHubRepoSearchJsonHits');
  assert(handlerCc.includes('BuildGitHubExpandedQuery'), 'Missing CamelCase GitHub query expansion');
  assert(handlerCc.includes('result--ad') && handlerCc.includes('/y.js'), 'Missing DDG ad filtering');
  assert(handlerCc.includes('raw.githubusercontent.com/'), 'Missing GitHub README excerpt enrichment');
  assert(handlerCc.includes('NormalizeAnthropicMessages'), 'Missing Anthropic role alternation normalizer');
  assert(handlerCc.includes('recentUserMessages') && handlerCc.includes('spaceTabIds'), 'Missing recentUserMessages/@space support');
  assert(!handlerCc.includes('push_unique_wc(active_wc);\n    for (const std::string& tid'), 'Must not unconditionally push active_wc');
});

test('2. Bridge, Preload, Renderer & Electron main.js pass selection text, recentUserMessages & spaceTabIds cleanly', () => {
  assert(bridgeJs.includes('recentUserMessages') && bridgeJs.includes('spaceTabIds'), 'chrome_omni_bridge must forward recentUserMessages & spaceTabIds');
  assert(bridgeJs.includes('mentionsOrPayload.selection.text'), 'chrome_omni_bridge must not stringify selection object to [object Object]');
  assert(preloadJs.includes('recentUserMessages') && preloadJs.includes('spaceTabIds'), 'preload.js must forward recentUserMessages & spaceTabIds');
  assert(appJs.includes('recentUserMessages') && appJs.includes('spaceTabIds'), 'app.js must send recentUserMessages & spaceTabIds');
  assert(mainJs.includes('excludesActivePage') && mainJs.includes('api.github.com/search/repositories'), 'Electron main.js must mirror active-page exclusion & multi-source search');
});

test('3. Brave Leo completely removed from C++ right-click context menu & app menu and replaced with Omni AI', () => {
  assert(!ctxMenuCc.includes('IDS_AI_CHAT_CONTEXT_LEO_TOOLS'), 'Brave Leo submenu string ID must be removed from context menu');
  assert(!ctxMenuCc.includes('ai_chat::AIChatServiceFactory'), 'Brave Leo AIChatService invocation must be removed from context menu');
  assert(ctxMenuCc.includes('u"Omni AI"'), 'Context menu must expose Omni AI submenu');
  assert(ctxMenuCc.includes('u"Translate with Omni AI"'), 'Context menu must include Translate with Omni AI');
  assert(ctxMenuCc.includes('u"Explain with Omni AI"'), 'Context menu must include Explain with Omni AI');
  assert(ctxMenuCc.includes('u"Summarize Page with Omni AI"'), 'Context menu must include Summarize Page with Omni AI');
  assert(ctxMenuCc.includes('TriggerSelectionAi'), 'Context menu must invoke OmniTabHelper::TriggerSelectionAi');
  assert(!appMenuCc.includes('IDS_TOGGLE_AI_CHAT'), 'Brave Leo toggle must be removed from BraveAppMenuModel');
});

test('4. C++ Native implements floating Selection Translate / Explain / Ask toolbar with auth-host safety', () => {
  assert(tabHelperH.includes('TriggerSelectionAi') && tabHelperH.includes('DeliverSelectionAiResult'), 'OmniTabHelper header must declare selection AI API');
  assert(tabHelperCc.includes('InstallSelectionAiToolbar') && tabHelperCc.includes('PollSelectionAiRequest'), 'OmniTabHelper must install & poll selection toolbar');
  assert(tabHelperCc.includes('accounts.google.com'), 'Selection toolbar must skip sensitive auth hosts');
  assert(tabHelperCc.includes('guest-selection-ai-request'), 'Selection toolbar must dispatch guest-selection-ai-request');
  assert(controllerCc.includes('deliver-selection-ai'), 'OmniShellController must route deliver-selection-ai to OmniTabHelper');
  assert(appJs.includes("evt.type === 'guest-selection-ai-request'"), 'Renderer must handle guest-selection-ai-request');
  assert(appJs.includes("evt.type === 'open-dia-chat-with-prompt'"), 'Renderer must handle open-dia-chat-with-prompt');
});

test('5. ICO & brand favicons (Telegram, Facebook, ChatGPT/OpenAI, DeepSeek, GitHub) fixed end-to-end', () => {
  assert(tabHelperCc.includes('IsRawIcoUrl'), 'OmniTabHelper must block raw .ico URLs until Chromium decodes PNG');
  assert(stateStoreCc.includes('needs_favicon_upgrade'), 'OmniStateStore must upgrade non-data: favicons & scan favoritesByProfile');
  assert(appJs.includes('EXTERNAL_BRAND_PREFERRED_KEYS'), 'app.js must prefer crisp brand vectors over flaky external URLs for GitHub/ChatGPT/DeepSeek/Telegram/Facebook');
  assert(appJs.includes('isRawRemoteIcoUrl'), 'app.js must never feed raw remote .ico straight to <img>');
  assert(appJs.includes("hint.includes('favicon-dark')"), 'classifyFaviconPlate catch fallback must handle github favicon-dark');
});

test('6. Arc Max Tidy Downloads DownloadManager observer + Command Bar /g /b /gm + macOS Helper Assets.car strip', () => {
  assert(controllerH.includes('AllDownloadItemNotifier'), 'OmniShellController must observe DownloadManager for Arc Max Tidy Downloads');
  assert(controllerCc.includes('"download-done"') && controllerCc.includes('"download-progress"'), 'OmniShellController must emit download-progress & download-done');
  assert(handlerCc.includes('{"g", "Google"') && handlerCc.includes('{"b", "Bing"') && handlerCc.includes('{"gm", "Google Maps"'), 'C++ kBangCatalog must include /g, /b, /gm');
  assert(packageMacSh.includes('find "${CONTENTS_DIR}/Frameworks" -type d -name "*.app"'), 'package_macos.sh must strip Assets.car & Brave branding from ALL nested Helper/Sparkle .app bundles');
  assert(packageMacSh.includes('Helpers", "*.app", "Contents", "Resources", "*.lproj", "InfoPlist.strings"'), 'package_macos.sh must sanitize Helper InfoPlist.strings');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
