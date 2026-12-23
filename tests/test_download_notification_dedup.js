'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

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

function buildRendererDownloadHarness(appJsSource, initialDownloads = []) {
  const startMarker = "if (evt.type === 'download-progress' && els.contextualDownloadPill) {";
  const endMarker = "if (evt.type === 'permission-prompt' && evt.prompt) {";
  const startIdx = appJsSource.indexOf(startMarker);
  const endIdx = appJsSource.indexOf(endMarker, startIdx);
  assert(startIdx !== -1 && endIdx !== -1 && endIdx > startIdx, 'Could not locate download handler block in app.js');

  const block = appJsSource.slice(startIdx, endIdx);
  const toasts = [];
  const scheduledTimeouts = [];
  const clearedTimeouts = [];
  let nextTimerId = 1;

  const els = {
    contextualDownloadPill: { hidden: true },
    downloadPillName: { textContent: '' },
    btnDownloadPause: { hidden: true, innerHTML: '', title: '', setAttribute() {} },
    btnDownloadCancel: { hidden: true },
  };
  const appState = {
    downloads: initialDownloads.map((d) => ({ ...d })),
    arcMax: { enabled: true, tidyDownloads: true },
  };
  const notifiedDownloadDoneKeys = new Set();
  const state = {
    activeDownloadId: '',
    activeDownloadPaused: false,
    lastDownloadSavePath: '',
    lastDownloadMeta: null,
    downloadPillAutoHideTimer: 0,
  };
  const undoBtn = { hidden: true };

  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const factory = new AsyncFunction(
    'evt',
    'els',
    'appState',
    'notifiedDownloadDoneKeys',
    'state',
    'UI_ICONS',
    'api',
    'document',
    'isArcMaxFeatureActive',
    'showToast',
    'setTimeoutFn',
    'clearTimeoutFn',
    `
      let { activeDownloadId, activeDownloadPaused, lastDownloadSavePath, lastDownloadMeta, downloadPillAutoHideTimer } = state;
      const setTimeout = setTimeoutFn;
      const clearTimeout = clearTimeoutFn;
      try {
        ${block}
      } finally {
        state.activeDownloadId = activeDownloadId;
        state.activeDownloadPaused = activeDownloadPaused;
        state.lastDownloadSavePath = lastDownloadSavePath;
        state.lastDownloadMeta = lastDownloadMeta;
        state.downloadPillAutoHideTimer = downloadPillAutoHideTimer;
      }
    `
  );

  const api = {
    tidyDownloadName: async ({ filename }) => {
      await new Promise((r) => setImmediate(r));
      return { ok: true, filename: `Cleaned ${filename}` };
    },
  };

  return {
    els,
    appState,
    toasts,
    scheduledTimeouts,
    clearedTimeouts,
    state,
    handleEvent: (evt) =>
      factory(
        evt,
        els,
        appState,
        notifiedDownloadDoneKeys,
        state,
        { play: 'play', pause: 'pause' },
        api,
        { getElementById: (id) => (id === 'btn-download-undo' ? undoBtn : null) },
        () => true,
        (msg) => toasts.push(msg),
        (fn, ms) => {
          const id = nextTimerId++;
          scheduledTimeouts.push({ id, ms, fn });
          return id;
        },
        (id) => {
          clearedTimeouts.push(id);
        }
      ),
  };
}

