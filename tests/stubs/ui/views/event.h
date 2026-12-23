// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_UI_VIEWS_EVENT_H_
#define TESTS_STUBS_UI_VIEWS_EVENT_H_

#include <cstdint>
#include "ui/gfx/geometry/rect.h"

namespace ui {

enum EventFlags {
  EF_NONE = 0,
  EF_SHIFT_DOWN = 1 << 0,
  EF_CONTROL_DOWN = 1 << 1,
  EF_ALT_DOWN = 1 << 2,
  EF_COMMAND_DOWN = 1 << 3,
};

enum KeyboardCode {
  VKEY_UNKNOWN = 0,
  VKEY_RETURN = 0x0D,
  VKEY_ESCAPE = 0x1B,
  VKEY_SPACE = 0x20,
  VKEY_LEFT = 0x25,
  VKEY_UP = 0x26,
  VKEY_RIGHT = 0x27,
  VKEY_DOWN = 0x28,
  VKEY_W = 0x57,
  VKEY_T = 0x54,
  VKEY_L = 0x4C,
  VKEY_S = 0x53,
  VKEY_O = 0x4F,
};

class Event {
 public:
  Event() = default;
  explicit Event(int flags) : flags_(flags) {}
  virtual ~Event() = default;

  int flags() const { return flags_; }
  bool IsShiftDown() const { return (flags_ & EF_SHIFT_DOWN) != 0; }
  bool IsControlDown() const { return (flags_ & EF_CONTROL_DOWN) != 0; }
  bool IsAltDown() const { return (flags_ & EF_ALT_DOWN) != 0; }
  bool IsCommandDown() const { return (flags_ & EF_COMMAND_DOWN) != 0; }

 private:
  int flags_ = EF_NONE;
};

class MouseEvent : public Event {
 public:
  MouseEvent() = default;
  MouseEvent(int x, int y, int flags = EF_NONE)
      : Event(flags), x_(x), y_(y) {}
  ~MouseEvent() override = default;

  int x() const { return x_; }
  int y() const { return y_; }

 private:
  int x_ = 0;
  int y_ = 0;
};

class KeyEvent : public Event {
 public:
  KeyEvent() = default;
  KeyEvent(KeyboardCode key_code, int flags = EF_NONE)
      : Event(flags), key_code_(key_code) {}
  ~KeyEvent() override = default;

  KeyboardCode key_code() const { return key_code_; }

 private:
  KeyboardCode key_code_ = VKEY_UNKNOWN;
};

}  // namespace ui

#endif  // TESTS_STUBS_UI_VIEWS_EVENT_H_
