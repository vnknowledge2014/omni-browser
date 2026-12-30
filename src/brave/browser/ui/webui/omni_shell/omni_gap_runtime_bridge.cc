// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/webui/omni_shell/omni_gap_runtime_bridge.h"

#include <dlfcn.h>

#include <atomic>
#include <utility>
#include <vector>

#include "base/environment.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/memory/raw_ptr_exclusion.h"
#include "base/path_service.h"
#include "base/task/task_traits.h"
#include "base/task/thread_pool.h"
#include "content/public/browser/browser_task_traits.h"
#include "content/public/browser/browser_thread.h"

namespace omni_shell {

namespace {

typedef void (*OmniGapHostCallFn)(void* user_data,
                                  uint64_t req_id,
                                  const char* op_name,
                                  const char* args_json);

typedef const char* (*FnVersion)(void);
typedef char* (*FnValidateEndpointUri)(const char* raw_uri);
typedef void* (*FnCreate)(const char* config_json,
                          OmniGapHostCallFn host_cb,
                          void* user_data,
                          char** out_err);
typedef void (*FnDestroy)(void* handle);
typedef int32_t (*FnHostReply)(void* handle,
                               uint64_t req_id,
                               int32_t ok,
                               const char* payload_json);
typedef char* (*FnHandleJson)(void* handle, const char* json_str);
typedef char* (*FnHandleOnly)(void* handle);
typedef char* (*FnVerifyReceipt)(const char* json_str);
typedef void (*FnFreeString)(char* ptr);

struct RuntimeApi {
  RAW_PTR_EXCLUSION void* dl = nullptr;
  FnVersion version = nullptr;
  FnValidateEndpointUri validate_endpoint_uri = nullptr;
  FnCreate create = nullptr;
  FnDestroy destroy = nullptr;
  FnHostReply host_reply = nullptr;
  FnHandleJson execute = nullptr;
  FnHandleJson decide = nullptr;
  FnHandleOnly get_status = nullptr;
  FnHandleJson set_transport_modes = nullptr;
  FnHandleJson lan_pairing = nullptr;
  FnVerifyReceipt verify_receipt = nullptr;
  FnHandleJson invalidate_cache = nullptr;
  FnHandleJson cua_doctor = nullptr;
  FnHandleJson seal_artifact = nullptr;
  FnVerifyReceipt validate_artifact_ref = nullptr;
  FnFreeString free_string = nullptr;

  bool IsComplete() const {
    return dl && version && validate_endpoint_uri && create && destroy &&
           host_reply && execute && decide && get_status &&
           set_transport_modes && lan_pairing && verify_receipt &&
           invalidate_cache && free_string;
  }

  ~RuntimeApi() {
    if (dl) {
      dlclose(dl);
      dl = nullptr;
    }
  }
};

std::string SerializeValue(const base::ValueView& v) {
  std::string out;
  base::JSONWriter::Write(v, &out);
  return out;
}

base::DictValue ParseOwnedJsonDict(RuntimeApi* api, char* raw) {
  base::DictValue out;
  if (!raw) {
    out.Set("ok", false);
    out.Set("error", "Null JSON returned from GAP v2.2.0 runtime");
    return out;
  }
  std::string str(raw);
  if (api && api->free_string) {
    api->free_string(raw);
  }
  std::optional<base::DictValue> parsed =
      base::JSONReader::ReadDict(str, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
  if (parsed) {
    return std::move(*parsed);
  }
  out.Set("ok", false);
  out.Set("error", "Malformed JSON returned from GAP v2.2.0 runtime");
  return out;
}

std::vector<base::FilePath> CandidateDylibPaths() {
  std::vector<base::FilePath> paths;
  auto env = base::Environment::Create();
  if (std::optional<std::string> env_path = env->GetVar("OMNI_GAP_RUNTIME_LIB");
      env_path && !env_path->empty()) {
    paths.push_back(base::FilePath::FromUTF8Unsafe(*env_path));
  }

  base::FilePath exe_path;
  if (base::PathService::Get(base::FILE_EXE, &exe_path)) {
    base::FilePath macos_dir = exe_path.DirName();
    base::FilePath contents_dir = macos_dir.DirName();
    paths.push_back(contents_dir.AppendASCII("Frameworks")
                        .AppendASCII("libomni_gap_runtime.dylib"));
    paths.push_back(macos_dir.AppendASCII("libomni_gap_runtime.dylib"));
    paths.push_back(macos_dir.AppendASCII("libomni_gap_runtime.so"));
  }

  base::FilePath cwd;
  if (base::GetCurrentDirectory(&cwd)) {
    base::FilePath release_dir = cwd.AppendASCII("omni_gap_runtime")
                                     .AppendASCII("target")
                                     .AppendASCII("release");
    paths.push_back(release_dir.AppendASCII("libomni_gap_runtime.dylib"));
    paths.push_back(release_dir.AppendASCII("libomni_gap_runtime.so"));
  }
  return paths;
}

}  // namespace

struct OmniGapRuntimeBridge::SharedCore {
  std::unique_ptr<RuntimeApi> api;
  RAW_PTR_EXCLUSION void* engine_handle = nullptr;
  std::atomic<bool> active{false};
  scoped_refptr<base::SequencedTaskRunner> ui_runner;
  HostOpCallback host_cb;
  std::unique_ptr<std::weak_ptr<SharedCore>> callback_self;

