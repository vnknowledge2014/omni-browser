// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

use re_arc_rust_core::compress::{
    lz4_compress_bound, lz4_compress_prepend_size, lz4_compress_raw, lz4_decompress_prepend_size,
    lz4_decompress_raw,
};

#[test]
fn test_tab_state_roundtrip() {
    let payload = r#"{"url":"https://re-arc.browser","title":"Arc Browser Spaces","scroll":{"x":0,"y":450},"tabs":[{"id":1,"active":true}]}"#;
    let compressed = lz4_compress_prepend_size(payload.as_bytes());
    assert!(!compressed.is_empty());

    let decompressed = lz4_decompress_prepend_size(&compressed).expect("decompression succeeds");
    let restored_str = String::from_utf8(decompressed).expect("valid utf8");
    assert_eq!(restored_str, payload);
}

#[test]
fn test_compression_ratio() {
    let repetitive_dom = "<html><body>".to_string()
        + &"<div class='arc-tab'>Tab Content Payload</div>".repeat(200)
        + "</body></html>";
    let original_len = repetitive_dom.len();
    let compressed = lz4_compress_prepend_size(repetitive_dom.as_bytes());

    assert!(
        compressed.len() < original_len / 2,
        "Repetitive DOM dump should compress to less than 50% original size (got {} vs {})",
        compressed.len(),
        original_len
    );
}

#[test]
fn test_empty_and_single_byte() {
    let empty = b"";
    let comp_empty = lz4_compress_prepend_size(empty);
    let decomp_empty = lz4_decompress_prepend_size(&comp_empty).expect("decomp empty");
    assert_eq!(decomp_empty, empty);

    let single = b"x";
    let comp_single = lz4_compress_prepend_size(single);
    let decomp_single = lz4_decompress_prepend_size(&comp_single).expect("decomp single");
    assert_eq!(decomp_single, single);
}

#[test]
fn test_corrupt_data_handling() {
    let corrupt = vec![0xFF, 0xFE, 0x01, 0x02];
    let res = lz4_decompress_prepend_size(&corrupt);
    assert!(res.is_err(), "corrupt input should return Err");
}

#[test]
fn test_raw_block_buffer_overflow() {
    let src = b"Sample text to compress into raw block format!";
    let mut dst = [0u8; 2]; // Intentionally undersized
    let res = lz4_compress_raw(src, &mut dst);
    assert!(res.is_err(), "undersized destination should fail gracefully");

    let bound = lz4_compress_bound(src.len());
    let mut proper_dst = vec![0u8; bound];
    let written = lz4_compress_raw(src, &mut proper_dst).expect("compression into proper buffer");
    assert!(written > 0);

    let mut decomp_buf = vec![0u8; src.len()];
    let decomp_written = lz4_decompress_raw(&proper_dst[..written], &mut decomp_buf).expect("decomp raw");
    assert_eq!(decomp_written, src.len());
    assert_eq!(&decomp_buf[..decomp_written], src);
}
