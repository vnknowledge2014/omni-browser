#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

function extractFunctionSource(source, fnName) {
  const sig = `function ${fnName}(`;
  const start = source.indexOf(sig);
  assert.notEqual(start, -1, `Could not find ${sig} in source`);
  const paramOpen = start + sig.length - 1;
  let paramDepth = 0;
  let paramClose = -1;
  for (let i = paramOpen; i < source.length; i += 1) {
    if (source[i] === '(') paramDepth += 1;
    else if (source[i] === ')') {
      paramDepth -= 1;
      if (paramDepth === 0) {
        paramClose = i;
        break;
      }
    }
  }
  assert.notEqual(paramClose, -1, `Could not find closing paren for ${fnName}`);
  const bodyOpen = source.indexOf('{', paramClose + 1);
  assert.notEqual(bodyOpen, -1, `Could not find opening brace for ${fnName}`);
  let depth = 0;
  for (let i = bodyOpen; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  throw new Error(`Unclosed function body for ${fnName}`);
}

function createMockElement() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event) {
      const fns = listeners.get(type) || [];
      for (const fn of fns) fn(event);
    },
  };
}

function createMockEvent(button, targetProps = {}) {
  let defaultPrevented = false;
  let propagationStopped = false;
  const target = {
    isContentEditable: Boolean(targetProps.isContentEditable),
    closest(selector) {
      if (targetProps.closestMatches && targetProps.closestMatches(selector)) {
        return target;
      }
      return null;
    },
  };
  return {
    button,
    target,
    preventDefault() {
      defaultPrevented = true;
    },
    stopPropagation() {
      propagationStopped = true;
    },
    get defaultPrevented() {
      return defaultPrevented;
    },
    get propagationStopped() {
      return propagationStopped;
    },
  };
}

console.log('Running Middle-Click (Scroll-Wheel Click) Tab Close Verification Suite...\n');

const appJs = read('app/src/renderer/app.js');
const stagedAppJs = read('src/brave/components/omni_shell/resources/staged/app.js');
const privateHtml = read('app/src/renderer/omni_private.html');
const stagedPrivateHtml = read('src/brave/components/omni_shell/resources/staged/omni_private.html');
const workspaceHtml = read('app/src/renderer/omni_workspace.html');
const stagedWorkspaceHtml = read('src/brave/components/omni_shell/resources/staged/omni_workspace.html');

test('app.js and staged app.js pass node --check syntax validation', () => {
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'app/src/renderer/app.js')]);
  execFileSync(
    process.execPath,
    ['--check', path.join(ROOT, 'src/brave/components/omni_shell/resources/staged/app.js')]
  );
});

