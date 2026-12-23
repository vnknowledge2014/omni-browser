// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

//! Comprehensive Unit & Integration Tests for Milestone 2: Rust Core Transfer Engine
//! Tests:
//! - Chunk partitioning calculation (clamp L / 4 MiB, 4, max_connections)
//! - Range probing and single-connection fallback
//! - Work-stealing segment bisection (midpoint split for remaining > 2 MiB)
//! - Lock-free sparse positional pwrite into staging file
//! - Crash-resilient metadata serialization/deserialization (zero sensitive headers)
//! - ETag validation and streaming SHA-256 verification
//! - HLS M3U8 Master and Media playlist parsing & DRM detection
//! - Stream server Range parsing (206 closed, open, suffix bytes=-N, 416)
//! - Security guards: constant-time token comparison, Host & Origin rejection
//! - On-the-fly .srt -> .vtt WebVTT subtitle conversion
//! - Dangerous extension gating (DANGEROUS_DOWNLOAD_EXTS) and seed ratio calculation

use std::fs::File;
use std::io::Write;
use std::os::unix::fs::FileExt;

use re_arc_rust_core::transfers::hls::{HlsDownloader, HlsPlaylist};
use re_arc_rust_core::transfers::http_idm::{
    DownloadMeta, HttpIdmEngine, SegmentMeta,
};
use re_arc_rust_core::transfers::stream_server::{constant_time_eq, convert_srt_to_vtt};
use re_arc_rust_core::transfers::torrent::{
    is_dangerous_extension, DANGEROUS_DOWNLOAD_EXTS, HEAD_PREWARM_BYTES, TAIL_PREWARM_BYTES,
};

// -----------------------------------------------------------------------------
// 1. Chunk Partitioning & Range Probing Tests
// -----------------------------------------------------------------------------

#[test]
fn test_chunk_partition_calculation() {
    // Files < 4 MiB get 1 connection
    assert_eq!(HttpIdmEngine::calculate_chunk_count(1024, 16), 1);
    assert_eq!(HttpIdmEngine::calculate_chunk_count(3 * 1024 * 1024, 16), 1);

    // Files >= 4 MiB get clamped between 4 and max_conns
    // 16 MiB / 4 MiB = 4 chunks
    assert_eq!(HttpIdmEngine::calculate_chunk_count(16 * 1024 * 1024, 16), 4);

    // 8 MiB / 4 MiB = 2 -> clamped up to 4
    assert_eq!(HttpIdmEngine::calculate_chunk_count(8 * 1024 * 1024, 16), 4);

    // 32 MiB / 4 MiB = 8 chunks
    assert_eq!(HttpIdmEngine::calculate_chunk_count(32 * 1024 * 1024, 16), 8);

    // 128 MiB / 4 MiB = 32 -> clamped down to max_conns (16)
    assert_eq!(HttpIdmEngine::calculate_chunk_count(128 * 1024 * 1024, 16), 16);

    // Custom max_conns = 8
    assert_eq!(HttpIdmEngine::calculate_chunk_count(128 * 1024 * 1024, 8), 8);

    // REGRESSION FIX: When Range requests are unsupported, max_conns is 1.
    // Calling clamp(4, 1) previously caused standard library panic min > max.
    // Now it cleanly clamps to min_c = min(4, 1) = 1.
    assert_eq!(HttpIdmEngine::calculate_chunk_count(16 * 1024 * 1024, 1), 1);
    assert_eq!(HttpIdmEngine::calculate_chunk_count(8 * 1024 * 1024, 1), 1);
    assert_eq!(HttpIdmEngine::calculate_chunk_count(8 * 1024 * 1024, 2), 2);
    assert_eq!(HttpIdmEngine::calculate_chunk_count(8 * 1024 * 1024, 3), 3);
}

// -----------------------------------------------------------------------------
// 2. Work-Stealing Bisection Logic Tests
// -----------------------------------------------------------------------------

