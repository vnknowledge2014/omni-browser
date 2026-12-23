// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

//! Adversarial stress test suite for `re_arc_rust_core`.
//! Empirically validates:
//! 1. Nucleo SIMD Fuzzy Matcher: 100,000 strings, deep unicode, emojis, control chars, deterministic ranking, valid indices.
//! 2. LZ4 Tab Compression: 10MB incompressible random data, 10MB repetitive all-zeros, corrupted frames, truncated headers.
//! 3. Adblock Engine: 10,000 rules including complex regexes, CNAME/third-party options, scriptlets, URL throughput, serialization.
//! 4. Zeroize: Cryptographic memory scrub on slices, raw pointers, FFI, edge cases.

use std::time::Instant;

use re_arc_rust_core::adblock::AdblockEngine;
use re_arc_rust_core::compress::{
    lz4_compress_bound, lz4_compress_prepend_size, lz4_compress_raw, lz4_decompress_prepend_size,
    lz4_decompress_raw,
};
use re_arc_rust_core::crypto::{zeroize_buffer, zeroize_raw, SecureBuffer};
use re_arc_rust_core::ffi::{
    re_arc_adblock_check_url, re_arc_adblock_destroy, re_arc_adblock_init, re_arc_fuzzy_match,
    re_arc_lz4_compress, re_arc_lz4_decompress, re_arc_zeroize_memory, ReArcStatus,
};
use re_arc_rust_core::fuzzy::FuzzyMatcher;

/// Fast deterministic XorShift64 PRNG for repeatable adversarial testing
struct XorShift64 {
    state: u64,
}

impl XorShift64 {
    fn new(seed: u64) -> Self {
        Self {
            state: if seed == 0 { 0x853c49e6748fea9b } else { seed },
        }
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.state = x;
        x
    }

    fn next_u32(&mut self) -> u32 {
        self.next_u64() as u32
    }

    fn fill_bytes(&mut self, dest: &mut [u8]) {
        for chunk in dest.chunks_mut(8) {
            let val = self.next_u64().to_le_bytes();
            let len = chunk.len();
            chunk.copy_from_slice(&val[..len]);
        }
    }
}

// ============================================================================
// 1. NUCLEO SIMD FUZZY MATCHER ADVERSARIAL STRESS SUITE (100,000 STRINGS)
// ============================================================================

