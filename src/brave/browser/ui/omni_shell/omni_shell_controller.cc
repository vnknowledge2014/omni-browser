// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/omni_shell/omni_shell_controller.h"

#include <algorithm>
#include <cmath>
#include <utility>

#include "base/auto_reset.h"
#include "base/base64.h"
#include "base/files/file_path.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/logging.h"
#include "base/memory/ref_counted.h"
#include "base/no_destructor.h"
#include "base/strings/escape.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_split.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/bind_post_task.h"
#include "base/task/single_thread_task_runner.h"
#include "base/uuid.h"
#include "brave/app/brave_command_ids.h"
#include "brave/browser/brave_shields/brave_shields_tab_helper.h"
#include "brave/browser/ui/browser_commands.h"
#include "brave/browser/ui/omni_shell/omni_permission_prompt.h"
#include "brave/browser/ui/views/frame/brave_browser_view.h"
#include "brave/browser/ui/webui/omni_shell/omni_shell_ui.h"
#include "brave/browser/ui/webui/omni_shell/omni_state_store.h"
#include "brave/browser/ui/webui/omni_shell/omni_tab_helper.h"
#include "brave/components/tor/buildflags/buildflags.h"
#include "build/build_config.h"
#include "chrome/app/chrome_command_ids.h"
#include "chrome/browser/badging/badge_manager.h"
#include "chrome/browser/devtools/devtools_settings.h"
#include "chrome/browser/notifications/notification_display_service_factory.h"
#include "chrome/browser/devtools/devtools_toggle_action.h"
#include "chrome/browser/devtools/devtools_window.h"
#include "chrome/browser/platform_util.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/resource_coordinator/lifecycle_unit_state.mojom.h"
#include "chrome/browser/resource_coordinator/tab_lifecycle_unit_external.h"
#include "chrome/browser/ui/browser.h"
#include "chrome/browser/ui/browser_commands.h"
#include "chrome/browser/ui/browser_tabstrip.h"
#include "chrome/browser/ui/browser_window.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/navigator/browser_navigator.h"
#include "chrome/browser/ui/navigator/browser_navigator_params.h"
#include "chrome/browser/ui/tabs/split_tab_metrics.h"
#include "chrome/browser/ui/tabs/tab_enums.h"
#include "chrome/browser/ui/tabs/tab_muted_utils.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/browser/ui/views/frame/browser_view.h"
#include "chrome/browser/ui/views/frame/contents_web_view.h"
#include "chrome/browser/ui/views/frame/multi_contents_view.h"
#include "chrome/common/pref_names.h"
#include "components/find_in_page/find_tab_helper.h"
#include "components/find_in_page/find_types.h"
#include "components/input/native_web_keyboard_event.h"
#include "components/prefs/pref_service.h"
#include "components/prefs/scoped_user_pref_update.h"
#include "components/split_tabs/split_tab_id.h"
#include "components/split_tabs/split_tab_visual_data.h"
#include "components/tabs/public/tab_interface.h"
#include "components/viz/common/frame_sinks/copy_output_result.h"
#include "components/zoom/page_zoom.h"
#include "components/zoom/zoom_controller.h"
#include "components/download/public/common/download_item.h"
#include "components/download/public/common/download_source.h"
#include "content/public/browser/browsing_data_remover.h"
#include "content/public/browser/context_menu_params.h"
#include "content/public/browser/download_manager.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/navigation_entry.h"
#include "content/public/browser/navigation_handle.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/render_widget_host.h"
#include "content/public/browser/render_widget_host_view.h"
#include "content/public/browser/visibility.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_contents_delegate.h"
#include "content/public/browser/web_contents_observer.h"
#include "content/public/browser/web_ui.h"
#include "content/public/common/isolated_world_ids.h"
#include "content/public/common/page_zoom.h"
#include "content/public/common/url_constants.h"
#include "third_party/blink/public/common/input/web_input_event.h"
#include "third_party/blink/public/common/page/page_zoom.h"
#include "third_party/blink/public/mojom/page/draggable_region.mojom.h"
#include "third_party/skia/include/core/SkBitmap.h"
#include "third_party/skia/include/core/SkCanvas.h"
#include "third_party/skia/include/core/SkColor.h"
#include "ui/base/clipboard/clipboard_buffer.h"
#include "ui/base/clipboard/scoped_clipboard_writer.h"
#include "ui/base/metadata/metadata_header_macros.h"
#include "ui/base/metadata/metadata_impl_macros.h"
#include "ui/compositor/layer.h"
#include "ui/display/screen.h"
#include "ui/events/keycodes/keyboard_codes.h"
#include "ui/gfx/codec/jpeg_codec.h"
#include "ui/gfx/codec/png_codec.h"
#include "ui/gfx/draggable_region.h"
#include "ui/gfx/geometry/rounded_corners_f.h"
#include "ui/views/background.h"
#include "ui/views/border.h"
#include "ui/views/controls/label.h"
#include "ui/views/controls/native/native_view_host.h"
#include "ui/views/controls/webview/unhandled_keyboard_event_handler.h"
#include "ui/views/controls/webview/webview.h"
#include "ui/views/focus/focus_manager.h"
#include "ui/views/view.h"
#include "ui/message_center/public/cpp/notification.h"
#include "ui/message_center/public/cpp/notifier_id.h"
#include "ui/views/widget/widget.h"
#include "url/gurl.h"
#include "url/origin.h"

#if BUILDFLAG(ENABLE_TOR)
#include "brave/browser/brave_browser_process.h"
#include "brave/browser/tor/tor_profile_service_factory.h"
#include "brave/components/tor/brave_tor_client_updater.h"
#include "brave/components/tor/onion_location_tab_helper.h"
#include "brave/components/tor/tor_launcher_factory.h"
#include "brave/components/tor/tor_profile_service.h"
#endif

#if BUILDFLAG(IS_MAC)
#include <CoreGraphics/CGEventSource.h>
#include <mach/mach.h>
#include <mach/task.h>
#include <sys/sysctl.h>
#elif BUILDFLAG(IS_LINUX)
#include <unistd.h>
#include <fstream>
#include <sstream>
#endif

namespace omni_shell {

namespace {

bool IsShiftModifierPressedNow() {
#if BUILDFLAG(IS_MAC)
  return (CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState) &
          kCGEventFlagMaskShift) != 0;
#else
  return false;
#endif
}

bool ExecuteOmniReloadAction(content::WebContents* wc,
                             const std::string& action) {
  if (!wc) {
    return false;
  }
  if (action == "reload") {
    wc->GetController().Reload(content::ReloadType::NORMAL, false);
    return true;
  }
  if (action == "hard-reload") {
    wc->GetController().Reload(content::ReloadType::BYPASSING_CACHE, false);
    return true;
  }
  if (action == "empty-cache-hard-reload") {
    // Matches Chromium chrome::ClearCache + ReloadBypassingCache:
    // clears HTTP cache only (preserves cookies/logins/DOM storage) with no
    // dangling observer risk at shutdown.
    if (Profile* profile =
            Profile::FromBrowserContext(wc->GetBrowserContext())) {
      if (content::BrowsingDataRemover* remover =
              profile->GetBrowsingDataRemover()) {
        remover->Remove(
            base::Time(), base::Time::Max(),
            content::BrowsingDataRemover::DATA_TYPE_CACHE,
            content::BrowsingDataRemover::ORIGIN_TYPE_UNPROTECTED_WEB |
                content::BrowsingDataRemover::ORIGIN_TYPE_PROTECTED_WEB);
      }
    }
    wc->GetController().Reload(content::ReloadType::BYPASSING_CACHE, false);
    return true;
  }
  if (action == "stop") {
    wc->Stop();
    return true;
  }
  return false;
}

base::DictValue BuildOmniNavHistoryDict(content::WebContents* wc,
                                        const std::string& direction,
                                        int limit = 15) {
  base::DictValue res;
  res.Set("ok", false);
  res.Set("direction", direction == "forward" ? "forward" : "back");
  res.Set("activeIndex", -1);
  res.Set("canGoBack", false);
  res.Set("canGoForward", false);
  base::ListValue entries;
  if (!wc) {
    res.Set("entries", std::move(entries));
    return res;
  }
  content::NavigationController& ctrl = wc->GetController();
  const int count = ctrl.GetEntryCount();
  const int cur = ctrl.GetCurrentEntryIndex();
  const int max_items = std::clamp(limit, 1, 30);
  const bool forward = (direction == "forward");
  if (cur >= 0 && cur < count) {
    if (forward) {
      for (int i = cur + 1;
           i < count && static_cast<int>(entries.size()) < max_items; ++i) {
        content::NavigationEntry* e = ctrl.GetEntryAtIndex(i);
        if (!e) continue;
        base::DictValue item;
        item.Set("index", i);
        item.Set("title", base::UTF16ToUTF8(e->GetTitleForDisplay()));
        item.Set("url", e->GetVirtualURL().spec());
        entries.Append(std::move(item));
      }
    } else {
      for (int i = cur - 1;
           i >= 0 && static_cast<int>(entries.size()) < max_items; --i) {
        content::NavigationEntry* e = ctrl.GetEntryAtIndex(i);
        if (!e) continue;
        base::DictValue item;
        item.Set("index", i);
        item.Set("title", base::UTF16ToUTF8(e->GetTitleForDisplay()));
        item.Set("url", e->GetVirtualURL().spec());
        entries.Append(std::move(item));
      }
    }
  }
  res.Set("ok", true);
  res.Set("activeIndex", cur);
  res.Set("canGoBack", ctrl.CanGoBack());
  res.Set("canGoForward", ctrl.CanGoForward());
  res.Set("entries", std::move(entries));
  return res;
}

bool ExecuteOmniGoToNavIndex(content::WebContents* wc,
                             std::optional<int> index_opt) {
  if (!wc || !index_opt.has_value()) {
    return false;
  }
  content::NavigationController& ctrl = wc->GetController();
  const int idx = *index_opt;
  if (idx < 0 || idx >= ctrl.GetEntryCount()) {
    return false;
  }
  ctrl.GoToIndex(idx);
  return true;
}

struct PendingShellLaunch {
  OmniShellController::ShellMode mode = OmniShellController::ShellMode::kMain;
  GURL initial_url;
  std::string space_id;
};

PendingShellLaunch& GetPendingRegularLaunch() {
  static base::NoDestructor<PendingShellLaunch> pending;
  return *pending;
}

GURL& GetPendingPrivateUrl() {
  static base::NoDestructor<GURL> pending;
  return *pending;
}

GURL& GetPendingTorUrl() {
  static base::NoDestructor<GURL> pending;
  return *pending;
}

void HandleRawAppBadgeUpdate(content::WebContents* wc,
                             const GURL& origin_or_scope,
                             std::optional<uint64_t> count,
                             bool is_flag,
                             bool cleared) {
  OmniShellHost* host = wc ? FindOmniShellHostForWebContents(wc)
                           : FindPrimaryMainOmniShellHost();
  if (!host) {
    return;
  }
  std::string tab_id;
  if (wc) {
    if (auto* helper = OmniTabHelper::FromWebContents(wc)) {
      tab_id = helper->omni_tab_id();
    }
  }
  GURL eff_url = origin_or_scope;
  if (!eff_url.is_valid() && wc) {
    eff_url = wc->GetLastCommittedURL();
  }
  std::string origin_str =
      eff_url.is_valid() ? eff_url.DeprecatedGetOriginAsURL().spec() : "";
  if (origin_str.size() > 1 && origin_str.back() == '/') {
    origin_str.pop_back();
  }
  base::DictValue evt;
  evt.Set("type", "app-badge");
  evt.Set("tabId", tab_id);
  evt.Set("origin", origin_str);
  evt.Set("host", eff_url.is_valid() ? eff_url.host() : "");
  evt.Set("cleared", cleared);
  evt.Set("flag", !cleared && is_flag);
  if (!cleared && count.has_value()) {
    const uint64_t clamped = std::min<uint64_t>(*count, 999999u);
    evt.Set("count", static_cast<int>(clamped));
  }
  host->DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
}

bool HandleSyntheticCmdEditShortcutIfNeeded(
    content::WebContents* source,
    const input::NativeWebKeyboardEvent& event) {
  if (!source || event.GetType() != blink::WebInputEvent::Type::kRawKeyDown) {
    return false;
  }
  const int mods = event.GetModifiers();
  const bool cmd = (mods & blink::WebInputEvent::kMetaKey) != 0;
  const bool ctrl = (mods & blink::WebInputEvent::kControlKey) != 0;
  const bool shift = (mods & blink::WebInputEvent::kShiftKey) != 0;
  const bool alt = (mods & blink::WebInputEvent::kAltKey) != 0;
  if (!cmd || ctrl || alt) {
    return false;
  }
  switch (event.windows_key_code) {
    case ui::VKEY_A:
      if (!shift) {
        source->SelectAll();
        return true;
      }
      return false;
    case ui::VKEY_C:
      if (!shift) {
        source->Copy();
        return true;
      }
      return false;
    case ui::VKEY_X:
      if (!shift) {
        source->Cut();
        return true;
      }
      return false;
    case ui::VKEY_V:
      if (!shift) {
        source->Paste();
        return true;
      }
      return false;
    case ui::VKEY_Z:
      if (shift) {
        source->Redo();
      } else {
        source->Undo();
      }
      return true;
    default:
      return false;
  }
}

std::string NormalizePrivateNavigationInput(
    const std::string& raw_in,
    bool is_tor,
    const std::string& search_engine = "brave",
    const std::string& start_url = "chrome://omni-start/") {
  std::string s(base::TrimWhitespaceASCII(raw_in, base::TRIM_ALL));
  if (s.empty()) {
    return "";
  }
  std::string lower = base::ToLowerASCII(s);
  if (lower == "omni://start" || lower == "rearc://start" ||
      lower == "about:blank" || lower == "chrome://newtab" ||
      lower == "chrome://newtab/") {
    return start_url;
  }
  if (base::StartsWith(s, "http://", base::CompareCase::INSENSITIVE_ASCII) ||
      base::StartsWith(s, "https://", base::CompareCase::INSENSITIVE_ASCII) ||
      base::StartsWith(s, "about:", base::CompareCase::INSENSITIVE_ASCII) ||
      base::StartsWith(s, "chrome://", base::CompareCase::INSENSITIVE_ASCII)) {
    return s;
  }
  if (s.find(' ') == std::string::npos) {
    if (base::StartsWith(lower, "localhost") &&
        (lower.size() == 9 || lower[9] == ':' || lower[9] == '/')) {
      return "http://" + s;
    }
    if (base::StartsWith(lower, "127.0.0.1") ||
        base::StartsWith(lower, "0.0.0.0") ||
        base::StartsWith(lower, "[::1]")) {
      return "http://" + s;
    }
    if (s.find('.') != std::string::npos) {
      return "https://" + s;
    }
  }
  std::string q = base::EscapeQueryParamValue(s, true);
  if (is_tor) {
    return "https://"
           "duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion/?q=" +
           q;
  }
  std::string eng = base::ToLowerASCII(search_engine);
  if (eng == "google") {
    return "https://www.google.com/search?q=" + q;
  }
  if (eng == "duckduckgo") {
    return "https://duckduckgo.com/?q=" + q;
  }
  if (eng == "bing") {
    return "https://www.bing.com/search?q=" + q;
  }
  if (eng == "perplexity") {
    return "https://www.perplexity.ai/search?q=" + q;
  }
  if (eng == "kagi") {
    return "https://kagi.com/search?q=" + q;
  }
  return "https://search.brave.com/search?q=" + q;
}

std::string ResolveConfiguredSearchEngine(const std::string& default_engine) {
  base::DictValue cached =
      OmniStateStore::GetInstance()->GetCachedStateSnapshot();
  if (const base::DictValue* s = cached.FindDict("settings")) {
    if (const std::string* eng = s->FindString("searchEngine");
        eng && !eng->empty()) {
      return *eng;
    }
  }
  return default_engine;
}

bool IsInternalOrExtensionDownload(const download::DownloadItem* item) {
  if (!item) {
    return true;
  }
  if (item->IsTransient() || item->IsTemporary() ||
      item->GetDownloadSource() ==
          download::DownloadSource::EXTENSION_INSTALLER) {
    return true;
  }
  const base::FilePath target = item->GetTargetFilePath();
  const base::FilePath forced = item->GetForcedFilePath();
  const base::FilePath report_name = item->GetFileNameToReportUser();
  if (target.MatchesExtension(FILE_PATH_LITERAL(".crx")) ||
      forced.MatchesExtension(FILE_PATH_LITERAL(".crx")) ||
      report_name.MatchesExtension(FILE_PATH_LITERAL(".crx"))) {
    return true;
  }
  const std::string url_path = base::ToLowerASCII(item->GetURL().path());
  if (base::EndsWith(url_path, ".crx")) {
    return true;
  }
  if (base::EqualsCaseInsensitiveASCII(item->GetMimeType(),
                                       "application/x-chrome-extension")) {
    return true;
  }
  return false;
}

#if BUILDFLAG(ENABLE_TOR)
int ParseSocksPortFromProxyUri(const std::string& uri) {
  if (uri.empty()) return 0;
  size_t colon = uri.rfind(':');
  if (colon == std::string::npos || colon + 1 >= uri.size()) return 0;
  size_t end = uri.find_first_not_of("0123456789", colon + 1);
  std::string digits = uri.substr(colon + 1, end == std::string::npos
                                                 ? std::string::npos
                                                 : end - (colon + 1));
  int port = 0;
  return base::StringToInt(digits, &port) ? port : 0;
}
#endif

base::DictValue BuildTorStatusSnapshot(bool is_tor) {
  base::DictValue ts;
  if (!is_tor) {
    ts.Set("state", "idle");
    ts.Set("installed", true);
    ts.Set("socksPort", 0);
    ts.Set("bootstrapProgress", 0);
    return ts;
  }
#if BUILDFLAG(ENABLE_TOR)
  auto* factory = TorLauncherFactory::GetInstance();
  bool connected = factory && factory->IsTorConnected();
  int64_t pid = factory ? factory->GetTorPid() : -1;
  std::string version = factory ? factory->GetTorVersion() : "";
  std::string proxy_uri = factory ? factory->GetTorProxyURI() : "";
  int port = ParseSocksPortFromProxyUri(proxy_uri);
  bool has_executable =
      g_brave_browser_process &&
      g_brave_browser_process->tor_client_updater() &&
      !g_brave_browser_process->tor_client_updater()->executable().empty();
  ts.Set("installed", connected || pid > 0 || !version.empty() || has_executable);
  ts.Set("pid", static_cast<int>(pid));
  ts.Set("socksPort", port > 0 ? port : 9050);
  ts.Set("version", version);
  ts.Set("bundleVersion", version.empty() ? "16.0.1" : version);
  if (connected) {
    ts.Set("state", "ready");
    ts.Set("bootstrapProgress", 100);
  } else if (pid > 0) {
    ts.Set("state", "connecting");
    ts.Set("bootstrapProgress", 55);
  } else {
    ts.Set("state", "idle");
    ts.Set("bootstrapProgress", 0);
  }
#else
  ts.Set("state", "error");
  ts.Set("installed", false);
  ts.Set("error", "Tor support is disabled in this build");
#endif
  return ts;
}

bool ParseHexOrRgbColor(const std::string& raw, SkColor* out) {
  std::string s(base::TrimWhitespaceASCII(raw, base::TRIM_ALL));
  if (s.empty()) {
    return false;
  }
  if (s == "dark") {
    *out = SkColorSetRGB(0x16, 0x16, 0x1b);
    return true;
  }
  if (s == "light") {
    *out = SkColorSetRGB(0xea, 0xeb, 0xf2);
    return true;
  }
  if (s[0] == '#' && (s.size() == 7 || s.size() == 9)) {
    uint32_t val = 0;
    if (base::HexStringToUInt(s.substr(1), &val)) {
      if (s.size() == 7) {
        *out = SkColorSetARGB(0xFF, (val >> 16) & 0xFF, (val >> 8) & 0xFF,
                              val & 0xFF);
      } else {
        *out = SkColorSetARGB(val & 0xFF, (val >> 24) & 0xFF,
                              (val >> 16) & 0xFF, (val >> 8) & 0xFF);
      }
      return true;
    }
  }
  if (base::StartsWith(s, "rgb(") && s.back() == ')') {
    std::string inner = s.substr(4, s.size() - 5);
    std::vector<std::string> parts = base::SplitString(
        inner, ",", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY);
    if (parts.size() >= 3) {
      int r = 0, g = 0, b = 0;
      if (base::StringToInt(parts[0], &r) && base::StringToInt(parts[1], &g) &&
          base::StringToInt(parts[2], &b)) {
        *out = SkColorSetRGB(std::clamp(r, 0, 255), std::clamp(g, 0, 255),
                             std::clamp(b, 0, 255));
        return true;
      }
    }
  }
  return false;
}

bool IsOmniContainerType(const base::DictValue* d) {
  if (!d) return false;
  const std::string* t = d->FindString("type");
  if (!t) return d->FindList("children") != nullptr;
  return *t == "folder" || *t == "live_folder" || *t == "split";
}

bool OmniListContainsId(const base::ListValue& nodes, const std::string& id) {
  if (id.empty()) return false;
  for (const base::Value& v : nodes) {
    const base::DictValue* d = v.GetIfDict();
    if (!d) continue;
    const std::string* item_id = d->FindString("id");
    if (item_id && *item_id == id) return true;
    if (const base::ListValue* ch = d->FindList("children")) {
      if (OmniListContainsId(*ch, id)) return true;
    }
  }
  return false;
}

const base::DictValue* FindOmniNodeConst(const base::ListValue& nodes,
                                         const std::string& id) {
  if (id.empty()) return nullptr;
  for (const base::Value& v : nodes) {
    const base::DictValue* d = v.GetIfDict();
    if (!d) continue;
    const std::string* item_id = d->FindString("id");
    if (item_id && *item_id == id) return d;
    if (const base::ListValue* ch = d->FindList("children")) {
      if (const base::DictValue* nested = FindOmniNodeConst(*ch, id)) {
        return nested;
      }
    }
  }
  return nullptr;
}

bool IsOmniNodeInSubtree(const base::ListValue& nodes,
                         const std::string& ancestor_id,
                         const std::string& target_id) {
  if (ancestor_id.empty() || target_id.empty()) return false;
  if (ancestor_id == target_id) return true;
  const base::DictValue* anc = FindOmniNodeConst(nodes, ancestor_id);
  if (!anc) return false;
  const base::ListValue* ch = anc->FindList("children");
  return ch ? OmniListContainsId(*ch, target_id) : false;
}

base::DictValue* FindOmniFolderMutable(base::ListValue& nodes,
                                       const std::string& folder_id) {
  if (folder_id.empty()) return nullptr;
  for (base::Value& v : nodes) {
    base::DictValue* d = v.GetIfDict();
    if (!d) continue;
    const std::string* t = d->FindString("type");
    const std::string* item_id = d->FindString("id");
    const bool is_folder =
        (t && (*t == "folder" || *t == "live_folder")) ||
        d->FindList("children") != nullptr;
    if (is_folder && item_id && *item_id == folder_id) {
      return d;
    }
    if (base::ListValue* ch = d->FindList("children")) {
      if (base::DictValue* nested = FindOmniFolderMutable(*ch, folder_id)) {
        return nested;
      }
    }
  }
  return nullptr;
}

std::optional<base::Value> RemoveOmniNodeById(base::ListValue& nodes,
                                              const std::string& id) {
  if (id.empty()) return std::nullopt;
  for (size_t i = 0; i < nodes.size(); ++i) {
    base::DictValue* d = nodes[i].GetIfDict();
    if (!d) continue;
    const std::string* item_id = d->FindString("id");
    if (item_id && *item_id == id) {
      base::Value moved = std::move(nodes[i]);
      nodes.erase(nodes.begin() + i);
      return moved;
    }
    if (base::ListValue* ch = d->FindList("children")) {
      if (auto nested = RemoveOmniNodeById(*ch, id)) {
        return nested;
      }
    }
  }
  return std::nullopt;
}

int FindOmniDirectChildIndexById(const base::ListValue& nodes,
                                 const std::string& id) {
  if (id.empty()) return -1;
  for (size_t i = 0; i < nodes.size(); ++i) {
    const base::DictValue* d = nodes[i].GetIfDict();
    const std::string* item_id = d ? d->FindString("id") : nullptr;
    if (item_id && *item_id == id) {
      return static_cast<int>(i);
    }
  }
  return -1;
}

void NormalizeOmniNodeForSection(base::Value& val, bool to_pinned) {
  base::DictValue* d = val.GetIfDict();
  if (!d) return;
  if (IsOmniContainerType(d)) return;
  const std::string* title = d->FindString("title");
  const std::string* pinned_title = d->FindString("pinnedTitle");
  const std::string* url = d->FindString("url");
  const std::string* pinned_url = d->FindString("pinnedUrl");
  if (to_pinned) {
    d->Set("type", "tab");
    if (!pinned_title && title) d->Set("pinnedTitle", *title);
    if (!title && pinned_title) d->Set("title", *pinned_title);
    if (!pinned_url && url) d->Set("pinnedUrl", *url);
    if (!url && pinned_url) d->Set("url", *pinned_url);
  } else {
    d->Remove("type");
    if (pinned_title && !pinned_title->empty()) {
      d->Set("title", *pinned_title);
    }
    if (pinned_url && !pinned_url->empty() && (!url || url->empty())) {
      d->Set("url", *pinned_url);
    }
  }
}

}  // namespace

// WebView subclass preserving Chromium WebView internals while capturing
// -webkit-app-region: drag rectangles and routing link opens to real tabs.
class OmniShellWebView : public views::WebView {
  METADATA_HEADER(OmniShellWebView, views::WebView)

 public:
  OmniShellWebView(content::BrowserContext* browser_context,
                   base::WeakPtr<OmniShellController> controller)
      : views::WebView(browser_context), controller_(std::move(controller)) {}
  ~OmniShellWebView() override = default;

  void DetachController() { controller_.reset(); }

  // content::WebContentsDelegate:
  void DraggableRegionsChanged(
      const std::vector<blink::mojom::DraggableRegionPtr>& regions,
      content::WebContents* contents) override {
    if (controller_) {
      controller_->UpdateDraggableRegion(
          gfx::DraggableRegionsToSkRegion(regions));
    }
  }

  content::KeyboardEventProcessingResult PreHandleKeyboardEvent(
      content::WebContents* source,
      const input::NativeWebKeyboardEvent& event) override {
    if (controller_ && controller_->MaybeHandleKeyboardEvent(event)) {
      return content::KeyboardEventProcessingResult::HANDLED;
    }
    return views::WebView::PreHandleKeyboardEvent(source, event);
  }

  bool HandleKeyboardEvent(content::WebContents* source,
                           const input::NativeWebKeyboardEvent& event) override {
    if (unhandled_keyboard_event_handler_.HandleKeyboardEvent(
            event, GetFocusManager())) {
      return true;
    }
    if (HandleSyntheticCmdEditShortcutIfNeeded(source, event)) {
      return true;
    }
    return views::WebView::HandleKeyboardEvent(source, event);
  }

  content::WebContents* OpenURLFromTab(
      content::WebContents* source,
      const content::OpenURLParams& params,
      base::OnceCallback<void(content::NavigationHandle&)>
          navigation_handle_callback) override {
    if (params.url.SchemeIs("chrome") &&
        params.url.host() == kOmniShellHost) {
      return views::WebView::OpenURLFromTab(
          source, params, std::move(navigation_handle_callback));
    }
    if (controller_ && params.url.is_valid()) {
      controller_->OpenUrlFromShell(
          params.url,
          params.disposition == WindowOpenDisposition::NEW_BACKGROUND_TAB);
    }
    return nullptr;
  }

  content::WebContents* AddNewContents(
      content::WebContents* source,
      std::unique_ptr<content::WebContents> new_contents,
      const GURL& target_url,
      WindowOpenDisposition disposition,
      const blink::mojom::WindowFeatures& window_features,
      bool user_gesture,
      bool* was_blocked) override {
    if (controller_ && target_url.is_valid()) {
      controller_->OpenUrlFromShell(target_url, false);
    }
    return nullptr;
  }

  bool HandleContextMenu(content::RenderFrameHost& render_frame_host,
                         const content::ContextMenuParams& params) override {
    if (!params.is_editable) {
      return true;
    }
    return views::WebView::HandleContextMenu(render_frame_host, params);
  }

 private:
  base::WeakPtr<OmniShellController> controller_;
  views::UnhandledKeyboardEventHandler unhandled_keyboard_event_handler_;
};

BEGIN_METADATA(OmniShellWebView)
END_METADATA

class OmniPeekWebView : public views::WebView {
  METADATA_HEADER(OmniPeekWebView, views::WebView)

 public:
  OmniPeekWebView(content::BrowserContext* browser_context,
                  base::WeakPtr<OmniShellController> controller)
      : views::WebView(browser_context), controller_(std::move(controller)) {}
  ~OmniPeekWebView() override = default;

  void DetachController() { controller_.reset(); }

  bool has_web_contents() const { return has_web_contents_; }

  void LoadPeekUrl(const GURL& url) {
    has_web_contents_ = true;
    if (content::WebContents* wc = GetWebContents(url)) {
      OmniTabHelper::CreateForWebContents(wc);
      OmniTabHelper::FromWebContents(wc)->SetOmniTabId("peek_active");
    }
    LoadInitialURL(url);
  }

  // content::WebContentsObserver:
  void DidFinishNavigation(
      content::NavigationHandle* navigation_handle) override {
    if (!controller_ || !navigation_handle ||
        !navigation_handle->IsInPrimaryMainFrame() ||
        !navigation_handle->HasCommitted()) {
      return;
    }
    content::WebContents* wc = GetWebContents();
    if (!wc) {
      return;
    }
    has_web_contents_ = true;
    OmniTabHelper::CreateForWebContents(wc);
    if (auto* helper = OmniTabHelper::FromWebContents(wc);
        helper && helper->omni_tab_id().empty()) {
      helper->SetOmniTabId("peek_active");
    }
    base::DictValue evt;
    evt.Set("type", "peek-navigated");
    evt.Set("url", wc->GetVisibleURL().spec());
    evt.Set("title", base::UTF16ToUTF8(wc->GetTitle()));
    evt.Set("canGoBack", wc->GetController().CanGoBack());
    evt.Set("canGoForward", wc->GetController().CanGoForward());
    controller_->DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
  }

  // content::WebContentsDelegate:
  content::KeyboardEventProcessingResult PreHandleKeyboardEvent(
      content::WebContents* source,
      const input::NativeWebKeyboardEvent& event) override {
    if (event.GetType() == blink::WebInputEvent::Type::kRawKeyDown &&
        controller_) {
      const int mods = event.GetModifiers();
      const bool cmd = (mods & blink::WebInputEvent::kMetaKey) != 0;
      const bool ctrl = (mods & blink::WebInputEvent::kControlKey) != 0;
      const bool shift = (mods & blink::WebInputEvent::kShiftKey) != 0;
      const bool alt = (mods & blink::WebInputEvent::kAltKey) != 0;
      const int key = event.windows_key_code;
      if (!cmd && !ctrl && !shift && !alt && key == ui::VKEY_ESCAPE) {
        controller_->SendOmniCommand("escape-pressed");
        return content::KeyboardEventProcessingResult::HANDLED;
      }
      if (cmd && !ctrl && !shift && !alt) {
        if (key == ui::VKEY_W) {
          controller_->SendOmniCommand("escape-pressed");
          return content::KeyboardEventProcessingResult::HANDLED;
        }
        if (key == ui::VKEY_L) {
          controller_->SendOmniCommand("command-bar-url");
          return content::KeyboardEventProcessingResult::HANDLED;
        }
        if (key == ui::VKEY_J && source) {
          OmniTabHelper::CreateForWebContents(source);
          OmniTabHelper::FromWebContents(source)->TriggerInlineWrite();
          return content::KeyboardEventProcessingResult::HANDLED;
        }
        if (key == ui::VKEY_OEM_PLUS || key == ui::VKEY_OEM_MINUS ||
            key == ui::VKEY_0) {
          if (source) {
            zoom::PageZoom::Zoom(
                source,
                key == ui::VKEY_OEM_PLUS
                    ? content::PAGE_ZOOM_IN
                    : (key == ui::VKEY_OEM_MINUS ? content::PAGE_ZOOM_OUT
                                                 : content::PAGE_ZOOM_RESET));
            controller_->EmitZoomChangedEvent(source, "peek_active");
            return content::KeyboardEventProcessingResult::HANDLED;
          }
        }
      }
    }
    return views::WebView::PreHandleKeyboardEvent(source, event);
  }

  bool HandleKeyboardEvent(content::WebContents* source,
                           const input::NativeWebKeyboardEvent& event) override {
    if (unhandled_keyboard_event_handler_.HandleKeyboardEvent(
            event, GetFocusManager())) {
      return true;
    }
    if (HandleSyntheticCmdEditShortcutIfNeeded(source, event)) {
      return true;
    }
    return views::WebView::HandleKeyboardEvent(source, event);
  }

  content::WebContents* OpenURLFromTab(
      content::WebContents* source,
      const content::OpenURLParams& params,
      base::OnceCallback<void(content::NavigationHandle&)>
          navigation_handle_callback) override {
    if (params.disposition == WindowOpenDisposition::NEW_BACKGROUND_TAB ||
        params.disposition == WindowOpenDisposition::NEW_FOREGROUND_TAB) {
      if (controller_ && params.url.is_valid()) {
        controller_->OpenUrlFromShell(
            params.url,
            params.disposition == WindowOpenDisposition::NEW_BACKGROUND_TAB);
      }
      return nullptr;
    }
    return views::WebView::OpenURLFromTab(
        source, params, std::move(navigation_handle_callback));
  }

  content::WebContents* AddNewContents(
      content::WebContents* source,
      std::unique_ptr<content::WebContents> new_contents,
      const GURL& target_url,
      WindowOpenDisposition disposition,
      const blink::mojom::WindowFeatures& window_features,
      bool user_gesture,
      bool* was_blocked) override {
    if (controller_ && target_url.is_valid()) {
      controller_->OpenUrlFromShell(target_url, false);
    }
    return nullptr;
  }

