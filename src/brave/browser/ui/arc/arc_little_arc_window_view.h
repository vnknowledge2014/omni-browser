// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_ARC_ARC_LITTLE_ARC_WINDOW_VIEW_H_
#define BRAVE_BROWSER_UI_ARC_ARC_LITTLE_ARC_WINDOW_VIEW_H_

#include <memory>
#include <string>

#include "base/memory/raw_ptr.h"
#include "brave/components/arc/arc_export.h"
#include "content/public/browser/web_contents.h"
#include "ui/views/button.h"
#include "ui/views/view.h"
#include "ui/views/web_view.h"
#include "ui/views/widget.h"
#include "url/gurl.h"

class Browser;

namespace brave {

class SpaceTabModelCoordinator;

class ARC_EXPORT ArcLittleArcWindowView : public views::View {
 public:
  static views::Widget* CreateLittleArcWindow(Browser* little_browser,
                                             SpaceTabModelCoordinator* coordinator,
                                             const GURL& initial_url);

  ArcLittleArcWindowView(Browser* little_browser,
                         SpaceTabModelCoordinator* coordinator,
                         const GURL& initial_url);
  ~ArcLittleArcWindowView() override = default;

  // Layout & Presentation
  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

  // Dual-Path Tab Promotion
  void PromoteToStandardWindow(const std::string& target_space_id);

  // Capsule Chrome Actions
  void OnCloseClicked();
  void OnPromoteClicked();

  views::Button* close_button() const { return close_button_; }
  views::Button* promote_button() const { return promote_button_; }
  views::WebView* web_view() const { return web_view_; }
  const GURL& current_url() const { return initial_url_; }
  bool is_promoted() const { return is_promoted_; }
  bool was_path_a() const { return was_path_a_; }

 private:
  raw_ptr<Browser> little_browser_ = nullptr;
  raw_ptr<SpaceTabModelCoordinator> coordinator_ = nullptr;
  GURL initial_url_;
  bool is_promoted_ = false;
  bool was_path_a_ = false;

  raw_ptr<views::View> capsule_bar_ = nullptr;
  raw_ptr<views::Button> close_button_ = nullptr;
  raw_ptr<views::Button> promote_button_ = nullptr;
  raw_ptr<views::WebView> web_view_ = nullptr;
  std::unique_ptr<content::WebContents> owned_contents_;
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_ARC_ARC_LITTLE_ARC_WINDOW_VIEW_H_