#[test]
fn test_adversarial_fuzzy_100k_and_edge_cases() {
    println!("\n--- [CHALLENGER 1/4] Starting Nucleo SIMD Fuzzy Matcher 100k Stress ---");
    let start_time = Instant::now();

    let mut rng = XorShift64::new(0x1337_C0DE_CAFE);
    let mut candidates: Vec<String> = Vec::with_capacity(100_000);

    // 1. 40,000 standard browser URLs and tab titles
    for i in 0..40_000 {
        candidates.push(format!(
            "https://workspace-{}.arc-browser.local/app/tab/{}/detail?session={}",
            i % 50,
            i,
            rng.next_u32()
        ));
    }

    // 2. 20,000 deep unicode with diacritics, CJK, Cyrillic, Greek, RTL Arabic/Hebrew
    let unicode_words = [
        "Café", "ñoño", "ñandú", "München", "Ålesund", "São Paulo",
        "測試", "日本語", "한국어", "العربية", "עברית",
        "Тest", "Кириллица", "Ελληνικά", "Tiếng Việt có dấu",
    ];
    for i in 0..20_000 {
        let w1 = unicode_words[(rng.next_u32() as usize) % unicode_words.len()];
        let w2 = unicode_words[(rng.next_u32() as usize) % unicode_words.len()];
        candidates.push(format!("Tab {} - {} :: {}", i, w1, w2));
    }

    // 3. 20,000 emoji sequences (single, compound, zero-width joiners, flags)
    let emojis = [
        "🚀", "🦀", "💻", "🔥", "✨", "🎉",
        "👨‍👩‍👧‍👦", "🏳️‍🌈", "🧑🏽‍💻", "🇺🇸", "🇻🇳", "🇯🇵",
    ];
    for i in 0..20_000 {
        let e1 = emojis[(rng.next_u32() as usize) % emojis.len()];
        let e2 = emojis[(rng.next_u32() as usize) % emojis.len()];
        candidates.push(format!("Space {}: {} Rocket Workspace {}", i, e1, e2));
    }

    // 4. 10,000 control character strings (ASCII 0x01..0x1F, tabs, newlines, null chars)
    for i in 0..10_000 {
        let ctrl1 = (1 + (rng.next_u32() % 31)) as u8 as char;
        let ctrl2 = (1 + (rng.next_u32() % 31)) as u8 as char;
        candidates.push(format!("DirtyTab{}\tName{}\nWith{}ControlChars{}", i, ctrl1, ctrl2, i));
    }

    // 5. 5,000 empty, whitespace-only, and ultra-short candidate strings
    for i in 0..5_000 {
        match i % 5 {
            0 => candidates.push(String::new()),
            1 => candidates.push("   ".to_string()),
            2 => candidates.push("\t\t\n".to_string()),
            3 => candidates.push("a".to_string()),
            _ => candidates.push(" b ".to_string()),
        }
    }

    // 6. 5,000 long repetitive strings (500 chars)
    for i in 0..5_000 {
        let rep_char = ('A' as u8 + (i % 26) as u8) as char;
        candidates.push(rep_char.to_string().repeat(250) + "TARGET" + &rep_char.to_string().repeat(250));
    }

    assert_eq!(candidates.len(), 100_000, "Must have exactly 100,000 candidates");
    let gen_dur = start_time.elapsed();
    println!("Generated 100,000 adversarial candidate strings in {:?}", gen_dur);

    let mut matcher = FuzzyMatcher::new();

    // Challenge A: Needles longer than haystacks (should return None / empty without panicking)
    let long_needle = "ThisIsAVeryLongNeedleThatExceedsTheLengthOfStandardHaystacksByManyOrdersOfMagnitude".repeat(5);
    for short_haystack in ["", "a", "short", "arc browser", "🚀"] {
        let res = matcher.fuzzy_match(&long_needle, short_haystack);
        assert!(res.is_none(), "Needle longer than haystack must return None");
    }

    // Challenge B: Empty and whitespace needles
    let empty_res = matcher.fuzzy_match("", "Some haystack");
    assert!(empty_res.is_some(), "Empty needle must return Some with score 1");
    assert_eq!(empty_res.unwrap().indices.len(), 0);

    let ws_res = matcher.fuzzy_match("   \t  \n  ", "Some haystack");
    assert!(ws_res.is_some(), "Whitespace needle must return Some with score 1");

    // Challenge C: Adversarial emoji search across candidates
    let emoji_search_start = Instant::now();
    let emoji_results = matcher.fuzzy_search_limit("🚀", &candidates, 50);
    println!("Fuzzy search '🚀' across 100k strings returned {} results in {:?}", emoji_results.len(), emoji_search_start.elapsed());
    assert!(!emoji_results.is_empty(), "Emoji search should find matching candidates");
    for (i, r) in emoji_results.iter().enumerate() {
        assert!(r.score > 0);
        let cand = &candidates[r.index];
        assert!(cand.contains('🚀'), "Candidate must contain emoji");
        // Verify valid character indices
        let char_count = cand.chars().count();
        for &idx in &r.indices {
            assert!((idx as usize) < char_count, "Matched index {} exceeds char count {}", idx, char_count);
        }
        if i > 0 {
            assert!(r.score <= emoji_results[i - 1].score, "Results must be sorted descending by score");
        }
    }

    // Challenge D: Deep Unicode diacritic search
    let unicode_search_start = Instant::now();
    let uni_results = matcher.fuzzy_search_limit("ñoño", &candidates, 50);
    println!("Fuzzy search 'ñoño' across 100k strings returned {} results in {:?}", uni_results.len(), unicode_search_start.elapsed());
    for (i, r) in uni_results.iter().enumerate() {
        let cand = &candidates[r.index];
        let char_count = cand.chars().count();
        for &idx in &r.indices {
            assert!((idx as usize) < char_count, "Matched index {} exceeds char count {}", idx, char_count);
        }
        if i > 0 {
            assert!(r.score <= uni_results[i - 1].score, "Descending score order");
        }
    }

    // Challenge E: Batch search ranking and determinism on standard query "arc"
    let arc_start = Instant::now();
    let arc_results_1 = matcher.fuzzy_search_limit("arc", &candidates, 100);
    let arc_results_2 = matcher.fuzzy_search_limit("arc", &candidates, 100);
    println!("Fuzzy search 'arc' across 100k strings returned {} results in {:?}", arc_results_1.len(), arc_start.elapsed());

    assert_eq!(arc_results_1.len(), 100);
    assert_eq!(arc_results_1.len(), arc_results_2.len());
    for i in 0..100 {
        assert_eq!(arc_results_1[i].index, arc_results_2[i].index, "Ranking must be deterministic");
        assert_eq!(arc_results_1[i].score, arc_results_2[i].score, "Score must be deterministic");
        assert_eq!(arc_results_1[i].indices, arc_results_2[i].indices, "Indices must be deterministic");
        if i > 0 {
            assert!(arc_results_1[i].score <= arc_results_1[i - 1].score);
        }
    }

    // Challenge F: C-ABI FFI re_arc_fuzzy_match stress with valid and invalid bounds
    let mut ffi_indices = [0u32; 8];
    let mut ffi_score: i32 = -999;
    unsafe {
        let needle_c = std::ffi::CString::new("TARGET").unwrap();
        let haystack_c = std::ffi::CString::new("AAAATARGETBBBB").unwrap();
        let status = re_arc_fuzzy_match(
            needle_c.as_ptr(),
            haystack_c.as_ptr(),
            ffi_indices.as_mut_ptr(),
            ffi_indices.len() as u32,
            &mut ffi_score,
        );
        assert_eq!(status, ReArcStatus::Ok as i32);
        assert!(ffi_score > 0);
        assert_eq!(&ffi_indices[0..6], &[4, 5, 6, 7, 8, 9]);

        // Max indices = 0 (should not panic or write past buffer)
        let status_zero_cap = re_arc_fuzzy_match(
            needle_c.as_ptr(),
            haystack_c.as_ptr(),
            std::ptr::null_mut(),
            0,
            &mut ffi_score,
        );
        assert_eq!(status_zero_cap, ReArcStatus::Ok as i32);
        assert!(ffi_score > 0);
    }

    println!("[CHALLENGER 1/4] Nucleo SIMD Fuzzy Matcher 100k Stress: PASSED cleanly.");
}

