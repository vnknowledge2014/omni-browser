// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_DRM_ARC_WIDEVINE_CDM_ADAPTER_H_
#define BRAVE_COMPONENTS_ARC_DRM_ARC_WIDEVINE_CDM_ADAPTER_H_

#include <map>
#include <memory>
#include <string>
#include <vector>

#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/drm/arc_drm_types.h"
#include "brave/components/arc/drm/arc_sample_decryptor.h"
#include "brave/components/arc/drm/arc_widevine_vmp_authenticator.h"

namespace brave {

class ARC_EXPORT ArcWidevineCdmAdapter {
 public:
  ArcWidevineCdmAdapter();
  ~ArcWidevineCdmAdapter();

  ArcDrmStatusCode Initialize(const ArcDrmKeyPolicy& policy,
                             std::unique_ptr<ArcWidevineVmpAuthenticator> vmp_auth);

  // EME Session Lifecycle
  ArcDrmStatusCode CreateSessionAndGenerateRequest(
      ArcCdmSessionType session_type,
      const std::string& init_data_type,
      const std::vector<uint8_t>& init_data,
      std::string* out_session_id,
      std::vector<uint8_t>* out_message,
      ArcCdmMessageType* out_message_type);

  ArcDrmStatusCode UpdateSession(const std::string& session_id,
                                const std::vector<uint8_t>& response);

  ArcDrmStatusCode CloseSession(const std::string& session_id);
  ArcDrmStatusCode RemoveSession(const std::string& session_id);
  ArcDrmStatusCode LoadSession(const std::string& session_id);

  ArcDrmStatusCode GetStatusForPolicy(ArcHdcpVersion min_hdcp_version,
                                     ArcCdmKeyStatus* out_status);

  // Sample Decryption
  ArcDrmStatusCode DecryptSample(const std::string& session_id,
                                const ArcDrmSampleBuffer& sample,
                                std::vector<uint8_t>* out_decrypted);

  // Query session state
  ArcCdmSessionState GetSessionState(const std::string& session_id) const;
  const std::vector<ArcDecryptionKey>* GetSessionKeys(const std::string& session_id) const;
  ArcWidevineVmpAuthenticator* vmp_authenticator() const { return vmp_auth_.get(); }
  ArcPlayReadySecurityLevel active_security_level() const { return active_security_level_; }

 private:
  struct SessionRecord {
    std::string session_id;
    ArcCdmSessionType type{ArcCdmSessionType::kTemporary};
    ArcCdmSessionState state{ArcCdmSessionState::kUninitialized};
    std::vector<uint8_t> kid;
    std::vector<ArcDecryptionKey> loaded_keys;
    base::Time expiration;
  };

  ArcDrmKeyPolicy policy_;
  std::unique_ptr<ArcWidevineVmpAuthenticator> vmp_auth_;
  ArcPlayReadySecurityLevel active_security_level_{ArcPlayReadySecurityLevel::kSL2000};
  std::map<std::string, SessionRecord> active_sessions_;
  uint64_t session_counter_{0};
  ArcSampleDecryptor sample_decryptor_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_DRM_ARC_WIDEVINE_CDM_ADAPTER_H_
