// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_RUST_RE_ARC_RUST_CORE_H_
#define BRAVE_COMPONENTS_ARC_RUST_RE_ARC_RUST_CORE_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Status and error codes returned by Re-Arc Rust Core FFI functions.
 */
typedef enum ReArcStatus {
  RE_ARC_OK = 0,
  RE_ARC_ERR_NULL_PTR = -1,
  RE_ARC_ERR_INVALID_UTF8 = -2,
  RE_ARC_ERR_BUFFER_TOO_SMALL = -3,
  RE_ARC_ERR_DECOMPRESS_FAILED = -4,
  RE_ARC_ERR_ENGINE_INIT_FAILED = -5,
  RE_ARC_ERR_PANIC = -6,
  RE_ARC_ERR_UNKNOWN = -99
} ReArcStatus;

/**
 * @brief Real-time macOS Mach kernel RAM telemetry and memory pressure.
 */
typedef struct ReArcRamInfo {
  uint64_t physical_footprint_bytes;  ///< macOS Activity Monitor physical memory footprint
  uint64_t resident_size_bytes;       ///< Resident set size (RSS)
  uint64_t compressed_bytes;          ///< Bytes compressed by macOS kernel compressor
  uint64_t virtual_size_bytes;        ///< Total virtual memory allocated
  uint32_t memory_pressure_level;     ///< 0/1 = Normal, 2 = Warning, 4 = Critical
  uint32_t reserved_padding;          ///< 64-bit alignment padding
} ReArcRamInfo;

// ============================================================================
// 1. Adblock Engine (Brave Shields Rust Core)
// ============================================================================

/**
 * @brief Initializes an adblock engine from an array of ABP/uBlock filter rules.
 * @param rules Array of null-terminated UTF-8 rule strings.
 * @param num_rules Number of rules in the array.
 * @param out_engine Output pointer receiving the opaque engine handle.
 * @return RE_ARC_OK on success, negative ReArcStatus on error.
 */
int32_t re_arc_adblock_init(const char* const* rules,
                            size_t num_rules,
                            void** out_engine);

/**
 * @brief Evaluates whether a network request URL is blocked by the filter rules.
 * @param engine Opaque engine handle returned by re_arc_adblock_init.
 * @param url Request URL to check (mandatory, null-terminated UTF-8).
 * @param source_url Initiator / origin URL (optional, can be NULL).
 * @param request_type Resource type (e.g. "script", "image", "xmlhttprequest", or NULL).
 * @param out_blocked Output pointer receiving true if blocked, false if allowed.
 * @return RE_ARC_OK on success, negative ReArcStatus on error.
 */
int32_t re_arc_adblock_check_url(void* engine,
                                 const char* url,
                                 const char* source_url,
                                 const char* request_type,
                                 bool* out_blocked);

/**
 * @brief Destroys and deallocates an adblock engine instance.
 * @param engine Engine handle to destroy (safe no-op if NULL).
 * @return RE_ARC_OK on success.
 */
int32_t re_arc_adblock_destroy(void* engine);

// ============================================================================
// 2. SIMD Fuzzy Matcher (Nucleo Core)
// ============================================================================

/**
 * @brief Performs SIMD-accelerated fuzzy matching on UTF-8 strings.
 * @param needle Query search term.
 * @param haystack Target candidate string.
 * @param matched_indices_out Pre-allocated buffer to store matched character indices (can be NULL).
 * @param max_indices Capacity of matched_indices_out buffer.
 * @param out_score Output pointer receiving match score (0 if no match, >0 if matched).
 * @return RE_ARC_OK on success, negative ReArcStatus on error.
 */
int32_t re_arc_fuzzy_match(const char* needle,
                           const char* haystack,
                           uint32_t* matched_indices_out,
                           uint32_t max_indices,
                           int32_t* out_score);

// ============================================================================
// 3. Fast Tab Compression (LZ4)
// ============================================================================

/**
 * @brief Calculates worst-case buffer capacity required for LZ4 compression.
 * @param src_len Input buffer length in bytes.
 * @return Upper bound on compressed size in bytes.
 */
size_t re_arc_lz4_compress_bound(size_t src_len);

