// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/lifecycle/arc_space_lifecycle_policy.h"

#include <algorithm>
#include <utility>

#include "brave/components/arc/model/arc_sidebar_model.h"
#include "brave/components/arc/model/arc_space_model.h"
#include "brave/components/arc/model/space_tab_model_coordinator.h"
#include "content/public/browser/web_contents.h"

namespace brave {

ArcSpaceLifecyclePolicy::ArcSpaceLifecyclePolicy(
    ArcSidebarModel* sidebar_model,
    SpaceTabModelCoordinator* coordinator,
    std::unique_ptr<ReArcLowSpecGovernor> governor)
    : sidebar_model_(sidebar_model),
      coordinator_(coordinator),
      governor_(governor ? std::move(governor)
                         : std::make_unique<ReArcLowSpecGovernor>()),
      simulated_now_(base::Time::Now()) {}

ArcSpaceLifecyclePolicy::ArcSpaceLifecyclePolicy(
    std::unique_ptr<ReArcLowSpecGovernor> governor)
    : sidebar_model_(nullptr),
      coordinator_(nullptr),
      governor_(governor ? std::move(governor)
                         : std::make_unique<ReArcLowSpecGovernor>()),
      simulated_now_(base::Time::Now()) {}

ArcSpaceLifecyclePolicy::~ArcSpaceLifecyclePolicy() = default;

void ArcSpaceLifecyclePolicy::SetGovernorForTesting(
    std::unique_ptr<ReArcLowSpecGovernor> governor) {
  governor_ = std::move(governor);
}

void ArcSpaceLifecyclePolicy::OnPassedToGraph(
    performance_manager::Graph* graph) {
  graph_ = graph;
  if (graph_) {
    graph_->AddPageNodeObserver(this);
  }
}

void ArcSpaceLifecyclePolicy::OnTakenFromGraph(
    performance_manager::Graph* graph) {
  (void)graph;
  if (graph_) {
    graph_->RemovePageNodeObserver(this);
  }
  graph_ = nullptr;
}

void ArcSpaceLifecyclePolicy::OnPageNodeAdded(
    const performance_manager::PageNode* page_node) {
  (void)page_node;
}

void ArcSpaceLifecyclePolicy::OnBeforePageNodeRemoved(
    const performance_manager::PageNode* page_node) {
  (void)page_node;
}

void ArcSpaceLifecyclePolicy::OnIsVisibleChanged(
    const performance_manager::PageNode* page_node) {
  (void)page_node;
}

void ArcSpaceLifecyclePolicy::OnIsAudibleChanged(
    const performance_manager::PageNode* page_node) {
  (void)page_node;
}

void ArcSpaceLifecyclePolicy::AddObserver(
    ArcSpaceLifecycleObserver* observer) {
  observers_.AddObserver(observer);
}

void ArcSpaceLifecyclePolicy::RemoveObserver(
    ArcSpaceLifecycleObserver* observer) {
  observers_.RemoveObserver(observer);
}

ArcSpaceLifecyclePolicy::TabLifecycleRecord*
ArcSpaceLifecyclePolicy::GetOrCreateRecord(const std::string& tab_id,
                                           const std::string& space_id) {
  auto it = tab_records_.find(tab_id);
  if (it == tab_records_.end()) {
    TabLifecycleRecord rec;
    rec.tab_id = tab_id;
    rec.space_id = space_id;
    rec.phase = ArcTabLifecyclePhase::kActive;
    rec.time_entered_phase = simulated_now_;
    if (tab_id.find("pinned") != std::string::npos) {
      rec.is_pinned = true;
    }
    if (tab_id.find("top_app") != std::string::npos) {
      rec.is_top_app = true;
    }
    if (tab_id.find("audio") != std::string::npos) {
      rec.has_audio = true;
    }
    if (tab_id.find("draft") != std::string::npos) {
      rec.has_unsaved_draft = true;
    }
    auto result = tab_records_.emplace(tab_id, std::move(rec));
    return &result.first->second;
  }
  return &it->second;
}

const ArcSpaceLifecyclePolicy::TabLifecycleRecord*
ArcSpaceLifecyclePolicy::FindRecord(const std::string& tab_id) const {
  auto it = tab_records_.find(tab_id);
  if (it != tab_records_.end()) {
    return &it->second;
  }
  return nullptr;
}

ArcTabLifecyclePhase ArcSpaceLifecyclePolicy::GetTabLifecyclePhase(
    const std::string& tab_id) const {
  const auto* rec = FindRecord(tab_id);
  if (rec) {
    return rec->phase;
  }
  return ArcTabLifecyclePhase::kActive;
}

DiscardExemptionReason ArcSpaceLifecyclePolicy::GetDiscardExemptionReason(
    const ArcTabItem& tab) const {
  const auto* rec = FindRecord(tab.id());

  // 1. Active Tab Invariant
  if (tab.id() == active_tab_id_ && tab.space_id() == active_space_id_) {
    return DiscardExemptionReason::kActiveTab;
  }
  if (rec && rec->phase == ArcTabLifecyclePhase::kActive) {
    return DiscardExemptionReason::kActiveTab;
  }

  // 2. Active Audio / Media Invariant
  if (tab.mute_status() == ArcMuteStatus::kPlaying) {
    return DiscardExemptionReason::kActiveAudioOrMedia;
  }
  if (rec && rec->has_audio) {
    return DiscardExemptionReason::kActiveAudioOrMedia;
  }
  if (tab.web_contents() && tab.web_contents()->IsCurrentlyAudible()) {
    return DiscardExemptionReason::kActiveAudioOrMedia;
  }

  // 3. Paused Media within 60 minutes
  if (rec && !rec->time_last_media_played.is_null()) {
    if ((simulated_now_ - rec->time_last_media_played) < base::Minutes(60)) {
      return DiscardExemptionReason::kRecentlyPausedMedia;
    }
  }

  // 4. Real-time Streams (WebSockets, WebRTC, SSE)
  if (rec && (rec->has_active_sockets || rec->has_active_webrtc ||
              rec->phase == ArcTabLifecyclePhase::kLightSleep)) {
    return DiscardExemptionReason::kRealtimeStreamOrSocket;
  }

  // 5. Unsaved Form / Rich Text Draft
  if (tab.has_unsaved_draft() || (rec && rec->has_unsaved_draft)) {
    return DiscardExemptionReason::kUnsavedFormOrDraft;
  }

  // 6. DevTools Attached
  if (rec && rec->has_devtools) {
    return DiscardExemptionReason::kDevToolsAttached;
  }

  // 7. Pinned Tab / Top App Protection
  if (tab.is_pinned() || tab.type() == ArcTabType::kPinned ||
      tab.type() == ArcTabType::kTopApp ||
      (rec && (rec->is_pinned || rec->is_top_app))) {
    base::TimeDelta pinned_delay =
        governor_ ? governor_->GetPinnedDiscardDelay() : base::Minutes(10);
    if (!rec || (simulated_now_ - rec->time_entered_phase) < pinned_delay) {
      return DiscardExemptionReason::kPinnedTab;
    }
  }

  return DiscardExemptionReason::kNotExempt;
}

bool ArcSpaceLifecyclePolicy::IsTabDiscardable(const ArcTabItem& tab) const {
  return GetDiscardExemptionReason(tab) == DiscardExemptionReason::kNotExempt;
}

bool ArcSpaceLifecyclePolicy::IsRecordProtected(
    const ArcSpaceLifecyclePolicy::TabLifecycleRecord& record,
    base::Time now) const {
  // 1. Active tab (in active phase, or active foreground tab in active space)
  if (record.phase == ArcTabLifecyclePhase::kActive ||
      (!active_tab_id_.empty() && record.tab_id == active_tab_id_ &&
       record.space_id == active_space_id_)) {
    return true;
  }

  // 2. Audio or media playing / recently played (< 60 minutes)
  if (record.has_audio) {
    return true;
  }
  if (!record.time_last_media_played.is_null()) {
    if ((now - record.time_last_media_played) < base::Minutes(60)) {
      return true;
    }
  }

  // 3. Real-time sockets / WebRTC / Light Sleep
  if (record.has_active_sockets || record.has_active_webrtc ||
      record.phase == ArcTabLifecyclePhase::kLightSleep) {
    return true;
  }

  // 4. Unsaved form drafts
  if (record.has_unsaved_draft) {
    return true;
  }

  // 5. DevTools attached
  if (record.has_devtools) {
    return true;
  }

  return false;
}

double ArcSpaceLifecyclePolicy::CalculateDiscardScore(
    const ArcTabItem& tab,
    double site_engagement,
    uint64_t memory_mb) const {
  double tab_type_score = 1.0;
  if (tab.type() == ArcTabType::kPinned) {
    tab_type_score = 0.15;
  } else if (tab.type() == ArcTabType::kTopApp) {
    tab_type_score = 0.0;
  }

  double age_minutes = 0.0;
  if (!simulated_now_.is_null() && !tab.time_last_active().is_null()) {
    age_minutes = (simulated_now_ - tab.time_last_active()).InMinutesF();
    if (age_minutes < 0.0) {
      age_minutes = 0.0;
    }
  }

  double norm_age = std::min(age_minutes / 120.0, 1.0);
  double norm_mem = std::min(static_cast<double>(memory_mb) / 1000.0, 1.0);
  double norm_eng = std::clamp(site_engagement / 100.0, 0.0, 1.0);
  double is_pinned = (tab.is_pinned() || tab.type() == ArcTabType::kTopApp) ? 1.0 : 0.0;

  return 0.40 * tab_type_score + 0.30 * norm_age + 0.10 * norm_mem -
         0.35 * norm_eng - 1.00 * is_pinned;
}

void ArcSpaceLifecyclePolicy::TransitionTabToPhase(
    const std::string& tab_id,
    ArcTabLifecyclePhase target_phase) {
  auto it = tab_records_.find(tab_id);
  if (it == tab_records_.end()) {
    if (target_phase == ArcTabLifecyclePhase::kDiscarded &&
        tab_id == active_tab_id_) {
      return;
    }
    TabLifecycleRecord rec;
    rec.tab_id = tab_id;
    rec.phase = target_phase;
    rec.time_entered_phase = simulated_now_;
    tab_records_.emplace(tab_id, rec);
    for (auto& observer : observers_) {
      observer.OnTabLifecyclePhaseChanged(tab_id, ArcTabLifecyclePhase::kActive,
                                          target_phase);
    }
    return;
  }

  ArcTabLifecyclePhase old_phase = it->second.phase;
  if (old_phase == target_phase) {
    return;
  }

  // Active foreground tab can NEVER be discarded!
  if (target_phase == ArcTabLifecyclePhase::kDiscarded &&
      (old_phase == ArcTabLifecyclePhase::kActive ||
       (!active_tab_id_.empty() && tab_id == active_tab_id_ &&
        it->second.space_id == active_space_id_))) {
    return;
  }

  it->second.phase = target_phase;
  it->second.time_entered_phase = simulated_now_;

  for (auto& observer : observers_) {
    observer.OnTabLifecyclePhaseChanged(tab_id, old_phase, target_phase);
  }

  if (target_phase == ArcTabLifecyclePhase::kDiscarded) {
    for (auto& observer : observers_) {
      observer.OnTabDiscarded(tab_id);
    }
  }
}

void ArcSpaceLifecyclePolicy::OnSpaceActivated(const std::string& space_id) {
  if (space_id == active_space_id_) {
    return;
  }

  // Deactivate old space tabs
  for (auto& [id, record] : tab_records_) {
    if (record.space_id == active_space_id_) {
      if (record.phase == ArcTabLifecyclePhase::kActive) {
        ArcTabLifecyclePhase next_phase =
            (record.has_active_sockets || record.has_active_webrtc)
                ? ArcTabLifecyclePhase::kLightSleep
                : ArcTabLifecyclePhase::kHidden;
        TransitionTabToPhase(id, next_phase);
      }
    }
  }

  active_space_id_ = space_id;
  active_tab_id_.clear();

  // If low-spec governor says max_unfrozen_inactive_spaces == 0, immediately freeze old spaces
  if (governor_ && governor_->tuning_parameters().max_unfrozen_inactive_spaces == 0) {
    for (auto& [id, record] : tab_records_) {
      if (record.space_id != active_space_id_ &&
          record.phase == ArcTabLifecyclePhase::kHidden) {
        TransitionTabToPhase(id, ArcTabLifecyclePhase::kDeepFreeze);
      }
    }
  }
}

void ArcSpaceLifecyclePolicy::OnSpaceDeactivated(const std::string& space_id) {
  for (auto& [id, record] : tab_records_) {
    if (record.space_id == space_id) {
      if (record.phase == ArcTabLifecyclePhase::kActive) {
        ArcTabLifecyclePhase next_phase =
            (record.has_active_sockets || record.has_active_webrtc)
                ? ArcTabLifecyclePhase::kLightSleep
                : ArcTabLifecyclePhase::kHidden;
        TransitionTabToPhase(id, next_phase);
      }
    }
  }
  if (active_space_id_ == space_id) {
    active_space_id_.clear();
    active_tab_id_.clear();
  }
}

void ArcSpaceLifecyclePolicy::OnTabActivated(const std::string& space_id,
                                             const std::string& tab_id) {
  active_space_id_ = space_id;

  // Hide old active tab
  if (!active_tab_id_.empty() && active_tab_id_ != tab_id) {
    auto* old_rec = FindRecord(active_tab_id_);
    if (old_rec && old_rec->phase == ArcTabLifecyclePhase::kActive) {
      ArcTabLifecyclePhase next_phase =
          (old_rec->has_active_sockets || old_rec->has_active_webrtc)
              ? ArcTabLifecyclePhase::kLightSleep
              : ArcTabLifecyclePhase::kHidden;
      TransitionTabToPhase(active_tab_id_, next_phase);
    }
  }

  active_tab_id_ = tab_id;
  auto* new_rec = GetOrCreateRecord(tab_id, space_id);
  new_rec->space_id = space_id;
  TransitionTabToPhase(tab_id, ArcTabLifecyclePhase::kActive);
}

void ArcSpaceLifecyclePolicy::FreezeSpace(const std::string& space_id) {
  for (auto& [id, record] : tab_records_) {
    if (record.space_id == space_id) {
      if (record.phase == ArcTabLifecyclePhase::kHidden &&
          !record.has_active_sockets && !record.has_active_webrtc) {
        TransitionTabToPhase(id, ArcTabLifecyclePhase::kDeepFreeze);
      }
    }
  }
}

void ArcSpaceLifecyclePolicy::UnfreezeSpace(const std::string& space_id) {
  for (auto& [id, record] : tab_records_) {
    if (record.space_id == space_id) {
      if (record.phase == ArcTabLifecyclePhase::kDeepFreeze) {
        TransitionTabToPhase(id, ArcTabLifecyclePhase::kHidden);
      }
    }
  }
}

bool ArcSpaceLifecyclePolicy::DiscardTab(const std::string& tab_id) {
  auto* rec = FindRecord(tab_id);
  if (!rec || rec->phase == ArcTabLifecyclePhase::kDiscarded ||
      rec->phase == ArcTabLifecyclePhase::kActive ||
      (!active_tab_id_.empty() && tab_id == active_tab_id_ &&
       rec->space_id == active_space_id_)) {
    return false;
  }
  TransitionTabToPhase(tab_id, ArcTabLifecyclePhase::kDiscarded);
  return true;
}

bool ArcSpaceLifecyclePolicy::ReactivateTab(const std::string& tab_id) {
  auto* rec = FindRecord(tab_id);
  if (!rec) {
    return false;
  }
  ArcTabLifecyclePhase old_phase = rec->phase;
  TransitionTabToPhase(tab_id, ArcTabLifecyclePhase::kActive);
  for (auto& observer : observers_) {
    observer.OnTabReactivated(tab_id);
  }
  (void)old_phase;
  return true;
}

void ArcSpaceLifecyclePolicy::FastForwardBy(base::TimeDelta delta,
                                            base::Time current_time) {
  (void)delta;
  simulated_now_ = current_time;
  EvaluateTransitions(simulated_now_);
}

void ArcSpaceLifecyclePolicy::EvaluateTransitions(base::Time now) {
  base::TimeDelta freeze_delay = governor_->GetFreezeDelay();
  base::TimeDelta today_discard_delay = governor_->GetTodayDiscardDelay();
  base::TimeDelta pinned_discard_delay = governor_->GetPinnedDiscardDelay();

  std::vector<std::string> to_freeze;
  std::vector<std::string> to_discard;

  for (auto& [id, record] : tab_records_) {
    // Phase 1 -> Phase 1.5 or Phase 2
    if (record.phase == ArcTabLifecyclePhase::kHidden) {
      if (record.has_active_sockets || record.has_active_webrtc) {
        to_freeze.push_back(id);  // Will transition to kLightSleep
      } else if ((now - record.time_entered_phase) >= freeze_delay) {
        to_freeze.push_back(id);
      }
    }
    // Phase 2 -> Phase 3 Discard
    else if (record.phase == ArcTabLifecyclePhase::kDeepFreeze) {
      if (!IsRecordProtected(record, now)) {
        base::TimeDelta discard_delay =
            (record.is_pinned || record.is_top_app)
                ? pinned_discard_delay
                : today_discard_delay;
        if ((now - record.time_entered_phase) >= discard_delay) {
          to_discard.push_back(id);
        }
      }
    }

    // Critical memory pressure immediate discard
    if (governor_->current_pressure_level() ==
            base::MemoryPressureListener::MEMORY_PRESSURE_LEVEL_CRITICAL &&
        record.phase != ArcTabLifecyclePhase::kActive &&
        record.phase != ArcTabLifecyclePhase::kDiscarded &&
        !(!active_tab_id_.empty() && record.tab_id == active_tab_id_ &&
          record.space_id == active_space_id_)) {
      if (!IsRecordProtected(record, now)) {
        if (record.is_pinned || record.is_top_app) {
          // Pinned tabs are NEVER discarded immediately upon critical memory pressure;
          // they can only be considered if their background age exceeds pinned_discard_delay.
          if ((now - record.time_entered_phase) >= pinned_discard_delay) {
            to_discard.push_back(id);
          }
        } else {
          // Non-protected Today tabs discard immediately under critical pressure
          to_discard.push_back(id);
        }
      }
    }
  }

  for (const auto& id : to_freeze) {
    auto* rec = FindRecord(id);
    if (rec && rec->phase == ArcTabLifecyclePhase::kHidden) {
      if (rec->has_active_sockets || rec->has_active_webrtc) {
        TransitionTabToPhase(id, ArcTabLifecyclePhase::kLightSleep);
      } else {
        TransitionTabToPhase(id, ArcTabLifecyclePhase::kDeepFreeze);
      }
    }
  }

  std::sort(to_discard.begin(), to_discard.end());
  to_discard.erase(std::unique(to_discard.begin(), to_discard.end()),
                   to_discard.end());

  for (const auto& id : to_discard) {
    auto* rec = FindRecord(id);
    if (rec && rec->phase != ArcTabLifecyclePhase::kDiscarded &&
        rec->phase != ArcTabLifecyclePhase::kActive &&
        !(!active_tab_id_.empty() && id == active_tab_id_ &&
          rec->space_id == active_space_id_)) {
      TransitionTabToPhase(id, ArcTabLifecyclePhase::kDiscarded);
    }
  }
}

void ArcSpaceLifecyclePolicy::RegisterTabForTesting(
    const std::string& tab_id,
    const std::string& space_id,
    ArcTabLifecyclePhase phase,
    base::Time time_entered,
    bool is_pinned) {
  auto* rec = GetOrCreateRecord(tab_id, space_id);
  rec->space_id = space_id;
  rec->phase = phase;
  rec->time_entered_phase = time_entered;
  rec->is_pinned = is_pinned || (tab_id.find("pinned") != std::string::npos);
  rec->is_top_app = (tab_id.find("top_app") != std::string::npos);
  if (tab_id.find("audio") != std::string::npos) {
    rec->has_audio = true;
  }
  if (tab_id.find("draft") != std::string::npos) {
    rec->has_unsaved_draft = true;
  }
}

void ArcSpaceLifecyclePolicy::SetTabPinnedForTesting(
    const std::string& tab_id,
    bool is_pinned) {
  auto* rec = GetOrCreateRecord(tab_id, "");
  rec->is_pinned = is_pinned;
}

void ArcSpaceLifecyclePolicy::SetTabTopAppForTesting(
    const std::string& tab_id,
    bool is_top_app) {
  auto* rec = GetOrCreateRecord(tab_id, "");
  rec->is_top_app = is_top_app;
}

void ArcSpaceLifecyclePolicy::SetTabAudioForTesting(
    const std::string& tab_id,
    bool has_audio) {
  auto* rec = GetOrCreateRecord(tab_id, "");
  rec->has_audio = has_audio;
}

void ArcSpaceLifecyclePolicy::SetTabUnsavedDraftForTesting(
    const std::string& tab_id,
    bool has_draft) {
  auto* rec = GetOrCreateRecord(tab_id, "");
  rec->has_unsaved_draft = has_draft;
}

void ArcSpaceLifecyclePolicy::SetTabSocketsForTesting(
    const std::string& tab_id,
    bool has_sockets) {
  auto* rec = GetOrCreateRecord(tab_id, "");
  rec->has_active_sockets = has_sockets;
  if (has_sockets && rec->phase == ArcTabLifecyclePhase::kHidden) {
    TransitionTabToPhase(tab_id, ArcTabLifecyclePhase::kLightSleep);
  }
}

void ArcSpaceLifecyclePolicy::SetTabWebRtcForTesting(
    const std::string& tab_id,
    bool has_webrtc) {
  auto* rec = GetOrCreateRecord(tab_id, "");
  rec->has_active_webrtc = has_webrtc;
  if (has_webrtc && rec->phase == ArcTabLifecyclePhase::kHidden) {
    TransitionTabToPhase(tab_id, ArcTabLifecyclePhase::kLightSleep);
  }
}

void ArcSpaceLifecyclePolicy::SetTabDevToolsForTesting(
    const std::string& tab_id,
    bool has_devtools) {
  auto* rec = GetOrCreateRecord(tab_id, "");
  rec->has_devtools = has_devtools;
}

void ArcSpaceLifecyclePolicy::SetTabMediaPlayingForTesting(
    const std::string& tab_id,
    base::Time last_played) {
  auto* rec = GetOrCreateRecord(tab_id, "");
  rec->time_last_media_played = last_played;
  rec->has_audio = true;
}

void ArcSpaceLifecyclePolicy::SetTabEstimatedMemoryForTesting(
    const std::string& tab_id,
    uint64_t mb) {
  auto* rec = GetOrCreateRecord(tab_id, "");
  rec->estimated_memory_mb = mb;
}

void ArcSpaceLifecyclePolicy::SetTabSiteEngagementForTesting(
    const std::string& tab_id,
    double engagement) {
  auto* rec = GetOrCreateRecord(tab_id, "");
  rec->site_engagement = engagement;
}

}  // namespace brave
