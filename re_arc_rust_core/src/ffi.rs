// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

use std::ffi::{c_char, c_void, CStr, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};

use crate::adblock::AdblockEngine;
use crate::compress::{lz4_compress_bound, lz4_compress_raw, lz4_decompress_raw};
use crate::crypto::zeroize_raw;
use crate::fuzzy::FuzzyMatcher;
use crate::system::{get_ram_stats, RamStats};
use crate::transfers::{
    idm_cancel_download, idm_pause_download, idm_resume_download, idm_start_download,
    torrent_get_stream_url, torrent_inspect, torrent_list_json, torrent_pause, torrent_remove,
    torrent_resume, torrent_select_files, torrent_start, TransferEngine,
};

#[repr(i32)]
#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum ReArcStatus {
    Ok = 0,
    ErrNullPtr = -1,
    ErrInvalidUtf8 = -2,
    ErrBufferTooSmall = -3,
    ErrDecompressFailed = -4,
    ErrEngineInitFailed = -5,
    ErrPanic = -6,
    ErrUnknown = -99,
}

/// Initialize an adblock engine from an array of ABP/uBlock filter rules.
#[no_mangle]
pub unsafe extern "C" fn re_arc_adblock_init(
    rules: *const *const c_char,
    num_rules: usize,
    out_engine: *mut *mut c_void,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        if out_engine.is_null() {
            return ReArcStatus::ErrNullPtr;
        }
        if rules.is_null() && num_rules > 0 {
            return ReArcStatus::ErrNullPtr;
        }

        let mut rule_strings = Vec::with_capacity(num_rules);
        for i in 0..num_rules {
            let rule_ptr = *rules.add(i);
            if rule_ptr.is_null() {
                return ReArcStatus::ErrNullPtr;
            }
            let cstr = match CStr::from_ptr(rule_ptr).to_str() {
                Ok(s) => s,
                Err(_) => return ReArcStatus::ErrInvalidUtf8,
            };
            rule_strings.push(cstr.to_string());
        }

        let engine = AdblockEngine::new(&rule_strings);
        let boxed = Box::new(engine);
        *out_engine = Box::into_raw(boxed) as *mut c_void;
        ReArcStatus::Ok
    }));

    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Check if a network request URL is blocked.
#[no_mangle]
pub unsafe extern "C" fn re_arc_adblock_check_url(
    engine: *mut c_void,
    url: *const c_char,
    source_url: *const c_char,
    request_type: *const c_char,
    out_blocked: *mut bool,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        if engine.is_null() || url.is_null() || out_blocked.is_null() {
            return ReArcStatus::ErrNullPtr;
        }

        let url_str = match CStr::from_ptr(url).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };

        let source_url_str = if source_url.is_null() {
            ""
        } else {
            match CStr::from_ptr(source_url).to_str() {
                Ok(s) => s,
                Err(_) => return ReArcStatus::ErrInvalidUtf8,
            }
        };

        let req_type_str = if request_type.is_null() {
            ""
        } else {
            match CStr::from_ptr(request_type).to_str() {
                Ok(s) => s,
                Err(_) => return ReArcStatus::ErrInvalidUtf8,
            }
        };

        let engine_ref = &*(engine as *const AdblockEngine);
        let (blocked, _) = engine_ref.check_network_urls(url_str, source_url_str, req_type_str);
        *out_blocked = blocked;

        ReArcStatus::Ok
    }));

    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Destroy an adblock engine instance.
#[no_mangle]
pub unsafe extern "C" fn re_arc_adblock_destroy(engine: *mut c_void) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        if !engine.is_null() {
            drop(Box::from_raw(engine as *mut AdblockEngine));
        }
        ReArcStatus::Ok
    }));

    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Perform SIMD fuzzy matching on UTF-8 strings using nucleo-matcher.
#[no_mangle]
pub unsafe extern "C" fn re_arc_fuzzy_match(
    needle: *const c_char,
    haystack: *const c_char,
    matched_indices_out: *mut u32,
    max_indices: u32,
    out_score: *mut i32,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        if needle.is_null() || haystack.is_null() || out_score.is_null() {
            return ReArcStatus::ErrNullPtr;
        }

        let needle_str = match CStr::from_ptr(needle).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };

        let haystack_str = match CStr::from_ptr(haystack).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };

        let mut matcher = FuzzyMatcher::new();
        if let Some(res) = matcher.fuzzy_match(needle_str, haystack_str) {
            *out_score = res.score as i32;
            if !matched_indices_out.is_null() && max_indices > 0 {
                let to_copy = res.indices.len().min(max_indices as usize);
                for i in 0..to_copy {
                    *matched_indices_out.add(i) = res.indices[i];
                }
            }
        } else {
            *out_score = 0;
        }

        ReArcStatus::Ok
    }));

    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Calculate upper bound of compressed size for LZ4 block compression.
