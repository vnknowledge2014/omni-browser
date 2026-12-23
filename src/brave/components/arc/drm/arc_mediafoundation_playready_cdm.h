// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_DRM_ARC_MEDIAFOUNDATION_PLAYREADY_CDM_H_
#define BRAVE_COMPONENTS_ARC_DRM_ARC_MEDIAFOUNDATION_PLAYREADY_CDM_H_

#include <memory>
#include <string>
#include <vector>

#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/drm/arc_drm_types.h"
#include "brave/components/arc/drm/arc_mediafoundation_playready_types.h"
#include "brave/components/arc/drm/arc_sample_decryptor.h"

namespace brave {

class ARC_EXPORT ArcMediaFoundationPlayReadyCdm {
 public:
  ArcMediaFoundationPlayReadyCdm();
  ~ArcMediaFoundationPlayReadyCdm();

  // Initialization and hardware DRM negotiation
  ArcDrmStatusCode Initialize(ArcPlayReadySecurityLevel requested_level,
                             ArcHdcpVersion required_hdcp,
                             bool allow_software_fallback = true);

  // EME Session Lifecycle
  ArcDrmStatusCode CreateSessionAndGenerateRequest(
      ArcCdmSessionType session_type,
      const std::vector<uint8_t>& init_data,
      std::string* out_session_id,
      std::vector<uint8_t>* out_challenge);

  ArcDrmStatusCode UpdateSession(const std::string& session_id,
                                const std::vector<uint8_t>& response);

  ArcDrmStatusCode CloseSession(const std::string& session_id);

  // Sample Decryption
  ArcDrmStatusCode DecryptSample(const std::string& session_id,
                                const ArcDrmSampleBuffer& sample,
                                std::vector<uint8_t>* out_decrypted);

  // Policy and capability evaluation
  bool NegotiateSecurityLevel(ArcPlayReadySecurityLevel requested_level,
                              bool has_hardware_tee,
                              bool has_hdcp_2_2,
                              ArcPlayReadySecurityLevel* out_granted_level);

  ArcPlayReadySecurityLevel current_security_level() const { return current_security_level_; }
  ArcHdcpVersion current_hdcp_version() const { return current_hdcp_version_; }
  ArcCdmSessionState session_state() const { return session_state_; }
  const std::vector<ArcDecryptionKey>& loaded_keys() const { return loaded_keys_; }

  // MediaFoundation COM interface binding for test verification
  void SetProtectionManagerForTesting(std::shared_ptr<IArcContentProtectionManager> manager);

 private:
  ArcPlayReadySecurityLevel current_security_level_{ArcPlayReadySecurityLevel::kSL2000};
  ArcHdcpVersion current_hdcp_version_{ArcHdcpVersion::kNone};
  bool allow_software_fallback_{true};
  ArcCdmSessionState session_state_{ArcCdmSessionState::kUninitialized};
  std::string active_session_id_;
  std::vector<uint8_t> active_kid_;
  std::vector<ArcDecryptionKey> loaded_keys_;
  std::shared_ptr<IArcContentProtectionManager> protection_manager_;
  uint64_t session_counter_{0};
  ArcSampleDecryptor sample_decryptor_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_DRM_ARC_MEDIAFOUNDATION_PLAYREADY_CDM_H_
