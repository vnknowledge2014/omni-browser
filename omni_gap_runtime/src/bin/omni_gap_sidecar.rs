use std::io::{self, BufRead, Write};
use std::sync::{Arc, Mutex};

use omni_gap_runtime::connector::HostEmitFn;
use omni_gap_runtime::runtime::{
    OmniGapEngine, seal_artifact_static_json, validate_artifact_ref_static_json,
    validate_endpoint_uri_json, verify_receipt_static_json,
};
use serde_json::{Value, json};

fn write_ndjson(stdout_lock: &Arc<Mutex<io::Stdout>>, val: Value) {
    if let Ok(mut guard) = stdout_lock.lock() {
        let line = format!("{val}\n");
        let _ = guard.write_all(line.as_bytes());
        let _ = guard.flush();
    }
}

fn main() {
    let stdout_lock = Arc::new(Mutex::new(io::stdout()));
    let mut engine: Option<Arc<OmniGapEngine>> = None;

    let stdin = io::stdin();
    for line_res in stdin.lock().lines() {
        let Ok(line) = line_res else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let msg: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                write_ndjson(
                    &stdout_lock,
                    json!({ "type": "response", "id": Value::Null, "result": { "ok": false, "error": format!("malformed NDJSON: {e}") } }),
                );
                continue;
            }
        };

        if msg.get("type").and_then(Value::as_str) == Some("host_reply") {
            if let Some(eng) = &engine {
                let req_id = msg.get("reqId").and_then(Value::as_u64).unwrap_or(0);
                let ok = msg.get("ok").and_then(Value::as_bool).unwrap_or(false);
                let payload_val = if ok {
                    msg.get("data").cloned().unwrap_or(Value::Null)
                } else {
                    json!({ "error": msg.get("error").and_then(Value::as_str).unwrap_or("host error") })
                };
                eng.host_reply(req_id, ok, &payload_val.to_string());
            }
            continue;
        }

        let id = msg.get("id").cloned().unwrap_or(Value::Null);
        let cmd = msg.get("cmd").and_then(Value::as_str).unwrap_or("");
        let payload = msg.get("payload").cloned().unwrap_or_else(|| json!({}));
        let payload_str = payload.to_string();

        match cmd {
            "init" => {
                if let Some(prev) = engine.take() {
                    prev.shutdown();
                }
                let out_clone = Arc::clone(&stdout_lock);
                let emitter: HostEmitFn = Arc::new(move |req_id: u64, op: String, args: Value| {
                    write_ndjson(
                        &out_clone,
                        json!({
                            "type": "host_call",
                            "reqId": req_id,
                            "op": op,
                            "args": args,
                        }),
                    );
                });
                match OmniGapEngine::new(&payload_str, Some(emitter)) {
                    Ok(eng) => {
                        let eng_arc = Arc::new(eng);
                        let status = eng_arc.get_status_json();
                        engine = Some(eng_arc);
                        write_ndjson(
                            &stdout_lock,
                            json!({ "type": "response", "id": id, "result": status }),
                        );
                    }
                    Err(err) => {
                        write_ndjson(
                            &stdout_lock,
                            json!({ "type": "response", "id": id, "result": { "ok": false, "error": err } }),
                        );
                    }
                }
            }
            "shutdown" => {
                if let Some(eng) = engine.take() {
                    eng.shutdown();
                }
                write_ndjson(
                    &stdout_lock,
                    json!({ "type": "response", "id": id, "result": { "ok": true } }),
                );
                break;
            }
            "validate_endpoint" => {
                let raw = payload.get("uri").and_then(Value::as_str).unwrap_or("");
                let res = validate_endpoint_uri_json(raw);
                write_ndjson(
                    &stdout_lock,
                    json!({ "type": "response", "id": id, "result": res }),
                );
            }
            "verify_receipt" => {
                let res = verify_receipt_static_json(&payload_str);
                write_ndjson(
                    &stdout_lock,
                    json!({ "type": "response", "id": id, "result": res }),
                );
            }
            "validate_artifact_ref" => {
                let res = validate_artifact_ref_static_json(&payload_str);
                write_ndjson(
                    &stdout_lock,
                    json!({ "type": "response", "id": id, "result": res }),
                );
            }
            "seal_artifact" => {
                let eng_opt = engine.as_ref().map(Arc::clone);
                let out_clone = Arc::clone(&stdout_lock);
                std::thread::spawn(move || {
                    let result = if let Some(eng) = eng_opt {
                        eng.seal_artifact_json(&payload_str)
                    } else {
                        seal_artifact_static_json(&payload_str)
                    };
                    write_ndjson(
                        &out_clone,
                        json!({ "type": "response", "id": id, "result": result }),
                    );
                });
            }
            "execute" | "decide" | "get_status" | "set_transport_modes" | "lan_pairing" | "invalidate_cache" | "cua_doctor" => {
                let Some(eng) = engine.as_ref().map(Arc::clone) else {
                    write_ndjson(
                        &stdout_lock,
                        json!({ "type": "response", "id": id, "result": { "ok": false, "error": "runtime not initialized" } }),
                    );
                    continue;
                };
                let cmd_owned = cmd.to_owned();
                let out_clone = Arc::clone(&stdout_lock);
                // Dispatch blocking commands on worker threads so the stdin reader loop stays free
                // to process concurrent `host_reply` frames without deadlock.
                std::thread::spawn(move || {
                    let result = match cmd_owned.as_str() {
                        "execute" => eng.execute_json(&payload_str),
                        "decide" => eng.decide_json(&payload_str),
                        "get_status" => eng.get_status_json(),
                        "set_transport_modes" => eng.set_transport_modes_json(&payload_str),
                        "lan_pairing" => eng.lan_pairing_json(&payload_str),
                        "invalidate_cache" => {
                            let branch = payload.get("branch").and_then(Value::as_str).unwrap_or("browser");
                            eng.invalidate_cache(branch)
                        }
                        "cua_doctor" => eng.cua_doctor_json(&payload_str),
                        _ => json!({ "ok": false, "error": "unreachable" }),
                    };
                    write_ndjson(
                        &out_clone,
                        json!({ "type": "response", "id": id, "result": result }),
                    );
                });
            }
            other => {
                write_ndjson(
                    &stdout_lock,
                    json!({ "type": "response", "id": id, "result": { "ok": false, "error": format!("unknown cmd `{other}`") } }),
                );
            }
        }
    }

    if let Some(eng) = engine.take() {
        eng.shutdown();
    }
}
