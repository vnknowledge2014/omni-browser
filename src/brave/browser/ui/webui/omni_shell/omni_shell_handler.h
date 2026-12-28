// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_SHELL_HANDLER_H_
#define BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_SHELL_HANDLER_H_

#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "base/containers/flat_map.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/task/cancelable_task_tracker.h"
#include "base/time/time.h"
#include "base/values.h"
#include "brave/browser/ui/webui/omni_shell/omni_state_store.h"
#include "components/history/core/browser/history_types.h"
#include "content/public/browser/web_ui_message_handler.h"
#include "ui/views/view_tracker.h"

class Profile;

namespace content {
class WebContents;
}  // namespace content

namespace network {
class SimpleURLLoader;
}  // namespace network

namespace omni_shell {

class OmniAiStreamJob;
class OmniShellHost;

// Handles ALL chrome.send('omniBridge', [requestId, channel, payload]) calls
// from chrome://omni-shell/, chrome://omni-start/, chrome://omni-private/,
// chrome://omni-workspace/, chrome://omni-player/, and
// chrome://omni-credential-bubble/.
class OmniShellHandler : public content::WebUIMessageHandler {
 public:
  explicit OmniShellHandler(Profile* profile);
  OmniShellHandler(const OmniShellHandler&) = delete;
  OmniShellHandler& operator=(const OmniShellHandler&) = delete;
  ~OmniShellHandler() override;

  // Pushes an unsolicited event back to the WebUI bridge (`window.__omniBridgeEvent`).
  void PushEvent(const std::string& channel, base::Value payload);
  void PushCommand(const std::string& command, base::DictValue payload);

  // content::WebUIMessageHandler:
  void RegisterMessages() override;
  void OnJavascriptAllowed() override;
  void OnJavascriptDisallowed() override;

 private:
  void HandleOmniBridge(const base::ListValue& args);

  void ResolvePromise(int request_id, base::Value result);
  void RejectPromise(int request_id, const std::string& error);

  OmniShellHost* FindHost();

