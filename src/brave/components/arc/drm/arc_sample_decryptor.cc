// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/drm/arc_sample_decryptor.h"

#include <algorithm>
#include <cstring>

#include "brave/components/arc/rust/re_arc_rust_core.h"

namespace brave {

namespace {

// Standard FIPS 197 AES S-Box
const uint8_t kSBox[256] = {
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16
};

// Standard FIPS 197 AES Inverse S-Box
const uint8_t kInvSBox[256] = {
    0x52, 0x09, 0x6a, 0xd5, 0x30, 0x36, 0xa5, 0x38, 0xbf, 0x40, 0xa3, 0x9e, 0x81, 0xf3, 0xd7, 0xfb,
    0x7c, 0xe3, 0x39, 0x82, 0x9b, 0x2f, 0xff, 0x87, 0x34, 0x8e, 0x43, 0x44, 0xc4, 0xde, 0xe9, 0xcb,
    0x54, 0x7b, 0x94, 0x32, 0xa6, 0xc2, 0x23, 0x3d, 0xee, 0x4c, 0x95, 0x0b, 0x42, 0xfa, 0xc3, 0x4e,
    0x08, 0x2e, 0xa1, 0x66, 0x28, 0xd9, 0x24, 0xb2, 0x76, 0x5b, 0xa2, 0x49, 0x6d, 0x8b, 0xd1, 0x25,
    0x72, 0xf8, 0xf6, 0x64, 0x86, 0x68, 0x98, 0x16, 0xd4, 0xa4, 0x5c, 0xcc, 0x5d, 0x65, 0xb6, 0x92,
    0x6c, 0x70, 0x48, 0x50, 0xfd, 0xed, 0xb9, 0xda, 0x5e, 0x15, 0x46, 0x57, 0xa7, 0x8d, 0x9d, 0x84,
    0x90, 0xd8, 0xab, 0x00, 0x8c, 0xbc, 0xd3, 0x0a, 0xf7, 0xe4, 0x58, 0x05, 0xb8, 0xb3, 0x45, 0x06,
    0xd0, 0x2c, 0x1e, 0x8f, 0xca, 0x3f, 0x0f, 0x02, 0xc1, 0xaf, 0xbd, 0x03, 0x01, 0x13, 0x8a, 0x6b,
    0x3a, 0x91, 0x11, 0x41, 0x4f, 0x67, 0xdc, 0xea, 0x97, 0xf2, 0xcf, 0xce, 0xf0, 0xb4, 0xe6, 0x73,
    0x96, 0xac, 0x74, 0x22, 0xe7, 0xad, 0x35, 0x85, 0xe2, 0xf9, 0x37, 0xe8, 0x1c, 0x75, 0xdf, 0x6e,
    0x47, 0xf1, 0x1a, 0x71, 0x1d, 0x29, 0xc5, 0x89, 0x6f, 0xb7, 0x62, 0x0e, 0xaa, 0x18, 0xbe, 0x1b,
    0xfc, 0x56, 0x3e, 0x4b, 0xc6, 0xd2, 0x79, 0x20, 0x9a, 0xdb, 0xc0, 0xfe, 0x78, 0xcd, 0x5a, 0xf4,
    0x1f, 0xdd, 0xa8, 0x33, 0x88, 0x07, 0xc7, 0x31, 0xb1, 0x12, 0x10, 0x59, 0x27, 0x80, 0xec, 0x5f,
    0x60, 0x51, 0x7f, 0xa9, 0x19, 0xb5, 0x4a, 0x0d, 0x2d, 0xe5, 0x7a, 0x9f, 0x93, 0xc9, 0x9c, 0xef,
    0xa0, 0xe0, 0x3b, 0x4d, 0xae, 0x2a, 0xf5, 0xb0, 0xc8, 0xeb, 0xbb, 0x3c, 0x83, 0x53, 0x99, 0x61,
    0x17, 0x2b, 0x04, 0x7e, 0xba, 0x77, 0xd6, 0x26, 0xe1, 0x69, 0x14, 0x63, 0x55, 0x21, 0x0c, 0x7d
};

// Round constants (Rcon)
const uint8_t kRcon[11] = {
    0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1B, 0x36
};

inline uint8_t XTime(uint8_t x) {
  return static_cast<uint8_t>((x << 1) ^ (((x >> 7) & 1) * 0x1B));
}

inline uint8_t MultiplyGf256(uint8_t a, uint8_t b) {
  uint8_t p = 0;
  for (int i = 0; i < 8; ++i) {
    if (b & 1) p ^= a;
    a = XTime(a);
    b >>= 1;
  }
  return p;
}

void Increment128Counter(uint8_t counter[16]) {
  for (int i = 15; i >= 0; --i) {
    if (++counter[i] != 0) {
      break;
    }
  }
}

}  // namespace

ArcSampleDecryptor::ArcSampleDecryptor() = default;
ArcSampleDecryptor::~ArcSampleDecryptor() = default;

void ArcSampleDecryptor::Aes128KeyExpansion(const uint8_t key[16], uint8_t round_keys[176]) {
  std::memcpy(round_keys, key, 16);
  uint8_t temp[4];

  for (size_t i = 16; i < 176; i += 4) {
    temp[0] = round_keys[i - 4];
    temp[1] = round_keys[i - 3];
    temp[2] = round_keys[i - 2];
    temp[3] = round_keys[i - 1];

    if (i % 16 == 0) {
      // RotWord
      uint8_t k = temp[0];
      temp[0] = temp[1];
      temp[1] = temp[2];
      temp[2] = temp[3];
      temp[3] = k;

      // SubWord
      temp[0] = kSBox[temp[0]];
      temp[1] = kSBox[temp[1]];
      temp[2] = kSBox[temp[2]];
      temp[3] = kSBox[temp[3]];

      // XOR Rcon
      temp[0] ^= kRcon[i / 16];
    }

    round_keys[i] = round_keys[i - 16] ^ temp[0];
    round_keys[i + 1] = round_keys[i - 15] ^ temp[1];
    round_keys[i + 2] = round_keys[i - 14] ^ temp[2];
    round_keys[i + 3] = round_keys[i - 13] ^ temp[3];
  }
  re_arc_zeroize_memory(temp, sizeof(temp));
}

void ArcSampleDecryptor::Aes128EncryptBlock(const uint8_t in[16], uint8_t out[16], const uint8_t round_keys[176]) {
  uint8_t state[4][4];
  for (int i = 0; i < 4; ++i) {
    for (int j = 0; j < 4; ++j) {
      state[j][i] = in[i * 4 + j];
    }
  }

  // Round 0: AddRoundKey
  for (int i = 0; i < 4; ++i) {
    for (int j = 0; j < 4; ++j) {
      state[j][i] ^= round_keys[i * 4 + j];
    }
  }

  // Rounds 1 to 9
  for (int round = 1; round < 10; ++round) {
    // SubBytes
    for (int i = 0; i < 4; ++i) {
      for (int j = 0; j < 4; ++j) {
        state[i][j] = kSBox[state[i][j]];
      }
    }

    // ShiftRows
    uint8_t t;
    // Row 1: shift left 1
    t = state[1][0];
    state[1][0] = state[1][1];
    state[1][1] = state[1][2];
    state[1][2] = state[1][3];
    state[1][3] = t;
    // Row 2: shift left 2
    t = state[2][0];
    state[2][0] = state[2][2];
    state[2][2] = t;
    t = state[2][1];
    state[2][1] = state[2][3];
    state[2][3] = t;
    // Row 3: shift left 3 (shift right 1)
    t = state[3][3];
    state[3][3] = state[3][2];
    state[3][2] = state[3][1];
    state[3][1] = state[3][0];
    state[3][0] = t;

    // MixColumns
    for (int i = 0; i < 4; ++i) {
      uint8_t s0 = state[0][i], s1 = state[1][i], s2 = state[2][i], s3 = state[3][i];
      state[0][i] = MultiplyGf256(2, s0) ^ MultiplyGf256(3, s1) ^ s2 ^ s3;
      state[1][i] = s0 ^ MultiplyGf256(2, s1) ^ MultiplyGf256(3, s2) ^ s3;
      state[2][i] = s0 ^ s1 ^ MultiplyGf256(2, s2) ^ MultiplyGf256(3, s3);
      state[3][i] = MultiplyGf256(3, s0) ^ s1 ^ s2 ^ MultiplyGf256(2, s3);
    }

    // AddRoundKey
    const uint8_t* rk = round_keys + round * 16;
    for (int i = 0; i < 4; ++i) {
      for (int j = 0; j < 4; ++j) {
        state[j][i] ^= rk[i * 4 + j];
      }
    }
  }

  // Round 10: SubBytes, ShiftRows, AddRoundKey (No MixColumns)
  for (int i = 0; i < 4; ++i) {
    for (int j = 0; j < 4; ++j) {
      state[i][j] = kSBox[state[i][j]];
    }
  }

  uint8_t t;
  t = state[1][0];
  state[1][0] = state[1][1];
  state[1][1] = state[1][2];
  state[1][2] = state[1][3];
  state[1][3] = t;

  t = state[2][0];
  state[2][0] = state[2][2];
  state[2][2] = t;
  t = state[2][1];
  state[2][1] = state[2][3];
  state[2][3] = t;

  t = state[3][3];
  state[3][3] = state[3][2];
  state[3][2] = state[3][1];
  state[3][1] = state[3][0];
  state[3][0] = t;

  const uint8_t* rk = round_keys + 160;
  for (int i = 0; i < 4; ++i) {
    for (int j = 0; j < 4; ++j) {
      out[i * 4 + j] = state[j][i] ^ rk[i * 4 + j];
    }
  }
}

void ArcSampleDecryptor::Aes128DecryptBlock(const uint8_t in[16], uint8_t out[16], const uint8_t round_keys[176]) {
  uint8_t state[4][4];
  for (int i = 0; i < 4; ++i) {
    for (int j = 0; j < 4; ++j) {
      state[j][i] = in[i * 4 + j];
    }
  }

  // Initial AddRoundKey (Round 10 key)
  const uint8_t* rk = round_keys + 160;
  for (int i = 0; i < 4; ++i) {
    for (int j = 0; j < 4; ++j) {
      state[j][i] ^= rk[i * 4 + j];
    }
  }

  // Rounds 9 down to 1
  for (int round = 9; round >= 1; --round) {
    // InvShiftRows
    uint8_t t;
    // Row 1: shift right 1
    t = state[1][3];
    state[1][3] = state[1][2];
    state[1][2] = state[1][1];
    state[1][1] = state[1][0];
    state[1][0] = t;
    // Row 2: shift right 2
    t = state[2][0];
    state[2][0] = state[2][2];
    state[2][2] = t;
    t = state[2][1];
    state[2][1] = state[2][3];
    state[2][3] = t;
    // Row 3: shift right 3 (shift left 1)
    t = state[3][0];
    state[3][0] = state[3][1];
    state[3][1] = state[3][2];
    state[3][2] = state[3][3];
    state[3][3] = t;

    // InvSubBytes
    for (int i = 0; i < 4; ++i) {
      for (int j = 0; j < 4; ++j) {
        state[i][j] = kInvSBox[state[i][j]];
      }
    }

    // AddRoundKey
    rk = round_keys + round * 16;
    for (int i = 0; i < 4; ++i) {
      for (int j = 0; j < 4; ++j) {
        state[j][i] ^= rk[i * 4 + j];
      }
    }

    // InvMixColumns
    for (int i = 0; i < 4; ++i) {
      uint8_t s0 = state[0][i], s1 = state[1][i], s2 = state[2][i], s3 = state[3][i];
      state[0][i] = MultiplyGf256(0x0e, s0) ^ MultiplyGf256(0x0b, s1) ^ MultiplyGf256(0x0d, s2) ^ MultiplyGf256(0x09, s3);
      state[1][i] = MultiplyGf256(0x09, s0) ^ MultiplyGf256(0x0e, s1) ^ MultiplyGf256(0x0b, s2) ^ MultiplyGf256(0x0d, s3);
      state[2][i] = MultiplyGf256(0x0d, s0) ^ MultiplyGf256(0x09, s1) ^ MultiplyGf256(0x0e, s2) ^ MultiplyGf256(0x0b, s3);
      state[3][i] = MultiplyGf256(0x0b, s0) ^ MultiplyGf256(0x0d, s1) ^ MultiplyGf256(0x09, s2) ^ MultiplyGf256(0x0e, s3);
    }
  }

  // Final Round 0: InvShiftRows, InvSubBytes, AddRoundKey
  uint8_t t;
  t = state[1][3];
  state[1][3] = state[1][2];
  state[1][2] = state[1][1];
  state[1][1] = state[1][0];
  state[1][0] = t;

  t = state[2][0];
  state[2][0] = state[2][2];
  state[2][2] = t;
  t = state[2][1];
  state[2][1] = state[2][3];
  state[2][3] = t;

  t = state[3][0];
  state[3][0] = state[3][1];
  state[3][1] = state[3][2];
  state[3][2] = state[3][3];
  state[3][3] = t;

  for (int i = 0; i < 4; ++i) {
    for (int j = 0; j < 4; ++j) {
      state[i][j] = kInvSBox[state[i][j]];
    }
  }

  rk = round_keys;
  for (int i = 0; i < 4; ++i) {
    for (int j = 0; j < 4; ++j) {
      out[i * 4 + j] = state[j][i] ^ rk[i * 4 + j];
    }
  }
}

ArcDrmStatusCode ArcSampleDecryptor::DecryptAes128Ctr(
    const std::vector<uint8_t>& key,
    const std::vector<uint8_t>& iv,
    const std::vector<uint8_t>& cipher_text,
    std::vector<uint8_t>* out_plain_text) {
  if (key.size() != 16 || iv.size() < 8 || !out_plain_text) {
    return ArcDrmStatusCode::kTypeError;
  }

  uint8_t round_keys[176];
  Aes128KeyExpansion(key.data(), round_keys);

  uint8_t counter[16] = {0};
  size_t iv_bytes = std::min<size_t>(16, iv.size());
  std::memcpy(counter, iv.data(), iv_bytes);

  out_plain_text->resize(cipher_text.size());

  size_t offset = 0;
  while (offset < cipher_text.size()) {
    uint8_t keystream[16];
    Aes128EncryptBlock(counter, keystream, round_keys);

    size_t chunk = std::min<size_t>(16, cipher_text.size() - offset);
    for (size_t i = 0; i < chunk; ++i) {
      (*out_plain_text)[offset + i] = cipher_text[offset + i] ^ keystream[i];
    }

    Increment128Counter(counter);
    offset += chunk;
  }

  re_arc_zeroize_memory(round_keys, sizeof(round_keys));
  re_arc_zeroize_memory(counter, sizeof(counter));
  return ArcDrmStatusCode::kSuccess;
}

ArcDrmStatusCode ArcSampleDecryptor::DecryptAes128Cbcs(
    const std::vector<uint8_t>& key,
    const std::vector<uint8_t>& iv,
    const std::vector<uint8_t>& cipher_text,
    const ArcEncryptionPattern& pattern,
    std::vector<uint8_t>* out_plain_text) {
  if (key.size() != 16 || iv.size() < 16 || !out_plain_text) {
    return ArcDrmStatusCode::kTypeError;
  }

  uint8_t round_keys[176];
  Aes128KeyExpansion(key.data(), round_keys);

  out_plain_text->resize(cipher_text.size());

  uint8_t prev_cipher[16];
  std::memcpy(prev_cipher, iv.data(), 16);

  size_t offset = 0;
  size_t total_len = cipher_text.size();

  // Pattern blocks (each block is 16 bytes)
  uint32_t crypt_blocks = pattern.crypt_byte_block;
  uint32_t skip_blocks = pattern.skip_byte_block;
  if (crypt_blocks == 0 && skip_blocks == 0) {
    // 0:0 pattern defaults to full CBC encryption
    crypt_blocks = 1;
    skip_blocks = 0;
  }

  while (offset + 16 <= total_len) {
    // Process crypt blocks
    for (uint32_t c = 0; c < crypt_blocks && (offset + 16 <= total_len); ++c) {
      uint8_t decrypted[16];
      Aes128DecryptBlock(cipher_text.data() + offset, decrypted, round_keys);
      for (int i = 0; i < 16; ++i) {
        (*out_plain_text)[offset + i] = decrypted[i] ^ prev_cipher[i];
      }
      std::memcpy(prev_cipher, cipher_text.data() + offset, 16);
      offset += 16;
    }

    // Process skip blocks (unencrypted clear bytes)
    for (uint32_t s = 0; s < skip_blocks && (offset + 16 <= total_len); ++s) {
      std::memcpy(out_plain_text->data() + offset, cipher_text.data() + offset, 16);
      offset += 16;
    }
  }

  // Any remaining bytes (<16) are unencrypted clear bytes per ISO/IEC 23001-7 cbcs
  if (offset < total_len) {
    std::memcpy(out_plain_text->data() + offset, cipher_text.data() + offset, total_len - offset);
  }

  re_arc_zeroize_memory(round_keys, sizeof(round_keys));
  re_arc_zeroize_memory(prev_cipher, sizeof(prev_cipher));
  return ArcDrmStatusCode::kSuccess;
}

ArcDrmStatusCode ArcSampleDecryptor::DecryptSample(
    ArcEncryptionScheme scheme,
    const std::vector<uint8_t>& key,
    const std::vector<uint8_t>& iv,
    const std::vector<uint8_t>& input_sample,
    const std::vector<ArcSubsampleEntry>& subsamples,
    const ArcEncryptionPattern& pattern,
    std::vector<uint8_t>* out_decrypted_sample) {
  if (!out_decrypted_sample) {
    return ArcDrmStatusCode::kTypeError;
  }

  if (scheme == ArcEncryptionScheme::kNone) {
    *out_decrypted_sample = input_sample;
    return ArcDrmStatusCode::kSuccess;
  }

  if (scheme != ArcEncryptionScheme::kCenc &&
      scheme != ArcEncryptionScheme::kCbcs) {
    return ArcDrmStatusCode::kNotSupportedError;
  }

  if (key.size() != 16) {
    return ArcDrmStatusCode::kTypeError;
  }

  bool has_cipher_bytes = subsamples.empty() && !input_sample.empty();
  if (!has_cipher_bytes) {
    for (const auto& entry : subsamples) {
      if (entry.cipher_bytes > 0) {
        has_cipher_bytes = true;
        break;
      }
    }
  }

  if (has_cipher_bytes) {
    if (scheme == ArcEncryptionScheme::kCenc) {
      if (iv.size() != 8 && iv.size() != 16) {
        return ArcDrmStatusCode::kTypeError;
      }
    } else if (scheme == ArcEncryptionScheme::kCbcs) {
      if (iv.size() != 16) {
        return ArcDrmStatusCode::kTypeError;
      }
    }
  }

  out_decrypted_sample->clear();
  out_decrypted_sample->reserve(input_sample.size());

  std::vector<ArcSubsampleEntry> subs = subsamples;
  if (subs.empty()) {
    subs.push_back({0, input_sample.size()});
  }

  uint8_t round_keys[176];
  Aes128KeyExpansion(key.data(), round_keys);

  // For CTR, counter is maintained across all encrypted subsamples
  uint8_t counter[16] = {0};
  if (scheme == ArcEncryptionScheme::kCenc) {
    size_t iv_bytes = std::min<size_t>(16, iv.size());
    if (iv_bytes > 0) {
      std::memcpy(counter, iv.data(), iv_bytes);
    }
  }

  // For CBCS, IV is reset per sample
  uint8_t prev_cipher[16] = {0};
  if (scheme == ArcEncryptionScheme::kCbcs) {
    size_t iv_bytes = std::min<size_t>(16, iv.size());
    if (iv_bytes > 0) {
      std::memcpy(prev_cipher, iv.data(), iv_bytes);
    }
  }

  size_t in_offset = 0;
  for (const auto& entry : subs) {
    // Check overflow bounds
    if (entry.clear_bytes > input_sample.size() - in_offset ||
        entry.cipher_bytes > input_sample.size() - in_offset - entry.clear_bytes) {
      return ArcDrmStatusCode::kDecryptionFailed;
    }

    // 1. Copy clear bytes verbatim
    if (entry.clear_bytes > 0) {
      out_decrypted_sample->insert(out_decrypted_sample->end(),
                                   input_sample.begin() + in_offset,
                                   input_sample.begin() + in_offset + entry.clear_bytes);
      in_offset += entry.clear_bytes;
    }

    // 2. Decrypt cipher bytes
    if (entry.cipher_bytes > 0) {
      const uint8_t* cipher_ptr = input_sample.data() + in_offset;
      size_t cipher_len = entry.cipher_bytes;

      if (scheme == ArcEncryptionScheme::kCenc) {
        size_t chunk_offset = 0;
        while (chunk_offset < cipher_len) {
          uint8_t keystream[16];
          Aes128EncryptBlock(counter, keystream, round_keys);

          size_t blk = std::min<size_t>(16, cipher_len - chunk_offset);
          for (size_t b = 0; b < blk; ++b) {
            out_decrypted_sample->push_back(cipher_ptr[chunk_offset + b] ^ keystream[b]);
          }

          Increment128Counter(counter);
          chunk_offset += blk;
        }
      } else if (scheme == ArcEncryptionScheme::kCbcs) {
        size_t chunk_offset = 0;
        uint32_t crypt_blocks = pattern.crypt_byte_block;
        uint32_t skip_blocks = pattern.skip_byte_block;
        if (crypt_blocks == 0 && skip_blocks == 0) {
          crypt_blocks = 1;
          skip_blocks = 0;
        }

        while (chunk_offset + 16 <= cipher_len) {
          for (uint32_t c = 0; c < crypt_blocks && (chunk_offset + 16 <= cipher_len); ++c) {
            uint8_t dec[16];
            Aes128DecryptBlock(cipher_ptr + chunk_offset, dec, round_keys);
            for (int b = 0; b < 16; ++b) {
              out_decrypted_sample->push_back(dec[b] ^ prev_cipher[b]);
            }
            std::memcpy(prev_cipher, cipher_ptr + chunk_offset, 16);
            chunk_offset += 16;
          }

          for (uint32_t s = 0; s < skip_blocks && (chunk_offset + 16 <= cipher_len); ++s) {
            out_decrypted_sample->insert(out_decrypted_sample->end(),
                                         cipher_ptr + chunk_offset,
                                         cipher_ptr + chunk_offset + 16);
            chunk_offset += 16;
          }
        }

        // Remaining residual bytes (<16) remain unencrypted in cbcs
        if (chunk_offset < cipher_len) {
          out_decrypted_sample->insert(out_decrypted_sample->end(),
                                       cipher_ptr + chunk_offset,
                                       cipher_ptr + cipher_len);
        }
      }

      in_offset += entry.cipher_bytes;
    }
  }

  // If there are trailing bytes beyond the subsamples, copy them verbatim
  if (in_offset < input_sample.size()) {
    out_decrypted_sample->insert(out_decrypted_sample->end(),
                                 input_sample.begin() + in_offset,
                                 input_sample.end());
  }

  re_arc_zeroize_memory(round_keys, sizeof(round_keys));
  re_arc_zeroize_memory(counter, sizeof(counter));
  re_arc_zeroize_memory(prev_cipher, sizeof(prev_cipher));
  return ArcDrmStatusCode::kSuccess;
}

}  // namespace brave
