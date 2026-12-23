// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_DRM_ARC_WIDEVINE_VMP_AUTHENTICATOR_H_
#define BRAVE_COMPONENTS_ARC_DRM_ARC_WIDEVINE_VMP_AUTHENTICATOR_H_

#include <cstdint>
#include <vector>

#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/drm/arc_drm_types.h"

namespace brave {

class ARC_EXPORT ArcWidevineVmpAuthenticator {
 public:
  ArcWidevineVmpAuthenticator();
  virtual ~ArcWidevineVmpAuthenticator();

  // Computes binary digest and verifies against cryptographic signature
  ArcVmpStatus AuthenticateBinary(const std::vector<uint8_t>& binary_payload,
                                 const std::vector<uint8_t>& signature_data);

  // Computes SHA-256 hash of byte buffer (clean-room FIPS 180-4)
  static std::vector<uint8_t> ComputeSha256(const std::vector<uint8_t>& data);

  // Verifies signature against digest
  static bool VerifySignature(const std::vector<uint8_t>& digest,
                              const std::vector<uint8_t>& signature,
                              const std::vector<uint8_t>& public_key);

  ArcVmpStatus status() const { return status_; }
  bool is_vmp_attested() const { return status_ == ArcVmpStatus::kAttestedValid; }

  // Testing overrides
  void SetSimulatedStatusForTesting(ArcVmpStatus status) { status_ = status; }

 private:
  ArcVmpStatus status_{ArcVmpStatus::kUnverified};
  std::vector<uint8_t> last_verified_digest_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_DRM_ARC_WIDEVINE_VMP_AUTHENTICATOR_H_
