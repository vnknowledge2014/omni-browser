// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_MODEL_ARC_SPLIT_VIEW_MODEL_H_
#define BRAVE_COMPONENTS_ARC_MODEL_ARC_SPLIT_VIEW_MODEL_H_

#include <cstddef>
#include <string>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"

namespace content {
class WebContents;
}

namespace brave {

enum class SplitOrientation {
  kHorizontal,    // Side-by-side vertical divider
  kVertical,      // Stacked horizontal divider
  kGrid2x2,       // 4-pane symmetrical grid
  kOneMainTwoSub  // 3-pane layout (1 left, 2 right)
};

struct ARC_EXPORT ArcSplitPane {
  std::string pane_id;
  std::string tab_id;
  float width_factor = 0.5f;  // Normalized ratio (sum of factors == 1.0)
  int pane_index = 0;
  bool is_audible = false;
  raw_ptr<content::WebContents> web_contents = nullptr;
};

class ARC_EXPORT ArcSplitViewModel {
 public:
  static constexpr size_t kMaxSplitPanes = 4;
  static constexpr int kMinSplitPaneWidthPx = 320;

  ArcSplitViewModel(
      const std::string& split_id,
      const std::string& space_id,
      SplitOrientation orientation = SplitOrientation::kHorizontal);
  ~ArcSplitViewModel();

  const std::string& split_id() const { return split_id_; }
  const std::string& space_id() const { return space_id_; }
  SplitOrientation orientation() const { return orientation_; }
  void SetOrientation(SplitOrientation orientation) {
    orientation_ = orientation;
  }

  const std::vector<ArcSplitPane>& panes() const { return panes_; }
  size_t pane_count() const { return panes_.size(); }

  // Pane Addition / Removal & Auto-Degeneration
  // If width_factor <= 0.0f or >= 1.0f, allocates equal share 1 / (N + 1).
  // Otherwise scales existing normalized panes by (1 - width_factor) so adding
  // a 2nd pane with 0.5f produces an exact 50% / 50% split.
  bool AddPane(const std::string& tab_id,
               content::WebContents* contents,
               float width_factor = 0.0f,
               bool is_audible = false);
  bool RemovePane(const std::string& tab_id);
  bool ShouldDegenerateToSingleTab() const { return panes_.size() <= 1; }

  // Focus Synchronization
  const std::string& focused_tab_id() const { return focused_tab_id_; }
  void SetFocusedTabId(const std::string& tab_id);
  int focused_pane_index() const;

  // Geometry Allocation
  void SetPaneWidthFactor(size_t pane_index, float factor);
  void NormalizeWidthFactors();

  // Audio State & 3-Tier Arbitration (Focused Audible -> Background Audible ->
  // Focused Fallback -> First Pane)
  void SetPaneAudible(const std::string& tab_id, bool audible);
  bool IsPaneAudible(const std::string& tab_id) const;
  std::string GetAudioArbitrationTabId() const;

 private:
  std::string split_id_;
  std::string space_id_;
  SplitOrientation orientation_;
  std::vector<ArcSplitPane> panes_;
  std::string focused_tab_id_;
  std::string last_audible_tab_id_;
  std::vector<std::string> audible_history_;
  base::Time time_last_active_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_MODEL_ARC_SPLIT_VIEW_MODEL_H_
