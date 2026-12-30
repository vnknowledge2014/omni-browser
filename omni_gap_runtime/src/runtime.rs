use std::collections::{BTreeMap, BTreeSet};
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use gap_core::clock::{Clock, SystemClock};
use gap_core::config::{
    AdaptiveEngineConfig, CUA_FORBIDDEN_SCHEMES, DEFAULT_CUA_DENIED_APPS,
    DEFAULT_CUA_MAX_ACTIONS_PER_SESSION, DEFAULT_CUA_MAX_SCREENSHOT_BYTES,
    DEFAULT_CUA_SESSION_TIMEOUT_MS, DEFAULT_ENGINE_BLOOM_FPR, DEFAULT_ENGINE_MAX_BLOOM_BYTES,
    GapConfig, MAX_CUA_MAX_ACTIONS_PER_SESSION, MAX_CUA_MAX_SCREENSHOT_BYTES,
    MAX_CUA_SESSION_TIMEOUT_MS, MIN_CUA_SESSION_TIMEOUT_MS,
};
use gap_core::context::{Budget, Principal, PrincipalKind, RequestContext, TraceCtx};
use gap_core::decision::{
    DecideBatchRequest, DecisionAnswerView, DecisionBatchView, DecisionCriterionInput,
    DecisionEvaluationService, DecisionProbabilityView, DecisionQuestionInput,
    DecisionQuestionKind, DecisionStatus,
};
use gap_core::error::GapResult;
use gap_core::filters::{MAX_FILTER_BYTES, SplitBlockBloomFilter};
use gap_core::hw_profile::{
    DEFAULT_SEMI_JOIN_SELECTIVITY_THRESHOLD, HardwareProfile, SimdTier, VectorQuantMode,
};
use gap_core::ids::{BranchId, TenantId};
use gap_core::ring::WaitStrategy;
use gap_core::runtime_profile::RuntimeTopology;
use gap_core::snapshot::TrustTier;
use gap_core::traits::BoxFuture;
use gap_core::transport_mode::{
    EndpointScheme, EndpointUri, HttpServerModeConfig, LocalIpcModeConfig, OfflineLanModeConfig,
    TransportModesConfig, TransportOrigin,
};
use gap_s1::{
    GEMINI_DECISION_1_DEFAULT_MODEL, GEMINI_DECISION_2_DEFAULT_MODEL, JEV_DEFAULT_MODEL,
    JEV_LTS_DEFAULT_MODEL, LAYA_SERVE_DEFAULT_MODEL, LAYA_SERVE_VEGA_HEAD_MAX_LEN,
    RECEPTON_LAYA_DEFAULT_MODEL,
};
use gap_sec::audit::receipt::{ReceiptVerifyOptions, verify_execution_receipt_json};
use gap_sec::audit::receipt_pqc::{
    MLDSA65_JCS_2026_CRYPTOSUITE, PqcReceiptVerifyOptions, decode_mldsa65_jwk,
    verify_execution_receipt_pqc_json,
};
use gap_sec::authz::DEFAULT_CEDAR_SCHEMA;
use gap_sec::crypto::{
    Ed25519VerifyingKey, base64_decode, base64url_decode, blake3_hash, hex_decode, hex_encode,
};
use gap_sec::manifest::ExecAllowList;
use gap_sec::pairing::{HybridPeerPublicKey, PairingError, SasConfirmation};
use gap_server::{EmbeddedGateway, EmbeddedGatewayBuilder, TransportModeController};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::artifact::{artifact_policy_json, seal_screenshot_artifact_value, validate_artifact_ref_json};
use crate::connector::{HostDispatcher, HostEmitFn, OmniBrowserConnector};

pub const GAP_RUNTIME_VERSION: &str = "2.2.0";
pub const GAP_PROTOCOL_REV: &str = "cf8fba4a";

const DECLARATIVE_PEER_TRANSPORTS: &[&str] = &["unix", "stdio", "ssh", "grpc", "http"];
const RESERVED_BRANCH_IDS: &[&str] = &["browser", "browser_cua", "computer_cua"];

fn expand_socket_path(raw: &str, default_path: PathBuf) -> PathBuf {
    let trimmed = raw.trim();
    let stripped = trimmed.strip_prefix("unix://").unwrap_or(trimmed).trim();
    if stripped.is_empty() {
        return default_path;
    }
    if stripped == "~" {
        return std::env::var_os("HOME")
            .filter(|h| !h.is_empty())
            .map(PathBuf::from)
            .unwrap_or(default_path);
    }
    if let Some(rest) = stripped.strip_prefix("~/") {
        if let Some(home) = std::env::var_os("HOME").filter(|h| !h.is_empty()) {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(stripped)
}

fn default_subgraph_uds_path(state_dir: &std::path::Path) -> PathBuf {
    if let Ok(env_sock) = std::env::var("OMNI_BROWSER_GAP_SOCKET") {
        if !env_sock.trim().is_empty() {
            let fallback = state_dir.join("omni-browser.sock");
            return expand_socket_path(&env_sock, fallback);
        }
    }
    #[cfg(unix)]
    {
        if let Some(home) = std::env::var_os("HOME").filter(|h| !h.is_empty()) {
            return PathBuf::from(home)
                .join(".gap")
                .join("run")
                .join("omni-browser.sock");
        }
    }
    state_dir.join("omni-browser.sock")
}

fn parse_subgraph_uds_config(cfg_val: &Value) -> (bool, Option<String>) {
    let sec = cfg_val
        .get("subgraphUds")
        .or_else(|| cfg_val.get("subgraph_uds"))
        .or_else(|| {
            cfg_val
                .get("transportModes")
                .or_else(|| cfg_val.get("transport_modes"))
                .and_then(|tm| tm.get("subgraphUds").or_else(|| tm.get("subgraph_uds")))
        });
    let Some(obj) = sec.and_then(Value::as_object) else {
        return (false, None);
    };
    let enabled = obj.get("enabled").and_then(Value::as_bool).unwrap_or(false);
    let socket_path = obj
        .get("socketPath")
        .or_else(|| obj.get("unix_socket"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    (enabled, socket_path)
}

struct SubgraphUdsState {
    enabled: bool,
    configured_path: Option<String>,
    bound_path: Option<PathBuf>,
    bound_by_us: bool,
    error: Option<String>,
    #[cfg(unix)]
    shutdown: Option<gap_ngc_sdk::uds::CancellationToken>,
    #[cfg(unix)]
    task: Option<tokio::task::JoinHandle<()>>,
}

impl Default for SubgraphUdsState {
    fn default() -> Self {
        Self {
            enabled: false,
            configured_path: None,
            bound_path: None,
            bound_by_us: false,
            error: None,
            #[cfg(unix)]
            shutdown: None,
            #[cfg(unix)]
            task: None,
        }
    }
}

#[derive(Debug, Clone)]
struct LocalPeerConfig {
    id: String,
    transport: String,
    endpoint: String,
    enabled: bool,
    args: Vec<String>,
    sha256: Option<String>,
    idle_ttl_ms: Option<u64>,
    ssh_identity_file: Option<String>,
    ssh_known_hosts_file: Option<String>,
}

#[derive(Debug, Clone)]
struct LocalPeerRuntimeState {
    config: LocalPeerConfig,
    status: String,
    mounted: bool,
    error: Option<String>,
}

fn toml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\0' => out.push_str("\\u0000"),
            c => out.push(c),
        }
    }
    out
}

fn parse_optional_trimmed(obj: &Value, camel: &str, snake: &str) -> Option<String> {
    obj.get(camel)
        .or_else(|| obj.get(snake))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn parse_local_peers_config(cfg_val: &Value) -> Vec<LocalPeerConfig> {
    let Some(arr) = cfg_val
        .get("localPeers")
        .or_else(|| cfg_val.get("local_peers"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            let id = obj
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("")
                .to_owned();
            let transport = obj
                .get("transport")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_default();
            let endpoint = obj
                .get("endpoint")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("")
                .to_owned();
            let enabled = obj
                .get("enabled")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let args = match obj.get("args") {
                Some(Value::Array(list)) => list
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .filter(|s| !s.is_empty())
                    .collect(),
                Some(Value::String(s)) => s
                    .split(',')
                    .map(str::trim)
                    .filter(|p| !p.is_empty())
                    .map(str::to_owned)
                    .collect(),
                _ => Vec::new(),
            };
            let sha256 = parse_optional_trimmed(item, "sha256", "sha256");
            let idle_ttl_ms = obj
                .get("idleTtlMs")
                .or_else(|| obj.get("idle_ttl_ms"))
                .and_then(Value::as_u64);
            let ssh_identity_file =
                parse_optional_trimmed(item, "sshIdentityFile", "ssh_identity_file");
            let ssh_known_hosts_file =
                parse_optional_trimmed(item, "sshKnownHostsFile", "ssh_known_hosts_file");
            Some(LocalPeerConfig {
                id,
                transport,
                endpoint,
                enabled,
                args,
                sha256,
                idle_ttl_ms,
                ssh_identity_file,
                ssh_known_hosts_file,
            })
        })
        .collect()
}

fn render_local_peer_branch_toml(peer: &LocalPeerConfig) -> String {
    let mut out = format!(
        "\n[[branches]]\nid = \"{}\"\nprotocol = \"peer\"\n[branches.peer]\ntransport = \"{}\"\nendpoint = \"{}\"\n",
        toml_escape(&peer.id),
        toml_escape(&peer.transport),
        toml_escape(&peer.endpoint),
    );
    if !peer.args.is_empty() {
        let escaped_args: Vec<String> = peer
            .args
            .iter()
            .map(|a| format!("\"{}\"", toml_escape(a)))
            .collect();
        out.push_str(&format!("args = [{}]\n", escaped_args.join(", ")));
    }
    if let Some(ref sha) = peer.sha256 {
        out.push_str(&format!("sha256 = \"{}\"\n", toml_escape(sha)));
    }
    if let Some(ttl) = peer.idle_ttl_ms {
        out.push_str(&format!("idle_ttl_ms = {ttl}\n"));
    }
    if let Some(ref id_file) = peer.ssh_identity_file {
        out.push_str(&format!(
            "ssh_identity_file = \"{}\"\n",
            toml_escape(id_file)
        ));
    }
    if let Some(ref kh_file) = peer.ssh_known_hosts_file {
        out.push_str(&format!(
            "ssh_known_hosts_file = \"{}\"\n",
            toml_escape(kh_file)
        ));
    }
    out
}

fn minimal_peer_validation_toml() -> String {
    let key_hash = "0".repeat(64);
    format!(
        r#"
profile = "dev"

[auth]
allow_anonymous = false

[storage]
sqlite_path = "/tmp/gap_validate.sqlite"

[federation]
node_id = "omni-browser-hub"
max_hops = 4

[[api_keys]]
id = "validate"
key_hash = "{key_hash}"
tenant = "default"
scopes = ["read"]
"#
    )
}

fn validate_local_peer_via_gap_config(
    base_header_toml: &str,
    peer: &LocalPeerConfig,
) -> Result<String, String> {
    if peer.id.trim().is_empty() {
        return Err("local peer `id` must be non-empty".to_owned());
    }
    if RESERVED_BRANCH_IDS.contains(&peer.id.as_str()) {
        return Err(format!(
            "local peer id `{}` conflicts with reserved built-in branch",
            peer.id
        ));
    }
    if !DECLARATIVE_PEER_TRANSPORTS.contains(&peer.transport.as_str()) {
        return Err(format!(
            "unsupported peer transport `{}` (expected unix, stdio, ssh, grpc, or http)",
            peer.transport
        ));
    }
    let branch_toml = render_local_peer_branch_toml(peer);
    let combined = format!("{base_header_toml}\n{branch_toml}");
    GapConfig::from_toml_str(&combined)
        .map(|_| branch_toml)
        .map_err(|e| e.to_string())
}

fn local_peer_state_json(state: &LocalPeerRuntimeState) -> Value {
    json!({
        "id": state.config.id,
        "transport": state.config.transport,
        "endpoint": state.config.endpoint,
        "enabled": state.config.enabled,
        "args": state.config.args,
        "sha256": state.config.sha256,
        "idleTtlMs": state.config.idle_ttl_ms,
        "sshIdentityFile": state.config.ssh_identity_file,
        "sshKnownHostsFile": state.config.ssh_known_hosts_file,
        "trustTier": "T2",
        "status": state.status,
        "mounted": state.mounted,
        "error": state.error,
    })
}

fn check_local_peer_os_health(peer: &LocalPeerConfig) -> (bool, &'static str, String) {
    match peer.transport.as_str() {
        "unix" => {
            let parsed = match EndpointUri::parse(&peer.endpoint) {
                Ok(uri) if uri.scheme() == EndpointScheme::Unix => uri,
                Ok(_) => {
                    return (
                        false,
                        "fail",
                        "unix peer endpoint must use unix:///path/to.sock (FED-020)".to_owned(),
                    );
                }
                Err(err) => return (false, "fail", format!("invalid unix URI: {}", err.reason)),
            };
            let Some(sock_path_str) = parsed.path() else {
                return (
                    false,
                    "fail",
                    "unix peer endpoint is missing socket path (FED-020)".to_owned(),
                );
            };
            let sock_path = std::path::Path::new(sock_path_str);
            let meta = match std::fs::symlink_metadata(sock_path) {
                Ok(m) => m,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    return (
                        true,
                        "warn",
                        format!("socket `{sock_path_str}` not yet listening (app offline)"),
                    );
                }
                Err(err) => {
                    return (
                        false,
                        "fail",
                        format!("failed to inspect unix socket `{sock_path_str}`: {err}"),
                    );
                }
            };
            if meta.file_type().is_symlink() {
                return (
                    false,
                    "fail",
                    "unix peer socket must not be a symlink (FED-020)".to_owned(),
                );
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::FileTypeExt;
                if !meta.file_type().is_socket() {
                    return (
                        false,
                        "fail",
                        "unix peer path is not a Unix domain socket (FED-020)".to_owned(),
                    );
                }
                return match std::os::unix::net::UnixStream::connect(sock_path) {
                    Ok(_) => (
                        true,
                        "ok",
                        format!("listening Unix socket verified: {sock_path_str}"),
                    ),
                    Err(err) => (
                        true,
                        "warn",
                        format!("socket file exists at `{sock_path_str}` but is not accepting connections yet ({err})"),
                    ),
                };
            }
            #[cfg(not(unix))]
            {
                (
                    true,
                    "warn",
                    format!("unix socket inspection skipped on non-Unix host: {sock_path_str}"),
                )
            }
        }
        "stdio" => {
            let parsed = match EndpointUri::parse(&peer.endpoint) {
                Ok(uri)
                    if matches!(uri.scheme(), EndpointScheme::Stdio | EndpointScheme::Exec)
                        && uri.host().is_none() =>
                {
                    uri
                }
                _ => {
                    return (
                        false,
                        "fail",
                        "stdio peer endpoint must use stdio:///abs/path or exec:///abs/path (FED-021)".to_owned(),
                    );
                }
            };
            let Some(bin_str) = parsed.path().filter(|p| p.starts_with('/')) else {
                return (
                    false,
                    "fail",
                    "stdio peer endpoint requires an absolute executable path (FED-021)".to_owned(),
                );
            };
            let Some(expected_sha) = peer.sha256.as_deref() else {
                return (
                    false,
                    "fail",
                    "stdio peer missing pinned 64-hex `sha256` (SEC-062)".to_owned(),
                );
            };
            let bin_path = std::path::Path::new(bin_str);
            let mut allowlist = ExecAllowList::new();
            match allowlist
                .register(bin_path, Some(expected_sha))
                .and_then(|_| allowlist.verify_before_launch(bin_path))
            {
                Ok(verified) => {
                    let prefix = &verified.sha256_hex[..12.min(verified.sha256_hex.len())];
                    (
                        true,
                        "ok",
                        format!(
                            "verified `{}` sha256={prefix}...",
                            verified.canonical_path.display()
                        ),
                    )
                }
                Err(err) => (
                    false,
                    "fail",
                    format!("allow-list verification failed for `{bin_str}`: {err}"),
                ),
            }
        }
        "ssh" => {
            for (label, maybe_path) in [
                ("ssh_identity_file", peer.ssh_identity_file.as_deref()),
                ("ssh_known_hosts_file", peer.ssh_known_hosts_file.as_deref()),
            ] {
                if let Some(p_str) = maybe_path {
                    let p = std::path::Path::new(p_str);
                    match std::fs::symlink_metadata(p) {
                        Ok(meta) if meta.file_type().is_symlink() => {
                            return (
                                false,
                                "fail",
                                format!("{label} `{p_str}` must not be a symlink (FED-022)"),
                            );
                        }
                        Ok(meta) if !meta.file_type().is_file() => {
                            return (
                                false,
                                "fail",
                                format!("{label} `{p_str}` is not a regular file (FED-022)"),
                            );
                        }
                        Err(err) => {
                            return (
                                false,
                                "fail",
                                format!("{label} `{p_str}` is missing or unreadable: {err}"),
                            );
                        }
                        Ok(_) => {}
                    }
                }
            }
            (
                true,
                "ok",
                format!("ssh peer config validated (fixed argv, FED-022): {}", peer.endpoint),
            )
        }
        _ => (
            true,
            "ok",
            format!("{} peer config validated: {}", peer.transport, peer.endpoint),
        ),
    }
}

fn simd_tier_str(tier: SimdTier) -> &'static str {
    match tier {
        SimdTier::Scalar => "scalar",
        SimdTier::Neon => "neon",
        SimdTier::NeonDotProd => "neon_dot_prod",
        SimdTier::Avx2 => "avx2",
        SimdTier::Avx512Vnni => "avx512_vnni",
    }
}

