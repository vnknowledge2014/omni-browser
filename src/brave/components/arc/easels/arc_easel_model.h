// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_EASELS_ARC_EASEL_MODEL_H_
#define BRAVE_COMPONENTS_ARC_EASELS_ARC_EASEL_MODEL_H_

#include <memory>
#include <string>
#include <vector>

#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"

namespace brave {

enum class EaselElementType {
  kStroke,
  kText,
  kShape,
  kStickyNote,
  kLiveCapture
};

struct ARC_EXPORT EaselPoint {
  float x = 0.0f;
  float y = 0.0f;
  float pressure = 1.0f;
};

struct ARC_EXPORT EaselElement {
  std::string element_id;
  EaselElementType type = EaselElementType::kShape;
  float x = 0.0f;
  float y = 0.0f;
  float width = 0.0f;
  float height = 0.0f;
  std::string color = "#ffffff";
  std::string fill_color = "transparent";
  float stroke_width = 2.0f;
  std::string text_content;
  std::vector<EaselPoint> stroke_points;
  std::string live_capture_id;  // Referenced when type == kLiveCapture
  int z_index = 0;
};

class ARC_EXPORT ArcEaselModel {
 public:
  ArcEaselModel(const std::string& easel_id, const std::string& title);
  ~ArcEaselModel();

  ArcEaselModel(const ArcEaselModel&) = delete;
  ArcEaselModel& operator=(const ArcEaselModel&) = delete;

  const std::string& easel_id() const { return easel_id_; }
  const std::string& title() const { return title_; }
  void set_title(const std::string& t) { title_ = t; }

  base::Time created_at() const { return created_at_; }
  base::Time updated_at() const { return updated_at_; }

  // Canvas Element Mutations
  void AddElement(const EaselElement& element);
  bool UpdateElement(const EaselElement& element);
  bool RemoveElement(const std::string& element_id);
  const EaselElement* GetElement(const std::string& element_id) const;
  const std::vector<EaselElement>& elements() const { return elements_; }
  void ClearElements();

  // Serialization (JSON for SQLite and disk storage)
  std::string ToJson() const;
  static std::unique_ptr<ArcEaselModel> FromJson(const std::string& json_str);

 private:
  std::string easel_id_;
  std::string title_;
  std::vector<EaselElement> elements_;
  base::Time created_at_;
  base::Time updated_at_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_EASELS_ARC_EASEL_MODEL_H_
