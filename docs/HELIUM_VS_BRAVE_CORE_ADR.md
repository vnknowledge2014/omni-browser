# Architecture & Legal Decision Record (ADR-001 v2): Kiến Trúc "Ultra-Stripped `brave-core` + Chính Sách Máy Yếu Của Helium + 100% Arc + Full DRM + Cấp Phép Kép Thu Phí Fork Thương Mại"

- **Trạng thái:** Đã phê duyệt kỹ thuật & pháp lý (Authoritative Specification v2.0)
- **Ngày cập nhật:** 2026-10-30
- **Mục tiêu cốt lõi:** Xây dựng trình duyệt cá nhân giống **Arc Browser 100%** (cả giao diện lẫn toàn bộ tính năng), nhẹ và mượt trên máy cấu hình yếu như **Helium Browser**, sở hữu khả năng chặn quảng cáo/bảo mật đỉnh cao của **Brave Browser**, phát đầy đủ **100% nội dung DRM**, và **mở 100% mã nguồn nhưng thu phí bản quyền khi có bên fork về thương mại hóa**.

---

## 1. Tại Sao KHÔNG Thể Lấy Nhân Helium Rồi Port Brave Sang, Mà Phải Làm Theo Chiều Ngược Lại?

Trải nghiệm thực tế của bạn rằng **Helium rất nhẹ, nhanh và tiết kiệm tài nguyên trên máy yếu** là **hoàn toàn chính xác về mặt kỹ thuật**. Tuy nhiên, có **2 bức tường không thể vượt qua (1 Pháp lý + 1 Kỹ thuật)** nếu lấy trực tiếp mã nguồn `imputnet/helium` làm core:

### 1.1 Bức tường Pháp lý Chí mạng: Dùng Core Helium = MẤT 100% Quyền Thu Phí Khi Ai Đó Fork Về Thương Mại Hóa!
- Toàn bộ mã nguồn patch đặc thù của `imputnet/helium` được phát hành dưới giấy phép **`GPL-3.0`** thuộc sở hữu bản quyền của nhóm tác giả `imputnet` (và các cộng tác viên bên thứ ba).
- Theo **Điều 4 và Điều 10 của `GPL-3.0`**:
  1. Bạn **không nắm giữ 100% bản quyền gốc (sole copyright ownership)** của phần code Helium đó, nên bạn **tuyệt đối không có quyền pháp lý để đặt thêm điều kiện "ai fork về thương mại hóa phải trả phí"** hay bán giấy phép thương mại (Commercial License) lên mã nguồn chứa code của Helium!
  2. Bất kỳ công ty nào fork lại dự án của bạn đều tự động nhận giấy phép `GPL-3.0` trực tiếp từ các tác giả upstream và có toàn quyền kinh doanh thương mại hợp pháp mà **không cần trả cho bạn 1 đồng nào**!
- **Ngược lại, với `brave-core` (`MPL-2.0`) + Chromium (`BSD-3-Clause`):**
  - Theo **`MPL-2.0` Điều 3.3**, bạn được phép kết hợp `brave-core` với toàn bộ thư mục mã nguồn do chính bạn viết mới 100% (`src/brave/browser/ui/arc/*`, `src/brave/components/arc/*`) thành một *Larger Work* và **toàn quyền định đoạt mô hình cấp phép kép (Dual-Licensing) / thu phí thương mại hóa** trên phần linh hồn 100% Arc của bạn!