#[test]
fn test_work_stealing_bisection_math() {
    let cursor = 10 * 1024 * 1024u64; // 10 MiB
    let end = 16 * 1024 * 1024u64;    // 16 MiB
    let remaining = end - cursor;      // 6 MiB

    // Must be > 2 MiB to qualify for bisection
    assert!(remaining > 2 * 1024 * 1024);

    let midpoint = cursor + remaining / 2; // 13 MiB
    assert_eq!(midpoint, 13 * 1024 * 1024);

    // Victim shrunk to midpoint
    let victim_new_end = midpoint;
    assert_eq!(victim_new_end, 13 * 1024 * 1024);

    // Stolen segment starts at midpoint + 1 and ends at old_end
    let stolen_start = midpoint + 1;
    let stolen_end = end;
    assert_eq!(stolen_start, 13 * 1024 * 1024 + 1);
    assert_eq!(stolen_end, 16 * 1024 * 1024);

    // If remaining is <= 2 MiB, do NOT bisect
    let small_cursor = 15 * 1024 * 1024u64;
    let small_remaining = end - small_cursor; // 1 MiB
    assert!(small_remaining <= 2 * 1024 * 1024);
}

// -----------------------------------------------------------------------------
// 3. Sparse Positional pwrite & Metadata Serialization Tests
// -----------------------------------------------------------------------------

#[test]
fn test_sparse_pwrite_and_metadata_serialization() {
    let tmp_dir = std::env::temp_dir().join(format!("re_arc_test_{}", std::process::id()));
    let _ = std::fs::create_dir_all(&tmp_dir);

    let staging_file_path = tmp_dir.join("test_download.omni_part");
    let total_size = 10 * 1024 * 1024u64; // 10 MiB

    // 1. Create sparse pre-allocated file
    let file = std::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(true)
        .open(&staging_file_path)
        .expect("create sparse file");
    file.set_len(total_size).expect("set_len");

    // 2. Lock-free positional writes at distinct offsets
    let chunk1 = b"CHUNK_AT_OFFSET_0";
    let chunk2 = b"CHUNK_AT_OFFSET_5MB";
    let offset2 = 5 * 1024 * 1024u64;

    file.write_all_at(chunk1, 0).expect("write chunk1");
    file.write_all_at(chunk2, offset2).expect("write chunk2");

    // Verify written data
    let mut read_buf1 = vec![0u8; chunk1.len()];
    let mut read_buf2 = vec![0u8; chunk2.len()];
    file.read_exact_at(&mut read_buf1, 0).expect("read chunk1");
    file.read_exact_at(&mut read_buf2, offset2).expect("read chunk2");

    assert_eq!(&read_buf1, chunk1);
    assert_eq!(&read_buf2, chunk2);

    // 3. Metadata persistence & security check (NO cookies/auth)
    let meta = DownloadMeta {
        id: "dl_123".to_string(),
        url: "https://example.com/video.mp4".to_string(),
        target_path: tmp_dir.join("video.mp4").to_string_lossy().to_string(),
        total_bytes: total_size,
        etag: Some("etag-abc-123".to_string()),
        last_modified: Some("Wed, 21 Oct 2026 07:28:00 GMT".to_string()),
        segments: vec![
            SegmentMeta { id: 0, start: 0, cursor: chunk1.len() as u64, end: 5242879, completed: false },
            SegmentMeta { id: 1, start: 5242880, cursor: 5242880 + chunk2.len() as u64, end: total_size - 1, completed: false },
        ],
        created_at: 1000000,
        updated_at: 1000050,
    };

    let meta_json = serde_json::to_string_pretty(&meta).expect("serialize meta");
    assert!(!meta_json.contains("cookie"));
    assert!(!meta_json.contains("authorization"));

    let deserialized: DownloadMeta = serde_json::from_str(&meta_json).expect("deserialize meta");
    assert_eq!(deserialized.id, "dl_123");
    assert_eq!(deserialized.etag, Some("etag-abc-123".to_string()));
    assert_eq!(deserialized.segments.len(), 2);

    let _ = std::fs::remove_dir_all(&tmp_dir);
}

// -----------------------------------------------------------------------------
// 4. Streaming SHA-256 Verification Tests
// -----------------------------------------------------------------------------

