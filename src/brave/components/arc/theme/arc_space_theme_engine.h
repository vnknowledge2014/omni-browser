// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_THEME_ARC_SPACE_THEME_ENGINE_H_
#define BRAVE_COMPONENTS_ARC_THEME_ARC_SPACE_THEME_ENGINE_H_

#include <vector>

#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/theme/arc_space_theme.h"

namespace brave {

class ARC_EXPORT ArcSpaceThemeEngine {
 public:
  ArcSpaceThemeEngine() = default;
  ~ArcSpaceThemeEngine() = default;

  // Color Space Conversions
  static void RgbToHsl(float r, float g, float b, float* h, float* s, float* l);
  static void HslToRgb(float h, float s, float l, float* r, float* g, float* b);

  // Luminance & Contrast
  static float LinearizeChannel(float c);
  static float CalculateRelativeLuminance(const ColorRGBA& color);
  static float CalculateFastLuminance(const ColorRGBA& color);
  static float CalculateContrastRatio(float l1, float l2);
  static float CalculateContrastRatio(const ColorRGBA& c1, const ColorRGBA& c2);

  // Theme Resolution
  static ResolvedThemePalette ResolveSpaceTheme(const ArcSpaceTheme& theme);

  // Gradient Evaluation
  static ColorRGBA SampleLinearGradient(const std::vector<ColorStop>& stops, float t);
  static ColorRGBA SampleMeshGradient(const std::vector<MeshControlPoint>& points, float u, float v);

  // Procedural Noise Generator
  static float ComputeProceduralNoise(int x, int y, float intensity);
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_THEME_ARC_SPACE_THEME_ENGINE_H_
