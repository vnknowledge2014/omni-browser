// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/model/arc_tab_user_data.h"

#include <memory>

#include "content/public/browser/web_contents.h"

namespace brave {

const char ArcTabUserData::kUserDataKey[] = "re_arc_tab_user_data";

ArcTabUserData::ArcTabUserData(const std::string& tab_id,
                               const std::string& space_id,
                               ArcTabType type)
    : tab_id_(tab_id), space_id_(space_id), type_(type) {}

ArcTabUserData::~ArcTabUserData() = default;

// static
ArcTabUserData* ArcTabUserData::FromWebContents(
    content::WebContents* contents) {
  if (!contents) {
    return nullptr;
  }
  return static_cast<ArcTabUserData*>(contents->GetUserData(kUserDataKey));
}

// static
const ArcTabUserData* ArcTabUserData::FromWebContents(
    const content::WebContents* contents) {
  if (!contents) {
    return nullptr;
  }
  return static_cast<const ArcTabUserData*>(contents->GetUserData(kUserDataKey));
}

// static
void ArcTabUserData::Attach(content::WebContents* contents,
                            const std::string& tab_id,
                            const std::string& space_id,
                            ArcTabType type) {
  if (!contents) {
    return;
  }
  contents->SetUserData(
      kUserDataKey, std::make_unique<ArcTabUserData>(tab_id, space_id, type));
}

}  // namespace brave
