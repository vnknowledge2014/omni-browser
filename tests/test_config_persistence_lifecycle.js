#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const appJs = read('app/src/renderer/app.js');
const stagedAppJs = read('src/brave/components/omni_shell/resources/staged/app.js');
const stylesCss = read('app/src/renderer/styles.css');
const stagedStylesCss = read('src/brave/components/omni_shell/resources/staged/styles.css');
const mainJs = read('app/src/main.js');
const tabHelperH = read('src/brave/browser/ui/webui/omni_shell/omni_tab_helper.h');
const tabHelperCc = read('src/brave/browser/ui/webui/omni_shell/omni_tab_helper.cc');
const controllerH = read('src/brave/browser/ui/omni_shell/omni_shell_controller.h');
const controllerCc = read('src/brave/browser/ui/omni_shell/omni_shell_controller.cc');
const handlerCc = read('src/brave/browser/ui/webui/omni_shell/omni_shell_handler.cc');

let passed = 0;
const asyncTests = [];
function test(name, fn) {
  asyncTests.push({ name, fn });
}

function extractFunction(src, name) {
  const marker = `function ${name}(`;
  const alt = `async function ${name}(`;
  let idx = src.indexOf(alt);
  if (idx === -1) idx = src.indexOf(marker);
  assert.notStrictEqual(idx, -1, `Could not find ${name}`);
  const parenStart = src.indexOf('(', idx);
  let pDepth = 0;
  let parenEnd = -1;
  for (let i = parenStart; i < src.length; i += 1) {
    if (src[i] === '(') pDepth += 1;
    else if (src[i] === ')') {
      pDepth -= 1;
      if (pDepth === 0) {
        parenEnd = i;
        break;
      }
    }
  }
  assert.notStrictEqual(parenEnd, -1, `Unbalanced parens in ${name}`);
  const braceStart = src.indexOf('{', parenEnd + 1);
  let depth = 0;
  for (let i = braceStart; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(idx, i + 1);
    }
  }
  throw new Error(`Unbalanced braces in ${name}`);
}

test('Staged WebUI files match app/src/renderer exactly', () => {
  assert.strictEqual(appJs, stagedAppJs, 'staged app.js out of sync');
  assert.strictEqual(stylesCss, stagedStylesCss, 'staged styles.css out of sync');
});

test('CSS defines mute badge styling and SVG hygiene', () => {
  assert(stylesCss.includes('.tab-mute-badge svg'), 'missing .tab-mute-badge svg rule');
  assert(stylesCss.includes('.tab-mute-badge {'), 'missing .tab-mute-badge rule');
  assert(stylesCss.includes('.tab-mute-badge[hidden]'), 'missing .tab-mute-badge[hidden] rule');
});

test('VM: hydrateSavedTabRuntimeMeta hydrates muted/readerMode/mobileLite/hibernated without sleeping active split pane', () => {
  const code = `
    ${extractFunction(appJs, 'collectAllTabsInAppState')}
    ${extractFunction(appJs, 'hydrateSavedTabRuntimeMeta')}
    hydrateSavedTabRuntimeMeta(['t_active']);
  `;
  const ctx = {
    appState: {
      spaces: [
        {
          id: 'sp1',
          today: [
            { id: 't_active', muted: true, readerMode: true, mobileLite: false, hibernated: true },
            { id: 't_bg', muted: true, readerMode: false, mobileLite: true, hibernated: true },
          ],
          pinned: [
            {
              type: 'folder',
              id: 'f1',
              children: [{ type: 'tab', id: 't_pin', muted: true, hibernated: true }],
            },
            {
              type: 'split',
              id: 's1',
              panes: [{ id: 't_split', readerMode: true }],
            },
          ],
        },
      ],
      favoritesByProfile: {
        work: [{ id: 't_fav', muted: true, mobileLite: true, hibernated: true }],
      },
    },
    liveTabMeta: new Map(),
    hibernatedTabIds: new Set(),
    Set,
    Map,
    Array,
    Object,
    Boolean,
  };
  vm.runInNewContext(code, ctx);
  assert.strictEqual(ctx.liveTabMeta.get('t_active').isMuted, true);
  assert.strictEqual(ctx.liveTabMeta.get('t_active').readerMode, true);
  assert.strictEqual(ctx.liveTabMeta.get('t_active').mobileLite, false);
  assert.strictEqual(ctx.hibernatedTabIds.has('t_active'), false, 'active split pane must not stay hibernated');
  assert.strictEqual(ctx.appState.spaces[0].today[0].hibernated, false);
  assert.strictEqual(ctx.hibernatedTabIds.has('t_bg'), true);
  assert.strictEqual(ctx.liveTabMeta.get('t_bg').mobileLite, true);
  assert.strictEqual(ctx.hibernatedTabIds.has('t_pin'), true);
  assert.strictEqual(ctx.liveTabMeta.get('t_pin').isMuted, true);
  assert.strictEqual(ctx.liveTabMeta.get('t_split').readerMode, true);
  assert.strictEqual(ctx.hibernatedTabIds.has('t_fav'), true);
  assert.strictEqual(ctx.liveTabMeta.get('t_fav').mobileLite, true);
});