/**
 * @brief Compresses a memory buffer using LZ4 block compression.
 * @param src Pointer to input data.
 * @param src_len Length of input data in bytes.
 * @param dst Pre-allocated destination buffer.
 * @param dst_cap Capacity of destination buffer in bytes.
 * @param out_len Output pointer receiving the compressed size in bytes.
 * @return RE_ARC_OK on success, RE_ARC_ERR_BUFFER_TOO_SMALL if dst_cap is insufficient.
 */
int32_t re_arc_lz4_compress(const uint8_t* src,
                            size_t src_len,
                            uint8_t* dst,
                            size_t dst_cap,
                            int32_t* out_len);

/**
 * @brief Decompresses an LZ4 compressed block into uncompressed data.
 * @param src Pointer to compressed data.
 * @param src_len Length of compressed data in bytes.
 * @param dst Pre-allocated destination buffer.
 * @param dst_cap Capacity of destination buffer in bytes.
 * @param out_len Output pointer receiving the decompressed size in bytes.
 * @return RE_ARC_OK on success, negative ReArcStatus on failure.
 */
int32_t re_arc_lz4_decompress(const uint8_t* src,
                              size_t src_len,
                              uint8_t* dst,
                              size_t dst_cap,
                              int32_t* out_len);

// ============================================================================
// 4. macOS Mach Kernel RAM Sensing
// ============================================================================

/**
 * @brief Retrieves real physical footprint, RSS, compressed RAM, and memory pressure.
 * @param out_info Output pointer receiving populated ReArcRamInfo struct.
 * @return RE_ARC_OK on success, negative ReArcStatus on error.
 */
int32_t re_arc_get_ram_info(ReArcRamInfo* out_info);

// ============================================================================
// 5. Cryptographic Memory Zeroization
// ============================================================================

/**
 * @brief Securely scrubs sensitive memory buffers (DRM keys, secrets) preventing DSE.
 * @param ptr Pointer to memory buffer to zero.
 * @param len Size of buffer in bytes.
 * @return RE_ARC_OK on success.
 */
int32_t re_arc_zeroize_memory(void* ptr, size_t len);

// ============================================================================
// 6. Utility Functions
// ============================================================================

/**
 * @brief Converts a ReArcStatus code into a static, human-readable error description.
 * @param error_code The status code to describe.
 * @return Pointer to a static null-terminated C string.
 */
const char* re_arc_error_string(int32_t error_code);

/**
 * @brief Frees a heap-allocated UTF-8 string returned by Re-Arc FFI functions.
 */
void re_arc_free_string(char* ptr);

// ============================================================================
// 7. Transfer Engine (BitTorrent + Loopback StreamServer + Multi-Conn IDM)
// ============================================================================

int32_t re_arc_transfer_init(const char* config_json, char** out_err);
int32_t re_arc_transfer_shutdown(void);

int32_t re_arc_torrent_inspect(const char* source,
                               char** out_json,
                               char** out_err);
int32_t re_arc_torrent_start(const char* params_json,
                             char** out_id,
                             char** out_err);
int32_t re_arc_torrent_select_files(const char* id,
                                    const uint32_t* file_indices,
                                    size_t count,
                                    char** out_err);
int32_t re_arc_torrent_stream_url(const char* id,
                                  uint32_t file_idx,
                                  char** out_url,
                                  char** out_err);
int32_t re_arc_torrent_pause(const char* id, char** out_err);
int32_t re_arc_torrent_resume(const char* id, char** out_err);
int32_t re_arc_torrent_remove(const char* id, bool delete_files, char** out_err);
int32_t re_arc_torrent_list_json(char** out_json, char** out_err);

int32_t re_arc_idm_start(const char* params_json, char** out_id, char** out_err);
int32_t re_arc_idm_pause(const char* id, char** out_err);
int32_t re_arc_idm_resume(const char* id, char** out_err);
int32_t re_arc_idm_cancel(const char* id, bool delete_files, char** out_err);

#ifdef __cplusplus
}
#endif

#endif  // BRAVE_COMPONENTS_ARC_RUST_RE_ARC_RUST_CORE_H_
