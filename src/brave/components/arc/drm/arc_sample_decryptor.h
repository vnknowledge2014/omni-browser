// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_DRM_ARC_SAMPLE_DECRYPTOR_H_
#define BRAVE_COMPONENTS_ARC_DRM_ARC_SAMPLE_DECRYPTOR_H_

#include <cstdint>
#include <vector>

#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/drm/arc_drm_types.h"

namespace brave {

class ARC_EXPORT ArcSampleDecryptor {
 public:
  ArcSampleDecryptor();
  ~ArcSampleDecryptor();

  // Primary sample decryption supporting subsamples and encryption schemes
  ArcDrmStatusCode DecryptSample(
      ArcEncryptionScheme scheme,
      const std::vector<uint8_t>& key,
      const std::vector<uint8_t>& iv,
      const std::vector<uint8_t>& input_sample,
      const std::vector<ArcSubsampleEntry>& subsamples,
      const ArcEncryptionPattern& pattern,
      std::vector<uint8_t>* out_decrypted_sample);

  // Pure AES-128-CTR decryption (ISO/IEC 23001-7 'cenc')
  static ArcDrmStatusCode DecryptAes128Ctr(
      const std::vector<uint8_t>& key,
      const std::vector<uint8_t>& iv,
      const std::vector<uint8_t>& cipher_text,
      std::vector<uint8_t>* out_plain_text);

  // AES-128-CBCS with pattern protection (ISO/IEC 23001-7 'cbcs')
  static ArcDrmStatusCode DecryptAes128Cbcs(
      const std::vector<uint8_t>& key,
      const std::vector<uint8_t>& iv,
      const std::vector<uint8_t>& cipher_text,
      const ArcEncryptionPattern& pattern,
      std::vector<uint8_t>* out_plain_text);

  // Clean-Room AES-128 block primitives
  static void Aes128KeyExpansion(const uint8_t key[16], uint8_t round_keys[176]);
  static void Aes128EncryptBlock(const uint8_t in[16], uint8_t out[16], const uint8_t round_keys[176]);
  static void Aes128DecryptBlock(const uint8_t in[16], uint8_t out[16], const uint8_t round_keys[176]);
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_DRM_ARC_SAMPLE_DECRYPTOR_H_
