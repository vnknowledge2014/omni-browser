// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/webui/omni_shell/omni_shell_ui.h"

#include <memory>
#include <utility>

#include "brave/browser/ui/webui/omni_shell/omni_shell_handler.h"
#include "brave/components/omni_shell/resources/grit/omni_shell_resources.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/webui/favicon_source.h"
#include "components/favicon_base/favicon_url_parser.h"
#include "content/public/browser/url_data_source.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_data_source.h"
#include "content/public/browser/webui_config_map.h"
#include "content/public/common/url_constants.h"
#include "services/network/public/mojom/content_security_policy.mojom.h"
#include "ui/base/webui/resource_path.h"
#include "url/gurl.h"

namespace omni_shell {

namespace {

constexpr webui::ResourcePath kOmniResourcePaths[] = {
    {"app.js", IDR_OMNI_SHELL_APP_JS},
    {"styles.css", IDR_OMNI_SHELL_STYLES_CSS},
    {"spatial_shell.css", IDR_OMNI_SHELL_SPATIAL_CSS},
    {"chrome_omni_bridge.js", IDR_OMNI_SHELL_BRIDGE_JS},
    {"bang_router.js", IDR_OMNI_BANG_ROUTER_JS},
    {"spatial_window_layout.js", IDR_OMNI_SPATIAL_LAYOUT_JS},
    {"split_layout_engine.js", IDR_OMNI_SPLIT_ENGINE_JS},
    {"omni_start.html", IDR_OMNI_START_HTML},
    {"omni_private.html", IDR_OMNI_PRIVATE_HTML},
    {"omni_workspace.html", IDR_OMNI_WORKSPACE_HTML},
    {"omni_player.html", IDR_OMNI_PLAYER_HTML},
    {"omni_player.js", IDR_OMNI_PLAYER_JS},
    {"omni_player.css", IDR_OMNI_PLAYER_CSS},
    {"credential_bubble.html", IDR_OMNI_CREDENTIAL_BUBBLE_HTML},
};

void ConfigureOmniDataSource(Profile* profile,
                             std::string_view host,
                             int default_html_resource_id) {
  content::WebUIDataSource* source =
      content::WebUIDataSource::CreateAndAdd(profile, std::string(host));
  source->SetDefaultResource(default_html_resource_id);
  source->AddResourcePaths(kOmniResourcePaths);
  source->DisableTrustedTypesCSP();
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::ScriptSrc,
      "script-src chrome://resources 'self' 'unsafe-inline';");
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::StyleSrc,
      "style-src chrome://resources 'self' 'unsafe-inline';");
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::ImgSrc,
      "img-src chrome://resources chrome://theme chrome://favicon2 "
      "chrome://favicon 'self' data: blob: https: http:;");
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::MediaSrc,
      "media-src 'self' data: blob: https: http:;");
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::ConnectSrc,
      "connect-src 'self' https: http: ws: wss: data: blob:;");
  source->OverrideContentSecurityPolicy(
      network::mojom::CSPDirectiveName::FontSrc,
      "font-src 'self' chrome://resources data:;");
  source->UseStringsJs();
}

}  // namespace

WEB_UI_CONTROLLER_TYPE_IMPL(OmniShellUI)

OmniShellUI::OmniShellUI(content::WebUI* web_ui,
                         std::string_view host,
                         int default_html_resource_id)
    : content::WebUIController(web_ui) {
  Profile* profile = Profile::FromWebUI(web_ui);
  ConfigureOmniDataSource(profile, host, default_html_resource_id);

  content::URLDataSource::Add(
      profile, std::make_unique<FaviconSource>(
                   profile, chrome::FaviconUrlFormat::kFavicon2));

  auto handler = std::make_unique<OmniShellHandler>(profile);
  handler_ = handler.get();
  web_ui->AddMessageHandler(std::move(handler));
}

OmniShellUI::~OmniShellUI() = default;

void OmniShellUI::PushEvent(const std::string& channel, base::Value payload) {
  if (handler_) {
    handler_->PushEvent(channel, std::move(payload));
  }
}

void OmniShellUI::PushCommand(const std::string& command,
                              base::DictValue payload) {
  if (handler_) {
    handler_->PushCommand(command, std::move(payload));
  }
}

OmniShellUIConfig::OmniShellUIConfig(std::string_view host,
                                     int default_html_resource_id)
    : content::WebUIConfig(content::kChromeUIScheme, host),
      default_html_resource_id_(default_html_resource_id) {}

OmniShellUIConfig::~OmniShellUIConfig() = default;

bool OmniShellUIConfig::IsWebUIEnabled(
    content::BrowserContext* browser_context) {
  // Enable across normal, Incognito/Private, Guest, and Tor profiles.
  return browser_context != nullptr;
}

std::unique_ptr<content::WebUIController>
OmniShellUIConfig::CreateWebUIController(content::WebUI* web_ui,
                                         const GURL& url) {
  return std::make_unique<OmniShellUI>(web_ui, host(),
                                       default_html_resource_id_);
}

void RegisterOmniWebUIConfigs(content::WebUIConfigMap& map) {
  map.AddWebUIConfig(std::make_unique<OmniShellUIConfig>(
      kOmniShellHost, IDR_OMNI_SHELL_INDEX_HTML));
  map.AddWebUIConfig(std::make_unique<OmniShellUIConfig>(
      kOmniStartHost, IDR_OMNI_START_HTML));
  map.AddWebUIConfig(std::make_unique<OmniShellUIConfig>(
      kOmniPrivateHost, IDR_OMNI_PRIVATE_HTML));
  map.AddWebUIConfig(std::make_unique<OmniShellUIConfig>(
      kOmniWorkspaceHost, IDR_OMNI_WORKSPACE_HTML));
  map.AddWebUIConfig(std::make_unique<OmniShellUIConfig>(
      kOmniPlayerHost, IDR_OMNI_PLAYER_HTML));
  map.AddWebUIConfig(std::make_unique<OmniShellUIConfig>(
      kOmniCredentialBubbleHost, IDR_OMNI_CREDENTIAL_BUBBLE_HTML));
}

}  // namespace omni_shell
