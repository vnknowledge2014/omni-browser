// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/webui/omni_shell/omni_tab_helper.h"

#include <string_view>
#include <utility>
#include <vector>

#include "base/base64.h"
#include "base/containers/flat_set.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/no_destructor.h"
#include "base/strings/string_util.h"
#include "base/strings/stringprintf.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "base/time/time.h"
#include "base/unguessable_token.h"
#include "brave/browser/ui/omni_shell/omni_shell_host.h"
#include "brave/browser/ui/webui/omni_shell/omni_adblock_manager.h"
#include "brave/browser/ui/webui/omni_shell/omni_gap_manager.h"
#include "brave/browser/ui/webui/omni_shell/omni_state_store.h"
#include "brave/components/constants/pref_names.h"
#include "chrome/browser/profiles/profile.h"
#include "components/favicon/content/content_favicon_driver.h"
#include "components/prefs/pref_service.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/navigation_entry.h"
#include "content/public/browser/navigation_handle.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "content/public/common/isolated_world_ids.h"
#include "net/http/http_connection_info.h"
#include "net/http/http_response_headers.h"
#include "third_party/blink/public/common/input/web_input_event.h"
#include "third_party/blink/public/mojom/favicon/favicon_url.mojom.h"
#include "third_party/skia/include/core/SkBitmap.h"
#include "ui/gfx/codec/png_codec.h"
#include "ui/gfx/image/image.h"
#include "url/gurl.h"
#include "url/origin.h"
#include "url/url_constants.h"

namespace omni_shell {

namespace {

constexpr int32_t kOmniIsolatedWorldId =
    content::ISOLATED_WORLD_ID_CONTENT_END + 2;

std::string JsStringLiteral(const std::string& input) {
  std::string out;
  base::JSONWriter::Write(base::Value(input), &out);
  return out;
}

std::string NormalizeHostForLog(std::string_view raw_host) {
  std::string host = base::ToLowerASCII(raw_host);
  if (base::StartsWith(host, "www.")) {
    host = host.substr(4);
  }
  return host;
}

bool IsSensitiveAuthHost(const GURL& url) {
  if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS()) {
    return true;
  }
  const std::string host = base::ToLowerASCII(url.host());
  return host == "accounts.google.com" ||
         base::EndsWith(host, ".accounts.google.com") ||
         host == "appleid.apple.com" || host == "idmsa.apple.com" ||
         host == "login.microsoftonline.com" || host == "login.live.com" ||
         base::EndsWith(host, ".auth0.com") ||
         base::EndsWith(host, ".okta.com");
}

bool IsAllowedSelectionAiUrl(const GURL& url) {
  if (!url.is_valid()) {
    return false;
  }
  if (url.SchemeIsFile()) {
    return true;
  }
  if (!url.SchemeIsHTTPOrHTTPS()) {
    return false;
  }
  return !IsSensitiveAuthHost(url);
}

bool IsAllowedSelectionAiSubframeUrl(const GURL& url) {
  if (!url.is_valid() || url.is_empty() || url.IsAboutBlank() ||
      url.SchemeIs(url::kAboutScheme) || url.SchemeIs(url::kDataScheme) ||
      url.SchemeIs(url::kBlobScheme)) {
    return true;
  }
  if (url.SchemeIsFile()) {
    return true;
  }
  if (url.SchemeIsHTTPOrHTTPS()) {
    return !IsSensitiveAuthHost(url);
  }
  return false;
}

bool IsRawIcoUrl(const GURL& url) {
  if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS()) {
    return false;
  }
  const std::string path_lower = base::ToLowerASCII(url.path());
  return base::EndsWith(path_lower, ".ico");
}

bool IsLeoChatRedirectUrl(const GURL& url) {
  if (!url.is_valid()) {
    return false;
  }
  if (!(url.SchemeIs("chrome") || url.SchemeIs("brave") ||
        url.SchemeIs("chrome-untrusted"))) {
    return false;
  }
  const std::string host = base::ToLowerASCII(url.host());
  return host == "leo-ai" || host == "aichat";
}

std::string ResolveOmniSettingsTabForUrl(const GURL& url) {
  if (IsLeoChatRedirectUrl(url)) {
    return "__omni_ai_chat__";
  }
  if (!url.is_valid() || !(url.SchemeIs("chrome") || url.SchemeIs("brave"))) {
    return "";
  }
  const std::string host = base::ToLowerASCII(url.host());
  const std::string path = base::ToLowerASCII(url.path());
  if (host == "settings") {
    if (path.find("shield") != std::string::npos ||
        path.find("contentfilter") != std::string::npos ||
        path.find("adblock") != std::string::npos) {
      return "adguard";
    }
    if (path.find("password") != std::string::npos ||
        path.find("autofill") != std::string::npos ||
        path.find("passkey") != std::string::npos) {
      return "passwords";
    }
    if (path.find("sync") != std::string::npos) {
      return "sync";
    }
    if (path.find("leo") != std::string::npos ||
        path.find("aichat") != std::string::npos) {
      return "max";
    }
    if (path.find("download") != std::string::npos) {
      return "general";
    }
    if (path.find("gap") != std::string::npos ||
        path.find("graphprotocol") != std::string::npos) {
      return "gap";
    }
    if (path.find("privacy") != std::string::npos ||
        path.find("security") != std::string::npos ||
        path.find("clearbrowserdata") != std::string::npos) {
      return "privacy";
    }
    return "general";
  }
  if (host == "gap" || host == "omni-gap") {
    return "gap";
  }
  if (host == "adblock" || host == "shields") {
    return "adguard";
  }
  if (host == "sync") {
    return "sync";
  }
  if (host == "wallet" || host == "rewards") {
    return "general";
  }
  return "";
}

bool IsInterceptableSettingsUrl(const GURL& url) {
  return !ResolveOmniSettingsTabForUrl(url).empty();
}

base::flat_set<OmniTabHelper*>& GetLiveTabHelpers() {
  static base::NoDestructor<base::flat_set<OmniTabHelper*>> helpers;
  return *helpers;
}

}  // namespace

WEB_CONTENTS_USER_DATA_KEY_IMPL(OmniTabHelper);

OmniTabHelper::OmniTabHelper(content::WebContents* web_contents)
    : content::WebContentsObserver(web_contents),
      content::WebContentsUserData<OmniTabHelper>(*web_contents),
      bridge_token_(base::UnguessableToken::Create().ToString()),
      primary_doc_ready_(
          web_contents->IsDocumentOnLoadCompletedInPrimaryMainFrame()) {
  GetLiveTabHelpers().insert(this);
  EnsureShieldsObservation();
  EnsureFaviconObservation();
}

std::string OmniTabHelper::EffectiveTabId() const {
  return omni_tab_id_.empty() ? "peek_active" : omni_tab_id_;
}

bool OmniTabHelper::MarkBridgeRequestHandled(const std::string& req_id) {
  if (req_id.empty()) {
    return true;
  }
  if (handled_bridge_req_ids_.contains(req_id)) {
    return false;
  }
  if (handled_bridge_req_ids_.size() > 128) {
    handled_bridge_req_ids_.clear();
  }
  handled_bridge_req_ids_.insert(req_id);
  return true;
}

OmniTabHelper::~OmniTabHelper() {
  GetLiveTabHelpers().erase(this);
  zap_poll_timer_.Stop();
  ResetShieldsObservation();
  favicon_observation_.Reset();
}

void OmniTabHelper::EnsureFaviconObservation() {
  if (!web_contents()) {
    return;
  }
  auto* driver = favicon::ContentFaviconDriver::FromWebContents(web_contents());
  if (driver && !favicon_observation_.IsObservingSource(driver)) {
    favicon_observation_.Reset();
    favicon_observation_.Observe(driver);
  }
}

void OmniTabHelper::ResetShieldsObservation() {
  if (observed_shields_helper_) {
    observed_shields_helper_->RemoveObserver(this);
    observed_shields_helper_.reset();
  }
}

void OmniTabHelper::EnsureShieldsObservation() {
  if (!web_contents()) {
    return;
  }
  auto* tab = tabs::TabInterface::MaybeGetFromContents(web_contents());
  if (!tab) {
    ResetShieldsObservation();
    return;
  }
  auto* helper = brave_shields::BraveShieldsTabHelper::From(tab);
  if (observed_shields_helper_.get() == helper) {
    return;
  }
  ResetShieldsObservation();
  if (helper) {
    helper->AddObserver(this);
    observed_shields_helper_ = helper->GetWeakPtr();
  }
}

void OmniTabHelper::WebContentsDestroyed() {
  GetLiveTabHelpers().erase(this);
  zap_poll_timer_.Stop();
  ResetShieldsObservation();
  favicon_observation_.Reset();
  weak_factory_.InvalidateWeakPtrs();
}

void OmniTabHelper::OnResourcesChanged() {
  EmitShieldsBlockedState();
  RecordFilteringLogUpdates();
}

void OmniTabHelper::OnShieldsEnabledChanged() {
  EmitShieldsBlockedState();
  ApplyUserCosmeticRulesNow();
}

void OmniTabHelper::EmitShieldsBlockedState() {
  if (!web_contents()) {
    return;
  }
  OmniShellHost* shell_host = FindOmniShellHostForWebContents(web_contents());
  if (!shell_host) {
    return;
  }
  auto* tab = tabs::TabInterface::MaybeGetFromContents(web_contents());
  auto* helper = tab ? brave_shields::BraveShieldsTabHelper::From(tab) : nullptr;
  if (!helper) {
    return;
  }
  const int blocked_on_host = helper->GetTotalBlockedCount();
  uint64_t total_blocked = static_cast<uint64_t>(blocked_on_host);
  if (auto* profile =
          Profile::FromBrowserContext(web_contents()->GetBrowserContext());
      profile && profile->GetPrefs()) {
    uint64_t saved = profile->GetPrefs()->GetUint64(kAdsBlocked) +
                     profile->GetPrefs()->GetUint64(kTrackersBlocked);
    if (saved > total_blocked) {
      total_blocked = saved;
    }
  }
  std::string host =
      NormalizeHostForLog(web_contents()->GetLastCommittedURL().host());
  base::DictValue evt;
  evt.Set("host", host);
  evt.Set("tabId", omni_tab_id_);
  evt.Set("enabled", helper->IsBraveShieldsEnabled());
  evt.Set("blockedOnHost", blocked_on_host);
  evt.Set("blockedCount", blocked_on_host);
  evt.Set("totalBlocked", static_cast<double>(total_blocked));
  shell_host->DispatchOmniEvent("arc:shields-blocked",
                                base::Value(std::move(evt)));
}

void OmniTabHelper::RecordFilteringLogUpdates() {
  if (!web_contents() || !web_contents()->GetBrowserContext()) {
    return;
  }
  if (Profile* prof =
          Profile::FromBrowserContext(web_contents()->GetBrowserContext());
      prof && prof->IsOffTheRecord()) {
    return;
  }
  auto* tab = tabs::TabInterface::MaybeGetFromContents(web_contents());
  auto* helper = tab ? brave_shields::BraveShieldsTabHelper::From(tab) : nullptr;
  if (!helper) {
    return;
  }

  std::vector<GURL> ads = helper->GetBlockedAdsList();
  std::vector<GURL> js = helper->GetBlockedJsList();
  std::vector<GURL> redirects = helper->GetHttpRedirectsList();
  std::vector<GURL> fps = helper->GetFingerprintsList();
  if (ads.empty() && js.empty() && redirects.empty() && fps.empty()) {
    logged_resource_keys_.clear();
    return;
  }

  std::string page_host =
      NormalizeHostForLog(web_contents()->GetLastCommittedURL().host());
  std::vector<base::DictValue> new_entries;

  auto record_list = [&](const std::vector<GURL>& urls,
                         const std::string& category,
                         const std::string& action) {
    for (const GURL& u : urls) {
      if (!u.is_valid()) {
        continue;
      }
      const std::string key = category + "|" + u.spec();
      if (logged_resource_keys_.contains(key)) {
        continue;
      }
      logged_resource_keys_.insert(key);
      std::string req_host = NormalizeHostForLog(u.host());
      base::DictValue entry = OmniAdblockManager::RecordFilteringLogEntry(
          omni_tab_id_, page_host, u.spec(), req_host, category, action);
      new_entries.push_back(std::move(entry));
    }
  };

  record_list(ads, "ad", "blocked");
  record_list(js, "script", "blocked");
  record_list(redirects, "redirect", "redirected");
  record_list(fps, "fingerprint", "blocked");

  if (new_entries.empty()) {
    return;
  }
  if (OmniShellHost* shell_host =
          FindOmniShellHostForWebContents(web_contents())) {
    for (auto& entry : new_entries) {
      base::DictValue evt;
      evt.Set("entry", std::move(entry));
      evt.Set("tabId", omni_tab_id_);
      evt.Set("host", page_host);
      shell_host->DispatchOmniEvent("arc:adblock-filtering-log",
                                    base::Value(std::move(evt)));
    }
  }
}

void OmniTabHelper::SetOmniTabId(const std::string& tab_id) {
  if (omni_tab_id_ == tab_id) {
    return;
  }
  omni_tab_id_ = tab_id;
  EnsureFaviconObservation();
  EmitTabState();
}

void OmniTabHelper::SetCustomBoost(const std::string& css,
                                   const std::string& js) {
  custom_css_ = css;
  custom_js_ = js;
  custom_boost_override_ = true;
  ApplyBoostNow();
}

void OmniTabHelper::ApplyBoostDict(const base::DictValue* boost_dict) {
  if (!boost_dict) {
    custom_css_.clear();
    custom_js_.clear();
    custom_boost_override_ = false;
  } else {
    OmniStateStore::BoostMatch m =
        OmniStateStore::BuildBoostMatchFromDict(*boost_dict);
    custom_css_ = std::move(m.css);
    custom_js_ = std::move(m.js);
    custom_boost_override_ = true;
  }
  ApplyBoostNow();
}

void OmniTabHelper::ApplyBoostNow() {
  if (!web_contents() || !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    return;
  }
  const GURL& url = web_contents()->GetLastCommittedURL();
  if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS()) {
    return;
  }
  OmniStateStore::BoostMatch boost =
      OmniStateStore::GetInstance()->FindBoostForUrl(url.spec());
  std::string effective_css = custom_boost_override_ ? custom_css_ : boost.css;
  const std::string& effective_js =
      custom_boost_override_ ? custom_js_ : boost.js;
  if (mobile_lite_mode_) {
    if (!effective_css.empty()) {
      effective_css.push_back('\n');
    }
    effective_css.append(
        "html, body { max-width: 460px !important; margin-left: auto !important; "
        "margin-right: auto !important; font-size: 15px !important; } "
        "img, video, table { max-width: 100% !important; height: auto !important; }");
  }
  if (reader_mode_) {
    if (!effective_css.empty()) {
      effective_css.push_back('\n');
    }
    effective_css.append(
        "body{max-width:72ch!important;margin:2rem auto!important;"
        "font-size:18px!important;line-height:1.7!important;"
        "padding:0 1.5rem!important;}"
        "header,nav,aside,footer,.ad,.ads{display:none!important;}");
  }

  const std::string origin = url::Origin::Create(url).Serialize();
  const std::string css_key = origin + "\x1f" + effective_css;
  const std::string boost_key =
      origin + "\x1f" + effective_css + "\x1f" + effective_js;

  if (css_key != last_applied_boost_css_key_) {
    std::string script = base::StringPrintf(
        "(() => {"
        "  const css = %s;"
        "  let el = document.getElementById('__omni_boost_style__');"
        "  if (css) {"
        "    if (!el) {"
        "      el = document.createElement('style');"
        "      el.id = '__omni_boost_style__';"
        "      (document.head || document.documentElement).appendChild(el);"
        "    }"
        "    if (el.textContent !== css) el.textContent = css;"
        "  } else if (el) {"
        "    el.remove();"
        "  }"
        "})();",
        JsStringLiteral(effective_css).c_str());

    web_contents()->GetPrimaryMainFrame()->ExecuteJavaScriptInIsolatedWorld(
        base::UTF8ToUTF16(script), base::DoNothing(), kOmniIsolatedWorldId);
    if (primary_doc_ready_ || !effective_css.empty()) {
      last_applied_boost_css_key_ = css_key;
    }
  }

  if (boost_key != last_applied_boost_key_ &&
      (primary_doc_ready_ || effective_js.empty())) {
    last_applied_boost_key_ = boost_key;
    if (!effective_js.empty()) {
      web_contents()->GetPrimaryMainFrame()->ExecuteJavaScriptInIsolatedWorld(
          base::UTF8ToUTF16(effective_js), base::DoNothing(),
          kOmniIsolatedWorldId);
    }
  }
}

