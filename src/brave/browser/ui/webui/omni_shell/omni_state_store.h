// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_STATE_STORE_H_
#define BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_STATE_STORE_H_

#include <cstdint>
#include <string>
#include <vector>

#include "base/containers/flat_map.h"
#include "base/files/file_path.h"
#include "base/functional/callback.h"
#include "base/no_destructor.h"
#include "base/synchronization/lock.h"
#include "base/task/sequenced_task_runner.h"
#include "base/values.h"

namespace omni_shell {

// Persists Omni Browser user state (Spaces, Favorites, Pinned/Today tabs,
// Archive, Boosts, Easels, Notes, Settings, AI Gateway/Threads/Skills, Vault,
// Dia Memory) inside ~/Library/Application Support/Omni Browser/ while keeping
// full backward compatibility with the existing Electron SQLite + JSON files.
class OmniStateStore {
 public:
  static OmniStateStore* GetInstance();

  OmniStateStore(const OmniStateStore&) = delete;
  OmniStateStore& operator=(const OmniStateStore&) = delete;

  base::FilePath GetOmniUserDataDir() const;

  // Async state load/save executed on a MayBlock background sequence.
  void LoadStateAsync(base::OnceCallback<void(base::DictValue)> callback);
  void LoadRedactedStateAsync(
      base::OnceCallback<void(base::DictValue)> callback);
  void SaveStateAsync(base::DictValue next_state,
                      base::OnceCallback<void(bool)> callback);

  static base::DictValue RedactStateForRenderer(const base::DictValue& state);

  struct ResolvedSecret {
    std::string value;
    bool legacy_safe_storage = false;
  };
  ResolvedSecret ResolveDecryptedAiApiKey(
      const base::DictValue& arc_max_config) const;
  void ResolveAiApiKeyAsync(
      base::DictValue arc_max_config,
      base::OnceCallback<void(ResolvedSecret)> callback);
  void ResolveCloudSyncSecretsAsync(
      base::OnceCallback<void(std::pair<std::string, std::string>)> callback);

  // GraphProtocol (GAP v2.2.0) encrypted config & runtime secrets
  struct GapGatewayRuntime {
    bool found = false;
    base::DictValue gateway;
    std::string auth_token;
  };
  struct GapSystem1Runtime {
    base::DictValue config;
    std::string api_key;
  };
  struct GapLocalServerRuntime {
    base::DictValue config;
    std::string bearer_token;
    std::string signing_seed_b64;
  };

  static base::DictValue BuildDefaultGapConfig();
  static base::DictValue RedactGapConfigForRenderer(const base::DictValue& gap);
  void LoadGapConfigRedactedAsync(
      base::OnceCallback<void(base::DictValue)> callback);
  void SaveGapConfigAsync(base::DictValue partial_gap,
                          base::OnceCallback<void(base::DictValue)> callback);
  void UpdateGapGatewayMetadataAsync(
      const std::string& gateway_id,
      base::DictValue metadata_patch,
      base::OnceCallback<void(bool)> callback);
  void ResolveGapGatewayRuntimeAsync(
      const std::string& gateway_id,
      base::OnceCallback<void(GapGatewayRuntime)> callback);
  void ResolveGapSystem1RuntimeAsync(
      base::OnceCallback<void(GapSystem1Runtime)> callback);
  void GetOrCreateGapLocalServerRuntimeAsync(
      bool rotate_token,
      base::OnceCallback<void(GapLocalServerRuntime)> callback);

  // Thread-safe synchronous reads from in-memory cache (populates on first
  // LoadStateAsync).
  std::string LookupCachedFavicon(const std::string& page_url) const;

  struct BoostMatch {
    std::string css;
    std::string js;
    std::string user_agent_mode;
  };
  static std::string CompileBoostCss(const base::DictValue& boost_dict);
  static BoostMatch BuildBoostMatchFromDict(const base::DictValue& boost_dict);
  BoostMatch FindBoostForUrl(const std::string& url_str) const;
  void AddBoostZappedSelectorAsync(const std::string& host,
                                   const std::string& selector,
                                   base::OnceCallback<void(bool)> callback);
  base::DictValue GetCachedStateSnapshot() const;

