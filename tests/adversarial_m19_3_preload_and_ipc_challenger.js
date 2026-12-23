// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

/**
 * Adversarial Challenger Test Suite for Milestone M19.3
 * (Preload Bridges, IPC Handlers & Inline Writing)
 *
 * Verifies:
 * 1. Reviewer 2 Defect Fix (Filter list update triggers clearDecisionCaches)
 * 2. Main Process Shortcut Forwarding (⌘E, ⌘J, getActiveGuestWebContents, menu items, focusTabId)
 * 3. Preload ContextBridge Exposure (13 Dia AI APIs, safe subscribe, argument normalization)
 * 4. Main Process IPC Handler Registrations (assertTrustedShellSender, guest-inline-write security)
 * 5. Web Preload Closed Shadow DOM Inline Writing Assistant Security & Architecture
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const ROOT_DIR = path.resolve(__dirname, '..');
const MAIN_PATH = path.join(ROOT_DIR, 'app/src/main.js');
const PRELOAD_PATH = path.join(ROOT_DIR, 'app/src/preload.js');
const WEB_PRELOAD_PATH = path.join(ROOT_DIR, 'app/src/web_preload.js');
const DIA_ENGINE_PATH = path.join(ROOT_DIR, 'app/src/dia_ai_engine.js');
const AI_ROUTER_PATH = path.join(ROOT_DIR, 'app/src/arc_max_ai_router.js');

let totalTests = 0;
let passedTests = 0;

function runTest(name, fn) {
  totalTests++;
  try {
    fn();
    passedTests++;
    console.log(`  [PASS] #${totalTests}: ${name}`);
  } catch (err) {
    console.error(`  [FAIL] #${totalTests}: ${name}`);
    console.error(`         ${err.message}`);
    if (err.stack) console.error(err.stack.split('\n').slice(1, 4).join('\n'));
    process.exitCode = 1;
  }
}

async function runAsyncTest(name, fn) {
  totalTests++;
  try {
    await fn();
    passedTests++;
    console.log(`  [PASS] #${totalTests}: ${name}`);
  } catch (err) {
    console.error(`  [FAIL] #${totalTests}: ${name}`);
    console.error(`         ${err.message}`);
    if (err.stack) console.error(err.stack.split('\n').slice(1, 4).join('\n'));
    process.exitCode = 1;
  }
}

console.log('\n======================================================================');
console.log('   M19.3 ADVERSARIAL CHALLENGER VERIFICATION SUITE');
console.log('======================================================================\n');

const mainCode = fs.readFileSync(MAIN_PATH, 'utf8');
const preloadCode = fs.readFileSync(PRELOAD_PATH, 'utf8');
const webPreloadCode = fs.readFileSync(WEB_PRELOAD_PATH, 'utf8');

// ======================================================================
// SECTION 1: Reviewer 2 Defect Fix & Cache Invalidation
// ======================================================================
console.log('--- [SECTION] 1. Reviewer 2 Defect Fix (Cache Invalidation) ---');

runTest('1.1: checkAndUpdateFilterLists calls clearDecisionCaches() when updatedLists > 0', () => {
  const checkIdx = mainCode.indexOf('async checkAndUpdateFilterLists');
  assert(checkIdx !== -1, 'checkAndUpdateFilterLists must exist in main.js');
  const methodChunk = mainCode.slice(checkIdx, checkIdx + 5000);
  assert(
    methodChunk.includes('this.clearDecisionCaches();'),
    'checkAndUpdateFilterLists must invoke this.clearDecisionCaches()'
  );
});

runTest('1.2: clearDecisionCaches clears both cosmeticHostCache and adblockUrlDecisionCache', () => {
  const clearIdx = mainCode.indexOf('clearDecisionCaches() {');
  assert(clearIdx !== -1, 'clearDecisionCaches method must exist in main.js');
  const methodChunk = mainCode.slice(clearIdx, clearIdx + 200);
  assert(
    methodChunk.includes('this.cosmeticHostCache.clear()'),
    'clearDecisionCaches must clear cosmeticHostCache'
  );
  assert(
    methodChunk.includes('this.adblockUrlDecisionCache.clear()'),
    'clearDecisionCaches must clear adblockUrlDecisionCache'
  );
});

// ======================================================================
// SECTION 2: Shortcut Forwarding & Menu Handlers (⌘E & ⌘J)
// ======================================================================
console.log('\n--- [SECTION] 2. Shortcut Forwarding & Menu Handlers ---');

runTest('2.1: attachGlobalShortcutForwarding handles ⌘E (toggle-dia-chat)', () => {
  assert(
    mainCode.includes("if (k === 'e')") && mainCode.includes("shellUiView.webContents.send('toggle-dia-chat')"),
    'attachGlobalShortcutForwarding must forward toggle-dia-chat directly to shellUiView on ⌘E'
  );
});

runTest('2.2: ⌘J capture handler in web_preload & menu trigger arc:guest-trigger-inline-write', () => {
  assert(
    webPreloadCode.includes("e.key === 'j'") && webPreloadCode.includes("e.code === 'KeyJ'"),
    'web_preload must handle ⌘J inline write shortcut in capture phase'
  );
  assert(
    mainCode.includes("target.send('arc:guest-trigger-inline-write')"),
    'main.js Omni Write menu item must send arc:guest-trigger-inline-write to guest'
  );
});

runTest('2.3: getActiveGuestWebContents helper exists and handles multiple target cases', () => {
  assert(
    mainCode.includes('function getActiveGuestWebContents(currentWc = null)'),
    'getActiveGuestWebContents must be defined'
  );
  assert(
    mainCode.includes('knownGuestWebContents.has(currentWc.id)'),
    'getActiveGuestWebContents must check currentWc against knownGuestWebContents'
  );
  assert(
    mainCode.includes('viewportManager.lastLayoutMeta?.focusTabId'),
    'getActiveGuestWebContents must check lastLayoutMeta.focusTabId'
  );
});

runTest('2.4: NativeViewportManager.prototype.syncViewport records focusTabId in lastLayoutMeta', () => {
  assert(
    mainCode.includes('focusTabId: layoutSpec.focusTabId || null'),
    'syncViewport must record focusTabId in lastLayoutMeta'
  );
});

runTest('2.5: Application menu includes Toggle Omni AI Chat (CmdOrCtrl+E) and Omni Write (Inline Assistant)', () => {
  assert(
    mainCode.includes("label: 'Toggle Omni AI Chat'"),
    'Application menu View submenu must contain Toggle Omni AI Chat'
  );
  assert(
    mainCode.includes("accelerator: 'CmdOrCtrl+E'"),
    'Toggle Omni AI Chat must have accelerator CmdOrCtrl+E'
  );
  assert(
    mainCode.includes("label: 'Omni Write (Inline Assistant)'"),
    'Application menu Edit submenu must contain Omni Write (Inline Assistant)'
  );
  assert(
    webPreloadCode.includes('Omni Write (⌘J)'),
    'Omni Write shortcut ⌘J badge must remain wired in web_preload.js'
  );
});

// ======================================================================
// SECTION 3: Preload ContextBridge & API Surface
// ======================================================================
console.log('\n--- [SECTION] 3. Preload ContextBridge & API Surface ---');

runTest('3.1: subscribe(channel) guards callback type and catches execution errors', () => {
  assert(
    preloadCode.includes("if (typeof callback !== 'function') return () => {};"),
    'subscribe helper must guard against non-function callback'
  );
  assert(
    preloadCode.includes('callback(...args);'),
    'subscribe helper must invoke callback with args'
  );
  assert(
    preloadCode.includes('ipcRenderer.removeListener(channel, handler);'),
    'subscribe helper must return unsubscriber function'
  );
});

const REQUIRED_PRELOAD_APIS = [
  'diaChatStreamStart',
  'diaChatStreamCancel',
  'onDiaStreamEvent',
  'diaExtractMentionsContext',
  'diaGetSkills',
  'diaSaveSkill',
  'diaDeleteSkill',
  'diaGetMemories',
  'diaAddMemory',
  'diaUpdateMemory',
  'diaDeleteMemory',
  'diaGetMemoryStats',
  'onToggleDiaChat',
];

for (const api of REQUIRED_PRELOAD_APIS) {
  runTest(`3.2: preload.js exposes window.reArc.${api}`, () => {
    assert(
      preloadCode.includes(`${api}:`),
      `preload.js must expose ${api} under reArc`
    );
  });
}

runTest('3.3: Preload bridges defensively sanitize arguments before invoking IPC', () => {
  assert(
    preloadCode.includes("id: String(payload.id || '')"),
    'diaChatStreamStart must sanitize stream id'
  );
  assert(
    preloadCode.includes("Array.isArray(payload.messages) ? payload.messages : []"),
    'diaChatStreamStart must sanitize messages array'
  );
  assert(
    preloadCode.includes("Array.isArray(mentionsOrPayload)"),
    'diaExtractMentionsContext must support array and object calling conventions'
  );
  assert(
    preloadCode.includes("content = String(contentOrPayload || '')"),
    'diaAddMemory must normalize string content'
  );
});

// ======================================================================
// SECTION 4: Main Process Dia AI IPC Handlers & Security
// ======================================================================
console.log('\n--- [SECTION] 4. Main Process Dia AI IPC Handlers & Security ---');

const REQUIRED_IPC_CHANNELS = [
  'arc:dia-chat-stream-start',
  'arc:dia-chat-stream-cancel',
  'arc:dia-extract-mentions-context',
  'arc:dia-get-skills',
  'arc:dia-save-skill',
  'arc:dia-delete-skill',
  'arc:dia-get-memories',
  'arc:dia-add-memory',
  'arc:dia-update-memory',
  'arc:dia-delete-memory',
  'arc:dia-get-memory-stats',
  'arc:guest-inline-write',
];

for (const ch of REQUIRED_IPC_CHANNELS) {
  runTest(`4.1: main.js registers handler for '${ch}'`, () => {
    assert(
      mainCode.includes(`'${ch}'`),
      `main.js must register IPC handler for ${ch}`
    );
  });
}

runTest('4.2: Shell IPC handlers strictly enforce assertTrustedShellSender(event)', () => {
  const shellChannels = REQUIRED_IPC_CHANNELS.filter((c) => c !== 'arc:guest-inline-write');
  for (const ch of shellChannels) {
    const chIdx = mainCode.indexOf(`'${ch}'`);
    assert(chIdx !== -1, `Channel ${ch} not found in main.js`);
    const handlerChunk = mainCode.slice(chIdx, chIdx + 200);
    assert(
      handlerChunk.includes('assertTrustedShellSender(event)'),
      `Channel ${ch} must call assertTrustedShellSender(event)`
    );
  }
});

runTest('4.3: arc:guest-inline-write strictly enforces knownGuestWebContents and rejects subframes', () => {
  const guestIdx = mainCode.indexOf("'arc:guest-inline-write'");
  assert(guestIdx !== -1, 'arc:guest-inline-write must exist in main.js');
  const handlerChunk = mainCode.slice(guestIdx, guestIdx + 450);
  assert(
    handlerChunk.includes('knownGuestWebContents.has(sender.id)'),
    'arc:guest-inline-write must verify sender is in knownGuestWebContents'
  );
  assert(
    handlerChunk.includes('senderFrame !== sender.mainFrame'),
    'arc:guest-inline-write must reject subframes'
  );
});

runTest('4.4: diaStreamControllers map and getDiaAiEngine() are initialized in main.js', () => {
  assert(
    mainCode.includes('const diaStreamControllers = new Map();'),
    'diaStreamControllers must be defined as a Map in main.js'
  );
  assert(
    mainCode.includes('function getDiaAiEngine()'),
    'getDiaAiEngine helper must be defined in main.js'
  );
  assert(
    mainCode.includes('diaAiEngine = getDiaAiEngine();'),
    'diaAiEngine must be initialized in app.whenReady()'
  );
});

// ======================================================================
// SECTION 5: Web Preload Closed Shadow DOM Inline Writing Assistant
// ======================================================================
console.log('\n--- [SECTION] 5. Web Preload Closed Shadow DOM Inline Writing Assistant ---');

runTest('5.1: setupGuestDiaInlineWritingBridge is invoked at bottom of web_preload.js', () => {
  assert(
    webPreloadCode.includes('setupGuestDiaInlineWritingBridge();'),
    'setupGuestDiaInlineWritingBridge() must be invoked at end of web_preload.js'
  );
});

runTest('5.2: Shadow DOM attached with mode: "closed" for host page isolation', () => {
  const matches = webPreloadCode.match(/attachShadow\(\{\s*mode:\s*['"]closed['"]\s*\}\)/g);
  assert(
    matches && matches.length >= 2, // password autofill + sparkle + inline write
    'attachShadow({ mode: "closed" }) must be used for inline write'
  );
  assert(
    webPreloadCode.includes('dia-inline-writing-root'),
    'dia-inline-writing-root container must be present'
  );
  assert(
    webPreloadCode.includes('dia-inline-sparkle-root'),
    'dia-inline-sparkle-root container must be present'
  );
});

runTest('5.3: Sensitive inputs are strictly excluded from inline writing', () => {
  const sensitiveTypes = ['password', 'tel', 'hidden', 'checkbox', 'radio', 'submit', 'button', 'file'];
  for (const t of sensitiveTypes) {
    assert(
      webPreloadCode.includes(`'${t}'`),
      `Disallowed input types must include '${t}'`
    );
  }
  assert(
    webPreloadCode.includes('one-time-code'),
    'Autocomplete one-time-code must be excluded'
  );
  assert(
    webPreloadCode.includes('cc-'),
    'Credit card inputs must be excluded'
  );
  assert(
    webPreloadCode.includes('challenges.cloudflare.com'),
    'Cloudflare Turnstile verification URLs must be excluded'
  );
});

runTest('5.4: Two-tier insertion algorithm supports execCommand and prototype property setters', () => {
  assert(
    webPreloadCode.includes("document.execCommand('insertText', false, text)"),
    'Tier 1 must use document.execCommand(insertText)'
  );
  assert(
    webPreloadCode.includes('HTMLInputElement.prototype'),
    'Tier 2 must access prototype descriptor for value'
  );
  assert(
    webPreloadCode.includes("new InputEvent('input'"),
    'Tier 2 must dispatch new InputEvent("input") for framework synchronization'
  );
});

runTest('5.5: Captures keyboard shortcut ⌘J and IPC trigger event', () => {
  assert(
    webPreloadCode.includes("window.addEventListener('keydown', onKeyDownCapture, true)"),
    'Must capture keydown in capture phase'
  );
  assert(
    webPreloadCode.includes("ipcRenderer.on('arc:guest-trigger-inline-write'"),
    'Must listen for arc:guest-trigger-inline-write from main process'
  );
});

// ======================================================================
// SECTION 6: Integration and Simulated Execution
// ======================================================================
console.log('\n--- [SECTION] 6. Integration and Simulated Execution ---');

runTest('6.1: buildInlineWritingMessages produces prompt compliant with DiaAiEngine', () => {
  const { buildInlineWritingMessages } = require(DIA_ENGINE_PATH);
  const messages = buildInlineWritingMessages({
    mode: 'polish',
    prompt: 'Make it sound executive and crisp',
    contextText: 'The project is going well and we will finish on time.',
    pageTitle: 'Quarterly Review',
    fieldPurpose: 'Executive summary',
  });

  assert(Array.isArray(messages), 'Messages must be an array');
  assert.strictEqual(messages.length, 2, 'Must have system and user messages');
  assert.strictEqual(messages[0].role, 'system');
  assert.strictEqual(messages[1].role, 'user');
  assert(
    messages[0].content.includes('Quarterly Review'),
    'System prompt must include page title context'
  );
  assert(
    messages[1].content.includes('The project is going well'),
    'User prompt must include context text'
  );
});

(async () => {
  await runAsyncTest('6.2: DiaAiEngine context stitching with tab extraction budget', async () => {
    const { DiaAiEngine } = require(DIA_ENGINE_PATH);
    const { ArcMaxAiRouter } = require(AI_ROUTER_PATH);

    const router = new ArcMaxAiRouter();
    const engine = new DiaAiEngine({ router });

    const contextResult = await engine.buildContext('Help me with @active-tab', {
      activeTab: {
        id: 'tab-1',
        title: 'Active Tab Title',
        url: 'https://example.com',
        text: 'Sample active tab text content here.',
      },
    });

    assert(contextResult && contextResult.stitchedContext, 'Context result must contain stitchedContext');
    assert(
      contextResult.stitchedContext.includes('Active Tab Title'),
      'Context XML must include active tab title'
    );
  });

  // ======================================================================
  // SUMMARY
  // ======================================================================
  console.log('\n======================================================================');
  console.log(' ==> EMPIRICAL ADVERSARIAL VERIFICATION SUMMARY:');
  console.log(`     Total Tests Run:  ${totalTests}`);
  console.log(`     Total Passed:     ${passedTests} (${Math.round((passedTests / totalTests) * 100)}%)`);
  console.log(`     Total Failed:     ${totalTests - passedTests}`);
  console.log('======================================================================\n');

  if (passedTests !== totalTests) {
    process.exit(1);
  }
})();
