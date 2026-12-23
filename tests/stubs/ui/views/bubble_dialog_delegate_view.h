// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_UI_VIEWS_BUBBLE_DIALOG_DELEGATE_VIEW_H_
#define TESTS_STUBS_UI_VIEWS_BUBBLE_DIALOG_DELEGATE_VIEW_H_

#include <memory>
#include <utility>
#include "base/memory/raw_ptr.h"
#include "ui/views/view.h"
#include "ui/views/widget.h"

namespace views {

class BubbleDialogDelegateView : public View {
 public:
  BubbleDialogDelegateView() = default;
  explicit BubbleDialogDelegateView(View* anchor_view)
      : anchor_view_(anchor_view) {}
  ~BubbleDialogDelegateView() override = default;

  void set_anchor_view(View* anchor_view) { anchor_view_ = anchor_view; }
  View* GetAnchorView() const { return anchor_view_; }

  static Widget* CreateBubble(std::unique_ptr<BubbleDialogDelegateView> delegate) {
    auto widget = std::make_unique<Widget>();
    Widget::InitParams params;
    params.type = Widget::InitParams::TYPE_BUBBLE;
    params.bounds = gfx::Rect(0, 0, 320, 240);
    widget->Init(params);
    widget->SetContentsView(std::move(delegate));
    widget->Show();
    return widget.release();
  }

 private:
  raw_ptr<View> anchor_view_ = nullptr;
};

}  // namespace views

#endif  // TESTS_STUBS_UI_VIEWS_BUBBLE_DIALOG_DELEGATE_VIEW_H_
