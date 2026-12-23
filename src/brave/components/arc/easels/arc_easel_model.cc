// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/easels/arc_easel_model.h"

#include <cmath>
#include <limits>
#include <utility>

#include "brave/components/arc/importer/arc_json_value.h"

namespace brave {

namespace {

float SafeDoubleToFloat(double val, float fallback = 0.0f) {
  if (!std::isfinite(val)) {
    return fallback;
  }
  const double max_f = static_cast<double>(std::numeric_limits<float>::max());
  if (val > max_f) {
    return std::numeric_limits<float>::max();
  }
  if (val < -max_f) {
    return -std::numeric_limits<float>::max();
  }
  return static_cast<float>(val);
}

int SafeDoubleToInt(double val, int fallback = 0) {
  if (!std::isfinite(val)) {
    return fallback;
  }
  const double min_i = static_cast<double>(std::numeric_limits<int>::min());
  const double max_i = static_cast<double>(std::numeric_limits<int>::max());
  if (val <= min_i) {
    return std::numeric_limits<int>::min();
  }
  if (val >= max_i) {
    return std::numeric_limits<int>::max();
  }
  return static_cast<int>(val);
}

}  // namespace

ArcEaselModel::ArcEaselModel(const std::string& easel_id,
                             const std::string& title)
    : easel_id_(easel_id),
      title_(title),
      created_at_(base::Time::Now()),
      updated_at_(base::Time::Now()) {}

ArcEaselModel::~ArcEaselModel() = default;

void ArcEaselModel::AddElement(const EaselElement& element) {
  elements_.push_back(element);
  updated_at_ = base::Time::Now();
}

bool ArcEaselModel::UpdateElement(const EaselElement& element) {
  for (auto& el : elements_) {
    if (el.element_id == element.element_id) {
      el = element;
      updated_at_ = base::Time::Now();
      return true;
    }
  }
  return false;
}

bool ArcEaselModel::RemoveElement(const std::string& element_id) {
  for (auto it = elements_.begin(); it != elements_.end(); ++it) {
    if (it->element_id == element_id) {
      elements_.erase(it);
      updated_at_ = base::Time::Now();
      return true;
    }
  }
  return false;
}

const EaselElement* ArcEaselModel::GetElement(
    const std::string& element_id) const {
  for (const auto& el : elements_) {
    if (el.element_id == element_id) {
      return &el;
    }
  }
  return nullptr;
}

void ArcEaselModel::ClearElements() {
  elements_.clear();
  updated_at_ = base::Time::Now();
}

std::string ArcEaselModel::ToJson() const {
  ArcJsonValue root(ArcJsonValue::Type::kObject);
  root.SetObjectKey("easel_id", ArcJsonValue(easel_id_));
  root.SetObjectKey("title", ArcJsonValue(title_));

  ArcJsonValue elements_arr(ArcJsonValue::Type::kArray);
  for (const auto& el : elements_) {
    ArcJsonValue el_obj(ArcJsonValue::Type::kObject);
    el_obj.SetObjectKey("element_id", ArcJsonValue(el.element_id));
    el_obj.SetObjectKey("type", ArcJsonValue(static_cast<int>(el.type)));
    el_obj.SetObjectKey("x", ArcJsonValue(static_cast<double>(el.x)));
    el_obj.SetObjectKey("y", ArcJsonValue(static_cast<double>(el.y)));
    el_obj.SetObjectKey("width", ArcJsonValue(static_cast<double>(el.width)));
    el_obj.SetObjectKey("height", ArcJsonValue(static_cast<double>(el.height)));
    el_obj.SetObjectKey("color", ArcJsonValue(el.color));
    el_obj.SetObjectKey("fill_color", ArcJsonValue(el.fill_color));
    el_obj.SetObjectKey("stroke_width",
                        ArcJsonValue(static_cast<double>(el.stroke_width)));
    el_obj.SetObjectKey("text_content", ArcJsonValue(el.text_content));
    el_obj.SetObjectKey("live_capture_id", ArcJsonValue(el.live_capture_id));
    el_obj.SetObjectKey("z_index", ArcJsonValue(el.z_index));

    ArcJsonValue pts_arr(ArcJsonValue::Type::kArray);
    for (const auto& pt : el.stroke_points) {
      ArcJsonValue pt_obj(ArcJsonValue::Type::kObject);
      pt_obj.SetObjectKey("x", ArcJsonValue(static_cast<double>(pt.x)));
      pt_obj.SetObjectKey("y", ArcJsonValue(static_cast<double>(pt.y)));
      pt_obj.SetObjectKey("pressure",
                          ArcJsonValue(static_cast<double>(pt.pressure)));
      pts_arr.AddToArray(std::move(pt_obj));
    }
    el_obj.SetObjectKey("stroke_points", std::move(pts_arr));
    elements_arr.AddToArray(std::move(el_obj));
  }
  root.SetObjectKey("elements", std::move(elements_arr));
  return root.Serialize();
}

std::unique_ptr<ArcEaselModel> ArcEaselModel::FromJson(
    const std::string& json_str) {
  std::string err;
  ArcJsonValue root = ArcJsonValue::Parse(json_str, &err);
  if (!err.empty() || !root.is_object()) {
    return nullptr;
  }

  const ArcJsonValue* id_val = root.FindKey("easel_id");
  const ArcJsonValue* title_val = root.FindKey("title");
  std::string id = id_val && id_val->is_string() ? id_val->GetString() : "";
  std::string title =
      title_val && title_val->is_string() ? title_val->GetString() : "";

  auto model = std::make_unique<ArcEaselModel>(id, title);

  const ArcJsonValue* elements_val = root.FindKey("elements");
  if (elements_val && elements_val->is_array()) {
    for (const auto& el_val : elements_val->GetArray()) {
      if (!el_val.is_object()) continue;

      EaselElement el;
      const ArcJsonValue* eid = el_val.FindKey("element_id");
      if (eid && eid->is_string()) el.element_id = eid->GetString();

      const ArcJsonValue* type_val = el_val.FindKey("type");
      if (type_val && type_val->is_number()) {
        int raw_type = SafeDoubleToInt(type_val->GetDouble(),
                                       static_cast<int>(EaselElementType::kShape));
        if (raw_type >= static_cast<int>(EaselElementType::kStroke) &&
            raw_type <= static_cast<int>(EaselElementType::kLiveCapture)) {
          el.type = static_cast<EaselElementType>(raw_type);
        }
      }

      const ArcJsonValue* x_val = el_val.FindKey("x");
      if (x_val && x_val->is_number()) el.x = SafeDoubleToFloat(x_val->GetDouble());

      const ArcJsonValue* y_val = el_val.FindKey("y");
      if (y_val && y_val->is_number()) el.y = SafeDoubleToFloat(y_val->GetDouble());

      const ArcJsonValue* w_val = el_val.FindKey("width");
      if (w_val && w_val->is_number()) el.width = SafeDoubleToFloat(w_val->GetDouble());

      const ArcJsonValue* h_val = el_val.FindKey("height");
      if (h_val && h_val->is_number()) el.height = SafeDoubleToFloat(h_val->GetDouble());

      const ArcJsonValue* c_val = el_val.FindKey("color");
      if (c_val && c_val->is_string()) el.color = c_val->GetString();

      const ArcJsonValue* fc_val = el_val.FindKey("fill_color");
      if (fc_val && fc_val->is_string()) el.fill_color = fc_val->GetString();

      const ArcJsonValue* sw_val = el_val.FindKey("stroke_width");
      if (sw_val && sw_val->is_number()) {
        el.stroke_width = SafeDoubleToFloat(sw_val->GetDouble(), 2.0f);
      }

      const ArcJsonValue* text_val = el_val.FindKey("text_content");
      if (text_val && text_val->is_string()) el.text_content = text_val->GetString();

      const ArcJsonValue* lcid_val = el_val.FindKey("live_capture_id");
      if (lcid_val && lcid_val->is_string()) el.live_capture_id = lcid_val->GetString();

      const ArcJsonValue* z_val = el_val.FindKey("z_index");
      if (z_val && z_val->is_number()) el.z_index = SafeDoubleToInt(z_val->GetDouble());

      const ArcJsonValue* pts_val = el_val.FindKey("stroke_points");
      if (pts_val && pts_val->is_array()) {
        for (const auto& pt_val : pts_val->GetArray()) {
          if (!pt_val.is_object()) continue;
          EaselPoint pt;
          const ArcJsonValue* px = pt_val.FindKey("x");
          if (px && px->is_number()) pt.x = SafeDoubleToFloat(px->GetDouble());
          const ArcJsonValue* py = pt_val.FindKey("y");
          if (py && py->is_number()) pt.y = SafeDoubleToFloat(py->GetDouble());
          const ArcJsonValue* pp = pt_val.FindKey("pressure");
          if (pp && pp->is_number()) pt.pressure = SafeDoubleToFloat(pp->GetDouble(), 1.0f);
          el.stroke_points.push_back(pt);
        }
      }

      model->AddElement(el);
    }
  }

  return model;
}

}  // namespace brave