// static
void OmniTabHelper::RefreshUserCosmeticRulesForAllTabs() {
  std::vector<OmniTabHelper*> snapshot(GetLiveTabHelpers().begin(),
                                       GetLiveTabHelpers().end());
  for (OmniTabHelper* helper : snapshot) {
    if (helper && helper->web_contents()) {
      helper->ApplyUserCosmeticRulesNow();
    }
  }
}

void OmniTabHelper::ApplyUserCosmeticRulesToFrame(
    content::RenderFrameHost* rfh) {
  if (!rfh || !rfh->IsRenderFrameLive() || !web_contents()) {
    return;
  }
  const GURL& main_url = web_contents()->GetLastCommittedURL();
  const GURL& frame_url = rfh->GetLastCommittedURL();
  const GURL& eff_url =
      (frame_url.is_valid() && frame_url.SchemeIsHTTPOrHTTPS()) ? frame_url
                                                                : main_url;
  if (!eff_url.is_valid() || !eff_url.SchemeIsHTTPOrHTTPS()) {
    return;
  }
  auto* tab = tabs::TabInterface::MaybeGetFromContents(web_contents());
  auto* shields =
      tab ? brave_shields::BraveShieldsTabHelper::From(tab) : nullptr;
  const bool shields_enabled = !shields || shields->IsBraveShieldsEnabled();

  std::string css;
  if (shields_enabled) {
    if (main_url.is_valid() && main_url.SchemeIsHTTPOrHTTPS()) {
      css = OmniAdblockManager::GetUserCosmeticCssForUrl(main_url);
    }
    if (frame_url.is_valid() && frame_url.SchemeIsHTTPOrHTTPS() &&
        (!main_url.is_valid() || frame_url.host() != main_url.host())) {
      std::string frame_css =
          OmniAdblockManager::GetUserCosmeticCssForUrl(frame_url);
      if (!frame_css.empty()) {
        if (!css.empty()) css.push_back('\n');
        css.append(frame_css);
      }
    }
  }

  std::string script = base::StringPrintf(
      "(() => {"
      "  const css = %s;"
      "  let el = document.getElementById('__omni_user_adblock_cosmetic__');"
      "  if (css) {"
      "    if (!el) {"
      "      el = document.createElement('style');"
      "      el.id = '__omni_user_adblock_cosmetic__';"
      "      (document.head || document.documentElement).appendChild(el);"
      "    }"
      "    if (el.textContent !== css) el.textContent = css;"
      "  } else if (el) {"
      "    el.remove();"
      "  }"
      "})();",
      JsStringLiteral(css).c_str());
  rfh->ExecuteJavaScriptInIsolatedWorld(
      base::UTF8ToUTF16(script), base::DoNothing(), kOmniIsolatedWorldId);
}

void OmniTabHelper::ApplyUserCosmeticRulesNow() {
  if (!web_contents() || !web_contents()->GetPrimaryMainFrame()) {
    return;
  }
  web_contents()->GetPrimaryMainFrame()->ForEachRenderFrameHost(
      [this](content::RenderFrameHost* rfh) {
        ApplyUserCosmeticRulesToFrame(rfh);
      });
}

void OmniTabHelper::StartZapMode() {
  if (!web_contents() || !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    return;
  }
  zap_mode_active_ = true;
  static constexpr char16_t kZapScript[] = uR"JS(
    (() => {
      if (window.__omniZapActive) return;
      const BRIDGE_TOKEN = String(window.__omniBridgeToken || '');
      const emitZapBridge = (payload) => {
        try {
          console.debug('__OMNI_ISOLATED_BRIDGE__:' + JSON.stringify({
            bridge: 'zap',
            token: BRIDGE_TOKEN,
            payload
          }));
        } catch (_e) {}
      };
      window.__omniZapActive = true;
      window.__omniLastZapped = null;
      window.__omniZapCanceled = false;

      const hostName = String(location.hostname || '').toLowerCase().replace(/^www\./, '');
      let locked = false;
      let chain = [];
      let chainIdx = 0;
      let previewHidden = false;
      let previewStyleEl = null;

      const overlay = document.createElement('div');
      overlay.id = '__omni_zap_ring__';
      overlay.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #38bdf8;background:rgba(56,189,248,0.16);border-radius:6px;box-shadow:0 0 0 1px rgba(15,23,42,0.45);display:none;transition:all 60ms ease-out;';
      document.documentElement.appendChild(overlay);

      const hudHost = document.createElement('div');
      hudHost.id = '__omni_zap_hud_host__';
      hudHost.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
      document.documentElement.appendChild(hudHost);
      const shadow = hudHost.attachShadow({ mode: 'closed' });

      const styleEl = document.createElement('style');
      styleEl.textContent = [
        ':host { all: initial; }',
        '.hud { position:fixed; right:20px; bottom:20px; width:368px; max-width:calc(100vw - 32px); pointer-events:auto;',
        '  background:rgba(20,22,29,0.95); backdrop-filter:blur(18px); color:#f8fafc;',
        '  border:1px solid rgba(255,255,255,0.14); border-radius:14px; padding:14px 16px;',
        '  box-shadow:0 18px 44px rgba(0,0,0,0.52); font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif; font-size:12px; line-height:1.4; }',
        '.hdr { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px; }',
        '.title { font-weight:600; font-size:13px; color:#f8fafc; display:flex; align-items:center; gap:6px; }',
        '.badge { font-size:11px; padding:2px 7px; border-radius:999px; background:rgba(56,189,248,0.16); color:#7dd3fc; font-weight:500; }',
        '.sub { color:#94a3b8; font-size:11px; margin-bottom:10px; }',
        '.slider-row { display:flex; align-items:center; gap:8px; margin-bottom:10px; }',
        '.slider-lbl { font-size:11px; color:#94a3b8; white-space:nowrap; }',
        'input[type="range"] { flex:1; accent-color:#38bdf8; cursor:pointer; }',
        '.rule-input { width:100%; box-sizing:border-box; padding:7px 9px; border-radius:8px; border:1px solid rgba(255,255,255,0.16);',
        '  background:rgba(15,17,23,0.85); color:#e2e8f0; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; outline:none; margin-bottom:10px; }',
        '.rule-input:focus { border-color:#38bdf8; }',
        '.actions { display:flex; flex-wrap:wrap; gap:6px; align-items:center; justify-content:flex-end; }',
        '.btn { border:1px solid rgba(255,255,255,0.14); background:rgba(255,255,255,0.07); color:#e2e8f0;',
        '  border-radius:8px; padding:6px 10px; font-size:11px; font-weight:500; cursor:pointer; }',
        '.btn:hover { background:rgba(255,255,255,0.14); }',
        '.btn[aria-pressed="true"] { background:rgba(56,189,248,0.22); border-color:#38bdf8; color:#bae6fd; }',
        '.btn-primary { background:#0284c7; border-color:#0ea5e9; color:#ffffff; font-weight:600; }',
        '.btn-primary:hover { background:#0369a1; }',
        '.btn-ghost { background:transparent; border-color:transparent; color:#94a3b8; }',
        '.btn-ghost:hover { color:#f8fafc; background:rgba(255,255,255,0.08); }',
      ].join('\n');
      shadow.appendChild(styleEl);

      const hud = document.createElement('div');
      hud.className = 'hud';
      shadow.appendChild(hud);

      const hdr = document.createElement('div');
      hdr.className = 'hdr';
      const titleEl = document.createElement('div');
      titleEl.className = 'title';
      titleEl.textContent = 'AdGuard Element Blocker';
      const matchBadge = document.createElement('span');
      matchBadge.className = 'badge';
      matchBadge.textContent = 'Inspecting';
      hdr.append(titleEl, matchBadge);

      const subEl = document.createElement('div');
      subEl.className = 'sub';
      subEl.textContent = 'Hover any element and click to select. Press Esc to cancel.';

      const editorWrap = document.createElement('div');
      editorWrap.style.display = 'none';

      const sliderRow = document.createElement('div');
      sliderRow.className = 'slider-row';
      const parentLbl = document.createElement('span');
      parentLbl.className = 'slider-lbl';
      parentLbl.textContent = 'Parent';
      const depthSlider = document.createElement('input');
      depthSlider.type = 'range';
      depthSlider.min = '0';
      depthSlider.max = '0';
      depthSlider.value = '0';
      depthSlider.setAttribute('aria-label', 'Parent to Child DOM depth');
      const childLbl = document.createElement('span');
      childLbl.className = 'slider-lbl';
      childLbl.textContent = 'Child';
      sliderRow.append(parentLbl, depthSlider, childLbl);

      const ruleInput = document.createElement('input');
      ruleInput.type = 'text';
      ruleInput.className = 'rule-input';
      ruleInput.spellcheck = false;
      ruleInput.setAttribute('aria-label', 'Filter rule preview');

      const optsRow = document.createElement('div');
      optsRow.style.cssText = 'display:flex;gap:12px;align-items:center;margin-bottom:10px;font-size:11px;color:#cbd5e1;';
      const similarWrap = document.createElement('label');
      similarWrap.style.cssText = 'display:inline-flex;align-items:center;gap:5px;cursor:pointer;';
      const similarCb = document.createElement('input');
      similarCb.type = 'checkbox';
      const similarTxt = document.createElement('span');
      similarTxt.textContent = 'Block similar elements';
      similarWrap.append(similarCb, similarTxt);

      const globalWrap = document.createElement('label');
      globalWrap.style.cssText = 'display:inline-flex;align-items:center;gap:5px;cursor:pointer;';
      const globalCb = document.createElement('input');
      globalCb.type = 'checkbox';
      const globalTxt = document.createElement('span');
      globalTxt.textContent = 'All websites';
      globalWrap.append(globalCb, globalTxt);
      optsRow.append(similarWrap, globalWrap);

      editorWrap.append(sliderRow, optsRow, ruleInput);

      const actions = document.createElement('div');
      actions.className = 'actions';

      const previewBtn = document.createElement('button');
      previewBtn.type = 'button';
      previewBtn.className = 'btn';
      previewBtn.textContent = 'Preview Hide';
      previewBtn.setAttribute('aria-pressed', 'false');
      previewBtn.style.display = 'none';

      const zapOnceBtn = document.createElement('button');
      zapOnceBtn.type = 'button';
      zapOnceBtn.className = 'btn';
      zapOnceBtn.textContent = 'Zap Once';
      zapOnceBtn.style.display = 'none';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn-primary';
      saveBtn.textContent = 'Save Permanent Rule';
      saveBtn.style.display = 'none';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn-ghost';
      cancelBtn.textContent = 'Cancel (Esc)';

      actions.append(cancelBtn, previewBtn, zapOnceBtn, saveBtn);
      hud.append(hdr, subEl, editorWrap, actions);

      const isVolatileToken = (tok) => {
        if (!tok) return true;
        if (/^(?:div-gpt-ad|google_ads_iframe|aswift_|ad_unit|taboola-|outbrain_widget_|gpt_unit_|__next_)/i.test(tok)) return true;
        if (/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(tok)) return true;
        if (/\d{4,}/.test(tok)) return true;
        if (/(?:^|[-_])[0-9a-f]{6,}$/i.test(tok)) return true;
        if (/^(?:css|sc|jss|makeStyles|svelte|emotion)-[A-Za-z0-9_-]{4,}$/.test(tok)) return true;
        return false;
      };
      const volatileIdPrefix = (id) => {
        if (!id) return '';
        for (const p of ['div-gpt-ad-', 'google_ads_iframe_', 'aswift_', 'taboola-', 'outbrain_widget_', 'gpt_unit_']) {
          if (id.startsWith(p)) return '[id^="' + p + '"]';
        }
        return '';
      };
      const stableAttrSelector = (node) => {
        if (!node || typeof node.getAttribute !== 'function') return '';
        for (const attr of ['data-ad-slot', 'data-ad-unit', 'data-ad-client', 'data-testid', 'data-qa', 'aria-label']) {
          const val = node.getAttribute(attr);
          if (val && val.length <= 64 && !isVolatileToken(val) && !/["\\\n\r]/.test(val)) {
            return '[' + attr + '="' + val + '"]';
          }
        }
        return '';
      };
      const stableClasses = (node) => {
        if (typeof node.className !== 'string') return [];
        return node.className.trim().split(/\s+/)
          .filter((c) => /^[A-Za-z_][A-Za-z0-9_-]{0,40}$/.test(c) && !isVolatileToken(c))
          .slice(0, 2);
      };
      const isUniqueSelector = (sel) => {
        try {
          return document.querySelectorAll(sel).length === 1;
        } catch (_) {
          return false;
        }
      };
      const buildSelector = (el, generalize = false) => {
        if (!el || el.nodeType !== 1) return '';
        const tagLower = el.tagName.toLowerCase();
        if (!generalize && el.id && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(el.id)) {
          if (!isVolatileToken(el.id)) return '#' + el.id;
          const pref = volatileIdPrefix(el.id);
          if (pref) return tagLower + pref;
        }
        const directAttr = stableAttrSelector(el);
        const directCls = stableClasses(el);
        if (generalize) {
          let gpart = tagLower;
          if (directCls.length) gpart += '.' + directCls.join('.');
          else if (directAttr) gpart += directAttr;
          return gpart;
        }
        if (directAttr && isUniqueSelector(tagLower + directAttr)) {
          return tagLower + directAttr;
        }
        if (directCls.length) {
          const simpleCls = tagLower + '.' + directCls.join('.');
          if (isUniqueSelector(simpleCls)) return simpleCls;
        }
        const parts = [];
        let cur = el;
        while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && parts.length < 4) {
          let part = cur.tagName.toLowerCase();
          if (cur.id && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(cur.id) && !isVolatileToken(cur.id)) {
            parts.unshift('#' + cur.id);
            break;
          }
          const attrSel = stableAttrSelector(cur);
          const cls = stableClasses(cur);
          if (attrSel) {
            part += attrSel;
          } else if (cls.length) {
            part += '.' + cls.join('.');
          } else if (cur.parentElement) {
            const sibs = Array.from(cur.parentElement.children).filter((s) => s.tagName === cur.tagName);
            if (sibs.length > 1) {
              part += ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')';
            }
          }
          parts.unshift(part);
          if (parts.length >= 2 && isUniqueSelector(parts.join(' > '))) {
            break;
          }
          cur = cur.parentElement;
        }
        return parts.join(' > ');
      };

      const parseRuleParts = (raw) => {
        const txt = String(raw || '').trim();
        const idx = txt.indexOf('##');
        if (idx !== -1) {
          const h = txt.slice(0, idx).trim().toLowerCase().replace(/^www\./, '');
          const s = txt.slice(idx + 2).trim();
          return {
            host: h || hostName,
            selector: s,
            rule: (h || hostName) ? ((h || hostName) + '##' + s) : ('##' + s)
          };
        }
        return {
          host: hostName,
          selector: txt,
          rule: hostName ? (hostName + '##' + txt) : ('##' + txt)
        };
      };

      const removePreviewStyle = () => {
        if (previewStyleEl && previewStyleEl.parentNode) {
          previewStyleEl.parentNode.removeChild(previewStyleEl);
        }
        previewStyleEl = null;
      };

      const applyPreviewStyle = (selector) => {
        removePreviewStyle();
        if (!previewHidden || !selector) return;
        try {
          document.querySelectorAll(selector);
          previewStyleEl = document.createElement('style');
          previewStyleEl.id = '__omni_zap_preview_style__';
          previewStyleEl.textContent = selector + ' { display: none !important; }';
          (document.head || document.documentElement).appendChild(previewStyleEl);
        } catch (_) {}
      };

      const updateHighlight = (el) => {
        if (!el || previewHidden) {
          overlay.style.display = 'none';
          return;
        }
        const r = el.getBoundingClientRect();
        overlay.style.display = 'block';
        overlay.style.left = r.left + 'px';
        overlay.style.top = r.top + 'px';
        overlay.style.width = r.width + 'px';
        overlay.style.height = r.height + 'px';
      };

      const updateMatchBadgeAndPreview = () => {
        const parsed = parseRuleParts(ruleInput.value);
        let cnt = 0;
        let valid = Boolean(parsed.selector);
        if (valid) {
          try {
            cnt = Array.from(document.querySelectorAll(parsed.selector))
              .filter((el) => el !== hudHost && !hudHost.contains(el) && el !== overlay)
              .length;
          } catch (_) {
            valid = false;
          }
        }
        matchBadge.textContent = valid ? (cnt + (cnt === 1 ? ' match' : ' matches')) : 'Invalid';
        if (previewHidden && valid) {
          applyPreviewStyle(parsed.selector);
        } else if (!previewHidden) {
          removePreviewStyle();
        }
      };

      const selectChainIndex = (idx) => {
        if (!chain.length) return;
        chainIdx = Math.max(0, Math.min(chain.length - 1, idx));
        depthSlider.value = String(chainIdx);
        const target = chain[chainIdx];
        const sel = buildSelector(target, Boolean(similarCb.checked));
        const effectiveHost = globalCb.checked ? '' : hostName;
        ruleInput.value = effectiveHost ? (effectiveHost + '##' + sel) : ('##' + sel);
        subEl.textContent = 'Level ' + (chainIdx + 1) + '/' + chain.length + ' (' + target.tagName.toLowerCase() + ') — Drag slider or edit rule';
        updateHighlight(target);
        updateMatchBadgeAndPreview();
      };

      similarCb.addEventListener('change', () => selectChainIndex(chainIdx));
      globalCb.addEventListener('change', () => selectChainIndex(chainIdx));

      const lockElement = (el) => {
        locked = true;
        const rev = [];
        let cur = el;
        while (cur && cur.nodeType === 1 && cur !== document.documentElement && cur !== document.body && rev.length < 12) {
          rev.push(cur);
          cur = cur.parentElement;
        }
        if (!rev.length) rev.push(el);
        chain = rev.reverse();
        depthSlider.min = '0';
        depthSlider.max = String(Math.max(0, chain.length - 1));
        editorWrap.style.display = 'block';
        previewBtn.style.display = 'inline-block';
        zapOnceBtn.style.display = 'inline-block';
        saveBtn.style.display = 'inline-block';
        selectChainIndex(chain.length - 1);
      };

      const cleanup = () => {
        window.__omniZapActive = false;
        removePreviewStyle();
        overlay.remove();
        hudHost.remove();
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('keydown', onKey, true);
        document.removeEventListener('keyup', onKey, true);
      };

      const applySessionHide = (selector) => {
        if (!selector) return;
        try {
          const st = document.createElement('style');
          st.textContent = selector + ' { display: none !important; }';
          (document.head || document.documentElement).appendChild(st);
        } catch (_) {
          if (chain[chainIdx]) {
            chain[chainIdx].style.setProperty('display', 'none', 'important');
          }
        }
      };

      depthSlider.addEventListener('input', () => {
        selectChainIndex(Number(depthSlider.value));
      });
      ruleInput.addEventListener('input', () => {
        updateMatchBadgeAndPreview();
      });
      previewBtn.addEventListener('click', () => {
        previewHidden = !previewHidden;
        previewBtn.setAttribute('aria-pressed', previewHidden ? 'true' : 'false');
        if (previewHidden) {
          overlay.style.display = 'none';
          updateMatchBadgeAndPreview();
        } else {
          removePreviewStyle();
          updateHighlight(chain[chainIdx]);
        }
      });
      zapOnceBtn.addEventListener('click', () => {
        const parsed = parseRuleParts(ruleInput.value);
        removePreviewStyle();
        applySessionHide(parsed.selector);
        const zapPayload = {
          reqId: 'zap_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
          action: 'once',
          host: parsed.host,
          selector: parsed.selector,
          rule: parsed.rule
        };
        window.__omniLastZapped = zapPayload;
        emitZapBridge(zapPayload);
        cleanup();
      });
      saveBtn.addEventListener('click', () => {
        const parsed = parseRuleParts(ruleInput.value);
        removePreviewStyle();
        applySessionHide(parsed.selector);
        if (parsed.selector) {
          const zapPayload = {
            reqId: 'zap_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
            action: 'save',
            host: parsed.host,
            selector: parsed.selector,
            rule: parsed.rule
          };
          window.__omniLastZapped = zapPayload;
          emitZapBridge(zapPayload);
        }
        cleanup();
      });
      cancelBtn.addEventListener('click', () => {
        window.__omniZapCanceled = true;
        emitZapBridge({ canceled: true });
        cleanup();
      });

      const isFromHud = (e) => {
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
        return path.includes(hudHost);
      };

      const onMove = (e) => {
        if (locked || isFromHud(e)) return;
        const t = document.elementFromPoint(e.clientX, e.clientY);
        if (!t || t === document.documentElement || t === document.body || t === hudHost || hudHost.contains(t)) {
          overlay.style.display = 'none';
          return;
        }
        subEl.textContent = '<' + t.tagName.toLowerCase() + '> — Click to lock & adjust rule';
        updateHighlight(t);
      };

      const onClick = (e) => {
        if (isFromHud(e)) return;
        e.preventDefault();
        e.stopPropagation();
        const t = document.elementFromPoint(e.clientX, e.clientY);
        if (t && t !== document.documentElement && t !== document.body && t !== hudHost && !hudHost.contains(t)) {
          previewHidden = false;
          previewBtn.setAttribute('aria-pressed', 'false');
          removePreviewStyle();
          lockElement(t);
        }
      };

      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          window.__omniZapCanceled = true;
          emitZapBridge({ canceled: true });
          cleanup();
        }
      };

      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onKey, true);
      document.addEventListener('keyup', onKey, true);
    })();
  )JS";
  std::u16string full_script =
      base::UTF8ToUTF16("window.__omniBridgeToken=" +
                        JsStringLiteral(bridge_token_) + ";\n") +
      std::u16string(kZapScript);
  web_contents()->GetPrimaryMainFrame()->ExecuteJavaScriptInIsolatedWorld(
      full_script, base::DoNothing(), kOmniIsolatedWorldId);
  zap_poll_timer_.Start(
      FROM_HERE, base::Milliseconds(250),
      base::BindRepeating(&OmniTabHelper::PollZapResult,
                          weak_factory_.GetWeakPtr()));
}

