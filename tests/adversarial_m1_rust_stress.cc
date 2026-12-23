// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include <cassert>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

#include "re_arc_rust_core.h"

static void LogPass(const char* test_name) {
  std::printf("  [PASS] %s\n", test_name);
}

// 1. Nucleo SIMD Fuzzy Matcher Adversarial Stress
static void TestAdversarialFuzzy() {
  std::printf("[CHALLENGER C++ 1/5] Testing Nucleo SIMD Fuzzy Matcher via FFI...\n");

  // A. Normal match
  uint32_t indices[16];
  int32_t score = 0;
  int32_t status = re_arc_fuzzy_match("arc", "Re-Arc Browser", indices, 16, &score);
  assert(status == RE_ARC_OK);
  assert(score > 0);
  assert(indices[0] == 3 && indices[1] == 4 && indices[2] == 5);

  // B. Emoji & Unicode
  score = 0;
  status = re_arc_fuzzy_match("🚀", "Arc Spaces 🚀 Workspace", indices, 16, &score);
  assert(status == RE_ARC_OK);
  assert(score > 0);

  // C. Extremely long needle (10,000 characters)
  std::string huge_needle(10000, 'X');
  score = -1;
  status = re_arc_fuzzy_match(huge_needle.c_str(), "Short Haystack", indices, 16, &score);
  assert(status == RE_ARC_OK);
  assert(score == 0); // No match

  // D. Null pointers
  status = re_arc_fuzzy_match(nullptr, "Haystack", indices, 16, &score);
  assert(status == RE_ARC_ERR_NULL_PTR);

  status = re_arc_fuzzy_match("Needle", nullptr, indices, 16, &score);
  assert(status == RE_ARC_ERR_NULL_PTR);

  status = re_arc_fuzzy_match("Needle", "Haystack", indices, 16, nullptr);
  assert(status == RE_ARC_ERR_NULL_PTR);

  // E. Invalid UTF-8
  const char invalid_utf8[] = {'\xFF', '\xFE', '\x00'};
  status = re_arc_fuzzy_match(invalid_utf8, "Haystack", indices, 16, &score);
  assert(status == RE_ARC_ERR_INVALID_UTF8);

  // F. Max indices = 0 (valid match, 0 indices copied)
  status = re_arc_fuzzy_match("arc", "Re-Arc Browser", nullptr, 0, &score);
  assert(status == RE_ARC_OK);
  assert(score > 0);

  LogPass("Nucleo SIMD Fuzzy Matcher Edge Cases");
}

// 2. LZ4 Compression 10MB Incompressible & Corrupted Buffers
static void TestAdversarialLZ4() {
  std::printf("[CHALLENGER C++ 2/5] Testing LZ4 Compression 10MB & Corrupted Buffers...\n");

  const size_t TEN_MB = 10 * 1024 * 1024;
  std::vector<uint8_t> random_10mb(TEN_MB);

  // Fast LCG fill
  uint64_t seed = 0x1234567890ABCDEF;
  for (size_t i = 0; i < TEN_MB; ++i) {
    seed = seed * 6364136223846793005ULL + 1442695040888963407ULL;
    random_10mb[i] = static_cast<uint8_t>(seed >> 56);
  }

  size_t bound = re_arc_lz4_compress_bound(TEN_MB);
  assert(bound >= TEN_MB);

  std::vector<uint8_t> compressed(bound);
  int32_t comp_len = 0;

  auto t0 = std::chrono::steady_clock::now();
  int32_t status = re_arc_lz4_compress(random_10mb.data(), TEN_MB, compressed.data(), bound, &comp_len);
  auto t1 = std::chrono::steady_clock::now();
  assert(status == RE_ARC_OK);
  assert(comp_len > 0);

  auto comp_ms = std::chrono::duration_cast<std::chrono::milliseconds>(t1 - t0).count();
  std::printf("       Compressed 10MB random data in %lld ms (%zu -> %d bytes)\n", comp_ms, TEN_MB, comp_len);

  std::vector<uint8_t> decompressed(TEN_MB);
  int32_t decomp_len = 0;

  auto t2 = std::chrono::steady_clock::now();
  status = re_arc_lz4_decompress(compressed.data(), comp_len, decompressed.data(), TEN_MB, &decomp_len);
  auto t3 = std::chrono::steady_clock::now();
  assert(status == RE_ARC_OK);
  assert(decomp_len == static_cast<int32_t>(TEN_MB));

  auto decomp_ms = std::chrono::duration_cast<std::chrono::milliseconds>(t3 - t2).count();
  std::printf("       Decompressed 10MB random data in %lld ms\n", decomp_ms);
  assert(std::memcmp(random_10mb.data(), decompressed.data(), TEN_MB) == 0);

  // Undersized destination buffer
  int32_t out_len = 0;
  uint8_t small_dst[4];
  status = re_arc_lz4_compress(random_10mb.data(), TEN_MB, small_dst, sizeof(small_dst), &out_len);
  assert(status == RE_ARC_ERR_BUFFER_TOO_SMALL);

  // Corrupted block with invalid token/offset
  const uint8_t corrupt_bytes[] = {0xFF, 0x00, 0x01, 0x02, 0xFF, 0xFF};
  status = re_arc_lz4_decompress(corrupt_bytes, sizeof(corrupt_bytes), decompressed.data(), TEN_MB, &out_len);
  assert(status == RE_ARC_ERR_DECOMPRESS_FAILED);

  // Null pointers
  status = re_arc_lz4_compress(nullptr, 100, compressed.data(), bound, &out_len);
  assert(status == RE_ARC_ERR_NULL_PTR);

  status = re_arc_lz4_decompress(compressed.data(), comp_len, nullptr, TEN_MB, &out_len);
  assert(status == RE_ARC_ERR_NULL_PTR);

  LogPass("LZ4 Compression 10MB & Corruption Resilience");
}

