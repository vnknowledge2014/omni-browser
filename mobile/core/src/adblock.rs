use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;

pub const MAX_WK_RULES: usize = 50_000;

/// Curated cold-boot built-in AdGuard / EasyList / EasyPrivacy blocklist domains.
pub const BUILTIN_BLOCK_DOMAINS: &[&str] = &[
    "doubleclick.net",
    "googlesyndication.com",
    "googleadservices.com",
    "googletagservices.com",
    "googletagmanager.com",
    "google-analytics.com",
    "analytics.google.com",
    "pagead2.googlesyndication.com",
    "adservice.google.com",
    "ads.youtube.com",
    "connect.facebook.net",
    "pixel.facebook.com",
    "an.facebook.com",
    "ads-api.twitter.com",
    "analytics.twitter.com",
    "ads.tiktok.com",
    "analytics.tiktok.com",
    "ads.linkedin.com",
    "px.ads.linkedin.com",
    "bat.bing.com",
    "criteo.com",
    "criteo.net",
    "taboola.com",
    "outbrain.com",
    "pubmatic.com",
    "rubiconproject.com",
    "openx.net",
    "adnxs.com",
    "casalemedia.com",
    "amazon-adsystem.com",
    "scorecardresearch.com",
    "quantserve.com",
    "hotjar.com",
    "mixpanel.com",
    "segment.io",
    "segment.com",
    "amplitude.com",
    "clarity.ms",
    "branch.io",
    "appsflyer.com",
    "adjust.com",
    "bugsnag.com",
    "sentry-cdn.com",
    "popads.net",
    "propellerads.com",
    "mgid.com",
    "revcontent.com",
    "adroll.com",
];

/// 62+ tracking query parameters stripped automatically on http/https navigations.
pub const TRACKING_QUERY_PARAMS: &[&str] = &[
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "utm_id",
    "utm_name",
    "utm_reader",
    "utm_pubreferrer",
    "utm_swu",
    "utm_viz_id",
    "fbclid",
    "fb_action_ids",
    "fb_action_types",
    "fb_ref",
    "fb_source",
    "gclid",
    "gclsrc",
    "dclid",
    "gbraid",
    "wbraid",
    "msclkid",
    "yclid",
    "twclid",
    "ttclid",
    "li_fat_id",
    "mc_cid",
    "mc_eid",
    "igshid",
    "igsh",
    "si",
    "s_kwcid",
    "srsltid",
    "_hsenc",
    "_hsmi",
    "hsa_acc",
    "hsa_cam",
    "hsa_grp",
    "hsa_ad",
    "hsa_src",
    "hsa_tgt",
    "hsa_kw",
    "hsa_mt",
    "hsa_net",
    "hsa_ver",
    "mkt_tok",
    "oly_anon_id",
    "oly_enc_id",
    "rb_clickid",
    "scid",
    "spm",
    "ref_src",
    "ref_url",
    "vero_conv",
    "vero_id",
    "wickedid",
    "zanpid",
    "epik",
    "pk_campaign",
    "pk_kwd",
    "pk_source",
    "piwik_campaign",
    "mtm_campaign",
    "mtm_source",
    "mtm_medium",
    "__s",
];