void OmniTabHelper::SetMobileLiteMode(bool enabled) {
  mobile_lite_mode_ = enabled;
  ApplyBoostNow();
}

void OmniTabHelper::SetReaderMode(bool enabled) {
  reader_mode_ = enabled;
  ApplyBoostNow();
}

void OmniTabHelper::ScanPageMedia(
    base::OnceCallback<void(base::ListValue)> callback) {
  if (!web_contents() || !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    std::move(callback).Run(base::ListValue());
    return;
  }
  static constexpr char16_t kScanMediaScript[] = uR"JS(
    (() => {
      const seen = new Set();
      const out = [];
      const add = (url, type, title, width, height, duration) => {
        if (!url || typeof url !== 'string' || seen.has(url)) return;
        seen.add(url);
        out.push({ url, type, title: title || document.title || '', width: width || 0, height: height || 0, duration: Number.isFinite(duration) ? duration : 0 });
      };
      for (const el of document.querySelectorAll('video, audio')) {
        const src = el.currentSrc || el.getAttribute('src') || '';
        const type = el.tagName.toLowerCase();
        if (src && !src.startsWith('blob:')) add(src, type, el.getAttribute('title'), el.videoWidth, el.videoHeight, el.duration);
        for (const s of el.querySelectorAll('source')) {
          const ss = s.getAttribute('src') || '';
          if (ss) add(new URL(ss, location.href).href, s.getAttribute('type') || type, el.getAttribute('title'), el.videoWidth, el.videoHeight, el.duration);
        }
      }
      return out.slice(0, 40);
    })();
  )JS";
  web_contents()->GetPrimaryMainFrame()->ExecuteJavaScriptInIsolatedWorld(
      kScanMediaScript,
      base::BindOnce(
          [](base::OnceCallback<void(base::ListValue)> cb, base::Value res) {
            if (res.is_list()) {
              std::move(cb).Run(std::move(res).TakeList());
            } else {
              std::move(cb).Run(base::ListValue());
            }
          },
          std::move(callback)),
      kOmniIsolatedWorldId);
}

void OmniTabHelper::ExtractDomContext(
    int max_chars,
    base::OnceCallback<void(base::DictValue)> callback) {
  if (!web_contents() || !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    base::DictValue fallback;
    if (web_contents()) {
      fallback.Set("title", base::UTF16ToUTF8(web_contents()->GetTitle()));
      fallback.Set("url", web_contents()->GetLastCommittedURL().spec());
    }
    fallback.Set("selection", "");
    fallback.Set("text", "");
    std::move(callback).Run(std::move(fallback));
    return;
  }

  const int clamped = max_chars > 0 ? max_chars : 12000;
  std::string script = base::StringPrintf(
      "(() => {"
      "  const sel = (window.getSelection && window.getSelection().toString()) || '';"
      "  const rawText = (document.body && document.body.innerText) || '';"
      "  return {"
      "    title: document.title || '',"
      "    url: location.href || '',"
      "    selection: sel.slice(0, 4000),"
      "    text: rawText.replace(/\\s+/g, ' ').trim().slice(0, %d)"
      "  };"
      "})();",
      clamped);

  web_contents()->GetPrimaryMainFrame()->ExecuteJavaScriptInIsolatedWorld(
      base::UTF8ToUTF16(script),
      base::BindOnce(
          [](base::OnceCallback<void(base::DictValue)> cb, base::Value result) {
            base::DictValue out;
            if (result.is_dict()) {
              out = std::move(result).TakeDict();
            } else {
              out.Set("title", "");
              out.Set("url", "");
              out.Set("selection", "");
              out.Set("text", "");
            }
            std::move(cb).Run(std::move(out));
          },
          std::move(callback)),
      kOmniIsolatedWorldId);
}

void OmniTabHelper::DidStartNavigation(
    content::NavigationHandle* navigation_handle) {
  if (!navigation_handle || !navigation_handle->IsInPrimaryMainFrame() ||
      !web_contents()) {
    return;
  }
  const GURL& nav_url = navigation_handle->GetURL();
  if (!navigation_handle->IsSameDocument() && nav_url.is_valid() &&
      !nav_url.is_empty()) {
    pending_nav_url_ = nav_url;
  }
  if (!IsInterceptableSettingsUrl(nav_url)) {
    if (omni_tab_id_.empty() && !announced_to_shell_ && nav_url.is_valid() &&
        !nav_url.is_empty() && !nav_url.IsAboutBlank()) {
      if (OmniShellHost* host =
              FindOmniShellHostForWebContents(web_contents())) {
        host->OnTabStateUpdated(web_contents());
      }
    }
    return;
  }
  OmniShellHost* local_host = FindOmniShellHostForWebContents(web_contents());
  if (!local_host) {
    return;
  }
  const int64_t nav_id = navigation_handle->GetNavigationId();
  if (!intercepted_nav_ids_.contains(nav_id)) {
    if (intercepted_nav_ids_.size() > 64) {
      intercepted_nav_ids_.clear();
    }
    intercepted_nav_ids_.insert(nav_id);
    OmniShellHost* target_host = FindPrimaryMainOmniShellHost();
    if (!target_host) {
      target_host = local_host;
    }
    if (target_host) {
      if (target_host != local_host) {
        target_host->ActivateMainWindow();
      }
      const std::string tab = ResolveOmniSettingsTabForUrl(nav_url);
      if (tab == "__omni_ai_chat__") {
        target_host->SendOmniCommand("toggle-dia-chat", base::DictValue());
      } else {
        base::DictValue p;
        p.Set("tab", tab.empty() ? "general" : tab);
        target_host->SendOmniCommand("open-settings", std::move(p));
      }
    }
  }
  const GURL& last_url = web_contents()->GetLastCommittedURL();
  const GURL fallback_url =
      (!last_url.is_valid() || last_url.IsAboutBlank() ||
       last_url.spec() == "chrome://newtab/" ||
       IsInterceptableSettingsUrl(last_url))
          ? GURL("chrome://omni-start/")
          : last_url;
  base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
      FROM_HERE,
      base::BindOnce(
          [](base::WeakPtr<OmniTabHelper> self, GURL fallback) {
            if (!self || !self->web_contents()) {
              return;
            }
            content::NavigationController& controller =
                self->web_contents()->GetController();
            if (IsInterceptableSettingsUrl(
                    self->web_contents()->GetLastCommittedURL()) &&
                controller.CanGoBack()) {
              controller.GoBack();
            } else {
              controller.LoadURL(fallback, content::Referrer(),
                                 ui::PAGE_TRANSITION_AUTO_TOPLEVEL,
                                 std::string());
            }
          },
          weak_factory_.GetWeakPtr(), fallback_url));
}

void OmniTabHelper::DidFinishNavigation(
    content::NavigationHandle* navigation_handle) {
  if (!navigation_handle || !navigation_handle->IsInPrimaryMainFrame() ||
      !navigation_handle->HasCommitted()) {
    return;
  }
  if (!navigation_handle->IsSameDocument() &&
      IsInterceptableSettingsUrl(navigation_handle->GetURL()) &&
      FindOmniShellHostForWebContents(web_contents())) {
    OmniShellHost* local_host = FindOmniShellHostForWebContents(web_contents());
    const int64_t nav_id = navigation_handle->GetNavigationId();
    if (!intercepted_nav_ids_.contains(nav_id)) {
      if (intercepted_nav_ids_.size() > 64) {
        intercepted_nav_ids_.clear();
      }
      intercepted_nav_ids_.insert(nav_id);
      OmniShellHost* target_host = FindPrimaryMainOmniShellHost();
      if (!target_host) {
        target_host = local_host;
      }
      if (target_host) {
        if (target_host != local_host) {
          target_host->ActivateMainWindow();
        }
        const std::string tab =
            ResolveOmniSettingsTabForUrl(navigation_handle->GetURL());
        if (tab == "__omni_ai_chat__") {
          target_host->SendOmniCommand("toggle-dia-chat", base::DictValue());
        } else {
          base::DictValue p;
          p.Set("tab", tab.empty() ? "general" : tab);
          target_host->SendOmniCommand("open-settings", std::move(p));
        }
      }
    }
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE,
        base::BindOnce(
            [](base::WeakPtr<OmniTabHelper> self) {
              if (!self || !self->web_contents()) {
                return;
              }
              content::NavigationController& controller =
                  self->web_contents()->GetController();
              if (controller.CanGoBack()) {
                controller.GoBack();
              } else {
                controller.LoadURL(GURL("chrome://omni-start/"),
                                   content::Referrer(),
                                   ui::PAGE_TRANSITION_AUTO_TOPLEVEL,
                                   std::string());
              }
            },
            weak_factory_.GetWeakPtr()));
    return;
  }
  EnsureShieldsObservation();
  EnsureFaviconObservation();
  zap_mode_active_ = false;
  zap_poll_timer_.Stop();
  inline_write_active_ = false;
  if (!navigation_handle->IsSameDocument()) {
    custom_boost_override_ = false;
    last_applied_boost_key_.clear();
    last_applied_boost_css_key_.clear();
    primary_doc_ready_ = false;
    logged_resource_keys_.clear();
    last_emitted_favicon_.clear();
    last_favicon_is_dynamic_ = false;
    last_favicon_pixel_size_ = 0;
    selection_ai_installed_ = false;
    contact_autofill_installed_ = false;
  }
  EmitTabState();
  ApplyBoostNow();
  ApplyUserCosmeticRulesNow();
  if (!navigation_handle->IsSameDocument()) {
    InspectNavigationGapHeaders(navigation_handle);
  }
}

