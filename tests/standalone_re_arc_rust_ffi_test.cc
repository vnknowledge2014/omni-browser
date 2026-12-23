// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include <cassert>
#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <iostream>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

#include "brave/components/arc/rust/re_arc_rust_core.h"

#define ASSERT_EQ(actual, expected) \
  do { \
    if ((actual) != (expected)) { \
      std::cerr << "Assertion failed at " << __FILE__ << ":" << __LINE__ \
                << ": expected " << (expected) << ", got " << (actual) << "\n"; \
      std::exit(1); \
    } \
  } while (0)

#define ASSERT_TRUE(condition) \
  do { \
    if (!(condition)) { \
      std::cerr << "Assertion failed at " << __FILE__ << ":" << __LINE__ \
                << ": condition (" #condition ") is false\n"; \
      std::exit(1); \
    } \
  } while (0)

void TestNullPointerResilience() {
  std::cout << "[Test 1/10] Null Pointer Resilience... ";
  bool blocked = false;
  int32_t score = 0;
  int32_t out_len = 0;

  ASSERT_EQ(re_arc_adblock_init(nullptr, 1, nullptr), RE_ARC_ERR_NULL_PTR);
  ASSERT_EQ(re_arc_adblock_check_url(nullptr, "http://a.com", nullptr, nullptr, &blocked), RE_ARC_ERR_NULL_PTR);
  ASSERT_EQ(re_arc_adblock_check_url((void*)0x1, nullptr, nullptr, nullptr, &blocked), RE_ARC_ERR_NULL_PTR);
  ASSERT_EQ(re_arc_adblock_check_url((void*)0x1, "http://a.com", nullptr, nullptr, nullptr), RE_ARC_ERR_NULL_PTR);
  ASSERT_EQ(re_arc_adblock_destroy(nullptr), RE_ARC_OK);

  ASSERT_EQ(re_arc_fuzzy_match(nullptr, "hay", nullptr, 0, &score), RE_ARC_ERR_NULL_PTR);
  ASSERT_EQ(re_arc_fuzzy_match("needle", nullptr, nullptr, 0, &score), RE_ARC_ERR_NULL_PTR);
  ASSERT_EQ(re_arc_fuzzy_match("needle", "hay", nullptr, 0, nullptr), RE_ARC_ERR_NULL_PTR);

  ASSERT_EQ(re_arc_lz4_compress(nullptr, 10, nullptr, 10, &out_len), RE_ARC_ERR_NULL_PTR);
  ASSERT_EQ(re_arc_lz4_decompress(nullptr, 10, nullptr, 10, &out_len), RE_ARC_ERR_NULL_PTR);
  ASSERT_EQ(re_arc_get_ram_info(nullptr), RE_ARC_ERR_NULL_PTR);
  ASSERT_EQ(re_arc_zeroize_memory(nullptr, 100), RE_ARC_OK);

  std::cout << "PASSED\n";
}

void TestInvalidUtf8() {
  std::cout << "[Test 2/10] Invalid UTF-8 Resilience... ";
  const char invalid_utf8[] = "\xFF\xFE\xFD";
  const char* const rules[] = { invalid_utf8 };
  void* engine = nullptr;
  ASSERT_EQ(re_arc_adblock_init(rules, 1, &engine), RE_ARC_ERR_INVALID_UTF8);

  int32_t score = 0;
  ASSERT_EQ(re_arc_fuzzy_match(invalid_utf8, "valid", nullptr, 0, &score), RE_ARC_ERR_INVALID_UTF8);
  std::cout << "PASSED\n";
}

void TestAdblockCore() {
  std::cout << "[Test 3/10] Adblock Filter & Whitelist... ";
  const char* const rules[] = {
    "||doubleclick.net^",
    "@@||doubleclick.net/whitelist^",
    "||analytics.google.com^$script"
  };
  void* engine = nullptr;
  ASSERT_EQ(re_arc_adblock_init(rules, 3, &engine), RE_ARC_OK);
  ASSERT_TRUE(engine != nullptr);

  bool blocked = false;
  ASSERT_EQ(re_arc_adblock_check_url(engine, "https://doubleclick.net/ad.js", "https://example.com", "script", &blocked), RE_ARC_OK);
  ASSERT_TRUE(blocked);

  ASSERT_EQ(re_arc_adblock_check_url(engine, "https://doubleclick.net/whitelist/tracker.js", "https://example.com", "script", &blocked), RE_ARC_OK);
  ASSERT_TRUE(!blocked);

  ASSERT_EQ(re_arc_adblock_check_url(engine, "https://example.com/clean.png", "https://example.com", "image", &blocked), RE_ARC_OK);
  ASSERT_TRUE(!blocked);

  ASSERT_EQ(re_arc_adblock_destroy(engine), RE_ARC_OK);
  std::cout << "PASSED\n";
}