const PROCEDURAL_TOKENS: &[&str] = &[
    ":has-text(",
    ":-abp-",
    ":xpath(",
    ":matches-css(",
    ":upward(",
    ":remove(",
    ":style(",
    ":watch-attr(",
    ":min-text-length(",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CosmeticRule {
    pub domains: Vec<String>,
    pub excluded: Vec<String>,
    pub selector: String,
    pub is_exception: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ParsedUserFilters {
    pub cosmetic_rules: Vec<CosmeticRule>,
    pub network_rules: Vec<String>,
    pub all_lines: Vec<String>,
}

pub fn normalize_cosmetic_host(raw: &str) -> String {
    let mut host = raw.trim().to_ascii_lowercase();
    if let Some(stripped) = host.strip_prefix("www.") {
        host = stripped.to_owned();
    }
    while host.ends_with('.') {
        host.pop();
    }
    host
}

pub fn host_matches_domain(host: &str, domain: &str) -> bool {
    if host.is_empty() || domain.is_empty() {
        return false;
    }
    if host == domain {
        return true;
    }
    if host.len() <= domain.len() + 1 {
        return false;
    }
    let idx = host.len() - domain.len() - 1;
    host.as_bytes().get(idx) == Some(&b'.') && host.ends_with(domain)
}

pub fn is_standard_cosmetic_selector_safe(selector: &str) -> bool {
    let sel = selector.trim();
    if sel.is_empty() || sel.len() > 1024 {
        return false;
    }
    if sel.chars().any(|c| matches!(c, '{' | '}' | ';' | '<' | '\n' | '\r')) {
        return false;
    }
    let lower = sel.to_ascii_lowercase();
    !PROCEDURAL_TOKENS.iter().any(|tok| lower.contains(tok))
}

pub fn parse_user_custom_filters(raw_text: &str) -> ParsedUserFilters {
    let mut out = ParsedUserFilters::default();
    for raw_line in raw_text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        out.all_lines.push(trimmed.to_owned());
        if trimmed.starts_with('!') {
            continue;
        }

        let ex_idx = trimmed.find("#@#");
        let hide_idx = trimmed.find("##");
        let (marker_idx, is_exception, marker_len) = match (ex_idx, hide_idx) {
            (Some(e), Some(h)) if e <= h => (e, true, 3),
            (Some(e), None) => (e, true, 3),
            (_, Some(h)) => {
                let prev = if h > 0 {
                    trimmed.as_bytes().get(h - 1).copied().unwrap_or(0)
                } else {
                    0
                };
                let next = trimmed.as_bytes().get(h + 2).copied().unwrap_or(0);
                if matches!(prev, b'$' | b'?') || matches!(next, b'+' | b'^') {
                    out.network_rules.push(trimmed.to_owned());
                    continue;
                }
                (h, false, 2)
            }
            (None, None) => {
                out.network_rules.push(trimmed.to_owned());
                continue;
            }
        };

        let lhs = trimmed[..marker_idx].trim();
        if lhs.starts_with('#') {
            continue;
        }
        let selector = trimmed[marker_idx + marker_len..].trim();
        if !is_standard_cosmetic_selector_safe(selector) {
            out.network_rules.push(trimmed.to_owned());
            continue;
        }

        let mut domains = Vec::new();
        let mut excluded = Vec::new();
        if !lhs.is_empty() {
            for tok in lhs.split(',') {
                let clean = tok.trim();
                if clean.is_empty() {
                    continue;
                }
                if let Some(neg) = clean.strip_prefix('~') {
                    let dom = normalize_cosmetic_host(neg);
                    if !dom.is_empty() {
                        excluded.push(dom);
                    }
                } else {
                    let dom = normalize_cosmetic_host(clean);
                    if !dom.is_empty() {
                        domains.push(dom);
                    }
                }
            }
        }
        out.cosmetic_rules.push(CosmeticRule {
            domains,
            excluded,
            selector: selector.to_owned(),
            is_exception,
        });
    }
    out
}

pub fn get_user_cosmetic_selectors_for_host(parsed: &ParsedUserFilters, raw_host: &str) -> Vec<String> {
    let host = normalize_cosmetic_host(raw_host);
    if host.is_empty() {
        return Vec::new();
    }
    let mut include_order: Vec<String> = Vec::new();
    let mut excluded_selectors: std::collections::HashSet<String> = std::collections::HashSet::new();

    for r in &parsed.cosmetic_rules {
        let mut matches = r.domains.is_empty()
            || r.domains.iter().any(|d| host_matches_domain(&host, d));
        if matches && r.excluded.iter().any(|ex| host_matches_domain(&host, ex)) {
            matches = false;
        }
        if !matches {
            continue;
        }
        if r.is_exception {
            excluded_selectors.insert(r.selector.clone());
        } else if !include_order.contains(&r.selector) {
            include_order.push(r.selector.clone());
        }
    }

    include_order
        .into_iter()
        .filter(|s| !excluded_selectors.contains(s))
        .collect()
}

pub fn cosmetic_css_for_host(user_rules_text: &str, raw_host: &str) -> String {
    let parsed = parse_user_custom_filters(user_rules_text);
    let selectors = get_user_cosmetic_selectors_for_host(&parsed, raw_host);
    if selectors.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    for sel in selectors {
        out.push_str(&sel);
        out.push_str(" { display: none !important; }\n");
    }
    out
}

fn escape_domain_regex(domain: &str) -> String {
    let mut out = String::with_capacity(domain.len() + 8);
    for ch in domain.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' {
            out.push(ch);
        } else if ch == '.' {
            out.push_str("\\.");
        }
    }
    out
}

