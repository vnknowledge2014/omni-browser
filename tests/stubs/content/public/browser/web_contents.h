// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_CONTENT_PUBLIC_BROWSER_WEB_CONTENTS_H_
#define TESTS_STUBS_CONTENT_PUBLIC_BROWSER_WEB_CONTENTS_H_

#include <string>
#include <utility>

#include "base/supports_user_data.h"
#include "url/gurl.h"

namespace content {

class WebContents : public base::SupportsUserData {
 public:
  WebContents() = default;
  WebContents(GURL url, std::u16string title)
      : visible_url_(std::move(url)), title_(std::move(title)) {}
  ~WebContents() override = default;

  const GURL& GetVisibleURL() const { return visible_url_; }
  void SetVisibleURL(const GURL& url) { visible_url_ = url; }

  const std::u16string& GetTitle() const { return title_; }
  void SetTitle(const std::u16string& title) { title_ = title; }

  bool NeedToFireBeforeUnloadOrUnloadEvents() const {
    return need_before_unload_;
  }
  void SetNeedToFireBeforeUnloadOrUnloadEvents(bool need) {
    need_before_unload_ = need;
  }

  bool Discard() {
    was_discarded_ = true;
    return true;
  }
  bool WasDiscarded() const { return was_discarded_; }
  void SetWasDiscarded(bool discarded) { was_discarded_ = discarded; }

  bool IsCurrentlyAudible() const { return is_audible_; }
  void SetAudioPlaying(bool audible) { is_audible_ = audible; }

 private:
  GURL visible_url_;
  std::u16string title_;
  bool need_before_unload_ = false;
  bool was_discarded_ = false;
  bool is_audible_ = false;
};

}  // namespace content

#endif  // TESTS_STUBS_CONTENT_PUBLIC_BROWSER_WEB_CONTENTS_H_
