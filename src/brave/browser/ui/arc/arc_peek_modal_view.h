// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_ARC_ARC_PEEK_MODAL_VIEW_H_
#define BRAVE_BROWSER_UI_ARC_ARC_PEEK_MODAL_VIEW_H_

#include <memory>
#include <string>

#include "base/memory/raw_ptr.h"
#include "brave/components/arc/arc_export.h"
#include "content/public/browser/web_contents.h"
#include "ui/views/button.h"
#include "ui/views/view.h"
#include "ui/views/web_view.h"
#include "url/gurl.h"

namespace brave {

class SpaceTabModelCoordinator;

class ARC_EXPORT ArcPeekModalView : public views::View {
 public:
  ArcPeekModalView(SpaceTabModelCoordinator* coordinator,
                   std::unique_ptr<content::WebContents> preview_contents,
                   const std::string& target_space_id = "");
  ~ArcPeekModalView() override = default;

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

  // Actions
  void PromoteToTab();  // Cmd+Enter
  void ClosePeek();     // Esc or backdrop click

  bool is_open() const { return is_open_; }
  bool was_promoted() const { return was_promoted_; }
  content::WebContents* preview_contents() const { return preview_contents_.get(); }
  views::Button* promote_button() const { return promote_button_; }
  views::Button* close_button() const { return close_button_; }

 private:
  raw_ptr<SpaceTabModelCoordinator> coordinator_ = nullptr;
  std::unique_ptr<content::WebContents> preview_contents_;
  std::string target_space_id_;
  bool is_open_ = true;
  bool was_promoted_ = false;

  raw_ptr<views::View> card_view_ = nullptr;
  raw_ptr<views::WebView> web_view_ = nullptr;
  raw_ptr<views::Button> promote_button_ = nullptr;
  raw_ptr<views::Button> close_button_ = nullptr;
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_ARC_ARC_PEEK_MODAL_VIEW_H_
