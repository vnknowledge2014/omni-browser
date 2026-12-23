// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

use re_arc_rust_core::fuzzy::FuzzyMatcher;

#[test]
fn test_exact_and_prefix_ranking() {
    let mut matcher = FuzzyMatcher::new();
    let candidates = vec![
        "Bookmark Manager".to_string(),
        "Settings: General".to_string(),
        "History List".to_string(),
    ];

    let results = matcher.fuzzy_search("set", &candidates);
    assert_eq!(results.len(), 1, "Only Settings should match 'set'");
    assert_eq!(results[0].index, 1, "Settings: General should match");
    assert!(results[0].score > 0);
}

#[test]
fn test_matched_indices_accuracy() {
    let mut matcher = FuzzyMatcher::new();
    let res = matcher.fuzzy_match("cba", "Command Bar");
    assert!(res.is_some());
    let match_data = res.unwrap();
    assert!(match_data.score > 0);
    // 'C' is at 0, 'b' is at 8, 'a' is at 9
    assert_eq!(match_data.indices, vec![0, 8, 9]);
}

#[test]
fn test_unicode_and_emoji_support() {
    let mut matcher = FuzzyMatcher::new();
    let res = matcher.fuzzy_match("launch", "Spaces: 🚀 Launch Workspace");
    assert!(res.is_some());
    let match_data = res.unwrap();
    assert!(match_data.score > 0);
    assert_eq!(match_data.indices.len(), 6);
}

#[test]
fn test_empty_and_no_match() {
    let mut matcher = FuzzyMatcher::new();

    let empty_res = matcher.fuzzy_match("", "Haystack string");
    assert!(empty_res.is_some());

    let no_match = matcher.fuzzy_match("nonexistentneedle9999", "Haystack string");
    assert!(no_match.is_none());
}

#[test]
fn test_batch_search_limit_and_ordering() {
    let mut matcher = FuzzyMatcher::new();
    let mut candidates = Vec::new();
    for i in 0..100 {
        candidates.push(format!("Tab Item Number {} - Workspace", i));
    }

    let results = matcher.fuzzy_search_limit("tab", &candidates, 5);
    assert_eq!(results.len(), 5);
    for i in 0..results.len() - 1 {
        assert!(
            results[i].score >= results[i + 1].score,
            "Results must be sorted descending by score"
        );
    }
}
