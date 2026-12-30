use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use rand::RngCore;
use scrypt::{Params as ScryptParams, scrypt};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::Sha256;
use std::collections::{BTreeMap, HashSet};
use std::io::{Read, Write};
use zeroize::Zeroizing;

pub const DEFAULT_SYNC_BRANCH: &str = "omni-sync-v1";
pub const SCRYPT_LOG_N: u8 = 16; // N = 65536
pub const SCRYPT_N: u32 = 65536;
pub const SCRYPT_R: u32 = 8;
pub const SCRYPT_P: u32 = 1;
pub const TOMBSTONE_TTL_MS: i64 = 30 * 24 * 60 * 60 * 1000;

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KdfParams {
    #[serde(rename = "N")]
    pub n: u32,
    pub r: u32,
    pub p: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShardAad {
    pub v: u32,
    #[serde(rename = "repoId")]
    pub repo_id: String,
    pub shard: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShardEnvelope {
    pub v: u32,
    pub alg: String,
    pub kdf: String,
    #[serde(rename = "kdfParams")]
    pub kdf_params: KdfParams,
    pub salt: String,
    pub nonce: String,
    pub comp: String,
    pub aad: ShardAad,
    pub tag: String,
    pub ct: String,
}

pub struct DerivedSyncKeys {
    pub enc_key: Zeroizing<[u8; 32]>,
    pub mac_key: Zeroizing<[u8; 32]>,
}

/// Exact byte-for-byte AAD JSON matching Desktop `JSON.stringify({ v: 1, repoId: String(repoId), shard: String(shard) })`.
pub fn format_exact_aad_json(repo_id: &str, shard: &str) -> Result<Vec<u8>, String> {
    let rid = serde_json::to_string(repo_id).map_err(|e| format!("ERR_AAD_ENCODE: {e}"))?;
    let sh = serde_json::to_string(shard).map_err(|e| format!("ERR_AAD_ENCODE: {e}"))?;
    Ok(format!(r#"{{"v":1,"repoId":{rid},"shard":{sh}}}"#).into_bytes())
}

pub fn derive_keys(passphrase: &str, salt: &[u8]) -> Result<DerivedSyncKeys, String> {
    if passphrase.len() < 8 {
        return Err("ERR_WEAK_PASSPHRASE: Recovery passphrase must be at least 8 characters.".to_owned());
    }
    if salt.len() != 32 {
        return Err("ERR_CORRUPT_ENVELOPE: Salt must be 32 bytes.".to_owned());
    }
    let params = ScryptParams::new(SCRYPT_LOG_N, SCRYPT_R, SCRYPT_P, 32)
        .map_err(|e| format!("ERR_SCRYPT_PARAMS: {e}"))?;
    let pass_bytes = Zeroizing::new(passphrase.as_bytes().to_vec());
    let mut master_key = Zeroizing::new([0u8; 32]);
    scrypt(&pass_bytes, salt, &params, &mut *master_key)
        .map_err(|e| format!("ERR_SCRYPT_DERIVE: {e}"))?;

    let hk = Hkdf::<Sha256>::new(Some(salt), &*master_key);
    let mut enc_key = Zeroizing::new([0u8; 32]);
    let mut mac_key = Zeroizing::new([0u8; 32]);
    hk.expand(b"omni-e2ee-enc-v1", &mut *enc_key)
        .map_err(|e| format!("ERR_HKDF_ENC: {e}"))?;
    hk.expand(b"omni-e2ee-mac-v1", &mut *mac_key)
        .map_err(|e| format!("ERR_HKDF_MAC: {e}"))?;

    Ok(DerivedSyncKeys { enc_key, mac_key })
}

fn compress_bytes(raw: &[u8], comp: &str) -> Result<(Zeroizing<Vec<u8>>, String), String> {
    match comp {
        "lz4" => {
            let compressed = lz4_flex::compress_prepend_size(raw);
            Ok((Zeroizing::new(compressed), "lz4".to_owned()))
        }
        "raw" => Ok((Zeroizing::new(raw.to_vec()), "raw".to_owned())),
        _ => {
            let mut encoder = GzEncoder::new(Vec::new(), Compression::new(6));
            encoder
                .write_all(raw)
                .map_err(|e| format!("ERR_GZIP_ENCODE: {e}"))?;
            let compressed = encoder
                .finish()
                .map_err(|e| format!("ERR_GZIP_FINISH: {e}"))?;
            Ok((Zeroizing::new(compressed), "gzip".to_owned()))
        }
    }
}

fn decompress_bytes(compressed: &[u8], comp: &str) -> Result<Zeroizing<Vec<u8>>, String> {
    match comp {
        "lz4" => {
            let out = lz4_flex::decompress_size_prepended(compressed)
                .map_err(|e| format!("ERR_LZ4_DECODE: {e}"))?;
            Ok(Zeroizing::new(out))
        }
        "gzip" => {
            let mut decoder = GzDecoder::new(compressed);
            let mut out = Vec::new();
            decoder
                .read_to_end(&mut out)
                .map_err(|e| format!("ERR_GZIP_DECODE: {e}"))?;
            Ok(Zeroizing::new(out))
        }
        "raw" | "" => Ok(Zeroizing::new(compressed.to_vec())),
        other => Err(format!("ERR_UNSUPPORTED_COMP: Unknown compression `{other}`")),
    }
}

pub fn encrypt_shard_envelope(
    payload_val: &Value,
    passphrase: &str,
    repo_id: &str,
    shard: &str,
    salt_opt: Option<&[u8]>,
    comp: &str,
) -> Result<ShardEnvelope, String> {
    let mut salt = [0u8; 32];
    if let Some(provided) = salt_opt {
        if provided.len() != 32 {
            return Err("ERR_CORRUPT_ENVELOPE: Provided salt must be 32 bytes.".to_owned());
        }
        salt.copy_from_slice(provided);
    } else {
        rand::thread_rng().fill_bytes(&mut salt);
    }

    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);

    let json_bytes = Zeroizing::new(
        serde_json::to_vec(payload_val).map_err(|e| format!("ERR_JSON_ENCODE: {e}"))?,
    );
    let (plain_compressed, used_comp) = compress_bytes(&json_bytes, comp)?;
    let aad_bytes = format_exact_aad_json(repo_id, shard)?;

    let keys = derive_keys(passphrase, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&*keys.enc_key)
        .map_err(|e| format!("ERR_AES_INIT: {e}"))?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    let mut combined = Zeroizing::new(
        cipher
            .encrypt(
                nonce,
                Payload {
                    msg: &plain_compressed,
                    aad: &aad_bytes,
                },
            )
            .map_err(|e| format!("ERR_AES_ENCRYPT: {e}"))?,
    );
    if combined.len() < 16 {
        return Err("ERR_AES_ENCRYPT: Missing authentication tag.".to_owned());
    }
    let tag_offset = combined.len() - 16;
    let tag_slice = &combined[tag_offset..];
    let ct_slice = &combined[..tag_offset];

    let env = ShardEnvelope {
        v: 1,
        alg: "aes-256-gcm".to_owned(),
        kdf: "scrypt".to_owned(),
        kdf_params: KdfParams {
            n: SCRYPT_N,
            r: SCRYPT_R,
            p: SCRYPT_P,
        },
        salt: BASE64_STD.encode(salt),
        nonce: BASE64_STD.encode(nonce_bytes),
        comp: used_comp,
        aad: ShardAad {
            v: 1,
            repo_id: repo_id.to_owned(),
            shard: shard.to_owned(),
        },
        tag: BASE64_STD.encode(tag_slice),
        ct: BASE64_STD.encode(ct_slice),
    };
    // Ensure buffer wipe runs cleanly on drop
    combined.truncate(0);
    Ok(env)
}

pub fn decrypt_shard_envelope(
    envelope: &ShardEnvelope,
    passphrase: &str,
    expected_repo_id: &str,
    expected_shard: &str,
) -> Result<Value, String> {
    if envelope.v != 1 || envelope.alg != "aes-256-gcm" {
        return Err("ERR_CORRUPT_ENVELOPE: Unsupported E2EE shard format.".to_owned());
    }
    if envelope.aad.repo_id != expected_repo_id || envelope.aad.shard != expected_shard {
        return Err(
            "ERR_AAD_MISMATCH: Shard metadata mismatch (possible shard swap attack).".to_owned(),
        );
    }

    let salt = BASE64_STD
        .decode(envelope.salt.trim())
        .map_err(|_| "ERR_CORRUPT_ENVELOPE: Invalid base64 salt.".to_owned())?;
    let nonce_bytes = BASE64_STD
        .decode(envelope.nonce.trim())
        .map_err(|_| "ERR_CORRUPT_ENVELOPE: Invalid base64 nonce.".to_owned())?;
    let tag = BASE64_STD
        .decode(envelope.tag.trim())
        .map_err(|_| "ERR_CORRUPT_ENVELOPE: Invalid base64 tag.".to_owned())?;
    let ct = BASE64_STD
        .decode(envelope.ct.trim())
        .map_err(|_| "ERR_CORRUPT_ENVELOPE: Invalid base64 ciphertext.".to_owned())?;
    if salt.len() != 32 || nonce_bytes.len() != 12 || tag.len() != 16 {
        return Err("ERR_CORRUPT_ENVELOPE: Invalid cryptographic parameters.".to_owned());
    }

    let aad_bytes = format_exact_aad_json(expected_repo_id, expected_shard)?;
    let keys = derive_keys(passphrase, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&*keys.enc_key)
        .map_err(|e| format!("ERR_AES_INIT: {e}"))?;
    let nonce = Nonce::from_slice(&nonce_bytes);

    let mut combined = Zeroizing::new(Vec::with_capacity(ct.len() + tag.len()));
    combined.extend_from_slice(&ct);
    combined.extend_from_slice(&tag);

    let plain_compressed = Zeroizing::new(
        cipher
            .decrypt(
                nonce,
                Payload {
                    msg: &combined,
                    aad: &aad_bytes,
                },
            )
            .map_err(|_| {
                if expected_shard == "__canary__" {
                    "ERR_WRONG_PASSPHRASE: Recovery passphrase is incorrect or canary corrupted."
                        .to_owned()
                } else {
                    "ERR_DECRYPT_FAILED: AES-256-GCM authentication failed.".to_owned()
                }
            })?,
    );

    let json_bytes = decompress_bytes(&plain_compressed, &envelope.comp)?;
    serde_json::from_slice(&json_bytes).map_err(|e| format!("ERR_JSON_DECODE: {e}"))
}

pub fn sign_manifest_bytes(
    manifest_body_bytes: &[u8],
    passphrase: &str,
    salt_b64: &str,
) -> Result<String, String> {
    let salt = BASE64_STD
        .decode(salt_b64.trim())
        .map_err(|_| "ERR_CORRUPT_CANARY: Invalid salt in canary.enc.".to_owned())?;
    let keys = derive_keys(passphrase, &salt)?;
    let mut mac = <HmacSha256 as Mac>::new_from_slice(&*keys.mac_key)
        .map_err(|e| format!("ERR_HMAC_INIT: {e}"))?;
    mac.update(manifest_body_bytes);
    Ok(hex::encode(mac.finalize().into_bytes()))
}

pub fn verify_manifest_bytes(
    manifest_body_bytes: &[u8],
    hmac_hex: &str,
    passphrase: &str,
    salt_b64: &str,
) -> Result<bool, String> {
    let salt = BASE64_STD
        .decode(salt_b64.trim())
        .map_err(|_| "ERR_CORRUPT_CANARY: Invalid salt in canary.enc.".to_owned())?;
    let got_bytes =
        hex::decode(hmac_hex.trim()).map_err(|_| "ERR_MANIFEST_TAMPERED: Invalid HMAC hex.".to_owned())?;
    let keys = derive_keys(passphrase, &salt)?;
    let mut mac = <HmacSha256 as Mac>::new_from_slice(&*keys.mac_key)
        .map_err(|e| format!("ERR_HMAC_INIT: {e}"))?;
    mac.update(manifest_body_bytes);
    mac.verify_slice(&got_bytes)
        .map_err(|_| "ERR_MANIFEST_TAMPERED: Manifest HMAC verification failed.".to_owned())?;
    Ok(true)
}

fn value_ts(v: &Value) -> i64 {
    for key in ["updatedAt", "lastActiveAt", "createdAt"] {
        if let Some(n) = v.get(key).and_then(Value::as_i64) {
            return n;
        }
        if let Some(f) = v.get(key).and_then(Value::as_f64)
            && f.is_finite()
        {
            return f as i64;
        }
    }
    0
}

pub fn prune_tombstones(raw: Option<&Value>, now_ms: i64) -> BTreeMap<String, i64> {
    let mut out: BTreeMap<String, i64> = BTreeMap::new();
    let mut record = |id: &str, deleted_at: i64| {
        let clean = id.trim();
        if clean.is_empty() || deleted_at <= 0 {
            return;
        }
        if now_ms.saturating_sub(deleted_at) <= TOMBSTONE_TTL_MS {
            let entry = out.entry(clean.to_owned()).or_insert(deleted_at);
            if deleted_at > *entry {
                *entry = deleted_at;
            }
        }
    };
    let Some(val) = raw else {
        return out;
    };
    if let Some(arr) = val.as_array() {
        for item in arr {
            if let Some(obj) = item.as_object() {
                let id = obj.get("id").and_then(Value::as_str).unwrap_or("");
                let ts = obj
                    .get("deletedAt")
                    .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
                    .unwrap_or(0);
                record(id, ts);
            }
        }
    } else if let Some(obj) = val.as_object() {
        for (k, v) in obj {
            if let Some(sub) = v.as_object() {
                let id = sub.get("id").and_then(Value::as_str).unwrap_or(k.as_str());
                let ts = sub
                    .get("deletedAt")
                    .and_then(|x| x.as_i64().or_else(|| x.as_f64().map(|f| f as i64)))
                    .unwrap_or(0);
                record(id, ts);
            } else if let Some(ts) = v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)) {
                record(k, ts);
            }
        }
    }
    out
}

fn tombstones_to_json(tombs: &BTreeMap<String, i64>) -> Value {
    let mut obj = Map::new();
    for (id, deleted_at) in tombs {
        obj.insert(id.clone(), json!({ "deletedAt": deleted_at }));
    }
    Value::Object(obj)
}

fn merge_node_list_lww(
    list_a: &[Value],
    list_b: &[Value],
    tombs: &BTreeMap<String, i64>,
    seen_ids: &mut HashSet<String>,
    ancestors: &mut HashSet<String>,
) -> Vec<Value> {
    let mut by_id: BTreeMap<String, Value> = BTreeMap::new();
    let mut order: Vec<String> = Vec::new();

    for raw in list_a.iter().chain(list_b.iter()) {
        let Some(obj) = raw.as_object() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            continue;
        };
        let ts = value_ts(raw);
        if let Some(&del_ts) = tombs.get(id)
            && del_ts >= ts
        {
            continue;
        }
        if !by_id.contains_key(id) {
            by_id.insert(id.to_owned(), raw.clone());
            order.push(id.to_owned());
        } else if let Some(prev) = by_id.get(id).cloned() {
            let prev_ts = value_ts(&prev);
            let (older, newer) = if ts > prev_ts {
                (prev, raw.clone())
            } else {
                (raw.clone(), prev)
            };
            let mut merged = older.as_object().cloned().unwrap_or_default();
            if let Some(newer_obj) = newer.as_object() {
                for (k, v) in newer_obj {
                    merged.insert(k.clone(), v.clone());
                }
            }
            by_id.insert(id.to_owned(), Value::Object(merged));
        }
    }

    let find_children = |list: &[Value], target_id: &str| -> Vec<Value> {
        list.iter()
            .find(|n| n.get("id").and_then(Value::as_str) == Some(target_id))
            .and_then(|n| n.get("children"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };

    let mut out = Vec::new();
    for id in order {
        if seen_ids.contains(&id) || ancestors.contains(&id) {
            continue;
        }
        let Some(mut item) = by_id.remove(&id) else {
            continue;
        };
        seen_ids.insert(id.clone());
        let item_type = item
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        if item_type == "folder" || item_type == "live_folder" {
            ancestors.insert(id.clone());
            let c_a = find_children(list_a, &id);
            let c_b = find_children(list_b, &id);
            let merged_children = if !c_a.is_empty() || !c_b.is_empty() {
                merge_node_list_lww(&c_a, &c_b, tombs, seen_ids, ancestors)
            } else {
                let raw_c = item
                    .get("children")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                merge_node_list_lww(&raw_c, &[], tombs, seen_ids, ancestors)
            };
            ancestors.remove(&id);
            if let Some(obj) = item.as_object_mut() {
                obj.insert("children".to_owned(), Value::Array(merged_children));
            }
        }
        out.push(item);
    }
    out
}

pub fn merge_by_id_lww(
    list_a: &[Value],
    list_b: &[Value],
    tombs: &BTreeMap<String, i64>,
) -> Vec<Value> {
    let mut by_id: BTreeMap<String, Value> = BTreeMap::new();
    let mut order: Vec<String> = Vec::new();
    for item in list_a.iter().chain(list_b.iter()) {
        let Some(id) = item.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            continue;
        };
        let ts = value_ts(item);
        if let Some(&del_ts) = tombs.get(id)
            && del_ts >= ts
        {
            continue;
        }
        match by_id.get(id) {
            None => {
                by_id.insert(id.to_owned(), item.clone());
                order.push(id.to_owned());
            }
            Some(prev) if ts > value_ts(prev) => {
                by_id.insert(id.to_owned(), item.clone());
            }
            _ => {}
        }
    }
    order
        .into_iter()
        .filter_map(|id| by_id.remove(&id))
        .collect()
}

pub fn merge_workspace_lww(local_ws: &Value, remote_ws: &Value, now_ms: i64) -> Value {
    let mut tombs = prune_tombstones(local_ws.get("tombstones"), now_ms);
    let remote_tombs = prune_tombstones(remote_ws.get("tombstones"), now_ms);
    for (k, v) in remote_tombs {
        let entry = tombs.entry(k).or_insert(v);
        if v > *entry {
            *entry = v;
        }
    }

    let local_spaces = local_ws
        .get("spaces")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let remote_spaces = remote_ws
        .get("spaces")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);

    let mut space_ids: Vec<String> = Vec::new();
    let mut local_by_id: BTreeMap<String, &Value> = BTreeMap::new();
    let mut remote_by_id: BTreeMap<String, &Value> = BTreeMap::new();

    for sp in local_spaces {
        if let Some(id) = sp.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            if !space_ids.contains(&id.to_owned()) {
                space_ids.push(id.to_owned());
            }
            local_by_id.insert(id.to_owned(), sp);
        }
    }
    for sp in remote_spaces {
        if let Some(id) = sp.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            if !space_ids.contains(&id.to_owned()) {
                space_ids.push(id.to_owned());
            }
            remote_by_id.insert(id.to_owned(), sp);
        }
    }

    let mut merged_spaces = Vec::new();
    for id in space_ids {
        let l = local_by_id.get(&id).copied();
        let r = remote_by_id.get(&id).copied();
        let max_ts = l.map(value_ts).unwrap_or(0).max(r.map(value_ts).unwrap_or(0));
        if let Some(&del_ts) = tombs.get(&id)
            && del_ts >= max_ts
        {
            continue;
        }
        let base = match (l, r) {
            (Some(lv), Some(rv)) => {
                let (older, newer) = if value_ts(rv) > value_ts(lv) {
                    (lv, rv)
                } else {
                    (rv, lv)
                };
                let mut m = older.as_object().cloned().unwrap_or_default();
                if let Some(no) = newer.as_object() {
                    for (k, v) in no {
                        m.insert(k.clone(), v.clone());
                    }
                }
                let lp = lv.get("pinned").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
                let rp = rv.get("pinned").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
                let mut seen_p = HashSet::new();
                let mut anc_p = HashSet::new();
                m.insert(
                    "pinned".to_owned(),
                    Value::Array(merge_node_list_lww(lp, rp, &tombs, &mut seen_p, &mut anc_p)),
                );
                let lt = lv.get("today").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
                let rt = rv.get("today").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
                m.insert("today".to_owned(), Value::Array(merge_by_id_lww(lt, rt, &tombs)));
                Value::Object(m)
            }
            (Some(lv), None) => (*lv).clone(),
            (None, Some(rv)) => (*rv).clone(),
            (None, None) => continue,
        };
        merged_spaces.push(base);
    }

    let mut merged_favs = Map::new();
    let mut profile_keys: HashSet<String> = HashSet::new();
    for src in [local_ws, remote_ws] {
        if let Some(fp) = src.get("favoritesByProfile").and_then(Value::as_object) {
            for k in fp.keys() {
                profile_keys.insert(k.clone());
            }
        }
    }
    for pk in profile_keys {
        let la = local_ws
            .get("favoritesByProfile")
            .and_then(|v| v.get(&pk))
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let ra = remote_ws
            .get("favoritesByProfile")
            .and_then(|v| v.get(&pk))
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        merged_favs.insert(pk, Value::Array(merge_by_id_lww(la, ra, &tombs)));
    }

    // Merge settings while preserving AdGuard user custom rules from whichever side is newer/non-empty
    let mut merged_settings = local_ws
        .get("settings")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let remote_newer = value_ts(remote_ws) > value_ts(local_ws)
        || remote_ws.get("syncedAt").and_then(Value::as_i64).unwrap_or(0)
            > local_ws.get("syncedAt").and_then(Value::as_i64).unwrap_or(0);
    if let Some(rs) = remote_ws.get("settings").and_then(Value::as_object) {
        for (k, v) in rs {
            if remote_newer || !merged_settings.contains_key(k) {
                merged_settings.insert(k.clone(), v.clone());
            }
        }
    }

    let active_space_id = local_ws
        .get("activeSpaceId")
        .filter(|v| !v.is_null())
        .or_else(|| remote_ws.get("activeSpaceId"))
        .cloned()
        .unwrap_or(Value::Null);

    json!({
        "version": local_ws.get("version").or_else(|| remote_ws.get("version")).cloned().unwrap_or(json!(10)),
        "syncedAt": now_ms,
        "sidebarWidth": local_ws.get("sidebarWidth").or_else(|| remote_ws.get("sidebarWidth")).cloned().unwrap_or(json!(244)),
        "sidebarHidden": local_ws.get("sidebarHidden").or_else(|| remote_ws.get("sidebarHidden")).cloned().unwrap_or(json!(false)),
        "activeSpaceId": active_space_id,
        "spaces": merged_spaces,
        "favoritesByProfile": merged_favs,
        "atcRules": remote_ws.get("atcRules").or_else(|| local_ws.get("atcRules")).cloned().unwrap_or_else(|| json!([])),
        "settings": merged_settings,
        "autoArchiveHours": local_ws.get("autoArchiveHours").or_else(|| remote_ws.get("autoArchiveHours")).cloned().unwrap_or(json!(12)),
        "tombstones": tombstones_to_json(&tombs),
    })
}