#[no_mangle]
pub extern "C" fn re_arc_lz4_compress_bound(src_len: usize) -> usize {
    lz4_compress_bound(src_len)
}

/// Compresses data into pre-allocated destination buffer.
#[no_mangle]
pub unsafe extern "C" fn re_arc_lz4_compress(
    src: *const u8,
    src_len: usize,
    dst: *mut u8,
    dst_cap: usize,
    out_len: *mut i32,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        if (src.is_null() && src_len > 0) || (dst.is_null() && dst_cap > 0) || out_len.is_null() {
            return ReArcStatus::ErrNullPtr;
        }

        let bound = lz4_compress_bound(src_len);
        if dst_cap < bound {
            return ReArcStatus::ErrBufferTooSmall;
        }

        let src_slice = if src_len == 0 {
            &[]
        } else {
            std::slice::from_raw_parts(src, src_len)
        };

        let dst_slice = if dst_cap == 0 {
            &mut []
        } else {
            std::slice::from_raw_parts_mut(dst, dst_cap)
        };

        match lz4_compress_raw(src_slice, dst_slice) {
            Ok(written) => {
                *out_len = written as i32;
                ReArcStatus::Ok
            }
            Err(_) => ReArcStatus::ErrBufferTooSmall,
        }
    }));

    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Decompresses data into pre-allocated destination buffer.
#[no_mangle]
pub unsafe extern "C" fn re_arc_lz4_decompress(
    src: *const u8,
    src_len: usize,
    dst: *mut u8,
    dst_cap: usize,
    out_len: *mut i32,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        if (src.is_null() && src_len > 0) || (dst.is_null() && dst_cap > 0) || out_len.is_null() {
            return ReArcStatus::ErrNullPtr;
        }

        let src_slice = if src_len == 0 {
            &[]
        } else {
            std::slice::from_raw_parts(src, src_len)
        };

        let dst_slice = if dst_cap == 0 {
            &mut []
        } else {
            std::slice::from_raw_parts_mut(dst, dst_cap)
        };

        match lz4_decompress_raw(src_slice, dst_slice) {
            Ok(written) => {
                *out_len = written as i32;
                ReArcStatus::Ok
            }
            Err(_) => ReArcStatus::ErrDecompressFailed,
        }
    }));

    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Query real physical footprint and memory pressure from macOS Mach kernel.
#[no_mangle]
pub unsafe extern "C" fn re_arc_get_ram_info(out_info: *mut RamStats) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        if out_info.is_null() {
            return ReArcStatus::ErrNullPtr;
        }

        *out_info = get_ram_stats();
        ReArcStatus::Ok
    }));

    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Cryptographically scrub sensitive memory buffer using zeroize.
#[no_mangle]
pub unsafe extern "C" fn re_arc_zeroize_memory(ptr: *mut c_void, len: usize) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        if !ptr.is_null() && len > 0 {
            zeroize_raw(ptr as *mut u8, len);
        }
        ReArcStatus::Ok
    }));

    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Convert ReArcStatus code into human-readable description.
#[no_mangle]
pub extern "C" fn re_arc_error_string(error_code: i32) -> *const c_char {
    let s = match error_code {
        0 => "Success\0",
        -1 => "Null pointer error\0",
        -2 => "Invalid UTF-8 string\0",
        -3 => "Destination buffer too small\0",
        -4 => "Decompression failed\0",
        -5 => "Engine initialization failed\0",
        -6 => "Rust panic caught at FFI boundary\0",
        _ => "Unknown error\0",
    };
    s.as_ptr() as *const c_char
}

unsafe fn alloc_c_string(s: &str) -> *mut c_char {
    let sanitized = if s.as_bytes().contains(&0) {
        s.replace('\0', "")
    } else {
        s.to_string()
    };
    CString::new(sanitized)
        .unwrap_or_else(|_| CString::new("").unwrap())
        .into_raw()
}

unsafe fn set_opt_c_string(out_ptr: *mut *mut c_char, val: &str) {
    if !out_ptr.is_null() {
        *out_ptr = alloc_c_string(val);
    }
}

unsafe fn clear_opt_c_string(out_ptr: *mut *mut c_char) {
    if !out_ptr.is_null() {
        *out_ptr = std::ptr::null_mut();
    }
}

/// Frees a heap-allocated C string returned by Re-Arc FFI functions.
#[no_mangle]
pub unsafe extern "C" fn re_arc_free_string(ptr: *mut c_char) {
    if !ptr.is_null() {
        drop(CString::from_raw(ptr));
    }
}

