// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_GAP_MANAGER_H_
#define BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_GAP_MANAGER_H_

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "base/containers/flat_map.h"
#include "base/functional/callback.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/supports_user_data.h"
#include "base/time/time.h"
#include "base/values.h"
#include "brave/browser/ui/webui/omni_shell/omni_gap_runtime_bridge.h"
#include "brave/browser/ui/webui/omni_shell/omni_gap_server.h"
#include "url/gurl.h"

class Profile;

namespace network {
class SimpleHostResolver;
}  // namespace network

namespace omni_shell {

// Per-Profile GraphProtocol (GAP v2.2.0) client & coordinator backed by the
// embedded Rust runtime (`libomni_gap_runtime.dylib`) + Chromium's
// URLLoaderFactory (HTTP/2 + HTTP/3 QUIC, proxy/DoH/Tor, bypasses CORS),
// managing gateways, /graphql, /graphql/stream, /mcp, /ag-ui, A2A discovery,
// RFC 9728 OAuth PRM, System-1 routing, hybrid Ed25519 + ML-DSA-65 receipt
// verification, multi-mode transports (0/3..3/3), and OmniGapServer.
class OmniGapManager : public base::SupportsUserData::Data,
                       public OmniGapServer::Delegate {
 public:
  using EventCallback = base::RepeatingCallback<void(base::DictValue)>;

  static OmniGapManager* GetForProfile(Profile* profile);

  explicit OmniGapManager(Profile* profile);
  OmniGapManager(const OmniGapManager&) = delete;
  OmniGapManager& operator=(const OmniGapManager&) = delete;
  ~OmniGapManager() override;

  uint64_t AddEventObserver(EventCallback cb);
  void RemoveEventObserver(uint64_t id);

  // Canonical 13 GAP operations matching window.arc / window.reArc contract:
  void GetState(base::OnceCallback<void(base::DictValue)> cb);
  void SaveConfig(base::DictValue partial,
                  base::OnceCallback<void(base::DictValue)> cb);
  void ServerControl(base::DictValue opts,
                     base::OnceCallback<void(base::DictValue)> cb);
  void GetLocalServerToken(base::OnceCallback<void(base::DictValue)> cb);
  void TestGateway(base::DictValue opts,
                   base::OnceCallback<void(base::DictValue)> cb);
  void Query(base::DictValue opts,
             base::OnceCallback<void(base::DictValue)> cb);
  void McpCall(base::DictValue opts,
               base::OnceCallback<void(base::DictValue)> cb);
  void AgUiRun(base::DictValue opts,
               base::OnceCallback<void(base::DictValue)> cb);
  void SendA2aMessage(base::DictValue opts,
                      base::OnceCallback<void(base::DictValue)> cb);
  void System1Route(base::DictValue opts,
                    base::OnceCallback<void(base::DictValue)> cb);
  void GetSystem1Status(base::DictValue opts,
                        base::OnceCallback<void(base::DictValue)> cb);
  void ProbeOrigin(base::DictValue opts,
                   base::OnceCallback<void(base::DictValue)> cb);
  void DecideApproval(base::DictValue opts,
                      base::OnceCallback<void(base::DictValue)> cb);
  void VerifyReceipt(base::DictValue opts,
                     base::OnceCallback<void(base::DictValue)> cb);
  void CancelStream(base::DictValue opts,
                    base::OnceCallback<void(base::DictValue)> cb);

  // New GraphProtocol v2.2.0 native operations:
  void Decide(base::DictValue opts,
              base::OnceCallback<void(base::DictValue)> cb);
  void SetTransportModes(base::DictValue opts,
                         base::OnceCallback<void(base::DictValue)> cb);
  void LanPairing(base::DictValue opts,
                  base::OnceCallback<void(base::DictValue)> cb);
  void ValidateEndpoint(base::DictValue opts,
                        base::OnceCallback<void(base::DictValue)> cb);
  void CuaDoctor(base::DictValue opts,
                 base::OnceCallback<void(base::DictValue)> cb);

  // Passive navigation discovery hook called from OmniTabHelper.
  void OnTabNavigationHeaders(const std::string& tab_id,
                              const GURL& url,
                              const std::string& http_protocol,
                              bool alt_svc_h3,
                              std::vector<std::string> link_hints);

  std::optional<base::DictValue> GetCachedDiscoveryForTabOrOrigin(
      const std::string& tab_id,
      const GURL& url) const;
  bool IsLocalServerRunning() const {
    return local_server_ && local_server_->is_running();
  }

  // Builds <gap:untrusted>-spotlighted context for @gap / @gap:<id> / @agent:<id>.
  void BuildMentionContext(
      const std::vector<std::string>& gap_mentions,
      const std::string& active_tab_id,
      const GURL& active_url,
      base::OnceCallback<void(base::DictValue)> cb);

  // OmniGapServer::Delegate:
  void OnGapServerEvent(base::DictValue event) override;
  void SealGapArtifactAsync(
      base::DictValue request,
      base::OnceCallback<void(base::DictValue)> cb) override;

 private:
  class GapStreamJob;

  struct OriginCacheEntry {
    OriginCacheEntry();
    OriginCacheEntry(OriginCacheEntry&&);
    OriginCacheEntry& operator=(OriginCacheEntry&&);
    ~OriginCacheEntry();

    base::DictValue discovery;
    base::TimeTicks cached_at;
  };

  struct ResolvedEndpoint {
    bool ok = false;
    std::string gateway_id;
    std::string base_url;
    std::string auth_token;
    std::string auth_type = "bearer";
    std::string public_key_b64;
    std::string error;
  };

  void EnsureStartupInitialized();
  void EmitEvent(base::DictValue event);
  base::DictValue BuildServerStatusDict() const;
  base::DictValue BuildDiscoveriesByTabDict() const;

  void ResolveEndpointFromOpts(
      const base::DictValue& opts,
      base::OnceCallback<void(ResolvedEndpoint)> cb);

  void ExecuteMcpCallWithVersion(
      ResolvedEndpoint ep,
      std::string method,
      base::DictValue params,
      std::string proto_version,
      bool allow_fallback,
      base::OnceCallback<void(base::DictValue)> cb);

  void CheckSsrfAndExecuteProbe(
      const GURL& target_origin_url,
      std::string tab_id,
      std::string http_protocol,
      bool alt_svc_h3,
      std::vector<std::string> link_hints,
      bool is_trusted_configured,
      base::OnceCallback<void(base::DictValue)> cb);

  void ExecuteOriginWellKnownProbes(
      const std::string& origin,
      std::string tab_id,
      std::string http_protocol,
      bool alt_svc_h3,
      std::vector<std::string> link_hints,
      std::string matched_gw_id,
      base::OnceCallback<void(base::DictValue)> cb);

  void SyncLocalServerWithConfig(const base::DictValue& gap_config);
  void DispatchBridgeHostOp(
      const std::string& op_name,
      base::DictValue args,
      base::OnceCallback<void(bool ok, base::Value result)> cb);

  raw_ptr<Profile> profile_;
  std::unique_ptr<OmniGapServer> local_server_;
  std::unique_ptr<OmniGapRuntimeBridge> rust_runtime_;
  std::unique_ptr<network::SimpleHostResolver> host_resolver_;
  bool startup_initialized_ = false;
  uint64_t next_observer_id_ = 1;
  uint64_t next_rpc_id_ = 1;
  base::flat_map<uint64_t, EventCallback> observers_;
  base::flat_map<std::string, base::DictValue> discoveries_by_tab_;
  base::flat_map<std::string, OriginCacheEntry> origin_probe_cache_;
  base::flat_map<std::string, std::unique_ptr<GapStreamJob>> active_streams_;
  base::WeakPtrFactory<OmniGapManager> weak_factory_{this};
};

}  // namespace omni_shell

#endif  // BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_GAP_MANAGER_H_
