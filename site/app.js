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
      'nav.demo': 'Demo',
      'nav.guide': 'Hướng dẫn cài',
      'nav.features': 'Tính năng',
      'nav.download': 'Tải về',
      'hero.kicker': 'v1.1.0 &middot; Apache 2.0 &middot; Chung lõi Rust &middot; Phim 35 giây',
      'hero.title': 'Trình duyệt cho chiều sâu.',
      'hero.statement': 'Không gian chia màn hình, Rust Shields, AI cục bộ và đồng bộ zero-knowledge trên macOS, Linux, Windows, iOS và Android.',
      'hero.cta': 'Tải v1.1.0',
      'hero.watch': 'Xem kèm âm thanh',
      'hero.guideCta': 'Hướng dẫn cài đặt',
      'film.label': 'Phim ra mắt &middot; 00:35',
      'ctrl.play': 'Phát',
      'ctrl.pause': 'Tạm dừng',
      'ctrl.mute': 'Tắt tiếng',
      'ctrl.unmute': 'Bật tiếng',
      'ctrl.fullscreen': 'Toàn màn hình',
      'm.os': 'Nền tảng native',
      'm.rust': 'Scriptlet Rust',
      'm.hz': 'Đồ hoạ Metal',
      'm.gap': 'GraphProtocol',
      'demo.heading': 'Xem từng tính năng hoạt động',
      'demo.sub': 'Chuyển nhanh tới Split Grid, Rust Shields, Omni AI, đồng bộ E2EE hoặc ghép nối đa thiết bị.',
      'demo.c1': 'Lưới chia không gian',
      'demo.c2': 'Rust Omni Shields',
      'demo.c3': 'Omni AI & GAP v2.2.0',
      'demo.c4': 'Đồng bộ E2EE & Burn',
      'demo.c5': '5 nền tảng & QR',
      'board.heading': 'Bảng thành phần',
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
      'board.r4.detail': 'Thanh địa chỉ dưới cùng thao tác 1 tay, vuốt đổi tab, Reader Mode và đốt Private trên cả iOS WKWebView và Android WebView.',
      'board.r5.detail': 'Nội dung trang web luôn bọc thẻ untrusted trong Rust trước khi gửi model. Chọn Desktop PQC, Ollama LAN hoặc khoá HTTPS BYOK.',
      'board.r6.name': 'Chế độ Private & Tor',
      'board.r6.detail': 'Bản Desktop chạy Tor Expert Bundle cách ly, fail-closed. Bản di động Private dùng kho dữ liệu tạm xoá sạch khi Burn.',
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
      'feat.burn.ready': '3 tab RAM đang mở',
      'feat.burn.btn': 'Đốt Private',
      'feat.burn.title': 'Xoá nhanh 1 chạm',
      'feat.burn.desc': 'Huỷ cookie tạm, cache và toàn bộ tab Private.',
      'guide.heading': 'Hướng dẫn cài đặt từng bước',
      'guide.sub': 'Chọn hệ điều hành để xem lệnh đã kiểm chứng từ NixOS Flake, Ubuntu APT đến Windows PowerShell.',
      'btn.copyCmd': 'Sao chép lệnh',
      'btn.copyModule': 'Sao chép module',
      'btn.copyHelium': 'Sao chép #omni-helium',
      'g.tag.quick': 'Chạy nhanh',
      'g.tag.profile': 'Profile cá nhân',
      'g.tag.module': 'Module NixOS',
      'g.tag.verify': 'Kiểm tra mã',
      'g.tag.apt': 'Gói APT',
      'g.tag.portable': 'Di động',
      'g.tag.ps': 'PowerShell',
      'g.tag.installer': 'Bộ cài đặt',
      'g.tag.apps': 'Applications',
      'g.tag.gatekeeper': 'Gatekeeper',
      'g.tag.apk': 'APK Android',
      'g.tag.adb': 'Cài qua ADB',
      'g.tag.sideload': 'Sideload',
      'g.tag.xcode': 'Build Xcode',
      'g.nix.t1': 'Chạy ngay bằng Nix Flakes',
      'g.nix.d1': 'Trải nghiệm Omni Browser trực tiếp mà không sửa cấu hình hệ thống.',
      'g.nix.t2': 'Cài vào profile người dùng',
      'g.nix.d2': 'Giữ sẵn gói sau khi khởi động lại. Muốn bản Helium dùng hậu tố #omni-helium.',
      'g.nix.t3': 'Module NixOS khai báo (kèm cầu nối Haswell VA-API)',
      'g.nix.d3': 'Thêm input flake, bật programs.omni-browser và rebuild hệ thống NixOS.',
      'g.ubu.t1': 'Tải về & kiểm tra SHA-256',
      'g.ubu.d1': 'Tải gói .deb và SHA256SUMS.txt từ bản Release v1.1.0.',
      'g.ubu.t2': 'Cài .deb bằng APT',
      'g.ubu.d2': 'Tự cài thư viện GTK3, NSS, GBM và bật launcher Wayland trên Ubuntu/Debian.',
      'g.ubu.t3': 'AppImage hoặc .tar.gz cho mọi distro Linux',
      'g.ubu.d3': 'Chạy trên Fedora, Arch hoặc Ubuntu không có FUSE2 bằng --appimage-extract-and-run.',
      'g.win.t1': 'Kiểm tra checksum trên PowerShell',
      'g.win.d1': 'So sánh mã SHA-256 in ra với file SHA256SUMS.txt trước khi chạy bộ cài.',
      'g.win.t2': 'Chạy bộ cài NSIS theo người dùng',
      'g.win.d2': 'Không cần quyền Admin. Nếu SmartScreen cảnh báo bản OSS chưa ký, bấm More info rồi Run anyway.',
      'g.win.t3': 'Hoặc giải nén bản Portable .zip',
      'g.win.d3': 'Giải nén ra bất kỳ thư mục hoặc USB nào và mở omni-browser.exe trực tiếp.',
      'g.mac.t1': 'Tải về & kéo vào Applications',
      'g.mac.d1': 'Mở file Omni-Browser-v1.1.0-macOS-x86_64.dmg rồi kéo Omni Browser.app vào /Applications.',
      'g.mac.t2': 'Gỡ cờ Gatekeeper ad-hoc một lần',
      'g.mac.d2': 'Do bản DMG mã nguồn mở chưa có chứng chỉ Apple Developer ID, chạy lệnh xattr một lần đầu.',
      'g.and.t1': 'Cài trên điện thoại (Android 8.0+)',
      'g.and.d1': 'Tải file APK đa kiến trúc (arm64-v8a, armeabi-v7a, x86_64), cấp quyền nguồn không rõ và cài đặt.',
      'g.and.t2': 'Hoặc cài nhanh qua ADB',
      'g.and.d2': 'Đẩy APK từ máy tính qua USB debugging.',
      'g.ios.t1': 'Sideload file IPA chưa ký',
      'g.ios.d1': 'Cài OmniBrowserMobile-v1.1.0-ios-unsigned.ipa bằng AltStore, SideStore, Sideloadly hoặc TrollStore.',
      'g.ios.t2': 'Build bằng Xcode với Apple ID miễn phí',
      'g.ios.d2': 'Giải nén XCFramework vào mobile/ios/Frameworks/ rồi bấm Run.',
      'stack.heading': 'Nền tảng đã kiểm chứng',
      'arch.heading': 'Từ máy tính tới điện thoại',
      'arch.s1': 'Một, khởi động vỏ native và trang đầu cục bộ.',
      'arch.s2': 'Hai, chặn tracker trực tiếp trong Rust Shields.',
      'arch.s3': 'Ba, gộp mảnh mã hoá theo quy tắc LWW.',
      'arch.s4': 'Bốn, ghép iOS hoặc Android qua QR LAN hậu lượng tử.',
      'arch.caption': 'Hình 1. Lõi Rust dùng chung nối macOS, Linux, Windows với iOS và Android qua IPC nội bộ, mảnh Git mã hoá và ghép nối PQC.',
      'faq.heading': 'Câu hỏi thường gặp',
      'faq.q1': 'Vì sao macOS hiện cảnh báo Gatekeeper lần đầu mở?',
      'faq.a1': 'Bản DMG v1.1.0 được ký ad-hoc chưa có chứng chỉ Apple Developer ID. Kéo app vào Applications rồi chạy <code>xattr -cr "/Applications/Omni Browser.app"</code> một lần.',
      'faq.q2': 'Làm sao cài trên NixOS, Ubuntu hoặc Windows?',
      'faq.a2': 'Xem mục <a href="#install-guide">Hướng dẫn cài đặt</a> ở trên để sao chép lệnh Nix Flake, Ubuntu APT <code>.deb</code>, <code>.AppImage</code> và PowerShell/NSIS cho Windows.',
      'faq.q3': 'Đồng bộ E2EE có lộ dữ liệu lên GitHub không?',
      'faq.a3': 'Không. Khoá sinh cục bộ bằng Scrypt (<code>N=65536</code>) và HKDF-SHA256. Mỗi shard mã hoá AES-256-GCM trước khi gửi và chỉ chấp nhận repo private.',
      'faq.q4': 'AI trên di động kết nối máy Mac / NixOS thế nào?',
      'faq.a4': 'Quét mã QR GAP v2.2.0 từ Desktop để tạo liên kết tin cậy lai ML-DSA-65 + Ed25519. Hoặc chuyển thẳng sang Ollama LAN và khoá HTTPS BYOK trong Cài đặt.',
      'faq.q5': 'Nút Burn Private làm gì?',
      'faq.a5': 'Đóng tức thì mọi tab Private và xoá sạch kho dữ liệu tạm không lưu đĩa. Bộ lọc AdGuard vẫn hoạt động trong chế độ Private và Tor.',
      'dl.heading': 'Cài Omni Browser',
      'dl.sub': 'Tải gói đã xác minh trực tiếp từ GitHub Releases và đối chiếu mã SHA-256.',
      'dl.btn.macos': 'Tải DMG',
      'dl.btn.deb': 'Tải .deb',
      'dl.btn.appimage': 'Tải AppImage',
      'dl.btn.tar': '.tar.gz',
      'dl.btn.winsetup': 'Tải bộ cài .exe',
      'dl.btn.winzip': 'Bản di động .zip',
      'dl.win.note': 'Bộ cài NSIS theo người dùng không cần quyền Admin và có trình gỡ cài đặt.',
      'dl.btn.xcfwk': 'Tải XCFramework',
      'dl.btn.ipa': 'Tải IPA chưa ký',
      'dl.btn.apk': 'Tải Android APK',
      'dl.apk.note': 'APK đa kiến trúc cho Android 8.0+ kèm sẵn thư viện Rust JNI (arm64-v8a, armeabi-v7a, x86_64).',
      'dl.btn.notes': 'Ghi chú bản phát hành',
      'dl.btn.sha': 'Tải checksums',
      'dl.copy': 'Sao chép lệnh sửa',
      'dl.copy.verify': 'Sao chép lệnh kiểm tra',
      'ft.films': 'Video',
      'ft.desktop': 'Máy tính',
      'ft.mobile': 'Di động',
      'ft.docs': 'Giao thức & Tài liệu',
      'ft.license': 'Apache License 2.0 &middot; GitHub Pages $0/tháng',
      'ft.copy': '&copy; 2026 The Omni Browser Authors.',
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

  const heroFilm = document.getElementById('hero-film');
  const heroPlayBtn = document.getElementById('hero-play-btn');
  const heroMuteBtn = document.getElementById('hero-mute-btn');
  const heroFsBtn = document.getElementById('hero-fs-btn');
  const heroSoundCta = document.getElementById('hero-sound-cta');

  function syncHeroControls() {
    if (!heroFilm) return;
    if (heroPlayBtn) {
      heroPlayBtn.textContent = heroFilm.paused
        ? (activeLang === 'vi' ? 'Phát' : 'Play')
        : (activeLang === 'vi' ? 'Tạm dừng' : 'Pause');
    }
    if (heroMuteBtn) {
      heroMuteBtn.textContent = heroFilm.muted
        ? (activeLang === 'vi' ? 'Bật tiếng' : 'Unmute')
        : (activeLang === 'vi' ? 'Tắt tiếng' : 'Mute');
    }
  }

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
    syncHeroControls();
    announce(lang === 'vi' ? 'Đã chuyển sang tiếng Việt.' : 'Switched to English.');
  }

  if (activeLang === 'vi') applyLang('vi');
  if (langBtn) {
    langBtn.addEventListener('click', () => applyLang(activeLang === 'en' ? 'vi' : 'en'));
  }

  // Hero Cinema Controls + prefers-reduced-motion pause hook (Modern Web Guidance)
  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  function syncReducedMotion(prefersReduced) {
    if (!heroFilm) return;
    if (prefersReduced) {
      heroFilm.removeAttribute('autoplay');
      heroFilm.pause();
      syncHeroControls();
    }
  }
  syncReducedMotion(reducedMotionQuery.matches);
  reducedMotionQuery.addEventListener('change', (e) => syncReducedMotion(e.matches));

  if (heroFilm) {
    heroFilm.addEventListener('play', syncHeroControls);
    heroFilm.addEventListener('pause', syncHeroControls);
    heroFilm.addEventListener('volumechange', syncHeroControls);
  }
  if (heroPlayBtn && heroFilm) {
    heroPlayBtn.addEventListener('click', () => {
      if (heroFilm.paused) heroFilm.play().catch(() => {});
      else heroFilm.pause();
      syncHeroControls();
    });
  }
  if (heroMuteBtn && heroFilm) {
    heroMuteBtn.addEventListener('click', () => {
      heroFilm.muted = !heroFilm.muted;
      if (!heroFilm.muted && heroFilm.paused) heroFilm.play().catch(() => {});
      syncHeroControls();
    });
  }
  if (heroSoundCta && heroFilm) {
    heroSoundCta.addEventListener('click', () => {
      heroFilm.scrollIntoView({ behavior: 'smooth', block: 'center' });
      heroFilm.currentTime = 0;
      heroFilm.muted = false;
      heroFilm.play().catch(() => {});
      syncHeroControls();
    });
  }
  if (heroFsBtn && heroFilm) {
    heroFsBtn.addEventListener('click', () => {
      if (heroFilm.requestFullscreen) heroFilm.requestFullscreen().catch(() => {});
    });
  }

  // Feature Demo Video + Interactive Chapter Scrubber
  const demoFilm = document.getElementById('demo-film');
  const chapterBtns = Array.from(document.querySelectorAll('.chapter-btn'));
  if (demoFilm && chapterBtns.length) {
    const chapterStarts = chapterBtns.map((b) => Number(b.dataset.seek || 0));
    function markChapter(activeBtn) {
      chapterBtns.forEach((b) => b.classList.toggle('is-active', b === activeBtn));
    }
    chapterBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const sec = Number(btn.dataset.seek || 0);
        demoFilm.currentTime = sec;
        demoFilm.play().catch(() => {});
        markChapter(btn);
        announce(`Playing chapter: ${btn.querySelector('.ch-name')?.textContent || ''}`);
      });
    });
    demoFilm.addEventListener('timeupdate', () => {
      const t = demoFilm.currentTime;
      let idx = 0;
      for (let i = 0; i < chapterStarts.length; i++) {
        if (t >= chapterStarts[i] - 0.15) idx = i;
      }
      markChapter(chapterBtns[idx]);
    });
  }

  // IntersectionObserver fallback for loading="lazy" media (Modern Web Guidance)
  if (typeof HTMLMediaElement !== 'undefined' && !Object.hasOwn(HTMLMediaElement.prototype, 'loading') && 'IntersectionObserver' in window) {
    const lazyMedia = document.querySelectorAll('video[loading="lazy"], audio[loading="lazy"][controls]');
    const mediaObs = new IntersectionObserver((entries, obs) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const m = entry.target;
        if (m.dataset.poster) {
          m.poster = m.dataset.poster;
          delete m.dataset.poster;
        }
        if (m.dataset.preload) {
          m.preload = m.dataset.preload;
          delete m.dataset.preload;
        }
        m.load();
        obs.unobserve(m);
      }
    }, { rootMargin: '200px 0px' });

    lazyMedia.forEach((m) => {
      if (m.hasAttribute('poster')) {
        m.dataset.poster = m.getAttribute('poster');
        m.removeAttribute('poster');
      }
      if (m.hasAttribute('preload') && m.getAttribute('preload') !== 'none') {
        m.dataset.preload = m.getAttribute('preload');
      }
      m.preload = 'none';
      mediaObs.observe(m);
    });
  }

  // Departure board expandable rows
  const boardRows = Array.from(document.querySelectorAll('.board-row'));
  boardRows.forEach((row) => {
    row.addEventListener('click', () => {
      const isOpen = row.classList.contains('is-open');
      boardRows.forEach((r) => {
        r.classList.remove('is-open');
        r.setAttribute('aria-expanded', 'false');
      });
      if (!isOpen) {
        row.classList.add('is-open');
        row.setAttribute('aria-expanded', 'true');
        announce(`Expanded ${row.querySelector('.board-name')?.textContent || ''}`);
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
      shieldsToggle.textContent = next ? (activeLang === 'vi' ? 'BẬT' : 'ON') : (activeLang === 'vi' ? 'TẮT' : 'OFF');
      shieldsCount.textContent = next ? '48+' : '0';
      announce(next ? 'AdGuard rules active.' : 'AdGuard rules paused.');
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
      } else {
        burnState.textContent = activeLang === 'vi' ? '3 tab RAM đang mở' : '3 RAM tabs active';
        burnBtn.textContent = activeLang === 'vi' ? 'Đốt Private' : 'Burn Private';
      }
    });
  }

  // Reusable Accessible Tab Groups (Install Guide + Download Tile)
  document.querySelectorAll('[data-tabs-group]').forEach((group) => {
    const tablist = group.querySelector('.tablist-scroll');
    const tabs = Array.from(group.querySelectorAll('[role="tab"]'));
    const panels = Array.from(group.querySelectorAll('[role="tabpanel"]'));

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
      const panelId = targetTab.dataset.panel;
      panels.forEach((p) => {
        if (p.id === panelId) {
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
        const match = tabs.find((t) => t.dataset.panel === panel.id);
        if (match) selectTab(match);
      });
    });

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
  });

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
      setTimeout(() => { btn.textContent = original; }, 1800);
    });
  });

  // Reveal animations with safe fallback
  const revealEls = Array.from(document.querySelectorAll('[data-reveal]'));
  if ('IntersectionObserver' in window && !reducedMotionQuery.matches) {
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
    setTimeout(() => revealEls.forEach((el) => el.classList.add('is-visible')), 2400);
  } else {
    revealEls.forEach((el) => el.classList.add('is-visible'));
  }

  // Hydrate latest release from GitHub Releases API (silent fallback)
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
      const codeEl = document.getElementById('code-xcfwk');
      if (codeEl) codeEl.textContent = `unzip ${fw.name} -d mobile/ios/Frameworks/`;
    }
    applyAsset(/\.ipa$/i, assets, 'link-ipa', 'meta-ipa-name', 'meta-ipa-size');
    applyAsset(/\.apk$/i, assets, 'link-apk', 'meta-apk-name', 'meta-apk-size');
    applyAsset(/SHA256SUMS\.txt$/i, assets, 'link-sha', null, 'meta-sha-size');
  }

  fetch('./release-manifest.json')
    .then((r) => (r.ok ? r.json() : null))
    .then((m) => { if (m && Array.isArray(m.assets)) applyReleaseData(m.tag, m.url, m.assets); })
    .catch(() => {});

  fetch('https://api.github.com/repos/vnknowledge2014/omni-browser/releases/latest', {
    headers: { Accept: 'application/vnd.github+json' },
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((rel) => { if (rel && rel.tag_name && Array.isArray(rel.assets)) applyReleaseData(rel.tag_name, rel.html_url, rel.assets); })
    .catch(() => {});
})();
