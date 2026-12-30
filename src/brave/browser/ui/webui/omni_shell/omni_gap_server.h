// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_GAP_SERVER_H_
#define BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_GAP_SERVER_H_

#include <cstdint>
#include <deque>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "base/containers/flat_map.h"
#include "base/containers/span.h"
#include "base/functional/callback.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/scoped_refptr.h"
#include "base/memory/weak_ptr.h"
#include "base/task/cancelable_task_tracker.h"
#include "base/task/single_thread_task_runner.h"
#include "base/threading/thread.h"
#include "base/time/time.h"
#include "base/timer/timer.h"
#include "base/values.h"

class GURL;
class Profile;

namespace omni_shell {

// Shared GAP v2.2.0 RFC 8785 JCS, Base58BTC, BoringSSL Ed25519 receipt signing
// and verification, <gap:untrusted> spotlighting, and auth-domain guard.
std::string CanonicalizeRfc8785Jcs(const base::Value& value);
std::string Base58BtcEncode(base::span<const uint8_t> bytes);
std::optional<std::vector<uint8_t>> Base58BtcDecode(std::string_view input);
std::string DeriveEd25519PublicKeyBase64(std::string_view seed_b64);
std::string WrapGapUntrusted(std::string_view source, std::string_view body);
bool IsSensitiveAuthDomainUrl(const GURL& url);
std::string FormatUtcIso8601(base::Time time);

base::DictValue SignGapExecutionReceipt(
    base::DictValue credential_subject,
    std::string_view seed_b64,
    std::string_view issuer_uri = "urn:omni:browser:gap:local",
    std::string_view verification_method =
        "urn:omni:browser:gap:local#ed25519-1");

base::DictValue VerifyGapExecutionReceipt(
    const base::Value& receipt_val,
    std::string_view override_pubkey_b64);

base::ListValue BuildStaticGapMcpTools();

// Native loopback Browser GAP v2.2.0 server using net::TCPServerSocket and
// net::HttpServer on a dedicated IO thread, bridging browser_* operations on
// the UI thread behind Rule-of-Two taint tracking and 25s fail-closed approval.
class OmniGapServer {
 public:
  class Delegate {
   public:
    virtual ~Delegate() = default;
    virtual void OnGapServerEvent(base::DictValue event) = 0;
    virtual void SealGapArtifactAsync(
        base::DictValue request,
        base::OnceCallback<void(base::DictValue)> cb) = 0;
  };

  struct TaintState {
    bool a = false;  // Untrusted webpage/external content ingested
    bool b = false;  // Sensitive local data (e.g. history) accessed
    bool c = false;  // Mutating side effect requested/triggered

    base::DictValue ToDict() const;
  };

  OmniGapServer(Profile* profile, Delegate* delegate);
  OmniGapServer(const OmniGapServer&) = delete;
  OmniGapServer& operator=(const OmniGapServer&) = delete;
  ~OmniGapServer();

  void StartAsync(
      int requested_port,
      std::vector<std::string> allowed_origins,
      bool require_approval_for_reversible,
      std::string bearer_token,
      std::string signing_seed_b64,
      base::OnceCallback<void(bool ok, base::DictValue status, std::string err)>
          callback);

  void Stop();

  void UpdateConfig(std::vector<std::string> allowed_origins,
                    bool require_approval_for_reversible,
                    std::string bearer_token,
                    std::string signing_seed_b64);

  bool is_running() const { return running_; }
  int port() const { return bound_port_; }
  const std::string& public_key_base64() const { return public_key_base64_; }
  const std::string& bearer_token() const { return bearer_token_; }

  base::DictValue GetStatusDict() const;

  void DecideApproval(
      const std::string& approval_id,
      const std::string& decision,
      const std::string& note,
      base::OnceCallback<void(base::DictValue)> callback);
  bool HasPendingApproval(const std::string& approval_id) const;
  void ResetTaintForSession();

  // Executes any of the 21 `browser_*` operations for the embedded Rust GAP
  // v2.2.0 runtime bridge, normalizing results to the NGC/GraphQL schema shape.
  void ExecuteBrowserOperationForBridge(
      const std::string& op_name,
      base::DictValue args,
      base::OnceCallback<void(bool ok, base::Value result)> callback);

 private:
  class IoBridge;

  struct HttpIncomingRequest {
    HttpIncomingRequest();
    HttpIncomingRequest(const HttpIncomingRequest&) = delete;
    HttpIncomingRequest& operator=(const HttpIncomingRequest&) = delete;
    HttpIncomingRequest(HttpIncomingRequest&&);
    HttpIncomingRequest& operator=(HttpIncomingRequest&&);
    ~HttpIncomingRequest();

    std::string method;
    std::string path;
    std::string body;
    base::flat_map<std::string, std::string> headers;
  };