  ~SharedCore() {
    active.store(false, std::memory_order_release);
    if (engine_handle && api && api->destroy) {
      api->destroy(engine_handle);
      engine_handle = nullptr;
    }
    callback_self.reset();
  }
};

namespace {

void OnRustHostCallThunk(void* user_data,
                         uint64_t req_id,
                         const char* op_name,
                         const char* args_json) {
  auto* weak_holder =
      static_cast<std::weak_ptr<OmniGapRuntimeBridge::SharedCore>*>(user_data);
  if (!weak_holder) {
    return;
  }
  std::shared_ptr<OmniGapRuntimeBridge::SharedCore> core = weak_holder->lock();
  if (!core || !core->active.load(std::memory_order_acquire) || !core->ui_runner) {
    return;
  }

  std::string op = op_name ? op_name : "";
  base::DictValue args;
  if (args_json && *args_json) {
    if (std::optional<base::DictValue> d = base::JSONReader::ReadDict(
            args_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
      args = std::move(*d);
    }
  }

  core->ui_runner->PostTask(
      FROM_HERE,
      base::BindOnce(
          [](std::weak_ptr<OmniGapRuntimeBridge::SharedCore> weak_core,
             uint64_t id,
             std::string operation,
             base::DictValue op_args) {
            std::shared_ptr<OmniGapRuntimeBridge::SharedCore> c =
                weak_core.lock();
            if (!c || !c->active.load(std::memory_order_acquire) ||
                !c->host_cb) {
              if (c && c->engine_handle && c->api && c->api->host_reply) {
                c->api->host_reply(c->engine_handle, id, 0,
                                   R"({"error":"Bridge shutdown"})");
              }
              return;
            }
            c->host_cb.Run(
                operation, std::move(op_args),
                base::BindOnce(
                    [](std::weak_ptr<OmniGapRuntimeBridge::SharedCore> wc,
                       uint64_t rid,
                       bool ok,
                       base::Value result) {
                      std::shared_ptr<OmniGapRuntimeBridge::SharedCore> locked =
                          wc.lock();
                      if (!locked ||
                          !locked->active.load(std::memory_order_acquire) ||
                          !locked->engine_handle || !locked->api ||
                          !locked->api->host_reply) {
                        return;
                      }
                      std::string json_str = SerializeValue(result);
                      locked->api->host_reply(locked->engine_handle, rid,
                                              ok ? 1 : 0, json_str.c_str());
                    },
                    weak_core, id));
          },
          *weak_holder, req_id, std::move(op), std::move(args)));
}

}  // namespace

OmniGapRuntimeBridge::OmniGapRuntimeBridge() = default;

OmniGapRuntimeBridge::~OmniGapRuntimeBridge() {
  Shutdown();
}

bool OmniGapRuntimeBridge::Initialize(const base::FilePath& state_dir,
                                      const std::string& bearer_token,
                                      bool response_cache_enabled,
                                      HostOpCallback host_cb,
                                      base::DictValue extra_config) {
  Shutdown();
  last_error_.clear();
  loaded_path_.clear();

  std::unique_ptr<RuntimeApi> api = std::make_unique<RuntimeApi>();
  std::string chosen_path;
  for (const base::FilePath& candidate : CandidateDylibPaths()) {
    std::string utf8 = candidate.AsUTF8Unsafe();
    void* handle = dlopen(utf8.c_str(), RTLD_NOW | RTLD_LOCAL);
    if (!handle) {
      continue;
    }
    api->dl = handle;
    api->version = reinterpret_cast<FnVersion>(dlsym(handle, "omni_gap_version"));
    api->validate_endpoint_uri = reinterpret_cast<FnValidateEndpointUri>(
        dlsym(handle, "omni_gap_validate_endpoint_uri"));
    api->create = reinterpret_cast<FnCreate>(dlsym(handle, "omni_gap_create"));
    api->destroy =
        reinterpret_cast<FnDestroy>(dlsym(handle, "omni_gap_destroy"));
    api->host_reply =
        reinterpret_cast<FnHostReply>(dlsym(handle, "omni_gap_host_reply"));
    api->execute =
        reinterpret_cast<FnHandleJson>(dlsym(handle, "omni_gap_execute"));
    api->decide =
        reinterpret_cast<FnHandleJson>(dlsym(handle, "omni_gap_decide"));
    api->get_status =
        reinterpret_cast<FnHandleOnly>(dlsym(handle, "omni_gap_get_status"));
    api->set_transport_modes = reinterpret_cast<FnHandleJson>(
        dlsym(handle, "omni_gap_set_transport_modes"));
    api->lan_pairing =
        reinterpret_cast<FnHandleJson>(dlsym(handle, "omni_gap_lan_pairing"));
    api->verify_receipt = reinterpret_cast<FnVerifyReceipt>(
        dlsym(handle, "omni_gap_verify_receipt"));
    api->invalidate_cache = reinterpret_cast<FnHandleJson>(
        dlsym(handle, "omni_gap_invalidate_cache"));
    api->cua_doctor = reinterpret_cast<FnHandleJson>(
        dlsym(handle, "omni_gap_cua_doctor"));
    api->seal_artifact = reinterpret_cast<FnHandleJson>(
        dlsym(handle, "omni_gap_seal_artifact"));
    api->validate_artifact_ref = reinterpret_cast<FnVerifyReceipt>(
        dlsym(handle, "omni_gap_validate_artifact_ref"));
    api->free_string =
        reinterpret_cast<FnFreeString>(dlsym(handle, "omni_gap_free_string"));

    if (api->IsComplete()) {
      chosen_path = utf8;
      break;
    }
    dlclose(handle);
    api->dl = nullptr;
  }

  if (!api->IsComplete()) {
    last_error_ =
        "libomni_gap_runtime.dylib not found or missing expected exports; using C++ v2.2.0 fallback";
    return false;
  }

  auto core = std::make_shared<SharedCore>();
  core->api = std::move(api);
  core->ui_runner = base::SequencedTaskRunner::GetCurrentDefault();
  core->host_cb = std::move(host_cb);
  core->active.store(true, std::memory_order_release);
  core->callback_self =
      std::make_unique<std::weak_ptr<SharedCore>>(core);

  base::DictValue cfg = std::move(extra_config);
  cfg.Set("stateDir", state_dir.AsUTF8Unsafe());
  cfg.Set("bearerToken", bearer_token);
  cfg.Set("responseCacheEnabled", response_cache_enabled);
  std::string cfg_json = SerializeValue(cfg);

  char* err_out = nullptr;
  void* engine_handle = core->api->create(
      cfg_json.c_str(), &OnRustHostCallThunk, core->callback_self.get(), &err_out);
  if (!engine_handle) {
    if (err_out) {
      last_error_ = err_out;
      core->api->free_string(err_out);
    } else {
      last_error_ = "omni_gap_create returned null";
    }
    return false;
  }

  core->engine_handle = engine_handle;
  core_ = std::move(core);
  loaded_path_ = std::move(chosen_path);
  return true;
}

void OmniGapRuntimeBridge::Shutdown() {
  if (core_) {
    core_->active.store(false, std::memory_order_release);
    core_.reset();
  }
}

bool OmniGapRuntimeBridge::IsLoaded() const {
  return core_ && core_->active.load(std::memory_order_acquire) &&
         core_->engine_handle != nullptr;
}

const std::string& OmniGapRuntimeBridge::LoadedPath() const {
  return loaded_path_;
}

const std::string& OmniGapRuntimeBridge::LastError() const {
  return last_error_;
}

base::DictValue OmniGapRuntimeBridge::ValidateEndpointUri(
    const std::string& raw_uri) const {
  if (!IsLoaded()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("valid", false);
    res.Set("error", "Rust GAP v2.2.0 runtime not loaded");
    return res;
  }
  char* raw = core_->api->validate_endpoint_uri(raw_uri.c_str());
  return ParseOwnedJsonDict(core_->api.get(), raw);
}

void OmniGapRuntimeBridge::ExecuteAsync(
    base::DictValue request,
    base::OnceCallback<void(base::DictValue)> cb) {
  if (!IsLoaded()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error", "Rust GAP v2.2.0 runtime not loaded");
    std::move(cb).Run(std::move(res));
    return;
  }
  std::string payload = SerializeValue(request);
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE, {base::MayBlock()},
      base::BindOnce(
          [](std::shared_ptr<SharedCore> core, std::string json_req) {
            if (!core || !core->active.load(std::memory_order_acquire) ||
                !core->engine_handle) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("error", "Rust GAP v2.2.0 runtime inactive");
              return res;
            }
            char* raw = core->api->execute(core->engine_handle, json_req.c_str());
            return ParseOwnedJsonDict(core->api.get(), raw);
          },
          core_, std::move(payload)),
      std::move(cb));
}

void OmniGapRuntimeBridge::DecideAsync(
    base::DictValue request,
    base::OnceCallback<void(base::DictValue)> cb) {
  if (!IsLoaded()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error", "Rust GAP v2.2.0 runtime not loaded");
    std::move(cb).Run(std::move(res));
    return;
  }
  std::string payload = SerializeValue(request);
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE, {base::MayBlock()},
      base::BindOnce(
          [](std::shared_ptr<SharedCore> core, std::string json_req) {
            if (!core || !core->active.load(std::memory_order_acquire) ||
                !core->engine_handle) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("error", "Rust GAP v2.2.0 runtime inactive");
              return res;
            }
            char* raw = core->api->decide(core->engine_handle, json_req.c_str());
            return ParseOwnedJsonDict(core->api.get(), raw);
          },
          core_, std::move(payload)),
      std::move(cb));
}