fn vector_quant_mode_str(mode: VectorQuantMode) -> &'static str {
    match mode {
        VectorQuantMode::Auto => "auto",
        VectorQuantMode::Float32 => "float32",
        VectorQuantMode::Sq8 => "sq8",
        VectorQuantMode::Binary1Bit => "binary_1bit",
    }
}

fn parse_vector_quant_mode_strict(raw: &str) -> Result<VectorQuantMode, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "auto" => Ok(VectorQuantMode::Auto),
        "float32" | "f32" => Ok(VectorQuantMode::Float32),
        "sq8" => Ok(VectorQuantMode::Sq8),
        "binary_1bit" | "binary1bit" | "1bit" => Ok(VectorQuantMode::Binary1Bit),
        other => Err(format!(
            "unsupported quantized_vector_mode `{other}` (expected auto, float32, sq8, or binary_1bit)"
        )),
    }
}

fn find_adaptive_engine_section(cfg_val: &Value) -> Option<&Value> {
    cfg_val
        .get("adaptiveEngine")
        .or_else(|| cfg_val.get("adaptive_engine"))
        .or_else(|| cfg_val.get("engine"))
}

fn parse_adaptive_engine_config(cfg_val: &Value) -> AdaptiveEngineConfig {
    let sec = find_adaptive_engine_section(cfg_val);
    let get_bool = |camel: &str, snake: &str, default: bool| -> bool {
        sec.and_then(|v| v.get(camel).or_else(|| v.get(snake)))
            .and_then(Value::as_bool)
            .unwrap_or(default)
    };
    let get_f64 = |camel: &str, snake: &str, default: f64, lo: f64, hi: f64| -> f64 {
        sec.and_then(|v| v.get(camel).or_else(|| v.get(snake)))
            .and_then(Value::as_f64)
            .filter(|n| n.is_finite())
            .map(|n| n.clamp(lo, hi))
            .unwrap_or(default)
    };
    let quant_mode = sec
        .and_then(|v| {
            v.get("quantizedVectorMode")
                .or_else(|| v.get("quantized_vector_mode"))
        })
        .and_then(Value::as_str)
        .and_then(|s| parse_vector_quant_mode_strict(s).ok())
        .unwrap_or(VectorQuantMode::Auto);
    let max_bloom_bytes = sec
        .and_then(|v| v.get("maxBloomBytes").or_else(|| v.get("max_bloom_bytes")))
        .and_then(Value::as_u64)
        .map(|n| (n as usize).clamp(1_024, MAX_FILTER_BYTES))
        .unwrap_or(DEFAULT_ENGINE_MAX_BLOOM_BYTES);

    AdaptiveEngineConfig {
        bloom_semi_join: get_bool("bloomSemiJoin", "bloom_semi_join", true),
        idempotency_shield: get_bool("idempotencyShield", "idempotency_shield", true),
        quantized_vector_mode: quant_mode,
        redactor_automaton: get_bool("redactorAutomaton", "redactor_automaton", true),
        cedar_bitset_eval: get_bool("cedarBitsetEval", "cedar_bitset_eval", true),
        slot_pool_ring: get_bool("slotPoolRing", "slot_pool_ring", true),
        semi_join_selectivity_threshold: get_f64(
            "semiJoinSelectivityThreshold",
            "semi_join_selectivity_threshold",
            DEFAULT_SEMI_JOIN_SELECTIVITY_THRESHOLD,
            0.0,
            1.0,
        ),
        bloom_fpr: get_f64("bloomFpr", "bloom_fpr", DEFAULT_ENGINE_BLOOM_FPR, 1e-6, 0.5),
        max_bloom_bytes,
    }
}

fn parse_adaptive_engine_config_strict(cfg_val: &Value) -> Result<AdaptiveEngineConfig, String> {
    let sec = find_adaptive_engine_section(cfg_val)
        .ok_or_else(|| "missing adaptiveEngine configuration object".to_owned())?;
    if !sec.is_object() {
        return Err("adaptiveEngine configuration must be a JSON object".to_owned());
    }
    let mut out = AdaptiveEngineConfig::default();
    if let Some(v) = sec.get("bloomSemiJoin").or_else(|| sec.get("bloom_semi_join")) {
        out.bloom_semi_join = v.as_bool().ok_or("engine.bloom_semi_join must be a boolean")?;
    }
    if let Some(v) = sec
        .get("idempotencyShield")
        .or_else(|| sec.get("idempotency_shield"))
    {
        out.idempotency_shield = v
            .as_bool()
            .ok_or("engine.idempotency_shield must be a boolean")?;
    }
    if let Some(v) = sec
        .get("quantizedVectorMode")
        .or_else(|| sec.get("quantized_vector_mode"))
    {
        let raw = v
            .as_str()
            .ok_or("engine.quantized_vector_mode must be a string")?;
        out.quantized_vector_mode = parse_vector_quant_mode_strict(raw)?;
    }
    if let Some(v) = sec
        .get("redactorAutomaton")
        .or_else(|| sec.get("redactor_automaton"))
    {
        out.redactor_automaton = v
            .as_bool()
            .ok_or("engine.redactor_automaton must be a boolean")?;
    }
    if let Some(v) = sec
        .get("cedarBitsetEval")
        .or_else(|| sec.get("cedar_bitset_eval"))
    {
        out.cedar_bitset_eval = v
            .as_bool()
            .ok_or("engine.cedar_bitset_eval must be a boolean")?;
    }
    if let Some(v) = sec.get("slotPoolRing").or_else(|| sec.get("slot_pool_ring")) {
        out.slot_pool_ring = v.as_bool().ok_or("engine.slot_pool_ring must be a boolean")?;
    }
    if let Some(v) = sec
        .get("semiJoinSelectivityThreshold")
        .or_else(|| sec.get("semi_join_selectivity_threshold"))
    {
        out.semi_join_selectivity_threshold = v
            .as_f64()
            .ok_or("engine.semi_join_selectivity_threshold must be a finite number")?;
    }
    if let Some(v) = sec.get("bloomFpr").or_else(|| sec.get("bloom_fpr")) {
        out.bloom_fpr = v
            .as_f64()
            .ok_or("engine.bloom_fpr must be a finite number")?;
    }
    if let Some(v) = sec.get("maxBloomBytes").or_else(|| sec.get("max_bloom_bytes")) {
        let raw = v
            .as_u64()
            .ok_or("engine.max_bloom_bytes must be a non-negative integer")?;
        out.max_bloom_bytes = usize::try_from(raw)
            .map_err(|_| "engine.max_bloom_bytes overflows usize".to_owned())?;
    }
    out.validate().map_err(|e| e.to_string())?;
    Ok(out)
}

fn negative_only_filter_self_test() -> bool {
    const SENTINELS: &[&[u8]] = &[
        b"tenant-a:op:1",
        b"tenant-a:op:2",
        b"tenant-b:op:1",
        b"tenant-b:key:alpha",
    ];
    let mut filter = SplitBlockBloomFilter::new(SENTINELS.len(), 0.01);
    for key in SENTINELS {
        filter.insert_bytes(key);
    }
    SENTINELS.iter().all(|key| filter.contains_bytes(key))
}

fn hardware_profile_json(hw: &HardwareProfile) -> Value {
    json!({
        "simdTier": simd_tier_str(hw.simd_tier),
        "logicalCores": hw.logical_cores,
        "cacheLineBytes": hw.cache_line_bytes,
        "recommendedHotShards": hw.recommended_hot_shards,
        "recommendedBgThreads": hw.recommended_bg_threads,
        "isAarch64Macos": hw.is_aarch64_macos,
        "unsafePolicy": "forbid",
    })
}

fn adaptive_engine_json(cfg: &AdaptiveEngineConfig) -> Value {
    json!({
        "bloomSemiJoin": cfg.bloom_semi_join,
        "idempotencyShield": cfg.idempotency_shield,
        "quantizedVectorMode": vector_quant_mode_str(cfg.quantized_vector_mode),
        "redactorAutomaton": cfg.redactor_automaton,
        "cedarBitsetEval": cfg.cedar_bitset_eval,
        "slotPoolRing": cfg.slot_pool_ring,
        "semiJoinSelectivityThreshold": cfg.semi_join_selectivity_threshold,
        "bloomFpr": cfg.bloom_fpr,
        "maxBloomBytes": cfg.max_bloom_bytes,
    })
}

fn build_adaptive_engine_check(hw: &HardwareProfile, cfg: &AdaptiveEngineConfig) -> (bool, Value) {
    let hw_summary = format!(
        "simd_tier={} cache_line_bytes={} logical_cores={} recommended_hot_shards={} recommended_bg_threads={} bloom_semi_join={} idempotency_shield={} quantized_vector_mode={} redactor_automaton={} cedar_bitset_eval={} slot_pool_ring={} unsafe_policy=forbid",
        simd_tier_str(hw.simd_tier),
        hw.cache_line_bytes,
        hw.logical_cores,
        hw.recommended_hot_shards,
        hw.recommended_bg_threads,
        cfg.bloom_semi_join,
        cfg.idempotency_shield,
        vector_quant_mode_str(cfg.quantized_vector_mode),
        cfg.redactor_automaton,
        cfg.cedar_bitset_eval,
        cfg.slot_pool_ring,
    );
    if let Err(err) = cfg.validate() {
        return (
            false,
            json!({
                "id": "engine.adaptive",
                "ok": false,
                "message": format!("invalid [engine] configuration: {err}; {hw_summary}")
            }),
        );
    }
    if !negative_only_filter_self_test() {
        return (
            false,
            json!({
                "id": "engine.adaptive",
                "ok": false,
                "message": format!("negative-only SplitBlockBloomFilter self-test reported false negative; {hw_summary}")
            }),
        );
    }
    (
        true,
        json!({
            "id": "engine.adaptive",
            "ok": true,
            "message": format!(
                "{hw_summary} semi_join_selectivity_threshold={} bloom_fpr={} max_bloom_bytes={} filter_self_test=ok",
                cfg.semi_join_selectivity_threshold, cfg.bloom_fpr, cfg.max_bloom_bytes
            )
        }),
    )
}

#[derive(Debug, Clone)]
struct CuaRuntimeConfig {
    browser_enabled: bool,
    cdp_endpoint: String,
    allowed_hosts: Vec<String>,
    webmcp_enabled: bool,
    browser_allow_screenshots: bool,
    browser_allow_set_of_mark: bool,
    browser_max_screenshot_bytes: u32,
    browser_max_actions: u32,
    browser_session_timeout_ms: u32,
    browser_require_approval: bool,
    browser_mask_sensitive: bool,
    computer_enabled: bool,
    isolation: String,
    driver: String,
    allow_local_desktop: bool,
    allowed_apps: Vec<String>,
    denied_apps: Vec<String>,
    computer_allow_screenshots: bool,
    computer_allow_set_of_mark: bool,
    computer_max_screenshot_bytes: u32,
    computer_max_actions: u32,
    computer_session_timeout_ms: u32,
    computer_require_approval: bool,
    computer_mask_sensitive: bool,
}

fn toml_string_array(items: &[String]) -> String {
    let inner: Vec<String> = items
        .iter()
        .map(|s| format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"")))
        .collect();
    format!("[{}]", inner.join(", "))
}

fn parse_string_list(v: Option<&Value>, fallback: &[&str]) -> Vec<String> {
    if let Some(arr) = v.and_then(Value::as_array) {
        let out: Vec<String> = arr
            .iter()
            .filter_map(Value::as_str)
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
            .collect();
        if !out.is_empty() {
            return out;
        }
    }
    fallback.iter().map(|s| (*s).to_owned()).collect()
}

