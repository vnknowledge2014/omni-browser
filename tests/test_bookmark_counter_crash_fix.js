'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CHROMIUM_SRC = '/Users/mike/Documents/omni-brave-core-build/src';

const read = (p) => fs.readFileSync(p, 'utf8');

let passed = 0;
let failed = 0;

function runTest(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}\n        ${err && err.stack ? err.stack : err}`);
  }
}

console.log('Running BookmarkCounter / PageMetrics Crash Fix Regression Suite...');

runTest('both git patches exist and are non-empty', () => {
  const chromiumPatch = path.join(ROOT, 'patches/chromium/omni-bookmark-counter-invalidate-weakptrs.patch');
  const bravePatch = path.join(ROOT, 'patches/brave-core/omni-page-metrics-bookmark-guard.patch');
  assert(fs.existsSync(chromiumPatch), 'missing chromium patch');
  assert(fs.existsSync(bravePatch), 'missing brave-core patch');
  const chromiumText = read(chromiumPatch);
  const braveText = read(bravePatch);
  assert(chromiumText.includes('weak_ptr_factory_.InvalidateWeakPtrs();'), 'chromium patch missing InvalidateWeakPtrs');
  assert(braveText.includes('bookmark_count_pending_'), 'brave patch missing bookmark_count_pending_');
});

runTest('bookmark_counter.cc invalidates weak pointers before starting a new wait', () => {
  const cc = read(path.join(CHROMIUM_SRC, 'components/browsing_data/core/counters/bookmark_counter.cc'));
  assert(
    /void BookmarkCounter::Count\(\)\s*\{\s*weak_ptr_factory_\.InvalidateWeakPtrs\(\);/.test(cc),
    'BookmarkCounter::Count() must call weak_ptr_factory_.InvalidateWeakPtrs() before checking loaded()'
  );
});

runTest('page_metrics.{h,cc} guards against overlapping bookmark count restarts', () => {
  const h = read(path.join(CHROMIUM_SRC, 'brave/components/misc_metrics/page_metrics.h'));
  const cc = read(path.join(CHROMIUM_SRC, 'brave/components/misc_metrics/page_metrics.cc'));
  assert(h.includes('bool bookmark_count_pending_ = false;'), 'page_metrics.h missing bookmark_count_pending_');
  assert(
    /if\s*\(!result\s*\|\|\s*!result->Finished\(\)\)\s*\{\s*return;\s*\}\s*bookmark_count_pending_ = false;/.test(cc),
    'OnBookmarkCountResult() must clear bookmark_count_pending_'
  );
  assert(
    /void PageMetrics::ReportBookmarkCount\(\)\s*\{\s*if\s*\(!bookmark_counter_\s*\|\|\s*bookmark_count_pending_\)\s*\{\s*return;\s*\}\s*bookmark_count_pending_ = true;\s*bookmark_counter_->Restart\(\);/.test(cc),
    'ReportBookmarkCount() must guard and set bookmark_count_pending_ before Restart()'
  );
});

runTest('build_native_brave_core_mac.sh wires both patches idempotently', () => {
  const sh = read(path.join(ROOT, 'scripts/build_native_brave_core_mac.sh'));
  assert(sh.includes('omni-page-metrics-bookmark-guard.patch'), 'build script missing brave-core patch hook');
  assert(sh.includes('omni-bookmark-counter-invalidate-weakptrs.patch'), 'build script missing chromium patch hook');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