test('app.js and staged app.js wire bindMiddleClickTabClose across all 5 tab surfaces', () => {
  for (const [label, src] of [
    ['app.js', appJs],
    ['staged app.js', stagedAppJs],
  ]) {
    const calls = src.match(/\bbindMiddleClickTabClose\(/g) || [];
    assert.ok(calls.length >= 5, `${label} should invoke bindMiddleClickTabClose on all 5 surfaces`);
    assert.match(
      src,
      /hdr\.append\(dragBtn,\s*titleEl,\s*unsplitBtn,\s*closeBtn\);\s*bindMiddleClickTabClose\(hdr,[\s\S]*?closeOrUnpinTab\(tid\)/,
      `${label} missing middle-click handler on .zen-pane-header`
    );
    assert.match(
      src,
      /bindMiddleClickTabClose\(tile,[\s\S]*?isLiveOrDrifted[\s\S]*?closeOrUnpinTab\(fav\.id\)/,
      `${label} missing middle-click handler on .favorite-tile`
    );
    assert.match(
      src,
      /bindMiddleClickTabClose\(\s*row,[\s\S]*?hideSidebarTabTooltip\(\);\s*closeOrUnpinTab\(tab\.id\);[\s\S]*?shouldIgnore:\s*\(\)\s*=>\s*Boolean\(titleSpan\.isContentEditable\)/,
      `${label} missing middle-click handler on .tab-row`
    );
    assert.match(
      src,
      /bindMiddleClickTabClose\(seg,[\s\S]*?hideSidebarTabTooltip\(\);\s*closeOrUnpinTab\(id\);/,
      `${label} missing middle-click handler on active .joined-split-segment`
    );
    assert.match(
      src,
      /bindMiddleClickTabClose\(seg,[\s\S]*?hideSidebarTabTooltip\(\);\s*closeOrUnpinTab\(pane\.id\);/,
      `${label} missing middle-click handler on pinned .joined-split-segment`
    );
    assert.match(
      src,
      /function closeOrUnpinTab\(tabId,\s*\{\s*forceUnpin = false\s*\}\s*=\s*\{\}\)[\s\S]*?selectedTabIds\.delete\(tabId\)\s*&&\s*typeof syncTabSelectionDom === 'function'/,
      `${label} should remove tabId from selectedTabIds inside closeOrUnpinTab`
    );
  }
});

test('omni_private.html and omni_workspace.html prevent middle mousedown autoscroll and stop auxclick propagation', () => {
  for (const [label, src] of [
    ['omni_private.html', privateHtml],
    ['staged omni_private.html', stagedPrivateHtml],
    ['omni_workspace.html', workspaceHtml],
    ['staged omni_workspace.html', stagedWorkspaceHtml],
  ]) {
    assert.match(
      src,
      /row\.addEventListener\('mousedown',[\s\S]*?e\.button === 1[\s\S]*?input, textarea, select, \[contenteditable="true"\][\s\S]*?e\.preventDefault\(\);/,
      `${label} missing guarded middle mousedown preventDefault`
    );
    assert.match(
      src,
      /row\.addEventListener\('auxclick',[\s\S]*?e\.button === 1[\s\S]*?input, textarea, select, \[contenteditable="true"\][\s\S]*?e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*act\('close-tab',\s*\{\s*tabId:\s*tab\.id\s*\}\);/,
      `${label} missing guarded auxclick close handler`
    );
  }
  const savedEntryStart = workspaceHtml.indexOf('function createSavedEntryRow(');
  assert.notEqual(savedEntryStart, -1);
  const savedEntryBody = extractFunctionSource(workspaceHtml, 'createSavedEntryRow');
  assert.doesNotMatch(
    savedEntryBody,
    /auxclick|close-tab/,
    'createSavedEntryRow must remain read-only saved links without middle-click close'
  );
});

const bindSource = extractFunctionSource(appJs, 'bindMiddleClickTabClose');
const bindMiddleClickTabClose = new Function(`${bindSource}\nreturn bindMiddleClickTabClose;`)();

test('bindMiddleClickTabClose suppresses autoscroll on mousedown button 1 without closing', () => {
  const el = createMockElement();
  let closed = 0;
  bindMiddleClickTabClose(el, () => {
    closed += 1;
  });

  const mdMiddle = createMockEvent(1);
  el.dispatch('mousedown', mdMiddle);
  assert.equal(mdMiddle.defaultPrevented, true);
  assert.equal(closed, 0);

  const mdLeft = createMockEvent(0);
  const mdRight = createMockEvent(2);
  el.dispatch('mousedown', mdLeft);
  el.dispatch('mousedown', mdRight);
  assert.equal(mdLeft.defaultPrevented, false);
  assert.equal(mdRight.defaultPrevented, false);
  assert.equal(closed, 0);
});

test('bindMiddleClickTabClose closes exactly once on auxclick button 1 including child & nested button targets', () => {
  const el = createMockElement();
  let closed = 0;
  bindMiddleClickTabClose(el, () => {
    closed += 1;
  });

  const auxChild = createMockEvent(1);
  el.dispatch('auxclick', auxChild);
  assert.equal(auxChild.defaultPrevented, true);
  assert.equal(auxChild.propagationStopped, true);
  assert.equal(closed, 1);

  const auxNestedBtn = createMockEvent(1, {
    closestMatches: (sel) => sel === 'button',
  });
  el.dispatch('auxclick', auxNestedBtn);
  assert.equal(auxNestedBtn.defaultPrevented, true);
  assert.equal(auxNestedBtn.propagationStopped, true);
  assert.equal(closed, 2);

  const auxLeft = createMockEvent(0);
  const auxRight = createMockEvent(2);
  el.dispatch('auxclick', auxLeft);
  el.dispatch('auxclick', auxRight);
  assert.equal(auxLeft.defaultPrevented, false);
  assert.equal(auxLeft.propagationStopped, false);
  assert.equal(auxRight.defaultPrevented, false);
  assert.equal(auxRight.propagationStopped, false);
  assert.equal(closed, 2);
});

test('bindMiddleClickTabClose ignores editable inputs, contenteditable nodes, and shouldIgnore()', () => {
  const el = createMockElement();
  let closed = 0;
  let ignoreFlag = false;
  bindMiddleClickTabClose(
    el,
    () => {
      closed += 1;
    },
    { shouldIgnore: () => ignoreFlag }
  );

  const inputEvt = (type) =>
    createMockEvent(1, {
      closestMatches: (sel) => sel.includes('input'),
    });
  for (const type of ['mousedown', 'auxclick']) {
    const ev = inputEvt(type);
    el.dispatch(type, ev);
    assert.equal(ev.defaultPrevented, false);
    assert.equal(ev.propagationStopped, false);
  }

  for (const type of ['mousedown', 'auxclick']) {
    const ev = createMockEvent(1, { isContentEditable: true });
    el.dispatch(type, ev);
    assert.equal(ev.defaultPrevented, false);
    assert.equal(ev.propagationStopped, false);
  }

  ignoreFlag = true;
  for (const type of ['mousedown', 'auxclick']) {
    const ev = createMockEvent(1);
    el.dispatch(type, ev);
    assert.equal(ev.defaultPrevented, false);
    assert.equal(ev.propagationStopped, false);
  }
  assert.equal(closed, 0);

  ignoreFlag = false;
  const okEv = createMockEvent(1);
  el.dispatch('auxclick', okEv);
  assert.equal(closed, 1);
});

console.log(`\nPASSED: ${passed}/${passed} middle-click tab close checks.`);