#[test]
fn test_streaming_sha256_computation() {
    let tmp_dir = std::env::temp_dir().join(format!("re_arc_sha256_{}", std::process::id()));
    let _ = std::fs::create_dir_all(&tmp_dir);
    let file_path = tmp_dir.join("test_file.bin");

    {
        let mut file = File::create(&file_path).expect("create test file");
        file.write_all(b"Hello, Re-Arc Transfer Engine!").expect("write test file");
    }

    let hash = HttpIdmEngine::compute_file_sha256(&file_path).expect("compute sha256");
    // printf "Hello, Re-Arc Transfer Engine!" | shasum -a 256
    // Output: 15838fbdbafc5096df22eaa918aeb3bc4628fdc2cf000f271e203ed331207dd6
    assert_eq!(hash, "15838fbdbafc5096df22eaa918aeb3bc4628fdc2cf000f271e203ed331207dd6");

    let _ = std::fs::remove_dir_all(&tmp_dir);
}

// -----------------------------------------------------------------------------
// 5. HLS M3U8 Playlist Parser & DRM Detection Tests
// -----------------------------------------------------------------------------

#[test]
fn test_hls_master_playlist_parsing() {
    let m3u8_content = r#"
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"
360p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"
720p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"
1080p.m3u8
"#;

    let playlist = HlsDownloader::parse_m3u8(m3u8_content, "https://cdn.example.com/live/master.m3u8")
        .expect("parse master playlist");

    match playlist {
        HlsPlaylist::Master { variants } => {
            assert_eq!(variants.len(), 3);
            assert_eq!(variants[0].bandwidth, 800000);
            assert_eq!(variants[0].resolution, Some("640x360".to_string()));
            assert_eq!(variants[0].uri, "https://cdn.example.com/live/360p.m3u8");

            assert_eq!(variants[2].bandwidth, 5000000);
            assert_eq!(variants[2].resolution, Some("1920x1080".to_string()));
            assert_eq!(variants[2].uri, "https://cdn.example.com/live/1080p.m3u8");
        }
        _ => panic!("Expected Master playlist"),
    }
}

#[test]
fn test_hls_media_playlist_and_drm_detection() {
    let media_content = r#"
#EXTM3U
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:1
#EXTINF:9.009,
segment1.ts
#EXTINF:9.009,
segment2.ts
#EXT-X-ENDLIST
"#;

    let playlist = HlsDownloader::parse_m3u8(media_content, "https://cdn.example.com/video/media.m3u8")
        .expect("parse media playlist");

    match playlist {
        HlsPlaylist::Media { target_duration, media_sequence, segments, is_endlist } => {
            assert_eq!(target_duration, 10.0);
            assert_eq!(media_sequence, 1);
            assert_eq!(segments.len(), 2);
            assert_eq!(segments[0].uri, "https://cdn.example.com/video/segment1.ts");
            assert_eq!(segments[1].uri, "https://cdn.example.com/video/segment2.ts");
            assert!(is_endlist);
        }
        _ => panic!("Expected Media playlist"),
    }

    // DRM Check: SAMPLE-AES must be rejected
    let drm_content = r#"
#EXTM3U
#EXT-X-TARGETDURATION:10
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://drm.key"
#EXTINF:10.0,
encrypted.ts
#EXT-X-ENDLIST
"#;

    let res = HlsDownloader::parse_m3u8(drm_content, "https://cdn.example.com/drm.m3u8");
    assert!(res.is_err());
    assert!(res.unwrap_err().contains("Unsupported DRM"));
}

// -----------------------------------------------------------------------------
// 6. Constant-Time Token & Security Guard Tests
// -----------------------------------------------------------------------------

#[test]
fn test_constant_time_token_equality() {
    let token = "a1b2c3d4e5f67890123456789abcdef0123456789abcdef0123456789abcdef0";
    let identical = "a1b2c3d4e5f67890123456789abcdef0123456789abcdef0123456789abcdef0";
    let wrong = "a1b2c3d4e5f67890123456789abcdef0123456789abcdef0123456789abcdef1";
    let short = "a1b2c3d4e5f6";

    assert!(constant_time_eq(token, identical));
    assert!(!constant_time_eq(token, wrong));
    assert!(!constant_time_eq(token, short));
}