  // Vault (re_arc_vault.json + .re_arc_vault_key AES-256-GCM)
  void GetVaultSummaryAsync(const std::string& filter_query,
                            base::OnceCallback<void(base::DictValue)> cb);
  void SaveVaultPasswordAsync(base::DictValue payload,
                              base::OnceCallback<void(base::DictValue)> cb);
  void GetVaultSecretAsync(const std::string& id,
                           base::OnceCallback<void(base::DictValue)> cb);
  void DeleteVaultPasswordAsync(const std::string& id,
                                base::OnceCallback<void(bool)> cb);
  void SetVaultNeverSaveAsync(const std::string& host,
                              bool blocked,
                              base::OnceCallback<void(bool)> cb);
  void ExportVaultCsvAsync(base::OnceCallback<void(base::DictValue)> cb);
  void ImportVaultCsvAsync(base::DictValue payload,
                           base::OnceCallback<void(base::DictValue)> cb);
  void PrepareVaultHibpAuditAsync(
      base::OnceCallback<void(base::DictValue)> cb);
  void RenameVaultPasskeyAsync(const std::string& id,
                               const std::string& label,
                               base::OnceCallback<void(bool)> cb);
  void DeleteVaultPasskeyAsync(const std::string& id,
                               base::OnceCallback<void(bool)> cb);
  void ListVaultContactsAsync(
      base::OnceCallback<void(base::DictValue)> cb);
  void SaveVaultContactAsync(base::DictValue payload,
                             base::OnceCallback<void(base::DictValue)> cb);
  void DeleteVaultContactAsync(const std::string& id,
                               base::OnceCallback<void(bool)> cb);

  // Dia Memory & Skills (dia_memory.enc + .dia_memory_key + state.diaSkills)
  void GetMemoriesAsync(const std::string& category,
                        base::OnceCallback<void(base::DictValue)> cb);
  void AddMemoryAsync(base::DictValue payload,
                      base::OnceCallback<void(base::DictValue)> cb);
  void UpdateMemoryAsync(base::DictValue payload,
                         base::OnceCallback<void(base::DictValue)> cb);
  void DeleteMemoryAsync(const std::string& id,
                         base::OnceCallback<void(bool)> cb);
  void ClearMemoriesAsync(base::OnceCallback<void(bool)> cb);
  void GetMemoryStatsAsync(base::OnceCallback<void(base::DictValue)> cb);
  void UpdateProfileAsync(base::DictValue updates,
                          base::OnceCallback<void(base::DictValue)> cb);

  void GetSkillsAsync(base::OnceCallback<void(base::ListValue)> cb);
  void SaveSkillAsync(base::DictValue skill,
                      base::OnceCallback<void(base::DictValue)> cb);
  void DeleteSkillAsync(const std::string& slug_or_id,
                        base::OnceCallback<void(bool)> cb);

  // Imports spaces and tabs from ~/Library/Application Support/Arc/StorableSidebar.json.
  void ImportFromArcAppAsync(base::OnceCallback<void(base::DictValue)> cb);
  void RestorePreArcBackupAsync(const std::string& backup_id,
                                base::OnceCallback<void(base::DictValue)> cb);
  void RefreshFaviconsAsync(base::OnceCallback<void(base::DictValue)> cb);
  void ApplyFaviconUpdatesAsync(base::ListValue updates,
                                base::OnceCallback<void(int)> cb);

  // Public helpers for testing / startup seed inspection.
  static base::DictValue BuildDefaultState();

 private:
  friend class base::NoDestructor<OmniStateStore>;

  OmniStateStore();
  ~OmniStateStore();

  // Runs exclusively on `io_task_runner_` (MayBlock) and synchronizes
  // `cached_state_` / `favicon_cache_` under `lock_`.
  base::DictValue LoadStateBlocking();
  bool SaveStateBlocking(base::DictValue next_state);
  void LoadFaviconCacheBlocking();
  void HydrateSpaceFaviconsLocked(base::DictValue& state) const;

  base::DictValue LoadMemoryVaultBlocking();
  bool SaveMemoryVaultBlocking(const base::DictValue& data);

  base::DictValue LoadPasswordVaultBlocking();
  bool SavePasswordVaultBlocking(const base::DictValue& data);

  std::vector<uint8_t> LoadOrCreateAesKeyBlocking(const std::string& filename);
  base::DictValue EncryptEnvelope(const std::vector<uint8_t>& key,
                                  const std::string& plaintext) const;
  std::string DecryptEnvelope(const std::vector<uint8_t>& key,
                              const base::DictValue& envelope) const;

  scoped_refptr<base::SequencedTaskRunner> io_task_runner_;
  mutable base::Lock lock_;
  bool loaded_ = false;
  base::DictValue cached_state_;
  std::vector<uint8_t> state_key_;
  base::flat_map<std::string, std::string> favicon_cache_;
};

}  // namespace omni_shell

#endif  // BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_STATE_STORE_H_
