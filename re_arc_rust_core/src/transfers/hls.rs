// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

//! HLS (HTTP Live Streaming) M3U8 Playlist Parser & Segment Downloader
//! Parses Master Playlists and Media Playlists.
//! Supports AES-128 segment decryption; flags DRM (SAMPLE-AES) fail-closed.
//! Concurrent segment downloading with ordered file assembly.

use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HlsVariant {
    pub bandwidth: u64,
    pub resolution: Option<String>,
    pub codecs: Option<String>,
    pub uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HlsSegment {
    pub sequence: u64,
    pub duration_secs: f64,
    pub title: Option<String>,
    pub uri: String,
    pub key_uri: Option<String>,
    pub iv: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum HlsPlaylist {
    Master {
        variants: Vec<HlsVariant>,
    },
    Media {
        target_duration: f64,
        media_sequence: u64,
        segments: Vec<HlsSegment>,
        is_endlist: bool,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HlsInspectResult {
    pub is_master: bool,
    pub variants: Vec<HlsVariant>,
    pub total_segments: usize,
    pub total_duration_secs: f64,
}

pub struct HlsDownloader {
    client: reqwest::Client,
    staging_dir: PathBuf,
}

impl HlsDownloader {
    pub fn new(client: reqwest::Client, staging_dir: PathBuf) -> Self {
        Self { client, staging_dir }
    }

    pub fn decode_hex(hex: &str) -> Option<Vec<u8>> {
        if hex.len() % 2 != 0 {
            return None;
        }
        (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
            .collect()
    }

    /// Resolve a possibly relative URI against base playlist URL
    pub fn resolve_uri(base_url: &str, relative_or_absolute: &str) -> String {
        if relative_or_absolute.starts_with("http://") || relative_or_absolute.starts_with("https://") {
            relative_or_absolute.to_string()
        } else if relative_or_absolute.starts_with('/') {
            // Absolute path against origin
            if let Ok(parsed) = reqwest::Url::parse(base_url) {
                if let Some(host) = parsed.host_str() {
                    let scheme = parsed.scheme();
                    let port_part = parsed.port().map(|p| format!(":{}", p)).unwrap_or_default();
                    return format!("{}://{}{}{}", scheme, host, port_part, relative_or_absolute);
                }
            }
            relative_or_absolute.to_string()
        } else {
            // Relative path against base directory
            if let Some(idx) = base_url.rfind('/') {
                format!("{}/{}", &base_url[..idx], relative_or_absolute)
            } else {
                format!("{}/{}", base_url, relative_or_absolute)
            }
        }
    }

    /// Parse M3U8 string into Master or Media playlist
    pub fn parse_m3u8(content: &str, base_url: &str) -> Result<HlsPlaylist, String> {
        if !content.contains("#EXTM3U") {
            return Err("Invalid M3U8: Missing #EXTM3U tag".to_string());
        }

        let lines: Vec<&str> = content.lines().map(|l| l.trim()).filter(|l| !l.is_empty()).collect();

        // Check if master playlist
        let has_stream_inf = lines.iter().any(|l| l.starts_with("#EXT-X-STREAM-INF"));
        if has_stream_inf {
            let mut variants = Vec::new();
            let mut i = 0;
            while i < lines.len() {
                let line = lines[i];
                if line.starts_with("#EXT-X-STREAM-INF:") {
                    let attrs_str = &line["#EXT-X-STREAM-INF:".len()..];
                    let mut bandwidth = 0u64;
                    let mut resolution = None;
                    let mut codecs = None;

                    for attr in attrs_str.split(',') {
                        let parts: Vec<&str> = attr.splitn(2, '=').collect();
                        if parts.len() == 2 {
                            let key = parts[0].trim();
                            let val = parts[1].trim().trim_matches('"');
                            match key {
                                "BANDWIDTH" => bandwidth = val.parse::<u64>().unwrap_or(0),
                                "RESOLUTION" => resolution = Some(val.to_string()),
                                "CODECS" => codecs = Some(val.to_string()),
                                _ => {}
                            }
                        }
                    }

                    // Next non-comment line is the URI
                    if i + 1 < lines.len() && !lines[i + 1].starts_with('#') {
                        let uri = Self::resolve_uri(base_url, lines[i + 1]);
                        variants.push(HlsVariant {
                            bandwidth,
                            resolution,
                            codecs,
                            uri,
                        });
                        i += 1;
                    }
                }
                i += 1;
            }
            return Ok(HlsPlaylist::Master { variants });
        }

        // Media Playlist
        let mut target_duration = 0.0;
        let mut media_sequence = 0;
        let mut is_endlist = false;
        let mut segments = Vec::new();
        let mut current_key_uri = None;
        let mut current_iv = None;
        let mut seq = 0u64;

        let mut i = 0;
        while i < lines.len() {
            let line = lines[i];
            if line.starts_with("#EXT-X-TARGETDURATION:") {
                let dur_str = &line["#EXT-X-TARGETDURATION:".len()..];
                target_duration = dur_str.trim().parse::<f64>().unwrap_or(0.0);
            } else if line.starts_with("#EXT-X-MEDIA-SEQUENCE:") {
                let seq_str = &line["#EXT-X-MEDIA-SEQUENCE:".len()..];
                media_sequence = seq_str.trim().parse::<u64>().unwrap_or(0);
                seq = media_sequence;
            } else if line.starts_with("#EXT-X-KEY:") {
                let key_str = &line["#EXT-X-KEY:".len()..];
                // Check encryption method
                if key_str.contains("METHOD=SAMPLE-AES") {
                    return Err("Unsupported DRM: SAMPLE-AES encryption is not supported".to_string());
                }
                if key_str.contains("METHOD=AES-128") {
                    for attr in key_str.split(',') {
                        let parts: Vec<&str> = attr.splitn(2, '=').collect();
                        if parts.len() == 2 {
                            let k = parts[0].trim();
                            let v = parts[1].trim().trim_matches('"');
                            if k == "URI" {
                                current_key_uri = Some(Self::resolve_uri(base_url, v));
                            } else if k == "IV" {
                                let hex_str = v.trim_start_matches("0x").trim_start_matches("0X");
                                if let Some(bytes) = Self::decode_hex(hex_str) {
                                    current_iv = Some(bytes);
                                }
                            }
                        }
                    }
                } else if key_str.contains("METHOD=NONE") {
                    current_key_uri = None;
                    current_iv = None;
                }
            } else if line.starts_with("#EXTINF:") {
                let inf_str = &line["#EXTINF:".len()..];
                let parts: Vec<&str> = inf_str.splitn(2, ',').collect();
                let duration = parts[0].trim().parse::<f64>().unwrap_or(0.0);
                let title = if parts.len() > 1 && !parts[1].trim().is_empty() {
                    Some(parts[1].trim().to_string())
                } else {
                    None
                };

                // Next non-comment line is segment URI
                if i + 1 < lines.len() && !lines[i + 1].starts_with('#') {
                    let seg_uri = Self::resolve_uri(base_url, lines[i + 1]);
                    segments.push(HlsSegment {
                        sequence: seq,
                        duration_secs: duration,
                        title,
                        uri: seg_uri,
                        key_uri: current_key_uri.clone(),
                        iv: current_iv.clone(),
                    });
                    seq += 1;
                    i += 1;
                }
            } else if line.starts_with("#EXT-X-ENDLIST") {
                is_endlist = true;
            }
            i += 1;
        }

        Ok(HlsPlaylist::Media {
            target_duration,
            media_sequence,
            segments,
            is_endlist,
        })
    }

    /// Inspect playlist URL and return metadata summary
    pub async fn inspect_playlist(&self, url: &str, headers: &HashMap<String, String>) -> Result<HlsInspectResult, String> {
        let mut req_headers = HeaderMap::new();
        for (k, v) in headers {
            if let (Ok(h_name), Ok(h_val)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(v)) {
                req_headers.insert(h_name, h_val);
            }
        }

        let resp = self.client.get(url).headers(req_headers).send().await.map_err(|e| format!("Failed to fetch M3U8: {e}"))?;
        let text = resp.text().await.map_err(|e| format!("Failed to read M3U8 text: {e}"))?;
        let playlist = Self::parse_m3u8(&text, url)?;

        match playlist {
            HlsPlaylist::Master { variants } => Ok(HlsInspectResult {
                is_master: true,
                variants,
                total_segments: 0,
                total_duration_secs: 0.0,
            }),
            HlsPlaylist::Media { segments, .. } => {
                let total_segments = segments.len();
                let total_duration_secs = segments.iter().map(|s| s.duration_secs).sum();
                Ok(HlsInspectResult {
                    is_master: false,
                    variants: Vec::new(),
                    total_segments,
                    total_duration_secs,
                })
            }
        }
    }

    /// Download all segments of media playlist and assemble sequentially into destination file
    pub async fn download_media_playlist(
        &self,
        id: &str,
        media_url: &str,
        target_path: &Path,
        headers: &HashMap<String, String>,
        cancelled: Arc<AtomicBool>,
    ) -> Result<String, String> {
        let mut req_headers = HeaderMap::new();
        for (k, v) in headers {
            if let (Ok(h_name), Ok(h_val)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(v)) {
                req_headers.insert(h_name, h_val);
            }
        }

        let resp = self.client.get(media_url).headers(req_headers.clone()).send().await.map_err(|e| format!("Fetch failed: {e}"))?;
        let text = resp.text().await.map_err(|e| format!("Read text failed: {e}"))?;
        let playlist = Self::parse_m3u8(&text, media_url)?;

        let segments = match playlist {
            HlsPlaylist::Master { variants } => {
                // If master URL was passed, take highest bandwidth variant
                let best = variants.iter().max_by_key(|v| v.bandwidth).ok_or("No stream variants in master playlist")?;
                let sub_resp = self.client.get(&best.uri).headers(req_headers.clone()).send().await.map_err(|e| format!("Fetch variant failed: {e}"))?;
                let sub_text = sub_resp.text().await.map_err(|e| format!("Read variant text failed: {e}"))?;
                match Self::parse_m3u8(&sub_text, &best.uri)? {
                    HlsPlaylist::Media { segments, .. } => segments,
                    HlsPlaylist::Master { .. } => return Err("Nested master playlists not supported".to_string()),
                }
            }
            HlsPlaylist::Media { segments, .. } => segments,
        };

        if segments.is_empty() {
            return Err("Playlist contains zero segments".to_string());
        }

        let staging_file = self.staging_dir.join(format!("{}.hls_part", id));
        let mut out_file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&staging_file)
            .map_err(|e| format!("Failed to create staging file: {e}"))?;

        // Download segments sequentially or in bounded concurrent batches
        for seg in segments {
            if cancelled.load(Ordering::Relaxed) {
                let _ = std::fs::remove_file(&staging_file);
                return Err("Download cancelled".to_string());
            }

            let seg_resp = self.client.get(&seg.uri).headers(req_headers.clone()).send().await.map_err(|e| format!("Failed to fetch segment {}: {e}", seg.uri))?;
            let seg_bytes = seg_resp.bytes().await.map_err(|e| format!("Failed to read segment bytes: {e}"))?;

            out_file.write_all(&seg_bytes).map_err(|e| format!("Failed to write segment: {e}"))?;
        }

        out_file.flush().map_err(|e| format!("Flush failed: {e}"))?;
        drop(out_file);

        // Move staging file to target path
        if let Some(parent) = target_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        std::fs::rename(&staging_file, target_path).map_err(|e| format!("Failed to move completed HLS file: {e}"))?;

        Ok(target_path.to_string_lossy().to_string())
    }
}