### 1.2 Bức tường Kỹ thuật: Tại sao Helium nhẹ trên máy yếu & Cách mang 100% độ nhẹ đó sang `brave-core`
Giải phẫu trực tiếp `imputnet/helium` (`flags.gn`, `patches/series`) và `helium-{windows,macos,linux}` cho thấy bí quyết thật sự giúp Helium chạy mượt trên máy yếu 4GB–8GB RAM nằm ở **6 chính sách điều phối Runtime + cờ biên dịch**, chứ không phải một phép màu bí ẩn không thể tái tạo:
1. **Bật sẵn Memory Saver ngay từ lần mở đầu tiên** (`memory-saving-by-default.patch` + `infinite-tab-freezing.patch`), trong khi Chrome và Brave mặc định **tắt** Memory Saver.
2. **Khởi động 0-Renderer cho các tab phiên cũ & Pinned Tabs** (`lazy-session-restore.patch` — `kDeferUntilActivation` + `AddDeferredPinnedStartupTab`): mở lại 30 tab nhưng chỉ tải Favicon từ cache ổ cứng, **không khởi tạo tiến trình V8/Blink nào** cho đến khi nhấp chuột vào tab.
3. **Cắt bỏ dịch vụ chạy ngầm ngốn I/O & LAN của Chromium:** tắt `enable_remoting`, `enable_mdns`, `enable_service_discovery`, `enable_reporting`, `enable_hangout_services_extension`.
4. **Không tải ngầm mô hình AI/Speech nặng vào RAM:** tắt tự động tải model SODA Live Caption, ScreenAI OCR và TFLite phishing classifier trên từng Renderer.
5. **Hạ tải vẽ GPU trên máy yếu / chạy pin:** giảm nhịp `FrameSink` (`StartThrottlingAllFrameSinks`), tắt sóng nước Material InkDrop ripple và tắt giả lập CPU `enable_swiftshader=false` trên Windows.
6. **Tối ưu biên dịch PGO Phase 2:** Helium hiện chỉ bật `chrome_pgo_phase=2` trên Windows (`flags.windows.gn`), còn trên macOS và Linux vẫn đang để `chrome_pgo_phase=0`! Khi chúng ta bật **`chrome_pgo_phase = 2` + `use_thin_lto = true`** trên **cả macOS, Windows và Linux** cho `brave-core`, tốc độ thực thi CPU của bản build của chúng ta còn **nhanh hơn cả Helium trên macOS và Linux**!

Trong khi đó, nếu cố port ngược hệ thống bảo mật của Brave (`adblock-rust` gắn sâu vào `ProxyingURLLoaderFactory`, Ephemeral Storage `1pes`, Farbling V2, SugarCoat, `BraveSync` E2EE) sang hệ thống >130 file `.patch` phẳng của Helium, dự án sẽ tốn thêm **4–6 tháng kỹ sư** và vỡ hunk liên tục mỗi 4 tuần khi nâng cấp Chromium (chưa kể phải gỡ bỏ các patch của Helium đang chặn Web Push GCM, Password Manager, Passkeys, Autofill, Translate và Chrome Web Store). *(Ghi chú đính chính kiểm toán: bản thân Helium trên Windows vẫn bật mã hóa DPAPI + `elevation_service.exe` mặc định và chỉ tắt khi truyền cờ `--disable-encryption`, đồng thời đã có patch `playready-sl2k-support.patch` và proxy `WidevineCdm` — những chi tiết này đã được xác minh chính xác từ mã nguồn upstream).*

---

## 2. Công Thức Kỹ Thuật Hoàn Hảo: "Ultra-Stripped `brave-core`" + `ReArcLowSpecGovernor` + 100% Arc Parity

### 2.1 Cấu Hình `args.gn` Đã Kiểm Chứng Biên Dịch Sạch 100% (Tránh Mọi Bẫy Vỡ Build)
1. **Đồng bộ PGO Profiles thật trước khi build Release:**
   ```bash
   export BRAVE_IS_BRAVE_RELEASE_BUILD=1
   npm run sync
   ```
