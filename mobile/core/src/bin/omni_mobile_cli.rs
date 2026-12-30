use omni_mobile_core::adblock::{compile_wk_content_rule_list, cosmetic_css_for_host, strip_tracking_params};
use omni_mobile_core::e2ee_sync::{
    ShardEnvelope, decrypt_shard_envelope, encrypt_shard_envelope, merge_workspace_lww,
    sign_manifest_bytes, verify_manifest_bytes,
};
use omni_mobile_core::omni_ai::build_page_ai_prompt;
use serde_json::{Value, json};
use std::io::{self, Read};

fn main() {
    let mut input = String::new();
    if io::stdin().read_to_string(&mut input).is_err() {
        println!("{}", json!({ "ok": false, "error": "failed reading stdin" }));
        std::process::exit(1);
    }
    let req: Value = match serde_json::from_str(&input) {
        Ok(v) => v,
        Err(e) => {
            println!("{}", json!({ "ok": false, "error": format!("invalid JSON: {e}") }));
            std::process::exit(1);
        }
    };
    let cmd = req.get("cmd").and_then(Value::as_str).unwrap_or("");
    let out = match cmd {
        "encrypt_shard" => {
            let payload = req.get("payload").cloned().unwrap_or(Value::Null);
            let pass = req.get("passphrase").and_then(Value::as_str).unwrap_or("");
            let repo_id = req.get("repoId").and_then(Value::as_str).unwrap_or("");
            let shard = req.get("shard").and_then(Value::as_str).unwrap_or("");
            let comp = req.get("comp").and_then(Value::as_str).unwrap_or("gzip");
            let salt_opt = req
                .get("saltBase64")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .and_then(|s| {
                    use base64::Engine as _;
                    base64::engine::general_purpose::STANDARD.decode(s.trim()).ok()
                });
            match encrypt_shard_envelope(&payload, pass, repo_id, shard, salt_opt.as_deref(), comp) {
                Ok(env) => json!({ "ok": true, "envelope": env }),
                Err(e) => json!({ "ok": false, "error": e }),
            }
        }
        "decrypt_shard" => {
            let env_val = req.get("envelope").cloned().unwrap_or(Value::Null);
            match serde_json::from_value::<ShardEnvelope>(env_val) {
                Ok(env) => {
                    let pass = req.get("passphrase").and_then(Value::as_str).unwrap_or("");
                    let repo_id = req.get("expectedRepoId").and_then(Value::as_str).unwrap_or("");
                    let shard = req.get("expectedShard").and_then(Value::as_str).unwrap_or("");
                    match decrypt_shard_envelope(&env, pass, repo_id, shard) {
                        Ok(payload) => json!({ "ok": true, "payload": payload }),
                        Err(e) => json!({ "ok": false, "error": e }),
                    }
                }
                Err(e) => json!({ "ok": false, "error": format!("ERR_CORRUPT_ENVELOPE: {e}") }),
            }
        }
        "sign_manifest" => {
            let pass = req.get("passphrase").and_then(Value::as_str).unwrap_or("");
            let salt_b64 = req.get("saltBase64").and_then(Value::as_str).unwrap_or("");
            let body_bytes = if let Some(raw_str) = req.get("manifestBodyJson").and_then(Value::as_str) {
                raw_str.as_bytes().to_vec()
            } else {
                serde_json::to_vec(req.get("manifestBody").unwrap_or(&Value::Null)).unwrap_or_default()
            };
            match sign_manifest_bytes(&body_bytes, pass, salt_b64) {
                Ok(hmac) => json!({ "ok": true, "hmac": hmac }),
                Err(e) => json!({ "ok": false, "error": e }),
            }
        }
        "verify_manifest" => {
            let pass = req.get("passphrase").and_then(Value::as_str).unwrap_or("");
            let salt_b64 = req.get("saltBase64").and_then(Value::as_str).unwrap_or("");
            let hmac_hex = req.get("hmac").and_then(Value::as_str).unwrap_or("");
            let body_bytes = if let Some(raw_str) = req.get("manifestBodyJson").and_then(Value::as_str) {
                raw_str.as_bytes().to_vec()
            } else {
                serde_json::to_vec(req.get("manifestBody").unwrap_or(&Value::Null)).unwrap_or_default()
            };
            match verify_manifest_bytes(&body_bytes, hmac_hex, pass, salt_b64) {
                Ok(valid) => json!({ "ok": true, "valid": valid }),
                Err(e) => json!({ "ok": true, "valid": false, "error": e }),
            }
        }
        "merge_workspace" => {
            let local = req.get("local").cloned().unwrap_or_else(|| json!({}));
            let remote = req.get("remote").cloned().unwrap_or_else(|| json!({}));
            let now_ms = req.get("nowMs").and_then(Value::as_i64).unwrap_or(0);
            json!({ "ok": true, "merged": merge_workspace_lww(&local, &remote, now_ms) })
        }
        "compile_wk_rules" => {
            let user_rules = req.get("userRules").and_then(Value::as_str).unwrap_or("");
            let enabled = req.get("enabledBuiltin").and_then(Value::as_bool).unwrap_or(true);
            compile_wk_content_rule_list(user_rules, enabled)
        }
        "cosmetic_css" => {
            let user_rules = req.get("userRules").and_then(Value::as_str).unwrap_or("");
            let host = req.get("host").and_then(Value::as_str).unwrap_or("");
            json!({ "ok": true, "css": cosmetic_css_for_host(user_rules, host) })
        }
        "strip_tracking" => {
            let raw_url = req.get("url").and_then(Value::as_str).unwrap_or("");
            strip_tracking_params(raw_url)
        }
        "build_ai_prompt" => build_page_ai_prompt(&req),
        other => json!({ "ok": false, "error": format!("unknown cmd `{other}`") }),
    };
    println!("{out}");
}
