// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/theme/arc_space_theme.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <iomanip>
#include <sstream>

namespace brave {

namespace {

int HexCharToInt(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return 0;
}

}  // namespace

ColorRGBA ColorRGBA::FromBytes(uint8_t r8, uint8_t g8, uint8_t b8, uint8_t a8) {
  return ColorRGBA{
      static_cast<float>(r8) / 255.0f,
      static_cast<float>(g8) / 255.0f,
      static_cast<float>(b8) / 255.0f,
      static_cast<float>(a8) / 255.0f,
  };
}

ColorRGBA ColorRGBA::FromHex(const std::string& hex) {
  if (hex.empty()) return ColorRGBA{};
  size_t start = (hex[0] == '#') ? 1 : 0;
  std::string clean = hex.substr(start);

  if (clean.length() == 3) {  // #RGB
    int r = HexCharToInt(clean[0]);
    int g = HexCharToInt(clean[1]);
    int b = HexCharToInt(clean[2]);
    return FromBytes(static_cast<uint8_t>(r * 17),
                     static_cast<uint8_t>(g * 17),
                     static_cast<uint8_t>(b * 17));
  }
  if (clean.length() == 4) {  // #RGBA
    int r = HexCharToInt(clean[0]);
    int g = HexCharToInt(clean[1]);
    int b = HexCharToInt(clean[2]);
    int a = HexCharToInt(clean[3]);
    return FromBytes(static_cast<uint8_t>(r * 17),
                     static_cast<uint8_t>(g * 17),
                     static_cast<uint8_t>(b * 17),
                     static_cast<uint8_t>(a * 17));
  }
  if (clean.length() == 6) {  // #RRGGBB
    int r = (HexCharToInt(clean[0]) << 4) | HexCharToInt(clean[1]);
    int g = (HexCharToInt(clean[2]) << 4) | HexCharToInt(clean[3]);
    int b = (HexCharToInt(clean[4]) << 4) | HexCharToInt(clean[5]);
    return FromBytes(static_cast<uint8_t>(r),
                     static_cast<uint8_t>(g),
                     static_cast<uint8_t>(b));
  }
  if (clean.length() >= 8) {  // #RRGGBBAA
    int r = (HexCharToInt(clean[0]) << 4) | HexCharToInt(clean[1]);
    int g = (HexCharToInt(clean[2]) << 4) | HexCharToInt(clean[3]);
    int b = (HexCharToInt(clean[4]) << 4) | HexCharToInt(clean[5]);
    int a = (HexCharToInt(clean[6]) << 4) | HexCharToInt(clean[7]);
    return FromBytes(static_cast<uint8_t>(r),
                     static_cast<uint8_t>(g),
                     static_cast<uint8_t>(b),
                     static_cast<uint8_t>(a));
  }

  return ColorRGBA{};
}

std::string ColorRGBA::ToHex() const {
  uint8_t r8 = static_cast<uint8_t>(std::clamp(r * 255.0f, 0.0f, 255.0f));
  uint8_t g8 = static_cast<uint8_t>(std::clamp(g * 255.0f, 0.0f, 255.0f));
  uint8_t b8 = static_cast<uint8_t>(std::clamp(b * 255.0f, 0.0f, 255.0f));
  char buf[8];
  std::snprintf(buf, sizeof(buf), "#%02X%02X%02X", r8, g8, b8);
  return std::string(buf);
}

std::string ColorRGBA::ToRgbaString() const {
  char buf[64];
  std::snprintf(buf, sizeof(buf), "rgba(%d, %d, %d, %.3f)",
                static_cast<int>(std::clamp(r * 255.0f, 0.0f, 255.0f)),
                static_cast<int>(std::clamp(g * 255.0f, 0.0f, 255.0f)),
                static_cast<int>(std::clamp(b * 255.0f, 0.0f, 255.0f)),
                std::clamp(a, 0.0f, 1.0f));
  return std::string(buf);
}

bool ColorRGBA::operator==(const ColorRGBA& o) const {
  return std::fabs(r - o.r) < 1e-4f &&
         std::fabs(g - o.g) < 1e-4f &&
         std::fabs(b - o.b) < 1e-4f &&
         std::fabs(a - o.a) < 1e-4f;
}

std::string ArcSpaceTheme::ToJson() const {
  std::ostringstream ss;
  ss << "{\"type\":";
  switch (type) {
    case GradientType::kSingleColor:
      ss << "\"singleColor\"";
      break;
    case GradientType::kLinearGradient:
      ss << "\"linearGradient\"";
      break;
    case GradientType::kMeshGradient:
      ss << "\"meshGradient\"";
      break;
  }
  ss << ",\"singleColor\":{\"r\":" << single_color.r
     << ",\"g\":" << single_color.g
     << ",\"b\":" << single_color.b
     << ",\"a\":" << single_color.a << "}";
  ss << ",\"angleDegrees\":" << angle_degrees;

  ss << ",\"stops\":[";
  for (size_t i = 0; i < stops.size(); ++i) {
    if (i > 0) ss << ",";
    ss << "{\"offset\":" << stops[i].offset
       << ",\"color\":{\"r\":" << stops[i].color.r
       << ",\"g\":" << stops[i].color.g
       << ",\"b\":" << stops[i].color.b
       << ",\"a\":" << stops[i].color.a << "}}";
  }
  ss << "]";

  ss << ",\"meshPoints\":[";
  for (size_t i = 0; i < mesh_points.size(); ++i) {
    if (i > 0) ss << ",";
    ss << "{\"u\":" << mesh_points[i].u
       << ",\"v\":" << mesh_points[i].v
       << ",\"color\":{\"r\":" << mesh_points[i].color.r
       << ",\"g\":" << mesh_points[i].color.g
       << ",\"b\":" << mesh_points[i].color.b
       << ",\"a\":" << mesh_points[i].color.a << "}}";
  }
  ss << "]";

  ss << ",\"noise\":{\"enabled\":" << (noise.enabled ? "true" : "false")
     << ",\"intensity\":" << noise.intensity
     << ",\"grainSize\":" << noise.grain_size << "}";

  ss << "}";
  return ss.str();
}

ArcSpaceTheme ArcSpaceTheme::FromJson(const std::string& json_str) {
  ArcSpaceTheme theme;
  if (json_str.empty()) return theme;

  // Basic robust extraction for theme properties
  if (json_str.find("\"linearGradient\"") != std::string::npos) {
    theme.type = GradientType::kLinearGradient;
  } else if (json_str.find("\"meshGradient\"") != std::string::npos) {
    theme.type = GradientType::kMeshGradient;
  } else {
    theme.type = GradientType::kSingleColor;
  }

  // Look for singleColor components or background singleColor
  auto find_float = [&](const std::string& key, float default_val) -> float {
    size_t pos = json_str.find(key);
    if (pos == std::string::npos) return default_val;
    size_t colon = json_str.find(':', pos);
    if (colon == std::string::npos) return default_val;
    try {
      return std::stof(json_str.substr(colon + 1));
    } catch (...) {
      return default_val;
    }
  };

  theme.single_color.r = find_float("\"r\"", 0.12f);
  theme.single_color.g = find_float("\"g\"", 0.14f);
  theme.single_color.b = find_float("\"b\"", 0.18f);
  theme.single_color.a = find_float("\"a\"", 1.0f);
  theme.angle_degrees = find_float("\"angleDegrees\"", 135.0f);

  if (json_str.find("\"noise\"") != std::string::npos) {
    theme.noise.enabled = (json_str.find("\"enabled\":true") != std::string::npos);
    theme.noise.intensity = find_float("\"intensity\"", 0.04f);
    theme.noise.grain_size = find_float("\"grainSize\"", 1.0f);
  }

  return theme;
}

}  // namespace brave
