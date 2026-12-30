// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Black-box GAP Describe (synopsis/examples/enum/ApprovalGate/INV-05) & Multi-Approval Queue Suite

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const readRepoFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const { GapBrowserServer } = require('../app/src/gap_browser_server');

function postJson(url, token, body) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const payload = JSON.stringify(body ?? {});
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          Authorization: `Bearer ${token}`,
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, json: JSON.parse(raw) });
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

test('GapBrowserServer /gap/ngc/v1/Describe exposes synopsis, examples, enums, ApprovalGate & INV-05 peer filter', async () => {
  const srv = new GapBrowserServer({
    hostCallbacks: {
      closeTab: async ({ tabId }) => ({ ok: true, tabId, message: 'closed' }),
      listTabs: async () => [{ id: 't1', title: 'One', url: 'https://example.com', spaceId: 's1', active: true }],
    },
  });
  const status = await srv.start({ port: 0, requireApprovalForReversible: false });
  const token = srv.getToken();

  try {
    // 1. Local full Describe
    const local = await postJson(`${status.baseUrl}/gap/ngc/v1/Describe`, token, {});
    assert.equal(local.status, 200);
    assert.equal(local.json.notModified, false);
    assert.equal(local.json.description.connectorVersion, '2.2.0');
    assert.equal(local.json.policyFilter.applied, false);
    assert.equal(local.json.policyFilter.scope, 'local');
    assert.equal(local.json.policyFilter.hiddenCount, 0);
    assert.equal(local.json.approvalPolicy.irreversibleAlwaysGated, true);
    assert.equal(local.json.approvalPolicy.approvalProofDomain, 'gap-approval-v2');

    const ops = local.json.description.operations;
    assert.equal(ops.length, 21);
    for (const op of ops) {
      assert.ok(op.synopsis && op.synopsis.length > 0, `missing synopsis on ${op.name}`);
      assert.ok(Array.isArray(op.examples) && op.examples.length > 0, `missing examples on ${op.name}`);
      assert.ok(op.inputSchema && op.inputSchema.type === 'object', `missing inputSchema on ${op.name}`);
      assert.ok(['ALWAYS', 'CONDITIONAL', 'NONE'].includes(op.approvalGate), `bad approvalGate on ${op.name}`);
      assert.ok(op.annotations && op.annotations.synopsis === op.synopsis);
    }

    const groupOp = ops.find((o) => o.name === 'browser_groupTabs');
    assert.deepEqual(groupOp.inputSchema.properties.color.enum, [
      'neutral', 'amber', 'rose', 'violet', 'blue', 'emerald',
    ]);
    assert.equal(groupOp.approvalGate, 'CONDITIONAL');
    assert.equal(groupOp.requiresApproval, false);

    for (const irrevName of ['browser_closeTab', 'browser_fillForm', 'browser_batchCloseTabs']) {
      const irrev = ops.find((o) => o.name === irrevName);
      assert.equal(irrev.approvalGate, 'ALWAYS');
      assert.equal(irrev.requiresApproval, true);
      assert.equal(irrev.policy.lanPeerAllowed, false);
    }

    // 2. Peer read-only Describe (INV-05)
    const peer = await postJson(`${status.baseUrl}/gap/ngc/v1/Describe`, token, { scope: 'peer' });
    assert.equal(peer.status, 200);
    assert.equal(peer.json.policyFilter.applied, true);
    assert.equal(peer.json.policyFilter.scope, 'peer');
    assert.equal(peer.json.policyFilter.reason, 'INV-05');
    assert.ok(peer.json.policyFilter.hiddenCount > 0);
    const peerOps = peer.json.description.operations;
    assert.equal(peerOps.length + peer.json.policyFilter.hiddenCount, 21);
    assert.ok(peerOps.every((o) => o.kind === 'QUERY' && o.sideEffectLevel === 'NONE'));
    assert.equal(peerOps.some((o) => o.name === 'browser_closeTab'), false);
    assert.equal(peerOps.some((o) => o.name === 'browser_listTabs'), true);

    // 3. Concurrent multi-approval tracking (2 simultaneous IRREVERSIBLE mutations)
    const r1 = await postJson(`${status.baseUrl}/graphql`, token, {
      query: 'mutation { browser_closeTab(tabId: "t1") { ok tabId } }',
    });
    const r2 = await postJson(`${status.baseUrl}/graphql`, token, {
      query: 'mutation { browser_closeTab(tabId: "t2") { ok tabId } }',
    });
    assert.equal(r1.status, 422);
    assert.equal(r1.json.errors?.[0]?.extensions?.code, 'GAP_APPROVAL_REQUIRED');
    assert.equal(r2.status, 422);
    assert.equal(r2.json.errors?.[0]?.extensions?.code, 'GAP_APPROVAL_REQUIRED');
    const st = srv.getStatus();
    assert.equal(st.pendingApprovals.length, 2, `expected 2 pending approvals, got ${st.pendingApprovals.length}`);
    const ids = st.pendingApprovals.map((a) => a.approvalId);
    assert.notEqual(ids[0], ids[1]);

    const dec1 = await srv.decideApproval({ approvalId: ids[0], decision: 'deny' });
    assert.equal(dec1.ok, true);
    assert.equal(srv.getStatus().pendingApprovals.length, 1);
    const dec2 = await srv.decideApproval({ approvalId: ids[1], decision: 'approve' });
    assert.equal(dec2.ok, true);
    assert.equal(srv.getStatus().pendingApprovals.length, 0);
  } finally {
    await srv.stop();
  }
});

