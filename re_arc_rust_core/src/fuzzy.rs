// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FuzzyMatchResult {
    pub score: u32,
    pub indices: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FuzzyCandidateMatch {
    pub index: usize,
    pub score: u32,
    pub indices: Vec<u32>,
}

pub struct FuzzyMatcher {
    matcher: Matcher,
}

impl Default for FuzzyMatcher {
    fn default() -> Self {
        Self::new()
    }
}

impl FuzzyMatcher {
    pub fn new() -> Self {
        Self {
            matcher: Matcher::new(Config::DEFAULT),
        }
    }

    /// Fuzzy matches needle against haystack.
    /// Returns score and 0-based character indices in haystack.
    pub fn fuzzy_match(&mut self, needle: &str, haystack: &str) -> Option<FuzzyMatchResult> {
        let trimmed_needle = needle.trim();
        if trimmed_needle.is_empty() {
            return Some(FuzzyMatchResult {
                score: 1,
                indices: Vec::new(),
            });
        }

        let pattern = Pattern::parse(trimmed_needle, CaseMatching::Ignore, Normalization::Smart);
        let mut char_buf = Vec::new();
        let mut indices = Vec::new();
        let haystack_utf32 = Utf32Str::new(haystack, &mut char_buf);

        let score = pattern.indices(haystack_utf32, &mut self.matcher, &mut indices)?;
        Some(FuzzyMatchResult {
            score: score as u32,
            indices: indices.into_iter().map(|i| i as u32).collect(),
        })
    }

    /// Searches needle across a list of candidates and returns results sorted by score descending.
    pub fn fuzzy_search(&mut self, needle: &str, candidates: &[String]) -> Vec<FuzzyCandidateMatch> {
        self.fuzzy_search_limit(needle, candidates, candidates.len())
    }

    /// Searches needle across a list of candidates and returns up to `limit` results sorted by score descending.
    pub fn fuzzy_search_limit(
        &mut self,
        needle: &str,
        candidates: &[String],
        limit: usize,
    ) -> Vec<FuzzyCandidateMatch> {
        let trimmed_needle = needle.trim();
        if trimmed_needle.is_empty() {
            return candidates
                .iter()
                .enumerate()
                .take(limit)
                .map(|(idx, _)| FuzzyCandidateMatch {
                    index: idx,
                    score: 0,
                    indices: Vec::new(),
                })
                .collect();
        }

        let pattern = Pattern::parse(trimmed_needle, CaseMatching::Ignore, Normalization::Smart);
        let mut char_buf = Vec::new();
        let mut indices = Vec::new();
        let mut matches = Vec::with_capacity(candidates.len());

        for (idx, candidate) in candidates.iter().enumerate() {
            indices.clear();
            char_buf.clear();
            let haystack_utf32 = Utf32Str::new(candidate, &mut char_buf);
            if let Some(score) = pattern.indices(haystack_utf32, &mut self.matcher, &mut indices) {
                matches.push(FuzzyCandidateMatch {
                    index: idx,
                    score: score as u32,
                    indices: indices.iter().map(|&i| i as u32).collect(),
                });
            }
        }

        matches.sort_by(|a, b| b.score.cmp(&a.score));
        if matches.len() > limit {
            matches.truncate(limit);
        }
        matches
    }
}