fn parse_cua_config(cfg_val: &Value) -> CuaRuntimeConfig {
    let cua = cfg_val.get("cua");
    let browser = cua.and_then(|v| v.get("browser"));
    let computer = cua.and_then(|v| v.get("computer"));

    let mut allowed_apps = parse_string_list(
        computer.and_then(|v| v.get("allowedApps").or_else(|| v.get("allowed_apps"))),
        &["Notes", "Calculator", "Preview", "TextEdit"],
    );
    allowed_apps.retain(|app| {
        let low = app.trim().to_ascii_lowercase();
        let base = low.rsplit(['/', '\\']).next().unwrap_or(low.as_str());
        let stem = base.strip_suffix(".app").unwrap_or(base);
        !DEFAULT_CUA_DENIED_APPS.iter().any(|d| *d == stem)
    });
    if allowed_apps.is_empty() {
        allowed_apps = vec!["Notes".to_owned(), "Calculator".to_owned()];
    }

    let mut denied_apps: Vec<String> = DEFAULT_CUA_DENIED_APPS
        .iter()
        .map(|s| (*s).to_owned())
        .collect();
    if let Some(extra) = computer
        .and_then(|v| v.get("deniedApps").or_else(|| v.get("denied_apps")))
        .and_then(Value::as_array)
    {
        for item in extra.iter().filter_map(Value::as_str) {
            let trimmed = item.trim();
            if !trimmed.is_empty() && !denied_apps.iter().any(|d| d.eq_ignore_ascii_case(trimmed)) {
                denied_apps.push(trimmed.to_owned());
            }
        }
    }

    let allow_local_desktop = computer
        .and_then(|v| v.get("allowLocalDesktop").or_else(|| v.get("allow_local_desktop")))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let raw_isolation = computer
        .and_then(|v| v.get("isolation"))
        .and_then(Value::as_str)
        .unwrap_or("sandboxed")
        .trim()
        .to_ascii_lowercase();
    let isolation = if raw_isolation == "local_desktop" && allow_local_desktop {
        "local_desktop".to_owned()
    } else {
        "sandboxed".to_owned()
    };

    let raw_driver = computer
        .and_then(|v| v.get("driver"))
        .and_then(Value::as_str)
        .unwrap_or("sandboxed")
        .trim()
        .to_ascii_lowercase();
    let driver = match raw_driver.as_str() {
        "mac_os_ax" | "linux_at_spi" | "windows_uia" | "sandboxed" => raw_driver,
        _ => "sandboxed".to_owned(),
    };

    let clamp_u32 = |v: Option<&Value>, def: u32, lo: u32, hi: u32| -> u32 {
        v.and_then(Value::as_u64)
            .map(|n| n.clamp(u64::from(lo), u64::from(hi)) as u32)
            .unwrap_or(def)
    };

    CuaRuntimeConfig {
        browser_enabled: browser
            .and_then(|v| v.get("enabled"))
            .and_then(Value::as_bool)
            .unwrap_or(true),
        cdp_endpoint: browser
            .and_then(|v| v.get("cdpEndpoint").or_else(|| v.get("cdp_endpoint")))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("ws://127.0.0.1:9222/devtools/browser/omni")
            .to_owned(),
        allowed_hosts: browser
            .and_then(|v| v.get("allowedHosts").or_else(|| v.get("allowed_hosts")))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default(),
        webmcp_enabled: browser
            .and_then(|v| v.get("webmcpEnabled").or_else(|| v.get("webmcp_enabled")))
            .and_then(Value::as_bool)
            .unwrap_or(true),
        browser_allow_screenshots: browser
            .and_then(|v| v.get("allowScreenshots").or_else(|| v.get("allow_screenshots")))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        browser_allow_set_of_mark: browser
            .and_then(|v| v.get("allowSetOfMark").or_else(|| v.get("allow_set_of_mark")))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        browser_max_screenshot_bytes: clamp_u32(
            browser.and_then(|v| v.get("maxScreenshotBytes").or_else(|| v.get("max_screenshot_bytes"))),
            DEFAULT_CUA_MAX_SCREENSHOT_BYTES,
            1,
            MAX_CUA_MAX_SCREENSHOT_BYTES,
        ),
        browser_max_actions: clamp_u32(
            browser.and_then(|v| v.get("maxActionsPerSession").or_else(|| v.get("max_actions_per_session"))),
            DEFAULT_CUA_MAX_ACTIONS_PER_SESSION,
            1,
            MAX_CUA_MAX_ACTIONS_PER_SESSION,
        ),
        browser_session_timeout_ms: clamp_u32(
            browser.and_then(|v| v.get("sessionTimeoutMs").or_else(|| v.get("session_timeout_ms"))),
            DEFAULT_CUA_SESSION_TIMEOUT_MS,
            MIN_CUA_SESSION_TIMEOUT_MS,
            MAX_CUA_SESSION_TIMEOUT_MS,
        ),
        browser_require_approval: browser
            .and_then(|v| v.get("requireApprovalForDestructive").or_else(|| v.get("require_approval_for_destructive")))
            .and_then(Value::as_bool)
            .unwrap_or(true),
        browser_mask_sensitive: browser
            .and_then(|v| v.get("maskSensitiveFields").or_else(|| v.get("mask_sensitive_fields")))
            .and_then(Value::as_bool)
            .unwrap_or(true),
        computer_enabled: computer
            .and_then(|v| v.get("enabled"))
            .and_then(Value::as_bool)
            .unwrap_or(true),
        isolation,
        driver,
        allow_local_desktop,
        allowed_apps,
        denied_apps,
        computer_allow_screenshots: computer
            .and_then(|v| v.get("allowScreenshots").or_else(|| v.get("allow_screenshots")))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        computer_allow_set_of_mark: computer
            .and_then(|v| v.get("allowSetOfMark").or_else(|| v.get("allow_set_of_mark")))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        computer_max_screenshot_bytes: clamp_u32(
            computer.and_then(|v| v.get("maxScreenshotBytes").or_else(|| v.get("max_screenshot_bytes"))),
            DEFAULT_CUA_MAX_SCREENSHOT_BYTES,
            1,
            MAX_CUA_MAX_SCREENSHOT_BYTES,
        ),
        computer_max_actions: clamp_u32(
            computer.and_then(|v| v.get("maxActionsPerSession").or_else(|| v.get("max_actions_per_session"))),
            DEFAULT_CUA_MAX_ACTIONS_PER_SESSION,
            1,
            MAX_CUA_MAX_ACTIONS_PER_SESSION,
        ),
        computer_session_timeout_ms: clamp_u32(
            computer.and_then(|v| v.get("sessionTimeoutMs").or_else(|| v.get("session_timeout_ms"))),
            DEFAULT_CUA_SESSION_TIMEOUT_MS,
            MIN_CUA_SESSION_TIMEOUT_MS,
            MAX_CUA_SESSION_TIMEOUT_MS,
        ),
        computer_require_approval: computer
            .and_then(|v| v.get("requireApprovalForDestructive").or_else(|| v.get("require_approval_for_destructive")))
            .and_then(Value::as_bool)
            .unwrap_or(true),
        computer_mask_sensitive: computer
            .and_then(|v| v.get("maskSensitiveFields").or_else(|| v.get("mask_sensitive_fields")))
            .and_then(Value::as_bool)
            .unwrap_or(true),
    }
}

fn normalize_topology(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).unwrap_or("") {
        "thread_per_core" | "threadPerCore" => "thread_per_core",
        _ => "work_stealing",
    }
}

fn normalize_wait_strategy(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).unwrap_or("") {
        "blocking" => "blocking",
        "yield" => "yield",
        "busy_spin" | "busySpin" => "busy_spin",
        _ => "adaptive",
    }
}

fn topology_str(topology: RuntimeTopology) -> &'static str {
    match topology {
        RuntimeTopology::WorkStealing => "work_stealing",
        RuntimeTopology::ThreadPerCore => "thread_per_core",
    }
}

fn wait_strategy_str(wait: WaitStrategy) -> &'static str {
    match wait {
        WaitStrategy::Blocking => "blocking",
        WaitStrategy::Adaptive => "adaptive",
        WaitStrategy::Yield => "yield",
        WaitStrategy::BusySpin => "busy_spin",
    }
}

pub fn transport_origin_cedar_schema_str() -> String {
    transport_origin_cedar_schema()
}

pub fn default_cedar_policy_str() -> &'static str {
    default_cedar_policy()
}

fn transport_origin_cedar_schema() -> String {
    DEFAULT_CEDAR_SCHEMA.replace(
        "scopes: Set<String>",
        "scopes: Set<String>,\n    transport_origin?: String,\n    transport_uid?: Long,\n    transport_fingerprint?: String",
    )
}

fn default_cedar_policy() -> &'static str {
    r#"
        permit(
            principal,
            action in [
                Action::"Discover",
                Action::"Execute",
                Action::"Traverse",
                Action::"Mutate",
                Action::"SubmitTask",
                Action::"CancelTask",
                Action::"AdminSchema"
            ],
            resource
        ) when {
            principal.tenant == resource.tenant &&
            (!(principal has transport_origin) ||
             principal.transport_origin == "in_process" ||
             principal.transport_origin == "local_unix_socket" ||
             principal.transport_origin == "http_server")
        };

        permit(
            principal,
            action in [
                Action::"Discover",
                Action::"Execute",
                Action::"Traverse"
            ],
            resource
        ) when {
            principal.tenant == resource.tenant &&
            principal has transport_origin &&
            principal.transport_origin == "offline_lan_pqc"
        };

        @id("forbid-cross-tenant")
        forbid(
            principal,
            action,
            resource
        ) when {
            principal.tenant != resource.tenant
        };

        @id("forbid-lan-peer-host-desktop-branch")
        forbid(
            principal,
            action in [
                Action::"Discover",
                Action::"Execute",
                Action::"Traverse",
                Action::"Mutate",
                Action::"SubmitTask"
            ],
            resource is Branch
        ) when {
            principal has transport_origin &&
            principal.transport_origin == "offline_lan_pqc" &&
            resource.id == "computer_cua"
        };

        @id("forbid-lan-peer-host-desktop")
        forbid(
            principal,
            action in [
                Action::"Discover",
                Action::"Execute",
                Action::"Traverse",
                Action::"Mutate",
                Action::"SubmitTask"
            ],
            resource
        ) when {
            principal has transport_origin &&
            principal.transport_origin == "offline_lan_pqc" &&
            resource has branch &&
            resource.branch == "computer_cua"
        };

        @id("forbid-lan-peer-discover-side-effects")
        forbid(
            principal,
            action == Action::"Discover",
            resource
        ) when {
            principal has transport_origin &&
            principal.transport_origin == "offline_lan_pqc" &&
            resource has sideEffect &&
            resource.sideEffect != "NONE"
        };
    "#
}

#[derive(Debug)]
struct LocalDecisionService;

fn tokenize(text: &str) -> BTreeSet<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .map(str::to_ascii_lowercase)
        .filter(|tok| tok.len() >= 2)
        .collect()
}

fn score_option_overlap(query_tokens: &BTreeSet<String>, full_query: &str, option_text: &str) -> f32 {
    if query_tokens.is_empty() {
        return 0.1;
    }
    let opt_tokens = tokenize(option_text);
    if opt_tokens.is_empty() {
        return 0.05;
    }
    let matches = query_tokens.intersection(&opt_tokens).count() as f32;
    let coverage = matches / (query_tokens.len() as f32);
    let exact_bonus = if full_query
        .to_ascii_lowercase()
        .contains(&option_text.to_ascii_lowercase())
    {
        0.35
    } else {
        0.0
    };
    (0.05 + coverage * 0.8 + exact_bonus).min(5.0)
}

impl DecisionEvaluationService for LocalDecisionService {
    fn evaluate_decisions<'a>(
        &'a self,
        _ctx: &'a RequestContext,
        req: DecideBatchRequest,
    ) -> BoxFuture<'a, GapResult<DecisionBatchView>> {
        Box::pin(async move {
            let mut input_tokens: u64 = 0;
            let state_lower = req.state_jcs.to_ascii_lowercase();
            input_tokens += (req.state_jcs.len() as u64 / 4).max(1);

            let mut answers = Vec::with_capacity(req.questions.len());
            for q in req.questions {
                let query_text = format!("{} {}", q.instructions, state_lower);
                input_tokens += (query_text.len() as u64 / 4).max(1);
                let q_tokens = tokenize(&query_text);

                match q.kind {
                    DecisionQuestionKind::Choice | DecisionQuestionKind::Score => {
                        let criteria = if q.criteria.is_empty() {
                            vec![
                                DecisionCriterionInput {
                                    key: "allow".to_owned(),
                                    description: "allow".to_owned(),
                                },
                                DecisionCriterionInput {
                                    key: "deny".to_owned(),
                                    description: "deny".to_owned(),
                                },
                            ]
                        } else {
                            q.criteria
                        };

                        let mut raw: Vec<(String, f32)> = criteria
                            .iter()
                            .map(|c| {
                                let opt_text = format!("{} {}", c.key, c.description);
                                (c.key.clone(), score_option_overlap(&q_tokens, &query_text, &opt_text))
                            })
                            .collect();

                        let sum: f32 = raw.iter().map(|(_, s)| *s).sum::<f32>().max(0.0001);
                        let mut best_idx = 0usize;
                        let mut best_prob = -1.0f32;
                        let mut probs = Vec::with_capacity(raw.len());
                        let mut expected_score = 0.0f32;
                        for (idx, (key, score)) in raw.drain(..).enumerate() {
                            let p = score / sum;
                            if p > best_prob {
                                best_prob = p;
                                best_idx = idx;
                            }
                            expected_score += (idx as f32 + 1.0) * p;
                            probs.push(DecisionProbabilityView { key, probability: p });
                        }
                        let choice = if q.kind == DecisionQuestionKind::Choice {
                            probs.get(best_idx).map(|p| p.key.clone())
                        } else {
                            None
                        };
                        let score_val = if q.kind == DecisionQuestionKind::Score {
                            Some(expected_score)
                        } else {
                            None
                        };
                        answers.push(DecisionAnswerView {
                            key: q.key,
                            kind: q.kind,
                            choice,
                            score: score_val,
                            noul: None,
                            yes: None,
                            confidence: best_prob.clamp(0.0, 1.0),
                            probabilities: probs,
                        });
                    }
                    DecisionQuestionKind::Noul => {
                        let (true_text, false_text) = if q.criteria.len() == 2 {
                            let t_desc = q
                                .criteria
                                .iter()
                                .find(|c| c.key == "true")
                                .map(|c| c.description.as_str())
                                .unwrap_or("true yes allow valid match ok ready safe");
                            let f_desc = q
                                .criteria
                                .iter()
                                .find(|c| c.key == "false")
                                .map(|c| c.description.as_str())
                                .unwrap_or("false no deny invalid fail block unsafe error");
                            (t_desc, f_desc)
                        } else {
                            (
                                "true yes allow valid match ok ready safe",
                                "false no deny invalid fail block unsafe error",
                            )
                        };
                        let pos_score = score_option_overlap(
                            &q_tokens,
                            &query_text,
                            true_text,
                        );
                        let neg_score = score_option_overlap(
                            &q_tokens,
                            &query_text,
                            false_text,
                        );
                        let total = (pos_score + neg_score).max(0.0001);
                        let p_true = (pos_score / total).clamp(0.0, 1.0);
                        let yes = p_true >= 0.5;
                        let conf = if yes { p_true } else { 1.0 - p_true };
                        answers.push(DecisionAnswerView {
                            key: q.key,
                            kind: DecisionQuestionKind::Noul,
                            choice: None,
                            score: None,
                            noul: Some(p_true),
                            yes: Some(yes),
                            confidence: conf.clamp(0.0, 1.0),
                            probabilities: vec![
                                DecisionProbabilityView {
                                    key: "true".to_owned(),
                                    probability: p_true,
                                },
                                DecisionProbabilityView {
                                    key: "false".to_owned(),
                                    probability: 1.0 - p_true,
                                },
                            ],
                        });
                    }
                }
            }

            Ok(DecisionBatchView {
                status: DecisionStatus::Completed,
                model: "gap-local-calibrated-s1".to_owned(),
                router: "s1:gap-local-calibrated".to_owned(),
                input_tokens,
                output_tokens: 0,
                answers,
                warning: None,
            })
        })
    }
}

