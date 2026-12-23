// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_LIFECYCLE_ARC_SPACE_LIFECYCLE_POLICY_H_
#define BRAVE_COMPONENTS_ARC_LIFECYCLE_ARC_SPACE_LIFECYCLE_POLICY_H_

#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/observer_list.h"
#include "base/observer_list_types.h"
#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/lifecycle/re_arc_low_spec_governor.h"
#include "brave/components/arc/model/arc_tab_item.h"
#include "components/performance_manager/public/graph/graph.h"
#include "components/performance_manager/public/graph/graph_owned.h"
#include "components/performance_manager/public/graph/page_node.h"

namespace content {
class WebContents;
}

namespace brave {

class ArcSidebarModel;
class ArcSpaceModel;
class SpaceTabModelCoordinator;

// 4-Phase Tab Lifecycle Phases
enum class ArcTabLifecyclePhase {
  kActive = 0,      // Phase 0: Foreground tab in active space (unthrottled)
  kHidden = 1,      // Phase 1: Background tab or inactive space (1Hz timers, paused rAF)
  kLightSleep = 2,  // Phase 1.5: Throttled collaboration mode (active WebSockets/WebRTC/SSE)
  kDeepFreeze = 3,  // Phase 2: Render process frozen via Mojo IPC, 0% CPU, <35ms resume
  kDiscarded = 4    // Phase 3: Renderer process destroyed, 0 MB renderer RAM, instant restore
};

// Hard Protection Invariant Exemption Reasons
enum class DiscardExemptionReason {
  kNotExempt = 0,
  kActiveTab,
  kActiveAudioOrMedia,
  kRecentlyPausedMedia,
  kRealtimeStreamOrSocket,
  kUnsavedFormOrDraft,
  kActiveIO,
  kDevToolsAttached,
  kPinnedTab
};

// Observer for Lifecycle State Transitions
class ARC_EXPORT ArcSpaceLifecycleObserver : public base::CheckedObserver {
 public:
  virtual void OnTabLifecyclePhaseChanged(const std::string& tab_id,
                                         ArcTabLifecyclePhase old_phase,
                                         ArcTabLifecyclePhase new_phase) {
    (void)tab_id;
    (void)old_phase;
    (void)new_phase;
  }
  virtual void OnTabDiscarded(const std::string& tab_id) { (void)tab_id; }
  virtual void OnTabReactivated(const std::string& tab_id) { (void)tab_id; }
};

// Space-Aware Tab Lifecycle Engine integrating into PerformanceManager Graph
class ARC_EXPORT ArcSpaceLifecyclePolicy
    : public performance_manager::GraphOwned,
      public performance_manager::PageNodeObserver {
 public:
  ArcSpaceLifecyclePolicy(
      ArcSidebarModel* sidebar_model = nullptr,
      SpaceTabModelCoordinator* coordinator = nullptr,
      std::unique_ptr<ReArcLowSpecGovernor> governor = nullptr);
  explicit ArcSpaceLifecyclePolicy(
      std::unique_ptr<ReArcLowSpecGovernor> governor);
  ~ArcSpaceLifecyclePolicy() override;

  ArcSpaceLifecyclePolicy(const ArcSpaceLifecyclePolicy&) = delete;
  ArcSpaceLifecyclePolicy& operator=(const ArcSpaceLifecyclePolicy&) = delete;

  // Space & Tab Coordination Hooks
  void OnSpaceActivated(const std::string& space_id);
  void OnSpaceDeactivated(const std::string& space_id);
  void OnTabActivated(const std::string& space_id, const std::string& tab_id);

  // Lifecycle State Queries
  ArcTabLifecyclePhase GetTabLifecyclePhase(const std::string& tab_id) const;
  DiscardExemptionReason GetDiscardExemptionReason(const ArcTabItem& tab) const;
  bool IsTabDiscardable(const ArcTabItem& tab) const;

  // DiscardScore Calculation:
  // DiscardScore = 0.40 * TabTypeScore + 0.30 * min(Age/120, 1.0) +
  //                0.10 * min(Mem/1000, 1.0) - 0.35 * (Engagement/100) - 1.00 * IsPinned
  double CalculateDiscardScore(const ArcTabItem& tab,
                               double site_engagement = 0.0,
                               uint64_t memory_mb = 100) const;

  // Phase Transition Controls
  void TransitionTabToPhase(const std::string& tab_id,
                            ArcTabLifecyclePhase target_phase);
  void FreezeSpace(const std::string& space_id);
  void UnfreezeSpace(const std::string& space_id);
  bool DiscardTab(const std::string& tab_id);
  bool ReactivateTab(const std::string& tab_id);

  // Low-Spec Governor Access
  ReArcLowSpecGovernor* governor() const { return governor_.get(); }
  void SetGovernorForTesting(std::unique_ptr<ReArcLowSpecGovernor> governor);

  // PerformanceManager GraphOwned Implementation
  void OnPassedToGraph(performance_manager::Graph* graph) override;
  void OnTakenFromGraph(performance_manager::Graph* graph) override;

  // PerformanceManager PageNodeObserver Implementation
  void OnPageNodeAdded(const performance_manager::PageNode* page_node) override;
  void OnBeforePageNodeRemoved(
      const performance_manager::PageNode* page_node) override;
  void OnIsVisibleChanged(
      const performance_manager::PageNode* page_node) override;
  void OnIsAudibleChanged(
      const performance_manager::PageNode* page_node) override;

  // Observers
  void AddObserver(ArcSpaceLifecycleObserver* observer);
  void RemoveObserver(ArcSpaceLifecycleObserver* observer);

  // Timing & Tick Simulation (for unit testing without wall-clock sleep)
  void FastForwardBy(base::TimeDelta delta, base::Time current_time);

  // Testing & State Injection Hooks
  void RegisterTabForTesting(const std::string& tab_id,
                             const std::string& space_id,
                             ArcTabLifecyclePhase phase,
                             base::Time time_entered,
                             bool is_pinned = false);
  void SetTabPinnedForTesting(const std::string& tab_id, bool is_pinned);
  void SetTabTopAppForTesting(const std::string& tab_id, bool is_top_app);
  void SetTabAudioForTesting(const std::string& tab_id, bool has_audio);
  void SetTabUnsavedDraftForTesting(const std::string& tab_id, bool has_draft);
  void SetTabSocketsForTesting(const std::string& tab_id, bool has_sockets);
  void SetTabWebRtcForTesting(const std::string& tab_id, bool has_webrtc);
  void SetTabDevToolsForTesting(const std::string& tab_id, bool has_devtools);
  void SetTabMediaPlayingForTesting(const std::string& tab_id, base::Time last_played);
  void SetTabEstimatedMemoryForTesting(const std::string& tab_id, uint64_t mb);
  void SetTabSiteEngagementForTesting(const std::string& tab_id, double engagement);

 private:
  struct TabLifecycleRecord {
    std::string tab_id;
    std::string space_id;
    ArcTabLifecyclePhase phase = ArcTabLifecyclePhase::kActive;
    base::Time time_entered_phase;
    base::Time time_last_media_played;
    bool is_pinned = false;
    bool is_top_app = false;
    bool has_audio = false;
    bool has_unsaved_draft = false;
    bool has_active_sockets = false;
    bool has_active_webrtc = false;
    bool has_devtools = false;
    uint64_t estimated_memory_mb = 100;
    double site_engagement = 0.0;
  };

  TabLifecycleRecord* GetOrCreateRecord(const std::string& tab_id,
                                        const std::string& space_id);
  const TabLifecycleRecord* FindRecord(const std::string& tab_id) const;
  bool IsRecordProtected(const TabLifecycleRecord& record, base::Time now) const;

  void EvaluateTransitions(base::Time now);

  raw_ptr<ArcSidebarModel> sidebar_model_ = nullptr;
  raw_ptr<SpaceTabModelCoordinator> coordinator_ = nullptr;
  std::unique_ptr<ReArcLowSpecGovernor> governor_;
  raw_ptr<performance_manager::Graph> graph_ = nullptr;

  std::map<std::string, TabLifecycleRecord> tab_records_;
  std::string active_space_id_;
  std::string active_tab_id_;
  base::Time simulated_now_;

  base::ObserverList<ArcSpaceLifecycleObserver> observers_;
  base::WeakPtrFactory<ArcSpaceLifecyclePolicy> weak_ptr_factory_{this};
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_LIFECYCLE_ARC_SPACE_LIFECYCLE_POLICY_H_
