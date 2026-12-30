use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use gap_core::artifact::{
    ArtifactRef, FORBIDDEN_ARTIFACT_SCHEMES, validate_artifact_uri,
};
use gap_core::clock::Timestamp;
use gap_core::config::MAX_CUA_MAX_SCREENSHOT_BYTES;
use gap_core::snapshot::TrustTier;
use gap_sec::crypto::base64_decode;
use serde_json::{Value, json};
use uuid::Uuid;

pub const DEFAULT_ARTIFACT_TTL_SECS: u64 = 300;
pub const MIN_ARTIFACT_TTL_SECS: u64 = 10;
pub const MAX_ARTIFACT_TTL_SECS: u64 = 3600;
pub const MAX_ARTIFACTS_ON_DISK: usize = 64;
pub const MAX_ARTIFACT_PNG_BYTES: usize = MAX_CUA_MAX_SCREENSHOT_BYTES as usize;

const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

pub fn ensure_artifacts_dir(base_state_dir: &Path) -> Result<PathBuf, String> {
    if !base_state_dir.exists() {
        fs::create_dir_all(base_state_dir).map_err(|e| {
            format!(
                "failed to create stateDir `{}`: {e}",
                base_state_dir.display()
            )
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(base_state_dir, fs::Permissions::from_mode(0o700));
        }
    }

    let artifacts_dir = base_state_dir.join("artifacts");
    match fs::symlink_metadata(&artifacts_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("artifacts directory must not be a symlink".to_owned());
            }
            if !meta.file_type().is_dir() {
                return Err("artifacts path exists and is not a directory".to_owned());
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let mut builder = fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            builder.create(&artifacts_dir).map_err(|e| {
                format!(
                    "failed to create artifacts directory `{}`: {e}",
                    artifacts_dir.display()
                )
            })?;
        }
        Err(err) => {
            return Err(format!("failed to inspect artifacts directory: {err}"));
        }
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&artifacts_dir, fs::Permissions::from_mode(0o700));
    }

    fs::canonicalize(&artifacts_dir)
        .map_err(|e| format!("failed to canonicalize artifacts directory: {e}"))
}

pub fn prune_artifacts_dir(dir: &Path, now: SystemTime) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let max_age = Duration::from_secs(MAX_ARTIFACT_TTL_SECS);
    let mut kept: Vec<(SystemTime, PathBuf)> = Vec::new();

    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("png") {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            continue;
        }
        let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        let expired = now
            .duration_since(mtime)
            .map(|age| age > max_age)
            .unwrap_or(false);
        if expired {
            let _ = fs::remove_file(&path);
        } else {
            kept.push((mtime, path));
        }
    }

    if kept.len() > MAX_ARTIFACTS_ON_DISK {
        kept.sort_by_key(|(mtime, _)| *mtime);
        let remove_count = kept.len() - MAX_ARTIFACTS_ON_DISK;
        for (_, path) in kept.into_iter().take(remove_count) {
            let _ = fs::remove_file(path);
        }
    }
}