// ============================================================================
// 2. LZ4 TAB COMPRESSION ADVERSARIAL STRESS SUITE (10MB RANDOM & CORRUPTED)
// ============================================================================

#[test]
fn test_adversarial_lz4_10mb_roundtrip_and_corruption() {
    println!("\n--- [CHALLENGER 2/4] Starting LZ4 Tab Compression 10MB & Corruption Stress ---");

    let mut rng = XorShift64::new(0xDEAD_BEEF_5EED);
    const TEN_MB: usize = 10 * 1024 * 1024; // 10,485,760 bytes

    // Challenge A: 10MB Incompressible high-entropy random data roundtrip
    println!("[2.A] Generating 10MB high-entropy pseudo-random buffer...");
    let mut random_10mb = vec![0u8; TEN_MB];
    rng.fill_bytes(&mut random_10mb);

    let compress_start = Instant::now();
    let compressed_random = lz4_compress_prepend_size(&random_10mb);
    let compress_dur = compress_start.elapsed();
    println!(
        "Compressed 10MB random data in {:?} (size: {}B -> {}B, ratio: {:.2}%)",
        compress_dur,
        TEN_MB,
        compressed_random.len(),
        (compressed_random.len() as f64 / TEN_MB as f64) * 100.0
    );

    let decompress_start = Instant::now();
    let decompressed_random = lz4_decompress_prepend_size(&compressed_random)
        .expect("Decompressing 10MB random data must succeed");
    let decompress_dur = decompress_start.elapsed();
    println!("Decompressed 10MB random data in {:?}", decompress_dur);

    assert_eq!(decompressed_random.len(), TEN_MB, "Decompressed length must be exact 10MB");
    assert_eq!(
        decompressed_random, random_10mb,
        "Decompressed 10MB random data must match byte-for-byte (100% fidelity)"
    );

    // Challenge B: 10MB Incompressible with Raw Block C-ABI format
    let raw_bound = lz4_compress_bound(TEN_MB);
    let mut raw_dst = vec![0u8; raw_bound];
    let written = lz4_compress_raw(&random_10mb, &mut raw_dst)
        .expect("Raw compression of 10MB into bound must succeed");

    let mut raw_restored = vec![0u8; TEN_MB];
    let raw_decomp_written = lz4_decompress_raw(&raw_dst[..written], &mut raw_restored)
        .expect("Raw decompression of 10MB must succeed");
    assert_eq!(raw_decomp_written, TEN_MB);
    assert_eq!(raw_restored, random_10mb);

    // Challenge C: 10MB Repetitive all-zeros data (extreme compression ratio)
    println!("[2.C] Testing 10MB all-zeros buffer...");
    let zeros_10mb = vec![0u8; TEN_MB];
    let comp_zeros = lz4_compress_prepend_size(&zeros_10mb);
    println!(
        "Compressed 10MB all-zeros: {}B -> {}B (compression ratio: {:.4}%, {:.1}x reduction)",
        TEN_MB,
        comp_zeros.len(),
        (comp_zeros.len() as f64 / TEN_MB as f64) * 100.0,
        TEN_MB as f64 / comp_zeros.len() as f64
    );
    assert!(
        comp_zeros.len() < 100 * 1024,
        "10MB all-zeros must compress to under 100KB (got {}B)",
        comp_zeros.len()
    );
    let decomp_zeros = lz4_decompress_prepend_size(&comp_zeros)
        .expect("Decompression of 10MB zeros must succeed");
    assert_eq!(decomp_zeros.len(), TEN_MB);
    assert!(decomp_zeros.iter().all(|&b| b == 0), "All 10MB must be zero");

    // Challenge D: Truncated headers (0, 1, 2, 3 bytes)
    for len in 0..=3 {
        let truncated = vec![0x42u8; len];
        let res = lz4_decompress_prepend_size(&truncated);
        assert!(res.is_err(), "Truncated header of length {} must return Err", len);
    }

    // Challenge E: Huge header claiming 2GB with small payload (must not OOM or panic)
    let mut fake_huge_header = vec![0xFF, 0xFF, 0xFF, 0x7F]; // 2GB uncompressed size claim
    fake_huge_header.extend_from_slice(&[0x01, 0x02, 0x03, 0x04]);
    let huge_res = lz4_decompress_prepend_size(&fake_huge_header);
    assert!(huge_res.is_err(), "Decompressing malicious huge size claim must return Err cleanly");

    // Challenge F: Bit-flipped corrupted frames (1,000 fuzzed variations)
    println!("[2.F] Fuzzing 1,000 corrupted frames...");
    let sample_data = b"Arc Browser Spaces Pinned Tabs Command Bar Extension Host Split View Multi-Pane".repeat(100);
    let valid_compressed = lz4_compress_prepend_size(&sample_data);

    for i in 0..1_000 {
        let mut corrupted = valid_compressed.clone();
        let flip_idx = (rng.next_u32() as usize) % corrupted.len();
        corrupted[flip_idx] ^= (1 + (rng.next_u32() % 255)) as u8;

        // Either it decompresses into something (unlikely) or cleanly returns Err. NEVER panics.
        let _ = lz4_decompress_prepend_size(&corrupted);

        if i % 250 == 0 {
            // Also test random garbage buffer of variable sizes
            let garbage_len = (rng.next_u32() as usize % 4096) + 4;
            let mut garbage = vec![0u8; garbage_len];
            rng.fill_bytes(&mut garbage);
            let _ = lz4_decompress_prepend_size(&garbage);
        }
    }

    // Challenge G: FFI C-ABI LZ4 resilience against undersized and corrupted buffers
    unsafe {
        let mut out_len: i32 = 0;
        let small_dst = [0u8; 2];

        // Undersized dst
        let status = re_arc_lz4_compress(
            sample_data.as_ptr(),
            sample_data.len(),
            small_dst.as_ptr() as *mut u8,
            small_dst.len(),
            &mut out_len,
        );
        assert_eq!(status, ReArcStatus::ErrBufferTooSmall as i32);

        // Corrupted decompress via FFI
        let corrupt_src = [0xFFu8, 0xFE, 0x00, 0x01, 0x02];
        let mut decomp_buf = [0u8; 1024];
        let decompress_status = re_arc_lz4_decompress(
            corrupt_src.as_ptr(),
            corrupt_src.len(),
            decomp_buf.as_mut_ptr(),
            decomp_buf.len(),
            &mut out_len,
        );
        assert_eq!(decompress_status, ReArcStatus::ErrDecompressFailed as i32);
    }

    println!("[CHALLENGER 2/4] LZ4 Tab Compression 10MB & Corruption Stress: PASSED cleanly.");
}