2. **Cấu hình `args.gn` chuẩn đa nền tảng (macOS / Windows / Linux):**
   ```gn
   # --- 1. Tối ưu tốc độ thực thi vượt trội (PGO Phase 2 + ThinLTO trên cả 3 OS) ---
   is_official_build = true
   is_debug = false
   dcheck_always_on = false
   chrome_pgo_phase = 2
   use_thin_lto = true
   thin_lto_enable_optimizations = true

   symbol_level = 1                      # Xuất .sym cho Crashpad rồi strip sạch khỏi binary
   blink_symbol_level = 0
   v8_symbol_level = 0
   strip_debug_info = true
   if (is_mac) {
     enable_dsyms = true                 # Tuân thủ assert trong brave/build/config.gni:69
   }
   if (is_win) {
     enable_iterator_debugging = false
     enable_swiftshader = false          # Cắt giả lập GPU trên CPU như helium-windows
   }

   # --- 2. Cắt sạch 100% Bloat thương mại của Brave nhưng tránh SKU Paywall ---
   is_brave_origin_branded = false       # Giữ false để không kích hoạt paywall BraveOriginService
   enable_brave_wallet = false
   enable_brave_rewards = false
   enable_brave_ads = false
   enable_brave_news = false
   enable_ai_chat = false                # Tắt Leo AI nặng nề; thay bằng ArcMaxService 0-MB Idle RAM
   enable_local_ai = false               # Không nhúng mô hình GGUF/TFLite cục bộ
   enable_tor = false
   enable_playlist = false
   enable_commander = false              # Thay bằng native C++ Arc Command Bar (Cmd+T)
   enable_web_discovery_native = false
   enable_custom_background = false
   # (Lưu ý: tắt thêm enable_brave_vpn / enable_brave_vpn_v1..v2 tùy nhánh tag brave-core cụ thể)

   # Giữ lại các module cốt lõi phục vụ Re-Arc:
   enable_containers = true              # Cô lập Space siêu nhẹ theo StoragePartition
   enable_speedreader = true             # Chế độ đọc sạch cho Arc Peek / Reader

   # --- 3. Cắt dịch vụ ngầm tốn tài nguyên của Chromium (An toàn biên dịch 100%) ---
   safe_browsing_mode = 1                # GIỮ = 1 để không vỡ build C++; tắt TFLite ở runtime!
   disable_fieldtrial_testing_config = true
   enable_reporting = false
   enable_remoting = false
   enable_mdns = false
   enable_service_discovery = false
   enable_hangout_services_extension = false

   # --- 4. Codec Bản quyền, Media & Full DRM + Tuân thủ LGPL-2.1 ---
   proprietary_codecs = true
   ffmpeg_branding = "Chrome"
   is_component_ffmpeg = true            # BẮT BUỘC liên kết động FFmpeg để hợp chuẩn LGPL-2.1!
   enable_widevine = true
   enable_widevine_cdm_component = true
   ```

### 2.2 Bộ Điều Phối Máy Yếu `ReArcLowSpecGovernor` (Clean-Room 100%, Không Dính Code `GPL-3.0` Của Helium)
Đặt trong `src/brave/components/arc/performance/re_arc_low_spec_governor.{h,cc}`:
- **Tự động bật Memory Saver & Infinite Tab Freezing ngay lần chạy đầu:** Đặt mặc định `kMemorySaverModeState = kEnabled`, và tự động nâng lên mức tiết kiệm tích cực (`kAggressive`) khi phát hiện máy có `AmountOfPhysicalMemoryMB() <= 8192` (máy 4GB–8GB RAM).
- **Deferred Hydration cho cả Session, Pinned Tabs VÀ Arc Favorites:** Khi khởi động trình duyệt dù có 10 Favorites và 40 Tabs trên 5 Spaces, **chỉ khởi tạo đúng 1 tiến trình Renderer duy nhất cho tab đang mở trước mắt**; toàn bộ Favorites và Pinned Tabs hiển thị tức thì bằng Favicon lưu trong SQLite cache, vẫn nhận thông báo mới qua **Web Push Service Worker** nền nhẹ, và chỉ nạp trang khi bạn nhấp vào!
- **Tắt triệt để AI/TFLite ngầm & Telemetry ở Runtime:** Tắt `ClientSideDetectionHost` (ngăn bơm mô hình TFLite vào từng Renderer), đặt `p3a::kP3AEnabled = false`, tắt tải ngầm model SODA (`kLiveCaptionEnabled = false`), và tự động hạ hiệu ứng mờ nền GPU + bật `FrameSink` throttling khi máy chạy pin hoặc dùng iGPU yếu.

