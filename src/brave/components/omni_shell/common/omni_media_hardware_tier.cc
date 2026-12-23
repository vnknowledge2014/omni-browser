// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/omni_shell/common/omni_media_hardware_tier.h"

#include <algorithm>

#include "base/cpu.h"
#include "base/strings/strcat.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "build/build_config.h"

namespace omni_shell {

namespace {

bool ContainsAny(std::string_view haystack,
                 std::initializer_list<std::string_view> needles) {
  for (std::string_view needle : needles) {
    if (!needle.empty() && haystack.find(needle) != std::string_view::npos) {
      return true;
    }
  }
  return false;
}

bool IsIntelLegacyGen6To8DeviceId(uint32_t device_id) {
  if (device_id == 0) {
    return false;
  }
  const uint32_t prefix = device_id & 0xff00u;
  return prefix == 0x0100u || prefix == 0x0400u || prefix == 0x0a00u ||
         prefix == 0x0c00u || prefix == 0x0d00u || prefix == 0x1600u;
}

bool IsIntelGen9To11DeviceId(uint32_t device_id) {
  if (device_id == 0) {
    return false;
  }
  const uint32_t prefix = device_id & 0xff00u;
  return prefix == 0x1900u || prefix == 0x5900u || prefix == 0x3e00u ||
         prefix == 0x9b00u || prefix == 0x8a00u || prefix == 0x3100u ||
         prefix == 0x5a00u || prefix == 0x4e00u || prefix == 0x4500u;
}

bool IsIntelGen12PlusDeviceId(uint32_t device_id) {
  if (device_id == 0) {
    return false;
  }
  const uint32_t prefix = device_id & 0xff00u;
  return prefix == 0x9a00u || prefix == 0x4600u || prefix == 0xa700u ||
         prefix == 0x5600u || prefix == 0x7d00u || prefix == 0x6400u ||
         prefix == 0xe200u || prefix == 0x4900u || prefix == 0x4c00u;
}

bool IsNvidiaKeplerDeviceId(uint32_t device_id) {
  return device_id >= 0x0f00u && device_id <= 0x11ffu;
}

bool MatchesNvidia470Driver(const OmniMediaHardwareInput& input,
                            std::string_view renderer_lower,
                            std::string_view driver_lower) {
  const bool is_nvidia =
      input.vendor_id == 0x10deu ||
      ContainsAny(renderer_lower, {"nvidia", "geforce", "quadro", "gt 750m",
                                   "gt 650m", "kepler"}) ||
      ContainsAny(driver_lower, {"nvidia"});
  if (!is_nvidia) {
    return false;
  }
  return base::StartsWith(driver_lower, "470.") ||
         driver_lower.find(" 470.") != std::string_view::npos ||
         driver_lower.find("-470.") != std::string_view::npos ||
         driver_lower.find("nvidia 470") != std::string_view::npos ||
         driver_lower.find("nvidia-470") != std::string_view::npos ||
         renderer_lower.find(" 470.") != std::string_view::npos ||
         renderer_lower.find("nvidia 470") != std::string_view::npos;
}

bool IsLinuxLegacyOverride(const OmniMediaHardwareInput& input,
                           std::string_view renderer_lower,
                           std::string_view driver_lower,
                           std::string_view gpu_combined) {
  if (!input.is_linux) {
    return false;
  }

  if (ContainsAny(gpu_combined,
                  {"i965", "crocus", "haswell", "ivybridge", "ivy bridge",
                   "sandybridge", "sandy bridge", "broadwell", "llvmpipe",
                   "softpipe", "nouveau", "kepler", "iris pro 5200",
                   "iris pro p5200", "gt 750m", "gt 650m"})) {
    return true;
  }

  if (MatchesNvidia470Driver(input, renderer_lower, driver_lower)) {
    return true;
  }

  if (input.vendor_id == 0x10deu && IsNvidiaKeplerDeviceId(input.device_id)) {
    return true;
  }

  if (input.vendor_id == 0x8086u &&
      IsIntelLegacyGen6To8DeviceId(input.device_id)) {
    return true;
  }

  return false;
}

const char* TierIdForTier(OmniMediaHardwareTier tier) {
  switch (tier) {
    case OmniMediaHardwareTier::kTier1LegacyH264:
      return "tier1_legacy_h264";
    case OmniMediaHardwareTier::kTier2MidGenVp9Hevc:
      return "tier2_midgen_vp9_hevc";
    case OmniMediaHardwareTier::kTier3ModernAv1:
      return "tier3_modern_av1";
  }
  return "tier1_legacy_h264";
}

const char* TierLabelForTier(OmniMediaHardwareTier tier) {
  switch (tier) {
    case OmniMediaHardwareTier::kTier1LegacyH264:
      return "Tier 1 — Legacy Hardware (H.264 + Opus)";
    case OmniMediaHardwareTier::kTier2MidGenVp9Hevc:
      return "Tier 2 — Mid-Gen Hardware (VP9/H.264 + Opus)";
    case OmniMediaHardwareTier::kTier3ModernAv1:
      return "Tier 3 — Modern Silicon (AV1/VP9/H.264 + Opus)";
  }
  return "Tier 1 — Legacy Hardware (H.264 + Opus)";
}

}  // namespace

OmniMediaHardwareInput::OmniMediaHardwareInput() = default;
OmniMediaHardwareInput::OmniMediaHardwareInput(const OmniMediaHardwareInput&) =
    default;
OmniMediaHardwareInput::OmniMediaHardwareInput(
    OmniMediaHardwareInput&&) noexcept = default;
OmniMediaHardwareInput& OmniMediaHardwareInput::operator=(
    const OmniMediaHardwareInput&) = default;
OmniMediaHardwareInput& OmniMediaHardwareInput::operator=(
    OmniMediaHardwareInput&&) noexcept = default;
OmniMediaHardwareInput::~OmniMediaHardwareInput() = default;

OmniResolvedMediaProfile::OmniResolvedMediaProfile() = default;
OmniResolvedMediaProfile::OmniResolvedMediaProfile(
    const OmniResolvedMediaProfile&) = default;
OmniResolvedMediaProfile::OmniResolvedMediaProfile(
    OmniResolvedMediaProfile&&) noexcept = default;
OmniResolvedMediaProfile& OmniResolvedMediaProfile::operator=(
    const OmniResolvedMediaProfile&) = default;
OmniResolvedMediaProfile& OmniResolvedMediaProfile::operator=(
    OmniResolvedMediaProfile&&) noexcept = default;
OmniResolvedMediaProfile::~OmniResolvedMediaProfile() = default;

OmniMediaCodecPolicy ParseMediaCodecPolicy(std::string_view policy) {
  const std::string normalized = base::ToLowerASCII(
      std::string(base::TrimWhitespaceASCII(policy, base::TRIM_ALL)));
  if (normalized == "max_resolution" || normalized == "max-resolution") {
    return OmniMediaCodecPolicy::kMaxResolution;
  }
  if (normalized == "battery_music_saver" ||
      normalized == "battery-music-saver" ||
      normalized == "battery_saver") {
    return OmniMediaCodecPolicy::kBatteryMusicSaver;
  }
  return OmniMediaCodecPolicy::kAuto;
}

std::string MediaCodecPolicyToString(OmniMediaCodecPolicy policy) {
  switch (policy) {
    case OmniMediaCodecPolicy::kAuto:
      return "auto";
    case OmniMediaCodecPolicy::kMaxResolution:
      return "max_resolution";
    case OmniMediaCodecPolicy::kBatteryMusicSaver:
      return "battery_music_saver";
  }
  return "auto";
}

std::string DetectCpuAudioSimd() {
#if defined(ARCH_CPU_ARM64)
  return "neon";
#elif defined(ARCH_CPU_X86_FAMILY)
  const base::CPU cpu;
  if (cpu.has_avx2()) {
    return "avx2";
  }
  if (cpu.has_sse42()) {
    return "sse4.2";
  }
  return "baseline";
#else
  return "baseline";
#endif
}

OmniMediaHardwareTier ClassifyMediaHardwareTier(
    const OmniMediaHardwareInput& input) {
  const std::string renderer_lower = base::ToLowerASCII(input.gpu_renderer);
  const std::string driver_lower = base::ToLowerASCII(input.gpu_driver);
  const std::string cpu_lower = base::ToLowerASCII(input.cpu_brand);
  const std::string gpu_combined =
      base::StrCat({renderer_lower, " ", driver_lower});

  // 1. Legacy Override First: protects Haswell/Broadwell/Ivy/Sandy, Intel i965/
  // crocus, NVIDIA Kepler / 470.x, nouveau, and llvmpipe on Linux even if a
  // hybrid or misreported profile table claims otherwise.
  if (IsLinuxLegacyOverride(input, renderer_lower, driver_lower,
                            gpu_combined)) {
    return OmniMediaHardwareTier::kTier1LegacyH264;
  }

  // 2. Live GPU VideoDecodeAccelerator profile classification when populated.
  const bool has_vda_profiles = input.has_hw_av1 || input.has_hw_vp9 ||
                                input.has_hw_hevc || input.has_hw_h264;
  if (has_vda_profiles) {
    if (input.has_hw_av1) {
      return OmniMediaHardwareTier::kTier3ModernAv1;
    }
    if (input.has_hw_vp9) {
      return OmniMediaHardwareTier::kTier2MidGenVp9Hevc;
    }
    return OmniMediaHardwareTier::kTier1LegacyH264;
  }

  // 3. Cold-boot silicon heuristics before VDA profiles have been populated.
  const std::string hw_all = base::StrCat({gpu_combined, " ", cpu_lower});

  // Software renderers always fall back to Tier 1.
  if (ContainsAny(gpu_combined, {"llvmpipe", "softpipe", "swiftshader"})) {
    return OmniMediaHardwareTier::kTier1LegacyH264;
  }

  // Apple Silicon: M3/M4/M5 (AV1 hardware decode) vs M1/M2 (VP9/HEVC/H.264).
  if (ContainsAny(hw_all, {"apple m3", "apple m4", "apple m5"})) {
    return OmniMediaHardwareTier::kTier3ModernAv1;
  }
  if (ContainsAny(hw_all, {"apple m1", "apple m2"})) {
    return OmniMediaHardwareTier::kTier2MidGenVp9Hevc;
  }

  // Intel Mac heuristics (older Haswell/Broadwell/Ivy -> Tier 1; Skylake+ -> Tier 2).
  if (input.is_mac &&
      (input.vendor_id == 0x8086u || input.vendor_id == 0x10deu ||
       ContainsAny(hw_all, {"intel", "iris", "hd graphics", "uhd graphics",
                            "gt 750m", "gt 650m", "radeon pro"}))) {
    if ((input.vendor_id == 0x8086u &&
         IsIntelLegacyGen6To8DeviceId(input.device_id)) ||
        (input.vendor_id == 0x10deu &&
         IsNvidiaKeplerDeviceId(input.device_id)) ||
        ContainsAny(hw_all, {"haswell", "broadwell", "ivybridge", "ivy bridge",
                             "sandybridge", "sandy bridge", "iris pro 5200",
                             "iris pro p5200", "iris 5100", "iris 6100",
                             "hd graphics 4000", "hd graphics 4600",
                             "hd graphics 5000", "hd graphics 5300",
                             "hd graphics 6000", "gt 750m", "gt 650m",
                             "i7-4", "i5-4", "i7-3", "i5-3", "i7-5", "i5-5"})) {
      return OmniMediaHardwareTier::kTier1LegacyH264;
    }
    if ((input.vendor_id == 0x8086u &&
         IsIntelGen9To11DeviceId(input.device_id)) ||
        ContainsAny(hw_all, {"skylake", "kaby", "coffee", "comet", "ice lake",
                             "icelake", "iris plus", "uhd graphics 6",
                             "hd graphics 530", "hd graphics 630", "radeon pro",
                             "i5-6", "i7-6", "i5-7", "i7-7", "i5-8", "i7-8",
                             "i9-8", "i5-9", "i7-9", "i9-9", "i5-10", "i7-10",
                             "i9-10"})) {
      return OmniMediaHardwareTier::kTier2MidGenVp9Hevc;
    }
  }

  // Intel (Linux / Windows / generic): Gen12+ Xe/Arc -> Tier 3; Gen9-11 -> Tier 2; Gen6-8 -> Tier 1.
  if (input.vendor_id == 0x8086u ||
      ContainsAny(gpu_combined,
                  {"intel", "iris", "uhd graphics", "hd graphics", "arc(",
                   "arc ", "xe graphics", "ihd", "i965", "crocus"})) {
    if (IsIntelGen12PlusDeviceId(input.device_id) ||
        ContainsAny(gpu_combined,
                    {"arc ", "arc(tm)", "iris xe", "xe graphics", "alchemist",
                     "battlemage", "tiger lake", "tigerlake", "alder lake",
                     "alderlake", "raptor lake", "raptorlake", "meteor lake",
                     "meteorlake", "lunar lake", "lunarlake", "arrow lake",
                     "arrowlake", "uhd graphics 730", "uhd graphics 750",
                     "uhd graphics 770", "dg1", "dg2"})) {
      return OmniMediaHardwareTier::kTier3ModernAv1;
    }
    if (IsIntelLegacyGen6To8DeviceId(input.device_id) ||
        ContainsAny(gpu_combined,
                    {"i965", "crocus", "haswell", "broadwell", "ivybridge",
                     "ivy bridge", "sandybridge", "sandy bridge",
                     "iris pro 5200", "iris pro p5200", "hd graphics 4",
                     "hd graphics 5000", "hd graphics 5100", "hd graphics 5200",
                     "hd graphics 5300", "hd graphics 5500", "hd graphics 5600",
                     "hd graphics 6000", "iris 6100"})) {
      return OmniMediaHardwareTier::kTier1LegacyH264;
    }
    if (IsIntelGen9To11DeviceId(input.device_id) ||
        ContainsAny(gpu_combined,
                    {"skylake", "kaby", "coffee", "whiskey", "comet", "gemini",
                     "apollo", "jasper", "elkhart", "ice lake", "icelake",
                     "iris plus", "iris graphics 540", "iris graphics 550",
                     "iris pro graphics 580", "uhd graphics 6", "hd graphics 5",
                     "hd graphics 6", "ihd"})) {
      return OmniMediaHardwareTier::kTier2MidGenVp9Hevc;
    }
  }

  // AMD: RDNA2+ -> Tier 3; Polaris / Vega / RDNA1 -> Tier 2.
  if (input.vendor_id == 0x1002u ||
      ContainsAny(gpu_combined,
                  {"amd", "radeon", "rdna", "navi", "polaris", "vega"})) {
    if (ContainsAny(gpu_combined,
                    {"rdna 2", "rdna2", "rdna 3", "rdna3", "rdna 4", "rdna4",
                     "rx 6", "rx 7", "rx 8", "rx 9", "navi 2", "navi2",
                     "navi 3", "navi3", "navi 4", "680m", "660m", "780m",
                     "760m", "740m", "890m", "880m", "rembrandt", "phoenix",
                     "strix", "vangogh", "sienna_cichlid", "navy_flounder",
                     "dimgrey_cavefish", "beige_goby"})) {
      return OmniMediaHardwareTier::kTier3ModernAv1;
    }
    if (ContainsAny(gpu_combined,
                    {"polaris", "vega", "rdna 1", "rdna1", "rx 4", "rx 5",
                     "navi 1", "navi1", "radeon pro", "renoir", "cezanne",
                     "barcelo", "picasso", "raven", "radeon graphics"})) {
      return OmniMediaHardwareTier::kTier2MidGenVp9Hevc;
    }
  }

  // NVIDIA: RTX 30/40/50 -> Tier 3; GTX 950/960/10xx/16xx/RTX 20xx -> Tier 2; older/Kepler -> Tier 1.
  if (input.vendor_id == 0x10deu ||
      ContainsAny(gpu_combined,
                  {"nvidia", "geforce", "rtx ", "gtx ", "quadro", "titan"})) {
    if (IsNvidiaKeplerDeviceId(input.device_id) ||
        MatchesNvidia470Driver(input, renderer_lower, driver_lower) ||
        ContainsAny(gpu_combined, {"kepler", "gt 750m", "gt 650m", "nouveau"})) {
      return OmniMediaHardwareTier::kTier1LegacyH264;
    }
    if (ContainsAny(gpu_combined,
                    {"rtx 30", "rtx 40", "rtx 50", "rtx a2000", "rtx a4000",
                     "rtx a5000", "rtx a6000", "ampere", "ada", "blackwell"})) {
      return OmniMediaHardwareTier::kTier3ModernAv1;
    }
    if (ContainsAny(gpu_combined,
                    {"rtx 20", "gtx 16", "gtx 10", "gtx 950", "gtx 960",
                     "titan x", "titan v", "quadro p", "quadro rtx", "pascal",
                     "turing"})) {
      return OmniMediaHardwareTier::kTier2MidGenVp9Hevc;
    }
  }

  // Qualcomm Adreno / Windows ARM64 Snapdragon X Elite / X Plus -> Tier 3; older Adreno -> Tier 2.
  if (ContainsAny(gpu_combined, {"adreno", "qualcomm", "snapdragon"})) {
    if (ContainsAny(hw_all, {"x elite", "x plus", "adreno x1", "8cx gen 3"})) {
      return OmniMediaHardwareTier::kTier3ModernAv1;
    }
    return OmniMediaHardwareTier::kTier2MidGenVp9Hevc;
  }

  // Default conservative fallback protects legacy hardware from SW VP9/AV1 spikes.
  return OmniMediaHardwareTier::kTier1LegacyH264;
}

OmniResolvedMediaProfile ResolveMediaProfile(
    const OmniMediaHardwareInput& input,
    OmniMediaCodecPolicy policy) {
  OmniResolvedMediaProfile profile;
  profile.tier = ClassifyMediaHardwareTier(input);
  profile.tier_id = TierIdForTier(profile.tier);
  profile.tier_label = TierLabelForTier(profile.tier);
  profile.audio_simd = DetectCpuAudioSimd();
  profile.audio_codecs = {"opus", "aac", "flac"};

  switch (policy) {
    case OmniMediaCodecPolicy::kAuto:
      switch (profile.tier) {
        case OmniMediaHardwareTier::kTier1LegacyH264:
          profile.block_mse_av1 = true;
          profile.block_mse_vp9 = true;
          profile.disable_yt_ambient = true;
          break;
        case OmniMediaHardwareTier::kTier2MidGenVp9Hevc:
          profile.block_mse_av1 = true;
          profile.block_mse_vp9 = false;
          profile.disable_yt_ambient = false;
          break;
        case OmniMediaHardwareTier::kTier3ModernAv1:
          profile.block_mse_av1 = false;
          profile.block_mse_vp9 = false;
          profile.disable_yt_ambient = false;
          break;
      }
      break;
    case OmniMediaCodecPolicy::kMaxResolution:
      profile.block_mse_av1 = false;
      profile.block_mse_vp9 = false;
      profile.disable_yt_ambient = false;
      break;
    case OmniMediaCodecPolicy::kBatteryMusicSaver:
      profile.block_mse_av1 = true;
      profile.block_mse_vp9 = true;
      profile.disable_yt_ambient = true;
      break;
  }

  if (profile.block_mse_av1) {
    profile.blocked_mse_video_codecs.push_back("av1");
  }
  if (profile.block_mse_vp9) {
    profile.blocked_mse_video_codecs.push_back("vp9");
  }

  const bool has_vda = input.has_hw_av1 || input.has_hw_vp9 ||
                       input.has_hw_hevc || input.has_hw_h264;
  if (!profile.block_mse_av1 &&
      (profile.tier == OmniMediaHardwareTier::kTier3ModernAv1 ||
       policy == OmniMediaCodecPolicy::kMaxResolution)) {
    profile.hw_video_codecs.push_back("av1");
  }
  if (!profile.block_mse_vp9 &&
      (profile.tier != OmniMediaHardwareTier::kTier1LegacyH264 ||
       policy == OmniMediaCodecPolicy::kMaxResolution)) {
    profile.hw_video_codecs.push_back("vp9");
  }
  if ((has_vda && input.has_hw_hevc &&
       profile.tier != OmniMediaHardwareTier::kTier1LegacyH264) ||
      (!has_vda && profile.tier != OmniMediaHardwareTier::kTier1LegacyH264)) {
    if (policy != OmniMediaCodecPolicy::kBatteryMusicSaver) {
      profile.hw_video_codecs.push_back("hevc");
    }
  }
  profile.hw_video_codecs.push_back("h264");

  return profile;
}

std::string BuildYouTubeMediaHardwareScript(int tier_int,
                                            std::string_view policy_str,
                                            bool youtube_audio_only) {
  const int safe_tier = std::clamp(tier_int <= 0 ? 1 : tier_int, 1, 3);
  const std::string safe_policy =
      MediaCodecPolicyToString(ParseMediaCodecPolicy(policy_str));
  const std::string audio_only_lit = youtube_audio_only ? "true" : "false";

  return base::StrCat({
      R"JS((() => {
  'use strict';
  const kSym = Symbol.for('__omni_yt_hw_media_v1');
  if (window[kSym]) return;
  try {
    Object.defineProperty(window, kSym, {
      value: true,
      configurable: false,
      enumerable: false,
      writable: false,
    });
  } catch (_) {}

  const host = String(location.hostname || '').toLowerCase();
  if (host === 'accounts.google.com' ||
      host.endsWith('.accounts.google.com') ||
      host === 'accounts.youtube.com') {
    return;
  }

  const isYouTubeSurface =
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtube-nocookie.com' ||
    host.endsWith('.youtube-nocookie.com') ||
    host === 'youtu.be' ||
    host === 'yt.rearc-test.local' ||
    host === 'embed.rearc-test.local';
  if (!isYouTubeSurface) return;

  const ALLOWED_AUDIO_CODECS = ['opus', 'mp4a', 'flac'];

  function normalizeTier(t) {
    const n = Number(t);
    if (!Number.isFinite(n) || n <= 1) return 1;
    if (n >= 3) return 3;
    return 2;
  }

  function tierIdFor(t) {
    if (t >= 3) return 'tier3_modern_av1';
    if (t === 2) return 'tier2_midgen_vp9_hevc';
    return 'tier1_legacy_h264';
  }

  function normalizePolicy(p) {
    const s = String(p || 'auto').trim().toLowerCase();
    if (s === 'max_resolution' || s === 'max-resolution') return 'max_resolution';
    if (s === 'battery_music_saver' || s === 'battery-music-saver' || s === 'battery_saver') {
      return 'battery_music_saver';
    }
    return 'auto';
  }

  function computeRules(tier, policy) {
    if (policy === 'max_resolution') {
      return {
        blockAv1: false,
        blockVp9: false,
        ambientDisabled: false,
        preferMax30Fps: false,
      };
    }
    if (policy === 'battery_music_saver') {
      return {
        blockAv1: true,
        blockVp9: true,
        ambientDisabled: true,
        preferMax30Fps: true,
      };
    }
    if (tier <= 1) {
      return {
        blockAv1: true,
        blockVp9: true,
        ambientDisabled: true,
        preferMax30Fps: false,
      };
    }
    if (tier === 2) {
      return {
        blockAv1: true,
        blockVp9: false,
        ambientDisabled: false,
        preferMax30Fps: false,
      };
    }
    return {
      blockAv1: false,
      blockVp9: false,
      ambientDisabled: false,
      preferMax30Fps: false,
    };
  }

  const state = {
    tier: normalizeTier()JS",
      base::NumberToString(safe_tier),
      R"JS(),
    tierId: '',
    policy: normalizePolicy(')JS",
      safe_policy,
      R"JS('),
    audioOnly: )JS",
      audio_only_lit,
      R"JS(,
    blockedMseVideoCodecs: [],
    allowedAudioCodecs: ALLOWED_AUDIO_CODECS.slice(),
    ambientDisabled: false,
    preferMax30Fps: false,
  };

  function refreshState() {
    state.tier = normalizeTier(state.tier);
    state.tierId = tierIdFor(state.tier);
    state.policy = normalizePolicy(state.policy);
    const rules = computeRules(state.tier, state.policy);
    const blocked = [];
    if (rules.blockAv1) blocked.push('av1');
    if (rules.blockVp9) blocked.push('vp9');
    state.blockedMseVideoCodecs = blocked;
    state.ambientDisabled = rules.ambientDisabled;
    state.preferMax30Fps = rules.preferMax30Fps;
    state.allowedAudioCodecs = ALLOWED_AUDIO_CODECS.slice();
    try {
      window.__omniMediaHardwareState = {
        tier: state.tier,
        tierId: state.tierId,
        policy: state.policy,
        audioOnly: state.audioOnly,
        blockedMseVideoCodecs: state.blockedMseVideoCodecs.slice(),
        allowedAudioCodecs: ALLOWED_AUDIO_CODECS.slice(),
        ambientDisabled: state.ambientDisabled,
        preferMax30Fps: state.preferMax30Fps,
      };
    } catch (_) {}
  }

  refreshState();

  function classifyVideoMime(mimeRaw) {
    const mime = String(mimeRaw || '').toLowerCase();
    const isAudio = /^\s*audio\//.test(mime);
    const isVideo = /^\s*video\//.test(mime);
    const hasAvc = /\b(?:avc[13]|h264)\b|avc[13]\./i.test(mime);
    const isHighFpsH264 =
      /avc[13]\.(?:6400|4d40|4200)(?:20|2a|32|33|34)/i.test(mime) ||
      /framerate\s*=\s*["']?(?:4[89]|5\d|6\d|90|120)\b/i.test(mime);
    const hasAv1 = /\bav01\b|av01\.|codecs\s*=\s*["']?[^"';]*\bav1\b/i.test(mime);
    const hasVp9OrVp8 = /\bvp0?[89]\b|vp0?[89]\./i.test(mime);
    return { isAudio, isVideo, hasAvc, isHighFpsH264, hasAv1, hasVp9OrVp8 };
  }

  function isBlockedMseVideoMime(mimeRaw) {
    const info = classifyVideoMime(mimeRaw);
    // NEVER block audio/* MIME types (Opus 251 / AAC / FLAC).
    if (info.isAudio) return false;
    // Tier 1 Auto unlocks 1080p30 & 1080p60 HW H.264 (avc1.64002a); only battery_music_saver caps >30fps.
    if (info.hasAvc) {
      return Boolean(state.preferMax30Fps && info.isHighFpsH264);
    }
    if (info.hasAv1 && state.blockedMseVideoCodecs.includes('av1')) {
      return true;
    }
    if (info.hasVp9OrVp8 &&
        (state.blockedMseVideoCodecs.includes('vp9') || state.audioOnly)) {
      return true;
    }
    return false;
  }

  function patchMediaSourceCtor(ctor) {
    if (!ctor || typeof ctor.isTypeSupported !== 'function') return;
    try {
      const orig = ctor.isTypeSupported;
      const proxied = new Proxy(orig, {
        apply(target, thisArg, args) {
          if (args && args.length > 0 && isBlockedMseVideoMime(args[0])) {
            return false;
          }
          return Reflect.apply(target, thisArg, args);
        },
      });
      Object.defineProperty(ctor, 'isTypeSupported', {
        value: proxied,
        configurable: true,
        writable: true,
      });
    } catch (_) {}
  }

  if (typeof window.MediaSource === 'function') {
    patchMediaSourceCtor(window.MediaSource);
  }
  if (typeof window.ManagedMediaSource === 'function') {
    patchMediaSourceCtor(window.ManagedMediaSource);
  }

  try {
    if (typeof HTMLMediaElement === 'function' &&
        HTMLMediaElement.prototype &&
        typeof HTMLMediaElement.prototype.canPlayType === 'function') {
      const origCanPlayType = HTMLMediaElement.prototype.canPlayType;
      const proxiedCanPlayType = new Proxy(origCanPlayType, {
        apply(target, thisArg, args) {
          if (args && args.length > 0 && isBlockedMseVideoMime(args[0])) {
            return '';
          }
          return Reflect.apply(target, thisArg, args);
        },
      });
      Object.defineProperty(HTMLMediaElement.prototype, 'canPlayType', {
        value: proxiedCanPlayType,
        configurable: true,
        writable: true,
      });
    }
  } catch (_) {}

  try {
    const mc = navigator && navigator.mediaCapabilities;
    if (mc && typeof mc.decodingInfo === 'function') {
      const origDecodingInfo = mc.decodingInfo;
      const proxiedDecodingInfo = new Proxy(origDecodingInfo, {
        apply(target, thisArg, args) {
          const cfg = args && args[0];
          if (cfg && (cfg.type === 'media-source' || cfg.type === 'file') && cfg.video &&
              typeof cfg.video.contentType === 'string') {
            const info = classifyVideoMime(cfg.video.contentType);
            const fps = Number(cfg.video.framerate || 0);
            const height = Number(cfg.video.height || 0);
            const maxCoolHeight = 1080;
            const maxAllowedFps = state.preferMax30Fps ? 30.5 : 60.5;
            const exceedsCoolBudget =
              Boolean(state.preferMax30Fps) &&
              ((Number.isFinite(fps) && fps > 30.5) ||
               (Number.isFinite(height) && height > maxCoolHeight));
            if (!info.isAudio &&
                (isBlockedMseVideoMime(cfg.video.contentType) || exceedsCoolBudget)) {
              return Promise.resolve({
                supported: false,
                smooth: false,
                powerEfficient: false,
                configuration: cfg,
              });
            }
            const resPromise = Reflect.apply(target, thisArg, args);
            if (resPromise && typeof resPromise.then === 'function') {
              return resPromise.then((res) => {
                if (!res || !res.supported) return res;
                if (state.tier <= 1 && !info.isAudio && (info.hasVp9OrVp8 || info.hasAv1)) {
                  return Object.assign({}, res, { smooth: false, powerEfficient: false });
                }
                const withinAvcHwBudget =
                  info.hasAvc &&
                  (!Number.isFinite(height) || height <= 0 || height <= maxCoolHeight) &&
                  (!Number.isFinite(fps) || fps <= 0 || fps <= maxAllowedFps);
                const boostHw =
                  (withinAvcHwBudget && state.tier >= 1) ||
                  (info.hasAvc && state.tier >= 2) ||
                  (info.hasVp9OrVp8 && state.tier >= 2 &&
                   !state.blockedMseVideoCodecs.includes('vp9') && !state.audioOnly) ||
                  (info.hasAv1 && state.tier >= 3 &&
                   !state.blockedMseVideoCodecs.includes('av1'));
                if (boostHw && (!res.powerEfficient || (withinAvcHwBudget && !res.smooth))) {
                  return Object.assign({}, res, {
                    smooth: withinAvcHwBudget ? true : res.smooth,
                    powerEfficient: true,
                  });
                }
                return res;
              });
            }
            return resPromise;
          }
          return Reflect.apply(target, thisArg, args);
        },
      });
      Object.defineProperty(mc, 'decodingInfo', {
        value: proxiedDecodingInfo,
        configurable: true,
        writable: true,
      });
    }
  } catch (_) {}

  const AMBIENT_STYLE_ID = 'omni-yt-ambient-guard';
  const AUDIO_ONLY_STYLE_ID = 'omni-yt-audio-only-style';
  const AUDIO_ONLY_BANNER_ID = 'omni-yt-audio-only-banner';

  function getStyleHost() {
    return document.head || document.documentElement;
  }

  function syncAmbientGuard() {
    const shouldDisable = Boolean(state.ambientDisabled || state.audioOnly);
    const existing = document.getElementById(AMBIENT_STYLE_ID);
    if (shouldDisable) {
      if (!existing) {
        const hostEl = getStyleHost();
        if (!hostEl) return;
        const style = document.createElement('style');
        style.id = AMBIENT_STYLE_ID;
        style.textContent =
          '#cinematics, #cinematics canvas, #cinematics-container, ' +
          'ytd-watch-flexy #cinematics, ytd-video-preview, #video-preview, ' +
          'ytd-moving-thumbnail-renderer { ' +
          'display: none !important; visibility: hidden !important; ' +
          'opacity: 0 !important; animation: none !important; ' +
          'pointer-events: none !important; } ' +
          'html[data-omni-yt-bg-hidden="1"] video.html5-main-video, ' +
          'html[data-omni-yt-bg-hidden="1"] .html5-video-container video { ' +
          'opacity: 0 !important; visibility: hidden !important; }';
        hostEl.appendChild(style);
      }
    } else if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
  }

  function findYouTubePlayer() {
    return (
      document.getElementById('movie_player') ||
      document.querySelector('.html5-video-player')
    );
  }

  function mountAudioOnlyBanner() {
    if (!state.audioOnly) return;
    const player = findYouTubePlayer();
    if (!player) return;
    let banner = document.getElementById(AUDIO_ONLY_BANNER_ID);
    if (!banner) {
      banner = document.createElement('div');
      banner.id = AUDIO_ONLY_BANNER_ID;
      banner.setAttribute('role', 'status');

      const badge = document.createElement('div');
      badge.className = 'omni-ao-badge';
      badge.textContent = 'Omni Audio-Only Music Mode \u2022 Opus 251';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'omni-ao-btn';
      btn.textContent = 'Resume Video';
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        window.__omniSetYouTubeAudioOnly(false);
      });

      banner.appendChild(badge);
      banner.appendChild(btn);
      player.appendChild(banner);
    }
  }

  function applyAudioOnlyDom(applyQualityRange) {
    const root = document.documentElement;
    const player = findYouTubePlayer();
    if (state.audioOnly) {
      if (root) {
        root.setAttribute('data-omni-yt-audio-only', '1');
      }
      if (!document.getElementById(AUDIO_ONLY_STYLE_ID)) {
        const hostEl = getStyleHost();
        if (hostEl) {
          const style = document.createElement('style');
          style.id = AUDIO_ONLY_STYLE_ID;
          style.textContent =
            'html[data-omni-yt-audio-only="1"] video.html5-main-video, ' +
            'html[data-omni-yt-audio-only="1"] .html5-video-container video { ' +
            'opacity: 0 !important; visibility: hidden !important; ' +
            'pointer-events: none !important; } ' +
            'html[data-omni-yt-audio-only="1"] .ytp-chrome-bottom, ' +
            'html[data-omni-yt-audio-only="1"] .ytp-chrome-controls { ' +
            'opacity: 1 !important; visibility: visible !important; ' +
            'pointer-events: auto !important; } ' +
            '#omni-yt-audio-only-banner { ' +
            'position: absolute; inset: 0 0 48px 0; z-index: 25; ' +
            'display: flex; flex-direction: column; align-items: center; ' +
            'justify-content: center; gap: 12px; padding: 20px; text-align: center; ' +
            'background: radial-gradient(circle at 50% 40%, rgba(28,32,46,0.94), rgba(11,13,19,0.98)); ' +
            'color: #f3f5fa; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; ' +
            'pointer-events: auto; } ' +
            '#omni-yt-audio-only-banner .omni-ao-badge { ' +
            'font-size: 13px; font-weight: 600; letter-spacing: 0.02em; ' +
            'padding: 6px 14px; border-radius: 999px; ' +
            'background: rgba(99,102,241,0.22); border: 1px solid rgba(129,140,248,0.45); ' +
            'color: #e0e7ff; } ' +
            '#omni-yt-audio-only-banner .omni-ao-btn { ' +
            'cursor: pointer; font-size: 13px; font-weight: 600; ' +
            'padding: 8px 16px; border-radius: 999px; ' +
            'border: 1px solid rgba(255,255,255,0.22); ' +
            'background: rgba(255,255,255,0.12); color: #ffffff; } ' +
            '#omni-yt-audio-only-banner .omni-ao-btn:hover { ' +
            'background: rgba(255,255,255,0.24); }';
          hostEl.appendChild(style);
        }
      }
      mountAudioOnlyBanner();
      if (applyQualityRange && player) {
        try {
          if (typeof player.setPlaybackQualityRange === 'function') {
            player.setPlaybackQualityRange('tiny', 'tiny');
          }
          if (typeof player.setPlaybackQuality === 'function') {
            player.setPlaybackQuality('tiny');
          }
        } catch (_) {}
      }
    } else {
      if (root) {
        root.removeAttribute('data-omni-yt-audio-only');
      }
      const style = document.getElementById(AUDIO_ONLY_STYLE_ID);
      if (style && style.parentNode) style.parentNode.removeChild(style);
      const banner = document.getElementById(AUDIO_ONLY_BANNER_ID);
      if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
      if (applyQualityRange && player) {
        try {
          if (typeof player.setPlaybackQualityRange === 'function') {
            player.setPlaybackQualityRange('default', 'highres');
          }
        } catch (_) {}
      }
    }
  }

  function syncAllDom(applyQualityRange) {
    syncAmbientGuard();
    applyAudioOnlyDom(applyQualityRange);
  }

  window.__omniSetYouTubeAudioOnly = function (enabled) {
    state.audioOnly = Boolean(enabled);
    refreshState();
    syncAllDom(true);
    return window.__omniMediaHardwareState;
  };

  window.__omniSetMediaCodecPolicy = function (policy, tier) {
    if (policy !== undefined && policy !== null) {
      state.policy = normalizePolicy(policy);
    }
    if (tier !== undefined && tier !== null) {
      state.tier = normalizeTier(tier);
    }
    refreshState();
    syncAllDom(false);
    return window.__omniMediaHardwareState;
  };

  document.addEventListener('__omni_yt_media_cmd', (event) => {
    try {
      const raw = event && event.detail;
      const cmd =
        typeof raw === 'string'
          ? JSON.parse(raw)
          : raw && typeof raw === 'object'
            ? raw
            : null;
      if (!cmd) return;
      if (cmd.policy !== undefined || cmd.tier !== undefined) {
        window.__omniSetMediaCodecPolicy(cmd.policy, cmd.tier);
      }
      if (cmd.audioOnly !== undefined) {
        window.__omniSetYouTubeAudioOnly(Boolean(cmd.audioOnly));
      }
    } catch (_) {}
  });

  let bgVideoPausedByVisibility = false;
  function syncBackgroundTabSaver() {
    const root = document.documentElement;
    const player = findYouTubePlayer();
    const shouldHideBg =
      Boolean(document.hidden) && !state.audioOnly &&
      Boolean(state.preferMax30Fps || state.ambientDisabled);
    if (shouldHideBg) {
      if (root) root.setAttribute('data-omni-yt-bg-hidden', '1');
      if (!bgVideoPausedByVisibility && player) {
        bgVideoPausedByVisibility = true;
        try {
          if (typeof player.setPlaybackQualityRange === 'function') {
            player.setPlaybackQualityRange('tiny', 'small');
          }
        } catch (_) {}
      }
    } else {
      if (root) root.removeAttribute('data-omni-yt-bg-hidden');
      if (bgVideoPausedByVisibility) {
        bgVideoPausedByVisibility = false;
        if (!state.audioOnly && player) {
          try {
            if (typeof player.setPlaybackQualityRange === 'function') {
              player.setPlaybackQualityRange('default', 'hd1080');
            }
          } catch (_) {}
        }
      }
    }
  }

  document.addEventListener('visibilitychange', syncBackgroundTabSaver, {
    passive: true,
  });

  syncAllDom(false);
  syncBackgroundTabSaver();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => syncAllDom(state.audioOnly), {
      once: true,
    });
  }
  window.addEventListener('yt-navigate-finish', () => {
    syncAllDom(state.audioOnly);
    syncBackgroundTabSaver();
  });

  try {
    let scheduled = false;
    const observer = new MutationObserver(() => {
      if (scheduled) return;
      if (!state.ambientDisabled && !state.audioOnly) return;
      if (state.audioOnly && !document.getElementById(AUDIO_ONLY_BANNER_ID) &&
          findYouTubePlayer()) {
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          syncAllDom(true);
        });
      } else if ((state.ambientDisabled || state.audioOnly) &&
                 !document.getElementById(AMBIENT_STYLE_ID) && getStyleHost()) {
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          syncAmbientGuard();
        });
      }
    });
    const observeTarget = document.documentElement || document;
    if (observeTarget) {
      observer.observe(observeTarget, { childList: true, subtree: true });
    }
  } catch (_) {}
})();
)JS",
  });
}

}  // namespace omni_shell
