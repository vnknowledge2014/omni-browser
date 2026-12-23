'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const HANDLER_CC = path.join(ROOT, 'src/brave/browser/ui/webui/omni_shell/omni_shell_handler.cc');
const MAIN_JS = path.join(ROOT, 'app/src/main.js');
const APP_JS = path.join(ROOT, 'app/src/renderer/app.js');

test('Native omni_shell_handler.cc emits downloadedBytes/savePath and handles clear-completed/remove/non-in-progress cancel', () => {
  const cc = fs.readFileSync(HANDLER_CC, 'utf8');

  assert.match(cc, /d\.Set\("downloadedBytes",\s*static_cast<double>\(item->GetReceivedBytes\(\)\)\)/);
  assert.match(cc, /d\.Set\("speedBps",\s*static_cast<double>\(item->CurrentSpeed\(\)\)\)/);
  assert.match(cc, /d\.Set\("savePath",\s*item->GetTargetFilePath\(\)\.AsUTF8Unsafe\(\)\)/);

  assert.match(cc, /action == "clear-completed"/);
  assert.match(cc, /action == "remove" \|\| action == "dismiss"/);
  assert.match(cc, /item->GetState\(\) == download::DownloadItem::IN_PROGRESS[\s\S]{0,160}item->Cancel\(\/\*user_cancel=\*\/true\);[\s\S]{0,80}\} else \{[\s\S]{0,80}item->Remove\(\);/);
});

test('Electron main.js cleans activeTransfers on cancel, remove, and clear-completed', () => {
  const mainJs = fs.readFileSync(MAIN_JS, 'utf8');

  assert.match(mainJs, /ipcMain\.handle\('arc:control-download'[\s\S]{0,1400}action === 'clear-completed'[\s\S]{0,500}activeTransfers\.delete\(k\)/);
  assert.match(mainJs, /action === 'remove' \|\| action === 'dismiss'/);
  assert.match(mainJs, /ipcMain\.handle\('arc:idm-cancel'[\s\S]{0,600}activeTransfers\.delete\(id\)/);
});

test('Renderer app.js separates active transfers from finished history and wires Remove + Clear Completed + Finder', () => {
  const appJs = fs.readFileSync(APP_JS, 'utf8');

  assert.match(appJs, /function isActiveTransferState\(state\)/);
  assert.match(appJs, /st === 'in-progress'/);
  assert.match(appJs, /receivedBytes \?\? t\.downloadedBytes \?\? t\.downloaded/);

  // Verify completed downloads cannot enter Active Transfers header
  assert.match(appJs, /function renderActiveTransfersSection\(container,\s*transfers\)\s*\{\s*const activeOnly = Array\.isArray\(transfers\)\s*\?\s*transfers\.filter\(\(t\) => isActiveTransferState\(t\?\.state\)\)/);

  // Verify split between activeList and finishedList and row actions
  assert.match(appJs, /const activeList = all\.filter\(\(t\) => isActiveTransferState\(t\?\.state\)\);/);
  assert.match(appJs, /const finishedList = all\.filter\(\(t\) => t && !isActiveTransferState\(t\.state\)\);/);
  assert.match(appJs, /removeBtn\.textContent = 'Remove'/);
  assert.match(appJs, /controlDownload\?\.\(dl\.id,\s*'remove'\)/);
  assert.match(appJs, /clearBtn\.textContent = 'Clear Completed'/);
  assert.match(appJs, /revealDownloadInFinder\(dl\.savePath\)/);
});
