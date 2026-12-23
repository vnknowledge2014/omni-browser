// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_ARC_ARC_SIDEBAR_VIEW_H_
#define BRAVE_BROWSER_UI_ARC_ARC_SIDEBAR_VIEW_H_

#include <memory>
#include <string>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/model/arc_model_observers.h"
#include "brave/components/arc/model/arc_sidebar_model.h"
#include "brave/components/arc/model/arc_space_model.h"
#include "brave/components/arc/model/space_tab_model_coordinator.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/views/button.h"
#include "ui/views/view.h"

namespace brave {

// Tier 1: Window Control Header
class ARC_EXPORT ArcWindowHeaderView : public views::View {
 public:
  ArcWindowHeaderView(views::Button::PressedCallback toggle_callback);
  ~ArcWindowHeaderView() override = default;

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

  views::Button* toggle_button() const { return toggle_button_; }
  views::Button* back_button() const { return back_button_; }
  views::Button* forward_button() const { return forward_button_; }
  views::Button* reload_button() const { return reload_button_; }

  void SetTrafficLightsOffset(int offset);
  int traffic_lights_offset() const { return traffic_lights_offset_; }

  bool HitTestInteractiveControls(const gfx::Point& pt) const;

 private:
  int traffic_lights_offset_ = 0;
  raw_ptr<views::Button> toggle_button_ = nullptr;
  raw_ptr<views::Button> back_button_ = nullptr;
  raw_ptr<views::Button> forward_button_ = nullptr;
  raw_ptr<views::Button> reload_button_ = nullptr;
};

// Tier 2: Profile Top Apps View
class ARC_EXPORT ArcProfileTopAppsView : public views::View {
 public:
  ArcProfileTopAppsView();
  ~ArcProfileTopAppsView() override = default;

  void SetTopApps(const std::vector<std::unique_ptr<ArcTabItem>>& apps);
  void SetTopAppIds(const std::vector<std::string>& app_ids);
  const std::vector<std::string>& top_apps() const { return app_ids_; }

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

 private:
  std::vector<std::string> app_ids_;
  std::vector<views::View*> tile_views_;
};

// Tier 3: Spaces Carousel View
class ARC_EXPORT ArcSpacesCarouselView : public views::View {
 public:
  explicit ArcSpacesCarouselView(SpaceTabModelCoordinator* coordinator);
  ~ArcSpacesCarouselView() override = default;

  void UpdateSpaces(const std::vector<ArcSpaceModel*>& spaces, const std::string& active_space_id);
  const std::string& active_space_id() const { return active_space_id_; }

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

 private:
  raw_ptr<SpaceTabModelCoordinator> coordinator_ = nullptr;
  std::string active_space_id_;
  std::vector<std::string> space_ids_;
  std::vector<views::Button*> space_pills_;
};

// Tier 4: Pinned Tabs Tree View
class ARC_EXPORT ArcPinnedTabsTreeView : public views::View {
 public:
  ArcPinnedTabsTreeView();
  ~ArcPinnedTabsTreeView() override = default;

  void SetPinnedItems(const std::vector<std::unique_ptr<ArcTabItem>>& items);
  size_t item_count() const { return item_views_.size(); }

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

 private:
  std::vector<views::View*> item_views_;
};

// Tier 5: Today Tabs List View
class ARC_EXPORT ArcTodayTabsListView : public views::View {
 public:
  explicit ArcTodayTabsListView(SpaceTabModelCoordinator* coordinator);
  ~ArcTodayTabsListView() override = default;

  void SetTodayTabs(const std::vector<std::unique_ptr<ArcTabItem>>& tabs);
  size_t tab_count() const { return tab_views_.size(); }

  views::Button* clear_button() const { return clear_button_; }
  views::Button* new_tab_button() const { return new_tab_button_; }

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

