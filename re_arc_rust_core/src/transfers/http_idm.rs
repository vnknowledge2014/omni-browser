// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

//! High-Speed Multi-Threaded HTTP Downloader (IDM-style)
//! Features:
//! - Dynamic Range probing (HEAD with GET Range: bytes=0-0 fallback)
//! - Dynamic chunk partition: clamp(L / 4 MiB, 4, max_connections)
//! - Work-stealing segment bisection for idle workers (remaining > 2 MiB)
//! - Sparse pre-allocated positional writes via POSIX `pwrite` (`FileExt::write_all_at`)
//! - Crash-resilient metadata persistence (.omni_part.meta.json) without sensitive cookies
//! - ETag validation on resume (cleans staging and restarts on mismatch)
//! - Streaming SHA-256 verification and atomic move on completion

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};

fn write_all_at_offset(file: &File, buf: &[u8], offset: u64) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileExt;
        file.write_all_at(buf, offset)
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileExt;
        let mut written = 0usize;
        while written < buf.len() {
            let n = file.seek_write(&buf[written..], offset + written as u64)?;
            if n == 0 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::WriteZero,
                    "seek_write returned 0 bytes",
                ));
            }
            written += n;
        }
        Ok(())
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (file, buf, offset);
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "positional write not supported on this platform",
        ))
    }
}
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE, ETAG, LAST_MODIFIED, RANGE};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::{broadcast, RwLock};

