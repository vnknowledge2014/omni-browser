(function initOmniTabBadgeMain() {
  'use strict';

  if (typeof window === 'undefined' || window.__omniTabBadgeMainInstalled) {
    return;
  }
  window.__omniTabBadgeMainInstalled = true;

  const SIGNAL_EVENT = '__omni_tab_badge_signal__';

  function persistAppBadgeState(detail) {
    try {
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.dataset.omniTabAppBadge = JSON.stringify({
          count: detail.count,
          flag: Boolean(detail.flag),
          cleared: Boolean(detail.cleared),
          ts: Date.now(),
        });
      }
    } catch (_e) {}
  }

  function emitSignal(detail) {
    if (detail && detail.type === 'app-badge') {
      persistAppBadgeState(detail);
    }
    try {
      window.dispatchEvent(new CustomEvent(SIGNAL_EVENT, { detail }));
    } catch (_e) {}
  }

  // 1. Badging API: navigator.setAppBadge / navigator.clearAppBadge
  try {
    const NavProto = typeof Navigator !== 'undefined' ? Navigator.prototype : null;
    if (NavProto) {
      const origSetAppBadge =
        typeof NavProto.setAppBadge === 'function' ? NavProto.setAppBadge : null;
      const origClearAppBadge =
        typeof NavProto.clearAppBadge === 'function' ? NavProto.clearAppBadge : null;

      Object.defineProperty(NavProto, 'setAppBadge', {
        configurable: true,
        writable: true,
        value: function setAppBadge(contents) {
          const hasCount = contents !== undefined && contents !== null;
          const num = hasCount ? Number(contents) : NaN;
          const count = Number.isFinite(num) ? Math.max(0, Math.floor(num)) : 0;
          const cleared = hasCount && count === 0;
          const flag = !hasCount;
          emitSignal({
            type: 'app-badge',
            count,
            flag,
            cleared,
          });
          if (!origSetAppBadge) {
            return Promise.resolve();
          }
          try {
            return origSetAppBadge.apply(this, arguments);
          } catch (err) {
            return Promise.reject(err);
          }
        },
      });

      Object.defineProperty(NavProto, 'clearAppBadge', {
        configurable: true,
        writable: true,
        value: function clearAppBadge() {
          emitSignal({
            type: 'app-badge',
            count: 0,
            flag: false,
            cleared: true,
          });
          if (!origClearAppBadge) {
            return Promise.resolve();
          }
          try {
            return origClearAppBadge.apply(this, arguments);
          } catch (err) {
            return Promise.reject(err);
          }
        },
      });
    }
  } catch (_e) {}

  // 2. Notification constructor Proxy (non-blocking passthrough so Cinnamon native alerts remain intact)
  try {
    if (typeof window.Notification === 'function') {
      const NativeNotification = window.Notification;
      const ProxiedNotification = new Proxy(NativeNotification, {
        construct(target, args, newTarget) {
          const title = args[0] !== undefined ? String(args[0]) : '';
          const options = args[1] && typeof args[1] === 'object' ? args[1] : {};
          emitSignal({
            type: 'web-notification',
            title,
            body: options.body ? String(options.body) : '',
            icon: options.icon ? String(options.icon) : '',
            tag: options.tag ? String(options.tag) : '',
          });
          return Reflect.construct(target, args, newTarget);
        },
        apply(target, thisArg, args) {
          return Reflect.apply(target, thisArg, args);
        },
      });
      Object.defineProperty(window, 'Notification', {
        configurable: true,
        writable: true,
        value: ProxiedNotification,
      });
    }
  } catch (_e) {}

  // 3. ServiceWorkerRegistration.prototype.showNotification (Telegram Web / Zalo / WhatsApp SW alerts)
  try {
    const SwRegProto =
      typeof ServiceWorkerRegistration !== 'undefined'
        ? ServiceWorkerRegistration.prototype
        : null;
    if (SwRegProto && typeof SwRegProto.showNotification === 'function') {
      const origShowNotification = SwRegProto.showNotification;
      Object.defineProperty(SwRegProto, 'showNotification', {
        configurable: true,
        writable: true,
        value: function showNotification(title, options) {
          const opts = options && typeof options === 'object' ? options : {};
          emitSignal({
            type: 'web-notification',
            title: title !== undefined ? String(title) : '',
            body: opts.body ? String(opts.body) : '',
            icon: opts.icon ? String(opts.icon) : '',
            tag: opts.tag ? String(opts.tag) : '',
          });
          try {
            return origShowNotification.apply(this, arguments);
          } catch (err) {
            return Promise.reject(err);
          }
        },
      });
    }
  } catch (_e) {}
})();
