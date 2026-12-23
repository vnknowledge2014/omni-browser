// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

/**
 * Automated Head-to-Head Performance Benchmark Suite:
 *   /Applications/Re-Arc.app vs. Isolated /Applications/Brave Browser.app
 *   (+ Passive Read-Only Bundle/Process Inspection of /Applications/Arc.app)
 *
 * Measures:
 * 1. Cold Start and Warm Start Latency (spawn -> interactive shell / first frame)
 * 2. Kernel Physical Memory Footprint (`phys_footprint` via macOS `/usr/bin/top`),
 *    Resident Set Size (`RSS` via `ps`), Renderer Process Count (`--type=renderer`),
 *    V8 JS Heap (`Performance.enable` + `JSHeapUsedSize`), and DOM Node Count
 * 3. Steady-State Idle CPU %
 * 4. Tab Switch Latency (P50 / P95) & Space Switch Latency (P50 / P95)
 *
 * SAFETY POLICY:
 * - NEVER launches, quits, kills, or modifies `/Applications/Arc.app`.
 * - NEVER touches the user's personal Brave profile; Brave benchmarks run strictly
 *   inside an ephemeral `os.tmpdir()` `--user-data-dir` and terminate ONLY their
 *   own spawned child PID tree.
 */

import { spawn, execSync, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import puppeteer, { Browser, Page, CDPSession, Target } from 'puppeteer-core';

export type BrowserTarget =
  | 're-arc'
  | 'arc-on-brave'
  | 'brave-isolated'
  | 'arc'
  | 'vanilla-chromium';

export type BenchmarkWorkload =
  | 'baseline_1tab'
  | 'moderate_10tab'
  | 'stress_50tab_5spaces';

export interface BenchmarkConfig {
  browserType: BrowserTarget;
  executablePath: string;
  userDataDir: string;
  headless: boolean;
  workload: BenchmarkWorkload;
  iterations: number;
  idleDurationMs: number;
  outputDir: string;
}

export interface MetricSample {
  timestamp: number;
  browserCpuPercent: number;
  browserPrivateDirtyMb: number;
  browserRssMb?: number;
  rendererProcessesCount: number;
  totalRendererPrivateDirtyMb: number;
  jsHeapUsedMb: number;
  domNodeCount: number;
}

export interface BenchmarkResult {
  browser: BrowserTarget;
  workload: BenchmarkWorkload;
  timestamp: string;
  coldStartTimeMs: number;
  warmStartTimeMs: number;
  steadyStateCpuPercent: number;
  peakMemoryMb: number;
  steadyStatePrivateDirtyMb: number;
  steadyStateRssMb: number;
  steadyStateRendererCount: number;
  steadyStateRendererFootprintMb: number;
  steadyStateJsHeapMb: number;
  steadyStateDomNodes: number;
  tabSwitchLatencyP50Ms: number;
  tabSwitchLatencyP95Ms: number;
  spaceSwitchLatencyP50Ms: number;
  spaceSwitchLatencyP95Ms: number;
  samples: MetricSample[];
}

export interface SpaceGroup {
  id: number;
  spaceId?: string;
  name: string;
  pages: Page[];
  tabIds?: string[];
  activePageIndex: number;
}

export interface PassiveArcInspection {
  installed: boolean;
  appBundlePath: string;
  version: string;
  bundleDiskSizeMb: number;
  currentlyRunningUntouched: boolean;
  liveProcessCount?: number;
  livePhysFootprintMb?: number;
  note: string;
}

export const WORKLOAD_URLS: string[] = [
  'https://en.wikipedia.org/wiki/Chromium_(software)',
  'https://github.com/brave/brave-core',
  'https://news.ycombinator.com',
  'https://stackoverflow.com/questions/tagged/c%2b%2b',
  'https://developer.mozilla.org/en-US/docs/Web/API/Performance',
  'https://reddit.com/r/technology',
  'https://nytimes.com',
  'https://amazon.com',
  'https://cnn.com',
  'https://twitter.com',
];

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

interface LocalBenchServer {
  baseUrl: string;
  close: () => Promise<void>;
}

/**
 * Deterministic loopback HTTP server serving realistic multi-section DOM documents
 * so Re-Arc and isolated Brave load identical payloads with zero external jitter.
 */
async function startLocalBenchmarkServer(): Promise<LocalBenchServer> {
  const topics = [
    'Chromium Multi-Process Architecture',
    'Rust Adblock Engine & Filter Lists',
    'macOS Metal Compositor & 120Hz ProMotion',
    'SQLite WAL Persistence & SafeStorage Keychain',
    'WebAuthn FIDO2 Passkey Cryptography',
    'Multi-Protocol AI Gateway Routing',
    'Zero-Copy Picture-in-Picture Video Layering',
    'Air Traffic Control URL Rule Matching',
    'DOM Reader Mode & CSS Boost Isolation',
    'Tab Hibernation & Memory Pressure Control',
  ];

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url || '/page/0', 'http://127.0.0.1');
    const idxMatch = urlObj.pathname.match(/\/page\/(\d+)/);
    const idx = idxMatch ? parseInt(idxMatch[1], 10) % topics.length : 0;
    const title = `${topics[idx]} — Benchmark Doc #${idx + 1}`;

    const cards: string[] = [];
    for (let i = 0; i < 45; i++) {
      cards.push(
        `<article class="card" data-idx="${i}">
          <h3>Section ${idx + 1}.${i + 1}: ${topics[(idx + i) % topics.length]}</h3>
          <p>Deterministic benchmark paragraph measuring layout, style recalculation, V8 heap allocation, and compositor tile memory across multi-tab workloads.</p>
          <div class="meta"><span>Latency: ${(1.1 + (i % 7) * 0.3).toFixed(1)}ms</span> • <span>Rev #${1000 + i}</span></div>
        </article>`
      );
    }

    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; margin: 0; padding: 24px; background: #0f141f; color: #e2e8f0; }
    header { border-bottom: 1px solid #1e293b; padding-bottom: 14px; margin-bottom: 18px; }
    .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
    .card { background: #161f30; border: 1px solid #26334d; border-radius: 10px; padding: 12px; }
    .card h3 { margin: 0 0 6px; font-size: 14px; color: #93c5fd; }
    .card p { margin: 0 0 8px; font-size: 12px; line-height: 1.45; color: #cbd5e1; }
    .meta { font-size: 11px; color: #94a3b8; }
  </style>
</head>
<body>
  <header>
    <h1>${title}</h1>
    <p>Synthetic deterministic workload page (${urlObj.pathname}${urlObj.search})</p>
  </header>
  <main class="grid">${cards.join('\n')}</main>
  <script>
    window.__benchDocState = {
      topicIndex: ${idx},
      renderedAt: performance.now(),
      entries: Array.from({ length: 120 }, (_, k) => ({ id: k, tag: 'item_' + k }))
    };
  </script>
</body>
</html>`;

    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(html);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function parseTopMemToMb(rawMem: string): number {
  const cleaned = String(rawMem || '').trim().replace(/[+-]+$/, '');
  const m = cleaned.match(/^([0-9]+(?:\.[0-9]+)?)([BKMGTP])?$/i);
  if (!m) return 0;
  const val = parseFloat(m[1]);
  if (Number.isNaN(val)) return 0;
  const unit = (m[2] || 'B').toUpperCase();
  switch (unit) {
    case 'B':
      return val / (1024 * 1024);
    case 'K':
      return val / 1024;
    case 'M':
      return val;
    case 'G':
      return val * 1024;
    case 'T':
      return val * 1024 * 1024;
    default:
      return 0;
  }
}

/**
 * Cross-platform process tree & kernel memory inspector
 */
export class SystemResourceProbe {
  private platform: NodeJS.Platform;

  constructor() {
    this.platform = process.platform;
  }

  public getTreePids(rootPid: number): number[] {
    if (!rootPid || rootPid <= 0) return [];
    if (this.platform === 'darwin') return this.getDarwinPids(rootPid);
    if (this.platform === 'linux') return this.getLinuxPids(rootPid);
    return [rootPid];
  }

  public async getProcessTreeMetrics(rootPid: number): Promise<{
    cpuPercent: number;
    privateDirtyMb: number;
    rssMb: number;
    rendererCount: number;
    rendererPrivateDirtyMb: number;
    pids: number[];
  }> {
    if (this.platform === 'darwin') {
      return this.getDarwinMetrics(rootPid);
    } else if (this.platform === 'linux') {
      const linux = await this.getLinuxMetrics(rootPid);
      return {
        ...linux,
        rssMb: linux.privateDirtyMb,
        rendererCount: Math.max(0, linux.pids.length - 1),
        rendererPrivateDirtyMb: linux.privateDirtyMb,
      };
    } else {
      const win = await this.getWindowsMetrics(rootPid);
      return {
        ...win,
        rssMb: win.privateDirtyMb,
        rendererCount: Math.max(0, win.pids.length - 1),
        rendererPrivateDirtyMb: win.privateDirtyMb,
      };
    }
  }

  private getDarwinPids(rootPid: number): number[] {
    const pids: number[] = [rootPid];
    const queue: number[] = [rootPid];
    while (queue.length > 0) {
      const parent = queue.shift()!;
      try {
        const out = execSync(`pgrep -P ${parent}`, {
          encoding: 'utf-8',
          stdio: ['pipe', 'pipe', 'ignore'],
        });
        const children = out
          .trim()
          .split('\n')
          .map((p) => parseInt(p.trim(), 10))
          .filter((p) => !isNaN(p) && p > 0);
        for (const child of children) {
          if (!pids.includes(child)) {
            pids.push(child);
            queue.push(child);
          }
        }
      } catch {
        // Leaf process
      }
    }
    return pids;
  }

  private parsePsCpuSeconds(rawTime: string): number {
    const cleaned = String(rawTime || '').trim();
    if (!cleaned) return 0;
    let days = 0;
    let clockPart = cleaned;
    if (cleaned.includes('-')) {
      const [dStr, rest] = cleaned.split('-', 2);
      days = parseInt(dStr, 10) || 0;
      clockPart = rest || '';
    }
    const parts = clockPart.split(':');
    if (parts.length === 2) {
      const mins = parseInt(parts[0], 10) || 0;
      const secs = parseFloat(parts[1]) || 0;
      return days * 86400 + mins * 60 + secs;
    }
    if (parts.length === 3) {
      const hours = parseInt(parts[0], 10) || 0;
      const mins = parseInt(parts[1], 10) || 0;
      const secs = parseFloat(parts[2]) || 0;
      return days * 86400 + hours * 3600 + mins * 60 + secs;
    }
    return 0;
  }

  /**
   * macOS Darwin: Measures true kernel `phys_footprint` via `/usr/bin/top -l 1 -stats pid,mem`,
   * instantaneous CPU delta over 500ms + RSS via `ps`, and exact `--type=renderer` process count & footprint.
   */
  private async getDarwinMetrics(rootPid: number): Promise<{
    cpuPercent: number;
    privateDirtyMb: number;
    rssMb: number;
    rendererCount: number;
    rendererPrivateDirtyMb: number;
    pids: number[];
  }> {
    const pids = this.getDarwinPids(rootPid);
    const pidSet = new Set<number>(pids);
    const rendererPidSet = new Set<number>();

    const cpuSnap1 = new Map<number, number>();
    const t0 = process.hrtime.bigint();
    try {
      const psOut1 = execSync(`ps -ww -o pid=,time= -p ${pids.join(',')}`, {
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      for (const rawLine of psOut1.trim().split('\n')) {
        const m = rawLine.trim().match(/^(\d+)\s+(\S+)$/);
        if (!m) continue;
        cpuSnap1.set(parseInt(m[1], 10), this.parsePsCpuSeconds(m[2]));
      }
    } catch {
      // Process exited mid-sample
    }

    await sleep(500);

    let deltaCpuSeconds = 0;
    let totalRssKb = 0;
    let rendererRssKb = 0;
    const t1 = process.hrtime.bigint();
    const elapsedSec = Math.max(0.1, Number(t1 - t0) / 1_000_000_000);

    try {
      const psOut2 = execSync(`ps -ww -o pid=,time=,rss=,command= -p ${pids.join(',')}`, {
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      for (const rawLine of psOut2.trim().split('\n')) {
        const m = rawLine.trim().match(/^(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/);
        if (!m) continue;
        const pid = parseInt(m[1], 10);
        const cpu2 = this.parsePsCpuSeconds(m[2]);
        const rss = parseInt(m[3], 10) || 0;
        const cmd = m[4] || '';
        const cpu1 = cpuSnap1.get(pid);
        if (cpu1 !== undefined && cpu2 >= cpu1) {
          deltaCpuSeconds += cpu2 - cpu1;
        }
        totalRssKb += rss;
        if (cmd.includes('--type=renderer')) {
          rendererPidSet.add(pid);
          rendererRssKb += rss;
        }
      }
    } catch {
      // Process exited mid-sample
    }

    const totalCpu = (deltaCpuSeconds / elapsedSec) * 100.0;
    const rssMb = totalRssKb / 1024.0;
    let physFootprintMb = 0;
    let rendererFootprintMb = 0;

    try {
      const topOut = execSync('/usr/bin/top -l 1 -stats pid,mem', {
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'ignore'],
        maxBuffer: 8 * 1024 * 1024,
      });
      for (const line of topOut.split('\n')) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 2) continue;
        const pid = parseInt(parts[0], 10);
        if (isNaN(pid) || !pidSet.has(pid)) continue;
        const mb = parseTopMemToMb(parts[1]);
        physFootprintMb += mb;
        if (rendererPidSet.has(pid)) {
          rendererFootprintMb += mb;
        }
      }
    } catch {
      // Fallback to RSS if top fails
    }

    if (physFootprintMb <= 0) {
      physFootprintMb = rssMb;
      rendererFootprintMb = rendererRssKb / 1024.0;
    }

    return {
      cpuPercent: totalCpu,
      privateDirtyMb: physFootprintMb,
      rssMb,
      rendererCount: rendererPidSet.size,
      rendererPrivateDirtyMb: rendererFootprintMb,
      pids,
    };
  }

  private getLinuxPids(rootPid: number): number[] {
    const pids: number[] = [rootPid];
    const queue: number[] = [rootPid];
    while (queue.length > 0) {
      const parent = queue.shift()!;
      try {
        const out = execSync(`pgrep -P ${parent}`, {
          encoding: 'utf-8',
          stdio: ['pipe', 'pipe', 'ignore'],
        });
        const children = out
          .trim()
          .split('\n')
          .map((p) => parseInt(p.trim(), 10))
          .filter((p) => !isNaN(p) && p > 0);
        for (const child of children) {
          if (!pids.includes(child)) {
            pids.push(child);
            queue.push(child);
          }
        }
      } catch {}
    }
    return pids;
  }

  private async getLinuxMetrics(rootPid: number): Promise<{
    cpuPercent: number;
    privateDirtyMb: number;
    pids: number[];
  }> {
    const pids = this.getLinuxPids(rootPid);
    let totalPrivateDirtyKb = 0;
    for (const pid of pids) {
      try {
        const smapsRollupPath = `/proc/${pid}/smaps_rollup`;
        if (fs.existsSync(smapsRollupPath)) {
          const smaps = fs.readFileSync(smapsRollupPath, 'utf-8');
          const match = smaps.match(/Private_Dirty:\s+(\d+)\s+kB/);
          if (match) totalPrivateDirtyKb += parseInt(match[1], 10);
        }
      } catch {}
    }
    return {
      cpuPercent: 0,
      privateDirtyMb: totalPrivateDirtyKb / 1024.0,
      pids,
    };
  }

  private async getWindowsMetrics(rootPid: number): Promise<{
    cpuPercent: number;
    privateDirtyMb: number;
    pids: number[];
  }> {
    return { cpuPercent: 0, privateDirtyMb: 0, pids: [rootPid] };
  }
}

/**
 * Passive, strictly read-only inspection of `/Applications/Arc.app`.
 * NEVER launches, quits, signals, or modifies Arc.app!
 */
export function inspectArcAppReadOnly(): PassiveArcInspection {
  const arcBundle = '/Applications/Arc.app';
  if (!fs.existsSync(arcBundle)) {
    return {
      installed: false,
      appBundlePath: arcBundle,
      version: 'not-installed',
      bundleDiskSizeMb: 0,
      currentlyRunningUntouched: false,
      note: 'Arc.app not present on disk.',
    };
  }

  let version = 'unknown';
  try {
    const plistRaw = execSync(
      `defaults read "${arcBundle}/Contents/Info" CFBundleShortVersionString`,
      { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] }
    ).trim();
    if (plistRaw) version = plistRaw;
  } catch {}

  let bundleDiskSizeMb = 0;
  try {
    const duOut = execSync(`du -sk "${arcBundle}"`, {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const kb = parseInt(duOut.trim().split(/\s+/)[0], 10) || 0;
    bundleDiskSizeMb = Math.round((kb / 1024) * 10) / 10;
  } catch {}

  let runningPids: number[] = [];
  try {
    const pgOut = execSync('pgrep -f "/Applications/Arc.app/Contents/MacOS/Arc"', {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    runningPids = pgOut
      .trim()
      .split('\n')
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => !isNaN(n) && n > 0);
  } catch {}

  if (runningPids.length === 0) {
    return {
      installed: true,
      appBundlePath: arcBundle,
      version,
      bundleDiskSizeMb,
      currentlyRunningUntouched: false,
      note: 'Passive read-only inspection only (Arc.app not running; untouched per safety policy).',
    };
  }

  // Read-only footprint snapshot if user already has Arc running
  const probe = new SystemResourceProbe();
  const allPids = new Set<number>();
  for (const p of runningPids) {
    for (const tp of probe.getTreePids(p)) allPids.add(tp);
  }
  let liveFootprintMb = 0;
  try {
    const topOut = execSync('/usr/bin/top -l 1 -stats pid,mem', {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'ignore'],
      maxBuffer: 8 * 1024 * 1024,
    });
    for (const line of topOut.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 2) continue;
      const pid = parseInt(parts[0], 10);
      if (!isNaN(pid) && allPids.has(pid)) {
        liveFootprintMb += parseTopMemToMb(parts[1]);
      }
    }
  } catch {}

  return {
    installed: true,
    appBundlePath: arcBundle,
    version,
    bundleDiskSizeMb,
    currentlyRunningUntouched: true,
    liveProcessCount: allPids.size,
    livePhysFootprintMb: Math.round(liveFootprintMb * 10) / 10,
    note: 'Passive read-only snapshot of user session (Arc.app completely untouched).',
  };
}

function assertSafeTargetExecutable(executablePath: string, userDataDir: string): void {
  const normalizedExec = path.resolve(executablePath);
  if (normalizedExec.startsWith('/Applications/Arc.app')) {
    throw new Error(
      'SAFETY BLOCK: Launching or touching /Applications/Arc.app is strictly prohibited.'
    );
  }
  const tmpRoot = fs.realpathSync(os.tmpdir());
  const resolvedTmpCandidate = path.resolve(userDataDir);
  if (
    !resolvedTmpCandidate.startsWith('/tmp/') &&
    !resolvedTmpCandidate.startsWith('/private/tmp/') &&
    !resolvedTmpCandidate.startsWith(tmpRoot) &&
    !resolvedTmpCandidate.startsWith(os.tmpdir())
  ) {
    throw new Error(
      `SAFETY BLOCK: Benchmark userDataDir (${userDataDir}) MUST reside inside an isolated temp directory.`
    );
  }
}

export class ArcBenchmarkSuite {
  private config: BenchmarkConfig;
  private probe: SystemResourceProbe;

  constructor(config: BenchmarkConfig) {
    this.config = config;
    this.probe = new SystemResourceProbe();
  }

  private get isReArcTarget(): boolean {
    return (
      this.config.browserType === 're-arc' ||
      this.config.browserType === 'arc-on-brave' ||
      this.config.executablePath.includes('Omni Browser.app') ||
      this.config.executablePath.includes('Re-Arc.app')
    );
  }

  private async killSpawnedTreeSafely(child: ChildProcess | null): Promise<void> {
    if (!child || !child.pid) return;
    const rootPid = child.pid;
    const initialTreePids = this.probe.getTreePids(rootPid).reverse();
    try {
      process.kill(rootPid, 'SIGTERM');
    } catch {}
    const waitDeadline = Date.now() + 650;
    while (Date.now() < waitDeadline) {
      if (child.exitCode !== null) break;
      await sleep(35);
    }
    const remainingPids = new Set([
      ...this.probe.getTreePids(rootPid).reverse(),
      ...initialTreePids,
    ]);
    for (const pid of remainingPids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
    try {
      child.kill('SIGKILL');
    } catch {}
  }

  private spawnTargetBrowser(
    profileDir: string,
    debugPort: number,
    initialUrl: string
  ): ChildProcess {
    assertSafeTargetExecutable(this.config.executablePath, profileDir);
    if (this.isReArcTarget) {
      return spawn(
        this.config.executablePath,
        [`--remote-debugging-port=${debugPort}`],
        {
          env: {
            ...process.env,
            RE_ARC_BENCHMARK: '1',
            RE_ARC_USER_DATA_DIR: profileDir,
          },
          stdio: 'ignore',
        }
      );
    }

    return spawn(
      this.config.executablePath,
      [
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--noerrdialogs',
        '--disable-session-crashed-bubble',
        '--hide-crash-restore-bubble',
        '--disable-sync',
        '--disable-background-networking',
        '--enable-features=PageLifecycle,PerformanceManager',
        `--remote-debugging-port=${debugPort}`,
        initialUrl,
      ],
      {
        stdio: 'ignore',
      }
    );
  }

  private async connectAndWaitInteractive(
    debugPort: number,
    timeoutMs = 15000
  ): Promise<{ browser: Browser; primaryPage: Page }> {
    const deadline = Date.now() + timeoutMs;
    let lastErr: unknown = null;
    while (Date.now() < deadline) {
      try {
        const browser = await puppeteer.connect({
          browserURL: `http://127.0.0.1:${debugPort}`,
          defaultViewport: null,
          protocolTimeout: 12000,
        });

        if (this.isReArcTarget) {
          const targets = browser.targets();
          let shellPage: Page | null = null;
          for (const t of targets) {
            if (t.url().includes('shellLayer=top')) {
              shellPage = await t.page();
              break;
            }
          }
          if (!shellPage) {
            const pages = await browser.pages();
            shellPage = pages.find((p) => p.url().includes('shellLayer=top')) || null;
          }
          if (shellPage) {
            const ready = await Promise.race([
              shellPage
                .evaluate(
                  () =>
                    new Promise<boolean>((res) => {
                      const w = window as any;
                      if (document.readyState === 'complete' && w.__reArcShellBridge) {
                        let settled = false;
                        const finish = () => {
                          if (!settled) {
                            settled = true;
                            res(true);
                          }
                        };
                        requestAnimationFrame(finish);
                        setTimeout(finish, 40);
                      } else {
                        res(false);
                      }
                    })
                )
                .catch(() => false),
              sleep(1200).then(() => false),
            ]);
            if (ready) {
              return { browser, primaryPage: shellPage };
            }
          }
        } else {
          const pages = await browser.pages();
          if (pages.length > 0) {
            const page = pages[0];
            await Promise.race([
              page
                .evaluate(
                  () =>
                    new Promise<void>((res) => {
                      let settled = false;
                      const finish = () => {
                        if (!settled) {
                          settled = true;
                          res();
                        }
                      };
                      const afterLoad = () => {
                        requestAnimationFrame(finish);
                        setTimeout(finish, 40);
                      };
                      if (document.readyState === 'complete') {
                        afterLoad();
                      } else {
                        window.addEventListener('load', afterLoad, { once: true });
                        setTimeout(finish, 1200);
                      }
                    })
                )
                .catch(() => {}),
              sleep(1800),
            ]);
            return { browser, primaryPage: page };
          }
        }
        await browser.disconnect();
      } catch (err) {
        lastErr = err;
      }
      await sleep(40);
    }
    throw new Error(
      `Timed out connecting to target on port ${debugPort}: ${String(lastErr || '')}`
    );
  }

  public async measureColdStart(targetDir: string, initialUrl = 'about:blank'): Promise<number> {
    const port = await findFreePort();
    const startTime = process.hrtime.bigint();
    const child = this.spawnTargetBrowser(targetDir, port, initialUrl);
    let ttiMs = -1;
    try {
      const { browser } = await this.connectAndWaitInteractive(port, 18000);
      const endTime = process.hrtime.bigint();
      ttiMs = Number(endTime - startTime) / 1_000_000;
      await browser.disconnect();
    } finally {
      await this.killSpawnedTreeSafely(child);
      await sleep(300);
    }
    return ttiMs;
  }

  public async measureWarmStart(
    existingUserDataDir: string,
    initialUrl = 'about:blank'
  ): Promise<number> {
    const port = await findFreePort();
    const startTime = process.hrtime.bigint();
    const child = this.spawnTargetBrowser(existingUserDataDir, port, initialUrl);
    let ttiMs = -1;
    try {
      const { browser } = await this.connectAndWaitInteractive(port, 18000);
      const endTime = process.hrtime.bigint();
      ttiMs = Number(endTime - startTime) / 1_000_000;
      await browser.disconnect();
    } finally {
      await this.killSpawnedTreeSafely(child);
      await sleep(300);
    }
    return ttiMs;
  }

  private async collectCdpHeapAndNodes(browser: Browser): Promise<{
    jsHeapUsedMb: number;
    domNodeCount: number;
  }> {
    let totalJsHeapUsedMb = 0;
    let totalDomNodes = 0;
    const targets: Target[] = browser.targets();

    for (const target of targets) {
      const tType = target.type();
      if (tType !== 'page' && tType !== 'webview' && tType !== 'other') continue;
      const url = target.url();
      if (!url || url.startsWith('devtools://')) continue;
      let client: CDPSession | null = null;
      try {
        client = await target.createCDPSession();
        await client.send('Performance.enable');
        const metrics = await client.send('Performance.getMetrics');
        const heapEntry = metrics.metrics.find((m) => m.name === 'JSHeapUsedSize');
        const nodeEntry = metrics.metrics.find((m) => m.name === 'Nodes');
        totalJsHeapUsedMb += (heapEntry?.value || 0) / (1024 * 1024);
        totalDomNodes += nodeEntry?.value || 0;
      } catch {
        // Non-page or hibernated target
      } finally {
        if (client) {
          await client.detach().catch(() => {});
        }
      }
    }
    return { jsHeapUsedMb: totalJsHeapUsedMb, domNodeCount: totalDomNodes };
  }

  public async run(): Promise<BenchmarkResult> {
    console.log(
      `[Re-Arc Benchmark] Target: ${this.config.browserType} | Workload: ${this.config.workload}`
    );
    fs.mkdirSync(this.config.outputDir, { recursive: true });
    fs.mkdirSync(this.config.userDataDir, { recursive: true });

    const localServer = await startLocalBenchmarkServer();
    const startupDir = path.join(
      this.config.userDataDir,
      `bench_startup_${this.config.browserType}_${Date.now()}`
    );
    const runDir = path.join(
      this.config.userDataDir,
      `bench_run_${this.config.browserType}_${Date.now()}`
    );
    fs.mkdirSync(startupDir, { recursive: true });
    fs.mkdirSync(runDir, { recursive: true });

    let child: ChildProcess | null = null;
    let browser: Browser | null = null;

    try {
      const firstBenchUrl = `${localServer.baseUrl}/page/0`;
      console.log('[Re-Arc Benchmark] Measuring Cold Start Latency...');
      const coldStartTime = await this.measureColdStart(startupDir, firstBenchUrl);
      console.log(`[Re-Arc Benchmark] Cold Start Latency: ${coldStartTime.toFixed(1)} ms`);

      console.log('[Re-Arc Benchmark] Measuring Warm Start Latency...');
      const warmStartTime = await this.measureWarmStart(startupDir, firstBenchUrl);
      console.log(`[Re-Arc Benchmark] Warm Start Latency: ${warmStartTime.toFixed(1)} ms`);

      fs.rmSync(startupDir, { recursive: true, force: true });

      const debugPort = await findFreePort();
      child = this.spawnTargetBrowser(runDir, debugPort, firstBenchUrl);
      const connected = await this.connectAndWaitInteractive(debugPort, 20000);
      browser = connected.browser;
      const primaryPage = connected.primaryPage;
      const rootPid = child.pid || 0;

      const targetTabCount =
        this.config.workload === 'baseline_1tab'
          ? 1
          : this.config.workload === 'moderate_10tab'
            ? 10
            : 50;
      const spaceCount = this.config.workload === 'stress_50tab_5spaces' ? 5 : 1;
      const tabsPerSpace = Math.ceil(targetTabCount / spaceCount);

      const spaces: SpaceGroup[] = [];
      const allBravePages: Page[] = [];
      const allReArcTabIds: string[] = [];
      const reArcSpaceIds: string[] = [];

      console.log(
        `[Re-Arc Benchmark] Driving ${targetTabCount} tab(s) across ${spaceCount} space(s)...`
      );

      if (this.isReArcTarget) {
        // Configure clean baseline space(s) & tabs via Re-Arc Shell Bridge
        const setupInfo = await primaryPage.evaluate(
          async (params: {
            baseUrl: string;
            targetTabCount: number;
            spaceCount: number;
            tabsPerSpace: number;
          }) => {
            const w = window as any;
            const bridge = w.__reArcShellBridge;
            if (typeof bridge.finishOrSkipOnboarding === 'function') {
              await bridge.finishOrSkipOnboarding();
            }
            const st = bridge.getAppState();

            // Close any initial default seed tab views first, then trim to 1 clean space
            for (const favList of Object.values(st.favoritesByProfile || {})) {
              for (const fav of (favList as any[]) || []) {
                if (fav?.id) await w.reArc?.tabAction?.({ tabId: fav.id, action: 'close' });
              }
            }
            for (const sp of st.spaces || []) {
              for (const p of sp.pinned || []) {
                if (p?.id) await w.reArc?.tabAction?.({ tabId: p.id, action: 'close' });
              }
              for (const p of sp.pinned || []) {
                for (const child of p.children || []) {
                  if (child?.id) await w.reArc?.tabAction?.({ tabId: child.id, action: 'close' });
                }
              }
              for (const t of sp.today || []) {
                if (t?.id) await w.reArc?.tabAction?.({ tabId: t.id, action: 'close' });
              }
            }
            st.favoritesByProfile = { work: [], personal: [], research: [], client: [], design: [] };
            const firstSpace = st.spaces[0];
            firstSpace.pinned = [];
            firstSpace.today = [];
            st.spaces = [firstSpace];
            st.activeSpaceId = firstSpace.id;

            const spaceIds: string[] = [firstSpace.id];
            const profiles = ['work', 'personal', 'research', 'client', 'design'];
            for (let s = 1; s < params.spaceCount; s++) {
              await bridge.createSpaceWithProfile({
                title: `Bench Space ${s + 1}`,
                icon: 'layers',
                profileId: profiles[s % profiles.length],
              });
              const newest = st.spaces[st.spaces.length - 1];
              if (newest && !spaceIds.includes(newest.id)) {
                spaceIds.push(newest.id);
              }
            }

            const tabIdsBySpace: string[][] = spaceIds.map(() => []);
            const flatTabIds: string[] = [];

            for (let i = 0; i < params.targetTabCount; i++) {
              const sIdx = Math.min(spaceIds.length - 1, Math.floor(i / params.tabsPerSpace));
              const spId = spaceIds[sIdx];
              if (st.activeSpaceId !== spId) {
                bridge.switchSpace(spId);
              }
              const url = `${params.baseUrl}/page/${i % 10}?tab=${i}`;
              const tid = bridge.createTodayTab(url, { openInSplit: false });
              tabIdsBySpace[sIdx].push(tid);
              flatTabIds.push(tid);
              await new Promise((r) => setTimeout(r, 45));
            }

            // Allow Re-Arc's genuine production ViewportManager._runLowSpecGovernor() to settle naturally
            await new Promise((r) => setTimeout(r, 350));

            await w.reArc?.saveState?.(st);
            return { spaceIds, tabIdsBySpace, flatTabIds };
          },
          { baseUrl: localServer.baseUrl, targetTabCount, spaceCount, tabsPerSpace }
        );

        reArcSpaceIds.push(...setupInfo.spaceIds);
        allReArcTabIds.push(...setupInfo.flatTabIds);
        setupInfo.spaceIds.forEach((spId: string, idx: number) => {
          spaces.push({
            id: idx,
            spaceId: spId,
            name: `Space ${idx + 1}`,
            pages: [],
            tabIds: setupInfo.tabIdsBySpace[idx] || [],
            activePageIndex: 0,
          });
        });
      } else {
        for (let s = 0; s < spaceCount; s++) {
          spaces.push({
            id: s,
            name: `Space ${s + 1}`,
            pages: [],
            activePageIndex: 0,
          });
        }

        const existingPages = await browser.pages();
        const firstPage = existingPages[0] || (await browser.newPage());
        await firstPage
          .goto(`${localServer.baseUrl}/page/0?tab=0`, {
            waitUntil: 'domcontentloaded',
            timeout: 15000,
          })
          .catch(() => {});
        // Close any extra startup blank pages in 1-tab mode
        for (let k = 1; k < existingPages.length; k++) {
          await existingPages[k].close().catch(() => {});
        }
        allBravePages.push(firstPage);
        spaces[0].pages.push(firstPage);

        for (let i = 1; i < targetTabCount; i++) {
          const spaceIdx = Math.min(spaceCount - 1, Math.floor(i / tabsPerSpace));
          const url = `${localServer.baseUrl}/page/${i % 10}?tab=${i}`;
          const p = await browser.newPage();
          await p
            .goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 })
            .catch(() => {});
          allBravePages.push(p);
          spaces[spaceIdx].pages.push(p);
          await sleep(35);
        }
      }

      // Allow compositor & V8 GC to settle briefly before sampling
      await sleep(800);

      const sampleIntervalMs = Math.min(2000, Math.max(1000, Math.floor(this.config.idleDurationMs / 3)));
      const sampleCycles = Math.max(2, Math.floor(this.config.idleDurationMs / sampleIntervalMs));
      const samples: MetricSample[] = [];

      console.log(
        `[Re-Arc Benchmark] Collecting ${sampleCycles} steady-state resource samples (${this.config.idleDurationMs} ms)...`
      );
      for (let c = 0; c < sampleCycles; c++) {
        await sleep(sampleIntervalMs);
        const sys = await this.probe.getProcessTreeMetrics(rootPid);
        const cdp = await this.collectCdpHeapAndNodes(browser);

        const sample: MetricSample = {
          timestamp: Date.now(),
          browserCpuPercent: sys.cpuPercent,
          browserPrivateDirtyMb: sys.privateDirtyMb,
          browserRssMb: sys.rssMb,
          rendererProcessesCount: sys.rendererCount,
          totalRendererPrivateDirtyMb: sys.rendererPrivateDirtyMb,
          jsHeapUsedMb: cdp.jsHeapUsedMb,
          domNodeCount: cdp.domNodeCount,
        };
        samples.push(sample);
        console.log(
          `  [Sample ${c + 1}/${sampleCycles}] phys_footprint: ${sys.privateDirtyMb.toFixed(1)} MB | RSS: ${sys.rssMb.toFixed(1)} MB | CPU: ${sys.cpuPercent.toFixed(2)}% | Renderers: ${sys.rendererCount} (${sys.rendererPrivateDirtyMb.toFixed(1)} MB) | JS Heap: ${cdp.jsHeapUsedMb.toFixed(1)} MB | DOM Nodes: ${cdp.domNodeCount}`
        );
      }

      // Measure Tab Switch Latency (10 transitions)
      const switchLatencies: number[] = [];
      for (let s = 0; s < 10; s++) {
        if (this.isReArcTarget) {
          const targetTid = allReArcTabIds[s % allReArcTabIds.length];
          const t0 = process.hrtime.bigint();
          await primaryPage.evaluate(async (tid: string) => {
            const w = window as any;
            w.__reArcShellBridge.activateTab(tid);
            await new Promise<void>((res) => requestAnimationFrame(() => res()));
          }, targetTid);
          const t1 = process.hrtime.bigint();
          switchLatencies.push(Number(t1 - t0) / 1_000_000);
        } else {
          const targetPage = allBravePages[s % allBravePages.length];
          const t0 = process.hrtime.bigint();
          await targetPage.bringToFront();
          await targetPage.evaluate(
            () => new Promise<void>((res) => requestAnimationFrame(() => res()))
          );
          const t1 = process.hrtime.bigint();
          switchLatencies.push(Number(t1 - t0) / 1_000_000);
        }
      }
      switchLatencies.sort((a, b) => a - b);
      const tabP50 = switchLatencies[Math.floor(switchLatencies.length * 0.5)] || 0;
      const tabP95 = switchLatencies[Math.min(switchLatencies.length - 1, Math.floor(switchLatencies.length * 0.95))] || 0;

      // Measure Space Switch Latency (15 transitions on multi-space workload)
      let spaceP50 = 0;
      let spaceP95 = 0;
      if (spaces.length > 1) {
        const spaceLatencies: number[] = [];
        for (let s = 0; s < 15; s++) {
          const targetSpace = spaces[(s + 1) % spaces.length];
          if (this.isReArcTarget && targetSpace.spaceId) {
            const t0 = process.hrtime.bigint();
            await primaryPage.evaluate(async (spId: string) => {
              const w = window as any;
              w.__reArcShellBridge.switchSpace(spId);
              await new Promise<void>((res) =>
                requestAnimationFrame(() => requestAnimationFrame(() => res()))
              );
            }, targetSpace.spaceId);
            const t1 = process.hrtime.bigint();
            spaceLatencies.push(Number(t1 - t0) / 1_000_000);
          } else if (targetSpace.pages.length > 0) {
            const targetPage = targetSpace.pages[0];
            const t0 = process.hrtime.bigint();
            await targetPage.bringToFront();
            await targetPage.evaluate(
              () =>
                new Promise<void>((res) =>
                  requestAnimationFrame(() => requestAnimationFrame(() => res()))
                )
            );
            const t1 = process.hrtime.bigint();
            spaceLatencies.push(Number(t1 - t0) / 1_000_000);
          }
          await sleep(40);
        }
        spaceLatencies.sort((a, b) => a - b);
        spaceP50 = spaceLatencies[Math.floor(spaceLatencies.length * 0.5)] || 0;
        spaceP95 =
          spaceLatencies[
            Math.min(spaceLatencies.length - 1, Math.floor(spaceLatencies.length * 0.95))
          ] || 0;
      }

      const steadySamples = samples.slice(Math.floor(samples.length / 2));
      const denom = steadySamples.length || 1;
      const avgCpu = steadySamples.reduce((a, b) => a + b.browserCpuPercent, 0) / denom;
      const avgFootprint = steadySamples.reduce((a, b) => a + b.browserPrivateDirtyMb, 0) / denom;
      const avgRss = steadySamples.reduce((a, b) => a + (b.browserRssMb || 0), 0) / denom;
      const avgRenderers = Math.round(
        steadySamples.reduce((a, b) => a + b.rendererProcessesCount, 0) / denom
      );
      const avgRendererFootprint =
        steadySamples.reduce((a, b) => a + b.totalRendererPrivateDirtyMb, 0) / denom;
      const avgHeap = steadySamples.reduce((a, b) => a + b.jsHeapUsedMb, 0) / denom;
      const avgNodes = Math.round(steadySamples.reduce((a, b) => a + b.domNodeCount, 0) / denom);
      const peakFootprint = Math.max(...samples.map((s) => s.browserPrivateDirtyMb), 0);

      const result: BenchmarkResult = {
        browser: this.config.browserType,
        workload: this.config.workload,
        timestamp: new Date().toISOString(),
        coldStartTimeMs: Math.round(coldStartTime * 10) / 10,
        warmStartTimeMs: Math.round(warmStartTime * 10) / 10,
        steadyStateCpuPercent: Math.round(avgCpu * 100) / 100,
        peakMemoryMb: Math.round(peakFootprint * 10) / 10,
        steadyStatePrivateDirtyMb: Math.round(avgFootprint * 10) / 10,
        steadyStateRssMb: Math.round(avgRss * 10) / 10,
        steadyStateRendererCount: avgRenderers,
        steadyStateRendererFootprintMb: Math.round(avgRendererFootprint * 10) / 10,
        steadyStateJsHeapMb: Math.round(avgHeap * 10) / 10,
        steadyStateDomNodes: avgNodes,
        tabSwitchLatencyP50Ms: Math.round(tabP50 * 100) / 100,
        tabSwitchLatencyP95Ms: Math.round(tabP95 * 100) / 100,
        spaceSwitchLatencyP50Ms: Math.round(spaceP50 * 100) / 100,
        spaceSwitchLatencyP95Ms: Math.round(spaceP95 * 100) / 100,
        samples,
      };

      const outPath = path.join(
        this.config.outputDir,
        `benchmark_${this.config.browserType}_${this.config.workload}_${Date.now()}.json`
      );
      fs.writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf-8');
      console.log(`[Re-Arc Benchmark] Saved ${outPath}`);
      return result;
    } finally {
      if (browser) {
        await browser.disconnect().catch(() => {});
      }
      await this.killSpawnedTreeSafely(child);
      await sleep(300);
      try {
        fs.rmSync(startupDir, { recursive: true, force: true });
        fs.rmSync(runDir, { recursive: true, force: true });
      } catch {}
      await localServer.close();
    }
  }
}