void OmniGapRuntimeBridge::GetStatusAsync(
    base::OnceCallback<void(base::DictValue)> cb) {
  if (!IsLoaded()) {
    base::DictValue res;
    res.Set("ok", true);
    res.Set("gapVersion", "2.2.0");
    res.Set("runtimeEngine", "cpp-fallback-v2.0");
    std::move(cb).Run(std::move(res));
    return;
  }
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE, {base::MayBlock()},
      base::BindOnce(
          [](std::shared_ptr<SharedCore> core) {
            if (!core || !core->active.load(std::memory_order_acquire) ||
                !core->engine_handle) {
              base::DictValue res;
              res.Set("ok", true);
              res.Set("gapVersion", "2.2.0");
              res.Set("runtimeEngine", "cpp-fallback-v2.0");
              return res;
            }
            char* raw = core->api->get_status(core->engine_handle);
            return ParseOwnedJsonDict(core->api.get(), raw);
          },
          core_),
      std::move(cb));
}

void OmniGapRuntimeBridge::SetTransportModesAsync(
    base::DictValue modes,
    base::OnceCallback<void(base::DictValue)> cb) {
  if (!IsLoaded()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error", "Rust GAP v2.2.0 runtime not loaded");
    std::move(cb).Run(std::move(res));
    return;
  }
  std::string payload = SerializeValue(modes);
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE, {base::MayBlock()},
      base::BindOnce(
          [](std::shared_ptr<SharedCore> core, std::string json_req) {
            if (!core || !core->active.load(std::memory_order_acquire) ||
                !core->engine_handle) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("error", "Rust GAP v2.2.0 runtime inactive");
              return res;
            }
            char* raw = core->api->set_transport_modes(core->engine_handle,
                                                       json_req.c_str());
            return ParseOwnedJsonDict(core->api.get(), raw);
          },
          core_, std::move(payload)),
      std::move(cb));
}

