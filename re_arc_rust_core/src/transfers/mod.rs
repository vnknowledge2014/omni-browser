// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

//! Native Transfer Engine coordinator for Omni Browser
//! Unifies:
//! - IDM-style multi-threaded HTTP downloader (`http_idm.rs`)
//! - HLS M3U8 stream parser & segment downloader (`hls.rs`)
//! - Sequential BitTorrent streaming engine (`torrent.rs`)
//! - Ephemeral HTTP 206 Range loopback playback server (`stream_server.rs`)
//!
//! LAZY INITIALIZATION INVARIANT:
//! All tokio runtimes, HTTP clients, and librqbit sessions MUST be guarded behind OnceLock.
//! Requiring the Node-API module spawns ZERO background threads.

pub mod hls;
pub mod http_idm;
pub mod stream_server;
pub mod torrent;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock, RwLock};

use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

pub use hls::{HlsDownloader, HlsInspectResult, HlsPlaylist, HlsSegment, HlsVariant};
pub use http_idm::{DownloadMeta, DownloadState, HttpIdmEngine, IdmEvent, ProbeResult};
pub use stream_server::{convert_srt_to_vtt, StreamServer};
pub use torrent::{
    is_dangerous_extension, TorrentEngine, TorrentEvent, TorrentFileInfo, TorrentInspectResult,
    TorrentStartParams, DANGEROUS_DOWNLOAD_EXTS,
};

static TOKIO_RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
static TRANSFER_ENGINE: OnceLock<RwLock<Option<Arc<TransferEngine>>>> = OnceLock::new();

/// Return shared background tokio runtime (strictly lazy initialized)
pub fn get_runtime() -> &'static tokio::runtime::Runtime {
    TOKIO_RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_all()
            .thread_name("re-arc-transfers")
            .build()
            .expect("Failed to initialize transfers tokio runtime")
    })
}

