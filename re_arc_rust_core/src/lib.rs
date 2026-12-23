// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

//! `re_arc_rust_core`: High-performance native computation and memory-safe engine for Re-Arc Browser.
//! Provides Brave adblocking, SIMD fuzzy matching (nucleo), LZ4 tab compression,
//! macOS Mach kernel memory sensing, and cryptographic zeroization.
//! Exports dual bindings: Node-API addon (`.node`) and C/C++ FFI (`.a` / `.dylib`).

// Enforce System allocator to guarantee 100% interoperability with C++ AddressSanitizer/UBSan
#[global_allocator]
static GLOBAL_ALLOC: std::alloc::System = std::alloc::System;

pub mod adblock;
pub mod compress;
pub mod crypto;
pub mod ffi;
pub mod fuzzy;
#[cfg(feature = "napi-addon")]
pub mod napi_bindings;
pub mod system;
pub mod transfers;

// Re-export key types for ergonomics
pub use adblock::{AdblockEngine, CosmeticResourcesResult, NetworkCheckResult};
pub use compress::{
    lz4_compress_bound, lz4_compress_prepend_size, lz4_compress_raw, lz4_decompress_prepend_size,
    lz4_decompress_raw,
};
pub use crypto::{zeroize_buffer, zeroize_raw, SecureBuffer};
pub use ffi::ReArcStatus;
pub use fuzzy::{FuzzyCandidateMatch, FuzzyMatchResult, FuzzyMatcher};
pub use system::{get_ram_stats, RamStats};