pub struct OmniGapEngine {
    rt: tokio::runtime::Runtime,
    gateway: Arc<EmbeddedGateway>,
    dispatcher: Arc<HostDispatcher>,
    state_dir: PathBuf,
    _bearer_token: String,
    response_cache_enabled: bool,
    hardware_profile: HardwareProfile,
    a2a_runtime_profile: String,
    cua_config: CuaRuntimeConfig,
    cua_kill_switch: AtomicBool,
    sas_nonces: std::sync::Mutex<BTreeMap<String, [u8; 32]>>,
    local_peers: Vec<LocalPeerRuntimeState>,
    subgraph_uds: std::sync::Mutex<SubgraphUdsState>,
}

impl OmniGapEngine {
    pub fn new(config_json: &str, emitter: Option<HostEmitFn>) -> Result<Self, String> {
        let cfg_val: Value = if config_json.trim().is_empty() {
            json!({})
        } else {
            serde_json::from_str(config_json)
                .map_err(|e| format!("invalid runtime config JSON: {e}"))?
        };

        let state_dir_raw = cfg_val
            .get("stateDir")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "runtime config requires non-empty `stateDir`".to_owned())?;
        let state_dir = PathBuf::from(state_dir_raw);
        std::fs::create_dir_all(&state_dir)
            .map_err(|e| format!("failed to create stateDir `{}`: {e}", state_dir.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&state_dir, std::fs::Permissions::from_mode(0o700));
        }

        let response_cache_enabled = cfg_val
            .get("responseCacheEnabled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let bearer_token = cfg_val
            .get("bearerToken")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("gap_local_{}", Uuid::now_v7()));

        let rt_prof = cfg_val.get("runtimeProfile");
        let rt_topology = normalize_topology(
            rt_prof.and_then(|v| v.get("topology")).and_then(Value::as_str),
        );
        let rt_shards = rt_prof
            .and_then(|v| v.get("shards"))
            .and_then(Value::as_u64)
            .filter(|&n| n > 0)
            .map(|n| n.clamp(1, 1024));
        let rt_shards_line = rt_shards
            .map(|n| format!("shards = {n}\n"))
            .unwrap_or_default();
        let rt_wait = normalize_wait_strategy(
            rt_prof
                .and_then(|v| v.get("waitStrategy").or_else(|| v.get("wait_strategy")))
                .and_then(Value::as_str),
        );
        let rt_nodelay = rt_prof
            .and_then(|v| v.get("tcpNodelay").or_else(|| v.get("tcp_nodelay")))
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let rt_backlog = rt_prof
            .and_then(|v| v.get("listenBacklog").or_else(|| v.get("listen_backlog")))
            .and_then(Value::as_u64)
            .unwrap_or(1024)
            .clamp(1, 65_535);

        let fp = cfg_val.get("fastPath");
        let fp_opcache_enabled = fp
            .and_then(|v| {
                v.get("operationCacheEnabled")
                    .or_else(|| v.get("operation_cache_enabled"))
            })
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let fp_opcache_max = fp
            .and_then(|v| {
                v.get("operationCacheMaxEntries")
                    .or_else(|| v.get("operation_cache_max_entries"))
            })
            .and_then(Value::as_u64)
            .unwrap_or(4096)
            .clamp(1, 1_000_000);
        let fp_pre_parse = fp
            .and_then(|v| {
                v.get("preParseResponseCache")
                    .or_else(|| v.get("pre_parse_response_cache"))
            })
            .and_then(Value::as_bool)
            .unwrap_or(true);