test('Cross-platform static contracts for Describe metadata, Cedar INV-05 & WebUI FIFO multi-approval queue', () => {
  const rustConn = readRepoFile('omni_gap_runtime/src/connector.rs');
  assert.ok(rustConn.includes('synopsis_hint'));
  assert.ok(rustConn.includes('approval_gate'));
  assert.ok(rustConn.includes('lan_peer_allowed'));
  assert.ok(rustConn.includes('"amber", "rose", "violet", "blue", "emerald"'));

  const rustRt = readRepoFile('omni_gap_runtime/src/runtime.rs');
  assert.ok(rustRt.includes('forbid-lan-peer-host-desktop'));
  assert.ok(rustRt.includes('forbid-lan-peer-discover-side-effects'));
  assert.ok(rustRt.includes('forbid-cross-tenant'));

  const cppHeader = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_gap_server.h');
  assert.ok(cppHeader.includes('BuildNgcDescribeDict(bool peer_read_only = false) const'));

  const cppSrc = readRepoFile('src/brave/browser/ui/webui/omni_shell/omni_gap_server.cc');
  assert.ok(cppSrc.includes('"policyFilter"'));
  assert.ok(cppSrc.includes('"approvalPolicy"'));
  assert.ok(cppSrc.includes('"approvalGate"'));
  assert.ok(cppSrc.includes('"INV-05"'));

  const html = readRepoFile('app/src/renderer/index.html');
  assert.ok(html.includes('id="gap-approval-queue-badge"'));

  const appJs = readRepoFile('app/src/renderer/app.js');
  assert.ok(appJs.includes('const gapApprovalQueue = [];'));
  assert.ok(appJs.includes('function enqueueGapApproval'));
  assert.ok(appJs.includes('function syncPendingApprovalsFromServerStatus'));
  assert.ok(appJs.includes('syncPendingApprovalsFromServerStatus(gapState.serverStatus)'));
  assert.ok(appJs.includes('gap-approval-queue-badge'));

  const stagedHtml = readRepoFile('src/brave/components/omni_shell/resources/staged/index.html');
  const stagedJs = readRepoFile('src/brave/components/omni_shell/resources/staged/app.js');
  assert.ok(stagedHtml.includes('id="gap-approval-queue-badge"'));
  assert.ok(stagedJs.includes('const gapApprovalQueue = [];'));
});