void OmniTabHelper::InspectNavigationGapHeaders(
    content::NavigationHandle* navigation_handle) {
  if (!navigation_handle || !web_contents()) {
    return;
  }
  const GURL& nav_url = navigation_handle->GetURL();
  if (!nav_url.is_valid() || !nav_url.SchemeIsHTTPOrHTTPS() ||
      IsSensitiveAuthHost(nav_url)) {
    return;
  }
  Profile* profile =
      Profile::FromBrowserContext(web_contents()->GetBrowserContext());
  if (!profile || profile->IsOffTheRecord() || profile->IsTor()) {
    return;
  }

  std::string http_protocol = "http/1.1";
  switch (net::HttpConnectionInfoToCoarse(
      navigation_handle->GetConnectionInfo())) {
    case net::HttpConnectionInfoCoarse::kQUIC:
      http_protocol = "h3";
      break;
    case net::HttpConnectionInfoCoarse::kHTTP2:
      http_protocol = "h2";
      break;
    case net::HttpConnectionInfoCoarse::kHTTP1:
    case net::HttpConnectionInfoCoarse::kOTHER:
      break;
  }

  bool alt_svc_h3 = false;
  std::vector<std::string> link_hints;
  if (const net::HttpResponseHeaders* headers =
          navigation_handle->GetResponseHeaders()) {
    if (std::optional<std::string> alt_svc =
            headers->GetNormalizedHeader("alt-svc")) {
      std::string alt_lower = base::ToLowerASCII(*alt_svc);
      if (alt_lower.find("h3=") != std::string::npos ||
          alt_lower.find("h3-") != std::string::npos) {
        alt_svc_h3 = true;
      }
    }
    if (std::optional<std::string> link =
            headers->GetNormalizedHeader("link")) {
      std::string link_lower = base::ToLowerASCII(*link);
      if (link_lower.find("agent-card") != std::string::npos ||
          link_lower.find("oauth-protected-resource") != std::string::npos ||
          link_lower.find("gap-endpoint") != std::string::npos ||
          link_lower.find("ag-ui") != std::string::npos ||
          link_lower.find("application/a2a+json") != std::string::npos ||
          link_lower.find("application/graphql-response+json") !=
              std::string::npos) {
        link_hints.push_back(*link);
      }
    }
  }

  if (OmniGapManager* mgr = OmniGapManager::GetForProfile(profile)) {
    mgr->OnTabNavigationHeaders(omni_tab_id_, nav_url, http_protocol,
                                alt_svc_h3, std::move(link_hints));
  }
}

void OmniTabHelper::PrimaryMainDocumentElementAvailable() {
  ApplyUserCosmeticRulesNow();
  InstallSelectionAiToolbar();
}

void OmniTabHelper::DOMContentLoaded(
    content::RenderFrameHost* render_frame_host) {
  if (!render_frame_host || !web_contents()) {
    return;
  }
  if (render_frame_host->IsInPrimaryMainFrame()) {
    primary_doc_ready_ = true;
    ApplyBoostNow();
    ApplyUserCosmeticRulesNow();
    InstallSelectionAiToolbar();
    InstallContactAutofill();
  } else if (render_frame_host->GetMainFrame() ==
             web_contents()->GetPrimaryMainFrame()) {
    ApplyUserCosmeticRulesToFrame(render_frame_host);
    InstallSelectionAiToolbarInFrame(render_frame_host);
    InstallContactAutofillInFrame(render_frame_host);
  }
}

void OmniTabHelper::DocumentOnLoadCompletedInPrimaryMainFrame() {
  primary_doc_ready_ = true;
  ApplyBoostNow();
  ApplyUserCosmeticRulesNow();
  InstallSelectionAiToolbar();
  InstallContactAutofill();
}

void OmniTabHelper::DidFinishLoad(content::RenderFrameHost* render_frame_host,
                                  const GURL& validated_url) {
  if (!render_frame_host || !web_contents()) {
    return;
  }
  if (render_frame_host->IsInPrimaryMainFrame()) {
    primary_doc_ready_ = true;
    ApplyBoostNow();
    ApplyUserCosmeticRulesNow();
    InstallSelectionAiToolbar();
    InstallContactAutofill();
    EmitTabState();
  } else if (render_frame_host->GetMainFrame() ==
             web_contents()->GetPrimaryMainFrame()) {
    ApplyUserCosmeticRulesToFrame(render_frame_host);
    InstallSelectionAiToolbarInFrame(render_frame_host);
    InstallContactAutofillInFrame(render_frame_host);
  }
}

void OmniTabHelper::DidStartLoading() {
  EmitTabState();
}

void OmniTabHelper::DidStopLoading() {
  EmitTabState();
}

void OmniTabHelper::TitleWasSet(content::NavigationEntry* entry) {
  EmitTabState();
}

void OmniTabHelper::DidUpdateFaviconURL(
    content::RenderFrameHost* render_frame_host,
    const std::vector<blink::mojom::FaviconURLPtr>& candidates,
    blink::mojom::FaviconUpdateReason reason) {
  if (!render_frame_host || !render_frame_host->IsInPrimaryMainFrame()) {
    return;
  }
  const blink::mojom::FaviconURL* best = nullptr;
  int best_score = -1;
  for (const auto& candidate : candidates) {
    if (!candidate || !candidate->icon_url.is_valid()) {
      continue;
    }
    if (candidate->icon_type != blink::mojom::FaviconIconType::kFavicon) {
      continue;
    }
    const GURL& icon_url = candidate->icon_url;
    int score = 10;
    if (icon_url.SchemeIs(url::kDataScheme)) {
      const std::string& spec = icon_url.spec();
      if (base::StartsWith(spec, "data:image/",
                           base::CompareCase::INSENSITIVE_ASCII) &&
          spec.size() <= 131072) {
        score = 80;
      } else {
        continue;
      }
    } else if (icon_url.SchemeIsHTTPOrHTTPS()) {
      // Never emit raw .ico URLs straight to WebUI (broken multi-frame/CORP on
      // Telegram, Facebook, etc.) — wait for OnFaviconUpdated decoded PNG!
      if (IsRawIcoUrl(icon_url)) {
        continue;
      }
      const std::string spec_lower = base::ToLowerASCII(icon_url.spec());
      if (spec_lower.find("fluidicon") != std::string::npos) {
        score -= 30;
      }
      if (spec_lower.find(".svg") != std::string::npos) {
        score += 18;
      } else if (spec_lower.find(".png") != std::string::npos) {
        score += 14;
      }
    } else {
      continue;
    }
    if (score > best_score) {
      best_score = score;
      best = candidate.get();
    }
  }
  if (!best) {
    return;
  }
  const GURL& icon_url = best->icon_url;
  if (icon_url.SchemeIs(url::kDataScheme)) {
    EmitFaviconUpdate(icon_url.spec(), /*is_dynamic=*/true);
  } else if (icon_url.SchemeIsHTTPOrHTTPS() &&
             !base::StartsWith(last_emitted_favicon_, "data:image/",
                               base::CompareCase::INSENSITIVE_ASCII)) {
    EmitFaviconUpdate(icon_url.spec(), /*is_dynamic=*/false);
  }
}

void OmniTabHelper::OnFaviconUpdated(
    favicon::FaviconDriver* favicon_driver,
    NotificationIconType notification_icon_type,
    const GURL& icon_url,
    bool icon_url_changed,
    const gfx::Image& image) {
  if (notification_icon_type != NON_TOUCH_16_DIP &&
      notification_icon_type != NON_TOUCH_LARGEST) {
    return;
  }
  if (!icon_url.is_valid()) {
    return;
  }
  const bool is_dynamic =
      icon_url.SchemeIs(url::kDataScheme) ||
      icon_url.SchemeIs(url::kBlobScheme);
  // Always PNG-encode Chromium's already-decoded gfx::Image (fetched with page
  // cookies, Cloudflare clearance & ICO decoding) so CORP/WAF/Private-CSP never break icons.
  if (!image.IsEmpty()) {
    const SkBitmap bmp = image.AsBitmap();
    if (!bmp.drawsNothing()) {
      const int pixel_size = std::max(bmp.width(), bmp.height());
      // Don't downgrade an already-emitted higher-res static PNG with a tiny 16px update.
      if (!is_dynamic && !icon_url_changed &&
          base::StartsWith(last_emitted_favicon_, "data:image/png;base64,",
                           base::CompareCase::INSENSITIVE_ASCII) &&
          last_favicon_pixel_size_ > pixel_size) {
        return;
      }
      if (auto encoded = gfx::PNGCodec::EncodeBGRASkBitmap(bmp, false)) {
        if (encoded->size() <= 98304) {
          last_favicon_pixel_size_ = pixel_size;
          EmitFaviconUpdate("data:image/png;base64," +
                                base::Base64Encode(*encoded),
                            /*is_dynamic=*/is_dynamic);
          return;
        }
      }
    }
  }
  if (!is_dynamic && icon_url.SchemeIsHTTPOrHTTPS() && !IsRawIcoUrl(icon_url) &&
      (icon_url_changed || last_emitted_favicon_.empty())) {
    EmitFaviconUpdate(icon_url.spec(), /*is_dynamic=*/false);
  }
}

void OmniTabHelper::OnAudioStateChanged(bool audible) {
  EmitTabState();
}

void OmniTabHelper::DidUpdateAudioMutingState(bool muted) {
  EmitTabState();
}

void OmniTabHelper::DidChangeVisibleSecurityState() {
  EmitTabState();
}

void OmniTabHelper::DidReceiveFindReply(int request_id,
                                        int number_of_matches,
                                        const gfx::Rect& selection_rect,
                                        int active_match_ordinal,
                                        bool final_update) {
  if (!web_contents()) {
    return;
  }
  OmniShellHost* host = FindOmniShellHostForWebContents(web_contents());
  if (!host) {
    return;
  }
  int safe_matches = number_of_matches >= 0 ? number_of_matches : 0;
  int safe_ordinal = active_match_ordinal >= 0 ? active_match_ordinal : 0;
  if (!omni_tab_id_.empty()) {
    base::DictValue evt;
    evt.Set("type", "find-result");
    evt.Set("tabId", omni_tab_id_);
    evt.Set("matches", safe_matches);
    evt.Set("activeMatchOrdinal", safe_ordinal);
    evt.Set("finalUpdate", final_update);
    host->DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
  }
  host->OnFindResult(omni_tab_id_, safe_matches, safe_ordinal);
}

void OmniTabHelper::DidGetUserInteraction(const blink::WebInputEvent& event) {
  if (!zap_mode_active_ && !inline_write_active_ && !selection_ai_installed_) {
    return;
  }
  const auto t = event.GetType();
  if (t != blink::WebInputEvent::Type::kMouseDown &&
      t != blink::WebInputEvent::Type::kMouseUp &&
      t != blink::WebInputEvent::Type::kRawKeyDown &&
      t != blink::WebInputEvent::Type::kKeyDown &&
      t != blink::WebInputEvent::Type::kGestureScrollBegin &&
      t != blink::WebInputEvent::Type::kTouchStart) {
    return;
  }
  if (zap_mode_active_) {
    base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
        FROM_HERE,
        base::BindOnce(&OmniTabHelper::PollZapResult,
                       weak_factory_.GetWeakPtr()),
        base::Milliseconds(25));
  }
  if (inline_write_active_) {
    base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
        FROM_HERE,
        base::BindOnce(&OmniTabHelper::PollInlineWriteRequest,
                       weak_factory_.GetWeakPtr()),
        base::Milliseconds(35));
  }
  if (selection_ai_installed_) {
    base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
        FROM_HERE,
        base::BindOnce(&OmniTabHelper::PollSelectionAiRequest,
                       weak_factory_.GetWeakPtr()),
        base::Milliseconds(45));
  }
}

void OmniTabHelper::OnWebContentsFocused(
    content::RenderWidgetHost* render_widget_host) {
  if (!web_contents() || omni_tab_id_.empty()) {
    return;
  }
  if (OmniShellHost* host = FindOmniShellHostForWebContents(web_contents())) {
    host->OnWebContentsPaneFocused(omni_tab_id_);
  }
}

void OmniTabHelper::OnDidAddMessageToConsole(
    content::RenderFrameHost* source_frame,
    blink::mojom::ConsoleMessageLevel log_level,
    const std::u16string& message,
    int32_t line_no,
    const std::u16string& source_id,
    const std::optional<std::u16string>& untrusted_stack_trace) {
  if (!source_frame || !web_contents() ||
      content::WebContents::FromRenderFrameHost(source_frame) !=
          web_contents()) {
    return;
  }
  static constexpr std::u16string_view kPrefix = u"__OMNI_ISOLATED_BRIDGE__:";
  if (!base::StartsWith(message, kPrefix, base::CompareCase::SENSITIVE)) {
    return;
  }
  std::string json_str =
      base::UTF16ToUTF8(std::u16string_view(message).substr(kPrefix.size()));
  std::optional<base::DictValue> envelope = base::JSONReader::ReadDict(
      json_str, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
  if (!envelope) {
    return;
  }
  const std::string* token = envelope->FindString("token");
  if (!token || *token != bridge_token_) {
    return;
  }
  const std::string* bridge = envelope->FindString("bridge");
  const base::DictValue* payload = envelope->FindDict("payload");
  if (!bridge || !payload) {
    return;
  }
  if (*bridge == "selection-ai") {
    HandleSelectionAiPayload(*payload);
    if (const std::string* req_id = payload->FindString("reqId");
        req_id && !req_id->empty() && source_frame->IsRenderFrameLive()) {
      std::string clear_js = base::StringPrintf(
          "(() => { if (window.__omniSelAiPending && "
          "window.__omniSelAiPending.reqId === %s) "
          "window.__omniSelAiPending = null; })();",
          JsStringLiteral(*req_id).c_str());
      source_frame->ExecuteJavaScriptInIsolatedWorld(
          base::UTF8ToUTF16(clear_js), base::DoNothing(), kOmniIsolatedWorldId);
    }
    return;
  }
  if (*bridge == "inline-write") {
    if (payload->FindBool("closed").value_or(false)) {
      inline_write_active_ = false;
      return;
    }
    HandleInlineWritePayload(*payload);
    if (const std::string* req_id = payload->FindString("reqId");
        req_id && !req_id->empty() && source_frame->IsRenderFrameLive()) {
      std::string clear_js = base::StringPrintf(
          "(() => { if (window.__omniInlineWritePending && "
          "window.__omniInlineWritePending.reqId === %s) "
          "window.__omniInlineWritePending = null; })();",
          JsStringLiteral(*req_id).c_str());
      source_frame->ExecuteJavaScriptInIsolatedWorld(
          base::UTF8ToUTF16(clear_js), base::DoNothing(), kOmniIsolatedWorldId);
    }
    return;
  }
  if (*bridge == "element-capture") {
    HandleElementCapturePayload(*payload);
    return;
  }
  if (*bridge == "contact-autofill") {
    HandleContactAutofillPayload(source_frame, *payload);
    return;
  }
  if (*bridge == "zap") {
    if (payload->FindBool("canceled").value_or(false)) {
      zap_mode_active_ = false;
      zap_poll_timer_.Stop();
      return;
    }
    HandleZapPayload(*payload);
    if (source_frame->IsRenderFrameLive()) {
      source_frame->ExecuteJavaScriptInIsolatedWorld(
          u"(() => { window.__omniLastZapped = null; })();", base::DoNothing(),
          kOmniIsolatedWorldId);
    }
  }
}

void OmniTabHelper::HandleZapPayload(const base::DictValue& z) {
  const std::string* req_id = z.FindString("reqId");
  if (!MarkBridgeRequestHandled(req_id ? *req_id : "")) {
    return;
  }
  zap_mode_active_ = false;
  zap_poll_timer_.Stop();
  const std::string* action_ptr = z.FindString("action");
  std::string action = action_ptr ? *action_ptr : "save";
  if (action == "once") {
    return;
  }
  const std::string* host_str = z.FindString("host");
  const std::string* selector = z.FindString("selector");
  const std::string* rule_str = z.FindString("rule");
  std::string host_val = host_str ? *host_str : "";
  std::string sel_val = selector ? *selector : "";
  std::string full_rule =
      (rule_str && !rule_str->empty())
          ? *rule_str
          : (!host_val.empty() ? (host_val + "##" + sel_val)
                               : ("##" + sel_val));
  if (!sel_val.empty()) {
    OmniAdblockManager::AppendUserCustomRule(full_rule);
    ApplyUserCosmeticRulesNow();
    if (web_contents()) {
      if (OmniShellHost* shell_host =
              FindOmniShellHostForWebContents(web_contents())) {
        base::DictValue evt;
        evt.Set("type", "boost-zapped");
        evt.Set("tabId", EffectiveTabId());
        evt.Set("host", host_val);
        evt.Set("selector", sel_val);
        evt.Set("rule", full_rule);
        shell_host->DispatchOmniEvent("arc:tab-event",
                                      base::Value(std::move(evt)));
      }
    }
  }
}

void OmniTabHelper::PollZapResult() {
  if (!zap_mode_active_ || !web_contents() ||
      !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    zap_poll_timer_.Stop();
    return;
  }
  static constexpr char16_t kReadZap[] = uR"JS(
    (() => {
      const z = window.__omniLastZapped || null;
      const canceled = Boolean(window.__omniZapCanceled);
      if (z) window.__omniLastZapped = null;
      window.__omniZapCanceled = false;
      return { active: Boolean(window.__omniZapActive), canceled, zapped: z };
    })();
  )JS";
  web_contents()->GetPrimaryMainFrame()->ExecuteJavaScriptInIsolatedWorld(
      kReadZap,
      base::BindOnce(
          [](base::WeakPtr<OmniTabHelper> self, base::Value res) {
            if (!self) return;
            const base::DictValue* d = res.GetIfDict();
            if (!d) return;
            bool active = d->FindBool("active").value_or(true);
            bool canceled = d->FindBool("canceled").value_or(false);
            if (canceled || !active) {
              self->zap_mode_active_ = false;
              self->zap_poll_timer_.Stop();
            }
            const base::DictValue* z = d->FindDict("zapped");
            if (!z) return;
            self->HandleZapPayload(*z);
          },
          weak_factory_.GetWeakPtr()),
      kOmniIsolatedWorldId);
}

