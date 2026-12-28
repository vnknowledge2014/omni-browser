// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_OMNI_SHELL_OMNI_SHELL_HOST_H_
#define BRAVE_BROWSER_UI_OMNI_SHELL_OMNI_SHELL_HOST_H_

#include <optional>
#include <string>
#include <vector>

#include "base/functional/callback_forward.h"
#include "base/memory/weak_ptr.h"
#include "base/supports_user_data.h"
#include "base/values.h"

class BrowserWindowInterface;
class GURL;

namespace content {
class WebContents;
}  // namespace content

namespace omni_shell {

// Abstract interface implemented by BraveBrowserView/OmniShellController
// to bridge WebUI shell IPC calls cleanly onto Chromium Views and
// TabStripModel without creating circular GN dependencies.
class OmniShellHost {
 public:
  virtual ~OmniShellHost() = default;

  virtual BrowserWindowInterface* GetBrowserWindow() = 0;
  virtual bool OwnsWebContents(content::WebContents* contents) const = 0;
  virtual bool IsMainWorkspaceHost() const = 0;

  virtual void SyncViewport(const base::DictValue& layout_spec) = 0;
  virtual void SetOverlayActive(const base::DictValue& payload) = 0;
  virtual base::DictValue EnsureWebPaneInteractive(
      const base::DictValue& payload) = 0;
  virtual void NotifySidebarHoverState(const base::DictValue& payload) = 0;
  virtual base::DictValue GetLayerHitTestState() const = 0;

  virtual base::DictValue HandleTabAction(const base::DictValue& payload) = 0;
  virtual base::DictValue HandlePeekNavAction(
      const base::DictValue& payload) = 0;
  virtual base::DictValue HandleWindowControl(
      const base::DictValue& payload) = 0;
  virtual base::DictValue GetWindowMetrics() const = 0;

  virtual void SetWindowBackgroundColor(const std::string& hex_or_theme) = 0;
  virtual void ToggleTrafficLights(bool visible) = 0;

  virtual void OpenLittleArc(const GURL& url) = 0;
  virtual base::DictValue SyncLittleArc(const base::DictValue& payload) = 0;
  virtual void PromoteLittleArc(const base::DictValue& payload) = 0;

  virtual void OpenActiveDevTools(const std::string& tab_id,
                                  const base::DictValue& opts) = 0;
  virtual base::DictValue GetDevToolsState(
      const std::string& tab_id) const = 0;

  virtual base::DictValue GetMemoryStats() const = 0;
  virtual base::DictValue GetOptimizerState() const = 0;
  virtual base::DictValue SetOptimizerMode(const std::string& mode) = 0;
  virtual base::DictValue HibernateInactiveTabs() = 0;
  virtual bool ToggleReaderMode(const std::string& tab_id,
                                std::optional<bool> force_state) = 0;
  virtual bool SetMobileLite(const std::string& tab_id, bool enabled) = 0;
  virtual base::DictValue GetTabModes(const std::string& tab_id) const = 0;

  virtual base::ListValue CaptureLiveSnapshots() = 0;
  virtual base::DictValue GetMruSnapshots(
      const base::ListValue& tab_ids) = 0;
  virtual void CapturePageSnapshotAsync(
      const std::string& tab_id,
      base::OnceCallback<void(base::DictValue)> callback) = 0;
  virtual void CaptureFullPageSnapshotAsync(
      const std::string& tab_id,
      base::OnceCallback<void(base::DictValue)> callback) = 0;
  virtual void StartElementCapturePicker(const std::string& tab_id) = 0;
  virtual void OnElementCapturePicked(const std::string& tab_id,
                                      const base::DictValue& rect_payload) = 0;
  virtual content::WebContents* GetWebContentsForOmniTabId(
      const std::string& tab_id) const = 0;
  virtual content::WebContents* GetActiveWebContents() const = 0;
  virtual std::vector<content::WebContents*> GetAllOpenTabWebContents()
      const = 0;

  virtual void OpenNewWorkspaceWindow(const base::DictValue& opts) = 0;
  virtual void OpenPrivateOrTorWindow(bool tor, const GURL& initial_url) = 0;

  virtual base::DictValue HandlePrivateAction(
      const base::DictValue& payload) = 0;
  virtual base::DictValue HandleWorkspaceAction(
      const base::DictValue& payload) = 0;

  virtual bool ResolvePermissionPrompt(const std::string& prompt_id,
                                       const std::string& decision) = 0;

  virtual void OnTabStateUpdated(content::WebContents* contents) = 0;
  virtual void OnFindResult(const std::string& tab_id,
                            int matches,
                            int active_ordinal) = 0;
  virtual void OnTargetUrlChanged(content::WebContents* source,
                                  const GURL& url) = 0;
  virtual void OnWebContentsPaneFocused(const std::string& tab_id) = 0;

  virtual void DispatchOmniEvent(const std::string& channel,
                                 base::Value payload) = 0;
  virtual void SendOmniCommand(const std::string& command,
                               base::DictValue payload = base::DictValue()) = 0;
  virtual void ShowNativeToast(const std::string& message) = 0;
  virtual void ActivateMainWindow() = 0;
  virtual std::string GetWindowModeString() const = 0;
  virtual base::DictValue GetAuxiliarySummary() const = 0;
};

// Returns summary descriptors for active auxiliary (workspace or private/tor) windows.
base::ListValue ListAuxiliaryOmniShellWindows(bool private_mode);

// Attaches a WeakPtr<OmniShellHost> onto the WebContents hosting
// chrome://omni-shell/ so OmniShellHandler discovers its owning window cleanly.
class OmniShellHostAttachment : public base::SupportsUserData::Data {
 public:
  explicit OmniShellHostAttachment(base::WeakPtr<OmniShellHost> host);
  ~OmniShellHostAttachment() override;

  static void Attach(content::WebContents* contents,
                     base::WeakPtr<OmniShellHost> host);
  static OmniShellHost* FromWebContents(content::WebContents* contents);

  OmniShellHost* host() const { return host_.get(); }

 private:
  base::WeakPtr<OmniShellHost> host_;
};

// Attaches per-profile OmniShellHost* lookup fallback for secondary WebUI pages
// (e.g. chrome://omni-start/ running inside an active tab) so omniStart can
// dispatch commands back to the active browser window.
void RegisterActiveOmniShellHost(content::WebContents* shell_contents,
                                 base::WeakPtr<OmniShellHost> host);
void UnregisterActiveOmniShellHost(content::WebContents* shell_contents);
OmniShellHost* FindOmniShellHostForWebContents(content::WebContents* contents);
OmniShellHost* FindPrimaryMainOmniShellHost();

}  // namespace omni_shell

#endif  // BRAVE_BROWSER_UI_OMNI_SHELL_OMNI_SHELL_HOST_H_
