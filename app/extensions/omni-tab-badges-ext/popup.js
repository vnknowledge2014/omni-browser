'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const listEl = document.getElementById('unread-list');
  const totalPillEl = document.getElementById('total-pill');
  const clearBtn = document.getElementById('clear-btn');
  const toggleEnabledEl = document.getElementById('toggle-enabled');
  const togglePrefixEl = document.getElementById('toggle-title-prefix');
  const toggleFloatingEl = document.getElementById('toggle-floating-alerts');
  const selectStyleEl = document.getElementById('select-badge-style');
  const muteHostBtn = document.getElementById('mute-host-btn');

  let currentSettings = {
    enabled: true,
    syncTitlePrefix: false,
    badgeStyle: 'red-dot',
    floatingAlerts: true,
    mutedHosts: {},
  };
  let currentActiveHost = '';

  function renderEntries(entries) {
    listEl.textContent = '';
    const total = entries.reduce((acc, e) => acc + (Number(e.count) || 0), 0);
    if (total > 0) {
      totalPillEl.hidden = false;
      totalPillEl.textContent = total > 99 ? '99+' : String(total);
    } else if (entries.length > 0) {
      totalPillEl.hidden = false;
      totalPillEl.textContent = '•';
    } else {
      totalPillEl.hidden = true;
    }

    if (!entries.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent =
        'No unread messages or notifications across open tabs right now.';
      listEl.appendChild(empty);
      return;
    }

    for (const item of entries) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'tab-card';

      if (item.faviconUrl && (item.faviconUrl.startsWith('data:image/') || item.faviconUrl.startsWith('https://') || item.faviconUrl.startsWith('http://'))) {
        const img = document.createElement('img');
        img.className = 'tab-icon';
        img.src = item.faviconUrl;
        img.alt = '';
        card.appendChild(img);
      } else {
        const mono = document.createElement('span');
        mono.className = 'tab-icon-fallback';
        mono.style.background = item.brandColor || '#29A9EB';
        mono.textContent = (item.host || item.title || 'T').charAt(0).toUpperCase();
        card.appendChild(mono);
      }

      const copy = document.createElement('div');
      copy.className = 'tab-copy';
      const titleEl = document.createElement('div');
      titleEl.className = 'tab-title';
      titleEl.textContent = item.title || item.host || 'Tab';
      const subEl = document.createElement('div');
      subEl.className = 'tab-sub';
      subEl.textContent = item.lastNotifTitle
        ? `${item.lastNotifTitle}${item.lastNotifBody ? ' — ' + item.lastNotifBody : ''}`
        : item.host || item.url || '';
      copy.append(titleEl, subEl);

      const badge = document.createElement('span');
      badge.className = 'tab-badge' + (!item.badgeText && item.dot ? ' is-dot' : '');
      badge.style.background = item.brandColor || '#FF3B30';
      badge.textContent = item.badgeText ? `${item.badgeText} new` : '';

      card.append(copy, badge);
      card.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ type: 'focus-tab', tabId: item.tabId });
        window.close();
      });
      listEl.appendChild(card);
    }
  }

  function renderControls() {
    toggleEnabledEl.checked = currentSettings.enabled !== false;
    togglePrefixEl.checked = currentSettings.syncTitlePrefix !== false;
    if (toggleFloatingEl) {
      toggleFloatingEl.checked = currentSettings.floatingAlerts !== false;
    }
    if (selectStyleEl) {
      const style = currentSettings.badgeStyle;
      selectStyleEl.value =
        style === 'red-dot' || style === 'omni-morph' || style === 'corner' ? style : 'red-dot';
    }
    if (currentActiveHost) {
      muteHostBtn.hidden = false;
      const isMuted = Boolean(currentSettings.mutedHosts && currentSettings.mutedHosts[currentActiveHost]);
      muteHostBtn.textContent = isMuted
        ? `Unmute ${currentActiveHost}`
        : `Mute ${currentActiveHost}`;
    } else {
      muteHostBtn.hidden = true;
    }
  }

  async function refresh() {
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'get-popup-state' });
      if (!resp || !resp.ok) return;
      currentSettings = resp.settings || currentSettings;
      currentActiveHost = resp.activeHost || '';
      renderControls();
      renderEntries(Array.isArray(resp.entries) ? resp.entries : []);
    } catch (_e) {}
  }

  toggleEnabledEl.addEventListener('change', async () => {
    await chrome.runtime.sendMessage({
      type: 'update-settings',
      patch: { enabled: toggleEnabledEl.checked },
    });
    await refresh();
  });

  togglePrefixEl.addEventListener('change', async () => {
    await chrome.runtime.sendMessage({
      type: 'update-settings',
      patch: { syncTitlePrefix: togglePrefixEl.checked },
    });
    await refresh();
  });

  if (toggleFloatingEl) {
    toggleFloatingEl.addEventListener('change', async () => {
      await chrome.runtime.sendMessage({
        type: 'update-settings',
        patch: { floatingAlerts: toggleFloatingEl.checked },
      });
      await refresh();
    });
  }

  if (selectStyleEl) {
    selectStyleEl.addEventListener('change', async () => {
      await chrome.runtime.sendMessage({
        type: 'update-settings',
        patch: { badgeStyle: selectStyleEl.value },
      });
      await refresh();
    });
  }

  muteHostBtn.addEventListener('click', async () => {
    if (!currentActiveHost) return;
    const nextMuted = Object.assign({}, currentSettings.mutedHosts || {});
    if (nextMuted[currentActiveHost]) delete nextMuted[currentActiveHost];
    else nextMuted[currentActiveHost] = true;
    await chrome.runtime.sendMessage({
      type: 'update-settings',
      patch: { mutedHosts: nextMuted },
    });
    await refresh();
  });

  clearBtn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'clear-all-notifs' });
    await refresh();
  });

  void refresh();
});
