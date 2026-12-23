// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/easels/arc_live_capture.h"

namespace brave {

ArcLiveCapture::ArcLiveCapture(const LiveCaptureRecord& record)
    : record_(record) {}

ArcLiveCapture::~ArcLiveCapture() = default;

}  // namespace brave
