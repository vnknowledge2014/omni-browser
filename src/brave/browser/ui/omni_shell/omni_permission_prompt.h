// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_OMNI_SHELL_OMNI_PERMISSION_PROMPT_H_
#define BRAVE_BROWSER_UI_OMNI_SHELL_OMNI_PERMISSION_PROMPT_H_

#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "components/permissions/permission_prompt.h"

namespace content {
class WebContents;
}  // namespace content

namespace omni_shell {

// Bridges Chromium PermissionRequestManager prompts directly onto Omni Shell's
// native non-blocking #site-permission-popover glass card instead of letting
// prompts hide inside an invisible LocationBarView.
class OmniPermissionPrompt : public permissions::PermissionPrompt {
 public:
  OmniPermissionPrompt(content::WebContents* web_contents,
                       permissions::PermissionPrompt::Delegate* delegate,
                       const std::string& prompt_id);
  OmniPermissionPrompt(const OmniPermissionPrompt&) = delete;
  OmniPermissionPrompt& operator=(const OmniPermissionPrompt&) = delete;
  ~OmniPermissionPrompt() override;

  // permissions::PermissionPrompt:
  bool UpdateAnchor() override;
  TabSwitchingBehavior GetTabSwitchingBehavior() override;
  permissions::PermissionPromptDisposition GetPromptDisposition()
      const override;
  bool IsAskPrompt() const override;
  std::optional<gfx::Rect> GetViewBoundsInScreen() const override;
  std::vector<permissions::ElementAnchoredBubbleVariant> GetPromptVariants()
      const override;
  std::optional<permissions::feature_params::PermissionElementPromptPosition>
  GetPromptPosition() const override;

  bool Resolve(const std::string& decision);

 private:
  base::WeakPtr<content::WebContents> web_contents_;
  raw_ptr<permissions::PermissionPrompt::Delegate> delegate_ = nullptr;
  std::string prompt_id_;
};

std::unique_ptr<permissions::PermissionPrompt> MaybeCreateOmniPermissionPrompt(
    content::WebContents* web_contents,
    permissions::PermissionPrompt::Delegate* delegate);

bool ResolveOmniPermissionPrompt(const std::string& prompt_id,
                                 const std::string& decision);

}  // namespace omni_shell

#endif  // BRAVE_BROWSER_UI_OMNI_SHELL_OMNI_PERMISSION_PROMPT_H_
