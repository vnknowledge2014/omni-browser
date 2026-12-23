// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_THEME_ARC_SPACE_THEME_H_
#define BRAVE_COMPONENTS_ARC_THEME_ARC_SPACE_THEME_H_

#include <cstdint>
#include <string>
#include <vector>

#include "brave/components/arc/arc_export.h"

namespace brave {

struct ARC_EXPORT ColorRGBA {
  float r = 0.0f;  // Normalized [0.0f, 1.0f]
  float g = 0.0f;
  float b = 0.0f;
  float a = 1.0f;

  static ColorRGBA FromHex(const std::string& hex);
  static ColorRGBA FromBytes(uint8_t r8, uint8_t g8, uint8_t b8, uint8_t a8 = 255);
  std::string ToHex() const;
  std::string ToRgbaString() const;
  bool operator==(const ColorRGBA& o) const;
  bool operator!=(const ColorRGBA& o) const { return !(*this == o); }
};

struct ARC_EXPORT ColorStop {
  float offset = 0.0f;  // [0.0f, 1.0f]
  ColorRGBA color;
};

struct ARC_EXPORT MeshControlPoint {
  float u = 0.0f;  // [0.0f, 1.0f]
  float v = 0.0f;  // [0.0f, 1.0f]
  ColorRGBA color;
};

struct ARC_EXPORT ThemeNoise {
  bool enabled = false;
  float intensity = 0.04f;  // 0.0f to 1.0f
  float grain_size = 1.0f;
};

enum class GradientType {
  kSingleColor,
  kLinearGradient,
  kMeshGradient
};

struct ARC_EXPORT ResolvedThemePalette {
  ColorRGBA primary_text;
  ColorRGBA secondary_text;
  ColorRGBA icon_color;
  ColorRGBA hover_background;
  ColorRGBA active_pill_background;
  ColorRGBA divider_border;
  ColorRGBA window_border;
  ColorRGBA traffic_lights_container_tint;

  float background_luminance = 0.0f;
  float primary_contrast_ratio = 0.0f;
  bool is_wcag_aa = false;    // >= 4.5:1
  bool is_wcag_aaa = false;   // >= 7.0:1
  bool is_dark_appearance = true;
};

struct ARC_EXPORT ArcSpaceTheme {
  GradientType type = GradientType::kSingleColor;
  ColorRGBA single_color{0.12f, 0.14f, 0.18f, 1.0f};
  float angle_degrees = 135.0f;
  std::vector<ColorStop> stops;
  std::vector<MeshControlPoint> mesh_points;
  ThemeNoise noise;

  std::string ToJson() const;
  static ArcSpaceTheme FromJson(const std::string& json_str);
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_THEME_ARC_SPACE_THEME_H_
