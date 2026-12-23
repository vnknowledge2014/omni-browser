// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_UI_GFX_IMAGE_IMAGE_H_
#define TESTS_STUBS_UI_GFX_IMAGE_IMAGE_H_

namespace gfx {

class Image {
 public:
  Image() = default;
  explicit Image(bool non_empty) : empty_(!non_empty) {}

  bool IsEmpty() const { return empty_; }

 private:
  bool empty_ = true;
};

}  // namespace gfx

#endif  // TESTS_STUBS_UI_GFX_IMAGE_IMAGE_H_