  // Domain handlers
  void HandleSyncMethod(int request_id,
                        const std::string& channel,
                        base::Value payload);
  void HandleAiRequest(int request_id,
                       const std::string& channel,
                       base::Value payload);
  void ExecuteAiRequestWithKey(int request_id,
                               std::string channel,
                               base::Value payload,
                               base::DictValue cfg_dict,
                               OmniStateStore::ResolvedSecret secret);
  void SendAiChatCompletion(
      base::DictValue cfg_dict,
      base::ListValue messages,
      base::TimeDelta timeout,
      base::OnceCallback<void(bool ok,
                              std::string text,
                              std::string error,
                              int64_t latency_ms,
                              bool legacy_key)> cb);
  void SendAiChatCompletionWithSecret(
      base::DictValue cfg_dict,
      base::ListValue messages,
      base::TimeDelta timeout,
      OmniStateStore::ResolvedSecret secret,
      base::OnceCallback<void(bool ok,
                              std::string text,
                              std::string error,
                              int64_t latency_ms,
                              bool legacy_key)> cb);
  void HandleDiaChatStreamStart(int request_id, base::DictValue payload);
  void HandleDiaChatStreamCancel(int request_id, const std::string& stream_id);
  void HandleDiaExtractMentions(int request_id, base::DictValue payload);
  void HandleOmniStartBootstrap(int request_id);
  void HandleOmniStartSubmit(int request_id, base::DictValue payload);
  void HandleResolveInstantLink(int request_id, const std::string& query);
  void HandleFetchLinkPreview(int request_id, base::DictValue payload);
  void HandlePollLiveFolder(int request_id, base::DictValue payload);
  void HandleCropAndCopyCapture(int request_id, base::DictValue payload);
  void HandleSaveCapturePng(int request_id, base::DictValue payload);
  void HandleVaultGetSecret(int request_id, base::Value payload);
  void HandleVaultDeletePassword(int request_id, base::Value payload);
  void HandleVaultExportCsv(int request_id, base::DictValue payload);
  void HandleVaultImportCsv(int request_id, base::DictValue payload);
  void HandleVaultAuditHibp(int request_id);
  void HandleVaultFillActiveTab(int request_id, base::DictValue payload);
  void HandleVaultFillContactActiveTab(int request_id, base::DictValue payload);
  void HandleControlDownload(int request_id,
                             const std::string& channel,
                             base::Value payload);
  void HandleUndoTidyDownload(int request_id, base::DictValue payload);
  void HandleGetPerformancePrefs(int request_id);
  void HandleSetPerformancePrefs(int request_id, base::DictValue payload);
  void HandleDetectInstalledBrowsers(int request_id);
  void HandleImportFromBrowser(int request_id, base::DictValue payload);
  void HandleVideoBubble(int request_id,
                         const std::string& channel,
                         base::DictValue payload);
  void HandleSpacesToggleLock(int request_id, base::DictValue payload);
  void HandleSpacesUnlock(int request_id, base::DictValue payload);
  void HandleVerifyFileSha256(int request_id, base::DictValue payload);
  void HandleTorInstallBundle(int request_id, base::DictValue payload);
  void HandleTorStart(int request_id, base::DictValue payload);
  void StartTorBundleDownload(int request_id, bool use_fallback_url);
  void OnTorBundleDownloaded(
      int request_id,
      bool use_fallback_url,
      std::unique_ptr<network::SimpleURLLoader> owned_loader,
      std::optional<std::string> body);
  void EnsureLocalTorProvisionedAsync(
      base::OnceCallback<void(bool ready, std::string error)> done_cb);
  void HandleExtList(int request_id);
  void HandleExtLoadUnpacked(int request_id, base::DictValue payload);
  void HandleExtLoadPackage(int request_id, base::DictValue payload);
  void HandleExtOpenPopup(int request_id, base::DictValue payload);
  void HandleExtClosePopup(int request_id);
  void HandleExtToggle(int request_id, base::DictValue payload);
  void HandleExtSetIncognito(int request_id, base::DictValue payload);
  void HandleExtOpenOptions(int request_id, base::DictValue payload);
  void HandleExtSetCoop(int request_id, base::DictValue payload);
  void HandleGithubSyncConfigure(int request_id, base::DictValue payload);
  void HandleGithubSyncPush(int request_id, base::DictValue payload);
  void HandleGithubSyncPull(int request_id, base::DictValue payload);
  void HandleSecuritySetDoh(int request_id, base::DictValue payload);
  void HandleSecurityInspectTls(int request_id, base::DictValue payload);
  void HandleSecurityShredSiteData(int request_id, base::DictValue payload);
  void HandleClearBrowsingData(int request_id, base::DictValue payload);
  void HandleTorrentInspect(int request_id, base::Value payload);
  void HandleTorrentStart(int request_id, base::Value payload);
  void HandleTorrentStreamOpen(int request_id, base::Value payload);
  void HandleOpenExternalPlayer(int request_id, base::Value payload);
  void HandleRestorePreArcBackup(int request_id, base::Value payload);
  void HandleRefreshFavicons(int request_id, base::Value payload);
  void OnRefreshFaviconsLocalDone(int request_id,
                                  bool include_network,
                                  base::DictValue local_res);
  void HandleCheckForUpdates(int request_id, base::Value payload);
  void HandleSimulateOpenUrl(int request_id, base::Value payload);
  void HandleGapMethod(int request_id,
                       const std::string& channel,
                       base::DictValue opts);
  void EnsureGapObserverRegistered();
  void UnregisterGapObserver();

  void FinishExtLoadFromDir(int request_id, const base::FilePath& dir);
  void FinishExtInstallPackage(int request_id, const base::FilePath& file_path);

  void FetchLiveWebSearchResults(
      const std::string& raw_query,
      base::OnceCallback<void(std::vector<base::DictValue>)> cb);

  void OnMentionsHistoryReady(
      int request_id,
      std::vector<base::DictValue> tab_contexts,
      std::vector<base::DictValue> web_results,
      std::string gap_context,
      base::ListValue gap_sources,
      std::string search_query,
      std::string prompt,
      std::string selection,
      std::string selection_title,
      std::string selection_url,
      std::string active_title,
      std::string active_url,
      int max_chars,
      history::QueryResults results);

  raw_ptr<Profile> profile_;
  uint64_t gap_observer_id_ = 0;
  views::ViewTracker ext_popup_tracker_;
  views::ViewTracker ext_popup_anchor_tracker_;
  std::string open_popup_ext_id_;
  base::CancelableTaskTracker history_tracker_;
  base::CancelableTaskTracker favicon_tracker_;
  base::flat_map<std::string, std::unique_ptr<OmniAiStreamJob>> active_streams_;
  base::WeakPtr<content::WebContents> last_video_bubble_wc_;
  std::string last_video_bubble_tab_id_;
  bool last_video_bubble_paused_ = false;
  base::flat_map<std::string, base::DictValue> pending_credential_prompts_;
  base::WeakPtrFactory<OmniShellHandler> weak_factory_{this};
};

}  // namespace omni_shell

#endif  // BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_SHELL_HANDLER_H_