 private:
  raw_ptr<SpaceTabModelCoordinator> coordinator_ = nullptr;
  raw_ptr<views::Button> clear_button_ = nullptr;
  raw_ptr<views::Button> new_tab_button_ = nullptr;
  std::vector<views::View*> tab_views_;
};

// Tier 6: Audio Pill View
class ARC_EXPORT ArcAudioPillView : public views::View {
 public:
  ArcAudioPillView();
  ~ArcAudioPillView() override = default;

  void SetPlaying(bool playing);
  bool is_playing() const { return is_playing_; }
  void SetMuted(bool muted);
  bool is_muted() const { return is_muted_; }
  void SetMediaTitle(const std::string& title);
  const std::string& media_title() const { return media_title_; }

  views::Button* play_pause_button() const { return play_pause_button_; }
  views::Button* mute_button() const { return mute_button_; }

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

 private:
  bool is_playing_ = false;
  bool is_muted_ = false;
  std::string media_title_;
  raw_ptr<views::Button> play_pause_button_ = nullptr;
  raw_ptr<views::Button> mute_button_ = nullptr;
};

// Tier 7: Library Button View
class ARC_EXPORT ArcLibraryButtonView : public views::View {
 public:
  ArcLibraryButtonView();
  ~ArcLibraryButtonView() override = default;

  void SetBadgeCount(int count) { badge_count_ = count; }
  int badge_count() const { return badge_count_; }

  views::Button* button() const { return button_; }

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

 private:
  int badge_count_ = 0;
  raw_ptr<views::Button> button_ = nullptr;
};

class ARC_EXPORT ArcShieldsStatusView;

// Tier 1.5: Sidebar URL Pill + Hover-Revealed Site Control Center (Shields / Boosts / Split / Copy)
class ARC_EXPORT ArcSidebarUrlPillView : public views::View {
 public:
  ArcSidebarUrlPillView();
  ~ArcSidebarUrlPillView() override = default;

  void SetDisplayUrl(const std::string& raw_url);
  const std::string& display_host() const { return display_host_; }

  void SetHovered(bool hovered);
  bool is_hovered() const { return is_hovered_; }

  views::Button* url_button() const { return url_button_; }
  ArcShieldsStatusView* shields_status_view() const { return shields_status_view_; }
  views::Button* boost_button() const { return boost_button_; }
  views::Button* split_button() const { return split_button_; }
  views::Button* copy_url_button() const { return copy_url_button_; }

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