        let mb = cfg_val.get("microBatch");
        let mb_enabled = mb
            .and_then(|v| v.get("enabled"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let mb_window_us = mb
            .and_then(|v| v.get("windowUs").or_else(|| v.get("window_us")))
            .and_then(Value::as_u64)
            .unwrap_or(250)
            .clamp(1, 100_000);
        let mb_max_batch = mb
            .and_then(|v| v.get("maxBatch").or_else(|| v.get("max_batch")))
            .and_then(Value::as_u64)
            .unwrap_or(64)
            .clamp(1, 4_096);
        let mb_ring_raw = mb
            .and_then(|v| v.get("ringCapacity").or_else(|| v.get("ring_capacity")))
            .and_then(Value::as_u64)
            .unwrap_or(1024)
            .clamp(2, 65_536) as usize;
        let mb_ring_capacity = mb_ring_raw.next_power_of_two().clamp(2, 65_536);
        let mb_wait = normalize_wait_strategy(
            mb.and_then(|v| v.get("waitStrategy").or_else(|| v.get("wait_strategy")))
                .and_then(Value::as_str),
        );

        let hardware_profile = HardwareProfile::detect();
        let adaptive_engine = parse_adaptive_engine_config(&cfg_val);
        let adaptive_quant_mode = vector_quant_mode_str(adaptive_engine.quantized_vector_mode);

        let a2a_runtime_profile = match cfg_val
            .get("a2a")
            .and_then(|v| v.get("runtimeProfile").or_else(|| v.get("runtime_profile")))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .as_deref()
        {
            Some("enterprise") => "enterprise".to_owned(),
            Some("lite") | None | Some("") => "lite".to_owned(),
            Some(_) => "lite".to_owned(),
        };

        let cua_config = parse_cua_config(&cfg_val);
        let mut cua_branches_toml = String::new();
        if cua_config.browser_enabled {
            let escaped_cdp = cua_config
                .cdp_endpoint
                .replace('\\', "\\\\")
                .replace('"', "\\\"");
            cua_branches_toml.push_str(&format!(
                r#"
[[branches]]
id = "browser_cua"
protocol = "browser"
[branches.browser]
cdp_endpoint = "{escaped_cdp}"
allowed_hosts = {allowed_hosts}
webmcp_enabled = {webmcp}
allow_screenshots = {allow_ss}
allow_set_of_mark = {allow_som}
max_screenshot_bytes = {max_ss}
max_actions_per_session = {max_act}
session_timeout_ms = {timeout}
require_approval_for_destructive = {req_app}
mask_sensitive_fields = {mask}
"#,
                allowed_hosts = toml_string_array(&cua_config.allowed_hosts),
                webmcp = cua_config.webmcp_enabled,
                allow_ss = cua_config.browser_allow_screenshots,
                allow_som = cua_config.browser_allow_set_of_mark,
                max_ss = cua_config.browser_max_screenshot_bytes,
                max_act = cua_config.browser_max_actions,
                timeout = cua_config.browser_session_timeout_ms,
                req_app = cua_config.browser_require_approval,
                mask = cua_config.browser_mask_sensitive,
            ));
        }
        if cua_config.computer_enabled {
            cua_branches_toml.push_str(&format!(
                r#"
[[branches]]
id = "computer_cua"
protocol = "computer"
[branches.computer]
isolation = "{isolation}"
driver = "{driver}"
allow_local_desktop = {allow_local}
allowed_apps = {allowed_apps}
denied_apps = {denied_apps}
allow_screenshots = {allow_ss}
allow_set_of_mark = {allow_som}
max_screenshot_bytes = {max_ss}
max_actions_per_session = {max_act}
session_timeout_ms = {timeout}
require_approval_for_destructive = {req_app}
mask_sensitive_fields = {mask}
"#,
                isolation = cua_config.isolation,
                driver = cua_config.driver,
                allow_local = cua_config.allow_local_desktop,
                allowed_apps = toml_string_array(&cua_config.allowed_apps),
                denied_apps = toml_string_array(&cua_config.denied_apps),
                allow_ss = cua_config.computer_allow_screenshots,
                allow_som = cua_config.computer_allow_set_of_mark,
                max_ss = cua_config.computer_max_screenshot_bytes,
                max_act = cua_config.computer_max_actions,
                timeout = cua_config.computer_session_timeout_ms,
                req_app = cua_config.computer_require_approval,
                mask = cua_config.computer_mask_sensitive,
            ));
        }

        let key_hash = hex_encode(&blake3_hash(bearer_token.as_bytes()));
        let sqlite_path = state_dir.join("gap_state.sqlite");
        let escaped_sqlite = sqlite_path.display().to_string().replace('\\', "\\\\");
        let base_toml_header = format!(
            r#"
profile = "dev"

[auth]
allow_anonymous = false

[storage]
sqlite_path = "{escaped_sqlite}"

[server]
listen = "127.0.0.1:0"
admin_listen = "127.0.0.1:0"
grpc_listen = "127.0.0.1:0"
shutdown_grace_ms = 2000

[server.runtime]
topology = "{rt_topology}"
{rt_shards_line}wait_strategy = "{rt_wait}"
tcp_nodelay = {rt_nodelay}
listen_backlog = {rt_backlog}

[federation]
node_id = "omni-browser-hub"
max_hops = 4

[gateway.response_cache]
enabled = {response_cache_enabled}
max_entries = 4096
ttl_secs = 60
max_entry_bytes = 262144

[gateway.fast_path]
operation_cache_enabled = {fp_opcache_enabled}
operation_cache_max_entries = {fp_opcache_max}
pre_parse_response_cache = {fp_pre_parse}

[exec.micro_batch]
enabled = {mb_enabled}
window_us = {mb_window_us}
max_batch = {mb_max_batch}
ring_capacity = {mb_ring_capacity}
wait_strategy = "{mb_wait}"

[engine]
bloom_semi_join = {eng_bloom_semi_join}
idempotency_shield = {eng_idempotency_shield}
quantized_vector_mode = "{adaptive_quant_mode}"
redactor_automaton = {eng_redactor_automaton}
cedar_bitset_eval = {eng_cedar_bitset_eval}
slot_pool_ring = {eng_slot_pool_ring}
semi_join_selectivity_threshold = {eng_selectivity}
bloom_fpr = {eng_bloom_fpr}
max_bloom_bytes = {eng_max_bloom_bytes}

[a2a]
runtime_profile = "{a2a_runtime_profile}"

[[api_keys]]
id = "omni-browser-local"
key_hash = "{key_hash}"
tenant = "default"
scopes = ["read", "read:all", "write", "mutate:run", "tasks:decide", "admin:schema"]
{cua_branches_toml}
"#,
            eng_bloom_semi_join = adaptive_engine.bloom_semi_join,
            eng_idempotency_shield = adaptive_engine.idempotency_shield,
            eng_redactor_automaton = adaptive_engine.redactor_automaton,
            eng_cedar_bitset_eval = adaptive_engine.cedar_bitset_eval,
            eng_slot_pool_ring = adaptive_engine.slot_pool_ring,
            eng_selectivity = adaptive_engine.semi_join_selectivity_threshold,
            eng_bloom_fpr = adaptive_engine.bloom_fpr,
            eng_max_bloom_bytes = adaptive_engine.max_bloom_bytes,
        );

        // Validate base config before layering optional declarative local peers.
        GapConfig::from_toml_str(&base_toml_header)
            .map_err(|e| format!("GapConfig error: {e}"))?;

        let parsed_local_peers = parse_local_peers_config(&cfg_val);
        let mut local_peers: Vec<LocalPeerRuntimeState> = Vec::with_capacity(parsed_local_peers.len());
        let mut seen_peer_ids: BTreeSet<String> = BTreeSet::new();
        let mut valid_peer_indices: Vec<(usize, String)> = Vec::new();
        for peer in parsed_local_peers {
            let idx = local_peers.len();
            if !peer.enabled {
                local_peers.push(LocalPeerRuntimeState {
                    config: peer,
                    status: "disabled".to_owned(),
                    mounted: false,
                    error: None,
                });
                continue;
            }
            if !peer.id.is_empty() && !seen_peer_ids.insert(peer.id.clone()) {
                local_peers.push(LocalPeerRuntimeState {
                    config: peer.clone(),
                    status: "invalid".to_owned(),
                    mounted: false,
                    error: Some(format!("duplicate local peer id `{}`", peer.id)),
                });
                continue;
            }
            match validate_local_peer_via_gap_config(&base_toml_header, &peer) {
                Ok(branch_toml) => {
                    valid_peer_indices.push((idx, branch_toml));
                    local_peers.push(LocalPeerRuntimeState {
                        config: peer,
                        status: "pending".to_owned(),
                        mounted: false,
                        error: None,
                    });
                }
                Err(err) => {
                    local_peers.push(LocalPeerRuntimeState {
                        config: peer,
                        status: "invalid".to_owned(),
                        mounted: false,
                        error: Some(err),
                    });
                }
            }
        }

        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .map_err(|e| format!("failed to initialize Tokio runtime: {e}"))?;

        let try_build_gateway = |extra_peers_toml: &str| -> Result<(EmbeddedGateway, Arc<HostDispatcher>), String> {
            let full_toml = if extra_peers_toml.is_empty() {
                base_toml_header.clone()
            } else {
                format!("{base_toml_header}\n{extra_peers_toml}")
            };
            let gap_cfg =
                GapConfig::from_toml_str(&full_toml).map_err(|e| format!("GapConfig error: {e}"))?;
            let dispatcher = Arc::new(HostDispatcher::new(emitter.clone()));
            let connector = OmniBrowserConnector::new(Arc::clone(&dispatcher), state_dir.clone());
            let gateway = rt.block_on(async {
                EmbeddedGatewayBuilder::from_config(gap_cfg)
                    .with_base_dir(&state_dir)
                    .with_sqlite_path(&sqlite_path)
                    .with_branch("browser", TrustTier::T0, connector)
                    .map_err(|e| format!("branch setup error: {e}"))?
                    .with_decision_service(Arc::new(LocalDecisionService))
                    .with_cedar_policy_with_schema(&transport_origin_cedar_schema(), default_cedar_policy())
                    .map_err(|e| format!("Cedar policy setup error: {e}"))?
                    .build()
                    .await
                    .map_err(|e| format!("EmbeddedGateway build error: {e}"))
            })?;
            Ok((gateway, dispatcher))
        };

        let (gateway, dispatcher) = if valid_peer_indices.is_empty() {
            try_build_gateway("")?
        } else {
            let all_peers_toml: String = valid_peer_indices
                .iter()
                .map(|(_, t)| t.as_str())
                .collect::<Vec<_>>()
                .join("\n");
            match try_build_gateway(&all_peers_toml) {
                Ok(built) => {
                    for (idx, _) in &valid_peer_indices {
                        local_peers[*idx].mounted = true;
                        local_peers[*idx].status = "mounted".to_owned();
                    }
                    built
                }
                Err(_batch_err) => {
                    let mut reachable_toml = String::new();
                    let mut reachable_indices: Vec<usize> = Vec::new();
                    for (idx, branch_toml) in &valid_peer_indices {
                        match try_build_gateway(branch_toml) {
                            Ok((probe_gw, _)) => {
                                rt.block_on(probe_gw.transport_controller().shutdown());
                                drop(probe_gw);
                                reachable_toml.push_str(branch_toml);
                                reachable_toml.push('\n');
                                reachable_indices.push(*idx);
                            }
                            Err(err) => {
                                local_peers[*idx].mounted = false;
                                local_peers[*idx].status = "offline".to_owned();
                                local_peers[*idx].error = Some(err);
                            }
                        }
                    }
                    if reachable_indices.is_empty() {
                        try_build_gateway("")?
                    } else {
                        match try_build_gateway(&reachable_toml) {
                            Ok(built) => {
                                for idx in reachable_indices {
                                    local_peers[idx].mounted = true;
                                    local_peers[idx].status = "mounted".to_owned();
                                }
                                built
                            }
                            Err(err) => {
                                for idx in reachable_indices {
                                    local_peers[idx].mounted = false;
                                    local_peers[idx].status = "offline".to_owned();
                                    local_peers[idx].error = Some(err.clone());
                                }
                                try_build_gateway("")?
                            }
                        }
                    }
                }
            }
        };

        let (sub_enabled, sub_path) = parse_subgraph_uds_config(&cfg_val);
        let engine = Self {
            rt,
            gateway: Arc::new(gateway),
            dispatcher,
            state_dir,
            _bearer_token: bearer_token,
            response_cache_enabled,
            hardware_profile,
            a2a_runtime_profile,
            cua_config,
            cua_kill_switch: AtomicBool::new(false),
            sas_nonces: std::sync::Mutex::new(BTreeMap::new()),
            local_peers,
            subgraph_uds: std::sync::Mutex::new(SubgraphUdsState::default()),
        };
        if sub_enabled {
            engine.reconcile_subgraph_uds(true, sub_path);
        } else if sub_path.is_some() {
            if let Ok(mut guard) = engine.subgraph_uds.lock() {
                guard.configured_path = sub_path;
            }
        }
        Ok(engine)
    }

    fn stop_subgraph_uds(&self) {
        #[cfg(unix)]
        let (maybe_shutdown, maybe_task, maybe_path, bound_by_us) = {
            let Ok(mut guard) = self.subgraph_uds.lock() else {
                return;
            };
            let sh = guard.shutdown.take();
            let tk = guard.task.take();
            let bp = guard.bound_path.take();
            let owned = guard.bound_by_us;
            guard.bound_by_us = false;
            (sh, tk, bp, owned)
        };
        #[cfg(unix)]
        {
            if let Some(cancel) = maybe_shutdown {
                cancel.cancel();
            }
            if let Some(handle) = maybe_task {
                let _ = self.rt.block_on(handle);
            }
            if bound_by_us {
                if let Some(path) = maybe_path {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
        #[cfg(not(unix))]
        {
            if let Ok(mut guard) = self.subgraph_uds.lock() {
                guard.bound_path = None;
                guard.bound_by_us = false;
            }
        }
    }

    fn reconcile_subgraph_uds(&self, enabled: bool, configured_path: Option<String>) {
        let target = expand_socket_path(
            configured_path.as_deref().unwrap_or(""),
            default_subgraph_uds_path(&self.state_dir),
        );
        {
            if let Ok(mut guard) = self.subgraph_uds.lock() {
                if enabled && guard.bound_by_us && guard.bound_path.as_ref() == Some(&target) {
                    guard.enabled = true;
                    guard.configured_path = configured_path;
                    guard.error = None;
                    return;
                }
            }
        }

        self.stop_subgraph_uds();

        if !enabled {
            if let Ok(mut guard) = self.subgraph_uds.lock() {
                guard.enabled = false;
                guard.configured_path = configured_path;
                guard.error = None;
            }
            return;
        }

        #[cfg(unix)]
        {
            let dispatcher = Arc::clone(&self.dispatcher);
            let state_dir_for_uds = self.state_dir.clone();
            let target_for_bind = target.clone();
            let bind_res = self.rt.block_on(async move {
                let listener = gap_ngc_sdk::uds::bind_secure_uds(&target_for_bind)?;
                let owner_uid = gap_ngc_sdk::uds::socket_owner_uid(&target_for_bind)?;
                let core = Arc::new(gap_ngc_sdk::core::ServerCore::new(
                    OmniBrowserConnector::new(dispatcher, state_dir_for_uds),
                    gap_ngc_sdk::core::ServerConfig::default(),
                ));
                let cancel = gap_ngc_sdk::uds::CancellationToken::new();
                let stop_clone = cancel.clone();
                let task = tokio::spawn(async move {
                    let _ = gap_ngc_sdk::uds::serve_uds_with_listener(
                        listener,
                        owner_uid,
                        core,
                        gap_ngc_sdk::uds::UdsServeOptions::default(),
                        stop_clone,
                    )
                    .await;
                });
                Ok::<_, std::io::Error>((cancel, task))
            });
            if let Ok(mut guard) = self.subgraph_uds.lock() {
                guard.enabled = true;
                guard.configured_path = configured_path;
                match bind_res {
                    Ok((cancel, task)) => {
                        guard.bound_path = Some(target);
                        guard.bound_by_us = true;
                        guard.error = None;
                        guard.shutdown = Some(cancel);
                        guard.task = Some(task);
                    }
                    Err(err) => {
                        guard.bound_path = None;
                        guard.bound_by_us = false;
                        guard.error = Some(err.to_string());
                        guard.shutdown = None;
                        guard.task = None;
                    }
                }
            }
        }
        #[cfg(not(unix))]
        {
            if let Ok(mut guard) = self.subgraph_uds.lock() {
                guard.enabled = true;
                guard.configured_path = configured_path;
                guard.bound_path = None;
                guard.bound_by_us = false;
                guard.error = Some("unix:// desktop subgraph UDS requires a Unix host".to_owned());
            }
        }
    }

    pub fn host_reply(&self, req_id: u64, ok: bool, payload_json: &str) -> bool {
        let parsed = if payload_json.trim().is_empty() {
            Ok(Value::Null)
        } else {
            serde_json::from_str::<Value>(payload_json)
        };
        let result = match (ok, parsed) {
            (true, Ok(val)) => Ok(val),
            (true, Err(err)) => Err(format!("invalid host reply JSON: {err}")),
            (false, Ok(val)) => Err(val
                .get("error")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| val.to_string())),
            (false, Err(_)) => Err(payload_json.to_owned()),
        };
        self.dispatcher.complete(req_id, result)
    }

    fn make_in_process_context(&self) -> GapResult<RequestContext> {
        let tenant = TenantId::default_tenant();
        let mut principal = Principal::new("omni-browser-ui", PrincipalKind::Human, tenant.clone())
            .with_transport_origin(TransportOrigin::InProcess, None, None);
        principal.scopes = [
            "read".to_owned(),
            "read:all".to_owned(),
            "write".to_owned(),
            "mutate:run".to_owned(),
            "tasks:decide".to_owned(),
            "admin:schema".to_owned(),
        ]
        .into_iter()
        .collect();
        let snap = self.gateway.assembled().snapshot_handle.pin();
        RequestContext::try_new(
            Uuid::now_v7(),
            tenant,
            principal,
            Instant::now() + Duration::from_secs(30),
            Budget::new(50_000),
            TraceCtx::generate_root(true),
            0,
            None,
            snap,
        )
    }

    pub fn execute_json(&self, req_json: &str) -> Value {
        let req: Value = match serde_json::from_str(req_json) {
            Ok(v) => v,
            Err(e) => return json!({ "ok": false, "error": format!("invalid JSON: {e}") }),
        };
        let query = req.get("query").and_then(Value::as_str).unwrap_or("");
        if query.trim().is_empty() {
            return json!({ "ok": false, "error": "missing GraphQL `query` string" });
        }
        let variables = req.get("variables").cloned().unwrap_or(Value::Null);
        let operation_name = req.get("operationName").and_then(Value::as_str);

        let ctx = match self.make_in_process_context() {
            Ok(c) => c,
            Err(e) => return json!({ "ok": false, "error": e.to_string() }),
        };

        let resp = self
            .rt
            .block_on(self.gateway.execute(ctx, query, variables, operation_name));

        let is_mutation = query.trim_start().to_ascii_lowercase().starts_with("mutation");
        if is_mutation && resp.errors.is_empty() {
            if let Ok(branch_id) = BranchId::new("browser") {
                self.gateway
                    .assembled()
                    .app_state
                    .response_cache
                    .invalidate_branch(&TenantId::default_tenant(), &branch_id);
            }
        }

        let errors: Vec<Value> = resp
            .errors
            .iter()
            .map(|e| {
                json!({
                    "code": format!("{:?}", e.code()),
                    "message": e.message(),
                })
            })
            .collect();

        json!({
            "ok": errors.is_empty(),
            "gapVersion": GAP_RUNTIME_VERSION,
            "transportOrigin": "in_process",
            "data": resp.data,
            "errors": errors,
            "extensions": resp.extensions,
        })
    }

    pub fn decide_json(&self, req_json: &str) -> Value {
        let req: Value = match serde_json::from_str(req_json) {
            Ok(v) => v,
            Err(e) => return json!({ "ok": false, "error": format!("invalid decide JSON: {e}") }),
        };

        let state_val = req.get("state").cloned().unwrap_or_else(|| json!({}));
        let state_jcs = match serde_json::to_string(&state_val) {
            Ok(s) => s,
            Err(e) => return json!({ "ok": false, "error": format!("failed to serialize state: {e}") }),
        };
        let raw_questions = req
            .get("questions")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if raw_questions.is_empty() || raw_questions.len() > 64 {
            return json!({
                "ok": false,
                "error": "questions must contain between 1 and 64 items (`GQL-025`)"
            });
        }

        let mut questions = Vec::with_capacity(raw_questions.len());
        for (idx, item) in raw_questions.into_iter().enumerate() {
            let key = item
                .get("key")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| format!("q_{idx}"));
            let kind_str = item
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("CHOICE")
                .to_ascii_uppercase();
            let kind = match kind_str.as_str() {
                "CHOICE" => DecisionQuestionKind::Choice,
                "SCORE" => DecisionQuestionKind::Score,
                "NOUL" => DecisionQuestionKind::Noul,
                other => {
                    return json!({
                        "ok": false,
                        "error": format!("unsupported decision question kind `{other}`")
                    });
                }
            };
            let instructions = item
                .get("instructions")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let criteria: Vec<DecisionCriterionInput> = item
                .get("criteria")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|c| {
                            let c_key = c.get("key").and_then(Value::as_str)?;
                            let c_desc = c.get("description").and_then(Value::as_str).unwrap_or(c_key);
                            Some(DecisionCriterionInput {
                                key: c_key.to_owned(),
                                description: c_desc.to_owned(),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();

            if kind == DecisionQuestionKind::Noul && !criteria.is_empty() {
                let crit_keys: BTreeSet<&str> = criteria.iter().map(|c| c.key.as_str()).collect();
                if criteria.len() != 2 || crit_keys.len() != 2 || !crit_keys.contains("true") || !crit_keys.contains("false") {
                    return json!({
                        "ok": false,
                        "error": format!(
                            "`questions[{idx}].criteria` for NOUL must be omitted/empty or contain exact 2 keys `true` and `false` (`GQL-025`, `RTE-047`)"
                        )
                    });
                }
            }

            questions.push(DecisionQuestionInput {
                key,
                kind,
                instructions,
                criteria,
            });
        }

        let ctx = match self.make_in_process_context() {
            Ok(c) => c,
            Err(e) => return json!({ "ok": false, "error": e.to_string() }),
        };
        let batch_req = DecideBatchRequest {
            state_jcs,
            questions,
        };
        match self.rt.block_on(self.gateway.decide(&ctx, batch_req)) {
            Ok(view) => json!({
                "ok": true,
                "gapVersion": GAP_RUNTIME_VERSION,
                "result": view,
            }),
            Err(e) => json!({
                "ok": false,
                "error": e.to_string(),
            }),
        }
    }

    pub fn get_status_json(&self) -> Value {
        let controller = self.gateway.transport_controller();
        let modes_snap = controller.status();
        let active_modes = controller.active_modes();
        let snap_status = self.gateway.snapshot_cache_status();
        let assembled = self.gateway.assembled();
        let snap_gen = assembled.snapshot_handle.generation();
        let resp_cache = &assembled.app_state.response_cache;
        let cache_stats = resp_cache.stats();
        let cache_entries = resp_cache.entry_count();
        let op_cache = &assembled.app_state.operation_cache;
        let engine_op_cache = &assembled.engine.state().operation_cache;
        let same_op_cache = Arc::ptr_eq(op_cache, engine_op_cache);
        let op_cache_enabled = op_cache.is_enabled() || engine_op_cache.is_enabled();
        let op_cache_entries = if same_op_cache {
            op_cache.entry_count()
        } else {
            op_cache
                .entry_count()
                .saturating_add(engine_op_cache.entry_count())
        };
        let op_cache_hits = if same_op_cache {
            op_cache.hits()
        } else {
            op_cache.hits().saturating_add(engine_op_cache.hits())
        };
        let op_cache_misses = if same_op_cache {
            op_cache.misses()
        } else {
            op_cache.misses().saturating_add(engine_op_cache.misses())
        };
        let rt_cfg = &assembled.config.server.runtime;
        let fp_cfg = &assembled.config.gateway.fast_path;
        let mb_cfg = &assembled.config.exec.micro_batch;
        let pubkey_b64url = controller
            .lan_identity()
            .public_key()
            .ok()
            .map(|pk| (pk.fingerprint().to_prefixed_string(), pk.to_base64url()));
        let (pqc_fingerprint, pqc_pubkey) = pubkey_b64url.unwrap_or_default();
        let peers: Vec<Value> = controller
            .trust_store()
            .list()
            .into_iter()
            .map(|p| {
                json!({
                    "peerId": p.peer_id,
                    "endpoint": p.endpoint.as_str(),
                    "fingerprint": p.fingerprint.to_prefixed_string(),
                    "trustTier": format!("{:?}", p.trust_tier),
                    "status": format!("{:?}", p.status),
                    "pairedAt": p.paired_at.to_string(),
                })
            })
            .collect();

        let security_hardening = json!({
            "milestone": "M20",
            "revision": "M20-r7..r12",
            "version": GAP_RUNTIME_VERSION,
            "graphProtocolRev": GAP_PROTOCOL_REV,
            "fips204Patched": true,
            "declarativeLocalPeers": true,
            "declarativePeerTransports": DECLARATIVE_PEER_TRANSPORTS,
            "zeroUnsafeProduction": true,
            "approvalProofDomain": "gap-approval-v2",
            "permissionsPolicyWebMcp": true,
            "sqliteMode0600": true,
            "seatbeltLiteralRootFix": true,
            "linuxONofollowFix": true,
            "fragmentBombGuard": true,
            "skipIncludeAuthzGuard": true,
            "submitTaskBounded": true,
            "facadeLimitsPropagated": true,
            "foreachPersistedLimits": true,
            "m22A2aLiteProfile": self.a2a_runtime_profile == "lite",
            "m22ArtifactRefEnabled": true,
            "windowsUdsStubParity": true,
        });

        let subgraph_uds_json = match self.subgraph_uds.lock() {
            Ok(sub) => json!({
                "enabled": sub.enabled,
                "running": sub.bound_by_us && sub.bound_path.is_some(),
                "protocol": "gap.ngc.v1",
                "boundEndpoint": sub.bound_path.as_ref().map(|p| format!("unix://{}", p.display())),
                "socketPath": sub.configured_path,
                "defaultPath": default_subgraph_uds_path(&self.state_dir).display().to_string(),
                "error": sub.error,
            }),
            Err(_) => json!({
                "enabled": false,
                "running": false,
                "protocol": "gap.ngc.v1",
                "boundEndpoint": Value::Null,
                "socketPath": Value::Null,
                "defaultPath": default_subgraph_uds_path(&self.state_dir).display().to_string(),
                "error": "subgraph_uds lock poisoned",
            }),
        };

        let local_peers_json = json!({
            "supportedTransports": DECLARATIVE_PEER_TRANSPORTS,
            "defaultTrustTier": "T2",
            "configuredCount": self.local_peers.len(),
            "mountedCount": self.local_peers.iter().filter(|p| p.mounted).count(),
            "peers": self.local_peers.iter().map(local_peer_state_json).collect::<Vec<_>>(),
        });

        let cua_caps = json!({
            "specVersion": "CUA-001..CUA-016",
            "milestone": "M19",
            "browserBranchEnabled": self.cua_config.browser_enabled,
            "browserBranchId": "browser_cua",
            "computerBranchEnabled": self.cua_config.computer_enabled,
            "computerBranchId": "computer_cua",
            "browserOperations": [
                gap_ngc_browser::OP_BROWSER_SNAPSHOT_TREE,
                gap_ngc_browser::OP_BROWSER_QUERY_NODES,
                gap_ngc_browser::OP_BROWSER_NAVIGATE,
                gap_ngc_browser::OP_BROWSER_ACT,
                gap_ngc_browser::OP_BROWSER_TYPE_SECRET,
                gap_ngc_browser::OP_WEBMCP_LIST_TOOLS,
                gap_ngc_browser::OP_WEBMCP_CALL_TOOL,
                gap_ngc_browser::OP_BROWSER_CAPTURE_SCREEN,
                gap_ngc_browser::OP_BROWSER_COMPILE_MACRO
            ],
            "computerOperations": gap_ngc_computer::COMPUTER_OPERATIONS,
            "executionTierOrder": [
                "structured_api",
                "webmcp",
                "browser_ax",
                "computer_ax",
                "screenshot_fallback"
            ],
            "forbiddenSchemes": CUA_FORBIDDEN_SCHEMES,
            "deniedAppsCount": DEFAULT_CUA_DENIED_APPS.len(),
            "killSwitchTripped": self.cua_kill_switch.load(Ordering::SeqCst),
            "browser": {
                "enabled": self.cua_config.browser_enabled,
                "cdpEndpoint": self.cua_config.cdp_endpoint,
                "allowedHosts": self.cua_config.allowed_hosts,
                "webmcpEnabled": self.cua_config.webmcp_enabled,
                "allowScreenshots": self.cua_config.browser_allow_screenshots,
                "allowSetOfMark": self.cua_config.browser_allow_set_of_mark,
                "maxScreenshotBytes": self.cua_config.browser_max_screenshot_bytes,
                "maxActionsPerSession": self.cua_config.browser_max_actions,
                "sessionTimeoutMs": self.cua_config.browser_session_timeout_ms,
                "requireApprovalForDestructive": self.cua_config.browser_require_approval,
                "maskSensitiveFields": self.cua_config.browser_mask_sensitive,
            },
            "computer": {
                "enabled": self.cua_config.computer_enabled,
                "isolation": self.cua_config.isolation,
                "driver": self.cua_config.driver,
                "allowLocalDesktop": self.cua_config.allow_local_desktop,
                "allowedApps": self.cua_config.allowed_apps,
                "allowScreenshots": self.cua_config.computer_allow_screenshots,
                "allowSetOfMark": self.cua_config.computer_allow_set_of_mark,
                "maxScreenshotBytes": self.cua_config.computer_max_screenshot_bytes,
                "maxActionsPerSession": self.cua_config.computer_max_actions,
                "sessionTimeoutMs": self.cua_config.computer_session_timeout_ms,
                "requireApprovalForDestructive": self.cua_config.computer_require_approval,
                "maskSensitiveFields": self.cua_config.computer_mask_sensitive,
            }
        });

        json!({
            "ok": true,
            "gapVersion": GAP_RUNTIME_VERSION,
            "runtimeEngine": "rust-embedded-v2.2",
            "stateDir": self.state_dir.display().to_string(),
            "a2a": {
                "runtimeProfile": self.a2a_runtime_profile,
                "fleetIntrospectionEnabled": false,
                "specVersion": "PROF-001..PROF-008",
                "milestone": "M22",
            },
            "artifactPolicy": artifact_policy_json(),
            "snapshotGeneration": snap_gen,
            "snapshotCache": {
                "fromCache": snap_status.from_cache,
                "entryPath": snap_status.entry_path.display().to_string(),
                "missReason": snap_status.miss_reason.as_ref().map(|m| format!("{m:?}")),
            },
            "responseCache": {
                "enabled": self.response_cache_enabled,
                "entryCount": cache_entries,
                "hits": cache_stats.hits,
                "misses": cache_stats.misses,
                "inserts": cache_stats.inserts,
                "invalidations": cache_stats.invalidations,
                "skippedUncacheable": cache_stats.skipped_uncacheable,
            },
            "runtimeProfile": {
                "topology": topology_str(rt_cfg.topology),
                "effectiveShards": rt_cfg.effective_shards(),
                "shards": rt_cfg.shards,
                "waitStrategy": wait_strategy_str(rt_cfg.wait_strategy),
                "tcpNodelay": rt_cfg.tcp_nodelay,
                "listenBacklog": rt_cfg.listen_backlog,
            },
            "fastPath": {
                "operationCacheEnabled": fp_cfg.operation_cache_enabled,
                "operationCacheMaxEntries": fp_cfg.operation_cache_max_entries,
                "preParseResponseCache": fp_cfg.pre_parse_response_cache,
                "operationCache": {
                    "enabled": op_cache_enabled,
                    "entryCount": op_cache_entries,
                    "hits": op_cache_hits,
                    "misses": op_cache_misses,
                },
            },
            "microBatch": {
                "enabled": mb_cfg.enabled,
                "windowUs": mb_cfg.window_us,
                "maxBatch": mb_cfg.max_batch,
                "ringCapacity": mb_cfg.ring_capacity,
                "waitStrategy": wait_strategy_str(mb_cfg.wait_strategy),
            },
            "wireFraming": {
                "gapbMagic": "GAPB",
                "gapbVersion": 1,
                "autoNegotiatedDualFraming": true,
                "supportedModes": ["ndjson", "gapb-v1"],
                "pipelinedBatch": true,
            },
            "transportModes": {
                "activeModeCount": modes_snap.active_mode_count,
                "subgraphUds": subgraph_uds_json,
                "localIpc": {
                    "enabled": modes_snap.local_ipc.enabled,
                    "boundEndpoint": modes_snap.local_ipc.bound_endpoint,
                    "socketPath": active_modes.local_ipc.unix_socket,
                    "activeConnections": modes_snap.local_ipc.active_connections,
                },
                "offlineLan": {
                    "enabled": modes_snap.offline_lan.enabled,
                    "boundEndpoint": modes_snap.offline_lan.bound_endpoint,
                    "listen": active_modes.offline_lan.listen,
                    "activeConnections": modes_snap.offline_lan.active_connections,
                },
                "httpServer": {
                    "enabled": modes_snap.http_server.enabled,
                    "boundEndpoint": modes_snap.http_server.bound_endpoint,
                    "auxiliaryEndpoint": modes_snap.http_server.auxiliary_endpoint,
                    "activeConnections": modes_snap.http_server.active_connections,
                },
                "pairedPeers": modes_snap.paired_peers,
            },
            "lanNodeId": controller.lan_node_id(),
            "pqcFingerprint": pqc_fingerprint,
            "pqcPublicKey": pqc_pubkey,
            "pairedPeers": peers,
            "system1Capabilities": {
                "protocolRevision": "m18-s1-decision-v2",
                "noulCriteriaExactTrueFalse": true,
                "vegaMaxLen": LAYA_SERVE_VEGA_HEAD_MAX_LEN,
                "pqcTlsModes": ["hybrid_preferred", "hybrid_strict", "classical_only"],
                "providers": [
                    {
                        "id": "auto",
                        "endpointPath": "/v1/systemone",
                        "defaultEndpoint": "http://127.0.0.1:11434",
                        "defaultModel": "laya:322m-multilingual-bf16"
                    },
                    {
                        "id": "ollama",
                        "endpointPath": "/v1/systemone",
                        "defaultEndpoint": "http://127.0.0.1:11434",
                        "defaultModel": "laya:322m-multilingual-bf16"
                    },
                    {
                        "id": "laya_serve",
                        "endpointPath": "/v1/systemone",
                        "defaultModel": LAYA_SERVE_DEFAULT_MODEL,
                        "vegaMaxLen": LAYA_SERVE_VEGA_HEAD_MAX_LEN
                    },
                    {
                        "id": "receptron_laya",
                        "endpointPath": "/systemOne",
                        "defaultModel": RECEPTON_LAYA_DEFAULT_MODEL
                    },
                    {
                        "id": "jev_lts",
                        "endpointPath": "/v1/systemone",
                        "defaultModel": JEV_LTS_DEFAULT_MODEL
                    },
                    {
                        "id": "jev",
                        "endpointPath": "/v1/systemone",
                        "defaultModel": JEV_DEFAULT_MODEL
                    },
                    {
                        "id": "gemini_decisions",
                        "endpointPath": "/v1beta/decisions",
                        "defaultModel": GEMINI_DECISION_2_DEFAULT_MODEL
                    },
                    {
                        "id": "gemini_decision_1",
                        "endpointPath": "/v1beta/decisions",
                        "defaultModel": GEMINI_DECISION_1_DEFAULT_MODEL
                    }
                ]
            },
            "hardwareProfile": hardware_profile_json(&self.hardware_profile),
            "adaptiveEngine": adaptive_engine_json(&assembled.config.engine),
            "localPeers": local_peers_json,
            "cuaCapabilities": cua_caps,
            "securityHardening": security_hardening,
        })
    }

    pub fn cua_doctor_json(&self, req_json: &str) -> Value {
        let req: Value = if req_json.trim().is_empty() {
            json!({})
        } else {
            match serde_json::from_str(req_json) {
                Ok(v) => v,
                Err(e) => {
                    return json!({
                        "ok": false,
                        "healthy": false,
                        "error": format!("invalid cua_doctor JSON: {e}")
                    });
                }
            }
        };

        let action = req
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("doctor")
            .trim()
            .to_ascii_lowercase();

        match action.as_str() {
            "discover_local_sockets" => {
                let default_run_dir = std::env::var_os("HOME")
                    .filter(|h| !h.is_empty())
                    .map(|h| PathBuf::from(h).join(".gap").join("run"))
                    .unwrap_or_else(|| self.state_dir.clone());
                let run_dir = req
                    .get("runDir")
                    .or_else(|| req.get("run_dir"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| expand_socket_path(s, default_run_dir.clone()))
                    .unwrap_or(default_run_dir);
                let self_bound = self
                    .subgraph_uds
                    .lock()
                    .ok()
                    .and_then(|g| g.bound_path.clone());
                let mut sockets: Vec<Value> = Vec::new();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::FileTypeExt;
                    if let Ok(entries) = std::fs::read_dir(&run_dir) {
                        for entry in entries.flatten() {
                            let path = entry.path();
                            let file_name = entry.file_name().to_string_lossy().into_owned();
                            if !file_name.ends_with(".sock") || file_name == "hub.sock" {
                                continue;
                            }
                            if self_bound.as_ref() == Some(&path) {
                                continue;
                            }
                            if self_bound.is_none()
                                && path == default_subgraph_uds_path(&self.state_dir)
                            {
                                continue;
                            }
                            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                                continue;
                            };
                            if meta.file_type().is_symlink() || !meta.file_type().is_socket() {
                                continue;
                            }
                            let listening = std::os::unix::net::UnixStream::connect(&path).is_ok();
                            let stem = file_name
                                .strip_suffix(".sock")
                                .unwrap_or(&file_name)
                                .to_ascii_lowercase();
                            let id: String = stem
                                .chars()
                                .map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' })
                                .collect();
                            sockets.push(json!({
                                "id": id,
                                "fileName": file_name,
                                "path": path.display().to_string(),
                                "endpoint": format!("unix://{}", path.display()),
                                "listening": listening,
                            }));
                        }
                    }
                    sockets.sort_by(|a, b| {
                        a.get("id")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .cmp(b.get("id").and_then(Value::as_str).unwrap_or(""))
                    });
                }
                return json!({
                    "ok": true,
                    "runDir": run_dir.display().to_string(),
                    "selfSocket": self_bound.map(|p| p.display().to_string()),
                    "sockets": sockets,
                });
            }
            "local_peers_doctor" => {
                let peers_to_check: Vec<LocalPeerConfig> = if req.get("localPeers").is_some()
                    || req.get("local_peers").is_some()
                {
                    parse_local_peers_config(&req)
                } else {
                    self.local_peers.iter().map(|p| p.config.clone()).collect()
                };
                let base_toml = minimal_peer_validation_toml();
                let mut checks: Vec<Value> = Vec::new();
                let mut all_ok = true;
                let mut seen_ids: BTreeSet<String> = BTreeSet::new();
                if peers_to_check.is_empty() {
                    checks.push(json!({
                        "id": "peers.declarative_local",
                        "ok": true,
                        "status": "ok",
                        "message": "No declarative local/IPC/SSH peers configured (transports ready: unix, stdio, ssh, grpc, http; default T2)"
                    }));
                } else {
                    for (idx, peer) in peers_to_check.iter().enumerate() {
                        let check_id = if peer.id.is_empty() {
                            format!("peer.{idx}")
                        } else {
                            format!("peer.{}", peer.id)
                        };
                        if !peer.enabled {
                            checks.push(json!({
                                "id": check_id,
                                "ok": true,
                                "status": "ok",
                                "message": format!("peer `{}` ({}) is disabled", peer.id, peer.transport)
                            }));
                            continue;
                        }
                        if !peer.id.is_empty() && !seen_ids.insert(peer.id.clone()) {
                            all_ok = false;
                            checks.push(json!({
                                "id": check_id,
                                "ok": false,
                                "status": "fail",
                                "message": format!("duplicate local peer id `{}`", peer.id)
                            }));
                            continue;
                        }
                        if let Err(err) = validate_local_peer_via_gap_config(&base_toml, peer) {
                            all_ok = false;
                            checks.push(json!({
                                "id": check_id,
                                "ok": false,
                                "status": "fail",
                                "message": err
                            }));
                            continue;
                        }
                        let (ok, status, msg) = check_local_peer_os_health(peer);
                        if !ok {
                            all_ok = false;
                        }
                        checks.push(json!({
                            "id": check_id,
                            "ok": ok,
                            "status": status,
                            "message": msg
                        }));
                    }
                }
                return json!({
                    "ok": true,
                    "healthy": all_ok,
                    "gapVersion": GAP_RUNTIME_VERSION,
                    "graphProtocolRev": GAP_PROTOCOL_REV,
                    "specVersion": "FED-020..FED-022,SEC-062,TM-08",
                    "checks": checks
                });
            }
            "adaptive_doctor" => {
                let (eff_cfg, parse_err) = if find_adaptive_engine_section(&req).is_some() {
                    match parse_adaptive_engine_config_strict(&req) {
                        Ok(cfg) => (cfg, None),
                        Err(err) => (self.gateway.assembled().config.engine.clone(), Some(err)),
                    }
                } else {
                    (self.gateway.assembled().config.engine.clone(), None)
                };
                if let Some(err) = parse_err {
                    return json!({
                        "ok": true,
                        "healthy": false,
                        "gapVersion": GAP_RUNTIME_VERSION,
                        "milestone": "M21",
                        "specVersion": "OPT-001..OPT-016",
                        "hardwareProfile": hardware_profile_json(&self.hardware_profile),
                        "adaptiveEngine": adaptive_engine_json(&eff_cfg),
                        "checks": [{
                            "id": "engine.adaptive",
                            "ok": false,
                            "message": format!("invalid [engine] configuration: {err}")
                        }]
                    });
                }
                let (healthy, check) =
                    build_adaptive_engine_check(&self.hardware_profile, &eff_cfg);
                return json!({
                    "ok": true,
                    "healthy": healthy,
                    "gapVersion": GAP_RUNTIME_VERSION,
                    "milestone": "M21",
                    "specVersion": "OPT-001..OPT-016",
                    "hardwareProfile": hardware_profile_json(&self.hardware_profile),
                    "adaptiveEngine": adaptive_engine_json(&eff_cfg),
                    "checks": [check]
                });
            }
            "trip_kill_switch" => {
                self.cua_kill_switch.store(true, Ordering::SeqCst);
                return json!({
                    "ok": true,
                    "action": "trip_kill_switch",
                    "killSwitchTripped": true,
                    "gapVersion": GAP_RUNTIME_VERSION
                });
            }
            "reset_kill_switch" => {
                self.cua_kill_switch.store(false, Ordering::SeqCst);
                return json!({
                    "ok": true,
                    "action": "reset_kill_switch",
                    "killSwitchTripped": false,
                    "gapVersion": GAP_RUNTIME_VERSION
                });
            }
            "compile_macro" => {
                let target = req
                    .get("target")
                    .and_then(Value::as_str)
                    .unwrap_or("browser")
                    .to_ascii_lowercase();
                let name = req
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("macro");
                let trace_val = req.get("trace").cloned().unwrap_or_else(|| json!([]));
                if target == "computer" {
                    let parsed: Result<Vec<gap_ngc_computer::ActionTraceEntry>, _> =
                        serde_json::from_value(trace_val);
                    return match parsed {
                        Ok(entries) => {
                            let redactor = gap_sec::vault::Redactor::default();
                            match gap_ngc_computer::compile_macro(name, &entries, &redactor) {
                                Ok(compiled) => json!({
                                    "ok": true,
                                    "target": "computer",
                                    "macro": compiled,
                                    "gapVersion": GAP_RUNTIME_VERSION
                                }),
                                Err(err) => json!({
                                    "ok": false,
                                    "target": "computer",
                                    "error": err.to_string(),
                                    "gapVersion": GAP_RUNTIME_VERSION
                                }),
                            }
                        }
                        Err(err) => json!({
                            "ok": false,
                            "target": "computer",
                            "error": format!("invalid computer trace: {err}")
                        }),
                    };
                }
                let parsed: Result<Vec<gap_ngc_browser::ActionTraceEntry>, _> =
                    serde_json::from_value(trace_val);
                return match parsed {
                    Ok(entries) => match gap_ngc_browser::compile_browser_macro(name, &entries) {
                        Ok(compiled) => json!({
                            "ok": true,
                            "target": "browser",
                            "macro": compiled,
                            "gapVersion": GAP_RUNTIME_VERSION
                        }),
                        Err(err) => json!({
                            "ok": false,
                            "target": "browser",
                            "error": err.to_string(),
                            "gapVersion": GAP_RUNTIME_VERSION
                        }),
                    },
                    Err(err) => json!({
                        "ok": false,
                        "target": "browser",
                        "error": format!("invalid browser trace: {err}")
                    }),
                };
            }
            _ => {}
        }

        let eff_cfg = if req.get("cua").is_some() {
            parse_cua_config(&req)
        } else {
            self.cua_config.clone()
        };
        let profile = req
            .get("profile")
            .and_then(Value::as_str)
            .unwrap_or("dev")
            .trim()
            .to_ascii_lowercase();

        let mut checks: Vec<Value> = Vec::new();
        let mut all_ok = true;

        let cdp_lower = eff_cfg.cdp_endpoint.trim().to_ascii_lowercase();
        let cdp_forbidden = CUA_FORBIDDEN_SCHEMES.iter().any(|s| cdp_lower.starts_with(s));
        let cdp_userinfo = cdp_lower.contains('@') && cdp_lower.contains("://");
        let cdp_valid_scheme = cdp_lower.starts_with("ws://")
            || cdp_lower.starts_with("wss://")
            || cdp_lower.starts_with("http://")
            || cdp_lower.starts_with("https://");
        let cdp_ok = !eff_cfg.browser_enabled || (cdp_valid_scheme && !cdp_forbidden && !cdp_userinfo);
        if !cdp_ok {
            all_ok = false;
        }
        checks.push(json!({
            "id": "CUA-003.browser_cdp_endpoint",
            "ok": cdp_ok,
            "message": if cdp_ok {
                format!("CDP endpoint validated: {}", eff_cfg.cdp_endpoint)
            } else {
                format!("Forbidden or invalid CDP endpoint: {}", eff_cfg.cdp_endpoint)
            }
        }));

        let raw_apps = req
            .get("cua")
            .and_then(|c| c.get("computer"))
            .and_then(|c| c.get("allowedApps").or_else(|| c.get("allowed_apps")))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_else(|| eff_cfg.allowed_apps.iter().cloned().map(Value::String).collect());
        let mut denied_hits: Vec<String> = Vec::new();
        for item in raw_apps.iter().filter_map(Value::as_str) {
            let low = item.trim().to_ascii_lowercase();
            let base = low.rsplit(['/', '\\']).next().unwrap_or(low.as_str());
            let stem = base.strip_suffix(".app").unwrap_or(base);
            if DEFAULT_CUA_DENIED_APPS.iter().any(|d| *d == stem) {
                denied_hits.push(item.trim().to_owned());
            }
        }
        let apps_ok = !eff_cfg.computer_enabled || (!raw_apps.is_empty() && denied_hits.is_empty());
        if !apps_ok {
            all_ok = false;
        }
        checks.push(json!({
            "id": "CUA-008.computer_allowed_apps",
            "ok": apps_ok,
            "message": if apps_ok {
                format!("{} allowlisted desktop app(s); {} built-in denied apps enforced", raw_apps.len(), DEFAULT_CUA_DENIED_APPS.len())
            } else if raw_apps.is_empty() {
                "computer.allowed_apps must be non-empty".to_owned()
            } else {
                format!("Denied secret-manager/shell app(s) found: {}", denied_hits.join(", "))
            }
        }));

        let raw_isolation = req
            .get("cua")
            .and_then(|c| c.get("computer"))
            .and_then(|c| c.get("isolation"))
            .and_then(Value::as_str)
            .unwrap_or(eff_cfg.isolation.as_str())
            .trim()
            .to_ascii_lowercase();
        let raw_allow_local = req
            .get("cua")
            .and_then(|c| c.get("computer"))
            .and_then(|c| c.get("allowLocalDesktop").or_else(|| c.get("allow_local_desktop")))
            .and_then(Value::as_bool)
            .unwrap_or(eff_cfg.allow_local_desktop);
        let iso_ok = if profile == "prod" {
            raw_isolation != "local_desktop" && !raw_allow_local
        } else {
            raw_isolation != "local_desktop" || raw_allow_local
        };
        if !iso_ok {
            all_ok = false;
        }
        checks.push(json!({
            "id": "CUA-008.isolation_profile_gate",
            "ok": iso_ok,
            "message": if iso_ok {
                format!("Isolation `{raw_isolation}` valid for profile `{profile}`")
            } else {
                format!("Isolation `{raw_isolation}` (allow_local_desktop={raw_allow_local}) fails closed for profile `{profile}`")
            }
        }));

        let bounds_ok = (1..=MAX_CUA_MAX_ACTIONS_PER_SESSION).contains(&eff_cfg.browser_max_actions)
            && (1..=MAX_CUA_MAX_ACTIONS_PER_SESSION).contains(&eff_cfg.computer_max_actions)
            && (1..=MAX_CUA_MAX_SCREENSHOT_BYTES).contains(&eff_cfg.browser_max_screenshot_bytes)
            && (1..=MAX_CUA_MAX_SCREENSHOT_BYTES).contains(&eff_cfg.computer_max_screenshot_bytes)
            && (MIN_CUA_SESSION_TIMEOUT_MS..=MAX_CUA_SESSION_TIMEOUT_MS).contains(&eff_cfg.browser_session_timeout_ms)
            && (MIN_CUA_SESSION_TIMEOUT_MS..=MAX_CUA_SESSION_TIMEOUT_MS).contains(&eff_cfg.computer_session_timeout_ms);
        if !bounds_ok {
            all_ok = false;
        }
        checks.push(json!({
            "id": "CUA-007_010.bounds",
            "ok": bounds_ok,
            "message": format!(
                "browser(maxActions={}, timeoutMs={}, maxScreenshotBytes={}) computer(maxActions={}, timeoutMs={}, maxScreenshotBytes={})",
                eff_cfg.browser_max_actions,
                eff_cfg.browser_session_timeout_ms,
                eff_cfg.browser_max_screenshot_bytes,
                eff_cfg.computer_max_actions,
                eff_cfg.computer_session_timeout_ms,
                eff_cfg.computer_max_screenshot_bytes
            )
        }));

        let kill_tripped = self.cua_kill_switch.load(Ordering::SeqCst);
        checks.push(json!({
            "id": "CUA-010.kill_switch",
            "ok": !kill_tripped,
            "message": if kill_tripped {
                "KillSwitch is TRIPPED — CUA actions paused"
            } else {
                "KillSwitch armed and ready (not tripped)"
            }
        }));

        let (adaptive_ok, adaptive_check) = build_adaptive_engine_check(
            &self.hardware_profile,
            &self.gateway.assembled().config.engine,
        );
        if !adaptive_ok {
            all_ok = false;
        }
        checks.push(adaptive_check);

        let mounted_peers = self.local_peers.iter().filter(|p| p.mounted).count();
        checks.push(json!({
            "id": "peers.declarative_local",
            "ok": true,
            "message": format!(
                "{mounted_peers}/{} declarative local peer(s) mounted (transports: unix, stdio, ssh, grpc, http; default T2)",
                self.local_peers.len()
            )
        }));

        let a2a_ok = self.a2a_runtime_profile == "lite" || self.a2a_runtime_profile == "enterprise";
        if !a2a_ok {
            all_ok = false;
        }
        checks.push(json!({
            "id": "a2a.profile",
            "ok": a2a_ok,
            "message": format!(
                "A2A runtime_profile = `{}` (fleet_introspection = false)",
                self.a2a_runtime_profile
            )
        }));

        checks.push(json!({
            "id": "artifact.policy",
            "ok": true,
            "message": "ArtifactRef (MED-001..003) active: BLAKE3 + TTL + 0600 storage, inline data:/javascript:/about:/blob: URIs forbidden"
        }));

        json!({
            "ok": true,
            "healthy": all_ok,
            "gapVersion": GAP_RUNTIME_VERSION,
            "specVersion": "CUA-001..CUA-016",
            "killSwitchTripped": kill_tripped,
            "checks": checks
        })
    }

    pub fn seal_artifact_json(&self, req_json: &str) -> Value {
        let req: Value = match serde_json::from_str(req_json) {
            Ok(v) => v,
            Err(e) => {
                return json!({
                    "ok": false,
                    "error": format!("invalid seal_artifact JSON: {e}")
                });
            }
        };
        seal_screenshot_artifact_value(&self.state_dir, &req)
    }

    pub fn set_transport_modes_json(&self, modes_json: &str) -> Value {
        let req: Value = match serde_json::from_str(modes_json) {
            Ok(v) => v,
            Err(e) => return json!({ "ok": false, "error": format!("invalid transportModes JSON: {e}") }),
        };

        if let Some(sub) = req.get("subgraphUds").or_else(|| req.get("subgraph_uds")) {
            let (cur_enabled, cur_path) = self
                .subgraph_uds
                .lock()
                .map(|g| (g.enabled, g.configured_path.clone()))
                .unwrap_or((false, None));
            let next_enabled = sub
                .get("enabled")
                .and_then(Value::as_bool)
                .unwrap_or(cur_enabled);
            let next_path = if let Some(raw_sock) = sub
                .get("socketPath")
                .or_else(|| sub.get("unix_socket"))
                .and_then(Value::as_str)
            {
                let trimmed = raw_sock.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_owned())
                }
            } else {
                cur_path
            };
            self.reconcile_subgraph_uds(next_enabled, next_path);
        }

        let has_ctrl_change = req.get("localIpc").is_some()
            || req.get("local_ipc").is_some()
            || req.get("offlineLan").is_some()
            || req.get("offline_lan").is_some()
            || req.get("httpServer").is_some()
            || req.get("http_server").is_some();
        if !has_ctrl_change {
            return self.get_status_json();
        }

        let cur = self.gateway.transport_controller().active_modes();
        let mut next = TransportModesConfig {
            local_ipc: LocalIpcModeConfig {
                enabled: cur.local_ipc.enabled,
                unix_socket: cur.local_ipc.unix_socket.clone(),
                ..cur.local_ipc
            },
            offline_lan: OfflineLanModeConfig {
                enabled: cur.offline_lan.enabled,
                listen: cur.offline_lan.listen.clone(),
                lan_allow_cidrs: cur.offline_lan.lan_allow_cidrs.clone(),
                ..cur.offline_lan
            },
            http_server: HttpServerModeConfig {
                enabled: cur.http_server.enabled,
                listen_override: cur.http_server.listen_override.clone(),
            },
        };

        if let Some(ipc) = req.get("localIpc").or_else(|| req.get("local_ipc")) {
            if let Some(enabled) = ipc.get("enabled").and_then(Value::as_bool) {
                next.local_ipc.enabled = enabled;
            }
            if let Some(sock) = ipc.get("socketPath").or_else(|| ipc.get("unix_socket")).and_then(Value::as_str) {
                let trimmed = sock.trim();
                next.local_ipc.unix_socket = if trimmed.is_empty() {
                    None
                } else {
                    Some(
                        expand_socket_path(trimmed, self.state_dir.join("hub.sock"))
                            .display()
                            .to_string(),
                    )
                };
            }
        }

        if let Some(lan) = req.get("offlineLan").or_else(|| req.get("offline_lan")) {
            if let Some(enabled) = lan.get("enabled").and_then(Value::as_bool) {
                next.offline_lan.enabled = enabled;
            }
            if let Some(listen) = lan.get("listen").and_then(Value::as_str) {
                let trimmed = listen.trim();
                if !trimmed.is_empty() {
                    next.offline_lan.listen = trimmed.to_owned();
                }
            }
            if let Some(cidrs) = lan.get("allowCidrs").or_else(|| lan.get("lan_allow_cidrs")).and_then(Value::as_array) {
                next.offline_lan.lan_allow_cidrs = cidrs
                    .iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
        }

        if let Some(http) = req.get("httpServer").or_else(|| req.get("http_server")) {
            if let Some(enabled) = http.get("enabled").and_then(Value::as_bool) {
                next.http_server.enabled = enabled;
            }
            if let Some(listen) = http.get("listenOverride").or_else(|| http.get("listen")).and_then(Value::as_str) {
                let trimmed = listen.trim();
                next.http_server.listen_override = if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_owned())
                };
            }
        }

        match self.rt.block_on(self.gateway.set_transport_modes(next)) {
            Ok(_snap) => self.get_status_json(),
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        }
    }

    pub fn lan_pairing_json(&self, action_json: &str) -> Value {
        let req: Value = match serde_json::from_str(action_json) {
            Ok(v) => v,
            Err(e) => return json!({ "ok": false, "error": format!("invalid pairing JSON: {e}") }),
        };
        let action = req.get("action").and_then(Value::as_str).unwrap_or("info");
        let controller: &Arc<TransportModeController> = self.gateway.transport_controller();
        let now = SystemClock.now_timestamp();

        match action {
            "info" => self.get_status_json(),
            "issue_qr" => {
                let endpoint = req
                    .get("endpoint")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_owned)
                    .or_else(|| controller.status().offline_lan.bound_endpoint)
                    .unwrap_or_else(|| {
                        format!("lan+pqc://{}", controller.active_modes().offline_lan.listen)
                    });
                let target_pk = match req.get("targetPublicKey").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                    Some(raw) => match HybridPeerPublicKey::from_base64url(raw.trim()) {
                        Ok(pk) => pk,
                        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
                    },
                    None => match controller.lan_identity().public_key() {
                        Ok(pk) => pk,
                        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
                    },
                };
                let ttl_ms = req
                    .get("ttlMs")
                    .and_then(Value::as_i64)
                    .unwrap_or(300_000)
                    .clamp(5_000, 86_400_000);
                let token = match controller.issue_qr_pairing_token(
                    &endpoint,
                    &target_pk,
                    now.unix_millis(),
                    ttl_ms,
                ) {
                    Ok(t) => t,
                    Err(e) => return json!({ "ok": false, "error": e.to_string() }),
                };
                match token.to_qr_uri() {
                    Ok(uri) => json!({
                        "ok": true,
                        "action": "issue_qr",
                        "qrUri": uri,
                        "endpoint": endpoint,
                        "expiresAtUnixMs": token.expires_at_unix_ms,
                    }),
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                }
            }
            "accept_qr" => {
                let Some(qr_uri) = req.get("qrUri").and_then(Value::as_str).map(str::trim) else {
                    return json!({ "ok": false, "error": "missing `qrUri`" });
                };
                let pinned_ip = req
                    .get("pinnedIp")
                    .and_then(Value::as_str)
                    .and_then(|s| s.parse::<IpAddr>().ok());
                match controller.accept_qr_pairing(qr_uri, pinned_ip, now) {
                    Ok(rec) => json!({
                        "ok": true,
                        "action": "accept_qr",
                        "peer": {
                            "peerId": rec.peer_id,
                            "endpoint": rec.endpoint.as_str(),
                            "fingerprint": rec.fingerprint.to_prefixed_string(),
                            "trustTier": format!("{:?}", rec.trust_tier),
                            "status": format!("{:?}", rec.status),
                        }
                    }),
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                }
            }
            "start_sas" => {
                let Some(pk_raw) = req.get("remotePublicKey").and_then(Value::as_str) else {
                    return json!({ "ok": false, "error": "missing `remotePublicKey`" });
                };
                let remote_pk = match HybridPeerPublicKey::from_base64url(pk_raw.trim()) {
                    Ok(pk) => pk,
                    Err(e) => return json!({ "ok": false, "error": e.to_string() }),
                };
                match controller.start_sas_pairing(&remote_pk) {
                    Ok((nonce, sas)) => {
                        let session_id = hex_encode(&nonce);
                        if let Ok(mut guard) = self.sas_nonces.lock() {
                            guard.insert(session_id.clone(), nonce);
                        }
                        json!({
                            "ok": true,
                            "action": "start_sas",
                            "sessionId": session_id,
                            "digits": sas.digits,
                            "mnemonic": sas.mnemonic,
                            "qrUri": sas.qr_uri,
                        })
                    }
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                }
            }
            "confirm_sas" => {
                let peer_id = req.get("peerId").and_then(Value::as_str).unwrap_or("").trim();
                let endpoint = req.get("endpoint").and_then(Value::as_str).unwrap_or("").trim();
                let pk_raw = req.get("remotePublicKey").and_then(Value::as_str).unwrap_or("").trim();
                let session_id = req.get("sessionId").and_then(Value::as_str).unwrap_or("").trim();
                if peer_id.is_empty() || endpoint.is_empty() || pk_raw.is_empty() || session_id.is_empty() {
                    return json!({
                        "ok": false,
                        "error": "confirm_sas requires peerId, endpoint, remotePublicKey, and sessionId"
                    });
                }
                let remote_pk = match HybridPeerPublicKey::from_base64url(pk_raw) {
                    Ok(pk) => pk,
                    Err(e) => return json!({ "ok": false, "error": e.to_string() }),
                };
                let nonce = match self.sas_nonces.lock().ok().and_then(|mut g| g.remove(session_id)) {
                    Some(n) => n,
                    None => return json!({ "ok": false, "error": "unknown or expired SAS pairing sessionId" }),
                };
                let confirmation = if let Some(digits) = req.get("digits").and_then(Value::as_str) {
                    SasConfirmation::Digits(digits.to_owned())
                } else if let Some(mnemonic) = req.get("mnemonic").and_then(Value::as_str) {
                    SasConfirmation::Mnemonic(mnemonic.to_owned())
                } else {
                    return json!({ "ok": false, "error": "confirm_sas requires `digits` or `mnemonic`" });
                };
                let pinned_ip = req
                    .get("pinnedIp")
                    .and_then(Value::as_str)
                    .and_then(|s| s.parse::<IpAddr>().ok());
                match controller.confirm_sas_pairing(
                    peer_id,
                    endpoint,
                    &remote_pk,
                    &nonce,
                    confirmation,
                    pinned_ip,
                    now,
                ) {
                    Ok(rec) => json!({
                        "ok": true,
                        "action": "confirm_sas",
                        "peer": {
                            "peerId": rec.peer_id,
                            "endpoint": rec.endpoint.as_str(),
                            "fingerprint": rec.fingerprint.to_prefixed_string(),
                            "trustTier": format!("{:?}", rec.trust_tier),
                            "status": format!("{:?}", rec.status),
                        }
                    }),
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                }
            }
            "promote" => {
                let peer_id = req.get("peerId").and_then(Value::as_str).unwrap_or("").trim();
                match controller.trust_store().promote(peer_id, now) {
                    Ok(rec) => json!({
                        "ok": true,
                        "action": "promote",
                        "peerId": rec.peer_id,
                        "trustTier": format!("{:?}", rec.trust_tier),
                    }),
                    Err(PairingError::UnknownPeer(id)) => {
                        json!({ "ok": false, "error": format!("unknown peer `{id}`") })
                    }
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                }
            }
            "revoke" => {
                let peer_id = req.get("peerId").and_then(Value::as_str).unwrap_or("").trim();
                match controller.revoke_lan_peer(peer_id) {
                    Ok(revoked) => json!({
                        "ok": true,
                        "action": "revoke",
                        "peerId": revoked.peer_id,
                        "purgedFingerprint": revoked.purged_fingerprint.to_prefixed_string(),
                    }),
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                }
            }
            other => json!({ "ok": false, "error": format!("unknown lan pairing action `{other}`") }),
        }
    }

    pub fn invalidate_cache(&self, branch_id: &str) -> Value {
        let slug = if branch_id.trim().is_empty() {
            "browser"
        } else {
            branch_id.trim()
        };
        match BranchId::new(slug) {
            Ok(bid) => {
                let removed = self
                    .gateway
                    .assembled()
                    .app_state
                    .response_cache
                    .invalidate_branch(&TenantId::default_tenant(), &bid);
                json!({ "ok": true, "branch": slug, "invalidatedEntries": removed })
            }
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        }
    }

    pub fn shutdown(&self) {
        self.stop_subgraph_uds();
        self.rt
            .block_on(self.gateway.transport_controller().shutdown());
    }
}

