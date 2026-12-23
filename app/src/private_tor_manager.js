'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const net = require('net');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { URL } = require('url');

const TOR_EXPERT_BUNDLE_VERSION = '16.0.1';
const DUCKDUCKGO_ONION_SEARCH =
  'https://duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion/?q=';
const DEFAULT_PRIVATE_SEARCH = 'https://duckduckgo.com/?q=';

const TOR_BUNDLE_MANIFEST = {
  'darwin-arm64': {
    filename: `tor-expert-bundle-macos-aarch64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    url: `https://dist.torproject.org/torbrowser/${TOR_EXPERT_BUNDLE_VERSION}/tor-expert-bundle-macos-aarch64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    fallbackUrl: `https://archive.torproject.org/tor-package-archive/torbrowser/${TOR_EXPERT_BUNDLE_VERSION}/tor-expert-bundle-macos-aarch64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    sha256: '0b7d022017c31e3f972d06465bcd7ac50feb66ac825547419a934914fe4bb156',
  },
  'darwin-x64': {
    filename: `tor-expert-bundle-macos-x86_64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    url: `https://dist.torproject.org/torbrowser/${TOR_EXPERT_BUNDLE_VERSION}/tor-expert-bundle-macos-x86_64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    fallbackUrl: `https://archive.torproject.org/tor-package-archive/torbrowser/${TOR_EXPERT_BUNDLE_VERSION}/tor-expert-bundle-macos-x86_64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    sha256: '15464d99adc3bb4de1308260d79878336b04a1ac1aeff83e10f192de7d235946',
  },
  'linux-x64': {
    filename: `tor-expert-bundle-linux-x86_64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    url: `https://dist.torproject.org/torbrowser/${TOR_EXPERT_BUNDLE_VERSION}/tor-expert-bundle-linux-x86_64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    fallbackUrl: `https://archive.torproject.org/tor-package-archive/torbrowser/${TOR_EXPERT_BUNDLE_VERSION}/tor-expert-bundle-linux-x86_64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    sha256: '7039cb16060ab22e669852e55774d894b55f25ea8bd0ab7194d3478429a58725',
  },
  'linux-arm64': {
    filename: `tor-expert-bundle-linux-aarch64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    url: `https://dist.torproject.org/torbrowser/${TOR_EXPERT_BUNDLE_VERSION}/tor-expert-bundle-linux-aarch64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    fallbackUrl: `https://archive.torproject.org/tor-package-archive/torbrowser/${TOR_EXPERT_BUNDLE_VERSION}/tor-expert-bundle-linux-aarch64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    sha256: '67040520d44c87ccaaf5aa7df0dc1ff122eb938dbb600ae7722e8b6b75282a4b',
  },
  'win32-x64': {
    filename: `tor-expert-bundle-windows-x86_64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    url: `https://dist.torproject.org/torbrowser/${TOR_EXPERT_BUNDLE_VERSION}/tor-expert-bundle-windows-x86_64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    fallbackUrl: `https://archive.torproject.org/tor-package-archive/torbrowser/${TOR_EXPERT_BUNDLE_VERSION}/tor-expert-bundle-windows-x86_64-${TOR_EXPERT_BUNDLE_VERSION}.tar.gz`,
    sha256: '9eed3c3ff1fe43df034ce360196c9ec95472560d77ff55614d0cd5120edea27b',
  },
};

function buildEphemeralPartitionName(mode = 'private', windowId = 1) {
  const cleanMode = mode === 'tor' ? 'tor' : 'private';
  const cleanId = String(windowId || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '');
  const partition = `${cleanMode}-mem-${cleanId}`;
  if (partition.toLowerCase().startsWith('persist:')) {
    throw new Error('SECURITY_INVARIANT_VIOLATION: Ephemeral partition must NEVER use persist: prefix');
  }
  return partition;
}

/**
 * Fail-closed Tor SOCKS5 proxy configuration:
 * - Binds strictly to Tor loopback SOCKS5 port, or 127.0.0.1:1 if daemon is offline (fails closed!).
 * - Uses `<-loopback>` so Chromium NEVER bypasses proxy for clearnet or localhost fallback leaks.
 */
function buildTorProxyConfig(socksPort) {
  const port = Number.isInteger(socksPort) && socksPort > 0 && socksPort <= 65535 ? socksPort : 1;
  return {
    mode: 'fixed_servers',
    proxyRules: `socks5://127.0.0.1:${port}`,
    proxyBypassRules: '<-loopback>',
  };
}

function isValidOnionV3Hostname(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/\.+$/, '');
  return /^(?:[a-z0-9-]+\.)*[a-z2-7]{56}\.onion$/.test(h);
}

function isOnionUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    return (u.protocol === 'http:' || u.protocol === 'https:') && isValidOnionV3Hostname(u.hostname);
  } catch (_err) {
    return false;
  }
}

function parseOnionLocationHeader(headerValue) {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  const trimmed = String(raw || '').trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (!isValidOnionV3Hostname(u.hostname)) return null;
    return u.toString();
  } catch (_err) {
    return null;
  }
}

async function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
  });
}

async function verifyFileSha256(filePath, expectedSha256) {
  const actual = await computeFileSha256(filePath);
  const expected = String(expectedSha256 || '').trim().toLowerCase();
  if (!expected || actual !== expected) {
    throw new Error(`ERR_TOR_SHA256_MISMATCH: expected ${expected}, got ${actual}`);
  }
  return actual;
}

function findFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function walkFindFile(dir, targetNames, maxDepth = 4) {
  if (!dir || maxDepth < 0 || !fs.existsSync(dir)) return '';
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_err) {
    return '';
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isFile() && targetNames.includes(ent.name)) {
      return full;
    }
  }
  for (const ent of entries) {
    if (ent.isDirectory()) {
      const found = walkFindFile(path.join(dir, ent.name), targetNames, maxDepth - 1);
      if (found) return found;
    }
  }
  return '';
}

function findExecutableInPath(names) {
  const pathEnv = String(process.env.PATH || '');
  if (!pathEnv) return '';
  for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          fs.accessSync(candidate, fs.constants.X_OK);
          return candidate;
        }
      } catch (_err) {}
    }
  }
  return '';
}

function isNixOsHost() {
  if (process.platform !== 'linux') return false;
  try {
    return fs.existsSync('/etc/NIXOS') || fs.existsSync('/run/current-system/sw/bin');
  } catch (_err) {
    return false;
  }
}

function findTorBinaries(userDataDir) {
  const envBin = String(process.env.OMNI_TOR_BINARY_PATH || '').trim();
  const managedDir = userDataDir ? path.join(userDataDir, 'tor-bin') : '';
  const homeDir = os.homedir ? os.homedir() : '';
  const systemTorCandidates = [
    ...(process.platform === 'linux'
      ? [
          homeDir ? path.join(homeDir, '.local', 'share', 'omni-browser', 'tor-runtime', 'bin', 'tor') : '',
          '/run/current-system/sw/bin/tor',
          homeDir ? path.join(homeDir, '.nix-profile', 'bin', 'tor') : '',
          '/nix/var/nix/profiles/default/bin/tor',
          '/usr/bin/tor',
          '/usr/sbin/tor',
          '/usr/local/bin/tor',
        ]
      : []),
    '/opt/homebrew/bin/tor',
    '/usr/local/bin/tor',
  ].filter(Boolean);

  const findSystemTor = () => {
    const inPath = findExecutableInPath(process.platform === 'win32' ? ['tor.exe', 'tor'] : ['tor']);
    if (inPath) return inPath;
    for (const candidate of systemTorCandidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch (_err) {}
    }
    return '';
  };

  let torPath = '';
  if (envBin && fs.existsSync(envBin)) {
    torPath = envBin;
  } else if (isNixOsHost()) {
    // On non-FHS NixOS, native Nix pkgs.tor uses /nix/store glibc; prefer it before downloaded FHS tarballs
    torPath = findSystemTor();
    if (!torPath && managedDir) {
      torPath = walkFindFile(managedDir, ['tor', 'tor.real'], 4);
    }
  } else {
    if (managedDir) {
      torPath = walkFindFile(managedDir, process.platform === 'win32' ? ['tor.exe', 'tor'] : ['tor', 'tor.real'], 4);
    }
    if (!torPath) {
      torPath = findSystemTor();
    }
  }

  let lyrebirdPath = '';
  if (managedDir) {
    lyrebirdPath = walkFindFile(
      managedDir,
      process.platform === 'win32' ? ['lyrebird.exe', 'obfs4proxy.exe'] : ['lyrebird', 'obfs4proxy'],
      4
    );
  }
  if (!lyrebirdPath) {
    lyrebirdPath = findExecutableInPath(
      process.platform === 'win32' ? ['lyrebird.exe', 'obfs4proxy.exe'] : ['lyrebird', 'obfs4proxy']
    );
  }
  if (!lyrebirdPath) {
    const transportCandidates = [
      '/run/current-system/sw/bin/lyrebird',
      '/run/current-system/sw/bin/obfs4proxy',
      homeDir ? path.join(homeDir, '.nix-profile', 'bin', 'lyrebird') : '',
      homeDir ? path.join(homeDir, '.nix-profile', 'bin', 'obfs4proxy') : '',
      '/usr/bin/lyrebird',
      '/usr/bin/obfs4proxy',
      '/opt/homebrew/bin/lyrebird',
      '/opt/homebrew/bin/obfs4proxy',
      '/usr/local/bin/lyrebird',
      '/usr/local/bin/obfs4proxy',
    ].filter(Boolean);
    for (const candidate of transportCandidates) {
      if (fs.existsSync(candidate)) {
        lyrebirdPath = candidate;
        break;
      }
    }
  }

  let geoipPath = managedDir ? walkFindFile(managedDir, ['geoip'], 4) : '';
  let geoip6Path = managedDir ? walkFindFile(managedDir, ['geoip6'], 4) : '';
  if (!geoipPath) {
    const geoipCandidates = [
      homeDir ? path.join(homeDir, '.local', 'share', 'omni-browser', 'tor-runtime', 'share', 'tor', 'geoip') : '',
      '/run/current-system/sw/share/tor/geoip',
      homeDir ? path.join(homeDir, '.nix-profile', 'share', 'tor', 'geoip') : '',
      '/usr/share/tor/geoip',
    ].filter(Boolean);
    for (const p of geoipCandidates) {
      if (fs.existsSync(p)) {
        geoipPath = p;
        break;
      }
    }
  }
  if (!geoip6Path) {
    const geoip6Candidates = [
      homeDir ? path.join(homeDir, '.local', 'share', 'omni-browser', 'tor-runtime', 'share', 'tor', 'geoip6') : '',
      '/run/current-system/sw/share/tor/geoip6',
      homeDir ? path.join(homeDir, '.nix-profile', 'share', 'tor', 'geoip6') : '',
      '/usr/share/tor/geoip6',
    ].filter(Boolean);
    for (const p of geoip6Candidates) {
      if (fs.existsSync(p)) {
        geoip6Path = p;
        break;
      }
    }
  }

  return {
    installed: Boolean(torPath),
    torPath,
    lyrebirdPath,
    geoipPath,
    geoip6Path,
    managedDir,
  };
}

const MAX_TOR_BRIDGE_LINES = 64;
const MAX_TOR_BRIDGE_LINE_LENGTH = 1024;
const KNOWN_TOR_TRANSPORTS = new Set([
  'obfs4',
  'snowflake',
  'meek_lite',
  'webtunnel',
  'scramblesuit',
]);

