// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/drm/arc_drm_constants.h"

namespace brave {

// Canonical KeySystem strings
const char kArcWidevineKeySystem[] = "com.widevine.alpha";
const char kArcPlayReadyKeySystem[] = "com.microsoft.playready.recommendation";
const char kArcPlayReadyHardwareKeySystem[] = "com.microsoft.playready.recommendation.hardware";
const char kArcClearKeySystem[] = "org.w3.clearkey";
const char kArcFairPlayKeySystem[] = "com.apple.fps";

// ISO/IEC 23001-7 PSSH UUIDs
// Widevine: edef8ba9-79d6-4ace-a3c8-27dcd51d21ed
const uint8_t kWidevineSystemId[16] = {
    0xED, 0xEF, 0x8B, 0xA9, 0x79, 0xD6, 0x4A, 0xCE,
    0xA3, 0xC8, 0x27, 0xDC, 0xD5, 0x1D, 0x21, 0xED
};

// PlayReady: 9a04f079-9840-4286-ab92-e65be0885f95
const uint8_t kPlayReadySystemId[16] = {
    0x9A, 0x04, 0xF0, 0x79, 0x98, 0x40, 0x42, 0x86,
    0xAB, 0x92, 0xE6, 0x5B, 0xE0, 0x88, 0x5F, 0x95
};

// Common CENC: 1077efec-c0b2-4d02-ace3-3c1e52e2fb4b
const uint8_t kCommonCencSystemId[16] = {
    0x10, 0x77, 0xEF, 0xEC, 0xC0, 0xB2, 0x4D, 0x02,
    0xAC, 0xE3, 0x3C, 0x1E, 0x52, 0xE2, 0xFB, 0x4B
};

// FairPlay: 94ce86fb-07ff-4f43-adb8-93d2fa968ca2
const uint8_t kFairPlaySystemId[16] = {
    0x94, 0xCE, 0x86, 0xFB, 0x07, 0xFF, 0x4F, 0x43,
    0xAD, 0xB8, 0x93, 0xD2, 0xFA, 0x96, 0x8C, 0xA2
};

// MediaFoundation Clean-Room GUID definitions
// MF_ENABLE_TYPE_HTTP_URL_LICENSE_ACQUISITION: {66F0F6AF-8692-49F1-8B69-A195F779262B}
const ArcMfGuid kMfEnableTypeHttpUrlLicenseAcquisition = {
    0x66F0F6AF, 0x8692, 0x49F1, {0x8B, 0x69, 0xA1, 0x95, 0xF7, 0x79, 0x26, 0x2B}
};

// MF_ENABLE_TYPE_INDIVIDUALIZATION: {E73403DC-E162-4EEB-943E-1627C4E137F0}
const ArcMfGuid kMfEnableTypeIndividualization = {
    0xE73403DC, 0xE162, 0x4EEB, {0x94, 0x3E, 0x16, 0x27, 0xC4, 0xE1, 0x37, 0xF0}
};

// IID_IMFContentProtectionManager: {ACF92459-6A61-42BD-B57C-B43E51203CB0}
const ArcMfGuid kIidMfContentProtectionManager = {
    0xACF92459, 0x6A61, 0x42BD, {0xB5, 0x7C, 0xB4, 0x3E, 0x51, 0x20, 0x3C, 0xB0}
};

// IID_IMFContentEnabler: {D3C4FF36-5BAC-497E-BC83-26D160A6528E}
const ArcMfGuid kIidMfContentEnabler = {
    0xD3C4FF36, 0x5BAC, 0x497E, {0xBC, 0x83, 0x26, 0xD1, 0x60, 0xA6, 0x52, 0x8E}
};

// IID_IMFTrustedInput: {D83424CA-66D5-4F62-BEAC-3D864C6E9762}
const ArcMfGuid kIidMfTrustedInput = {
    0xD83424CA, 0x66D5, 0x4F62, {0xBE, 0xAC, 0x3D, 0x86, 0x4C, 0x6E, 0x97, 0x62}
};

// IID_IMFInputTrustAuthority: {D19AE30A-7AE7-43E1-B0E3-4E8019E37F5A}
const ArcMfGuid kIidMfInputTrustAuthority = {
    0xD19AE30A, 0x7AE7, 0x43E1, {0xB0, 0xE3, 0x4E, 0x80, 0x19, 0xE3, 0x7F, 0x5A}
};

// IID_IMFMediaEventGenerator: {2CD002F0-7ECA-4762-BFB5-77B61C6CE3CD}
const ArcMfGuid kIidMfMediaEventGenerator = {
    0x2CD002F0, 0x7ECA, 0x4762, {0xBF, 0xB5, 0x77, 0xB6, 0x1C, 0x6C, 0xE3, 0xCD}
};

}  // namespace brave