const CHUNK_SIZE_THRESHOLD: u64 = 4 * 1024 * 1024; // 4 MiB
const BISECTION_MIN_REMAINING: u64 = 2 * 1024 * 1024; // 2 MiB
const MIN_CONNECTIONS: usize = 4;
const DEFAULT_MAX_CONNECTIONS: usize = 16;
const BUFFER_SIZE: usize = 64 * 1024; // 64 KiB

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProbeResult {
    pub is_range_supported: bool,
    pub content_length: Option<u64>,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub content_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SegmentMeta {
    pub id: usize,
    pub start: u64,
    pub cursor: u64,
    pub end: u64,
    pub completed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadMeta {
    pub id: String,
    pub url: String,
    pub target_path: String,
    pub total_bytes: u64,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub segments: Vec<SegmentMeta>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum DownloadState {
    Probing,
    Downloading,
    Paused,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Clone)]
pub struct SegmentState {
    pub id: usize,
    pub start: u64,
    pub cursor: Arc<AtomicU64>,
    pub end: Arc<AtomicU64>,
    pub completed: Arc<AtomicBool>,
}

pub struct ActiveDownload {
    pub id: String,
    pub url: String,
    pub target_path: PathBuf,
    pub staging_path: PathBuf,
    pub meta_path: PathBuf,
    pub total_bytes: Arc<AtomicU64>,
    pub downloaded_bytes: Arc<AtomicU64>,
    pub etag: Arc<RwLock<Option<String>>>,
    pub last_modified: Arc<RwLock<Option<String>>>,
    pub state: Arc<RwLock<DownloadState>>,
    pub segments: Arc<RwLock<Vec<SegmentState>>>,
    pub paused: Arc<AtomicBool>,
    pub cancelled: Arc<AtomicBool>,
    pub client: reqwest::Client,
    pub max_connections: usize,
    pub headers: HashMap<String, String>, // Ephemeral in-memory headers ONLY
    pub sha256_result: Arc<RwLock<Option<String>>>,
    pub expected_sha256: Option<String>,
    pub error_msg: Arc<RwLock<Option<String>>>,
}

pub struct HttpIdmEngine {
    client: reqwest::Client,
    downloads: Arc<RwLock<HashMap<String, Arc<ActiveDownload>>>>,
    event_tx: broadcast::Sender<IdmEvent>,
    staging_dir: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum IdmEvent {
    Progress {
        id: String,
        downloaded_bytes: u64,
        total_bytes: u64,
        speed_bps: u64,
        state: String,
    },
    Complete {
        id: String,
        target_path: String,
        sha256: String,
        total_bytes: u64,
    },
    Error {
        id: String,
        error: String,
    },
    StateChange {
        id: String,
        state: String,
    },
}

impl HttpIdmEngine {
    pub fn new(client: reqwest::Client, staging_dir: PathBuf, event_tx: broadcast::Sender<IdmEvent>) -> Self {
        if let Err(e) = std::fs::create_dir_all(&staging_dir) {
            eprintln!("[HttpIdmEngine] Warning: failed to create staging dir {:?}: {}", staging_dir, e);
        }
        Self {
            client,
            downloads: Arc::new(RwLock::new(HashMap::new())),
            event_tx,
            staging_dir,
        }
    }

    /// Dynamic Range probing using HEAD with fallback to GET Range: bytes=0-0
    pub async fn probe_url_static(client: &reqwest::Client, url: &str, headers: &HashMap<String, String>) -> Result<ProbeResult, String> {
        let mut req_headers = HeaderMap::new();
        for (k, v) in headers {
            if let (Ok(h_name), Ok(h_val)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(v)) {
                req_headers.insert(h_name, h_val);
            }
        }

        // 1. Try HEAD request first
        let head_res = client.head(url).headers(req_headers.clone()).send().await;
        if let Ok(resp) = head_res {
            if resp.status().is_success() {
                let headers = resp.headers();
                let accept_ranges = headers
                    .get(ACCEPT_RANGES)
                    .and_then(|v| v.to_str().ok())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                let is_range = accept_ranges.contains("bytes");
                let content_length = headers.get(CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|s| s.parse::<u64>().ok());
                let etag = headers.get(ETAG).and_then(|v| v.to_str().ok()).map(|s| s.trim_matches('"').to_string());
                let last_modified = headers.get(LAST_MODIFIED).and_then(|v| v.to_str().ok()).map(|s| s.to_string());
                let content_type = headers.get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).map(|s| s.to_string());

                if content_length.is_some() {
                    return Ok(ProbeResult {
                        is_range_supported: is_range,
                        content_length,
                        etag,
                        last_modified,
                        content_type,
                    });
                }
            }
        }

        // 2. Fallback: Probe with GET Range: bytes=0-0
        let mut get_headers = req_headers.clone();
        get_headers.insert(RANGE, HeaderValue::from_static("bytes=0-0"));

        let get_res = client.get(url).headers(get_headers).send().await.map_err(|e| format!("Failed to probe URL: {e}"))?;
        let status = get_res.status();
        let headers = get_res.headers();
        let etag = headers.get(ETAG).and_then(|v| v.to_str().ok()).map(|s| s.trim_matches('"').to_string());
        let last_modified = headers.get(LAST_MODIFIED).and_then(|v| v.to_str().ok()).map(|s| s.to_string());
        let content_type = headers.get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).map(|s| s.to_string());

        if status == reqwest::StatusCode::PARTIAL_CONTENT {
            // Server returned 206 Partial Content
            let mut total_len = None;
            if let Some(cr) = headers.get(CONTENT_RANGE).and_then(|v| v.to_str().ok()) {
                // Content-Range: bytes 0-0/total
                if let Some(pos) = cr.rfind('/') {
                    let total_str = &cr[pos + 1..];
                    total_len = total_str.trim().parse::<u64>().ok();
                }
            }
            Ok(ProbeResult {
                is_range_supported: true,
                content_length: total_len,
                etag,
                last_modified,
                content_type,
            })
        } else if status.is_success() {
            // Returned 200 OK — Range requests not supported
            let content_length = headers.get(CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|s| s.parse::<u64>().ok());
            Ok(ProbeResult {
                is_range_supported: false,
                content_length,
                etag,
                last_modified,
                content_type,
            })
        } else {
            Err(format!("Server returned HTTP error {}", status))
        }
    }

    pub async fn probe_url(&self, url: &str, headers: &HashMap<String, String>) -> Result<ProbeResult, String> {
        Self::probe_url_static(&self.client, url, headers).await
    }

    /// Calculate dynamic chunk partition count: clamp(L / 4 MiB, 4, max_connections)
    pub fn calculate_chunk_count(total_length: u64, max_conns: usize) -> usize {
        let max_c = if max_conns == 0 { DEFAULT_MAX_CONNECTIONS } else { max_conns };
        if total_length < CHUNK_SIZE_THRESHOLD {
            1
        } else {
            let chunks = (total_length / CHUNK_SIZE_THRESHOLD) as usize;
            let min_c = MIN_CONNECTIONS.min(max_c);
            chunks.clamp(min_c, max_c)
        }
    }

    /// Validate download ID so it resolves to a single normal component inside `staging_dir`.
    fn validate_transfer_id(id: &str) -> Result<(), String> {
        if id.is_empty()
            || id.len() > 128
            || id.starts_with('.')
            || id.contains("..")
            || id.contains('/')
            || id.contains('\\')
            || id.contains('\0')
            || Path::new(id).file_name().and_then(|n| n.to_str()) != Some(id)
        {
            return Err(format!("Invalid transfer id: {}", id));
        }
        Ok(())
    }

    /// Start or resume download (non-blocking: registers download and coordinates asynchronously)
    pub async fn start_download(
        &self,
        id: String,
        url: String,
        target_path: PathBuf,
        max_connections: usize,
        headers: HashMap<String, String>,
        expected_sha256: Option<String>,
    ) -> Result<String, String> {
        Self::validate_transfer_id(&id)?;
        let staging_file = self.staging_dir.join(format!("{}.omni_part", id));
        let meta_file = self.staging_dir.join(format!("{}.omni_part.meta.json", id));

        let active_dl = Arc::new(ActiveDownload {
            id: id.clone(),
            url: url.clone(),
            target_path,
            staging_path: staging_file,
            meta_path: meta_file,
            total_bytes: Arc::new(AtomicU64::new(0)),
            downloaded_bytes: Arc::new(AtomicU64::new(0)),
            etag: Arc::new(RwLock::new(None)),
            last_modified: Arc::new(RwLock::new(None)),
            state: Arc::new(RwLock::new(DownloadState::Downloading)),
            segments: Arc::new(RwLock::new(Vec::new())),
            paused: Arc::new(AtomicBool::new(false)),
            cancelled: Arc::new(AtomicBool::new(false)),
            client: self.client.clone(),
            max_connections,
            headers,
            sha256_result: Arc::new(RwLock::new(None)),
            expected_sha256,
            error_msg: Arc::new(RwLock::new(None)),
        });

        // Register in active downloads map immediately so pause/cancel can find it without waiting for probe
        {
            let mut map = self.downloads.write().await;
            map.insert(id.clone(), active_dl.clone());
        }

        // Spawn transfer coordinator task
        let dl_handle = active_dl.clone();
        let event_tx = self.event_tx.clone();
        let self_client = self.client.clone();
        tokio::spawn(async move {
            Self::run_download_coordinator(dl_handle, event_tx, self_client).await;
        });

        Ok(id)
    }

    /// Coordinator driving probe, sparse file creation, workers, work-stealing, metadata updates, and completion
    async fn run_download_coordinator(
        dl: Arc<ActiveDownload>,
        event_tx: broadcast::Sender<IdmEvent>,
        client: reqwest::Client,
    ) {
        if dl.cancelled.load(Ordering::Relaxed) {
            *dl.state.write().await = DownloadState::Cancelled;
            let _ = event_tx.send(IdmEvent::StateChange { id: dl.id.clone(), state: "cancelled".to_string() });
            return;
        }
        if dl.paused.load(Ordering::Relaxed) {
            *dl.state.write().await = DownloadState::Paused;
            let _ = event_tx.send(IdmEvent::StateChange { id: dl.id.clone(), state: "paused".to_string() });
            return;
        }

        // 1. Probe the remote URL
        let probe = match Self::probe_url_static(&client, &dl.url, &dl.headers).await {
            Ok(p) => p,
            Err(e) => {
                let err_str = format!("Probe failed: {e}");
                *dl.error_msg.write().await = Some(err_str.clone());
                *dl.state.write().await = DownloadState::Failed;
                let _ = event_tx.send(IdmEvent::Error { id: dl.id.clone(), error: err_str });
                return;
            }
        };

        let total_bytes = probe.content_length.unwrap_or(0);
        dl.total_bytes.store(total_bytes, Ordering::SeqCst);
        *dl.etag.write().await = probe.etag.clone();
        *dl.last_modified.write().await = probe.last_modified.clone();

        let max_conns = if probe.is_range_supported && total_bytes > 0 {
            if dl.max_connections == 0 { DEFAULT_MAX_CONNECTIONS } else { dl.max_connections }
        } else {
            1 // Single connection fallback if Range unsupported
        };

        // Handle 0-byte download cleanly
        if total_bytes == 0 {
            if let Err(e) = OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(&dl.staging_path)
            {
                let err = format!("Failed to create staging file: {e}");
                *dl.error_msg.write().await = Some(err.clone());
                *dl.state.write().await = DownloadState::Failed;
                let _ = event_tx.send(IdmEvent::Error { id: dl.id.clone(), error: err });
                return;
            }

            let sha256_hash = Self::compute_file_sha256(&dl.staging_path)
                .unwrap_or_else(|_| "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855".to_string());
            *dl.sha256_result.write().await = Some(sha256_hash.clone());

            // Validate expected SHA-256
            if let Some(expected) = &dl.expected_sha256 {
                if !sha256_hash.eq_ignore_ascii_case(expected.trim()) {
                    let err = format!("SHA-256 hash mismatch: expected {}, calculated {}", expected, sha256_hash);
                    *dl.error_msg.write().await = Some(err.clone());
                    *dl.state.write().await = DownloadState::Failed;
                    let _ = std::fs::remove_file(&dl.staging_path);
                    let _ = std::fs::remove_file(&dl.meta_path);
                    let _ = event_tx.send(IdmEvent::Error { id: dl.id.clone(), error: err });
                    return;
                }
            }

            // Move to target path
            if let Some(parent) = dl.target_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Err(e) = std::fs::rename(&dl.staging_path, &dl.target_path) {
                if let Err(e2) = std::fs::copy(&dl.staging_path, &dl.target_path) {
                    let err = format!("Failed to move completed file to target: {e} / {e2}");
                    *dl.error_msg.write().await = Some(err.clone());
                    *dl.state.write().await = DownloadState::Failed;
                    let _ = event_tx.send(IdmEvent::Error { id: dl.id.clone(), error: err });
                    return;
                }
                let _ = std::fs::remove_file(&dl.staging_path);
            }
            let _ = std::fs::remove_file(&dl.meta_path);

            *dl.state.write().await = DownloadState::Completed;

            let _ = event_tx.send(IdmEvent::Progress {
                id: dl.id.clone(),
                downloaded_bytes: 0,
                total_bytes: 0,
                speed_bps: 0,
                state: "downloading".to_string(),
            });

            let _ = event_tx.send(IdmEvent::Complete {
                id: dl.id.clone(),
                target_path: dl.target_path.to_string_lossy().to_string(),
                sha256: sha256_hash,
                total_bytes: 0,
            });
            return;
        }

        // 2. Check for existing metadata (resume capability)
        let mut segments = Vec::new();
        let mut is_resuming = false;

        if dl.meta_path.exists() && dl.staging_path.exists() {
            if let Ok(meta_bytes) = std::fs::read(&dl.meta_path) {
                if let Ok(existing_meta) = serde_json::from_slice::<DownloadMeta>(&meta_bytes) {
                    let etag_matches = match (&existing_meta.etag, &probe.etag) {
                        (Some(a), Some(b)) => a == b,
                        (None, None) => true,
                        _ => false,
                    };
                    if etag_matches && existing_meta.total_bytes == total_bytes && total_bytes > 0 {
                        for s in existing_meta.segments {
                            segments.push(SegmentState {
                                id: s.id,
                                start: s.start,
                                cursor: Arc::new(AtomicU64::new(s.cursor)),
                                end: Arc::new(AtomicU64::new(s.end)),
                                completed: Arc::new(AtomicBool::new(s.completed)),
                            });
                        }
                        is_resuming = true;
                    } else {
                        let _ = std::fs::remove_file(&dl.staging_path);
                        let _ = std::fs::remove_file(&dl.meta_path);
                    }
                }
            }
        }

        // 3. If fresh download, prepare sparse staging file and partition segments
        let initial_downloaded = if !is_resuming {
            let file = match OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(&dl.staging_path)
            {
                Ok(f) => f,
                Err(e) => {
                    let err = format!("Failed to create sparse file: {e}");
                    *dl.error_msg.write().await = Some(err.clone());
                    *dl.state.write().await = DownloadState::Failed;
                    let _ = event_tx.send(IdmEvent::Error { id: dl.id.clone(), error: err });
                    return;
                }
            };
            if let Err(e) = file.set_len(total_bytes) {
                let err = format!("Failed to set sparse file length: {e}");
                *dl.error_msg.write().await = Some(err.clone());
                *dl.state.write().await = DownloadState::Failed;
                let _ = event_tx.send(IdmEvent::Error { id: dl.id.clone(), error: err });
                return;
            }

            let num_chunks = Self::calculate_chunk_count(total_bytes, max_conns);
            let chunk_size = if num_chunks > 0 && total_bytes > 0 { total_bytes / (num_chunks as u64) } else { total_bytes };

            for i in 0..num_chunks {
                let start = (i as u64) * chunk_size;
                let end = if i == num_chunks - 1 {
                    total_bytes.saturating_sub(1)
                } else {
                    ((i as u64) + 1) * chunk_size - 1
                };

                segments.push(SegmentState {
                    id: i,
                    start,
                    cursor: Arc::new(AtomicU64::new(start)),
                    end: Arc::new(AtomicU64::new(end)),
                    completed: Arc::new(AtomicBool::new(false)),
                });
            }
            0u64
        } else {
            segments.iter().map(|s| {
                let c = s.cursor.load(Ordering::Relaxed);
                if c >= s.start { c - s.start } else { 0 }
            }).sum()
        };

        dl.downloaded_bytes.store(initial_downloaded, Ordering::SeqCst);
        *dl.segments.write().await = segments;

        let seg_count = {
            let segs = dl.segments.read().await;
            segs.len()
        };

        let file = match OpenOptions::new().read(true).write(true).open(&dl.staging_path) {
            Ok(f) => Arc::new(f),
            Err(e) => {
                let err_str = format!("Failed to open staging file: {e}");
                *dl.error_msg.write().await = Some(err_str.clone());
                *dl.state.write().await = DownloadState::Failed;
                let _ = event_tx.send(IdmEvent::Error { id: dl.id.clone(), error: err_str });
                return;
            }
        };

        let (completion_tx, mut completion_rx) = tokio::sync::mpsc::unbounded_channel::<usize>();
        let active_tasks = Arc::new(AtomicU64::new(0));

        // Spawn initial chunk workers
        for seg_idx in 0..seg_count {
            let seg_clone = {
                let segs = dl.segments.read().await;
                segs[seg_idx].clone()
            };

            if seg_clone.completed.load(Ordering::Relaxed) {
                continue;
            }

            Self::spawn_segment_worker(&dl, &file, seg_clone, &completion_tx, &active_tasks);
        }

        // Ticker for progress emission and metadata persistence (~10 Hz / 100ms)
        let mut ticker = tokio::time::interval(std::time::Duration::from_millis(100));
        let mut last_bytes = dl.downloaded_bytes.load(Ordering::Relaxed);
        let mut last_tick = tokio::time::Instant::now();

        loop {
            tokio::select! {
                _ = ticker.tick() => {
                    if dl.paused.load(Ordering::Relaxed) || dl.cancelled.load(Ordering::Relaxed) {
                        break;
                    }

                    let now = tokio::time::Instant::now();
                    let current_bytes = dl.downloaded_bytes.load(Ordering::Relaxed);
                    let elapsed = now.duration_since(last_tick).as_secs_f64();
                    let speed = if elapsed > 0.0 {
                        ((current_bytes.saturating_sub(last_bytes)) as f64 / elapsed) as u64
                    } else {
                        0
                    };
                    last_bytes = current_bytes;
                    last_tick = now;

                    let _ = event_tx.send(IdmEvent::Progress {
                        id: dl.id.clone(),
                        downloaded_bytes: current_bytes,
                        total_bytes: dl.total_bytes.load(Ordering::Relaxed),
                        speed_bps: speed,
                        state: "downloading".to_string(),
                    });

                    Self::save_metadata(&dl).await;

                    if current_bytes >= dl.total_bytes.load(Ordering::Relaxed) && dl.total_bytes.load(Ordering::Relaxed) > 0 {
                        break;
                    }
                }
                Some(_finished_seg_id) = completion_rx.recv() => {
                    if !dl.paused.load(Ordering::Relaxed) && !dl.cancelled.load(Ordering::Relaxed) {
                        if let Some(new_seg) = Self::try_work_stealing_bisection(&dl).await {
                            Self::spawn_segment_worker(&dl, &file, new_seg, &completion_tx, &active_tasks);
                        }
                    }

                    if active_tasks.load(Ordering::SeqCst) == 0 {
                        break;
                    }
                }
            }
        }

        // Finalize download or handle failure (cancelled takes precedence over paused)
        let total_downloaded = dl.downloaded_bytes.load(Ordering::SeqCst);
        let final_total = dl.total_bytes.load(Ordering::SeqCst);
        let all_segments_done = {
            let segs = dl.segments.read().await;
            !segs.is_empty()
                && segs.iter().all(|s| {
                    s.completed.load(Ordering::SeqCst)
                        || s.cursor.load(Ordering::SeqCst) > s.end.load(Ordering::SeqCst)
                })
        };
        let has_worker_error = dl.error_msg.read().await.is_some();

        if dl.cancelled.load(Ordering::SeqCst) {
            *dl.state.write().await = DownloadState::Cancelled;
            let _ = event_tx.send(IdmEvent::StateChange { id: dl.id.clone(), state: "cancelled".to_string() });
        } else if dl.paused.load(Ordering::SeqCst) {
            *dl.state.write().await = DownloadState::Paused;
            Self::save_metadata(&dl).await;
            let _ = event_tx.send(IdmEvent::StateChange { id: dl.id.clone(), state: "paused".to_string() });
        } else if !has_worker_error && all_segments_done && total_downloaded >= final_total && final_total > 0 {
            let sha256_hash = Self::compute_file_sha256(&dl.staging_path).unwrap_or_default();
            *dl.sha256_result.write().await = Some(sha256_hash.clone());

            // Validate expected SHA-256
            if let Some(expected) = &dl.expected_sha256 {
                if !sha256_hash.eq_ignore_ascii_case(expected.trim()) {
                    let err = format!("SHA-256 hash mismatch: expected {}, calculated {}", expected, sha256_hash);
                    *dl.error_msg.write().await = Some(err.clone());
                    *dl.state.write().await = DownloadState::Failed;
                    let _ = std::fs::remove_file(&dl.staging_path);
                    let _ = std::fs::remove_file(&dl.meta_path);
                    let _ = event_tx.send(IdmEvent::Error { id: dl.id.clone(), error: err });
                    return;
                }
            }

            if let Some(parent) = dl.target_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Err(e) = std::fs::rename(&dl.staging_path, &dl.target_path) {
                if let Err(e2) = std::fs::copy(&dl.staging_path, &dl.target_path) {
                    let err = format!("Failed to move completed file to target: {e} / {e2}");
                    *dl.error_msg.write().await = Some(err.clone());
                    *dl.state.write().await = DownloadState::Failed;
                    let _ = event_tx.send(IdmEvent::Error { id: dl.id.clone(), error: err });
                    return;
                }
                let _ = std::fs::remove_file(&dl.staging_path);
            }

            let _ = std::fs::remove_file(&dl.meta_path);
            *dl.state.write().await = DownloadState::Completed;

            let _ = event_tx.send(IdmEvent::Complete {
                id: dl.id.clone(),
                target_path: dl.target_path.to_string_lossy().to_string(),
                sha256: sha256_hash,
                total_bytes: final_total,
            });
        } else {
            *dl.state.write().await = DownloadState::Failed;
            let err = dl.error_msg.read().await.clone().unwrap_or_else(|| {
                format!("Download failed: only {} of {} bytes downloaded and all workers terminated", total_downloaded, final_total)
            });
            Self::save_metadata(&dl).await;
            let _ = event_tx.send(IdmEvent::Error { id: dl.id.clone(), error: err });
        }
    }

    /// Spawn a tracked segment worker; decrements `active_tasks` strictly before signaling completion
    /// (including on early return or panic via RAII Drop guard).
    fn spawn_segment_worker(
        dl: &Arc<ActiveDownload>,
        file: &Arc<File>,
        segment: SegmentState,
        completion_tx: &tokio::sync::mpsc::UnboundedSender<usize>,
        active_tasks: &Arc<AtomicU64>,
    ) {
        active_tasks.fetch_add(1, Ordering::SeqCst);
        let dl_worker = dl.clone();
        let file_worker = file.clone();
        let comp_tx = completion_tx.clone();
        let act_tasks = active_tasks.clone();
        let seg_id = segment.id;

        tokio::spawn(async move {
            struct WorkerGuard {
                active_tasks: Arc<AtomicU64>,
                completion_tx: tokio::sync::mpsc::UnboundedSender<usize>,
                seg_id: usize,
            }
            impl Drop for WorkerGuard {
                fn drop(&mut self) {
                    self.active_tasks.fetch_sub(1, Ordering::SeqCst);
                    let _ = self.completion_tx.send(self.seg_id);
                }
            }

            let _guard = WorkerGuard {
                active_tasks: act_tasks,
                completion_tx: comp_tx,
                seg_id,
            };
            Self::run_segment_worker(dl_worker, file_worker, segment).await;
        });
    }

    /// Single segment worker streaming chunks and writing via POSIX pwrite
    async fn run_segment_worker(
        dl: Arc<ActiveDownload>,
        file: Arc<File>,
        segment: SegmentState,
    ) {
        let mut cursor = segment.cursor.load(Ordering::SeqCst);
        let end = segment.end.load(Ordering::SeqCst);

        if cursor > end {
            segment.completed.store(true, Ordering::SeqCst);
            return;
        }

        // Build Range header
        let range_val = format!("bytes={}-{}", cursor, end);
        let mut req = dl.client.get(&dl.url).header(RANGE, range_val);

        // Inject in-memory ephemeral headers
        for (k, v) in &dl.headers {
            if let (Ok(h_name), Ok(h_val)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(v)) {
                req = req.header(h_name, h_val);
            }
        }

        let resp_res = req.send().await;
        let mut resp = match resp_res {
            Ok(r) => {
                let status = r.status();
                if (!status.is_success() && status != reqwest::StatusCode::PARTIAL_CONTENT)
                    || (cursor > 0 && status != reqwest::StatusCode::PARTIAL_CONTENT)
                {
                    let err = if cursor > 0 && status == reqwest::StatusCode::OK {
                        format!(
                            "[Worker {}] Server ignored Range header for offset {} (returned HTTP 200)",
                            segment.id, cursor
                        )
                    } else {
                        format!("[Worker {}] Range request returned HTTP {}", segment.id, status)
                    };
                    eprintln!("{}", err);
                    let mut lock = dl.error_msg.write().await;
                    if lock.is_none() {
                        *lock = Some(err);
                    }
                    return;
                }
                r
            }
            Err(e) => {
                let err = format!("[Worker {}] HTTP request failed: {}", segment.id, e);
                eprintln!("{}", err);
                let mut lock = dl.error_msg.write().await;
                if lock.is_none() {
                    *lock = Some(err);
                }
                return;
            }
        };

        // Stream chunks and write via FileExt::write_all_at
        loop {
            if dl.paused.load(Ordering::Relaxed) || dl.cancelled.load(Ordering::Relaxed) {
                break;
            }

            let chunk_opt = match resp.chunk().await {
                Ok(c) => c,
                Err(e) => {
                    let err = format!("[Worker {}] Chunk stream read failed: {}", segment.id, e);
                    eprintln!("{}", err);
                    let mut lock = dl.error_msg.write().await;
                    if lock.is_none() {
                        *lock = Some(err);
                    }
                    break;
                }
            };

            let chunk = match chunk_opt {
                Some(c) => c,
                None => break,
            };

            let len = chunk.len() as u64;
            let current_end = segment.end.load(Ordering::Relaxed);

            let write_len = if cursor + len > current_end + 1 {
                (current_end + 1).saturating_sub(cursor)
            } else {
                len
            };

            if write_len == 0 {
                break;
            }

            let slice_to_write = &chunk[..write_len as usize];
            if let Err(e) = write_all_at_offset(&file, slice_to_write, cursor) {
                let err = format!("[Worker {}] pwrite failed at offset {}: {}", segment.id, cursor, e);
                eprintln!("{}", err);
                let mut lock = dl.error_msg.write().await;
                if lock.is_none() {
                    *lock = Some(err);
                }
                break;
            }

            cursor += write_len;
            segment.cursor.store(cursor, Ordering::SeqCst);
            dl.downloaded_bytes.fetch_add(write_len, Ordering::SeqCst);

            if cursor > current_end {
                break;
            }
        }

        if cursor > segment.end.load(Ordering::SeqCst) {
            segment.completed.store(true, Ordering::SeqCst);
        }
    }

    /// Work-stealing segment bisection: splits active task with remaining bytes > 2 MiB at midpoint
    async fn try_work_stealing_bisection(dl: &ActiveDownload) -> Option<SegmentState> {
        let mut segs = dl.segments.write().await;
        let mut max_remaining = 0u64;
        let mut victim_idx = None;

        for (idx, s) in segs.iter().enumerate() {
            if s.completed.load(Ordering::Relaxed) {
                continue;
            }
            let cur = s.cursor.load(Ordering::Relaxed);
            let end = s.end.load(Ordering::Relaxed);
            if end > cur {
                let rem = end - cur;
                if rem > BISECTION_MIN_REMAINING && rem > max_remaining {
                    max_remaining = rem;
                    victim_idx = Some(idx);
                }
            }
        }

        if let Some(idx) = victim_idx {
            let victim = &segs[idx];
            let cur = victim.cursor.load(Ordering::SeqCst);
            let old_end = victim.end.load(Ordering::SeqCst);

            if old_end.saturating_sub(cur) > BISECTION_MIN_REMAINING {
                let midpoint = cur + (old_end - cur) / 2;
                // Shrink victim's end to midpoint
                victim.end.store(midpoint, Ordering::SeqCst);

                // Create new stolen segment covering (midpoint + 1)..old_end
                let new_id = segs.len();
                let new_seg = SegmentState {
                    id: new_id,
                    start: midpoint + 1,
                    cursor: Arc::new(AtomicU64::new(midpoint + 1)),
                    end: Arc::new(AtomicU64::new(old_end)),
                    completed: Arc::new(AtomicBool::new(false)),
                };
                segs.push(new_seg.clone());
                return Some(new_seg);
            }
        }

        None
    }

    /// Save metadata atomically to `<id>.omni_part.meta.json`
    /// SECURITY INVARIANT: NEVER write session cookies, bearer tokens, or auth headers to .meta.json
    async fn save_metadata(dl: &ActiveDownload) {
        let segs = dl.segments.read().await;
        let seg_meta: Vec<SegmentMeta> = segs
            .iter()
            .map(|s| SegmentMeta {
                id: s.id,
                start: s.start,
                cursor: s.cursor.load(Ordering::Relaxed),
                end: s.end.load(Ordering::Relaxed),
                completed: s.completed.load(Ordering::Relaxed),
            })
            .collect();

        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();

        let meta = DownloadMeta {
            id: dl.id.clone(),
            url: dl.url.clone(),
            target_path: dl.target_path.to_string_lossy().to_string(),
            total_bytes: dl.total_bytes.load(Ordering::Relaxed),
            etag: dl.etag.read().await.clone(),
            last_modified: dl.last_modified.read().await.clone(),
            segments: seg_meta,
            created_at: now,
            updated_at: now,
        };

        if let Ok(json_bytes) = serde_json::to_vec_pretty(&meta) {
            let tmp_path = dl.meta_path.with_extension("meta.json.tmp");
            if std::fs::write(&tmp_path, json_bytes).is_ok() {
                let _ = std::fs::rename(tmp_path, &dl.meta_path);
            }
        }
    }

    /// Compute streaming SHA-256 of file in 64 KiB chunks
    pub fn compute_file_sha256(path: &Path) -> Result<String, String> {
        let mut file = File::open(path).map_err(|e| format!("Failed to open file for SHA-256: {e}"))?;
        let mut hasher = Sha256::new();
        let mut buffer = [0u8; BUFFER_SIZE];
        use std::io::Read;

        loop {
            let bytes_read = file.read(&mut buffer).map_err(|e| format!("Error reading for SHA-256: {e}"))?;
            if bytes_read == 0 {
                break;
            }
            hasher.update(&buffer[..bytes_read]);
        }

        let hash = hasher.finalize();
        let hex_str: String = hash.iter().map(|b| format!("{:02x}", b)).collect();
        Ok(hex_str)
    }

    pub async fn pause_download(&self, id: &str) -> Result<bool, String> {
        let map = self.downloads.read().await;
        if let Some(dl) = map.get(id) {
            {
                let mut state_guard = dl.state.write().await;
                if matches!(
                    *state_guard,
                    DownloadState::Completed | DownloadState::Failed | DownloadState::Cancelled
                ) {
                    return Err(format!(
                        "Cannot pause download {} in terminal state {:?}",
                        id, *state_guard
                    ));
                }
                dl.paused.store(true, Ordering::SeqCst);
                *state_guard = DownloadState::Paused;
            }
            Self::save_metadata(dl).await;
            let _ = self.event_tx.send(IdmEvent::StateChange { id: id.to_string(), state: "paused".to_string() });
            Ok(true)
        } else {
            Err(format!("Download {} not found", id))
        }
    }

    pub async fn resume_download(&self, id: &str) -> Result<bool, String> {
        let (url, target_path, headers, max_conns, expected_sha256) = {
            let map = self.downloads.read().await;
            if let Some(dl) = map.get(id) {
                let state = dl.state.read().await;
                if *state == DownloadState::Completed {
                    return Err(format!("Download {} already completed", id));
                }
                if *state == DownloadState::Cancelled {
                    return Err(format!("Cannot resume cancelled download {}", id));
                }
                if *state == DownloadState::Downloading && !dl.paused.load(Ordering::SeqCst) {
                    return Err(format!("Download {} is already active", id));
                }
                (dl.url.clone(), dl.target_path.clone(), dl.headers.clone(), dl.max_connections, dl.expected_sha256.clone())
            } else {
                return Err(format!("Download {} not found to resume", id));
            }
        };

        // Remove old entry from map
        {
            let mut map = self.downloads.write().await;
            map.remove(id);
        }

        // Restart with existing ID (which reads .omni_part.meta.json)
        self.start_download(id.to_string(), url, target_path, max_conns, headers, expected_sha256).await?;
        Ok(true)
    }

    pub async fn cancel_download(&self, id: &str, delete_files: bool) -> Result<bool, String> {
        let dl = {
            let mut map = self.downloads.write().await;
            map.remove(id)
        };

        if let Some(dl) = dl {
            dl.cancelled.store(true, Ordering::SeqCst);
            *dl.state.write().await = DownloadState::Cancelled;

            if delete_files {
                let _ = std::fs::remove_file(&dl.staging_path);
                let _ = std::fs::remove_file(&dl.meta_path);
            }
            let _ = self.event_tx.send(IdmEvent::StateChange { id: id.to_string(), state: "cancelled".to_string() });
            Ok(true)
        } else {
            Err(format!("Download {} not found to cancel", id))
        }
    }

    pub async fn get_download_status(&self, id: &str) -> Option<DownloadState> {
        let map = self.downloads.read().await;
        if let Some(dl) = map.get(id) {
            let state = dl.state.read().await;
            Some(state.clone())
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_pause_and_cancel_state_change_events() {
        let (event_tx, mut event_rx) = broadcast::channel::<IdmEvent>(64);
        let client = reqwest::Client::new();
        let tmp_dir = std::env::temp_dir().join(format!("idm_test_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let engine = HttpIdmEngine::new(client, tmp_dir.clone(), event_tx);

        let id = "test-gap-1".to_string();
        let active_dl = Arc::new(ActiveDownload {
            id: id.clone(),
            url: "http://127.0.0.1:9/dummy".to_string(),
            target_path: tmp_dir.join("target.bin"),
            staging_path: tmp_dir.join(format!("{}.omni_part", id)),
            meta_path: tmp_dir.join(format!("{}.omni_part.meta.json", id)),
            total_bytes: Arc::new(AtomicU64::new(1024)),
            downloaded_bytes: Arc::new(AtomicU64::new(0)),
            etag: Arc::new(RwLock::new(None)),
            last_modified: Arc::new(RwLock::new(None)),
            state: Arc::new(RwLock::new(DownloadState::Downloading)),
            segments: Arc::new(RwLock::new(Vec::new())),
            paused: Arc::new(AtomicBool::new(false)),
            cancelled: Arc::new(AtomicBool::new(false)),
            client: engine.client.clone(),
            max_connections: 4,
            headers: HashMap::new(),
            sha256_result: Arc::new(RwLock::new(None)),
            expected_sha256: None,
            error_msg: Arc::new(RwLock::new(None)),
        });

        {
            let mut map = engine.downloads.write().await;
            map.insert(id.clone(), active_dl.clone());
        }

        // Test pause_download emits StateChange with "paused"
        let pause_res = engine.pause_download(&id).await;
        assert!(pause_res.is_ok());

        let event = event_rx.recv().await.expect("Failed to receive pause StateChange event");
        match event {
            IdmEvent::StateChange { id: evt_id, state } => {
                assert_eq!(evt_id, id);
                assert_eq!(state, "paused");
            }
            other => panic!("Expected StateChange event, got {:?}", other),
        }

        // Test cancel_download emits StateChange with "cancelled"
        let cancel_res = engine.cancel_download(&id, false).await;
        assert!(cancel_res.is_ok());

        let event = event_rx.recv().await.expect("Failed to receive cancel StateChange event");
        match event {
            IdmEvent::StateChange { id: evt_id, state } => {
                assert_eq!(evt_id, id);
                assert_eq!(state, "cancelled");
            }
            other => panic!("Expected StateChange event, got {:?}", other),
        }

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_pause_and_resume_terminal_state_guards() {
        let (event_tx, _event_rx) = broadcast::channel::<IdmEvent>(64);
        let client = reqwest::Client::new();
        let tmp_dir = std::env::temp_dir().join(format!(
            "idm_guard_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let engine = HttpIdmEngine::new(client, tmp_dir.clone(), event_tx);

        // Path-traversal IDs must be rejected before touching staging_dir
        assert!(engine
            .start_download(
                "../escape".to_string(),
                "http://127.0.0.1:9/x".to_string(),
                tmp_dir.join("x.bin"),
                4,
                HashMap::new(),
                None
            )
            .await
            .is_err());

        let id = "completed-guard-1".to_string();
        let active_dl = Arc::new(ActiveDownload {
            id: id.clone(),
            url: "http://127.0.0.1:9/dummy".to_string(),
            target_path: tmp_dir.join("target.bin"),
            staging_path: tmp_dir.join(format!("{}.omni_part", id)),
            meta_path: tmp_dir.join(format!("{}.omni_part.meta.json", id)),
            total_bytes: Arc::new(AtomicU64::new(1024)),
            downloaded_bytes: Arc::new(AtomicU64::new(1024)),
            etag: Arc::new(RwLock::new(None)),
            last_modified: Arc::new(RwLock::new(None)),
            state: Arc::new(RwLock::new(DownloadState::Completed)),
            segments: Arc::new(RwLock::new(Vec::new())),
            paused: Arc::new(AtomicBool::new(false)),
            cancelled: Arc::new(AtomicBool::new(false)),
            client: engine.client.clone(),
            max_connections: 4,
            headers: HashMap::new(),
            sha256_result: Arc::new(RwLock::new(None)),
            expected_sha256: None,
            error_msg: Arc::new(RwLock::new(None)),
        });

        {
            let mut map = engine.downloads.write().await;
            map.insert(id.clone(), active_dl);
        }

        assert!(engine.pause_download(&id).await.is_err(), "pause must reject Completed");
        assert!(engine.resume_download(&id).await.is_err(), "resume must reject Completed");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