void OmniGapRuntimeBridge::LanPairingAsync(
    base::DictValue action,
    base::OnceCallback<void(base::DictValue)> cb) {
  if (!IsLoaded()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error", "Rust GAP v2.2.0 runtime not loaded");
    std::move(cb).Run(std::move(res));
    return;
  }
  std::string payload = SerializeValue(action);
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE, {base::MayBlock()},
      base::BindOnce(
          [](std::shared_ptr<SharedCore> core, std::string json_req) {
            if (!core || !core->active.load(std::memory_order_acquire) ||
                !core->engine_handle) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("error", "Rust GAP v2.2.0 runtime inactive");
              return res;
            }
            char* raw =
                core->api->lan_pairing(core->engine_handle, json_req.c_str());
            return ParseOwnedJsonDict(core->api.get(), raw);
          },
          core_, std::move(payload)),
      std::move(cb));
}

void OmniGapRuntimeBridge::VerifyReceiptAsync(
    base::DictValue request,
    base::OnceCallback<void(base::DictValue)> cb) {
  if (!IsLoaded()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("valid", false);
    res.Set("error", "Rust GAP v2.2.0 runtime not loaded");
    std::move(cb).Run(std::move(res));
    return;
  }
  std::string payload = SerializeValue(request);
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE, {base::MayBlock()},
      base::BindOnce(
          [](std::shared_ptr<SharedCore> core, std::string json_req) {
            if (!core || !core->api || !core->api->verify_receipt) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("valid", false);
              res.Set("error", "Rust verify_receipt unavailable");
              return res;
            }
            char* raw = core->api->verify_receipt(json_req.c_str());
            return ParseOwnedJsonDict(core->api.get(), raw);
          },
          core_, std::move(payload)),
      std::move(cb));
}

