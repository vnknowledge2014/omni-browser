// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/theme/arc_space_theme_engine.h"

#include <algorithm>
#include <cmath>

namespace brave {

namespace {

float SanitizeUnitChannel(float value) {
  if (!std::isfinite(value)) {
    return 0.0f;
  }
  return std::clamp(value, 0.0f, 1.0f);
}

}  // namespace

void ArcSpaceThemeEngine::RgbToHsl(float r, float g, float b, float* h, float* s, float* l) {
  r = SanitizeUnitChannel(r);
  g = SanitizeUnitChannel(g);
  b = SanitizeUnitChannel(b);

  float max_v = std::max({r, g, b});
  float min_v = std::min({r, g, b});
  float delta = max_v - min_v;

  *l = (max_v + min_v) / 2.0f;

  if (delta < 1e-6f) {
    *h = 0.0f;
    *s = 0.0f;
    return;
  }

  *s = (*l > 0.5f) ? (delta / (2.0f - max_v - min_v)) : (delta / (max_v + min_v));

  if (std::fabs(max_v - r) < 1e-6f) {
    *h = ((g - b) / delta);
  } else if (std::fabs(max_v - g) < 1e-6f) {
    *h = ((b - r) / delta) + 2.0f;
  } else {
    *h = ((r - g) / delta) + 4.0f;
  }

  *h *= 60.0f;
  if (*h < 0.0f) {
    *h += 360.0f;
  }
}

void ArcSpaceThemeEngine::HslToRgb(float h, float s, float l, float* r, float* g, float* b) {
  h = std::fmod(h, 360.0f);
  if (h < 0.0f) h += 360.0f;
  s = std::clamp(s, 0.0f, 1.0f);
  l = std::clamp(l, 0.0f, 1.0f);

  if (s < 1e-6f) {
    *r = *g = *b = l;
    return;
  }

  float c = (1.0f - std::fabs(2.0f * l - 1.0f)) * s;
  float x = c * (1.0f - std::fabs(std::fmod(h / 60.0f, 2.0f) - 1.0f));
  float m = l - c / 2.0f;

  float r1 = 0.0f, g1 = 0.0f, b1 = 0.0f;
  if (h < 60.0f) {
    r1 = c; g1 = x; b1 = 0.0f;
  } else if (h < 120.0f) {
    r1 = x; g1 = c; b1 = 0.0f;
  } else if (h < 180.0f) {
    r1 = 0.0f; g1 = c; b1 = x;
  } else if (h < 240.0f) {
    r1 = 0.0f; g1 = x; b1 = c;
  } else if (h < 300.0f) {
    r1 = x; g1 = 0.0f; b1 = c;
  } else {
    r1 = c; g1 = 0.0f; b1 = x;
  }

  *r = std::clamp(r1 + m, 0.0f, 1.0f);
  *g = std::clamp(g1 + m, 0.0f, 1.0f);
  *b = std::clamp(b1 + m, 0.0f, 1.0f);
}

float ArcSpaceThemeEngine::LinearizeChannel(float c) {
  c = SanitizeUnitChannel(c);
  if (c <= 0.04045f) {
    return c / 12.92f;
  }
  return std::pow((c + 0.055f) / 1.055f, 2.4f);
}

float ArcSpaceThemeEngine::CalculateRelativeLuminance(const ColorRGBA& color) {
  float r_lin = LinearizeChannel(color.r);
  float g_lin = LinearizeChannel(color.g);
  float b_lin = LinearizeChannel(color.b);
  return 0.2126f * r_lin + 0.7152f * g_lin + 0.0722f * b_lin;
}

float ArcSpaceThemeEngine::CalculateFastLuminance(const ColorRGBA& color) {
  return 0.2126f * color.r + 0.7152f * color.g + 0.0722f * color.b;
}

float ArcSpaceThemeEngine::CalculateContrastRatio(float l1, float l2) {
  if (l1 < l2) std::swap(l1, l2);
  return (l1 + 0.05f) / (l2 + 0.05f);
}

float ArcSpaceThemeEngine::CalculateContrastRatio(const ColorRGBA& c1, const ColorRGBA& c2) {
  float l1 = CalculateRelativeLuminance(c1);
  float l2 = CalculateRelativeLuminance(c2);
  return CalculateContrastRatio(l1, l2);
}

ResolvedThemePalette ArcSpaceThemeEngine::ResolveSpaceTheme(const ArcSpaceTheme& theme) {
  ResolvedThemePalette palette;

  // 1. Determine effective background color
  ColorRGBA bg_color = theme.single_color;
  if (theme.type == GradientType::kLinearGradient && !theme.stops.empty()) {
    bg_color = SampleLinearGradient(theme.stops, 0.5f);
  } else if (theme.type == GradientType::kMeshGradient && !theme.mesh_points.empty()) {
    bg_color = SampleMeshGradient(theme.mesh_points, 0.5f, 0.5f);
  }

  float l_bg = CalculateRelativeLuminance(bg_color);
  palette.background_luminance = l_bg;

  // 2. Candidate foreground colors
  ColorRGBA light_fg{1.0f, 1.0f, 1.0f, 0.95f};
  ColorRGBA dark_fg{0.07f, 0.08f, 0.10f, 0.95f};

  float cr_light = CalculateContrastRatio(1.0f, l_bg);
  float cr_dark = CalculateContrastRatio(l_bg, 0.0f);

  // 3. Selection & Mid-Tone Scrim Handling
  bool choose_light = (cr_light >= cr_dark);

  // If in mid-tone band where contrast is tight, apply adaptive scrim
  bool in_midtone_band = (l_bg >= 0.15f && l_bg <= 0.25f);

  if (choose_light) {
    palette.is_dark_appearance = true;
    palette.primary_text = in_midtone_band ? ColorRGBA{1.0f, 1.0f, 1.0f, 1.0f} : light_fg;
    palette.secondary_text = ColorRGBA{1.0f, 1.0f, 1.0f, 0.65f};
    palette.icon_color = ColorRGBA{1.0f, 1.0f, 1.0f, 0.85f};
    palette.hover_background = ColorRGBA{1.0f, 1.0f, 1.0f, 0.10f};
    palette.active_pill_background = in_midtone_band
                                         ? ColorRGBA{0.0f, 0.0f, 0.0f, 0.25f}
                                         : ColorRGBA{1.0f, 1.0f, 1.0f, 0.18f};
    palette.divider_border = ColorRGBA{1.0f, 1.0f, 1.0f, 0.12f};
    palette.window_border = ColorRGBA{1.0f, 1.0f, 1.0f, 0.08f};
    palette.traffic_lights_container_tint = ColorRGBA{0.0f, 0.0f, 0.0f, 0.15f};

    palette.primary_contrast_ratio = CalculateContrastRatio(CalculateRelativeLuminance(palette.primary_text), l_bg);
  } else {
    palette.is_dark_appearance = false;
    palette.primary_text = in_midtone_band ? ColorRGBA{0.0f, 0.0f, 0.0f, 1.0f} : dark_fg;
    palette.secondary_text = ColorRGBA{0.18f, 0.20f, 0.24f, 0.70f};
    palette.icon_color = ColorRGBA{0.12f, 0.14f, 0.18f, 0.85f};
    palette.hover_background = ColorRGBA{0.0f, 0.0f, 0.0f, 0.06f};
    palette.active_pill_background = in_midtone_band
                                         ? ColorRGBA{1.0f, 1.0f, 1.0f, 0.40f}
                                         : ColorRGBA{0.0f, 0.0f, 0.0f, 0.10f};
    palette.divider_border = ColorRGBA{0.0f, 0.0f, 0.0f, 0.08f};
    palette.window_border = ColorRGBA{0.0f, 0.0f, 0.0f, 0.06f};
    palette.traffic_lights_container_tint = ColorRGBA{1.0f, 1.0f, 1.0f, 0.20f};

    palette.primary_contrast_ratio = CalculateContrastRatio(l_bg, CalculateRelativeLuminance(palette.primary_text));
  }

  // Absolute fallback guarantee: ensure primary text is always >= 4.5:1
  if (palette.primary_contrast_ratio < 4.5f) {
    if (choose_light) {
      palette.primary_text = ColorRGBA{1.0f, 1.0f, 1.0f, 1.0f};
      palette.primary_contrast_ratio = CalculateContrastRatio(1.0f, l_bg);
    } else {
      palette.primary_text = ColorRGBA{0.0f, 0.0f, 0.0f, 1.0f};
      palette.primary_contrast_ratio = CalculateContrastRatio(l_bg, 0.0f);
    }
  }

  palette.is_wcag_aa = (palette.primary_contrast_ratio >= 4.5f);
  palette.is_wcag_aaa = (palette.primary_contrast_ratio >= 7.0f);

  return palette;
}

ColorRGBA ArcSpaceThemeEngine::SampleLinearGradient(const std::vector<ColorStop>& stops, float t) {
  if (stops.empty()) return ColorRGBA{};
  if (stops.size() == 1 || t <= stops.front().offset) return stops.front().color;
  if (t >= stops.back().offset) return stops.back().color;

  for (size_t i = 0; i < stops.size() - 1; ++i) {
    if (t >= stops[i].offset && t <= stops[i + 1].offset) {
      float span = stops[i + 1].offset - stops[i].offset;
      float factor = (span > 1e-6f) ? ((t - stops[i].offset) / span) : 0.0f;
      const ColorRGBA& c0 = stops[i].color;
      const ColorRGBA& c1 = stops[i + 1].color;
      return ColorRGBA{
          c0.r + factor * (c1.r - c0.r),
          c0.g + factor * (c1.g - c0.g),
          c0.b + factor * (c1.b - c0.b),
          c0.a + factor * (c1.a - c0.a),
      };
    }
  }

  return stops.back().color;
}

ColorRGBA ArcSpaceThemeEngine::SampleMeshGradient(const std::vector<MeshControlPoint>& points, float u, float v) {
  if (points.size() < 4) {
    return points.empty() ? ColorRGBA{} : points[0].color;
  }

  // Smooth Hermite cubic interpolation: S(t) = 3t^2 - 2t^3
  auto hermite = [](float t) {
    t = std::clamp(t, 0.0f, 1.0f);
    return t * t * (3.0f - 2.0f * t);
  };

  float u_s = hermite(u);
  float v_s = hermite(v);

  const ColorRGBA& c00 = points[0].color;
  const ColorRGBA& c01 = points[1].color;
  const ColorRGBA& c10 = points[2].color;
  const ColorRGBA& c11 = points[3].color;

  auto blend = [&](float ColorRGBA::* ch) {
    float top = (1.0f - u_s) * (c00.*ch) + u_s * (c01.*ch);
    float bottom = (1.0f - u_s) * (c10.*ch) + u_s * (c11.*ch);
    return (1.0f - v_s) * top + v_s * bottom;
  };

  return ColorRGBA{
      blend(&ColorRGBA::r),
      blend(&ColorRGBA::g),
      blend(&ColorRGBA::b),
      blend(&ColorRGBA::a),
  };
}

float ArcSpaceThemeEngine::ComputeProceduralNoise(int x, int y, float intensity) {
  // Deterministic pseudo-random noise generator
  double dot = static_cast<double>(x) * 12.9898 + static_cast<double>(y) * 78.233;
  double sin_val = std::sin(dot) * 43758.5453;
  double hash = sin_val - std::floor(sin_val);
  return static_cast<float>((hash - 0.5) * 2.0 * static_cast<double>(intensity));
}

}  // namespace brave
