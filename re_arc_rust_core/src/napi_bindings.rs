// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

use std::sync::{OnceLock, RwLock};
use napi::bindgen_prelude::*;
use napi_derive::napi;

use crate::adblock::AdblockEngine;
use crate::compress::{lz4_compress_prepend_size, lz4_decompress_prepend_size};
use crate::crypto::zeroize_buffer;
use crate::fuzzy::FuzzyMatcher;
use crate::system::get_ram_stats;

// Global thread-safe Adblock engine singleton and active Brave resources JSON cache
static ADBLOCK_ENGINE: OnceLock<RwLock<AdblockEngine>> = OnceLock::new();
static ADBLOCK_RESOURCES_JSON: OnceLock<RwLock<Option<String>>> = OnceLock::new();

fn get_adblock_engine() -> &'static RwLock<AdblockEngine> {
    ADBLOCK_ENGINE.get_or_init(|| RwLock::new(AdblockEngine::default()))
}

fn get_adblock_resources_cache() -> &'static RwLock<Option<String>> {
    ADBLOCK_RESOURCES_JSON.get_or_init(|| RwLock::new(None))
}

fn apply_cached_resources_if_present(engine: &mut AdblockEngine) {
    if let Ok(cache_guard) = get_adblock_resources_cache().read() {
        if let Some(ref json) = *cache_guard {
            let _ = engine.use_resources_json(json);
        }
    }
}

#[napi(object)]
pub struct AdblockCheckResult {
    pub matched: bool,
    pub filter: String,
    pub redirect: Option<String>,
    pub exception: Option<String>,
    pub important: bool,
}

#[napi(object)]
pub struct CosmeticResourcesResult {
    #[napi(js_name = "hideSelectors")]
    pub hide_selectors: Vec<String>,
    #[napi(js_name = "exceptions")]
    pub exceptions: Vec<String>,
    #[napi(js_name = "injectedScript")]
    pub injected_script: String,
    #[napi(js_name = "generichide")]
    pub generichide: bool,
}

#[napi(object)]
pub struct FuzzySearchResult {
    pub index: u32,
    pub score: u32,
    pub matches: Vec<u32>,
}

#[napi(object)]
pub struct RamInfo {
    #[napi(js_name = "physicalFootprintBytes")]
    pub physical_footprint_bytes: i64,
    #[napi(js_name = "residentSizeBytes")]
    pub resident_size_bytes: i64,
    #[napi(js_name = "compressedBytes")]
    pub compressed_bytes: i64,
    #[napi(js_name = "memoryPressureLevel")]
    pub memory_pressure_level: u32,
}

/// Initialize the global Adblock engine with an array of raw rule text blocks.
#[napi(js_name = "adblockInit")]
pub fn adblock_init(rules: Vec<String>) -> Result<u32> {
    let mut engine = AdblockEngine::new(&rules);
    apply_cached_resources_if_present(&mut engine);
    let count = rules.len() as u32;
    let lock = get_adblock_engine();
    let mut guard = lock
        .write()
        .map_err(|e| Error::new(Status::GenericFailure, format!("Engine lock poisoned: {e}")))?;
    *guard = engine;
    Ok(count)
}

/// Load Brave scriptlet & redirect surrogate definitions (`adblock_resources.json`) into the Rust engine.
/// Resources are also cached in memory so subsequent `adblockInit` or `adblockDeserialize` calls retain them.
#[napi(js_name = "adblockLoadResources")]
pub fn adblock_load_resources(resources_json: String) -> Result<u32> {
    let lock = get_adblock_engine();
    let mut guard = lock
        .write()
        .map_err(|e| Error::new(Status::GenericFailure, format!("Engine lock poisoned: {e}")))?;
    let loaded = guard
        .use_resources_json(&resources_json)
        .map_err(|e| Error::new(Status::InvalidArg, e))?;

    if let Ok(mut cache_guard) = get_adblock_resources_cache().write() {
        *cache_guard = Some(resources_json);
    }

    Ok(loaded as u32)
}

/// Return the number of active scriptlet/redirect resources loaded in the Rust Adblock engine.
#[napi(js_name = "adblockResourceCount")]
pub fn adblock_resource_count() -> Result<u32> {
    let lock = get_adblock_engine();
    let guard = lock
        .read()
        .map_err(|e| Error::new(Status::GenericFailure, format!("Engine lock poisoned: {e}")))?;
    Ok(guard.resource_count() as u32)
}

/// Check if a network request should be blocked or redirected to a Brave surrogate resource.
#[napi(js_name = "adblockCheckUrl")]
pub fn adblock_check_url(
    url: String,
    source_url: String,
    request_type: String,
    method: Option<String>,
) -> Result<AdblockCheckResult> {
    let lock = get_adblock_engine();
    let guard = lock
        .read()
        .map_err(|e| Error::new(Status::GenericFailure, format!("Engine lock poisoned: {e}")))?;

    match guard.check_network_request_detailed_with_method(
        &url,
        &source_url,
        &request_type,
        method.as_deref().unwrap_or("GET"),
    ) {
        Ok(res) => Ok(AdblockCheckResult {
            matched: res.matched,
            filter: res.filter.unwrap_or_else(|| {
                if res.matched {
                    "blocked".to_string()
                } else {
                    String::new()
                }
            }),
            redirect: res.redirect,
            exception: res.exception,
            important: res.important,
        }),
        Err(_) => Ok(AdblockCheckResult {
            matched: false,
            filter: String::new(),
            redirect: None,
            exception: None,
            important: false,
        }),
    }
}

