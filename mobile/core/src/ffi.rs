use std::ffi::{CStr, CString, c_char, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};

use serde_json::{Value, json};

use crate::adblock::{
    compile_wk_content_rule_list, cosmetic_css_for_host, should_block_request,
    strip_tracking_params,
};
use crate::e2ee_sync::{
    ShardEnvelope, decrypt_shard_envelope, encrypt_shard_envelope, merge_workspace_lww,
    sign_manifest_bytes, verify_manifest_bytes,
};
use crate::gap_lan::MobileGapManager;
use crate::omni_ai::build_page_ai_prompt;

fn to_c_string_ptr(val: Value) -> *mut c_char {
    let serialized = val.to_string().replace('\0', "");
    CString::new(serialized)
        .map(CString::into_raw)
        .unwrap_or(std::ptr::null_mut())
}

unsafe fn read_c_str(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned()
}

fn parse_req(ptr: *const c_char) -> Result<Value, Value> {
    let raw = unsafe { read_c_str(ptr) };
    serde_json::from_str(&raw).map_err(|e| json!({ "ok": false, "error": format!("invalid JSON: {e}") }))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_version() -> *const c_char {
    static VER: &[u8] = b"1.0.0-gap2.2.0\0";
    VER.as_ptr().cast::<c_char>()
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_free_string(ptr: *mut c_char) {
    if ptr.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        drop(CString::from_raw(ptr));
    }));
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_e2ee_encrypt_shard(request_json: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        let req = match parse_req(request_json) {
            Ok(v) => v,
            Err(e) => return to_c_string_ptr(e),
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
            .and_then(|s| {
                use base64::Engine as _;
                base64::engine::general_purpose::STANDARD.decode(s.trim()).ok()
            });
        match encrypt_shard_envelope(&payload, pass, repo_id, shard, salt_opt.as_deref(), comp) {
            Ok(env) => to_c_string_ptr(json!({ "ok": true, "envelope": env })),
            Err(e) => to_c_string_ptr(json!({ "ok": false, "error": e })),
        }
    })
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in encrypt_shard" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_e2ee_decrypt_shard(request_json: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        let req = match parse_req(request_json) {
            Ok(v) => v,
            Err(e) => return to_c_string_ptr(e),
        };
        let env_val = req.get("envelope").cloned().unwrap_or(Value::Null);
        let env: ShardEnvelope = match serde_json::from_value(env_val) {
            Ok(e) => e,
            Err(err) => {
                return to_c_string_ptr(json!({
                    "ok": false,
                    "error": format!("ERR_CORRUPT_ENVELOPE: {err}")
                }));
            }
        };
        let pass = req.get("passphrase").and_then(Value::as_str).unwrap_or("");
        let repo_id = req.get("expectedRepoId").and_then(Value::as_str).unwrap_or("");
        let shard = req.get("expectedShard").and_then(Value::as_str).unwrap_or("");
        match decrypt_shard_envelope(&env, pass, repo_id, shard) {
            Ok(payload) => to_c_string_ptr(json!({ "ok": true, "payload": payload })),
            Err(e) => to_c_string_ptr(json!({ "ok": false, "error": e })),
        }
    })
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in decrypt_shard" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_e2ee_sign_manifest(request_json: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        let req = match parse_req(request_json) {
            Ok(v) => v,
            Err(e) => return to_c_string_ptr(e),
        };
        let pass = req.get("passphrase").and_then(Value::as_str).unwrap_or("");
        let salt_b64 = req.get("saltBase64").and_then(Value::as_str).unwrap_or("");
        let body_bytes = if let Some(raw_str) = req.get("manifestBodyJson").and_then(Value::as_str) {
            raw_str.as_bytes().to_vec()
        } else {
            serde_json::to_vec(req.get("manifestBody").unwrap_or(&Value::Null)).unwrap_or_default()
        };
        match sign_manifest_bytes(&body_bytes, pass, salt_b64) {
            Ok(hmac_hex) => to_c_string_ptr(json!({ "ok": true, "hmac": hmac_hex })),
            Err(e) => to_c_string_ptr(json!({ "ok": false, "error": e })),
        }
    })
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in sign_manifest" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_e2ee_verify_manifest(request_json: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        let req = match parse_req(request_json) {
            Ok(v) => v,
            Err(e) => return to_c_string_ptr(e),
        };
        let pass = req.get("passphrase").and_then(Value::as_str).unwrap_or("");
        let salt_b64 = req.get("saltBase64").and_then(Value::as_str).unwrap_or("");
        let hmac_hex = req.get("hmac").and_then(Value::as_str).unwrap_or("");
        let body_bytes = if let Some(raw_str) = req.get("manifestBodyJson").and_then(Value::as_str) {
            raw_str.as_bytes().to_vec()
        } else {
            serde_json::to_vec(req.get("manifestBody").unwrap_or(&Value::Null)).unwrap_or_default()
        };
        match verify_manifest_bytes(&body_bytes, hmac_hex, pass, salt_b64) {
            Ok(valid) => to_c_string_ptr(json!({ "ok": true, "valid": valid })),
            Err(e) => to_c_string_ptr(json!({ "ok": true, "valid": false, "error": e })),
        }
    })
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "valid": false, "error": "panic in verify_manifest" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_e2ee_merge_workspace(request_json: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        let req = match parse_req(request_json) {
            Ok(v) => v,
            Err(e) => return to_c_string_ptr(e),
        };
        let local_ws = req.get("local").cloned().unwrap_or_else(|| json!({}));
        let remote_ws = req.get("remote").cloned().unwrap_or_else(|| json!({}));
        let now_ms = req.get("nowMs").and_then(Value::as_i64).unwrap_or_else(|| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0)
        });
        let merged = merge_workspace_lww(&local_ws, &remote_ws, now_ms);
        to_c_string_ptr(json!({ "ok": true, "merged": merged }))
    })
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in merge_workspace" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_adblock_compile_wk_rules(request_json: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        let req = match parse_req(request_json) {
            Ok(v) => v,
            Err(e) => return to_c_string_ptr(e),
        };
        let user_rules = req.get("userRules").and_then(Value::as_str).unwrap_or("");
        let enabled_builtin = req.get("enabledBuiltin").and_then(Value::as_bool).unwrap_or(true);
        to_c_string_ptr(compile_wk_content_rule_list(user_rules, enabled_builtin))
    })
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in compile_wk_rules" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_adblock_cosmetic_css(request_json: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        let req = match parse_req(request_json) {
            Ok(v) => v,
            Err(e) => return to_c_string_ptr(e),
        };
        let user_rules = req.get("userRules").and_then(Value::as_str).unwrap_or("");
        let host = req.get("host").and_then(Value::as_str).unwrap_or("");
        let css = cosmetic_css_for_host(user_rules, host);
        to_c_string_ptr(json!({ "ok": true, "css": css }))
    })
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in cosmetic_css" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_strip_tracking(raw_url: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        let url_str = unsafe { read_c_str(raw_url) };
        to_c_string_ptr(strip_tracking_params(&url_str))
    })
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in strip_tracking" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_adblock_should_block(request_json: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        let req = match parse_req(request_json) {
            Ok(v) => v,
            Err(e) => return to_c_string_ptr(e),
        };
        let url = req.get("url").and_then(Value::as_str).unwrap_or("");
        let page_host = req.get("pageHost").and_then(Value::as_str).unwrap_or("");
        let user_rules = req.get("userRules").and_then(Value::as_str).unwrap_or("");
        let enabled_builtin = req
            .get("enabledBuiltin")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        to_c_string_ptr(should_block_request(url, page_host, user_rules, enabled_builtin))
    })
    .unwrap_or_else(|_| {
        to_c_string_ptr(json!({ "ok": false, "error": "panic in adblock_should_block" }))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_ai_build_prompt(request_json: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        let req = match parse_req(request_json) {
            Ok(v) => v,
            Err(e) => return to_c_string_ptr(e),
        };
        to_c_string_ptr(build_page_ai_prompt(&req))
    })
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in ai_build_prompt" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_gap_create(state_dir: *const c_char, out_err: *mut *mut c_char) -> *mut c_void {
    catch_unwind(AssertUnwindSafe(|| {
        if !out_err.is_null() {
            unsafe { *out_err = std::ptr::null_mut() };
        }
        let dir = unsafe { read_c_str(state_dir) };
        match MobileGapManager::new(&dir) {
            Ok(mgr) => Box::into_raw(Box::new(mgr)).cast::<c_void>(),
            Err(err) => {
                if !out_err.is_null() {
                    let c = CString::new(err.replace('\0', "")).unwrap_or_default();
                    unsafe { *out_err = c.into_raw() };
                }
                std::ptr::null_mut()
            }
        }
    }))
    .unwrap_or(std::ptr::null_mut())
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_gap_destroy(handle: *mut c_void) {
    if handle.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        drop(Box::from_raw(handle.cast::<MobileGapManager>()));
    }));
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_gap_identity(handle: *mut c_void) -> *mut c_char {
    if handle.is_null() {
        return to_c_string_ptr(json!({ "ok": false, "error": "null gap handle" }));
    }
    catch_unwind(AssertUnwindSafe(|| {
        let mgr = unsafe { &*handle.cast::<MobileGapManager>() };
        to_c_string_ptr(mgr.identity_json())
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in gap_identity" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_gap_list_peers(handle: *mut c_void) -> *mut c_char {
    if handle.is_null() {
        return to_c_string_ptr(json!({ "ok": false, "error": "null gap handle" }));
    }
    catch_unwind(AssertUnwindSafe(|| {
        let mgr = unsafe { &*handle.cast::<MobileGapManager>() };
        to_c_string_ptr(mgr.list_peers_json())
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in gap_list_peers" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_gap_accept_qr(handle: *mut c_void, request_json: *const c_char) -> *mut c_char {
    if handle.is_null() {
        return to_c_string_ptr(json!({ "ok": false, "error": "null gap handle" }));
    }
    catch_unwind(AssertUnwindSafe(|| {
        let mgr = unsafe { &*handle.cast::<MobileGapManager>() };
        let req = unsafe { read_c_str(request_json) };
        to_c_string_ptr(mgr.accept_qr_json(&req))
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in gap_accept_qr" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_gap_sas_pair(handle: *mut c_void, request_json: *const c_char) -> *mut c_char {
    if handle.is_null() {
        return to_c_string_ptr(json!({ "ok": false, "error": "null gap handle" }));
    }
    catch_unwind(AssertUnwindSafe(|| {
        let mgr = unsafe { &*handle.cast::<MobileGapManager>() };
        let req = unsafe { read_c_str(request_json) };
        to_c_string_ptr(mgr.sas_pair_json(&req))
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in gap_sas_pair" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_gap_revoke_peer(handle: *mut c_void, peer_id: *const c_char) -> *mut c_char {
    if handle.is_null() {
        return to_c_string_ptr(json!({ "ok": false, "error": "null gap handle" }));
    }
    catch_unwind(AssertUnwindSafe(|| {
        let mgr = unsafe { &*handle.cast::<MobileGapManager>() };
        let pid = unsafe { read_c_str(peer_id) };
        to_c_string_ptr(mgr.revoke_peer_json(&pid))
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in gap_revoke_peer" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_mobile_gap_lan_query(handle: *mut c_void, request_json: *const c_char) -> *mut c_char {
    if handle.is_null() {
        return to_c_string_ptr(json!({ "ok": false, "error": "null gap handle" }));
    }
    catch_unwind(AssertUnwindSafe(|| {
        let mgr = unsafe { &*handle.cast::<MobileGapManager>() };
        let req = unsafe { read_c_str(request_json) };
        to_c_string_ptr(mgr.lan_query_json(&req))
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in gap_lan_query" })))
}
