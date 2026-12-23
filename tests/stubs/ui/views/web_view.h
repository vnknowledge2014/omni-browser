// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_UI_VIEWS_WEB_VIEW_H_
#define TESTS_STUBS_UI_VIEWS_WEB_VIEW_H_

#include "base/memory/raw_ptr.h"
#include "content/public/browser/web_contents.h"
#include "ui/views/view.h"

namespace views {

class WebView : public View {
 public:
  WebView() = default;
  ~WebView() override = default;

  void SetWebContents(content::WebContents* contents) {
    web_contents_ = contents;
  }
  content::WebContents* web_contents() const { return web_contents_; }

 private:
  raw_ptr<content::WebContents> web_contents_ = nullptr;
};

}  // namespace views

#endif  // TESTS_STUBS_UI_VIEWS_WEB_VIEW_H_
