// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_OMNI_SHELL_COMMON_OMNI_MEDIA_HARDWARE_TIER_H_
#define BRAVE_COMPONENTS_OMNI_SHELL_COMMON_OMNI_MEDIA_HARDWARE_TIER_H_

#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace omni_shell {

enum class OmniMediaHardwareTier {
  kTier1LegacyH264 = 1,
  kTier2MidGenVp9Hevc = 2,
  kTier3ModernAv1 = 3,
};

enum class OmniMediaCodecPolicy {
  kAuto = 0,
  kMaxResolution = 1,
  kBatteryMusicSaver = 2,
};

struct OmniMediaHardwareInput {
  OmniMediaHardwareInput();
  OmniMediaHardwareInput(const OmniMediaHardwareInput&);
  OmniMediaHardwareInput(OmniMediaHardwareInput&&) noexcept;
  OmniMediaHardwareInput& operator=(const OmniMediaHardwareInput&);
  OmniMediaHardwareInput& operator=(OmniMediaHardwareInput&&) noexcept;
  ~OmniMediaHardwareInput();

  uint32_t vendor_id = 0;
  uint32_t device_id = 0;
  std::string gpu_renderer;
  std::string gpu_driver;
  std::string cpu_brand;
  bool has_hw_av1 = false;
  bool has_hw_vp9 = false;
  bool has_hw_hevc = false;
  bool has_hw_h264 = false;
  bool is_linux = false;
  bool is_mac = false;
  bool is_win = false;
};

struct OmniResolvedMediaProfile {
  OmniResolvedMediaProfile();
  OmniResolvedMediaProfile(const OmniResolvedMediaProfile&);
  OmniResolvedMediaProfile(OmniResolvedMediaProfile&&) noexcept;
  OmniResolvedMediaProfile& operator=(const OmniResolvedMediaProfile&);
  OmniResolvedMediaProfile& operator=(OmniResolvedMediaProfile&&) noexcept;
  ~OmniResolvedMediaProfile();

  OmniMediaHardwareTier tier = OmniMediaHardwareTier::kTier1LegacyH264;
  std::string tier_id;
  std::string tier_label;
  std::string audio_simd;
  bool block_mse_av1 = false;
  bool block_mse_vp9 = false;
  bool disable_yt_ambient = false;
  std::vector<std::string> hw_video_codecs;
  std::vector<std::string> blocked_mse_video_codecs;
  std::vector<std::string> audio_codecs;
};

OmniMediaCodecPolicy ParseMediaCodecPolicy(std::string_view policy);
std::string MediaCodecPolicyToString(OmniMediaCodecPolicy policy);
std::string DetectCpuAudioSimd();

OmniMediaHardwareTier ClassifyMediaHardwareTier(
    const OmniMediaHardwareInput& input);

OmniResolvedMediaProfile ResolveMediaProfile(
    const OmniMediaHardwareInput& input,
    OmniMediaCodecPolicy policy);

// Builds an idempotent document-start JavaScript payload for YouTube surfaces
// that enforces adaptive MSE/MediaCapabilities codec routing, Ambient Mode
// guarding, and zero-reload YouTube Audio-Only Music Mode.
std::string BuildYouTubeMediaHardwareScript(int tier_int,
                                            std::string_view policy_str,
                                            bool youtube_audio_only);

}  // namespace omni_shell

#endif  // BRAVE_COMPONENTS_OMNI_SHELL_COMMON_OMNI_MEDIA_HARDWARE_TIER_H_