/// Serialize the compiled Adblock engine state to a binary Buffer for instant cold reboot.
#[napi(js_name = "adblockSerialize")]
pub fn adblock_serialize() -> Result<Buffer> {
    let lock = get_adblock_engine();
    let guard = lock
        .read()
        .map_err(|e| Error::new(Status::GenericFailure, format!("Engine lock poisoned: {e}")))?;
    let serialized_bytes = guard.serialize();
    Ok(Buffer::from(serialized_bytes))
}

/// Deserialize a previously serialized binary Adblock engine state.
#[napi(js_name = "adblockDeserialize")]
pub fn adblock_deserialize(serialized: Buffer) -> Result<()> {
    let mut engine = AdblockEngine::default();
    engine
        .deserialize(serialized.as_ref())
        .map_err(|e| Error::new(Status::InvalidArg, format!("Failed to deserialize adblock engine: {e}")))?;
    apply_cached_resources_if_present(&mut engine);

    let lock = get_adblock_engine();
    let mut guard = lock
        .write()
        .map_err(|e| Error::new(Status::GenericFailure, format!("Engine lock poisoned: {e}")))?;
    *guard = engine;
    Ok(())
}

/// Retrieve cosmetic CSS hiding selectors, generic exceptions, and scriptlet injection for a given URL.
#[napi(js_name = "adblockCosmeticResources")]
pub fn adblock_cosmetic_resources(url: String) -> Result<CosmeticResourcesResult> {
    let lock = get_adblock_engine();
    let guard = lock
        .read()
        .map_err(|e| Error::new(Status::GenericFailure, format!("Engine lock poisoned: {e}")))?;
    let resources = guard.cosmetic_resources(&url);
    Ok(CosmeticResourcesResult {
        hide_selectors: resources.hide_selectors,
        exceptions: resources.exceptions,
        injected_script: resources.injected_script,
        generichide: resources.generichide,
    })
}

/// Retrieve generic class/ID cosmetic selectors (`##.adsbygoogle`, `###ad-banner`) matching observed DOM elements.
#[napi(js_name = "adblockHiddenClassIdSelectors")]
pub fn adblock_hidden_class_id_selectors(
    classes: Vec<String>,
    ids: Vec<String>,
    exceptions: Vec<String>,
) -> Result<Vec<String>> {
    let lock = get_adblock_engine();
    let guard = lock
        .read()
        .map_err(|e| Error::new(Status::GenericFailure, format!("Engine lock poisoned: {e}")))?;
    Ok(guard.hidden_class_id_selectors(&classes, &ids, &exceptions))
}

/// Perform SIMD-accelerated fuzzy matching across candidates for Command Bar search.
/// Returns results ranked by match score descending.
#[napi(js_name = "fuzzySearch")]
pub fn fuzzy_search(needle: String, candidates: Vec<String>) -> Vec<FuzzySearchResult> {
    let mut matcher = FuzzyMatcher::new();
    let results = matcher.fuzzy_search(&needle, &candidates);
    results
        .into_iter()
        .map(|c| FuzzySearchResult {
            index: c.index as u32,
            score: c.score,
            matches: c.indices,
        })
        .collect()
}

/// Compress arbitrary data (Buffer or UTF-8 string) using LZ4 with prepended size header.
#[napi(js_name = "lz4Compress")]
pub fn lz4_compress(data: Either<Buffer, String>) -> Result<Buffer> {
    let slice = match &data {
        Either::A(buf) => buf.as_ref(),
        Either::B(s) => s.as_bytes(),
    };
    let compressed = lz4_compress_prepend_size(slice);
    Ok(Buffer::from(compressed))
}

/// Decompress LZ4 data previously compressed with lz4_compress.
#[napi(js_name = "lz4Decompress")]
pub fn lz4_decompress(compressed: Buffer) -> Result<Buffer> {
    let decompressed = lz4_decompress_prepend_size(compressed.as_ref())
        .map_err(|e| Error::new(Status::InvalidArg, format!("LZ4 decompression failed: {e}")))?;
    Ok(Buffer::from(decompressed))
}

/// Query macOS Mach kernel for real physical footprint (TASK_VM_INFO) and pressure.
#[napi(js_name = "getRamInfo")]
pub fn get_ram_info() -> RamInfo {
    let stats = get_ram_stats();
    RamInfo {
        physical_footprint_bytes: stats.physical_footprint_bytes as i64,
        resident_size_bytes: stats.resident_bytes as i64,
        compressed_bytes: stats.compressed_bytes as i64,
        memory_pressure_level: stats.memory_pressure_level,
    }
}