fn compile_domain_network_rule(raw_rule: &str) -> Option<Value> {
    let trimmed = raw_rule.trim();
    let (is_allow, body) = if let Some(rest) = trimmed.strip_prefix("@@") {
        (true, rest)
    } else {
        (false, trimmed)
    };
    let (pattern, opts) = match body.split_once('$') {
        Some((p, o)) => (p.trim(), o.trim().to_ascii_lowercase()),
        None => (body, String::new()),
    };
    let domain_raw = pattern.strip_prefix("||")?;
    let domain_clean = domain_raw
        .trim_end_matches('^')
        .split('/')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if domain_clean.is_empty()
        || !domain_clean
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
    {
        return None;
    }

    let mut trigger = json!({
        "url-filter": format!("^https?://([a-z0-9-]+\\.)*{}", escape_domain_regex(&domain_clean)),
    });
    if opts.split(',').any(|tok| tok.trim() == "third-party") {
        trigger["load-type"] = json!(["third-party"]);
    }
    let action = if is_allow {
        json!({ "type": "ignore-previous-rules" })
    } else {
        json!({ "type": "block" })
    };
    Some(json!({ "trigger": trigger, "action": action }))
}

pub fn compile_wk_content_rule_list(user_rules_text: &str, enabled_builtin: bool) -> Value {
    let mut rules: Vec<Value> = Vec::new();
    let mut builtin_count = 0usize;
    let mut user_network_count = 0usize;
    let mut user_cosmetic_count = 0usize;

    if enabled_builtin {
        for dom in BUILTIN_BLOCK_DOMAINS {
            if rules.len() >= MAX_WK_RULES {
                break;
            }
            rules.push(json!({
                "trigger": {
                    "url-filter": format!("^https?://([a-z0-9-]+\\.)*{}", escape_domain_regex(dom)),
                    "load-type": ["third-party"]
                },
                "action": { "type": "block" }
            }));
            builtin_count += 1;
        }
    }

    let parsed = parse_user_custom_filters(user_rules_text);

    // Non-exception cosmetic rules -> native WebKit css-display-none
    for c in &parsed.cosmetic_rules {
        if rules.len() >= MAX_WK_RULES {
            break;
        }
        if c.is_exception {
            continue;
        }
        let mut trigger = json!({ "url-filter": ".*" });
        if !c.domains.is_empty() {
            let mut if_domains = Vec::with_capacity(c.domains.len());
            for d in &c.domains {
                if_domains.push(format!("*{d}"));
            }
            trigger["if-domain"] = json!(if_domains);
        } else if !c.excluded.is_empty() {
            let mut unless_domains = Vec::with_capacity(c.excluded.len());
            for d in &c.excluded {
                unless_domains.push(format!("*{d}"));
            }
            trigger["unless-domain"] = json!(unless_domains);
        }
        rules.push(json!({
            "trigger": trigger,
            "action": { "type": "css-display-none", "selector": c.selector }
        }));
        user_cosmetic_count += 1;
    }

    // User network rules (allowlist @@ rules placed after block rules as WebKit evaluates in order)
    let mut allow_rules = Vec::new();
    for line in &parsed.network_rules {
        if rules.len() + allow_rules.len() >= MAX_WK_RULES {
            break;
        }
        if let Some(compiled) = compile_domain_network_rule(line) {
            if line.trim_start().starts_with("@@") {
                allow_rules.push(compiled);
            } else {
                rules.push(compiled);
            }
            user_network_count += 1;
        }
    }
    rules.extend(allow_rules);

    // WebKit requires non-empty array if compiling
    if rules.is_empty() {
        rules.push(json!({
            "trigger": { "url-filter": "^https://omni-noop\\.invalid/" },
            "action": { "type": "block" }
        }));
    }

    json!({
        "ok": true,
        "ruleCount": rules.len(),
        "builtinCount": builtin_count,
        "userNetworkCount": user_network_count,
        "userCosmeticCount": user_cosmetic_count,
        "rulesJson": serde_json::to_string(&rules).unwrap_or_else(|_| "[]".to_owned()),
    })
}

