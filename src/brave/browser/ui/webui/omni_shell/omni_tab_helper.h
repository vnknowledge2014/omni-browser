// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_TAB_HELPER_H_
#define BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_TAB_HELPER_H_

#include <cstdint>
#include <optional>
#include <set>
#include <string>

#include "base/functional/callback.h"
#include "base/memory/weak_ptr.h"
#include "base/scoped_observation.h"
#include "base/timer/timer.h"
#include "base/values.h"
#include "brave/browser/brave_shields/brave_shields_tab_helper.h"
#include "components/favicon/core/favicon_driver.h"
#include "components/favicon/core/favicon_driver_observer.h"
#include "content/public/browser/web_contents_observer.h"
#include "content/public/browser/web_contents_user_data.h"
#include "third_party/blink/public/mojom/favicon/favicon_url.mojom-forward.h"
#include "url/gurl.h"

namespace gfx {
class Image;
}  // namespace gfx

namespace omni_shell {

// Observes each real Chromium WebContents tab managed by Omni Shell, syncing
// URL/title/loading/audio/favicon/filtering-log events back to
// chrome://omni-shell/, applying Boosts 2.0 CSS/JS, and extracting DOM text
// for Omni AI mentions.
class OmniTabHelper : public content::WebContentsObserver,
                      public content::WebContentsUserData<OmniTabHelper>,
                      public brave_shields::BraveShieldsTabHelper::Observer,
                      public favicon::FaviconDriverObserver {
 public:
  OmniTabHelper(const OmniTabHelper&) = delete;
  OmniTabHelper& operator=(const OmniTabHelper&) = delete;
  ~OmniTabHelper() override;

  void SetOmniTabId(const std::string& tab_id);
  const std::string& omni_tab_id() const { return omni_tab_id_; }
  bool announced_to_shell() const { return announced_to_shell_; }
  void set_announced_to_shell(bool announced) {
    announced_to_shell_ = announced;
  }
  const GURL& pending_nav_url() const { return pending_nav_url_; }
  const std::string& last_emitted_favicon() const {
    return last_emitted_favicon_;
  }
  bool last_favicon_is_dynamic() const { return last_favicon_is_dynamic_; }
  void ClearLoggedResourceKeys() { logged_resource_keys_.clear(); }

  void SetCustomBoost(const std::string& css, const std::string& js);
  void ApplyBoostDict(const base::DictValue* boost_dict);
  void ApplyBoostNow();
  void ApplyUserCosmeticRulesNow();
  static void RefreshUserCosmeticRulesForAllTabs();
  void StartZapMode();
  void StartElementCapturePicker();
  void TriggerInlineWrite();
  void DeliverInlineWriteResult(const std::string& req_id,
                                const std::string& text,
                                const std::string& error);
  void TriggerSelectionAi(const std::string& selected_text,
                          const std::string& action,
                          int x = -1,
                          int y = -1);
  void DeliverSelectionAiResult(const std::string& req_id,
                                const std::string& text,
                                const std::string& target_language,
                                const std::string& error);
  void SetMobileLiteMode(bool enabled);
  bool mobile_lite_mode() const { return mobile_lite_mode_; }
  void SetReaderMode(bool enabled);
  bool reader_mode() const { return reader_mode_; }
  void EmitTabState();

  void ScanPageMedia(base::OnceCallback<void(base::ListValue)> callback);

  void ExtractDomContext(int max_chars,
                         base::OnceCallback<void(base::DictValue)> callback);

  // content::WebContentsObserver:
  void DidStartNavigation(
      content::NavigationHandle* navigation_handle) override;
  void DidFinishNavigation(
      content::NavigationHandle* navigation_handle) override;
  void PrimaryMainDocumentElementAvailable() override;
  void DOMContentLoaded(content::RenderFrameHost* render_frame_host) override;
  void DocumentOnLoadCompletedInPrimaryMainFrame() override;
  void DidFinishLoad(content::RenderFrameHost* render_frame_host,
                     const GURL& validated_url) override;
  void DidStartLoading() override;
  void DidStopLoading() override;
  void TitleWasSet(content::NavigationEntry* entry) override;
  void DidUpdateFaviconURL(
      content::RenderFrameHost* render_frame_host,
      const std::vector<blink::mojom::FaviconURLPtr>& candidates,
      blink::mojom::FaviconUpdateReason reason) override;
  void OnAudioStateChanged(bool audible) override;
  void DidUpdateAudioMutingState(bool muted) override;
  void DidChangeVisibleSecurityState() override;
  void DidReceiveFindReply(int request_id,
                           int number_of_matches,
                           const gfx::Rect& selection_rect,
                           int active_match_ordinal,
                           bool final_update) override;
  void DidGetUserInteraction(const blink::WebInputEvent& event) override;
  void OnWebContentsFocused(
      content::RenderWidgetHost* render_widget_host) override;
  void OnDidAddMessageToConsole(
      content::RenderFrameHost* source_frame,
      blink::mojom::ConsoleMessageLevel log_level,
      const std::u16string& message,
      int32_t line_no,
      const std::u16string& source_id,
      const std::optional<std::u16string>& untrusted_stack_trace) override;
  void WebContentsDestroyed() override;

  // brave_shields::BraveShieldsTabHelper::Observer:
  void OnResourcesChanged() override;
  void OnShieldsEnabledChanged() override;
  void OnFaviconUpdated() override {}

  // favicon::FaviconDriverObserver:
  void OnFaviconUpdated(favicon::FaviconDriver* favicon_driver,
                        NotificationIconType notification_icon_type,
                        const GURL& icon_url,
                        bool icon_url_changed,
                        const gfx::Image& image) override;

 private:
  friend class content::WebContentsUserData<OmniTabHelper>;

  explicit OmniTabHelper(content::WebContents* web_contents);

  std::string EffectiveTabId() const;
  bool MarkBridgeRequestHandled(const std::string& req_id);
  void EnsureShieldsObservation();
  void ResetShieldsObservation();
  void EnsureFaviconObservation();
  void EmitShieldsBlockedState();
  void RecordFilteringLogUpdates();
  void InspectNavigationGapHeaders(
      content::NavigationHandle* navigation_handle);
  void EmitFaviconUpdate(const std::string& icon_src, bool is_dynamic);
  void ApplyUserCosmeticRulesToFrame(content::RenderFrameHost* rfh);
  void HandleZapPayload(const base::DictValue& zapped);
  void PollZapResult();
  void HandleInlineWritePayload(const base::DictValue& payload);
  void PollInlineWriteRequest();
  void InstallSelectionAiToolbar();
  void InstallSelectionAiToolbarInFrame(content::RenderFrameHost* rfh);
  void HandleSelectionAiPayload(const base::DictValue& payload);
  void PollSelectionAiRequest();
  void HandleElementCapturePayload(const base::DictValue& payload);
  void InstallContactAutofill();
  void InstallContactAutofillInFrame(content::RenderFrameHost* rfh);
  void HandleContactAutofillPayload(content::RenderFrameHost* source_frame,
                                    const base::DictValue& payload);
  void FillContactInFrame(content::RenderFrameHost* rfh,
                          const base::DictValue& contact);

  std::string omni_tab_id_;
  std::string bridge_token_;
  bool announced_to_shell_ = false;
  GURL pending_nav_url_;
  std::string custom_css_;
  std::string custom_js_;
  std::string last_applied_boost_key_;
  std::string last_applied_boost_css_key_;
  bool primary_doc_ready_ = false;
  std::string last_emitted_favicon_;
  bool last_favicon_is_dynamic_ = false;
  int last_favicon_pixel_size_ = 0;
  bool custom_boost_override_ = false;
  bool zap_mode_active_ = false;
  bool inline_write_active_ = false;
  bool selection_ai_installed_ = false;
  bool contact_autofill_installed_ = false;
  bool mobile_lite_mode_ = false;
  bool reader_mode_ = false;
  std::set<int64_t> intercepted_nav_ids_;
  std::set<std::string> handled_bridge_req_ids_;
  std::set<std::string> logged_resource_keys_;
  base::RepeatingTimer zap_poll_timer_;
  base::WeakPtr<brave_shields::BraveShieldsTabHelper> observed_shields_helper_;
  base::ScopedObservation<favicon::FaviconDriver, favicon::FaviconDriverObserver>
      favicon_observation_{this};
  base::WeakPtrFactory<OmniTabHelper> weak_factory_{this};

  WEB_CONTENTS_USER_DATA_KEY_DECL();
};

}  // namespace omni_shell

#endif  // BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_TAB_HELPER_H_