function resolveDefaultOmniBrowserExec(): string {
  const repoRoot =
    path.basename(__dirname) === 'dist'
      ? path.resolve(__dirname, '../..')
      : path.resolve(__dirname, '..');
  const candidates = [
    '/Applications/Omni Browser.app/Contents/MacOS/Omni Browser',
    path.join(repoRoot, 'dist', 'Omni Browser.app', 'Contents', 'MacOS', 'Omni Browser'),
    '/Applications/Re-Arc.app/Contents/MacOS/Re-Arc',
    path.join(repoRoot, 'dist', 'Re-Arc.app', 'Contents', 'MacOS', 'Re-Arc'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

export async function runHeadToHeadComparison(idleDurationMs = 6000): Promise<void> {
  const outputDir = path.resolve(__dirname, 'results');
  const tempBaseDir = path.join(os.tmpdir(), 're_arc_head_to_head_bench');
  fs.mkdirSync(outputDir, { recursive: true });
  fs.mkdirSync(tempBaseDir, { recursive: true });

  const reArcExec = resolveDefaultOmniBrowserExec();
  const braveExec = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';

  const workloads: BenchmarkWorkload[] = [
    'baseline_1tab',
    'moderate_10tab',
    'stress_50tab_5spaces',
  ];

  const targets: Array<{ browserType: BrowserTarget; executablePath: string }> = [];
  if (fs.existsSync(reArcExec)) {
    targets.push({ browserType: 're-arc', executablePath: reArcExec });
  }
  if (fs.existsSync(braveExec)) {
    targets.push({ browserType: 'brave-isolated', executablePath: braveExec });
  }

  const allResults: BenchmarkResult[] = [];
  for (const workload of workloads) {
    for (const target of targets) {
      const suite = new ArcBenchmarkSuite({
        browserType: target.browserType,
        executablePath: target.executablePath,
        userDataDir: tempBaseDir,
        headless: false,
        workload,
        iterations: 1,
        idleDurationMs,
        outputDir,
      });
      const res = await suite.run();
      allResults.push(res);
    }
  }

  const arcPassive = inspectArcAppReadOnly();

  try {
    fs.rmSync(tempBaseDir, { recursive: true, force: true });
  } catch {}

  const summaryPayload = {
    generatedAt: new Date().toISOString(),
    platform: `${os.platform()}-${os.arch()}`,
    osRelease: os.release(),
    cpuModel: os.cpus()[0]?.model || 'Apple Silicon',
    passiveArcAppInspection: arcPassive,
    results: allResults,
  };

  const latestJsonPath = path.join(outputDir, 'head_to_head_latest.json');
  fs.writeFileSync(latestJsonPath, JSON.stringify(summaryPayload, null, 2), 'utf-8');

  console.log('\n================ HEAD-TO-HEAD BENCHMARK MATRIX ================');
  console.log(
    '| Browser | Workload | Cold Start | Warm Start | phys_footprint | RSS | Renderers | Idle CPU | Tab P50/P95 | Space P50/P95 |'
  );
  console.log(
    '| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  );
  for (const r of allResults) {
    console.log(
      `| ${r.browser} | ${r.workload} | ${r.coldStartTimeMs.toFixed(0)} ms | ${r.warmStartTimeMs.toFixed(0)} ms | ${r.steadyStatePrivateDirtyMb.toFixed(1)} MB | ${r.steadyStateRssMb.toFixed(1)} MB | ${r.steadyStateRendererCount} | ${r.steadyStateCpuPercent.toFixed(2)}% | ${r.tabSwitchLatencyP50Ms.toFixed(1)}/${r.tabSwitchLatencyP95Ms.toFixed(1)} ms | ${r.spaceSwitchLatencyP50Ms.toFixed(1)}/${r.spaceSwitchLatencyP95Ms.toFixed(1)} ms |`
    );
  }
  console.log('---------------------------------------------------------------');
  console.log(
    `Passive Read-Only Arc.app Check: installed=${arcPassive.installed}, version=${arcPassive.version}, bundleDisk=${arcPassive.bundleDiskSizeMb} MB, runningUntouched=${arcPassive.currentlyRunningUntouched}${arcPassive.livePhysFootprintMb ? ` (livePhysFootprint=${arcPassive.livePhysFootprintMb} MB across ${arcPassive.liveProcessCount} procs)` : ''}`
  );
  console.log(`Saved full matrix to: ${latestJsonPath}`);
  console.log('===============================================================\n');
}

// CLI Execution Entry Point
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--head-to-head')) {
    const idleArg = args.find((a) => a.startsWith('--idle-ms='));
    const idleMs = idleArg ? parseInt(idleArg.split('=')[1], 10) || 6000 : 6000;
    runHeadToHeadComparison(idleMs).catch((err) => {
      console.error('Head-to-head benchmark failed:', err);
      process.exit(1);
    });
  } else {
    const browserType: BrowserTarget = (args[0] as BrowserTarget) || 're-arc';
    const defaultExec =
      browserType === 're-arc' || browserType === 'arc-on-brave'
        ? resolveDefaultOmniBrowserExec()
        : '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    const executablePath = args[1] || defaultExec;
    const workload: BenchmarkWorkload = (args[2] as BenchmarkWorkload) || 'baseline_1tab';

    const harness = new ArcBenchmarkSuite({
      browserType,
      executablePath,
      userDataDir: path.join(os.tmpdir(), 're_arc_benchmarks'),
      headless: false,
      workload,
      iterations: 1,
      idleDurationMs: 6000,
      outputDir: path.resolve(__dirname, 'results'),
    });

    harness
      .run()
      .then((res) => {
        console.log('\n================ BENCHMARK SUMMARY ================');
        console.log(`Browser: ${res.browser}`);
        console.log(`Workload: ${res.workload}`);
        console.log(`Cold Start Time: ${res.coldStartTimeMs.toFixed(1)} ms`);
        console.log(`Warm Start Time: ${res.warmStartTimeMs.toFixed(1)} ms`);
        console.log(`Steady-State phys_footprint: ${res.steadyStatePrivateDirtyMb.toFixed(1)} MB`);
        console.log(`Steady-State RSS: ${res.steadyStateRssMb.toFixed(1)} MB`);
        console.log(`Renderer Processes: ${res.steadyStateRendererCount}`);
        console.log(`Peak phys_footprint: ${res.peakMemoryMb.toFixed(1)} MB`);
        console.log(`Steady-State CPU: ${res.steadyStateCpuPercent.toFixed(2)} %`);
        console.log(
          `Tab Switch Latency P50 / P95: ${res.tabSwitchLatencyP50Ms.toFixed(1)} ms / ${res.tabSwitchLatencyP95Ms.toFixed(1)} ms`
        );
        console.log(
          `Space Switch Latency P50 / P95: ${res.spaceSwitchLatencyP50Ms.toFixed(1)} ms / ${res.spaceSwitchLatencyP95Ms.toFixed(1)} ms`
        );
        console.log('===================================================\n');
      })
      .catch((err) => {
        console.error('Benchmark execution error:', err);
        process.exit(1);
      });
  }
}
