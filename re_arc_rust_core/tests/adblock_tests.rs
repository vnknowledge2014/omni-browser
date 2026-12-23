// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

use re_arc_rust_core::adblock::AdblockEngine;

#[test]
fn test_network_blocking_basic() {
    let rules = vec![
        "||doubleclick.net^".to_string(),
        "||ads.example.com^".to_string(),
    ];
    let engine = AdblockEngine::new(&rules);

    let (blocked, filter) = engine.check_network_urls(
        "https://doubleclick.net/ad.js",
        "https://news.com",
        "script",
    );
    assert!(blocked, "doubleclick.net/ad.js should be blocked");
    assert!(filter.is_some(), "matched filter line should be present");

    let (clean_blocked, clean_filter) = engine.check_network_urls(
        "https://news.com/article.html",
        "https://news.com",
        "document",
    );
    assert!(!clean_blocked, "news.com article should not be blocked");
    assert!(clean_filter.is_none());
}

#[test]
fn test_network_whitelist_exception() {
    let rules = vec![
        "||doubleclick.net^".to_string(),
        "@@||doubleclick.net/whitelist^".to_string(),
    ];
    let engine = AdblockEngine::new(&rules);

    let (blocked, _) = engine.check_network_urls(
        "https://doubleclick.net/ad.js",
        "https://news.com",
        "script",
    );
    assert!(blocked, "standard ad URL should be blocked");

    let (whitelisted, _) = engine.check_network_urls(
        "https://doubleclick.net/whitelist/tracker.js",
        "https://news.com",
        "script",
    );
    assert!(!whitelisted, "whitelisted URL should be allowed through");
}

#[test]
fn test_request_type_filtering() {
    let rules = vec!["||badsite.com^$image".to_string()];
    let engine = AdblockEngine::new(&rules);

    let (image_blocked, _) = engine.check_network_urls(
        "https://badsite.com/banner.png",
        "https://example.com",
        "image",
    );
    assert!(image_blocked, "image request to badsite should be blocked");

    let (script_blocked, _) = engine.check_network_urls(
        "https://badsite.com/script.js",
        "https://example.com",
        "script",
    );
    assert!(!script_blocked, "script request should not be blocked by image rule");
}

#[test]
fn test_important_rule_override() {
    let rules = vec![
        "@@||badsite.com^".to_string(),
        "||badsite.com^$important".to_string(),
    ];
    let engine = AdblockEngine::new(&rules);

    let (blocked, _) = engine.check_network_urls(
        "https://badsite.com/tracker.js",
        "https://example.com",
        "script",
    );
    assert!(blocked, "$important rule must override whitelist rule");
}

#[test]
fn test_cosmetic_hiding_selectors() {
    let rules = vec![
        "example.com##.sponsor-banner".to_string(),
        "example.com###ad-header".to_string(),
    ];
    let engine = AdblockEngine::new(&rules);

    let cosmetics = engine.cosmetic_resources("https://example.com/page");
    assert!(
        cosmetics.hide_selectors.contains(&".sponsor-banner".to_string()),
        "hide_selectors should contain .sponsor-banner"
    );
    assert!(
        cosmetics.hide_selectors.contains(&"#ad-header".to_string()),
        "hide_selectors should contain #ad-header"
    );
}

#[test]
fn test_binary_serialization_roundtrip() {
    let rules = vec!["||tracker.io^".to_string()];
    let engine = AdblockEngine::new(&rules);

    let serialized = engine.serialize();
    assert!(!serialized.is_empty(), "serialized bytes must not be empty");

    let restored = AdblockEngine::from_serialized(&serialized).expect("deserialization should succeed");
    let (blocked, _) = restored.check_network_urls(
        "https://tracker.io/collect",
        "https://news.com",
        "script",
    );
    assert!(blocked, "restored engine must still block tracker.io");
}

#[test]
fn test_malformed_rules_graceful() {
    let rules = vec![
        "".to_string(),
        "! this is a comment".to_string(),
        "   ".to_string(),
        "||valid-domain.com^".to_string(),
    ];
    let engine = AdblockEngine::new(&rules);
    let (blocked, _) = engine.check_network_urls(
        "https://valid-domain.com/ad",
        "https://clean.com",
        "script",
    );
    assert!(blocked, "valid rules in dirty filter list must still work");
}

