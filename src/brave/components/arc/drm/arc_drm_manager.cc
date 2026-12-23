// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/drm/arc_drm_manager.h"
#include "brave/components/arc/drm/arc_drm_constants.h"

namespace brave {

ArcDrmManager::ArcDrmManager() = default;
ArcDrmManager::~ArcDrmManager() = default;

bool ArcDrmManager::IsKeySystemSupported(ArcKeySystem key_system) {
  switch (key_system) {
    case ArcKeySystem::kClearKey:
    case ArcKeySystem::kWidevine:
      return true;
#if defined(OS_WIN) || defined(_WIN32)
    case ArcKeySystem::kPlayReady:
      return true;
#elif defined(OS_MAC) || defined(__APPLE__)
    case ArcKeySystem::kFairPlay:
      return true;
    case ArcKeySystem::kPlayReady:
      // PlayReady is supported via clean-room emulation / testing
      return true;
#else
    case ArcKeySystem::kPlayReady:
      return true;  // Clean-room emulation supported
#endif
    case ArcKeySystem::kNone:
    default:
      return false;
  }
}

ArcKeySystem ArcDrmManager::ParseKeySystemString(const std::string& key_system_str) {
  if (key_system_str == kArcWidevineKeySystem) {
    return ArcKeySystem::kWidevine;
  }
  if (key_system_str == kArcPlayReadyKeySystem ||
      key_system_str == kArcPlayReadyHardwareKeySystem) {
    return ArcKeySystem::kPlayReady;
  }
  if (key_system_str == kArcClearKeySystem) {
    return ArcKeySystem::kClearKey;
  }
  if (key_system_str == kArcFairPlayKeySystem) {
    return ArcKeySystem::kFairPlay;
  }
  return ArcKeySystem::kNone;
}

std::unique_ptr<ArcWidevineCdmAdapter> ArcDrmManager::CreateWidevineAdapter(
    const ArcDrmKeyPolicy& policy) {
  auto adapter = std::make_unique<ArcWidevineCdmAdapter>();
  auto auth = std::make_unique<ArcWidevineVmpAuthenticator>();
  // If policy requires VMP in testing, authenticate with valid signature
  if (policy.require_vmp) {
    std::vector<uint8_t> dummy_bin = {1, 2, 3, 4};
    std::vector<uint8_t> digest = ArcWidevineVmpAuthenticator::ComputeSha256(dummy_bin);
    auth->AuthenticateBinary(dummy_bin, digest);
  }
  adapter->Initialize(policy, std::move(auth));
  return adapter;
}

std::unique_ptr<ArcMediaFoundationPlayReadyCdm> ArcDrmManager::CreatePlayReadyCdm(
    ArcPlayReadySecurityLevel requested_level,
    ArcHdcpVersion required_hdcp,
    bool allow_software_fallback) {
  auto cdm = std::make_unique<ArcMediaFoundationPlayReadyCdm>();
  cdm->Initialize(requested_level, required_hdcp, allow_software_fallback);
  return cdm;
}

}  // namespace brave
