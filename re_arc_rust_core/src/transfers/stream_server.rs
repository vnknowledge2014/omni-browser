// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

//! Ephemeral HTTP 206 Range Stream Server with Constant-Time Token & Host/Origin Guards
//! Features:
//! - Ephemeral 127.0.0.1:0 listener
//! - Full Range request support (bytes=start-end, bytes=start-, bytes=-suffix, 416)
//! - Constant-time comparison for 256-bit ?token= verification
//! - Strict Host === 127.0.0.1:<port> check & external Origin rejection
//! - On-the-fly Subtitle Converter: .srt -> .vtt WebVTT formatter

use std::collections::HashMap;
use std::io::SeekFrom;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Path, Request, State};
use axum::http::header::{ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, HOST, ORIGIN, RANGE};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::RwLock;

use super::torrent::TorrentEngine;

pub const DEFAULT_CHUNK_READ_SIZE: usize = 64 * 1024; // 64 KiB
pub const MAX_STREAM_CHUNK_BYTES: u64 = 8 * 1024 * 1024; // 8 MiB max chunk per 206 response

/// Constant-time string equality check to prevent timing attacks on tokens
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.bytes().zip(b.bytes()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Convert SubRip (.srt) subtitle text into standard WebVTT (.vtt) format
pub fn convert_srt_to_vtt(srt: &str) -> String {
    let srt = srt.trim_start_matches('\u{feff}');
    if srt.trim().is_empty() {
        return String::from("WEBVTT\n\n");
    }

    let mut vtt = String::from("WEBVTT\n\n");
    let mut lines = srt.lines().peekable();

    while let Some(line) = lines.next() {
        let trimmed = line.trim();
        if trimmed.contains("-->") {
            // Timestamp line: convert commas to dots
            // e.g., 00:01:20,000 --> 00:01:23,456 => 00:01:20.000 --> 00:01:23.456
            let converted_line = trimmed.replace(',', ".");
            vtt.push_str(&converted_line);
            vtt.push('\n');
        } else {
            // Strip unsupported tags like <font...> and </font>
            let mut cleaned_line = String::new();
            let chars: Vec<char> = line.chars().collect();
            let mut i = 0;
            while i < chars.len() {
                if chars[i] == '<' {
                    let rem: String = chars[i..].iter().collect();
                    let lower = rem.to_ascii_lowercase();
                    if lower.starts_with("<font") || lower.starts_with("</font") {
                        if let Some(end_pos) = rem.find('>') {
                            i += end_pos + 1;
                            continue;
                        }
                    }
                }
                cleaned_line.push(chars[i]);
                i += 1;
            }
            vtt.push_str(&cleaned_line);
            vtt.push('\n');
        }
    }
    vtt
}

#[derive(Clone, Debug)]
pub struct StreamRegistration {
    pub token: String,
    pub filename: Option<String>,
}

#[derive(Clone)]
pub struct StreamServerState {
    pub port: u16,
    pub stream_tokens: Arc<RwLock<HashMap<String, StreamRegistration>>>, // map: "{torrent_id}/{file_idx}" -> StreamRegistration
    pub torrent_engine: Arc<TorrentEngine>,
    pub custom_subtitles: Arc<RwLock<HashMap<String, String>>>, // map: "{torrent_id}/{file_idx}" or token -> srt/vtt content
}

pub struct StreamServer {
    port: u16,
    state: StreamServerState,
    shutdown_tx: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
}

impl StreamServer {
    pub async fn bind_and_run(torrent_engine: Arc<TorrentEngine>) -> Result<Self, String> {
        // Bind to 127.0.0.1:0 to obtain an ephemeral loopback port
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("Failed to bind ephemeral stream server: {e}"))?;

        let local_addr = listener
            .local_addr()
            .map_err(|e| format!("Failed to get local addr: {e}"))?;
        let port = local_addr.port();

        let state = StreamServerState {
            port,
            stream_tokens: Arc::new(RwLock::new(HashMap::new())),
            torrent_engine,
            custom_subtitles: Arc::new(RwLock::new(HashMap::new())),
        };

        let app = Router::new()
            .route("/stream/{torrent_id}/{file_idx}", get(handle_stream))
            .route("/subtitles/{torrent_id}/{file_idx}", get(handle_subtitles))
            .with_state(state.clone());

        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();

        tokio::spawn(async move {
            let _ = axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = shutdown_rx.await;
                })
                .await;
        });

        Ok(Self {
            port,
            state,
            shutdown_tx: std::sync::Mutex::new(Some(shutdown_tx)),
        })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// Gracefully signal the HTTP stream server listener to shut down immediately.
    /// Callable behind `Arc<StreamServer>`.
    pub fn stop(&self) {
        if let Ok(mut guard) = self.shutdown_tx.lock() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(());
            }
        }
    }

    /// Generate a 256-bit cryptographically secure stream token and register it
    pub async fn generate_stream_url(&self, torrent_id: &str, file_idx: u32) -> String {
        let mut token_bytes = [0u8; 32];
        rand::fill(&mut token_bytes);
        let token_hex = hex_encode(&token_bytes);

        let filename = self.state.torrent_engine.get_file_name(torrent_id, file_idx).await;

        let key = format!("{}/{}", torrent_id, file_idx);
        {
            let mut tokens = self.state.stream_tokens.write().await;
            tokens.insert(key, StreamRegistration {
                token: token_hex.clone(),
                filename,
            });
        }

        format!("http://127.0.0.1:{}/stream/{}/{}?token={}", self.port, torrent_id, file_idx, token_hex)
    }

    /// Register custom subtitle text for a stream by torrent ID and file index
    pub async fn register_subtitles(&self, torrent_id: &str, file_idx: u32, srt_content: &str) {
        let key = format!("{}/{}", torrent_id, file_idx);
        let vtt = convert_srt_to_vtt(srt_content);
        let mut map = self.state.custom_subtitles.write().await;
        map.insert(key, vtt);
    }

    /// Register custom subtitle text by stream token or route key
    pub async fn register_subtitles_by_token(&self, token_or_key: &str, srt_content: &str) {
        let vtt = convert_srt_to_vtt(srt_content);
        let mut map = self.state.custom_subtitles.write().await;
        map.insert(token_or_key.to_string(), vtt.clone());
        let tokens = self.state.stream_tokens.read().await;
        for (key, reg) in tokens.iter() {
            if reg.token == token_or_key {
                map.insert(key.clone(), vtt.clone());
            }
        }
    }

    pub fn shutdown(self) {
        self.stop();
    }
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

