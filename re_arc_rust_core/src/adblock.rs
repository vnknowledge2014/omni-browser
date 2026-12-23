// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

use std::collections::HashSet;

use adblock::engine::Engine;
use adblock::lists::{FilterSet, ParseOptions};
use adblock::request::Request;
use adblock::resources::Resource;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkCheckResult {
    pub matched: bool,
    pub filter: Option<String>,
    pub exception: Option<String>,
    pub redirect: Option<String>,
    pub important: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CosmeticResourcesResult {
    pub hide_selectors: Vec<String>,
    pub exceptions: Vec<String>,
    pub injected_script: String,
    pub generichide: bool,
}

/// Normalizes Electron webRequest camelCase resource types and ws/wss schemes
/// to the standard lowercase resource types expected by brave/adblock-rust.
pub fn normalize_request_type<'a>(url: &str, request_type: &'a str) -> &'a str {
    let bytes = url.as_bytes();
    let is_ws = (bytes.len() >= 5 && bytes[..5].eq_ignore_ascii_case(b"ws://"))
        || (bytes.len() >= 6 && bytes[..6].eq_ignore_ascii_case(b"wss://"));
    if is_ws {
        return "websocket";
    }
    match request_type {
        "" => "other",
        "mainFrame" => "main_frame",
        "subFrame" => "sub_frame",
        "xhr" => "xmlhttprequest",
        "webSocket" | "websocket" => "websocket",
        "cspReport" => "csp_report",
        other => other,
    }
}

fn normalize_source_url<'a>(url: &'a str, source_url: &'a str) -> &'a str {
    if source_url.is_empty() {
        return url;
    }
    let b = source_url.as_bytes();
    let valid_network_scheme = (b.len() >= 7 && b[..7].eq_ignore_ascii_case(b"http://"))
        || (b.len() >= 8 && b[..8].eq_ignore_ascii_case(b"https://"))
        || (b.len() >= 5 && b[..5].eq_ignore_ascii_case(b"ws://"))
        || (b.len() >= 6 && b[..6].eq_ignore_ascii_case(b"wss://"));
    if valid_network_scheme {
        source_url
    } else {
        url
    }
}

pub struct AdblockEngine {
    engine: Engine,
    resource_count: usize,
}

impl AdblockEngine {
    /// Creates a new AdblockEngine from a list of filter rules.
    /// Uses debug=true on FilterSet to retain raw filter rule strings.
    pub fn new(rules: &[String]) -> Self {
        let mut filter_set = FilterSet::new(true);
        for rule_text in rules {
            filter_set.add_filter_list(rule_text.to_string(), ParseOptions::default());
        }
        let engine = Engine::new_with_filter_set(filter_set);
        Self {
            engine,
            resource_count: 0,
        }
    }

    /// Creates an empty default engine.
    pub fn default() -> Self {
        Self {
            engine: Engine::default(),
            resource_count: 0,
        }
    }

    /// Loads Brave scriptlet & redirect surrogate definitions from `adblock_resources.json`.
    pub fn use_resources_json(&mut self, resources_json: &str) -> Result<usize, String> {
        let resources: Vec<Resource> = serde_json::from_str(resources_json)
            .map_err(|e| format!("Invalid adblock resources JSON: {e}"))?;
        let count = resources.len();
        self.engine.use_resources(resources);
        self.resource_count = count;
        Ok(count)
    }

    /// Loads pre-parsed Brave `Resource` definitions directly into the engine.
    pub fn use_resources(&mut self, resources: Vec<Resource>) -> usize {
        let count = resources.len();
        self.engine.use_resources(resources);
        self.resource_count = count;
        count
    }

    /// Returns the number of loaded scriptlet/redirect resources in this engine instance.
    pub fn resource_count(&self) -> usize {
        self.resource_count
    }

    fn build_request(
        url: &str,
        source_url: &str,
        request_type: &str,
        method: &str,
    ) -> Result<Request, String> {
        let req_type = normalize_request_type(url, request_type);
        let src_url = normalize_source_url(url, source_url);
        let trimmed = method.trim();
        let req_method = if trimmed.is_empty() {
            "GET".to_string()
        } else {
            trimmed.to_ascii_uppercase()
        };
        Request::new(url, src_url, req_type, &req_method)
            .or_else(|_| Request::new(url, url, req_type, &req_method))
            .map_err(|e| format!("Invalid request parameter: {e:?}"))
    }