void OmniGapRuntimeBridge::InvalidateCacheAsync(
    const std::string& branch_id,
    base::OnceCallback<void(base::DictValue)> cb) {
  if (!IsLoaded()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error", "Rust GAP v2.2.0 runtime not loaded");
    std::move(cb).Run(std::move(res));
    return;
  }
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE, {base::MayBlock()},
      base::BindOnce(
          [](std::shared_ptr<SharedCore> core, std::string bid) {
            if (!core || !core->active.load(std::memory_order_acquire) ||
                !core->engine_handle) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("error", "Rust GAP v2.2.0 runtime inactive");
              return res;
            }
            char* raw =
                core->api->invalidate_cache(core->engine_handle, bid.c_str());
            return ParseOwnedJsonDict(core->api.get(), raw);
          },
          core_, branch_id),
      std::move(cb));
}

void OmniGapRuntimeBridge::CuaDoctorAsync(
    base::DictValue request,
    base::OnceCallback<void(base::DictValue)> cb) {
  if (!IsLoaded()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("healthy", false);
    res.Set("error", "Rust GAP v2.2.0 runtime not loaded");
    std::move(cb).Run(std::move(res));
    return;
  }
  std::string payload = SerializeValue(request);
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE, {base::MayBlock()},
      base::BindOnce(
          [](std::shared_ptr<SharedCore> core, std::string json_req) {
            if (!core || !core->active.load(std::memory_order_acquire) ||
                !core->engine_handle || !core->api || !core->api->cua_doctor) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("healthy", false);
              res.Set("error", "omni_gap_cua_doctor unavailable in loaded runtime");
              return res;
            }
            char* raw =
                core->api->cua_doctor(core->engine_handle, json_req.c_str());
            return ParseOwnedJsonDict(core->api.get(), raw);
          },
          core_, std::move(payload)),
      std::move(cb));
}

void OmniGapRuntimeBridge::SealArtifactAsync(
    base::DictValue request,
    base::OnceCallback<void(base::DictValue)> cb) {
  if (!IsLoaded()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error", "Rust GAP v2.2.0 runtime not loaded for ArtifactRef sealing");
    std::move(cb).Run(std::move(res));
    return;
  }
  std::string payload = SerializeValue(request);
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE, {base::MayBlock()},
      base::BindOnce(
          [](std::shared_ptr<SharedCore> core, std::string json_req) {
            if (!core || !core->active.load(std::memory_order_acquire) ||
                !core->api || !core->api->seal_artifact) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("error",
                      "omni_gap_seal_artifact unavailable in loaded runtime");
              return res;
            }
            char* raw = core->api->seal_artifact(core->engine_handle,
                                                 json_req.c_str());
            return ParseOwnedJsonDict(core->api.get(), raw);
          },
          core_, std::move(payload)),
      std::move(cb));
}

base::DictValue OmniGapRuntimeBridge::ValidateArtifactRef(
    const base::DictValue& artifact) const {
  if (!IsLoaded() || !core_ || !core_->api ||
      !core_->api->validate_artifact_ref) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("valid", false);
    res.Set("error",
            "omni_gap_validate_artifact_ref unavailable in loaded runtime");
    return res;
  }
  std::string payload = SerializeValue(artifact);
  char* raw = core_->api->validate_artifact_ref(payload.c_str());
  return ParseOwnedJsonDict(core_->api.get(), raw);
}

}  // namespace omni_shell
