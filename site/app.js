(() => {
  'use strict';

  document.documentElement.classList.add('js-ready');

  const liveStatus = document.getElementById('live-status');
  function announce(msg) {
    if (!liveStatus) return;
    liveStatus.textContent = '';
    requestAnimationFrame(() => {
      liveStatus.textContent = msg;
    });
  }

  // Bilingual EN / VI Dictionary (default EN, persisted in localStorage)
  const I18N = {
    vi: {
      skip: 'Chuyển tới nội dung chính',
      'hero.statement': 'Trình duyệt không gian trên macOS, Linux, Windows, iOS và Android.',
      'hero.cta': 'Tải v1.1.0',
      'nav.board': 'Bảng',
      'nav.features': 'Tính năng',
      'nav.arch': 'Kiến trúc',
      'nav.faq': 'Hỏi đáp',
      'strip.stage': 'Top Stage + Strip',
      'strip.tor': 'Tor & Shields',
      'strip.presets': '6 kiểu chia màn',
      'strip.ai': 'Ngữ cảnh Omni AI',
      'strip.gap': 'GAP v2.2.0',
      'strip.metal': '120Hz Metal',
      'strip.mobile': 'iOS & Android',
      'strip.spot': 'Bọc dữ liệu web',
      'strip.grid': 'Lưới không trần',
      'strip.e2ee': 'Đồng bộ E2EE',
      'status.active': 'HOẠT ĐỘNG',
      'status.verified': 'ĐÃ XÁC MINH',
      'status.local': 'CỤC BỘ',
      'status.isolated': 'CÁCH LY',
      'board.r0.name': 'Lưới chia không gian',
      'board.r0.f1': '6 mẫu bố cục',
      'board.r0.f3': 'Không giới hạn',
      'board.r0.detail': 'Chọn cột, hàng, lưới tự động, master stack, tâm điểm hoặc top stage kèm dải dưới. Các ô giữ nguyên trạng thái khi đổi bố cục.',
      'board.r1.name': 'Rust Omni Shields',
      'board.r1.detail': 'Bộ lọc adblock-rust chạy thẳng trong network stack. Luật ẩn phần tử AdGuard đồng bộ trên cửa sổ thường, Private và Tor.',
      'board.r2.detail': 'Socket Unix nội bộ mở API có kiểu cho agent bên ngoài. Ảnh chụp trả về ArtifactRef (BLAKE3 + TTL) thay vì nhúng base64.',
      'board.r3.name': 'Đồng bộ E2EE Cloud',
      'board.r3.detail': 'Spaces, favorites, tab ghim, luật AdGuard và vault đồng bộ qua GitHub repo private. Node và Rust khớp HMAC byte-for-byte.',
      'board.r4.name': 'iOS & Android Native',
      'board.r4.detail': 'Thanh địa chỉ dưới cùng thao tác 1 tay, vuốt đổi tab, Reader Mode và đốt Private trên cả iOS WKWebView và Android WebView. Cùng dùng omni_mobile_core cho E2EE, AdGuard và LAN PQC.',
      'board.r5.detail': 'Nội dung trang web luôn bọc thẻ untrusted trong Rust trước khi gửi model. Chọn Desktop PQC, Ollama LAN hoặc khoá HTTPS BYOK.',
      'board.r6.name': 'Chế độ Private & Tor',
      'board.r6.detail': 'Bản Desktop chạy Tor Expert Bundle cách ly, fail-closed. Bản di động Private dùng kho dữ liệu tạm xoá sạch khi Burn.',
      'board.r7.name': 'Bộ điều tiết RAM',
      'board.r7.detail': 'Tab ở không gian nền chuyển dần sang ngủ nhẹ 1Hz và nén snapshot. Theo dõi bộ nhớ kernel giữ máy cấu hình thấp mượt mà.',
      'feat.heading': 'Thiết kế cho tập trung',
      'feat.preset.stage': 'Top Stage',
      'feat.preset.cols': 'Cột',
      'feat.preset.master': 'Master + Stack',
      'feat.preset.grid': 'Auto 2×2',
      'feat.split.title': 'Chia màn tương tác',
      'feat.split.desc': 'Bấm chọn bố cục để sắp xếp lại các khung xem ngay.',
      'feat.shields.on': 'BẬT',
      'feat.shields.off': 'TẮT',
      'feat.shields.title': 'Luật AdGuard',
      'feat.shields.desc': 'Biên dịch WKContentRuleList và bộ lọc JNI native.',
      'feat.keys.title': 'Thanh lệnh nhanh',
      'feat.keys.desc': 'Mở URL, đổi space hoặc chuyển sang trình duyệt mặc định.',
      'feat.gap.desc': 'A2A lite + ảnh ArtifactRef mã hoá BLAKE3.',
      'feat.kdf.desc': 'Mảnh AES-256-GCM zero-knowledge trong repo riêng.',
      'feat.burn.ready': '3 tab RAM đang mở',
      'feat.burn.wiped': 'Đã đốt sạch · 0 tab RAM',
      'feat.burn.btn': 'Đốt Private',
      'feat.burn.restore': 'Mở lại demo',
      'feat.burn.title': 'Xoá nhanh 1 chạm',
      'feat.burn.desc': 'Huỷ cookie tạm, cache và toàn bộ tab Private.',
      'arch.heading': 'Từ máy tính tới điện thoại',
      'arch.s1': 'Một, khởi động vỏ native và trang đầu cục bộ.',
      'arch.s2': 'Hai, chặn tracker trực tiếp trong Rust Shields.',
      'arch.s3': 'Ba, gộp mảnh mã hoá theo quy tắc LWW.',
      'arch.s4': 'Bốn, ghép iOS hoặc Android qua QR LAN hậu lượng tử.',
      'arch.caption': 'Hình 1. Lõi Rust dùng chung nối macOS, Linux, Windows với iOS và Android qua IPC nội bộ, mảnh Git mã hoá và ghép nối PQC.',
      'stack.heading': 'Nền tảng đã kiểm chứng',
      'faq.heading': 'Câu hỏi thường gặp',
      'faq.q1': 'Vì sao macOS hiện cảnh báo Gatekeeper lần đầu mở?',
      'faq.a1': 'Bản DMG v1.1.0 được ký ad-hoc chưa có chứng chỉ Apple Developer ID. Kéo app vào Applications rồi chạy <code>xattr -cr "/Applications/Omni Browser.app"</code> một lần.',
      'faq.q2': 'Làm sao cài Omni Browser lên iPhone hoặc Android?',
      'faq.a2': 'Trên iPhone: sideload file IPA <code>arm64</code> chưa ký qua AltStore/SideStore, hoặc giải nén XCFramework vào Xcode. Trên Android 8.0+: cài <code>OmniBrowserMobile-v1.1.0-android.apk</code> kèm sẵn thư viện Rust JNI (arm64-v8a, armeabi-v7a, x86_64).',
      'faq.q3': 'Đồng bộ E2EE có lộ dữ liệu lên GitHub không?',
      'faq.a3': 'Không. Khoá sinh cục bộ bằng Scrypt (<code>N=65536</code>) và HKDF-SHA256. Mỗi shard mã hoá AES-256-GCM trước khi gửi và chỉ chấp nhận repo private.',
      'faq.q4': 'AI trên di động kết nối máy Mac / NixOS thế nào?',
      'faq.a4': 'Quét mã QR GAP v2.2.0 từ Desktop để tạo liên kết tin cậy lai ML-DSA-65 + Ed25519. Hoặc chuyển thẳng sang Ollama LAN và khoá HTTPS BYOK trong Cài đặt.',
      'faq.q5': 'Làm sao cài trên Linux, NixOS hoặc Windows?',
      'faq.a5': 'Trên Debian/Ubuntu cài file <code>.deb</code>, hoặc chạy bản di động <code>.AppImage</code> / <code>.tar.gz</code>. Trên NixOS chạy <code>nix run github:vnknowledge2014/omni-browser</code>. Trên Windows dùng bộ cài NSIS <code>-setup.exe</code> hoặc giải nén bản <code>.zip</code>.',
      'faq.q6': 'Nút Burn Private làm gì?',
      'faq.a6': 'Đóng tức thì mọi tab Private và xoá sạch kho dữ liệu tạm không lưu đĩa. Bộ lọc AdGuard vẫn hoạt động trong chế độ Private và Tor.',
      'faq.q7': 'Omni Browser dùng giấy phép nào?',
      'faq.a7': 'Mã nguồn mở theo Apache License 2.0. Xem toàn bộ mã nguồn, lõi Rust, app SwiftUI, Compose và CI workflows trên GitHub.',
      'dl.heading': 'Cài Omni Browser',
      'dl.sub': 'Tải gói đã xác minh trực tiếp từ GitHub Releases và đối chiếu mã SHA-256.',
      'dl.btn.macos': 'Tải DMG',
      'dl.btn.deb': 'Tải .deb',
      'dl.btn.appimage': 'Tải AppImage',
      'dl.btn.tar': '.tar.gz',
      'dl.copy.nix': 'Sao chép lệnh Nix',
      'dl.btn.winsetup': 'Tải bộ cài .exe',
      'dl.btn.winzip': 'Bản di động .zip',
      'dl.win.note': 'Bộ cài NSIS theo người dùng không cần quyền Admin và có trình gỡ cài đặt. Bản zip giải nén chạy ngay.',
      'dl.btn.xcfwk': 'Tải XCFramework',
      'dl.btn.ipa': 'Tải IPA chưa ký',
      'dl.btn.apk': 'Tải Android APK',
      'dl.apk.note': 'APK đa kiến trúc cho Android 8.0+ (API 26) kèm sẵn thư viện Rust JNI (arm64-v8a, armeabi-v7a, x86_64).',
      'dl.btn.notes': 'Ghi chú bản phát hành',
      'dl.btn.sha': 'Tải checksums',
      'dl.copy': 'Sao chép lệnh sửa',
      'dl.copy.unzip': 'Sao chép lệnh giải nén',
      'dl.copy.verify': 'Sao chép lệnh kiểm tra',
      'dl.ipa.note': 'Cài file IPA arm64 chưa ký bằng AltStore, SideStore, Sideloadly hoặc TrollStore.',
      'ft.releases': 'Bản phát hành',
      'ft.desktop': 'Máy tính',
      'ft.mobile': 'Di động',
      'ft.docs': 'Giao thức & Tài liệu',
      'ft.license': 'Apache License 2.0 · GitHub Pages $0/tháng',
      'ft.copy': '© 2026 The Omni Browser Authors.',
      'ft.top': 'Lên đầu trang',
    },
  };

  const enSnapshot = {};
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    enSnapshot[el.dataset.i18n] = el.innerHTML;
  });

  const langBtn = document.getElementById('lang-toggle');
  let activeLang = localStorage.getItem('omni-lang') || 'en';
  if (activeLang !== 'en' && activeLang !== 'vi') activeLang = 'en';

  function applyLang(lang) {
    activeLang = lang;
    document.documentElement.lang = lang;
    localStorage.setItem('omni-lang', lang);
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.dataset.i18n;
      if (lang === 'vi' && I18N.vi[key]) {
        el.innerHTML = I18N.vi[key];
      } else if (enSnapshot[key] !== undefined) {
        el.innerHTML = enSnapshot[key];
      }
    });
    if (langBtn) {
      langBtn.textContent = lang === 'en' ? 'VI' : 'EN';
      langBtn.setAttribute('aria-label', lang === 'en' ? 'VI: Switch to Vietnamese' : 'EN: Chuyển sang tiếng Anh');
    }
    announce(lang === 'vi' ? 'Đã chuyển sang tiếng Việt.' : 'Switched to English.');
  }

  if (activeLang === 'vi') applyLang('vi');
  if (langBtn) {
    langBtn.addEventListener('click', () => {
      applyLang(activeLang === 'en' ? 'vi' : 'en');
    });
  }

  // Departure board expandable rows
  const boardRows = Array.from(document.querySelectorAll('.board-row'));
  boardRows.forEach((row) => {
    row.addEventListener('click', () => {
      const isCurrentlyOpen = row.classList.contains('is-open');
      boardRows.forEach((r) => {
        r.classList.remove('is-open');
        r.setAttribute('aria-expanded', 'false');
      });
      if (!isCurrentlyOpen) {
        row.classList.add('is-open');
        row.setAttribute('aria-expanded', 'true');
        const name = row.querySelector('.board-name')?.textContent || '';
        announce(`Expanded ${name}`);
      }
    });
  });

  // Live Interactive Split Grid tile
  const splitPreview = document.getElementById('split-preview');
  const presetButtons = Array.from(document.querySelectorAll('.preset-btn'));
  presetButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const layout = btn.dataset.layout;
      if (!splitPreview || !layout) return;
      splitPreview.className = `split-preview ${layout}`;
      presetButtons.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      announce(`Split layout switched to ${btn.textContent}`);
    });
  });

  // Macro Shields toggle
  const shieldsToggle = document.getElementById('shields-toggle');
  const shieldsCount = document.getElementById('shields-count');
  if (shieldsToggle && shieldsCount) {
    shieldsToggle.addEventListener('click', () => {
      const next = shieldsToggle.getAttribute('aria-pressed') !== 'true';
      shieldsToggle.setAttribute('aria-pressed', String(next));
      shieldsToggle.textContent = next
        ? (activeLang === 'vi' ? 'BẬT' : 'ON')
        : (activeLang === 'vi' ? 'TẮT' : 'OFF');
      shieldsCount.textContent = next ? '48+' : '0';
      announce(next ? 'AdGuard rules active: 48 plus.' : 'AdGuard rules paused.');
    });
  }

  // Macro Burn Private demo
  const burnBtn = document.getElementById('burn-btn');
  const burnState = document.getElementById('burn-state');
  let burned = false;
  if (burnBtn && burnState) {
    burnBtn.addEventListener('click', () => {
      burned = !burned;
      if (burned) {
        burnState.textContent = activeLang === 'vi' ? 'Đã đốt sạch · 0 tab RAM' : 'Purged · 0 RAM tabs';
        burnBtn.textContent = activeLang === 'vi' ? 'Mở lại demo' : 'Restore demo';
        announce('Private session purged.');
      } else {
        burnState.textContent = activeLang === 'vi' ? '3 tab RAM đang mở' : '3 RAM tabs active';
        burnBtn.textContent = activeLang === 'vi' ? 'Đốt Private' : 'Burn Private';
        announce('Demo private tabs restored.');
      }
    });
  }

  // Accessible Download Tabs (focusgroup + beforematch + keyboard + scrollIntoView)
  const tabs = Array.from(document.querySelectorAll('.dl-tab'));
  const panels = Array.from(document.querySelectorAll('.dl-panels [role="tabpanel"]'));

  function selectTab(targetTab, focusTab = false) {
    tabs.forEach((t) => {
      const selected = t === targetTab;
      t.setAttribute('aria-selected', String(selected));
      t.toggleAttribute('focusgroupstart', selected);
      if (selected) {
        if (focusTab) t.focus();
        try {
          t.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
        } catch (_err) {
          t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      }
    });
    const targetPanelId = targetTab.dataset.panel;
    panels.forEach((p) => {
      const active = p.id === targetPanelId;
      if (active) {
        p.removeAttribute('hidden');
        p.setAttribute('tabindex', '0');
      } else {
        p.hidden = 'until-found';
        p.removeAttribute('tabindex');
      }
    });
  }

  tabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        selectTab(tabs[(idx + 1) % tabs.length], true);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        selectTab(tabs[(idx - 1 + tabs.length) % tabs.length], true);
      } else if (e.key === 'Home') {
        e.preventDefault();
        selectTab(tabs[0], true);
      } else if (e.key === 'End') {
        e.preventDefault();
        selectTab(tabs[tabs.length - 1], true);
      }
    });
  });

  panels.forEach((panel) => {
    panel.addEventListener('beforematch', () => {
      const matchingTab = tabs.find((t) => t.dataset.panel === panel.id);
      if (matchingTab) selectTab(matchingTab);
    });
  });

  // Fallback scroll edge indicators when scroll-driven animations are unsupported
  const tablist = document.querySelector('.dl-tablist');
  if (tablist && typeof CSS !== 'undefined' && !CSS.supports('animation-timeline', 'scroll()') && 'IntersectionObserver' in window) {
    const first = tablist.firstElementChild;
    const last = tablist.lastElementChild;
    if (first && last) {
      const edgeIo = new IntersectionObserver((entries) => {
        for (const { target, intersectionRatio } of entries) {
          tablist.classList.toggle(target === first ? 'more-start' : 'more-end', intersectionRatio < 1);
        }
      }, { root: tablist, threshold: 1, rootMargin: '1px' });
      edgeIo.observe(first);
      edgeIo.observe(last);
    }
  }

  // Copy command buttons
  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const text = btn.dataset.copy || '';
      const original = btn.textContent;
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = activeLang === 'vi' ? 'Đã chép' : 'Copied';
        announce(`Copied command: ${text}`);
      } catch (_err) {
        btn.textContent = activeLang === 'vi' ? 'Không thể chép' : 'Select & copy';
      }
      setTimeout(() => {
        btn.textContent = original;
      }, 1800);
    });
  });

  // Reveal animations with safe fallback so content never stays hidden
  const revealEls = Array.from(document.querySelectorAll('[data-reveal]'));
  if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.05, rootMargin: '40px 0px' });

    revealEls.forEach((el, idx) => {
      const rect = el.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.98) {
        el.classList.add('is-visible');
      } else {
        el.style.transitionDelay = `${(idx % 4) * 55}ms`;
        io.observe(el);
      }
    });

    setTimeout(() => {
      revealEls.forEach((el) => el.classList.add('is-visible'));
    }, 2400);
  } else {
    revealEls.forEach((el) => el.classList.add('is-visible'));
  }

  // Hydrate latest release from GitHub Releases API (silent fallback to baked manifest/HTML)
  function fmtSize(bytes) {
    if (!bytes || !Number.isFinite(bytes)) return '';
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
    return `${Math.round(bytes)} B`;
  }

  function applyAsset(re, assets, linkId, nameId, sizeId) {
    const asset = assets.find((a) => re.test(a.name || ''));
    if (!asset) return null;
    const linkEl = linkId ? document.getElementById(linkId) : null;
    if (linkEl && (asset.browser_download_url || asset.url)) linkEl.href = asset.browser_download_url || asset.url;
    const nameEl = nameId ? document.getElementById(nameId) : null;
    if (nameEl) nameEl.textContent = asset.name;
    const sizeEl = sizeId ? document.getElementById(sizeId) : null;
    if (sizeEl && (asset.sizeLabel || asset.size)) sizeEl.textContent = asset.sizeLabel || fmtSize(asset.size);
    return asset;
  }

  function applyReleaseData(tag, htmlUrl, assets) {
    if (!tag) return;
    const verEl = document.getElementById('release-version');
    if (verEl) verEl.textContent = tag;
    const relPage = document.getElementById('link-release-page');
    if (relPage && htmlUrl) relPage.href = htmlUrl;

    applyAsset(/\.dmg$/i, assets, 'link-macos', 'meta-macos-name', 'meta-macos-size');

    const deb = applyAsset(/\.deb$/i, assets, 'link-linux-deb', 'meta-linux-name', 'meta-linux-size');
    applyAsset(/\.AppImage$/i, assets, 'link-linux-appimage', null, null);
    applyAsset(/linux.*\.tar\.gz$/i, assets, 'link-linux-tar', null, null);
    if (deb) {
      const sz = deb.sizeLabel || fmtSize(deb.size);
      const linuxSize = document.getElementById('meta-linux-size');
      if (linuxSize && sz) linuxSize.textContent = `${sz} (.deb)`;
    }

    applyAsset(/win.*setup\.exe$/i, assets, 'link-win-setup', 'meta-win-name', 'meta-win-size');
    applyAsset(/win.*portable\.zip$/i, assets, 'link-win-zip', null, null);

    const fw = applyAsset(/xcframework\.zip$/i, assets, 'link-xcfwk', null, null);
    if (fw) {
      const cmd = `unzip ${fw.name} -d mobile/ios/Frameworks/`;
      const codeEl = document.getElementById('code-xcfwk');
      if (codeEl) codeEl.textContent = cmd;
      const copyEl = document.getElementById('copy-xcfwk');
      if (copyEl) copyEl.dataset.copy = cmd;
    }

    applyAsset(/\.ipa$/i, assets, 'link-ipa', 'meta-ipa-name', 'meta-ipa-size');
    applyAsset(/\.apk$/i, assets, 'link-apk', 'meta-apk-name', 'meta-apk-size');
    applyAsset(/SHA256SUMS\.txt$/i, assets, 'link-sha', null, 'meta-sha-size');
  }

  fetch('./release-manifest.json')
    .then((r) => (r.ok ? r.json() : null))
    .then((m) => {
      if (m && Array.isArray(m.assets)) applyReleaseData(m.tag, m.url, m.assets);
    })
    .catch(() => {});

  fetch('https://api.github.com/repos/vnknowledge2014/omni-browser/releases/latest', {
    headers: { Accept: 'application/vnd.github+json' },
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((rel) => {
      if (rel && rel.tag_name && Array.isArray(rel.assets)) {
        applyReleaseData(rel.tag_name, rel.html_url, rel.assets);
      }
    })
    .catch(() => {});
})();