#[test]
fn test_electron_request_type_and_initiator_normalization() {
    let rules = vec![
        "||ad-telemetry.example^$websocket".to_string(),
        "/ads-ws$websocket".to_string(),
        "||beacon.tracker.example^$xmlhttprequest".to_string(),
    ];
    let engine = AdblockEngine::new(&rules);

    // Electron passes camelCase 'webSocket' or 'other' with ws:// scheme and sometimes 'about:blank' source_url
    let (ws_blocked_scheme, _) = engine.check_network_urls(
        "ws://127.0.0.1:54321/ads-ws",
        "about:blank",
        "other",
    );
    assert!(ws_blocked_scheme, "ws:// scheme must normalize to websocket and match /ads-ws$websocket even with about:blank initiator");

    let (ws_blocked_camel, _) = engine.check_network_urls(
        "https://ad-telemetry.example/socket",
        "",
        "webSocket",
    );
    assert!(ws_blocked_camel, "Electron camelCase webSocket must normalize to websocket");

    let (xhr_blocked, _) = engine.check_network_urls(
        "https://beacon.tracker.example/collect",
        "https://app.example.com",
        "xhr",
    );
    assert!(xhr_blocked, "Electron xhr must normalize to xmlhttprequest");
}

#[test]
fn test_brave_adblock_resources_redirect_and_scriptlets() {
    let resources_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../app/assets/adblock_resources.json");
    let resources_json = std::fs::read_to_string(&resources_path)
        .expect("app/assets/adblock_resources.json must exist");

    let rules = vec![
        "||doubleclick.net/instream/ad_status.js$script,redirect=noopjs".to_string(),
        "example.com##+js(set-constant, adsBlocked, false)".to_string(),
        "example.com##.ad-slot-banner".to_string(),
    ];
    let mut engine = AdblockEngine::new(&rules);
    let count = engine
        .use_resources_json(&resources_json)
        .expect("229 Brave adblock resources should parse cleanly");
    assert!(count >= 200, "Expected >= 200 Brave defuser resources, got {count}");
    assert_eq!(engine.resource_count(), count);

    let net_res = engine
        .check_network_request_detailed(
            "https://doubleclick.net/instream/ad_status.js",
            "https://www.youtube.com/watch?v=test",
            "script",
        )
        .expect("network check should succeed");
    assert!(net_res.matched, "redirect rule should report matched=true");
    let redirect_uri = net_res.redirect.expect("noopjs redirect data URI must be present");
    assert!(
        redirect_uri.starts_with("data:"),
        "Expected data: URI redirect from Brave resources, got {redirect_uri}"
    );

    let cosmetics = engine.cosmetic_resources("https://example.com/article");
    assert!(
        cosmetics.hide_selectors.contains(&".ad-slot-banner".to_string()),
        "CSS hide selector must be present"
    );
    assert!(
        !cosmetics.injected_script.trim().is_empty(),
        "+js(set-constant, ...) scriptlet must compile into non-empty injected_script"
    );

    // Verify binary serialize + deserialize + resource re-attachment preserves everything
    let serialized = engine.serialize();
    let mut restored = AdblockEngine::from_serialized(&serialized)
        .expect("binary deserialization should succeed");
    restored
        .use_resources_json(&resources_json)
        .expect("re-attaching resources after deserialize should succeed");

    let restored_net = restored
        .check_network_request_detailed(
            "https://doubleclick.net/instream/ad_status.js",
            "https://www.youtube.com/watch?v=test",
            "script",
        )
        .expect("restored network check should succeed");
    assert!(restored_net.matched);
    assert!(restored_net.redirect.unwrap_or_default().starts_with("data:"));

    let restored_cosmetics = restored.cosmetic_resources("https://example.com/article");
    assert!(!restored_cosmetics.injected_script.trim().is_empty());
}

