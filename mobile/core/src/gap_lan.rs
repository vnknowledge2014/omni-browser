use std::collections::BTreeMap;
use std::fs;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use gap_core::clock::{Clock, SystemClock};
use gap_core::config::PqcTlsMode;
use gap_core::snapshot::TrustTier;
use gap_core::transport_mode::OfflineLanModeConfig;
use gap_net::lan_peer::{LanPeerRequest, LanPqcClient, LanPqcConfig};
use gap_sec::pairing::{
    HybridPeerKeypair, HybridPeerPublicKey, LanTrustStore, PairedPeerRecord, SasConfirmation,
    SasPairingRequest, derive_sas, generate_pairing_nonce,
};
use rand::RngCore;
use serde_json::{Value, json};
use zeroize::Zeroizing;

pub const MOBILE_GAP_VERSION: &str = "2.2.0";

pub struct MobileGapManager {
    state_dir: PathBuf,
    node_id: String,
    identity: Arc<HybridPeerKeypair>,
    trust_store: Mutex<LanTrustStore>,
    sas_nonces: Mutex<BTreeMap<String, [u8; 32]>>,
    rt: tokio::runtime::Runtime,
}

fn load_or_create_identity(state_dir: &Path) -> Result<(String, HybridPeerKeypair), String> {
    let id_path = state_dir.join("gap_identity.json");
    if id_path.exists() {
        let raw = fs::read_to_string(&id_path)
            .map_err(|e| format!("failed reading gap_identity.json: {e}"))?;
        let val: Value = serde_json::from_str(&raw)
            .map_err(|e| format!("invalid gap_identity.json: {e}"))?;
        let seed_hex = val
            .get("seedHex")
            .and_then(Value::as_str)
            .ok_or_else(|| "gap_identity.json missing seedHex".to_owned())?;
        let node_id = val
            .get("nodeId")
            .and_then(Value::as_str)
            .unwrap_or("omni-mobile-ios")
            .to_owned();
        let seed_bytes = Zeroizing::new(
            hex::decode(seed_hex.trim())
                .map_err(|e| format!("invalid seedHex in gap_identity.json: {e}"))?,
        );
        if seed_bytes.len() != 32 {
            return Err("gap_identity.json seedHex must be 32 bytes".to_owned());
        }
        let mut seed = Zeroizing::new([0u8; 32]);
        seed.copy_from_slice(&seed_bytes);
        let kp = HybridPeerKeypair::from_seed(*seed)
            .map_err(|e| format!("failed restoring hybrid keypair: {e}"))?;
        return Ok((node_id, kp));
    }

    let mut seed = Zeroizing::new([0u8; 32]);
    rand::thread_rng().fill_bytes(&mut *seed);
    let node_id = "omni-mobile-ios".to_owned();
    let kp = HybridPeerKeypair::from_seed(*seed)
        .map_err(|e| format!("failed generating hybrid keypair: {e}"))?;
    let payload = json!({
        "nodeId": node_id,
        "seedHex": hex::encode(*seed),
        "algorithm": "ML-DSA-65+Ed25519",
    });
    fs::write(&id_path, payload.to_string())
        .map_err(|e| format!("failed saving gap_identity.json: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&id_path, fs::Permissions::from_mode(0o600));
    }
    Ok((node_id, kp))
}

fn peer_to_json(rec: &PairedPeerRecord) -> Value {
    json!({
        "peerId": rec.peer_id,
        "endpoint": rec.endpoint.as_str(),
        "pinnedIp": rec.pinned_ip.map(|ip| ip.to_string()),
        "fingerprint": rec.fingerprint.to_prefixed_string(),
        "trustTier": format!("{:?}", rec.trust_tier),
        "status": format!("{:?}", rec.status),
        "pairedAt": rec.paired_at.to_string(),
    })
}

impl MobileGapManager {
    pub fn new(state_dir_raw: &str) -> Result<Self, String> {
        let trimmed = state_dir_raw.trim();
        if trimmed.is_empty() {
            return Err("state_dir must be non-empty".to_owned());
        }
        let state_dir = PathBuf::from(trimmed);
        fs::create_dir_all(&state_dir)
            .map_err(|e| format!("failed to create mobile GAP stateDir: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&state_dir, fs::Permissions::from_mode(0o700));
        }

        let (node_id, kp) = load_or_create_identity(&state_dir)?;
        let store_path = state_dir.join("lan_trust_store.json");
        let trust_store = LanTrustStore::open(&store_path)
            .map_err(|e| format!("failed opening LanTrustStore: {e}"))?;
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .map_err(|e| format!("failed starting Tokio runtime: {e}"))?;

        Ok(Self {
            state_dir,
            node_id,
            identity: Arc::new(kp),
            trust_store: Mutex::new(trust_store),
            sas_nonces: Mutex::new(BTreeMap::new()),
            rt,
        })
    }

    pub fn identity_json(&self) -> Value {
        match self.identity.public_key() {
            Ok(pk) => json!({
                "ok": true,
                "gapVersion": MOBILE_GAP_VERSION,
                "nodeId": self.node_id,
                "keyAlgorithm": "ML-DSA-65+Ed25519",
                "fingerprint": pk.fingerprint().to_prefixed_string(),
                "publicKeyBase64Url": pk.to_base64url(),
                "stateDir": self.state_dir.display().to_string(),
            }),
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        }
    }

    pub fn list_peers_json(&self) -> Value {
        let Ok(store) = self.trust_store.lock() else {
            return json!({ "ok": false, "error": "trust store lock poisoned" });
        };
        let peers: Vec<Value> = store.list().into_iter().map(peer_to_json).collect();
        json!({ "ok": true, "peers": peers, "count": peers.len() })
    }

    pub fn accept_qr_json(&self, req_json: &str) -> Value {
        let req: Value = match serde_json::from_str(req_json) {
            Ok(v) => v,
            Err(e) => return json!({ "ok": false, "error": format!("invalid JSON: {e}") }),
        };
        let Some(qr_uri) = req.get("qrUri").and_then(Value::as_str).map(str::trim) else {
            return json!({ "ok": false, "error": "missing `qrUri`" });
        };
        let pinned_ip = req
            .get("pinnedIp")
            .and_then(Value::as_str)
            .and_then(|s| s.parse::<IpAddr>().ok());
        let local_pk = match self.identity.public_key() {
            Ok(pk) => pk,
            Err(e) => return json!({ "ok": false, "error": e.to_string() }),
        };
        let now = SystemClock.now_timestamp();
        let Ok(mut store) = self.trust_store.lock() else {
            return json!({ "ok": false, "error": "trust store lock poisoned" });
        };
        match store.pair_with_qr_token(qr_uri, &local_pk, pinned_ip, now) {
            Ok(rec) => {
                let peer_json = peer_to_json(rec);
                if let Err(err) = store.save() {
                    return json!({ "ok": false, "error": format!("failed saving trust store: {err}") });
                }
                json!({
                    "ok": true,
                    "peer": peer_json,
                })
            }
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        }
    }

    pub fn sas_pair_json(&self, req_json: &str) -> Value {
        let req: Value = match serde_json::from_str(req_json) {
            Ok(v) => v,
            Err(e) => return json!({ "ok": false, "error": format!("invalid JSON: {e}") }),
        };
        let action = req.get("action").and_then(Value::as_str).unwrap_or("start_sas");
        let local_pk = match self.identity.public_key() {
            Ok(pk) => pk,
            Err(e) => return json!({ "ok": false, "error": e.to_string() }),
        };
        let now = SystemClock.now_timestamp();

        match action {
            "start_sas" => {
                let Some(pk_raw) = req.get("remotePublicKey").and_then(Value::as_str) else {
                    return json!({ "ok": false, "error": "missing `remotePublicKey`" });
                };
                let remote_pk = match HybridPeerPublicKey::from_base64url(pk_raw.trim()) {
                    Ok(pk) => pk,
                    Err(e) => return json!({ "ok": false, "error": e.to_string() }),
                };
                let nonce = match generate_pairing_nonce() {
                    Ok(n) => n,
                    Err(e) => return json!({ "ok": false, "error": e.to_string() }),
                };
                let sas = match derive_sas(&local_pk, &remote_pk, &nonce) {
                    Ok(s) => s,
                    Err(e) => return json!({ "ok": false, "error": e.to_string() }),
                };
                let session_id = hex::encode(nonce);
                if let Ok(mut guard) = self.sas_nonces.lock() {
                    guard.insert(session_id.clone(), nonce);
                }
                json!({
                    "ok": true,
                    "sessionId": session_id,
                    "digits": sas.digits,
                    "mnemonic": sas.mnemonic,
                    "qrUri": sas.qr_uri,
                })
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
                let Some(nonce) = self.sas_nonces.lock().ok().and_then(|mut g| g.remove(session_id)) else {
                    return json!({ "ok": false, "error": "unknown or expired SAS sessionId" });
                };
                let confirmation = if let Some(digits) = req.get("digits").and_then(Value::as_str) {
                    SasConfirmation::Digits(digits.to_owned())
                } else if let Some(mnemonic) = req.get("mnemonic").and_then(Value::as_str) {
                    SasConfirmation::Mnemonic(mnemonic.to_owned())
                } else {
                    return json!({ "ok": false, "error": "confirm_sas requires digits or mnemonic" });
                };
                let pinned_ip = req
                    .get("pinnedIp")
                    .and_then(Value::as_str)
                    .and_then(|s| s.parse::<IpAddr>().ok());
                let Ok(mut store) = self.trust_store.lock() else {
                    return json!({ "ok": false, "error": "trust store lock poisoned" });
                };
                match store.pair_with_sas(
                    SasPairingRequest {
                        peer_id,
                        endpoint,
                        pinned_ip,
                        local_pk: &local_pk,
                        remote_pk: &remote_pk,
                        nonce: &nonce,
                        confirmation,
                    },
                    now,
                ) {
                    Ok(rec) => {
                        let pj = peer_to_json(rec);
                        let _ = store.save();
                        json!({ "ok": true, "peer": pj })
                    }
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                }
            }
            other => json!({ "ok": false, "error": format!("unknown SAS action `{other}`") }),
        }
    }

    pub fn revoke_peer_json(&self, peer_id: &str) -> Value {
        let Ok(mut store) = self.trust_store.lock() else {
            return json!({ "ok": false, "error": "trust store lock poisoned" });
        };
        match store.revoke(peer_id.trim()) {
            Ok(info) => {
                let _ = store.save();
                json!({
                    "ok": true,
                    "peerId": info.peer_id,
                    "purgedFingerprint": info.purged_fingerprint.to_prefixed_string(),
                })
            }
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        }
    }

    pub fn lan_query_json(&self, req_json: &str) -> Value {
        let req: Value = match serde_json::from_str(req_json) {
            Ok(v) => v,
            Err(e) => return json!({ "ok": false, "error": format!("invalid JSON: {e}") }),
        };
        let peer_id = req.get("peerId").and_then(Value::as_str).unwrap_or("").trim();
        let query = req.get("query").and_then(Value::as_str).unwrap_or("").trim();
        let path = req.get("path").and_then(Value::as_str).unwrap_or("/graphql").trim();
        if peer_id.is_empty() || query.is_empty() {
            return json!({ "ok": false, "error": "lan_query requires peerId and query" });
        }
        let variables = req.get("variables").cloned().unwrap_or_else(|| json!({}));
        let body_bytes = json!({ "query": query, "variables": variables })
            .to_string()
            .into_bytes();

        let Ok(mut store) = self.trust_store.lock() else {
            return json!({ "ok": false, "error": "trust store lock poisoned" });
        };
        let Some(peer_rec) = store.get(peer_id) else {
            return json!({ "ok": false, "error": format!("unknown paired peer `{peer_id}`") });
        };
        let base_ep = peer_rec.endpoint.as_str().trim_end_matches('/').to_owned();
        let clean_path = if path.starts_with('/') {
            path.to_owned()
        } else {
            format!("/{path}")
        };
        let target_url = format!("{base_ep}{clean_path}");

        let lan_cfg = OfflineLanModeConfig {
            enabled: true,
            listen: "127.0.0.1:0".to_owned(),
            pqc_tls_mode: PqcTlsMode::HybridPreferred,
            default_peer_trust: TrustTier::T2,
            lan_allow_cidrs: vec![
                "10.0.0.0/8".to_owned(),
                "172.16.0.0/12".to_owned(),
                "192.168.0.0/16".to_owned(),
                "100.64.0.0/10".to_owned(),
                "fc00::/7".to_owned(),
                "fe80::/10".to_owned(),
            ],
            require_sas_pairing: true,
        };
        let mut client_cfg = match LanPqcConfig::new(self.node_id.clone(), Arc::clone(&self.identity)) {
            Ok(c) => c,
            Err(e) => return json!({ "ok": false, "error": e.to_string() }),
        };
        client_cfg.pqc_mode = PqcTlsMode::HybridPreferred;

        let client = match LanPqcClient::from_config_and_store(client_cfg, &lan_cfg, &store) {
            Ok(c) => c,
            Err(e) => return json!({ "ok": false, "error": e.to_string() }),
        };
        let lan_req = LanPeerRequest::post(peer_id, target_url, body_bytes);

        match self.rt.block_on(client.send(&mut store, &lan_req)) {
            Ok((_verified, resp)) => {
                let text = String::from_utf8_lossy(&resp.body).into_owned();
                let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::String(text));
                json!({
                    "ok": (200..300).contains(&resp.status),
                    "status": resp.status,
                    "data": parsed,
                })
            }
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        }
    }
}