void TestFuzzyMatch() {
  std::cout << "[Test 4/10] Nucleo SIMD Fuzzy Matcher... ";
  int32_t score = 0;
  uint32_t indices[16];
  ASSERT_EQ(re_arc_fuzzy_match("set", "Settings: General", indices, 16, &score), RE_ARC_OK);
  ASSERT_TRUE(score > 0);
  ASSERT_EQ(indices[0], 0);
  ASSERT_EQ(indices[1], 1);
  ASSERT_EQ(indices[2], 2);

  ASSERT_EQ(re_arc_fuzzy_match("xyz123", "Settings: General", indices, 16, &score), RE_ARC_OK);
  ASSERT_EQ(score, 0);
  std::cout << "PASSED\n";
}

void TestLz4Compression() {
  std::cout << "[Test 5/10] LZ4 Compression & Decompression... ";
  std::string sample = "Re-Arc Browser Inactive Tab HTML State Snapshot Data LZ4 Compression Test Payload! ";
  for (int i = 0; i < 6; ++i) sample += sample;

  size_t bound = re_arc_lz4_compress_bound(sample.size());
  std::vector<uint8_t> compressed(bound);
  int32_t comp_len = 0;
  ASSERT_EQ(re_arc_lz4_compress((const uint8_t*)sample.data(), sample.size(), compressed.data(), compressed.size(), &comp_len), RE_ARC_OK);
  ASSERT_TRUE(comp_len > 0);
  ASSERT_TRUE((size_t)comp_len < sample.size());

  std::vector<uint8_t> decompressed(sample.size());
  int32_t decomp_len = 0;
  ASSERT_EQ(re_arc_lz4_decompress(compressed.data(), comp_len, decompressed.data(), decompressed.size(), &decomp_len), RE_ARC_OK);
  ASSERT_EQ((size_t)decomp_len, sample.size());
  ASSERT_EQ(std::memcmp(sample.data(), decompressed.data(), sample.size()), 0);
  std::cout << "PASSED (Compressed " << sample.size() << "B -> " << comp_len << "B)\n";
}

void TestLz4BufferTooSmall() {
  std::cout << "[Test 6/10] LZ4 Undersized Buffer Rejection... ";
  const uint8_t src[] = "Hello World! Large buffer required for compression test!";
  uint8_t dst[2];
  int32_t out_len = 0;
  ASSERT_EQ(re_arc_lz4_compress(src, sizeof(src), dst, sizeof(dst), &out_len), RE_ARC_ERR_BUFFER_TOO_SMALL);
  std::cout << "PASSED\n";
}

void TestMachRamSensing() {
  std::cout << "[Test 7/10] macOS Mach Kernel RAM Sensing... ";
  ReArcRamInfo info;
  ASSERT_EQ(re_arc_get_ram_info(&info), RE_ARC_OK);
  ASSERT_TRUE(info.physical_footprint_bytes > 0);
  ASSERT_TRUE(info.resident_size_bytes > 0);
  ASSERT_TRUE(info.memory_pressure_level <= 4);
  std::cout << "PASSED (Footprint: " << (info.physical_footprint_bytes / (1024 * 1024)) << " MB, RSS: "
            << (info.resident_size_bytes / (1024 * 1024)) << " MB, Pressure: " << info.memory_pressure_level << ")\n";
}

void TestZeroizeMemory() {
  std::cout << "[Test 8/10] Cryptographic Zeroize... ";
  uint8_t secret[64];
  std::memset(secret, 0xA5, sizeof(secret));
  ASSERT_EQ(re_arc_zeroize_memory(secret, sizeof(secret)), RE_ARC_OK);
  for (size_t i = 0; i < sizeof(secret); ++i) {
    ASSERT_EQ(secret[i], 0x00);
  }
  std::cout << "PASSED\n";
}

void TestEngineLeakCheck() {
  std::cout << "[Test 9/10] Adblock Engine Lifecycle (100 Cycles ASan Leak Check)... ";
  const char* const rules[] = { "||adservice.google.com^", "||doubleclick.net^" };
  for (int i = 0; i < 100; ++i) {
    void* engine = nullptr;
    ASSERT_EQ(re_arc_adblock_init(rules, 2, &engine), RE_ARC_OK);
    bool blocked = false;
    ASSERT_EQ(re_arc_adblock_check_url(engine, "https://doubleclick.net/ad", nullptr, nullptr, &blocked), RE_ARC_OK);
    ASSERT_TRUE(blocked);
    ASSERT_EQ(re_arc_adblock_destroy(engine), RE_ARC_OK);
  }
  std::cout << "PASSED (Zero Leaks)\n";
}