 private:
  base::WeakPtr<OmniShellController> controller_;
  bool has_web_contents_ = false;
  views::UnhandledKeyboardEventHandler unhandled_keyboard_event_handler_;
};

BEGIN_METADATA(OmniPeekWebView)
END_METADATA

class OmniSplitPaneWebView : public views::WebView {
  METADATA_HEADER(OmniSplitPaneWebView, views::WebView)

 public:
  OmniSplitPaneWebView(content::BrowserContext* browser_context,
                       base::WeakPtr<OmniShellController> controller)
      : views::WebView(browser_context), controller_(std::move(controller)) {
    SetFastResize(true);
  }
  ~OmniSplitPaneWebView() override = default;

  void DetachController() { controller_.reset(); }

  void SetOmniTabId(const std::string& tab_id) { omni_tab_id_ = tab_id; }
  const std::string& omni_tab_id() const { return omni_tab_id_; }

  void SetRadiiIfAttached(const gfx::RoundedCornersF& radii) {
    if (holder() && holder()->native_view()) {
      holder()->SetNativeViewCornerRadii(radii);
    }
  }

  // content::WebContentsObserver:
  void OnWebContentsFocused(
      content::RenderWidgetHost* render_widget_host) override {
    if (controller_ && !omni_tab_id_.empty()) {
      controller_->OnSplitPaneWebViewFocused(omni_tab_id_);
    }
  }

  content::KeyboardEventProcessingResult PreHandleKeyboardEvent(
      content::WebContents* source,
      const input::NativeWebKeyboardEvent& event) override {
    if (controller_ && controller_->MaybeHandleKeyboardEvent(event)) {
      return content::KeyboardEventProcessingResult::HANDLED;
    }
    return views::WebView::PreHandleKeyboardEvent(source, event);
  }

  bool HandleKeyboardEvent(content::WebContents* source,
                           const input::NativeWebKeyboardEvent& event) override {
    if (unhandled_keyboard_event_handler_.HandleKeyboardEvent(
            event, GetFocusManager())) {
      return true;
    }
    if (HandleSyntheticCmdEditShortcutIfNeeded(source, event)) {
      return true;
    }
    return views::WebView::HandleKeyboardEvent(source, event);
  }

 private:
  base::WeakPtr<OmniShellController> controller_;
  std::string omni_tab_id_;
  views::UnhandledKeyboardEventHandler unhandled_keyboard_event_handler_;
};

BEGIN_METADATA(OmniSplitPaneWebView)
END_METADATA

OmniShellController::SplitPaneLayoutItem::SplitPaneLayoutItem() = default;
OmniShellController::SplitPaneLayoutItem::~SplitPaneLayoutItem() = default;
OmniShellController::SplitPaneLayoutItem::SplitPaneLayoutItem(
    const SplitPaneLayoutItem&) = default;
OmniShellController::SplitPaneLayoutItem&
OmniShellController::SplitPaneLayoutItem::operator=(
    const SplitPaneLayoutItem&) = default;
OmniShellController::SplitPaneLayoutItem::SplitPaneLayoutItem(
    SplitPaneLayoutItem&&) = default;
OmniShellController::SplitPaneLayoutItem&
OmniShellController::SplitPaneLayoutItem::operator=(SplitPaneLayoutItem&&) =
    default;

OmniShellController::OmniShellController(BrowserView* browser_view)
    : browser_view_(browser_view) {
  active_ = browser_view_ && browser_view_->browser() &&
            browser_view_->browser()->GetType() ==
                BrowserWindowInterface::Type::TYPE_NORMAL;
  window_id_ =
      "win_" + base::Uuid::GenerateRandomV4().AsLowercaseString().substr(0, 8);
  if (active_) {
    Profile* profile = browser_view_->browser()->GetProfile();
    if (profile->IsTor()) {
      shell_mode_ = ShellMode::kTor;
      GURL& pending_tor = GetPendingTorUrl();
      if (pending_tor.is_valid()) {
        initial_url_ = pending_tor;
        pending_tor = GURL();
      }
    } else if (profile->IsOffTheRecord()) {
      shell_mode_ = ShellMode::kPrivate;
      GURL& pending_priv = GetPendingPrivateUrl();
      if (pending_priv.is_valid()) {
        initial_url_ = pending_priv;
        pending_priv = GURL();
      }
    } else {
      PendingShellLaunch& pending = GetPendingRegularLaunch();
      if (pending.mode != ShellMode::kMain) {
        shell_mode_ = pending.mode;
        initial_url_ = pending.initial_url;
        workspace_space_id_ = pending.space_id;
        pending = PendingShellLaunch{};
      } else {
        shell_mode_ = ShellMode::kMain;
      }
    }
  }
}

OmniShellController::~OmniShellController() {
  Shutdown();
}

void OmniShellController::Initialize() {
  if (!active_ || initialized_ || !browser_view_ || !browser_view_->browser()) {
    return;
  }
  initialized_ = true;

  // Seed initial geometry from persisted Omni user state so frame 0 matches.
  base::DictValue cached =
      OmniStateStore::GetInstance()->GetCachedStateSnapshot();
  optimizer_mode_ = cached.FindString("optimizerMode")
                        ? *cached.FindString("optimizerMode")
                        : "balanced";
  if (shell_mode_ == ShellMode::kMain) {
    if (!cached.empty()) {
      sidebar_hidden_ = cached.FindBool("sidebarHidden").value_or(false);
      sidebar_width_ =
          std::clamp(cached.FindInt("sidebarWidth").value_or(260), 210, 420);
      sidebar_offset_ = sidebar_hidden_ ? 8 : (sidebar_width_ + 8);
    }
  } else if (shell_mode_ == ShellMode::kLittleArc) {
    sidebar_hidden_ = true;
    sidebar_offset_ = 0;
    top_inset_ = 46;
    has_explicit_stage_bounds_ = false;
  } else {
    sidebar_hidden_ = false;
    sidebar_width_ = 244;
    sidebar_offset_ = 252;
    top_inset_ = 8;
    has_explicit_stage_bounds_ = false;
    if (shell_mode_ == ShellMode::kWorkspace && workspace_space_id_.empty()) {
      const std::string* act_sp = cached.FindString("activeSpaceId");
      if (act_sp) {
        workspace_space_id_ = *act_sp;
      }
    }
  }

  browser_view_->SetBackground(
      views::CreateSolidBackground(SkColorSetRGB(0x16, 0x16, 0x1b)));

  Profile* profile = browser_view_->browser()->GetProfile();

  auto shell_view = std::make_unique<OmniShellWebView>(
      profile, weak_factory_.GetWeakPtr());
  omni_shell_web_view_ = shell_view.get();
  omni_shell_web_view_->SetPaintToLayer();
  omni_shell_web_view_->layer()->SetFillsBoundsOpaquely(false);
  browser_view_->AddChildView(std::move(shell_view));

  content::WebContents* shell_wc = omni_shell_web_view_->GetWebContents();
  if (shell_wc) {
    shell_wc->SetPageBaseBackgroundColor(SK_ColorTRANSPARENT);
    shell_wc->SetSupportsDraggableRegions(true);
    OmniShellHostAttachment::Attach(shell_wc, weak_factory_.GetWeakPtr());
  }

  auto peek_view =
      std::make_unique<OmniPeekWebView>(profile, weak_factory_.GetWeakPtr());
  peek_web_view_ = peek_view.get();
  peek_web_view_->SetVisible(false);
  peek_web_view_->SetPaintToLayer();
  peek_web_view_->layer()->SetRoundedCornerRadius(gfx::RoundedCornersF(12.f));
  browser_view_->AddChildView(std::move(peek_view));

  std::string url;
  switch (shell_mode_) {
    case ShellMode::kTor:
      url = std::string(kOmniPrivateURL) + "?shellLayer=top&mode=tor";
      if (initial_url_.is_valid()) {
        url += "&initialUrl=" +
               base::EscapeQueryParamValue(initial_url_.spec(), true);
      }
      break;
    case ShellMode::kPrivate:
      url = std::string(kOmniPrivateURL) + "?shellLayer=top&mode=private";
      if (initial_url_.is_valid()) {
        url += "&initialUrl=" +
               base::EscapeQueryParamValue(initial_url_.spec(), true);
      }
      break;
    case ShellMode::kWorkspace:
      url = std::string(kOmniWorkspaceURL) + "?shellLayer=top";
      break;
    case ShellMode::kLittleArc: {
      GURL target = initial_url_.is_valid()
                        ? initial_url_
                        : GURL("https://www.google.com");
      url = std::string(kOmniShellURL) + "?shellLayer=top&mode=little-arc&url=" +
            base::EscapeQueryParamValue(target.spec(), true);
      break;
    }
    case ShellMode::kMain:
    default:
      url = std::string(kOmniShellURL) + "?shellLayer=top";
      break;
  }
  omni_shell_web_view_->LoadInitialURL(GURL(url));

  // Track initial startup tab(s) and observe live TabStripModel changes.
  if (TabStripModel* tsm = browser_view_->browser()->GetTabStripModel()) {
    if (observed_tab_strip_model_ != tsm) {
      if (observed_tab_strip_model_) {
        observed_tab_strip_model_->RemoveObserver(this);
      }
      observed_tab_strip_model_ = tsm;
      observed_tab_strip_model_->AddObserver(this);
    }
    if (tsm->empty() && shell_mode_ != ShellMode::kMain) {
      // Defer initial tab creation until after Browser::Browser finishes
      // assigning window_; calling AddAndReturnTabAt synchronously inside
      // AddedToWidget() triggers NavigateImpl while browser->window() is null.
      base::SingleThreadTaskRunner::GetCurrentDefault()->PostTask(
          FROM_HERE,
          base::BindOnce(&OmniShellController::EnsureAuxiliaryInitialTab,
                         weak_factory_.GetWeakPtr()));
    } else {
      for (int i = 0; i < tsm->count(); ++i) {
        if (content::WebContents* wc = tsm->GetWebContentsAt(i)) {
          OmniTabHelper::CreateForWebContents(wc);
          if (shell_mode_ == ShellMode::kMain) {
            unclaimed_startup_tabs_.push_back(wc->GetWeakPtr());
          } else {
            std::string tab_id =
                shell_mode_ == ShellMode::kLittleArc
                    ? "little_arc"
                    : ("tab_" + base::NumberToString(next_aux_tab_seq_++));
            OmniTabHelper::FromWebContents(wc)->SetOmniTabId(tab_id);
            if (initial_url_.is_valid() && i == 0) {
              wc->GetController().LoadURL(initial_url_, content::Referrer(),
                                          ui::PAGE_TRANSITION_TYPED,
                                          std::string());
            }
          }
        }
      }
    }
  }

  if (shell_mode_ == ShellMode::kMain) {
    badging::BadgeManager::SetRawTabBadgeCallback(
        base::BindRepeating(&HandleRawAppBadgeUpdate));
    if (profile) {
      if (auto* nds = NotificationDisplayServiceFactory::GetForProfile(profile)) {
        if (!notification_observation_.IsObservingSource(nds)) {
          notification_observation_.Reset();
          notification_observation_.Observe(nds);
        }
      }
      if (content::DownloadManager* dm = profile->GetDownloadManager()) {
        content::DownloadManager::DownloadVector existing;
        dm->GetAllDownloads(&existing);
        for (download::DownloadItem* item : existing) {
          if (!item || IsInternalOrExtensionDownload(item)) {
            continue;
          }
          if (item->GetState() == download::DownloadItem::IN_PROGRESS) {
            active_download_ids_.insert(item->GetId());
          } else {
            completed_download_ids_.insert(item->GetId());
          }
        }
        download_notifier_ =
            std::make_unique<download::AllDownloadItemNotifier>(dm, this);
      }
    }
  }

  LayoutViews();
  if (shell_mode_ == ShellMode::kTor) {
    PushTorBootstrapPoll();
    tor_status_poll_timer_.Start(FROM_HERE, base::Milliseconds(750), this,
                                 &OmniShellController::PushTorBootstrapPoll);
  }
}

GURL OmniShellController::DefaultAuxiliaryUrl() const {
  switch (shell_mode_) {
    case ShellMode::kLittleArc:
      return GURL("https://www.google.com");
    case ShellMode::kWorkspace:
      return GURL(kOmniStartURL);
    case ShellMode::kTor:
      return GURL(std::string(kOmniStartURL) + "?mode=tor");
    case ShellMode::kPrivate:
      return GURL(std::string(kOmniStartURL) + "?mode=private");
    case ShellMode::kMain:
    default:
      return GURL(kOmniStartURL);
  }
}

void OmniShellController::EnsureAuxiliaryInitialTab() {
  if (!active_ || !initialized_ || !browser_view_ ||
      !browser_view_->browser() || shell_mode_ == ShellMode::kMain) {
    return;
  }
  TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
  if (!tsm) {
    return;
  }
  const bool use_default_hub =
      !initial_url_.is_valid() || initial_url_.IsAboutBlank() ||
      ((shell_mode_ == ShellMode::kPrivate || shell_mode_ == ShellMode::kTor) &&
       initial_url_ == GURL(kOmniStartURL));
  GURL default_aux_url = use_default_hub ? DefaultAuxiliaryUrl() : initial_url_;
  std::string tab_id =
      shell_mode_ == ShellMode::kLittleArc
          ? "little_arc"
          : ("tab_" + base::NumberToString(next_aux_tab_seq_++));
  if (tsm->empty()) {
    creating_omni_tab_ = true;
    content::WebContents* wc = chrome::AddAndReturnTabAt(
        browser_view_->browser(), default_aux_url, -1, true);
    creating_omni_tab_ = false;
    if (wc) {
      OmniTabHelper::CreateForWebContents(wc);
      OmniTabHelper::FromWebContents(wc)->SetOmniTabId(tab_id);
    }
  } else if (content::WebContents* wc = tsm->GetWebContentsAt(0)) {
    OmniTabHelper::CreateForWebContents(wc);
    if (OmniTabHelper::FromWebContents(wc)->omni_tab_id().empty()) {
      OmniTabHelper::FromWebContents(wc)->SetOmniTabId(tab_id);
    }
    if (default_aux_url.is_valid() &&
        wc->GetVisibleURL() != default_aux_url) {
      wc->GetController().LoadURL(default_aux_url, content::Referrer(),
                                  ui::PAGE_TRANSITION_TYPED, std::string());
    }
  }
  PushAuxiliaryState();
  UpdateZOrder();
  if (!overlay_active_ && !aux_find_bar_open_) {
    if (content::WebContents* active_wc = tsm->GetActiveWebContents()) {
      active_wc->Focus();
    }
  }
}

void OmniShellController::Shutdown() {
  weak_factory_.InvalidateWeakPtrs();
  toast_timer_.Stop();
  preview_hover_timer_.Stop();
  pending_preview_url_ = GURL();
  pending_preview_tab_id_.clear();
  shift_preview_visible_ = false;
  top_edge_watchdog_timer_.Stop();
  shell_overlay_watchdog_timer_.Stop();
  tor_status_poll_timer_.Stop();
  split_hover_outside_ticks_ = 0;
  floating_outside_ticks_ = 0;
  top_peek_input_focused_ = false;
  focused_split_tab_id_.clear();
  toast_label_tracker_.SetView(nullptr);
  if (toast_widget_) {
    if (!toast_widget_->IsClosed()) {
      toast_widget_->CloseNow();
    }
    toast_widget_.reset();
  }
  notification_observation_.Reset();
  download_notifier_.reset();
  active_download_ids_.clear();
  completed_download_ids_.clear();
  if (observed_tab_strip_model_) {
    observed_tab_strip_model_->RemoveObserver(this);
    observed_tab_strip_model_ = nullptr;
  }
  unclaimed_startup_tabs_.clear();
  pending_adopted_tab_id_.clear();
  DetachAllSplitPaneViews();
  for (OmniSplitPaneWebView* pane_view : split_pane_views_) {
    if (pane_view) {
      pane_view->DetachController();
    }
  }
  split_pane_views_.clear();
  secondary_split_panes_.clear();
  split_pane_rects_.clear();
  split_pane_tab_ids_.clear();
  split_gutter_rects_.clear();
  split_chrome_hover_ = false;
  split_bar_pinned_ = false;
  split_chrome_zone_.clear();
  split_hovered_pane_tab_id_.clear();
  split_dragging_ = false;
  if (peek_web_view_) {
    peek_web_view_->DetachController();
  }
  if (omni_shell_web_view_) {
    if (omni_shell_web_view_->GetWebContents()) {
      UnregisterActiveOmniShellHost(omni_shell_web_view_->GetWebContents());
    }
    omni_shell_web_view_->DetachController();
  }
  omni_shell_web_view_ = nullptr;
  peek_web_view_ = nullptr;
  browser_view_ = nullptr;
  initialized_ = false;
  active_ = false;
}

bool OmniShellController::IsPointInDraggableRegion(
    const gfx::Point& point_in_browser_view) const {
  if (!active_) {
    return false;
  }
  return draggable_region_.contains(point_in_browser_view.x(),
                                    point_in_browser_view.y());
}

void OmniShellController::UpdateDraggableRegion(const SkRegion& region) {
  draggable_region_ = region;
}

void OmniShellController::OpenUrlFromShell(const GURL& url, bool background) {
  if (!browser_view_ || !browser_view_->browser() || !url.is_valid()) {
    return;
  }
  base::DictValue payload;
  payload.Set("url", url.spec());
  payload.Set("background", background);
  SendOmniCommand("open-url-in-split", std::move(payload));
}

gfx::Rect OmniShellController::GetStageBounds(
    const gfx::Rect& client_bounds) const {
  if (has_explicit_stage_bounds_) {
    return stage_bounds_;
  }
  const int pad = fullscreen_
                      ? 0
                      : ((shell_mode_ == ShellMode::kLittleArc) ? 8 : top_inset_);
  int left = (sidebar_hidden_ || shell_mode_ == ShellMode::kLittleArc)
                 ? pad
                 : (fullscreen_ ? std::max(0, sidebar_offset_ - 8)
                                : sidebar_offset_);
  int right = std::max(left, client_bounds.width() -
                                 std::max(pad, dia_right_inset_));
  int top = (shell_mode_ == ShellMode::kLittleArc)
                ? (fullscreen_ ? 0 : top_inset_)
                : pad;
  if (aux_find_bar_open_ &&
      (shell_mode_ == ShellMode::kPrivate || shell_mode_ == ShellMode::kTor ||
       shell_mode_ == ShellMode::kWorkspace)) {
    top = std::max(top, 50);
  }
  int bottom = std::max(top, client_bounds.height() - pad);
  return gfx::Rect(left, top, std::max(0, right - left),
                   std::max(0, bottom - top));
}

void OmniShellController::LayoutViews() {
  if (!active_ || !initialized_ || !browser_view_) {
    return;
  }
  const gfx::Rect local = browser_view_->GetLocalBounds();
  if (omni_shell_web_view_) {
    if (omni_shell_web_view_->bounds() != local) {
      omni_shell_web_view_->SetBoundsRect(local);
    }
    if (!omni_shell_web_view_->GetVisible()) {
      omni_shell_web_view_->SetVisible(true);
    }
  }
  if (peek_web_view_) {
    if (peek_visible_ && !command_above_peek_ && peek_bounds_.width() > 20 &&
        peek_bounds_.height() > 20) {
      if (peek_web_view_->bounds() != peek_bounds_) {
        peek_web_view_->SetBoundsRect(peek_bounds_);
      }
      if (!peek_web_view_->GetVisible()) {
        peek_web_view_->SetVisible(true);
      }
    } else if (peek_web_view_->GetVisible()) {
      peek_web_view_->SetVisible(false);
    }
  }
  const gfx::RoundedCornersF pane_radii(
      (top_inset_ > 0 && !fullscreen_) ? 10.f : 0.f);
  for (size_t i = 0; i < split_pane_views_.size(); ++i) {
    OmniSplitPaneWebView* pane_view = split_pane_views_[i];
    if (!pane_view) continue;
    if (i < secondary_split_panes_.size() && !studio_active_ &&
        secondary_split_panes_[i].bounds.width() > 0 &&
        secondary_split_panes_[i].bounds.height() > 0 &&
        pane_view->web_contents() != nullptr) {
      if (pane_view->bounds() != secondary_split_panes_[i].bounds) {
        pane_view->SetBoundsRect(secondary_split_panes_[i].bounds);
      }
      if (!pane_view->GetVisible()) {
        pane_view->SetVisible(true);
      }
      pane_view->SetRadiiIfAttached(pane_radii);
    } else if (pane_view->GetVisible()) {
      pane_view->SetVisible(false);
    }
  }
  UpdateZOrder();
}

bool OmniShellController::IsShellWebViewFocused() const {
  if (!omni_shell_web_view_ || !browser_view_ || !browser_view_->GetWidget() ||
      browser_view_->GetWidget()->IsClosed()) {
    return false;
  }
  const views::FocusManager* fm = browser_view_->GetWidget()->GetFocusManager();
  const views::View* focused = fm ? fm->GetFocusedView() : nullptr;
  return focused &&
         (focused == omni_shell_web_view_ ||
          omni_shell_web_view_->Contains(focused));
}

void OmniShellController::FocusShellWebView() {
  if (!omni_shell_web_view_ || !browser_view_ || !browser_view_->GetWidget() ||
      browser_view_->GetWidget()->IsClosed()) {
    return;
  }
  omni_shell_web_view_->RequestFocus();
  if (content::WebContents* wc = omni_shell_web_view_->GetWebContents()) {
    wc->Focus();
  }
}

bool OmniShellController::IsPeekWebViewFocused() const {
  if (!peek_web_view_ || !browser_view_ || !browser_view_->GetWidget() ||
      browser_view_->GetWidget()->IsClosed()) {
    return false;
  }
  const views::FocusManager* fm = browser_view_->GetWidget()->GetFocusManager();
  const views::View* focused = fm ? fm->GetFocusedView() : nullptr;
  return focused &&
         (focused == peek_web_view_ || peek_web_view_->Contains(focused));
}

void OmniShellController::FocusPeekWebView() {
  if (!peek_web_view_ || !browser_view_ || !browser_view_->GetWidget() ||
      browser_view_->GetWidget()->IsClosed()) {
    return;
  }
  peek_web_view_->RequestFocus();
  if (content::WebContents* wc = peek_web_view_->GetWebContents()) {
    wc->Focus();
  }
}

void OmniShellController::FocusWebContents(content::WebContents* wc) {
  if (!wc || wc->WasDiscarded() || !browser_view_ ||
      !browser_view_->GetWidget() || browser_view_->GetWidget()->IsClosed()) {
    return;
  }
  wc->UpdateWebContentsVisibility(content::Visibility::VISIBLE);
  bool requested_view_focus = false;
  for (OmniSplitPaneWebView* pv : split_pane_views_) {
    if (pv && pv->GetVisible() && pv->web_contents() == wc) {
      pv->RequestFocus();
      requested_view_focus = true;
      break;
    }
  }
  if (!requested_view_focus && browser_view_->browser() &&
      browser_view_->browser()->GetTabStripModel() &&
      browser_view_->browser()->GetTabStripModel()->GetActiveWebContents() ==
          wc) {
    if (MultiContentsView* mcv = browser_view_->multi_contents_view()) {
      if (ContentsWebView* cwv = mcv->GetActiveContentsView()) {
        cwv->RequestFocus();
      }
    }
  }
  wc->Focus();
}

void OmniShellController::ClearSplitChromeHover(bool notify_shell) {
  const bool had = split_chrome_hover_ || !split_chrome_zone_.empty() ||
                   !split_hovered_pane_tab_id_.empty();
  split_chrome_hover_ = false;
  split_chrome_zone_.clear();
  split_hovered_pane_tab_id_.clear();
  split_hover_outside_ticks_ = 0;
  if (notify_shell && had && active_ && initialized_) {
    base::DictValue clear_split;
    clear_split.Set("active", false);
    clear_split.Set("zone", "");
    clear_split.Set("hoveredPaneTabId", "");
    SendOmniCommand("split-chrome-hover", std::move(clear_split));
  }
  StartOrStopShellOverlayWatchdog();
}

void OmniShellController::StartOrStopShellOverlayWatchdog() {
  const bool need = active_ && initialized_ &&
                    (split_chrome_hover_ ||
                     (floating_open_ && sidebar_hidden_) || split_dragging_);
  if (need) {
    if (!shell_overlay_watchdog_timer_.IsRunning()) {
      shell_overlay_watchdog_timer_.Start(
          FROM_HERE, base::Milliseconds(150), this,
          &OmniShellController::CheckShellOverlayWatchdog);
    }
  } else {
    split_hover_outside_ticks_ = 0;
    floating_outside_ticks_ = 0;
    if (shell_overlay_watchdog_timer_.IsRunning()) {
      shell_overlay_watchdog_timer_.Stop();
    }
  }
}

void OmniShellController::CheckShellOverlayWatchdog() {
  if (!active_ || !initialized_ || !browser_view_ ||
      !browser_view_->GetWidget() || browser_view_->GetWidget()->IsClosed()) {
    shell_overlay_watchdog_timer_.Stop();
    split_hover_outside_ticks_ = 0;
    floating_outside_ticks_ = 0;
    return;
  }
  if (!split_chrome_hover_ && !(floating_open_ && sidebar_hidden_) &&
      !split_dragging_) {
    shell_overlay_watchdog_timer_.Stop();
    return;
  }
  if (!browser_view_->GetWidget()->IsActive()) {
    bool changed = false;
    if (split_chrome_hover_) {
      ClearSplitChromeHover(true);
      changed = true;
    }
    if (split_dragging_) {
      split_dragging_ = false;
      changed = true;
    }
    if (floating_open_ && sidebar_hidden_ && !overlay_active_) {
      floating_open_ = false;
      changed = true;
      base::DictValue leave_payload;
      leave_payload.Set("instant", true);
      SendOmniCommand("edge-hover-leave", std::move(leave_payload));
    }
    if (changed) {
      UpdateZOrder();
    }
    StartOrStopShellOverlayWatchdog();
    return;
  }

  gfx::Point pt = display::Screen::Get()->GetCursorScreenPoint();
  views::View::ConvertPointFromScreen(browser_view_, &pt);
  bool need_z_update = false;

  if (split_chrome_hover_) {
    const bool no_split = split_pane_rects_.size() < 2;
    const bool outside_split =
        !split_dragging_ && !overlay_active_ &&
        !IsPointInSplitChromeZone(pt, /*sticky=*/true);
    if (no_split) {
      ClearSplitChromeHover(true);
      need_z_update = true;
    } else if (outside_split) {
      ++split_hover_outside_ticks_;
      if (split_hover_outside_ticks_ >= 2) {
        ClearSplitChromeHover(true);
        need_z_update = true;
      }
    } else {
      split_hover_outside_ticks_ = 0;
    }
  }

  if (floating_open_ && sidebar_hidden_ && !overlay_active_ &&
      !split_dragging_) {
    const bool outside_sidebar =
        pt.x() > sidebar_width_ + 24 || pt.x() < -8 || pt.y() < -8 ||
        pt.y() > browser_view_->height() + 8;
    if (outside_sidebar) {
      ++floating_outside_ticks_;
      if (floating_outside_ticks_ >= 2) {
        floating_open_ = false;
        floating_outside_ticks_ = 0;
        need_z_update = true;
        base::DictValue leave_payload;
        leave_payload.Set("relX", pt.x());
        leave_payload.Set("relY", pt.y());
        leave_payload.Set("instant", true);
        SendOmniCommand("edge-hover-leave", std::move(leave_payload));
      }
    } else {
      floating_outside_ticks_ = 0;
    }
  }

  if (need_z_update) {
    UpdateZOrder();
  }
  StartOrStopShellOverlayWatchdog();
}

void OmniShellController::UpdateZOrder() {
  if (!active_ || !initialized_ || !browser_view_ || !omni_shell_web_view_ ||
      !browser_view_->GetWidget() || browser_view_->GetWidget()->IsClosed()) {
    return;
  }
  MultiContentsView* mcv = browser_view_->multi_contents_view();
  if (!mcv) {
    return;
  }
  if (split_pane_rects_.size() < 2 && split_chrome_hover_) {
    split_chrome_hover_ = false;
    split_chrome_zone_.clear();
    split_hovered_pane_tab_id_.clear();
    split_hover_outside_ticks_ = 0;
  }
  const gfx::Rect effective_stage =
      has_explicit_stage_bounds_
          ? stage_bounds_
          : GetStageBounds(browser_view_->GetLocalBounds());
  const bool top_overlay = overlay_active_ || top_peek_active_ ||
                           studio_active_ || floating_open_ ||
                           split_chrome_hover_ || split_dragging_ ||
                           effective_stage.IsEmpty();
  int visible_split_count = 0;
  for (OmniSplitPaneWebView* pv : split_pane_views_) {
    if (pv && pv->GetVisible()) {
      ++visible_split_count;
    }
  }
  const int state_key = (top_overlay ? 1 : 0) |
                        ((peek_visible_ && !command_above_peek_) ? 2 : 0) |
                        (command_above_peek_ ? 4 : 0) |
                        (visible_split_count << 4);
  const bool shell_modal_active =
      (overlay_active_ && (!peek_visible_ || command_above_peek_)) ||
      studio_active_;
  const bool was_top_overlay =
      (last_z_state_ >= 0) && ((last_z_state_ & 1) != 0);
  const bool leaving_top_overlay = was_top_overlay && !top_overlay;
  const bool restore_shell_focus =
      shell_modal_active ||
      (!leaving_top_overlay && IsShellWebViewFocused());

  const std::optional<size_t> mcv_idx_before = browser_view_->GetIndexOf(mcv);
  const std::optional<size_t> shell_idx_before =
      browser_view_->GetIndexOf(omni_shell_web_view_);
  const std::optional<size_t> peek_idx_before =
      peek_web_view_ ? browser_view_->GetIndexOf(peek_web_view_) : std::nullopt;
  views::View* find_bar = browser_view_->find_bar_host_view();
  bool order_mismatch = false;
  if (mcv_idx_before.has_value() && shell_idx_before.has_value()) {
    order_mismatch = top_overlay ? (*shell_idx_before < *mcv_idx_before)
                                 : (*mcv_idx_before < *shell_idx_before);
    if (!order_mismatch) {
      for (OmniSplitPaneWebView* pv : split_pane_views_) {
        if (!pv || !pv->GetVisible()) continue;
        if (const std::optional<size_t> pv_idx =
                browser_view_->GetIndexOf(pv)) {
          if (top_overlay ? (*pv_idx > *shell_idx_before)
                          : (*pv_idx < *shell_idx_before)) {
            order_mismatch = true;
            break;
          }
        }
      }
    }
    if (!order_mismatch && peek_visible_ && peek_idx_before.has_value()) {
      if (top_overlay && !command_above_peek_) {
        order_mismatch = *peek_idx_before < *shell_idx_before;
      } else if (!top_overlay) {
        order_mismatch = *peek_idx_before < *mcv_idx_before;
      }
    }
    if (!order_mismatch && find_bar) {
      if (const std::optional<size_t> fb_idx =
              browser_view_->GetIndexOf(find_bar)) {
        if (*fb_idx < *mcv_idx_before || *fb_idx < *shell_idx_before ||
            (peek_idx_before.has_value() && *fb_idx < *peek_idx_before)) {
          order_mismatch = true;
        }
      }
    }
  }

  const gfx::RoundedCornersF desired_radii(
      (top_inset_ > 0 && !fullscreen_) ? 10.f : 0.f);
  if (!last_mcv_radii_.has_value() || *last_mcv_radii_ != desired_radii) {
    last_mcv_radii_ = desired_radii;
    mcv->SetBackgroundRadii(desired_radii);
  }
  for (OmniSplitPaneWebView* pv : split_pane_views_) {
    if (pv && pv->GetVisible()) {
      pv->SetRadiiIfAttached(desired_radii);
    }
  }

  if (state_key != last_z_state_ || order_mismatch) {
    if (top_overlay) {
      browser_view_->ReorderChildView(omni_shell_web_view_, -1);
      if (peek_web_view_ && peek_visible_ && !command_above_peek_) {
        browser_view_->ReorderChildView(peek_web_view_, -1);
      }
    } else {
      browser_view_->ReorderChildView(mcv, -1);
      for (OmniSplitPaneWebView* pv : split_pane_views_) {
        if (pv && pv->GetVisible()) {
          browser_view_->ReorderChildView(pv, -1);
        }
      }
      if (peek_web_view_ && peek_visible_) {
        browser_view_->ReorderChildView(peek_web_view_, -1);
      }
    }
    if (find_bar) {
      browser_view_->ReorderChildView(find_bar, -1);
    }
    last_z_state_ = state_key;
    if (views::Widget* widget = browser_view_->GetWidget()) {
      widget->ReorderNativeViews();
      if (restore_shell_focus) {
        FocusShellWebView();
      } else if (peek_visible_ && !command_above_peek_ && peek_web_view_) {
        FocusPeekWebView();
      } else if (leaving_top_overlay && !shell_modal_active && !peek_visible_) {
        if (content::WebContents* active_wc = GetActiveWebContents()) {
          FocusWebContents(active_wc);
        }
      }
    }
  } else if (shell_modal_active) {
    FocusShellWebView();
  }
  StartOrStopShellOverlayWatchdog();
}

void OmniShellController::OnWidgetBoundsChanged(const gfx::Rect& bounds) {
  if (!active_ || !initialized_ || !browser_view_ ||
      !browser_view_->GetWidget() || browser_view_->GetWidget()->IsClosed()) {
    return;
  }
  base::DictValue evt;
  evt.Set("width", bounds.width());
  evt.Set("height", bounds.height());
  DispatchOmniEvent("arc:window-resized", base::Value(std::move(evt)));
}