test('VM: setTabMutedState persists tab.muted, updates liveTabMeta/audibleTabs, and flushes immediately', async () => {
  const calls = { mute: 0, save: 0, flush: 0, dom: 0, audio: 0 };
  const tab = { id: 't1', muted: false };
  const ctx = {
    api: {
      tabAction: async (req) => {
        calls.mute += 1;
        assert.strictEqual(req.action, 'mute');
        assert.strictEqual(req.value, true);
        return { ok: true, isMuted: true };
      },
    },
    getActiveSpace: () => ({ id: 'sp1' }),
    findTabAcrossSpace: () => ({ tab }),
    findTabAnywhereInState: () => ({ tab }),
    audibleTabs: new Map([['t1', { title: 'Video', muted: false }]]),
    updateTabLiveMeta: (tid, patch) => {
      ctx.lastMeta = { tid, patch };
    },
    updateTabRowDomInPlace: () => {
      calls.dom += 1;
    },
    renderAudioMiniPlayer: () => {
      calls.audio += 1;
    },
    scheduleSave: () => {
      calls.save += 1;
    },
    flushPendingSave: () => {
      calls.flush += 1;
    },
    Boolean,
  };
  const fnCode = extractFunction(appJs, 'setTabMutedState');
  vm.runInNewContext(`${fnCode}\nthis.run = () => setTabMutedState('t1', true);`, ctx);
  const result = await ctx.run();
  assert.strictEqual(result, true);
  assert.strictEqual(tab.muted, true);
  assert.strictEqual(ctx.audibleTabs.get('t1').muted, true);
  assert.strictEqual(ctx.lastMeta.patch.isMuted, true);
  assert.strictEqual(calls.mute, 1);
  assert.strictEqual(calls.save, 1);
  assert.strictEqual(calls.flush, 1);
  assert.strictEqual(calls.dom, 1);
  assert.strictEqual(calls.audio, 1);
});

test('app.js wires persistence across paneSpecs, mute, hibernate, reader/mobile, optimizer, diaOpen, sidebar, toolbar', () => {
  assert(appJs.includes('muted: Boolean(found?.tab?.muted),'), 'paneSpecs missing muted');
  assert(appJs.includes('readerMode: Boolean(found?.tab?.readerMode),'), 'paneSpecs missing readerMode');
  assert(appJs.includes('mobileLite: Boolean(found?.tab?.mobileLite),'), 'paneSpecs missing mobileLite');
  assert(appJs.includes('hydratedBackendTabIds.add(id)'), 'syncViewport must record hydrated tabs');
  assert(appJs.includes("volumeOff:"), 'UI_ICONS missing volumeOff');
  assert(appJs.includes("muteBadge.className = 'tab-mute-badge';"), 'missing muteBadge creation');
  assert(appJs.includes('await setTabMutedState(tabId, !Boolean(info.muted));'), 'btnAudioMute must persist via setTabMutedState');
  assert(appJs.includes('await setTabMutedState(tid, nextMuted, { persist: false });'), 'ctx-mute-tab must use setTabMutedState');
  assert(appJs.includes('if (found?.tab) found.tab.hibernated = true;'), 'ctx-hibernate must persist tab.hibernated');
  assert(appJs.includes('found.tab.readerMode = isReaderOn;'), 'toggleActiveReaderMode must persist readerMode');
  assert(appJs.includes('found.tab.mobileLite = isMobileOn;'), 'toggleActiveMobileLiteMode must persist mobileLite');
  assert(appJs.includes('if (entry.tab.hibernated) {\n      entry.tab.hibernated = false;\n      scheduleSave();\n    }'), 'activateTab must clear persisted hibernated flag');
  assert(appJs.includes("!isHydrated && found.tab.muted === true && evt.isMuted === false && !evt.muteExplicit"), 'onTabEvent must guard pre-hydration mute false');
  assert(appJs.includes('if (evt.muteExplicit && mutePersistedChanged) {\n            flushPendingSave();\n          }'), 'onTabEvent must flush explicit mute');
  assert(appJs.includes("['auto', 'eco', 'balanced', 'performance'].includes(savedOptMode)"), 'init must push saved optimizerMode');
  assert(appJs.includes("toggleDiaChatPanel(true, { skipPersist: true });"), 'init must restore diaOpen');
  assert(appJs.includes("localStorage.setItem('re_arc_dia_open', shouldOpen ? 'true' : 'false');"), 'toggleDiaChatPanel must persist diaOpen');
  assert(appJs.includes('hydrateSavedTabRuntimeMeta(splitTabIds);'), 'init must hydrate saved tab meta before render');
});