#[test]
fn test_generic_class_id_cosmetic_selectors_and_exceptions() {
    let rules = vec![
        "##.adsbygoogle".to_string(),
        "##.adsbygoogle > .ad-slot".to_string(),
        "##ins.adsbygoogle".to_string(),
        "###ad-banner".to_string(),
        "allow.example.com#@#.adsbygoogle".to_string(),
        "@@||generichide.example.com^$generichide".to_string(),
    ];
    let engine = AdblockEngine::new(&rules);

    // Normal site: tag-prefixed generic selector in hide_selectors; .class / #id selectors in hidden_class_id_selectors
    let normal_cos = engine.cosmetic_resources("https://publisher.com/story");
    assert!(!normal_cos.generichide);
    assert!(
        normal_cos.hide_selectors.contains(&"ins.adsbygoogle".to_string()),
        "Expected ins.adsbygoogle in url hide_selectors: {:?}",
        normal_cos.hide_selectors
    );
    let generic_hits = engine.hidden_class_id_selectors(
        &["adsbygoogle".to_string(), "organic-card".to_string()],
        &["ad-banner".to_string(), "main-header".to_string()],
        &normal_cos.exceptions,
    );
    assert!(
        generic_hits.contains(&".adsbygoogle".to_string()),
        "Expected .adsbygoogle in generic_hits: {generic_hits:?}"
    );
    assert!(
        generic_hits.contains(&".adsbygoogle > .ad-slot".to_string()),
        "Expected complex class rule .adsbygoogle > .ad-slot in generic_hits: {generic_hits:?}"
    );
    assert!(
        generic_hits.contains(&"#ad-banner".to_string()),
        "Expected #ad-banner in generic_hits: {generic_hits:?}"
    );

    // Site with #@#.adsbygoogle cosmetic exception
    let exc_cos = engine.cosmetic_resources("https://allow.example.com/story");
    assert!(
        exc_cos.exceptions.contains(&".adsbygoogle".to_string()),
        "exceptions must contain .adsbygoogle"
    );
    let exc_hits = engine.hidden_class_id_selectors(
        &["adsbygoogle".to_string()],
        &["ad-banner".to_string()],
        &exc_cos.exceptions,
    );
    assert!(
        !exc_hits.contains(&".adsbygoogle".to_string()),
        "#@#.adsbygoogle exception must suppress .adsbygoogle"
    );
    assert!(
        exc_hits.contains(&"#ad-banner".to_string()),
        "#ad-banner should still match on allow.example.com"
    );

    // Site with $generichide exception
    let gh_cos = engine.cosmetic_resources("https://generichide.example.com/page");
    assert!(gh_cos.generichide, "$generichide must set generichide=true");
    assert!(
        !gh_cos.hide_selectors.contains(&"ins.adsbygoogle".to_string()),
        "$generichide must also suppress misc_generic_selectors like ins.adsbygoogle"
    );
}

#[test]
fn test_corrupt_or_truncated_serialized_cache_returns_err() {
    let rules = vec!["||tracker.example^".to_string()];
    let engine = AdblockEngine::new(&rules);
    let valid_bytes = engine.serialize();
    assert!(valid_bytes.len() > 16);

    // Garbage header
    assert!(AdblockEngine::from_serialized(b"CORRUPT_HEADER_BYTES").is_err());

    // Empty slice
    assert!(AdblockEngine::from_serialized(&[]).is_err());

    // Truncated mid-stream (simulating SIGKILL / power loss during non-atomic write)
    let truncated = &valid_bytes[..valid_bytes.len() / 3];
    assert!(AdblockEngine::from_serialized(truncated).is_err());
}

#[test]
fn test_method_filter_get_vs_post() {
    let rules = vec![
        r"/\.googlevideo\.com\/videoplayback\?expire=/$xhr,3p,method=get,domain=www.youtube.com"
            .to_string(),
    ];
    let engine = AdblockEngine::new(&rules);

    let get_res = engine
        .check_network_request_detailed_with_method(
            "https://rr1---sn-q4fl6nlz.googlevideo.com/videoplayback?expire=1700000000&id=1",
            "https://www.youtube.com/watch?v=test",
            "xmlhttprequest",
            "GET",
        )
        .expect("GET check should succeed");
    assert!(get_res.matched, "$method=get rule must match GET request");

    let post_res = engine
        .check_network_request_detailed_with_method(
            "https://rr1---sn-q4fl6nlz.googlevideo.com/videoplayback?expire=1700000000&id=1",
            "https://www.youtube.com/watch?v=test",
            "xmlhttprequest",
            "POST",
        )
        .expect("POST check should succeed");
    assert!(
        !post_res.matched,
        "$method=get rule must NOT match POST request"
    );
}