void OmniShellController::OnWidgetActivationChanged(bool active) {
  if (!active_ || !initialized_ || !browser_view_ ||
      !browser_view_->GetWidget() || browser_view_->GetWidget()->IsClosed()) {
    return;
  }
  if (!active) {
    bool changed = false;
    if (split_chrome_hover_) {
      ClearSplitChromeHover(true);
      changed = true;
    }
    if (split_dragging_) {
      split_dragging_ = false;
      changed = true;
    }
    if (top_edge_hover_ || top_peek_active_ || top_peek_input_focused_) {
      top_edge_hover_ = false;
      top_peek_active_ = false;
      top_peek_input_focused_ = false;
      top_edge_outside_ticks_ = 0;
      top_edge_watchdog_timer_.Stop();
      SendOmniCommand("top-edge-hover-leave", base::DictValue());
      changed = true;
    }
    if (floating_open_ && sidebar_hidden_ && !overlay_active_) {
      floating_open_ = false;
      base::DictValue leave_payload;
      leave_payload.Set("instant", true);
      SendOmniCommand("edge-hover-leave", std::move(leave_payload));
      changed = true;
    }
    if (changed) {
      UpdateZOrder();
    }
    StartOrStopShellOverlayWatchdog();
  }
  base::DictValue payload;
  payload.Set("focused", active);
  DispatchOmniEvent("arc:window-focus", base::Value(payload.Clone()));
  SendOmniCommand("window-focus-state", std::move(payload));
}

void OmniShellController::OnFullscreenStateChanged(bool fullscreen) {
  if (!active_ || !initialized_ || !browser_view_ ||
      !browser_view_->GetWidget() || browser_view_->GetWidget()->IsClosed()) {
    return;
  }
  fullscreen_ = fullscreen;
  browser_view_->InvalidateLayout();
  LayoutViews();
  DispatchOmniEvent("arc:fullscreen-changed", base::Value(fullscreen));
  base::DictValue payload;
  payload.Set("fullscreen", fullscreen);
  payload.Set("fullScreen", fullscreen);
  SendOmniCommand("fullscreen-state", std::move(payload));
  PushAuxiliaryState();
}

void OmniShellController::CheckTopEdgeMousePosition() {
  if (!active_ || !initialized_ || !top_edge_hover_ || !browser_view_ ||
      !browser_view_->GetWidget() || browser_view_->GetWidget()->IsClosed()) {
    top_edge_outside_ticks_ = 0;
    top_edge_watchdog_timer_.Stop();
    return;
  }
  if (overlay_active_ || top_peek_input_focused_) {
    top_edge_outside_ticks_ = 0;
    return;
  }
  gfx::Point pt = display::Screen::Get()->GetCursorScreenPoint();
  views::View::ConvertPointFromScreen(browser_view_, &pt);
  const int min_y = fullscreen_ ? -120 : -40;
  const bool outside = (pt.y() > 72 || pt.y() < min_y || pt.x() < -8 ||
                        pt.x() > browser_view_->width() + 8);
  if (!outside) {
    top_edge_outside_ticks_ = 0;
    return;
  }
  ++top_edge_outside_ticks_;
  if (top_edge_outside_ticks_ < 2) {
    return;
  }
  top_edge_hover_ = false;
  top_peek_active_ = false;
  top_peek_input_focused_ = false;
  top_edge_outside_ticks_ = 0;
  top_edge_watchdog_timer_.Stop();
  UpdateZOrder();
  base::DictValue top_payload;
  top_payload.Set("relX", pt.x());
  top_payload.Set("relY", pt.y());
  SendOmniCommand("top-edge-hover-leave", std::move(top_payload));
}

void OmniShellController::PushTorBootstrapPoll() {
  if (!active_ || !initialized_ || shell_mode_ != ShellMode::kTor) {
    tor_status_poll_timer_.Stop();
    return;
  }
  base::DictValue snapshot = BuildTorStatusSnapshot(true);
  const std::string* st = snapshot.FindString("state");
  const std::string cur =
      (st ? *st : "idle") + ":" +
      base::NumberToString(snapshot.FindInt("bootstrapProgress").value_or(0));
  if (cur != last_pushed_tor_state_) {
    last_pushed_tor_state_ = cur;
    PushAuxiliaryState();
  }
  if (st && *st == "ready") {
    tor_status_poll_timer_.Stop();
  }
}

void OmniShellController::OnWindowMouseMoved(
    const gfx::Point& point_in_browser_view) {
  if (!active_ || !initialized_ || shell_mode_ == ShellMode::kLittleArc ||
      !browser_view_ || !browser_view_->GetWidget() ||
      browser_view_->GetWidget()->IsClosed()) {
    return;
  }
  const int x = point_in_browser_view.x();
  const int y = point_in_browser_view.y();
  if (x >= -8 && x <= browser_view_->width() + 8) {
    if (!top_edge_hover_ && sidebar_hidden_ && !floating_open_ &&
        !overlay_active_ && !studio_active_ && !peek_visible_ && x > 14 &&
        x <= browser_view_->width() && y >= 0 && y <= 6) {
      if (split_chrome_hover_ && !split_dragging_) {
        split_chrome_hover_ = false;
        split_chrome_zone_.clear();
        split_hovered_pane_tab_id_.clear();
        base::DictValue clear_split;
        clear_split.Set("active", false);
        clear_split.Set("zone", "");
        clear_split.Set("hoveredPaneTabId", "");
        SendOmniCommand("split-chrome-hover", std::move(clear_split));
      }
      top_edge_hover_ = true;
      top_edge_outside_ticks_ = 0;
      base::DictValue top_payload;
      top_payload.Set("relX", x);
      top_payload.Set("relY", y);
      SendOmniCommand("top-edge-hover-enter", std::move(top_payload));
      top_edge_watchdog_timer_.Start(
          FROM_HERE, base::Milliseconds(120), this,
          &OmniShellController::CheckTopEdgeMousePosition);
    } else if (top_edge_hover_ && y <= 72) {
      top_edge_outside_ticks_ = 0;
    } else if (top_edge_hover_ && !overlay_active_ && !top_peek_input_focused_ &&
               y > 72) {
      top_edge_hover_ = false;
      top_peek_active_ = false;
      top_peek_input_focused_ = false;
      top_edge_outside_ticks_ = 0;
      top_edge_watchdog_timer_.Stop();
      UpdateZOrder();
      base::DictValue top_payload;
      top_payload.Set("relX", x);
      top_payload.Set("relY", y);
      SendOmniCommand("top-edge-hover-leave", std::move(top_payload));
    }
  }
  if (sidebar_hidden_) {
    if (!floating_open_ && !overlay_active_ && !peek_visible_ &&
        !studio_active_ && x >= 0 && x <= 12 && y >= 0 &&
        y <= browser_view_->height()) {
      base::DictValue payload;
      payload.Set("relX", x);
      payload.Set("relY", y);
      SendOmniCommand("edge-hover-enter", std::move(payload));
    } else if (floating_open_ && !overlay_active_ &&
               x > sidebar_width_ + 24) {
      base::DictValue payload;
      payload.Set("relX", x);
      payload.Set("relY", y);
      SendOmniCommand("edge-hover-leave", std::move(payload));
    }
  }
  if (split_pane_rects_.size() < 2) {
    if (split_chrome_hover_) {
      ClearSplitChromeHover(true);
      UpdateZOrder();
    }
    return;
  }
  if (shell_mode_ == ShellMode::kMain && !top_edge_hover_ && !top_peek_active_ &&
      !overlay_active_ && !studio_active_ && !peek_visible_ && !floating_open_ &&
      !split_dragging_) {
    std::string zone;
    std::string hovered_pane_id;
    const bool in_zone = IsPointInSplitChromeZone(
        point_in_browser_view, split_chrome_hover_, &zone, &hovered_pane_id);
    if (in_zone != split_chrome_hover_ || zone != split_chrome_zone_ ||
        hovered_pane_id != split_hovered_pane_tab_id_) {
      split_chrome_hover_ = in_zone;
      split_chrome_zone_ = in_zone ? zone : std::string();
      split_hovered_pane_tab_id_ = in_zone ? hovered_pane_id : std::string();
      UpdateZOrder();
      base::DictValue p;
      p.Set("active", in_zone);
      p.Set("zone", split_chrome_zone_);
      p.Set("hoveredPaneTabId", split_hovered_pane_tab_id_);
      SendOmniCommand("split-chrome-hover", std::move(p));
    }
  }
}

void OmniShellController::DetachWebContentsFromSplitPaneViews(
    content::WebContents* wc) {
  if (!wc) return;
  for (OmniSplitPaneWebView* pane_view : split_pane_views_) {
    if (pane_view && pane_view->web_contents() == wc) {
      pane_view->SetWebContents(nullptr);
      pane_view->SetOmniTabId(std::string());
      pane_view->SetVisible(false);
    }
  }
}

void OmniShellController::DetachAllSplitPaneViews() {
  for (OmniSplitPaneWebView* pane_view : split_pane_views_) {
    if (!pane_view) continue;
    if (pane_view->web_contents()) {
      pane_view->SetWebContents(nullptr);
    }
    pane_view->SetOmniTabId(std::string());
    if (pane_view->GetVisible()) {
      pane_view->SetVisible(false);
    }
  }
}

void OmniShellController::OnWebContentsPaneFocused(
    const std::string& tab_id) {
  if (!active_ || !initialized_ || syncing_viewport_ || tab_id.empty()) {
    return;
  }
  if (split_pane_rects_.size() < 2) {
    return;
  }
  const bool in_split = std::find(split_pane_tab_ids_.begin(),
                                  split_pane_tab_ids_.end(),
                                  tab_id) != split_pane_tab_ids_.end();
  if (!in_split) {
    return;
  }
  if (focused_split_tab_id_ != tab_id) {
    focused_split_tab_id_ = tab_id;
    base::DictValue p;
    p.Set("tabId", tab_id);
    SendOmniCommand("focus-split-pane", std::move(p));
  }
}

void OmniShellController::OnSplitPaneWebViewFocused(const std::string& tab_id) {
  OnWebContentsPaneFocused(tab_id);
}

bool OmniShellController::IsPointInSplitChromeZone(
    const gfx::Point& pt,
    bool sticky,
    std::string* out_zone,
    std::string* out_hovered_pane_id) const {
  if (out_zone) out_zone->clear();
  if (out_hovered_pane_id) out_hovered_pane_id->clear();
  if (split_pane_rects_.size() < 2) {
    return false;
  }
  const int gutter_pad = sticky ? 12 : 6;
  for (const gfx::Rect& gr : split_gutter_rects_) {
    gfx::Rect inflated = gr;
    inflated.Inset(-gutter_pad);
    if (inflated.Contains(pt)) {
      if (out_zone) *out_zone = "gutter";
      return true;
    }
  }
  gfx::Rect union_rect;
  for (const gfx::Rect& pr : split_pane_rects_) {
    union_rect.Union(pr);
  }
  if (!split_bar_pinned_ && !union_rect.IsEmpty()) {
    const int center_x = union_rect.x() + union_rect.width() / 2;
    const int half_w = std::min(union_rect.width() / 2, 380);
    const int dock_top = union_rect.bottom() - (sticky ? 58 : 16);
    const int dock_bottom = union_rect.bottom() + 10;
    const bool in_horiz =
        sticky ? (std::abs(pt.x() - center_x) <= half_w)
               : (pt.x() >= union_rect.x() + 12 &&
                  pt.x() <= union_rect.right() - 12);
    if (in_horiz && pt.y() >= dock_top && pt.y() <= dock_bottom) {
      if (out_zone) *out_zone = "dock";
      return true;
    }
  }
  if (!top_edge_hover_ && !top_peek_active_) {
    for (size_t i = 0; i < split_pane_rects_.size(); ++i) {
      const gfx::Rect& pr = split_pane_rects_[i];
      const int corner_w = std::min(pr.width() / 2, sticky ? 186 : 96);
      const int corner_h = sticky ? 32 : 12;
      if (pt.x() >= pr.right() - corner_w && pt.x() <= pr.right() + 4 &&
          pt.y() >= pr.y() - 4 && pt.y() <= pr.y() + corner_h) {
        if (out_zone) *out_zone = "pane-header";
        if (out_hovered_pane_id) {
          *out_hovered_pane_id = i < split_pane_tab_ids_.size()
                                     ? split_pane_tab_ids_[i]
                                     : std::string();
        }
        return true;
      }
    }
  }
  return false;
}

bool OmniShellController::MaybeHandleBrowserCommand(int command_id) {
  if (!active_ || !initialized_) {
    return false;
  }
  // Intercept ALL Brave Leo AI command IDs across EVERY ShellMode (kMain, kLittleArc,
  // kPrivate, kTor, kWorkspace) and route exclusively to Omni AI Chat — Brave Leo must never appear.
  switch (command_id) {
    case IDC_TOGGLE_AI_CHAT:
#ifdef IDC_OPEN_FULL_PAGE_CHAT
    case IDC_OPEN_FULL_PAGE_CHAT:
#endif
#ifdef IDC_SHOW_BRAVE_AI_CHAT
    case IDC_SHOW_BRAVE_AI_CHAT:
#endif
#ifdef IDC_AI_CHAT_CONTEXT_LEO_TOOLS
    case IDC_AI_CHAT_CONTEXT_LEO_TOOLS:
#endif
#ifdef IDC_AI_CHAT_CONTEXT_SUMMARIZE_PAGE
    case IDC_AI_CHAT_CONTEXT_SUMMARIZE_PAGE:
#endif
#ifdef IDC_AI_CHAT_CONTEXT_EXPLAIN
    case IDC_AI_CHAT_CONTEXT_EXPLAIN:
#endif
#ifdef IDC_AI_CHAT_CONTEXT_REWRITE
    case IDC_AI_CHAT_CONTEXT_REWRITE:
#endif
#ifdef IDC_AI_CHAT_CONTEXT_PARAPHRASE
    case IDC_AI_CHAT_CONTEXT_PARAPHRASE:
#endif
#ifdef IDC_AI_CHAT_CONTEXT_IMPROVE
    case IDC_AI_CHAT_CONTEXT_IMPROVE:
#endif
      if (shell_mode_ == ShellMode::kMain) {
        SendOmniCommand("toggle-dia-chat");
      }
      return true;
    default:
      break;
  }
  if (shell_mode_ == ShellMode::kLittleArc) {
    switch (command_id) {
      case IDC_NEW_TAB:
      case IDC_FOCUS_LOCATION:
        SendOmniCommand("focus-little-arc-url");
        return true;
      case IDC_CUT:
        if (IsShellWebViewFocused() && omni_shell_web_view_ &&
            omni_shell_web_view_->GetWebContents()) {
          omni_shell_web_view_->GetWebContents()->Cut();
          return true;
        }
        return false;
      case IDC_COPY:
        if (IsShellWebViewFocused() && omni_shell_web_view_ &&
            omni_shell_web_view_->GetWebContents()) {
          omni_shell_web_view_->GetWebContents()->Copy();
          return true;
        }
        return false;
      case IDC_PASTE:
        if (IsShellWebViewFocused() && omni_shell_web_view_ &&
            omni_shell_web_view_->GetWebContents()) {
          omni_shell_web_view_->GetWebContents()->Paste();
          return true;
        }
        return false;
      case IDC_CONTENT_CONTEXT_SELECTALL:
        if (IsShellWebViewFocused() && omni_shell_web_view_ &&
            omni_shell_web_view_->GetWebContents()) {
          omni_shell_web_view_->GetWebContents()->SelectAll();
          return true;
        }
        return false;
      case IDC_CLOSE_TAB:
        if (browser_view_ && browser_view_->GetWidget()) {
          browser_view_->GetWidget()->Close();
        }
        return true;
      case IDC_RELOAD:
        if (content::WebContents* wc = GetActiveWebContents()) {
          wc->GetController().Reload(content::ReloadType::NORMAL, false);
        }
        return true;
      case IDC_RELOAD_BYPASSING_CACHE:
        ExecuteOmniReloadAction(GetActiveWebContents(), "hard-reload");
        return true;
      case IDC_RELOAD_CLEARING_CACHE:
        ExecuteOmniReloadAction(GetActiveWebContents(),
                                "empty-cache-hard-reload");
        return true;
      case IDC_BACK:
        if (overlay_active_ || IsShellWebViewFocused()) {
          return true;
        }
        if (content::WebContents* wc = GetActiveWebContents();
            wc && wc->GetController().CanGoBack()) {
          wc->GetController().GoBack();
        }
        return true;
      case IDC_FORWARD:
        if (overlay_active_ || IsShellWebViewFocused()) {
          return true;
        }
        if (content::WebContents* wc = GetActiveWebContents();
            wc && wc->GetController().CanGoForward()) {
          wc->GetController().GoForward();
        }
        return true;
      case IDC_DEV_TOOLS:
      case IDC_DEV_TOOLS_TOGGLE:
        OpenActiveDevTools("", base::DictValue());
        return true;
      case IDC_TOGGLE_SIDEBAR:
        return true;
      case IDC_FIND:
        if (browser_view_ && browser_view_->browser() &&
            GetActiveWebContents() && !overlay_active_ &&
            !IsShellWebViewFocused()) {
          chrome::Find(browser_view_->browser());
        }
        return true;
      case IDC_FIND_NEXT:
        if (browser_view_ && browser_view_->browser() &&
            GetActiveWebContents() && !overlay_active_ &&
            !IsShellWebViewFocused()) {
          chrome::FindNext(browser_view_->browser());
        }
        return true;
      case IDC_FIND_PREVIOUS:
        if (browser_view_ && browser_view_->browser() &&
            GetActiveWebContents() && !overlay_active_ &&
            !IsShellWebViewFocused()) {
          chrome::FindPrevious(browser_view_->browser());
        }
        return true;
      case IDC_ZOOM_PLUS:
        if (content::WebContents* wc = GetActiveWebContents()) {
          zoom::PageZoom::Zoom(wc, content::PAGE_ZOOM_IN);
          EmitZoomChangedEvent(wc, "little_arc");
        }
        return true;
      case IDC_ZOOM_MINUS:
        if (content::WebContents* wc = GetActiveWebContents()) {
          zoom::PageZoom::Zoom(wc, content::PAGE_ZOOM_OUT);
          EmitZoomChangedEvent(wc, "little_arc");
        }
        return true;
      case IDC_ZOOM_NORMAL:
        if (content::WebContents* wc = GetActiveWebContents()) {
          zoom::PageZoom::Zoom(wc, content::PAGE_ZOOM_RESET);
          EmitZoomChangedEvent(wc, "little_arc");
        }
        return true;
      case IDC_OPTIONS:
        if (OmniShellHost* main_host = FindPrimaryMainOmniShellHost()) {
          main_host->ActivateMainWindow();
          base::DictValue p;
          p.Set("tab", "general");
          main_host->SendOmniCommand("open-settings", std::move(p));
        }
        return true;
      default:
        return false;
    }
  }
  if (shell_mode_ == ShellMode::kPrivate || shell_mode_ == ShellMode::kTor ||
      shell_mode_ == ShellMode::kWorkspace) {
    switch (command_id) {
      case IDC_CUT:
        if ((overlay_active_ || studio_active_ || IsShellWebViewFocused()) &&
            omni_shell_web_view_ && omni_shell_web_view_->GetWebContents()) {
          omni_shell_web_view_->GetWebContents()->Cut();
          return true;
        }
        return false;
      case IDC_COPY:
        if ((overlay_active_ || studio_active_ || IsShellWebViewFocused()) &&
            omni_shell_web_view_ && omni_shell_web_view_->GetWebContents()) {
          omni_shell_web_view_->GetWebContents()->Copy();
          return true;
        }
        return false;
      case IDC_PASTE:
        if ((overlay_active_ || studio_active_ || IsShellWebViewFocused()) &&
            omni_shell_web_view_ && omni_shell_web_view_->GetWebContents()) {
          omni_shell_web_view_->GetWebContents()->Paste();
          return true;
        }
        return false;
      case IDC_CONTENT_CONTEXT_SELECTALL:
        if ((overlay_active_ || studio_active_ || IsShellWebViewFocused()) &&
            omni_shell_web_view_ && omni_shell_web_view_->GetWebContents()) {
          omni_shell_web_view_->GetWebContents()->SelectAll();
          return true;
        }
        return false;
      case IDC_FOCUS_LOCATION:
        FocusShellWebView();
        DispatchOmniEvent(shell_mode_ == ShellMode::kWorkspace
                              ? "omni-workspace:focus-url"
                              : "omni-private:focus-url",
                          base::Value());
        return true;
      case IDC_NEW_TAB:
        FocusShellWebView();
        SendOmniCommand("command-bar-new");
        return true;
      case IDC_CLOSE_TAB:
        if (omni_shell_web_view_ && omni_shell_web_view_->GetWebContents()) {
          SendOmniCommand("close-active-tab");
          return true;
        }
        CloseBrowserTabOrWindow(GetActiveWebContents());
        return true;
      case IDC_RESTORE_TAB:
        if (shell_mode_ == ShellMode::kWorkspace && browser_view_ &&
            browser_view_->browser()) {
          chrome::RestoreTab(browser_view_->browser());
          PushAuxiliaryState();
        }
        return true;
      case IDC_FIND:
        SendOmniCommand("find");
        return true;
      case IDC_FIND_NEXT:
        SendOmniCommand("find-next");
        return true;
      case IDC_FIND_PREVIOUS:
        SendOmniCommand("find-prev");
        return true;
      case IDC_TOGGLE_SIDEBAR:
        auxiliary_sidebar_collapsed_ = !auxiliary_sidebar_collapsed_;
        sidebar_hidden_ = auxiliary_sidebar_collapsed_;
        sidebar_offset_ =
            auxiliary_sidebar_collapsed_ ? 8 : (auxiliary_sidebar_width_ + 8);
        browser_view_->InvalidateLayout();
        LayoutViews();
        PushAuxiliaryState();
        return true;
      case IDC_RELOAD:
        if (content::WebContents* wc = GetActiveWebContents()) {
          wc->GetController().Reload(content::ReloadType::NORMAL, false);
        }
        return true;
      case IDC_RELOAD_BYPASSING_CACHE:
        ExecuteOmniReloadAction(GetActiveWebContents(), "hard-reload");
        return true;
      case IDC_RELOAD_CLEARING_CACHE:
        ExecuteOmniReloadAction(GetActiveWebContents(),
                                "empty-cache-hard-reload");
        return true;
      case IDC_BACK:
        if (overlay_active_ || IsShellWebViewFocused()) {
          return true;
        }
        if (content::WebContents* wc = GetActiveWebContents();
            wc && wc->GetController().CanGoBack()) {
          wc->GetController().GoBack();
        }
        return true;
      case IDC_FORWARD:
        if (overlay_active_ || IsShellWebViewFocused()) {
          return true;
        }
        if (content::WebContents* wc = GetActiveWebContents();
            wc && wc->GetController().CanGoForward()) {
          wc->GetController().GoForward();
        }
        return true;
      case IDC_ZOOM_PLUS:
        if (content::WebContents* wc = GetActiveWebContents()) {
          zoom::PageZoom::Zoom(wc, content::PAGE_ZOOM_IN);
          PushAuxiliaryState();
        }
        return true;
      case IDC_ZOOM_MINUS:
        if (content::WebContents* wc = GetActiveWebContents()) {
          zoom::PageZoom::Zoom(wc, content::PAGE_ZOOM_OUT);
          PushAuxiliaryState();
        }
        return true;
      case IDC_ZOOM_NORMAL:
        if (content::WebContents* wc = GetActiveWebContents()) {
          zoom::PageZoom::Zoom(wc, content::PAGE_ZOOM_RESET);
          PushAuxiliaryState();
        }
        return true;
      case IDC_DEV_TOOLS:
      case IDC_DEV_TOOLS_TOGGLE:
        OpenActiveDevTools("", base::DictValue());
        return true;
      case IDC_NEW_WINDOW:
        OpenNewWorkspaceWindow(base::DictValue());
        return true;
      case IDC_NEW_INCOGNITO_WINDOW:
        OpenPrivateOrTorWindow(false, GURL());
        return true;
      case IDC_NEW_OFFTHERECORD_WINDOW_TOR:
        OpenPrivateOrTorWindow(true, GURL());
        return true;
      case IDC_OPTIONS:
        if (OmniShellHost* main_host = FindPrimaryMainOmniShellHost()) {
          main_host->ActivateMainWindow();
          base::DictValue p;
          p.Set("tab", "general");
          main_host->SendOmniCommand("open-settings", std::move(p));
        }
        return true;
      default:
        return false;
    }
  }

  switch (command_id) {
    case IDC_CUT:
      if (peek_visible_ && !command_above_peek_ && IsPeekWebViewFocused() &&
          peek_web_view_ && peek_web_view_->GetWebContents()) {
        peek_web_view_->GetWebContents()->Cut();
        return true;
      }
      if ((overlay_active_ || studio_active_ || IsShellWebViewFocused()) &&
          omni_shell_web_view_ && omni_shell_web_view_->GetWebContents()) {
        omni_shell_web_view_->GetWebContents()->Cut();
        return true;
      }
      return false;
    case IDC_COPY:
      if (peek_visible_ && !command_above_peek_ && IsPeekWebViewFocused() &&
          peek_web_view_ && peek_web_view_->GetWebContents()) {
        peek_web_view_->GetWebContents()->Copy();
        return true;
      }
      if ((overlay_active_ || studio_active_ || IsShellWebViewFocused()) &&
          omni_shell_web_view_ && omni_shell_web_view_->GetWebContents()) {
        omni_shell_web_view_->GetWebContents()->Copy();
        return true;
      }
      return false;
    case IDC_PASTE:
      if (peek_visible_ && !command_above_peek_ && IsPeekWebViewFocused() &&
          peek_web_view_ && peek_web_view_->GetWebContents()) {
        peek_web_view_->GetWebContents()->Paste();
        return true;
      }
      if ((overlay_active_ || studio_active_ || IsShellWebViewFocused()) &&
          omni_shell_web_view_ && omni_shell_web_view_->GetWebContents()) {
        omni_shell_web_view_->GetWebContents()->Paste();
        return true;
      }
      return false;
    case IDC_CONTENT_CONTEXT_SELECTALL:
      if (peek_visible_ && !command_above_peek_ && IsPeekWebViewFocused() &&
          peek_web_view_ && peek_web_view_->GetWebContents()) {
        peek_web_view_->GetWebContents()->SelectAll();
        return true;
      }
      if ((overlay_active_ || studio_active_ || IsShellWebViewFocused()) &&
          omni_shell_web_view_ && omni_shell_web_view_->GetWebContents()) {
        omni_shell_web_view_->GetWebContents()->SelectAll();
        return true;
      }
      return false;
    case IDC_NEW_TAB:
      SendOmniCommand("command-bar-new");
      return true;
    case IDC_FOCUS_LOCATION:
      SendOmniCommand("command-bar-url");
      return true;
    case IDC_CLOSE_TAB:
      SendOmniCommand("close-active-tab");
      return true;
    case IDC_RESTORE_TAB:
      SendOmniCommand("reopen-closed-tab");
      return true;
    case IDC_NEW_WINDOW:
      OpenNewWorkspaceWindow(base::DictValue());
      return true;
    case IDC_NEW_INCOGNITO_WINDOW:
      OpenPrivateOrTorWindow(false, GURL());
      return true;
    case IDC_NEW_OFFTHERECORD_WINDOW_TOR:
      OpenPrivateOrTorWindow(true, GURL());
      return true;
    case IDC_SHOW_HISTORY:
      SendOmniCommand("open-library");
      return true;
    case IDC_OPTIONS: {
      base::DictValue p;
      p.Set("tab", "general");
      SendOmniCommand("open-settings", std::move(p));
      return true;
    }
    case IDC_TOGGLE_SIDEBAR:
      SendOmniCommand("toggle-sidebar");
      return true;
    case IDC_TOGGLE_AI_CHAT:
      SendOmniCommand("toggle-dia-chat");
      return true;
    case IDC_BOOKMARK_THIS_TAB:
      SendOmniCommand("toggle-pin-tab");
      return true;
    case IDC_FIND:
      SendOmniCommand("find-in-page");
      return true;
    case IDC_FIND_NEXT:
      SendOmniCommand("find-next");
      return true;
    case IDC_FIND_PREVIOUS:
      SendOmniCommand("find-prev");
      return true;
    case IDC_RELOAD:
      if (peek_visible_ && !command_above_peek_ && IsPeekWebViewFocused() &&
          peek_web_view_ && peek_web_view_->GetWebContents()) {
        peek_web_view_->GetWebContents()->GetController().Reload(
            content::ReloadType::NORMAL, false);
        return true;
      }
      SendOmniCommand("reload-page");
      return true;
    case IDC_RELOAD_BYPASSING_CACHE:
      if (peek_visible_ && !command_above_peek_ && IsPeekWebViewFocused() &&
          peek_web_view_ && peek_web_view_->GetWebContents()) {
        ExecuteOmniReloadAction(peek_web_view_->GetWebContents(),
                                "hard-reload");
        return true;
      }
      SendOmniCommand("hard-reload-page");
      return true;
    case IDC_RELOAD_CLEARING_CACHE:
      if (peek_visible_ && !command_above_peek_ && IsPeekWebViewFocused() &&
          peek_web_view_ && peek_web_view_->GetWebContents()) {
        ExecuteOmniReloadAction(peek_web_view_->GetWebContents(),
                                "empty-cache-hard-reload");
        return true;
      }
      SendOmniCommand("empty-cache-hard-reload-page");
      return true;
    case IDC_BACK:
      if (peek_visible_ && !command_above_peek_ && IsPeekWebViewFocused() &&
          peek_web_view_ && peek_web_view_->GetWebContents()) {
        auto& ctrl = peek_web_view_->GetWebContents()->GetController();
        if (ctrl.CanGoBack()) {
          ctrl.GoBack();
        }
        return true;
      }
      if (overlay_active_ || studio_active_ || IsShellWebViewFocused()) {
        return true;
      }
      SendOmniCommand("nav-back");
      return true;
    case IDC_FORWARD:
      if (peek_visible_ && !command_above_peek_ && IsPeekWebViewFocused() &&
          peek_web_view_ && peek_web_view_->GetWebContents()) {
        auto& ctrl = peek_web_view_->GetWebContents()->GetController();
        if (ctrl.CanGoForward()) {
          ctrl.GoForward();
        }
        return true;
      }
      if (overlay_active_ || studio_active_ || IsShellWebViewFocused()) {
        return true;
      }
      SendOmniCommand("nav-forward");
      return true;
    case IDC_PRINT:
      SendOmniCommand("print-page");
      return true;
    case IDC_ZOOM_PLUS:
      if (peek_visible_ && !command_above_peek_ && IsPeekWebViewFocused() &&
          peek_web_view_ && peek_web_view_->GetWebContents()) {
        zoom::PageZoom::Zoom(peek_web_view_->GetWebContents(),
                             content::PAGE_ZOOM_IN);
        EmitZoomChangedEvent(peek_web_view_->GetWebContents(), "peek_active");
        return true;
      }
      SendOmniCommand("zoom-in");
      return true;
    case IDC_ZOOM_MINUS:
      if (peek_visible_ && !command_above_peek_ && IsPeekWebViewFocused() &&
          peek_web_view_ && peek_web_view_->GetWebContents()) {
        zoom::PageZoom::Zoom(peek_web_view_->GetWebContents(),
                             content::PAGE_ZOOM_OUT);
        EmitZoomChangedEvent(peek_web_view_->GetWebContents(), "peek_active");
        return true;
      }
      SendOmniCommand("zoom-out");
      return true;
    case IDC_ZOOM_NORMAL:
      if (peek_visible_ && !command_above_peek_ && IsPeekWebViewFocused() &&
          peek_web_view_ && peek_web_view_->GetWebContents()) {
        zoom::PageZoom::Zoom(peek_web_view_->GetWebContents(),
                             content::PAGE_ZOOM_RESET);
        EmitZoomChangedEvent(peek_web_view_->GetWebContents(), "peek_active");
        return true;
      }
      SendOmniCommand("zoom-reset");
      return true;
    case IDC_DEV_TOOLS:
    case IDC_DEV_TOOLS_TOGGLE:
      SendOmniCommand("inspect-webpage");
      return true;
    case IDC_VIEW_SOURCE:
      SendOmniCommand("view-source");
      return true;
    default:
      return false;
  }
}