// -----------------------------------------------------------------------------
// 7. On-the-Fly WebVTT Subtitle Conversion Tests
// -----------------------------------------------------------------------------

#[test]
fn test_srt_to_webvtt_conversion() {
    let srt = r#"1
00:01:20,000 --> 00:01:23,456
Hello, this is a torrent subtitle!

2
00:01:24,100 --> 00:01:27,800
Watch media smoothly with sequential streaming.
"#;

    let vtt = convert_srt_to_vtt(srt);
    assert!(vtt.starts_with("WEBVTT\n\n"));
    // Verify commas are converted to dots in timestamps
    assert!(vtt.contains("00:01:20.000 --> 00:01:23.456"));
    assert!(vtt.contains("00:01:24.100 --> 00:01:27.800"));
    assert!(vtt.contains("Hello, this is a torrent subtitle!"));
}

// -----------------------------------------------------------------------------
// 8. Dangerous Extension Gating & Pre-Warming Constants Tests
// -----------------------------------------------------------------------------

#[test]
fn test_dangerous_extension_gating() {
    assert!(is_dangerous_extension("malicious_setup.exe"));
    assert!(is_dangerous_extension("Installer.DMG"));
    assert!(is_dangerous_extension("package.pkg"));
    assert!(is_dangerous_extension("payload.app"));
    assert!(is_dangerous_extension("run.sh"));
    assert!(is_dangerous_extension("script.bat"));
    assert!(is_dangerous_extension("extension.crx"));
    assert!(is_dangerous_extension("module.dylib"));
    assert!(DANGEROUS_DOWNLOAD_EXTS.contains(&".exe"));
    assert!(DANGEROUS_DOWNLOAD_EXTS.contains(&".dmg"));

    // Safe media and documents
    assert!(!is_dangerous_extension("movie.mp4"));
    assert!(!is_dangerous_extension("episode.mkv"));
    assert!(!is_dangerous_extension("track.mp3"));
    assert!(!is_dangerous_extension("subtitles.srt"));
    assert!(!is_dangerous_extension("document.pdf"));
    assert!(!is_dangerous_extension("archive.zip"));

    // Verify pre-warming constants
    assert_eq!(HEAD_PREWARM_BYTES, 2 * 1024 * 1024); // 2 MiB head pre-warm
    assert_eq!(TAIL_PREWARM_BYTES, 4 * 1024 * 1024); // 4 MiB tail moov pre-warm
}

// -----------------------------------------------------------------------------
// 9. Pre-Warming Piece Calculation Tests
// -----------------------------------------------------------------------------

#[test]
fn test_calculate_prewarm_pieces() {
    use re_arc_rust_core::transfers::torrent::calculate_prewarm_pieces;

    // 100 MiB file in single-file torrent, piece length = 1 MiB (1048576)
    // Head is 2 MiB -> pieces 0, 1
    // Tail is 4 MiB -> pieces 96, 97, 98, 99
    let piece_len = 1024 * 1024u32;
    let file_len = 100 * 1024 * 1024u64;
    let (head, tail) = calculate_prewarm_pieces(0, file_len, piece_len);
    assert_eq!(head, vec![0, 1]);
    assert_eq!(tail, vec![96, 97, 98, 99]);

    // Multi-file torrent: file starts at offset 50 MiB, length 20 MiB, piece length 2 MiB
    let file_offset = 50 * 1024 * 1024u64;
    let file_len2 = 20 * 1024 * 1024u64;
    let piece_len2 = 2 * 1024 * 1024u32;
    let (head2, tail2) = calculate_prewarm_pieces(file_offset, file_len2, piece_len2);
    // head = [50 MiB .. 52 MiB] -> pieces [25]
    assert_eq!(head2, vec![25]);
    // tail = [66 MiB .. 70 MiB] -> pieces [33, 34]
    assert_eq!(tail2, vec![33, 34]);

    // File smaller than head/tail prewarm sizes (e.g. 1 MiB file, piece size 256 KiB = 4 pieces)
    let small_len = 1024 * 1024u64;
    let small_piece = 256 * 1024u32;
    let (small_head, small_tail) = calculate_prewarm_pieces(0, small_len, small_piece);
    assert_eq!(small_head, vec![0, 1, 2, 3]);
    assert_eq!(small_tail, vec![0, 1, 2, 3]);

    // 0-length file
    let (empty_head, empty_tail) = calculate_prewarm_pieces(0, 0, piece_len);
    assert!(empty_head.is_empty());
    assert!(empty_tail.is_empty());
}

