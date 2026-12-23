// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/model/arc_tab_item.h"

namespace brave {

ArcTabItem::ArcTabItem(const std::string& item_id,
                       const std::string& space_id,
                       const std::string& profile_id,
                       ArcTabType type,
                       const GURL& url,
                       const std::string& title)
    : id_(item_id),
      space_id_(space_id),
      profile_id_(profile_id),
      type_(type),
      url_(url),
      title_(title),
      time_last_active_(base::Time::Now()),
      created_at_(base::Time::Now()) {}

ArcTabItem::~ArcTabItem() = default;

void ArcTabItem::SetWebContents(content::WebContents* contents) {
  web_contents_ = contents;
}

}  // namespace brave