bool OmniShellController::MaybeHandleKeyboardEvent(
    const input::NativeWebKeyboardEvent& event) {
  if (!active_ || !initialized_) {
    return false;
  }
  const int mods = event.GetModifiers();
  const bool cmd = (mods & blink::WebInputEvent::kMetaKey) != 0;
  const bool ctrl = (mods & blink::WebInputEvent::kControlKey) != 0;
  const bool shift = (mods & blink::WebInputEvent::kShiftKey) != 0;
  const bool alt = (mods & blink::WebInputEvent::kAltKey) != 0;
  const int key = event.windows_key_code;

  if (event.GetType() == blink::WebInputEvent::Type::kKeyUp &&
      key == ui::VKEY_CONTROL && shell_mode_ == ShellMode::kMain) {
    SendOmniCommand("ctrl-key-up");
    return false;
  }
  if (event.GetType() == blink::WebInputEvent::Type::kKeyUp &&
      key == ui::VKEY_SHIFT && shell_mode_ == ShellMode::kMain) {
    preview_hover_timer_.Stop();
    pending_preview_url_ = GURL();
    if (shift_preview_visible_) {
      shift_preview_visible_ = false;
      base::DictValue dismiss_evt;
      dismiss_evt.Set("type", "shift-hover-preview-dismiss");
      DispatchOmniEvent("arc:tab-event", base::Value(std::move(dismiss_evt)));
    }
    return false;
  }

  if (event.GetType() != blink::WebInputEvent::Type::kRawKeyDown) {
    return false;
  }

  if (shell_mode_ == ShellMode::kMain) {
    if (ctrl && alt && !cmd && !shift) {
      std::string split_action;
      switch (key) {
        case ui::VKEY_V:
          split_action = "vsep";
          break;
        case ui::VKEY_H:
          split_action = "hsep";
          break;
        case ui::VKEY_G:
          split_action = "grid";
          break;
        case ui::VKEY_U:
          split_action = "unsplit";
          break;
        case ui::VKEY_R:
          split_action = "rearrange";
          break;
        case ui::VKEY_S:
          split_action = "swap";
          break;
        case ui::VKEY_0:
          split_action = "reset";
          break;
        case ui::VKEY_1:
        case ui::VKEY_2:
        case ui::VKEY_3:
        case ui::VKEY_4:
          split_action = "focus-" + base::NumberToString((key - ui::VKEY_1) + 1);
          break;
        default:
          break;
      }
      if (!split_action.empty()) {
        base::DictValue p;
        p.Set("action", split_action);
        SendOmniCommand("split-shortcut", std::move(p));
        return true;
      }
    }
    if (ctrl && !cmd && !alt && key == ui::VKEY_TAB) {
      base::DictValue p;
      p.Set("reverse", shift);
      SendOmniCommand("ctrl-tab-cycle", std::move(p));
      return true;
    }
    if (ctrl && !cmd && !alt && !shift && key >= ui::VKEY_1 &&
        key <= ui::VKEY_9) {
      base::DictValue p;
      p.Set("index", key - ui::VKEY_1);
      SendOmniCommand("switch-space-index", std::move(p));
      return true;
    }
  }

  if (shell_mode_ != ShellMode::kMain &&
      shell_mode_ != ShellMode::kLittleArc &&
      ctrl && !cmd && !alt && key == ui::VKEY_TAB) {
    CycleAuxiliaryTab(shift ? -1 : 1);
    return true;
  }

  if (key == ui::VKEY_ESCAPE && !cmd && !shift && !alt && !ctrl) {
    if (overlay_active_ || studio_active_ || peek_visible_ ||
        floating_open_ || aux_find_bar_open_) {
      SendOmniCommand("escape-pressed");
      return true;
    }
    return false;
  }

  if (!cmd || ctrl) {
    return false;
  }

  // Auxiliary / Little Arc / Private / Tor windows share compact shortcuts.
  if (shell_mode_ != ShellMode::kMain) {
    if (!alt && !shift) {
      switch (key) {
        case ui::VKEY_S:
          return MaybeHandleBrowserCommand(IDC_TOGGLE_SIDEBAR);
        case ui::VKEY_L:
          return MaybeHandleBrowserCommand(IDC_FOCUS_LOCATION);
        case ui::VKEY_T:
          return MaybeHandleBrowserCommand(IDC_NEW_TAB);
        case ui::VKEY_N:
          if (shell_mode_ == ShellMode::kWorkspace) {
            OpenNewWorkspaceWindow(base::DictValue());
            return true;
          }
          if (shell_mode_ == ShellMode::kPrivate ||
              shell_mode_ == ShellMode::kTor) {
            OpenPrivateOrTorWindow(shell_mode_ == ShellMode::kTor, GURL());
            return true;
          }
          return false;
        case ui::VKEY_O:
          if (shell_mode_ == ShellMode::kLittleArc) {
            PromoteLittleArc(base::DictValue());
            return true;
          }
          return false;
        case ui::VKEY_W:
          return MaybeHandleBrowserCommand(IDC_CLOSE_TAB);
        case ui::VKEY_F:
          return MaybeHandleBrowserCommand(IDC_FIND);
        case ui::VKEY_J:
          if (!overlay_active_ && !studio_active_ && !IsShellWebViewFocused()) {
            if (content::WebContents* wc = GetActiveWebContents()) {
              OmniTabHelper::CreateForWebContents(wc);
              OmniTabHelper::FromWebContents(wc)->TriggerInlineWrite();
            }
            return true;
          }
          return false;
        case ui::VKEY_G:
          return MaybeHandleBrowserCommand(IDC_FIND_NEXT);
        case ui::VKEY_R:
          return MaybeHandleBrowserCommand(IDC_RELOAD);
        case ui::VKEY_OEM_4:
          return MaybeHandleBrowserCommand(IDC_BACK);
        case ui::VKEY_OEM_6:
          return MaybeHandleBrowserCommand(IDC_FORWARD);
        case ui::VKEY_OEM_PLUS:
          return MaybeHandleBrowserCommand(IDC_ZOOM_PLUS);
        case ui::VKEY_OEM_MINUS:
          return MaybeHandleBrowserCommand(IDC_ZOOM_MINUS);
        case ui::VKEY_0:
          return MaybeHandleBrowserCommand(IDC_ZOOM_NORMAL);
        case ui::VKEY_OEM_COMMA:
          return MaybeHandleBrowserCommand(IDC_OPTIONS);
        default:
          break;
      }
    }
    if (!alt && shift) {
      if (key == ui::VKEY_R) {
        return MaybeHandleBrowserCommand(IDC_RELOAD_BYPASSING_CACHE);
      }
      if (key == ui::VKEY_T) {
        return MaybeHandleBrowserCommand(IDC_RESTORE_TAB);
      }
      if (key == ui::VKEY_G) {
        return MaybeHandleBrowserCommand(IDC_FIND_PREVIOUS);
      }
      if (key == ui::VKEY_C) {
        CopyActiveCleanUrlWithToast();
        return true;
      }
      if (key == ui::VKEY_W) {
        if (shell_mode_ == ShellMode::kPrivate ||
            shell_mode_ == ShellMode::kTor) {
          BurnPrivateSession();
          PushAuxiliaryState();
        } else if (browser_view_ && browser_view_->GetWidget() &&
                   !browser_view_->GetWidget()->IsClosed()) {
          browser_view_->GetWidget()->Close();
        }
        return true;
      }
    }
    if (alt && !shift) {
      if (key == ui::VKEY_I) {
        return MaybeHandleBrowserCommand(IDC_DEV_TOOLS_TOGGLE);
      }
      if (key == ui::VKEY_J) {
        const std::string cur = ResolveDevToolsMode(GetActiveWebContents());
        base::DictValue dt_opts;
        dt_opts.Set("mode", (cur == "closed" || cur == "detach") ? "bottom"
                                                                  : "closed");
        OpenActiveDevTools("", dt_opts);
        return true;
      }
      if (key == ui::VKEY_UP) {
        CycleAuxiliaryTab(-1);
        return true;
      }
      if (key == ui::VKEY_DOWN) {
        CycleAuxiliaryTab(1);
        return true;
      }
      if (key == ui::VKEY_B && shell_mode_ == ShellMode::kWorkspace) {
        SendOmniCommand("toggle-bookmarks");
        return true;
      }
    }
    return false;
  }

  // Main Omni Spatial Workspace shortcuts (exact Electron main.js parity).
  if (alt && shift && key == ui::VKEY_N) {
    OpenPrivateOrTorWindow(true, GURL());
    return true;
  }
  if (alt && !shift) {
    switch (key) {
      case ui::VKEY_R:
        SendOmniCommand("toggle-reader-mode");
        return true;
      case ui::VKEY_M:
        SendOmniCommand("toggle-mobile-lite");
        return true;
      case ui::VKEY_N:
        OpenLittleArc(GURL("https://www.google.com"));
        return true;
      case ui::VKEY_I:
        SendOmniCommand("inspect-webpage");
        return true;
      case ui::VKEY_J:
        SendOmniCommand("toggle-docked-devtools");
        return true;
      case ui::VKEY_S:
        SendOmniCommand("save-page");
        return true;
      case ui::VKEY_U:
        SendOmniCommand("view-source");
        return true;
      case ui::VKEY_UP:
        SendOmniCommand("prev-tab");
        return true;
      case ui::VKEY_DOWN:
        SendOmniCommand("next-tab");
        return true;
      case ui::VKEY_LEFT:
        SendOmniCommand("prev-space");
        return true;
      case ui::VKEY_RIGHT:
        SendOmniCommand("next-space");
        return true;
      default:
        break;
    }
    return false;
  }

  if (shift && !alt) {
    switch (key) {
      case ui::VKEY_T:
        SendOmniCommand("reopen-closed-tab");
        return true;
      case ui::VKEY_R:
        SendOmniCommand("hard-reload-page");
        return true;
      case ui::VKEY_C:
        SendOmniCommand("copy-url");
        return true;
      case ui::VKEY_D:
        SendOmniCommand("toggle-top-toolbar");
        return true;
      case ui::VKEY_E:
        SendOmniCommand("open-extensions");
        return true;
      case ui::VKEY_2:
        SendOmniCommand("start-region-capture");
        return true;
      case ui::VKEY_K:
        SendOmniCommand("clear-today-tabs");
        return true;
      case ui::VKEY_H:
        SendOmniCommand("hibernate-inactive");
        return true;
      case ui::VKEY_G:
        SendOmniCommand("find-prev");
        return true;
      case ui::VKEY_N:
        OpenPrivateOrTorWindow(false, GURL());
        return true;
      default:
        break;
    }
    return false;
  }

  if (!shift && !alt) {
    switch (key) {
      case ui::VKEY_S:
        SendOmniCommand("toggle-sidebar");
        return true;
      case ui::VKEY_E:
        SendOmniCommand("toggle-dia-chat");
        return true;
      case ui::VKEY_D:
        SendOmniCommand("toggle-pin-tab");
        return true;
      case ui::VKEY_T:
        SendOmniCommand("command-bar-new");
        return true;
      case ui::VKEY_N:
        OpenNewWorkspaceWindow(base::DictValue());
        return true;
      case ui::VKEY_L:
        SendOmniCommand("command-bar-url");
        return true;
      case ui::VKEY_W:
        SendOmniCommand("close-active-tab");
        return true;
      case ui::VKEY_Y:
        SendOmniCommand("open-library");
        return true;
      case ui::VKEY_F:
        SendOmniCommand("find-in-page");
        return true;
      case ui::VKEY_J:
        if (!overlay_active_ && !studio_active_ && !IsShellWebViewFocused()) {
          if (content::WebContents* wc = GetActiveWebContents()) {
            OmniTabHelper::CreateForWebContents(wc);
            OmniTabHelper::FromWebContents(wc)->TriggerInlineWrite();
          }
          return true;
        }
        return false;
      case ui::VKEY_G:
        SendOmniCommand("find-next");
        return true;
      case ui::VKEY_P:
        SendOmniCommand("print-page");
        return true;
      case ui::VKEY_R:
        SendOmniCommand("reload-page");
        return true;
      case ui::VKEY_OEM_PLUS:
        SendOmniCommand("zoom-in");
        return true;
      case ui::VKEY_OEM_MINUS:
        SendOmniCommand("zoom-out");
        return true;
      case ui::VKEY_0:
        SendOmniCommand("zoom-reset");
        return true;
      case ui::VKEY_OEM_4:
        if (overlay_active_ || studio_active_ || IsShellWebViewFocused()) {
          return false;
        }
        SendOmniCommand("nav-back");
        return true;
      case ui::VKEY_OEM_6:
        if (overlay_active_ || studio_active_ || IsShellWebViewFocused()) {
          return false;
        }
        SendOmniCommand("nav-forward");
        return true;
      case ui::VKEY_OEM_COMMA: {
        base::DictValue p;
        p.Set("tab", "general");
        SendOmniCommand("open-settings", std::move(p));
        return true;
      }
      default:
        break;
    }
  }
  return false;
}

BrowserWindowInterface* OmniShellController::GetBrowserWindow() {
  return browser_view_ ? browser_view_->browser() : nullptr;
}

bool OmniShellController::OwnsWebContents(
    content::WebContents* contents) const {
  if (!contents) {
    return false;
  }
  if (omni_shell_web_view_ &&
      omni_shell_web_view_->GetWebContents() == contents) {
    return true;
  }
  if (peek_web_view_ && peek_web_view_->GetWebContents() == contents) {
    return true;
  }
  if (browser_view_ && browser_view_->browser() &&
      browser_view_->browser()->GetTabStripModel()) {
    return browser_view_->browser()
               ->GetTabStripModel()
               ->GetIndexOfWebContents(contents) != TabStripModel::kNoTab;
  }
  return false;
}

bool OmniShellController::IsMainWorkspaceHost() const {
  return active_ && shell_mode_ == ShellMode::kMain;
}

void OmniShellController::OnTabStripModelChanged(
    TabStripModel* tab_strip_model,
    const TabStripModelChange& change,
    const TabStripSelectionChange& selection) {
  if (!active_ || !initialized_) {
    return;
  }
  if (selection.active_tab_changed() && selection.new_contents) {
    DetachWebContentsFromSplitPaneViews(selection.new_contents);
  }
  if (change.type() == TabStripModelChange::kRemoved) {
    for (const auto& removed : change.GetRemove()->contents) {
      if (removed.contents) {
        if (auto* helper = OmniTabHelper::FromWebContents(removed.contents);
            helper && !helper->omni_tab_id().empty()) {
          const std::string& tid = helper->omni_tab_id();
          restored_tab_state_ids_.erase(tid);
          reader_mode_tabs_.erase(tid);
          mobile_lite_tabs_.erase(tid);
        }
      }
      DetachWebContentsFromSplitPaneViews(removed.contents);
    }
  } else if (change.type() == TabStripModelChange::kReplaced) {
    content::WebContents* old_wc = change.GetReplace()->old_contents.get();
    content::WebContents* new_wc = change.GetReplace()->new_contents.get();
    std::string transferred_tid;
    bool was_announced = false;
    if (old_wc) {
      if (auto* helper = OmniTabHelper::FromWebContents(old_wc);
          helper && !helper->omni_tab_id().empty()) {
        transferred_tid = helper->omni_tab_id();
        was_announced = helper->announced_to_shell();
        restored_tab_state_ids_.erase(transferred_tid);
        reader_mode_tabs_.erase(transferred_tid);
        mobile_lite_tabs_.erase(transferred_tid);
      }
      DetachWebContentsFromSplitPaneViews(old_wc);
    }
    if (new_wc && !transferred_tid.empty()) {
      OmniTabHelper::CreateForWebContents(new_wc);
      if (auto* new_helper = OmniTabHelper::FromWebContents(new_wc)) {
        new_helper->SetOmniTabId(transferred_tid);
        new_helper->set_announced_to_shell(was_announced);
      }
    }
  }
  if (selection.active_tab_changed() && selection.old_contents) {
    if (auto* old_helper =
            OmniTabHelper::FromWebContents(selection.old_contents)) {
      if (!old_helper->omni_tab_id().empty()) {
        CaptureMruThumbnailForTab(selection.old_contents,
                                  old_helper->omni_tab_id());
      }
    }
  }
  if (creating_omni_tab_) {
    return;
  }
  if (shell_mode_ == ShellMode::kMain &&
      change.type() == TabStripModelChange::kInserted) {
    for (const auto& contents : change.GetInsert()->contents) {
      content::WebContents* wc = contents.contents;
      if (!wc) continue;
      if (OmniTabHelper* existing = OmniTabHelper::FromWebContents(wc);
          existing && !existing->omni_tab_id().empty()) {
        continue;
      }
      bool already_unclaimed = false;
      for (const auto& w : unclaimed_startup_tabs_) {
        if (w.get() == wc) {
          already_unclaimed = true;
          break;
        }
      }
      if (!already_unclaimed) {
        GURL init_url = wc->GetVisibleURL();
        if (init_url.SchemeIs(content::kChromeUIScheme) &&
            (init_url.host() == kOmniShellHost ||
             init_url.host() == kOmniPrivateHost ||
             init_url.host() == kOmniWorkspaceHost)) {
          continue;
        }
        OmniTabHelper::CreateForWebContents(wc);
        unclaimed_startup_tabs_.push_back(wc->GetWeakPtr());
      }
      const bool is_fg =
          (selection.active_tab_changed() && selection.new_contents == wc) ||
          (tab_strip_model && tab_strip_model->GetActiveWebContents() == wc);
      MaybeAdoptUnclaimedMainTab(wc, is_fg);
    }
  }
  if (shell_mode_ == ShellMode::kMain && !syncing_viewport_ &&
      selection.active_tab_changed() && selection.new_contents &&
      change.type() != TabStripModelChange::kInserted) {
    if (auto* active_helper =
            OmniTabHelper::FromWebContents(selection.new_contents);
        active_helper && !active_helper->omni_tab_id().empty()) {
      base::DictValue p;
      p.Set("tabId", active_helper->omni_tab_id());
      SendOmniCommand("activate-tab-id", std::move(p));
    }
  }
  if (shell_mode_ == ShellMode::kPrivate || shell_mode_ == ShellMode::kTor ||
      shell_mode_ == ShellMode::kWorkspace) {
    PushAuxiliaryState();
    UpdateZOrder();
  }
}

void OmniShellController::OnTabStripModelDestroyed(
    TabStripModel* tab_strip_model) {
  if (observed_tab_strip_model_ == tab_strip_model) {
    observed_tab_strip_model_ = nullptr;
  }
}

GURL OmniShellController::NormalizeOmniUrl(const std::string& raw) const {
  std::string trimmed(base::TrimWhitespaceASCII(raw, base::TRIM_ALL));
  std::string lower = base::ToLowerASCII(trimmed);
  if (trimmed.empty() || lower == "omni://start" || lower == "rearc://start" ||
      lower == "about:blank" || lower == "chrome://newtab" ||
      lower == "chrome://newtab/" || lower == "brave://newtab" ||
      lower == "brave://newtab/") {
    return GURL(kOmniStartURL);
  }
  for (std::string_view prefix : {"omni://player", "rearc://player"}) {
    if (base::StartsWith(lower, prefix) &&
        (lower.size() == prefix.size() || lower[prefix.size()] == '/' ||
         lower[prefix.size()] == '?' || lower[prefix.size()] == '#')) {
      std::string suffix = trimmed.substr(prefix.size());
      if (!suffix.empty() && suffix[0] == '/') {
        suffix.erase(0, 1);
      }
      return GURL(std::string(kOmniPlayerURL) + suffix);
    }
  }
  if (lower == "omni://private" || lower == "rearc://private") {
    return GURL(kOmniPrivateURL);
  }
  if (lower == "omni://workspace" || lower == "rearc://workspace") {
    return GURL(kOmniWorkspaceURL);
  }
  GURL parsed(trimmed);
  if (parsed.is_valid()) {
    return parsed;
  }
  return GURL(kOmniStartURL);
}

int OmniShellController::FindTabIndexByOmniId(const std::string& tab_id) const {
  if (tab_id.empty() || !browser_view_ || !browser_view_->browser()) {
    return TabStripModel::kNoTab;
  }
  TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
  if (!tsm) {
    return TabStripModel::kNoTab;
  }
  for (int i = 0; i < tsm->count(); ++i) {
    content::WebContents* wc = tsm->GetWebContentsAt(i);
    if (!wc) continue;
    if (auto* helper = OmniTabHelper::FromWebContents(wc)) {
      if (helper->omni_tab_id() == tab_id) {
        return i;
      }
    }
  }
  return TabStripModel::kNoTab;
}

void OmniShellController::MaybeAdoptUnclaimedMainTab(
    content::WebContents* wc,
    bool foreground_hint) {
  if (!active_ || !initialized_ || shell_mode_ != ShellMode::kMain || !wc ||
      !browser_view_ || !browser_view_->browser()) {
    return;
  }
  TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
  if (!tsm || tsm->GetIndexOfWebContents(wc) == TabStripModel::kNoTab) {
    return;
  }
  OmniTabHelper::CreateForWebContents(wc);
  OmniTabHelper* helper = OmniTabHelper::FromWebContents(wc);
  if (!helper || !helper->omni_tab_id().empty() ||
      helper->announced_to_shell()) {
    return;
  }

  GURL url = wc->GetVisibleURL();
  if (!url.is_valid() || url.is_empty() || url.IsAboutBlank()) {
    if (content::NavigationEntry* pending =
            wc->GetController().GetPendingEntry()) {
      url = pending->GetURL();
    }
  }
  if (!url.is_valid() || url.is_empty() || url.IsAboutBlank()) {
    url = helper->pending_nav_url();
  }
  if (!url.is_valid() || url.is_empty() || url.IsAboutBlank()) {
    url = wc->GetLastCommittedURL();
  }
  // Wait for renderer-initiated target="_blank" / rel="noopener" tabs to
  // receive their real target URL via DidStartNavigation / DidFinishNavigation.
  if (!url.is_valid() || url.is_empty() || url.IsAboutBlank()) {
    return;
  }
  if (url.SchemeIs(content::kChromeUIScheme) &&
      (url.host() == kOmniShellHost || url.host() == kOmniPrivateHost ||
       url.host() == kOmniWorkspaceHost)) {
    return;
  }
  // Keep initial startup newtab unclaimed until Omni Shell finishes its first
  // SyncViewport so the persisted active tab claims it cleanly.
  if (!has_explicit_stage_bounds_ && url.SchemeIs(content::kChromeUIScheme) &&
      (url.host() == "newtab" || url.host() == "omni-start")) {
    return;
  }

  helper->set_announced_to_shell(true);
  std::erase_if(unclaimed_startup_tabs_,
                [wc](const base::WeakPtr<content::WebContents>& w) {
                  return !w || w.get() == wc;
                });

  const std::string adopted_id =
      "tab_nat_" + base::NumberToString(next_adopted_tab_seq_++) + "_" +
      window_id_;
  helper->SetOmniTabId(adopted_id);

  const bool is_foreground =
      foreground_hint || (tsm->GetActiveWebContents() == wc);
  if (is_foreground) {
    pending_adopted_tab_id_ = adopted_id;
    pending_adopted_until_ = base::TimeTicks::Now() + base::Milliseconds(2500);
  }

  base::DictValue evt;
  evt.Set("tabId", adopted_id);
  if (url.SchemeIs(content::kChromeUIScheme) && url.host() == "newtab") {
    evt.Set("url", "omni://start");
  } else {
    evt.Set("url", url.spec());
  }
  evt.Set("disposition", is_foreground ? "foreground-tab" : "background-tab");
  DispatchOmniEvent("arc:webview-open-url", base::Value(std::move(evt)));
}

content::WebContents* OmniShellController::EnsureTabForOmniId(
    const std::string& tab_id,
    const GURL& url,
    bool activate,
    bool initial_muted) {
  if (!browser_view_ || !browser_view_->browser() || tab_id.empty()) {
    return nullptr;
  }
  TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
  int idx = FindTabIndexByOmniId(tab_id);
  content::WebContents* wc = nullptr;
  if (idx != TabStripModel::kNoTab) {
    wc = tsm->GetWebContentsAt(idx);
  } else {
    // Reuse an unclaimed startup/blank tab or a tab already loading `url`.
    // Never hijack an unclaimed tab that is already displaying an unrelated
    // external website (e.g. a target="_blank" tab mid-navigation).
    auto is_reusable_for_url = [&](content::WebContents* cand) {
      if (!cand || tsm->GetIndexOfWebContents(cand) == TabStripModel::kNoTab) {
        return false;
      }
      GURL vis = cand->GetVisibleURL();
      GURL comm = cand->GetLastCommittedURL();
      GURL pend;
      if (content::NavigationEntry* pe =
              cand->GetController().GetPendingEntry()) {
        pend = pe->GetURL();
      }
      if (url.is_valid() && (vis == url || comm == url || pend == url)) {
        return true;
      }
      auto is_blank_or_startup = [](const GURL& g) {
        if (!g.is_valid() || g.is_empty() || g.IsAboutBlank()) return true;
        if (g.SchemeIs(content::kChromeUIScheme) &&
            (g.host() == "newtab" || g.host() == "omni-start")) {
          return true;
        }
        return false;
      };
      return is_blank_or_startup(vis) && is_blank_or_startup(comm) &&
             is_blank_or_startup(pend);
    };

    for (auto it = unclaimed_startup_tabs_.begin();
         it != unclaimed_startup_tabs_.end();) {
      if (!(*it) ||
          tsm->GetIndexOfWebContents(it->get()) == TabStripModel::kNoTab) {
        it = unclaimed_startup_tabs_.erase(it);
        continue;
      }
      if (is_reusable_for_url(it->get())) {
        wc = it->get();
        unclaimed_startup_tabs_.erase(it);
        if (initial_muted) {
          SetTabAudioMuted(wc, true, TabMutedReason::kAudioIndicator,
                           std::string());
        }
        OmniTabHelper::CreateForWebContents(wc);
        OmniTabHelper::FromWebContents(wc)->SetOmniTabId(tab_id);
        GURL pend;
        if (content::NavigationEntry* pe =
                wc->GetController().GetPendingEntry()) {
          pend = pe->GetURL();
        }
        const bool already_loading_target =
            url.is_valid() &&
            (wc->GetLastCommittedURL() == url || wc->GetVisibleURL() == url ||
             pend == url);
        if (url.is_valid() && !already_loading_target) {
          wc->GetController().LoadURL(url, content::Referrer(),
                                      ui::PAGE_TRANSITION_TYPED, std::string());
        }
        break;
      }
      ++it;
    }
    if (!wc) {
      creating_omni_tab_ = true;
      wc = chrome::AddAndReturnTabAt(browser_view_->browser(), url, -1,
                                     activate);
      creating_omni_tab_ = false;
      if (wc) {
        if (initial_muted) {
          SetTabAudioMuted(wc, true, TabMutedReason::kAudioIndicator,
                           std::string());
        }
        OmniTabHelper::CreateForWebContents(wc);
        OmniTabHelper::FromWebContents(wc)->SetOmniTabId(tab_id);
      }
    }
  }
  if (activate && wc) {
    DetachWebContentsFromSplitPaneViews(wc);
    int current_idx = tsm->GetIndexOfWebContents(wc);
    if (current_idx != TabStripModel::kNoTab &&
        tsm->active_index() != current_idx) {
      tsm->ActivateTabAt(current_idx);
    }
  }
  return wc;
}

void OmniShellController::SyncViewport(const base::DictValue& layout_spec) {
  if (!active_ || !initialized_ || !browser_view_ || !browser_view_->browser()) {
    return;
  }
  const gfx::Rect prev_stage_bounds = stage_bounds_;
  const bool prev_has_explicit = has_explicit_stage_bounds_;
  const int prev_sidebar_offset = sidebar_offset_;
  const int prev_top_inset = top_inset_;
  const int prev_dia_right_inset = dia_right_inset_;
  const bool prev_peek_visible = peek_visible_;
  const gfx::Rect prev_peek_bounds = peek_bounds_;

  const base::AutoReset<bool> sync_guard(&syncing_viewport_, true);
  sidebar_offset_ = layout_spec.FindInt("sidebarOffset").value_or(sidebar_offset_);
  top_inset_ = layout_spec.FindInt("topInset").value_or(8);
  dia_right_inset_ = layout_spec.FindInt("diaRightInset").value_or(0);
  overlay_active_ = layout_spec.FindBool("overlayOccluded").value_or(false);
  top_peek_active_ =
      layout_spec.FindBool("topPeekActive").value_or(top_peek_active_);
  studio_active_ = layout_spec.FindBool("studioOccluded").value_or(false);
  command_above_peek_ = layout_spec.FindBool("commandAbovePeek").value_or(false);

  TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
  content::WebContents* prev_active_wc =
      tsm ? tsm->GetActiveWebContents() : nullptr;

  std::string focus_tab_id = layout_spec.FindString("focusTabId")
                                 ? *layout_spec.FindString("focusTabId")
                                 : "";
  const std::string* active_split_focus_ptr =
      layout_spec.FindString("activeSplitFocusTabId");
  std::string active_split_focus_id =
      active_split_focus_ptr ? *active_split_focus_ptr : "";

  // Protect a freshly adopted foreground target="_blank" tab from being
  // yanked back to the previous tab by an in-flight pre-adoption SyncViewport
  // (e.g. triggered by moving the mouse near the floating tab bar).
  bool preserve_pending_adopted_active = false;
  if (!pending_adopted_tab_id_.empty()) {
    const int adopted_idx = FindTabIndexByOmniId(pending_adopted_tab_id_);
    bool layout_mentions_adopted = (focus_tab_id == pending_adopted_tab_id_);
    if (!layout_mentions_adopted) {
      if (const base::ListValue* panes_chk = layout_spec.FindList("panes")) {
        for (const base::Value& p_val : *panes_chk) {
          if (const base::DictValue* pd = p_val.GetIfDict()) {
            if (const std::string* tid = pd->FindString("tabId");
                tid && *tid == pending_adopted_tab_id_) {
              layout_mentions_adopted = true;
              break;
            }
          }
        }
      }
    }
    if (adopted_idx == TabStripModel::kNoTab || layout_mentions_adopted ||
        base::TimeTicks::Now() > pending_adopted_until_) {
      pending_adopted_tab_id_.clear();
    } else if (tsm && tsm->active_index() == adopted_idx) {
      preserve_pending_adopted_active = true;
    }
  }

  struct ParsedPaneReq {
    std::string tab_id;
    gfx::Rect bounds;
    GURL url;
    raw_ptr<content::WebContents> wc = nullptr;
  };
  std::vector<ParsedPaneReq> active_panes;
  split_pane_rects_.clear();
  split_pane_tab_ids_.clear();
  split_gutter_rects_.clear();

  if (const base::ListValue* panes = layout_spec.FindList("panes")) {
    for (const base::Value& p_val : *panes) {
      const base::DictValue* pd = p_val.GetIfDict();
      if (!pd) continue;
      const std::string* tid = pd->FindString("tabId");
      if (!tid || tid->empty()) continue;
      int px = pd->FindInt("x").value_or(0);
      int py = pd->FindInt("y").value_or(0);
      int pw = pd->FindInt("width").value_or(0);
      int ph = pd->FindInt("height").value_or(0);
      if (pw <= 0 || ph <= 0) {
        if (const base::DictValue* r = pd->FindDict("rect")) {
          px = r->FindInt("x").value_or(px);
          py = r->FindInt("y").value_or(py);
          pw = r->FindInt("width").value_or(pw);
          ph = r->FindInt("height").value_or(ph);
        }
      }
      gfx::Rect pr(px, py, std::max(0, pw), std::max(0, ph));
      if (pr.width() > 0 && pr.height() > 0) {
        split_pane_rects_.push_back(pr);
        split_pane_tab_ids_.push_back(*tid);
      }
      GURL target_url = NormalizeOmniUrl(
          pd->FindString("url") ? *pd->FindString("url") : "");
      const bool req_muted = pd->FindBool("muted").value_or(false);
      content::WebContents* wc =
          EnsureTabForOmniId(*tid, target_url, false, req_muted);
      if (!wc) continue;
      if (pd->FindBool("forceNavigate").value_or(false) &&
          target_url.is_valid()) {
        wc->GetController().LoadURL(target_url, content::Referrer(),
                                    ui::PAGE_TRANSITION_TYPED, std::string());
      }
      if (const base::Value* boost_val = pd->Find("boost")) {
        OmniTabHelper::CreateForWebContents(wc);
        OmniTabHelper::FromWebContents(wc)->ApplyBoostDict(
            boost_val->GetIfDict());
      }
      if (!restored_tab_state_ids_.contains(*tid)) {
        restored_tab_state_ids_.insert(*tid);
        if (req_muted) {
          SetTabAudioMuted(wc, true, TabMutedReason::kAudioIndicator,
                           std::string());
        }
        if (pd->FindBool("readerMode").value_or(false)) {
          ToggleReaderMode(*tid, true);
        }
        if (pd->FindBool("mobileLite").value_or(false)) {
          SetMobileLite(*tid, true);
        }
      }
      if (pd->FindBool("hibernated").value_or(false) ||
          pd->FindBool("isStudio").value_or(false)) {
        continue;
      }
      if (wc->WasDiscarded()) {
        wc->GetController().SetNeedsReload();
        wc->GetController().LoadIfNecessary();
      }
      if (tsm) {
        int idx = tsm->GetIndexOfWebContents(wc);
        if (idx != TabStripModel::kNoTab) {
          if (auto existing_split = tsm->GetSplitForTab(idx)) {
            tsm->RemoveSplit(*existing_split);
          }
        }
      }
      ParsedPaneReq req;
      req.tab_id = *tid;
      req.bounds = pr;
      req.url = target_url;
      req.wc = wc;
      active_panes.push_back(std::move(req));
      // Defensive sanity ceiling against malformed IPC payloads; readable
      // limits are enforced softly by minimum pane dimensions (220x160px).
      constexpr size_t kMaxSanitySplitPanes = 64;
      if (active_panes.size() >= kMaxSanitySplitPanes) {
        break;
      }
    }
  }

  if (const base::ListValue* gutters = layout_spec.FindList("gutters")) {
    for (const base::Value& g_val : *gutters) {
      const base::DictValue* gd = g_val.GetIfDict();
      if (!gd) continue;
      int gx = gd->FindInt("x").value_or(0);
      int gy = gd->FindInt("y").value_or(0);
      int gw = gd->FindInt("width").value_or(0);
      int gh = gd->FindInt("height").value_or(0);
      if (gw > 0 && gh > 0) {
        split_gutter_rects_.emplace_back(gx, gy, gw, gh);
      }
    }
  }

  // Choose which pane renders inside MultiContentsView (mcv): explicit focusTabId
  // wins; otherwise preserve the current active WebContents if it belongs to the
  // active split group so mouse clicks inside a secondary pane don't churn NSViews.
  int focused_slot = -1;
  if (!active_panes.empty()) {
    if (!focus_tab_id.empty()) {
      for (size_t i = 0; i < active_panes.size(); ++i) {
        if (active_panes[i].tab_id == focus_tab_id) {
          focused_slot = static_cast<int>(i);
          break;
        }
      }
    }
    if (focused_slot < 0 && prev_active_wc) {
      for (size_t i = 0; i < active_panes.size(); ++i) {
        if (active_panes[i].wc == prev_active_wc) {
          focused_slot = static_cast<int>(i);
          break;
        }
      }
    }
    if (focused_slot < 0) {
      focused_slot = 0;
    }
  }

  if (focused_slot >= 0) {
    ParsedPaneReq& primary = active_panes[focused_slot];
    has_explicit_stage_bounds_ = true;
    stage_bounds_ = (primary.bounds.width() > 0 && primary.bounds.height() > 0)
                        ? primary.bounds
                        : gfx::Rect();
    if (tsm && primary.wc && !preserve_pending_adopted_active &&
        tsm->GetActiveWebContents() != primary.wc) {
      DetachWebContentsFromSplitPaneViews(primary.wc);
      int f_idx = tsm->GetIndexOfWebContents(primary.wc);
      if (f_idx != TabStripModel::kNoTab) {
        tsm->ActivateTabAt(f_idx);
      }
    }
  } else {
    has_explicit_stage_bounds_ = true;
    stage_bounds_ = gfx::Rect();
  }

  std::vector<SplitPaneLayoutItem> next_secondary_panes;
  if (active_panes.size() >= 2 && focused_slot >= 0) {
    content::WebContents* cur_active_wc =
        tsm ? tsm->GetActiveWebContents() : nullptr;
    for (size_t i = 0; i < active_panes.size(); ++i) {
      if (static_cast<int>(i) == focused_slot) continue;
      const ParsedPaneReq& sec = active_panes[i];
      if (!sec.wc || sec.wc == cur_active_wc || sec.bounds.width() <= 0 ||
          sec.bounds.height() <= 0) {
        continue;
      }
      SplitPaneLayoutItem item;
      item.tab_id = sec.tab_id;
      item.bounds = sec.bounds;
      item.wc = sec.wc;
      next_secondary_panes.push_back(std::move(item));
    }
  } else {
    split_chrome_hover_ = false;
    split_bar_pinned_ = false;
    split_chrome_zone_.clear();
    split_hovered_pane_tab_id_.clear();
    split_hover_outside_ticks_ = 0;
    focused_split_tab_id_.clear();
  }
  if (active_panes.size() >= 2) {
    split_bar_pinned_ =
        layout_spec.FindBool("splitBarPinned").value_or(split_bar_pinned_);
    if (split_bar_pinned_ && split_chrome_hover_ && split_chrome_zone_ == "dock") {
      ClearSplitChromeHover(true);
    }
    auto contains_pane = [&](const std::string& id) {
      if (id.empty()) return false;
      for (const ParsedPaneReq& pr : active_panes) {
        if (pr.tab_id == id) return true;
      }
      return false;
    };
    if (contains_pane(active_split_focus_id)) {
      focused_split_tab_id_ = active_split_focus_id;
    } else if (!focused_split_tab_id_.empty() &&
               !contains_pane(focused_split_tab_id_)) {
      focused_split_tab_id_.clear();
    }
  }

  bool secondary_changed =
      next_secondary_panes.size() != secondary_split_panes_.size();
  if (!secondary_changed) {
    for (size_t i = 0; i < next_secondary_panes.size(); ++i) {
      if (next_secondary_panes[i].tab_id != secondary_split_panes_[i].tab_id ||
          next_secondary_panes[i].bounds != secondary_split_panes_[i].bounds ||
          next_secondary_panes[i].wc != secondary_split_panes_[i].wc) {
        secondary_changed = true;
        break;
      }
    }
  }

  // Reconcile OmniSplitPaneWebView attachments while strictly maintaining the
  // invariant that no WebContents is simultaneously hosted by two WebViews.
  for (size_t i = 0; i < split_pane_views_.size(); ++i) {
    OmniSplitPaneWebView* pv = split_pane_views_[i];
    if (!pv) continue;
    if (i >= next_secondary_panes.size() ||
        pv->web_contents() != next_secondary_panes[i].wc) {
      if (pv->web_contents()) {
        pv->SetWebContents(nullptr);
      }
      pv->SetOmniTabId(std::string());
      if (pv->GetVisible()) {
        pv->SetVisible(false);
      }
    }
  }
  Profile* profile = browser_view_->browser()->GetProfile();
  while (split_pane_views_.size() < next_secondary_panes.size()) {
    auto pv = std::make_unique<OmniSplitPaneWebView>(
        profile, weak_factory_.GetWeakPtr());
    pv->SetVisible(false);
    OmniSplitPaneWebView* raw_pv = browser_view_->AddChildView(std::move(pv));
    split_pane_views_.push_back(raw_pv);
  }
  for (size_t i = 0; i < next_secondary_panes.size(); ++i) {
    OmniSplitPaneWebView* pv = split_pane_views_[i];
    const SplitPaneLayoutItem& item = next_secondary_panes[i];
    pv->SetOmniTabId(item.tab_id);
    if (pv->web_contents() != item.wc) {
      pv->SetWebContents(item.wc);
    }
    if (item.wc) {
      item.wc->UpdateWebContentsVisibility(content::Visibility::VISIBLE);
    }
  }
  secondary_split_panes_ = std::move(next_secondary_panes);

  // Keep a small reusable warm pool of hidden secondary WebViews while
  // reclaiming excess NSViews/Aura layers after closing large split grids.
  constexpr size_t kMaxIdleSplitPanePool = 6;
  const size_t target_pool_size =
      std::max(secondary_split_panes_.size(), kMaxIdleSplitPanePool);
  while (split_pane_views_.size() > target_pool_size) {
    OmniSplitPaneWebView* excess = split_pane_views_.back();
    split_pane_views_.pop_back();
    if (excess) {
      if (excess->web_contents()) {
        excess->SetWebContents(nullptr);
      }
      excess->SetOmniTabId(std::string());
      excess->DetachController();
      excess->SetVisible(false);
      if (excess->parent()) {
        excess->parent()->RemoveChildViewT(excess);
      }
    }
  }

  // Sync Peek modal WebView.
  if (const base::DictValue* peek = layout_spec.FindDict("peek")) {
    bool active = peek->FindBool("active").value_or(false);
    bool hide_only = peek->FindBool("hideOnly").value_or(false);
    const std::string* purl = peek->FindString("url");
    peek_visible_ = active && !hide_only;
    if (!active) {
      peek_url_.clear();
    } else if (purl && !purl->empty() && peek_web_view_) {
      if (peek_url_ != *purl) {
        peek_url_ = *purl;
        peek_web_view_->LoadPeekUrl(NormalizeOmniUrl(*purl));
      }
      peek_bounds_ = gfx::Rect(peek->FindInt("x").value_or(0),
                               peek->FindInt("y").value_or(0),
                               peek->FindInt("width").value_or(0),
                               peek->FindInt("height").value_or(0));
    }
  } else {
    peek_visible_ = false;
    peek_url_.clear();
  }

  const bool active_tab_changed =
      tsm && tsm->GetActiveWebContents() != prev_active_wc;
  const bool layout_changed =
      !prev_has_explicit ||
      prev_stage_bounds != stage_bounds_ ||
      prev_sidebar_offset != sidebar_offset_ ||
      prev_top_inset != top_inset_ ||
      prev_dia_right_inset != dia_right_inset_ ||
      prev_peek_visible != peek_visible_ ||
      prev_peek_bounds != peek_bounds_ ||
      secondary_changed ||
      active_tab_changed;
  if (layout_changed) {
    browser_view_->InvalidateLayout();
    browser_view_->DeprecatedLayoutImmediately();
  } else {
    UpdateZOrder();
  }
  if (active_tab_changed && browser_view_->GetWidget() &&
      !browser_view_->GetWidget()->IsClosed()) {
    browser_view_->GetWidget()->ReorderNativeViews();
  }
  const bool shell_modal_active =
      (overlay_active_ && (!peek_visible_ || command_above_peek_)) ||
      studio_active_;
  const bool top_overlay_now =
      overlay_active_ || top_peek_active_ || studio_active_ || floating_open_ ||
      split_chrome_hover_ || split_dragging_ || stage_bounds_.IsEmpty();
  if (shell_modal_active) {
    FocusShellWebView();
  } else if (peek_visible_ && !command_above_peek_ && peek_web_view_) {
    FocusPeekWebView();
  } else if (!top_overlay_now) {
    if (preserve_pending_adopted_active) {
      if (content::WebContents* awc =
              GetWebContentsForOmniTabId(pending_adopted_tab_id_)) {
        FocusWebContents(awc);
      }
    } else if (!focus_tab_id.empty()) {
      if (content::WebContents* fwc = GetWebContentsForOmniTabId(focus_tab_id)) {
        FocusWebContents(fwc);
      }
    } else if (active_tab_changed) {
      if (content::WebContents* active_wc = GetActiveWebContents()) {
        FocusWebContents(active_wc);
      }
    }
  }
  StartOrStopShellOverlayWatchdog();
}

