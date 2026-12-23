// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_DRM_ARC_DRM_TEST_KEY_AUTHORITY_H_
#define BRAVE_COMPONENTS_ARC_DRM_ARC_DRM_TEST_KEY_AUTHORITY_H_

#include <cstdint>
#include <string>
#include <vector>

#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/drm/arc_drm_types.h"

namespace brave {

class ARC_EXPORT ArcDrmTestKeyAuthority {
 public:
  ArcDrmTestKeyAuthority();
  ~ArcDrmTestKeyAuthority();

  // Synthetic PSSH box generators for testing
  static std::vector<uint8_t> CreateWidevinePssh(const std::vector<uint8_t>& kid);
  static std::vector<uint8_t> CreatePlayReadyPssh(const std::vector<uint8_t>& kid);

  // Deterministic key generation
  static std::vector<uint8_t> GenerateTestKey(const std::string& key_seed);
  static std::vector<uint8_t> GenerateTestKid(const std::string& kid_seed);

  // Offline synthetic sample encryption
  static std::vector<uint8_t> EncryptSampleForTesting(
      ArcEncryptionScheme scheme,
      const std::vector<uint8_t>& key,
      const std::vector<uint8_t>& iv,
      const std::vector<uint8_t>& plain_sample,
      const std::vector<ArcSubsampleEntry>& subsamples,
      const ArcEncryptionPattern& pattern);

  // Simulates offline license server processing
  ArcDrmStatusCode ProcessLicenseChallenge(
      const std::vector<uint8_t>& challenge,
      const std::vector<uint8_t>& content_key,
      ArcPlayReadySecurityLevel security_level,
      ArcHdcpVersion hdcp_version,
      base::TimeDelta ttl,
      std::vector<uint8_t>* out_license_response);

  // Parses offline license response for verification
  static bool ParseLicenseResponse(
      const std::vector<uint8_t>& response,
      std::vector<ArcDecryptionKey>* out_keys,
      ArcPlayReadySecurityLevel* out_security_level,
      ArcHdcpVersion* out_hdcp_version);
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_DRM_ARC_DRM_TEST_KEY_AUTHORITY_H_
