// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_DRM_ARC_DRM_CONSTANTS_H_
#define BRAVE_COMPONENTS_ARC_DRM_ARC_DRM_CONSTANTS_H_

#include <cstdint>
#include <string>

#include "brave/components/arc/arc_export.h"

namespace brave {

// Canonical KeySystem strings
ARC_EXPORT extern const char kArcWidevineKeySystem[];
ARC_EXPORT extern const char kArcPlayReadyKeySystem[];
ARC_EXPORT extern const char kArcPlayReadyHardwareKeySystem[];
ARC_EXPORT extern const char kArcClearKeySystem[];
ARC_EXPORT extern const char kArcFairPlayKeySystem[];

// ISO/IEC 23001-7 Protection System Specific Header (PSSH) UUIDs (16 bytes each)
ARC_EXPORT extern const uint8_t kWidevineSystemId[16];   // edef8ba9-79d6-4ace-a3c8-27dcd51d21ed
ARC_EXPORT extern const uint8_t kPlayReadySystemId[16];  // 9a04f079-9840-4286-ab92-e65be0885f95
ARC_EXPORT extern const uint8_t kCommonCencSystemId[16]; // 1077efec-c0b2-4d02-ace3-3c1e52e2fb4b
ARC_EXPORT extern const uint8_t kFairPlaySystemId[16];   // 94ce86fb-07ff-4f43-adb8-93d2fa968ca2

// Clean-Room MediaFoundation GUID Definitions
struct ArcMfGuid {
  uint32_t data1;
  uint16_t data2;
  uint16_t data3;
  uint8_t  data4[8];

  bool operator==(const ArcMfGuid& other) const {
    if (data1 != other.data1 || data2 != other.data2 || data3 != other.data3) {
      return false;
    }
    for (int i = 0; i < 8; ++i) {
      if (data4[i] != other.data4[i]) return false;
    }
    return true;
  }

  bool operator!=(const ArcMfGuid& other) const {
    return !(*this == other);
  }
};

ARC_EXPORT extern const ArcMfGuid kMfEnableTypeHttpUrlLicenseAcquisition;
ARC_EXPORT extern const ArcMfGuid kMfEnableTypeIndividualization;
ARC_EXPORT extern const ArcMfGuid kIidMfContentProtectionManager;
ARC_EXPORT extern const ArcMfGuid kIidMfContentEnabler;
ARC_EXPORT extern const ArcMfGuid kIidMfTrustedInput;
ARC_EXPORT extern const ArcMfGuid kIidMfInputTrustAuthority;
ARC_EXPORT extern const ArcMfGuid kIidMfMediaEventGenerator;

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_DRM_ARC_DRM_CONSTANTS_H_