(async () => {
  console.log('\n[Test] Download Notification Deduplication & Auto-Hide Contracts\n');

  const controllerH = read('src/brave/browser/ui/omni_shell/omni_shell_controller.h');
  const controllerCc = read('src/brave/browser/ui/omni_shell/omni_shell_controller.cc');
  const appJs = read('app/src/renderer/app.js');
  const stagedJs = read('src/brave/components/omni_shell/resources/staged/app.js');

  await runTest('1. C++ OmniShellController scopes download notifier to main shell & seeds history', () => {
    assert(controllerH.includes('active_download_ids_;'), 'Missing active_download_ids_ in omni_shell_controller.h');
    assert(controllerH.includes('completed_download_ids_;'), 'Missing completed_download_ids_ in omni_shell_controller.h');

    const initSectionStart = controllerCc.indexOf('if (shell_mode_ == ShellMode::kMain) {');
    const initSectionEnd = controllerCc.indexOf('LayoutViews();', initSectionStart);
    assert(initSectionStart !== -1 && initSectionEnd > initSectionStart, 'Missing kMain init block');
    const initBlock = controllerCc.slice(initSectionStart, initSectionEnd);
    assert(initBlock.includes('dm->GetAllDownloads(&existing);'), 'Must seed existing downloads before attaching notifier');
    assert(initBlock.includes('download_notifier_ ='), 'download_notifier_ must be inside kMain block');

    const shutdownIdx = controllerCc.indexOf('void OmniShellController::Shutdown()');
    const shutdownBlock = controllerCc.slice(shutdownIdx, shutdownIdx + 800);
    assert(shutdownBlock.includes('active_download_ids_.clear();'), 'Shutdown must clear active_download_ids_');
  });

  await runTest('2. C++ OnDownloadCreated & OnDownloadUpdated suppress history & duplicate terminal events', () => {
    const createdIdx = controllerCc.indexOf('void OmniShellController::OnDownloadCreated(');
    const updatedIdx = controllerCc.indexOf('void OmniShellController::OnDownloadUpdated(');
    const endIdx = controllerCc.indexOf('}  // namespace omni_shell', updatedIdx);
    const createdBlock = controllerCc.slice(createdIdx, updatedIdx);
    const updatedBlock = controllerCc.slice(updatedIdx, endIdx);

    assert(createdBlock.includes('item->GetState() != download::DownloadItem::IN_PROGRESS'), 'OnDownloadCreated must filter non-in-progress history items');
    assert(createdBlock.includes('active_download_ids_.insert(dl_id);'), 'OnDownloadCreated must track new in-progress download IDs');
    assert(updatedBlock.includes('if (active_download_ids_.erase(dl_id) == 0)'), 'OnDownloadUpdated must require active_download_ids_ membership before download-done');
    assert(updatedBlock.includes('!completed_download_ids_.insert(dl_id).second'), 'OnDownloadUpdated must deduplicate terminal transitions');
  });

  await runTest('3. C++ ShowNativeToast does not fire DOM show-toast when Views toast_widget_ is used', () => {
    const fnStart = controllerCc.indexOf('void OmniShellController::ShowNativeToast(');
    const fnEnd = controllerCc.indexOf('void OmniShellController::ActivateMainWindow(', fnStart);
    const fnBlock = controllerCc.slice(fnStart, fnEnd);
    const fallbackIfIdx = fnBlock.indexOf('browser_view_->GetWidget()->IsClosed()');
    const sendCmdIdx = fnBlock.indexOf('SendOmniCommand("show-toast"');
    assert(fallbackIfIdx !== -1 && sendCmdIdx > fallbackIfIdx, 'SendOmniCommand("show-toast") must only run in missing/closed widget fallback');
    assert(fnBlock.includes('return;\n  }\n  if (!toast_widget_'), 'Fallback branch must return before creating Views toast widget');
  });

  await runTest('4. Renderer WebUI deduplicates download-done synchronously, auto-hides pill & matches staged copy', () => {
    assert.strictEqual(stagedJs, appJs, 'Staged app.js must match app/src/renderer/app.js');
    assert(appJs.includes('const notifiedDownloadDoneKeys = new Set();'), 'Missing notifiedDownloadDoneKeys Set');
    assert(appJs.includes('let downloadPillAutoHideTimer = 0;'), 'Missing downloadPillAutoHideTimer');
    const idxDoneCheck = appJs.indexOf('const alreadyNotified = Boolean(');
    const idxTidyAwait = appJs.indexOf('await api.tidyDownloadName(');
    assert(idxDoneCheck !== -1 && idxTidyAwait > idxDoneCheck, 'Dedup guard must execute synchronously before await api.tidyDownloadName');
  });

  await runTest('5. Behavior: concurrent duplicate download-done events fire showToast once and schedule 8s auto-hide', async () => {
    const h = buildRendererDownloadHarness(appJs);
    await h.handleEvent({
      type: 'download-progress',
      id: 'dl_100',
      filename: 'report_deadbeef1234.pdf',
      savePath: '/tmp/report_deadbeef1234.pdf',
      receivedBytes: 512,
      totalBytes: 1024,
      isPaused: false,
    });
    assert.strictEqual(h.els.contextualDownloadPill.hidden, false);

    // Fire two overlapping download-done events before async tidyDownloadName resolves
    const p1 = h.handleEvent({
      type: 'download-done',
      id: 'dl_100',
      filename: 'report_deadbeef1234.pdf',
      savePath: '/tmp/report_deadbeef1234.pdf',
      totalBytes: 1024,
      state: 'completed',
    });
    const p2 = h.handleEvent({
      type: 'download-done',
      id: 'dl_100',
      filename: 'report_deadbeef1234.pdf',
      savePath: '/tmp/report_deadbeef1234.pdf',
      totalBytes: 1024,
      state: 'completed',
    });
    await Promise.all([p1, p2]);

    assert.strictEqual(h.toasts.length, 1, `Expected 1 toast, got ${h.toasts.length}: ${JSON.stringify(h.toasts)}`);
    assert.strictEqual(h.appState.downloads.length, 1);
    assert.strictEqual(h.scheduledTimeouts.length, 1);
    assert.strictEqual(h.scheduledTimeouts[0].ms, 8000);

    // Auto-hide timer callback hides the pill when no active download is running
    h.scheduledTimeouts[0].fn();
    assert.strictEqual(h.els.contextualDownloadPill.hidden, true);
  });

  await runTest('6. Behavior: historical download already in appState.downloads fires 0 toasts; interrupted->resumed->completed notifies once', async () => {
    const h = buildRendererDownloadHarness(appJs, [{ id: 'dl_old', filename: 'old.zip' }]);
    await h.handleEvent({
      type: 'download-done',
      id: 'dl_old',
      filename: 'old.zip',
      savePath: '/tmp/old.zip',
      totalBytes: 500,
      state: 'completed',
    });
    assert.strictEqual(h.toasts.length, 0, 'Already-recorded download ID must never toast again');

    await h.handleEvent({
      type: 'download-done',
      id: 'dl_retry',
      filename: 'archive.tar.gz',
      savePath: '/tmp/archive.tar.gz',
      totalBytes: 1000,
      state: 'interrupted',
    });
    assert.strictEqual(h.toasts.length, 0);

    // Resuming emits download-progress, clearing prior interrupted key & cancelling auto-hide timer
    await h.handleEvent({
      type: 'download-progress',
      id: 'dl_retry',
      filename: 'archive.tar.gz',
      savePath: '/tmp/archive.tar.gz',
      receivedBytes: 800,
      totalBytes: 1000,
    });
    assert(h.clearedTimeouts.length >= 1, 'download-progress must clear pending auto-hide timer');

    await h.handleEvent({
      type: 'download-done',
      id: 'dl_retry',
      filename: 'archive.tar.gz',
      savePath: '/tmp/archive.tar.gz',
      totalBytes: 1000,
      state: 'completed',
    });
    await h.handleEvent({
      type: 'download-done',
      id: 'dl_retry',
      filename: 'archive.tar.gz',
      savePath: '/tmp/archive.tar.gz',
      totalBytes: 1000,
      state: 'completed',
    });
    assert.strictEqual(h.toasts.length, 1, 'Resumed download completing should toast exactly once');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