/// Initializes the TransferEngine singleton (IDM HTTP + librqbit + StreamServer).
#[no_mangle]
pub unsafe extern "C" fn re_arc_transfer_init(
    config_json: *const c_char,
    out_err: *mut *mut c_char,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        clear_opt_c_string(out_err);
        if config_json.is_null() {
            return ReArcStatus::ErrNullPtr;
        }
        let cfg = match CStr::from_ptr(config_json).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };
        match TransferEngine::init(cfg) {
            Ok(_) => ReArcStatus::Ok,
            Err(e) => {
                set_opt_c_string(out_err, &e);
                ReArcStatus::ErrEngineInitFailed
            }
        }
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Shuts down the TransferEngine singleton and stops loopback ports.
#[no_mangle]
pub unsafe extern "C" fn re_arc_transfer_shutdown() -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        let _ = TransferEngine::shutdown();
        ReArcStatus::Ok
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Inspects a magnet link, torrent file path, or base64 torrent payload without allocating download files.
#[no_mangle]
pub unsafe extern "C" fn re_arc_torrent_inspect(
    source: *const c_char,
    out_json: *mut *mut c_char,
    out_err: *mut *mut c_char,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        clear_opt_c_string(out_json);
        clear_opt_c_string(out_err);
        if source.is_null() || out_json.is_null() {
            return ReArcStatus::ErrNullPtr;
        }
        let src_str = match CStr::from_ptr(source).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };
        match torrent_inspect(src_str) {
            Ok(json) => {
                *out_json = alloc_c_string(&json);
                ReArcStatus::Ok
            }
            Err(e) => {
                set_opt_c_string(out_err, &e);
                ReArcStatus::ErrUnknown
            }
        }
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Starts a BitTorrent download from JSON TorrentStartParams.
#[no_mangle]
pub unsafe extern "C" fn re_arc_torrent_start(
    params_json: *const c_char,
    out_id: *mut *mut c_char,
    out_err: *mut *mut c_char,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        clear_opt_c_string(out_id);
        clear_opt_c_string(out_err);
        if params_json.is_null() || out_id.is_null() {
            return ReArcStatus::ErrNullPtr;
        }
        let params_str = match CStr::from_ptr(params_json).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };
        match torrent_start(params_str) {
            Ok(id) => {
                *out_id = alloc_c_string(&id);
                ReArcStatus::Ok
            }
            Err(e) => {
                set_opt_c_string(out_err, &e);
                ReArcStatus::ErrUnknown
            }
        }
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Updates selected file indices inside a managed torrent.
#[no_mangle]
pub unsafe extern "C" fn re_arc_torrent_select_files(
    id: *const c_char,
    file_indices: *const u32,
    count: usize,
    out_err: *mut *mut c_char,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        clear_opt_c_string(out_err);
        if id.is_null() || (file_indices.is_null() && count > 0) {
            return ReArcStatus::ErrNullPtr;
        }
        let id_str = match CStr::from_ptr(id).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };
        let slice = if count == 0 {
            &[]
        } else {
            std::slice::from_raw_parts(file_indices, count)
        };
        match torrent_select_files(id_str, slice) {
            Ok(_) => ReArcStatus::Ok,
            Err(e) => {
                set_opt_c_string(out_err, &e);
                ReArcStatus::ErrUnknown
            }
        }
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Generates or returns the loopback HTTP 206 streaming URL for a torrent file index.
#[no_mangle]
pub unsafe extern "C" fn re_arc_torrent_stream_url(
    id: *const c_char,
    file_idx: u32,
    out_url: *mut *mut c_char,
    out_err: *mut *mut c_char,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        clear_opt_c_string(out_url);
        clear_opt_c_string(out_err);
        if id.is_null() || out_url.is_null() {
            return ReArcStatus::ErrNullPtr;
        }
        let id_str = match CStr::from_ptr(id).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };
        match torrent_get_stream_url(id_str, file_idx) {
            Ok(url) => {
                *out_url = alloc_c_string(&url);
                ReArcStatus::Ok
            }
            Err(e) => {
                set_opt_c_string(out_err, &e);
                ReArcStatus::ErrUnknown
            }
        }
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Pauses an active torrent.
#[no_mangle]
pub unsafe extern "C" fn re_arc_torrent_pause(
    id: *const c_char,
    out_err: *mut *mut c_char,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        clear_opt_c_string(out_err);
        if id.is_null() {
            return ReArcStatus::ErrNullPtr;
        }
        let id_str = match CStr::from_ptr(id).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };
        match torrent_pause(id_str) {
            Ok(_) => ReArcStatus::Ok,
            Err(e) => {
                set_opt_c_string(out_err, &e);
                ReArcStatus::ErrUnknown
            }
        }
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Resumes a paused torrent.
#[no_mangle]
pub unsafe extern "C" fn re_arc_torrent_resume(
    id: *const c_char,
    out_err: *mut *mut c_char,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        clear_opt_c_string(out_err);
        if id.is_null() {
            return ReArcStatus::ErrNullPtr;
        }
        let id_str = match CStr::from_ptr(id).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };
        match torrent_resume(id_str) {
            Ok(_) => ReArcStatus::Ok,
            Err(e) => {
                set_opt_c_string(out_err, &e);
                ReArcStatus::ErrUnknown
            }
        }
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Removes a torrent from the active session.
#[no_mangle]
pub unsafe extern "C" fn re_arc_torrent_remove(
    id: *const c_char,
    delete_files: bool,
    out_err: *mut *mut c_char,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        clear_opt_c_string(out_err);
        if id.is_null() {
            return ReArcStatus::ErrNullPtr;
        }
        let id_str = match CStr::from_ptr(id).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };
        match torrent_remove(id_str, delete_files) {
            Ok(_) => ReArcStatus::Ok,
            Err(e) => {
                set_opt_c_string(out_err, &e);
                ReArcStatus::ErrUnknown
            }
        }
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Returns JSON array of active managed torrent snapshots.
#[no_mangle]
pub unsafe extern "C" fn re_arc_torrent_list_json(
    out_json: *mut *mut c_char,
    out_err: *mut *mut c_char,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        clear_opt_c_string(out_json);
        clear_opt_c_string(out_err);
        if out_json.is_null() {
            return ReArcStatus::ErrNullPtr;
        }
        match torrent_list_json() {
            Ok(json) => {
                *out_json = alloc_c_string(&json);
                ReArcStatus::Ok
            }
            Err(e) => {
                set_opt_c_string(out_err, &e);
                ReArcStatus::ErrUnknown
            }
        }
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

/// Starts a multi-threaded HTTP Range IDM download.
#[no_mangle]
pub unsafe extern "C" fn re_arc_idm_start(
    params_json: *const c_char,
    out_id: *mut *mut c_char,
    out_err: *mut *mut c_char,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        clear_opt_c_string(out_id);
        clear_opt_c_string(out_err);
        if params_json.is_null() || out_id.is_null() {
            return ReArcStatus::ErrNullPtr;
        }
        let params_str = match CStr::from_ptr(params_json).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };
        match idm_start_download(params_str) {
            Ok(id) => {
                *out_id = alloc_c_string(&id);
                ReArcStatus::Ok
            }
            Err(e) => {
                set_opt_c_string(out_err, &e);
                ReArcStatus::ErrUnknown
            }
        }
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

#[no_mangle]
pub unsafe extern "C" fn re_arc_idm_pause(id: *const c_char, out_err: *mut *mut c_char) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        clear_opt_c_string(out_err);
        if id.is_null() {
            return ReArcStatus::ErrNullPtr;
        }
        let id_str = match CStr::from_ptr(id).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };
        match idm_pause_download(id_str) {
            Ok(_) => ReArcStatus::Ok,
            Err(e) => {
                set_opt_c_string(out_err, &e);
                ReArcStatus::ErrUnknown
            }
        }
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

