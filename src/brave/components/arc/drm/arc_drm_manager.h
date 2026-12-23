// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_DRM_ARC_DRM_MANAGER_H_
#define BRAVE_COMPONENTS_ARC_DRM_ARC_DRM_MANAGER_H_

#include <memory>
#include <string>

#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/drm/arc_drm_types.h"
#include "brave/components/arc/drm/arc_mediafoundation_playready_cdm.h"
#include "brave/components/arc/drm/arc_widevine_cdm_adapter.h"

namespace brave {

class ARC_EXPORT ArcDrmManager {
 public:
  ArcDrmManager();
  ~ArcDrmManager();

  // Queries platform key system support
  static bool IsKeySystemSupported(ArcKeySystem key_system);
  static ArcKeySystem ParseKeySystemString(const std::string& key_system_str);

  // Instantiates platform CDMs
  std::unique_ptr<ArcWidevineCdmAdapter> CreateWidevineAdapter(const ArcDrmKeyPolicy& policy);
  std::unique_ptr<ArcMediaFoundationPlayReadyCdm> CreatePlayReadyCdm(
      ArcPlayReadySecurityLevel requested_level,
      ArcHdcpVersion required_hdcp,
      bool allow_software_fallback = true);

  // Status and device capability queries
  bool HasHardwareTee() const { return has_hardware_tee_; }
  void SetHardwareTeeForTesting(bool supported) { has_hardware_tee_ = supported; }

  ArcHdcpVersion MaxHdcpVersion() const { return max_hdcp_version_; }
  void SetMaxHdcpVersionForTesting(ArcHdcpVersion version) { max_hdcp_version_ = version; }

 private:
  bool has_hardware_tee_ = true;
  ArcHdcpVersion max_hdcp_version_ = ArcHdcpVersion::kHdcp2_2;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_DRM_ARC_DRM_MANAGER_H_
