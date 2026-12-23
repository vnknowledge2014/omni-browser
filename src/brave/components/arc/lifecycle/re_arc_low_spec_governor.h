// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_LIFECYCLE_RE_ARC_LOW_SPEC_GOVERNOR_H_
#define BRAVE_COMPONENTS_ARC_LIFECYCLE_RE_ARC_LOW_SPEC_GOVERNOR_H_

#include <cstdint>
#include <optional>

#include "base/memory/memory_pressure_listener.h"
#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"

namespace brave {

// Adaptive Hardware Governor Tuning Parameters
struct ARC_EXPORT LowSpecTuningParameters {
  base::TimeDelta phase1_freeze_delay;          // Phase 1 -> 2 Deep Freeze delay
  base::TimeDelta phase2_today_discard_delay;   // Phase 2 -> 3 Today tab discard delay
  base::TimeDelta phase2_pinned_discard_delay;  // Phase 2 -> 3 Pinned tab discard delay
  size_t max_unfrozen_inactive_spaces;          // Maximum inactive spaces allowed unfrozen
  size_t max_phase2_background_tabs;            // Max background tabs kept in Phase 2
  double discard_score_threshold;               // Minimum score triggering discard
  bool emergency_snapshot_bypass_on_critical;   // Skip 8.3 MB WebP buffer on critical
};

// ReArcLowSpecGovernor detects RAM and sets adaptive lifecycle compression curves
class ARC_EXPORT ReArcLowSpecGovernor {
 public:
  enum class ProfileType {
    kStandard,  // System RAM > 8 GiB
    kLowSpec    // System RAM <= 8 GiB
  };

  static constexpr uint64_t kLowSpecThresholdBytes =
      8ULL * 1024ULL * 1024ULL * 1024ULL;  // 8 GiB

  explicit ReArcLowSpecGovernor(
      std::optional<uint64_t> physical_memory_override_bytes = std::nullopt);
  ~ReArcLowSpecGovernor();

  ReArcLowSpecGovernor(const ReArcLowSpecGovernor&) = delete;
  ReArcLowSpecGovernor& operator=(const ReArcLowSpecGovernor&) = delete;

  // System Hardware Queries
  uint64_t total_ram_bytes() const { return total_ram_bytes_; }
  ProfileType profile_type() const { return profile_type_; }
  bool is_low_spec() const { return profile_type_ == ProfileType::kLowSpec; }

  const LowSpecTuningParameters& tuning_parameters() const {
    return tuning_parameters_;
  }

  // Memory Pressure Integration
  void OnMemoryPressure(
      base::MemoryPressureListener::MemoryPressureLevel level);
  base::MemoryPressureListener::MemoryPressureLevel current_pressure_level() const {
    return current_pressure_level_;
  }

  // Adaptive Threshold Helpers
  base::TimeDelta GetFreezeDelay() const;
  base::TimeDelta GetTodayDiscardDelay() const;
  base::TimeDelta GetPinnedDiscardDelay() const;
  bool ShouldBypassSnapshotCapture() const;

  // Testing & Simulation Hooks
  void SetPhysicalMemoryForTesting(uint64_t bytes);
  void SetMemoryPressureForTesting(
      base::MemoryPressureListener::MemoryPressureLevel level);

 private:
  void RecalculateParameters();

  uint64_t total_ram_bytes_ = 0;
  ProfileType profile_type_ = ProfileType::kStandard;
  LowSpecTuningParameters tuning_parameters_;
  base::MemoryPressureListener::MemoryPressureLevel current_pressure_level_ =
      base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_NONE;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_LIFECYCLE_RE_ARC_LOW_SPEC_GOVERNOR_H_