#[no_mangle]
pub unsafe extern "C" fn re_arc_idm_resume(id: *const c_char, out_err: *mut *mut c_char) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        clear_opt_c_string(out_err);
        if id.is_null() {
            return ReArcStatus::ErrNullPtr;
        }
        let id_str = match CStr::from_ptr(id).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };
        match idm_resume_download(id_str) {
            Ok(_) => ReArcStatus::Ok,
            Err(e) => {
                set_opt_c_string(out_err, &e);
                ReArcStatus::ErrUnknown
            }
        }
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}

#[no_mangle]
pub unsafe extern "C" fn re_arc_idm_cancel(
    id: *const c_char,
    delete_files: bool,
    out_err: *mut *mut c_char,
) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        clear_opt_c_string(out_err);
        if id.is_null() {
            return ReArcStatus::ErrNullPtr;
        }
        let id_str = match CStr::from_ptr(id).to_str() {
            Ok(s) => s,
            Err(_) => return ReArcStatus::ErrInvalidUtf8,
        };
        match idm_cancel_download(id_str, delete_files) {
            Ok(_) => ReArcStatus::Ok,
            Err(e) => {
                set_opt_c_string(out_err, &e);
                ReArcStatus::ErrUnknown
            }
        }
    }));
    match result {
        Ok(status) => status as i32,
        Err(_) => ReArcStatus::ErrPanic as i32,
    }
}