/// In-place zeroing of V8 Buffer memory using compiler memory barriers.
#[napi(js_name = "zeroizeBuffer")]
pub fn zeroize_buffer_js(mut buf: Buffer) {
    let slice: &mut [u8] = buf.as_mut();
    zeroize_buffer(slice);
}

use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};

/// Initialize the native TransferEngine singleton
#[napi(js_name = "transferEngineInit")]
pub fn transfer_engine_init(config: String) -> Result<bool> {
    crate::transfers::TransferEngine::init(&config)
        .map_err(|e| Error::new(Status::GenericFailure, e))
}

/// Shutdown the native TransferEngine singleton
#[napi(js_name = "transferEngineShutdown")]
pub fn transfer_engine_shutdown() -> Result<bool> {
    crate::transfers::TransferEngine::shutdown()
        .map_err(|e| Error::new(Status::GenericFailure, e))
}

/// Start high-speed multi-threaded IDM download
#[napi(js_name = "idmStartDownload")]
pub fn idm_start_download_js(params_json: String) -> Result<String> {
    crate::transfers::idm_start_download(&params_json)
        .map_err(|e| Error::new(Status::GenericFailure, e))
}

/// Pause an active IDM download
#[napi(js_name = "idmPauseDownload")]
pub fn idm_pause_download_js(id: String) -> Result<bool> {
    crate::transfers::idm_pause_download(&id)
        .map_err(|e| Error::new(Status::GenericFailure, e))
}

/// Resume a paused IDM download
#[napi(js_name = "idmResumeDownload")]
pub fn idm_resume_download_js(id: String) -> Result<bool> {
    crate::transfers::idm_resume_download(&id)
        .map_err(|e| Error::new(Status::GenericFailure, e))
}

/// Cancel an IDM download
#[napi(js_name = "idmCancelDownload")]
pub fn idm_cancel_download_js(id: String, delete_files: Option<bool>) -> Result<bool> {
    crate::transfers::idm_cancel_download(&id, delete_files.unwrap_or(false))
        .map_err(|e| Error::new(Status::GenericFailure, e))
}

/// Inspect magnet or torrent file (checks DANGEROUS_DOWNLOAD_EXTS)
#[napi(js_name = "torrentInspect")]
pub fn torrent_inspect_js(source: String) -> Result<String> {
    crate::transfers::torrent_inspect(&source)
        .map_err(|e| Error::new(Status::GenericFailure, e))
}

/// Start BitTorrent download
#[napi(js_name = "torrentStart")]
pub fn torrent_start_js(params_json: String) -> Result<String> {
    crate::transfers::torrent_start(&params_json)
        .map_err(|e| Error::new(Status::GenericFailure, e))
}

/// Select files to download within a torrent
#[napi(js_name = "torrentSelectFiles")]
pub fn torrent_select_files_js(id: String, file_indices: Vec<u32>) -> Result<bool> {
    crate::transfers::torrent_select_files(&id, &file_indices)
        .map_err(|e| Error::new(Status::GenericFailure, e))
}

/// Get loopback HTTP 206 streaming URL for a torrent media file
#[napi(js_name = "torrentGetStreamUrl")]
pub fn torrent_get_stream_url_js(id: String, file_idx: u32) -> Result<String> {
    crate::transfers::torrent_get_stream_url(&id, file_idx)
        .map_err(|e| Error::new(Status::GenericFailure, e))
}

/// Convert SubRip (.srt) subtitle text into WebVTT (.vtt) format
#[napi(js_name = "convertSrtToWebVtt")]
pub fn convert_srt_to_webvtt_js(srt: String) -> String {
    crate::transfers::stream_server::convert_srt_to_vtt(&srt)
}

/// Register custom subtitle text for a stream by torrent ID and file index
#[napi(js_name = "registerSubtitles")]
pub fn register_subtitles_js(torrent_id: String, file_idx: u32, srt_content: String) -> Result<bool> {
    crate::transfers::register_subtitles(&torrent_id, file_idx, &srt_content)
        .map_err(|e| Error::new(Status::GenericFailure, e))
}

/// Register custom subtitle text by stream token or route key
#[napi(js_name = "streamServerRegisterSubtitles")]
pub fn stream_server_register_subtitles_js(token: String, srt_content: String) -> Result<bool> {
    crate::transfers::register_subtitles_by_token(&token, &srt_content)
        .map_err(|e| Error::new(Status::GenericFailure, e))
}

/// Subscribe to transfer engine progress and speed telemetry events
#[napi(js_name = "transferSubscribeEvents")]
pub fn transfer_subscribe_events(
    callback: ThreadsafeFunction<String>,
) -> Result<bool> {
    let engine = crate::transfers::TransferEngine::get_instance()
        .map_err(|e| Error::new(Status::GenericFailure, e))?;
    let mut rx = engine.event_tx.subscribe();

    crate::transfers::get_runtime().spawn(async move {
        while let Ok(evt) = rx.recv().await {
            if let Ok(json_str) = serde_json::to_string(&evt) {
                let status = callback.call(Ok(json_str), ThreadsafeFunctionCallMode::NonBlocking);
                if status != Status::Ok {
                    break;
                }
            }
        }
    });

    Ok(true)
}