// 3. Adblock Engine 5,000 Rules & 8-Thread Concurrency
static void TestAdversarialAdblock() {
  std::printf("[CHALLENGER C++ 3/5] Testing Adblock 5,000 Rules & Multi-Thread Concurrency...\n");

  const size_t NUM_RULES = 5000;
  std::vector<std::string> rule_strings;
  rule_strings.reserve(NUM_RULES);
  std::vector<const char*> rule_ptrs;
  rule_ptrs.reserve(NUM_RULES);

  for (size_t i = 0; i < NUM_RULES; ++i) {
    if (i % 3 == 0) {
      rule_strings.push_back("||adserver" + std::to_string(i) + ".network.com^$script,image");
    } else if (i % 3 == 1) {
      rule_strings.push_back("@@||adserver" + std::to_string(i) + ".network.com/safe^$image");
    } else {
      rule_strings.push_back("||tracker" + std::to_string(i) + ".biz^$important");
    }
    rule_ptrs.push_back(rule_strings.back().c_str());
  }

  void* engine = nullptr;
  auto t0 = std::chrono::steady_clock::now();
  int32_t status = re_arc_adblock_init(rule_ptrs.data(), NUM_RULES, &engine);
  auto t1 = std::chrono::steady_clock::now();
  assert(status == RE_ARC_OK);
  assert(engine != nullptr);

  auto init_ms = std::chrono::duration_cast<std::chrono::milliseconds>(t1 - t0).count();
  std::printf("       Initialized 5,000-rule AdblockEngine in %lld ms\n", init_ms);

  // Verify correctness
  bool blocked = false;
  status = re_arc_adblock_check_url(engine, "https://adserver0.network.com/ad.js", "https://site.com", "script", &blocked);
  assert(status == RE_ARC_OK);
  assert(blocked == true);

  status = re_arc_adblock_check_url(engine, "https://adserver1.network.com/safe/logo.png", "https://site.com", "image", &blocked);
  assert(status == RE_ARC_OK);
  assert(blocked == false);

  // 8 Threads Concurrent Stress Test
  const size_t THREAD_COUNT = 8;
  const size_t CHECKS_PER_THREAD = 2000;
  std::vector<std::thread> workers;
  workers.reserve(THREAD_COUNT);

  auto t_start = std::chrono::steady_clock::now();
  for (size_t t = 0; t < THREAD_COUNT; ++t) {
    workers.emplace_back([engine, t]() {
      for (size_t i = 0; i < CHECKS_PER_THREAD; ++i) {
        bool blk = false;
        std::string url = (i % 2 == 0)
          ? "https://adserver" + std::to_string((t * 100 + i) % 5000) + ".network.com/ad.js"
          : "https://clean-site-" + std::to_string(i) + ".org/article.html";
        int32_t res = re_arc_adblock_check_url(engine, url.c_str(), "https://news.com", "script", &blk);
        assert(res == RE_ARC_OK);
      }
    });
  }

  for (auto& w : workers) {
    w.join();
  }
  auto t_end = std::chrono::steady_clock::now();
  auto dur_ms = std::chrono::duration_cast<std::chrono::milliseconds>(t_end - t_start).count();
  size_t total_checks = THREAD_COUNT * CHECKS_PER_THREAD;
  double ops_per_sec = (static_cast<double>(total_checks) / dur_ms) * 1000.0;
  std::printf("       Executed %zu concurrent checks across %zu threads in %lld ms (%.0f ops/sec)\n",
              total_checks, THREAD_COUNT, dur_ms, ops_per_sec);

  status = re_arc_adblock_destroy(engine);
  assert(status == RE_ARC_OK);

  // Leak test: 20 rapid create/destroy cycles under ASan
  for (int cycle = 0; cycle < 20; ++cycle) {
    void* temp_eng = nullptr;
    const char* sample_rules[] = {"||tracker.com^", "@@||tracker.com/ok^"};
    re_arc_adblock_init(sample_rules, 2, &temp_eng);
    re_arc_adblock_destroy(temp_eng);
  }

  LogPass("Adblock 5,000 Rules & 8-Thread Concurrency");
}

