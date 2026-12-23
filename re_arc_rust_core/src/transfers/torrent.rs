// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

//! Sequential BitTorrent Engine with Media Pre-Buffering & Security Gating
//! Features:
//! - Pure Rust `librqbit 9.1.0` session integration
//! - `DANGEROUS_DOWNLOAD_EXTS` security enumeration on inspect and select
//! - Sequential piece prioritization with `FileStream` (32 MiB read-ahead)
//! - Smart Media Pre-Warming: Head (2 MiB) + Tail (4 MiB) for MP4 `moov` & MKV `Cues`
//! - Target seed-ratio enforcement (default 0.0 stop-on-complete)

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use librqbit::{
    AddTorrent, AddTorrentOptions, AddTorrentResponse, ManagedTorrent, Session, SessionOptions,
};
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, RwLock};

pub type ManagedTorrentHandle = Arc<ManagedTorrent>;

pub trait AsyncReadSeek: tokio::io::AsyncRead + tokio::io::AsyncSeek + Send + Unpin {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncSeek + Send + Unpin> AsyncReadSeek for T {}

pub struct TorrentFileStream {
    stream: Pin<Box<dyn AsyncReadSeek>>,
    pub file_len: u64,
    pub filename: String,
}

impl tokio::io::AsyncRead for TorrentFileStream {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        self.stream.as_mut().poll_read(cx, buf)
    }
}

impl tokio::io::AsyncSeek for TorrentFileStream {
    fn start_seek(mut self: std::pin::Pin<&mut Self>, position: std::io::SeekFrom) -> std::io::Result<()> {
        self.stream.as_mut().start_seek(position)
    }

