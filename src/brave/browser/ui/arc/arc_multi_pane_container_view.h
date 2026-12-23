// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_ARC_ARC_MULTI_PANE_CONTAINER_VIEW_H_
#define BRAVE_BROWSER_UI_ARC_ARC_MULTI_PANE_CONTAINER_VIEW_H_

#include <memory>
#include <string>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/model/arc_split_view_model.h"
#include "content/public/browser/web_contents.h"
#include "ui/views/view.h"
#include "ui/views/web_view.h"
#include "ui/views/widget.h"

class Browser;

namespace brave {

class ArcMultiPaneContainerView;

class ARC_EXPORT ArcSplitPaneView : public views::View {
 public:
  ArcSplitPaneView(const std::string& tab_id, content::WebContents* contents);
  ~ArcSplitPaneView() override = default;

  const std::string& tab_id() const { return tab_id_; }
  content::WebContents* web_contents() const { return web_view_->web_contents(); }
  views::WebView* web_view() const { return web_view_; }

  void SetFocused(bool focused);
  bool is_focused() const { return is_focused_; }

  void SetAudible(bool audible) { is_audible_ = audible; }
  bool is_audible() const { return is_audible_; }

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

 private:
  std::string tab_id_;
  bool is_focused_ = false;
  bool is_audible_ = false;
  raw_ptr<views::WebView> web_view_ = nullptr;
};

class ARC_EXPORT ArcPaneDividerView : public views::View {
 public:
  ArcPaneDividerView(size_t divider_index, ArcMultiPaneContainerView* container);
  ~ArcPaneDividerView() override = default;

  bool OnMousePressed(const ui::MouseEvent& event) override;
  bool OnMouseDragged(const ui::MouseEvent& event) override;
  void OnMouseReleased(const ui::MouseEvent& event) override;

 private:
  size_t divider_index_ = 0;
  raw_ptr<ArcMultiPaneContainerView> container_ = nullptr;
  int drag_start_x_ = 0;
  int drag_start_y_ = 0;
};

class ARC_EXPORT ArcMultiPaneContainerView : public views::View,
                                            public views::FocusChangeListener {
 public:
  static constexpr int kMinSplitPaneWidth = 320;
  static constexpr int kMaxPanes = 4;
  static constexpr int kDividerBreadth = 8;

  ArcMultiPaneContainerView();
  ~ArcMultiPaneContainerView() override;

  void SetBrowser(Browser* browser);
  void BindSplitViewModel(ArcSplitViewModel* model);
  ArcSplitViewModel* split_model() const { return split_model_; }

  // Pane Management
  bool AttachPane(const std::string& tab_id,
                  content::WebContents* contents,
                  float width_factor = 0.5f);
  bool DetachPane(const std::string& tab_id);
  void DetachContentsView(content::WebContents* contents);
  void AttachContentsView(content::WebContents* contents);
  size_t pane_count() const { return pane_views_.size(); }
  ArcSplitPaneView* GetPaneAt(size_t index) const;

  // Orientation & Layout
  void SetOrientation(SplitOrientation orientation);
  SplitOrientation orientation() const { return orientation_; }
  using views::View::Layout;
  void Layout(PassKey) override;

  // Divider Interaction
  void OnDividerDragged(size_t divider_index, int delta_x, int delta_y);

  // Focus & Command Synchronization
  void OnWillChangeFocus(views::View* focused_before,
                         views::View* focused_now) override;
  void OnDidChangeFocus(views::View* focused_before,
                        views::View* focused_now) override;
  void SetActivePaneIndex(size_t index);
  size_t active_pane_index() const { return active_pane_index_; }
  bool CloseFocusedPane();  // Cmd+W

  // Audio Arbitration
  std::string GetAudioArbitrationTabId() const;
  void SetPaneAudible(const std::string& tab_id, bool is_audible);

 private:
  void EnforceResponsiveCollapse();
  void RebuildDividers();

  raw_ptr<Browser> browser_ = nullptr;
  raw_ptr<ArcSplitViewModel> split_model_ = nullptr;
  SplitOrientation orientation_ = SplitOrientation::kHorizontal;

  std::vector<std::unique_ptr<ArcSplitPaneView>> pane_views_;
  std::vector<std::unique_ptr<ArcPaneDividerView>> divider_views_;
  size_t active_pane_index_ = 0;
  std::string last_audible_tab_id_;
  std::vector<std::string> audible_history_;
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_ARC_ARC_MULTI_PANE_CONTAINER_VIEW_H_