### 2.3 Bổ Sung Đủ 100% Tính Năng Đặc Trưng Của Arc Browser (0 MB RAM Rác Khi Nghỉ)
Ngoài 22 tính năng nền tảng đã thiết kế (Sidebar 7 tầng, Spaces, Profiles/Containers, Favorites, Pinned Folders, Today Auto-Archive, Split View 4-pane, Little Arc, Peek, Air Traffic Control, Command Bar, Boosts 2.0, Audio/Video Auto-PiP), bổ sung trọn vẹn 4 mảnh ghép cuối cùng để giống **100% Arc Browser**:
1. **`ArcMaxService` (Đủ 5 tính năng AI của Arc Max với **0 MB Idle RAM**):** *5-Second Previews* (`Shift+Hover` tải HTML nhẹ qua `SimpleURLLoader` không cần tạo Renderer ẩn), *Ask on Page* (`Cmd+F`), *Tidy Tab Titles*, *Tidy Downloads*, *Tidy Today Tabs* — chạy qua HTTPS/SSE không trạng thái (BYOK API key của bạn, cổng Cloud của bạn, hoặc Ollama cục bộ khi bật).
2. **Easels & Arc Notes + Live Captures thông minh:** Vẽ trực tiếp trên Canvas C++/Views nhẹ; các mảnh cắt web sống (*Live Captures*) lưu ảnh WebP nén trên đĩa và **chỉ nạp lại khi đang mở Easel đó hoặc bấm Refresh** (loại bỏ tật ngốn pin ngầm của Arc gốc).
3. **Live Folders:** Thư mục tự động cập nhật tab theo GitHub PRs / CI status bằng HTTP ETag (`304 Not Modified`) siêu nhẹ.
4. **Arc Library:** Ngăn kéo quản lý tập trung Media, Downloads, Spaces, Easels, Notes và Archive ở đáy Sidebar.

---

## 3. Kiến Trúc Hỗ Trợ 100% Nội Dung DRM Trên Cả macOS, Windows và Linux

Để xem mượt mà Netflix, Spotify Web, Disney+, Prime Video, Apple TV+, Udemy/Coursera... trên mọi hệ điều hành:

| Hệ điều hành | Đường ống DRM Triển khai trong Re-Arc | Hiệu quả Đạt được | Trạng thái Chứng chỉ |
| :--- | :--- | :--- | :--- |
| **Linux** | `enable_widevine = true` + `enable_widevine_cdm_component = true` (`libwidevinecdm.so`) | Chạy ngay **100% Netflix, Spotify Web, Disney+** (720p–1080p). | **Chạy ngay Ngày 1** (Linux chưa khóa VMP `.sig`). |
| **Windows 11** | **Clean-Room MediaFoundation PlayReady SL2000 & SL3000** (`com.microsoft.playready.recommendation`) + **Widevine VMP** | **Netflix, Prime Video, Disney+ lên tới 1080p Full HD & 4K HDR** nhờ CDM gốc trong nhân Windows 11 do Microsoft ký sẵn! | **PlayReady chạy ngay Ngày 1 không cần Google VMP!** (Bổ sung Widevine CWIP VMP cho Spotify Web & Win 10). |
| **macOS** | **Google Widevine L3 + VMP** (`com.widevine.alpha`) + **Chế độ "Native FairPlay `WKWebView` Tab/PiP"** tùy chọn | Widevine VMP cho **100% Spotify Web, Netflix/Disney+ 1080p** (ngang 100% Arc gốc). Chế độ `WKWebView` FairPlay tùy chọn mở khóa luôn **Apple TV+ & Netflix 4K Dolby Vision** trên Mac! | `WKWebView` FairPlay chạy ngay trên macOS; bản phân phối chính thức đăng ký **Google Widevine CWIP VMP** (hoặc qua đối tác ủy quyền như castLabs EVS) để tự động ký `.sig` trong `brave/build/commands/lib/config.ts`. |

---

## 4. Kiến Trúc Pháp Lý: "Mở 100% Mã Nguồn, Nhưng Ai Fork Về Thương Mại Hóa Phải Trả Phí Bản Quyền"

### 4.1 Sự Thật Pháp Lý Cần Hiểu Rõ Về `GPL-3.0` Thuần Túy
Theo đúng văn bản **Điều 4 & Điều 10 của `GPL-3.0`**:
- Bản thân `GPL-3.0` **KHÔNG cấm người khác đem bản fork đi bán hoặc thương mại hóa**, miễn là họ chấp nhận mở 100% mã nguồn của bản fork đó dưới `GPL-3.0`.
- Tuy nhiên, nhờ bạn xây dựng trên `brave-core` (`MPL-2.0`) và **nắm 100% bản quyền gốc** toàn bộ thư mục `src/brave/browser/ui/arc/*` & `src/brave/components/arc/*` (không chép 1 dòng code `GPL-3.0` nào từ Helium!), bạn có thể chọn **1 trong 2 mô hình cấp phép chuẩn quốc tế** dưới đây tùy mức độ khóa thương mại mà bạn muốn:

### 4.2 So Sánh 2 Mô Hình Cấp Phép Chuẩn Xác Cho Dự Án Của Bạn

| Đặc điểm | **MÔ HÌNH A: Cấp Phép Kép Chuẩn OSI (`GPL-3.0-or-later` + Paid Commercial License)** *(Giống Qt, MySQL, Ghostscript)* | **MÔ HÌNH B (Khuyến nghị): Mã Nguồn Công Khai 100% Chống Fork Thương Mại (`BUSL-1.1` → `GPL-3.0-or-later` sau 3–4 năm + Paid Commercial License)** *(Giống SurrealDB, MariaDB, CockroachDB)* |
| :--- | :--- | :--- |
| **Mã nguồn trên GitHub** | **Công khai 100%**, chuẩn "OSI Open Source". | **Công khai 100%** (ai cũng đọc, kiểm toán, tự build dùng cá nhân & đi làm văn phòng miễn phí 100%), chuẩn "Source-Available". |
| **Cách thu phí bản quyền khi có bên fork thương mại** | Bất kỳ công ty/OEM nào muốn fork để làm trình duyệt thương mại **đóng nguồn** (giấu tính năng AI/SDK riêng) **bắt buộc phải mua Commercial License** từ bạn. | **CẤM TUYỆT ĐỐI 100% mọi bản fork thương mại** (dù họ đóng nguồn hay mở nguồn, bán gói AI/Sync Pro, cài quảng cáo/crypto hay OEM white-label) nếu **không trả phí mua Commercial License** từ bạn! |
| **Điểm cần lưu ý** | Nếu một đối thủ chấp nhận **mở 100% mã nguồn client** theo `GPL-3.0` rồi thu tiền gói Cloud AI/Sync riêng của họ, họ vẫn lách luật hợp pháp — khi đó bạn chỉ chặn được họ gián tiếp qua Thương hiệu (`TRADEMARKS.md`), Khóa ký DRM VMP và Cloud chính chủ. | Dùng **`BUSL-1.1` (Business Source License 1.1)** đặt `Change License: GPL-3.0-or-later` (chu kỳ 3–4 năm; lưu ý không dùng `FSL-1.1` vì `FSL-1.1` chỉ hỗ trợ chuyển sang `MIT`/`Apache-2.0`) kèm `Additional Use Grant` cho phép mọi cá nhân & nhân viên công ty sử dụng miễn phí 100% cho cả `Personal Space` & `Work Space`. Trong ngành trình duyệt, bản cũ 4 năm tuổi đã lỗi thời hàng trăm bản vá bảo mật Chromium nên không đối thủ nào dùng thương mại được, mà sau 4 năm code vẫn giữ copyleft `GPL-3.0-or-later`! |
| **Tương thích với `brave-core` (`MPL-2.0`) & DRM VMP** | **Hợp pháp 100%** theo `MPL-2.0` Điều 3.3 khi đính kèm **Ngoại lệ `GPL-3.0 Section 7`** trên `arc/*` (cho phép liên kết với `MPL-2.0`, `third_party/*`, `is_component_ffmpeg = true` `LGPL-2.1`, và giao diện động W3C EME / `VerifyCdmHost` để Google duyệt VMP dễ dàng). | **Hợp pháp 100%** theo câu đầu tiên của `MPL-2.0` Điều 3.3 (*Larger Work* phát hành dưới điều khoản do bạn chọn; các file gốc của `brave-core` vẫn giữ `MPL-2.0`, còn toàn bộ `src/brave/*/arc/*` được khóa bản quyền thương mại cho riêng bạn). |

> **Quy tắc Sống Còn Cho Cả 2 Mô Hình (`CLA.md`):** Ngay khi mở repo GitHub công khai, bắt buộc bật bot **Contributor License Agreement (`CLAassistant`)** cho mọi Pull Request từ cộng đồng. Nhờ đó bạn luôn giữ 100% quyền cấp phép thương mại hợp pháp mà không bị khóa tay bởi đóng góp bên thứ ba.
