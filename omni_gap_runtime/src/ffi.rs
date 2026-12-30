use std::ffi::{CStr, CString, c_char, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;

use serde_json::{Value, json};

use crate::connector::HostEmitFn;
use crate::runtime::{
    GAP_RUNTIME_VERSION, OmniGapEngine, seal_artifact_static_json,
    validate_artifact_ref_static_json, validate_endpoint_uri_json, verify_receipt_static_json,
};

pub type OmniGapHostCallFn =
    Option<unsafe extern "C" fn(user_data: *mut c_void, req_id: u64, op: *const c_char, args_json: *const c_char)>;

struct SendPtr(*mut c_void);
unsafe impl Send for SendPtr {}
unsafe impl Sync for SendPtr {}

fn to_c_string_ptr(val: Value) -> *mut c_char {
    let serialized = val.to_string();
    let sanitized = if serialized.contains('\0') {
        serialized.replace('\0', "")
    } else {
        serialized
    };
    CString::new(sanitized)
        .map(CString::into_raw)
        .unwrap_or(std::ptr::null_mut())
}

unsafe fn read_c_str(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    unsafe { CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned()
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_version() -> *const c_char {
    static VERSION_BYTES: &[u8] = b"2.2.0\0";
    VERSION_BYTES.as_ptr().cast::<c_char>()
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_validate_endpoint_uri(raw_uri: *const c_char) -> *mut c_char {
    let res = catch_unwind(|| {
        let raw = unsafe { read_c_str(raw_uri) };
        to_c_string_ptr(validate_endpoint_uri_json(&raw))
    });
    res.unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "valid": false, "error": "panic in validate_endpoint_uri" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_create(
    config_json: *const c_char,
    host_cb: OmniGapHostCallFn,
    user_data: *mut c_void,
    out_err: *mut *mut c_char,
) -> *mut c_void {
    let res = catch_unwind(AssertUnwindSafe(|| {
        if !out_err.is_null() {
            unsafe { *out_err = std::ptr::null_mut() };
        }
        let cfg_str = unsafe { read_c_str(config_json) };
        let emitter: Option<HostEmitFn> = host_cb.map(|cb| {
            let ud = SendPtr(user_data);
            let f: HostEmitFn = Arc::new(move |req_id: u64, op_name: String, args: Value| {
                let _ = &ud;
                let op_c = CString::new(op_name.replace('\0', "")).unwrap_or_default();
                let args_c = CString::new(args.to_string().replace('\0', "")).unwrap_or_default();
                unsafe {
                    cb(ud.0, req_id, op_c.as_ptr(), args_c.as_ptr());
                }
            });
            f
        });
        match OmniGapEngine::new(&cfg_str, emitter) {
            Ok(engine) => Box::into_raw(Box::new(engine)).cast::<c_void>(),
            Err(err_msg) => {
                if !out_err.is_null() {
                    let c = CString::new(err_msg.replace('\0', "")).unwrap_or_default();
                    unsafe { *out_err = c.into_raw() };
                }
                std::ptr::null_mut()
            }
        }
    }));
    res.unwrap_or(std::ptr::null_mut())
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_destroy(handle: *mut c_void) {
    if handle.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| {
        let engine = unsafe { Box::from_raw(handle.cast::<OmniGapEngine>()) };
        engine.shutdown();
        drop(engine);
    }));
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_host_reply(
    handle: *mut c_void,
    req_id: u64,
    ok: i32,
    payload_json: *const c_char,
) -> i32 {
    if handle.is_null() {
        return 0;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let engine = unsafe { &*handle.cast::<OmniGapEngine>() };
        let payload = unsafe { read_c_str(payload_json) };
        i32::from(engine.host_reply(req_id, ok != 0, &payload))
    }))
    .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_execute(handle: *mut c_void, request_json: *const c_char) -> *mut c_char {
    if handle.is_null() {
        return to_c_string_ptr(json!({ "ok": false, "error": "null runtime handle" }));
    }
    catch_unwind(AssertUnwindSafe(|| {
        let engine = unsafe { &*handle.cast::<OmniGapEngine>() };
        let req = unsafe { read_c_str(request_json) };
        to_c_string_ptr(engine.execute_json(&req))
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in omni_gap_execute" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_decide(handle: *mut c_void, request_json: *const c_char) -> *mut c_char {
    if handle.is_null() {
        return to_c_string_ptr(json!({ "ok": false, "error": "null runtime handle" }));
    }
    catch_unwind(AssertUnwindSafe(|| {
        let engine = unsafe { &*handle.cast::<OmniGapEngine>() };
        let req = unsafe { read_c_str(request_json) };
        to_c_string_ptr(engine.decide_json(&req))
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in omni_gap_decide" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_get_status(handle: *mut c_void) -> *mut c_char {
    if handle.is_null() {
        return to_c_string_ptr(json!({
            "ok": false,
            "gapVersion": GAP_RUNTIME_VERSION,
            "error": "null runtime handle"
        }));
    }
    catch_unwind(AssertUnwindSafe(|| {
        let engine = unsafe { &*handle.cast::<OmniGapEngine>() };
        to_c_string_ptr(engine.get_status_json())
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in omni_gap_get_status" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_set_transport_modes(
    handle: *mut c_void,
    modes_json: *const c_char,
) -> *mut c_char {
    if handle.is_null() {
        return to_c_string_ptr(json!({ "ok": false, "error": "null runtime handle" }));
    }
    catch_unwind(AssertUnwindSafe(|| {
        let engine = unsafe { &*handle.cast::<OmniGapEngine>() };
        let modes = unsafe { read_c_str(modes_json) };
        to_c_string_ptr(engine.set_transport_modes_json(&modes))
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in set_transport_modes" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_lan_pairing(
    handle: *mut c_void,
    action_json: *const c_char,
) -> *mut c_char {
    if handle.is_null() {
        return to_c_string_ptr(json!({ "ok": false, "error": "null runtime handle" }));
    }
    catch_unwind(AssertUnwindSafe(|| {
        let engine = unsafe { &*handle.cast::<OmniGapEngine>() };
        let act = unsafe { read_c_str(action_json) };
        to_c_string_ptr(engine.lan_pairing_json(&act))
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in lan_pairing" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_verify_receipt(request_json: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        let req = unsafe { read_c_str(request_json) };
        to_c_string_ptr(verify_receipt_static_json(&req))
    })
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "valid": false, "error": "panic in verify_receipt" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_invalidate_cache(
    handle: *mut c_void,
    branch_id: *const c_char,
) -> *mut c_char {
    if handle.is_null() {
        return to_c_string_ptr(json!({ "ok": false, "error": "null runtime handle" }));
    }
    catch_unwind(AssertUnwindSafe(|| {
        let engine = unsafe { &*handle.cast::<OmniGapEngine>() };
        let branch = unsafe { read_c_str(branch_id) };
        to_c_string_ptr(engine.invalidate_cache(&branch))
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in invalidate_cache" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_cua_doctor(
    handle: *mut c_void,
    request_json: *const c_char,
) -> *mut c_char {
    if handle.is_null() {
        return to_c_string_ptr(json!({ "ok": false, "healthy": false, "error": "null runtime handle" }));
    }
    catch_unwind(AssertUnwindSafe(|| {
        let engine = unsafe { &*handle.cast::<OmniGapEngine>() };
        let req = unsafe { read_c_str(request_json) };
        to_c_string_ptr(engine.cua_doctor_json(&req))
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "healthy": false, "error": "panic in cua_doctor" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_seal_artifact(
    handle: *mut c_void,
    request_json: *const c_char,
) -> *mut c_char {
    catch_unwind(AssertUnwindSafe(|| {
        let req = unsafe { read_c_str(request_json) };
        if handle.is_null() {
            to_c_string_ptr(seal_artifact_static_json(&req))
        } else {
            let engine = unsafe { &*handle.cast::<OmniGapEngine>() };
            to_c_string_ptr(engine.seal_artifact_json(&req))
        }
    }))
    .unwrap_or_else(|_| to_c_string_ptr(json!({ "ok": false, "error": "panic in omni_gap_seal_artifact" })))
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_validate_artifact_ref(request_json: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        let req = unsafe { read_c_str(request_json) };
        to_c_string_ptr(validate_artifact_ref_static_json(&req))
    })
    .unwrap_or_else(|_| {
        to_c_string_ptr(json!({ "ok": false, "valid": false, "error": "panic in omni_gap_validate_artifact_ref" }))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn omni_gap_free_string(ptr: *mut c_char) {
    if ptr.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        drop(CString::from_raw(ptr));
    }));
}