fn is_allowed_origin(origin: &str) -> bool {
    if origin == "omni://player" {
        return true;
    }
    for prefix in ["http://127.0.0.1", "http://localhost"] {
        if let Some(rest) = origin.strip_prefix(prefix) {
            if rest.is_empty() {
                return true;
            }
            if let Some(port_str) = rest.strip_prefix(':') {
                if !port_str.is_empty()
                    && port_str.bytes().all(|b| b.is_ascii_digit())
                    && port_str.parse::<u16>().is_ok()
                {
                    return true;
                }
            }
        }
    }
    false
}

fn apply_cors_headers(
    mut builder: axum::http::response::Builder,
    validated_origin: Option<&str>,
) -> axum::http::response::Builder {
    if let Some(orig) = validated_origin {
        if let Ok(hdr) = HeaderValue::from_str(orig) {
            builder = builder
                .header("Access-Control-Allow-Origin", hdr)
                .header("Vary", "Origin");
        }
    }
    builder
}

/// Request validation: Host check, strict Origin check, and constant-time token check
async fn validate_request(
    headers: &HeaderMap,
    provided_token: Option<&str>,
    port: u16,
    expected_token: Option<&str>,
) -> Result<Option<String>, (StatusCode, &'static str)> {
    // 1. Strict Host check: Host must be 127.0.0.1:<port> or localhost:<port>
    let expected_host = format!("127.0.0.1:{}", port);
    let expected_localhost = format!("localhost:{}", port);
    if let Some(host_val) = headers.get(HOST).and_then(|v| v.to_str().ok()) {
        if host_val != expected_host && host_val != expected_localhost {
            return Err((StatusCode::FORBIDDEN, "Invalid Host header"));
        }
    } else {
        return Err((StatusCode::BAD_REQUEST, "Missing Host header"));
    }

    // 2. Origin check: reject opaque ("null"), malformed, or external web origins
    let validated_origin = if let Some(origin_raw) = headers.get(ORIGIN) {
        let origin_val = origin_raw
            .to_str()
            .map_err(|_| (StatusCode::FORBIDDEN, "Invalid Origin header"))?;
        if !is_allowed_origin(origin_val) {
            return Err((StatusCode::FORBIDDEN, "Cross-origin request rejected"));
        }
        Some(origin_val.to_string())
    } else {
        None
    };

    // 3. Constant-time token comparison
    let token = match provided_token {
        Some(t) => t,
        None => return Err((StatusCode::UNAUTHORIZED, "Missing stream token")),
    };

    if let Some(expected) = expected_token {
        if !constant_time_eq(token, expected) {
            return Err((StatusCode::FORBIDDEN, "Invalid stream token"));
        }
    } else {
        return Err((StatusCode::FORBIDDEN, "Stream token not registered"));
    }

    Ok(validated_origin)
}

