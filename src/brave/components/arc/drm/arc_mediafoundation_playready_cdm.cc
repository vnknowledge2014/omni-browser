// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/drm/arc_mediafoundation_playready_cdm.h"

#include <algorithm>
#include <atomic>
#include <cstring>
#include <utility>

#include "brave/components/arc/drm/arc_drm_constants.h"

namespace brave {
namespace {

// Clean-Room COM-refcounted IArcContentEnabler carrying kPlayReadySystemId + init_data
// for IArcContentProtectionManager::BeginEnableContent hardware PMP negotiation.
class ArcPlayReadyContentEnabler final : public IArcContentEnabler {
 public:
  explicit ArcPlayReadyContentEnabler(const std::vector<uint8_t>& init_data) {
    enable_data_.reserve(sizeof(kPlayReadySystemId) + init_data.size());
    enable_data_.insert(enable_data_.end(),
                        kPlayReadySystemId,
                        kPlayReadySystemId + sizeof(kPlayReadySystemId));
    enable_data_.insert(enable_data_.end(), init_data.begin(), init_data.end());
  }

  ~ArcPlayReadyContentEnabler() override = default;

  ArcHResult QueryInterface(const ArcMfGuid& riid, void** ppvObject) override {
    if (!ppvObject) {
      return kArcEInvalidArg;
    }
    if (riid == kIidMfContentEnabler) {
      *ppvObject = static_cast<IArcContentEnabler*>(this);
      AddRef();
      return kArcSOk;
    }
    *ppvObject = nullptr;
    return kArcENotImpl;
  }

  uint32_t AddRef() override {
    return ref_count_.fetch_add(1, std::memory_order_relaxed) + 1;
  }

  uint32_t Release() override {
    const uint32_t remaining = ref_count_.fetch_sub(1, std::memory_order_acq_rel) - 1;
    if (remaining == 0) {
      delete this;
    }
    return remaining;
  }

  ArcHResult GetEnablerType(ArcMfGuid* pType) override {
    if (!pType) {
      return kArcEInvalidArg;
    }
    *pType = kMfEnableTypeHttpUrlLicenseAcquisition;
    return kArcSOk;
  }

  ArcHResult GetEnableURL(wchar_t** ppwzURL,
                          uint32_t* pcchURL,
                          uint32_t* pdwTrustStatus) override {
    if (ppwzURL) {
      *ppwzURL = nullptr;
    }
    if (pcchURL) {
      *pcchURL = 0;
    }
    if (pdwTrustStatus) {
      *pdwTrustStatus = 0;
    }
    return kArcSOk;
  }

  ArcHResult GetEnableData(uint8_t** ppbData, uint32_t* pcbData) override {
    if (!ppbData || !pcbData) {
      return kArcEInvalidArg;
    }
    *ppbData = enable_data_.empty() ? nullptr : enable_data_.data();
    *pcbData = static_cast<uint32_t>(enable_data_.size());
    return kArcSOk;
  }

  ArcHResult MonitorEnableContent(IArcAsyncCallback* /*pCallback*/,
                                  IArcUnknown* /*punkState*/) override {
    return kArcSOk;
  }

  ArcHResult Cancel() override { return kArcSOk; }