impl Drop for OmniGapEngine {
    fn drop(&mut self) {
        self.stop_subgraph_uds();
    }
}

pub fn seal_artifact_static_json(req_json: &str) -> Value {
    let req: Value = match serde_json::from_str(req_json) {
        Ok(v) => v,
        Err(e) => {
            return json!({
                "ok": false,
                "error": format!("invalid seal_artifact JSON: {e}")
            });
        }
    };
    let Some(state_dir_raw) = req
        .get("stateDir")
        .or_else(|| req.get("state_dir"))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
    else {
        return json!({
            "ok": false,
            "error": "seal_artifact requires non-empty `stateDir`"
        });
    };
    seal_screenshot_artifact_value(&PathBuf::from(state_dir_raw), &req)
}

pub fn validate_artifact_ref_static_json(req_json: &str) -> Value {
    validate_artifact_ref_json(req_json)
}

pub fn validate_endpoint_uri_json(raw: &str) -> Value {
    match EndpointUri::parse(raw.trim()) {
        Ok(uri) => json!({
            "ok": true,
            "valid": true,
            "scheme": format!("{:?}", uri.scheme()).to_ascii_lowercase(),
            "canonical": uri.as_str(),
            "host": uri.host(),
            "port": uri.port(),
            "path": uri.path(),
        }),
        Err(err) => json!({
            "ok": true,
            "valid": false,
            "error": err.reason,
        }),
    }
}