void OmniShellController::SetOverlayActive(const base::DictValue& payload) {
  const bool was_shell_modal =
      (overlay_active_ && (!peek_visible_ || command_above_peek_)) ||
      studio_active_;
  overlay_active_ = payload.FindBool("active").value_or(false);
  top_peek_active_ = payload.FindBool("topPeek").value_or(false);
  if (std::optional<bool> peek_focused =
          payload.FindBool("topPeekInputFocused")) {
    top_peek_input_focused_ = top_peek_active_ && *peek_focused;
  } else if (!top_peek_active_) {
    top_peek_input_focused_ = false;
  }
  studio_active_ = payload.FindBool("studio").value_or(false);
  command_above_peek_ = payload.FindBool("commandAbovePeek").value_or(false);
  if (!top_peek_active_ && top_edge_hover_) {
    top_edge_hover_ = false;
    top_peek_input_focused_ = false;
    top_edge_outside_ticks_ = 0;
    top_edge_watchdog_timer_.Stop();
  }
  if (overlay_active_ || top_peek_active_ || studio_active_ ||
      split_pane_rects_.size() < 2) {
    split_chrome_hover_ = false;
    split_chrome_zone_.clear();
    split_hovered_pane_tab_id_.clear();
    split_hover_outside_ticks_ = 0;
  } else if (std::optional<bool> sh = payload.FindBool("splitHover")) {
    split_chrome_hover_ = *sh;
    if (!split_chrome_hover_) {
      split_chrome_zone_.clear();
      split_hovered_pane_tab_id_.clear();
      split_hover_outside_ticks_ = 0;
    }
  }
  UpdateZOrder();
  const bool is_shell_modal =
      (overlay_active_ && (!peek_visible_ || command_above_peek_)) ||
      studio_active_;
  if (is_shell_modal) {
    FocusShellWebView();
  } else if (was_shell_modal) {
    if (peek_visible_ && !command_above_peek_ && peek_web_view_) {
      FocusPeekWebView();
    } else if (content::WebContents* active_wc = GetActiveWebContents()) {
      FocusWebContents(active_wc);
    }
  }
  StartOrStopShellOverlayWatchdog();
}

base::DictValue OmniShellController::EnsureWebPaneInteractive(
    const base::DictValue& payload) {
  base::DictValue res;
  res.Set("ok", false);
  if (!active_ || !initialized_ || !browser_view_ ||
      !browser_view_->GetWidget() || browser_view_->GetWidget()->IsClosed()) {
    return res;
  }
  overlay_active_ = false;
  top_peek_active_ = false;
  top_peek_input_focused_ = false;
  top_edge_hover_ = false;
  top_edge_outside_ticks_ = 0;
  top_edge_watchdog_timer_.Stop();
  studio_active_ = false;
  split_chrome_hover_ = false;
  split_chrome_zone_.clear();
  split_hovered_pane_tab_id_.clear();
  split_hover_outside_ticks_ = 0;
  split_dragging_ = false;

  const bool forward_click = payload.FindBool("forwardClick").value_or(false);
  const bool has_wheel = payload.FindDict("forwardWheel") != nullptr;
  if (floating_open_) {
    int pointer_x = sidebar_width_ + 100;
    if (std::optional<double> cx = payload.FindDouble("clientX")) {
      pointer_x = static_cast<int>(std::lround(*cx));
    } else {
      gfx::Point pt = display::Screen::Get()->GetCursorScreenPoint();
      views::View::ConvertPointFromScreen(browser_view_, &pt);
      pointer_x = pt.x();
    }
    if (pointer_x > sidebar_width_ + 6 || forward_click || has_wheel) {
      floating_open_ = false;
      floating_outside_ticks_ = 0;
      base::DictValue leave_payload;
      leave_payload.Set("relX", pointer_x);
      leave_payload.Set("instant", true);
      SendOmniCommand("edge-hover-leave", std::move(leave_payload));
    }
  }

  UpdateZOrder();
  browser_view_->GetWidget()->ReorderNativeViews();

  content::WebContents* target_wc = nullptr;
  if (const std::string* tid = payload.FindString("tabId");
      tid && !tid->empty()) {
    target_wc = GetWebContentsForOmniTabId(*tid);
    if (target_wc && split_pane_rects_.size() >= 2) {
      const bool in_split = std::find(split_pane_tab_ids_.begin(),
                                      split_pane_tab_ids_.end(),
                                      *tid) != split_pane_tab_ids_.end();
      if (in_split) {
        focused_split_tab_id_ = *tid;
      }
    }
  }
  if (!target_wc) {
    target_wc = GetActiveWebContents();
  }
  if (target_wc) {
    FocusWebContents(target_wc);
  }
  StartOrStopShellOverlayWatchdog();
  res.Set("ok", true);
  res.Set("focused", target_wc != nullptr);
  return res;
}

void OmniShellController::NotifySidebarHoverState(
    const base::DictValue& payload) {
  const std::optional<bool> hidden_opt = payload.FindBool("sidebarHidden");
  if (hidden_opt.has_value()) {
    sidebar_hidden_ = *hidden_opt;
  }
  const std::string* state = payload.FindString("sidebarState");
  const std::optional<bool> floating_flag = payload.FindBool("floatingOpen");
  if (floating_flag.has_value() || state != nullptr) {
    floating_open_ =
        floating_flag.value_or(false) || (state && *state == "floating");
  } else if (hidden_opt.has_value() && !*hidden_opt) {
    floating_open_ = false;
  }
  if (std::optional<int> width = payload.FindInt("sidebarWidth")) {
    const int clamped = std::clamp(*width, 210, 420);
    sidebar_width_ = clamped;
    auxiliary_sidebar_width_ = clamped;
  }
  if (hidden_opt.has_value() && shell_mode_ != ShellMode::kMain &&
      shell_mode_ != ShellMode::kLittleArc) {
    auxiliary_sidebar_collapsed_ = sidebar_hidden_;
  }
  if (std::optional<bool> split_hover = payload.FindBool("splitHover")) {
    if (split_pane_rects_.size() < 2) {
      split_chrome_hover_ = false;
      split_chrome_zone_.clear();
      split_hovered_pane_tab_id_.clear();
      split_hover_outside_ticks_ = 0;
    } else {
      split_chrome_hover_ = *split_hover;
      if (!split_chrome_hover_) {
        split_chrome_zone_.clear();
        split_hovered_pane_tab_id_.clear();
        split_hover_outside_ticks_ = 0;
      } else if (const std::string* pane_id =
                     payload.FindString("hoveredPaneTabId")) {
        split_hovered_pane_tab_id_ = *pane_id;
        split_chrome_zone_ = pane_id->empty() ? "dock" : "pane-header";
      }
    }
  }
  if (std::optional<bool> split_drag = payload.FindBool("splitDragging")) {
    split_dragging_ = *split_drag;
  }
  if ((floating_open_ || !sidebar_hidden_) && top_edge_hover_) {
    top_edge_hover_ = false;
    top_peek_input_focused_ = false;
    top_edge_outside_ticks_ = 0;
    top_edge_watchdog_timer_.Stop();
  }
  UpdateZOrder();
  StartOrStopShellOverlayWatchdog();
}

base::DictValue OmniShellController::GetLayerHitTestState() const {
  base::DictValue res;
  const gfx::Rect effective_stage =
      browser_view_ ? GetStageBounds(browser_view_->GetLocalBounds())
                    : stage_bounds_;
  const bool top_overlay = overlay_active_ || top_peek_active_ ||
                           studio_active_ || floating_open_ ||
                           split_chrome_hover_ || split_dragging_ ||
                           effective_stage.IsEmpty();
  bool mcv_above_shell = false;
  if (browser_view_ && omni_shell_web_view_ &&
      browser_view_->multi_contents_view()) {
    const std::optional<size_t> mcv_idx =
        browser_view_->GetIndexOf(browser_view_->multi_contents_view());
    const std::optional<size_t> shell_idx =
        browser_view_->GetIndexOf(omni_shell_web_view_);
    if (mcv_idx.has_value() && shell_idx.has_value()) {
      mcv_above_shell = *mcv_idx > *shell_idx;
    }
  }
  res.Set("overlayActive", overlay_active_);
  res.Set("topPeekActive", top_peek_active_);
  res.Set("studioActive", studio_active_);
  res.Set("floatingOpen", floating_open_);
  res.Set("splitChromeHover", split_chrome_hover_);
  res.Set("splitDragging", split_dragging_);
  res.Set("topEdgeHover", top_edge_hover_);
  res.Set("sidebarHidden", sidebar_hidden_);
  res.Set("focusedSplitTabId", focused_split_tab_id_);
  res.Set("peekVisible", peek_visible_);
  res.Set("topOverlay", top_overlay);
  res.Set("mcvAboveShell", mcv_above_shell);
  res.Set("stageX", effective_stage.x());
  res.Set("stageY", effective_stage.y());
  res.Set("stageW", effective_stage.width());
  res.Set("stageH", effective_stage.height());
  return res;
}

content::WebContents* OmniShellController::GetWebContentsForOmniTabId(
    const std::string& tab_id) const {
  if (!browser_view_ || !browser_view_->browser()) return nullptr;
  if (tab_id == "peek_active" && peek_web_view_ &&
      peek_web_view_->has_web_contents()) {
    return peek_web_view_->GetWebContents();
  }
  int idx = FindTabIndexByOmniId(tab_id);
  if (idx == TabStripModel::kNoTab) return nullptr;
  return browser_view_->browser()->GetTabStripModel()->GetWebContentsAt(idx);
}

void OmniShellController::EmitZoomChangedEvent(content::WebContents* wc,
                                               const std::string& tab_id,
                                               base::DictValue* out_res) {
  if (!wc) {
    return;
  }
  std::string resolved_tab_id = tab_id;
  if (resolved_tab_id.empty()) {
    if (auto* h = OmniTabHelper::FromWebContents(wc)) {
      resolved_tab_id = h->omni_tab_id();
    }
  }
  const double level = zoom::ZoomController::GetZoomLevelForWebContents(wc);
  const double factor = blink::ZoomLevelToZoomFactor(level);
  double percent = factor * 100.0;
  if (auto* zc = zoom::ZoomController::FromWebContents(wc)) {
    percent = static_cast<double>(zc->GetZoomPercent());
  }
  const int zoom_pct = static_cast<int>(std::lround(percent));
  base::DictValue evt;
  evt.Set("type", "zoom-changed");
  evt.Set("tabId", resolved_tab_id);
  evt.Set("zoomFactor", factor);
  evt.Set("zoomPercent", zoom_pct);
  DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
  if (out_res) {
    out_res->Set("zoomFactor", factor);
    out_res->Set("zoomPercent", zoom_pct);
  }
}

content::WebContents* OmniShellController::GetActiveWebContents() const {
  if (!browser_view_ || !browser_view_->browser()) return nullptr;
  TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
  if (!tsm) return nullptr;
  content::WebContents* primary_wc = tsm->GetActiveWebContents();
  if (shell_mode_ == ShellMode::kMain && !focused_split_tab_id_.empty() &&
      !secondary_split_panes_.empty()) {
    if (content::WebContents* split_wc =
            GetWebContentsForOmniTabId(focused_split_tab_id_)) {
      if (split_wc == primary_wc) {
        return split_wc;
      }
      for (const SplitPaneLayoutItem& sec : secondary_split_panes_) {
        if (sec.wc == split_wc) {
          return split_wc;
        }
      }
    }
  }
  return primary_wc;
}

std::vector<content::WebContents*>
OmniShellController::GetAllOpenTabWebContents() const {
  std::vector<content::WebContents*> list;
  if (!browser_view_ || !browser_view_->browser() ||
      !browser_view_->browser()->GetTabStripModel()) {
    return list;
  }
  TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
  for (int i = 0; i < tsm->count(); ++i) {
    if (content::WebContents* wc = tsm->GetWebContentsAt(i)) {
      list.push_back(wc);
    }
  }
  return list;
}

namespace {

bool DiscardWebContentsSafely(content::WebContents* wc,
                              TabStripModel* tsm,
                              bool allow_close_fallback) {
  if (!wc) return false;
  if (wc->WasDiscarded()) return true;
  if (auto* lifecycle_unit =
          resource_coordinator::TabLifecycleUnitExternal::FromWebContents(wc)) {
    if (lifecycle_unit->DiscardTab(
            ::mojom::LifecycleUnitDiscardReason::EXTERNAL)) {
      return true;
    }
  }
  if (allow_close_fallback && tsm) {
    int idx = tsm->GetIndexOfWebContents(wc);
    if (idx != TabStripModel::kNoTab && idx != tsm->active_index() &&
        tsm->count() > 1) {
      tsm->CloseWebContentsAt(idx, TabCloseTypes::CLOSE_NONE);
      return true;
    }
  }
  return false;
}

}  // namespace

base::DictValue OmniShellController::HandleTabAction(
    const base::DictValue& payload) {
  base::DictValue res;
  res.Set("ok", false);
  if (!browser_view_ || !browser_view_->browser()) return res;

  const std::string* act_ptr = payload.FindString("action");
  std::string action = act_ptr ? *act_ptr : "";
  std::string tab_id =
      payload.FindString("tabId") ? *payload.FindString("tabId") : "";

  content::WebContents* wc = nullptr;
  if (tab_id == "peek_active" && peek_web_view_ &&
      peek_web_view_->has_web_contents()) {
    wc = peek_web_view_->GetWebContents();
  } else {
    wc = tab_id.empty() ? GetActiveWebContents()
                        : GetWebContentsForOmniTabId(tab_id);
  }

  if (action == "navigate" || action == "reset-pinned") {
    std::string raw_url = payload.FindString("url")
                              ? *payload.FindString("url")
                              : (payload.FindString("value")
                                     ? *payload.FindString("value")
                                     : "");
    GURL target = NormalizeOmniUrl(raw_url);
    if (!wc && !tab_id.empty()) {
      wc = EnsureTabForOmniId(tab_id, target, true);
    } else if (wc && target.is_valid()) {
      wc->GetController().LoadURL(target, content::Referrer(),
                                  ui::PAGE_TRANSITION_TYPED, std::string());
    }
    res.Set("ok", wc != nullptr);
    return res;
  }

  if (!wc) return res;

  if (action == "focus") {
    int idx = browser_view_->browser()
                  ->GetTabStripModel()
                  ->GetIndexOfWebContents(wc);
    if (idx != TabStripModel::kNoTab) {
      browser_view_->browser()->GetTabStripModel()->ActivateTabAt(idx);
      res.Set("ok", true);
    }
  } else if (action == "close") {
    if (!tab_id.empty()) {
      restored_tab_state_ids_.erase(tab_id);
      reader_mode_tabs_.erase(tab_id);
      mobile_lite_tabs_.erase(tab_id);
    }
    TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
    int idx = tsm->GetIndexOfWebContents(wc);
    if (idx != TabStripModel::kNoTab) {
      if (tsm->count() > 1) {
        tsm->CloseWebContentsAt(idx, TabCloseTypes::CLOSE_NONE);
      } else {
        // Keep browser window alive when last tab closes in Omni Spatial UI.
        if (auto* helper = OmniTabHelper::FromWebContents(wc)) {
          helper->SetOmniTabId("");
          helper->set_announced_to_shell(false);
        }
        unclaimed_startup_tabs_.push_back(wc->GetWeakPtr());
        wc->GetController().LoadURL(GURL(kOmniStartURL), content::Referrer(),
                                    ui::PAGE_TRANSITION_TYPED, std::string());
      }
      res.Set("ok", true);
    }
  } else if (action == "back") {
    if (wc->GetController().CanGoBack()) {
      wc->GetController().GoBack();
      res.Set("ok", true);
    }
  } else if (action == "forward") {
    if (wc->GetController().CanGoForward()) {
      wc->GetController().GoForward();
      res.Set("ok", true);
    }
  } else if (action == "get-nav-history") {
    const std::string* dir = payload.FindString("direction");
    const int limit = payload.FindInt("limit").value_or(15);
    return BuildOmniNavHistoryDict(wc, dir ? *dir : "back", limit);
  } else if (action == "go-to-index") {
    std::optional<int> idx = payload.FindInt("index");
    if (!idx.has_value()) idx = payload.FindInt("value");
    res.Set("ok", ExecuteOmniGoToNavIndex(wc, idx));
  } else if (action == "reload" || action == "hard-reload" ||
             action == "empty-cache-hard-reload" || action == "stop") {
    res.Set("ok", ExecuteOmniReloadAction(wc, action));
  } else if (action == "mute" || action == "toggle-mute" ||
             action == "set-muted") {
    bool muted = payload.FindBool("value").value_or(
        payload.FindBool("muted").value_or(!wc->IsAudioMuted()));
    SetTabAudioMuted(wc, muted, TabMutedReason::kAudioIndicator,
                     std::string());
    if (auto* helper = OmniTabHelper::FromWebContents(wc)) {
      helper->EmitTabState();
    }
    res.Set("ok", true);
    res.Set("muted", muted);
    res.Set("isMuted", muted);
  } else if (action == "hibernate") {
    if (!tab_id.empty()) {
      restored_tab_state_ids_.erase(tab_id);
      reader_mode_tabs_.erase(tab_id);
      mobile_lite_tabs_.erase(tab_id);
    }
    DetachWebContentsFromSplitPaneViews(wc);
    TabStripModel* tsm = browser_view_ && browser_view_->browser()
                             ? browser_view_->browser()->GetTabStripModel()
                             : nullptr;
    const bool discarded = DiscardWebContentsSafely(
        wc, tsm, /*allow_close_fallback=*/tab_id != "peek_active");
    res.Set("ok", discarded);
  } else if (action == "find" || action == "find-prev") {
    std::string q =
        payload.FindString("value") ? *payload.FindString("value") : "";
    if (q.empty()) {
      if (auto* find_helper =
              find_in_page::FindTabHelper::FromWebContents(wc)) {
        find_helper->StopFinding(find_in_page::SelectionAction::kClear);
      } else {
        wc->StopFinding(content::STOP_FIND_ACTION_CLEAR_SELECTION);
      }
      res.Set("ok", true);
    } else if (auto* find_helper =
                   find_in_page::FindTabHelper::FromWebContents(wc)) {
      const bool find_next =
          payload.FindBool("findNext").value_or(action == "find-prev");
      find_helper->StartFinding(base::UTF8ToUTF16(q), action == "find", false,
                                find_next, find_next);
      res.Set("ok", true);
    }
  } else if (action == "stop-find") {
    if (auto* find_helper = find_in_page::FindTabHelper::FromWebContents(wc)) {
      find_helper->StopFinding(find_in_page::SelectionAction::kClear);
    } else {
      wc->StopFinding(content::STOP_FIND_ACTION_CLEAR_SELECTION);
    }
    res.Set("ok", true);
  } else if (action == "zoom-in" || action == "zoom-out" ||
             action == "zoom-reset") {
    const content::PageZoom zoom_dir =
        action == "zoom-in"
            ? content::PAGE_ZOOM_IN
            : (action == "zoom-out" ? content::PAGE_ZOOM_OUT
                                    : content::PAGE_ZOOM_RESET);
    zoom::PageZoom::Zoom(wc, zoom_dir);
    EmitZoomChangedEvent(wc, tab_id, &res);
    res.Set("ok", true);
  } else if (action == "print") {
    chrome::Print(browser_view_->browser());
    res.Set("ok", true);
  } else if (action == "apply-boost") {
    OmniTabHelper::CreateForWebContents(wc);
    OmniTabHelper::FromWebContents(wc)->ApplyBoostDict(
        payload.FindDict("value"));
    res.Set("ok", true);
  } else if (action == "start-zap") {
    OmniTabHelper::CreateForWebContents(wc);
    OmniTabHelper::FromWebContents(wc)->StartZapMode();
    res.Set("ok", true);
  } else if (action == "deliver-inline-write") {
    const std::string* req_id = payload.FindString("reqId");
    const std::string* txt = payload.FindString("text");
    const std::string* err = payload.FindString("error");
    if (auto* helper = OmniTabHelper::FromWebContents(wc)) {
      helper->DeliverInlineWriteResult(req_id ? *req_id : "",
                                       txt ? *txt : "", err ? *err : "");
      res.Set("ok", true);
    }
  } else if (action == "deliver-selection-ai") {
    const std::string* req_id = payload.FindString("reqId");
    const std::string* txt = payload.FindString("text");
    const std::string* target_lang = payload.FindString("targetLanguage");
    const std::string* err = payload.FindString("error");
    if (auto* helper = OmniTabHelper::FromWebContents(wc)) {
      helper->DeliverSelectionAiResult(req_id ? *req_id : "",
                                       txt ? *txt : "",
                                       target_lang ? *target_lang : "",
                                       err ? *err : "");
      res.Set("ok", true);
    }
  }
  return res;
}

base::DictValue OmniShellController::HandlePeekNavAction(
    const base::DictValue& payload) {
  base::DictValue res;
  res.Set("ok", false);
  res.Set("url", "");
  res.Set("canGoBack", false);
  res.Set("canGoForward", false);

  content::WebContents* pwc =
      (peek_web_view_ && peek_web_view_->has_web_contents())
          ? peek_web_view_->GetWebContents()
          : nullptr;
  if (!pwc) {
    return res;
  }

  const std::string* act_ptr = payload.FindString("action");
  const std::string action =
      act_ptr ? base::ToLowerASCII(
                    std::string(base::TrimWhitespaceASCII(*act_ptr,
                                                          base::TRIM_ALL)))
              : "";
  content::NavigationController& ctrl = pwc->GetController();
  bool ok = false;
  if (action == "back") {
    if (ctrl.CanGoBack()) {
      ctrl.GoBack();
    }
    ok = true;
  } else if (action == "forward") {
    if (ctrl.CanGoForward()) {
      ctrl.GoForward();
    }
    ok = true;
  } else if (action == "get-nav-history") {
    const std::string* dir = payload.FindString("direction");
    const int limit = payload.FindInt("limit").value_or(15);
    return BuildOmniNavHistoryDict(pwc, dir ? *dir : "back", limit);
  } else if (action == "go-to-index") {
    std::optional<int> idx = payload.FindInt("index");
    if (!idx.has_value()) idx = payload.FindInt("value");
    ok = ExecuteOmniGoToNavIndex(pwc, idx);
  } else if (action == "reload" || action == "hard-reload" ||
             action == "empty-cache-hard-reload" || action == "stop") {
    ok = ExecuteOmniReloadAction(pwc, action);
  } else if (action == "get-url") {
    ok = true;
  }

  std::string live_url =
      pwc->GetVisibleURL().is_valid() ? pwc->GetVisibleURL().spec() : "";
  if (live_url.empty() || live_url == "about:blank") {
    live_url = peek_url_;
  }
  res.Set("ok", ok);
  res.Set("url", live_url);
  res.Set("canGoBack", ctrl.CanGoBack());
  res.Set("canGoForward", ctrl.CanGoForward());
  return res;
}

base::DictValue OmniShellController::HandleWindowControl(
    const base::DictValue& payload) {
  base::DictValue res;
  res.Set("ok", false);
  res.Set("focused", false);
  res.Set("maximized", false);
  res.Set("fullscreen", false);
  res.Set("fullScreen", false);
  views::Widget* widget = browser_view_ ? browser_view_->GetWidget() : nullptr;
  if (!widget || widget->IsClosed()) {
    return res;
  }

  const std::string action =
      payload.FindString("action") ? *payload.FindString("action") : "";
  const bool alt_key = payload.FindBool("altKey").value_or(false);
  if (action == "close") {
    widget->Close();
    res.Set("ok", true);
    if (widget->IsClosed()) {
      return res;
    }
  } else if (action == "minimize") {
    widget->Minimize();
    res.Set("ok", true);
  } else if (action == "zoom") {
    if (alt_key) {
      if (widget->IsFullscreen()) {
        widget->SetFullscreen(false);
      } else if (widget->IsMaximized()) {
        widget->Restore();
      } else {
        widget->Maximize();
      }
    } else {
      widget->SetFullscreen(!widget->IsFullscreen());
    }
    res.Set("ok", true);
  } else if (action == "toggle-maximize") {
    if (widget->IsFullscreen()) {
      widget->SetFullscreen(false);
    } else if (alt_key) {
      widget->SetFullscreen(true);
    } else if (widget->IsMaximized()) {
      widget->Restore();
    } else {
      widget->Maximize();
    }
    res.Set("ok", true);
  } else if (action == "drag-begin" || action == "drag-end") {
    res.Set("ok", true);
  } else if (action == "get-state") {
    res.Set("ok", true);
  }
  const bool is_closed = widget->IsClosed();
  const bool focused = !is_closed && widget->IsActive();
  const bool maximized = !is_closed && widget->IsMaximized();
  const bool fullscreen = !is_closed && widget->IsFullscreen();
  res.Set("focused", focused);
  res.Set("maximized", maximized);
  res.Set("fullscreen", fullscreen);
  res.Set("fullScreen", fullscreen);
  return res;
}

base::DictValue OmniShellController::GetWindowMetrics() const {
  base::DictValue res;
  gfx::Rect bounds = browser_view_ ? browser_view_->GetLocalBounds() : gfx::Rect();
  res.Set("width", bounds.width());
  res.Set("height", bounds.height());
  res.Set("fullscreen", browser_view_ && browser_view_->GetWidget() &&
                            browser_view_->GetWidget()->IsFullscreen());
  return res;
}

void OmniShellController::SetWindowBackgroundColor(
    const std::string& hex_or_theme) {
  if (!browser_view_) return;
  SkColor c = SkColorSetRGB(0x16, 0x16, 0x1b);
  if (ParseHexOrRgbColor(hex_or_theme, &c)) {
    browser_view_->SetBackground(views::CreateSolidBackground(c));
    browser_view_->SchedulePaint();
  }
}

void OmniShellController::ToggleTrafficLights(bool visible) {
  // Handled directly inside Omni DOM header; keep native NSWindow buttons hidden.
}

