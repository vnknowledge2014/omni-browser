// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_MODEL_ARC_TAB_USER_DATA_H_
#define BRAVE_COMPONENTS_ARC_MODEL_ARC_TAB_USER_DATA_H_

#include <string>

#include "base/supports_user_data.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/model/arc_tab_item.h"

namespace content {
class WebContents;
}

namespace brave {

// Attaches Re-Arc identity and Space affiliation directly to a Chromium
// content::WebContents instance via base::SupportsUserData.
class ARC_EXPORT ArcTabUserData : public base::SupportsUserData::Data {
 public:
  static const char kUserDataKey[];

  ArcTabUserData(const std::string& tab_id,
                 const std::string& space_id,
                 ArcTabType type);
  ~ArcTabUserData() override;

  static ArcTabUserData* FromWebContents(content::WebContents* contents);
  static const ArcTabUserData* FromWebContents(
      const content::WebContents* contents);

  static void Attach(content::WebContents* contents,
                     const std::string& tab_id,
                     const std::string& space_id,
                     ArcTabType type);

  const std::string& tab_id() const { return tab_id_; }
  const std::string& space_id() const { return space_id_; }
  void set_space_id(const std::string& space_id) { space_id_ = space_id; }

  ArcTabType type() const { return type_; }
  void set_type(ArcTabType type) { type_ = type; }

 private:
  std::string tab_id_;
  std::string space_id_;
  ArcTabType type_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_MODEL_ARC_TAB_USER_DATA_H_