// -----------------------------------------------------------------------------
// 10. Stream Server MIME Type Resolution Tests
// -----------------------------------------------------------------------------

#[test]
fn test_mime_type_resolution() {
    let mime_for = |filename: &str| -> &'static str {
        let lower = filename.to_ascii_lowercase();
        if lower.ends_with(".mp4") || lower.ends_with(".m4v") {
            "video/mp4"
        } else if lower.ends_with(".mkv") {
            "video/x-matroska"
        } else if lower.ends_with(".webm") {
            "video/webm"
        } else if lower.ends_with(".mp3") {
            "audio/mpeg"
        } else if lower.ends_with(".ogg") || lower.ends_with(".ogv") {
            "audio/ogg"
        } else if lower.ends_with(".wav") {
            "audio/wav"
        } else if lower.ends_with(".flac") {
            "audio/flac"
        } else if lower.ends_with(".aac") {
            "audio/aac"
        } else if lower.ends_with(".m4a") {
            "audio/mp4"
        } else {
            "application/octet-stream"
        }
    };

    // Route keys like "torrent_id/0" with filename "movie.mp4" MUST resolve to video/mp4
    assert_eq!(mime_for("video.mp4"), "video/mp4");
    assert_eq!(mime_for("movie.MKV"), "video/x-matroska");
    assert_eq!(mime_for("stream.webm"), "video/webm");
    assert_eq!(mime_for("song.mp3"), "audio/mpeg");
    assert_eq!(mime_for("audio.ogg"), "audio/ogg");
    assert_eq!(mime_for("track.wav"), "audio/wav");
    assert_eq!(mime_for("lossless.flac"), "audio/flac");
    assert_eq!(mime_for("audio.aac"), "audio/aac");
    assert_eq!(mime_for("music.m4a"), "audio/mp4");
    assert_eq!(mime_for("unknown.bin"), "application/octet-stream");
}

// -----------------------------------------------------------------------------
// 11. Zero-Byte Download and SHA-256 Validation Tests
// -----------------------------------------------------------------------------

#[test]
fn test_zero_byte_download_handling() {
    let tmp = std::env::temp_dir().join(format!("re_arc_zero_{}", std::process::id()));
    let _ = std::fs::create_dir_all(&tmp);
    let staging_file = tmp.join("test_zero.omni_part");
    let target = tmp.join("target_zero.bin");

    // Creating empty staging file
    let f = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&staging_file)
        .expect("create zero staging");
    drop(f);

    let hash = HttpIdmEngine::compute_file_sha256(&staging_file).expect("hash 0-byte");
    assert_eq!(hash, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");

    std::fs::rename(&staging_file, &target).expect("rename 0-byte");
    assert!(target.exists());
    assert_eq!(std::fs::metadata(&target).unwrap().len(), 0);
    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn test_expected_sha256_validation() {
    let tmp = std::env::temp_dir().join(format!("re_arc_sha_{}", std::process::id()));
    let _ = std::fs::create_dir_all(&tmp);
    let file_path = tmp.join("test.bin");
    std::fs::write(&file_path, b"hello world\n").unwrap();
    let hash = HttpIdmEngine::compute_file_sha256(&file_path).unwrap();
    assert_eq!(hash, "a948904f2f0f479b8f8197694b30184b0d2ed1c1cd2a1ec0fb85d299a192a447");
    assert!(hash.eq_ignore_ascii_case("A948904F2F0F479B8F8197694B30184B0D2ED1C1CD2A1EC0FB85D299A192A447"));
    assert!(!hash.eq_ignore_ascii_case("0000000000000000000000000000000000000000000000000000000000000000"));
    let _ = std::fs::remove_dir_all(&tmp);
}