void OmniTabHelper::TriggerInlineWrite() {
  if (!web_contents() || !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    return;
  }
  content::RenderFrameHost* target_rfh = web_contents()->GetFocusedFrame();
  if (!target_rfh || !target_rfh->IsRenderFrameLive() ||
      target_rfh->GetMainFrame() != web_contents()->GetPrimaryMainFrame()) {
    target_rfh = web_contents()->GetPrimaryMainFrame();
  }
  base::DictValue cached = OmniStateStore::GetInstance()->GetCachedStateSnapshot();
  if (const base::DictValue* arc_max = cached.FindDict("arcMax")) {
    if (!arc_max->FindBool("enabled").value_or(true) ||
        !arc_max->FindBool("inlineWriting").value_or(true)) {
      return;
    }
  }
  inline_write_active_ = true;
  static constexpr char16_t kInlineWriteScript[] = uR"JS(
    (() => {
      if (window.__omniInlineWriteHost) {
        try { window.__omniInlineWriteClose?.(); } catch (_e) {}
      }
      const BRIDGE_TOKEN = String(window.__omniBridgeToken || '');
      const emitInlineBridge = (payload) => {
        try {
          console.debug('__OMNI_ISOLATED_BRIDGE__:' + JSON.stringify({
            bridge: 'inline-write',
            token: BRIDGE_TOKEN,
            payload
          }));
        } catch (_e) {}
      };
      function resolveActiveEditable() {
        let el = document.activeElement;
        while (el && el.shadowRoot && el.shadowRoot.activeElement) {
          el = el.shadowRoot.activeElement;
        }
        if (!el || !(el instanceof Element)) return null;
        const tag = (el.tagName || '').toUpperCase();
        if (tag === 'TEXTAREA') {
          return (!el.disabled && !el.readOnly) ? el : null;
        }
        if (tag === 'INPUT') {
          const t = String(el.type || 'text').toLowerCase();
          if (['text', 'search', 'email', 'url', 'tel'].includes(t) &&
              !el.disabled && !el.readOnly) {
            return el;
          }
          return null;
        }
        if (el.isContentEditable) return el;
        return null;
      }

      const target = resolveActiveEditable();
      if (!target) {
        window.__omniInlineWriteClosed = true;
        return;
      }
      window.__omniInlineWriteClosed = false;
      window.__omniInlineWritePending = null;

      let capturedSelStart = 0;
      let capturedSelEnd = 0;
      let contextText = '';
      const isTextControl = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
      if (isTextControl) {
        capturedSelStart = target.selectionStart ?? 0;
        capturedSelEnd = target.selectionEnd ?? 0;
        contextText = capturedSelEnd > capturedSelStart
          ? target.value.slice(capturedSelStart, capturedSelEnd)
          : String(target.value || '');
      } else {
        const sel = window.getSelection?.();
        contextText = (sel && sel.toString()) || String(target.innerText || target.textContent || '');
      }
      contextText = contextText.slice(0, 4000);

      const host = document.createElement('div');
      host.id = '__omni_inline_write_host__';
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
      document.documentElement.appendChild(host);
      window.__omniInlineWriteHost = host;
      const shadow = host.attachShadow({ mode: 'closed' });

      const r = target.getBoundingClientRect();
      const topPx = Math.min(Math.max(16, r.bottom + 8), Math.max(16, window.innerHeight - 250));
      const leftPx = Math.min(Math.max(16, r.left), Math.max(16, window.innerWidth - 404));

      const style = document.createElement('style');
      style.textContent = [
        ':host { all: initial; }',
        '.card { position:fixed; top:' + Math.round(topPx) + 'px; left:' + Math.round(leftPx) + 'px; width:388px; max-width:calc(100vw - 24px); pointer-events:auto;',
        '  background:rgba(20,22,29,0.96); backdrop-filter:blur(18px); color:#f8fafc;',
        '  border:1px solid rgba(139,92,246,0.4); border-radius:14px; padding:12px 14px;',
        '  box-shadow:0 18px 44px rgba(0,0,0,0.52); font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif; font-size:12px; }',
        '.hdr { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px; font-weight:600; color:#e9d5ff; }',
        '.chips { display:flex; flex-wrap:wrap; gap:5px; margin-bottom:8px; }',
        '.chip { border:1px solid rgba(255,255,255,0.14); background:rgba(255,255,255,0.06); color:#cbd5e1; border-radius:999px; padding:3px 9px; font-size:11px; cursor:pointer; }',
        '.chip.active { background:rgba(139,92,246,0.28); border-color:#a78bfa; color:#f5f3ff; font-weight:600; }',
        '.prompt { width:100%; box-sizing:border-box; padding:7px 9px; border-radius:8px; border:1px solid rgba(255,255,255,0.16);',
        '  background:rgba(15,17,23,0.88); color:#f8fafc; font-size:12px; outline:none; margin-bottom:8px; }',
        '.prompt:focus { border-color:#a78bfa; }',
        '.preview { display:none; max-height:140px; overflow:auto; white-space:pre-wrap; padding:8px 10px; border-radius:8px; background:rgba(255,255,255,0.05); border:1px solid rgba(255,255,255,0.1); color:#e2e8f0; margin-bottom:8px; line-height:1.45; }',
        '.actions { display:flex; justify-content:flex-end; gap:6px; }',
        '.btn { border:1px solid rgba(255,255,255,0.14); background:rgba(255,255,255,0.08); color:#e2e8f0; border-radius:8px; padding:5px 11px; font-size:11.5px; cursor:pointer; font-weight:500; }',
        '.btn-primary { background:#7c3aed; border-color:#8b5cf6; color:#ffffff; font-weight:600; }',
      ].join('\n');
      shadow.appendChild(style);

      const card = document.createElement('div');
      card.className = 'card';
      card.addEventListener('mousedown', (ev) => { ev.stopPropagation(); });
      card.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); });
      card.addEventListener('mouseup', (ev) => { ev.stopPropagation(); });
      card.addEventListener('click', (ev) => { ev.stopPropagation(); });
      shadow.appendChild(card);

      const hdr = document.createElement('div');
      hdr.className = 'hdr';
      hdr.innerHTML = '<span>✦ Inline Omni Write</span><button type="button" class="btn" id="close-btn">Esc</button>';
      card.appendChild(hdr);

      let activeMode = contextText.trim() ? 'polish' : 'draft';
      const modes = ['polish', 'draft', 'shorten', 'formal', 'translate'];
      const chipsRow = document.createElement('div');
      chipsRow.className = 'chips';
      const chipBtns = [];
      for (const m of modes) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'chip' + (m === activeMode ? ' active' : '');
        b.textContent = m.charAt(0).toUpperCase() + m.slice(1);
        b.onclick = () => {
          activeMode = m;
          chipBtns.forEach((cb) => cb.classList.toggle('active', cb === b));
          promptInput.focus();
        };
        chipBtns.push(b);
        chipsRow.appendChild(b);
      }
      card.appendChild(chipsRow);

      const promptInput = document.createElement('input');
      promptInput.className = 'prompt';
      promptInput.type = 'text';
      promptInput.placeholder = contextText.trim() ? 'Optional instruction (or press Enter)...' : 'What should Omni AI write?';
      card.appendChild(promptInput);

      const previewBox = document.createElement('div');
      previewBox.className = 'preview';
      card.appendChild(previewBox);

      const actions = document.createElement('div');
      actions.className = 'actions';
      const genBtn = document.createElement('button');
      genBtn.type = 'button';
      genBtn.className = 'btn btn-primary';
      genBtn.textContent = 'Generate ↵';
      const replaceBtn = document.createElement('button');
      replaceBtn.type = 'button';
      replaceBtn.className = 'btn btn-primary';
      replaceBtn.textContent = 'Replace ⌘↵';
      replaceBtn.style.display = 'none';
      actions.append(genBtn, replaceBtn);
      card.appendChild(actions);

      let currentReqId = '';
      let generatedText = '';

      function closeAll() {
        window.__omniInlineWriteClosed = true;
        window.__omniInlineWriteHost = null;
        window.__omniInlineWriteResolve = null;
        host.remove();
        emitInlineBridge({ closed: true });
        try { target.focus(); } catch (_e) {}
      }
      window.__omniInlineWriteClose = closeAll;

      hdr.querySelector('#close-btn').onclick = closeAll;

      function applyText() {
        if (!generatedText) return;
        target.focus();
        if (isTextControl) {
          if (capturedSelEnd > capturedSelStart) {
            target.setRangeText(generatedText, capturedSelStart, capturedSelEnd, 'end');
          } else {
            target.value = generatedText;
          }
          target.dispatchEvent(new Event('input', { bubbles: true }));
          target.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          target.innerText = generatedText;
          target.dispatchEvent(new Event('input', { bubbles: true }));
        }
        closeAll();
      }
      replaceBtn.onclick = applyText;

      function triggerGenerate() {
        currentReqId = 'iw_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
        previewBox.style.display = 'block';
        previewBox.textContent = 'Omni AI writing...';
        genBtn.disabled = true;
        const reqPayload = {
          reqId: currentReqId,
          mode: activeMode,
          prompt: String(promptInput.value || '').trim(),
          contextText,
          pageTitle: document.title || location.hostname,
          fieldPurpose: target.placeholder || target.name || target.getAttribute('aria-label') || 'Text field'
        };
        window.__omniInlineWritePending = reqPayload;
        emitInlineBridge(reqPayload);
      }
      genBtn.onclick = triggerGenerate;

      window.__omniInlineWriteResolve = (res) => {
        genBtn.disabled = false;
        if (!res || res.reqId !== currentReqId) return;
        if (res.text) {
          generatedText = String(res.text);
          previewBox.textContent = generatedText;
          previewBox.style.display = 'block';
          replaceBtn.style.display = 'inline-flex';
          replaceBtn.focus();
        } else {
          previewBox.textContent = res.error ? ('Error: ' + res.error) : 'Unable to generate.';
          previewBox.style.display = 'block';
        }
      };

      card.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeAll();
        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && generatedText) {
          e.preventDefault();
          e.stopPropagation();
          applyText();
        } else if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && e.target === promptInput) {
          e.preventDefault();
          e.stopPropagation();
          triggerGenerate();
        }
      });

      setTimeout(() => {
        try { promptInput.focus(); } catch (_e) {}
      }, 20);
    })();
  )JS";
  std::u16string full_script =
      base::UTF8ToUTF16("window.__omniBridgeToken=" +
                        JsStringLiteral(bridge_token_) + ";\n") +
      std::u16string(kInlineWriteScript);
  target_rfh->ExecuteJavaScriptInIsolatedWorld(full_script, base::DoNothing(),
                                               kOmniIsolatedWorldId);
}

void OmniTabHelper::HandleInlineWritePayload(const base::DictValue& p) {
  if (!web_contents()) {
    return;
  }
  const std::string* req_id = p.FindString("reqId");
  if (!MarkBridgeRequestHandled(req_id ? *req_id : "")) {
    return;
  }
  OmniShellHost* shell_host = FindOmniShellHostForWebContents(web_contents());
  if (!shell_host) {
    shell_host = FindPrimaryMainOmniShellHost();
  }
  if (!shell_host) {
    return;
  }
  base::DictValue evt = p.Clone();
  evt.Set("type", "guest-inline-write-request");
  evt.Set("tabId", EffectiveTabId());
  if (Profile* prof =
          Profile::FromBrowserContext(web_contents()->GetBrowserContext())) {
    evt.Set("isTor", prof->IsTor());
    evt.Set("isPrivate", prof->IsOffTheRecord());
  }
  shell_host->DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
}

void OmniTabHelper::PollInlineWriteRequest() {
  if (!inline_write_active_ || !web_contents() ||
      !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    return;
  }
  static constexpr char16_t kReadPending[] = uR"JS(
    (() => {
      const p = window.__omniInlineWritePending || null;
      const closed = Boolean(window.__omniInlineWriteClosed);
      if (p) window.__omniInlineWritePending = null;
      return { active: Boolean(window.__omniInlineWriteHost), closed, pending: p };
    })();
  )JS";
  web_contents()->GetPrimaryMainFrame()->ForEachRenderFrameHost(
      [&](content::RenderFrameHost* rfh) {
        if (!rfh || !rfh->IsRenderFrameLive()) {
          return;
        }
        const bool is_main = rfh->IsInPrimaryMainFrame();
        rfh->ExecuteJavaScriptInIsolatedWorld(
            kReadPending,
            base::BindOnce(
                [](base::WeakPtr<OmniTabHelper> self, bool main_frame,
                   base::Value res) {
                  if (!self) return;
                  const base::DictValue* d = res.GetIfDict();
                  if (!d) return;
                  if (d->FindBool("closed").value_or(false)) {
                    self->inline_write_active_ = false;
                  }
                  const base::DictValue* p = d->FindDict("pending");
                  if (!p) return;
                  self->HandleInlineWritePayload(*p);
                },
                weak_factory_.GetWeakPtr(), is_main),
            kOmniIsolatedWorldId);
      });
}

