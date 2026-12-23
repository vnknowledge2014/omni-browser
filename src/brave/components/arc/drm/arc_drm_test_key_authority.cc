// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/drm/arc_drm_test_key_authority.h"

#include <algorithm>
#include <cstring>
#include "brave/components/arc/drm/arc_drm_constants.h"
#include "brave/components/arc/drm/arc_sample_decryptor.h"
#include "brave/components/arc/drm/arc_widevine_vmp_authenticator.h"

namespace brave {

ArcDrmTestKeyAuthority::ArcDrmTestKeyAuthority() = default;
ArcDrmTestKeyAuthority::~ArcDrmTestKeyAuthority() = default;

std::vector<uint8_t> ArcDrmTestKeyAuthority::CreateWidevinePssh(const std::vector<uint8_t>& kid) {
  std::vector<uint8_t> pssh;
  uint32_t total_size = 32 + 4 + 16 + 4;  // 56 bytes
  pssh.resize(total_size, 0);

  // Box size (big-endian)
  pssh[0] = static_cast<uint8_t>((total_size >> 24) & 0xFF);
  pssh[1] = static_cast<uint8_t>((total_size >> 16) & 0xFF);
  pssh[2] = static_cast<uint8_t>((total_size >> 8) & 0xFF);
  pssh[3] = static_cast<uint8_t>(total_size & 0xFF);

  // 'pssh'
  pssh[4] = 'p'; pssh[5] = 's'; pssh[6] = 's'; pssh[7] = 'h';

  // Version 1, Flags 0
  pssh[8] = 0x01; pssh[9] = 0x00; pssh[10] = 0x00; pssh[11] = 0x00;

  // SystemID
  std::memcpy(&pssh[12], kWidevineSystemId, 16);

  // KID count = 1
  pssh[28] = 0x00; pssh[29] = 0x00; pssh[30] = 0x00; pssh[31] = 0x01;

  // KID (16 bytes)
  size_t copy_kid = std::min<size_t>(16, kid.size());
  if (copy_kid > 0) {
    std::memcpy(&pssh[32], kid.data(), copy_kid);
  }

  // Data size = 0
  pssh[48] = 0x00; pssh[49] = 0x00; pssh[50] = 0x00; pssh[51] = 0x00;

  return pssh;
}

std::vector<uint8_t> ArcDrmTestKeyAuthority::CreatePlayReadyPssh(const std::vector<uint8_t>& kid) {
  std::vector<uint8_t> pssh;
  uint32_t total_size = 56;
  pssh.resize(total_size, 0);

  pssh[0] = static_cast<uint8_t>((total_size >> 24) & 0xFF);
  pssh[1] = static_cast<uint8_t>((total_size >> 16) & 0xFF);
  pssh[2] = static_cast<uint8_t>((total_size >> 8) & 0xFF);
  pssh[3] = static_cast<uint8_t>(total_size & 0xFF);

  pssh[4] = 'p'; pssh[5] = 's'; pssh[6] = 's'; pssh[7] = 'h';
  pssh[8] = 0x01; pssh[9] = 0x00; pssh[10] = 0x00; pssh[11] = 0x00;

  std::memcpy(&pssh[12], kPlayReadySystemId, 16);

  pssh[28] = 0x00; pssh[29] = 0x00; pssh[30] = 0x00; pssh[31] = 0x01;

  size_t copy_kid = std::min<size_t>(16, kid.size());
  if (copy_kid > 0) {
    std::memcpy(&pssh[32], kid.data(), copy_kid);
  }

  pssh[48] = 0x00; pssh[49] = 0x00; pssh[50] = 0x00; pssh[51] = 0x00;

  return pssh;
}

std::vector<uint8_t> ArcDrmTestKeyAuthority::GenerateTestKey(const std::string& key_seed) {
  std::vector<uint8_t> data(key_seed.begin(), key_seed.end());
  std::vector<uint8_t> hash = ArcWidevineVmpAuthenticator::ComputeSha256(data);
  return std::vector<uint8_t>(hash.begin(), hash.begin() + 16);
}

std::vector<uint8_t> ArcDrmTestKeyAuthority::GenerateTestKid(const std::string& kid_seed) {
  std::string full_seed = kid_seed + "_kid";
  std::vector<uint8_t> data(full_seed.begin(), full_seed.end());
  std::vector<uint8_t> hash = ArcWidevineVmpAuthenticator::ComputeSha256(data);
  return std::vector<uint8_t>(hash.begin(), hash.begin() + 16);
}

std::vector<uint8_t> ArcDrmTestKeyAuthority::EncryptSampleForTesting(
    ArcEncryptionScheme scheme,
    const std::vector<uint8_t>& key,
    const std::vector<uint8_t>& iv,
    const std::vector<uint8_t>& plain_sample,
    const std::vector<ArcSubsampleEntry>& subsamples,
    const ArcEncryptionPattern& pattern) {
  if (scheme == ArcEncryptionScheme::kNone || key.size() != 16) {
    return plain_sample;
  }

  uint8_t round_keys[176];
  ArcSampleDecryptor::Aes128KeyExpansion(key.data(), round_keys);

  std::vector<uint8_t> cipher_sample;
  cipher_sample.reserve(plain_sample.size());

  std::vector<ArcSubsampleEntry> subs = subsamples;
  if (subs.empty()) {
    subs.push_back({0, plain_sample.size()});
  }

  uint8_t counter[16] = {0};
  if (scheme == ArcEncryptionScheme::kCenc) {
    size_t iv_bytes = std::min<size_t>(16, iv.size());
    if (iv_bytes > 0) {
      std::memcpy(counter, iv.data(), iv_bytes);
    }
  }

  uint8_t prev_cipher[16] = {0};
  if (scheme == ArcEncryptionScheme::kCbcs) {
    size_t iv_bytes = std::min<size_t>(16, iv.size());
    if (iv_bytes > 0) {
      std::memcpy(prev_cipher, iv.data(), iv_bytes);
    }
  }

  auto increment_counter = [](uint8_t c[16]) {
    for (int i = 15; i >= 0; --i) {
      if (++c[i] != 0) break;
    }
  };

  size_t offset = 0;
  for (const auto& entry : subs) {
    if (offset + entry.clear_bytes + entry.cipher_bytes > plain_sample.size()) {
      break;
    }

    // 1. Copy clear bytes
    if (entry.clear_bytes > 0) {
      cipher_sample.insert(cipher_sample.end(),
                           plain_sample.begin() + offset,
                           plain_sample.begin() + offset + entry.clear_bytes);
      offset += entry.clear_bytes;
    }

    // 2. Encrypt cipher bytes
    if (entry.cipher_bytes > 0) {
      const uint8_t* in_ptr = plain_sample.data() + offset;
      size_t len = entry.cipher_bytes;

      if (scheme == ArcEncryptionScheme::kCenc) {
        size_t chunk = 0;
        while (chunk < len) {
          uint8_t ks[16];
          ArcSampleDecryptor::Aes128EncryptBlock(counter, ks, round_keys);
          size_t blk = std::min<size_t>(16, len - chunk);
          for (size_t b = 0; b < blk; ++b) {
            cipher_sample.push_back(in_ptr[chunk + b] ^ ks[b]);
          }
          increment_counter(counter);
          chunk += blk;
        }
      } else if (scheme == ArcEncryptionScheme::kCbcs) {
        size_t chunk = 0;
        uint32_t crypt_blocks = pattern.crypt_byte_block;
        uint32_t skip_blocks = pattern.skip_byte_block;
        if (crypt_blocks == 0 && skip_blocks == 0) {
          crypt_blocks = 1;
          skip_blocks = 0;
        }

        while (chunk + 16 <= len) {
          for (uint32_t c = 0; c < crypt_blocks && (chunk + 16 <= len); ++c) {
            uint8_t xor_block[16];
            for (int b = 0; b < 16; ++b) {
              xor_block[b] = in_ptr[chunk + b] ^ prev_cipher[b];
            }
            uint8_t enc[16];
            ArcSampleDecryptor::Aes128EncryptBlock(xor_block, enc, round_keys);
            cipher_sample.insert(cipher_sample.end(), enc, enc + 16);
            std::memcpy(prev_cipher, enc, 16);
            chunk += 16;
          }

          for (uint32_t s = 0; s < skip_blocks && (chunk + 16 <= len); ++s) {
            cipher_sample.insert(cipher_sample.end(), in_ptr + chunk, in_ptr + chunk + 16);
            chunk += 16;
          }
        }

        // Remaining residual bytes (<16) are clear in cbcs
        if (chunk < len) {
          cipher_sample.insert(cipher_sample.end(), in_ptr + chunk, in_ptr + len);
        }
      }

      offset += entry.cipher_bytes;
    }
  }

  if (offset < plain_sample.size()) {
    cipher_sample.insert(cipher_sample.end(), plain_sample.begin() + offset, plain_sample.end());
  }

  return cipher_sample;
}

ArcDrmStatusCode ArcDrmTestKeyAuthority::ProcessLicenseChallenge(
    const std::vector<uint8_t>& challenge,
    const std::vector<uint8_t>& content_key,
    ArcPlayReadySecurityLevel security_level,
    ArcHdcpVersion hdcp_version,
    base::TimeDelta ttl,
    std::vector<uint8_t>* out_license_response) {
  if (!out_license_response || content_key.size() != 16) {
    return ArcDrmStatusCode::kTypeError;
  }

  std::vector<uint8_t> kid(16, 0);
  // Extract kid from challenge if format is CHALLENGE:...:kid:...
  size_t first_colon = 0;
  size_t second_colon = 0;
  int colons = 0;
  for (size_t i = 0; i < challenge.size(); ++i) {
    if (challenge[i] == ':') {
      colons++;
      if (colons == 1) first_colon = i;
      else if (colons == 2) second_colon = i;
    }
  }

  if (colons >= 2 && second_colon > first_colon) {
    size_t kid_len = std::min<size_t>(16, challenge.size() - (second_colon + 1));
    if (kid_len > 0) {
      std::memcpy(kid.data(), challenge.data() + second_colon + 1, kid_len);
    }
  }

  // Construct binary LIC response:
  // [ 'L', 'I', 'C', version(1), count_hi, count_lo, KID(16), KEY(16), status(0), ttl(4), sec_level(2), hdcp(1) ]
  out_license_response->clear();
  out_license_response->push_back('L');
  out_license_response->push_back('I');
  out_license_response->push_back('C');
  out_license_response->push_back(0x01);
  out_license_response->push_back(0x00);
  out_license_response->push_back(0x01);  // 1 key

  out_license_response->insert(out_license_response->end(), kid.begin(), kid.end());
  out_license_response->insert(out_license_response->end(), content_key.begin(), content_key.end());
  out_license_response->push_back(0x00);  // ArcCdmKeyStatus::kUsable

  uint32_t ttl_secs = static_cast<uint32_t>(ttl.InSeconds());
  out_license_response->push_back(static_cast<uint8_t>((ttl_secs >> 24) & 0xFF));
  out_license_response->push_back(static_cast<uint8_t>((ttl_secs >> 16) & 0xFF));
  out_license_response->push_back(static_cast<uint8_t>((ttl_secs >> 8) & 0xFF));
  out_license_response->push_back(static_cast<uint8_t>(ttl_secs & 0xFF));

  uint16_t sec = static_cast<uint16_t>(security_level);
  out_license_response->push_back(static_cast<uint8_t>((sec >> 8) & 0xFF));
  out_license_response->push_back(static_cast<uint8_t>(sec & 0xFF));

  out_license_response->push_back(static_cast<uint8_t>(hdcp_version));

  return ArcDrmStatusCode::kSuccess;
}

bool ArcDrmTestKeyAuthority::ParseLicenseResponse(
    const std::vector<uint8_t>& response,
    std::vector<ArcDecryptionKey>* out_keys,
    ArcPlayReadySecurityLevel* out_security_level,
    ArcHdcpVersion* out_hdcp_version) {
  if (response.size() < 42 || response[0] != 'L' || response[1] != 'I' || response[2] != 'C') {
    return false;
  }

  uint16_t key_count = (static_cast<uint16_t>(response[4]) << 8) | response[5];
  size_t trailer_offset = 6 + static_cast<size_t>(key_count) * 33;
  if (key_count == 0 || trailer_offset > response.size()) {
    return false;
  }
  base::Time license_expiration = base::Time::Now() + base::Days(30);
  if (trailer_offset + 4 <= response.size()) {
    uint32_t raw_ttl =
        (static_cast<uint32_t>(response[trailer_offset]) << 24) |
        (static_cast<uint32_t>(response[trailer_offset + 1]) << 16) |
        (static_cast<uint32_t>(response[trailer_offset + 2]) << 8) |
        static_cast<uint32_t>(response[trailer_offset + 3]);
    int32_t ttl_secs = static_cast<int32_t>(raw_ttl);
    license_expiration = base::Time::Now() + base::Seconds(ttl_secs);
  }

  size_t offset = 6;
  if (out_keys) {
    out_keys->clear();
    for (uint16_t k = 0; k < key_count; ++k) {
      ArcDecryptionKey dec_key;
      dec_key.kid.assign(response.begin() + offset, response.begin() + offset + 16);
      dec_key.key.assign(response.begin() + offset + 16, response.begin() + offset + 32);
      dec_key.status = static_cast<ArcCdmKeyStatus>(response[offset + 32]);
      dec_key.expiration = license_expiration;
      out_keys->push_back(std::move(dec_key));
      offset += 33;
    }
  }

  // Advance past 4-byte TTL field
  size_t policy_offset = trailer_offset + 4;
  if (policy_offset + 3 <= response.size()) {
    if (out_security_level) {
      uint16_t sec =
          (static_cast<uint16_t>(response[policy_offset]) << 8) |
          response[policy_offset + 1];
      *out_security_level = static_cast<ArcPlayReadySecurityLevel>(sec);
    }
    if (out_hdcp_version) {
      *out_hdcp_version = static_cast<ArcHdcpVersion>(response[policy_offset + 2]);
    }
  }

  return true;
}

}  // namespace brave