pub fn strip_tracking_params(raw_url: &str) -> Value {
    let Ok(mut parsed) = Url::parse(raw_url.trim()) else {
        return json!({
            "ok": true,
            "url": raw_url,
            "strippedCount": 0,
            "changed": false
        });
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return json!({
            "ok": true,
            "url": raw_url,
            "strippedCount": 0,
            "changed": false
        });
    }
    let original_pairs: Vec<(String, String)> = parsed
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if original_pairs.is_empty() {
        return json!({
            "ok": true,
            "url": parsed.as_str(),
            "strippedCount": 0,
            "changed": false
        });
    }

    let mut kept = Vec::with_capacity(original_pairs.len());
    let mut stripped_count = 0usize;
    for (k, v) in original_pairs {
        let lower_k = k.to_ascii_lowercase();
        if TRACKING_QUERY_PARAMS.iter().any(|p| *p == lower_k) {
            stripped_count += 1;
        } else {
            kept.push((k, v));
        }
    }

    if stripped_count == 0 {
        return json!({
            "ok": true,
            "url": parsed.as_str(),
            "strippedCount": 0,
            "changed": false
        });
    }

    if kept.is_empty() {
        parsed.set_query(None);
    } else {
        let mut ser = parsed.query_pairs_mut();
        ser.clear();
        for (k, v) in kept {
            ser.append_pair(&k, &v);
        }
    }

    json!({
        "ok": true,
        "url": parsed.as_str(),
        "strippedCount": stripped_count,
        "changed": true
    })
}

fn parse_network_domain_rule(raw_line: &str) -> Option<(bool, String, bool)> {
    let trimmed = raw_line.trim();
    if trimmed.is_empty() || trimmed.starts_with('!') {
        return None;
    }
    let (is_allow, body) = if let Some(rest) = trimmed.strip_prefix("@@") {
        (true, rest)
    } else {
        (false, trimmed)
    };
    let (pattern, opts) = match body.split_once('$') {
        Some((p, o)) => (p.trim(), o.to_ascii_lowercase()),
        None => (body.trim(), String::new()),
    };
    let domain_part = pattern.strip_prefix("||")?;
    let domain_raw = domain_part
        .trim_end_matches('^')
        .split(['/', '?', '*'])
        .next()
        .unwrap_or("");
    let domain = normalize_cosmetic_host(domain_raw);
    if domain.is_empty() || !domain.contains('.') {
        return None;
    }
    let third_party_only = opts.split(',').any(|o| o.trim() == "third-party" || o.trim() == "3p");
    Some((is_allow, domain, third_party_only))
}

fn is_same_site_registrable(host_a: &str, host_b: &str) -> bool {
    if host_a.is_empty() || host_b.is_empty() {
        return false;
    }
    if host_a == host_b {
        return true;
    }
    fn tail2(h: &str) -> String {
        let parts: Vec<&str> = h.split('.').collect();
        if parts.len() >= 2 {
            format!("{}.{}", parts[parts.len() - 2], parts[parts.len() - 1])
        } else {
            h.to_owned()
        }
    }
    tail2(host_a) == tail2(host_b)
}

pub fn should_block_request(
    raw_url: &str,
    page_host: &str,
    user_rules: &str,
    enabled_builtin: bool,
) -> Value {
    let Ok(parsed) = Url::parse(raw_url.trim()) else {
        return json!({ "ok": true, "blocked": false, "matchedRule": "" });
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return json!({ "ok": true, "blocked": false, "matchedRule": "" });
    }
    let Some(req_host_raw) = parsed.host_str() else {
        return json!({ "ok": true, "blocked": false, "matchedRule": "" });
    };
    let req_host = normalize_cosmetic_host(req_host_raw);
    let doc_host = normalize_cosmetic_host(page_host);
    let is_third_party = !doc_host.is_empty() && !is_same_site_registrable(&req_host, &doc_host);

    let parsed_user = parse_user_custom_filters(user_rules);

    // 1. User allowlist (@@) rules take top precedence
    for line in &parsed_user.network_rules {
        if let Some((true, domain, tp_only)) = parse_network_domain_rule(line)
            && (!tp_only || is_third_party)
            && host_matches_domain(&req_host, &domain)
        {
            return json!({ "ok": true, "blocked": false, "matchedRule": line });
        }
    }

    // 2. User block rules
    for line in &parsed_user.network_rules {
        if let Some((false, domain, tp_only)) = parse_network_domain_rule(line)
            && (!tp_only || is_third_party)
            && host_matches_domain(&req_host, &domain)
        {
            return json!({ "ok": true, "blocked": true, "matchedRule": line });
        }
    }

    // 3. Built-in tracker/ad domain list (third-party or exact ad host)
    if enabled_builtin {
        for &domain in BUILTIN_BLOCK_DOMAINS {
            if host_matches_domain(&req_host, domain) {
                return json!({
                    "ok": true,
                    "blocked": true,
                    "matchedRule": format!("||{domain}^")
                });
            }
        }
    }

    json!({ "ok": true, "blocked": false, "matchedRule": "" })
}