void OmniTabHelper::DeliverInlineWriteResult(const std::string& req_id,
                                             const std::string& text,
                                             const std::string& error) {
  if (!web_contents() || !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    return;
  }
  base::DictValue payload;
  payload.Set("reqId", req_id);
  payload.Set("text", text);
  payload.Set("error", error);
  std::string json_payload;
  base::JSONWriter::Write(payload, &json_payload);
  std::u16string script = base::UTF8ToUTF16(base::StringPrintf(
      "(() => { try { window.__omniInlineWriteResolve?.(%s); } catch (_e) {} })();",
      json_payload.c_str()));
  web_contents()->GetPrimaryMainFrame()->ForEachRenderFrameHost(
      [&](content::RenderFrameHost* rfh) {
        if (rfh && rfh->IsRenderFrameLive()) {
          rfh->ExecuteJavaScriptInIsolatedWorld(script, base::DoNothing(),
                                                kOmniIsolatedWorldId);
        }
      });
}

void OmniTabHelper::InstallSelectionAiToolbar() {
  if (!web_contents() || !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    return;
  }
  const GURL& url = web_contents()->GetLastCommittedURL();
  if (!IsAllowedSelectionAiUrl(url)) {
    selection_ai_installed_ = false;
    return;
  }
  base::DictValue cached =
      OmniStateStore::GetInstance()->GetCachedStateSnapshot();
  if (const base::DictValue* arc_max = cached.FindDict("arcMax")) {
    if (!arc_max->FindBool("enabled").value_or(true)) {
      selection_ai_installed_ = false;
      return;
    }
  }
  selection_ai_installed_ = true;
  web_contents()->GetPrimaryMainFrame()->ForEachRenderFrameHost(
      [this](content::RenderFrameHost* rfh) {
        InstallSelectionAiToolbarInFrame(rfh);
      });
}

void OmniTabHelper::InstallSelectionAiToolbarInFrame(
    content::RenderFrameHost* rfh) {
  if (!rfh || !rfh->IsRenderFrameLive() || !web_contents() ||
      !web_contents()->GetPrimaryMainFrame()) {
    return;
  }
  if (rfh->GetMainFrame() != web_contents()->GetPrimaryMainFrame()) {
    return;
  }
  const GURL& main_url = web_contents()->GetLastCommittedURL();
  if (!IsAllowedSelectionAiUrl(main_url)) {
    selection_ai_installed_ = false;
    return;
  }
  if (!rfh->IsInPrimaryMainFrame() &&
      !IsAllowedSelectionAiSubframeUrl(rfh->GetLastCommittedURL())) {
    return;
  }
  base::DictValue cached =
      OmniStateStore::GetInstance()->GetCachedStateSnapshot();
  if (const base::DictValue* arc_max = cached.FindDict("arcMax")) {
    if (!arc_max->FindBool("enabled").value_or(true)) {
      selection_ai_installed_ = false;
      return;
    }
  }
  selection_ai_installed_ = true;

  static constexpr char16_t kSelectionAiScript[] = uR"JS(
    (() => {
      if (window.__omniSelAiInstalled) return;
      const BRIDGE_TOKEN = String(window.__omniBridgeToken || '');
      const emitPending = (payload) => {
        window.__omniSelAiPending = payload;
        try {
          console.debug('__OMNI_ISOLATED_BRIDGE__:' + JSON.stringify({
            bridge: 'selection-ai',
            token: BRIDGE_TOKEN,
            payload
          }));
        } catch (_e) {}
      };
      window.__omniSelAiInstalled = true;
      window.__omniSelAiPending = null;

      let hostEl = null;
      let shadow = null;
      let showTimer = null;
      let activeReqId = '';
      let activeSelectedText = '';
      let activeAction = 'translate';
      let activeTargetLang = 'auto';
      let activeResultText = '';
      let currentAnchorRect = null;

      const isSensitiveNode = (node) => {
        try {
          const el = node && node.nodeType === 1 ? node : node?.parentElement;
          if (!el || !(el instanceof Element)) return false;
          if (el.closest('input[type="password"], [data-sensitive], [autocomplete*="cc-"]')) return true;
          const tag = (el.tagName || '').toUpperCase();
          if (tag === 'INPUT' && String(el.type || '').toLowerCase() === 'password') return true;
        } catch (_e) {}
        return false;
      };

      const clampPos = (rect, w, h) => {
        const vw = window.innerWidth || 1200;
        const vh = window.innerHeight || 800;
        const r = rect || { left: vw / 2 - w / 2, right: vw / 2 + w / 2, top: 120, bottom: 140 };
        let left = r.left + ((r.right - r.left) - w) / 2;
        left = Math.min(Math.max(12, left), Math.max(12, vw - w - 12));
        let top = r.top - h - 10;
        if (top < 12) top = Math.min(vh - h - 12, r.bottom + 10);
        if (top < 12) top = 12;
        return { left: Math.round(left), top: Math.round(top) };
      };

      const cleanupHost = () => {
        clearTimeout(showTimer);
        activeReqId = '';
        if (hostEl) {
          hostEl.remove();
          hostEl = null;
          shadow = null;
        }
      };

      const ensureHost = () => {
        if (hostEl && hostEl.isConnected && shadow) return shadow;
        const container = document.documentElement || document.body;
        if (!container) return null;
        hostEl = document.createElement('div');
        hostEl.id = '__omni_sel_ai_host__';
        hostEl.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
        container.appendChild(hostEl);
        shadow = hostEl.attachShadow({ mode: 'closed' });
        const st = document.createElement('style');
        st.textContent = [
          ':host { all: initial; }',
          '.pill { position:fixed; pointer-events:auto; display:inline-flex; align-items:center; gap:4px; padding:4px 5px;',
          '  background:rgba(19,21,28,0.95); backdrop-filter:blur(16px); border:1px solid rgba(167,139,250,0.42);',
          '  border-radius:999px; box-shadow:0 12px 32px rgba(0,0,0,0.48); font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif; }',
          '.pill-btn { border:0; background:transparent; color:#e2e8f0; border-radius:999px; padding:5px 10px; font-size:12px; font-weight:500; cursor:pointer; white-space:nowrap; }',
          '.pill-btn:hover { background:rgba(255,255,255,0.1); color:#ffffff; }',
          '.pill-btn.primary { background:linear-gradient(135deg,#7c3aed,#6366f1); color:#ffffff; font-weight:600; }',
          '.pill-btn.primary:hover { filter:brightness(1.1); }',
          '.card { position:fixed; pointer-events:auto; width:408px; max-width:calc(100vw - 24px);',
          '  background:rgba(19,21,28,0.97); backdrop-filter:blur(20px); color:#f8fafc;',
          '  border:1px solid rgba(139,92,246,0.44); border-radius:14px; padding:12px 14px;',
          '  box-shadow:0 20px 52px rgba(0,0,0,0.56); font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif; font-size:12.5px; }',
          '.hdr { display:flex; align-items:center; justify-content:space-between; gap:6px; margin-bottom:8px; }',
          '.title { font-weight:600; color:#e9d5ff; font-size:12.5px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }',
          '.hdr-right { display:flex; align-items:center; gap:5px; flex-shrink:0; }',
          '.lang { background:rgba(255,255,255,0.08); color:#f1f5f9; border:1px solid rgba(255,255,255,0.16); border-radius:7px; padding:3px 6px; font-size:11px; outline:none; }',
          '.mode-btn { border:1px solid rgba(255,255,255,0.14); background:rgba(255,255,255,0.08); color:#e2e8f0; border-radius:7px; padding:3px 7px; font-size:11px; cursor:pointer; white-space:nowrap; }',
          '.mode-btn:hover { background:rgba(255,255,255,0.16); color:#fff; }',
          '.close { border:0; background:rgba(255,255,255,0.08); color:#cbd5e1; border-radius:6px; width:22px; height:22px; cursor:pointer; font-size:12px; line-height:22px; text-align:center; }',
          '.close:hover { background:rgba(255,255,255,0.18); color:#fff; }',
          '.quote { font-size:11.5px; color:#94a3b8; border-left:2px solid rgba(139,92,246,0.6); padding-left:8px; margin-bottom:8px; max-height:48px; overflow:hidden; }',
          '.body { max-height:220px; overflow:auto; white-space:pre-wrap; line-height:1.5; color:#f1f5f9; background:rgba(255,255,255,0.04); border:1px solid rgba(255,255,255,0.09); border-radius:9px; padding:9px 11px; margin-bottom:9px; }',
          '.err { color:#fca5a5; }',
          '.foot { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px; }',
          '.act { border:1px solid rgba(255,255,255,0.14); background:rgba(255,255,255,0.08); color:#e2e8f0; border-radius:8px; padding:5px 10px; font-size:11.5px; cursor:pointer; font-weight:500; }',
          '.act:hover { background:rgba(255,255,255,0.15); color:#fff; }',
          '.act.accent { background:#7c3aed; border-color:#8b5cf6; color:#fff; font-weight:600; }'
        ].join('\n');
        shadow.appendChild(st);
        return shadow;
      };

      const startSelectionAiCard = (action, text, rect, targetLang = 'auto') => {
        const root = ensureHost();
        if (!root) return;
        const existing = root.querySelector('.pill, .card');
        if (existing) existing.remove();
        activeAction = action || 'translate';
        activeSelectedText = String(text || '').trim().slice(0, 4000);
        activeTargetLang = targetLang || 'auto';
        activeResultText = '';
        currentAnchorRect = rect || currentAnchorRect;
        if (!activeSelectedText) return;

        const card = document.createElement('div');
        card.className = 'card';
        const pos = clampPos(currentAnchorRect, 408, 236);
        card.style.left = pos.left + 'px';
        card.style.top = pos.top + 'px';
        card.addEventListener('mousedown', (ev) => { ev.stopPropagation(); });
        card.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); });
        card.addEventListener('mouseup', (ev) => { ev.stopPropagation(); });
        card.addEventListener('click', (ev) => { ev.stopPropagation(); });

        const hdr = document.createElement('div');
        hdr.className = 'hdr';
        const titleSpan = document.createElement('span');
        titleSpan.className = 'title';
        titleSpan.textContent = activeAction === 'explain' ? '✨ Omni AI — Giải thích' : '🌐 Omni AI — Dịch thuật';

        const hdrRight = document.createElement('div');
        hdrRight.className = 'hdr-right';

        const selLang = document.createElement('select');
        selLang.className = 'lang';
        const langs = [
          ['auto', 'Tự động (VI↔EN)'],
          ['Vietnamese', 'Tiếng Việt'],
          ['English', 'English'],
          ['Japanese', '日本語'],
          ['Chinese', '中文'],
          ['Korean', '한국어'],
          ['French', 'Français'],
          ['German', 'Deutsch']
        ];
        for (const [val, lbl] of langs) {
          const o = document.createElement('option');
          o.value = val;
          o.textContent = lbl;
          if (val === activeTargetLang) o.selected = true;
          selLang.appendChild(o);
        }
        selLang.style.display = activeAction === 'translate' ? '' : 'none';

        const modeToggleBtn = document.createElement('button');
        modeToggleBtn.type = 'button';
        modeToggleBtn.className = 'mode-btn';
        modeToggleBtn.textContent = 'Dịch ↔ Giải thích';
        modeToggleBtn.title = 'Chuyển chế độ Dịch / Giải thích';

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'close';
        closeBtn.textContent = '✕';
        closeBtn.onclick = (ev) => {
          ev?.stopPropagation?.();
          cleanupHost();
        };
        hdrRight.append(selLang, modeToggleBtn, closeBtn);
        hdr.append(titleSpan, hdrRight);

        const quote = document.createElement('div');
        quote.className = 'quote';
        quote.textContent = activeSelectedText.length > 160 ? activeSelectedText.slice(0, 160) + '…' : activeSelectedText;

        const body = document.createElement('div');
        body.className = 'body';
        body.textContent = activeAction === 'explain' ? 'Omni AI đang giải thích...' : 'Omni AI đang dịch...';

        const foot = document.createElement('div');
        foot.className = 'foot';
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'act';
        copyBtn.textContent = 'Sao chép';
        copyBtn.onclick = async () => {
          if (!activeResultText) return;
          try {
            await navigator.clipboard.writeText(activeResultText);
            copyBtn.textContent = '✓ Đã chép';
            setTimeout(() => { copyBtn.textContent = 'Sao chép'; }, 1400);
          } catch (_e) {}
        };
        const settingsBtn = document.createElement('button');
        settingsBtn.type = 'button';
        settingsBtn.className = 'act';
        settingsBtn.textContent = 'Cấu hình Omni AI →';
        settingsBtn.style.display = 'none';
        settingsBtn.onclick = () => {
          emitPending({
            kind: 'open-settings',
            reqId: 'cfg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
            tab: 'max'
          });
          cleanupHost();
        };
        const chatBtn = document.createElement('button');
        chatBtn.type = 'button';
        chatBtn.className = 'act accent';
        chatBtn.textContent = 'Tiếp tục trong Omni AI →';
        chatBtn.onclick = () => {
          emitPending({
            kind: 'open-chat',
            reqId: 'chat_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
            action: activeAction,
            text: activeSelectedText,
            targetLanguage: activeTargetLang,
            initialAnswer: activeResultText,
            pageTitle: document.title || location.hostname,
            pageUrl: location.href
          });
          cleanupHost();
        };
        foot.append(copyBtn, settingsBtn, chatBtn);
        card.append(hdr, quote, body, foot);
        root.appendChild(card);

        const dispatchAiRequest = () => {
          activeReqId = 'sel_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
          activeResultText = '';
          settingsBtn.style.display = 'none';
          titleSpan.textContent = activeAction === 'explain' ? '✨ Omni AI — Giải thích' : '🌐 Omni AI — Dịch thuật';
          selLang.style.display = activeAction === 'translate' ? '' : 'none';
          body.className = 'body';
          body.textContent = activeAction === 'explain' ? 'Omni AI đang giải thích...' : 'Omni AI đang dịch...';
          emitPending({
            kind: 'ai',
            reqId: activeReqId,
            action: activeAction,
            text: activeSelectedText,
            targetLanguage: activeTargetLang,
            pageTitle: document.title || location.hostname,
            pageUrl: location.href
          });
        };

        selLang.addEventListener('change', () => {
          activeTargetLang = selLang.value;
          dispatchAiRequest();
        });
        modeToggleBtn.addEventListener('click', () => {
          activeAction = activeAction === 'explain' ? 'translate' : 'explain';
          dispatchAiRequest();
        });

        dispatchAiRequest();
      };

      window.__omniSelAiResolve = (res) => {
        if (!res || !shadow || res.reqId !== activeReqId) return;
        const body = shadow.querySelector('.body');
        const titleSpan = shadow.querySelector('.title');
        const footBtns = shadow.querySelectorAll('.foot .act');
        const settingsBtn = footBtns.length >= 3 ? footBtns[1] : null;
        if (!body) return;
        if (res.text) {
          activeResultText = String(res.text).trim();
          body.className = 'body';
          body.textContent = activeResultText;
          if (settingsBtn) settingsBtn.style.display = 'none';
          if (res.targetLanguage && activeAction === 'translate' && titleSpan) {
            titleSpan.textContent = '🌐 Dịch → ' + res.targetLanguage;
          }
        } else {
          body.className = 'body err';
          body.textContent = String(res.error || 'Không thể kết nối Omni AI. Kiểm tra Cài đặt → Omni AI.');
          if (settingsBtn) settingsBtn.style.display = 'inline-flex';
        }
      };

      window.__omniSelAiTrigger = (text, action, x, y) => {
        const selText = String(text || (window.getSelection ? window.getSelection().toString() : '') || '').trim();
        if (!selText) return;
        let rect = null;
        try {
          const sel = window.getSelection ? window.getSelection() : null;
          if (sel && sel.rangeCount > 0) {
            const r = sel.getRangeAt(0).getBoundingClientRect();
            if (r && (r.width > 0 || r.height > 0)) rect = r;
          }
        } catch (_e) {}
        if (!rect && typeof x === 'number' && x >= 0 && typeof y === 'number' && y >= 0) {
          rect = { left: x, right: x, top: y, bottom: y, width: 0, height: 0 };
        }
        startSelectionAiCard(action || 'translate', selText, rect, 'auto');
      };

      const showSelectionPill = (selectedText, rect) => {
        const root = ensureHost();
        if (!root) return;
        const existing = root.querySelector('.pill, .card');
        if (existing) existing.remove();
        activeSelectedText = selectedText;
        currentAnchorRect = rect;

        const pill = document.createElement('div');
        pill.className = 'pill';
        const pos = clampPos(rect, 252, 36);
        pill.style.left = pos.left + 'px';
        pill.style.top = pos.top + 'px';
        pill.addEventListener('mousedown', (ev) => { ev.stopPropagation(); });
        pill.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); });

        const mkBtn = (label, cls, onClick) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'pill-btn' + (cls ? ' ' + cls : '');
          b.textContent = label;
          b.addEventListener('mousedown', (ev) => { ev.preventDefault(); ev.stopPropagation(); });
          b.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); onClick(); });
          return b;
        };

        pill.append(
          mkBtn('🌐 Dịch', 'primary', () => startSelectionAiCard('translate', activeSelectedText, rect, 'auto')),
          mkBtn('✨ Giải thích', '', () => startSelectionAiCard('explain', activeSelectedText, rect, 'auto')),
          mkBtn('💬 Hỏi AI', '', () => {
            emitPending({
              kind: 'open-chat',
              reqId: 'chat_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
              action: 'ask',
              text: activeSelectedText,
              targetLanguage: 'auto',
              initialAnswer: '',
              pageTitle: document.title || location.hostname,
              pageUrl: location.href
            });
            cleanupHost();
          })
        );
        root.appendChild(pill);
      };

      const evaluateSelection = () => {
        if (shadow && shadow.querySelector('.card')) return;
        const sel = window.getSelection ? window.getSelection() : null;
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
          cleanupHost();
          return;
        }
        const text = String(sel.toString() || '').trim();
        if (text.length < 2 || text.length > 4000) {
          cleanupHost();
          return;
        }
        if (isSensitiveNode(sel.anchorNode) || isSensitiveNode(sel.focusNode)) {
          cleanupHost();
          return;
        }
        const range = sel.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        if (!rect || (rect.width === 0 && rect.height === 0)) return;
        showSelectionPill(text, rect);
      };

      window.addEventListener('mouseup', (e) => {
        if (e.button !== 0) return;
        if (hostEl && (e.target === hostEl || (typeof e.composedPath === 'function' && e.composedPath().includes(hostEl)))) return;
        clearTimeout(showTimer);
        showTimer = setTimeout(evaluateSelection, 85);
      }, true);

      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && hostEl) {
          e.preventDefault();
          e.stopPropagation();
          cleanupHost();
        }
      }, true);

      window.addEventListener('keyup', (e) => {
        if (e.key === 'Escape') { cleanupHost(); return; }
        if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          clearTimeout(showTimer);
          showTimer = setTimeout(evaluateSelection, 110);
        }
      }, true);

      window.addEventListener('mousedown', (e) => {
        if (!hostEl) return;
        if (e.target === hostEl || (typeof e.composedPath === 'function' && e.composedPath().includes(hostEl))) return;
        cleanupHost();
      }, true);

      window.addEventListener('scroll', () => {
        if (shadow && shadow.querySelector('.pill')) cleanupHost();
      }, { capture: true, passive: true });
    })();
  )JS";

  std::u16string full_script =
      base::UTF8ToUTF16("window.__omniBridgeToken=" +
                        JsStringLiteral(bridge_token_) + ";\n") +
      std::u16string(kSelectionAiScript);
  rfh->ExecuteJavaScriptInIsolatedWorld(full_script, base::DoNothing(),
                                        kOmniIsolatedWorldId);
}

