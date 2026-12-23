// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/lifecycle/re_arc_low_spec_governor.h"

#include "base/system/sys_info.h"
#include "brave/components/arc/rust/re_arc_rust_core.h"

namespace brave {

ReArcLowSpecGovernor::ReArcLowSpecGovernor(
    std::optional<uint64_t> physical_memory_override_bytes) {
  if (physical_memory_override_bytes.has_value()) {
    total_ram_bytes_ = *physical_memory_override_bytes;
  } else {
    total_ram_bytes_ = base::SysInfo::AmountOfPhysicalMemory();
    ReArcRamInfo info{};
    if (re_arc_get_ram_info(&info) == RE_ARC_OK) {
      if (info.memory_pressure_level >= 4) {
        current_pressure_level_ = base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_CRITICAL;
      } else if (info.memory_pressure_level >= 2) {
        current_pressure_level_ = base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_MODERATE;
      }
    }
  }
  RecalculateParameters();
}

ReArcLowSpecGovernor::~ReArcLowSpecGovernor() = default;

void ReArcLowSpecGovernor::SetPhysicalMemoryForTesting(uint64_t bytes) {
  total_ram_bytes_ = bytes;
  RecalculateParameters();
}

void ReArcLowSpecGovernor::SetMemoryPressureForTesting(
    base::MemoryPressureListener::MemoryPressureLevel level) {
  OnMemoryPressure(level);
}

void ReArcLowSpecGovernor::OnMemoryPressure(
    base::MemoryPressureListener::MemoryPressureLevel level) {
  current_pressure_level_ = level;
  RecalculateParameters();
}

void ReArcLowSpecGovernor::RecalculateParameters() {
  if (total_ram_bytes_ <= kLowSpecThresholdBytes) {
    profile_type_ = ProfileType::kLowSpec;
    tuning_parameters_.phase1_freeze_delay = base::Seconds(10);
    tuning_parameters_.phase2_today_discard_delay = base::Minutes(2);
    tuning_parameters_.phase2_pinned_discard_delay = base::Minutes(10);
    tuning_parameters_.max_unfrozen_inactive_spaces = 0;
    tuning_parameters_.max_phase2_background_tabs = 5;
    tuning_parameters_.discard_score_threshold = 0.20;
    tuning_parameters_.emergency_snapshot_bypass_on_critical = true;
  } else {
    profile_type_ = ProfileType::kStandard;
    tuning_parameters_.phase1_freeze_delay = base::Seconds(30);
    tuning_parameters_.phase2_today_discard_delay = base::Minutes(10);
    tuning_parameters_.phase2_pinned_discard_delay = base::Minutes(30);
    tuning_parameters_.max_unfrozen_inactive_spaces = 2;
    tuning_parameters_.max_phase2_background_tabs = 15;
    tuning_parameters_.discard_score_threshold = 0.50;
    tuning_parameters_.emergency_snapshot_bypass_on_critical = true;
  }

  // Adaptive tuning under active memory pressure
  if (current_pressure_level_ ==
      base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_MODERATE) {
    if (profile_type_ == ProfileType::kLowSpec) {
      tuning_parameters_.phase1_freeze_delay = base::Seconds(3);
      tuning_parameters_.phase2_today_discard_delay = base::Seconds(30);
    } else {
      tuning_parameters_.phase1_freeze_delay = base::Seconds(15);
      tuning_parameters_.phase2_today_discard_delay = base::Minutes(5);
    }
  } else if (current_pressure_level_ ==
             base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_CRITICAL) {
    tuning_parameters_.phase1_freeze_delay = base::Seconds(0);
    tuning_parameters_.phase2_today_discard_delay = base::Seconds(0);
    tuning_parameters_.phase2_pinned_discard_delay = base::Minutes(2);
  }
}

base::TimeDelta ReArcLowSpecGovernor::GetFreezeDelay() const {
  return tuning_parameters_.phase1_freeze_delay;
}

base::TimeDelta ReArcLowSpecGovernor::GetTodayDiscardDelay() const {
  return tuning_parameters_.phase2_today_discard_delay;
}

base::TimeDelta ReArcLowSpecGovernor::GetPinnedDiscardDelay() const {
  return tuning_parameters_.phase2_pinned_discard_delay;
}

bool ReArcLowSpecGovernor::ShouldBypassSnapshotCapture() const {
  if (current_pressure_level_ ==
      base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_CRITICAL) {
    return true;
  }
  // If memory pressure is moderate AND system RAM is <= 4 GiB, also bypass
  if (current_pressure_level_ ==
          base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_MODERATE &&
      total_ram_bytes_ <= 4ULL * 1024ULL * 1024ULL * 1024ULL) {
    return true;
  }
  return false;
}

}  // namespace brave
