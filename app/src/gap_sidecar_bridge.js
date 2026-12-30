// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const DEFAULT_RPC_TIMEOUT_MS = 35000;

function resolveSidecarBinaryPath(explicitPath = '') {
  const candidates = [];
  if (explicitPath) candidates.push(explicitPath);
  if (process.env.OMNI_GAP_SIDECAR_BIN) {
    candidates.push(process.env.OMNI_GAP_SIDECAR_BIN);
  }
  const exeName = process.platform === 'win32' ? 'omni-gap-sidecar.exe' : 'omni-gap-sidecar';
  candidates.push(path.join(__dirname, '..', 'native', exeName));
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, exeName));
    candidates.push(path.join(process.resourcesPath, 'native', exeName));
  }
  candidates.push(
    path.join(__dirname, '..', '..', 'omni_gap_runtime', 'target', 'release', exeName)
  );
  candidates.push(
    path.join(__dirname, '..', '..', 'omni_gap_runtime', 'target', 'debug', exeName)
  );

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const st = fs.statSync(candidate);
      if (st.isFile()) return candidate;
    } catch (_err) {}
  }
  return '';
}

class GapSidecarBridge extends EventEmitter {
  constructor() {
    super();
    this._proc = null;
    this._binPath = '';
    this._initialized = false;
    this._stopping = false;
    this._nextId = 1;
    this._pending = new Map();
    this._lineBuf = '';
    this._hostHandler = null;
    this._lastError = '';
  }

  isAvailable(explicitPath = '') {
    return Boolean(resolveSidecarBinaryPath(explicitPath));
  }

  isRunning() {
    return Boolean(this._proc && this._initialized && !this._stopping && this._proc.exitCode === null);
  }

  getBinaryPath() {
    return this._binPath || resolveSidecarBinaryPath();
  }

  getLastError() {
    return this._lastError;
  }

  async start({
    stateDir,
    bearerToken = '',
    responseCacheEnabled = false,
    runtimeProfile = null,
    fastPath = null,
    microBatch = null,
    adaptiveEngine = null,
    localPeers = null,
    subgraphUds = null,
    cua = null,
    hostHandler = null,
    binaryPath = '',
  } = {}) {
    if (this.isRunning()) {
      this._hostHandler = typeof hostHandler === 'function' ? hostHandler : this._hostHandler;
      return this.getStatus();
    }

    const bin = resolveSidecarBinaryPath(binaryPath);
    if (!bin) {
      this._lastError = 'omni-gap-sidecar binary not found; using GAP v2.2.0 JS engine';
      return { ok: false, unavailable: true, error: this._lastError };
    }

    if (!stateDir || typeof stateDir !== 'string') {
      this._lastError = 'stateDir is required for omni-gap-sidecar';
      return { ok: false, error: this._lastError };
    }

    this._binPath = bin;
    this._hostHandler = typeof hostHandler === 'function' ? hostHandler : null;
    this._stopping = false;
    this._initialized = false;
    this._lineBuf = '';
    this._lastError = '';

    const proc = spawn(bin, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this._proc = proc;

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      this._lineBuf += chunk;
      let idx;
      while ((idx = this._lineBuf.indexOf('\n')) !== -1) {
        const line = this._lineBuf.slice(0, idx).trim();
        this._lineBuf = this._lineBuf.slice(idx + 1);
        if (line) this._handleStdoutLine(line);
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const msg = String(chunk || '').trim();
      if (msg) {
        this.emit('stderr', msg);
      }
    });

    proc.on('exit', (code, signal) => {
      const wasExpected = this._stopping;
      this._initialized = false;
      this._proc = null;
      const errMsg = `omni-gap-sidecar exited (code=${code}, signal=${signal || 'none'})`;
      if (!wasExpected) this._lastError = errMsg;
      for (const [, pending] of this._pending) {
        clearTimeout(pending.timer);
        pending.resolve({ ok: false, error: errMsg });
      }
      this._pending.clear();
      this.emit('exit', { code, signal, expected: wasExpected });
    });

    proc.on('error', (err) => {
      this._lastError = err.message || String(err);
      this._initialized = false;
      for (const [, pending] of this._pending) {
        clearTimeout(pending.timer);
        pending.resolve({ ok: false, error: this._lastError });
      }
      this._pending.clear();
    });

    const initPayload = {
      stateDir,
      bearerToken,
      responseCacheEnabled: Boolean(responseCacheEnabled),
    };
    if (runtimeProfile && typeof runtimeProfile === 'object') {
      initPayload.runtimeProfile = runtimeProfile;
    }
    if (fastPath && typeof fastPath === 'object') {
      initPayload.fastPath = fastPath;
    }
    if (microBatch && typeof microBatch === 'object') {
      initPayload.microBatch = microBatch;
    }
    if (adaptiveEngine && typeof adaptiveEngine === 'object') {
      initPayload.adaptiveEngine = adaptiveEngine;
    }
    if (Array.isArray(localPeers) && localPeers.length > 0) {
      initPayload.localPeers = localPeers;
    }
    if (subgraphUds && typeof subgraphUds === 'object') {
      initPayload.subgraphUds = subgraphUds;
    }
    if (cua && typeof cua === 'object') {
      initPayload.cua = cua;
    }
    const res = await this._sendCommand('init', initPayload);
    if (res && res.ok) {
      this._initialized = true;
    } else {
      this._lastError = res?.error || 'Failed to initialize omni-gap-sidecar';
    }
    return res;
  }