void OmniShellController::OpenLittleArc(const GURL& url) {
  if (!browser_view_ || !browser_view_->browser()) return;
  PendingShellLaunch& pending = GetPendingRegularLaunch();
  pending.mode = ShellMode::kLittleArc;
  pending.initial_url =
      url.is_valid() ? url : GURL("https://www.google.com");
  pending.space_id.clear();
  BrowserWindowInterface* new_win = chrome::OpenEmptyWindow(
      browser_view_->browser()->GetProfile()->GetOriginalProfile(), false);
  if (new_win && new_win->GetWindow()) {
    gfx::Rect parent_bounds = browser_view_->GetWidget()
                                  ? browser_view_->GetWidget()->GetWindowBoundsInScreen()
                                  : gfx::Rect(100, 100, 1280, 900);
    int w = 960;
    int h = 720;
    int x = parent_bounds.x() + std::max(24, (parent_bounds.width() - w) / 2);
    int y = parent_bounds.y() + std::max(24, (parent_bounds.height() - h) / 2);
    new_win->GetWindow()->SetBounds(gfx::Rect(x, y, w, h));
  }
}

base::DictValue OmniShellController::SyncLittleArc(
    const base::DictValue& payload) {
  base::DictValue res;
  res.Set("ok", false);
  content::WebContents* wc = GetActiveWebContents();
  const std::string* act_ptr = payload.FindString("action");
  std::string action = act_ptr ? *act_ptr : "";
  if (action == "overlay") {
    overlay_active_ = payload.FindBool("active").value_or(false);
    LayoutViews();
    res.Set("ok", true);
    return res;
  }
  if (!wc) return res;
  if (action == "get-nav-history") {
    const std::string* dir = payload.FindString("direction");
    const int limit = payload.FindInt("limit").value_or(15);
    return BuildOmniNavHistoryDict(wc, dir ? *dir : "back", limit);
  }
  if (action == "go-to-index") {
    std::optional<int> idx = payload.FindInt("index");
    if (!idx.has_value()) idx = payload.FindInt("value");
    res.Set("ok", ExecuteOmniGoToNavIndex(wc, idx));
    res.Set("canGoBack", wc->GetController().CanGoBack());
    res.Set("canGoForward", wc->GetController().CanGoForward());
    return res;
  }
  if (action == "navigate") {
    const std::string* raw_url = payload.FindString("url");
    if (raw_url && !raw_url->empty()) {
      GURL target = NormalizeOmniUrl(*raw_url);
      if (target.is_valid()) {
        wc->GetController().LoadURL(target, content::Referrer(),
                                    ui::PAGE_TRANSITION_TYPED, std::string());
      }
    }
    UpdateZOrder();
    if (!overlay_active_ && !aux_find_bar_open_) {
      wc->Focus();
    }
  } else if (action == "back") {
    if (wc->GetController().CanGoBack()) {
      wc->GetController().GoBack();
    }
  } else if (action == "forward") {
    if (wc->GetController().CanGoForward()) {
      wc->GetController().GoForward();
    }
  } else if (action == "reload" || action == "hard-reload" ||
             action == "empty-cache-hard-reload" || action == "stop") {
    ExecuteOmniReloadAction(wc, action);
  }
  res.Set("ok", true);
  res.Set("canGoBack", wc->GetController().CanGoBack());
  res.Set("canGoForward", wc->GetController().CanGoForward());
  return res;
}

void OmniShellController::PromoteLittleArc(const base::DictValue& payload) {
  content::WebContents* wc = GetActiveWebContents();
  std::string live_url =
      (wc && wc->GetVisibleURL().is_valid())
          ? wc->GetVisibleURL().spec()
          : (payload.FindString("url") ? *payload.FindString("url") : "");
  std::string live_title =
      wc ? base::UTF16ToUTF8(wc->GetTitle())
         : (payload.FindString("title") ? *payload.FindString("title")
                                        : "Omni Mini");
  if (!live_url.empty()) {
    if (OmniShellHost* main_host = FindPrimaryMainOmniShellHost()) {
      base::DictValue p;
      p.Set("url", live_url);
      p.Set("title", live_title);
      main_host->SendOmniCommand("promote-from-little-arc", std::move(p));
      if (auto* bwi = main_host->GetBrowserWindow(); bwi && bwi->GetWindow()) {
        bwi->GetWindow()->Show();
        bwi->GetWindow()->Activate();
      }
    }
  }
  if (browser_view_ && browser_view_->GetWidget()) {
    browser_view_->GetWidget()->Close();
  }
}

void OmniShellController::CopyActiveCleanUrlWithToast() {
  content::WebContents* wc = GetActiveWebContents();
  if (!wc) {
    return;
  }
  const GURL url = wc->GetVisibleURL();
  if (!url.is_valid() || url.is_empty()) {
    return;
  }
  Profile* profile = (browser_view_ && browser_view_->browser())
                         ? browser_view_->browser()->GetProfile()
                         : nullptr;
  std::string copy_spec;
  if (url.SchemeIsHTTPOrHTTPS() && profile) {
    copy_spec = brave::GetLinkWithStrictCleaning(profile, url).spec();
  } else if ((url.SchemeIs(content::kChromeUIScheme) &&
              url.host() == kOmniStartHost) ||
             url.IsAboutBlank()) {
    copy_spec = "omni://start";
  } else {
    copy_spec = url.spec();
  }
  if (copy_spec.empty()) {
    return;
  }
  ui::ScopedClipboardWriter scw(ui::ClipboardBuffer::kCopyPaste);
  if ((profile && profile->IsOffTheRecord()) ||
      shell_mode_ == ShellMode::kPrivate || shell_mode_ == ShellMode::kTor) {
    scw.MarkAsOffTheRecord();
  }
  scw.WriteText(base::UTF8ToUTF16(copy_spec));
  ShowNativeToast("Copied clean link");
}

void OmniShellController::CycleAuxiliaryTab(int delta) {
  if (!browser_view_ || !browser_view_->browser()) {
    return;
  }
  TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
  if (!tsm || tsm->count() <= 1) {
    return;
  }
  const int count = tsm->count();
  const int cur = tsm->active_index();
  const int base_idx = cur < 0 ? 0 : cur;
  const int next = ((base_idx + delta) % count + count) % count;
  tsm->ActivateTabAt(next);
  PushAuxiliaryState();
}

void OmniShellController::BurnPrivateSession() {
  if (!browser_view_ || !browser_view_->browser()) {
    return;
  }
  TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
  if (!tsm) {
    return;
  }
  Profile* profile = browser_view_->browser()->GetProfile();
  while (tsm->count() > 1) {
    tsm->CloseWebContentsAt(tsm->count() - 1, TabCloseTypes::CLOSE_NONE);
  }
  creating_omni_tab_ = true;
  content::WebContents* fresh_wc = chrome::AddAndReturnTabAt(
      browser_view_->browser(), DefaultAuxiliaryUrl(), -1, true);
  creating_omni_tab_ = false;
  if (fresh_wc) {
    OmniTabHelper::CreateForWebContents(fresh_wc);
    OmniTabHelper::FromWebContents(fresh_wc)->SetOmniTabId(
        "tab_" + base::NumberToString(next_aux_tab_seq_++));
    if (tsm->count() > 1) {
      tsm->CloseWebContentsAt(0, TabCloseTypes::CLOSE_NONE);
    }
  } else if (content::WebContents* wc0 = tsm->GetWebContentsAt(0)) {
    wc0->GetController().LoadURL(DefaultAuxiliaryUrl(), content::Referrer(),
                                 ui::PAGE_TRANSITION_TYPED, std::string());
    fresh_wc = wc0;
  }
  if (profile) {
    if (content::BrowsingDataRemover* remover =
            profile->GetBrowsingDataRemover()) {
      remover->Remove(
          base::Time(), base::Time::Max(),
          content::BrowsingDataRemover::DATA_TYPE_COOKIES |
              content::BrowsingDataRemover::DATA_TYPE_DOM_STORAGE |
              content::BrowsingDataRemover::DATA_TYPE_CACHE,
          content::BrowsingDataRemover::ORIGIN_TYPE_UNPROTECTED_WEB |
              content::BrowsingDataRemover::ORIGIN_TYPE_PROTECTED_WEB);
    }
#if BUILDFLAG(ENABLE_TOR)
    if (profile->IsTor() && fresh_wc) {
      if (auto* tor_service =
              TorProfileServiceFactory::GetForContext(profile)) {
        tor_service->SetNewTorCircuit(fresh_wc);
      }
    }
#endif
  }
  if (aux_find_bar_open_) {
    aux_find_bar_open_ = false;
    LayoutViews();
  }
  DispatchOmniEvent(
      "omni-private:toast",
      base::Value(shell_mode_ == ShellMode::kTor
                      ? "Identity burned — cookies cleared & new Tor circuit"
                      : "Session burned — cookies, storage & history cleared"));
}

std::string OmniShellController::ResolveDevToolsMode(
    content::WebContents* wc) const {
  if (!wc) {
    return "closed";
  }
  DevToolsWindow* dt =
      DevToolsWindow::GetInstanceForInspectedWebContents(wc);
  if (!dt || dt->life_stage_ == DevToolsWindow::kClosing) {
    return "closed";
  }
  if (!dt->IsDocked()) {
    return "detach";
  }
  Profile* dt_profile = DevToolsWindow::GetProfileForDevToolsWindow(wc);
  if (dt_profile && dt_profile->GetPrefs()) {
    switch (DevToolsSettings::GetDockSide(dt_profile)) {
      case devtools::DockSide::kBottom:
        return "bottom";
      case devtools::DockSide::kLeft:
        return "left";
      case devtools::DockSide::kRight:
        return "right";
      case devtools::DockSide::kNone:
        return "detach";
    }
  }
  return "right";
}

void OmniShellController::OpenActiveDevTools(const std::string& tab_id,
                                               const base::DictValue& opts) {
  content::WebContents* wc = tab_id.empty() ? GetActiveWebContents()
                                            : GetWebContentsForOmniTabId(tab_id);
  if (!wc) {
    return;
  }
  std::string effective_tab_id = tab_id;
  if (effective_tab_id.empty()) {
    if (auto* h = OmniTabHelper::FromWebContents(wc)) {
      effective_tab_id = h->omni_tab_id();
    }
  }

  std::string req_mode;
  if (const std::string* m = opts.FindString("mode")) {
    req_mode =
        base::ToLowerASCII(base::TrimWhitespaceASCII(*m, base::TRIM_ALL));
  }
  if (req_mode == "undocked") {
    req_mode = "detach";
  }

  DevToolsWindow* existing =
      DevToolsWindow::GetInstanceForInspectedWebContents(wc);
  const bool is_open_existing =
      existing && existing->life_stage_ != DevToolsWindow::kClosing;

  if (req_mode == "closed" || (req_mode.empty() && is_open_existing)) {
    if (is_open_existing) {
      existing->CloseWindow();
    }
    dev_tools_mode_ = "closed";
    base::DictValue state_dict;
    state_dict.Set("open", false);
    state_dict.Set("mode", "closed");
    state_dict.Set("isDocked", false);
    state_dict.Set("tabId", effective_tab_id);
    DispatchOmniEvent("arc:devtools-state", base::Value(state_dict.Clone()));
    SendOmniCommand("devtools-state", state_dict.Clone());
    PushAuxiliaryState();
    return;
  }

  Profile* dt_profile = DevToolsWindow::GetProfileForDevToolsWindow(wc);
  std::string target_mode = req_mode;
  if (target_mode.empty()) {
    target_mode = "bottom";
    if (dt_profile && dt_profile->GetPrefs()) {
      const base::DictValue& dt_prefs =
          dt_profile->GetPrefs()->GetDict(prefs::kDevToolsPreferences);
      if (const std::string* saved = dt_prefs.FindString("currentDockState")) {
        if (*saved == "\"bottom\"") {
          target_mode = "bottom";
        } else if (*saved == "\"right\"") {
          target_mode = "right";
        } else if (*saved == "\"left\"") {
          target_mode = "left";
        } else if (*saved == "\"undocked\"") {
          target_mode = "detach";
        }
      }
    }
  } else if (target_mode != "bottom" && target_mode != "right" &&
             target_mode != "left" && target_mode != "detach") {
    target_mode = "bottom";
  }

  const bool want_docked = target_mode != "detach";
  const std::string pref_dock_state =
      want_docked ? ("\"" + target_mode + "\"") : "\"undocked\"";
  const std::string prev_mode =
      is_open_existing ? ResolveDevToolsMode(wc) : "closed";

  auto persist_dock_pref = [&](Profile* p) {
    if (!p || !p->GetPrefs()) {
      return;
    }
    PrefService* prefs = p->GetPrefs();
    {
      ScopedDictPrefUpdate update(prefs, prefs::kDevToolsPreferences);
      update->Set("currentDockState", pref_dock_state);
    }
    for (const char* synced_dict :
         {prefs::kDevToolsSyncedPreferencesSyncEnabled,
          prefs::kDevToolsSyncedPreferencesSyncDisabled}) {
      if (prefs->GetDict(synced_dict).FindString("currentDockState")) {
        ScopedDictPrefUpdate sync_update(prefs, synced_dict);
        sync_update->Set("currentDockState", pref_dock_state);
      }
    }
  };
  persist_dock_pref(dt_profile);
  if (Profile* wc_profile = Profile::FromBrowserContext(wc->GetBrowserContext());
      wc_profile && wc_profile != dt_profile) {
    persist_dock_pref(wc_profile);
  }

  auto ensure_tab_active = [&]() {
    if (want_docked && browser_view_ && browser_view_->browser()) {
      if (TabStripModel* tsm = browser_view_->browser()->GetTabStripModel()) {
        int idx = tsm->GetIndexOfWebContents(wc);
        if (idx != TabStripModel::kNoTab && tsm->active_index() != idx) {
          tsm->ActivateTabAt(idx);
        }
      }
    }
  };

  if (is_open_existing) {
    auto apply_dock_side_js = [&]() {
      if (content::WebContents* dt_wc = existing->GetDevToolsWebContents()) {
        if (content::RenderFrameHost* rfh = dt_wc->GetPrimaryMainFrame()) {
          const std::string js =
              "try { "
              "UI?.DockController?.DockController?.instance()?.setDockSide('" +
              target_mode + "'); } catch {}";
          rfh->ExecuteJavaScript(base::UTF8ToUTF16(js), base::NullCallback());
        }
      }
      if (browser_view_) {
        browser_view_->InvalidateLayout();
      }
    };

    if (want_docked != existing->IsDocked()) {
      ensure_tab_active();
      existing->SetIsDocked(want_docked);
      existing->ActivateWindow();
      if (want_docked && target_mode != prev_mode) {
        apply_dock_side_js();
      }
    } else if (want_docked && target_mode != prev_mode) {
      apply_dock_side_js();
      existing->ActivateWindow();
    } else {
      existing->ActivateWindow();
    }
  } else {
    ensure_tab_active();
    DevToolsWindow::OpenDevToolsWindow(
        wc,
        opts.FindBool("inspect").value_or(false)
            ? DevToolsToggleAction::Inspect()
            : DevToolsToggleAction::Show(),
        DevToolsOpenedByAction::kMainMenuOrMainShortcut);
  }

  DevToolsWindow* after =
      DevToolsWindow::GetInstanceForInspectedWebContents(wc);
  dev_tools_mode_ =
      (after && after->life_stage_ != DevToolsWindow::kClosing)
          ? target_mode
          : "closed";
  base::DictValue state_dict = GetDevToolsState(effective_tab_id);
  DispatchOmniEvent("arc:devtools-state", base::Value(state_dict.Clone()));
  SendOmniCommand("devtools-state", state_dict.Clone());
  PushAuxiliaryState();
}

base::DictValue OmniShellController::GetDevToolsState(
    const std::string& tab_id) const {
  content::WebContents* wc = tab_id.empty() ? GetActiveWebContents()
                                            : GetWebContentsForOmniTabId(tab_id);
  std::string resolved_tab_id = tab_id;
  if (resolved_tab_id.empty() && wc) {
    if (auto* h = OmniTabHelper::FromWebContents(wc)) {
      resolved_tab_id = h->omni_tab_id();
    }
  }
  const std::string mode = ResolveDevToolsMode(wc);
  const bool open = mode != "closed";
  base::DictValue res;
  res.Set("open", open);
  res.Set("mode", mode);
  res.Set("isDocked", open && mode != "detach");
  res.Set("tabId", resolved_tab_id);
  return res;
}

base::DictValue OmniShellController::GetMemoryStats() const {
  base::DictValue res;
  uint64_t total_ram_mb = 8192;
  uint64_t app_mb = 256;
#if BUILDFLAG(IS_MAC)
  int mib[2] = {CTL_HW, HW_MEMSIZE};
  uint64_t memsize = 0;
  size_t len = sizeof(memsize);
  if (sysctl(mib, 2, &memsize, &len, nullptr, 0) == 0 && memsize > 0) {
    total_ram_mb = memsize / (1024 * 1024);
  }
  task_vm_info_data_t vm_info;
  mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
  if (task_info(mach_task_self(), TASK_VM_INFO,
                reinterpret_cast<task_info_t>(&vm_info),
                &count) == KERN_SUCCESS) {
    app_mb = vm_info.phys_footprint / (1024 * 1024);
  }
#elif BUILDFLAG(IS_LINUX)
  {
    std::ifstream meminfo("/proc/meminfo");
    std::string line;
    while (std::getline(meminfo, line)) {
      if (line.rfind("MemTotal:", 0) == 0) {
        std::istringstream iss(line.substr(9));
        uint64_t kb = 0;
        if (iss >> kb && kb > 0) {
          total_ram_mb = kb / 1024;
        }
        break;
      }
    }
    std::ifstream statm("/proc/self/statm");
    uint64_t vsize_pages = 0;
    uint64_t rss_pages = 0;
    if (statm >> vsize_pages >> rss_pages) {
      long page_sz = sysconf(_SC_PAGESIZE);
      if (page_sz > 0) {
        app_mb = (rss_pages * static_cast<uint64_t>(page_sz)) / (1024 * 1024);
      }
    }
  }
#endif
  int tab_count = 0;
  int live_views = 0;
  int discarded = 0;
  if (browser_view_ && browser_view_->browser() &&
      browser_view_->browser()->GetTabStripModel()) {
    TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
    tab_count = tsm->count();
    for (int i = 0; i < tab_count; ++i) {
      content::WebContents* wc = tsm->GetWebContentsAt(i);
      if (wc && wc->WasDiscarded()) {
        discarded++;
      } else if (wc) {
        live_views++;
      }
    }
  }
  int max_live = optimizer_mode_ == "eco"
                     ? 6
                     : (optimizer_mode_ == "performance" ? 24 : 12);
  res.Set("totalRamMb", static_cast<double>(total_ram_mb));
  res.Set("appRssMb", static_cast<double>(app_mb));
  res.Set("activeTabCount", tab_count);
  res.Set("liveViews", live_views);
  res.Set("maxLiveTabs", max_live);
  res.Set("hibernatedCount", discarded);
  res.Set("estimatedSavedMb", discarded * 95);
  return res;
}

base::DictValue OmniShellController::GetOptimizerState() const {
  base::DictValue mem = GetMemoryStats();
  base::DictValue res;
  std::string eff = optimizer_mode_ == "auto" ? "balanced" : optimizer_mode_;
  res.Set("userMode", optimizer_mode_);
  res.Set("mode", optimizer_mode_);
  res.Set("effectiveMode", eff);
  res.Set("effectiveProfile", eff);
  res.Set("activeFps", eff == "eco" ? 30 : 120);
  res.Set("maxLiveTabs", mem.FindInt("maxLiveTabs").value_or(12));
  res.Set("ramTargetMb", 4096);
  res.Set("appRssMb", mem.FindDouble("appRssMb").value_or(256.0));
  res.Set("liveViews", mem.FindInt("liveViews").value_or(1));
  res.Set("estimatedSavedMb", mem.FindInt("estimatedSavedMb").value_or(0));
  return res;
}

base::DictValue OmniShellController::SetOptimizerMode(const std::string& mode) {
  std::string m = base::ToLowerASCII(base::TrimWhitespaceASCII(mode, base::TRIM_ALL));
  if (m == "auto" || m == "performance" || m == "balanced" || m == "eco") {
    optimizer_mode_ = m;
  }
  base::DictValue state = GetOptimizerState();
  DispatchOmniEvent("arc:optimizer-updated", base::Value(state.Clone()));
  return state;
}

base::DictValue OmniShellController::HibernateInactiveTabs() {
  int hibernated = 0;
  base::ListValue ids;
  if (browser_view_ && browser_view_->browser()) {
    TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
    int active = tsm->active_index();
    for (int i = 0; i < tsm->count(); ++i) {
      if (i == active) continue;
      content::WebContents* wc = tsm->GetWebContentsAt(i);
      if (wc && !wc->WasDiscarded()) {
        std::string hid;
        if (auto* helper = OmniTabHelper::FromWebContents(wc)) {
          hid = helper->omni_tab_id();
        }
        DetachWebContentsFromSplitPaneViews(wc);
        if (DiscardWebContentsSafely(wc, tsm,
                                     /*allow_close_fallback=*/false)) {
          if (!hid.empty()) {
            restored_tab_state_ids_.erase(hid);
            reader_mode_tabs_.erase(hid);
            mobile_lite_tabs_.erase(hid);
            ids.Append(hid);
          }
          hibernated++;
        }
      }
    }
  }
  base::DictValue mem = GetMemoryStats();
  base::DictValue res;
  res.Set("ok", true);
  res.Set("hibernated", hibernated);
  res.Set("hibernatedIds", ids.Clone());
  res.Set("tabIds", std::move(ids));
  res.Set("liveViews", mem.FindInt("liveViews").value_or(1));
  res.Set("estimatedSavedMb", hibernated * 95);
  return res;
}

bool OmniShellController::ToggleReaderMode(const std::string& tab_id,
                                           std::optional<bool> force_state) {
  std::string target_id = tab_id;
  content::WebContents* wc = target_id.empty()
                                 ? GetActiveWebContents()
                                 : GetWebContentsForOmniTabId(target_id);
  if (!wc) {
    return false;
  }
  if (target_id.empty()) {
    if (auto* h = OmniTabHelper::FromWebContents(wc)) {
      target_id = h->omni_tab_id();
    }
  }
  bool next = force_state.value_or(!reader_mode_tabs_[target_id]);
  reader_mode_tabs_[target_id] = next;
  OmniTabHelper::CreateForWebContents(wc);
  OmniTabHelper::FromWebContents(wc)->SetReaderMode(next);
  return next;
}

bool OmniShellController::SetMobileLite(const std::string& tab_id,
                                        bool enabled) {
  std::string target_id = tab_id;
  content::WebContents* wc = target_id.empty()
                                 ? GetActiveWebContents()
                                 : GetWebContentsForOmniTabId(target_id);
  if (!wc) {
    return false;
  }
  if (target_id.empty()) {
    if (auto* h = OmniTabHelper::FromWebContents(wc)) {
      target_id = h->omni_tab_id();
    }
  }
  mobile_lite_tabs_[target_id] = enabled;
  OmniTabHelper::CreateForWebContents(wc);
  OmniTabHelper::FromWebContents(wc)->SetMobileLiteMode(enabled);
  return enabled;
}

base::DictValue OmniShellController::GetTabModes(
    const std::string& tab_id) const {
  base::DictValue res;
  auto r_it = reader_mode_tabs_.find(tab_id);
  auto m_it = mobile_lite_tabs_.find(tab_id);
  res.Set("readerMode", r_it != reader_mode_tabs_.end() ? r_it->second : false);
  res.Set("mobileLite", m_it != mobile_lite_tabs_.end() ? m_it->second : false);
  return res;
}

void OmniShellController::CaptureMruThumbnailForTab(content::WebContents* wc,
                                                    const std::string& tab_id) {
  if (!wc || tab_id.empty() || wc->WasDiscarded()) return;
  content::RenderWidgetHostView* rwhv = wc->GetRenderWidgetHostView();
  if (!rwhv) return;
  rwhv->CopyFromSurface(
      gfx::Rect(), gfx::Size(480, 300), base::Milliseconds(1200),
      base::BindPostTaskToCurrentDefault(base::BindOnce(
          [](base::WeakPtr<OmniShellController> self, std::string tid,
             const content::CopyFromSurfaceResult& result) {
            if (!self || !result.has_value() ||
                result->bitmap.drawsNothing()) {
              return;
            }
            if (auto encoded = gfx::JPEGCodec::Encode(result->bitmap, 72)) {
              self->mru_snapshots_[tid] =
                  "data:image/jpeg;base64," + base::Base64Encode(*encoded);
            }
          },
          weak_factory_.GetWeakPtr(), tab_id)));
}

base::ListValue OmniShellController::CaptureLiveSnapshots() {
  base::ListValue out;
  auto append_snap = [&](content::WebContents* wc) {
    if (!wc) return;
    if (auto* h = OmniTabHelper::FromWebContents(wc)) {
      const std::string& tid = h->omni_tab_id();
      if (tid.empty()) return;
      CaptureMruThumbnailForTab(wc, tid);
      base::DictValue item;
      item.Set("tabId", tid);
      auto it = mru_snapshots_.find(tid);
      if (it != mru_snapshots_.end() && !it->second.empty()) {
        item.Set("dataUrl", it->second);
      }
      out.Append(std::move(item));
    }
  };
  if (browser_view_ && browser_view_->browser()) {
    TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
    append_snap(tsm ? tsm->GetActiveWebContents() : nullptr);
  }
  for (const SplitPaneLayoutItem& sec : secondary_split_panes_) {
    if (sec.wc) {
      append_snap(sec.wc);
    }
  }
  return out;
}

base::DictValue OmniShellController::GetMruSnapshots(
    const base::ListValue& tab_ids) {
  if (content::WebContents* active = GetActiveWebContents()) {
    if (auto* h = OmniTabHelper::FromWebContents(active)) {
      if (!h->omni_tab_id().empty()) {
        CaptureMruThumbnailForTab(active, h->omni_tab_id());
      }
    }
  }
  base::DictValue out;
  if (tab_ids.empty()) {
    for (const auto& [tid, url] : mru_snapshots_) {
      out.Set(tid, url);
    }
    return out;
  }
  for (const base::Value& v : tab_ids) {
    if (!v.is_string()) continue;
    auto it = mru_snapshots_.find(v.GetString());
    if (it != mru_snapshots_.end()) {
      out.Set(v.GetString(), it->second);
    }
  }
  return out;
}

void OmniShellController::CapturePageSnapshotAsync(
    const std::string& tab_id,
    base::OnceCallback<void(base::DictValue)> callback) {
  content::WebContents* wc = tab_id.empty() ? GetActiveWebContents()
                                            : GetWebContentsForOmniTabId(tab_id);
  if (!wc || wc->WasDiscarded()) {
    base::DictValue fail;
    fail.Set("ok", false);
    fail.Set("error", "No live webpage in active tab");
    std::move(callback).Run(std::move(fail));
    return;
  }
  content::RenderWidgetHostView* rwhv = wc->GetRenderWidgetHostView();
  if (!rwhv) {
    base::DictValue fail;
    fail.Set("ok", false);
    fail.Set("error", "Renderer surface unavailable");
    std::move(callback).Run(std::move(fail));
    return;
  }
  std::string page_url = wc->GetVisibleURL().spec();
  rwhv->CopyFromSurface(
      gfx::Rect(), gfx::Size(), base::Milliseconds(2500),
      base::BindPostTaskToCurrentDefault(base::BindOnce(
          [](base::OnceCallback<void(base::DictValue)> cb, std::string url,
             const content::CopyFromSurfaceResult& result) {
            base::DictValue out;
            if (!result.has_value() || result->bitmap.drawsNothing()) {
              out.Set("ok", false);
              out.Set("error", "Failed to capture webpage bitmap");
              std::move(cb).Run(std::move(out));
              return;
            }
            const SkBitmap& bmp = result->bitmap;
            auto png = gfx::PNGCodec::EncodeBGRASkBitmap(bmp, false);
            if (!png) {
              out.Set("ok", false);
              out.Set("error", "PNG encode failed");
              std::move(cb).Run(std::move(out));
              return;
            }
            out.Set("ok", true);
            out.Set("dataUrl",
                    "data:image/png;base64," + base::Base64Encode(*png));
            out.Set("width", bmp.width());
            out.Set("height", bmp.height());
            out.Set("url", url);
            std::move(cb).Run(std::move(out));
          },
          std::move(callback), std::move(page_url))));
}

namespace {

constexpr int32_t kOmniControllerIsolatedWorldId =
    content::ISOLATED_WORLD_ID_CONTENT_END + 2;

struct FullPageCaptureSession
    : public base::RefCounted<FullPageCaptureSession> {
  base::WeakPtr<OmniShellController> controller;
  base::WeakPtr<content::WebContents> wc;
  base::OnceCallback<void(base::DictValue)> callback;
  std::string page_url;
  int orig_x = 0;
  int orig_y = 0;
  int scroll_height_css = 0;
  int client_height_css = 0;
  int target_height_css = 0;
  int max_slices = 14;
  int slice_index = 0;
  int current_y_css = 0;
  double scale_y = 1.0;
  SkBitmap stitched;
  bool finished = false;

  void RestorePageAndFinish(base::DictValue result) {
    if (finished) return;
    finished = true;
    if (wc && wc->GetPrimaryMainFrame() &&
        wc->GetPrimaryMainFrame()->IsRenderFrameLive()) {
      std::string restore_js = base::StringPrintf(
          "(() => {"
          "  try {"
          "    document.querySelectorAll('[data-omni-fullcap-hidden]').forEach((el) => {"
          "      el.style.visibility = el.dataset.omniFullcapHidden || '';"
          "      delete el.dataset.omniFullcapHidden;"
          "    });"
          "    window.scrollTo({ left: %d, top: %d, behavior: 'instant' });"
          "  } catch (_e) {"
          "    try { window.scrollTo(%d, %d); } catch (_e2) {}"
          "  }"
          "})();",
          orig_x, orig_y, orig_x, orig_y);
      wc->GetPrimaryMainFrame()->ExecuteJavaScriptInIsolatedWorld(
          base::UTF8ToUTF16(restore_js), base::DoNothing(),
          kOmniControllerIsolatedWorldId);
    }
    if (callback) {
      std::move(callback).Run(std::move(result));
    }
  }

  void Fail(const std::string& msg) {
    base::DictValue fail;
    fail.Set("ok", false);
    fail.Set("error", msg);
    RestorePageAndFinish(std::move(fail));
  }

  void CaptureNextSlice() {
    if (finished) return;
    if (!controller || !wc || wc->WasDiscarded() ||
        !wc->GetPrimaryMainFrame() ||
        !wc->GetPrimaryMainFrame()->IsRenderFrameLive()) {
      Fail("Tab navigated or closed during full-page capture");
      return;
    }
    const bool hide_fixed = slice_index > 0;
    std::string scroll_js = base::StringPrintf(
        "(() => {"
        "  if (%s) {"
        "    for (const el of document.querySelectorAll('*')) {"
        "      const st = getComputedStyle(el);"
        "      if ((st.position === 'fixed' || st.position === 'sticky') && !el.hasAttribute('data-omni-fullcap-hidden')) {"
        "        el.dataset.omniFullcapHidden = el.style.visibility || '';"
        "        el.style.visibility = 'hidden';"
        "      }"
        "    }"
        "  }"
        "  try { window.scrollTo({ left: 0, top: %d, behavior: 'instant' }); }"
        "  catch (_e) { window.scrollTo(0, %d); }"
        "  return Math.round(window.scrollY || document.documentElement.scrollTop || 0);"
        "})();",
        hide_fixed ? "true" : "false", current_y_css, current_y_css);

    scoped_refptr<FullPageCaptureSession> self(this);
    wc->GetPrimaryMainFrame()->ExecuteJavaScriptInIsolatedWorld(
        base::UTF8ToUTF16(scroll_js),
        base::BindOnce(
            [](scoped_refptr<FullPageCaptureSession> s, base::Value scrolled) {
              if (!s || s->finished) return;
              int actual_y = s->current_y_css;
              if (scrolled.is_int()) actual_y = scrolled.GetInt();
              else if (scrolled.is_double()) {
                actual_y = static_cast<int>(std::lround(scrolled.GetDouble()));
              }
              base::SingleThreadTaskRunner::GetCurrentDefault()
                  ->PostDelayedTask(
                      FROM_HERE,
                      base::BindOnce(&FullPageCaptureSession::GrabSurface, s,
                                     actual_y),
                      base::Milliseconds(110));
            },
            self),
        kOmniControllerIsolatedWorldId);
  }

  void GrabSurface(int actual_y_css) {
    if (finished) return;
    if (!controller || !wc || wc->WasDiscarded()) {
      Fail("Tab unavailable during capture");
      return;
    }
    content::RenderWidgetHostView* rwhv = wc->GetRenderWidgetHostView();
    if (!rwhv) {
      Fail("Renderer surface unavailable");
      return;
    }
    scoped_refptr<FullPageCaptureSession> self(this);
    rwhv->CopyFromSurface(
        gfx::Rect(), gfx::Size(), base::Milliseconds(2500),
        base::BindPostTaskToCurrentDefault(base::BindOnce(
            [](scoped_refptr<FullPageCaptureSession> s, int y_css,
               const content::CopyFromSurfaceResult& result) {
              if (!s || s->finished) return;
              if (!result.has_value() || result->bitmap.drawsNothing()) {
                s->Fail("Failed to capture scroll slice");
                return;
              }
              const SkBitmap& slice = result->bitmap;
              if (s->slice_index == 0) {
                s->scale_y = static_cast<double>(slice.height()) /
                             std::max(1, s->client_height_css);
                int total_px = std::clamp(
                    static_cast<int>(
                        std::lround(s->target_height_css * s->scale_y)),
                    slice.height(), 24000);
                s->stitched.allocN32Pixels(slice.width(), total_px, true);
                s->stitched.eraseColor(SK_ColorBLACK);
              }
              SkCanvas canvas(s->stitched);
              const int dest_y_px = std::clamp(
                  static_cast<int>(std::lround(y_css * s->scale_y)), 0,
                  std::max(0, s->stitched.height() - 1));
              const int remaining_px = s->stitched.height() - dest_y_px;
              const int copy_h = std::min(slice.height(), remaining_px);
              if (copy_h > 0) {
                const int src_y =
                    (s->slice_index > 0 && remaining_px < slice.height())
                        ? (slice.height() - remaining_px)
                        : 0;
                SkRect src_rect =
                    SkRect::MakeXYWH(0, src_y, slice.width(), copy_h);
                SkRect dst_rect =
                    SkRect::MakeXYWH(0, dest_y_px, slice.width(), copy_h);
                canvas.drawImageRect(slice.asImage(), src_rect, dst_rect,
                                     SkSamplingOptions(), nullptr,
                                     SkCanvas::kStrict_SrcRectConstraint);
              }
              ++s->slice_index;
              const int next_y_css = s->current_y_css + s->client_height_css;
              if (s->slice_index >= s->max_slices ||
                  next_y_css >= s->target_height_css ||
                  dest_y_px + copy_h >= s->stitched.height()) {
                auto png =
                    gfx::PNGCodec::EncodeBGRASkBitmap(s->stitched, false);
                if (!png) {
                  s->Fail("PNG encode failed for full-page capture");
                  return;
                }
                base::DictValue out;
                out.Set("ok", true);
                out.Set("dataUrl",
                        "data:image/png;base64," + base::Base64Encode(*png));
                out.Set("width", s->stitched.width());
                out.Set("height", s->stitched.height());
                out.Set("url", s->page_url);
                out.Set("fullPage", true);
                out.Set("slices", s->slice_index);
                s->RestorePageAndFinish(std::move(out));
                return;
              }
              s->current_y_css =
                  std::min(next_y_css,
                           std::max(0, s->target_height_css -
                                           s->client_height_css));
              s->CaptureNextSlice();
            },
            self, actual_y_css)));
  }

 private:
  friend class base::RefCounted<FullPageCaptureSession>;
  ~FullPageCaptureSession() = default;
};

}  // namespace