fn decode_ed25519_key(raw: &str) -> Result<Ed25519VerifyingKey, String> {
    let trimmed = raw.trim();
    let bytes = if trimmed.len() == 64 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        hex_decode(trimmed).map_err(|e| e.to_string())?
    } else if trimmed.contains('-') || trimmed.contains('_') {
        base64url_decode(trimmed).map_err(|e| e.to_string())?
    } else {
        base64_decode(trimmed)
            .or_else(|_| base64url_decode(trimmed))
            .map_err(|e| e.to_string())?
    };
    Ed25519VerifyingKey::from_bytes(&bytes).map_err(|e| e.to_string())
}

pub fn verify_receipt_static_json(req_json: &str) -> Value {
    let req: Value = match serde_json::from_str(req_json) {
        Ok(v) => v,
        Err(e) => return json!({ "ok": false, "valid": false, "error": format!("invalid JSON: {e}") }),
    };

    let receipt_str = match req.get("receipt") {
        Some(Value::String(s)) => s.clone(),
        Some(v) => v.to_string(),
        None => return json!({ "ok": false, "valid": false, "error": "missing `receipt`" }),
    };

    let ed_vk = match req
        .get("edPubkeyBase64")
        .or_else(|| req.get("publicKeyBase64"))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
    {
        Some(raw) => match decode_ed25519_key(raw) {
            Ok(vk) => Some(vk),
            Err(e) => return json!({ "ok": true, "valid": false, "error": e }),
        },
        None => None,
    };

    let pqc_vk = match req.get("pqcPubkeyJwk").and_then(|v| {
        if v.is_string() {
            v.as_str().map(str::to_owned)
        } else if v.is_object() {
            Some(v.to_string())
        } else {
            None
        }
    }) {
        Some(raw_jwk) if !raw_jwk.trim().is_empty() => match decode_mldsa65_jwk(&raw_jwk) {
            Ok(vk) => Some(vk),
            Err(e) => return json!({ "ok": true, "valid": false, "error": e.to_string() }),
        },
        _ => None,
    };

    let require_pqc = req
        .get("requirePqc")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let base_opts = ReceiptVerifyOptions {
        allow_base64url_multibase: true,
        ..ReceiptVerifyOptions::default()
    };

    if pqc_vk.is_some() || require_pqc {
        let pqc_opts = PqcReceiptVerifyOptions {
            base: base_opts,
            pqc_pubkey: pqc_vk,
            require_pqc,
        };
        match verify_execution_receipt_pqc_json(&receipt_str, ed_vk.as_ref(), &pqc_opts) {
            Ok((ed_info, pqc_proof)) => {
                let mut suites = Vec::new();
                if ed_info.is_some() {
                    suites.push("eddsa-jcs-2022");
                }
                if pqc_proof.is_some() {
                    suites.push(MLDSA65_JCS_2026_CRYPTOSUITE);
                }
                let primary_suite = suites.first().copied().unwrap_or("");
                let signer = ed_info
                    .as_ref()
                    .map(|i| i.receipt.proof.verification_method.clone())
                    .or_else(|| pqc_proof.as_ref().map(|p| p.verification_method.clone()))
                    .unwrap_or_default();
                json!({
                    "ok": true,
                    "valid": true,
                    "digestMatch": true,
                    "classicalValid": ed_info.is_some(),
                    "pqcValid": pqc_proof.is_some(),
                    "cryptosuite": primary_suite,
                    "cryptosuites": suites,
                    "signer": signer,
                    "issuer": ed_info.as_ref().map(|i| i.receipt.issuer.clone()),
                    "receiptId": ed_info.as_ref().map(|i| i.receipt.id.clone()),
                    "reason": "Verified W3C VC v2.0 execution receipt",
                    "error": Value::Null,
                })
            }
            Err(e) => json!({
                "ok": true,
                "valid": false,
                "digestMatch": false,
                "classicalValid": false,
                "pqcValid": false,
                "cryptosuite": "",
                "signer": "",
                "reason": e.to_string(),
                "error": e.to_string(),
            }),
        }
    } else if let Some(vk) = ed_vk.as_ref() {
        match verify_execution_receipt_json(&receipt_str, vk, &base_opts) {
            Ok(info) => json!({
                "ok": true,
                "valid": true,
                "digestMatch": true,
                "classicalValid": true,
                "pqcValid": false,
                "cryptosuite": "eddsa-jcs-2022",
                "cryptosuites": ["eddsa-jcs-2022"],
                "signer": info.receipt.proof.verification_method,
                "issuer": info.receipt.issuer,
                "receiptId": info.receipt.id,
                "reason": "Valid W3C VC v2.0 eddsa-jcs-2022 signature and digests",
                "error": Value::Null,
            }),
            Err(e) => json!({
                "ok": true,
                "valid": false,
                "digestMatch": false,
                "classicalValid": false,
                "pqcValid": false,
                "cryptosuite": "",
                "signer": "",
                "reason": e.to_string(),
                "error": e.to_string(),
            }),
        }
    } else {
        json!({
            "ok": true,
            "valid": false,
            "digestMatch": false,
            "reason": "missing Ed25519 or ML-DSA-65 verifying public key",
            "error": "missing Ed25519 or ML-DSA-65 verifying public key",
        })
    }
}
