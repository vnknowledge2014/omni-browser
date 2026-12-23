// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/omni_shell/omni_permission_prompt.h"

#include <atomic>
#include <map>
#include <utility>

#include "base/no_destructor.h"
#include "base/values.h"
#include "brave/browser/ui/omni_shell/omni_shell_host.h"
#include "brave/browser/ui/webui/omni_shell/omni_tab_helper.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/global_browser_collection.h"
#include "components/content_settings/core/common/content_settings_types.h"
#include "components/permissions/permission_request.h"
#include "components/permissions/permission_uma_util.h"
#include "components/permissions/request_type.h"
#include "components/permissions/resolvers/permission_prompt_options.h"
#include "content/public/browser/web_contents.h"
#include "url/gurl.h"

namespace omni_shell {

namespace {

std::atomic<uint64_t> g_omni_perm_seq{1};

std::map<std::string, OmniPermissionPrompt*>& GetActivePromptsMap() {
  static base::NoDestructor<std::map<std::string, OmniPermissionPrompt*>> map;
  return *map;
}

std::string RequestTypeToOmniKey(permissions::RequestType type) {
  switch (type) {
    case permissions::RequestType::kNotifications:
      return "notifications";
    case permissions::RequestType::kGeolocation:
      return "geolocation";
    case permissions::RequestType::kCameraStream:
    case permissions::RequestType::kCameraPanTiltZoom:
      return "camera";
    case permissions::RequestType::kMicStream:
      return "microphone";
    case permissions::RequestType::kClipboard:
      return "clipboard";
    case permissions::RequestType::kMidiSysex:
      return "midi";
    case permissions::RequestType::kIdleDetection:
      return "idle-detection";
    case permissions::RequestType::kWindowManagement:
      return "window-management";
    case permissions::RequestType::kLocalFonts:
      return "local-fonts";
    case permissions::RequestType::kMultipleDownloads:
      return "downloads";
    case permissions::RequestType::kFileSystemAccess:
      return "file-system";
    case permissions::RequestType::kSensors:
      return "sensors";
    case permissions::RequestType::kStorageAccess:
    case permissions::RequestType::kTopLevelStorageAccess:
      return "storage-access";
    case permissions::RequestType::kLocalNetwork:
    case permissions::RequestType::kLoopbackNetwork:
      return "local-network";
    default:
      return "permission";
  }
}

std::string SummarizePermissionKey(
    const std::vector<std::unique_ptr<permissions::PermissionRequest>>& reqs) {
  bool has_cam = false;
  bool has_mic = false;
  std::string first_key = "permission";
  for (size_t i = 0; i < reqs.size(); ++i) {
    if (!reqs[i]) continue;
    const std::string k = RequestTypeToOmniKey(reqs[i]->request_type());
    if (i == 0) {
      first_key = k;
    }
    if (k == "camera") has_cam = true;
    if (k == "microphone") has_mic = true;
  }
  if (has_cam && has_mic) {
    return "media";
  }
  return first_key;
}

}  // namespace

OmniPermissionPrompt::OmniPermissionPrompt(
    content::WebContents* web_contents,
    permissions::PermissionPrompt::Delegate* delegate,
    const std::string& prompt_id)
    : web_contents_(web_contents ? web_contents->GetWeakPtr() : nullptr),
      delegate_(delegate),
      prompt_id_(prompt_id) {
  GetActivePromptsMap()[prompt_id_] = this;
}

OmniPermissionPrompt::~OmniPermissionPrompt() {
  GetActivePromptsMap().erase(prompt_id_);
  if (web_contents_) {
    if (OmniShellHost* host =
            FindOmniShellHostForWebContents(web_contents_.get())) {
      base::DictValue evt;
      evt.Set("type", "permission-prompt-closed");
      evt.Set("requestId", prompt_id_);
      host->DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
    }
  }
}

bool OmniPermissionPrompt::UpdateAnchor() {
  return true;
}

permissions::PermissionPrompt::TabSwitchingBehavior
OmniPermissionPrompt::GetTabSwitchingBehavior() {
  return permissions::PermissionPrompt::TabSwitchingBehavior::
      kDestroyPromptButKeepRequestPending;
}

permissions::PermissionPromptDisposition
OmniPermissionPrompt::GetPromptDisposition() const {
  return permissions::PermissionPromptDisposition::ANCHORED_BUBBLE;
}

bool OmniPermissionPrompt::IsAskPrompt() const {
  return true;
}

std::optional<gfx::Rect> OmniPermissionPrompt::GetViewBoundsInScreen() const {
  return std::nullopt;
}

std::vector<permissions::ElementAnchoredBubbleVariant>
OmniPermissionPrompt::GetPromptVariants() const {
  return {};
}

std::optional<permissions::feature_params::PermissionElementPromptPosition>
OmniPermissionPrompt::GetPromptPosition() const {
  return std::nullopt;
}

bool OmniPermissionPrompt::Resolve(const std::string& decision) {
  if (!delegate_) {
    return false;
  }
  const auto& requests = delegate_->Requests();
  if (requests.empty()) {
    return false;
  }

  PromptOptions opts = std::monostate{};
  if (requests.size() == 1 && requests[0] &&
      requests[0]->GetContentSettingsType() ==
          ContentSettingsType::GEOLOCATION_WITH_OPTIONS &&
      delegate_->GetGeolocationPromptType().has_value()) {
    opts = GeolocationPromptOptions{
        delegate_->GetInitialGeolocationAccuracySelection()};
  }

  permissions::PermissionPrompt::Delegate* delegate = delegate_;
  delegate_ = nullptr;
  GetActivePromptsMap().erase(prompt_id_);

  // Note: PermissionRequestManager synchronously destroys `this` inside each
  // decision method below, so do not touch `this` afterwards.
  if (decision == "allow_always") {
    delegate->Accept(opts);
    return true;
  }
  if (decision == "allow_once") {
    delegate->AcceptThisTime(opts);
    return true;
  }
  if (decision == "dismiss") {
    delegate->Dismiss(opts);
    return true;
  }
  delegate->Deny(opts);
  return true;
}

std::unique_ptr<permissions::PermissionPrompt> MaybeCreateOmniPermissionPrompt(
    content::WebContents* web_contents,
    permissions::PermissionPrompt::Delegate* delegate) {
  if (!web_contents || !delegate || delegate->Requests().empty()) {
    return nullptr;
  }
  if (delegate->ShouldDropCurrentRequestIfCannotShowQuietly()) {
    return nullptr;
  }
  if (BrowserWindowInterface* browser =
          GlobalBrowserCollection::GetInstance()->FindBrowserWithTab(
              web_contents)) {
    if (browser->GetType() != BrowserWindowInterface::Type::TYPE_NORMAL) {
      return nullptr;
    }
  }
  OmniShellHost* host = FindOmniShellHostForWebContents(web_contents);
  if (!host || !host->OwnsWebContents(web_contents)) {
    return nullptr;
  }

  std::string tab_id;
  if (auto* tab_helper = OmniTabHelper::FromWebContents(web_contents)) {
    tab_id = tab_helper->omni_tab_id();
  }

  GURL origin_url = delegate->GetRequestingOrigin();
  if (!origin_url.is_valid()) {
    origin_url = web_contents->GetLastCommittedURL();
  }
  std::string origin_str = origin_url.is_valid()
                               ? origin_url.DeprecatedGetOriginAsURL().spec()
                               : "";
  if (origin_str.size() > 1 && origin_str.back() == '/') {
    origin_str.pop_back();
  }

  const std::string prompt_id =
      "omni_perm_" + std::to_string(g_omni_perm_seq.fetch_add(1));

  auto prompt =
      std::make_unique<OmniPermissionPrompt>(web_contents, delegate, prompt_id);
  delegate->SetPromptShown();

  base::ListValue perm_list;
  for (const auto& req : delegate->Requests()) {
    if (req) {
      perm_list.Append(RequestTypeToOmniKey(req->request_type()));
    }
  }

  base::DictValue prompt_dict;
  prompt_dict.Set("id", prompt_id);
  prompt_dict.Set("tabId", tab_id);
  prompt_dict.Set("origin", origin_str);
  prompt_dict.Set("host", origin_url.is_valid() ? origin_url.host() : "");
  prompt_dict.Set("permission", SummarizePermissionKey(delegate->Requests()));
  prompt_dict.Set("permissions", std::move(perm_list));

  base::DictValue evt;
  evt.Set("type", "permission-prompt");
  evt.Set("prompt", std::move(prompt_dict));
  host->DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));

  return prompt;
}

bool ResolveOmniPermissionPrompt(const std::string& prompt_id,
                                 const std::string& decision) {
  auto& map = GetActivePromptsMap();
  auto it = map.find(prompt_id);
  if (it == map.end() || !it->second) {
    return false;
  }
  OmniPermissionPrompt* prompt = it->second;
  return prompt->Resolve(decision);
}

}  // namespace omni_shell