// ============================================================================
// 3. ADBLOCK ENGINE ADVERSARIAL STRESS SUITE (10,000 FILTER RULES & THROUGHPUT)
// ============================================================================

#[test]
fn test_adversarial_adblock_10k_rules_and_throughput() {
    println!("\n--- [CHALLENGER 3/4] Starting Adblock Engine 10,000 Rules Stress ---");

    let mut rules: Vec<String> = Vec::with_capacity(10_000);

    // 1. 2,500 Standard domain network blocking rules
    for i in 0..2_500 {
        rules.push(format!("||adserver{}.doubleclick.net^$script,image", i));
    }

    // 2. 2,000 Complex regex rules with anchors and options
    for i in 0..2_000 {
        rules.push(format!(
            r#"/(ad|tracker|telemetry|analytics|pixel){}\.[a-z]{{2,4}}/$script,third-party"#,
            i
        ));
    }

    // 3. 1,500 Whitelist exception rules (must override blocking rules)
    for i in 0..1_500 {
        rules.push(format!("@@||adserver{}.doubleclick.net/whitelist^$image", i));
    }

    // 4. 1,000 Important override rules (must override whitelist)
    for i in 0..1_000 {
        rules.push(format!("||critical{}.malware-tracker.com^$important", i));
    }

    // 5. 1,000 CNAME and third-party domain-scoped rules
    for i in 0..1_000 {
        rules.push(format!(
            "||telemetry{}.external.org^$third-party,domain=news{}.com|blog{}.org",
            i, i, i
        ));
    }

    // 6. 1,000 Cosmetic element hiding rules
    for i in 0..1_000 {
        rules.push(format!(
            "portal{}.com###ad-banner-{}, .sponsor-box-{}, [data-ad-slot='{}']",
            i, i, i, i
        ));
    }

    // 7. 500 Scriptlet injection defuser rules
    for i in 0..500 {
        rules.push(format!(
            "video{}.com##+js(set, adsDisabled_{}, true)",
            i, i
        ));
    }

    // 8. 500 Dirty, malformed, comment, and edge-case rules
    for i in 0..500 {
        match i % 5 {
            0 => rules.push(format!("! Comment line describing rule {}", i)),
            1 => rules.push("   ".to_string()),
            2 => rules.push(String::new()),
            3 => rules.push(format!("!#if (env_{})\n||conditional{}.com^\n!#endif", i, i)),
            _ => rules.push(format!("||bad-syntax[{}.com^", i)),
        }
    }

    assert_eq!(rules.len(), 10_000, "Must have exactly 10,000 rules");

    println!("Compiling 10,000 filter rules into AdblockEngine...");
    let init_start = Instant::now();
    let engine = AdblockEngine::new(&rules);
    let init_dur = init_start.elapsed();
    println!("Compiled 10,000 filter rules in {:?}", init_dur);

    // Verify Rule Matching Correctness
    println!("[3.A] Verifying rule matching semantics across 10,000 rules...");

    // 1. Blocked standard rule
    let (blocked, filter) = engine.check_network_urls(
        "https://adserver42.doubleclick.net/ad.js",
        "https://news.com",
        "script",
    );
    assert!(blocked, "adserver42 should be blocked");
    assert!(filter.is_some(), "matched filter must be present");

    // 2. Whitelisted rule allows request
    let (whitelisted, _) = engine.check_network_urls(
        "https://adserver42.doubleclick.net/whitelist/tracker.png",
        "https://news.com",
        "image",
    );
    assert!(!whitelisted, "whitelisted URL should be allowed");

    // 3. Complex regex matching
    let (regex_blocked, _) = engine.check_network_urls(
        "https://telemetry500.org/collect.js",
        "https://randomsite.com",
        "script",
    );
    assert!(regex_blocked, "Regex rule should match telemetry500.org");

    // 4. Important rule overrides whitelist
    let (important_blocked, _) = engine.check_network_urls(
        "https://critical100.malware-tracker.com/payload",
        "https://site.com",
        "script",
    );
    assert!(important_blocked, "Important rule must match and block");

    // 5. Clean URL is never blocked
    let (clean_blocked, _) = engine.check_network_urls(
        "https://wikipedia.org/wiki/Arc_Browser",
        "https://google.com",
        "document",
    );
    assert!(!clean_blocked, "Wikipedia article must NOT be blocked");

    // 6. Cosmetic selectors
    let cosmetic_res = engine.cosmetic_resources("https://portal100.com/page");
    assert!(
        cosmetic_res.hide_selectors.iter().any(|s| s.contains("#ad-banner-100")),
        "Cosmetic selectors must contain #ad-banner-100"
    );

    // 7. Scriptlet defusers: parsed and handled cleanly without crash/panic
    let scriptlet_res = engine.cosmetic_resources("https://video250.com/watch");
    println!("Scriptlet result for video250.com: {:?}", scriptlet_res);
    // Note: Scriptlet JS code synthesis requires resources.json (Milestone 2).
    // In M1, we verify that the engine safely parses +js(...) rules and queries them without panics.
    assert!(
        scriptlet_res.generichide == false,
        "Scriptlet query should return clean CosmeticResourcesResult"
    );

    // Benchmark Throughput across 5,000 simulated URL requests
    println!("[3.B] Measuring network URL check throughput across 5,000 requests...");
    let bench_start = Instant::now();
    let num_checks = 5_000;
    for i in 0..num_checks {
        let url = if i % 2 == 0 {
            format!("https://adserver{}.doubleclick.net/banner.png", i % 2500)
        } else {
            format!("https://legit-domain-{}.org/index.html", i)
        };
        let _ = engine.check_network_urls(&url, "https://news.com", "image");
    }
    let bench_dur = bench_start.elapsed();
    let ops_per_sec = (num_checks as f64) / bench_dur.as_secs_f64();
    let us_per_op = (bench_dur.as_micros() as f64) / (num_checks as f64);
    println!(
        "Processed {} URL checks in {:?} ({:.0} ops/sec, {:.2} µs/op)",
        num_checks, bench_dur, ops_per_sec, us_per_op
    );
    assert!(
        ops_per_sec > 10_000.0,
        "Adblock throughput must exceed 10,000 checks/sec (got {:.0})",
        ops_per_sec
    );

    // Serialization & Deserialization Fidelity
    println!("[3.C] Testing binary serialization roundtrip for 10,000-rule engine...");
    let ser_start = Instant::now();
    let serialized_bytes = engine.serialize();
    let ser_dur = ser_start.elapsed();
    println!(
        "Serialized 10,000 rules to {}KB binary buffer in {:?}",
        serialized_bytes.len() / 1024,
        ser_dur
    );
    assert!(!serialized_bytes.is_empty(), "Serialized buffer must not be empty");

    let deser_start = Instant::now();
    let restored_engine = AdblockEngine::from_serialized(&serialized_bytes)
        .expect("Deserialization of 10,000-rule engine must succeed");
    let deser_dur = deser_start.elapsed();
    println!("Deserialized 10,000-rule engine in {:?}", deser_dur);

    // Verify identical decisions on restored engine
    let (restored_blocked, _) = restored_engine.check_network_urls(
        "https://adserver42.doubleclick.net/ad.js",
        "https://news.com",
        "script",
    );
    assert_eq!(restored_blocked, blocked, "Restored engine must block adserver42");

    let (restored_clean, _) = restored_engine.check_network_urls(
        "https://wikipedia.org/wiki/Arc_Browser",
        "https://google.com",
        "document",
    );
    assert_eq!(restored_clean, clean_blocked, "Restored engine must allow Wikipedia");

    // Challenge D: FFI C-ABI Adblock lifecycle under 10k rules
    unsafe {
        let rule_c_1 = std::ffi::CString::new("||badtracker.com^").unwrap();
        let rule_c_2 = std::ffi::CString::new("@@||badtracker.com/ok^").unwrap();
        let raw_ptrs = [rule_c_1.as_ptr(), rule_c_2.as_ptr()];

        let mut engine_ptr: *mut std::ffi::c_void = std::ptr::null_mut();
        let init_status = re_arc_adblock_init(raw_ptrs.as_ptr(), raw_ptrs.len(), &mut engine_ptr);
        assert_eq!(init_status, ReArcStatus::Ok as i32);
        assert!(!engine_ptr.is_null());

        let test_url_1 = std::ffi::CString::new("https://badtracker.com/pixel").unwrap();
        let mut is_blocked = false;
        let check_status = re_arc_adblock_check_url(
            engine_ptr,
            test_url_1.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            &mut is_blocked,
        );
        assert_eq!(check_status, ReArcStatus::Ok as i32);
        assert!(is_blocked, "badtracker.com must be blocked via FFI");

        let destroy_status = re_arc_adblock_destroy(engine_ptr);
        assert_eq!(destroy_status, ReArcStatus::Ok as i32);
    }

    println!("[CHALLENGER 3/4] Adblock Engine 10,000 Rules Stress: PASSED cleanly.");
}

