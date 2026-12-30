# Omni Browser Android (Phase 2)

This directory is reserved for the native **Kotlin / Jetpack Compose + WebView (or GeckoView)** Android companion app sharing `../core` (`omni_mobile_core`).

## Planned Bridge
- Build `mobile/core` with `cargo-ndk`:
  ```bash
  export PATH="$HOME/.cargo/bin:$PATH"
  cargo ndk -t arm64-v8a -t x86_64 -o mobile/android/app/src/main/jniLibs build --release --lib
  ```
- Load `libomni_mobile_core.so` via JNA / JNI wrapping `mobile/core/include/omni_mobile_core.h`:
  - Zero-knowledge E2EE sync (`omni_mobile_e2ee_*`) — byte-compatible with Desktop & iOS
  - AdGuard rule parsing & tracking parameter stripping (`omni_mobile_strip_tracking`, `omni_mobile_cosmetic_css`)
  - GraphProtocol v2.2.0 `lan+pqc://` QR pairing & queries (`omni_mobile_gap_*`)
  - Omni AI `<gap:untrusted>` spotlighting (`omni_mobile_ai_build_prompt`)