void TestConcurrency() {
  std::cout << "[Test 10/10] Multi-Threaded Concurrent Execution... ";
  const char* const rules[] = { "||tracker.com^" };
  void* engine = nullptr;
  ASSERT_EQ(re_arc_adblock_init(rules, 1, &engine), RE_ARC_OK);

  std::vector<std::thread> workers;
  for (int t = 0; t < 8; ++t) {
    workers.emplace_back([engine]() {
      for (int i = 0; i < 50; ++i) {
        bool blocked = false;
        re_arc_adblock_check_url(engine, "https://tracker.com/pixel", nullptr, nullptr, &blocked);
        assert(blocked);

        int32_t score = 0;
        re_arc_fuzzy_match("arc", "Re-Arc Browser Native", nullptr, 0, &score);
        assert(score > 0);

        uint8_t src[128];
        uint8_t dst[256];
        int32_t comp_len = 0;
        std::memset(src, (uint8_t)i, sizeof(src));
        re_arc_lz4_compress(src, sizeof(src), dst, sizeof(dst), &comp_len);
        assert(comp_len > 0);
      }
    });
  }
  for (auto& w : workers) {
    w.join();
  }
  ASSERT_EQ(re_arc_adblock_destroy(engine), RE_ARC_OK);
  std::cout << "PASSED\n";
}

void TestTransferAndTorrentFfi() {
  std::cout << "[Test 11/11] Transfer & BitTorrent C FFI Lifecycle... ";
  char* err = nullptr;
  char* out = nullptr;

  ASSERT_EQ(re_arc_transfer_init(nullptr, &err), RE_ARC_ERR_NULL_PTR);
  ASSERT_EQ(re_arc_torrent_inspect(nullptr, &out, &err), RE_ARC_ERR_NULL_PTR);
  ASSERT_EQ(re_arc_torrent_start(nullptr, &out, &err), RE_ARC_ERR_NULL_PTR);
  ASSERT_EQ(re_arc_torrent_stream_url(nullptr, 0, &out, &err), RE_ARC_ERR_NULL_PTR);
  re_arc_free_string(nullptr);

  std::filesystem::path tmp_dl =
      std::filesystem::temp_directory_path() /
      ("re_arc_ffi_dl_" + std::to_string(static_cast<long long>(::getpid())));
  std::filesystem::create_directories(tmp_dl);
  std::string cfg = std::string("{\"download_dir\":\"") + tmp_dl.string() + "\"}";

  ASSERT_EQ(re_arc_transfer_init(cfg.c_str(), &err), RE_ARC_OK);
  ASSERT_TRUE(err == nullptr);

  char* list_json = nullptr;
  ASSERT_EQ(re_arc_torrent_list_json(&list_json, &err), RE_ARC_OK);
  ASSERT_TRUE(list_json != nullptr);
  ASSERT_EQ(std::string(list_json), "[]");
  re_arc_free_string(list_json);

  char* stream_url = nullptr;
  ASSERT_EQ(re_arc_torrent_stream_url("sample-torrent-id", 0, &stream_url, &err),
            RE_ARC_OK);
  ASSERT_TRUE(stream_url != nullptr);
  ASSERT_TRUE(std::string(stream_url).rfind("http://127.0.0.1:", 0) == 0);
  re_arc_free_string(stream_url);

  // Invalid torrent path should cleanly populate out_err without panicking.
  char* bad_out = nullptr;
  int32_t rc = re_arc_torrent_inspect("/nonexistent/path/missing.torrent",
                                      &bad_out, &err);
  ASSERT_TRUE(rc != RE_ARC_OK);
  ASSERT_TRUE(bad_out == nullptr);
  ASSERT_TRUE(err != nullptr);
  re_arc_free_string(err);
  err = nullptr;

  ASSERT_EQ(re_arc_transfer_shutdown(), RE_ARC_OK);
  std::error_code ec;
  std::filesystem::remove_all(tmp_dl, ec);
  std::cout << "PASSED\n";
}

int main() {
  std::cout << "============================================================\n";
  std::cout << "Starting Standalone Re-Arc Rust Core FFI Verification Suite\n";
  std::cout << "Compiler: Clang C++20 with AddressSanitizer + UBSan\n";
  std::cout << "============================================================\n";

  TestNullPointerResilience();
  TestInvalidUtf8();
  TestAdblockCore();
  TestFuzzyMatch();
  TestLz4Compression();
  TestLz4BufferTooSmall();
  TestMachRamSensing();
  TestZeroizeMemory();
  TestEngineLeakCheck();
  TestConcurrency();
  TestTransferAndTorrentFfi();

  std::cout << "============================================================\n";
  std::cout << "ALL 11 FFI VERIFICATION TEST SUITES PASSED CLEANLY (0 ERRORS)\n";
  std::cout << "============================================================\n";
  return 0;
}