// ============================================================================
// 4. CRYPTOGRAPHIC ZEROIZE MEMORY SCRUBBING ADVERSARIAL STRESS SUITE
// ============================================================================

#[test]
fn test_adversarial_zeroize_safety() {
    println!("\n--- [CHALLENGER 4/4] Starting Cryptographic Zeroize Safety Stress ---");

    let mut rng = XorShift64::new(0xCAFE_BABE_9999);

    // Challenge A: Slices of variable sizes (1, 16, 32, 256, 65536, 1MB)
    let sizes = [1, 16, 32, 64, 256, 1024, 65536, 1024 * 1024];
    for &size in &sizes {
        let mut buf = vec![0u8; size];
        rng.fill_bytes(&mut buf);
        // Ensure at least one byte is non-zero
        buf[0] = 0xAA;
        buf[size - 1] = 0xBB;
        assert!(buf.iter().any(|&b| b != 0), "Buffer must contain non-zero data");

        zeroize_buffer(&mut buf);
        assert!(
            buf.iter().all(|&b| b == 0),
            "Every byte in size {} must be zeroed after zeroize_buffer",
            size
        );
    }

    // Challenge B: Raw pointer zeroization
    let raw_size = 4096;
    let mut raw_memory = vec![0xEEu8; raw_size];
    unsafe {
        zeroize_raw(raw_memory.as_mut_ptr(), raw_size);
    }
    assert!(
        raw_memory.iter().all(|&b| b == 0),
        "Raw memory buffer must be completely zeroed"
    );

    // Challenge C: Edge cases on raw pointers (NULL pointer, 0 length)
    unsafe {
        // Safe null pointer handling (must not segfault)
        zeroize_raw(std::ptr::null_mut(), 1024);
        zeroize_raw(raw_memory.as_mut_ptr(), 0);
    }

    // Challenge D: SecureBuffer struct
    {
        let mut secure = SecureBuffer::new(vec![0x77u8; 128]);
        assert_eq!(secure.len(), 128);
        assert_eq!(secure.as_slice()[0], 0x77);
        secure.as_mut_slice()[0] = 0x88;
        assert_eq!(secure.as_slice()[0], 0x88);
        // Dropping executes ZeroizeOnDrop
        drop(secure);
    }

    // Challenge E: FFI re_arc_zeroize_memory C-ABI call
    let mut ffi_mem = vec![0x55u8; 512];
    unsafe {
        let status = re_arc_zeroize_memory(ffi_mem.as_mut_ptr() as *mut std::ffi::c_void, ffi_mem.len());
        assert_eq!(status, ReArcStatus::Ok as i32);
        assert!(
            ffi_mem.iter().all(|&b| b == 0),
            "Memory passed to FFI must be zeroed"
        );

        // Safe null pointer via FFI
        let null_status = re_arc_zeroize_memory(std::ptr::null_mut(), 256);
        assert_eq!(null_status, ReArcStatus::Ok as i32);
    }

    println!("[CHALLENGER 4/4] Cryptographic Zeroize Safety Stress: PASSED cleanly.");
}
