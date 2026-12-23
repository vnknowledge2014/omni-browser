// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_ADBLOCK_MANAGER_H_
#define BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_ADBLOCK_MANAGER_H_

#include <optional>
#include <string>

#include "base/functional/callback.h"
#include "base/values.h"
#include "url/gurl.h"

class Profile;

namespace omni_shell {

// Coordinates native Brave Shields / AdGuard filter list subscriptions,
// 0ms cold-boot YouTube & tracker seed rules in AdBlockCustomFiltersProvider,
// AdGuard->uBO rule transpilation, Stealth mode, Allowlist, Filtering Log,
// AdGuard JSON config import/export, and AdGuard Extension Co-op Auto-Yield.
class OmniAdblockManager {
 public:
  // Idempotently provisions cold-boot AdGuard + YouTube seed rules and
  // subscribes default AdGuard filter lists on first run.
  static void EnsureProvisioned();

  // Returns full AdGuard/Shields state snapshot (async to read engine stats).
  static void GetStateAsync(base::OnceCallback<void(base::DictValue)> callback);

  static base::DictValue GetGeneralState(Profile* profile);
  static base::DictValue SetGeneralSettings(Profile* profile,
                                            const base::DictValue& cfg);
  static base::DictValue ResetToDefaults(Profile* profile);

  static bool IsYouTubeAdblockEnabled();
  static base::DictValue SetYouTubeAdblockEnabled(bool enabled);

  static base::DictValue ToggleSubscription(const std::string& url,
                                            bool enabled);
  static base::DictValue AddSubscription(const std::string& url);
  static base::DictValue AddSubscriptionWithTitle(const std::string& url,
                                                  const std::string& title);
  static base::DictValue AddSubscriptionWithMetadata(
      const std::string& url,
      const std::string& title,
      const std::string& category);
  static base::DictValue DeleteSubscription(const std::string& url);
  static base::DictValue SaveUserCustomFilters(const std::string& user_rules);
  static base::DictValue AppendUserCustomRule(const std::string& rule);
  static base::DictValue RemoveUserCustomRule(const std::string& rule);
  static std::string GetUserCosmeticCssForUrl(const GURL& url);

  // Refreshes either a specific subscription URL or all enabled AdGuard lists
  // + regional component lists, returning updated snapshot counts.
  static void RefreshFiltersAsync(
      const std::string& optional_url,
      base::OnceCallback<void(base::DictValue)> callback);

  // Stealth Mode controls (DNT/GPC, WebRTC IP policy, 3P cookies, referrers,
  // and managed $removeparam tracking-parameter stripping).
  static base::DictValue GetStealthState(Profile* profile);
  static base::DictValue SetStealthState(Profile* profile,
                                         const base::DictValue& cfg);

  // Domain Allowlist manager (`@@||domain^$document` + BraveShields sync).
  static base::DictValue GetAllowlistState();
  static base::DictValue AddAllowlistDomain(Profile* profile,
                                            const std::string& domain);
  static base::DictValue AddAllowlistDomainsBulk(
      Profile* profile,
      const std::string& domains_text);
  static base::DictValue RemoveAllowlistDomain(Profile* profile,
                                               const std::string& domain);
  static base::DictValue SetAllowlistInverted(Profile* profile, bool inverted);
  static base::DictValue ClearAllowlist(Profile* profile);
  static base::DictValue ToggleSiteAllowlist(
      Profile* profile,
      const std::string& host,
      std::optional<bool> force_enabled);

  // Thread-safe bounded filtering log ring buffer (max 250 entries).
  static base::DictValue RecordFilteringLogEntry(
      const std::string& tab_id,
      const std::string& page_host,
      const std::string& request_url,
      const std::string& request_host,
      const std::string& category,
      const std::string& action);
  static base::DictValue GetFilteringLog();
  static base::DictValue ClearFilteringLog();
  static base::DictValue SetFilteringLogPaused(bool paused);

  // AdGuard Browser Extension Co-op Auto-Yield coordination.
  static bool IsAdGuardExtensionDetected();
  static bool IsAdGuardExtensionEnabled();
  static bool IsAdGuardExtensionCoopEnabled();
  static void SyncExtensionCoopState(bool adguard_ext_detected,
                                     bool adguard_ext_enabled);
  static base::DictValue SetExtensionCoopConfigured(bool enabled,
                                                    bool adguard_ext_detected,
                                                    bool adguard_ext_enabled);

  // AdGuard Browser Extension .json (protocol-version 1.0) & .txt import/export.
  static base::DictValue ExportConfig(Profile* profile,
                                      const std::string& format,
                                      const std::string& scope = "all");
  static base::DictValue ImportConfig(Profile* profile,
                                      const std::string& content,
                                      const std::string& format);

  // Cancels in-flight AdGuard downloads/compiles and detaches service
  // observers cleanly during browser teardown.
  static void Shutdown();
};

}  // namespace omni_shell

#endif  // BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_ADBLOCK_MANAGER_H_
