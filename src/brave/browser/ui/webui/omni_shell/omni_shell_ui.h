// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_SHELL_UI_H_
#define BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_SHELL_UI_H_

#include <string_view>

#include "base/memory/raw_ptr.h"
#include "content/public/browser/web_ui_controller.h"
#include "content/public/browser/webui_config.h"

namespace base {
class DictValue;
class Value;
}  // namespace base

namespace content {
class WebUIConfigMap;
}  // namespace content

namespace omni_shell {

class OmniShellHandler;

inline constexpr char kOmniScheme[] = "omni";
inline constexpr char kReArcScheme[] = "rearc";

inline constexpr char kOmniShellHost[] = "omni-shell";
inline constexpr char kOmniShellURL[] = "chrome://omni-shell/";
inline constexpr char kOmniStartHost[] = "omni-start";
inline constexpr char kOmniStartURL[] = "chrome://omni-start/";
inline constexpr char kOmniPrivateHost[] = "omni-private";
inline constexpr char kOmniPrivateURL[] = "chrome://omni-private/";
inline constexpr char kOmniWorkspaceHost[] = "omni-workspace";
inline constexpr char kOmniWorkspaceURL[] = "chrome://omni-workspace/";
inline constexpr char kOmniPlayerHost[] = "omni-player";
inline constexpr char kOmniPlayerURL[] = "chrome://omni-player/";
inline constexpr char kOmniCredentialBubbleHost[] = "omni-credential-bubble";
inline constexpr char kOmniCredentialBubbleURL[] =
    "chrome://omni-credential-bubble/";

class OmniShellUI : public content::WebUIController {
 public:
  OmniShellUI(content::WebUI* web_ui,
              std::string_view host,
              int default_html_resource_id);
  OmniShellUI(const OmniShellUI&) = delete;
  OmniShellUI& operator=(const OmniShellUI&) = delete;
  ~OmniShellUI() override;

  OmniShellHandler* handler() const { return handler_; }

  void PushEvent(const std::string& channel, base::Value payload);
  void PushCommand(const std::string& command, base::DictValue payload);

 private:
  raw_ptr<OmniShellHandler> handler_ = nullptr;

  WEB_UI_CONTROLLER_TYPE_DECL();
};

class OmniShellUIConfig : public content::WebUIConfig {
 public:
  OmniShellUIConfig(std::string_view host, int default_html_resource_id);
  ~OmniShellUIConfig() override;

  bool IsWebUIEnabled(content::BrowserContext* browser_context) override;
  std::unique_ptr<content::WebUIController> CreateWebUIController(
      content::WebUI* web_ui,
      const GURL& url) override;

 private:
  int default_html_resource_id_;
};

// Registers all Omni Shell WebUI hosts (chrome://omni-shell/, omni-start,
// omni-private, omni-workspace, omni-player, omni-credential-bubble).
void RegisterOmniWebUIConfigs(content::WebUIConfigMap& map);

}  // namespace omni_shell

#endif  // BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_SHELL_UI_H_
