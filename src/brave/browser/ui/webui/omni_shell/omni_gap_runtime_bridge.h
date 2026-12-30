// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_GAP_RUNTIME_BRIDGE_H_
#define BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_GAP_RUNTIME_BRIDGE_H_

#include <cstdint>
#include <memory>
#include <string>

#include "base/files/file_path.h"
#include "base/functional/callback.h"
#include "base/task/sequenced_task_runner.h"
#include "base/values.h"

namespace omni_shell {

// Dynamically loads `libomni_gap_runtime.dylib` (`RTLD_NOW | RTLD_LOCAL`) to
// embed GraphProtocol (GAP v2.2.0) inside Omni Browser without symbol clashes
// with Chromium's SQLite or BoringSSL.
//
// All blocking Rust calls run on Chromium's `ThreadPool` while Rust
// `browser_*` host callbacks trampoline safely onto the UI thread.
class OmniGapRuntimeBridge {
 public:
  using HostOpCallback = base::RepeatingCallback<void(
      const std::string& op,
      base::DictValue args,
      base::OnceCallback<void(bool ok, base::Value result)> done)>;

  struct SharedCore;

  OmniGapRuntimeBridge();
  OmniGapRuntimeBridge(const OmniGapRuntimeBridge&) = delete;
  OmniGapRuntimeBridge& operator=(const OmniGapRuntimeBridge&) = delete;
  ~OmniGapRuntimeBridge();

  bool Initialize(const base::FilePath& state_dir,
                  const std::string& bearer_token,
                  bool response_cache_enabled,
                  HostOpCallback host_cb,
                  base::DictValue extra_config = base::DictValue());

  void Shutdown();

  bool IsLoaded() const;
  const std::string& LoadedPath() const;
  const std::string& LastError() const;

  base::DictValue ValidateEndpointUri(const std::string& raw_uri) const;

  void ExecuteAsync(base::DictValue request,
                    base::OnceCallback<void(base::DictValue)> cb);
  void DecideAsync(base::DictValue request,
                   base::OnceCallback<void(base::DictValue)> cb);
  void GetStatusAsync(base::OnceCallback<void(base::DictValue)> cb);
  void SetTransportModesAsync(base::DictValue modes,
                              base::OnceCallback<void(base::DictValue)> cb);
  void LanPairingAsync(base::DictValue action,
                       base::OnceCallback<void(base::DictValue)> cb);
  void VerifyReceiptAsync(base::DictValue request,
                          base::OnceCallback<void(base::DictValue)> cb);
  void InvalidateCacheAsync(const std::string& branch_id,
                            base::OnceCallback<void(base::DictValue)> cb);
  void CuaDoctorAsync(base::DictValue request,
                      base::OnceCallback<void(base::DictValue)> cb);
  void SealArtifactAsync(base::DictValue request,
                         base::OnceCallback<void(base::DictValue)> cb);
  base::DictValue ValidateArtifactRef(const base::DictValue& artifact) const;

 private:
  std::shared_ptr<SharedCore> core_;
  std::string loaded_path_;
  std::string last_error_;
};

}  // namespace omni_shell

#endif  // BRAVE_BROWSER_UI_WEBUI_OMNI_SHELL_OMNI_GAP_RUNTIME_BRIDGE_H_