// 4. Cryptographic Zeroize Safety
static void TestAdversarialZeroize() {
  std::printf("[CHALLENGER C++ 4/5] Testing Cryptographic Zeroize via FFI...\n");

  const size_t SIZE = 1024 * 1024; // 1MB
  std::vector<uint8_t> secret(SIZE, 0xA5);
  assert(secret[0] == 0xA5);
  assert(secret[SIZE - 1] == 0xA5);

  int32_t status = re_arc_zeroize_memory(secret.data(), SIZE);
  assert(status == RE_ARC_OK);

  for (size_t i = 0; i < SIZE; ++i) {
    assert(secret[i] == 0);
  }

  // Safe null pointer
  status = re_arc_zeroize_memory(nullptr, 1024);
  assert(status == RE_ARC_OK);

  status = re_arc_zeroize_memory(secret.data(), 0);
  assert(status == RE_ARC_OK);

  LogPass("Cryptographic Zeroize Safety");
}

// 5. Mach Kernel RAM Sensing
static void TestAdversarialMachRam() {
  std::printf("[CHALLENGER C++ 5/5] Testing Mach Kernel RAM Sensing...\n");

  ReArcRamInfo info;
  std::memset(&info, 0, sizeof(info));

  int32_t status = re_arc_get_ram_info(&info);
  assert(status == RE_ARC_OK);
  std::printf("       Mach RAM Info: Footprint=%llu MB, RSS=%llu MB, Compressed=%llu MB, Pressure=%u\n",
              info.physical_footprint_bytes / 1024 / 1024,
              info.resident_size_bytes / 1024 / 1024,
              info.compressed_bytes / 1024 / 1024,
              info.memory_pressure_level);

  assert(info.physical_footprint_bytes > 0);
  assert(info.resident_size_bytes > 0);
  assert(info.memory_pressure_level >= 1 && info.memory_pressure_level <= 4);

  // Null pointer safe rejection
  status = re_arc_get_ram_info(nullptr);
  assert(status == RE_ARC_ERR_NULL_PTR);

  LogPass("Mach Kernel RAM Sensing");
}

int main() {
  std::printf("============================================================\n");
  std::printf("Starting C++20 Challenger Adversarial Stress Suite for Rust Core\n");
  std::printf("Toolchain: Clang C++20 with AddressSanitizer + UndefinedBehaviorSanitizer\n");
  std::printf("============================================================\n");

  TestAdversarialFuzzy();
  TestAdversarialLZ4();
  TestAdversarialAdblock();
  TestAdversarialZeroize();
  TestAdversarialMachRam();

  std::printf("============================================================\n");
  std::printf("[SUCCESS] ALL 5 C++ ADVERSARIAL STRESS SUITES PASSED CLEANLY (ASAN/UBSAN CLEAN)\n");
  std::printf("============================================================\n");
  return 0;
}