pub fn parse_png_dimensions(bytes: &[u8]) -> Result<(u32, u32), String> {
    if bytes.len() < 24 {
        return Err("PNG payload too short for signature and IHDR".to_owned());
    }
    if &bytes[..8] != PNG_SIGNATURE {
        return Err("invalid PNG signature".to_owned());
    }
    let ihdr_len = u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    if ihdr_len < 13 || &bytes[12..16] != b"IHDR" {
        return Err("missing valid PNG IHDR chunk".to_owned());
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    if width == 0 || height == 0 {
        return Err("PNG dimensions must be >= 1x1".to_owned());
    }
    Ok((width, height))
}

pub fn path_to_file_uri(path: &Path) -> Result<String, String> {
    let raw = path
        .to_str()
        .ok_or_else(|| "artifact path is not valid UTF-8".to_owned())?
        .replace('\\', "/");
    let stripped = if let Some(rest) = raw.strip_prefix("//?/") {
        rest
    } else {
        raw.as_str()
    };
    let uri = if stripped.starts_with('/') {
        format!("file://{stripped}")
    } else if stripped.len() >= 2 && stripped.as_bytes()[1] == b':' {
        format!("file:///{stripped}")
    } else {
        return Err("artifact path must be absolute".to_owned());
    };
    validate_artifact_uri(&uri).map_err(|e| e.to_string())?;
    Ok(uri)
}

fn value_as_u64_exact(v: &Value) -> Option<u64> {
    if let Some(n) = v.as_u64() {
        return Some(n);
    }
    v.as_f64().and_then(|f| {
        if f.is_finite() && f >= 0.0 && f.fract() == 0.0 && f <= (u64::MAX as f64) {
            Some(f as u64)
        } else {
            None
        }
    })
}

fn clamp_ttl_secs(req: &Value) -> u64 {
    req.get("ttlSecs")
        .or_else(|| req.get("ttl_secs"))
        .and_then(value_as_u64_exact)
        .unwrap_or(DEFAULT_ARTIFACT_TTL_SECS)
        .clamp(MIN_ARTIFACT_TTL_SECS, MAX_ARTIFACT_TTL_SECS)
}

fn parse_trust_tier(raw: Option<&str>) -> Result<TrustTier, String> {
    match raw.unwrap_or("T2").trim().to_ascii_uppercase().as_str() {
        "T0" => Ok(TrustTier::T0),
        "T1" => Ok(TrustTier::T1),
        "T2" => Ok(TrustTier::T2),
        other => Err(format!("invalid trustTier `{other}` (expected T0, T1, or T2)")),
    }
}

fn format_trust_tier(tier: TrustTier) -> &'static str {
    match tier {
        TrustTier::T0 => "T0",
        TrustTier::T1 => "T1",
        TrustTier::T2 => "T2",
    }
}

fn artifact_ref_to_camel_json(artifact: &ArtifactRef, expires_at: Option<&str>) -> Value {
    let mut obj = json!({
        "artifactId": artifact.artifact_id,
        "uri": artifact.uri,
        "mimeType": artifact.mime_type,
        "byteSize": artifact.byte_size,
        "blake3Digest": artifact.blake3_digest,
        "width": artifact.width,
        "height": artifact.height,
        "ttlSecs": artifact.ttl_secs,
        "trustTier": format_trust_tier(artifact.trust_tier),
    });
    if let Some(dur) = artifact.duration_ms {
        obj["durationMs"] = json!(dur);
    }
    if let Some(fps) = artifact.fps {
        obj["fps"] = json!(fps);
    }
    if let Some(exp) = expires_at {
        obj["expiresAt"] = json!(exp);
    }
    obj
}

pub fn validate_artifact_ref_value(val: &Value) -> Result<ArtifactRef, String> {
    let obj = val
        .as_object()
        .ok_or_else(|| "artifact must be a JSON object".to_owned())?;
    let get_str = |camel: &str, snake: &str| -> String {
        obj.get(camel)
            .or_else(|| obj.get(snake))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned()
    };
    let get_u64 = |camel: &str, snake: &str| -> Option<u64> {
        obj.get(camel)
            .or_else(|| obj.get(snake))
            .and_then(value_as_u64_exact)
    };
    let get_u32 = |camel: &str, snake: &str| -> Option<u32> {
        obj.get(camel)
            .or_else(|| obj.get(snake))
            .and_then(value_as_u64_exact)
            .and_then(|n| u32::try_from(n).ok())
    };
    let trust_raw = obj
        .get("trustTier")
        .or_else(|| obj.get("trust_tier"))
        .and_then(Value::as_str);

    let artifact = ArtifactRef {
        artifact_id: get_str("artifactId", "artifact_id"),
        uri: get_str("uri", "uri"),
        mime_type: get_str("mimeType", "mime_type"),
        byte_size: get_u64("byteSize", "byte_size").unwrap_or(0),
        blake3_digest: get_str("blake3Digest", "blake3_digest"),
        duration_ms: get_u64("durationMs", "duration_ms"),
        width: if obj.contains_key("width") && !obj["width"].is_null() {
            Some(get_u32("width", "width").unwrap_or(0))
        } else {
            None
        },
        height: if obj.contains_key("height") && !obj["height"].is_null() {
            Some(get_u32("height", "height").unwrap_or(0))
        } else {
            None
        },
        fps: obj.get("fps").and_then(Value::as_f64),
        ttl_secs: get_u64("ttlSecs", "ttl_secs").unwrap_or(0),
        trust_tier: parse_trust_tier(trust_raw)?,
    };
    artifact.validate().map_err(|e| e.to_string())?;
    Ok(artifact)
}