void OmniShellController::CaptureFullPageSnapshotAsync(
    const std::string& tab_id,
    base::OnceCallback<void(base::DictValue)> callback) {
  content::WebContents* wc = tab_id.empty() ? GetActiveWebContents()
                                            : GetWebContentsForOmniTabId(tab_id);
  if (!wc || wc->WasDiscarded() || !wc->GetPrimaryMainFrame() ||
      !wc->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    base::DictValue fail;
    fail.Set("ok", false);
    fail.Set("error", "No live webpage in active tab");
    std::move(callback).Run(std::move(fail));
    return;
  }
  auto session = base::MakeRefCounted<FullPageCaptureSession>();
  session->controller = weak_factory_.GetWeakPtr();
  session->wc = wc->GetWeakPtr();
  session->callback = std::move(callback);
  session->page_url = wc->GetVisibleURL().spec();

  static constexpr char16_t kProbeMetricsJs[] = uR"JS(
    (() => ({
      scrollHeight: Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0, window.innerHeight || 0),
      clientHeight: Math.max(1, window.innerHeight || document.documentElement?.clientHeight || 800),
      origX: Math.round(window.scrollX || document.documentElement?.scrollLeft || 0),
      origY: Math.round(window.scrollY || document.documentElement?.scrollTop || 0),
    }))();
  )JS";
  wc->GetPrimaryMainFrame()->ExecuteJavaScriptInIsolatedWorld(
      kProbeMetricsJs,
      base::BindOnce(
          [](scoped_refptr<FullPageCaptureSession> s, base::Value metrics) {
            if (!s || s->finished) return;
            const base::DictValue* d = metrics.GetIfDict();
            if (!d) {
              s->Fail("Could not read page dimensions");
              return;
            }
            s->scroll_height_css =
                std::max(1, d->FindInt("scrollHeight").value_or(800));
            s->client_height_css =
                std::max(1, d->FindInt("clientHeight").value_or(800));
            s->orig_x = d->FindInt("origX").value_or(0);
            s->orig_y = d->FindInt("origY").value_or(0);
            s->target_height_css = std::min(s->scroll_height_css, 16000);
            s->current_y_css = 0;
            s->CaptureNextSlice();
          },
          session),
      kOmniControllerIsolatedWorldId);
}

void OmniShellController::StartElementCapturePicker(const std::string& tab_id) {
  content::WebContents* wc = tab_id.empty() ? GetActiveWebContents()
                                            : GetWebContentsForOmniTabId(tab_id);
  if (!wc || wc->WasDiscarded()) {
    return;
  }
  overlay_active_ = false;
  top_peek_active_ = false;
  top_peek_input_focused_ = false;
  studio_active_ = false;
  ClearSplitChromeHover(false);
  UpdateZOrder();
  FocusWebContents(wc);
  OmniTabHelper::CreateForWebContents(wc);
  OmniTabHelper::FromWebContents(wc)->StartElementCapturePicker();
}

void OmniShellController::OnElementCapturePicked(
    const std::string& tab_id,
    const base::DictValue& rect_payload) {
  content::WebContents* wc = tab_id.empty() ? GetActiveWebContents()
                                            : GetWebContentsForOmniTabId(tab_id);
  if (!wc || wc->WasDiscarded()) {
    base::DictValue evt;
    evt.Set("type", "element-capture-ready");
    evt.Set("tabId", tab_id);
    evt.Set("ok", false);
    evt.Set("error", "Tab unavailable");
    DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
    return;
  }
  content::RenderWidgetHostView* rwhv = wc->GetRenderWidgetHostView();
  if (!rwhv) {
    return;
  }
  const double rx = rect_payload.FindDouble("x").value_or(0.0);
  const double ry = rect_payload.FindDouble("y").value_or(0.0);
  const double rw = rect_payload.FindDouble("width").value_or(0.0);
  const double rh = rect_payload.FindDouble("height").value_or(0.0);
  const double dpr =
      std::clamp(rect_payload.FindDouble("dpr").value_or(1.0), 0.5, 4.0);
  const std::string label =
      rect_payload.FindString("label") ? *rect_payload.FindString("label")
                                       : "element";
  const std::string page_url =
      rect_payload.FindString("url") ? *rect_payload.FindString("url")
                                     : wc->GetVisibleURL().spec();
  rwhv->CopyFromSurface(
      gfx::Rect(), gfx::Size(), base::Milliseconds(2500),
      base::BindPostTaskToCurrentDefault(base::BindOnce(
          [](base::WeakPtr<OmniShellController> self, std::string tid,
             std::string url, std::string el_label, double x, double y,
             double w, double h, double scale,
             const content::CopyFromSurfaceResult& result) {
            if (!self) return;
            base::DictValue evt;
            evt.Set("type", "element-capture-ready");
            evt.Set("tabId", tid);
            evt.Set("url", url);
            evt.Set("label", el_label);
            if (!result.has_value() || result->bitmap.drawsNothing()) {
              evt.Set("ok", false);
              evt.Set("error", "Failed to capture element bitmap");
              self->DispatchOmniEvent("arc:tab-event",
                                      base::Value(std::move(evt)));
              return;
            }
            const SkBitmap& full = result->bitmap;
            int px = std::clamp(static_cast<int>(std::lround(x * scale)), 0,
                                std::max(0, full.width() - 1));
            int py = std::clamp(static_cast<int>(std::lround(y * scale)), 0,
                                std::max(0, full.height() - 1));
            int pw = std::clamp(static_cast<int>(std::lround(w * scale)), 1,
                                std::max(1, full.width() - px));
            int ph = std::clamp(static_cast<int>(std::lround(h * scale)), 1,
                                std::max(1, full.height() - py));
            SkBitmap cropped;
            if (!full.extractSubset(&cropped,
                                    SkIRect::MakeXYWH(px, py, pw, ph))) {
              cropped = full;
            }
            {
              ui::ScopedClipboardWriter scw(ui::ClipboardBuffer::kCopyPaste);
              scw.WriteImage(cropped);
            }
            auto png = gfx::PNGCodec::EncodeBGRASkBitmap(cropped, false);
            if (!png) {
              evt.Set("ok", false);
              evt.Set("error", "PNG encode failed");
              self->DispatchOmniEvent("arc:tab-event",
                                      base::Value(std::move(evt)));
              return;
            }
            evt.Set("ok", true);
            evt.Set("dataUrl",
                    "data:image/png;base64," + base::Base64Encode(*png));
            evt.Set("width", cropped.width());
            evt.Set("height", cropped.height());
            self->DispatchOmniEvent("arc:tab-event",
                                    base::Value(std::move(evt)));
          },
          weak_factory_.GetWeakPtr(), tab_id, page_url, label, rx, ry, rw, rh,
          dpr)));
}

void OmniShellController::OpenNewWorkspaceWindow(
    const base::DictValue& opts) {
  if (!browser_view_ || !browser_view_->browser() ||
      !browser_view_->browser()->GetProfile()) {
    return;
  }
  PendingShellLaunch& pending = GetPendingRegularLaunch();
  pending.mode = ShellMode::kWorkspace;
  const std::string* sid = opts.FindString("spaceId");
  const std::string* raw_url = opts.FindString("url");
  pending.space_id = sid ? *sid : "";
  pending.initial_url = raw_url ? NormalizeOmniUrl(*raw_url) : GURL();
  chrome::OpenEmptyWindow(
      browser_view_->browser()->GetProfile()->GetOriginalProfile(), false);
}

void OmniShellController::OpenPrivateOrTorWindow(bool tor,
                                                 const GURL& initial_url) {
  if (!browser_view_ || !browser_view_->browser() ||
      !browser_view_->browser()->GetProfile()) {
    return;
  }
  if (tor) {
    GetPendingTorUrl() = initial_url;
#if BUILDFLAG(ENABLE_TOR)
    brave::NewOffTheRecordWindowTor(browser_view_->browser());
    return;
#endif
  }
  GetPendingPrivateUrl() = initial_url;
  Profile* otr = browser_view_->browser()
                     ->GetProfile()
                     ->GetOriginalProfile()
                     ->GetPrimaryOTRProfile(true);
  chrome::OpenEmptyWindow(otr, false);
}

void OmniShellController::CloseBrowserTabOrWindow(content::WebContents* wc) {
  if (!browser_view_ || !browser_view_->browser()) return;
  TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
  if (!wc) wc = GetActiveWebContents();
  int idx = wc ? tsm->GetIndexOfWebContents(wc) : TabStripModel::kNoTab;
  if (idx != TabStripModel::kNoTab && tsm->count() > 1) {
    tsm->CloseWebContentsAt(
        idx, shell_mode_ == ShellMode::kWorkspace
                 ? TabCloseTypes::CLOSE_CREATE_HISTORICAL_TAB
                 : TabCloseTypes::CLOSE_NONE);
    PushAuxiliaryState();
  } else if (browser_view_->GetWidget()) {
    browser_view_->GetWidget()->Close();
  }
}

base::DictValue OmniShellController::BuildAuxiliaryTabsList(
    std::string* out_active_id) const {
  base::DictValue container;
  base::ListValue tabs;
  std::string active_id;
  int zoom_pct = 100;
  if (browser_view_ && browser_view_->browser()) {
    TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
    content::WebContents* active_wc = tsm->GetActiveWebContents();
    if (active_wc) {
      if (auto* zc = zoom::ZoomController::FromWebContents(active_wc)) {
        zoom_pct = zc->GetZoomPercent();
      }
    }
    for (int i = 0; i < tsm->count(); ++i) {
      content::WebContents* wc = tsm->GetWebContentsAt(i);
      if (!wc) continue;
      OmniTabHelper::CreateForWebContents(wc);
      OmniTabHelper* helper = OmniTabHelper::FromWebContents(wc);
      std::string tid = helper->omni_tab_id();
      if (tid.empty()) {
        tid = "tab_" + base::NumberToString(i + 1);
        helper->SetOmniTabId(tid);
      }
      if (wc == active_wc || active_id.empty()) {
        active_id = tid;
      }
      GURL url = wc->GetVisibleURL();
      std::string url_spec = url.is_valid() ? url.spec() : "";
      const bool is_start_hub =
          (url.SchemeIs(content::kChromeUIScheme) &&
           url.host() == kOmniStartHost) ||
          url_spec == "chrome://newtab/" || url_spec == "about:blank" ||
          url_spec == "omni://start";
      if (is_start_hub) {
        url_spec = "omni://start";
      }
      std::string favicon_url = helper->last_emitted_favicon();
      const bool is_dynamic_favicon = helper->last_favicon_is_dynamic();
      if (favicon_url.empty() && url.SchemeIsHTTPOrHTTPS() &&
          shell_mode_ != ShellMode::kTor &&
          !base::EndsWith(url.host(), ".onion")) {
        favicon_url = "chrome://favicon2/?size=32&scaleFactor=2x&pageUrl=" +
                      base::EscapeQueryParamValue(url.spec(), true);
      }
      bool shields_enabled = false;
      int blocked_count = 0;
      if (tabs::TabInterface* tab_iface =
              tabs::TabInterface::MaybeGetFromContents(wc)) {
        if (auto* shields =
                brave_shields::BraveShieldsTabHelper::From(tab_iface)) {
          shields_enabled = shields->IsBraveShieldsEnabled();
          blocked_count = shields->GetTotalBlockedCount();
        }
      }
      std::string onion_location;
#if BUILDFLAG(ENABLE_TOR)
      if (auto* onion_helper = tor::OnionLocationTabHelper::FromWebContents(wc);
          onion_helper && onion_helper->should_show_icon()) {
        onion_location = onion_helper->onion_location().spec();
      }
#endif
      base::DictValue t;
      t.Set("id", tid);
      t.Set("title", base::UTF16ToUTF8(wc->GetTitle()));
      t.Set("url", url_spec);
      t.Set("isStartHub", is_start_hub);
      t.Set("favicon", favicon_url);
      t.Set("isDynamicFavicon", is_dynamic_favicon);
      t.Set("host", !is_start_hub && url.is_valid() ? url.host() : "");
      t.Set("loading", wc->IsLoading());
      t.Set("audible", wc->IsCurrentlyAudible());
      t.Set("muted", wc->IsAudioMuted());
      t.Set("isMuted", wc->IsAudioMuted());
      t.Set("canGoBack", wc->GetController().CanGoBack());
      t.Set("canGoForward", wc->GetController().CanGoForward());
      t.Set("shieldsEnabled", shields_enabled);
      t.Set("blockedCount", blocked_count);
      t.Set("isOnion", url.is_valid() && base::EndsWith(url.host(), ".onion"));
      t.Set("onionLocation", onion_location);
      tabs.Append(std::move(t));
    }
  }
  if (out_active_id) {
    *out_active_id = active_id;
  }
  container.Set("tabs", std::move(tabs));
  container.Set("activeTabId", active_id);
  container.Set("zoomPercent", zoom_pct);
  return container;
}

base::DictValue OmniShellController::BuildPrivateStateDict() const {
  std::string active_id;
  base::DictValue state = BuildAuxiliaryTabsList(&active_id);
  bool is_tor = shell_mode_ == ShellMode::kTor;
  state.Set("windowId", window_id_);
  state.Set("mode", is_tor ? "tor" : "private");
  state.Set("sidebarCollapsed", auxiliary_sidebar_collapsed_);
  state.Set("sidebarWidth", auxiliary_sidebar_width_);
  state.Set("isFullscreen",
            browser_view_ && browser_view_->GetWidget() &&
                browser_view_->GetWidget()->IsFullscreen());
  base::DictValue pal;
  pal.Set("primary", is_tor ? "#2c1947" : "#242142");
  pal.Set("secondary", is_tor ? "#170f23" : "#151426");
  pal.Set("accent", is_tor ? "#c084fc" : "#a78bfa");
  pal.Set("frameMatte", is_tor ? "#120c1c" : "#10101e");
  state.Set("palette", std::move(pal));
  const std::string dt_mode = ResolveDevToolsMode(GetActiveWebContents());
  state.Set("devToolsOpen", dt_mode != "closed");
  state.Set("devToolsMode", dt_mode);
  if (aux_devtools_size_ > 0) {
    state.Set("dtSize", aux_devtools_size_);
  }
  state.Set("findBarOpen", aux_find_bar_open_);
  state.Set("torStatus", BuildTorStatusSnapshot(is_tor));
  return state;
}

base::DictValue OmniShellController::BuildWorkspaceStateDict() const {
  std::string active_id;
  base::DictValue state = BuildAuxiliaryTabsList(&active_id);
  state.Set("windowId", window_id_);
  base::DictValue cached =
      OmniStateStore::GetInstance()->GetCachedStateSnapshot();
  base::ListValue spaces_out;
  base::DictValue palette;
  palette.Set("primary", "#1d2238");
  palette.Set("secondary", "#121524");
  palette.Set("accent", "#7d9cff");
  palette.Set("frameMatte", "#101320");
  std::string cur_space = workspace_space_id_;
  if (cur_space.empty()) {
    if (const std::string* act_sp = cached.FindString("activeSpaceId")) {
      cur_space = *act_sp;
    }
  }
  const base::DictValue* active_space_dict = nullptr;
  if (const base::ListValue* sp_list = cached.FindList("spaces")) {
    for (const base::Value& v : *sp_list) {
      const base::DictValue* sp = v.GetIfDict();
      if (!sp) continue;
      const std::string* sid = sp->FindString("id");
      if (!sid) continue;
      if (cur_space.empty()) {
        cur_space = *sid;
      }
      if (*sid == cur_space) {
        active_space_dict = sp;
      }
      const std::string* name = sp->FindString("title");
      if (!name || name->empty()) name = sp->FindString("name");
      base::DictValue item;
      item.Set("id", *sid);
      item.Set("name", name ? *name : *sid);
      if (const std::string* acc = sp->FindString("color")) {
        item.Set("accent", *acc);
        if (*sid == cur_space) {
          palette.Set("accent", *acc);
        }
      }
      if (const base::DictValue* theme = sp->FindDict("theme")) {
        item.Set("theme", theme->Clone());
        if (*sid == cur_space) {
          if (const std::string* p = theme->FindString("primary"))
            palette.Set("primary", *p);
          if (const std::string* s = theme->FindString("secondary"))
            palette.Set("secondary", *s);
          if (const std::string* a = theme->FindString("accent"))
            palette.Set("accent", *a);
        }
      }
      spaces_out.Append(std::move(item));
    }
  }
  base::ListValue pinned_tabs;
  base::ListValue favorites;
  base::ListValue space_today_tabs;
  std::string active_profile_id = "work";
  if (active_space_dict) {
    if (const std::string* pid = active_space_dict->FindString("profileId");
        pid && !pid->empty()) {
      active_profile_id = *pid;
    }
    if (const base::ListValue* sp_pin = active_space_dict->FindList("pinned")) {
      pinned_tabs = sp_pin->Clone();
    }
    if (const base::ListValue* sp_fav =
            active_space_dict->FindList("favorites")) {
      favorites = sp_fav->Clone();
    }
    if (const base::ListValue* sp_today =
            active_space_dict->FindList("today")) {
      space_today_tabs = sp_today->Clone();
    }
  }
  if (favorites.empty()) {
    if (const base::DictValue* by_prof = cached.FindDict("favoritesByProfile")) {
      if (const base::ListValue* pf = by_prof->FindList(active_profile_id)) {
        favorites = pf->Clone();
      }
    }
  }
  state.Set("spaces", std::move(spaces_out));
  state.Set("spaceId", cur_space);
  state.Set("pinnedTabs", std::move(pinned_tabs));
  state.Set("favorites", std::move(favorites));
  state.Set("spaceTodayTabs", std::move(space_today_tabs));
  state.Set("sidebarCollapsed", auxiliary_sidebar_collapsed_);
  state.Set("sidebarWidth", auxiliary_sidebar_width_);
  state.Set("isFullscreen",
            browser_view_ && browser_view_->GetWidget() &&
                browser_view_->GetWidget()->IsFullscreen());
  state.Set("palette", std::move(palette));
  const std::string dt_mode = ResolveDevToolsMode(GetActiveWebContents());
  state.Set("devToolsOpen", dt_mode != "closed");
  state.Set("devToolsMode", dt_mode);
  if (aux_devtools_size_ > 0) {
    state.Set("dtSize", aux_devtools_size_);
  }
  state.Set("findBarOpen", aux_find_bar_open_);
  return state;
}

void OmniShellController::PushAuxiliaryState() {
  if (!active_ || !initialized_) return;
  if (shell_mode_ == ShellMode::kPrivate || shell_mode_ == ShellMode::kTor) {
    DispatchOmniEvent("omni-private:state",
                      base::Value(BuildPrivateStateDict()));
  } else if (shell_mode_ == ShellMode::kWorkspace) {
    DispatchOmniEvent("omni-workspace:state",
                      base::Value(BuildWorkspaceStateDict()));
  }
}

base::DictValue OmniShellController::HandlePrivateAction(
    const base::DictValue& payload) {
  if (!browser_view_ || !browser_view_->browser()) {
    return base::DictValue();
  }
  const std::string* type_ptr = payload.FindString("type");
  std::string type = type_ptr ? *type_ptr : "get-state";
  TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
  content::WebContents* active_wc = GetActiveWebContents();
  bool is_tor = shell_mode_ == ShellMode::kTor;

  if (type == "new-tab") {
    std::string input = payload.FindString("input")
                            ? *payload.FindString("input")
                            : (payload.FindString("url") ? *payload.FindString("url")
                                                         : "");
    std::string norm = NormalizePrivateNavigationInput(
        input, is_tor, ResolveConfiguredSearchEngine("duckduckgo"),
        DefaultAuxiliaryUrl().spec());
    GURL target = (norm.empty() || norm == "about:blank")
                      ? DefaultAuxiliaryUrl()
                      : GURL(norm);
    EnsureTabForOmniId("tab_" + base::NumberToString(next_aux_tab_seq_++),
                       target, true);
    UpdateZOrder();
    if (!overlay_active_ && !aux_find_bar_open_) {
      if (content::WebContents* wc = GetActiveWebContents()) {
        wc->Focus();
      }
    }
  } else if (type == "navigate") {
    std::string input = payload.FindString("input")
                            ? *payload.FindString("input")
                            : (payload.FindString("url") ? *payload.FindString("url")
                                                         : "");
    std::string norm = NormalizePrivateNavigationInput(
        input, is_tor, ResolveConfiguredSearchEngine("duckduckgo"),
        DefaultAuxiliaryUrl().spec());
    if (!norm.empty()) {
      if (!active_wc) {
        EnsureTabForOmniId("tab_" + base::NumberToString(next_aux_tab_seq_++),
                           GURL(norm), true);
      } else {
        active_wc->GetController().LoadURL(GURL(norm), content::Referrer(),
                                           ui::PAGE_TRANSITION_TYPED,
                                           std::string());
      }
    }
    UpdateZOrder();
    if (!overlay_active_ && !aux_find_bar_open_) {
      if (content::WebContents* wc = GetActiveWebContents()) {
        wc->Focus();
      }
    }
  } else if (type == "activate-tab") {
    const std::string* tid = payload.FindString("tabId");
    if (tid) {
      int idx = FindTabIndexByOmniId(*tid);
      if (idx != TabStripModel::kNoTab) tsm->ActivateTabAt(idx);
    }
    UpdateZOrder();
    if (!overlay_active_ && !aux_find_bar_open_) {
      if (content::WebContents* wc = GetActiveWebContents()) {
        wc->Focus();
      }
    }
  } else if (type == "close-tab") {
    const std::string* tid = payload.FindString("tabId");
    content::WebContents* target_wc =
        tid ? GetWebContentsForOmniTabId(*tid) : active_wc;
    CloseBrowserTabOrWindow(target_wc);
  } else if (type == "burn-session") {
    BurnPrivateSession();
  } else if (type == "set-overlay-open") {
    const bool was_overlay = overlay_active_;
    overlay_active_ = payload.FindBool("open").value_or(false);
    LayoutViews();
    if (overlay_active_) {
      FocusShellWebView();
    } else if (was_overlay && active_wc) {
      active_wc->Focus();
    }
  } else if (type == "toggle-sidebar") {
    std::optional<bool> c = payload.FindBool("collapsed");
    auxiliary_sidebar_collapsed_ = c.value_or(!auxiliary_sidebar_collapsed_);
    sidebar_hidden_ = auxiliary_sidebar_collapsed_;
    sidebar_offset_ =
        auxiliary_sidebar_collapsed_ ? 8 : (auxiliary_sidebar_width_ + 8);
    browser_view_->InvalidateLayout();
    LayoutViews();
  } else if (type == "set-sidebar-width") {
    int w = std::clamp(payload.FindInt("width").value_or(244), 210, 420);
    auxiliary_sidebar_width_ = w;
    sidebar_width_ = w;
    if (!auxiliary_sidebar_collapsed_) {
      sidebar_offset_ = w + 8;
      browser_view_->InvalidateLayout();
      LayoutViews();
    }
  } else if (type == "go-back" || type == "back") {
    if (active_wc && active_wc->GetController().CanGoBack()) {
      active_wc->GetController().GoBack();
    }
  } else if (type == "go-forward" || type == "forward") {
    if (active_wc && active_wc->GetController().CanGoForward()) {
      active_wc->GetController().GoForward();
    }
  } else if (type == "get-nav-history") {
    const std::string* dir = payload.FindString("direction");
    const int limit = payload.FindInt("limit").value_or(15);
    return BuildOmniNavHistoryDict(active_wc, dir ? *dir : "back", limit);
  } else if (type == "go-to-index") {
    std::optional<int> idx = payload.FindInt("index");
    if (!idx.has_value()) idx = payload.FindInt("value");
    ExecuteOmniGoToNavIndex(active_wc, idx);
  } else if (type == "reload" || type == "hard-reload" ||
             type == "empty-cache-hard-reload" || type == "stop") {
    ExecuteOmniReloadAction(active_wc, type);
  } else if (type == "zoom") {
    if (active_wc) {
      std::string za = payload.FindString("zoomAction")
                           ? *payload.FindString("zoomAction")
                           : "reset";
      zoom::PageZoom::Zoom(active_wc, za == "in"
                                          ? content::PAGE_ZOOM_IN
                                          : (za == "out"
                                                 ? content::PAGE_ZOOM_OUT
                                                 : content::PAGE_ZOOM_RESET));
    }
  } else if (type == "find-in-page") {
    std::string txt =
        payload.FindString("text") ? *payload.FindString("text") : "";
    bool fwd = payload.FindBool("forward").value_or(true);
    bool find_next = payload.FindBool("findNext").value_or(false);
    if (active_wc) {
      if (auto* fh = find_in_page::FindTabHelper::FromWebContents(active_wc)) {
        if (txt.empty()) {
          fh->StopFinding(find_in_page::SelectionAction::kClear);
        } else {
          fh->StartFinding(base::UTF8ToUTF16(txt), fwd, false, find_next,
                           find_next);
        }
      }
    }
  } else if (type == "stop-find") {
    if (active_wc) {
      if (auto* fh = find_in_page::FindTabHelper::FromWebContents(active_wc)) {
        fh->StopFinding(find_in_page::SelectionAction::kClear);
      }
    }
  } else if (type == "devtools-mode") {
    base::DictValue opts;
    if (const std::string* m = payload.FindString("mode")) {
      opts.Set("mode", *m);
    }
    OpenActiveDevTools("", opts);
  } else if (type == "devtools-resize") {
    aux_devtools_size_ = std::clamp(payload.FindInt("size").value_or(320), 180, 900);
    if (browser_view_) {
      browser_view_->InvalidateLayout();
      LayoutViews();
    }
  } else if (type == "set-find-bar-open") {
    const bool open = payload.FindBool("open").value_or(false);
    const bool changed = (aux_find_bar_open_ != open);
    aux_find_bar_open_ = open;
    if (changed) {
      browser_view_->InvalidateLayout();
      LayoutViews();
    }
    if (open) {
      FocusShellWebView();
    } else if (active_wc) {
      active_wc->Focus();
    }
  } else if (type == "toggle-mute") {
    const std::string* tid = payload.FindString("tabId");
    content::WebContents* target_wc =
        (tid && !tid->empty()) ? GetWebContentsForOmniTabId(*tid) : active_wc;
    if (target_wc) {
      const bool next_muted =
          payload.FindBool("muted").value_or(!target_wc->IsAudioMuted());
      SetTabAudioMuted(target_wc, next_muted, TabMutedReason::kAudioIndicator,
                       std::string());
    }
  } else if (type == "start-zap") {
    if (active_wc) {
      OmniTabHelper::CreateForWebContents(active_wc);
      OmniTabHelper::FromWebContents(active_wc)->StartZapMode();
    }
  }
  return BuildPrivateStateDict();
}