 private:
  std::string display_host_ = "arc.net";
  bool is_hovered_ = false;
  raw_ptr<views::Button> url_button_ = nullptr;
  raw_ptr<ArcShieldsStatusView> shields_status_view_ = nullptr;
  raw_ptr<views::Button> boost_button_ = nullptr;
  raw_ptr<views::Button> split_button_ = nullptr;
  raw_ptr<views::Button> copy_url_button_ = nullptr;
};

// The Complete Authentic Arc.app Vertical Sidebar View
class ARC_EXPORT ArcSidebarView : public views::View,
                                  public ArcSidebarModelObserver,
                                  public ArcSpaceModelObserver {
 public:
  static constexpr int kDefaultSidebarWidth = 320;
  static constexpr int kMinSidebarWidth = 180;
  static constexpr int kMaxSidebarWidth = 500;
  static constexpr int kEdgeGrabberWidth = 6;

  ArcSidebarView(ArcSidebarModel* sidebar_model,
                 SpaceTabModelCoordinator* coordinator);
  ~ArcSidebarView() override;

  // View Geometry & Layout
  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;
  int GetPreferredWidth() const;

  // Presentation State
  ArcSidebarMode sidebar_mode() const { return sidebar_mode_; }
  void SetSidebarMode(ArcSidebarMode mode);
  void ToggleSidebar();  // Cmd+S
  bool IsFloating() const { return sidebar_mode_ == ArcSidebarMode::kFloating; }
  bool IsAnchored() const { return sidebar_mode_ == ArcSidebarMode::kAnchored; }
  bool IsHidden() const { return sidebar_mode_ == ArcSidebarMode::kHidden; }

  // Child Zone Accessors
  ArcWindowHeaderView* header_view() const { return header_view_; }
  ArcSidebarUrlPillView* url_pill_view() const { return url_pill_view_; }
  ArcProfileTopAppsView* top_apps_view() const { return top_apps_view_; }
  ArcSpacesCarouselView* carousel_view() const { return carousel_view_; }
  ArcPinnedTabsTreeView* pinned_tree_view() const { return pinned_tree_view_; }
  ArcTodayTabsListView* today_tabs_view() const { return today_tabs_view_; }
  ArcAudioPillView* audio_pill_view() const { return audio_pill_view_; }
  ArcLibraryButtonView* library_button() const { return library_button_; }
  ArcShieldsStatusView* shields_status_view() const { return shields_status_view_; }

  // ArcSidebarModelObserver
  void OnSpaceAdded(ArcSidebarModel* model, ArcSpaceModel* space, size_t index) override;
  void OnSpaceRemoved(ArcSidebarModel* model, const std::string& space_id) override;
  void OnActiveSpaceChanged(ArcSidebarModel* model,
                            const std::string& old_space_id,
                            const std::string& new_space_id) override;
  void OnTopAppsChanged(ArcSidebarModel* model, const std::string& profile_id) override;
  void OnSidebarModeChanged(ArcSidebarModel* model, ArcSidebarMode mode) override;
  void OnSidebarWidthChanged(ArcSidebarModel* model, int new_width) override;
  void OnTodayTabsArchived(ArcSidebarModel* model, const std::string& space_id, size_t count) override;

  // ArcSpaceModelObserver
  void OnTabAdded(ArcSpaceModel* space, ArcTabItem* tab) override;
  void OnTabRemoved(ArcSpaceModel* space, const std::string& tab_id) override;
  void OnTabMoved(ArcSpaceModel* space, ArcTabItem* tab, size_t old_idx, size_t new_idx) override;
  void OnTabUpdated(ArcSpaceModel* space, ArcTabItem* tab) override;
  void OnActiveTabChanged(ArcSpaceModel* space, ArcTabItem* old_tab, ArcTabItem* new_tab) override;

  // Mouse & Hover Handling
  void OnMouseEntered() override;
  void OnMouseExited() override;

  // Traffic lights & CSD offset coordination
  void SetTrafficLightsOffset(int offset);
  int traffic_lights_offset() const;
  void OnTrafficLightsPositionChanged(const gfx::Point& origin);

  void RefreshActiveSpace();

  base::WeakPtr<ArcSidebarView> GetWeakPtr() {
    return weak_factory_.GetWeakPtr();
  }

 private:
  raw_ptr<ArcSidebarModel> sidebar_model_ = nullptr;
  raw_ptr<SpaceTabModelCoordinator> coordinator_ = nullptr;
  ArcSidebarMode sidebar_mode_ = ArcSidebarMode::kAnchored;
  int sidebar_width_ = kDefaultSidebarWidth;

  raw_ptr<ArcWindowHeaderView> header_view_ = nullptr;
  raw_ptr<ArcSidebarUrlPillView> url_pill_view_ = nullptr;
  raw_ptr<ArcProfileTopAppsView> top_apps_view_ = nullptr;
  raw_ptr<ArcSpacesCarouselView> carousel_view_ = nullptr;
  raw_ptr<ArcPinnedTabsTreeView> pinned_tree_view_ = nullptr;
  raw_ptr<ArcTodayTabsListView> today_tabs_view_ = nullptr;
  raw_ptr<ArcAudioPillView> audio_pill_view_ = nullptr;
  raw_ptr<ArcLibraryButtonView> library_button_ = nullptr;
  raw_ptr<ArcShieldsStatusView> shields_status_view_ = nullptr;

  base::WeakPtrFactory<ArcSidebarView> weak_factory_{this};
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_ARC_ARC_SIDEBAR_VIEW_H_