  struct GapTaskEntry {
    GapTaskEntry();
    ~GapTaskEntry();

    std::string id;
    std::string state;  // SUBMITTED, WORKING, INPUT_REQUIRED, COMPLETED, FAILED, CANCELED, REJECTED
    std::string operation;
    std::string side_effect_level;
    std::string approval_id;
    base::DictValue args;
    base::Value result;
    std::string error;
    base::DictValue receipt;
    base::Time created_at;
    base::Time updated_at;
  };

  struct PendingApprovalEntry {
    PendingApprovalEntry();
    ~PendingApprovalEntry();

    std::string approval_id;
    std::string task_id;
    std::string operation;
    std::string side_effect_level;
    std::string summary;
    base::DictValue args;
    TaintState taint_snapshot;
    base::Time expires_at;
    std::unique_ptr<base::OneShotTimer> timer;
    base::OnceCallback<void(bool approved,
                            std::string note,
                            base::OnceCallback<void(base::DictValue)> done)>
        on_decision;
  };

  void OnIoStarted(
      int requested_port,
      base::OnceCallback<void(bool ok, base::DictValue status, std::string err)>
          callback,
      int net_error,
      int actual_port);

  void HandleHttpRequestOnUI(int connection_id, HttpIncomingRequest req);

  void SendHttpResponse(int connection_id,
                        int status_code,
                        std::string body,
                        std::string content_type,
                        std::vector<std::pair<std::string, std::string>> extra_headers = {});
  void SendSseChunkedBegin(int connection_id,
                           std::vector<std::pair<std::string, std::string>> extra_headers = {});
  void SendSseChunk(int connection_id, std::string_view event_name, std::string_view data_json);
  void SendSseChunkedEnd(int connection_id);

  bool ValidateHostAndOrigin(const HttpIncomingRequest& req,
                             int* status_out,
                             std::string* error_out) const;
  bool ValidateAuth(const HttpIncomingRequest& req,
                    int* status_out,
                    std::string* error_out) const;

  void HandleGraphQlRequest(int connection_id,
                            const HttpIncomingRequest& req,
                            bool stream_sse);
  void HandleMcpRequest(int connection_id, const HttpIncomingRequest& req);
  void HandleAgUiRequest(int connection_id, const HttpIncomingRequest& req);
  void HandleA2aSendMessage(int connection_id, const HttpIncomingRequest& req);
  void HandleNgcRequest(int connection_id,
                        const std::string& rpc_name,
                        const HttpIncomingRequest& req);

  void ExecuteBrowserOperation(
      const std::string& op_name,
      base::DictValue args,
      bool dry_run,
      base::OnceCallback<void(base::DictValue)> callback);

  void RunReadBrowserOp(const std::string& op_name,
                        base::DictValue args,
                        base::OnceCallback<void(base::DictValue)> callback);
  void RunMutatingBrowserOp(const std::string& op_name,
                            base::DictValue args,
                            bool dry_run,
                            base::OnceCallback<void(base::DictValue)> callback);
  void ExecuteApprovedMutationNow(
      const std::string& op_name,
      const base::DictValue& args,
      base::OnceCallback<void(base::DictValue)> callback);

  void OnApprovalTimeout(const std::string& approval_id);

  base::DictValue BuildMetaGraphDict() const;
  base::DictValue BuildAgentCardDict() const;
  base::DictValue BuildAgUiCapabilitiesDict() const;
  base::DictValue BuildNgcDescribeDict(bool peer_read_only = false) const;
  base::ListValue SearchSchema(const std::string& query, int limit) const;
  base::DictValue RecordSignedReceipt(const std::string& request_id,
                                      const std::string& op_name,
                                      const std::string& side_effect_level,
                                      const base::Value& result_val);
  void EmitEvent(base::DictValue event);

  raw_ptr<Profile> profile_;
  raw_ptr<Delegate> delegate_;

  bool running_ = false;
  int bound_port_ = 0;
  uint64_t generation_ = 1;
  uint64_t audit_seq_ = 0;
  std::string last_audit_chain_hex_;
  std::vector<std::string> allowed_origins_;
  bool require_approval_for_reversible_ = true;
  std::string bearer_token_;
  std::string signing_seed_b64_;
  std::string public_key_base64_;

  TaintState taint_;
  std::deque<base::DictValue> recent_receipts_;
  base::flat_map<std::string, std::unique_ptr<GapTaskEntry>> tasks_;
  base::flat_map<std::string, std::unique_ptr<PendingApprovalEntry>>
      pending_approvals_;

  std::unique_ptr<base::Thread> server_thread_;
  std::unique_ptr<IoBridge> io_bridge_;
  base::CancelableTaskTracker history_tracker_;
  base::WeakPtrFactory<OmniGapServer> weak_factory_{this};
};

}  // namespace omni_shell

#endif  // BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_GAP_SERVER_H_