test('Native Brave C++ separates reader_mode_, hydrates prefs before tab announcement, clears on discard/close, and persists optimizer/bubble mute', () => {
  assert(tabHelperH.includes('void SetReaderMode(bool enabled);'), 'OmniTabHelper missing SetReaderMode decl');
  assert(tabHelperH.includes('bool reader_mode_ = false;'), 'OmniTabHelper missing reader_mode_');
  assert(tabHelperH.includes('void EmitTabState();') && tabHelperH.indexOf('void EmitTabState();') < tabHelperH.indexOf('private:'), 'EmitTabState must be public');
  assert(tabHelperCc.includes('void OmniTabHelper::SetReaderMode(bool enabled)'), 'OmniTabHelper missing SetReaderMode impl');
  assert(tabHelperCc.includes('if (reader_mode_) {'), 'ApplyBoostNow must apply reader_mode_ independently');

  assert(controllerH.includes('bool initial_muted = false'), 'EnsureTabForOmniId missing initial_muted');
  assert(controllerH.includes('base::flat_set<std::string> restored_tab_state_ids_;'), 'controller missing restored_tab_state_ids_');
  assert(controllerCc.includes('EnsureTabForOmniId(*tid, target_url, false, req_muted);'), 'SyncViewport must pass req_muted');
  assert(controllerCc.includes('if (!restored_tab_state_ids_.contains(*tid))'), 'SyncViewport must hydrate once per live tab');
  assert(controllerCc.includes('OmniTabHelper::FromWebContents(wc)->SetReaderMode(next);'), 'ToggleReaderMode must use SetReaderMode');
  assert(controllerCc.includes('restored_tab_state_ids_.erase(hid);'), 'HibernateInactiveTabs must clear restored_tab_state_ids_');
  assert(controllerCc.includes('helper->EmitTabState();'), 'controller mute actions must emit tab state');
  assert(controllerCc.includes('#include "chrome/browser/ui/tabs/tab_muted_utils.h"'), 'controller must include tab_muted_utils.h');
  assert(controllerCc.includes('SetTabAudioMuted(wc, true, TabMutedReason::kAudioIndicator,'), 'controller must use SetTabAudioMuted with TabMutedReason::kAudioIndicator');
  assert(!controllerCc.includes('->SetAudioMuted('), 'controller must have zero raw ->SetAudioMuted( calls');

  assert(tabHelperH.includes('void DidUpdateAudioMutingState(bool muted) override;'), 'OmniTabHelper must declare DidUpdateAudioMutingState');
  assert(tabHelperCc.includes('void OmniTabHelper::DidUpdateAudioMutingState(bool muted)'), 'OmniTabHelper must implement DidUpdateAudioMutingState');

  assert(handlerCc.includes('state.Set("optimizerMode", next_mode);'), 'handler must persist optimizerMode');
  assert(handlerCc.includes('evt.Set("muteExplicit", true);'), 'HandleVideoBubble mute must emit muteExplicit state event');
  assert(handlerCc.includes('host->HandleTabAction(mute_req);'), 'HandleVideoBubble must route mute through HandleTabAction');
});

test('Electron main.js hydrates initialMuted/readerMode/mobileLite, persists zoomByHost, and persists optimizerMode', () => {
  assert(mainJs.includes('initialMuted = false'), '_ensureTabEntry missing initialMuted param');
  assert(mainJs.includes('view.webContents.setAudioMuted(true);'), '_ensureTabEntry must mute before loadURL');
  assert(mainJs.includes('if (!entry.restoredTabPrefs)'), 'syncViewport must hydrate prefs once per live entry');
  assert(mainJs.includes('persistedState.settings.zoomByHost = zoomMap;'), 'applyGuestZoom must persist zoomByHost');
  assert(mainJs.includes('persistedState?.settings?.zoomByHost?.[navHost]'), 'did-navigate must restore zoomByHost');
  assert(mainJs.includes('persistedState?.settings?.zoomByHost?.[host]'), 'dom-ready must restore zoomByHost');
  assert(mainJs.includes("wc.send('arc:guest-toggle-reader', true);"), 'dom-ready must reapply readerMode');
  assert(mainJs.includes("wc.send('arc:guest-set-mobile-lite', true);"), 'dom-ready must reapply mobileLite');
  assert(mainJs.includes('persistedState.optimizerMode = normalizedMode;'), 'arc:set-optimizer-mode must persist optimizerMode');
});

(async () => {
  for (const t of asyncTests) {
    await t.fn();
    passed += 1;
    console.log(`PASS: ${t.name}`);
  }
  console.log(`ALL ${passed} PERSISTENCE TESTS PASSED`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
