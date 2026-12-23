// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/omni_shell/omni_shell_host.h"

#include <map>

#include "base/no_destructor.h"
#include "content/public/browser/web_contents.h"

namespace omni_shell {

namespace {

const void* const kOmniShellAttachmentKey = &kOmniShellAttachmentKey;

std::map<content::WebContents*, base::WeakPtr<OmniShellHost>>& GetHostMap() {
  static base::NoDestructor<
      std::map<content::WebContents*, base::WeakPtr<OmniShellHost>>>
      instance;
  return *instance;
}

}  // namespace

OmniShellHostAttachment::OmniShellHostAttachment(
    base::WeakPtr<OmniShellHost> host)
    : host_(std::move(host)) {}

OmniShellHostAttachment::~OmniShellHostAttachment() = default;

// static
void OmniShellHostAttachment::Attach(content::WebContents* contents,
                                     base::WeakPtr<OmniShellHost> host) {
  if (!contents) {
    return;
  }
  contents->SetUserData(kOmniShellAttachmentKey,
                        std::make_unique<OmniShellHostAttachment>(host));
  RegisterActiveOmniShellHost(contents, std::move(host));
}

// static
OmniShellHost* OmniShellHostAttachment::FromWebContents(
    content::WebContents* contents) {
  if (!contents) {
    return nullptr;
  }
  auto* data = static_cast<OmniShellHostAttachment*>(
      contents->GetUserData(kOmniShellAttachmentKey));
  return data ? data->host() : nullptr;
}

void RegisterActiveOmniShellHost(content::WebContents* shell_contents,
                                 base::WeakPtr<OmniShellHost> host) {
  if (!shell_contents) {
    return;
  }
  GetHostMap()[shell_contents] = std::move(host);
}

void UnregisterActiveOmniShellHost(content::WebContents* shell_contents) {
  auto& hosts = GetHostMap();
  hosts.erase(shell_contents);
  std::erase_if(hosts, [](const auto& entry) { return !entry.second; });
}

OmniShellHost* FindOmniShellHostForWebContents(content::WebContents* contents) {
  if (auto* direct = OmniShellHostAttachment::FromWebContents(contents)) {
    return direct;
  }
  if (!contents) {
    return nullptr;
  }
  for (const auto& [shell_wc, weak_host] : GetHostMap()) {
    if (weak_host && weak_host->OwnsWebContents(contents)) {
      return weak_host.get();
    }
  }
  for (const auto& [shell_wc, weak_host] : GetHostMap()) {
    if (weak_host && weak_host->GetActiveWebContents() == contents) {
      return weak_host.get();
    }
  }
  // Support inner WebContents (e.g. PDF guest or embedded view) owned by an
  // active Omni Shell tab, without falling back to unrelated TYPE_POPUP or
  // TYPE_APP windows in the same BrowserContext.
  content::WebContents* outer = contents->GetOuterWebContents();
  for (int depth = 0; outer && depth < 8;
       ++depth, outer = outer->GetOuterWebContents()) {
    if (auto* outer_direct = OmniShellHostAttachment::FromWebContents(outer)) {
      return outer_direct;
    }
    for (const auto& [shell_wc, weak_host] : GetHostMap()) {
      if (weak_host && weak_host->OwnsWebContents(outer)) {
        return weak_host.get();
      }
    }
  }
  return nullptr;
}

OmniShellHost* FindPrimaryMainOmniShellHost() {
  for (const auto& [shell_wc, weak_host] : GetHostMap()) {
    if (weak_host && weak_host->IsMainWorkspaceHost()) {
      return weak_host.get();
    }
  }
  for (const auto& [shell_wc, weak_host] : GetHostMap()) {
    if (weak_host) {
      return weak_host.get();
    }
  }
  return nullptr;
}

base::ListValue ListAuxiliaryOmniShellWindows(bool private_mode) {
  base::ListValue out;
  for (const auto& [shell_wc, weak_host] : GetHostMap()) {
    if (!weak_host) {
      continue;
    }
    const std::string mode = weak_host->GetWindowModeString();
    const bool is_priv = (mode == "private" || mode == "tor");
    if (private_mode && is_priv) {
      out.Append(weak_host->GetAuxiliarySummary());
    } else if (!private_mode && mode == "workspace") {
      out.Append(weak_host->GetAuxiliarySummary());
    }
  }
  return out;
}

}  // namespace omni_shell
