// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const sqlite = require('node:sqlite');
const { ArcFaviconReader, walkStateTabNodes } = require('./favicon_engine');

let electronNativeImage = null;
try {
  ({ nativeImage: electronNativeImage } = require('electron'));
} catch (_err) {}

// ============================================================================
// 1. PURE UTILITIES & CONVERSION ALGORITHMS
// ============================================================================

function parseArcPairArray(arr, visitor) {
  if (!Array.isArray(arr)) return;
  for (let i = 0; i + 1 < arr.length; i += 2) {
    const key = arr[i];
    const val = arr[i + 1];
    if (key !== undefined && val !== undefined) {
      visitor(key, val);
    }
  }
}

function clampChannel(val) {
  if (typeof val !== 'number' || Number.isNaN(val)) return 0;
  return Math.min(1, Math.max(0, val));
}

function extendedSrgbToHex(colorObj, fallbackHex = '#2F3B69') {
  if (!colorObj || typeof colorObj !== 'object') return fallbackHex;
  const r = Math.round(clampChannel(colorObj.red) * 255);
  const g = Math.round(clampChannel(colorObj.green) * 255);
  const b = Math.round(clampChannel(colorObj.blue) * 255);
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1).toUpperCase()}`;
}

function hexRelativeLuminance(hex) {
  const clean = String(hex || '#2F3B69').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  const rgb = Number.isFinite(n)
    ? [(n >> 16) & 255, (n >> 8) & 255, n & 255]
    : [0x2f, 0x3b, 0x69];
  const lin = (byte) => {
    const c = byte / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}

function parseArcWindowTheme(windowTheme, fallbackPreset) {
  const pc = windowTheme?.primaryColorPalette;
  if (!pc) {
    return Object.assign(
      { primary: '#2F3B69', secondary: '#1C223B', accent: '#7D9CFF', mode: 'dark', intensity: 85 },
      fallbackPreset || {}
    );
  }
  const primary = extendedSrgbToHex(pc.shaded || pc.midTone, '#2F3B69');
  const secondary = extendedSrgbToHex(pc.shadedDark || pc.shaded, '#1C223B');
  const accent = extendedSrgbToHex(pc.tintedLight || pc.midTone, '#7D9CFF');
  const lp = hexRelativeLuminance(primary);
  const ls = hexRelativeLuminance(secondary);
  const avgLum = (lp + ls) * 0.5;
  const minLum = Math.min(lp, ls);
  const contentAppearance =
    windowTheme?.background?.single?._0?.contentOverBackgroundAppearance;
  // Arc's contentOverBackgroundAppearance === 'light' means light/white text over a dark/vibrant bg.
  let mode = 'dark';
  if (contentAppearance === 'light') {
    mode = 'dark';
  } else if (contentAppearance === 'dark') {
    mode = avgLum >= 0.38 && minLum >= 0.22 ? 'light' : 'dark';
  } else {
    mode = avgLum >= 0.38 && minLum >= 0.22 ? 'light' : 'dark';
  }
  return {
    primary,
    secondary,
    accent,
    mode,
    intensity: 85,
  };
}

function cfAbsoluteTimeToUnixMs(cfSec) {
  if (typeof cfSec !== 'number' || !Number.isFinite(cfSec) || cfSec <= 0) {
    return Date.now();
  }
  // Apple CFAbsoluteTime: seconds since 2001-01-01 00:00:00 UTC (978307200 sec after Unix epoch)
  return Math.round((cfSec + 978307200) * 1000);
}

function webKitMicrosecondsToUnixMs(usStringOrNum) {
  try {
    if (!usStringOrNum) return Date.now();
    const usBig = BigInt(usStringOrNum);
    if (usBig <= 0n) return Date.now();
    // WebKit microseconds since 1601-01-01 00:00:00 UTC
    // 11,644,473,600,000 ms between 1601-01-01 and 1970-01-01
    return Number(usBig / 1000n) - 11644473600000;
  } catch (_e) {
    return Date.now();
  }
}

function cleanHostname(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.hostname.replace(/^www\./, '');
  } catch (_e) {
    return String(rawUrl || '').slice(0, 40);
  }
}

function extractIconKey(customInfo, fallbackIdx = 0) {
  const iconType = customInfo?.iconType;
  if (!iconType) return '';
  if (typeof iconType.icon === 'string' && iconType.icon.trim()) {
    return iconType.icon.trim().toLowerCase();
  }
  if (typeof iconType.emoji_v2 === 'string' && iconType.emoji_v2.trim()) {
    return iconType.emoji_v2.trim();
  }
  if (typeof iconType.emoji === 'string' && iconType.emoji.trim()) {
    return iconType.emoji.trim();
  }
  if (typeof iconType.emoji === 'number' && Number.isFinite(iconType.emoji)) {
    try {
      return String.fromCodePoint(iconType.emoji);
    } catch (_e) {}
  }
  return '';
}

// ============================================================================
// 2. READ-ONLY ARC STATE EXTRACTION
// ============================================================================

async function readArcState(
  arcDir = path.join(os.homedir(), 'Library', 'Application Support', 'Arc'),
  opts = {}
) {
  if (!fs.existsSync(arcDir)) {
    throw new Error(`Arc Application Support directory not found at: ${arcDir}`);
  }

  const sidebarPath = path.join(arcDir, 'StorableSidebar.json');
  const windowsPath = path.join(arcDir, 'StorableWindows.json');
  const archivePath = path.join(arcDir, 'StorableArchiveItems.json');
  const routingPath = path.join(arcDir, 'StorableLinkRouting.json');
  const historyPath = path.join(arcDir, 'User Data', 'Default', 'History');
  const extensionsDir = path.join(arcDir, 'User Data', 'Default', 'Extensions');

  if (!fs.existsSync(sidebarPath)) {
    throw new Error(`Arc StorableSidebar.json not found at: ${sidebarPath}`);
  }

  // --- A. StorableWindows.json ---
  let sidebarWidth = 379;
  let focusedSpaceID = null;
  const expandedItemsSet = new Set();

  if (fs.existsSync(windowsPath)) {
    try {
      const winJson = JSON.parse(await fsp.readFile(windowsPath, 'utf8'));
      const win0 = winJson?.windows?.[0];
      if (win0) {
        if (Number.isFinite(Number(win0.sidebarWidth))) {
          sidebarWidth = Math.min(420, Math.max(210, Number(win0.sidebarWidth)));
        }
        if (typeof win0.focusedSpaceID === 'string') {
          focusedSpaceID = win0.focusedSpaceID;
        }
        if (Array.isArray(win0.expandedItems)) {
          for (const item of win0.expandedItems) {
            if (typeof item === 'string') expandedItemsSet.add(item);
            else if (item?.id) expandedItemsSet.add(item.id);
          }
        }
      }
    } catch (err) {
      console.warn('[ArcSync] StorableWindows.json read non-fatal error:', err.message);
    }
  }

  // --- B. StorableSidebar.json ---
  const sidebarJson = JSON.parse(await fsp.readFile(sidebarPath, 'utf8'));
  const c1 = sidebarJson?.sidebar?.containers?.[1];
  if (!c1 || !Array.isArray(c1.spaces) || !Array.isArray(c1.items)) {
    throw new Error('Unrecognized StorableSidebar.json structure in container 1');
  }

  const spacesMap = new Map();
  parseArcPairArray(c1.spaces, (k, v) => spacesMap.set(k, v));

  const itemsMap = new Map();
  parseArcPairArray(c1.items, (k, v) => itemsMap.set(k, v));

  const topAppsContainerMap = new Map();
  if (Array.isArray(c1.topAppsContainerIDs)) {
    parseArcPairArray(c1.topAppsContainerIDs, (desc, uuid) => {
      topAppsContainerMap.set(desc, uuid);
    });
  }

  const fallbackThemes = [
    { primary: '#2F3B69', secondary: '#1C223B', accent: '#7D9CFF', mode: 'dark', intensity: 85 },
    { primary: '#4D2F4E', secondary: '#24182A', accent: '#F28DB2', mode: 'dark', intensity: 85 },
    { primary: '#234442', secondary: '#142526', accent: '#63D7C6', mode: 'dark', intensity: 85 },
    { primary: '#523526', secondary: '#261812', accent: '#FFA66B', mode: 'dark', intensity: 85 },
    { primary: '#283B5B', secondary: '#162136', accent: '#67C3FF', mode: 'dark', intensity: 85 },
    { primary: '#EDE8DF', secondary: '#DFD8CC', accent: '#3B5BDB', mode: 'light', intensity: 85 },
    { primary: '#1F2A38', secondary: '#121922', accent: '#4E9AF1', mode: 'dark', intensity: 85 },
  ];

  const spaceIdMap = new Map(); // arcSpaceUuid -> omniSpaceId
  const spaces = [];
  let totalPinnedItems = 0;
  let totalTodayTabs = 0;
  let spaceIndex = 0;

  // Recursive tree-walker for pinned containers
  function walkItemTree(containerId, depth = 1) {
    const container = itemsMap.get(containerId);
    if (!container || !Array.isArray(container.childrenIds)) return [];
    const result = [];

    for (const childId of container.childrenIds) {
      const item = itemsMap.get(childId);
      if (!item) continue;

      if (item.data?.list) {
        // Nested Folder
        const isExpanded = expandedItemsSet.has(childId) || Boolean(item.isExpanded);
        const children = walkItemTree(childId, depth + 1);
        result.push({
          id: `fld_arc_${childId}`,
          arcId: childId,
          type: 'folder',
          title: String(item.title || 'Folder').slice(0, 80),
          expanded: isExpanded,
          depth,
          children,
        });
      } else if (item.data?.splitView) {
        // Pinned Split View
        const panes = [];
        for (const paneId of item.childrenIds || []) {
          const paneItem = itemsMap.get(paneId);
          if (paneItem && paneItem.data?.tab) {
            const url = paneItem.data.tab.savedURL || paneItem.data.tab.url || '';
            const title = String(
              paneItem.title || paneItem.data.tab.savedTitle || cleanHostname(url) || 'Pane Tab'
            ).slice(0, 100);
            totalPinnedItems++;
            panes.push({
              id: `tab_arc_${paneId}`,
              arcId: paneId,
              type: 'tab',
              title,
              pinnedTitle: title,
              url,
              pinnedUrl: url,
              createdAt: cfAbsoluteTimeToUnixMs(paneItem.createdAt),
              lastActiveAt: cfAbsoluteTimeToUnixMs(paneItem.data.tab.timeLastActiveAt),
            });
          }
        }
        totalPinnedItems++;
        result.push({
          id: `split_arc_${childId}`,
          arcId: childId,
          type: 'split',
          orientation: item.data.splitView.orientation === 'vertical' ? 'vertical' : 'horizontal',
          ratio: 0.5,
          panes,
        });
      } else if (item.data?.tab) {
        // Pinned Tab
        const url = item.data.tab.savedURL || item.data.tab.url || '';
        const title = String(
          item.title || item.data.tab.savedTitle || cleanHostname(url) || 'Pinned Tab'
        ).slice(0, 100);
        totalPinnedItems++;
        result.push({
          id: `tab_arc_${childId}`,
          arcId: childId,
          type: 'tab',
          title,
          pinnedTitle: title,
          url,
          pinnedUrl: url,
          createdAt: cfAbsoluteTimeToUnixMs(item.createdAt),
          lastActiveAt: cfAbsoluteTimeToUnixMs(item.data.tab.timeLastActiveAt),
        });
      }
    }
    return result;
  }

  for (const [arcSpaceId, spObj] of spacesMap.entries()) {
    const slug = String(spObj.title || `space_${spaceIndex + 1}`)
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .slice(0, 20)
      .toLowerCase();
    const omniSpaceId = `space_arc_${spaceIndex + 1}_${slug}`;
    spaceIdMap.set(arcSpaceId, omniSpaceId);

    // Identify pinned and unpinned containers
    let pinnedContainerId = null;
    let unpinnedContainerId = null;
    const n = spObj.newContainerIDs || [];
    for (let i = 0; i + 1 < n.length; i += 2) {
      const desc = n[i];
      const cid = n[i + 1];
      if (desc && typeof desc === 'object') {
        if ('pinned' in desc) pinnedContainerId = cid;
        if ('unpinned' in desc) unpinnedContainerId = cid;
      }
    }

    // Walk pinned items (NO TRUNCATION!)
    const pinned = pinnedContainerId ? walkItemTree(pinnedContainerId, 1) : [];

    // Walk today items
    const today = [];
    if (unpinnedContainerId) {
      const unpinnedContainer = itemsMap.get(unpinnedContainerId);
      if (unpinnedContainer && Array.isArray(unpinnedContainer.childrenIds)) {
        for (const childId of unpinnedContainer.childrenIds) {
          const item = itemsMap.get(childId);
          if (!item || !item.data?.tab) continue;
          const url = item.data.tab.savedURL || item.data.tab.url || '';
          const title = String(
            item.title || item.data.tab.savedTitle || cleanHostname(url) || 'Today Tab'
          ).slice(0, 100);
          totalTodayTabs++;
          today.push({
            id: `tab_today_${childId}`,
            arcId: childId,
            title,
            url,
            createdAt: cfAbsoluteTimeToUnixMs(item.createdAt),
            lastActiveAt: Date.now(), // Neo to Date.now() to prevent auto-archive sweep!
          });
        }
      }
    }

    const theme = parseArcWindowTheme(
      spObj.customInfo?.windowTheme,
      fallbackThemes[spaceIndex % fallbackThemes.length]
    );

    const rawIcon = extractIconKey(spObj.customInfo, spaceIndex);
    const customBasename = spObj?.profile?.custom?._0?.directoryBasename;
    const isDefaultSpaceProfile = Boolean(spObj?.profile?.default === true || !customBasename);
    const profileId = isDefaultSpaceProfile
      ? 'work'
      : `arc_profile_${String(customBasename).replace(/[^a-zA-Z0-9_-]+/g, '_').toLowerCase()}`;

    const firstTabId =
      pinned.find((p) => p.type === 'tab')?.id ||
      pinned.find((p) => p.type === 'folder' && p.children?.[0])?.children?.[0]?.id ||
      today[0]?.id ||
      `tab_default_${omniSpaceId}`;

    spaces.push({
      id: omniSpaceId,
      arcRawSpaceId: arcSpaceId,
      title: String(spObj.title || `Space ${spaceIndex + 1}`).trim().slice(0, 60),
      profileId,
      icon: rawIcon,
      theme,
      pinned,
      today,
      activeTabId: firstTabId,
    });

    spaceIndex++;
  }

  // --- C. Top Apps / Favorites Extraction ---
  const favoritesByProfile = {};
  let defaultTopAppsCount = 0;

  for (const [desc, containerUuid] of topAppsContainerMap.entries()) {
    const isDefault = Boolean(desc && typeof desc === 'object' && desc.default === true);
    const profileKey = isDefault ? 'work' : 'arc_profile_custom';
    const topAppsContainer = itemsMap.get(containerUuid);
    const favs = [];

    if (topAppsContainer && Array.isArray(topAppsContainer.childrenIds)) {
      for (const childId of topAppsContainer.childrenIds) {
        const item = itemsMap.get(childId);
        if (!item || !item.data?.tab) continue;
        const url = item.data.tab.savedURL || item.data.tab.url || '';
        const cleanTitle = String(
          item.title || item.data.tab.savedTitle || cleanHostname(url) || 'Favorite'
        ).slice(0, 80);
        favs.push({
          id: `fav_arc_${childId}`,
          arcId: childId,
          title: cleanTitle,
          pinnedTitle: cleanTitle,
          url,
          pinnedUrl: url,
          icon: 'globe',
          createdAt: cfAbsoluteTimeToUnixMs(item.createdAt),
          lastActiveAt: Date.now(),
        });
      }
    }

    if (isDefault) defaultTopAppsCount = favs.length;
    favoritesByProfile[profileKey] = favs;
  }

  // --- D. StorableArchiveItems.json ---
  const archivedTabs = [];
  if (fs.existsSync(archivePath)) {
    try {
      const arcJson = JSON.parse(await fsp.readFile(archivePath, 'utf8'));
      if (Array.isArray(arcJson.items)) {
        parseArcPairArray(arcJson.items, (id, itemVal) => {
          const tabData = itemVal?.sidebarItem?.data?.tab;
          if (!tabData) return;
          const url = tabData.savedURL || tabData.url;
          if (!url) return;
          const title = String(
            itemVal.sidebarItem?.title || tabData.savedTitle || cleanHostname(url) || 'Archived Tab'
          ).slice(0, 100);
          const rawSpaceId = itemVal?.source?.space?._0;
          const targetSpace = spaces.find((s) => s.arcRawSpaceId === rawSpaceId);
          archivedTabs.push({
            id: `arch_arc_${id}`,
            arcId: id,
            title,
            url,
            spaceTitle: targetSpace ? targetSpace.title : 'Arc Archive',
            archivedAt: cfAbsoluteTimeToUnixMs(itemVal.archivedAt),
          });
        });
      }
    } catch (err) {
      console.warn('[ArcSync] StorableArchiveItems.json non-fatal read error:', err.message);
    }
  }

  // --- E. StorableLinkRouting.json ---
  const atcRules = [];
  if (fs.existsSync(routingPath)) {
    try {
      const routingJson = JSON.parse(await fsp.readFile(routingPath, 'utf8'));
      const rules = Array.isArray(routingJson.rules) ? routingJson.rules : [];
      for (const r of rules) {
        const pattern = r?.sourceComponents?.[0]?.componentType?.urlMatch?._1;
        if (!pattern) continue;
        let targetSpaceId = spaces[0]?.id || 'space_work';
        if (r?.destination?.space?._0?.mostRecent) {
          targetSpaceId = 'mostRecent';
        } else if (typeof r?.destination?.space?._0 === 'string') {
          targetSpaceId = spaceIdMap.get(r.destination.space._0) || targetSpaceId;
        }
        atcRules.push({
          id: `atc_arc_${r.id || Date.now().toString(36)}`,
          pattern: String(pattern).trim(),
          spaceId: targetSpaceId,
        });
      }
    } catch (err) {
      console.warn('[ArcSync] StorableLinkRouting.json non-fatal read error:', err.message);
    }
  }

  // --- F. SQLite History (Strict Read-Only Immutable) ---
  const history = [];
  if (fs.existsSync(historyPath)) {
    try {
      const db = new sqlite.DatabaseSync(`file:${historyPath}?mode=ro&immutable=1`);
      const query = `
        SELECT id, url, title, visit_count, typed_count,
               CAST(last_visit_time AS TEXT) as last_visit_time_str
        FROM urls
        WHERE hidden = 0
        ORDER BY last_visit_time DESC
        LIMIT 1000
      `;
      const rows = db.prepare(query).all();
      for (const row of rows) {
        if (!row.url) continue;
        const visitedAt = webKitMicrosecondsToUnixMs(row.last_visit_time_str);
        history.push({
          id: `hist_arc_${row.id}`,
          url: row.url,
          title: String(row.title || cleanHostname(row.url) || 'Visited Page').slice(0, 100),
          visitCount: row.visit_count || 1,
          typedCount: row.typed_count || 0,
          visitedAt,
        });
      }
      db.close();
    } catch (err) {
      console.warn('[ArcSync] SQLite History non-fatal read error:', err.message);
    }
  }

  // --- G. Extensions Discovery ---
  const extensionsToImport = [];
  if (fs.existsSync(extensionsDir)) {
    try {
      const entries = await fsp.readdir(extensionsDir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.name === 'Temp') continue;
        const extDirPath = path.join(extensionsDir, ent.name);
        const versions = (await fsp.readdir(extDirPath, { withFileTypes: true }))
          .filter((v) => v.isDirectory())
          .map((v) => v.name);
        if (versions.length === 0) continue;
        versions.sort();
        const latestVersion = versions[versions.length - 1];
        const latestDir = path.join(extDirPath, latestVersion);
        const manifestPath = path.join(latestDir, 'manifest.json');
        if (fs.existsSync(manifestPath)) {
          extensionsToImport.push({
            id: ent.name,
            version: latestVersion,
            srcDir: latestDir,
          });
        }
      }
    } catch (err) {
      console.warn('[ArcSync] Extensions discovery non-fatal error:', err.message);
    }
  }

  // Active space resolution
  let activeSpaceId = spaces[0]?.id;
  if (focusedSpaceID && spaceIdMap.has(focusedSpaceID)) {
    activeSpaceId = spaceIdMap.get(focusedSpaceID);
  }

  // Hydrate favicons from Arc's Chromium Favicons SQLite DB (strictly read-only)
  let arcFaviconReader = null;
  try {
    arcFaviconReader = new ArcFaviconReader(arcDir, opts.nativeImage || electronNativeImage);
    const applyLookup = (item) => {
      if (!item || typeof item !== 'object') return;
      if (item.favicon && /^data:image\//i.test(item.favicon)) return;
      const primaryUrl = item.url || item.pinnedUrl;
      if (!primaryUrl) return;
      const hit =
        arcFaviconReader.lookupUrl(primaryUrl) ||
        (item.pinnedUrl && item.pinnedUrl !== primaryUrl ? arcFaviconReader.lookupUrl(item.pinnedUrl) : null);
      if (hit?.dataUrl) {
        item.favicon = hit.dataUrl;
      }
    };
    walkStateTabNodes({ spaces, favoritesByProfile, archivedTabs }, applyLookup);
    for (const h of history) {
      applyLookup(h);
    }
  } catch (favErr) {
    console.warn('[ArcSync] Non-fatal Arc favicon hydration warning:', favErr?.message || favErr);
  } finally {
    if (arcFaviconReader) arcFaviconReader.close();
  }

  return {
    sidebarWidth,
    activeSpaceId,
    spaces,
    favoritesByProfile,
    archivedTabs,
    atcRules,
    history,
    extensionsToImport,
    stats: {
      spacesCount: spaces.length,
      totalPinnedItems,
      totalTodayTabs,
      defaultTopAppsCount,
      archivedTabsCount: archivedTabs.length,
      historyCount: history.length,
      extensionsCount: extensionsToImport.length,
    },
  };
}

// ============================================================================
// 3. EXTENSION COPY & SANITIZATION (STRIP _metadata)
// ============================================================================

async function copyAndSanitizeExtension(srcVersionDir, destDir) {
  await fsp.mkdir(destDir, { recursive: true });
  const entries = await fsp.readdir(srcVersionDir, { withFileTypes: true });
  for (const entry of entries) {
    // CRITICAL: Electron's session.loadExtension throws if Chrome Web Store _metadata is present
    if (entry.name === '_metadata') continue;
    const srcPath = path.join(srcVersionDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyAndSanitizeExtension(srcPath, destPath);
    } else {
      await fsp.copyFile(srcPath, destPath);
    }
  }
}

// ============================================================================
// 4. PRE-SYNC BACKUP & RESTORE
// ============================================================================

async function createPreArcBackup(userDataDir) {
  const timestamp = Date.now();
  const backupFolder = `pre-arc-sync-${timestamp}`;
  const backupDir = path.join(userDataDir, 'backups', backupFolder);
  await fsp.mkdir(backupDir, { recursive: true });

  const filesToBackup = [
    're_arc_state.json',
    're_arc.sqlite',
    're_arc.sqlite-wal',
    're_arc.sqlite-shm',
  ];

  const backedUp = [];
  for (const file of filesToBackup) {
    const src = path.join(userDataDir, file);
    if (fs.existsSync(src)) {
      const dest = path.join(backupDir, file);
      await fsp.copyFile(src, dest);
      backedUp.push(file);
    }
  }

  const meta = {
    timestamp,
    isoDate: new Date(timestamp).toISOString(),
    backedUpFiles: backedUp,
    reason: 'pre-arc-sync',
  };
  await fsp.writeFile(path.join(backupDir, 'backup_meta.json'), JSON.stringify(meta, null, 2), 'utf8');

  return { backupFolder, backupDir, timestamp, backedUp };
}

async function restorePreArcBackup(backupIdentifier, userDataDir) {
  const cleanId = String(backupIdentifier || '').trim();
  const folderName = cleanId.startsWith('pre-arc-sync-') ? cleanId : `pre-arc-sync-${cleanId}`;
  const backupDir = path.join(userDataDir, 'backups', folderName);

  if (!fs.existsSync(backupDir)) {
    throw new Error(`Backup directory not found at: ${backupDir}`);
  }

  const filesToRestore = [
    're_arc_state.json',
    're_arc.sqlite',
    're_arc.sqlite-wal',
    're_arc.sqlite-shm',
  ];

  const restored = [];
  for (const file of filesToRestore) {
    const src = path.join(backupDir, file);
    if (fs.existsSync(src)) {
      const dest = path.join(userDataDir, file);
      await fsp.copyFile(src, dest);
      restored.push(file);
    }
  }

  let restoredState = null;
  const jsonPath = path.join(userDataDir, 're_arc_state.json');
  if (fs.existsSync(jsonPath)) {
    restoredState = JSON.parse(await fsp.readFile(jsonPath, 'utf8'));
  }

  return {
    ok: true,
    folderName,
    restoredFiles: restored,
    restoredState,
  };
}

// ============================================================================
// 5. COMPREHENSIVE LIVE SYNC ENGINE
// ============================================================================

async function syncFromArc({
  arcDir = path.join(os.homedir(), 'Library', 'Application Support', 'Arc'),
  userDataDir = path.join(os.homedir(), 'Library', 'Application Support', 'Omni Browser'),
  currentState = null,
  storageEngine = null,
  nativeImage = electronNativeImage,
} = {}) {
  // 1. Create automatic pre-sync backup
  const backupInfo = await createPreArcBackup(userDataDir);

  // 2. Read full Arc state (strictly read-only)
  const arcData = await readArcState(arcDir, { nativeImage });

  // 3. Copy and sanitize 6 MV3 extensions
  const importedExtBase = path.join(userDataDir, 'arc_imported_extensions');
  await fsp.mkdir(importedExtBase, { recursive: true });
  const importedExtDirs = [];

  for (const ext of arcData.extensionsToImport) {
    const targetDir = path.join(importedExtBase, ext.id, ext.version);
    try {
      await copyAndSanitizeExtension(ext.srcDir, targetDir);
      importedExtDirs.push(targetDir);
    } catch (err) {
      console.warn(`[ArcSync] Failed copying extension ${ext.id}:`, err.message);
    }
  }

  // 4. Preserve newly opened tabs from Omni Browser prior to sync
  const existingTodayTabs = [];
  if (currentState && Array.isArray(currentState.spaces)) {
    for (const sp of currentState.spaces) {
      for (const t of sp.today || []) {
        if (!t?.url) continue;
        const isArcImported = String(t.id || '').startsWith('tab_today_') || String(t.id || '').startsWith('tab_arc_');
        // If not already in Arc's list or newly created in Omni
        if (!isArcImported || !arcData.spaces.some((s) => s.today.some((at) => at.url === t.url))) {
          existingTodayTabs.push({
            id: t.id || `tab_omni_preserved_${Date.now()}`,
            title: t.title || cleanHostname(t.url),
            url: t.url,
            favicon: t.favicon,
            createdAt: t.createdAt || Date.now(),
            lastActiveAt: Date.now(),
          });
        }
      }
    }
  }

  // If there are preserved tabs, merge them into the focused/primary space's Today tabs
  const primarySpace =
    arcData.spaces.find((s) => s.id === arcData.activeSpaceId) ||
    arcData.spaces.find((s) => s.today.length > 0) ||
    arcData.spaces[0];

  if (primarySpace && existingTodayTabs.length > 0) {
    const existingUrls = new Set(primarySpace.today.map((t) => t.url));
    for (const preserved of existingTodayTabs) {
      if (!existingUrls.has(preserved.url)) {
        primarySpace.today.unshift(preserved);
        existingUrls.add(preserved.url);
      }
    }
  }

  // 5. Construct complete synchronized state while preserving local secrets, AI threads & Shields
  const mergedState = Object.assign({}, currentState || {}, {
    version: 10,
    onboardingCompleted: true,
    sidebarHidden: currentState?.sidebarHidden ?? false,
    sidebarWidth: Math.min(420, Math.max(210, Number(arcData.sidebarWidth) || Number(currentState?.sidebarWidth) || 244)),
    activeSpaceId: arcData.activeSpaceId || currentState?.activeSpaceId,
    spaces: arcData.spaces,
    favoritesByProfile: Object.assign({}, currentState?.favoritesByProfile || {}, arcData.favoritesByProfile),
    extensionsByProfile: Object.assign({}, currentState?.extensionsByProfile || {}, {
      work: Array.from(new Set([
        ...(currentState?.extensionsByProfile?.work || []),
        ...importedExtDirs,
      ])),
    }),
    atcRules: arcData.atcRules.length > 0 ? arcData.atcRules : (currentState?.atcRules || []),
    archivedTabs: (arcData.archivedTabs || []).slice(0, 500),
    history: (arcData.history || []).slice(0, 1000),
    downloads: currentState?.downloads || [],
    easels: currentState?.easels || [],
    notes: currentState?.notes || [],
    diaThreads: currentState?.diaThreads || [],
    re_arc_dia_threads: currentState?.re_arc_dia_threads || currentState?.diaThreads || [],
    diaSkills: currentState?.diaSkills || [],
    shieldsDisabledHosts: currentState?.shieldsDisabledHosts || [],
    sitePermissions: currentState?.sitePermissions || {},
    boosts: currentState?.boosts || {},
    cloudSync: currentState?.cloudSync || {},
    lockedSpaces: currentState?.lockedSpaces || {},
    settings: Object.assign({}, currentState?.settings || {}),
    arcMax: Object.assign({}, currentState?.arcMax || {}),
  });

  // 6. Atomically persist to SQLite & JSON via StorageEngine
  if (storageEngine) {
    if (typeof storageEngine.saveAsync === 'function') {
      storageEngine.saveAsync(mergedState);
    }
    // Also synchronous flush if sqlite is available
    if (storageEngine.sqliteDb) {
      try {
        const stmt = storageEngine.sqliteDb.prepare(
          'INSERT OR REPLACE INTO kv_store (key, value, updated_at) VALUES (?, ?, ?);'
        );
        stmt.run('browser_state', JSON.stringify(mergedState), Date.now());
      } catch (_e) {}
    }
    // Direct sync JSON write for instant consistency
    try {
      const jsonPath = path.join(userDataDir, 're_arc_state.json');
      fs.writeFileSync(jsonPath, JSON.stringify(mergedState, null, 2), 'utf8');
    } catch (_e) {}
  } else {
    const jsonPath = path.join(userDataDir, 're_arc_state.json');
    fs.writeFileSync(jsonPath, JSON.stringify(mergedState, null, 2), 'utf8');
  }

  // Calculate final folder and tab counts
  let folderCount = 0;
  let totalPinnedTabs = 0;
  function countNodes(nodes) {
    for (const n of nodes) {
      if (n.type === 'folder') {
        folderCount++;
        if (Array.isArray(n.children)) countNodes(n.children);
      } else if (n.type === 'split') {
        totalPinnedTabs += (n.panes || []).length;
      } else if (n.type === 'tab') {
        totalPinnedTabs++;
      }
    }
  }
  for (const sp of mergedState.spaces) {
    countNodes(sp.pinned || []);
  }

  const finalTodayCount = mergedState.spaces.reduce((acc, s) => acc + (s.today?.length || 0), 0);
  const finalTopAppsCount = mergedState.favoritesByProfile?.work?.length || 0;

  return {
    ok: true,
    state: mergedState,
    backupInfo,
    importedExtDirs,
    stats: {
      spacesCount: mergedState.spaces.length,
      foldersCount: folderCount,
      pinnedTabsCount: totalPinnedTabs,
      todayTabsCount: finalTodayCount,
      topAppsCount: finalTopAppsCount,
      archivedTabsCount: mergedState.archivedTabs.length,
      historyCount: mergedState.history.length,
      extensionsCount: importedExtDirs.length,
    },
  };
}

module.exports = {
  syncFromArc,
  readArcState,
  createPreArcBackup,
  restorePreArcBackup,
  copyAndSanitizeExtension,
  extendedSrgbToHex,
  parseArcWindowTheme,
  cfAbsoluteTimeToUnixMs,
  webKitMicrosecondsToUnixMs,
  extractIconKey,
};
