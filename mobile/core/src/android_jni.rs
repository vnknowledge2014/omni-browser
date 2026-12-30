use std::panic::{AssertUnwindSafe, catch_unwind};

use base64::Engine as _;
use jni::JNIEnv;
use jni::objects::{JClass, JString};
use jni::sys::{jlong, jstring};
use serde_json::{Value, json};

use crate::adblock::{cosmetic_css_for_host, should_block_request, strip_tracking_params};
use crate::e2ee_sync::{
    ShardEnvelope, decrypt_shard_envelope, encrypt_shard_envelope, merge_workspace_lww,
    sign_manifest_bytes, verify_manifest_bytes,
};
use crate::gap_lan::MobileGapManager;
use crate::omni_ai::build_page_ai_prompt;

fn get_string(env: &mut JNIEnv, input: JString) -> String {
    env.get_string(&input)
        .map(Into::into)
        .unwrap_or_default()
}

fn ret_json(env: &JNIEnv, val: Value) -> jstring {
    env.new_string(val.to_string())
        .map(|s| s.into_raw())
        .unwrap_or(std::ptr::null_mut())
}

fn parse_req(raw: &str) -> Result<Value, Value> {
    serde_json::from_str(raw)
        .map_err(|e| json!({ "ok": false, "error": format!("invalid JSON: {e}") }))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeVersion(
    env: JNIEnv,
    _cls: JClass,
) -> jstring {
    env.new_string("1.1.0-gap2.2.0")
        .map(|s| s.into_raw())
        .unwrap_or(std::ptr::null_mut())
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeE2eeEncryptShard(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    let raw = get_string(&mut env, req_json);
    let out = catch_unwind(|| {
        let req = match parse_req(&raw) {
            Ok(v) => v,
            Err(e) => return e,
        };
        let payload = req.get("payload").cloned().unwrap_or(Value::Null);
        let pass = req.get("passphrase").and_then(Value::as_str).unwrap_or("");
        let repo_id = req.get("repoId").and_then(Value::as_str).unwrap_or("");
        let shard = req.get("shard").and_then(Value::as_str).unwrap_or("");
        let comp = req.get("comp").and_then(Value::as_str).unwrap_or("gzip");
        let salt_opt = req
            .get("saltBase64")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .and_then(|s| base64::engine::general_purpose::STANDARD.decode(s.trim()).ok());
        match encrypt_shard_envelope(&payload, pass, repo_id, shard, salt_opt.as_deref(), comp) {
            Ok(envelope) => json!({ "ok": true, "envelope": envelope }),
            Err(e) => json!({ "ok": false, "error": e }),
        }
    })
    .unwrap_or_else(|_| json!({ "ok": false, "error": "panic in nativeE2eeEncryptShard" }));
    ret_json(&env, out)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeE2eeDecryptShard(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    let raw = get_string(&mut env, req_json);
    let out = catch_unwind(|| {
        let req = match parse_req(&raw) {
            Ok(v) => v,
            Err(e) => return e,
        };
        let env_val = req.get("envelope").cloned().unwrap_or(Value::Null);
        let env_obj: ShardEnvelope = match serde_json::from_value(env_val) {
            Ok(v) => v,
            Err(e) => return json!({ "ok": false, "error": format!("ERR_CORRUPT_ENVELOPE: {e}") }),
        };
        let pass = req.get("passphrase").and_then(Value::as_str).unwrap_or("");
        let repo_id = req.get("expectedRepoId").and_then(Value::as_str).unwrap_or("");
        let shard = req.get("expectedShard").and_then(Value::as_str).unwrap_or("");
        match decrypt_shard_envelope(&env_obj, pass, repo_id, shard) {
            Ok(payload) => json!({ "ok": true, "payload": payload }),
            Err(e) => json!({ "ok": false, "error": e }),
        }
    })
    .unwrap_or_else(|_| json!({ "ok": false, "error": "panic in nativeE2eeDecryptShard" }));
    ret_json(&env, out)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeE2eeSignManifest(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    let raw = get_string(&mut env, req_json);
    let out = catch_unwind(|| {
        let req = match parse_req(&raw) {
            Ok(v) => v,
            Err(e) => return e,
        };
        let pass = req.get("passphrase").and_then(Value::as_str).unwrap_or("");
        let salt_b64 = req.get("saltBase64").and_then(Value::as_str).unwrap_or("");
        let body = req
            .get("manifestBodyJson")
            .and_then(Value::as_str)
            .unwrap_or("")
            .as_bytes();
        match sign_manifest_bytes(body, pass, salt_b64) {
            Ok(hmac) => json!({ "ok": true, "hmac": hmac }),
            Err(e) => json!({ "ok": false, "error": e }),
        }
    })
    .unwrap_or_else(|_| json!({ "ok": false, "error": "panic in nativeE2eeSignManifest" }));
    ret_json(&env, out)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeE2eeVerifyManifest(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    let raw = get_string(&mut env, req_json);
    let out = catch_unwind(|| {
        let req = match parse_req(&raw) {
            Ok(v) => v,
            Err(e) => return e,
        };
        let pass = req.get("passphrase").and_then(Value::as_str).unwrap_or("");
        let salt_b64 = req.get("saltBase64").and_then(Value::as_str).unwrap_or("");
        let hmac = req.get("hmac").and_then(Value::as_str).unwrap_or("");
        let body = req
            .get("manifestBodyJson")
            .and_then(Value::as_str)
            .unwrap_or("")
            .as_bytes();
        match verify_manifest_bytes(body, hmac, pass, salt_b64) {
            Ok(valid) => json!({ "ok": true, "valid": valid }),
            Err(e) => json!({ "ok": false, "valid": false, "error": e }),
        }
    })
    .unwrap_or_else(|_| json!({ "ok": false, "valid": false, "error": "panic in verifyManifest" }));
    ret_json(&env, out)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeE2eeMergeWorkspace(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    let raw = get_string(&mut env, req_json);
    let out = catch_unwind(|| {
        let req = match parse_req(&raw) {
            Ok(v) => v,
            Err(e) => return e,
        };
        let local = req.get("local").cloned().unwrap_or_else(|| json!({}));
        let remote = req.get("remote").cloned().unwrap_or_else(|| json!({}));
        let now_ms = req.get("nowMs").and_then(Value::as_i64).unwrap_or(0);
        json!({ "ok": true, "merged": merge_workspace_lww(&local, &remote, now_ms) })
    })
    .unwrap_or_else(|_| json!({ "ok": false, "error": "panic in mergeWorkspace" }));
    ret_json(&env, out)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeAdblockShouldBlock(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    let raw = get_string(&mut env, req_json);
    let out = catch_unwind(|| {
        let req = match parse_req(&raw) {
            Ok(v) => v,
            Err(e) => return e,
        };
        let url = req.get("url").and_then(Value::as_str).unwrap_or("");
        let page_host = req.get("pageHost").and_then(Value::as_str).unwrap_or("");
        let user_rules = req.get("userRules").and_then(Value::as_str).unwrap_or("");
        let enabled_builtin = req
            .get("enabledBuiltin")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        should_block_request(url, page_host, user_rules, enabled_builtin)
    })
    .unwrap_or_else(|_| json!({ "ok": false, "blocked": false }));
    ret_json(&env, out)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeAdblockCosmeticCss(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    let raw = get_string(&mut env, req_json);
    let out = catch_unwind(|| {
        let req = match parse_req(&raw) {
            Ok(v) => v,
            Err(e) => return e,
        };
        let user_rules = req.get("userRules").and_then(Value::as_str).unwrap_or("");
        let host = req.get("host").and_then(Value::as_str).unwrap_or("");
        json!({ "ok": true, "css": cosmetic_css_for_host(user_rules, host) })
    })
    .unwrap_or_else(|_| json!({ "ok": false, "css": "" }));
    ret_json(&env, out)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeStripTracking(
    mut env: JNIEnv,
    _cls: JClass,
    raw_url: JString,
) -> jstring {
    let u = get_string(&mut env, raw_url);
    let out = catch_unwind(|| strip_tracking_params(&u))
        .unwrap_or_else(|_| json!({ "ok": false, "url": u, "strippedCount": 0, "changed": false }));
    ret_json(&env, out)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeAiBuildPrompt(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    let raw = get_string(&mut env, req_json);
    let out = catch_unwind(|| {
        let req = match parse_req(&raw) {
            Ok(v) => v,
            Err(e) => return e,
        };
        build_page_ai_prompt(&req)
    })
    .unwrap_or_else(|_| json!({ "ok": false, "error": "panic in aiBuildPrompt" }));
    ret_json(&env, out)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeGapCreate(
    mut env: JNIEnv,
    _cls: JClass,
    state_dir: JString,
) -> jlong {
    let dir = get_string(&mut env, state_dir);
    catch_unwind(AssertUnwindSafe(|| match MobileGapManager::new(&dir) {
        Ok(mgr) => Box::into_raw(Box::new(mgr)) as jlong,
        Err(_) => 0,
    }))
    .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeGapDestroy(
    _env: JNIEnv,
    _cls: JClass,
    handle: jlong,
) {
    if handle == 0 {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        drop(Box::from_raw(handle as *mut MobileGapManager));
    }));
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeGapIdentity(
    env: JNIEnv,
    _cls: JClass,
    handle: jlong,
) -> jstring {
    if handle == 0 {
        return ret_json(&env, json!({ "ok": false, "error": "null gap handle" }));
    }
    let out = catch_unwind(AssertUnwindSafe(|| {
        let mgr = unsafe { &*(handle as *const MobileGapManager) };
        mgr.identity_json()
    }))
    .unwrap_or_else(|_| json!({ "ok": false, "error": "panic in gapIdentity" }));
    ret_json(&env, out)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeGapListPeers(
    env: JNIEnv,
    _cls: JClass,
    handle: jlong,
) -> jstring {
    if handle == 0 {
        return ret_json(&env, json!({ "ok": false, "peers": [] }));
    }
    let out = catch_unwind(AssertUnwindSafe(|| {
        let mgr = unsafe { &*(handle as *const MobileGapManager) };
        mgr.list_peers_json()
    }))
    .unwrap_or_else(|_| json!({ "ok": false, "peers": [] }));
    ret_json(&env, out)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeGapAcceptQr(
    mut env: JNIEnv,
    _cls: JClass,
    handle: jlong,
    req_json: JString,
) -> jstring {
    if handle == 0 {
        return ret_json(&env, json!({ "ok": false, "error": "null gap handle" }));
    }
    let raw = get_string(&mut env, req_json);
    let out = catch_unwind(AssertUnwindSafe(|| {
        let mgr = unsafe { &*(handle as *const MobileGapManager) };
        mgr.accept_qr_json(&raw)
    }))
    .unwrap_or_else(|_| json!({ "ok": false, "error": "panic in gapAcceptQr" }));
    ret_json(&env, out)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeGapRevokePeer(
    mut env: JNIEnv,
    _cls: JClass,
    handle: jlong,
    peer_id: JString,
) -> jstring {
    if handle == 0 {
        return ret_json(&env, json!({ "ok": false, "error": "null gap handle" }));
    }
    let pid = get_string(&mut env, peer_id);
    let out = catch_unwind(AssertUnwindSafe(|| {
        let mgr = unsafe { &*(handle as *const MobileGapManager) };
        mgr.revoke_peer_json(&pid)
    }))
    .unwrap_or_else(|_| json!({ "ok": false, "error": "panic in gapRevokePeer" }));
    ret_json(&env, out)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_omni_browser_mobile_core_RustCoreBridge_nativeGapLanQuery(
    mut env: JNIEnv,
    _cls: JClass,
    handle: jlong,
    req_json: JString,
) -> jstring {
    if handle == 0 {
        return ret_json(&env, json!({ "ok": false, "error": "null gap handle" }));
    }
    let raw = get_string(&mut env, req_json);
    let out = catch_unwind(AssertUnwindSafe(|| {
        let mgr = unsafe { &*(handle as *const MobileGapManager) };
        mgr.lan_query_json(&raw)
    }))
    .unwrap_or_else(|_| json!({ "ok": false, "error": "panic in gapLanQuery" }));
    ret_json(&env, out)
}