pub fn validate_artifact_ref_json(req_json: &str) -> Value {
    let parsed: Value = match serde_json::from_str(req_json) {
        Ok(v) => v,
        Err(e) => {
            return json!({
                "ok": false,
                "valid": false,
                "error": format!("invalid artifact JSON: {e}")
            });
        }
    };
    let candidate = parsed.get("artifact").unwrap_or(&parsed);
    match validate_artifact_ref_value(candidate) {
        Ok(artifact) => {
            let expires_at = candidate.get("expiresAt").and_then(Value::as_str);
            json!({
                "ok": true,
                "valid": true,
                "artifact": artifact_ref_to_camel_json(&artifact, expires_at),
            })
        }
        Err(err) => json!({
            "ok": true,
            "valid": false,
            "error": err,
        }),
    }
}

fn read_bounded_regular_file(path: &Path, max_bytes: usize) -> Result<Vec<u8>, String> {
    let file = OpenOptions::new()
        .read(true)
        .open(path)
        .map_err(|e| format!("failed to open artifact file: {e}"))?;
    let mut bytes = Vec::new();
    let limit = (max_bytes as u64).saturating_add(1);
    file.take(limit)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("failed to read artifact file: {e}"))?;
    if bytes.len() > max_bytes {
        return Err(format!("artifact PNG exceeds max size ({max_bytes} bytes)"));
    }
    Ok(bytes)
}