/// HTTP 206 Partial Content Range Stream Handler
async fn handle_stream(
    State(state): State<StreamServerState>,
    Path((torrent_id, file_idx)): Path<(String, u32)>,
    req: Request,
) -> Response {
    let key = format!("{}/{}", torrent_id, file_idx);
    let expected_reg = {
        let tokens = state.stream_tokens.read().await;
        tokens.get(&key).cloned()
    };

    let provided_token = req.uri().query().and_then(|q| {
        for part in q.split('&') {
            if let Some((k, v)) = part.split_once('=') {
                if k == "token" {
                    return Some(v);
                }
            }
        }
        None
    });

    let validated_origin = match validate_request(
        req.headers(),
        provided_token,
        state.port,
        expected_reg.as_ref().map(|r| r.token.as_str()),
    )
    .await
    {
        Ok(origin) => origin,
        Err((status, msg)) => return (status, msg).into_response(),
    };

    // Open sequential streaming reader for the target file
    let stream_res = state.torrent_engine.open_stream(&torrent_id, file_idx).await;
    let mut file_stream = match stream_res {
        Ok(s) => s,
        Err(e) => {
            return (StatusCode::NOT_FOUND, format!("Torrent stream unavailable: {e}")).into_response();
        }
    };

    let total_len = file_stream.file_len;

    // Detect MIME type based on actual filename extension
    let filename_for_mime = if !file_stream.filename.is_empty() {
        file_stream.filename.clone()
    } else {
        expected_reg.as_ref().and_then(|r| r.filename.clone()).unwrap_or_default()
    };
    let lower_filename = filename_for_mime.to_ascii_lowercase();

    let mime_type = if lower_filename.ends_with(".mp4") || lower_filename.ends_with(".m4v") {
        "video/mp4"
    } else if lower_filename.ends_with(".mkv") {
        "video/x-matroska"
    } else if lower_filename.ends_with(".webm") {
        "video/webm"
    } else if lower_filename.ends_with(".mp3") {
        "audio/mpeg"
    } else if lower_filename.ends_with(".ogg") || lower_filename.ends_with(".ogv") {
        "audio/ogg"
    } else if lower_filename.ends_with(".wav") {
        "audio/wav"
    } else if lower_filename.ends_with(".flac") {
        "audio/flac"
    } else if lower_filename.ends_with(".aac") {
        "audio/aac"
    } else if lower_filename.ends_with(".m4a") {
        "audio/mp4"
    } else {
        "application/octet-stream"
    };

    // Parse Range header if present
    let range_header = req.headers().get(RANGE).and_then(|v| v.to_str().ok());

    let (start_byte, end_byte, is_range) = if let Some(range_str) = range_header {
        if total_len == 0 {
            return (StatusCode::RANGE_NOT_SATISFIABLE, [
                (CONTENT_RANGE, "bytes */0".to_string()),
            ]).into_response();
        }
        if let Some(spec) = range_str.strip_prefix("bytes=") {
            let parts: Vec<&str> = spec.splitn(2, '-').collect();
            if parts.len() == 2 {
                if parts[0].is_empty() && !parts[1].is_empty() {
                    // Suffix range: bytes=-suffix (e.g. -4194304 for tail moov)
                    if let Ok(suffix) = parts[1].parse::<u64>() {
                        let start = total_len.saturating_sub(suffix);
                        (start, total_len.saturating_sub(1), true)
                    } else {
                        return (StatusCode::RANGE_NOT_SATISFIABLE, [
                            (CONTENT_RANGE, format!("bytes */{}", total_len)),
                        ]).into_response();
                    }
                } else if !parts[0].is_empty() && parts[1].is_empty() {
                    // Open range: bytes=start-
                    if let Ok(start) = parts[0].parse::<u64>() {
                        if start >= total_len && total_len > 0 {
                            return (StatusCode::RANGE_NOT_SATISFIABLE, [
                                (CONTENT_RANGE, format!("bytes */{}", total_len)),
                            ]).into_response();
                        }
                        (start, total_len.saturating_sub(1), true)
                    } else {
                        return (StatusCode::RANGE_NOT_SATISFIABLE, [
                            (CONTENT_RANGE, format!("bytes */{}", total_len)),
                        ]).into_response();
                    }
                } else if !parts[0].is_empty() && !parts[1].is_empty() {
                    // Closed range: bytes=start-end
                    if let (Ok(start), Ok(end)) = (parts[0].parse::<u64>(), parts[1].parse::<u64>()) {
                        if start > end || (start >= total_len && total_len > 0) {
                            return (StatusCode::RANGE_NOT_SATISFIABLE, [
                                (CONTENT_RANGE, format!("bytes */{}", total_len)),
                            ]).into_response();
                        }
                        let clamped_end = end.min(total_len.saturating_sub(1));
                        (start, clamped_end, true)
                    } else {
                        return (StatusCode::RANGE_NOT_SATISFIABLE, [
                            (CONTENT_RANGE, format!("bytes */{}", total_len)),
                        ]).into_response();
                    }
                } else {
                    return (StatusCode::RANGE_NOT_SATISFIABLE, [
                        (CONTENT_RANGE, format!("bytes */{}", total_len)),
                    ]).into_response();
                }
            } else {
                return (StatusCode::RANGE_NOT_SATISFIABLE, [
                    (CONTENT_RANGE, format!("bytes */{}", total_len)),
                ]).into_response();
            }
        } else {
            return (StatusCode::RANGE_NOT_SATISFIABLE, [
                (CONTENT_RANGE, format!("bytes */{}", total_len)),
            ]).into_response();
        }
    } else {
        (0, total_len.saturating_sub(1), false)
    };

    let requested_len = if total_len > 0 {
        end_byte.saturating_sub(start_byte) + 1
    } else {
        0
    };

    // Clamp single response chunk to max 8 MiB for bounded memory
    let to_read = (requested_len.min(MAX_STREAM_CHUNK_BYTES)) as usize;

    // Seek file_stream to start_byte
    if let Err(e) = file_stream.seek(SeekFrom::Start(start_byte)).await {
        return (StatusCode::INTERNAL_SERVER_ERROR, format!("Seek failed: {e}")).into_response();
    }

    let mut buffer = vec![0u8; to_read];
    let mut total_read = 0;
    while total_read < buffer.len() {
        match file_stream.read(&mut buffer[total_read..]).await {
            Ok(0) => break,
            Ok(n) => total_read += n,
            Err(e) => {
                return (StatusCode::INTERNAL_SERVER_ERROR, format!("Read failed: {e}")).into_response();
            }
        }
    }
    buffer.truncate(total_read);

    let actual_len = buffer.len();
    let effective_end = if actual_len > 0 {
        start_byte + actual_len as u64 - 1
    } else {
        start_byte
    };

    let body = Body::from(buffer);

    let mut builder = Response::builder()
        .header(ACCEPT_RANGES, "bytes")
        .header(CONTENT_TYPE, mime_type)
        .header(CONTENT_LENGTH, actual_len.to_string())
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "sandbox");

    if is_range {
        let content_range = format!("bytes {}-{}/{}", start_byte, effective_end, total_len);
        builder = builder
            .status(StatusCode::PARTIAL_CONTENT)
            .header(CONTENT_RANGE, content_range);
    } else {
        builder = builder.status(StatusCode::OK);
    }

    builder = apply_cors_headers(builder, validated_origin.as_deref());
    builder.body(body).unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