base::DictValue OmniShellController::HandleWorkspaceAction(
    const base::DictValue& payload) {
  if (!browser_view_ || !browser_view_->browser()) {
    return base::DictValue();
  }
  const std::string* act_ptr = payload.FindString("action");
  std::string action = act_ptr ? *act_ptr : "get-state";
  TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
  content::WebContents* active_wc = GetActiveWebContents();

  auto resolve_search_engine = []() -> std::string {
    return ResolveConfiguredSearchEngine("google");
  };

  if (action == "switch-space") {
    if (const std::string* sid = payload.FindString("spaceId")) {
      workspace_space_id_ = *sid;
    }
  } else if (action == "new-tab") {
    std::string input = payload.FindString("input")
                            ? *payload.FindString("input")
                            : (payload.FindString("url") ? *payload.FindString("url")
                                                         : "");
    std::string norm = NormalizePrivateNavigationInput(
        input, false, resolve_search_engine(), kOmniStartURL);
    GURL target = norm.empty() ? GURL(kOmniStartURL) : GURL(norm);
    EnsureTabForOmniId("tab_" + base::NumberToString(next_aux_tab_seq_++),
                       target, true);
    UpdateZOrder();
    if (!overlay_active_ && !aux_find_bar_open_) {
      if (content::WebContents* wc = GetActiveWebContents()) {
        wc->Focus();
      }
    }
  } else if (action == "navigate") {
    std::string input = payload.FindString("input")
                            ? *payload.FindString("input")
                            : (payload.FindString("url") ? *payload.FindString("url")
                                                         : "");
    std::string norm = NormalizePrivateNavigationInput(
        input, false, resolve_search_engine(), kOmniStartURL);
    if (!norm.empty()) {
      if (!active_wc) {
        EnsureTabForOmniId("tab_" + base::NumberToString(next_aux_tab_seq_++),
                           GURL(norm), true);
      } else {
        active_wc->GetController().LoadURL(GURL(norm), content::Referrer(),
                                           ui::PAGE_TRANSITION_TYPED,
                                           std::string());
      }
    }
    UpdateZOrder();
    if (!overlay_active_ && !aux_find_bar_open_) {
      if (content::WebContents* wc = GetActiveWebContents()) {
        wc->Focus();
      }
    }
  } else if (action == "activate-tab") {
    if (const std::string* tid = payload.FindString("tabId")) {
      int idx = FindTabIndexByOmniId(*tid);
      if (idx != TabStripModel::kNoTab) tsm->ActivateTabAt(idx);
    }
    UpdateZOrder();
    if (!overlay_active_ && !aux_find_bar_open_) {
      if (content::WebContents* wc = GetActiveWebContents()) {
        wc->Focus();
      }
    }
  } else if (action == "close-tab") {
    const std::string* tid = payload.FindString("tabId");
    CloseBrowserTabOrWindow(tid ? GetWebContentsForOmniTabId(*tid) : active_wc);
  } else if (action == "close-tabs") {
    if (browser_view_ && browser_view_->browser()) {
      std::vector<content::WebContents*> targets;
      if (const base::ListValue* id_list = payload.FindList("tabIds")) {
        for (const base::Value& v : *id_list) {
          if (const std::string* tid = v.GetIfString(); tid && !tid->empty()) {
            if (content::WebContents* target_wc =
                    GetWebContentsForOmniTabId(*tid)) {
              if (std::find(targets.begin(), targets.end(), target_wc) ==
                  targets.end()) {
                targets.push_back(target_wc);
              }
            }
          }
        }
      }
      if (targets.empty()) {
        CloseBrowserTabOrWindow(active_wc);
      } else if (static_cast<int>(targets.size()) >= tsm->count()) {
        if (browser_view_->GetWidget()) {
          browser_view_->GetWidget()->Close();
        }
      } else {
        const uint32_t close_types = shell_mode_ == ShellMode::kWorkspace
                                         ? TabCloseTypes::CLOSE_CREATE_HISTORICAL_TAB
                                         : TabCloseTypes::CLOSE_NONE;
        for (content::WebContents* target_wc : targets) {
          int idx = tsm->GetIndexOfWebContents(target_wc);
          if (idx != TabStripModel::kNoTab) {
            tsm->CloseWebContentsAt(idx, close_types);
          }
        }
        PushAuxiliaryState();
      }
    }
  } else if (action == "set-overlay-open") {
    const bool was_overlay = overlay_active_;
    overlay_active_ = payload.FindBool("open").value_or(false);
    LayoutViews();
    if (overlay_active_) {
      FocusShellWebView();
    } else if (was_overlay && active_wc) {
      active_wc->Focus();
    }
  } else if (action == "toggle-sidebar") {
    std::optional<bool> c = payload.FindBool("collapsed");
    auxiliary_sidebar_collapsed_ = c.value_or(!auxiliary_sidebar_collapsed_);
    sidebar_hidden_ = auxiliary_sidebar_collapsed_;
    sidebar_offset_ =
        auxiliary_sidebar_collapsed_ ? 8 : (auxiliary_sidebar_width_ + 8);
    browser_view_->InvalidateLayout();
    LayoutViews();
  } else if (action == "set-sidebar-width") {
    int w = std::clamp(payload.FindInt("width").value_or(244), 210, 420);
    auxiliary_sidebar_width_ = w;
    sidebar_width_ = w;
    if (!auxiliary_sidebar_collapsed_) {
      sidebar_offset_ = w + 8;
      browser_view_->InvalidateLayout();
      LayoutViews();
    }
  } else if (action == "back") {
    if (active_wc && active_wc->GetController().CanGoBack()) {
      active_wc->GetController().GoBack();
    }
  } else if (action == "forward") {
    if (active_wc && active_wc->GetController().CanGoForward()) {
      active_wc->GetController().GoForward();
    }
  } else if (action == "get-nav-history") {
    const std::string* dir = payload.FindString("direction");
    const int limit = payload.FindInt("limit").value_or(15);
    return BuildOmniNavHistoryDict(active_wc, dir ? *dir : "back", limit);
  } else if (action == "go-to-index") {
    std::optional<int> idx = payload.FindInt("index");
    if (!idx.has_value()) idx = payload.FindInt("value");
    ExecuteOmniGoToNavIndex(active_wc, idx);
  } else if (action == "reload" || action == "hard-reload" ||
             action == "empty-cache-hard-reload" || action == "stop") {
    ExecuteOmniReloadAction(active_wc, action);
  } else if (action == "zoom") {
    if (active_wc) {
      std::string za = payload.FindString("zoomAction")
                           ? *payload.FindString("zoomAction")
                           : "reset";
      zoom::PageZoom::Zoom(active_wc, za == "in"
                                          ? content::PAGE_ZOOM_IN
                                          : (za == "out"
                                                 ? content::PAGE_ZOOM_OUT
                                                 : content::PAGE_ZOOM_RESET));
    }
  } else if (action == "find-in-page") {
    std::string txt =
        payload.FindString("text") ? *payload.FindString("text") : "";
    bool fwd = payload.FindBool("forward").value_or(true);
    bool find_next = payload.FindBool("findNext").value_or(false);
    if (active_wc) {
      if (auto* fh = find_in_page::FindTabHelper::FromWebContents(active_wc)) {
        if (txt.empty()) {
          fh->StopFinding(find_in_page::SelectionAction::kClear);
        } else {
          fh->StartFinding(base::UTF8ToUTF16(txt), fwd, false, find_next,
                           find_next);
        }
      }
    }
  } else if (action == "stop-find") {
    if (active_wc) {
      if (auto* fh = find_in_page::FindTabHelper::FromWebContents(active_wc)) {
        fh->StopFinding(find_in_page::SelectionAction::kClear);
      }
    }
  } else if (action == "devtools-mode") {
    base::DictValue opts;
    if (const std::string* m = payload.FindString("mode")) {
      opts.Set("mode", *m);
    }
    OpenActiveDevTools("", opts);
  } else if (action == "devtools-resize") {
    aux_devtools_size_ = std::clamp(payload.FindInt("size").value_or(320), 180, 900);
    if (browser_view_) {
      browser_view_->InvalidateLayout();
      LayoutViews();
    }
  } else if (action == "set-find-bar-open") {
    const bool open = payload.FindBool("open").value_or(false);
    const bool changed = (aux_find_bar_open_ != open);
    aux_find_bar_open_ = open;
    if (changed) {
      browser_view_->InvalidateLayout();
      LayoutViews();
    }
    if (open) {
      FocusShellWebView();
    } else if (active_wc) {
      active_wc->Focus();
    }
  } else if (action == "reopen-closed-tab") {
    chrome::RestoreTab(browser_view_->browser());
  } else if (action == "toggle-mute") {
    const std::string* tid = payload.FindString("tabId");
    content::WebContents* target_wc =
        (tid && !tid->empty()) ? GetWebContentsForOmniTabId(*tid) : active_wc;
    if (target_wc) {
      const bool next_muted =
          payload.FindBool("muted").value_or(!target_wc->IsAudioMuted());
      SetTabAudioMuted(target_wc, next_muted, TabMutedReason::kAudioIndicator,
                       std::string());
      if (auto* helper = OmniTabHelper::FromWebContents(target_wc)) {
        helper->EmitTabState();
      }
    }
  } else if (action == "start-zap") {
    if (active_wc) {
      OmniTabHelper::CreateForWebContents(active_wc);
      OmniTabHelper::FromWebContents(active_wc)->StartZapMode();
    }
  } else if (action == "open-external") {
    if (active_wc && active_wc->GetVisibleURL().SchemeIsHTTPOrHTTPS()) {
      platform_util::OpenExternal(active_wc->GetVisibleURL());
    }
  } else if (action == "send-to-main") {
    if (active_wc && active_wc->GetVisibleURL().is_valid()) {
      if (OmniShellHost* main_host = FindPrimaryMainOmniShellHost()) {
        base::DictValue p;
        p.Set("url", active_wc->GetVisibleURL().spec());
        p.Set("title", base::UTF16ToUTF8(active_wc->GetTitle()));
        main_host->SendOmniCommand("promote-from-little-arc", std::move(p));
        if (auto* bwi = main_host->GetBrowserWindow();
            bwi && bwi->GetWindow()) {
          bwi->GetWindow()->Show();
          bwi->GetWindow()->Activate();
        }
      }
    }
  } else if (action == "reorder-favorites") {
    const std::string* from_id_ptr = payload.FindString("fromId");
    const std::string* to_id_ptr = payload.FindString("toId");
    const std::string* pos_ptr = payload.FindString("pos");
    const std::string from_id = from_id_ptr ? *from_id_ptr : "";
    const std::string to_id = to_id_ptr ? *to_id_ptr : "";
    const std::string pos = pos_ptr ? *pos_ptr : "before";
    const int from_index_hint = payload.FindInt("fromIndex").value_or(-1);
    const int to_index_hint = payload.FindInt("toIndex").value_or(-1);

    base::DictValue next_state =
        OmniStateStore::GetInstance()->GetCachedStateSnapshot();
    std::string cur_space = workspace_space_id_;
    if (const std::string* req_space = payload.FindString("spaceId");
        req_space && !req_space->empty()) {
      cur_space = *req_space;
    }
    if (cur_space.empty()) {
      if (const std::string* act_sp = next_state.FindString("activeSpaceId")) {
        cur_space = *act_sp;
      }
    }

    base::DictValue* active_space_dict = nullptr;
    if (base::ListValue* sp_list = next_state.FindList("spaces")) {
      for (base::Value& v : *sp_list) {
        base::DictValue* sp = v.GetIfDict();
        if (!sp) continue;
        const std::string* sid = sp->FindString("id");
        if (!sid) continue;
        if (cur_space.empty()) {
          cur_space = *sid;
        }
        if (*sid == cur_space) {
          active_space_dict = sp;
          break;
        }
      }
    }

    std::string active_profile_id = "work";
    base::ListValue* target_favs = nullptr;
    if (active_space_dict) {
      if (const std::string* pid = active_space_dict->FindString("profileId");
          pid && !pid->empty()) {
        active_profile_id = *pid;
      }
      if (base::ListValue* sp_fav = active_space_dict->FindList("favorites");
          sp_fav && !sp_fav->empty()) {
        target_favs = sp_fav;
      }
    }
    if (!target_favs) {
      if (base::DictValue* by_prof =
              next_state.FindDict("favoritesByProfile")) {
        target_favs = by_prof->FindList(active_profile_id);
      }
    }

    base::ListValue reordered_copy;
    if (target_favs && !target_favs->empty()) {
      auto find_by_id = [&](const std::string& id) -> int {
        if (id.empty()) return -1;
        for (size_t i = 0; i < target_favs->size(); ++i) {
          const base::DictValue* d = (*target_favs)[i].GetIfDict();
          const std::string* fid = d ? d->FindString("id") : nullptr;
          if (fid && *fid == id) {
            return static_cast<int>(i);
          }
        }
        return -1;
      };

      int from_idx = find_by_id(from_id);
      if (from_idx < 0 && from_index_hint >= 0 &&
          static_cast<size_t>(from_index_hint) < target_favs->size()) {
        from_idx = from_index_hint;
      }

      if (from_idx >= 0 &&
          static_cast<size_t>(from_idx) < target_favs->size()) {
        const bool drop_to_tail = to_id.empty() && to_index_hint < 0;
        int to_idx = drop_to_tail ? -1 : find_by_id(to_id);
        if (!drop_to_tail && to_idx < 0 && to_index_hint >= 0 &&
            static_cast<size_t>(to_index_hint) < target_favs->size()) {
          to_idx = to_index_hint;
        }

        if (drop_to_tail || to_idx != from_idx) {
          base::Value moved = std::move((*target_favs)[from_idx]);
          target_favs->erase(target_favs->begin() + from_idx);
          size_t insert_idx = target_favs->size();
          if (!drop_to_tail) {
            int post_to_idx = find_by_id(to_id);
            if (post_to_idx < 0 && to_index_hint >= 0) {
              post_to_idx =
                  (to_index_hint > from_idx) ? (to_index_hint - 1) : to_index_hint;
            }
            if (post_to_idx >= 0 &&
                static_cast<size_t>(post_to_idx) <= target_favs->size()) {
              insert_idx = static_cast<size_t>(post_to_idx);
              if (pos == "after" && insert_idx < target_favs->size()) {
                ++insert_idx;
              }
            }
          }
          if (insert_idx != static_cast<size_t>(from_idx)) {
            target_favs->Insert(target_favs->begin() + insert_idx,
                                std::move(moved));
            reordered_copy = target_favs->Clone();
            OmniStateStore::GetInstance()->SaveStateAsync(
                std::move(next_state),
                base::BindOnce(
                    [](base::WeakPtr<OmniShellController> self, bool) {
                      if (self) {
                        self->PushAuxiliaryState();
                      }
                      if (OmniShellHost* main_host =
                              FindPrimaryMainOmniShellHost()) {
                        main_host->SendOmniCommand("sync-space-state");
                      }
                    },
                    weak_factory_.GetWeakPtr()));
          } else {
            target_favs->Insert(target_favs->begin() + from_idx,
                                std::move(moved));
          }
        }
      }
    }

    base::DictValue resp = BuildWorkspaceStateDict();
    if (!reordered_copy.empty()) {
      resp.Set("favorites", std::move(reordered_copy));
    }
    return resp;
  } else if (action == "reorder-tabs") {
    if (tsm && tsm->count() > 1) {
      const std::string* from_id_ptr = payload.FindString("fromId");
      const std::string* to_id_ptr = payload.FindString("toId");
      const std::string* pos_ptr = payload.FindString("pos");
      const std::string from_id = from_id_ptr ? *from_id_ptr : "";
      const std::string to_id = to_id_ptr ? *to_id_ptr : "";
      const std::string pos = pos_ptr ? *pos_ptr : "before";
      const int from_index_hint = payload.FindInt("fromIndex").value_or(-1);
      const int to_index_hint = payload.FindInt("toIndex").value_or(-1);

      int from_idx =
          !from_id.empty() ? FindTabIndexByOmniId(from_id) : from_index_hint;
      if (from_idx < 0 && from_index_hint >= 0 &&
          from_index_hint < tsm->count()) {
        from_idx = from_index_hint;
      }

      const bool drop_to_tail = to_id.empty() && to_index_hint < 0;
      if (from_idx >= 0 && from_idx < tsm->count()) {
        int target_idx = tsm->count() - 1;
        if (!drop_to_tail) {
          int to_idx =
              !to_id.empty() ? FindTabIndexByOmniId(to_id) : to_index_hint;
          if (to_idx < 0 && to_index_hint >= 0 && to_index_hint < tsm->count()) {
            to_idx = to_index_hint;
          }
          if (to_idx >= 0 && to_idx < tsm->count() && to_idx != from_idx) {
            int post_to_idx = (to_idx > from_idx) ? (to_idx - 1) : to_idx;
            target_idx = (pos == "after") ? (post_to_idx + 1) : post_to_idx;
            target_idx = std::clamp(target_idx, 0, tsm->count() - 1);
          } else {
            target_idx = from_idx;
          }
        }
        if (target_idx != from_idx) {
          tsm->MoveWebContentsAt(from_idx, target_idx, false);
        }
      }
    }
    return BuildWorkspaceStateDict();
  } else if (action == "reorder-space-item") {
    const std::string* dragged_ptr = payload.FindString("draggedId");
    const std::string* target_ptr = payload.FindString("targetId");
    const std::string* section_ptr = payload.FindString("section");
    const std::string* folder_ptr = payload.FindString("folderId");
    const std::string* zone_ptr = payload.FindString("zone");
    const std::string* pos_ptr = payload.FindString("pos");
    const std::string dragged_id = dragged_ptr ? *dragged_ptr : "";
    const std::string target_id = target_ptr ? *target_ptr : "";
    const std::string section = section_ptr ? *section_ptr : "pinned";
    const std::string folder_id = folder_ptr ? *folder_ptr : "";
    const std::string zone = zone_ptr ? *zone_ptr : "";
    const std::string pos = pos_ptr ? *pos_ptr : "before";

    base::DictValue next_state =
        OmniStateStore::GetInstance()->GetCachedStateSnapshot();
    std::string cur_space = workspace_space_id_;
    if (const std::string* req_space = payload.FindString("spaceId");
        req_space && !req_space->empty()) {
      cur_space = *req_space;
    }
    if (cur_space.empty()) {
      if (const std::string* act_sp = next_state.FindString("activeSpaceId")) {
        cur_space = *act_sp;
      }
    }

    base::DictValue* active_space_dict = nullptr;
    if (base::ListValue* sp_list = next_state.FindList("spaces")) {
      for (base::Value& v : *sp_list) {
        base::DictValue* sp = v.GetIfDict();
        if (!sp) continue;
        const std::string* sid = sp->FindString("id");
        if (!sid) continue;
        if (cur_space.empty()) {
          cur_space = *sid;
        }
        if (*sid == cur_space) {
          active_space_dict = sp;
          break;
        }
      }
    }

    base::ListValue pinned_copy;
    base::ListValue today_copy;
    bool did_mutate = false;
    if (active_space_dict && !dragged_id.empty() && dragged_id != target_id) {
      base::ListValue* pinned_list = active_space_dict->EnsureList("pinned");
      base::ListValue* today_list = active_space_dict->EnsureList("today");

      const bool cycle_blocked =
          IsOmniNodeInSubtree(*pinned_list, dragged_id, target_id) ||
          IsOmniNodeInSubtree(*pinned_list, dragged_id, folder_id);
      if (!cycle_blocked) {
        const base::DictValue* peek_node =
            FindOmniNodeConst(*pinned_list, dragged_id);
        const bool is_container = IsOmniContainerType(peek_node);
        const bool target_is_today =
            zone == "today-tail" || (zone.empty() && section == "today");
        if (!(is_container && target_is_today)) {
          std::optional<base::Value> removed =
              RemoveOmniNodeById(*pinned_list, dragged_id);
          if (!removed) {
            removed = RemoveOmniNodeById(*today_list, dragged_id);
          }
          if (removed) {
            if (zone == "pinned-tail") {
              NormalizeOmniNodeForSection(*removed, true);
              pinned_list->Append(std::move(*removed));
              did_mutate = true;
            } else if (zone == "today-tail") {
              NormalizeOmniNodeForSection(*removed, false);
              today_list->Append(std::move(*removed));
              did_mutate = true;
            } else if (zone == "folder-inside") {
              base::DictValue* folder_dict =
                  FindOmniFolderMutable(*pinned_list, target_id);
              const std::string* ftype =
                  folder_dict ? folder_dict->FindString("type") : nullptr;
              if (folder_dict && (!ftype || *ftype != "live_folder")) {
                NormalizeOmniNodeForSection(*removed, true);
                folder_dict->Set("expanded", true);
                folder_dict->EnsureList("children")->Append(std::move(*removed));
              } else {
                NormalizeOmniNodeForSection(*removed, true);
                pinned_list->Append(std::move(*removed));
              }
              did_mutate = true;
            } else if (section == "today") {
              NormalizeOmniNodeForSection(*removed, false);
              int idx = FindOmniDirectChildIndexById(*today_list, target_id);
              size_t insert_at =
                  idx < 0 ? today_list->size()
                          : static_cast<size_t>(pos == "after" ? idx + 1 : idx);
              today_list->Insert(today_list->begin() + insert_at,
                                 std::move(*removed));
              did_mutate = true;
            } else if (!folder_id.empty()) {
              base::DictValue* folder_dict =
                  FindOmniFolderMutable(*pinned_list, folder_id);
              const std::string* ftype =
                  folder_dict ? folder_dict->FindString("type") : nullptr;
              base::ListValue* target_list =
                  (folder_dict && (!ftype || *ftype != "live_folder"))
                      ? folder_dict->EnsureList("children")
                      : pinned_list;
              NormalizeOmniNodeForSection(*removed, true);
              int idx = FindOmniDirectChildIndexById(*target_list, target_id);
              size_t insert_at =
                  idx < 0 ? target_list->size()
                          : static_cast<size_t>(pos == "after" ? idx + 1 : idx);
              target_list->Insert(target_list->begin() + insert_at,
                                  std::move(*removed));
              did_mutate = true;
            } else {
              NormalizeOmniNodeForSection(*removed, true);
              int idx = FindOmniDirectChildIndexById(*pinned_list, target_id);
              size_t insert_at =
                  idx < 0 ? pinned_list->size()
                          : static_cast<size_t>(pos == "after" ? idx + 1 : idx);
              pinned_list->Insert(pinned_list->begin() + insert_at,
                                  std::move(*removed));
              did_mutate = true;
            }
          }
        }
      }
      if (did_mutate) {
        pinned_copy = pinned_list->Clone();
        today_copy = today_list->Clone();
        OmniStateStore::GetInstance()->SaveStateAsync(
            std::move(next_state),
            base::BindOnce(
                [](base::WeakPtr<OmniShellController> self, bool) {
                  if (self) {
                    self->PushAuxiliaryState();
                  }
                  if (OmniShellHost* main_host =
                          FindPrimaryMainOmniShellHost()) {
                    main_host->SendOmniCommand("sync-space-state");
                  }
                },
                weak_factory_.GetWeakPtr()));
      }
    }

    base::DictValue resp = BuildWorkspaceStateDict();
    if (did_mutate) {
      resp.Set("pinnedTabs", std::move(pinned_copy));
      resp.Set("spaceTodayTabs", std::move(today_copy));
    }
    return resp;
  }
  return BuildWorkspaceStateDict();
}

bool OmniShellController::ResolvePermissionPrompt(
    const std::string& prompt_id,
    const std::string& decision) {
  return ResolveOmniPermissionPrompt(prompt_id, decision);
}

void OmniShellController::OnNotificationDisplayed(
    const message_center::Notification& notification,
    const NotificationCommon::Metadata* metadata) {
  if (!active_ || !initialized_ || shell_mode_ != ShellMode::kMain) {
    return;
  }
  if (notification.notifier_id().type !=
      message_center::NotifierType::WEB_PAGE) {
    return;
  }
  GURL origin_url = notification.origin_url().is_valid()
                        ? notification.origin_url()
                        : notification.notifier_id().url;
  std::string origin_str =
      origin_url.is_valid() ? origin_url.DeprecatedGetOriginAsURL().spec() : "";
  if (origin_str.size() > 1 && origin_str.back() == '/') {
    origin_str.pop_back();
  }

  std::string matched_tab_id;
  bool is_focused_tab = false;
  if (origin_url.is_valid() && browser_view_ && browser_view_->browser() &&
      browser_view_->browser()->GetTabStripModel()) {
    TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
    content::WebContents* active_wc = tsm->GetActiveWebContents();
    const url::Origin target_origin = url::Origin::Create(origin_url);
    const std::string target_host = base::ToLowerASCII(origin_url.host());
    content::WebContents* host_fallback_wc = nullptr;
    for (int i = 0; i < tsm->count(); ++i) {
      content::WebContents* wc = tsm->GetWebContentsAt(i);
      if (!wc) continue;
      const GURL& tab_url = wc->GetLastCommittedURL();
      if (!tab_url.is_valid()) continue;
      auto* helper = OmniTabHelper::FromWebContents(wc);
      if (!helper || helper->omni_tab_id().empty()) continue;
      if (url::Origin::Create(tab_url).IsSameOriginWith(target_origin)) {
        matched_tab_id = helper->omni_tab_id();
        is_focused_tab = (wc == active_wc) && browser_view_->IsActive();
        if (wc == active_wc) {
          break;
        }
      } else if (!host_fallback_wc && !target_host.empty() &&
                 base::ToLowerASCII(tab_url.host()) == target_host) {
        host_fallback_wc = wc;
      }
    }
    if (matched_tab_id.empty() && host_fallback_wc) {
      if (auto* helper = OmniTabHelper::FromWebContents(host_fallback_wc)) {
        matched_tab_id = helper->omni_tab_id();
        is_focused_tab =
            (host_fallback_wc == active_wc) && browser_view_->IsActive();
      }
    }
  }

  base::DictValue evt;
  evt.Set("type", "web-notification");
  evt.Set("notificationId", notification.id());
  evt.Set("tabId", matched_tab_id);
  evt.Set("origin", origin_str);
  evt.Set("host", origin_url.is_valid() ? origin_url.host() : "");
  evt.Set("title", base::UTF16ToUTF8(notification.title()));
  evt.Set("message", base::UTF16ToUTF8(notification.message()));
  evt.Set("isBackground", !is_focused_tab);
  if (!notification.icon().IsEmpty() && notification.icon().IsImage()) {
    const SkBitmap bmp = notification.icon().GetImage().AsBitmap();
    if (!bmp.drawsNothing()) {
      if (auto png = gfx::PNGCodec::EncodeBGRASkBitmap(bmp, false);
          png && png->size() <= 49152) {
        evt.Set("icon",
                "data:image/png;base64," + base::Base64Encode(*png));
      }
    }
  }
  DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
}

void OmniShellController::OnNotificationClosed(
    const std::string& notification_id) {
  if (!active_ || !initialized_ || shell_mode_ != ShellMode::kMain) {
    return;
  }
  base::DictValue evt;
  evt.Set("type", "web-notification-closed");
  evt.Set("notificationId", notification_id);
  DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
}

void OmniShellController::OnNotificationDisplayServiceDestroyed(
    NotificationDisplayService* service) {
  notification_observation_.Reset();
}

void OmniShellController::OnTabStateUpdated(content::WebContents* contents) {
  if (!active_ || !initialized_) return;
  if (shell_mode_ == ShellMode::kMain && contents) {
    if (auto* helper = OmniTabHelper::FromWebContents(contents);
        helper && helper->omni_tab_id().empty() &&
        !helper->announced_to_shell()) {
      MaybeAdoptUnclaimedMainTab(contents, GetActiveWebContents() == contents);
    }
    return;
  }
  if (shell_mode_ == ShellMode::kPrivate || shell_mode_ == ShellMode::kTor ||
      shell_mode_ == ShellMode::kWorkspace) {
    PushAuxiliaryState();
  }
}

void OmniShellController::OnFindResult(const std::string& tab_id,
                                       int matches,
                                       int active_ordinal) {
  if (!active_ || !initialized_) return;
  if (shell_mode_ == ShellMode::kPrivate || shell_mode_ == ShellMode::kTor ||
      shell_mode_ == ShellMode::kWorkspace) {
    content::WebContents* active_wc = GetActiveWebContents();
    if (!tab_id.empty() && active_wc &&
        GetWebContentsForOmniTabId(tab_id) != active_wc) {
      return;
    }
    base::DictValue p;
    p.Set("matches", matches);
    p.Set("activeMatchOrdinal", active_ordinal);
    SendOmniCommand("found-in-page-result", std::move(p));
  }
}

void OmniShellController::OnTargetUrlChanged(content::WebContents* source,
                                             const GURL& url) {
  if (!active_ || !initialized_) return;
  std::string tid;
  if (source) {
    if (auto* h = OmniTabHelper::FromWebContents(source)) {
      tid = h->omni_tab_id();
    }
  }
  const bool shift_held = IsShiftModifierPressedNow();
  base::DictValue evt;
  evt.Set("type", "target-url");
  evt.Set("tabId", tid);
  evt.Set("shiftKey", shift_held);
  evt.Set("url", url.is_valid() ? url.spec() : "");
  DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));

  if (shift_held && url.is_valid() && url.SchemeIsHTTPOrHTTPS() &&
      shell_mode_ == ShellMode::kMain) {
    if (url != pending_preview_url_) {
      pending_preview_url_ = url;
      pending_preview_tab_id_ = tid;
      preview_hover_timer_.Start(
          FROM_HERE, base::Milliseconds(220),
          base::BindOnce(
              [](base::WeakPtr<OmniShellController> self, GURL target,
                 std::string tab_id) {
                if (!self || !self->active_ ||
                    !IsShiftModifierPressedNow() ||
                    self->pending_preview_url_ != target) {
                  return;
                }
                self->shift_preview_visible_ = true;
                base::DictValue preview_evt;
                preview_evt.Set("type", "shift-hover-preview");
                preview_evt.Set("tabId", tab_id);
                preview_evt.Set("url", target.spec());
                preview_evt.Set("linkText", "");
                if (self->browser_view_) {
                  gfx::Point pt =
                      display::Screen::Get()->GetCursorScreenPoint();
                  views::View::ConvertPointFromScreen(self->browser_view_, &pt);
                  if (pt.x() >= 0 && pt.y() >= 0 &&
                      pt.x() <= self->browser_view_->width() &&
                      pt.y() <= self->browser_view_->height()) {
                    preview_evt.Set("clientX", pt.x());
                    preview_evt.Set("clientY", pt.y());
                  }
                }
                self->DispatchOmniEvent("arc:tab-event",
                                        base::Value(std::move(preview_evt)));
              },
              weak_factory_.GetWeakPtr(), url, tid));
    }
  } else {
    preview_hover_timer_.Stop();
    pending_preview_url_ = GURL();
    if (shift_preview_visible_) {
      shift_preview_visible_ = false;
      base::DictValue dismiss_evt;
      dismiss_evt.Set("type", "shift-hover-preview-dismiss");
      DispatchOmniEvent("arc:tab-event", base::Value(std::move(dismiss_evt)));
    }
  }
}

void OmniShellController::DispatchOmniEvent(const std::string& channel,
                                            base::Value payload) {
  if (!omni_shell_web_view_ || !omni_shell_web_view_->GetWebContents()) return;
  if (content::WebUI* web_ui =
          omni_shell_web_view_->GetWebContents()->GetWebUI()) {
    if (auto* ctrl = web_ui->GetController()) {
      if (auto* shell_ui = ctrl->GetAs<OmniShellUI>()) {
        shell_ui->PushEvent(channel, std::move(payload));
      }
    }
  }
}

void OmniShellController::SendOmniCommand(const std::string& command,
                                          base::DictValue payload) {
  if (!omni_shell_web_view_ || !omni_shell_web_view_->GetWebContents()) return;
  if (command == "command-bar-new" || command == "command-bar-url" ||
      command == "open-settings" || command == "open-library" ||
      command == "find-in-page" || command == "find" ||
      command == "toggle-dia-chat" || command == "focus-little-arc-url" ||
      command == "focus-omnibar" || command == "open-extensions") {
    FocusShellWebView();
  }
  if (content::WebUI* web_ui =
          omni_shell_web_view_->GetWebContents()->GetWebUI()) {
    if (auto* ctrl = web_ui->GetController()) {
      if (auto* shell_ui = ctrl->GetAs<OmniShellUI>()) {
        shell_ui->PushCommand(command, std::move(payload));
      }
    }
  }
}

void OmniShellController::HideToastWidget() {
  if (toast_widget_ && !toast_widget_->IsClosed()) {
    toast_widget_->Hide();
  }
}

void OmniShellController::ShowNativeToast(const std::string& message) {
  if (message.empty()) {
    return;
  }
  if (!browser_view_ || !browser_view_->GetWidget() ||
      browser_view_->GetWidget()->IsClosed()) {
    base::DictValue dom_payload;
    dom_payload.Set("message", message);
    SendOmniCommand("show-toast", std::move(dom_payload));
    return;
  }
  if (!toast_widget_ || toast_widget_->IsClosed()) {
    toast_label_tracker_.SetView(nullptr);
    toast_widget_ = std::make_unique<views::Widget>();
    views::Widget::InitParams params(
        views::Widget::InitParams::CLIENT_OWNS_WIDGET,
        views::Widget::InitParams::TYPE_POPUP);
    params.opacity = views::Widget::InitParams::WindowOpacity::kTranslucent;
    params.accept_events = false;
    params.activatable = views::Widget::InitParams::Activatable::kNo;
    params.shadow_type = views::Widget::InitParams::ShadowType::kDrop;
    params.rounded_corners = gfx::RoundedCornersF(18.f);
    params.parent = browser_view_->GetWidget()->GetNativeView();
    toast_widget_->Init(std::move(params));

    auto label = std::make_unique<views::Label>(
        base::UTF8ToUTF16(message));
    label->SetAutoColorReadabilityEnabled(false);
    label->SetSubpixelRenderingEnabled(false);
    label->SetEnabledColor(SK_ColorWHITE);
    label->SetHorizontalAlignment(gfx::ALIGN_CENTER);
    label->SetBackground(views::CreateRoundedRectBackground(
        SkColorSetARGB(0xEB, 0x14, 0x18, 0x24), 18.f, 1));
    label->SetBorder(views::CreatePaddedBorder(
        views::CreateRoundedRectBorder(1, 18.f,
                                       SkColorSetARGB(0x36, 0xFF, 0xFF, 0xFF)),
        gfx::Insets::VH(8, 16)));
    toast_label_tracker_.SetView(
        toast_widget_->SetContentsView(std::move(label)));
  } else if (auto* lbl =
                 static_cast<views::Label*>(toast_label_tracker_.view())) {
    lbl->SetText(base::UTF8ToUTF16(message));
  }

  if (auto* lbl = static_cast<views::Label*>(toast_label_tracker_.view());
      lbl && toast_widget_ && !toast_widget_->IsClosed()) {
    const gfx::Size pref = lbl->GetPreferredSize();
    const gfx::Rect win_bounds =
        browser_view_->GetWidget()->GetWindowBoundsInScreen();
    const int w = std::clamp(pref.width() + 8, 120,
                             std::max(140, win_bounds.width() - 40));
    const int h = std::max(36, pref.height());
    const int x = win_bounds.x() + (win_bounds.width() - w) / 2;
    const int y = std::max(win_bounds.y() + 16, win_bounds.bottom() - h - 22);
    toast_widget_->SetBounds(gfx::Rect(x, y, w, h));
    toast_widget_->ShowInactive();
    toast_timer_.Start(FROM_HERE, base::Milliseconds(2100), this,
                       &OmniShellController::HideToastWidget);
  }
}

void OmniShellController::ActivateMainWindow() {
  if (browser_view_ && browser_view_->GetWidget()) {
    browser_view_->GetWidget()->Show();
    browser_view_->GetWidget()->Activate();
  }
}

std::string OmniShellController::GetWindowModeString() const {
  switch (shell_mode_) {
    case ShellMode::kMain:
      return "main";
    case ShellMode::kWorkspace:
      return "workspace";
    case ShellMode::kLittleArc:
      return "little_arc";
    case ShellMode::kPrivate:
      return "private";
    case ShellMode::kTor:
      return "tor";
  }
  return "main";
}

base::DictValue OmniShellController::GetAuxiliarySummary() const {
  base::DictValue d;
  d.Set("windowId", window_id_);
  d.Set("mode", GetWindowModeString());
  d.Set("spaceId", workspace_space_id_);
  std::string title;
  int tab_count = 0;
  if (browser_view_ && browser_view_->browser() &&
      browser_view_->browser()->GetTabStripModel()) {
    TabStripModel* tsm = browser_view_->browser()->GetTabStripModel();
    tab_count = tsm->count();
    if (content::WebContents* wc = tsm->GetActiveWebContents()) {
      title = base::UTF16ToUTF8(wc->GetTitle());
    }
  }
  d.Set("title", title.empty() ? "Omni Browser" : title);
  d.Set("tabCount", tab_count);
  return d;
}

void OmniShellController::OnDownloadCreated(content::DownloadManager* manager,
                                            download::DownloadItem* item) {
  if (!active_ || !item || IsInternalOrExtensionDownload(item)) {
    return;
  }
  const uint32_t dl_id = item->GetId();
  if (item->GetState() != download::DownloadItem::IN_PROGRESS) {
    // Historical download loaded from SQLite History DB — never re-notify.
    completed_download_ids_.insert(dl_id);
    return;
  }
  active_download_ids_.insert(dl_id);
  completed_download_ids_.erase(dl_id);
  OnDownloadUpdated(manager, item);
}

void OmniShellController::OnDownloadUpdated(content::DownloadManager* manager,
                                            download::DownloadItem* item) {
  if (!active_ || !item || IsInternalOrExtensionDownload(item)) {
    return;
  }
  const uint32_t dl_id = item->GetId();
  const base::FilePath target = item->GetTargetFilePath();
  const std::string filename =
      target.empty() ? item->GetFileNameToReportUser().AsUTF8Unsafe()
                     : target.BaseName().AsUTF8Unsafe();
  const std::string save_path = target.AsUTF8Unsafe();
  const auto state = item->GetState();
  if (state == download::DownloadItem::IN_PROGRESS) {
    active_download_ids_.insert(dl_id);
    completed_download_ids_.erase(dl_id);
    base::DictValue evt;
    evt.Set("type", "download-progress");
    evt.Set("id", "dl_" + base::NumberToString(dl_id));
    evt.Set("filename", filename);
    evt.Set("savePath", save_path);
    evt.Set("receivedBytes", static_cast<double>(item->GetReceivedBytes()));
    evt.Set("totalBytes", static_cast<double>(item->GetTotalBytes()));
    const bool is_paused = item->IsPaused();
    evt.Set("isPaused", is_paused);
    evt.Set("paused", is_paused);
    DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
  } else if (state == download::DownloadItem::COMPLETE ||
             state == download::DownloadItem::CANCELLED ||
             state == download::DownloadItem::INTERRUPTED) {
    // Only emit download-done for downloads observed IN_PROGRESS in this
    // session, and strictly once per terminal transition.
    if (active_download_ids_.erase(dl_id) == 0) {
      completed_download_ids_.insert(dl_id);
      return;
    }
    if (!completed_download_ids_.insert(dl_id).second) {
      return;
    }
    base::DictValue evt;
    evt.Set("type", "download-done");
    evt.Set("id", "dl_" + base::NumberToString(dl_id));
    evt.Set("filename", filename);
    evt.Set("originalName", filename);
    evt.Set("savePath", save_path);
    evt.Set("url", item->GetURL().spec());
    evt.Set("totalBytes", static_cast<double>(item->GetTotalBytes()));
    evt.Set("state", state == download::DownloadItem::COMPLETE
                         ? "completed"
                         : (state == download::DownloadItem::CANCELLED
                                ? "cancelled"
                                : "interrupted"));
    DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
  }
}

}  // namespace omni_shell
