// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_MACOS_AUTH_H_
#define BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_MACOS_AUTH_H_

#include <string>

#include "base/functional/callback_forward.h"

namespace omni_shell {

struct LocalAuthResult {
  bool ok = false;
  std::string method = "unavailable";
  std::string error;
};

// Prompts macOS Touch ID / device-owner authentication via LAContext.
// Executes `callback` on the calling sequence (UI thread).
void PromptLocalUserAuth(const std::string& reason,
                         base::OnceCallback<void(LocalAuthResult)> callback);

}  // namespace omni_shell

#endif  // BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_MACOS_AUTH_H_