function sanitizeTorBridgeLines(bridges) {
  if (!Array.isArray(bridges)) return [];
  const out = [];
  for (const raw of bridges) {
    if (out.length >= MAX_TOR_BRIDGE_LINES) break;
    let line = String(raw || '').trim();
    if (!line || line.length > MAX_TOR_BRIDGE_LINE_LENGTH) continue;
    // Strip optional leading "Bridge " prefix so torrc never emits "Bridge Bridge ...".
    line = line.replace(/^bridge\s+/i, '').trim();
    if (!line) continue;
    // Reject control chars, quotes, semicolons, backslashes, and comments.
    if (/[\x00-\x1f\x7f"'\\;#]/.test(line)) continue;
    const parts = line.split(/\s+/);
    if (parts.length === 0) continue;
    const firstLower = parts[0].toLowerCase();
    if (KNOWN_TOR_TRANSPORTS.has(firstLower)) {
      if (parts.length < 2) continue;
      // Validate host:port (or IPv6 [addr]:port) immediately after transport.
      const hostPort = parts[1];
      if (!/^(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):\d{1,5}$/.test(hostPort)) {
        continue;
      }
      out.push(line);
      continue;
    }
    // Direct IPv4/IPv6 host:port (optional 40-hex fingerprint).
    if (!/^(?:\[[0-9a-fA-F:]+\]|(?:\d{1,3}\.){3}\d{1,3}):\d{1,5}$/.test(parts[0])) {
      continue;
    }
    if (parts.length > 1 && !/^[0-9a-fA-F]{40}$/.test(parts[1])) {
      continue;
    }
    if (parts.length > 2) continue;
    out.push(line);
  }
  return out;
}

function generateTorrcConfig({
  socksPort,
  controlPort,
  dataDir,
  pidFile = '',
  lyrebirdPath = '',
  geoipPath = '',
  geoip6Path = '',
  bridges = [],
}) {
  const lines = [
    `SocksPort 127.0.0.1:${socksPort} IsolateSOCKSAuth IsolateClientProtocol`,
    `ControlPort 127.0.0.1:${controlPort}`,
    'CookieAuthentication 1',
    `DataDirectory ${dataDir}`,
    'ClientUseIPv6 0',
    'SafeLogging 1',
    'AvoidDiskWrites 1',
  ];
  if (pidFile) {
    lines.push(`PidFile ${pidFile}`);
  }
  if (geoipPath && fs.existsSync(geoipPath)) {
    lines.push(`GeoIPFile ${geoipPath}`);
  }
  if (geoip6Path && fs.existsSync(geoip6Path)) {
    lines.push(`GeoIPv6File ${geoip6Path}`);
  }
  const bridgeList = sanitizeTorBridgeLines(bridges);
  if (lyrebirdPath && bridgeList.length > 0) {
    lines.push('UseBridges 1');
    lines.push(`ClientTransportPlugin obfs4,webtunnel,snowflake exec ${lyrebirdPath}`);
    for (const br of bridgeList) {
      lines.push(`Bridge ${br}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

async function validateTarArchivePaths(tarPath) {
  const { stdout } = await execFileAsync('tar', ['-tzf', tarPath]);
  const entries = String(stdout || '').split(/\r?\n/).filter(Boolean);
  if (entries.length === 0) {
    throw new Error('ERR_TOR_ARCHIVE_EMPTY: Tor archive contains no files');
  }
  for (const rawEntry of entries) {
    if (/[\x00-\x1f\x7f]/.test(rawEntry)) {
      throw new Error(`ERR_TOR_ARCHIVE_UNSAFE_PATH: control char in ${rawEntry}`);
    }
    const normalized = rawEntry.replace(/\\/g, '/');
    if (normalized.startsWith('/')) {
      throw new Error(`ERR_TOR_ARCHIVE_UNSAFE_PATH: absolute path ${rawEntry}`);
    }
    const segments = normalized.split('/');
    if (segments.some((seg) => seg === '..')) {
      throw new Error(`ERR_TOR_ARCHIVE_UNSAFE_PATH: traversal path ${rawEntry}`);
    }
  }
  return entries.length;
}

function execFileAsync(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, opts, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

function sendTorControlCommands({ port, cookiePath, commands = [] }) {
  return new Promise((resolve, reject) => {
    if (!port || !cookiePath || !fs.existsSync(cookiePath)) {
      reject(new Error('Tor ControlPort or cookie unavailable'));
      return;
    }
    let cookieHex = '';
    try {
      cookieHex = fs.readFileSync(cookiePath).toString('hex').toUpperCase();
    } catch (err) {
      reject(err);
      return;
    }

    const sock = net.createConnection({ host: '127.0.0.1', port });
    let buffer = '';
    let phase = 'auth';
    let cmdIdx = 0;
    const responses = [];
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('Tor ControlPort timeout'));
    }, 5000);

    sock.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    sock.on('connect', () => {
      sock.write(`AUTHENTICATE ${cookieHex}\r\n`);
    });

    sock.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (phase === 'auth') {
        if (!buffer.includes('\n')) return;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        const authLine = lines.find((l) => l.length > 0) || '';
        if (!authLine.startsWith('250')) {
          clearTimeout(timer);
          sock.destroy();
          reject(new Error(`Tor ControlPort AUTH failed: ${authLine}`));
          return;
        }
        phase = 'cmds';
        if (cmdIdx < commands.length) {
          sock.write(`${commands[cmdIdx]}\r\n`);
        } else {
          sock.write('QUIT\r\n');
          clearTimeout(timer);
          sock.end();
          resolve(responses);
        }
        return;
      }

      if (phase === 'cmds') {
        // Multi-line GETINFO responses terminate with `250 OK`
        const hasTerminator = /(?:^|\n)(?:250 OK|250\s[^\n]*|[45]\d\d\s[^\n]*)\r?$/.test(buffer.trimEnd());
        if (!hasTerminator) return;
        const cmdReply = buffer;
        buffer = '';
        if (/^[45]\d\d\s/.test(cmdReply.trim())) {
          clearTimeout(timer);
          sock.destroy();
          reject(new Error(`Tor command failed: ${cmdReply.trim()}`));
          return;
        }
        responses.push(cmdReply);
        cmdIdx += 1;
        if (cmdIdx < commands.length) {
          sock.write(`${commands[cmdIdx]}\r\n`);
        } else {
          sock.write('QUIT\r\n');
          clearTimeout(timer);
          sock.end();
          resolve(responses);
        }
      }
    });
  });
}

class TorDaemonController {
  constructor({ userDataDir, spawnImpl = null, fetchImpl = null, onStatusChange = null, hasActiveDemand = null } = {}) {
    this.userDataDir = userDataDir;
    this.spawnImpl = spawnImpl || require('child_process').spawn;
    this.fetchImpl = fetchImpl || globalThis.fetch;
    this.onStatusChange = onStatusChange;
    this.hasActiveDemand = hasActiveDemand;
    this.proc = null;
    this.state = 'stopped';
    this.bootstrapProgress = 0;
    this.bootstrapSummary = 'Not started';
    this.lastError = '';
    this.socksPort = 0;
    this.controlPort = 0;
    this.runtimeDir = '';
    this.cookiePath = '';
    this.newnymCount = 0;
    this._startPromise = null;
    this._startEpoch = 0;
    this._lifecycleEpoch = 0;
    this._runtimeSeq = 0;

    // Scan and clean any orphan daemons left by prior ungraceful host crashes
    this.reapOrphanDaemons().catch(() => {});
  }

  async reapOrphanDaemons() {
    const runtimeBase = path.join(this.userDataDir || os.tmpdir(), 'tor-runtime');
    if (!fs.existsSync(runtimeBase)) return;
    let entries = [];
    try {
      entries = await fsp.readdir(runtimeBase, { withFileTypes: true });
    } catch (_e) {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dirPath = path.join(runtimeBase, entry.name);
      const ownerJsonPath = path.join(dirPath, 'owner.json');
      let ownerInfo = null;
      try {
        if (fs.existsSync(ownerJsonPath)) {
          ownerInfo = JSON.parse(await fsp.readFile(ownerJsonPath, 'utf8'));
        }
      } catch (_e) {}

      let isDead = false;
      if (ownerInfo?.ownerPid) {
        try {
          process.kill(ownerInfo.ownerPid, 0);
        } catch (err) {
          if (err.code === 'ESRCH') isDead = true;
        }
      } else {
        const m = entry.name.match(/^(\d+)-/);
        if (m) {
          const parsedPid = Number(m[1]);
          try {
            process.kill(parsedPid, 0);
          } catch (err) {
            if (err.code === 'ESRCH') isDead = true;
          }
        }
      }

      if (isDead) {
        let torPid = ownerInfo?.torPid;
        if (!Number.isInteger(torPid) || torPid <= 1) {
          try {
            const pidFile = path.join(dirPath, 'tor.pid');
            if (fs.existsSync(pidFile)) {
              const parsed = Number(String(await fsp.readFile(pidFile, 'utf8')).trim());
              if (Number.isInteger(parsed) && parsed > 1) torPid = parsed;
            }
          } catch (_pidErr) {}
        }
        if (Number.isInteger(torPid) && torPid > 1) {
          try {
            const { stdout } = await execFileAsync('ps', ['-p', String(torPid), '-o', 'command=']);
            const cmdLine = String(stdout || '').trim();
            if (/(?:^|[\\/])tor(?:\.real)?(?:\s|$)/i.test(cmdLine)) {
              try {
                process.kill(-torPid, 'SIGKILL');
              } catch (_e) {
                try {
                  process.kill(torPid, 'SIGKILL');
                } catch (_e2) {}
              }
            }
          } catch (_psErr) {}
        }
        try {
          await fsp.rm(dirPath, { recursive: true, force: true });
        } catch (_rmErr) {}
      }
    }
  }

  forceKillSync() {
    this._lifecycleEpoch++;
    this._startPromise = null;
    const child = this.proc;
    this.proc = null;
    this.state = 'stopped';
    this.socksPort = 0;
    this.controlPort = 0;
    if (child) {
      const pgid = child.pid;
      if (Number.isInteger(pgid) && pgid > 1) {
        try {
          process.kill(-pgid, 'SIGKILL');
        } catch (_e) {
          try {
            process.kill(pgid, 'SIGKILL');
          } catch (_e2) {}
        }
      } else {
        try { child.kill('SIGKILL'); } catch (_e) {}
      }
    }
  }

  getStatus() {
    const bins = findTorBinaries(this.userDataDir);
    return {
      installed: bins.installed,
      torPath: bins.torPath,
      lyrebirdInstalled: Boolean(bins.lyrebirdPath),
      bundleVersion: TOR_EXPERT_BUNDLE_VERSION,
      state: this.state,
      bootstrapProgress: this.bootstrapProgress,
      bootstrapSummary: this.bootstrapSummary,
      lastError: this.lastError,
      socksPort: this.socksPort,
      controlPort: this.controlPort,
      newnymCount: this.newnymCount,
    };
  }

  _emit() {
    if (typeof this.onStatusChange === 'function') {
      try {
        this.onStatusChange(this.getStatus());
      } catch (_err) {}
    }
  }

  async installOfficialBundle({ overrideManifest = null } = {}) {
    const key = `${process.platform}-${process.arch}`;
    const entry = overrideManifest || TOR_BUNDLE_MANIFEST[key];
    if (!entry) {
      throw new Error(`Unsupported platform for managed Tor Expert Bundle: ${key}`);
    }
    const existing = findTorBinaries(this.userDataDir);
    if (existing.installed && !overrideManifest) {
      return { ok: true, alreadyInstalled: true, ...this.getStatus() };
    }

    this.state = 'installing';
    this.bootstrapSummary = `Downloading Official Tor Expert Bundle v${TOR_EXPERT_BUNDLE_VERSION}…`;
    this.lastError = '';
    this._emit();

    const torBinDir = path.join(this.userDataDir, 'tor-bin');
    await fsp.mkdir(torBinDir, { recursive: true });
    const tmpArchive = path.join(torBinDir, `${entry.filename}.${Date.now()}.tmp`);

    try {
      const urls = [entry.url, entry.fallbackUrl].filter(Boolean);
      let res = null;
      let lastFetchErr = null;
      for (const u of urls) {
        try {
          res = await this.fetchImpl(u, { method: 'GET' });
          if (res && res.ok) break;
          lastFetchErr = new Error(`HTTP ${res?.status || 0}`);
        } catch (err) {
          lastFetchErr = err;
        }
      }
      if (!res || !res.ok) {
        throw lastFetchErr || new Error('Failed downloading Tor Expert Bundle');
      }
      const arrBuf = await res.arrayBuffer();
      await fsp.writeFile(tmpArchive, Buffer.from(arrBuf));

      this.bootstrapSummary = 'Verifying SHA-256 checksum…';
      this._emit();
      await verifyFileSha256(tmpArchive, entry.sha256);

      this.bootstrapSummary = 'Extracting Tor & Lyrebird pluggable transport…';
      this._emit();
      await validateTarArchivePaths(tmpArchive);
      await execFileAsync('tar', ['-xzf', tmpArchive, '-C', torBinDir]);

      // Ensure binaries are executable and quarantine attributes (if any) are cleared on extracted official bundle
      const bins = findTorBinaries(this.userDataDir);
      if (bins.torPath) await fsp.chmod(bins.torPath, 0o755);
      if (bins.lyrebirdPath) await fsp.chmod(bins.lyrebirdPath, 0o755);

      this.state = 'stopped';
      this.bootstrapSummary = 'Official Tor Expert Bundle verified & installed';
      this._emit();
      return { ok: true, alreadyInstalled: false, ...this.getStatus() };
    } catch (err) {
      this.state = 'error';
      this.lastError = err.message || 'Tor bundle install failed';
      this.bootstrapSummary = this.lastError;
      this._emit();
      throw err;
    } finally {
      try {
        if (fs.existsSync(tmpArchive)) await fsp.unlink(tmpArchive);
      } catch (_e) {}
    }
  }

  async start({ bridges = [] } = {}) {
    if (this.proc && !this.proc.killed && (this.state === 'ready' || this.state === 'bootstrapping')) {
      return this.getStatus();
    }
    if (this._startPromise && this._startEpoch === this._lifecycleEpoch) {
      return this._startPromise;
    }

    const epoch = ++this._lifecycleEpoch;
    this._startEpoch = epoch;
    const startPromise = (async () => {
      const bins = findTorBinaries(this.userDataDir);
      if (!bins.installed) {
        this.state = 'needs_install';
        this.bootstrapSummary = 'Official Tor Expert Bundle required';
        this._emit();
        return this.getStatus();
      }

      await this.stop({ bumpEpoch: false });
      if (this._lifecycleEpoch !== epoch) {
        return this.getStatus();
      }

      const socksPort = await findFreeLoopbackPort();
      let controlPort = await findFreeLoopbackPort();
      while (controlPort === socksPort) {
        controlPort = await findFreeLoopbackPort();
      }
      if (this._lifecycleEpoch !== epoch) {
        return this.getStatus();
      }

      let runtimeBase = path.join(this.userDataDir || os.tmpdir(), 'tor-runtime');
      if (process.platform === 'linux') {
        const xdgRuntime = String(process.env.XDG_RUNTIME_DIR || '').trim();
        if (xdgRuntime && fs.existsSync(xdgRuntime)) {
          runtimeBase = path.join(xdgRuntime, 'omni-tor-runtime');
        }
      }
      await fsp.mkdir(runtimeBase, { recursive: true, mode: 0o700 });
      const runtimeDir = path.join(runtimeBase, `${process.pid}-${++this._runtimeSeq}`);
      await fsp.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
      const dataDir = path.join(runtimeDir, 'data');
      await fsp.mkdir(dataDir, { recursive: true, mode: 0o700 });
      const torrcPath = path.join(runtimeDir, 'torrc');
      const pidFilePath = path.join(runtimeDir, 'tor.pid');
      const torrc = generateTorrcConfig({
        socksPort,
        controlPort,
        dataDir,
        pidFile: pidFilePath,
        lyrebirdPath: bins.lyrebirdPath,
        geoipPath: bins.geoipPath,
        geoip6Path: bins.geoip6Path,
        bridges,
      });
      await fsp.writeFile(torrcPath, torrc, { encoding: 'utf8', mode: 0o600 });

      // Check lifecycle epoch and demand right before spawn to eliminate pre-spawn race orphans
      if (this._lifecycleEpoch !== epoch || (typeof this.hasActiveDemand === 'function' && !this.hasActiveDemand())) {
        await fsp.rm(runtimeDir, { recursive: true, force: true }).catch(() => {});
        this.state = 'stopped';
        this.socksPort = 0;
        this.controlPort = 0;
        return this.getStatus();
      }

      this.socksPort = socksPort;
      this.controlPort = controlPort;
      this.runtimeDir = runtimeDir;
      this.cookiePath = path.join(dataDir, 'control_auth_cookie');
      this.state = 'bootstrapping';
      this.bootstrapProgress = 5;
      this.bootstrapSummary = 'Starting Tor daemon & connecting to Guard relay…';
      this.lastError = '';
      this._emit();

      const torEnv = { ...process.env };
      // Never inherit browser GPU/VA-API LD_PRELOAD shims into the Tor anonymity daemon
      delete torEnv.LD_PRELOAD;
      delete torEnv.DYLD_INSERT_LIBRARIES;
      const torDir = path.dirname(bins.torPath);
      if (process.platform === 'darwin') {
        torEnv.DYLD_LIBRARY_PATH = torEnv.DYLD_LIBRARY_PATH
          ? `${torDir}:${torEnv.DYLD_LIBRARY_PATH}`
          : torDir;
      } else if (process.platform === 'linux') {
        // Only add torDir when bundled libs exist next to a non-system tor binary; keep NixOS system tor clean
        const hasSiblingLib =
          fs.existsSync(path.join(torDir, 'libevent-2.1.so.7')) ||
          fs.existsSync(path.join(torDir, 'libcrypto.so.3'));
        if (hasSiblingLib) {
          torEnv.LD_LIBRARY_PATH = torEnv.LD_LIBRARY_PATH
            ? `${torDir}:${torEnv.LD_LIBRARY_PATH}`
            : torDir;
        }
      }

      const child = this.spawnImpl(bins.torPath, ['-f', torrcPath], {
        env: torEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
      this.proc = child;

      if (typeof child.on === 'function') {
        child.on('error', (spawnErr) => {
          if (this.proc === child) {
            this.proc = null;
          }
          if (this.state !== 'stopped') {
            this.state = 'error';
            const nixHint =
              spawnErr && spawnErr.code === 'ENOENT' && isNixOsHost()
                ? ' (On NixOS, install pkgs.tor via nix profile install nixpkgs#tor or programs.omni-browser)'
                : '';
            this.lastError = `${spawnErr?.message || 'Failed to launch Tor binary'}${nixHint}`;
            this.bootstrapSummary = this.lastError;
            this.socksPort = 0;
            this.controlPort = 0;
            this._emit();
          }
        });
      }

      if (child.pid) {
        const ownerJson = {
          ownerPid: process.pid,
          torPid: child.pid,
          startedAt: Date.now(),
        };
        await fsp.writeFile(path.join(runtimeDir, 'owner.json'), JSON.stringify(ownerJson, null, 2), { encoding: 'utf8', mode: 0o600 }).catch(() => {});
      }

      const handleLogChunk = (chunk) => {
        const text = chunk.toString('utf8');
        for (const line of text.split(/\r?\n/)) {
          const m = line.match(/Bootstrapped\s+(\d+)%\s*(?:\([^)]+\))?:\s*(.+)$/);
          if (m) {
            const pct = Math.max(0, Math.min(100, Number(m[1])));
            this.bootstrapProgress = pct;
            this.bootstrapSummary = m[2].trim();
            if (pct >= 100) {
              this.state = 'ready';
            }
            this._emit();
          }
        }
      };

      child.stdout?.on('data', handleLogChunk);
      child.stderr?.on('data', (chunk) => {
        const errTxt = chunk.toString('utf8').trim();
        if (errTxt && /\[err\]/i.test(errTxt)) {
          this.lastError = errTxt.slice(0, 220);
        }
      });
      child.once('exit', (code) => {
        if (this.proc === child) {
          this.proc = null;
          if (this.state !== 'stopped') {
            this.state = code === 0 ? 'stopped' : 'error';
            if (code !== 0 && !this.lastError) {
              this.lastError = `Tor exited with status ${code}`;
            }
            this.socksPort = 0;
            this.controlPort = 0;
            this._emit();
          }
        }
      });

      return this.getStatus();
    })();

    this._startPromise = startPromise;
    try {
      return await startPromise;
    } finally {
      if (this._startPromise === startPromise) {
        this._startPromise = null;
      }
    }
  }

  async requestNewIdentity() {
    if (!this.proc || !this.controlPort) {
      throw new Error('Tor daemon is not running');
    }
    await sendTorControlCommands({
      port: this.controlPort,
      cookiePath: this.cookiePath,
      commands: ['SIGNAL NEWNYM'],
    });
    this.newnymCount += 1;
    this._emit();
    return { ok: true, newnymCount: this.newnymCount };
  }

  async getCircuitInfo() {
    if (!this.proc || !this.controlPort) {
      return { ok: false, circuits: [], error: 'Tor daemon is offline' };
    }
    try {
      const [raw] = await sendTorControlCommands({
        port: this.controlPort,
        cookiePath: this.cookiePath,
        commands: ['GETINFO circuit-status'],
      });
      const circuits = String(raw || '')
        .split(/\r?\n/)
        .filter((l) => /^\d+\s+BUILT\b/.test(l.trim()))
        .slice(0, 8)
        .map((line) => {
          const hops = [...line.matchAll(/~([A-Za-z0-9_]+)/g)].map((m) => m[1]);
          return { raw: line.trim(), hops };
        });
      return { ok: true, circuits };
    } catch (err) {
      return { ok: false, circuits: [], error: err.message || 'Could not inspect Tor circuit' };
    }
  }

  async stop({ bumpEpoch = true } = {}) {
    if (bumpEpoch) {
      this._lifecycleEpoch++;
      this._startEpoch = 0;
      this._startPromise = null;
    }
    this.state = 'stopped';
    this.bootstrapProgress = 0;
    this.socksPort = 0;
    this.controlPort = 0;
    const child = this.proc;
    this.proc = null;

    if (child && !child.killed) {
      const pgid = child.pid;
      const exitPromise = new Promise((resolve) => {
        child.once('exit', () => resolve());
      });

      const signalTarget = (sig) => {
        if (Number.isInteger(pgid) && pgid > 1) {
          try {
            process.kill(-pgid, sig);
            return;
          } catch (_e) {}
        }
        try {
          child.kill(sig);
        } catch (_e2) {}
      };

      signalTarget('SIGTERM');

      const killTimer = setTimeout(() => {
        signalTarget('SIGKILL');
      }, 1500);

      await Promise.race([
        exitPromise,
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
      clearTimeout(killTimer);
    }

    if (this.runtimeDir) {
      const dir = this.runtimeDir;
      this.runtimeDir = '';
      this.cookiePath = '';
      try {
        await fsp.rm(dir, { recursive: true, force: true });
      } catch (_e) {}
    }
    this._emit();
  }
}

const bangRouter = require('./bang_router');
const {
  DEFAULT_SIDEBAR_WIDTH,
  clampSidebarWidth,
  deriveWindowPalette,
  computeSpatialViewportLayout,
  validateSafeExternalHttpUrl,
} = require('./spatial_window_layout');
const { Menu, clipboard } = require('electron');
const EPHEMERAL_ZOOM_FACTORS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

class PrivateTorWindowManager {
  constructor({
    userDataDir,
    BrowserWindow,
    WebContentsView,
    session,
    webPreloadPath,
    privatePreloadPath,
    privateHtmlPath,
    shieldsEngine,
    faviconEngine = null,
    applyGuestHardening,
    attachSessionSecurity,
    onOpenExternalUrl = null,
    onWindowDragStop = null,
    getInitialWindowBounds = null,
    windowIconPath = '',
    isHiddenTestMode = false,
  }) {
    this.userDataDir = userDataDir;
    this.BrowserWindow = BrowserWindow;
    this.WebContentsView = WebContentsView;
    this.session = session;
    this.webPreloadPath = webPreloadPath;
    this.privatePreloadPath = privatePreloadPath;
    this.privateHtmlPath = privateHtmlPath;
    this.shieldsEngine = shieldsEngine;
    this.faviconEngine = faviconEngine;
    this.applyGuestHardening = applyGuestHardening;
    this.attachSessionSecurity = attachSessionSecurity;
    this.onOpenExternalUrl = typeof onOpenExternalUrl === 'function' ? onOpenExternalUrl : null;
    this.onWindowDragStop = typeof onWindowDragStop === 'function' ? onWindowDragStop : null;
    this.getInitialWindowBounds =
      typeof getInitialWindowBounds === 'function' ? getInitialWindowBounds : null;
    this.windowIconPath = typeof windowIconPath === 'string' ? windowIconPath : '';
    this.isHiddenTestMode = isHiddenTestMode;

    this.windows = new Map(); // winId -> record
    this.wcToWindow = new Map(); // webContents.id -> winId
    this.chromeWcToWindow = new Map(); // chrome window webContents.id -> winId
    this._nextWinSeq = 1;
    this._nextTabSeq = 1;
    this._pendingTorOpens = 0;

    this.torController = new TorDaemonController({
      userDataDir,
      onStatusChange: () => {
        this._syncAllTorProxiesAndNotify().catch(() => {});
      },
      hasActiveDemand: () => this.activeTorDemandCount() > 0,
    });
  }

  activeTorDemandCount() {
    let count = this._pendingTorOpens;
    for (const rec of this.windows.values()) {
      if (!rec.destroyed && rec.mode === 'tor') {
        count++;
      }
    }
    return count;
  }

  handleOnionLocationHeader(wcId, onionLocation) {
    if (!wcId) return;
    const winId = this.wcToWindow.get(wcId);
    if (!winId) return;
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return;
    const tab = rec.tabs.find((t) => t.wcId === wcId);
    if (tab) {
      tab.onionLocation = onionLocation || '';
      this._pushStateToChrome(rec);
    }
  }

  getWindowByWebContentsId(wcId) {
    if (!wcId) return null;
    const byChrome = this.chromeWcToWindow.get(wcId);
    if (byChrome) return this.windows.get(byChrome) || null;
    const byGuest = this.wcToWindow.get(wcId);
    if (byGuest) return this.windows.get(byGuest) || null;
    for (const rec of this.windows.values()) {
      if (!rec.destroyed && rec.win && !rec.win.isDestroyed() && rec.win.webContents.id === wcId) {
        return rec;
      }
    }
    return null;
  }

  isEphemeralWebContents(wcId) {
    return this.wcToWindow.has(wcId);
  }

  getEphemeralMeta(wcId) {
    const winId = this.wcToWindow.get(wcId);
    if (!winId) return null;
    const rec = this.windows.get(winId);
    if (!rec) return null;
    return { mode: rec.mode, isTor: rec.mode === 'tor', isEphemeral: true, winId };
  }

  async _applyProxyForRecord(rec) {
    if (!rec || rec.destroyed) return;
    if (rec.mode === 'tor') {
      const socksPort = this.torController.state === 'ready' ? this.torController.socksPort : 0;
      await rec.ses.setProxy(buildTorProxyConfig(socksPort));
    }
  }

  async _syncAllTorProxiesAndNotify() {
    const torStatus = this.torController.getStatus();
    for (const rec of this.windows.values()) {
      if (rec.destroyed) continue;
      if (rec.mode === 'tor') {
        await this._applyProxyForRecord(rec);
      }
      this._pushStateToChrome(rec, torStatus);
    }
  }

  _normalizeNavigateInput(rawInput, mode) {
    const s = String(rawInput || '').trim();
    if (!s) return 'about:blank';
    if (/^omni:\/\/start(?:\/|\?|#|$)/i.test(s)) return s;
    const bang = bangRouter.parseBangQuery(s);
    if (bang && bang.url && !bang.internalAction) {
      return bang.url;
    }
    if (/^https?:\/\//i.test(s) || /^about:/i.test(s)) return s;
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/:?#].*)?$/i.test(s) && !/\s/.test(s)) {
      return s.toLowerCase().endsWith('.onion') || s.includes('.onion/') ? `http://${s}` : `https://${s}`;
    }
    const base = mode === 'tor' ? DUCKDUCKGO_ONION_SEARCH : DEFAULT_PRIVATE_SEARCH;
    return `${base}${encodeURIComponent(s)}`;
  }

  _buildStatePayload(rec) {
    const activeTab = rec.tabs.find((t) => t.id === rec.activeTabId) || null;
    const palette = deriveWindowPalette({ mode: rec.mode });
    const layout =
      rec.lastLayout ||
      computeSpatialViewportLayout({
        contentWidth: 1180,
        contentHeight: 780,
        sidebarWidth: rec.sidebarWidth,
        sidebarCollapsed: rec.sidebarCollapsed,
        isFullscreen: rec.isFullscreen,
        dtMode: rec.dtMode,
        dtTabMatches: rec.dtTabId === rec.activeTabId,
        dtSize: rec.dtSize,
      });
    return {
      windowId: rec.id,
      mode: rec.mode,
      partition: rec.partition,
      burned: rec.destroyed,
      palette,
      sidebarCollapsed: Boolean(rec.sidebarCollapsed),
      sidebarWidth: clampSidebarWidth(rec.sidebarWidth),
      isFullscreen: Boolean(rec.isFullscreen),
      findBarOpen: Boolean(rec.findBarOpen),
      activeTabId: rec.activeTabId,
      zoomPercent: activeTab ? Math.round((activeTab.zoomFactor || 1) * 100) : 100,
      devToolsMode: rec.dtMode || 'closed',
      devToolsOpen: Boolean(rec.dtMode && rec.dtMode !== 'closed'),
      dtSize: Number(rec.dtSize) || 240,
      dtBarRect: layout.dtBarRect || null,
      torStatus: this.torController.getStatus(),
      tabs: rec.tabs.map((t) => {
        const wc = t.view && !t.view.webContents.isDestroyed() ? t.view.webContents : null;
        const audible =
          wc && typeof wc.isCurrentlyAudible === 'function'
            ? Boolean(wc.isCurrentlyAudible())
            : Boolean(t.audible);
        const muted =
          wc && typeof wc.isAudioMuted === 'function'
            ? Boolean(wc.isAudioMuted())
            : Boolean(t.muted);
        return {
          id: t.id,
          title: t.title || (rec.mode === 'tor' ? 'Tor Private Tab' : 'Private Tab'),
          url: t.url || '',
          favicon: t.favicon || '',
          loading: Boolean(t.loading),
          audible,
          isAudible: audible,
          muted,
          isMuted: muted,
          onionLocation: t.onionLocation || '',
          isOnion: isOnionUrl(t.url || ''),
          canGoBack: Boolean(
            wc && (wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack?.())
          ),
          canGoForward: Boolean(
            wc && (wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward?.())
          ),
        };
      }),
    };
  }

  _pushToast(rec, message) {
    if (!rec || rec.destroyed || !rec.win || rec.win.isDestroyed()) return;
    try {
      rec.win.webContents.send('omni-private:toast', String(message || ''));
    } catch (_e) {}
  }

  _pushStateToChrome(rec) {
    if (!rec || rec.destroyed || !rec.win || rec.win.isDestroyed()) return;
    try {
      rec.win.webContents.send('omni-private:state', this._buildStatePayload(rec));
    } catch (_e) {}
  }

  _setSidebarState(rec, collapsed) {
    if (!rec || rec.destroyed || !rec.win || rec.win.isDestroyed()) return;
    rec.sidebarCollapsed = Boolean(collapsed);
    if (typeof rec.win.setWindowButtonVisibility === 'function') {
      try {
        rec.win.setWindowButtonVisibility(!rec.sidebarCollapsed);
      } catch (_e) {}
    }
    this._layoutActiveTab(rec);
    this._pushStateToChrome(rec);
  }

  _layoutActiveTab(rec) {
    if (!rec || rec.destroyed || !rec.win || rec.win.isDestroyed()) return;
    const [w, h] = rec.win.getContentSize();
    const layout = computeSpatialViewportLayout({
      contentWidth: w,
      contentHeight: h,
      sidebarWidth: rec.sidebarWidth,
      sidebarCollapsed: rec.sidebarCollapsed,
      isFullscreen: rec.isFullscreen,
      dtMode: rec.dtMode,
      dtTabMatches: rec.dtTabId === rec.activeTabId,
      dtSize: rec.dtSize,
    });
    rec.lastLayout = layout;
    const showNativeViews = !rec.overlayOpen;
    const topReserve = showNativeViews
      ? Math.max(rec.topPeekOpen && rec.sidebarCollapsed ? 46 : 0, rec.findBarOpen ? 48 : 0)
      : 0;
    const topPeekOffset =
      topReserve > 0
        ? Math.max(0, topReserve - layout.paneBounds.y)
        : 0;
    const effectivePaneBounds =
      topPeekOffset > 0
        ? {
            ...layout.paneBounds,
            y: layout.paneBounds.y + topPeekOffset,
            height: Math.max(80, layout.paneBounds.height - topPeekOffset),
          }
        : layout.paneBounds;

    for (const tab of rec.tabs) {
      if (!tab.view || tab.view.webContents.isDestroyed()) continue;
      const isActive = tab.id === rec.activeTabId;
      const visible = showNativeViews && isActive;
      tab.view.setVisible(visible);
      if (isActive) {
        if (typeof tab.view.setBorderRadius === 'function') {
          tab.view.setBorderRadius(layout.radius);
        }
        tab.view.setBounds(effectivePaneBounds);
        if (showNativeViews && layout.dtOpen && rec.dtView && !rec.dtView.webContents.isDestroyed()) {
          if (typeof rec.dtView.setBorderRadius === 'function') {
            rec.dtView.setBorderRadius(layout.radius);
          }
          rec.dtView.setVisible(true);
          rec.dtView.setBounds(layout.dtBounds);
        }
      }
    }
    if ((!showNativeViews || !layout.dtOpen) && rec.dtView && !rec.dtView.webContents.isDestroyed()) {
      rec.dtView.setVisible(false);
      rec.dtView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    }
  }

  _getActiveWebContents(rec) {
    if (!rec || rec.destroyed) return null;
    const tab = rec.tabs.find((t) => t.id === rec.activeTabId);
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return null;
    return tab.view.webContents;
  }

  _zoomActiveTab(rec, zoomAction) {
    const wc = this._getActiveWebContents(rec);
    const tab = rec.tabs.find((t) => t.id === rec.activeTabId);
    if (!wc || !tab) return false;
    let next = 1;
    if (zoomAction !== 'zoom-reset') {
      const cur = Number(wc.getZoomFactor?.() || 1);
      if (zoomAction === 'zoom-in') {
        next = EPHEMERAL_ZOOM_FACTORS.find((f) => f > cur + 0.01) || EPHEMERAL_ZOOM_FACTORS[EPHEMERAL_ZOOM_FACTORS.length - 1];
      } else if (zoomAction === 'zoom-out') {
        next = [...EPHEMERAL_ZOOM_FACTORS].reverse().find((f) => f < cur - 0.01) || EPHEMERAL_ZOOM_FACTORS[0];
      }
    }
    try { wc.setZoomFactor(next); } catch (_e) {}
    tab.zoomFactor = next;
    this._pushToast(rec, `Zoom ${Math.round(next * 100)}%`);
    this._pushStateToChrome(rec);
    return true;
  }

  async toggleDevTools(winId, forceMode = '') {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed || !rec.win || rec.win.isDestroyed()) return false;
    const wc = this._getActiveWebContents(rec);
    if (!wc || wc.isDestroyed()) return false;
    const targetTabId = rec.activeTabId;

    if (!forceMode && rec.dtMode && rec.dtMode !== 'closed' && rec.dtTabId === targetTabId) {
      await this.closeDevTools(winId);
      return true;
    }
    const nextMode =
      forceMode === 'right' || forceMode === 'bottom' || forceMode === 'detach'
        ? forceMode
        : rec.dtMode === 'right'
          ? 'right'
          : 'bottom';

    if (nextMode === 'detach') {
      rec._reattachingDt = true;
      try { wc.closeDevTools(); } catch (_e) {} finally {
        rec._reattachingDt = false;
      }
      if (rec.dtDetachWin && !rec.dtDetachWin.isDestroyed()) rec.dtDetachWin.destroy();
      const dtWin = new this.BrowserWindow({
        width: 820,
        height: 540,
        title: rec.mode === 'tor' ? 'Tor Private DevTools' : 'Private DevTools',
        backgroundColor: '#1a1b26',
        show: !this.isHiddenTestMode,
      });
      rec.dtDetachWin = dtWin;
      dtWin.on('closed', () => {
        if (rec.dtDetachWin === dtWin) {
          rec.dtDetachWin = null;
          rec.dtMode = 'closed';
          if (!rec.destroyed && rec.win && !rec.win.isDestroyed()) {
            this._pushStateToChrome(rec);
          }
        }
      });
      wc.setDevToolsWebContents(dtWin.webContents);
      wc.openDevTools();
      rec.dtMode = 'detach';
      rec.dtTabId = targetTabId;
      this._layoutActiveTab(rec);
      this._pushStateToChrome(rec);
      return true;
    }

    if (rec.dtDetachWin && !rec.dtDetachWin.isDestroyed()) {
      rec.dtDetachWin.destroy();
      rec.dtDetachWin = null;
    }
    if (!rec.dtView || rec.dtView.webContents.isDestroyed()) {
      rec.dtView = new this.WebContentsView({
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
      });
      if (typeof rec.dtView.setBackgroundColor === 'function') {
        rec.dtView.setBackgroundColor('#1b1d28');
      }
      rec.win.contentView.addChildView(rec.dtView);
    }
    if (rec.dtTabId !== targetTabId || !rec.dtMode || rec.dtMode === 'closed' || rec.dtMode === 'detach') {
      rec._reattachingDt = true;
      try {
        try { wc.closeDevTools(); } catch (_e) {}
        wc.setDevToolsWebContents(rec.dtView.webContents);
        wc.openDevTools();
      } finally {
        rec._reattachingDt = false;
      }
    }
    rec.dtMode = nextMode;
    rec.dtTabId = targetTabId;
    this._layoutActiveTab(rec);
    this._pushStateToChrome(rec);
    return true;
  }

  async closeDevTools(winId) {
    const rec = this.windows.get(winId);
    if (!rec) return;
    const dtTab = rec.tabs.find((t) => t.id === rec.dtTabId) || null;
    const wc = (dtTab && dtTab.view && !dtTab.view.webContents.isDestroyed() ? dtTab.view.webContents : null) || this._getActiveWebContents(rec);
    if (wc && !wc.isDestroyed()) {
      rec._reattachingDt = true;
      try { wc.closeDevTools(); } catch (_e) {} finally {
        rec._reattachingDt = false;
      }
    }
    if (rec.dtDetachWin && !rec.dtDetachWin.isDestroyed()) {
      rec.dtDetachWin.destroy();
      rec.dtDetachWin = null;
    }
    rec.dtMode = 'closed';
    rec.dtTabId = null;
    if (!rec.destroyed && rec.win && !rec.win.isDestroyed()) {
      this._layoutActiveTab(rec);
      this._pushStateToChrome(rec);
    }
  }

  _attachEphemeralContextMenu(rec, wc) {
    if (!wc || wc.isDestroyed()) return;
    wc.on('context-menu', (_event, params) => {
      if (rec.destroyed || wc.isDestroyed()) return;
      const items = [];
      if (params.linkURL && /^https?:\/\//i.test(params.linkURL)) {
        items.push(
          {
            label: rec.mode === 'tor' ? 'Open Link in New Tor Tab' : 'Open Link in New Private Tab',
            click: () => this.createTab(rec.id, params.linkURL).catch(() => {}),
          },
          ...(rec.mode === 'private' && validateSafeExternalHttpUrl(params.linkURL, { isTor: false }).ok
            ? [
                {
                  label: 'Open Link in Default Browser',
                  click: () => {
                    this.openExternalUrl(rec.id, params.linkURL).catch(() => {});
                  },
                },
              ]
            : []),
          {
            label: 'Copy Link Address',
            click: () => {
              clipboard.writeText(params.linkURL);
              this._pushToast(rec, 'Copied Link');
            },
          },
          { type: 'separator' }
        );
      }
      if (params.mediaType === 'image' && params.srcURL) {
        items.push(
          {
            label: 'Copy Image',
            click: () => { if (!wc.isDestroyed()) wc.copyImageAt(params.x, params.y); },
          },
          {
            label: 'Save Image As…',
            click: () => { if (!wc.isDestroyed()) wc.downloadURL(params.srcURL); },
          },
          { type: 'separator' }
        );
      }
      const selected = String(params.selectionText || '').trim();
      if (selected) {
        const shortSel = selected.length > 26 ? `${selected.slice(0, 26)}…` : selected;
        items.push(
          { role: 'copy', label: 'Copy' },
          {
            label: `Translate “${shortSel}” with Omni AI`,
            click: () => {
              if (!wc.isDestroyed()) {
                wc.send('arc:guest-trigger-selection-ai', {
                  action: 'translate',
                  selectedText: selected.slice(0, 4000),
                  x: params.x,
                  y: params.y,
                });
              }
            },
          },
          {
            label: `Explain “${shortSel}” with Omni AI`,
            click: () => {
              if (!wc.isDestroyed()) {
                wc.send('arc:guest-trigger-selection-ai', {
                  action: 'explain',
                  selectedText: selected.slice(0, 4000),
                  x: params.x,
                  y: params.y,
                });
              }
            },
          },
          {
            label: rec.mode === 'tor' ? `Search DuckDuckGo Tor for “${shortSel}”` : `Search Privately for “${shortSel}”`,
            click: () => this.createTab(rec.id, this._normalizeNavigateInput(selected, rec.mode)).catch(() => {}),
          },
          { type: 'separator' }
        );
      }
      if (params.isEditable) {
        items.push({ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' });
      } else {
        const canBack = wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack();
        const canFwd = wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward();
        items.push(
          { label: 'Back', enabled: canBack, click: () => wc.goBack() },
          { label: 'Forward', enabled: canFwd, click: () => wc.goForward() },
          { label: 'Reload', click: () => wc.reload() },
          { type: 'separator' },
          {
            label: 'Copy Page URL',
            click: () => {
              clipboard.writeText(wc.getURL() || '');
              this._pushToast(rec, 'Copied Page URL');
            },
          },
          ...(rec.mode === 'private' && validateSafeExternalHttpUrl(wc.getURL() || '', { isTor: false }).ok
            ? [
                {
                  label: 'Open Page in Default Browser (⌥⌘B)',
                  click: () => {
                    this.openExternalUrl(rec.id, wc.getURL() || '').catch(() => {});
                  },
                },
              ]
            : []),
          { type: 'separator' }
        );
      }
      items.push(
        {
          label: 'Inspect Element',
          click: async () => {
            if (!rec.dtMode || rec.dtMode === 'closed') {
              await this.toggleDevTools(rec.id, 'bottom');
            }
            wc.inspectElement(params.x, params.y);
          },
        },
        {
          label: rec.dtMode && rec.dtMode !== 'closed' ? 'Close Developer Tools' : 'Toggle Developer Tools',
          click: () => this.toggleDevTools(rec.id),
        }
      );
      Menu.buildFromTemplate(items).popup({
        window: rec.win && !rec.win.isDestroyed() ? rec.win : undefined,
      });
    });
  }

  async dispatchMenuCommand(winId, cmd, payload) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return false;
    const wc = this._getActiveWebContents(rec);
    switch (cmd) {
      case 'new-tab':
      case 'command-bar-new':
        await this.createTab(winId, 'about:blank');
        if (rec.sidebarCollapsed) this._setSidebarState(rec, false);
        rec.win?.webContents.send('omni-private:focus-url');
        return true;
      case 'toggle-sidebar':
        this._setSidebarState(rec, typeof payload?.collapsed === 'boolean' ? payload.collapsed : !rec.sidebarCollapsed);
        return true;
      case 'close-active-tab':
        if (rec.win && !rec.win.isDestroyed()) {
          rec.win.webContents.send('arc:command', 'close-active-tab');
        } else if (rec.activeTabId) {
          await this.closeTab(winId, rec.activeTabId);
        }
        return true;
      case 'close-tab':
        if (rec.activeTabId) await this.closeTab(winId, rec.activeTabId);
        return true;
      case 'reload':
      case 'reload-page':
        if (wc) wc.reload();
        return true;
      case 'hard-reload':
      case 'hard-reload-page':
        if (wc && !wc.isDestroyed()) wc.reloadIgnoringCache();
        return true;
      case 'empty-cache-hard-reload':
      case 'empty-cache-hard-reload-page':
        if (wc && !wc.isDestroyed()) {
          if (wc.session && typeof wc.session.clearCache === 'function') {
            await wc.session.clearCache().catch(() => {});
          }
          if (!wc.isDestroyed()) wc.reloadIgnoringCache();
        }
        return true;
      case 'stop':
        if (wc && !wc.isDestroyed()) wc.stop();
        return true;
      case 'back':
      case 'nav-back':
        if (wc && (wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack())) wc.goBack();
        return true;
      case 'forward':
      case 'nav-forward':
        if (wc && (wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward())) wc.goForward();
        return true;
      case 'focus-url':
      case 'command-bar-url':
      case 'focus-omnibar':
        if (rec.sidebarCollapsed) this._setSidebarState(rec, false);
        rec.win?.webContents.send('omni-private:focus-url');
        return true;
      case 'find':
      case 'find-in-page':
        if (rec.sidebarCollapsed) this._setSidebarState(rec, false);
        rec.win?.webContents.send('arc:command', 'find', payload);
        return true;
      case 'find-next':
      case 'find-prev':
        rec.win?.webContents.send('arc:command', cmd, payload);
        return true;
      case 'devtools':
      case 'inspect-webpage':
        return this.toggleDevTools(winId, payload?.mode || '');
      case 'toggle-docked-devtools': {
        const nextMode = rec.dtMode === 'bottom' ? 'right' : rec.dtMode === 'right' ? 'detach' : 'bottom';
        return this.toggleDevTools(winId, nextMode);
      }
      case 'view-source': {
        const curUrl = String(wc?.getURL?.() || '').trim();
        if (curUrl && !/^view-source:/i.test(curUrl) && curUrl !== 'about:blank') {
          await this.createTab(winId, `view-source:${curUrl}`);
        }
        return true;
      }
      case 'zoom-in':
      case 'zoom-out':
      case 'zoom-reset':
        return this._zoomActiveTab(rec, cmd);
      case 'print-page':
        if (wc) wc.print({ silent: false, printBackground: true }, () => {});
        return true;
      case 'copy-url':
        if (wc) {
          clipboard.writeText(wc.getURL() || '');
          this._pushToast(rec, 'Copied URL');
        }
        return true;
      case 'open-in-default-browser': {
        const res = await this.openExternalUrl(winId, payload?.url || '');
        return Boolean(res?.ok);
      }
      default:
        return false;
    }
  }

  async handleExtraAction(winId, type, payload = {}) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return { ok: false, error: 'Window closed' };
    const wc = this._getActiveWebContents(rec);
    if (type === 'find-in-page') {
      if (wc && payload.text) {
        wc.findInPage(String(payload.text), {
          forward: payload.forward !== false,
          findNext: Boolean(payload.findNext),
        });
      }
      return { ok: true };
    }
    if (type === 'stop-find') {
      if (wc) wc.stopFindInPage('clearSelection');
      return { ok: true };
    }
    if (type === 'zoom') {
      return { ok: this._zoomActiveTab(rec, payload.zoomAction || 'zoom-reset') };
    }
    if (type === 'devtools-mode') {
      if (payload.mode === 'closed') {
        await this.closeDevTools(winId);
        return { ok: true };
      }
      return { ok: await this.toggleDevTools(winId, payload.mode || '') };
    }
    if (type === 'devtools-resize') {
      rec.dtSize = Math.max(160, Math.min(820, Number(payload.size) || 240));
      this._layoutActiveTab(rec);
      this._pushStateToChrome(rec);
      return { ok: true, ...this._buildStatePayload(rec) };
    }
    if (type === 'print-page') {
      if (wc) wc.print({ silent: false, printBackground: true }, () => {});
      return { ok: true };
    }
    if (type === 'toggle-sidebar') {
      this._setSidebarState(
        rec,
        typeof payload.collapsed === 'boolean' ? payload.collapsed : !rec.sidebarCollapsed
      );
      return this._buildStatePayload(rec);
    }
    if (type === 'set-sidebar-width') {
      rec.sidebarWidth = clampSidebarWidth(payload.width);
      this._layoutActiveTab(rec);
      this._pushStateToChrome(rec);
      return this._buildStatePayload(rec);
    }
    if (type === 'set-overlay-open') {
      const nextOverlayOpen = Boolean(payload.open);
      const nextTopPeekOpen = Boolean(payload.topPeek);
      if (rec.overlayOpen !== nextOverlayOpen || rec.topPeekOpen !== nextTopPeekOpen) {
        rec.overlayOpen = nextOverlayOpen;
        rec.topPeekOpen = nextTopPeekOpen;
        this._layoutActiveTab(rec);
      }
      return { ok: true, overlayOpen: rec.overlayOpen, topPeekOpen: rec.topPeekOpen };
    }
    if (type === 'set-find-bar-open') {
      const nextOpen = Boolean(payload?.open ?? payload?.findBarOpen);
      if (Boolean(rec.findBarOpen) !== nextOpen) {
        rec.findBarOpen = nextOpen;
        this._layoutActiveTab(rec);
        this._pushStateToChrome(rec);
      }
      return { ok: true, findBarOpen: Boolean(rec.findBarOpen) };
    }
    if (type === 'toggle-mute') {
      const targetTab = rec.tabs.find((t) => t.id === (payload?.tabId || rec.activeTabId));
      const targetWc =
        targetTab?.view && !targetTab.view.webContents.isDestroyed()
          ? targetTab.view.webContents
          : null;
      if (!targetTab || !targetWc) return { ok: false, error: 'Tab unavailable' };
      const curMuted =
        typeof targetWc.isAudioMuted === 'function'
          ? Boolean(targetWc.isAudioMuted())
          : Boolean(targetTab.muted);
      const nextMuted = typeof payload?.muted === 'boolean' ? payload.muted : !curMuted;
      if (typeof targetWc.setAudioMuted === 'function') {
        targetWc.setAudioMuted(nextMuted);
      }
      targetTab.muted = nextMuted;
      this._pushStateToChrome(rec);
      return { ok: true, tabId: targetTab.id, muted: nextMuted, isMuted: nextMuted };
    }
    if (type === 'start-zap') {
      const targetTab = payload?.tabId
        ? rec.tabs.find((t) => t.id === String(payload.tabId))
        : rec.tabs.find((t) => t.id === rec.activeTabId);
      const targetWc =
        targetTab?.view && !targetTab.view.webContents.isDestroyed()
          ? targetTab.view.webContents
          : wc;
      if (!targetWc) return { ok: false, error: 'Active tab unavailable' };
      targetWc.send?.('arc:guest-start-zap');
      return { ok: true };
    }
    if (type === 'open-external') {
      return this.openExternalUrl(winId, payload?.url || '');
    }
    return null;
  }

  /**
   * Opens a validated http/https URL in the OS default browser from Private mode ONLY.
   * Strictly fail-closed blocked in Tor mode to prevent clearnet leaks.
   */
  async openExternalUrl(winId, explicitUrl = '') {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return { ok: false, error: 'Window closed' };
    if (rec.mode === 'tor') {
      const msg = 'Blocked in Tor mode to prevent clearnet leak';
      this._pushToast(rec, msg);
      return { ok: false, error: msg };
    }
    const wc = this._getActiveWebContents(rec);
    const activeTab = rec.tabs.find((t) => t.id === rec.activeTabId);
    const rawUrl = String(explicitUrl || wc?.getURL?.() || activeTab?.url || '').trim();
    const check = validateSafeExternalHttpUrl(rawUrl, { isTor: false });
    if (!check.ok) {
      this._pushToast(rec, check.error);
      return check;
    }
    if (typeof this.onOpenExternalUrl === 'function') {
      const res = await this.onOpenExternalUrl(check.href, { isTor: false, silentToast: true });
      if (res && res.ok === false) {
        this._pushToast(rec, res.error || 'Failed to open default browser');
        return res;
      }
      this._pushToast(rec, 'Opened in Default Browser (Outside Private)');
      return { ok: true, url: check.href };
    }
    return { ok: false, error: 'External browser handoff unavailable' };
  }

  async openWindow({ mode = 'private', initialUrl = '' } = {}) {
    const winMode = mode === 'tor' ? 'tor' : 'private';
    let pendingTracked = false;
    if (winMode === 'tor') {
      this._pendingTorOpens++;
      pendingTracked = true;
    }
    try {
      const winId = `ephem_${this._nextWinSeq++}`;
      const partition = buildEphemeralPartitionName(winMode, winId);
      const ses = this.session.fromPartition(partition);

      if (typeof this.attachSessionSecurity === 'function') {
        this.attachSessionSecurity(ses, {
          partition,
          isEphemeral: true,
          isTor: winMode === 'tor',
        });
      } else if (this.shieldsEngine) {
        this.shieldsEngine.attachToSessionObject?.(ses, { isEphemeral: true, isTor: winMode === 'tor' });
      }

      if (winMode === 'tor') {
        // Fail-closed proxy BEFORE creating any view or navigating
        if (
          this.torController.getStatus().installed &&
          (this.torController.state === 'stopped' || this.torController.state === 'error')
        ) {
          this.torController.start().catch(() => {});
        }
        const socksPort = this.torController.state === 'ready' ? this.torController.socksPort : 0;
        await ses.setProxy(buildTorProxyConfig(socksPort));
      }

      const palette = deriveWindowPalette({ mode: winMode });
      let initBounds = null;
      try {
        initBounds = this.getInitialWindowBounds ? this.getInitialWindowBounds(winMode) : null;
      } catch (_e) {}
      const winOpts = {
        width: Number.isFinite(Number(initBounds?.width)) ? Math.max(680, Math.round(Number(initBounds.width))) : 1180,
        height: Number.isFinite(Number(initBounds?.height)) ? Math.max(460, Math.round(Number(initBounds.height))) : 780,
        ...(initBounds?.x !== undefined && initBounds?.y !== undefined
          ? { x: Math.round(Number(initBounds.x)), y: Math.round(Number(initBounds.y)) }
          : {}),
        minWidth: 680,
        minHeight: 460,
        title: winMode === 'tor' ? 'Omni Browser — Tor Private Window' : 'Omni Browser — Private Window',
        frame: false,
        roundedCorners: true,
        hasShadow: true,
        backgroundColor: palette.frameMatte,
        show: !this.isHiddenTestMode,
        webPreferences: {
          preload: this.privatePreloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: false,
        },
      };
      if (process.platform === 'linux' && this.windowIconPath && fs.existsSync(this.windowIconPath)) {
        winOpts.icon = this.windowIconPath;
      }
      const win = new this.BrowserWindow(winOpts);

      const chromeWcId = win.webContents.id;
      win.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));
      win.webContents.on?.('will-navigate', (e, u) => {
        if (!String(u || '').startsWith('file://')) e.preventDefault?.();
      });
      win.webContents.on?.('will-redirect', (e, u) => {
        if (!String(u || '').startsWith('file://')) e.preventDefault?.();
      });

      const rec = {
        id: winId,
        mode: winMode,
        partition,
        ses,
        win,
        chromeWcId,
        tabs: [],
        activeTabId: '',
        sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
        sidebarCollapsed: false,
        isFullscreen: false,
        overlayOpen: false,
        topPeekOpen: false,
        findBarOpen: false,
        lastLayout: null,
        chromeHeight: 92,
        dtSize: 240,
        _reattachingDt: false,
        destroyed: false,
      };
      this.windows.set(winId, rec);
      // Window is tracked in this.windows; release pending open count immediately so a close
      // during win.loadFile triggers zero-demand daemon shutdown inside _cleanupRecord.
      if (pendingTracked) {
        this._pendingTorOpens = Math.max(0, this._pendingTorOpens - 1);
        pendingTracked = false;
      }

      this.chromeWcToWindow.set(chromeWcId, rec.id);
      win.webContents.on('before-input-event', (event, input) => {
        this._handleExtraShortcutInput(rec, event, input);
        if (!event.defaultPrevented) {
          this._handleShortcutInput(rec, event, input);
        }
      });

      win.on('resize', () => {
        if (rec.destroyed || win.isDestroyed()) return;
        this._layoutActiveTab(rec);
        if (rec.dtMode === 'bottom' || rec.dtMode === 'right') {
          this._pushStateToChrome(rec);
        }
      });
      win.on('focus', () => {
        if (rec.destroyed || win.isDestroyed()) return;
        try {
          win.webContents.send('arc:window-focus', true);
          win.webContents.send('arc:command', 'window-focus-state', { focused: true });
        } catch (_e) {}
      });
      win.on('blur', () => {
        this.onWindowDragStop?.();
        if (rec.destroyed || win.isDestroyed()) return;
        try {
          win.webContents.send('arc:window-focus', false);
          win.webContents.send('arc:command', 'window-focus-state', { focused: false });
        } catch (_e) {}
      });
      win.on('maximize', () => {
        if (rec.destroyed || win.isDestroyed()) return;
        try {
          win.webContents.send('arc:command', 'window-maximized-state', { maximized: true });
        } catch (_e) {}
      });
      win.on('unmaximize', () => {
        if (rec.destroyed || win.isDestroyed()) return;
        try {
          win.webContents.send('arc:command', 'window-maximized-state', { maximized: false });
        } catch (_e) {}
      });
      win.on('enter-full-screen', () => {
        if (rec.destroyed || win.isDestroyed()) return;
        rec.isFullscreen = true;
        this._layoutActiveTab(rec);
        this._pushStateToChrome(rec);
        try {
          win.webContents.send('arc:fullscreen-changed', true);
          win.webContents.send('arc:command', 'fullscreen-state', { fullscreen: true, fullScreen: true });
        } catch (_e) {}
      });
      win.on('leave-full-screen', () => {
        if (rec.destroyed || win.isDestroyed()) return;
        rec.isFullscreen = false;
        this._layoutActiveTab(rec);
        this._pushStateToChrome(rec);
        try {
          win.webContents.send('arc:fullscreen-changed', false);
          win.webContents.send('arc:command', 'fullscreen-state', { fullscreen: false, fullScreen: false });
        } catch (_e) {}
      });
      win.on('closed', () => {
        this.onWindowDragStop?.();
        this.chromeWcToWindow.delete(chromeWcId);
        if (rec.dtDetachWin && !rec.dtDetachWin.isDestroyed()) {
          try { rec.dtDetachWin.destroy(); } catch (_e) {}
        }
        this._cleanupRecord(rec).catch(() => {});
      });

      await win.loadFile(this.privateHtmlPath, { query: { mode: winMode, windowId: winId } });
      if (rec.destroyed || win.isDestroyed()) return null;

      const startTarget = initialUrl
        ? initialUrl
        : `omni://start?mode=${winMode}&windowId=${encodeURIComponent(winId)}`;
      await this.createTab(winId, startTarget);
      if (rec.destroyed || win.isDestroyed()) return null;
      return this._buildStatePayload(rec);
    } finally {
      if (pendingTracked) {
        this._pendingTorOpens = Math.max(0, this._pendingTorOpens - 1);
        pendingTracked = false;
      }
      if (
        winMode === 'tor' &&
        this.activeTorDemandCount() === 0 &&
        (this.torController.state === 'ready' ||
          this.torController.state === 'bootstrapping' ||
          this.torController._startPromise)
      ) {
        this.torController.stop().catch(() => {});
      }
    }
  }

  _handleExtraShortcutInput(rec, event, input) {
    if (!rec || rec.destroyed || input.type !== 'keyDown') return;
    const cmdOrCtrl = process.platform === 'darwin' ? input.meta : input.control;
    const k = String(input.key || '').toLowerCase();

    if (cmdOrCtrl && !input.alt && !input.shift && k === 's') {
      event.preventDefault();
      this._setSidebarState(rec, !rec.sidebarCollapsed);
      return;
    }
    if (cmdOrCtrl && !input.alt && k === 'f') {
      event.preventDefault();
      if (rec.sidebarCollapsed) this._setSidebarState(rec, false);
      rec.win?.webContents.send('arc:command', 'find');
      return;
    }
    if (cmdOrCtrl && !input.alt && k === 'g') {
      event.preventDefault();
      rec.win?.webContents.send('arc:command', input.shift ? 'find-prev' : 'find-next');
      return;
    }
    if ((cmdOrCtrl && input.alt && k === 'i') || input.key === 'F12') {
      event.preventDefault();
      this.toggleDevTools(rec.id).catch(() => {});
      return;
    }
    if (cmdOrCtrl && !input.alt && k === 'p') {
      event.preventDefault();
      this.dispatchMenuCommand(rec.id, 'print-page').catch(() => {});
      return;
    }
    if (cmdOrCtrl && !input.alt && (k === '=' || k === '+' || k === '-' || k === '0')) {
      event.preventDefault();
      const act = k === '0' ? 'zoom-reset' : k === '-' ? 'zoom-out' : 'zoom-in';
      this._zoomActiveTab(rec, act);
    }
  }

  _handleShortcutInput(rec, event, input) {
    if (!rec || rec.destroyed || input.type !== 'keyDown') return;
    const cmdOrCtrl = process.platform === 'darwin' ? input.meta : input.control;
    if (!cmdOrCtrl) return;
    const k = String(input.key || '').toLowerCase();

    if (input.shift && !input.alt && k === 'w') {
      event.preventDefault();
      this.burnSession(rec.id).catch(() => {});
      return;
    }
    if (input.shift && !input.alt && k === 'l' && rec.mode === 'tor') {
      event.preventDefault();
      this.requestNewTorCircuit(rec.id).catch(() => {});
      return;
    }
    if (!input.shift && input.alt && (k === 'b' || String(input.code || '') === 'KeyB')) {
      event.preventDefault();
      this.openExternalUrl(rec.id).catch(() => {});
      return;
    }
    if (!input.shift && !input.alt) {
      if (k === 't') {
        event.preventDefault();
        this.createTab(rec.id, 'about:blank')
          .then(() => {
            if (rec.destroyed || !rec.win || rec.win.isDestroyed()) return;
            if (rec.sidebarCollapsed) this._setSidebarState(rec, false);
            rec.win.webContents.send('omni-private:focus-url');
          })
          .catch(() => {});
      } else if (k === 'l') {
        event.preventDefault();
        if (rec.sidebarCollapsed) this._setSidebarState(rec, false);
        if (rec.win && !rec.win.isDestroyed()) {
          rec.win.webContents.send('omni-private:focus-url');
        }
      } else if (k === 'w') {
        event.preventDefault();
        if (rec.win && !rec.win.isDestroyed()) {
          rec.win.webContents.send('arc:command', 'close-active-tab');
        } else if (rec.activeTabId) {
          this.closeTab(rec.id, rec.activeTabId).catch(() => {});
        }
      } else if (k === 'r') {
        event.preventDefault();
        const tab = rec.tabs.find((t) => t.id === rec.activeTabId);
        if (tab?.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.reload();
      } else if (k === '[') {
        event.preventDefault();
        const tab = rec.tabs.find((t) => t.id === rec.activeTabId);
        if (tab?.view && tab.view.webContents.canGoBack()) tab.view.webContents.goBack();
      } else if (k === ']') {
        event.preventDefault();
        const tab = rec.tabs.find((t) => t.id === rec.activeTabId);
        if (tab?.view && tab.view.webContents.canGoForward()) tab.view.webContents.goForward();
      }
    }
  }

  async createTab(winId, initialUrl = 'about:blank') {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed || rec.win.isDestroyed()) return null;

    await this._applyProxyForRecord(rec);
    if (rec.destroyed || !rec.win || rec.win.isDestroyed()) return null;

    const tabId = `ptab_${this._nextTabSeq++}`;
    const view = new this.WebContentsView({
      webPreferences: {
        partition: rec.partition,
        preload: this.webPreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: true,
        sandbox: true,
        spellcheck: false,
        navigateOnDragDrop: false,
      },
    });
    view.setBackgroundColor(rec.mode === 'tor' ? '#171026' : '#151629');
    rec.win.contentView.addChildView(view);

    const wc = view.webContents;
    const wcId = wc.id;
    this.wcToWindow.set(wcId, winId);

    const tabRec = {
      id: tabId,
      wcId,
      view,
      title: rec.mode === 'tor' ? 'Tor New Tab' : 'Private New Tab',
      url: initialUrl || 'about:blank',
      favicon: '',
      loading: false,
      muted: false,
      audible: false,
      onionLocation: '',
    };
    rec.tabs.push(tabRec);
    rec.activeTabId = tabId;

    if (typeof this.applyGuestHardening === 'function') {
      this.applyGuestHardening(wc, {
        kind: rec.mode === 'tor' ? 'tor' : 'private',
        tabId,
        isTor: rec.mode === 'tor',
        isEphemeral: true,
        windowId: winId,
      });
    }

    this._attachEphemeralContextMenu(rec, wc);
    wc.on?.('audio-state-changed', (ev) => {
      if (rec.destroyed || wc.isDestroyed()) return;
      const audible = Boolean(
        ev?.audible ?? (typeof wc.isCurrentlyAudible === 'function' ? wc.isCurrentlyAudible() : false)
      );
      const muted =
        typeof wc.isAudioMuted === 'function' ? Boolean(wc.isAudioMuted()) : Boolean(tabRec.muted);
      if (tabRec.audible !== audible || tabRec.muted !== muted) {
        tabRec.audible = audible;
        tabRec.muted = muted;
        this._pushStateToChrome(rec);
      }
    });
    wc.on('found-in-page', (_ev, res) => {
      if (!rec.destroyed && rec.win && !rec.win.isDestroyed()) {
        rec.win.webContents.send('arc:command', 'found-in-page-result', res);
      }
    });
    wc.on('devtools-closed', () => {
      if (rec.destroyed || rec._reattachingDt || rec.dtTabId !== tabId) return;
      if (!wc.isDestroyed() && typeof wc.isDevToolsOpened === 'function' && wc.isDevToolsOpened()) {
        return;
      }
      this.closeDevTools(winId);
    });
    wc.on('before-input-event', (event, input) => {
      this._handleExtraShortcutInput(rec, event, input);
      if (!event.defaultPrevented) {
        this._handleShortcutInput(rec, event, input);
      }
    });
    wc.setWindowOpenHandler((details) => {
      if (details.url && /^https?:\/\//i.test(details.url)) {
        this.createTab(winId, details.url).catch(() => {});
      }
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event, targetUrl) => {
      const urlStr = String(targetUrl || '');
      const allowedScheme =
        /^(https?|about):/i.test(urlStr) || /^omni:\/\/start(?:\/|\?|#|$)/i.test(urlStr);
      if (!urlStr || !allowedScheme) {
        event.preventDefault();
        if (rec.win && !rec.win.isDestroyed()) {
          rec.win.webContents.send('omni-private:toast', 'Navigation blocked: scheme not allowed in Private/Tor mode');
        }
      }
    });
    wc.on('will-redirect', (event, targetUrl) => {
      if (
        !targetUrl ||
        !/^(https?|about):/i.test(targetUrl) ||
        targetUrl.startsWith('omni:') ||
        targetUrl.startsWith('magnet:') ||
        /\.torrent($|\?)/i.test(targetUrl)
      ) {
        event.preventDefault();
        if (rec.win && !rec.win.isDestroyed()) {
          rec.win.webContents.send('omni-private:toast', 'Redirect blocked: scheme/content not allowed in Private/Tor mode');
        }
      }
    });
    wc.on('did-create-window', (childWin) => {
      if (childWin && !childWin.isDestroyed() && childWin.webContents) {
        childWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      }
    });
    wc.on('did-start-loading', () => {
      tabRec.loading = true;
      this._pushStateToChrome(rec);
    });
    wc.on('did-stop-loading', () => {
      tabRec.loading = false;
      tabRec.url = wc.getURL();
      tabRec.title = wc.getTitle() || tabRec.url || 'New Tab';
      this._pushStateToChrome(rec);
    });
    wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      tabRec.loading = false;
      this._pushStateToChrome(rec);
      const isProxyFail =
        errorCode === -130 ||
        errorCode === -120 ||
        /PROXY|SOCKS/i.test(String(errorDescription || ''));
      if (rec.mode === 'tor' && isProxyFail) {
        const ts = this.torController.getStatus();
        const hint = !ts.installed
          ? 'Tor binary missing — click Download & Verify Tor or install pkgs.tor on NixOS'
          : ts.state !== 'ready'
            ? `Tor circuit not ready yet (${ts.bootstrapProgress || 0}%) — wait for Circuit Ready then reload`
            : `Tor proxy error (${errorDescription || errorCode})`;
        this._pushToast(rec, hint);
      } else if (validatedURL && !/^about:blank/i.test(String(validatedURL))) {
        this._pushToast(rec, `Failed to load page (${errorDescription || `ERR_${errorCode}`})`);
      }
    });
    const originOf = (u) => {
      try {
        return new URL(String(u || '')).origin;
      } catch (_e) {
        return '';
      }
    };
    let faviconReqSeq = 0;
    wc.on('did-navigate', (_e, url) => {
      const prevOrigin = originOf(tabRec.url);
      const nextOrigin = originOf(url);
      tabRec.url = url;
      tabRec.onionLocation = '';
      if (nextOrigin && nextOrigin !== prevOrigin) {
        faviconReqSeq += 1;
        tabRec.favicon = '';
        tabRec.isDynamicFavicon = false;
      }
      this._pushStateToChrome(rec);
    });
    wc.on('page-favicon-updated', async (_ev, favicons) => {
      if (!Array.isArray(favicons) || favicons.length === 0 || rec.destroyed) return;
      const curUrl = wc.isDestroyed() ? tabRec.url || '' : wc.getURL() || tabRec.url || '';
      const reqSeq = ++faviconReqSeq;
      let dataUrl = '';
      let isDynamic = false;
      if (this.faviconEngine) {
        // Private & Tor MUST stay strictly ephemeral (wc.session / SOCKS5 Tor, never disk/SQLite)
        const res = await this.faviconEngine
          .resolveIconCandidates({
            candidates: favicons.slice(0, 8),
            pageUrl: curUrl,
            ses: wc.session,
            isEphemeral: true,
          })
          .catch(() => null);
        dataUrl = res?.dataUrl || '';
        isDynamic = Boolean(res?.isDynamic);
      } else if (typeof favicons[0] === 'string' && /^data:image\//i.test(favicons[0])) {
        dataUrl = favicons[0];
      }
      if (reqSeq !== faviconReqSeq || rec.destroyed || wc.isDestroyed()) return;
      const liveUrl = wc.getURL() || tabRec.url || '';
      if (curUrl && liveUrl && originOf(liveUrl) !== originOf(curUrl)) return;
      if (dataUrl) {
        tabRec.favicon = dataUrl;
        tabRec.isDynamicFavicon = isDynamic;
        this._pushStateToChrome(rec);
      }
    });
    wc.on('page-title-updated', (_e, title) => {
      tabRec.title = title;
      this._pushStateToChrome(rec);
    });
    wc.once('destroyed', () => {
      this.wcToWindow.delete(wcId);
    });

    this._layoutActiveTab(rec);
    this._pushStateToChrome(rec);

    if (initialUrl && initialUrl !== 'about:blank') {
      const targetUrl = this._normalizeNavigateInput(initialUrl, rec.mode);
      const isLocalStartPage = /^omni:\/\/start(?:\/|\?|#|$)/i.test(targetUrl);
      if (rec.mode === 'tor' && !isLocalStartPage && this.torController.state !== 'ready') {
        tabRec.url = targetUrl;
      } else {
        wc.loadURL(targetUrl).catch(() => {});
      }
    } else {
      wc.loadURL('about:blank').catch(() => {});
    }

    return tabRec.id;
  }

  async navigateTab(winId, rawInput, tabId = '') {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return { ok: false, error: 'Window unavailable' };
    const targetTab = rec.tabs.find((t) => t.id === (tabId || rec.activeTabId));
    if (!targetTab || !targetTab.view || targetTab.view.webContents.isDestroyed()) {
      return { ok: false, error: 'Tab unavailable' };
    }
    const targetUrl = this._normalizeNavigateInput(rawInput, rec.mode);
    if (rec.mode === 'tor') {
      await this._applyProxyForRecord(rec);
    }
    targetTab.url = targetUrl;
    targetTab.onionLocation = '';
    this._pushStateToChrome(rec);
    try {
      await targetTab.view.webContents.loadURL(targetUrl);
    } catch (_err) {}
    return { ok: true, url: targetUrl };
  }

  async activateTab(winId, tabId) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return false;
    if (!rec.tabs.some((t) => t.id === tabId)) return false;
    rec.activeTabId = tabId;
    this._layoutActiveTab(rec);
    this._pushStateToChrome(rec);
    return true;
  }

  async closeTab(winId, tabId) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return false;
    const idx = rec.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return false;
    const [removed] = rec.tabs.splice(idx, 1);
    try {
      if (removed.view && !rec.win.isDestroyed()) {
        rec.win.contentView.removeChildView(removed.view);
      }
      if (removed.view && !removed.view.webContents.isDestroyed()) {
        removed.view.webContents.close({ waitForBeforeUnload: false });
      }
    } catch (_e) {}
    this.wcToWindow.delete(removed.wcId);

    if (rec.tabs.length === 0) {
      await this.burnSession(winId);
      return true;
    }
    if (rec.activeTabId === tabId) {
      rec.activeTabId = rec.tabs[Math.min(idx, rec.tabs.length - 1)].id;
    }
    this._layoutActiveTab(rec);
    this._pushStateToChrome(rec);
    return true;
  }

  async closeTabs(winId, tabIds = []) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return false;
    const uniqueIds = [];
    const seen = new Set();
    for (const rawId of Array.isArray(tabIds) ? tabIds : []) {
      const id = String(rawId || '');
      if (id && !seen.has(id) && rec.tabs.some((t) => t.id === id)) {
        seen.add(id);
        uniqueIds.push(id);
      }
    }
    if (uniqueIds.length === 0) {
      return rec.activeTabId ? this.closeTab(winId, rec.activeTabId) : false;
    }
    if (uniqueIds.length === 1) {
      return this.closeTab(winId, uniqueIds[0]);
    }
    if (uniqueIds.length >= rec.tabs.length) {
      await this.burnSession(winId);
      return true;
    }

    let minRemovedIdx = Infinity;
    let activeWasRemoved = false;
    for (const tabId of uniqueIds) {
      const idx = rec.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) continue;
      minRemovedIdx = Math.min(minRemovedIdx, idx);
      if (rec.activeTabId === tabId) activeWasRemoved = true;
      const [removed] = rec.tabs.splice(idx, 1);
      try {
        if (removed.view && !rec.win.isDestroyed()) {
          rec.win.contentView.removeChildView(removed.view);
        }
        if (removed.view && !removed.view.webContents.isDestroyed()) {
          removed.view.webContents.close({ waitForBeforeUnload: false });
        }
      } catch (_e) {}
      this.wcToWindow.delete(removed.wcId);
    }

    if (rec.tabs.length === 0) {
      await this.burnSession(winId);
      return true;
    }
    if (activeWasRemoved) {
      const nextIdx = Number.isFinite(minRemovedIdx)
        ? Math.max(0, Math.min(minRemovedIdx, rec.tabs.length - 1))
        : 0;
      rec.activeTabId = rec.tabs[nextIdx].id;
    }
    this._layoutActiveTab(rec);
    this._pushStateToChrome(rec);
    return true;
  }

  setChromeHeight(winId) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return;
    this._layoutActiveTab(rec);
  }

  async requestNewTorCircuit(winId) {
    const res = await this.torController.requestNewIdentity();
    const rec = this.windows.get(winId);
    if (rec && !rec.destroyed && rec.win && !rec.win.isDestroyed()) {
      try {
        await rec.ses.closeAllConnections();
        await rec.ses.clearCache();
      } catch (_e) {}
      if (rec.destroyed || rec.win.isDestroyed()) return res;
      const active = rec.tabs.find((t) => t.id === rec.activeTabId);
      if (active?.view && !active.view.webContents.isDestroyed() && /^https?:\/\//i.test(active.url || '')) {
        active.view.webContents.reload();
      }
      rec.win.webContents.send('omni-private:toast', 'Rotated Tor Exit Circuit (SIGNAL NEWNYM)');
      this._pushStateToChrome(rec);
    }
    return res;
  }

  async _cleanupRecord(rec) {
    if (!rec) return;
    if (rec._cleanupPromise) return rec._cleanupPromise;
    rec.destroyed = true;

    // Synchronously delete mappings before first await (M22 Invariant C2)
    this.windows.delete(rec.id);
    if (rec.chromeWcId != null) {
      this.chromeWcToWindow.delete(rec.chromeWcId);
    }
    for (const tab of rec.tabs) {
      this.wcToWindow.delete(tab.wcId);
    }

    rec._cleanupPromise = (async () => {
      if (rec.dtDetachWin && !rec.dtDetachWin.isDestroyed()) {
        try { rec.dtDetachWin.destroy(); } catch (_e) {}
      }
      rec.dtDetachWin = null;
      try {
        if (rec.dtView && !rec.dtView.webContents.isDestroyed()) {
          rec.dtView.webContents.close({ waitForBeforeUnload: false });
        }
      } catch (_e) {}
      rec.dtView = null;

      for (const tab of rec.tabs) {
        try {
          if (tab.view && !tab.view.webContents.isDestroyed()) {
            tab.view.webContents.close({ waitForBeforeUnload: false });
          }
        } catch (_e) {}
      }
      rec.tabs = [];

      if (this.shieldsEngine?.cleanupEphemeralPreloadFlagsForPartition) {
        try {
          this.shieldsEngine.cleanupEphemeralPreloadFlagsForPartition(rec.partition);
        } catch (_e) {}
      }

      try {
        await rec.ses.closeAllConnections();
      } catch (_e) {}
      try {
        await rec.ses.clearStorageData({
          storages: [
            'cookies',
            'filesystem',
            'indexdb',
            'localstorage',
            'shadercache',
            'websql',
            'serviceworkers',
            'cachestorage',
          ],
        });
      } catch (_e) {}
      try {
        await rec.ses.clearCache();
        await rec.ses.clearAuthCache();
        await rec.ses.clearHostResolverCache?.();
      } catch (_e) {}

      // If last Tor window closed, terminate Tor daemon immediately
      if (rec.mode === 'tor' && this.activeTorDemandCount() === 0) {
        await this.torController.stop().catch(() => {});
      }
    })();

    return rec._cleanupPromise;
  }

  async burnSession(winId) {
    const rec = this.windows.get(winId);
    if (!rec) return { ok: true, alreadyClosed: true };
    const win = rec.win;
    await this._cleanupRecord(rec);
    if (win && !win.isDestroyed()) {
      try {
        win.destroy();
      } catch (_e) {}
    }
    return { ok: true, burnedWindowId: winId, partitionCleared: rec.partition };
  }

  async shutdownAll() {
    for (const winId of Array.from(this.windows.keys())) {
      await this.burnSession(winId);
    }
    await this.torController.stop();
  }

  getWindowSummaries() {
    const out = [];
    for (const rec of this.windows.values()) {
      out.push({
        windowId: rec.id,
        mode: rec.mode,
        partition: rec.partition,
        isPersistentPartition: rec.partition.startsWith('persist:'),
        tabCount: rec.tabs.length,
        activeTabId: rec.activeTabId,
        tabs: rec.tabs.map((t) => ({ id: t.id, url: t.url, title: t.title, onionLocation: t.onionLocation })),
      });
    }
    return out;
  }
}

module.exports = {
  TOR_EXPERT_BUNDLE_VERSION,
  TOR_BUNDLE_MANIFEST,
  DUCKDUCKGO_ONION_SEARCH,
  DEFAULT_PRIVATE_SEARCH,
  buildEphemeralPartitionName,
  buildTorProxyConfig,
  isValidOnionV3Hostname,
  isOnionUrl,
  parseOnionLocationHeader,
  computeFileSha256,
  verifyFileSha256,
  findTorBinaries,
  sanitizeTorBridgeLines,
  validateTarArchivePaths,
  generateTorrcConfig,
  TorDaemonController,
  PrivateTorWindowManager,
};