fn write_new_private_png(dir: &Path, artifact_id: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let file_path = dir.join(format!("{artifact_id}.png"));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(&file_path)
        .map_err(|e| format!("failed to create artifact file: {e}"))?;
    file.write_all(bytes)
        .map_err(|e| format!("failed to write artifact file: {e}"))?;
    file.flush()
        .map_err(|e| format!("failed to flush artifact file: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&file_path, fs::Permissions::from_mode(0o600));
    }
    fs::canonicalize(&file_path)
        .map_err(|e| format!("failed to canonicalize written artifact file: {e}"))
}

pub fn seal_screenshot_artifact_value(state_dir: &Path, req: &Value) -> Value {
    let ttl_secs = clamp_ttl_secs(req);
    let artifacts_dir = match ensure_artifacts_dir(state_dir) {
        Ok(d) => d,
        Err(err) => return json!({ "ok": false, "error": err }),
    };

    let now = SystemTime::now();
    prune_artifacts_dir(&artifacts_dir, now);

    let file_path_opt = req
        .get("filePath")
        .or_else(|| req.get("file_path"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let b64_opt = req
        .get("pngBase64")
        .or_else(|| req.get("png_base64"))
        .or_else(|| req.get("dataUrl"))
        .or_else(|| req.get("data_url"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let (artifact_id, canonical_file, bytes) = if let Some(raw_file) = file_path_opt {
        let candidate = Path::new(raw_file);
        let meta = match fs::symlink_metadata(candidate) {
            Ok(m) => m,
            Err(e) => return json!({ "ok": false, "error": format!("artifact file stat failed: {e}") }),
        };
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            return json!({
                "ok": false,
                "error": "artifact filePath must be a regular non-symlink file"
            });
        }
        let canonical = match fs::canonicalize(candidate) {
            Ok(p) => p,
            Err(e) => return json!({ "ok": false, "error": format!("artifact file canonicalize failed: {e}") }),
        };
        if !canonical.starts_with(&artifacts_dir) {
            return json!({
                "ok": false,
                "error": "artifact filePath escapes the sandboxed artifacts directory"
            });
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&canonical, fs::Permissions::from_mode(0o600));
        }
        let data = match read_bounded_regular_file(&canonical, MAX_ARTIFACT_PNG_BYTES) {
            Ok(b) => b,
            Err(err) => return json!({ "ok": false, "error": err }),
        };
        let stem = canonical
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= 128
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            })
            .map(str::to_owned)
            .unwrap_or_else(|| format!("shot_{}", Uuid::now_v7().simple()));
        (stem, canonical, data)
    } else if let Some(raw_b64) = b64_opt {
        let stripped = raw_b64
            .strip_prefix("data:image/png;base64,")
            .or_else(|| {
                let lower = raw_b64.get(..22).map(|p| p.to_ascii_lowercase());
                if lower.as_deref() == Some("data:image/png;base64,") {
                    Some(&raw_b64[22..])
                } else {
                    None
                }
            })
            .unwrap_or(raw_b64);
        let decoded = match base64_decode(stripped.trim()) {
            Ok(b) => b,
            Err(e) => return json!({ "ok": false, "error": format!("invalid PNG base64: {e}") }),
        };
        if decoded.len() > MAX_ARTIFACT_PNG_BYTES {
            return json!({
                "ok": false,
                "error": format!("artifact PNG exceeds max size ({MAX_ARTIFACT_PNG_BYTES} bytes)")
            });
        }
        if let Err(err) = parse_png_dimensions(&decoded) {
            return json!({ "ok": false, "error": err });
        }
        let id = format!("shot_{}", Uuid::now_v7().simple());
        let written = match write_new_private_png(&artifacts_dir, &id, &decoded) {
            Ok(p) => p,
            Err(err) => return json!({ "ok": false, "error": err }),
        };
        (id, written, decoded)
    } else {
        return json!({
            "ok": false,
            "error": "seal_artifact requires `filePath` or `pngBase64`"
        });
    };

    let (width, height) = match parse_png_dimensions(&bytes) {
        Ok(dims) => dims,
        Err(err) => return json!({ "ok": false, "error": err }),
    };

    let uri = match path_to_file_uri(&canonical_file) {
        Ok(u) => u,
        Err(err) => return json!({ "ok": false, "error": err }),
    };

    let blake3_digest = blake3::hash(&bytes).to_hex().to_string();
    let artifact = ArtifactRef {
        artifact_id,
        uri,
        mime_type: "image/png".to_owned(),
        byte_size: bytes.len() as u64,
        blake3_digest,
        duration_ms: None,
        width: Some(width),
        height: Some(height),
        fps: None,
        ttl_secs,
        trust_tier: TrustTier::T2,
    };

    if let Err(err) = artifact.validate() {
        return json!({ "ok": false, "error": err.to_string() });
    }

    let expires_time = now + Duration::from_secs(ttl_secs);
    let expires_at = Timestamp::try_from(expires_time)
        .map(|ts| ts.to_string())
        .unwrap_or_default();

    json!({
        "ok": true,
        "artifact": artifact_ref_to_camel_json(&artifact, Some(&expires_at)),
    })
}

pub fn artifact_policy_json() -> Value {
    json!({
        "specVersion": "MED-001..MED-003",
        "allowedSchemes": ["file:///", "artifact://", "https://"],
        "forbiddenSchemes": FORBIDDEN_ARTIFACT_SCHEMES,
        "defaultTtlSecs": DEFAULT_ARTIFACT_TTL_SECS,
        "minTtlSecs": MIN_ARTIFACT_TTL_SECS,
        "maxTtlSecs": MAX_ARTIFACT_TTL_SECS,
        "maxBytes": MAX_ARTIFACT_PNG_BYTES,
        "maxFilesOnDisk": MAX_ARTIFACTS_ON_DISK,
        "digestAlgorithm": "blake3",
        "trustTier": "T2",
    })
}