fn get_engine_cell() -> &'static RwLock<Option<Arc<TransferEngine>>> {
    TRANSFER_ENGINE.get_or_init(|| RwLock::new(None))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferEngineConfig {
    pub download_dir: String,
    pub staging_dir: Option<String>,
    pub user_agent: Option<String>,
    pub default_seed_ratio: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum UnifiedTransferEvent {
    Idm(IdmEvent),
    Torrent(TorrentEvent),
}

pub struct TransferEngine {
    pub config: TransferEngineConfig,
    pub idm_engine: Arc<HttpIdmEngine>,
    pub hls_downloader: Arc<HlsDownloader>,
    pub torrent_engine: Arc<TorrentEngine>,
    pub stream_server: Arc<StreamServer>,
    pub event_tx: broadcast::Sender<UnifiedTransferEvent>,
}

impl TransferEngine {
    /// Initialize the TransferEngine singleton
    pub fn init(config_json: &str) -> Result<bool, String> {
        let config: TransferEngineConfig =
            serde_json::from_str(config_json).map_err(|e| format!("Invalid config JSON: {e}"))?;

        let rt = get_runtime();
        let engine = rt.block_on(async {
            let (event_tx, _) = broadcast::channel::<UnifiedTransferEvent>(1024);

            let download_path = PathBuf::from(&config.download_dir);
            let staging_path = config
                .staging_dir
                .as_ref()
                .map(PathBuf::from)
                .unwrap_or_else(|| download_path.join(".omni-staging"));

            let user_agent = config
                .user_agent
                .clone()
                .unwrap_or_else(|| "OmniBrowser/1.0 (Macintosh; Intel Mac OS X 10_15_7)".to_string());

            let client = reqwest::Client::builder()
                .user_agent(user_agent)
                .build()
                .map_err(|e| format!("Failed to create reqwest client: {e}"))?;

            // Channels for child engines
            let (idm_tx, mut idm_rx) = broadcast::channel::<IdmEvent>(512);
            let (torrent_tx, mut torrent_rx) = broadcast::channel::<TorrentEvent>(512);

            let idm_engine = Arc::new(HttpIdmEngine::new(client.clone(), staging_path.clone(), idm_tx));
            let hls_downloader = Arc::new(HlsDownloader::new(client, staging_path));

            let seed_ratio = config.default_seed_ratio.unwrap_or(0.0);
            let torrent_engine = Arc::new(
                TorrentEngine::new(download_path, seed_ratio, torrent_tx)
                    .await
                    .map_err(|e| format!("Failed to create TorrentEngine: {e}"))?,
            );

            let stream_server = Arc::new(
                StreamServer::bind_and_run(torrent_engine.clone())
                    .await
                    .map_err(|e| format!("Failed to create StreamServer: {e}"))?,
            );

            // Forward child events to unified broadcaster
            let fwd_tx = event_tx.clone();
            tokio::spawn(async move {
                while let Ok(evt) = idm_rx.recv().await {
                    let _ = fwd_tx.send(UnifiedTransferEvent::Idm(evt));
                }
            });

            let fwd_tx2 = event_tx.clone();
            tokio::spawn(async move {
                while let Ok(evt) = torrent_rx.recv().await {
                    let _ = fwd_tx2.send(UnifiedTransferEvent::Torrent(evt));
                }
            });

            Ok::<_, String>(Arc::new(TransferEngine {
                config,
                idm_engine,
                hls_downloader,
                torrent_engine,
                stream_server,
                event_tx,
            }))
        })?;

        let prev = {
            let cell = get_engine_cell();
            let mut guard = cell.write().map_err(|e| format!("Lock poisoned: {e}"))?;
            guard.replace(engine)
        };
        if let Some(old) = prev {
            old.stream_server.stop();
            let rt = get_runtime();
            rt.block_on(async {
                old.torrent_engine.stop().await;
            });
        }

        Ok(true)
    }

    /// Return active engine singleton instance or error if not initialized
    pub fn get_instance() -> Result<Arc<TransferEngine>, String> {
        let cell = get_engine_cell();
        let guard = cell.read().map_err(|e| format!("Lock poisoned: {e}"))?;
        guard
            .as_ref()
            .cloned()
            .ok_or_else(|| "TransferEngine not initialized. Call transferEngineInit first.".to_string())
    }

    /// Shutdown the TransferEngine singleton and release loopback ports
    pub fn shutdown() -> Result<bool, String> {
        let engine = {
            let cell = get_engine_cell();
            let mut guard = cell.write().map_err(|e| format!("Lock poisoned: {e}"))?;
            guard.take()
        };
        if let Some(engine) = engine {
            engine.stream_server.stop();
            let rt = get_runtime();
            rt.block_on(async {
                engine.torrent_engine.stop().await;
            });
        }
        Ok(true)
    }
}

#[derive(Debug, Deserialize)]
pub struct IdmStartParams {
    pub id: String,
    pub url: String,
    pub target_path: String,
    pub max_connections: Option<usize>,
    pub headers: Option<HashMap<String, String>>,
    pub expected_sha256: Option<String>,
}

/// Helper APIs called by N-API bindings
pub fn idm_start_download(params_json: &str) -> Result<String, String> {
    let params: IdmStartParams =
        serde_json::from_str(params_json).map_err(|e| format!("Invalid IDM start params: {e}"))?;
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();

    rt.block_on(async {
        engine
            .idm_engine
            .start_download(
                params.id,
                params.url,
                PathBuf::from(params.target_path),
                params.max_connections.unwrap_or(16),
                params.headers.unwrap_or_default(),
                params.expected_sha256,
            )
            .await
    })
}

pub fn idm_pause_download(id: &str) -> Result<bool, String> {
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();
    rt.block_on(async { engine.idm_engine.pause_download(id).await })
}

pub fn idm_resume_download(id: &str) -> Result<bool, String> {
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();
    rt.block_on(async { engine.idm_engine.resume_download(id).await })
}

pub fn idm_cancel_download(id: &str, delete_files: bool) -> Result<bool, String> {
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();
    rt.block_on(async { engine.idm_engine.cancel_download(id, delete_files).await })
}

pub fn torrent_inspect(source: &str) -> Result<String, String> {
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();
    let res = rt.block_on(async { engine.torrent_engine.inspect(source).await })?;
    serde_json::to_string(&res).map_err(|e| format!("Serialize error: {e}"))
}

pub fn torrent_start(params_json: &str) -> Result<String, String> {
    let params: TorrentStartParams =
        serde_json::from_str(params_json).map_err(|e| format!("Invalid torrent start params: {e}"))?;
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();
    rt.block_on(async { engine.torrent_engine.start_torrent(params).await })
}

pub fn torrent_select_files(id: &str, file_indices: &[u32]) -> Result<bool, String> {
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();
    rt.block_on(async { engine.torrent_engine.select_files(id, file_indices).await })
}

pub fn torrent_get_stream_url(id: &str, file_idx: u32) -> Result<String, String> {
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();
    rt.block_on(async {
        Ok(engine.stream_server.generate_stream_url(id, file_idx).await)
    })
}

pub fn torrent_pause(id: &str) -> Result<bool, String> {
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();
    rt.block_on(async { engine.torrent_engine.pause(id).await })
}

pub fn torrent_resume(id: &str) -> Result<bool, String> {
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();
    rt.block_on(async { engine.torrent_engine.resume(id).await })
}

pub fn torrent_remove(id: &str, delete_files: bool) -> Result<bool, String> {
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();
    rt.block_on(async { engine.torrent_engine.remove(id, delete_files).await })
}

pub fn torrent_list_json() -> Result<String, String> {
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();
    let snaps = rt.block_on(async { engine.torrent_engine.list_snapshots().await });
    serde_json::to_string(&snaps).map_err(|e| format!("Serialize error: {e}"))
}

pub fn register_subtitles(torrent_id: &str, file_idx: u32, srt: &str) -> Result<bool, String> {
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();
    rt.block_on(async {
        engine.stream_server.register_subtitles(torrent_id, file_idx, srt).await;
        Ok(true)
    })
}

pub fn register_subtitles_by_token(token: &str, srt: &str) -> Result<bool, String> {
    let engine = TransferEngine::get_instance()?;
    let rt = get_runtime();
    rt.block_on(async {
        engine.stream_server.register_subtitles_by_token(token, srt).await;
        Ok(true)
    })
}
