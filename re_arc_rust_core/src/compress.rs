// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

/// Compresses arbitrary byte data with prepended size header using LZ4.
pub fn lz4_compress_prepend_size(data: &[u8]) -> Vec<u8> {
    lz4_flex::compress_prepend_size(data)
}

/// Decompresses data previously compressed with `lz4_compress_prepend_size`.
pub fn lz4_decompress_prepend_size(compressed: &[u8]) -> Result<Vec<u8>, String> {
    lz4_flex::decompress_size_prepended(compressed)
        .map_err(|e| format!("LZ4 decompression failed: {:?}", e))
}

/// Computes worst-case output buffer capacity required for raw block compression.
pub fn lz4_compress_bound(src_len: usize) -> usize {
    lz4_flex::block::get_maximum_output_size(src_len)
}

/// Compresses data directly into a pre-allocated destination buffer (block format).
/// Returns the number of bytes written to `dst`.
pub fn lz4_compress_raw(src: &[u8], dst: &mut [u8]) -> Result<usize, String> {
    lz4_flex::block::compress_into(src, dst)
        .map_err(|e| format!("LZ4 compression failed: {:?}", e))
}

/// Decompresses raw block data directly into a pre-allocated destination buffer.
/// Returns the number of bytes written to `dst`.
pub fn lz4_decompress_raw(src: &[u8], dst: &mut [u8]) -> Result<usize, String> {
    lz4_flex::block::decompress_into(src, dst)
        .map_err(|e| format!("LZ4 decompression failed: {:?}", e))
}