 private:
  std::atomic<uint32_t> ref_count_{1};
  std::vector<uint8_t> enable_data_;
};

}  // namespace

ArcMediaFoundationPlayReadyCdm::ArcMediaFoundationPlayReadyCdm() = default;
ArcMediaFoundationPlayReadyCdm::~ArcMediaFoundationPlayReadyCdm() = default;

ArcDrmStatusCode ArcMediaFoundationPlayReadyCdm::Initialize(
    ArcPlayReadySecurityLevel requested_level,
    ArcHdcpVersion required_hdcp,
    bool allow_software_fallback) {
  current_security_level_ = requested_level;
  current_hdcp_version_ = required_hdcp;
  allow_software_fallback_ = allow_software_fallback;
  session_state_ = ArcCdmSessionState::kUninitialized;
  loaded_keys_.clear();
  return ArcDrmStatusCode::kSuccess;
}

bool ArcMediaFoundationPlayReadyCdm::NegotiateSecurityLevel(
    ArcPlayReadySecurityLevel requested_level,
    bool has_hardware_tee,
    bool has_hdcp_2_2,
    ArcPlayReadySecurityLevel* out_granted_level) {
  if (!out_granted_level) {
    return false;
  }

  if (requested_level == ArcPlayReadySecurityLevel::kSL3000) {
    if (has_hardware_tee && has_hdcp_2_2) {
      *out_granted_level = ArcPlayReadySecurityLevel::kSL3000;
      current_security_level_ = ArcPlayReadySecurityLevel::kSL3000;
      return true;
    }
    if (allow_software_fallback_) {
      *out_granted_level = ArcPlayReadySecurityLevel::kSL2000;
      current_security_level_ = ArcPlayReadySecurityLevel::kSL2000;
      return true;
    }
    return false;
  }

  *out_granted_level = ArcPlayReadySecurityLevel::kSL2000;
  current_security_level_ = ArcPlayReadySecurityLevel::kSL2000;
  return true;
}

ArcDrmStatusCode ArcMediaFoundationPlayReadyCdm::CreateSessionAndGenerateRequest(
    ArcCdmSessionType /*session_type*/,
    const std::vector<uint8_t>& init_data,
    std::string* out_session_id,
    std::vector<uint8_t>* out_challenge) {
  if (!out_session_id || !out_challenge) {
    return ArcDrmStatusCode::kTypeError;
  }

  if (init_data.empty()) {
    return ArcDrmStatusCode::kNotSupportedError;
  }

  if (protection_manager_) {
    auto* enabler = new ArcPlayReadyContentEnabler(init_data);
    ArcHResult hr = protection_manager_->BeginEnableContent(enabler, nullptr, nullptr);
    enabler->Release();
    if (hr < 0) {
      session_state_ = ArcCdmSessionState::kError;
      return ArcDrmStatusCode::kHardwareContextReset;
    }
  }

  // Parse PlayReady PSSH box or WRMHEADER
  active_kid_.clear();
  loaded_keys_.clear();
  if (init_data.size() >= 32 &&
      init_data[4] == 'p' && init_data[5] == 's' &&
      init_data[6] == 's' && init_data[7] == 'h') {
    if (std::memcmp(&init_data[12], kPlayReadySystemId, 16) == 0) {
      if (init_data.size() >= 48) {
        active_kid_.assign(init_data.begin() + 32, init_data.begin() + 48);
      }
    }
  }

  if (active_kid_.empty()) {
    size_t kid_size = std::min<size_t>(16, init_data.size());
    active_kid_.assign(init_data.begin(), init_data.begin() + kid_size);
  }

  active_session_id_ = "pr_session_" + std::to_string(++session_counter_);
  *out_session_id = active_session_id_;

  // Synthesize PlayReady Challenge payload
  out_challenge->clear();
  const char prefix[] = "PR_CHALLENGE:";
  out_challenge->insert(out_challenge->end(), prefix, prefix + sizeof(prefix) - 1);
  out_challenge->insert(out_challenge->end(), active_session_id_.begin(), active_session_id_.end());
  out_challenge->push_back(':');
  out_challenge->insert(out_challenge->end(), active_kid_.begin(), active_kid_.end());

  if (current_security_level_ == ArcPlayReadySecurityLevel::kSL3000) {
    const char sl3000_tag[] = ":SL3000_HARDWARE_TEE";
    out_challenge->insert(out_challenge->end(), sl3000_tag, sl3000_tag + sizeof(sl3000_tag) - 1);
  } else {
    const char sl2000_tag[] = ":SL2000_SOFTWARE";
    out_challenge->insert(out_challenge->end(), sl2000_tag, sl2000_tag + sizeof(sl2000_tag) - 1);
  }

  session_state_ = ArcCdmSessionState::kWaitingForKey;
  return ArcDrmStatusCode::kSuccess;
}

ArcDrmStatusCode ArcMediaFoundationPlayReadyCdm::UpdateSession(
    const std::string& session_id,
    const std::vector<uint8_t>& response) {
  if (session_id != active_session_id_ ||
      (session_state_ != ArcCdmSessionState::kWaitingForKey &&
       session_state_ != ArcCdmSessionState::kKeyUsable)) {
    return ArcDrmStatusCode::kInvalidStateError;
  }

  if (response.empty()) {
    session_state_ = ArcCdmSessionState::kError;
    return ArcDrmStatusCode::kSignatureVerificationFailed;
  }

  auto upsert_key = [this](ArcDecryptionKey&& dec_key) {
    for (auto& existing : loaded_keys_) {
      if (existing.kid == dec_key.kid) {
        existing = std::move(dec_key);
        return;
      }
    }
    loaded_keys_.push_back(std::move(dec_key));
  };

  // Check for LIC response format
  if (response.size() >= 3 && response[0] == 'L' && response[1] == 'I' && response[2] == 'C') {
    if (response.size() < 6) {
      session_state_ = ArcCdmSessionState::kError;
      return ArcDrmStatusCode::kSignatureVerificationFailed;
    }
    uint16_t key_count = (static_cast<uint16_t>(response[4]) << 8) | response[5];
    size_t trailer_offset = 6 + static_cast<size_t>(key_count) * 33;
    if (key_count == 0 || trailer_offset > response.size()) {
      session_state_ = ArcCdmSessionState::kError;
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
  } else {
    ArcDecryptionKey dec_key;
    dec_key.kid = active_kid_;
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

  session_state_ = ArcCdmSessionState::kKeyUsable;
  return ArcDrmStatusCode::kSuccess;
}

ArcDrmStatusCode ArcMediaFoundationPlayReadyCdm::CloseSession(const std::string& session_id) {
  if (session_id != active_session_id_) {
    return ArcDrmStatusCode::kInvalidStateError;
  }
  session_state_ = ArcCdmSessionState::kClosed;
  loaded_keys_.clear();
  return ArcDrmStatusCode::kSuccess;
}

ArcDrmStatusCode ArcMediaFoundationPlayReadyCdm::DecryptSample(
    const std::string& session_id,
    const ArcDrmSampleBuffer& sample,
    std::vector<uint8_t>* out_decrypted) {
  if (session_id != active_session_id_ || session_state_ != ArcCdmSessionState::kKeyUsable) {
    return ArcDrmStatusCode::kInvalidStateError;
  }

  if (loaded_keys_.empty()) {
    return ArcDrmStatusCode::kDecryptionFailed;
  }

  const base::Time now = base::Time::Now();
  const ArcDecryptionKey* target_key = nullptr;
  bool saw_output_restricted = false;

  for (const auto& k : loaded_keys_) {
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

void ArcMediaFoundationPlayReadyCdm::SetProtectionManagerForTesting(
    std::shared_ptr<IArcContentProtectionManager> manager) {
  protection_manager_ = std::move(manager);
}

}  // namespace brave