  _writeFrame(obj) {
    if (!this._proc || !this._proc.stdin || this._proc.stdin.destroyed) {
      return false;
    }
    try {
      this._proc.stdin.write(`${JSON.stringify(obj)}\n`);
      return true;
    } catch (_err) {
      return false;
    }
  }

  _handleStdoutLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (_err) {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'host_call') {
      const reqId = Number(msg.reqId || 0);
      const op = String(msg.op || '');
      const args = msg.args && typeof msg.args === 'object' ? msg.args : {};
      Promise.resolve()
        .then(async () => {
          if (typeof this._hostHandler !== 'function') {
            throw new Error(`No host handler registered for ${op}`);
          }
          return this._hostHandler(op, args);
        })
        .then((data) => {
          this._writeFrame({ type: 'host_reply', reqId, ok: true, data });
        })
        .catch((err) => {
          this._writeFrame({
            type: 'host_reply',
            reqId,
            ok: false,
            error: err?.message || String(err),
          });
        });
      return;
    }

    if (msg.type === 'response' && msg.id != null) {
      const pending = this._pending.get(msg.id);
      if (pending) {
        this._pending.delete(msg.id);
        clearTimeout(pending.timer);
        pending.resolve(msg.result || { ok: false, error: 'Empty sidecar response' });
      }
    }
  }

  _sendCommand(cmd, payload = {}, timeoutMs = DEFAULT_RPC_TIMEOUT_MS) {
    if (!this._proc || this._proc.exitCode !== null) {
      return Promise.resolve({ ok: false, error: 'omni-gap-sidecar is not running' });
    }
    const id = this._nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        resolve({ ok: false, error: `omni-gap-sidecar timeout on ${cmd}` });
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this._pending.set(id, { resolve, timer });
      if (!this._writeFrame({ id, cmd, payload })) {
        this._pending.delete(id);
        clearTimeout(timer);
        resolve({ ok: false, error: `Failed to write ${cmd} to omni-gap-sidecar stdin` });
      }
    });
  }

  execute(req) {
    return this._sendCommand('execute', req || {});
  }

  decide(req) {
    return this._sendCommand('decide', req || {});
  }

  getStatus() {
    return this._sendCommand('get_status', {});
  }

  setTransportModes(modes) {
    return this._sendCommand('set_transport_modes', modes || {});
  }

  lanPairing(action) {
    return this._sendCommand('lan_pairing', action || { action: 'info' });
  }

  verifyReceipt(req) {
    return this._sendCommand('verify_receipt', req || {});
  }

  validateEndpointUri(uri) {
    return this._sendCommand('validate_endpoint', { uri: String(uri || '') });
  }

  invalidateCache(branch = 'browser') {
    return this._sendCommand('invalidate_cache', { branch: String(branch || 'browser') });
  }

  cuaDoctor(payload = { action: 'doctor' }) {
    return this._sendCommand('cua_doctor', payload && typeof payload === 'object' ? payload : { action: 'doctor' });
  }

  sealArtifact(request = {}) {
    return this._sendCommand('seal_artifact', request && typeof request === 'object' ? request : {});
  }

  validateArtifactRef(artifact = {}) {
    return this._sendCommand('validate_artifact_ref', artifact && typeof artifact === 'object' ? artifact : {});
  }

  async stop() {
    if (!this._proc) return { ok: true };
    this._stopping = true;
    try {
      await Promise.race([
        this._sendCommand('shutdown', {}, 2500),
        new Promise((r) => setTimeout(r, 1200)),
      ]);
    } catch (_err) {}
    if (this._proc && this._proc.exitCode === null) {
      try {
        this._proc.kill('SIGTERM');
      } catch (_err) {}
    }
    this._initialized = false;
    this._proc = null;
    return { ok: true };
  }
}

module.exports = {
  GapSidecarBridge,
  resolveSidecarBinaryPath,
};