/// WebVTT Subtitle Endpoint
async fn handle_subtitles(
    State(state): State<StreamServerState>,
    Path((torrent_id, file_idx)): Path<(String, u32)>,
    req: Request,
) -> Response {
    let key = format!("{}/{}", torrent_id, file_idx);
    let expected_reg = {
        let tokens = state.stream_tokens.read().await;
        tokens.get(&key).cloned()
    };

    let provided_token = req.uri().query().and_then(|q| {
        for part in q.split('&') {
            if let Some((k, v)) = part.split_once('=') {
                if k == "token" {
                    return Some(v);
                }
            }
        }
        None
    });

    let validated_origin = match validate_request(
        req.headers(),
        provided_token,
        state.port,
        expected_reg.as_ref().map(|r| r.token.as_str()),
    )
    .await
    {
        Ok(origin) => origin,
        Err((status, msg)) => return (status, msg).into_response(),
    };

    let subtitles = {
        let subs = state.custom_subtitles.read().await;
        subs.get(&key)
            .or_else(|| provided_token.and_then(|t| subs.get(t)))
            .cloned()
            .unwrap_or_else(|| "WEBVTT\n\n".to_string())
    };

    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(CONTENT_TYPE, "text/vtt; charset=utf-8")
        .header(CONTENT_LENGTH, subtitles.len().to_string())
        .header("X-Content-Type-Options", "nosniff");
    builder = apply_cors_headers(builder, validated_origin.as_deref());
    builder
        .body(Body::from(subtitles))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}
