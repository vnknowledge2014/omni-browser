// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_DRM_ARC_DRM_TYPES_H_
#define BRAVE_COMPONENTS_ARC_DRM_ARC_DRM_TYPES_H_

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

#include "base/time/time.h"

namespace brave {

enum class ArcKeySystem {
  kNone = 0,
  kWidevine,
  kPlayReady,
  kClearKey,
  kFairPlay
};

enum class ArcPlayReadySecurityLevel {
  kSL150 = 150,
  kSL2000 = 2000,  // PlayReady Software DRM (1080p, HDCP 1.4)
  kSL3000 = 3000   // PlayReady Hardware DRM / Protected Media Path (4K UHD, HDR, HDCP 2.2+)
};

enum class ArcHdcpVersion {
  kNone = 0,
  kHdcp1_4,
  kHdcp2_2,
  kHdcp2_3
};

enum class ArcEncryptionScheme {
  kNone = 0,
  kCenc,  // AES-128-CTR with subsamples
  kCbcs   // AES-128-CBC with pattern protection (e.g. 1:9 crypt:skip blocks)
};

enum class ArcCdmSessionType {
  kTemporary = 0,
  kPersistentLicense,
  kPersistentUsageRecord
};

enum class ArcCdmSessionState {
  kUninitialized = 0,
  kGeneratingRequest,
  kWaitingForKey,
  kKeyUsable,
  kKeyExpired,
  kClosed,
  kError
};

enum class ArcCdmMessageType {
  kLicenseRequest = 0,
  kLicenseRenewal,
  kLicenseRelease,
  kIndividualizationRequest
};

enum class ArcCdmKeyStatus {
  kUsable = 0,
  kExpired,
  kReleased,
  kOutputRestricted,
  kOutputDownscaled,
  kStatusPending,
  kInternalError
};

enum class ArcDrmStatusCode {
  kSuccess = 0,
  kTypeError,
  kNotSupportedError,
  kInvalidStateError,
  kQuotaExceededError,
  kVmpAttestationFailed,
  kHardwareDrmUnavailable,
  kHdcpLevelInsufficient,
  kDecryptionFailed,
  kSignatureVerificationFailed,
  kHardwareContextReset
};

enum class ArcVmpStatus {
  kUnverified = 0,
  kAttestedValid,
  kSignatureMismatch,
  kBinaryRevoked
};

struct ArcSubsampleEntry {
  size_t clear_bytes{0};
  size_t cipher_bytes{0};

  constexpr bool operator==(const ArcSubsampleEntry& o) const {
    return clear_bytes == o.clear_bytes && cipher_bytes == o.cipher_bytes;
  }
};

struct ArcEncryptionPattern {
  uint32_t crypt_byte_block{1};  // Count of 16-byte encrypted blocks
  uint32_t skip_byte_block{9};   // Count of 16-byte unencrypted (clear) blocks
};

struct ArcDecryptionKey {
  std::vector<uint8_t> kid;
  std::vector<uint8_t> key;
  ArcCdmKeyStatus status{ArcCdmKeyStatus::kUsable};
  base::Time expiration;
};

struct ArcDrmSampleBuffer {
  ArcEncryptionScheme scheme{ArcEncryptionScheme::kCenc};
  std::vector<uint8_t> key_id;
  std::vector<uint8_t> iv;
  std::vector<uint8_t> data;
  std::vector<ArcSubsampleEntry> subsamples;
  ArcEncryptionPattern pattern;
};

struct ArcDrmKeyPolicy {
  ArcPlayReadySecurityLevel min_security_level{ArcPlayReadySecurityLevel::kSL2000};
  ArcHdcpVersion min_hdcp_version{ArcHdcpVersion::kNone};
  bool require_vmp{false};
  bool allow_software_fallback{true};
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_DRM_ARC_DRM_TYPES_H_
