// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/drm/arc_widevine_cdm_adapter.h"

#include <cstring>
#include "brave/components/arc/drm/arc_drm_constants.h"

namespace brave {

ArcWidevineCdmAdapter::ArcWidevineCdmAdapter() = default;
ArcWidevineCdmAdapter::~ArcWidevineCdmAdapter() = default;

ArcDrmStatusCode ArcWidevineCdmAdapter::Initialize(
    const ArcDrmKeyPolicy& policy,
    std::unique_ptr<ArcWidevineVmpAuthenticator> vmp_auth) {
  policy_ = policy;
  vmp_auth_ = std::move(vmp_auth);

  if (policy_.require_vmp && (!vmp_auth_ || !vmp_auth_->is_vmp_attested())) {
    if (!policy_.allow_software_fallback) {
      return ArcDrmStatusCode::kVmpAttestationFailed;
    }
  }

  if (vmp_auth_ && vmp_auth_->is_vmp_attested()) {
    active_security_level_ = ArcPlayReadySecurityLevel::kSL3000;
  } else {
    active_security_level_ = ArcPlayReadySecurityLevel::kSL2000;
  }

  return ArcDrmStatusCode::kSuccess;
}

ArcDrmStatusCode ArcWidevineCdmAdapter::CreateSessionAndGenerateRequest(
    ArcCdmSessionType session_type,
    const std::string& /*init_data_type*/,
    const std::vector<uint8_t>& init_data,
    std::string* out_session_id,
    std::vector<uint8_t>* out_message,
    ArcCdmMessageType* out_message_type) {
  if (!out_session_id || !out_message || !out_message_type) {
    return ArcDrmStatusCode::kTypeError;
  }

  if (init_data.empty()) {
    return ArcDrmStatusCode::kNotSupportedError;
  }

  std::vector<uint8_t> extracted_kid;

  // ISO/IEC 23001-7 PSSH parser
  if (init_data.size() >= 32 &&
      init_data[4] == 'p' && init_data[5] == 's' &&
      init_data[6] == 's' && init_data[7] == 'h') {
    uint8_t version = init_data[8];
    // Check Widevine System ID
    if (std::memcmp(&init_data[12], kWidevineSystemId, 16) == 0) {
      if (version == 1 && init_data.size() >= 48) {
        // Version 1 has 4-byte KID count at offset 28 followed by KIDs
        extracted_kid.assign(init_data.begin() + 32, init_data.begin() + 48);
      } else if (init_data.size() >= 48) {
        // Version 0 or payload: extract from data box
        extracted_kid.assign(init_data.begin() + 32, init_data.begin() + 48);
      }
    }
  }

  if (extracted_kid.empty()) {
    // Fallback: direct KID in init_data
    size_t kid_size = std::min<size_t>(16, init_data.size());
    extracted_kid.assign(init_data.begin(), init_data.begin() + kid_size);
  }

  std::string session_id = "wv_session_" + std::to_string(++session_counter_);
  *out_session_id = session_id;

  SessionRecord record;
  record.session_id = session_id;
  record.type = session_type;
  record.state = ArcCdmSessionState::kWaitingForKey;
  record.kid = extracted_kid;
  record.expiration = base::Time::Now() + base::Days(30);

  active_sessions_[session_id] = std::move(record);

  // Synthesize Widevine EME License Challenge
  out_message->clear();
  const char prefix[] = "WV_CHALLENGE:";
  out_message->insert(out_message->end(), prefix, prefix + sizeof(prefix) - 1);
  out_message->insert(out_message->end(), session_id.begin(), session_id.end());
  out_message->push_back(':');
  out_message->insert(out_message->end(), extracted_kid.begin(), extracted_kid.end());

  if (vmp_auth_ && vmp_auth_->is_vmp_attested()) {
    const char vmp_tag[] = ":VMP_ATTESTED";
    out_message->insert(out_message->end(), vmp_tag, vmp_tag + sizeof(vmp_tag) - 1);
  }

  *out_message_type = ArcCdmMessageType::kLicenseRequest;
  return ArcDrmStatusCode::kSuccess;
}

ArcDrmStatusCode ArcWidevineCdmAdapter::UpdateSession(
    const std::string& session_id,
    const std::vector<uint8_t>& response) {
  auto it = active_sessions_.find(session_id);
  if (it == active_sessions_.end()) {
    return ArcDrmStatusCode::kInvalidStateError;
  }

  SessionRecord& session = it->second;
  if (session.state != ArcCdmSessionState::kWaitingForKey &&
      session.state != ArcCdmSessionState::kKeyUsable) {
    return ArcDrmStatusCode::kInvalidStateError;
  }

  if (response.empty()) {
    session.state = ArcCdmSessionState::kError;
    return ArcDrmStatusCode::kSignatureVerificationFailed;
  }

  auto upsert_key = [&session](ArcDecryptionKey&& dec_key) {
    for (auto& existing : session.loaded_keys) {
      if (existing.kid == dec_key.kid) {
        existing = std::move(dec_key);
        return;
      }
    }
    session.loaded_keys.push_back(std::move(dec_key));
  };

  // Parse license response
  // Check for binary LIC format: [ 'L', 'I', 'C', version, key_count_hi, key_count_lo, ... ]
  if (response.size() >= 3 && response[0] == 'L' && response[1] == 'I' && response[2] == 'C') {
    if (response.size() < 6) {
      session.state = ArcCdmSessionState::kError;
      return ArcDrmStatusCode::kSignatureVerificationFailed;
    }
    uint16_t key_count = (static_cast<uint16_t>(response[4]) << 8) | response[5];
    size_t trailer_offset = 6 + static_cast<size_t>(key_count) * 33;
    if (key_count == 0 || trailer_offset > response.size()) {
      session.state = ArcCdmSessionState::kError;
      return ArcDrmStatusCode::kSignatureVerificationFailed;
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
    for (uint16_t k = 0; k < key_count; ++k) {
      ArcDecryptionKey dec_key;
      dec_key.kid.assign(response.begin() + offset, response.begin() + offset + 16);
      dec_key.key.assign(response.begin() + offset + 16, response.begin() + offset + 32);
      dec_key.status = static_cast<ArcCdmKeyStatus>(response[offset + 32]);
      dec_key.expiration = license_expiration;
      upsert_key(std::move(dec_key));
      offset += 33;
    }
    session.expiration = license_expiration;
  } else {
    // Raw key payload format: 16-byte key or KID+Key
    ArcDecryptionKey dec_key;
    dec_key.kid = session.kid;
    if (response.size() >= 32) {
      dec_key.kid.assign(response.begin(), response.begin() + 16);
      dec_key.key.assign(response.begin() + 16, response.begin() + 32);
    } else {
      dec_key.key = response;
      if (dec_key.key.size() < 16) {
        dec_key.key.resize(16, 0);
      }
    }
    dec_key.status = ArcCdmKeyStatus::kUsable;
    dec_key.expiration = base::Time::Now() + base::Days(30);
    upsert_key(std::move(dec_key));
  }

  session.state = ArcCdmSessionState::kKeyUsable;
  return ArcDrmStatusCode::kSuccess;
}

ArcDrmStatusCode ArcWidevineCdmAdapter::CloseSession(const std::string& session_id) {
  auto it = active_sessions_.find(session_id);
  if (it == active_sessions_.end()) {
    return ArcDrmStatusCode::kInvalidStateError;
  }
  it->second.state = ArcCdmSessionState::kClosed;
  it->second.loaded_keys.clear();
  return ArcDrmStatusCode::kSuccess;
}

ArcDrmStatusCode ArcWidevineCdmAdapter::RemoveSession(const std::string& session_id) {
  auto it = active_sessions_.find(session_id);
  if (it == active_sessions_.end()) {
    return ArcDrmStatusCode::kInvalidStateError;
  }
  active_sessions_.erase(it);
  return ArcDrmStatusCode::kSuccess;
}

ArcDrmStatusCode ArcWidevineCdmAdapter::LoadSession(const std::string& session_id) {
  auto it = active_sessions_.find(session_id);
  if (it == active_sessions_.end()) {
    return ArcDrmStatusCode::kInvalidStateError;
  }
  it->second.state = ArcCdmSessionState::kKeyUsable;
  return ArcDrmStatusCode::kSuccess;
}

ArcDrmStatusCode ArcWidevineCdmAdapter::GetStatusForPolicy(
    ArcHdcpVersion min_hdcp_version,
    ArcCdmKeyStatus* out_status) {
  if (!out_status) {
    return ArcDrmStatusCode::kTypeError;
  }

  if (min_hdcp_version > ArcHdcpVersion::kHdcp1_4 &&
      active_security_level_ != ArcPlayReadySecurityLevel::kSL3000) {
    *out_status = ArcCdmKeyStatus::kOutputRestricted;
    return ArcDrmStatusCode::kHdcpLevelInsufficient;
  }

  *out_status = ArcCdmKeyStatus::kUsable;
  return ArcDrmStatusCode::kSuccess;
}

ArcDrmStatusCode ArcWidevineCdmAdapter::DecryptSample(
    const std::string& session_id,
    const ArcDrmSampleBuffer& sample,
    std::vector<uint8_t>* out_decrypted) {
  auto it = active_sessions_.find(session_id);
  if (it == active_sessions_.end() || it->second.state != ArcCdmSessionState::kKeyUsable) {
    return ArcDrmStatusCode::kInvalidStateError;
  }

  const SessionRecord& session = it->second;
  if (session.loaded_keys.empty()) {
    return ArcDrmStatusCode::kDecryptionFailed;
  }

  // Find key matching KID or use first usable unexpired key
  const base::Time now = base::Time::Now();
  const ArcDecryptionKey* target_key = nullptr;
  bool saw_output_restricted = false;

  for (const auto& k : session.loaded_keys) {
    if (sample.key_id.empty() || k.kid == sample.key_id) {
      const bool unexpired = k.expiration.is_null() || k.expiration > now;
      if (k.status == ArcCdmKeyStatus::kUsable && unexpired) {
        target_key = &k;
        break;
      }
      if (k.status == ArcCdmKeyStatus::kOutputRestricted && unexpired) {
        saw_output_restricted = true;
      }
    }
  }

  if (!target_key) {
    return saw_output_restricted ? ArcDrmStatusCode::kHdcpLevelInsufficient
                                 : ArcDrmStatusCode::kDecryptionFailed;
  }

  return sample_decryptor_.DecryptSample(
      sample.scheme, target_key->key, sample.iv, sample.data,
      sample.subsamples, sample.pattern, out_decrypted);
}

ArcCdmSessionState ArcWidevineCdmAdapter::GetSessionState(const std::string& session_id) const {
  auto it = active_sessions_.find(session_id);
  if (it != active_sessions_.end()) {
    return it->second.state;
  }
  return ArcCdmSessionState::kUninitialized;
}

const std::vector<ArcDecryptionKey>* ArcWidevineCdmAdapter::GetSessionKeys(const std::string& session_id) const {
  auto it = active_sessions_.find(session_id);
  if (it != active_sessions_.end()) {
    return &it->second.loaded_keys;
  }
  return nullptr;
}

}  // namespace brave
