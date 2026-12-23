// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/arc/arc_sidebar_view.h"

#include <algorithm>
#include "base/functional/bind.h"
#include "brave/browser/ui/arc/brave_shields_arc_binding.h"

namespace brave {

// Tier 1: ArcWindowHeaderView
ArcWindowHeaderView::ArcWindowHeaderView(views::Button::PressedCallback toggle_callback) {
  toggle_button_ = AddChildView(std::make_unique<views::Button>(toggle_callback));
  toggle_button_->SetText("SidebarToggle");

  back_button_ = AddChildView(std::make_unique<views::Button>(base::RepeatingClosure{}));
  back_button_->SetText("Back");

  forward_button_ = AddChildView(std::make_unique<views::Button>(base::RepeatingClosure{}));
  forward_button_->SetText("Forward");

  reload_button_ = AddChildView(std::make_unique<views::Button>(base::RepeatingClosure{}));
  reload_button_->SetText("Reload");
}

void ArcWindowHeaderView::Layout(PassKey) {
  int w = width();
  int h = height();
  int btn_size = 24;
  int pad = 8;
  int y = (h - btn_size) / 2;
  int start_x = traffic_lights_offset_ > 0 ? traffic_lights_offset_ : pad;

  // Window header controls: Toggle on left, Nav buttons
  toggle_button_->SetBounds(start_x, y, btn_size, btn_size);
  back_button_->SetBounds(start_x + 32, y, btn_size, btn_size);
  forward_button_->SetBounds(start_x + 60, y, btn_size, btn_size);
  reload_button_->SetBounds(std::max(start_x + 90, w - btn_size - pad), y, btn_size, btn_size);
}

gfx::Size ArcWindowHeaderView::GetPreferredSize() const {
  return gfx::Size(width(), 38);
}

void ArcWindowHeaderView::SetTrafficLightsOffset(int offset) {
  if (traffic_lights_offset_ != offset) {
    traffic_lights_offset_ = offset;
    DeprecatedLayoutImmediately();
  }
}

bool ArcWindowHeaderView::HitTestInteractiveControls(const gfx::Point& pt) const {
  if (toggle_button_ && toggle_button_->bounds().Contains(pt)) return true;
  if (back_button_ && back_button_->bounds().Contains(pt)) return true;
  if (forward_button_ && forward_button_->bounds().Contains(pt)) return true;
  if (reload_button_ && reload_button_->bounds().Contains(pt)) return true;
  return false;
}

// Tier 1.5: ArcSidebarUrlPillView (Clean Domain Pill + Hover Site Control Center)
ArcSidebarUrlPillView::ArcSidebarUrlPillView() {
  url_button_ = AddChildView(std::make_unique<views::Button>(base::RepeatingClosure{}));
  url_button_->SetText(display_host_);

  shields_status_view_ = AddChildView(std::make_unique<ArcShieldsStatusView>());
  boost_button_ = AddChildView(std::make_unique<views::Button>(base::RepeatingClosure{}));
  boost_button_->SetText("Boost");

  split_button_ = AddChildView(std::make_unique<views::Button>(base::RepeatingClosure{}));
  split_button_->SetText("Split");

  copy_url_button_ = AddChildView(std::make_unique<views::Button>(base::RepeatingClosure{}));
  copy_url_button_->SetText("Copy");

  SetHovered(false);
}

void ArcSidebarUrlPillView::SetDisplayUrl(const std::string& raw_url) {
  std::string clean = raw_url;
  auto scheme_pos = clean.find("://");
  if (scheme_pos != std::string::npos) {
    clean = clean.substr(scheme_pos + 3);
  }
  auto slash_pos = clean.find('/');
  if (slash_pos != std::string::npos) {
    clean = clean.substr(0, slash_pos);
  }
  if (clean.rfind("www.", 0) == 0 && clean.size() > 4) {
    clean = clean.substr(4);
  }
  display_host_ = clean.empty() ? "arc.net" : clean;
  if (url_button_) {
    url_button_->SetText(display_host_);
  }
}

void ArcSidebarUrlPillView::SetHovered(bool hovered) {
  is_hovered_ = hovered;
  if (shields_status_view_) shields_status_view_->SetVisible(hovered);
  if (boost_button_) boost_button_->SetVisible(hovered);
  if (split_button_) split_button_->SetVisible(hovered);
  if (copy_url_button_) copy_url_button_->SetVisible(hovered);
  DeprecatedLayoutImmediately();
}

void ArcSidebarUrlPillView::Layout(PassKey) {
  int pad = 8;
  int pill_h = std::max(0, height() - 6);
  int y = (height() - pill_h) / 2;
  int avail_w = std::max(0, width() - 2 * pad);

  if (!is_hovered_) {
    url_button_->SetBounds(pad, y, avail_w, pill_h);
    return;
  }

  int action_cluster_w = std::min(avail_w / 2, 112);
  int url_w = std::max(0, avail_w - action_cluster_w - 4);
  url_button_->SetBounds(pad, y, url_w, pill_h);

  int x = pad + url_w + 4;
  int icon_w = std::max(0, action_cluster_w / 4);
  shields_status_view_->SetBounds(x, y, icon_w, pill_h);
  boost_button_->SetBounds(x + icon_w, y, icon_w, pill_h);
  split_button_->SetBounds(x + 2 * icon_w, y, icon_w, pill_h);
  copy_url_button_->SetBounds(x + 3 * icon_w, y, icon_w, pill_h);
}

gfx::Size ArcSidebarUrlPillView::GetPreferredSize() const {
  return gfx::Size(width(), 34);
}

// Tier 2: ArcProfileTopAppsView
ArcProfileTopAppsView::ArcProfileTopAppsView() = default;

void ArcProfileTopAppsView::SetTopApps(const std::vector<std::unique_ptr<ArcTabItem>>& apps) {
  std::vector<std::string> ids;
  for (const auto& a : apps) {
    if (a) ids.push_back(a->title().empty() ? a->id() : a->title());
  }
  SetTopAppIds(ids);
}

void ArcProfileTopAppsView::SetTopAppIds(const std::vector<std::string>& app_ids) {
  app_ids_ = app_ids;
  tile_views_.clear();
  RemoveAllChildViews();
  for (const auto& id : app_ids_) {
    auto tile = std::make_unique<views::Button>(base::RepeatingClosure{});
    tile->SetText(id);
    tile_views_.push_back(AddChildView(std::move(tile)));
  }
  DeprecatedLayoutImmediately();
}

void ArcProfileTopAppsView::Layout(PassKey) {
  int pad = 8;
  int tile_size = 36;
  int x = pad;
  int y = (height() - tile_size) / 2;

  for (auto* tile : tile_views_) {
    tile->SetBounds(x, y, tile_size, tile_size);
    x += tile_size + pad;
  }
}

gfx::Size ArcProfileTopAppsView::GetPreferredSize() const {
  return gfx::Size(width(), 48);
}

// Tier 3: ArcSpacesCarouselView
ArcSpacesCarouselView::ArcSpacesCarouselView(SpaceTabModelCoordinator* coordinator)
    : coordinator_(coordinator) {}

void ArcSpacesCarouselView::UpdateSpaces(
    const std::vector<ArcSpaceModel*>& spaces,
    const std::string& active_space_id) {
  active_space_id_ = active_space_id;
  space_ids_.clear();
  space_pills_.clear();
  RemoveAllChildViews();

  for (ArcSpaceModel* sp : spaces) {
    if (!sp) continue;
    std::string s_id = sp->space_id();
    space_ids_.push_back(s_id);

    auto pill = std::make_unique<views::Button>([this, s_id]() {
      if (coordinator_) {
        coordinator_->ActivateSpace(s_id);
      }
    });
    pill->SetText(sp->title());
    space_pills_.push_back(AddChildView(std::move(pill)));
  }
  DeprecatedLayoutImmediately();
}

void ArcSpacesCarouselView::Layout(PassKey) {
  int pad = 6;
  int pill_h = 28;
  int x = pad;
  int y = (height() - pill_h) / 2;

  for (size_t i = 0; i < space_pills_.size(); ++i) {
    int pill_w = 70;
    space_pills_[i]->SetBounds(x, y, pill_w, pill_h);
    x += pill_w + pad;
  }
}

gfx::Size ArcSpacesCarouselView::GetPreferredSize() const {
  return gfx::Size(width(), 36);
}

// Tier 4: ArcPinnedTabsTreeView
ArcPinnedTabsTreeView::ArcPinnedTabsTreeView() = default;

void ArcPinnedTabsTreeView::SetPinnedItems(const std::vector<std::unique_ptr<ArcTabItem>>& items) {
  item_views_.clear();
  RemoveAllChildViews();

  for (const auto& item : items) {
    if (!item) continue;
    auto btn = std::make_unique<views::Button>(base::RepeatingClosure{});
    btn->SetText(item->title());
    item_views_.push_back(AddChildView(std::move(btn)));
  }
  DeprecatedLayoutImmediately();
}

void ArcPinnedTabsTreeView::Layout(PassKey) {
  int y = 4;
  int row_h = 28;
  int pad = 8;
  int w = std::max(0, width() - 2 * pad);

  for (auto* v : item_views_) {
    v->SetBounds(pad, y, w, row_h);
    y += row_h + 2;
  }
}

gfx::Size ArcPinnedTabsTreeView::GetPreferredSize() const {
  int h = static_cast<int>(item_views_.size()) * 30 + 8;
  return gfx::Size(width(), std::max(h, 40));
}

// Tier 5: ArcTodayTabsListView (Hairline Clear Divider + Top "+ New Tab" Row + Today Tabs)
ArcTodayTabsListView::ArcTodayTabsListView(SpaceTabModelCoordinator* coordinator)
    : coordinator_(coordinator) {
  clear_button_ = AddChildView(std::make_unique<views::Button>([this]() {
    if (coordinator_) {
      coordinator_->ArchiveInactiveTodayTabs();
    }
  }));
  clear_button_->SetText("Clear");

  new_tab_button_ = AddChildView(std::make_unique<views::Button>(base::RepeatingClosure{}));
  new_tab_button_->SetText("+ New Tab");
}

void ArcTodayTabsListView::SetTodayTabs(const std::vector<std::unique_ptr<ArcTabItem>>& tabs) {
  tab_views_.clear();
  RemoveAllChildViews();

  // Hairline divider right-aligned Clear button + full-width "+ New Tab" row at top
  clear_button_ = AddChildView(std::make_unique<views::Button>([this]() {
    if (coordinator_) {
      coordinator_->ArchiveInactiveTodayTabs();
    }
  }));
  clear_button_->SetText("Clear");

  new_tab_button_ = AddChildView(std::make_unique<views::Button>(base::RepeatingClosure{}));
  new_tab_button_->SetText("+ New Tab");

  for (const auto& tab : tabs) {
    if (!tab) continue;
    auto tab_btn = std::make_unique<views::Button>(base::RepeatingClosure{});
    tab_btn->SetText(tab->title());
    tab_views_.push_back(AddChildView(std::move(tab_btn)));
  }
  DeprecatedLayoutImmediately();
}

void ArcTodayTabsListView::Layout(PassKey) {
  int pad = 8;
  int w = std::max(0, width() - 2 * pad);
  int y = 2;

  // Hairline divider with subtle right-aligned Clear control
  int clear_w = std::min(52, w);
  clear_button_->SetBounds(pad + w - clear_w, y, clear_w, 18);
  y += 22;

  // Authentic Arc.app "+ New Tab" row sits at the TOP of Today Tabs
  new_tab_button_->SetBounds(pad, y, w, 28);
  y += 30;

  int row_h = 28;
  for (auto* v : tab_views_) {
    v->SetBounds(pad, y, w, row_h);
    y += row_h + 2;
  }
}

gfx::Size ArcTodayTabsListView::GetPreferredSize() const {
  int h = 54 + static_cast<int>(tab_views_.size()) * 30;
  return gfx::Size(width(), std::max(h, 60));
}

// Tier 6: ArcAudioPillView
ArcAudioPillView::ArcAudioPillView() {
  play_pause_button_ = AddChildView(std::make_unique<views::Button>([this]() {
    SetPlaying(!is_playing_);
  }));
  play_pause_button_->SetText("Play");

  mute_button_ = AddChildView(std::make_unique<views::Button>([this]() {
    SetMuted(!is_muted_);
  }));
  mute_button_->SetText("Mute");
}

void ArcAudioPillView::SetPlaying(bool playing) {
  is_playing_ = playing;
  play_pause_button_->SetText(playing ? "Pause" : "Play");
}

void ArcAudioPillView::SetMuted(bool muted) {
  is_muted_ = muted;
  mute_button_->SetText(muted ? "Unmute" : "Mute");
}

void ArcAudioPillView::SetMediaTitle(const std::string& title) {
  media_title_ = title;
}

void ArcAudioPillView::Layout(PassKey) {
  int pad = 8;
  int btn_w = 48;
  int btn_h = 24;
  int y = (height() - btn_h) / 2;

  play_pause_button_->SetBounds(pad, y, btn_w, btn_h);
  mute_button_->SetBounds(pad + btn_w + 6, y, btn_w, btn_h);
}

gfx::Size ArcAudioPillView::GetPreferredSize() const {
  return gfx::Size(width(), 36);
}

// Tier 7: ArcLibraryButtonView
ArcLibraryButtonView::ArcLibraryButtonView() {
  button_ = AddChildView(std::make_unique<views::Button>(base::RepeatingClosure{}));
  button_->SetText("Library");
}

void ArcLibraryButtonView::Layout(PassKey) {
  int pad = 8;
  int h = height() - 8;
  button_->SetBounds(pad, 4, std::max(0, width() - 2 * pad), std::max(0, h));
}

gfx::Size ArcLibraryButtonView::GetPreferredSize() const {
  return gfx::Size(width(), 32);
}

// ArcSidebarView Implementation
ArcSidebarView::ArcSidebarView(ArcSidebarModel* sidebar_model,
                               SpaceTabModelCoordinator* coordinator)
    : sidebar_model_(sidebar_model),
      coordinator_(coordinator),
      sidebar_mode_(sidebar_model ? sidebar_model->sidebar_mode() : ArcSidebarMode::kAnchored),
      sidebar_width_(sidebar_model ? sidebar_model->sidebar_width() : kDefaultSidebarWidth) {
  if (sidebar_model_) {
    sidebar_model_->AddObserver(this);
  }

  // Construct Authentic Arc.app Vertical Hierarchy:
  // Header -> URL Pill (with inline hover Shields) -> Favorites -> Pinned -> Today (+ New Tab at top)
  // -> Contextual Audio Pill -> Bottom Dock (Library on left + Spaces Switcher on center/right)
  header_view_ = AddChildView(std::make_unique<ArcWindowHeaderView>(
      base::BindRepeating(&ArcSidebarView::ToggleSidebar, base::Unretained(this))));
  url_pill_view_ = AddChildView(std::make_unique<ArcSidebarUrlPillView>());
  shields_status_view_ = url_pill_view_->shields_status_view();

  top_apps_view_ = AddChildView(std::make_unique<ArcProfileTopAppsView>());
  pinned_tree_view_ = AddChildView(std::make_unique<ArcPinnedTabsTreeView>());
  today_tabs_view_ = AddChildView(std::make_unique<ArcTodayTabsListView>(coordinator_));
  audio_pill_view_ = AddChildView(std::make_unique<ArcAudioPillView>());
  library_button_ = AddChildView(std::make_unique<ArcLibraryButtonView>());
  carousel_view_ = AddChildView(std::make_unique<ArcSpacesCarouselView>(coordinator_));

  RefreshActiveSpace();
}

ArcSidebarView::~ArcSidebarView() {
  if (sidebar_model_) {
    sidebar_model_->RemoveObserver(this);
  }
}

int ArcSidebarView::GetPreferredWidth() const {
  if (sidebar_mode_ == ArcSidebarMode::kHidden) {
    return kEdgeGrabberWidth;
  }
  return std::clamp(sidebar_width_, kMinSidebarWidth, kMaxSidebarWidth);
}

gfx::Size ArcSidebarView::GetPreferredSize() const {
  return gfx::Size(GetPreferredWidth(), height());
}

void ArcSidebarView::SetSidebarMode(ArcSidebarMode mode) {
  sidebar_mode_ = mode;
  if (sidebar_model_ && sidebar_model_->sidebar_mode() != mode) {
    sidebar_model_->SetSidebarMode(mode);
  }
  InvalidateLayout();
}

void ArcSidebarView::ToggleSidebar() {
  if (sidebar_mode_ == ArcSidebarMode::kAnchored) {
    SetSidebarMode(ArcSidebarMode::kHidden);
  } else {
    SetSidebarMode(ArcSidebarMode::kAnchored);
  }
}

void ArcSidebarView::Layout(PassKey) {
  int w = width();
  int h = height();

  if (sidebar_mode_ == ArcSidebarMode::kHidden) {
    // 6px invisible edge grabber active
    header_view_->SetVisible(false);
    url_pill_view_->SetVisible(false);
    top_apps_view_->SetVisible(false);
    carousel_view_->SetVisible(false);
    pinned_tree_view_->SetVisible(false);
    today_tabs_view_->SetVisible(false);
    audio_pill_view_->SetVisible(false);
    library_button_->SetVisible(false);
    return;
  }

  header_view_->SetVisible(true);
  url_pill_view_->SetVisible(true);
  top_apps_view_->SetVisible(true);
  carousel_view_->SetVisible(true);
  pinned_tree_view_->SetVisible(true);
  today_tabs_view_->SetVisible(true);
  library_button_->SetVisible(true);

  const bool show_audio = audio_pill_view_->is_playing();
  audio_pill_view_->SetVisible(show_audio);

  int y = 0;

  // 1. Window Header (36px: macOS Traffic Lights + Sidebar Toggle | Back / Forward / Reload)
  header_view_->SetBounds(0, y, w, 36);
  y += 36;

  // 2. Sidebar URL Pill (34px: clean domain + hover-revealed Site Control Center & Shields)
  url_pill_view_->SetBounds(0, y, w, 34);
  y += 34;

  // 3. Favorites / Profile Top Apps Grid (48px)
  top_apps_view_->SetBounds(0, y, w, 48);
  y += 48;

  // Bottom dock (34px) + optional contextual Audio Mini-Player (36px only when playing)
  const int dock_h = 34;
  const int audio_h = show_audio ? 36 : 0;
  const int content_h = std::max(0, h - y - audio_h - dock_h);

  // 4. Pinned Tabs & Folders (40% of middle scrollable zone)
  int pinned_h = content_h * 4 / 10;
  pinned_tree_view_->SetBounds(0, y, w, pinned_h);
  y += pinned_h;

  // 5. Today Tabs (60% of middle zone, starting with hairline Clear + "+ New Tab")
  int today_h = content_h - pinned_h;
  today_tabs_view_->SetBounds(0, y, w, today_h);
  y += today_h;

  // 6. Contextual Audio Mini-Player (only occupies space when audio is active)
  if (show_audio) {
    audio_pill_view_->SetBounds(0, y, w, audio_h);
    y += audio_h;
  } else {
    audio_pill_view_->SetBounds(0, y, w, 0);
  }

  // 7. Authentic Arc.app Bottom Dock Row: Library Icon on left + Spaces Switcher on center/right
  int lib_w = std::min(w / 3, 76);
  library_button_->SetBounds(0, y, lib_w, dock_h);
  carousel_view_->SetBounds(lib_w, y, std::max(0, w - lib_w), dock_h);
}

void ArcSidebarView::RefreshActiveSpace() {
  if (!sidebar_model_) return;

  // Update bottom dock space switcher
  std::vector<ArcSpaceModel*> spaces;
  for (const auto& sp : sidebar_model_->spaces()) {
    if (sp) spaces.push_back(sp.get());
  }
  carousel_view_->UpdateSpaces(spaces, sidebar_model_->active_space_id());

  ArcSpaceModel* active_space = sidebar_model_->GetActiveSpace();
  if (active_space) {
    const auto* top_apps = sidebar_model_->GetTopAppsForProfile(active_space->profile_id());
    if (top_apps) {
      top_apps_view_->SetTopApps(*top_apps);
    }
    pinned_tree_view_->SetPinnedItems(active_space->pinned_items());
    today_tabs_view_->SetTodayTabs(active_space->today_tabs());

    const ArcTabItem* active_tab = active_space->FindTab(active_space->active_tab_id());
    if (active_tab && url_pill_view_) {
      url_pill_view_->SetDisplayUrl(active_tab->url().spec());
    }
  }
}

void ArcSidebarView::OnSpaceAdded(ArcSidebarModel* /*model*/, ArcSpaceModel* /*space*/, size_t /*index*/) {
  RefreshActiveSpace();
}

void ArcSidebarView::OnSpaceRemoved(ArcSidebarModel* /*model*/, const std::string& /*space_id*/) {
  RefreshActiveSpace();
}

void ArcSidebarView::OnActiveSpaceChanged(ArcSidebarModel* /*model*/,
                                         const std::string& /*old_space_id*/,
                                         const std::string& /*new_space_id*/) {
  RefreshActiveSpace();
}

void ArcSidebarView::OnTopAppsChanged(ArcSidebarModel* /*model*/, const std::string& /*profile_id*/) {
  RefreshActiveSpace();
}

void ArcSidebarView::OnSidebarModeChanged(ArcSidebarModel* /*model*/, ArcSidebarMode mode) {
  sidebar_mode_ = mode;
  InvalidateLayout();
}

void ArcSidebarView::OnSidebarWidthChanged(ArcSidebarModel* /*model*/, int new_width) {
  sidebar_width_ = new_width;
  InvalidateLayout();
}

void ArcSidebarView::OnTodayTabsArchived(ArcSidebarModel* /*model*/, const std::string& /*space_id*/, size_t /*count*/) {
  RefreshActiveSpace();
}

void ArcSidebarView::OnTabAdded(ArcSpaceModel* /*space*/, ArcTabItem* /*tab*/) {
  RefreshActiveSpace();
}

void ArcSidebarView::OnTabRemoved(ArcSpaceModel* /*space*/, const std::string& /*tab_id*/) {
  RefreshActiveSpace();
}

void ArcSidebarView::OnTabMoved(ArcSpaceModel* /*space*/, ArcTabItem* /*tab*/, size_t /*old_idx*/, size_t /*new_idx*/) {
  RefreshActiveSpace();
}

void ArcSidebarView::OnTabUpdated(ArcSpaceModel* /*space*/, ArcTabItem* /*tab*/) {
  RefreshActiveSpace();
}

void ArcSidebarView::OnActiveTabChanged(ArcSpaceModel* /*space*/, ArcTabItem* /*old_tab*/, ArcTabItem* /*new_tab*/) {
  RefreshActiveSpace();
}

void ArcSidebarView::OnMouseEntered() {
  if (sidebar_mode_ == ArcSidebarMode::kHidden) {
    SetSidebarMode(ArcSidebarMode::kFloating);
  }
}

void ArcSidebarView::OnMouseExited() {
  if (sidebar_mode_ == ArcSidebarMode::kFloating) {
    SetSidebarMode(ArcSidebarMode::kHidden);
  }
}

void ArcSidebarView::SetTrafficLightsOffset(int offset) {
  if (header_view_) {
    header_view_->SetTrafficLightsOffset(offset);
  }
}

int ArcSidebarView::traffic_lights_offset() const {
  return header_view_ ? header_view_->traffic_lights_offset() : 0;
}

void ArcSidebarView::OnTrafficLightsPositionChanged(const gfx::Point& /*origin*/) {
  Layout();
}

}  // namespace brave