    /// Evaluates a network request given url, source initiator url, and request type.
    /// Returns a tuple of (matched, matched_filter_string).
    pub fn check_network_urls(
        &self,
        url: &str,
        source_url: &str,
        request_type: &str,
    ) -> (bool, Option<String>) {
        let request = match Self::build_request(url, source_url, request_type, "GET") {
            Ok(req) => req,
            Err(_) => return (false, None),
        };

        let blocker_result = self.engine.check_network_request(&request);
        let should_block = blocker_result.should_block();
        let filter = if should_block {
            blocker_result
                .filter
                .as_ref()
                .and_then(|f| f.raw_line.clone())
                .or_else(|| Some("blocked".to_string()))
        } else {
            None
        };

        (should_block, filter)
    }

    /// Evaluates a network request and returns detailed metadata including `$redirect` surrogates.
    pub fn check_network_request_detailed(
        &self,
        url: &str,
        source_url: &str,
        request_type: &str,
    ) -> Result<NetworkCheckResult, String> {
        self.check_network_request_detailed_with_method(url, source_url, request_type, "GET")
    }

    /// Evaluates a network request with explicit HTTP method (e.g. GET vs POST for `$method=get` rules).
    pub fn check_network_request_detailed_with_method(
        &self,
        url: &str,
        source_url: &str,
        request_type: &str,
        method: &str,
    ) -> Result<NetworkCheckResult, String> {
        let request = Self::build_request(url, source_url, request_type, method)?;
        let res = self.engine.check_network_request(&request);
        let should_block = res.should_block();
        Ok(NetworkCheckResult {
            matched: should_block,
            filter: res.filter.and_then(|f| f.raw_line),
            exception: res.exception.and_then(|e| e.raw_line),
            redirect: if should_block { res.redirect } else { None },
            important: res.important,
        })
    }

    /// Retrieves cosmetic CSS hiding selectors, generic exceptions, and scriptlet injection for a given URL.
    pub fn cosmetic_resources(&self, url: &str) -> CosmeticResourcesResult {
        let res = self.engine.url_cosmetic_resources(url);
        let injected_script = if res.injected_script.trim().is_empty() {
            String::new()
        } else {
            format!(
                "(function() {{\n  const scriptletGlobals = Object.assign(Object.create(null), {{ warOrigin: \"rearc-surrogate://shim\" }});\n{}\n}})();",
                res.injected_script
            )
        };
        CosmeticResourcesResult {
            hide_selectors: res.hide_selectors.into_iter().collect(),
            exceptions: res.exceptions.into_iter().collect(),
            injected_script,
            generichide: res.generichide,
        }
    }

    /// Queries generic class/ID cosmetic hiding rules (`##.adsbygoogle`, `###ad-banner`, etc.)
    /// against DOM classes and IDs observed on a page when `!generichide`.
    pub fn hidden_class_id_selectors(
        &self,
        classes: &[String],
        ids: &[String],
        exceptions: &[String],
    ) -> Vec<String> {
        let exception_set: HashSet<String> = exceptions.iter().cloned().collect();
        self.engine
            .hidden_class_id_selectors(classes, ids, &exception_set)
    }

    /// Serializes the compiled engine state into a binary format.
    pub fn serialize(&self) -> Vec<u8> {
        self.engine.serialize()
    }

    /// Deserializes a binary engine state into this engine instance.
    pub fn deserialize(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.engine
            .deserialize(bytes)
            .map_err(|e| format!("Engine deserialization error: {e:?}"))
    }

    /// Creates an engine instance from serialized binary data.
    pub fn from_serialized(bytes: &[u8]) -> Result<Self, String> {
        let mut engine = Engine::default();
        engine
            .deserialize(bytes)
            .map_err(|e| format!("Engine deserialization error: {e:?}"))?;
        Ok(Self {
            engine,
            resource_count: 0,
        })
    }

    /// Access to the underlying adblock engine.
    pub fn inner(&self) -> &Engine {
        &self.engine
    }

    /// Mutable access to the underlying adblock engine.
    pub fn inner_mut(&mut self) -> &mut Engine {
        &mut self.engine
    }
}