void OmniTabHelper::TriggerSelectionAi(const std::string& selected_text,
                                       const std::string& action,
                                       int x,
                                       int y) {
  if (!web_contents() || !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    return;
  }
  InstallSelectionAiToolbar();
  std::string script = base::StringPrintf(
      "(() => { try { window.__omniSelAiTrigger?.(%s, %s, %d, %d); } catch (_e) {} })();",
      JsStringLiteral(selected_text).c_str(),
      JsStringLiteral(action.empty() ? "translate" : action).c_str(), x, y);
  web_contents()->GetPrimaryMainFrame()->ExecuteJavaScriptInIsolatedWorld(
      base::UTF8ToUTF16(script), base::DoNothing(), kOmniIsolatedWorldId);
  base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
      FROM_HERE,
      base::BindOnce(&OmniTabHelper::PollSelectionAiRequest,
                     weak_factory_.GetWeakPtr()),
      base::Milliseconds(70));
}

void OmniTabHelper::HandleSelectionAiPayload(const base::DictValue& p) {
  if (!web_contents()) {
    return;
  }
  const std::string* req_id = p.FindString("reqId");
  if (!MarkBridgeRequestHandled(req_id ? *req_id : "")) {
    return;
  }
  OmniShellHost* shell_host = FindOmniShellHostForWebContents(web_contents());
  if (!shell_host) {
    shell_host = FindPrimaryMainOmniShellHost();
  }
  if (!shell_host) {
    return;
  }
  const std::string* kind = p.FindString("kind");
  if (kind && *kind == "open-chat") {
    OmniShellHost* target_host =
        shell_host->IsMainWorkspaceHost() ? shell_host
                                          : FindPrimaryMainOmniShellHost();
    if (!target_host) {
      target_host = shell_host;
    }
    if (target_host != shell_host) {
      target_host->ActivateMainWindow();
    }
    base::DictValue evt;
    evt.Set("type", "open-dia-chat-with-selection");
    evt.Set("selectedText", p.FindString("text") ? *p.FindString("text") : "");
    evt.Set("action", p.FindString("action") ? *p.FindString("action") : "ask");
    evt.Set("targetLanguage",
            p.FindString("targetLanguage") ? *p.FindString("targetLanguage") : "auto");
    evt.Set("initialAnswer",
            p.FindString("initialAnswer") ? *p.FindString("initialAnswer") : "");
    evt.Set("pageTitle",
            p.FindString("pageTitle") ? *p.FindString("pageTitle") : "");
    evt.Set("pageUrl",
            p.FindString("pageUrl") ? *p.FindString("pageUrl") : "");
    target_host->DispatchOmniEvent("arc:tab-event",
                                   base::Value(std::move(evt)));
    return;
  }
  if (kind && *kind == "open-settings") {
    const std::string* requested_tab = p.FindString("tab");
    std::string tab =
        (requested_tab && !requested_tab->empty()) ? *requested_tab : "max";
    if (tab == "arc-max") {
      tab = "max";
    }
    OmniShellHost* target_host =
        shell_host->IsMainWorkspaceHost() ? shell_host
                                          : FindPrimaryMainOmniShellHost();
    if (!target_host) {
      target_host = shell_host;
    }
    if (target_host != shell_host) {
      target_host->ActivateMainWindow();
    }
    base::DictValue sp;
    sp.Set("tab", tab);
    target_host->SendOmniCommand("open-settings", std::move(sp));
    return;
  }
  base::DictValue evt = p.Clone();
  evt.Set("type", "guest-selection-ai-request");
  evt.Set("tabId", EffectiveTabId());
  if (Profile* prof =
          Profile::FromBrowserContext(web_contents()->GetBrowserContext())) {
    evt.Set("isTor", prof->IsTor());
    evt.Set("isPrivate", prof->IsOffTheRecord());
  }
  shell_host->DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
}

void OmniTabHelper::PollSelectionAiRequest() {
  if (!selection_ai_installed_ || !web_contents() ||
      !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    return;
  }
  static constexpr char16_t kReadSelPending[] = uR"JS(
    (() => {
      const p = window.__omniSelAiPending || null;
      if (p) window.__omniSelAiPending = null;
      return p;
    })();
  )JS";
  web_contents()->GetPrimaryMainFrame()->ForEachRenderFrameHost(
      [&](content::RenderFrameHost* rfh) {
        if (!rfh || !rfh->IsRenderFrameLive()) {
          return;
        }
        rfh->ExecuteJavaScriptInIsolatedWorld(
            kReadSelPending,
            base::BindOnce(
                [](base::WeakPtr<OmniTabHelper> self, base::Value res) {
                  if (!self) return;
                  const base::DictValue* p = res.GetIfDict();
                  if (!p) return;
                  self->HandleSelectionAiPayload(*p);
                },
                weak_factory_.GetWeakPtr()),
            kOmniIsolatedWorldId);
      });
}

void OmniTabHelper::DeliverSelectionAiResult(const std::string& req_id,
                                             const std::string& text,
                                             const std::string& target_language,
                                             const std::string& error) {
  if (!web_contents() || !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    return;
  }
  base::DictValue payload;
  payload.Set("reqId", req_id);
  payload.Set("text", text);
  payload.Set("targetLanguage", target_language);
  payload.Set("error", error);
  std::string json_payload;
  base::JSONWriter::Write(payload, &json_payload);
  std::u16string script = base::UTF8ToUTF16(base::StringPrintf(
      "(() => { try { window.__omniSelAiResolve?.(%s); } catch (_e) {} })();",
      json_payload.c_str()));
  web_contents()->GetPrimaryMainFrame()->ForEachRenderFrameHost(
      [&](content::RenderFrameHost* rfh) {
        if (rfh && rfh->IsRenderFrameLive()) {
          rfh->ExecuteJavaScriptInIsolatedWorld(script, base::DoNothing(),
                                                kOmniIsolatedWorldId);
        }
      });
}

void OmniTabHelper::StartElementCapturePicker() {
  if (!web_contents() || !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    return;
  }
  static constexpr char16_t kElemCapScript[] = uR"JS(
    (() => {
      if (window.__omniElemCapCleanup) {
        try { window.__omniElemCapCleanup(); } catch (_e) {}
      }
      const BRIDGE_TOKEN = String(window.__omniBridgeToken || '');
      const emit = (payload) => {
        try {
          console.debug('__OMNI_ISOLATED_BRIDGE__:' + JSON.stringify({
            bridge: 'element-capture',
            token: BRIDGE_TOKEN,
            payload
          }));
        } catch (_e) {}
      };
      const ring = document.createElement('div');
      ring.id = '__omni_elem_cap_ring__';
      ring.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #60a5fa;background:rgba(96,165,250,0.14);border-radius:6px;box-shadow:0 0 0 1px rgba(15,23,42,0.5);display:none;';
      document.documentElement.appendChild(ring);

      const hudHost = document.createElement('div');
      hudHost.id = '__omni_elem_cap_hud__';
      hudHost.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
      document.documentElement.appendChild(hudHost);
      const shadow = hudHost.attachShadow({ mode: 'closed' });
      const pill = document.createElement('div');
      pill.style.cssText = 'position:fixed;top:14px;left:50%;transform:translateX(-50%);padding:6px 13px;border-radius:999px;background:rgba(15,19,30,0.94);color:#f8fafc;border:1px solid rgba(96,165,250,0.55);font:600 12px/1.3 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;box-shadow:0 12px 30px rgba(0,0,0,0.48);white-space:nowrap;';
      pill.textContent = 'Hover any element to capture • Click to snapshot • Esc to cancel';
      shadow.appendChild(pill);

      const describeEl = (el) => {
        if (!el || !el.tagName) return 'element';
        let label = el.tagName.toLowerCase();
        if (el.id && typeof el.id === 'string') label += '#' + el.id.slice(0, 24);
        else if (typeof el.className === 'string' && el.className.trim()) {
          const cls = el.className.trim().split(/\s+/)[0];
          if (cls) label += '.' + cls.slice(0, 24);
        }
        return label;
      };

      const cleanup = () => {
        ring.remove();
        hudHost.remove();
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('keydown', onKey, true);
        window.__omniElemCapCleanup = null;
      };
      window.__omniElemCapCleanup = cleanup;

      const onMove = (e) => {
        const t = document.elementFromPoint(e.clientX, e.clientY);
        if (!t || t === document.documentElement || t === document.body || t === ring || t === hudHost) {
          ring.style.display = 'none';
          return;
        }
        const r = t.getBoundingClientRect();
        ring.style.display = 'block';
        ring.style.left = r.left + 'px';
        ring.style.top = r.top + 'px';
        ring.style.width = r.width + 'px';
        ring.style.height = r.height + 'px';
        pill.textContent = describeEl(t) + '  ' + Math.round(r.width) + '×' + Math.round(r.height) + '  • Click to capture • Esc to cancel';
      };

      const onClick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const t = document.elementFromPoint(e.clientX, e.clientY);
        if (!t || t === document.documentElement || t === document.body) {
          cleanup();
          emit({ canceled: true });
          return;
        }
        const r = t.getBoundingClientRect();
        const label = describeEl(t);
        const payload = {
          reqId: 'ecap_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
          x: Math.max(0, r.left),
          y: Math.max(0, r.top),
          width: Math.max(2, r.width),
          height: Math.max(2, r.height),
          dpr: window.devicePixelRatio || 1,
          label,
          url: location.href
        };
        cleanup();
        requestAnimationFrame(() => requestAnimationFrame(() => emit(payload)));
      };

      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          cleanup();
          emit({ canceled: true });
        }
      };

      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onKey, true);
    })();
  )JS";
  std::u16string full_script =
      base::UTF8ToUTF16("window.__omniBridgeToken=" +
                        JsStringLiteral(bridge_token_) + ";\n") +
      std::u16string(kElemCapScript);
  web_contents()->GetPrimaryMainFrame()->ExecuteJavaScriptInIsolatedWorld(
      full_script, base::DoNothing(), kOmniIsolatedWorldId);
}

void OmniTabHelper::HandleElementCapturePayload(
    const base::DictValue& payload) {
  if (!web_contents()) return;
  OmniShellHost* host = FindOmniShellHostForWebContents(web_contents());
  if (!host) return;
  if (payload.FindBool("canceled").value_or(false)) {
    base::DictValue evt;
    evt.Set("type", "element-capture-canceled");
    evt.Set("tabId", EffectiveTabId());
    host->DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
    return;
  }
  const std::string* req_id = payload.FindString("reqId");
  if (!MarkBridgeRequestHandled(req_id ? *req_id : "")) {
    return;
  }
  host->OnElementCapturePicked(EffectiveTabId(), payload);
}

void OmniTabHelper::InstallContactAutofill() {
  if (!web_contents() || !web_contents()->GetPrimaryMainFrame() ||
      !web_contents()->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    return;
  }
  Profile* prof =
      Profile::FromBrowserContext(web_contents()->GetBrowserContext());
  if (!prof || prof->IsOffTheRecord() || prof->IsTor()) {
    contact_autofill_installed_ = false;
    return;
  }
  const GURL& url = web_contents()->GetLastCommittedURL();
  if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS() ||
      IsSensitiveAuthHost(url)) {
    contact_autofill_installed_ = false;
    return;
  }
  base::DictValue cached =
      OmniStateStore::GetInstance()->GetCachedStateSnapshot();
  if (const base::DictValue* settings = cached.FindDict("settings")) {
    if (!settings->FindBool("autoFillCredentials").value_or(true)) {
      contact_autofill_installed_ = false;
      return;
    }
  }
  contact_autofill_installed_ = true;
  web_contents()->GetPrimaryMainFrame()->ForEachRenderFrameHost(
      [this](content::RenderFrameHost* rfh) {
        InstallContactAutofillInFrame(rfh);
      });
}

