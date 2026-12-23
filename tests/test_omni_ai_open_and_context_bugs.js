'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const engine = require(path.join(ROOT, 'app/src/dia_ai_engine.js'));

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}\n        ${err && err.stack ? err.stack : err}`);
  }
}

async function main() {
  console.log('Running Omni AI Open & Context Regression Suite...');

  await runTest('parseOmniOpenDirectives extracts multiple URLs across lines and strips directives', () => {
    const raw = [
      'Tôi sẽ mở cả 4 trang này trong các tab mới cho bạn ngay bây giờ:',
      '[[OMNI_OPEN:https://libgen.li]]',
      '[[OMNI_OPEN:<https://z-library.biz>]]',
      '[[OMNI_OPEN:annas-archive.mx]]',
      '[[OMNI_OPEN:https://welib.gl/search?q=test.]]',
    ].join('\n');

    const res = engine.parseOmniOpenDirectives(raw);
    assert.strictEqual(res.hadDirectives, true);
    assert.strictEqual(res.truncatedCount, 0);
    assert.deepStrictEqual(res.urls, [
      'https://libgen.li/',
      'https://z-library.biz/',
      'https://annas-archive.mx/',
      'https://welib.gl/search?q=test',
    ]);
    assert(!res.strippedText.includes('OMNI_OPEN'));
    assert(res.strippedText.includes('Tôi sẽ mở cả 4 trang'));
  });

  await runTest('parseOmniOpenDirectives splits comma/space lists, dedupes, caps at 8, and rejects unsafe schemes', () => {
    const raw = [
      '[[OMNI_OPEN:https://a.com, https://b.com libgen.li javascript:alert(1) data:text/html,hi file:///etc/passwd chrome://settings omni://start]]',
      '[[OMNI_OPEN:https://A.com/]]',
      '[[OMNI_OPEN:c.org d.org e.org f.org g.org h.org i.org]]',
    ].join('\n');

    const res = engine.parseOmniOpenDirectives(raw, { maxTabs: 8 });
    assert.strictEqual(res.urls.length, 8);
    assert.strictEqual(res.truncatedCount, 2);
    assert.deepStrictEqual(res.urls, [
      'https://a.com/',
      'https://b.com/',
      'https://libgen.li/',
      'https://c.org/',
      'https://d.org/',
      'https://e.org/',
      'https://f.org/',
      'https://g.org/',
    ]);
  });

  await runTest('formatOmniOpenedSummary renders clickable confirmation markdown for LLM history feedback', () => {
    const single = engine.formatOmniOpenedSummary(['https://libgen.li/']);
    assert.strictEqual(single, '✓ Opened in a new tab: [libgen.li](https://libgen.li/)');

    const multi = engine.formatOmniOpenedSummary([
      'https://libgen.li/',
      'https://z-library.biz/',
      'https://annas-archive.mx/',
    ]);
    assert(multi.startsWith('✓ Opened 3 new tabs: '));
    assert(multi.includes('[libgen.li](https://libgen.li/)'));
    assert(multi.includes('[z-library.biz](https://z-library.biz/)'));
    assert(multi.includes('[annas-archive.mx](https://annas-archive.mx/)'));
  });

  await runTest('dia_ai_engine SYSTEM_GROUNDING_MANDATE & /open skill align on multi-tab OMNI_OPEN syntax', () => {
    assert(engine.SYSTEM_GROUNDING_MANDATE.includes('[[OMNI_OPEN:https://example.com]]'));
    assert(!engine.SYSTEM_GROUNDING_MANDATE.includes('[[OMNI_OPEN:<'));
    assert(engine.SYSTEM_GROUNDING_MANDATE.includes('<context_source type="selection">'));

    const openSkill = engine.BUILTIN_SKILLS.find((s) => s.slug === 'open');
    assert(openSkill);
    assert(openSkill.systemHint.includes('[[OMNI_OPEN:https://example.com]]'));
    assert(!openSkill.systemHint.includes('<https://'));
  });

  await runTest('dia_ai_engine buildStitchedContext prioritizes @selection first without fallback overwrite', async () => {
    const built = await engine.buildStitchedContext('explain @selection', {
      selection: {
        text: 'libgen.li\nz-library.biz\nannas-archive.mx',
        title: "Việc Anna's Archive bị đóng",
        url: 'https://example.com/article',
      },
      activeTab: {
        id: 'tab-other',
        title: 'Trà gừng',
        url: 'https://shop.example/tra-gung',
        text: 'Trang 2 trà gừng giá sỉ',
      },
    });
    assert(built.stitchedContext.includes('type="selection"'));
    assert(built.stitchedContext.includes('libgen.li'));
    assert(!built.stitchedContext.includes('Trà gừng'));
  });

  await runTest('renderer app.js handles multi-tab OMNI_OPEN, pendingSelection persistence, live @active-tab, and floating sidebar retract', () => {
    const appJs = read('app/src/renderer/app.js');
    const stagedAppJs = read('src/brave/components/omni_shell/resources/staged/app.js');
    assert.strictEqual(appJs, stagedAppJs, 'staged app.js must match renderer/app.js identically');

    // Bug 1: multi-tab opening & confirmation appended to assistant history
    assert(appJs.includes('const parsedOpen = parseOmniOpenDirectives(finalContent, { maxTabs: 8 });'));
    assert(appJs.includes('background: i !== 0,'));
    assert(appJs.includes('activate: i === 0,'));
    assert(appJs.includes('formatOmniOpenedSummary(parsedOpen.urls)'));

    // Bug 2: pendingSelection saved, transmitted, and cleaned up with placeholder reset
    assert(appJs.includes('pendingSelection: null'));
    assert(appJs.includes('DEFAULT_DIA_INPUT_PLACEHOLDER'));
    assert(appJs.includes('diaState.pendingSelection = selPayload;'));
    assert(appJs.includes("allMentions.includes('@selection') ? diaState.pendingSelection : null"));
    assert(appJs.includes('selection: effectiveSelection || undefined'));
    assert(appJs.includes('clearDiaPendingSelection({ removeChip: true })'));

    // Bug 3: @active-tab chip stays in sync on tab switch, space switch, and live title/state events
    const contextBarCalls = appJs.match(/if\s*\([^)]*diaState\??\.isOpen[^)]*\)\s*renderDiaContextBar\(\);/g) || [];
    assert(contextBarCalls.length >= 6, `Expected >= 6 live renderDiaContextBar hooks, found ${contextBarCalls.length}`);

    // Bug 4: floating sidebar retracts when interacting with Omni AI panel
    assert(appJs.includes('retractFloatingSidebarFromDiaPanel'));
    assert(appJs.includes("els.diaChatPanel?.addEventListener(\n      'mousemove'"));
    assert(appJs.includes("els.diaChatPanel?.addEventListener(\n      'pointerdown'"));
    assert(appJs.includes("els.diaChatPanel?.addEventListener('focusin'"));
  });

  await runTest('C++ handler, state store, Electron main, and chrome_omni_bridge preserve @selection metadata & multi-tab OMNI_OPEN prompts', () => {
    const handlerH = read('src/brave/browser/ui/webui/omni_shell/omni_shell_handler.h');
    const handlerCc = read('src/brave/browser/ui/webui/omni_shell/omni_shell_handler.cc');
    const stateStoreCc = read('src/brave/browser/ui/webui/omni_shell/omni_state_store.cc');
    const mainJs = read('app/src/main.js');
    const bridgeJs = read('src/brave/components/omni_shell/resources/chrome_omni_bridge.js');

    // Bridge preserves { text, title, url } object
    assert(bridgeJs.includes('title: String(mentionsOrPayload.selection.title'));
    assert(bridgeJs.includes('url: String(mentionsOrPayload.selection.url'));

    // C++ signature & parsing
    assert(handlerH.includes('std::string selection_title,'));
    assert(handlerH.includes('std::string selection_url,'));
    assert(handlerCc.includes('payload.FindDict("selection")'));
    assert(handlerCc.includes('selection_from_different_page'));
    assert(handlerCc.includes('if (!active_wc) {\n      active_wc = host->GetActiveWebContents();'));
    assert(handlerCc.includes('<context_source type=\\"selection\\" title=\\"'));

    // Multi-tab OMNI_OPEN prompt alignment (no misleading <...> brackets)
    assert(handlerCc.includes('[[OMNI_OPEN:https://example.com]]'));
    assert(!handlerCc.includes('[[OMNI_OPEN:<'));
    assert(stateStoreCc.includes('[[OMNI_OPEN:https://example.com]]'));
    assert(!stateStoreCc.includes('[[OMNI_OPEN:<'));

    // Electron main.js cross-page isolation & string/object selection normalization
    assert(mainJs.includes('selectionFromDifferentPage'));
    assert(mainJs.includes('fallbackActiveTabOnEmptySelection: !excludesActivePage && !selectionFromDifferentPage'));
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