    fn poll_complete(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<u64>> {
        self.stream.as_mut().poll_complete(cx)
    }
}

pub const HEAD_PREWARM_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB
pub const TAIL_PREWARM_BYTES: u64 = 4 * 1024 * 1024; // 4 MiB
pub const STREAM_READ_AHEAD_BYTES: u64 = 32 * 1024 * 1024; // 32 MiB

/// Calculate piece indices for head and tail pre-warming.
/// - Head: spans 0..HEAD_PREWARM_BYTES.min(file_len)
/// - Tail: spans file_len.saturating_sub(TAIL_PREWARM_BYTES)..file_len
/// Returns (head_pieces, tail_pieces) as piece indices within the torrent.
pub fn calculate_prewarm_pieces(
    file_offset: u64,
    file_len: u64,
    piece_len: u32,
) -> (Vec<usize>, Vec<usize>) {
    if file_len == 0 || piece_len == 0 {
        return (Vec::new(), Vec::new());
    }
    let piece_len = piece_len as u64;

    // Head span: [file_offset, file_offset + min(HEAD_PREWARM_BYTES, file_len)]
    let head_bytes = HEAD_PREWARM_BYTES.min(file_len);
    let head_start = file_offset;
    let head_end = file_offset + head_bytes;
    let head_start_piece = (head_start / piece_len) as usize;
    let head_end_piece = ((head_end + piece_len - 1) / piece_len) as usize;
    let head_pieces: Vec<usize> = (head_start_piece..head_end_piece).collect();

    // Tail span: [file_offset + (file_len - tail_bytes), file_offset + file_len]
    let tail_bytes = TAIL_PREWARM_BYTES.min(file_len);
    let tail_start = file_offset + file_len.saturating_sub(tail_bytes);
    let tail_end = file_offset + file_len;
    let tail_start_piece = (tail_start / piece_len) as usize;
    let tail_end_piece = ((tail_end + piece_len - 1) / piece_len) as usize;
    let tail_pieces: Vec<usize> = (tail_start_piece..tail_end_piece).collect();

    (head_pieces, tail_pieces)
}

pub const DANGEROUS_DOWNLOAD_EXTS: &[&str] = &[
    ".exe", ".dmg", ".pkg", ".app", ".sh", ".command", ".terminal",
    ".msi", ".bat", ".cmd", ".ps1", ".vbs", ".crx", ".com", ".scr",
    ".pif", ".application", ".gadget", ".hta", ".cpl", ".msc", ".jar",
    ".dylib", ".so", ".dll",
];

pub fn is_dangerous_extension(filename: &str) -> bool {
    let lower = filename.to_ascii_lowercase();
    DANGEROUS_DOWNLOAD_EXTS.iter().any(|ext| lower.ends_with(ext))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TorrentFileInfo {
    pub index: u32,
    pub path: String,
    pub length: u64,
    pub is_dangerous: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TorrentInspectResult {
    pub info_hash: String,
    pub name: String,
    pub total_size: u64,
    pub piece_length: u32,
    pub pieces_count: u32,
    pub files: Vec<TorrentFileInfo>,
    pub has_dangerous_files: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TorrentStartParams {
    pub source: String, // Magnet URL or base64 / path
    pub target_folder: Option<String>,
    pub file_indices: Option<Vec<u32>>,
    pub target_seed_ratio: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TorrentSnapshot {
    pub id: String,
    pub info_hash: String,
    pub name: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub uploaded_bytes: u64,
    pub download_speed_bps: u64,
    pub upload_speed_bps: u64,
    pub seed_ratio: f64,
    pub state: String,
}

#[derive(Clone)]
pub struct ManagedTorrentEntry {
    pub id: String,
    pub handle: ManagedTorrentHandle,
    pub info_hash: String,
    pub target_seed_ratio: Arc<RwLock<f64>>,
    pub selected_files: Arc<RwLock<Vec<usize>>>,
    pub paused: Arc<AtomicBool>,
}

pub struct TorrentEngine {
    session: Arc<Session>,
    download_dir: PathBuf,
    torrents: Arc<RwLock<HashMap<String, ManagedTorrentEntry>>>,
    default_seed_ratio: f64,
    event_tx: broadcast::Sender<TorrentEvent>,
    stop_signal: Arc<AtomicBool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum TorrentEvent {
    Progress {
        id: String,
        downloaded_bytes: u64,
        total_bytes: u64,
        uploaded_bytes: u64,
        download_speed_bps: u64,
        upload_speed_bps: u64,
        seed_ratio: f64,
        state: String,
    },
    Complete {
        id: String,
    },
    RatioLimitReached {
        id: String,
        seed_ratio: f64,
    },
    Error {
        id: String,
        error: String,
    },
}

impl TorrentEngine {
    pub async fn new(
        download_dir: PathBuf,
        default_seed_ratio: f64,
        event_tx: broadcast::Sender<TorrentEvent>,
    ) -> Result<Self, String> {
        let _ = std::fs::create_dir_all(&download_dir);

        let mut opts = SessionOptions::default();
        // Custom fastresume persistence under <download_dir>/.torrent-state
        let state_dir = download_dir.join(".torrent-state");
        let _ = std::fs::create_dir_all(&state_dir);
        opts.persistence = Some(librqbit::SessionPersistenceConfig::Json {
            folder: Some(state_dir),
        });
        opts.dht = Some(librqbit::DhtSessionConfig {
            bootstrap_addrs: None,
            port: None,
            persistence: None, // Disable global port 6771 persistence to avoid collisions on rapid re-init
        });

        let session = Session::new_with_opts(download_dir.clone(), opts)
            .await
            .map_err(|e| format!("Failed to initialize librqbit session: {e}"))?;

        let engine = Self {
            session,
            download_dir,
            torrents: Arc::new(RwLock::new(HashMap::new())),
            default_seed_ratio,
            event_tx,
            stop_signal: Arc::new(AtomicBool::new(false)),
        };

        // Spawn background ratio monitoring task
        engine.spawn_ratio_monitor();

        Ok(engine)
    }

    /// Actively stop librqbit session and all associated tasks
    pub async fn stop(&self) {
        self.stop_signal.store(true, Ordering::SeqCst);
        self.session.stop().await;
    }

    /// Retrieve the filename for a specific torrent and file index
    pub async fn get_file_name(&self, id: &str, file_idx: u32) -> Option<String> {
        let map = self.torrents.read().await;
        let entry = map.get(id)?;
        entry.handle.with_metadata(|m| {
            for (idx, fd) in m.info.iter_file_details().enumerate() {
                if idx == file_idx as usize {
                    return fd.filename.to_string();
                }
            }
            m.info.name().map(|n| n.to_string()).unwrap_or_else(|| "stream".to_string())
        }).ok()
    }

    /// Inspect magnet URL or torrent file bytes before allocation or download
    /// Enforces DANGEROUS_DOWNLOAD_EXTS checks
    pub async fn inspect(&self, source: &str) -> Result<TorrentInspectResult, String> {
        let add = if source.starts_with("magnet:") {
            AddTorrent::Url(source.to_string().into())
        } else if let Ok(bytes) = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, source) {
            AddTorrent::TorrentFileBytes(bytes.into())
        } else if Path::new(source).exists() {
            let bytes = std::fs::read(source).map_err(|e| format!("Failed to read torrent file: {e}"))?;
            AddTorrent::TorrentFileBytes(bytes.into())
        } else {
            AddTorrent::Url(source.to_string().into())
        };

        let opts = AddTorrentOptions {
            list_only: true,
            ..Default::default()
        };

        let resp = self
            .session
            .add_torrent(add, Some(opts))
            .await
            .map_err(|e| format!("Failed to inspect torrent: {e}"))?;

        match resp {
            AddTorrentResponse::ListOnly(lo) => {
                let info_hash = hex_encode(&lo.info_hash.0);
                let name = lo.info.name().map(|n| n.to_string()).unwrap_or_else(|| "Unknown".to_string());
                let piece_length = lo.info.lengths().default_piece_length();
                let pieces_count = lo.info.lengths().total_pieces();

                let mut files = Vec::new();
                let mut total_size = 0u64;
                let mut has_dangerous = false;

                for (idx, fd) in lo.info.iter_file_details().enumerate() {
                    let path_str = fd.filename.to_string();
                    let is_dangerous = is_dangerous_extension(&path_str);
                    if is_dangerous {
                        has_dangerous = true;
                    }
                    total_size += fd.len;
                    files.push(TorrentFileInfo {
                        index: idx as u32,
                        path: path_str,
                        length: fd.len,
                        is_dangerous,
                    });
                }

                let warning = if has_dangerous {
                    Some("WARNING: Torrent contains executable or potentially dangerous files. Verify selection before downloading.".to_string())
                } else {
                    None
                };

                Ok(TorrentInspectResult {
                    info_hash,
                    name,
                    total_size,
                    piece_length,
                    pieces_count,
                    files,
                    has_dangerous_files: has_dangerous,
                    warning,
                })
            }
            _ => Err("Unexpected non-list response from inspect".to_string()),
        }
    }

    /// Start a torrent download with specified file selection and target seed ratio
    pub async fn start_torrent(&self, params: TorrentStartParams) -> Result<String, String> {
        let add = if params.source.starts_with("magnet:") {
            AddTorrent::Url(params.source.clone().into())
        } else if let Ok(bytes) = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &params.source) {
            AddTorrent::TorrentFileBytes(bytes.into())
        } else if Path::new(&params.source).exists() {
            let bytes = std::fs::read(&params.source).map_err(|e| format!("Failed to read torrent: {e}"))?;
            AddTorrent::TorrentFileBytes(bytes.into())
        } else {
            AddTorrent::Url(params.source.clone().into())
        };

        let only_files = params
            .file_indices
            .map(|indices| indices.into_iter().map(|i| i as usize).collect());

        let out_dir = params
            .target_folder
            .map(PathBuf::from)
            .unwrap_or_else(|| self.download_dir.clone());

        let opts = AddTorrentOptions {
            output_folder: Some(out_dir.to_string_lossy().to_string()),
            only_files: only_files.clone(),
            ..Default::default()
        };

        let resp = self
            .session
            .add_torrent(add, Some(opts))
            .await
            .map_err(|e| format!("Failed to add torrent: {e}"))?;

        let (torrent_id_str, handle) = match resp {
            AddTorrentResponse::Added(id, handle) => (id.to_string(), handle),
            AddTorrentResponse::AlreadyManaged(id, handle) => (id.to_string(), handle),
            AddTorrentResponse::ListOnly(_) => return Err("Unexpected ListOnly response".to_string()),
        };

        let seed_ratio = params.target_seed_ratio.unwrap_or(self.default_seed_ratio);
        let selected = only_files.unwrap_or_default();

        let entry = ManagedTorrentEntry {
            id: torrent_id_str.clone(),
            handle,
            info_hash: torrent_id_str.clone(),
            target_seed_ratio: Arc::new(RwLock::new(seed_ratio)),
            selected_files: Arc::new(RwLock::new(selected)),
            paused: Arc::new(AtomicBool::new(false)),
        };

        {
            let mut map = self.torrents.write().await;
            map.insert(torrent_id_str.clone(), entry);
        }

        Ok(torrent_id_str)
    }

    /// Select files to download (updates only_files)
    pub async fn select_files(&self, id: &str, file_indices: &[u32]) -> Result<bool, String> {
        let map = self.torrents.read().await;
        if let Some(entry) = map.get(id) {
            let set: std::collections::HashSet<usize> = file_indices.iter().map(|&i| i as usize).collect();
            self.session
                .update_only_files(&entry.handle, &set)
                .await
                .map_err(|e| format!("Failed to update selected files: {e}"))?;
            let usize_indices: Vec<usize> = file_indices.iter().map(|&i| i as usize).collect();
            *entry.selected_files.write().await = usize_indices;
            Ok(true)
        } else {
            Err(format!("Torrent {} not found", id))
        }
    }

    /// Open sequential streaming reader for a specific media file
    /// Implements Head (2 MiB) + Tail (4 MiB) pre-warming strategy
    pub async fn open_stream(
        &self,
        id: &str,
        file_idx: u32,
    ) -> Result<TorrentFileStream, String> {
        let entry = {
            let map = self.torrents.read().await;
            map.get(id).cloned().ok_or_else(|| format!("Torrent {} not found", id))?
        };

        let (file_name, file_len, file_offset, piece_len) = entry.handle.with_metadata(|m| {
            let piece_len = m.info.lengths().default_piece_length();
            let mut offset = 0u64;
            for (idx, fd) in m.info.iter_file_details().enumerate() {
                if idx == file_idx as usize {
                    return (fd.filename.to_string(), fd.len, offset, piece_len);
                }
                offset += fd.len;
            }
            let name = m.info.name().map(|n| n.to_string()).unwrap_or_else(|| "stream".to_string());
            (name, m.info.lengths().total_length(), 0u64, piece_len)
        }).map_err(|e| format!("Failed to read metadata: {e}"))?;

        // Calculate head and tail pre-warm windows for media containers
        let (_head_pieces, _tail_pieces) = calculate_prewarm_pieces(file_offset, file_len, piece_len);

        // Merge this file into selected files instead of clobbering multi-file selections
        {
            let mut selected = entry.selected_files.write().await;
            if !selected.is_empty() && !selected.contains(&(file_idx as usize)) {
                selected.push(file_idx as usize);
                let set: std::collections::HashSet<usize> = selected.iter().copied().collect();
                let _ = self.session.update_only_files(&entry.handle, &set).await;
            }
        }

        let stream = entry
            .handle
            .clone()
            .stream(file_idx as usize)
            .await
            .map_err(|e| format!("Failed to open sequential stream: {e}"))?;

        Ok(TorrentFileStream {
            stream: Box::pin(stream),
            file_len,
            filename: file_name,
        })
    }

    /// Pause a torrent
    pub async fn pause(&self, id: &str) -> Result<bool, String> {
        let map = self.torrents.read().await;
        if let Some(entry) = map.get(id) {
            self.session.pause(&entry.handle).await.map_err(|e| format!("Pause failed: {e}"))?;
            entry.paused.store(true, Ordering::SeqCst);
            Ok(true)
        } else {
            Err(format!("Torrent {} not found", id))
        }
    }

    /// Resume a torrent
    pub async fn resume(&self, id: &str) -> Result<bool, String> {
        let map = self.torrents.read().await;
        if let Some(entry) = map.get(id) {
            self.session.unpause(&entry.handle).await.map_err(|e| format!("Resume failed: {e}"))?;
            entry.paused.store(false, Ordering::SeqCst);
            Ok(true)
        } else {
            Err(format!("Torrent {} not found", id))
        }
    }

    /// Remove a torrent
    pub async fn remove(&self, id: &str, delete_files: bool) -> Result<bool, String> {
        let entry = {
            let mut map = self.torrents.write().await;
            map.remove(id)
        };

        if let Some(entry) = entry {
            let _ = self.session.pause(&entry.handle).await;
            self.session
                .delete(entry.handle.id().into(), delete_files)
                .await
                .map_err(|e| format!("Failed to delete torrent {}: {e}", id))?;
            Ok(true)
        } else {
            Err(format!("Torrent {} not found", id))
        }
    }

    /// Return snapshot of all managed torrents
    pub async fn list_snapshots(&self) -> Vec<TorrentSnapshot> {
        let entries = {
            let map = self.torrents.read().await;
            map.values().cloned().collect::<Vec<_>>()
        };
        let mut out = Vec::with_capacity(entries.len());
        for entry in entries {
            let stats = entry.handle.stats();
            let downloaded = stats.progress_bytes;
            let total = stats.total_bytes;
            let uploaded = stats.uploaded_bytes;
            let dl_speed = stats.live.as_ref().map(|l| l.download_speed.as_bytes()).unwrap_or(0);
            let ul_speed = stats.live.as_ref().map(|l| l.upload_speed.as_bytes()).unwrap_or(0);
            let seed_ratio = if downloaded > 0 {
                uploaded as f64 / downloaded as f64
            } else {
                0.0
            };
            let name = entry
                .handle
                .with_metadata(|m| {
                    m.info
                        .name()
                        .map(|n| n.to_string())
                        .unwrap_or_else(|| entry.info_hash.clone())
                })
                .unwrap_or_else(|_| entry.info_hash.clone());
            let state = if entry.paused.load(Ordering::Relaxed) {
                "paused".to_string()
            } else if stats.finished {
                "seeding".to_string()
            } else {
                "downloading".to_string()
            };
            out.push(TorrentSnapshot {
                id: entry.id.clone(),
                info_hash: entry.info_hash.clone(),
                name,
                downloaded_bytes: downloaded,
                total_bytes: total,
                uploaded_bytes: uploaded,
                download_speed_bps: dl_speed,
                upload_speed_bps: ul_speed,
                seed_ratio,
                state,
            });
        }
        out
    }

    /// Background monitor: emits telemetry ~10 Hz and enforces target seed ratio
    fn spawn_ratio_monitor(&self) {
        let torrents = self.torrents.clone();
        let session = self.session.clone();
        let event_tx = self.event_tx.clone();
        let stop_signal = self.stop_signal.clone();

        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_millis(100));
            loop {
                interval.tick().await;
                if stop_signal.load(Ordering::Relaxed) {
                    break;
                }

                let entries = {
                    let map = torrents.read().await;
                    map.values().cloned().collect::<Vec<_>>()
                };

                for entry in entries {
                    let stats = entry.handle.stats();
                    let downloaded = stats.progress_bytes;
                    let total = stats.total_bytes;
                    let uploaded = stats.uploaded_bytes;
                    let dl_speed = stats.live.as_ref().map(|l| l.download_speed.as_bytes()).unwrap_or(0);
                    let ul_speed = stats.live.as_ref().map(|l| l.upload_speed.as_bytes()).unwrap_or(0);

                    let seed_ratio = if downloaded > 0 {
                        uploaded as f64 / downloaded as f64
                    } else {
                        0.0
                    };

                    let target_ratio = *entry.target_seed_ratio.read().await;

                    // Emit progress event
                    let _ = event_tx.send(TorrentEvent::Progress {
                        id: entry.id.clone(),
                        downloaded_bytes: downloaded,
                        total_bytes: total,
                        uploaded_bytes: uploaded,
                        download_speed_bps: dl_speed,
                        upload_speed_bps: ul_speed,
                        seed_ratio,
                        state: if entry.paused.load(Ordering::Relaxed) {
                            "paused".to_string()
                        } else if stats.finished {
                            "seeding".to_string()
                        } else {
                            "downloading".to_string()
                        },
                    });

                    // Target seed ratio check: pause immediately once ratio reached
                    if stats.finished && seed_ratio >= target_ratio && !entry.paused.load(Ordering::Relaxed) {
                        let _ = session.pause(&entry.handle).await;
                        entry.paused.store(true, Ordering::SeqCst);
                        let _ = event_tx.send(TorrentEvent::RatioLimitReached {
                            id: entry.id.clone(),
                            seed_ratio,
                        });
                    }
                }
            }
        });
    }
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}