void OmniTabHelper::InstallContactAutofillInFrame(
    content::RenderFrameHost* rfh) {
  if (!rfh || !rfh->IsRenderFrameLive() || !web_contents()) {
    return;
  }
  Profile* prof =
      Profile::FromBrowserContext(web_contents()->GetBrowserContext());
  if (!prof || prof->IsOffTheRecord() || prof->IsTor()) {
    return;
  }
  const GURL& main_url = web_contents()->GetLastCommittedURL();
  if (!main_url.is_valid() || !main_url.SchemeIsHTTPOrHTTPS() ||
      IsSensitiveAuthHost(main_url)) {
    return;
  }
  static constexpr char16_t kContactAutofillJs[] = uR"JS(
    (() => {
      if (window.__omniContactAfInstalled) return;
      window.__omniContactAfInstalled = true;
      const BRIDGE_TOKEN = String(window.__omniBridgeToken || '');
      const emit = (payload) => {
        try {
          console.debug('__OMNI_ISOLATED_BRIDGE__:' + JSON.stringify({
            bridge: 'contact-autofill',
            token: BRIDGE_TOKEN,
            payload
          }));
        } catch (_e) {}
      };
      let hostEl = null;
      let activeEl = null;
      let activeReqId = '';
      const closePill = () => {
        activeReqId = '';
        if (hostEl) { hostEl.remove(); hostEl = null; }
      };
      const classifyField = (el) => {
        if (!el || el.disabled || el.readOnly) return '';
        const tag = (el.tagName || '').toUpperCase();
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') return '';
        const type = String(el.type || 'text').toLowerCase();
        if (tag === 'INPUT' && !['text', 'email', 'tel', 'search', ''].includes(type)) return '';
        const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
        if (ac.includes('cc-') || ac.includes('password') || ac.includes('one-time')) return '';
        if (ac.includes('given-name') || ac.includes('family-name') || ac === 'name' ||
            ac.includes('email') || ac.includes('tel') || ac.includes('organization') ||
            ac.includes('street-address') || ac.includes('address-line') ||
            ac.includes('address-level') || ac.includes('postal-code') || ac.includes('country')) {
          return ac;
        }
        const labelTxt = el.id ? (document.querySelector('label[for="' + CSS.escape(el.id) + '"]')?.textContent || '') : '';
        const hint = (
          String(el.name || '') + ' ' + String(el.id || '') + ' ' +
          String(el.placeholder || '') + ' ' + String(el.getAttribute('aria-label') || '') + ' ' + labelTxt
        ).toLowerCase();
        if (/\b(card|cvv|cvc|iban|ssn|password|passcode|otp)\b/.test(hint)) return '';
        if (type === 'email' || /\be-?mail\b/.test(hint)) return 'email';
        if (type === 'tel' || /\b(phone|mobile|telephone|tel)\b/.test(hint)) return 'tel';
        if (/\b(first[_ -]?name|fname|given[_ -]?name|last[_ -]?name|lname|family[_ -]?name|full[_ -]?name|your[_ -]?name|recipient|contact[_ -]?name)\b/.test(hint)) return 'name';
        if (/\b(street|address|addr|postal|zip[_ -]?code|postcode|city|town|province|country|company|organization)\b/.test(hint)) return 'address';
        return '';
      };

      window.__omniContactAutofillOffer = (reqId, items) => {
        if (!reqId || reqId !== activeReqId || !activeEl || !Array.isArray(items) || !items.length) return;
        closePill();
        const r = activeEl.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) return;
        hostEl = document.createElement('div');
        hostEl.setAttribute('data-omni-contact-autofill', '1');
        hostEl.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483645;';
        document.documentElement.appendChild(hostEl);
        const shadow = hostEl.attachShadow({ mode: 'closed' });
        const st = document.createElement('style');
        st.textContent = [
          ':host{all:initial;}',
          '.menu{position:fixed;pointer-events:auto;min-width:220px;max-width:310px;padding:4px;border-radius:10px;',
          '  background:rgba(19,21,28,0.96);backdrop-filter:blur(16px);border:1px solid rgba(125,156,255,0.42);',
          '  box-shadow:0 14px 36px rgba(0,0,0,0.48);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;}',
          '.btn{width:100%;display:flex;flex-direction:column;align-items:flex-start;gap:1px;border:0;background:transparent;',
          '  color:#f1f5f9;border-radius:7px;padding:6px 9px;cursor:pointer;text-align:left;}',
          '.btn:hover{background:rgba(125,156,255,0.2);}',
          '.t{font-size:12px;font-weight:600;}',
          '.s{font-size:11px;color:#94a3b8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;}'
        ].join('\n');
        shadow.appendChild(st);
        const menu = document.createElement('div');
        menu.className = 'menu';
        const topPx = Math.min(r.bottom + 4, Math.max(8, window.innerHeight - 140));
        const leftPx = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - 260));
        menu.style.top = Math.round(topPx) + 'px';
        menu.style.left = Math.round(leftPx) + 'px';
        for (const item of items.slice(0, 4)) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn';
          const t = document.createElement('span');
          t.className = 't';
          t.textContent = 'Fill Contact: ' + (item.label || item.fullName || 'Profile');
          const s = document.createElement('span');
          s.className = 's';
          s.textContent = item.preview || item.email || item.fullName || '';
          btn.append(t, s);
          btn.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            emit({
              kind: 'fill',
              reqId: 'cfill_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
              contactId: String(item.id || '')
            });
            closePill();
          });
          menu.appendChild(btn);
        }
        shadow.appendChild(menu);
      };

      window.addEventListener('focusin', (e) => {
        const el = e.target;
        const kind = classifyField(el);
        if (!kind) { closePill(); return; }
        activeEl = el;
        activeReqId = 'cq_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
        emit({ kind: 'query', reqId: activeReqId, fieldType: kind });
      }, true);
      window.addEventListener('mousedown', (e) => {
        if (hostEl && (e.target === hostEl || (typeof e.composedPath === 'function' && e.composedPath().includes(hostEl)))) return;
        if (activeEl && e.target === activeEl) return;
        closePill();
      }, true);
      window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePill(); }, true);
      window.addEventListener('scroll', closePill, { capture: true, passive: true });
    })();
  )JS";
  std::u16string full_script =
      base::UTF8ToUTF16("window.__omniBridgeToken=" +
                        JsStringLiteral(bridge_token_) + ";\n") +
      std::u16string(kContactAutofillJs);
  rfh->ExecuteJavaScriptInIsolatedWorld(full_script, base::DoNothing(),
                                        kOmniIsolatedWorldId);
}

void OmniTabHelper::FillContactInFrame(content::RenderFrameHost* rfh,
                                       const base::DictValue& contact) {
  if (!rfh || !rfh->IsRenderFrameLive()) return;
  std::string contact_json;
  base::JSONWriter::Write(contact, &contact_json);
  std::string js = base::StringPrintf(
      "(() => {"
      "  const c = %s;"
      "  const setVal = (el, val) => {"
      "    if (!el || !val) return false;"
      "    const tag = (el.tagName || '').toUpperCase();"
      "    if (tag === 'SELECT') {"
      "      const needle = String(val).trim().toLowerCase();"
      "      const opt = Array.from(el.options).find((o) => o.value.toLowerCase() === needle || o.text.trim().toLowerCase() === needle || o.text.trim().toLowerCase().includes(needle));"
      "      if (!opt) return false;"
      "      el.value = opt.value;"
      "      el.dispatchEvent(new Event('input', { bubbles: true }));"
      "      el.dispatchEvent(new Event('change', { bubbles: true }));"
      "      return true;"
      "    }"
      "    const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;"
      "    const desc = Object.getOwnPropertyDescriptor(proto, 'value');"
      "    if (desc && desc.set) desc.set.call(el, String(val)); else el.value = String(val);"
      "    el.dispatchEvent(new Event('input', { bubbles: true }));"
      "    el.dispatchEvent(new Event('change', { bubbles: true }));"
      "    return true;"
      "  };"
      "  const isVisible = (el) => {"
      "    if (!el || el.disabled || el.readOnly) return false;"
      "    const st = getComputedStyle(el);"
      "    if (!st || st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') === 0) return false;"
      "    return el.offsetParent !== null || st.position === 'fixed';"
      "  };"
      "  let filled = 0;"
      "  for (const el of document.querySelectorAll('input, textarea, select')) {"
      "    if (!isVisible(el)) continue;"
      "    const tag = (el.tagName || '').toUpperCase();"
      "    const type = String(el.type || 'text').toLowerCase();"
      "    if (tag === 'INPUT' && ['password', 'hidden', 'checkbox', 'radio', 'file', 'submit', 'button'].includes(type)) continue;"
      "    const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();"
      "    if (ac.includes('cc-') || ac.includes('one-time')) continue;"
      "    const labelTxt = el.id ? (document.querySelector('label[for=\"' + CSS.escape(el.id) + '\"]')?.textContent || '') : '';"
      "    const hint = (String(el.name || '') + ' ' + String(el.id || '') + ' ' + String(el.placeholder || '') + ' ' + String(el.getAttribute('aria-label') || '') + ' ' + labelTxt).toLowerCase();"
      "    let v = '';"
      "    if (ac.includes('given-name') || /\\b(first[_ -]?name|fname|given[_ -]?name)\\b/.test(hint)) v = c.firstName || c.fullName;"
      "    else if (ac.includes('family-name') || /\\b(last[_ -]?name|lname|family[_ -]?name|surname)\\b/.test(hint)) v = c.lastName;"
      "    else if (ac === 'name' || /\\b(full[_ -]?name|your[_ -]?name|recipient|contact[_ -]?name)\\b/.test(hint)) v = c.fullName;"
      "    else if (ac.includes('email') || type === 'email' || /\\be-?mail\\b/.test(hint)) v = c.email;"
      "    else if (ac.includes('tel') || type === 'tel' || /\\b(phone|mobile|telephone|tel)\\b/.test(hint)) v = c.phone;"
      "    else if (ac.includes('organization') || /\\b(company|organization|org)\\b/.test(hint)) v = c.organization;"
      "    else if (ac.includes('street-address') || ac.includes('address-line1') || /\\b(street|address[_ -]?line[_ -]?1|shipping[_ -]?address|address)\\b/.test(hint)) v = c.street;"
      "    else if (ac.includes('address-level2') || /\\b(city|town)\\b/.test(hint)) v = c.city;"
      "    else if (ac.includes('address-level1') || /\\b(state|province|region)\\b/.test(hint)) v = c.state;"
      "    else if (ac.includes('postal-code') || /\\b(postal|zip[_ -]?code|postcode|zip)\\b/.test(hint)) v = c.postalCode;"
      "    else if (ac.includes('country') || /\\bcountry\\b/.test(hint)) v = c.country;"
      "    if (v && setVal(el, v)) filled += 1;"
      "  }"
      "  return filled;"
      "})();",
      contact_json.c_str());
  rfh->ExecuteJavaScriptInIsolatedWorld(base::UTF8ToUTF16(js),
                                        base::DoNothing(),
                                        kOmniIsolatedWorldId);
}

void OmniTabHelper::HandleContactAutofillPayload(
    content::RenderFrameHost* source_frame,
    const base::DictValue& payload) {
  if (!web_contents() || !source_frame || !source_frame->IsRenderFrameLive()) {
    return;
  }
  Profile* prof =
      Profile::FromBrowserContext(web_contents()->GetBrowserContext());
  if (!prof || prof->IsOffTheRecord() || prof->IsTor()) {
    return;
  }
  const std::string* req_id = payload.FindString("reqId");
  if (!MarkBridgeRequestHandled(req_id ? *req_id : "")) {
    return;
  }
  const std::string* kind = payload.FindString("kind");
  if (!kind) return;
  const std::string rid = req_id ? *req_id : "";
  if (*kind == "query") {
    content::GlobalRenderFrameHostId rfh_id = source_frame->GetGlobalId();
    OmniStateStore::GetInstance()->ListVaultContactsAsync(base::BindOnce(
        [](base::WeakPtr<OmniTabHelper> self,
           content::GlobalRenderFrameHostId fid, std::string r_id,
           base::DictValue res) {
          if (!self) return;
          content::RenderFrameHost* rfh =
              content::RenderFrameHost::FromID(fid);
          if (!rfh || !rfh->IsRenderFrameLive()) return;
          const base::ListValue* list = res.FindList("contacts");
          if (!list || list->empty()) return;
          base::ListValue summaries;
          for (const base::Value& v : *list) {
            const base::DictValue* d = v.GetIfDict();
            if (!d) continue;
            base::DictValue s;
            s.Set("id", d->FindString("id") ? *d->FindString("id") : "");
            s.Set("label",
                  d->FindString("label") ? *d->FindString("label") : "");
            std::string fn =
                d->FindString("fullName") ? *d->FindString("fullName") : "";
            std::string em =
                d->FindString("email") ? *d->FindString("email") : "";
            s.Set("fullName", fn);
            s.Set("email", em);
            s.Set("preview", !em.empty() ? (fn + " · " + em) : fn);
            summaries.Append(std::move(s));
          }
          std::string json_list;
          base::JSONWriter::Write(summaries, &json_list);
          std::string js = base::StringPrintf(
              "(() => { try { window.__omniContactAutofillOffer?.(%s, %s); } catch (_e) {} })();",
              JsStringLiteral(r_id).c_str(), json_list.c_str());
          rfh->ExecuteJavaScriptInIsolatedWorld(
              base::UTF8ToUTF16(js), base::DoNothing(), kOmniIsolatedWorldId);
        },
        weak_factory_.GetWeakPtr(), rfh_id, rid));
  } else if (*kind == "fill") {
    const std::string* cid = payload.FindString("contactId");
    if (!cid || cid->empty()) return;
    std::string target_cid = *cid;
    content::GlobalRenderFrameHostId rfh_id = source_frame->GetGlobalId();
    OmniStateStore::GetInstance()->ListVaultContactsAsync(base::BindOnce(
        [](base::WeakPtr<OmniTabHelper> self,
           content::GlobalRenderFrameHostId fid, std::string cid_str,
           base::DictValue res) {
          if (!self) return;
          content::RenderFrameHost* rfh =
              content::RenderFrameHost::FromID(fid);
          if (!rfh || !rfh->IsRenderFrameLive()) return;
          const base::ListValue* list = res.FindList("contacts");
          if (!list) return;
          for (const base::Value& v : *list) {
            const base::DictValue* d = v.GetIfDict();
            if (d && d->FindString("id") && *d->FindString("id") == cid_str) {
              self->FillContactInFrame(rfh, *d);
              break;
            }
          }
        },
        weak_factory_.GetWeakPtr(), rfh_id, target_cid));
  }
}

void OmniTabHelper::EmitTabState() {
  if (!web_contents()) {
    return;
  }
  OmniShellHost* host = FindOmniShellHostForWebContents(web_contents());
  if (!host) {
    return;
  }
  host->OnTabStateUpdated(web_contents());
  if (omni_tab_id_.empty()) {
    return;
  }
  base::DictValue evt;
  evt.Set("type", "state");
  evt.Set("tabId", omni_tab_id_);
  const GURL& url = web_contents()->GetVisibleURL();
  if (url.is_valid()) {
    std::string spec = url.spec();
    if (spec == "chrome://omni-start/" || spec == "chrome://newtab/") {
      spec = "omni://start";
    } else if (spec == "chrome://omni-player/") {
      spec = "omni://player";
    }
    evt.Set("url", spec);
  } else {
    evt.Set("url", "");
  }
  evt.Set("title", base::UTF16ToUTF8(web_contents()->GetTitle()));
  evt.Set("isLoading", web_contents()->IsLoading());
  evt.Set("canGoBack", web_contents()->GetController().CanGoBack());
  evt.Set("canGoForward", web_contents()->GetController().CanGoForward());
  evt.Set("isAudible", web_contents()->IsCurrentlyAudible());
  evt.Set("isMuted", web_contents()->IsAudioMuted());
  host->DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
}

void OmniTabHelper::EmitFaviconUpdate(const std::string& icon_src,
                                      bool is_dynamic) {
  if (omni_tab_id_.empty() || !web_contents() || icon_src.empty()) {
    return;
  }
  if (last_emitted_favicon_ == icon_src &&
      last_favicon_is_dynamic_ == is_dynamic) {
    return;
  }
  last_emitted_favicon_ = icon_src;
  last_favicon_is_dynamic_ = is_dynamic;
  OmniShellHost* host = FindOmniShellHostForWebContents(web_contents());
  if (!host) {
    return;
  }
  host->OnTabStateUpdated(web_contents());
  base::DictValue evt;
  evt.Set("type", "favicon");
  evt.Set("tabId", omni_tab_id_);
  evt.Set("favicon", icon_src);
  evt.Set("isDynamic", is_dynamic);
  host->DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
}

}  // namespace omni_shell
