// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_DRM_ARC_MEDIAFOUNDATION_PLAYREADY_TYPES_H_
#define BRAVE_COMPONENTS_ARC_DRM_ARC_MEDIAFOUNDATION_PLAYREADY_TYPES_H_

#include <cstdint>
#include <string>

#include "brave/components/arc/drm/arc_drm_constants.h"

namespace brave {

using ArcHResult = int32_t;
constexpr ArcHResult kArcSOk = 0;
constexpr ArcHResult kArcEUnexpected = static_cast<ArcHResult>(0x8000FFFF);
constexpr ArcHResult kArcENotImpl = static_cast<ArcHResult>(0x80004001);
constexpr ArcHResult kArcEAccessDenied = static_cast<ArcHResult>(0x80070005);
constexpr ArcHResult kArcEFail = static_cast<ArcHResult>(0x80004005);
constexpr ArcHResult kArcEInvalidArg = static_cast<ArcHResult>(0x80070057);

// Clean-Room COM Interface Declarations
struct IArcUnknown {
  virtual ArcHResult QueryInterface(const ArcMfGuid& riid, void** ppvObject) = 0;
  virtual uint32_t AddRef() = 0;
  virtual uint32_t Release() = 0;
  virtual ~IArcUnknown() = default;
};

struct IArcAsyncResult;

struct IArcAsyncCallback : public IArcUnknown {
  virtual ArcHResult GetParameters(uint32_t* pdwFlags, uint32_t* pdwQueue) = 0;
  virtual ArcHResult Invoke(IArcAsyncResult* pResult) = 0;
};

struct IArcAsyncResult : public IArcUnknown {
  virtual ArcHResult GetState(IArcUnknown** ppunkState) = 0;
  virtual ArcHResult GetStatus() = 0;
  virtual ArcHResult SetStatus(ArcHResult hrStatus) = 0;
  virtual ArcHResult GetObject(IArcUnknown** ppObject) = 0;
};

struct IArcContentEnabler : public IArcUnknown {
  virtual ArcHResult GetEnablerType(ArcMfGuid* pType) = 0;
  virtual ArcHResult GetEnableURL(wchar_t** ppwzURL, uint32_t* pcchURL, uint32_t* pdwTrustStatus) = 0;
  virtual ArcHResult GetEnableData(uint8_t** ppbData, uint32_t* pcbData) = 0;
  virtual ArcHResult MonitorEnableContent(IArcAsyncCallback* pCallback, IArcUnknown* punkState) = 0;
  virtual ArcHResult Cancel() = 0;
};

struct IArcContentProtectionManager : public IArcUnknown {
  virtual ArcHResult BeginEnableContent(IArcContentEnabler* pEnabler,
                                       IArcAsyncCallback* pCallback,
                                       IArcUnknown* punkState) = 0;
  virtual ArcHResult EndEnableContent(IArcAsyncResult* pResult) = 0;
};

struct IArcInputTrustAuthority : public IArcUnknown {
  virtual ArcHResult BindAccess(uint32_t dwAccessMask) = 0;
  virtual ArcHResult UpdateProtection(uint32_t dwProtectionLevel) = 0;
  virtual ArcHResult Reset() = 0;
};

struct IArcTrustedInput : public IArcUnknown {
  virtual ArcHResult GetInputTrustAuthority(uint32_t dwStreamID,
                                           const ArcMfGuid& riid,
                                           IArcUnknown** ppUnk) = 0;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_DRM_ARC_MEDIAFOUNDATION_PLAYREADY_TYPES_H_
