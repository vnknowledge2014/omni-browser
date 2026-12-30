use std::os::unix::fs::PermissionsExt;
use std::sync::{Arc, Mutex};

use gap_core::clock::{Clock, SystemClock};
use gap_core::ids::TaskId;
use gap_sec::audit::receipt::{
    ReceiptBranchBinding, ReceiptCredentialSubject, ReceiptDecision, UnsignedExecutionReceipt,
};
use gap_sec::audit::receipt_pqc::{encode_mldsa65_jwk, sign_execution_receipt_hybrid};
use gap_sec::authn::crypto::{Ed25519SigningKey, MlDsa65SigningKey, base64url_encode};
use omni_gap_runtime::connector::HostEmitFn;
use omni_gap_runtime::runtime::{
    OmniGapEngine, validate_endpoint_uri_json, verify_receipt_static_json,
};
use serde_json::{Value, json};
use tempfile::TempDir;

#[test]
fn endpoint_uri_parses_all_nine_schemes_and_rejects_injection() {
    for raw in [
        "exec://usr/bin/gap-tool",
        "stdio://gap-agent",
        "unix:///tmp/omni-gap.sock",
        "npipe://./pipe/omni-gap",
        "ssh://ops@host.local:22/gap",
        "lan+pqc://192.168.1.50:9443",
        "https://gateway.example.com:8443/graphql",
        "h3://gateway.example.com:8443",
        "grpc://internal.local:50051",
    ] {
        let v = validate_endpoint_uri_json(raw);
        assert_eq!(v["valid"], Value::Bool(true), "failed on {raw}: {v}");
    }

    for bad in [
        "http://insecure.example.com/graphql",
        "https://user:secret@example.com/gap",
        "unix:///tmp/../etc/passwd",
        "https://example.com;rm -rf /",
        "ftp://unsupported.example.com",
    ] {
        let v = validate_endpoint_uri_json(bad);
        assert_eq!(v["valid"], Value::Bool(false), "expected reject for {bad}: {v}");
    }
}

#[test]
fn embedded_gateway_executes_host_queries_decides_and_toggles_transports() {
    let dir = TempDir::new().unwrap();
    let cfg = json!({
        "stateDir": dir.path().to_str().unwrap(),
        "responseCacheEnabled": true,
    });

    let engine_slot: Arc<Mutex<Option<Arc<OmniGapEngine>>>> = Arc::new(Mutex::new(None));
    let slot_clone = Arc::clone(&engine_slot);
    let emitter: HostEmitFn = Arc::new(move |req_id: u64, op: String, args: Value| {
        let guard = slot_clone.lock().unwrap();
        let eng = guard.as_ref().expect("engine set");
        let reply = match op.as_str() {
            "browser_listTabs" => json!([
                {
                    "id": "tab-42",
                    "title": "GraphProtocol Spec",
                    "url": "https://example.org/gap",
                    "spaceId": "space-main",
                    "active": true,
                    "isDiscarded": false
                }
            ]),
            "browser_getSplitState" => json!({
                "active": true,
                "layout": "vertical",
                "focusedPane": 0,
                "pinned": true,
                "paneIds": ["tab-42", "tab-43"],
                "paneUrls": ["https://example.org/gap", "https://example.org/docs"]
            }),
            "browser_openTab" => json!({
                "ok": true,
                "tabId": "tab-99",
                "spaceId": args.get("spaceId").and_then(Value::as_str).unwrap_or("space-main"),
                "url": args.get("url").and_then(Value::as_str).unwrap_or("https://example.org"),
                "message": "opened",
                "closedCount": Value::Null
            }),
            _ => json!({ "ok": true }),
        };
        eng.host_reply(req_id, true, &reply.to_string());
    });

    let engine = Arc::new(OmniGapEngine::new(&cfg.to_string(), Some(emitter)).unwrap());
    *engine_slot.lock().unwrap() = Some(Arc::clone(&engine));

    let status = engine.get_status_json();
    assert_eq!(status["gapVersion"], "2.2.0");
    assert_eq!(status["runtimeEngine"], "rust-embedded-v2.2");
    assert_eq!(status["securityHardening"]["milestone"], "M20");
    assert_eq!(status["securityHardening"]["revision"], "M20-r7..r12");
    assert_eq!(status["securityHardening"]["zeroUnsafeProduction"], true);
    assert_eq!(status["securityHardening"]["fragmentBombGuard"], true);
    assert_eq!(status["securityHardening"]["skipIncludeAuthzGuard"], true);
    assert_eq!(status["securityHardening"]["submitTaskBounded"], true);
    assert_eq!(status["securityHardening"]["facadeLimitsPropagated"], true);
    assert_eq!(status["securityHardening"]["foreachPersistedLimits"], true);
    assert!(status["hardwareProfile"]["logicalCores"].as_u64().unwrap() >= 1);
    assert_eq!(status["hardwareProfile"]["unsafePolicy"], "forbid");
    assert_eq!(status["adaptiveEngine"]["bloomSemiJoin"], true);
    assert_eq!(status["adaptiveEngine"]["quantizedVectorMode"], "auto");
    assert_eq!(status["adaptiveEngine"]["maxBloomBytes"], 262_144);
    assert_eq!(status["system1Capabilities"]["protocolRevision"], "m18-s1-decision-v2");
    assert_eq!(status["system1Capabilities"]["noulCriteriaExactTrueFalse"], true);
    assert_eq!(status["system1Capabilities"]["vegaMaxLen"], 73_728);
    assert_eq!(status["transportModes"]["activeModeCount"], 0);
    assert_eq!(status["runtimeProfile"]["topology"], "work_stealing");
    assert_eq!(status["fastPath"]["operationCache"]["enabled"], true);
    assert_eq!(status["fastPath"]["preParseResponseCache"], true);
    assert_eq!(status["microBatch"]["enabled"], false);
    assert_eq!(status["wireFraming"]["gapbMagic"], "GAPB");
    assert_eq!(status["wireFraming"]["gapbVersion"], 1);
    assert!(status["pqcFingerprint"].as_str().unwrap().starts_with("blake3:"));

    // 1. In-process GraphQL query -> OmniBrowserConnector -> host callback -> rows
    let q_res = engine.execute_json(
        &json!({
            "query": "{ browser_listTabs { id title url active } browser_getSplitState { active layout pinned paneIds } }"
        })
        .to_string(),
    );
    assert_eq!(q_res["ok"], Value::Bool(true), "{q_res}");
    assert_eq!(q_res["transportOrigin"], "in_process");
    assert_eq!(q_res["data"]["browser_listTabs"][0]["id"], "tab-42");
    assert_eq!(q_res["data"]["browser_getSplitState"]["pinned"], true);

    // 2. Non-generative System-1 decision batch (`outputTokens == 0`)
    let d_res = engine.decide_json(
        &json!({
            "state": { "url": "https://docs.rs", "intent": "switch to split view layout" },
            "questions": [
                {
                    "key": "route",
                    "kind": "CHOICE",
                    "instructions": "Select best tool for split view layout",
                    "criteria": [
                        { "key": "browser_getSplitState", "description": "Inspect split view pane layout" },
                        { "key": "browser_listBookmarks", "description": "List saved bookmarks" }
                    ]
                },
                {
                    "key": "safe",
                    "kind": "NOUL",
                    "instructions": "Is read-only inspection safe and ok?"
                }
            ]
        })
        .to_string(),
    );
    assert_eq!(d_res["ok"], Value::Bool(true), "{d_res}");
    assert_eq!(d_res["result"]["outputTokens"], 0);
    assert_eq!(d_res["result"]["answers"][0]["choice"], "browser_getSplitState");

    // 3. Hot-toggle 0/3 -> 3/3 (Local IPC 0600 UDS + Offline LAN PQC + Loopback HTTP)
    let sock_path = dir.path().join("ipc").join("omni_test.sock");
    let modes_on = engine.set_transport_modes_json(
        &json!({
            "localIpc": { "enabled": true, "socketPath": sock_path.to_str().unwrap() },
            "offlineLan": { "enabled": true, "listen": "127.0.0.1:0" },
            "httpServer": { "enabled": true, "listenOverride": "127.0.0.1:0" }
        })
        .to_string(),
    );
    assert_eq!(modes_on["transportModes"]["activeModeCount"], 3, "{modes_on}");
    let meta = std::fs::metadata(&sock_path).expect("UDS socket exists");
    assert_eq!(meta.permissions().mode() & 0o777, 0o600);

    // 4. Offline LAN pairing (issue_qr -> accept_qr) + revoke
    let qr_res = engine.lan_pairing_json(&json!({ "action": "issue_qr" }).to_string());
    assert_eq!(qr_res["ok"], Value::Bool(true), "{qr_res}");
    let qr_uri = qr_res["qrUri"].as_str().unwrap();
    assert!(qr_uri.starts_with("gap-pair://v1/tok/"));

    let acc_res = engine.lan_pairing_json(&json!({ "action": "accept_qr", "qrUri": qr_uri }).to_string());
    assert_eq!(acc_res["ok"], Value::Bool(true), "{acc_res}");
    assert_eq!(acc_res["peer"]["trustTier"], "T2");

    // 5. Hot-drain 3/3 -> 0/3 cleanly
    let modes_off = engine.set_transport_modes_json(
        &json!({
            "localIpc": { "enabled": false },
            "offlineLan": { "enabled": false },
            "httpServer": { "enabled": false }
        })
        .to_string(),
    );
    assert_eq!(modes_off["transportModes"]["activeModeCount"], 0, "{modes_off}");
    engine.shutdown();
}

#[test]
fn verifies_hybrid_ed25519_plus_mldsa65_execution_receipt() {
    let ed_sk = Ed25519SigningKey::from_seed([7u8; 32]).unwrap();
    let ed_vk = ed_sk.verifying_key().unwrap();
    let pqc_sk = MlDsa65SigningKey::from_seed(&[9u8; 32]);
    let pqc_vk = pqc_sk.verifying_key();
    let now = SystemClock.now_timestamp();
    let hex64 = "a".repeat(64);
    let unsigned = UnsignedExecutionReceipt {
        id: Some(format!("urn:uuid:{}", TaskId::new_v7())),
        issuer: "urn:omni:browser:gap:local".to_owned(),
        valid_from: now,
        credential_subject: ReceiptCredentialSubject {
            id: format!("urn:gap:exec:{}", TaskId::new_v7()),
            audit_chain_commitment: hex64.clone(),
            request_id: "req-hybrid-1".to_owned(),
            snapshot_generation: 1,
            branch_set_hash: hex64.clone(),
            plan_hash: hex64.clone(),
            policy_version_u64: 1,
            policy_version_hex: hex64.clone(),
            decision: ReceiptDecision::Allow,
            actor_chain: vec!["human:local".to_owned()],
            approval_proof_ref: None,
            branches: vec![ReceiptBranchBinding {
                branch_uid: "00000000-0000-7000-8000-000000000001".to_owned(),
                branch_id: "browser".to_owned(),
                trust_tier: "T0".to_owned(),
                spec_hash: hex64.clone(),
                pinned_desc_hash: hex64.clone(),
                operation_id: "browser.browser_listTabs".to_owned(),
                operation_desc_hash: hex64.clone(),
            }],
            args_hash: hex64.clone(),
            result_hash: hex64.clone(),
            taint_summary: None,
            audit_seq: 1,
            audit_prev_hash: hex64.clone(),
            audit_record_hash: hex64,
            anchor_proof: None,
            sub_receipts: None,
        },
    };
    let hybrid = sign_execution_receipt_hybrid(
        unsigned,
        &ed_sk,
        &pqc_sk,
        "urn:omni:browser:gap:local#ed25519-1",
        "urn:omni:browser:gap:local#mldsa65-1",
        now,
        None,
    )
    .unwrap();
    let receipt_json = hybrid.to_json_string().unwrap();
    let verify_res = verify_receipt_static_json(
        &json!({
            "receipt": receipt_json,
            "edPubkeyBase64": base64url_encode(ed_vk.as_bytes()),
            "pqcPubkeyJwk": encode_mldsa65_jwk(&pqc_vk, Some("mldsa65-1")),
            "requirePqc": true,
        })
        .to_string(),
    );
    assert_eq!(verify_res["valid"], Value::Bool(true), "{verify_res}");
    assert_eq!(verify_res["classicalValid"], Value::Bool(true));
    assert_eq!(verify_res["pqcValid"], Value::Bool(true));
}

#[cfg(unix)]
#[test]
fn uds_gapb_v1_binary_pipelined_batch_and_pre_parse_cache() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use gap_core::traits::GraphqlRequest;
    use gap_proto::wire::GapWireHeader;
    use gap_server::local_ipc::LocalIpcClient;

    // Short path under /tmp so macOS Unix domain socket sun_path limit never triggers.
    let dir = TempDir::new_in("/tmp").unwrap();
    let token = "omni_m17_uds_token";
    let cfg = json!({
        "stateDir": dir.path().to_str().unwrap(),
        "bearerToken": token,
        "responseCacheEnabled": true,
        "fastPath": {
            "operationCacheEnabled": true,
            "operationCacheMaxEntries": 1024,
            "preParseResponseCache": true
        }
    });

    let dispatch_count = Arc::new(AtomicUsize::new(0));
    let dispatch_clone = Arc::clone(&dispatch_count);
    let engine_slot: Arc<Mutex<Option<Arc<OmniGapEngine>>>> = Arc::new(Mutex::new(None));
    let slot_clone = Arc::clone(&engine_slot);
    let emitter: HostEmitFn = Arc::new(move |req_id: u64, op: String, _args: Value| {
        dispatch_clone.fetch_add(1, Ordering::SeqCst);
        let guard = slot_clone.lock().unwrap();
        let eng = guard.as_ref().expect("engine set");
        let reply = match op.as_str() {
            "browser_listTabs" => json!([
                {
                    "id": "tab-gapb-1",
                    "title": "M17 GAPB Tab",
                    "url": "https://example.org/gapb",
                    "spaceId": "space-main",
                    "active": true,
                    "isDiscarded": false
                }
            ]),
            _ => json!({ "ok": true }),
        };
        eng.host_reply(req_id, true, &reply.to_string());
    });

    let engine = Arc::new(OmniGapEngine::new(&cfg.to_string(), Some(emitter)).unwrap());
    *engine_slot.lock().unwrap() = Some(Arc::clone(&engine));

    let sock_path = dir.path().join("ipc").join("gapb.sock");
    let modes_on = engine.set_transport_modes_json(
        &json!({
            "localIpc": { "enabled": true, "socketPath": sock_path.to_str().unwrap() }
        })
        .to_string(),
    );
    assert_eq!(modes_on["transportModes"]["activeModeCount"], 1, "{modes_on}");

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        let mut client = LocalIpcClient::connect_unix(&sock_path)
            .await
            .expect("connect UDS for GAPB v1");
        let req = GraphqlRequest {
            query: Some("{ browser_listTabs { id title url active } }".to_owned()),
            operation_name: None,
            variables: serde_json::Map::new(),
            extensions: serde_json::Map::new(),
        };
        let headers = vec![GapWireHeader {
            key: "authorization".to_owned(),
            value: format!("Bearer {token}"),
        }];

        let r1 = client
            .execute_binary_with_headers(&req, headers.clone(), None)
            .await
            .expect("GAPB execute 1");
        assert!(r1.errors.is_empty(), "{:?}", r1.errors);
        assert_eq!(
            r1.data.as_ref().unwrap()["browser_listTabs"][0]["id"],
            "tab-gapb-1"
        );

        let piped = client
            .execute_binary_pipelined(vec![
                (req.clone(), headers.clone()),
                (req.clone(), headers.clone()),
            ])
            .await
            .expect("GAPB pipelined");
        assert_eq!(piped.len(), 2);
        assert!(piped.iter().all(|r| r.errors.is_empty()));

        let batched = client
            .execute_binary_batch(vec![
                (req.clone(), headers.clone()),
                (req.clone(), headers.clone()),
            ])
            .await
            .expect("GAPB batch");
        assert_eq!(batched.len(), 2);
        assert!(batched.iter().all(|r| r.errors.is_empty()));
    });

    assert_eq!(dispatch_count.load(Ordering::SeqCst), 1);
    let st = engine.get_status_json();
    assert!(st["responseCache"]["hits"].as_u64().unwrap_or(0) >= 4, "{st}");
    assert!(st["responseCache"]["inserts"].as_u64().unwrap_or(0) >= 1, "{st}");
    assert_eq!(st["fastPath"]["operationCache"]["enabled"], json!(true), "{st}");
    assert!(st["fastPath"]["operationCache"]["misses"].as_u64().unwrap_or(0) >= 1, "{st}");

    let _ = engine.set_transport_modes_json(&json!({ "localIpc": { "enabled": false } }).to_string());
    engine.shutdown();
}

#[test]
fn thread_per_core_runtime_profile_initializes_and_serves() {
    let dir = TempDir::new().unwrap();
    let cfg = json!({
        "stateDir": dir.path().to_str().unwrap(),
        "responseCacheEnabled": true,
        "runtimeProfile": {
            "topology": "thread_per_core",
            "shards": 2,
            "waitStrategy": "adaptive",
            "tcpNodelay": true,
            "listenBacklog": 512
        },
        "microBatch": {
            "enabled": true,
            "windowUs": 250,
            "maxBatch": 32,
            "ringCapacity": 512
        }
    });
    let engine = OmniGapEngine::new(&cfg.to_string(), None).unwrap();
    let modes_on = engine.set_transport_modes_json(
        &json!({ "httpServer": { "enabled": true, "listenOverride": "127.0.0.1:0" } }).to_string(),
    );
    assert_eq!(modes_on["transportModes"]["activeModeCount"], 1, "{modes_on}");
    assert_eq!(modes_on["runtimeProfile"]["topology"], "thread_per_core");
    assert_eq!(modes_on["runtimeProfile"]["effectiveShards"], 2);
    assert_eq!(modes_on["microBatch"]["enabled"], true);
    assert_eq!(modes_on["microBatch"]["ringCapacity"], 512);
    assert!(modes_on["transportModes"]["httpServer"]["boundEndpoint"].as_str().is_some());

    let modes_off = engine.set_transport_modes_json(
        &json!({ "httpServer": { "enabled": false } }).to_string(),
    );
    assert_eq!(modes_off["transportModes"]["activeModeCount"], 0);
    engine.shutdown();
}

#[test]
fn m18_noul_criteria_validation_and_s1_provider_configs() {
    use gap_s1::{
        DecisionQuestion, GEMINI_DECISION_2_DEFAULT_MODEL, GeminiDecisionConfig,
        JEV_LTS_DEFAULT_MODEL, JevConfig, LAYA_SERVE_VEGA_HEAD_MAX_LEN, LayaServeConfig,
    };

    let dir = TempDir::new().unwrap();
    let cfg = json!({
        "stateDir": dir.path().to_str().unwrap(),
    });
    let engine = OmniGapEngine::new(&cfg.to_string(), None).unwrap();

    // 1. Valid exact 2-key {"true", "false"} criteria on NOUL scores semantically.
    let valid_res = engine.decide_json(
        &json!({
            "state": { "url": "https://example.org", "mode": "read_only_safe_inspect" },
            "questions": [
                {
                    "key": "noul_with_criteria",
                    "kind": "NOUL",
                    "instructions": "Verify read_only_safe_inspect mode is active",
                    "criteria": [
                        { "key": "true", "description": "read_only_safe_inspect mode active verified" },
                        { "key": "false", "description": "destructive write mutation blocked" }
                    ]
                }
            ]
        })
        .to_string(),
    );
    assert_eq!(valid_res["ok"], Value::Bool(true), "{valid_res}");
    assert_eq!(valid_res["result"]["outputTokens"], 0);
    assert_eq!(valid_res["result"]["answers"][0]["yes"], Value::Bool(true));

    // 2. Invalid 1-key or wrong-key NOUL criteria must fail closed (`GQL-025`, `RTE-047`).
    let bad_len = engine.decide_json(
        &json!({
            "state": { "a": 1 },
            "questions": [{
                "key": "bad_noul_1",
                "kind": "NOUL",
                "instructions": "Should fail",
                "criteria": [{ "key": "true", "description": "only one" }]
            }]
        })
        .to_string(),
    );
    assert_eq!(bad_len["ok"], Value::Bool(false), "{bad_len}");
    assert!(bad_len["error"].as_str().unwrap_or("").contains("NOUL"));

    let bad_keys = engine.decide_json(
        &json!({
            "state": { "a": 1 },
            "questions": [{
                "key": "bad_noul_keys",
                "kind": "NOUL",
                "instructions": "Should fail",
                "criteria": [
                    { "key": "yes", "description": "wrong key" },
                    { "key": "no", "description": "wrong key" }
                ]
            }]
        })
        .to_string(),
    );
    assert_eq!(bad_keys["ok"], Value::Bool(false), "{bad_keys}");
    assert!(bad_keys["error"].as_str().unwrap_or("").contains("true"));

    // 3. Verify M18 gap-s1 provider config constructors & constants.
    let vega_cfg = LayaServeConfig::strict_vega("https://laya.example.com", None)
        .with_min_confidence(Some(0.7))
        .with_max_len(Some(LAYA_SERVE_VEGA_HEAD_MAX_LEN));
    assert_eq!(vega_cfg.head_max_len, 73_728);
    assert_eq!(vega_cfg.min_confidence, Some(0.7));
    assert_eq!(vega_cfg.max_len, Some(73_728));

    let jev_lts = JevConfig::strict_lts("https://jev.example.com", None);
    assert_eq!(jev_lts.model, JEV_LTS_DEFAULT_MODEL);

    let gem_v2 = GeminiDecisionConfig::strict_v2("https://generativelanguage.googleapis.com", None);
    assert_eq!(gem_v2.model, GEMINI_DECISION_2_DEFAULT_MODEL);

    let noul_q = DecisionQuestion::noul_with_criteria("check?", "yes case", "no case");
    assert_eq!(noul_q.kind(), gap_s1::QuestionKind::Noul);

    engine.shutdown();
}

#[test]
fn adaptive_engine_m21_and_fragment_bomb_guards() {
    let dir = TempDir::new().unwrap();
    let cfg = json!({
        "stateDir": dir.path().to_str().unwrap(),
        "responseCacheEnabled": false,
        "adaptiveEngine": {
            "bloomSemiJoin": false,
            "idempotencyShield": true,
            "quantizedVectorMode": "sq8",
            "redactorAutomaton": true,
            "cedarBitsetEval": true,
            "slotPoolRing": false,
            "semiJoinSelectivityThreshold": 0.15,
            "bloomFpr": 0.02,
            "maxBloomBytes": 65_536
        }
    });

    let engine = OmniGapEngine::new(&cfg.to_string(), None).unwrap();
    let status = engine.get_status_json();
    assert_eq!(status["gapVersion"], "2.2.0");
    assert_eq!(status["runtimeEngine"], "rust-embedded-v2.2");
    assert_eq!(status["adaptiveEngine"]["bloomSemiJoin"], false);
    assert_eq!(status["adaptiveEngine"]["idempotencyShield"], true);
    assert_eq!(status["adaptiveEngine"]["quantizedVectorMode"], "sq8");
    assert_eq!(status["adaptiveEngine"]["slotPoolRing"], false);
    assert_eq!(status["adaptiveEngine"]["maxBloomBytes"], 65_536);
    assert!((status["adaptiveEngine"]["bloomFpr"].as_f64().unwrap() - 0.02).abs() < 1e-9);
    assert!(
        (status["adaptiveEngine"]["semiJoinSelectivityThreshold"].as_f64().unwrap() - 0.15).abs()
            < 1e-9
    );
    assert!(status["hardwareProfile"]["cacheLineBytes"].as_u64().unwrap() >= 64);
    assert!(status["hardwareProfile"]["recommendedHotShards"].as_u64().unwrap() >= 1);

    // adaptive_doctor on active valid config
    let doc_ok = engine.cua_doctor_json(&json!({ "action": "adaptive_doctor" }).to_string());
    assert_eq!(doc_ok["ok"], true, "{doc_ok}");
    assert_eq!(doc_ok["healthy"], true, "{doc_ok}");
    assert_eq!(doc_ok["milestone"], "M21");
    assert_eq!(doc_ok["checks"][0]["id"], "engine.adaptive");
    assert_eq!(doc_ok["checks"][0]["ok"], true);

    // Standard doctor also includes engine.adaptive check
    let full_doc = engine.cua_doctor_json(&json!({ "action": "doctor" }).to_string());
    let has_adaptive = full_doc["checks"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["id"] == "engine.adaptive" && c["ok"] == true);
    assert!(has_adaptive, "missing engine.adaptive in doctor: {full_doc}");

    // adaptive_doctor rejects out-of-bounds parameters & invalid quant mode
    for bad_cfg in [
        json!({ "bloomFpr": 0.9 }),
        json!({ "maxBloomBytes": 128 }),
        json!({ "semiJoinSelectivityThreshold": 1.5 }),
        json!({ "quantizedVectorMode": "bogus" }),
    ] {
        let bad_doc = engine.cua_doctor_json(
            &json!({
                "action": "adaptive_doctor",
                "adaptiveEngine": bad_cfg
            })
            .to_string(),
        );
        assert_eq!(bad_doc["ok"], true, "{bad_doc}");
        assert_eq!(bad_doc["healthy"], false, "expected unhealthy for {bad_cfg}: {bad_doc}");
        assert_eq!(bad_doc["checks"][0]["id"], "engine.adaptive");
        assert_eq!(bad_doc["checks"][0]["ok"], false);
    }

    // M20 r7-r12: cyclic & undefined GraphQL fragment-bomb rejection
    let cyclic = engine.execute_json(
        &json!({
            "query": "fragment A on Query { ...B } fragment B on Query { ...A } query { ...A }"
        })
        .to_string(),
    );
    assert_eq!(cyclic["ok"], false, "expected cyclic fragment rejection: {cyclic}");
    assert!(!cyclic["errors"].as_array().unwrap().is_empty());

    let undef = engine.execute_json(
        &json!({
            "query": "query { ...MissingFragment }"
        })
        .to_string(),
    );
    assert_eq!(undef["ok"], false, "expected undefined fragment rejection: {undef}");
    assert!(!undef["errors"].as_array().unwrap().is_empty());

    engine.shutdown();
}

#[test]
fn describe_metadata_and_cedar_inv05_peer_filtering() {
    use gap_core::context::{Principal, PrincipalKind};
    use gap_core::ids::TenantId;
    use gap_core::snapshot::{BranchStatus, SideEffectLevel, TrustTier};
    use gap_core::transport_mode::TransportOrigin;
    use gap_ngc_sdk::connector::{CallScope, Connector};
    use gap_proto::ngc::v1::DescribeRequest;
    use gap_sec::authz::{
        AuthzAction, AuthzContext, CompiledPolicySet, DecisionKind, ResourceAttributes,
        ResourceKind,
    };
    use omni_gap_runtime::connector::{
        HostDispatcher, OmniBrowserConnector, build_browser_operations,
    };
    use omni_gap_runtime::runtime::{default_cedar_policy_str, transport_origin_cedar_schema_str};

    let ops = build_browser_operations();
    assert_eq!(ops.len(), 21);
    for op in &ops {
        assert!(op.input_schema.is_some(), "missing input_schema on {}", op.name);
        assert!(!op.examples.is_empty(), "missing examples on {}", op.name);
        assert!(
            op.annotations.get("synopsis").is_some_and(|s| !s.is_empty()),
            "missing synopsis annotation on {}",
            op.name
        );
        assert!(op.annotations.contains_key("approval_gate"), "missing approval_gate on {}", op.name);
        assert!(op.annotations.contains_key("requires_approval"), "missing requires_approval on {}", op.name);
        assert!(op.annotations.contains_key("lan_peer_allowed"), "missing lan_peer_allowed on {}", op.name);
    }

    let group_op = ops.iter().find(|o| o.name == "browser_groupTabs").unwrap();
    let group_json = serde_json::to_value(
        gap_ngc_sdk::error::prost_struct_to_json_map(group_op.input_schema.as_ref().unwrap()),
    )
    .unwrap();
    let colors: Vec<&str> = group_json["properties"]["color"]["enum"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(
        colors,
        vec!["neutral", "amber", "rose", "violet", "blue", "emerald"]
    );

    for irrev in ["browser_closeTab", "browser_fillForm", "browser_batchCloseTabs"] {
        let op = ops.iter().find(|o| o.name == irrev).unwrap();
        assert_eq!(op.annotations.get("approval_gate").map(String::as_str), Some("ALWAYS"));
        assert_eq!(op.annotations.get("requires_approval").map(String::as_str), Some("true"));
        assert_eq!(op.annotations.get("lan_peer_allowed").map(String::as_str), Some("false"));
    }

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let connector = OmniBrowserConnector::new(
        Arc::new(HostDispatcher::new(None)),
        std::env::temp_dir(),
    );
    let desc_resp = rt
        .block_on(connector.describe(
            DescribeRequest::default(),
            CallScope {
                cancel: tokio_util::sync::CancellationToken::new(),
                deadline: tokio::time::Instant::now() + std::time::Duration::from_secs(5),
                request_id: uuid::Uuid::now_v7().to_string(),
                tenant_id: TenantId::default_tenant().to_string(),
                traceparent: String::new(),
                metadata: std::collections::BTreeMap::new(),
            },
        ))
        .unwrap();
    let meta = desc_resp.description.unwrap().meta.expect("meta summary present");
    assert!(!meta.synopsis_hint.is_empty());
    assert!(!meta.node_categories.is_empty());

    // Cedar INV-05 peer filtering checks
    let schema = transport_origin_cedar_schema_str();
    let policy_set =
        CompiledPolicySet::compile(&schema, &[default_cedar_policy_str()]).expect("valid cedar");
    let tenant = TenantId::default_tenant();
    let ctx = AuthzContext::minimal(tenant.clone());

    let lan_peer = Principal::new("peer-lan", PrincipalKind::Service, tenant.clone())
        .with_transport_origin(TransportOrigin::OfflineLanPqc, None, None);
    let local_ui = Principal::new("ui-local", PrincipalKind::Human, tenant.clone())
        .with_transport_origin(TransportOrigin::InProcess, None, None);

    let desktop_branch = ResourceAttributes {
        kind: ResourceKind::Branch,
        id: "computer_cua".to_owned(),
        tenant: tenant.clone(),
        trust: TrustTier::T2,
        side_effect: SideEffectLevel::None,
        group: String::new(),
        branch: "computer_cua".to_owned(),
        classification: "normal".to_owned(),
        status: BranchStatus::Active,
        requester: String::new(),
        space: None,
    };
    let desktop_op = ResourceAttributes::operation(
        "computer_cua.computerAct",
        tenant.clone(),
        "computer_cua",
        TrustTier::T2,
        SideEffectLevel::Irreversible,
    );
    let browser_close = ResourceAttributes::operation(
        "browser.browser_closeTab",
        tenant.clone(),
        "browser",
        TrustTier::T1,
        SideEffectLevel::Irreversible,
    );
    let browser_list = ResourceAttributes::operation(
        "browser.browser_listTabs",
        tenant,
        "browser",
        TrustTier::T1,
        SideEffectLevel::None,
    );

    assert_eq!(
        policy_set
            .evaluate_principal(&lan_peer, AuthzAction::Discover, &desktop_branch, &ctx)
            .decision,
        DecisionKind::Deny
    );
    assert_eq!(
        policy_set
            .evaluate_principal(&lan_peer, AuthzAction::Discover, &desktop_op, &ctx)
            .decision,
        DecisionKind::Deny
    );
    assert_eq!(
        policy_set
            .evaluate_principal(&lan_peer, AuthzAction::Discover, &browser_close, &ctx)
            .decision,
        DecisionKind::Deny
    );
    assert_eq!(
        policy_set
            .evaluate_principal(&lan_peer, AuthzAction::Discover, &browser_list, &ctx)
            .decision,
        DecisionKind::Allow
    );
    assert_eq!(
        policy_set
            .evaluate_principal(&local_ui, AuthzAction::Discover, &desktop_branch, &ctx)
            .decision,
        DecisionKind::Allow
    );
    assert_eq!(
        policy_set
            .evaluate_principal(&local_ui, AuthzAction::Discover, &browser_close, &ctx)
            .decision,
        DecisionKind::Allow
    );
}

#[test]
fn declarative_local_unix_peer_mounts_enforces_t2_and_spotlights_output() {
    use futures_util::stream;
    use gap_ngc_sdk::core::{ServerConfig, ServerCore};
    use gap_ngc_sdk::error::json_map_to_prost_struct;
    use gap_ngc_sdk::mock::MockConnector;
    use gap_ngc_sdk::uds::{
        CancellationToken, UdsServeOptions, bind_secure_uds, serve_uds_with_listener,
        socket_owner_uid,
    };
    use gap_proto::NGC_WIRE_VERSION;
    use gap_proto::ngc::v1::{
        Capabilities as ProtoCapabilities, Complete, ConnectorDescription, DescribeResponse,
        Limits, MutateResponse, MutationOutcome, OpKind, OperationDescriptor,
        Protocol as ProtoProtocol, QueryResponse, RowSetChunk, SideEffectHint, query_response,
    };
    use std::os::unix::fs::PermissionsExt as _;
    use std::sync::atomic::{AtomicBool, Ordering};

    // Short /tmp dir so macOS Unix socket path stays comfortably under 104-byte SUN_LEN.
    let sock_dir_path = std::path::PathBuf::from(format!("/tmp/omgap-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&sock_dir_path);
    std::fs::create_dir_all(&sock_dir_path).unwrap();
    std::fs::set_permissions(&sock_dir_path, std::fs::Permissions::from_mode(0o700)).unwrap();
    let sock_path = sock_dir_path.join("app.sock");

    let state_dir = TempDir::new().unwrap();
    let mutate_called = Arc::new(AtomicBool::new(false));
    let mutate_flag = Arc::clone(&mutate_called);

    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();

    let shutdown = CancellationToken::new();
    let uds_task = rt.block_on(async {
        let sdl = r#"
            type PingResult { message: String! }
            type WriteResult { status: String! }
            type Query {
                ping: [PingResult!]! @cost(weight: 1)
            }
            type Mutation {
                write_item(value: String!): WriteResult! @cost(weight: 1)
            }
        "#;
        let desc = ConnectorDescription {
            connector_id: "local_app".to_owned(),
            connector_version: "1.0.0".to_owned(),
            ngc_version: NGC_WIRE_VERSION.to_owned(),
            protocol: ProtoProtocol::Custom as i32,
            spec_hash: "31".repeat(32),
            capabilities: Some(ProtoCapabilities {
                foreach_batch: false,
                idempotency: true,
                dry_run: false,
                explain: false,
                ..ProtoCapabilities::default()
            }),
            limits: Some(Limits {
                max_batch_size: 16,
                max_in_flight: 16,
                max_page_size: 100,
                default_timeout_ms: 10_000,
                max_response_bytes: 1_048_576,
            }),
            schema_sdl: sdl.to_owned(),
            operations: vec![
                OperationDescriptor {
                    name: "ping".to_owned(),
                    kind: OpKind::Query as i32,
                    description: "Ping local UDS subgraph".to_owned(),
                    side_effect_hint: SideEffectHint::SeNone as i32,
                    idempotent_hint: true,
                    cost_weight: 1,
                    ..OperationDescriptor::default()
                },
                OperationDescriptor {
                    name: "write_item".to_owned(),
                    kind: OpKind::Mutation as i32,
                    description: "Mutate local UDS subgraph".to_owned(),
                    side_effect_hint: SideEffectHint::SeReversible as i32,
                    idempotent_hint: true,
                    cost_weight: 1,
                    ..OperationDescriptor::default()
                },
            ],
            meta: None,
            auth: None,
        };
        let connector = MockConnector::new()
            .on_describe(move |_req, _scope| {
                Ok(DescribeResponse {
                    description: Some(desc.clone()),
                    ..DescribeResponse::default()
                })
            })
            .on_query(move |_req, _scope| {
                let row = json!({ "message": "pong-from-uds" })
                    .as_object()
                    .unwrap()
                    .clone();
                Ok(Box::pin(stream::iter(vec![
                    Ok(QueryResponse {
                        chunk: Some(query_response::Chunk::Rows(RowSetChunk {
                            foreach_index: 0,
                            rows: vec![json_map_to_prost_struct(&row)],
                            last_for_index: true,
                            error: None,
                        })),
                    }),
                    Ok(QueryResponse {
                        chunk: Some(query_response::Chunk::Complete(Complete {
                            upstream_calls: 1,
                            ..Complete::default()
                        })),
                    }),
                ])))
            })
            .on_mutate(move |_req, _scope| {
                mutate_flag.store(true, Ordering::Release);
                let out = json!({ "status": "unexpected-write" })
                    .as_object()
                    .unwrap()
                    .clone();
                Ok(MutateResponse {
                    outcome: MutationOutcome::OutcomeApplied as i32,
                    result: Some(json_map_to_prost_struct(&out)),
                    ..MutateResponse::default()
                })
            });
        let core = Arc::new(ServerCore::new(connector, ServerConfig::default()));
        let listener = bind_secure_uds(&sock_path).unwrap();
        let owner_uid = socket_owner_uid(&sock_path).unwrap();
        let stop = shutdown.clone();
        tokio::spawn(async move {
            let _ = serve_uds_with_listener(
                listener,
                owner_uid,
                core,
                UdsServeOptions::default(),
                stop,
            )
            .await;
        })
    });

    let cfg = json!({
        "stateDir": state_dir.path().to_str().unwrap(),
        "localPeers": [{
            "id": "local_app",
            "transport": "unix",
            "endpoint": format!("unix://{}", sock_path.display()),
            "enabled": true,
        }],
    });
    let engine = OmniGapEngine::new(&cfg.to_string(), None).unwrap();
    let status = engine.get_status_json();
    assert_eq!(status["securityHardening"]["graphProtocolRev"], "cf8fba4a");
    assert_eq!(status["securityHardening"]["fips204Patched"], true);
    assert_eq!(status["securityHardening"]["declarativeLocalPeers"], true);
    assert_eq!(status["localPeers"]["mountedCount"], 1, "{status}");
    assert_eq!(status["localPeers"]["peers"][0]["status"], "mounted", "{status}");
    assert_eq!(status["localPeers"]["peers"][0]["trustTier"], "T2");

    let q_res = engine.execute_json(&json!({ "query": "{ ping { message } }" }).to_string());
    assert_eq!(q_res["ok"], Value::Bool(true), "{q_res}");
    let msg = q_res["data"]["ping"][0]["message"].as_str().unwrap_or("");
    assert!(msg.contains("pong-from-uds"), "expected UDS payload: {q_res}");
    assert!(
        msg.contains("<gap:untrusted"),
        "expected T2 spotlight wrapper: {q_res}"
    );

    let m_res = engine.execute_json(
        &json!({ "query": r#"mutation { write_item(value: "blocked") { status } }"# }).to_string(),
    );
    assert_eq!(m_res["ok"], Value::Bool(false), "T2 mutation must fail closed: {m_res}");
    assert!(
        !mutate_called.load(Ordering::Acquire),
        "T2 mutation must never reach connector"
    );

    engine.shutdown();
    shutdown.cancel();
    let _ = rt.block_on(uds_task);
    let _ = std::fs::remove_dir_all(&sock_dir_path);
}

#[test]
fn local_peers_doctor_enforces_sec062_fed020_and_ssh_injection_guards() {
    use gap_sec::authn::crypto::{hex_encode, sha256};
    use std::os::unix::fs::PermissionsExt as _;

    let state_dir = TempDir::new().unwrap();
    let cfg = json!({ "stateDir": state_dir.path().to_str().unwrap() });
    let engine = OmniGapEngine::new(&cfg.to_string(), None).unwrap();

    // Real executable with matching SHA-256 pin
    let bin_path = state_dir.path().join("fake_subgraph.sh");
    let script = b"#!/bin/sh\nexit 0\n";
    std::fs::write(&bin_path, script).unwrap();
    std::fs::set_permissions(&bin_path, std::fs::Permissions::from_mode(0o755)).unwrap();
    let good_sha = hex_encode(&sha256(script));

    // Symlinked unix socket path (must fail FED-020)
    let symlink_target = state_dir.path().join("target.sock");
    std::fs::write(&symlink_target, b"").unwrap();
    let symlink_sock = state_dir.path().join("sym.sock");
    std::os::unix::fs::symlink(&symlink_target, &symlink_sock).unwrap();
    let missing_sock = state_dir.path().join("offline.sock");

    let doc_ok = engine.cua_doctor_json(
        &json!({
            "action": "local_peers_doctor",
            "localPeers": [
                {
                    "id": "stdio_ok",
                    "transport": "stdio",
                    "endpoint": format!("stdio://{}", bin_path.display()),
                    "sha256": good_sha,
                    "idleTtlMs": 60000,
                },
                {
                    "id": "unix_offline",
                    "transport": "unix",
                    "endpoint": format!("unix://{}", missing_sock.display()),
                }
            ]
        })
        .to_string(),
    );
    assert_eq!(doc_ok["healthy"], Value::Bool(true), "{doc_ok}");
    assert_eq!(doc_ok["graphProtocolRev"], "cf8fba4a");
    assert_eq!(doc_ok["checks"][0]["status"], "ok", "{doc_ok}");
    assert_eq!(doc_ok["checks"][1]["status"], "warn", "{doc_ok}");

    let doc_bad = engine.cua_doctor_json(
        &json!({
            "action": "local_peers_doctor",
            "localPeers": [
                {
                    "id": "stdio_no_sha",
                    "transport": "stdio",
                    "endpoint": format!("stdio://{}", bin_path.display()),
                },
                {
                    "id": "stdio_wrong_sha",
                    "transport": "stdio",
                    "endpoint": format!("stdio://{}", bin_path.display()),
                    "sha256": "f".repeat(64),
                },
                {
                    "id": "unix_symlink",
                    "transport": "unix",
                    "endpoint": format!("unix://{}", symlink_sock.display()),
                },
                {
                    "id": "ssh_inject",
                    "transport": "ssh",
                    "endpoint": "ssh://ops@lab.local:22/usr/local/bin/gap",
                    "args": [";rm -rf /"],
                }
            ]
        })
        .to_string(),
    );
    assert_eq!(doc_bad["healthy"], Value::Bool(false), "{doc_bad}");
    for idx in 0..4 {
        assert_eq!(
            doc_bad["checks"][idx]["ok"],
            Value::Bool(false),
            "expected check {idx} to fail: {doc_bad}"
        );
    }

    engine.shutdown();
}

#[test]
fn subgraph_uds_mounts_into_external_supergraph_as_declarative_unix_peer() {
    use gap_core::config::GapConfig;
    use gap_core::context::{Budget, Principal, PrincipalKind, RequestContext, TraceCtx};
    use gap_core::ids::TenantId;
    use gap_core::transport_mode::TransportOrigin;
    use gap_sec::crypto::{blake3_hash, hex_encode};
    use gap_server::assemble::ServerFile;
    use gap_server::embed::EmbeddedGatewayBuilder;
    use std::os::unix::fs::PermissionsExt as _;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};
    use uuid::Uuid;

    let sock_dir_path = std::path::PathBuf::from(format!("/tmp/omsub-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&sock_dir_path);
    std::fs::create_dir_all(&sock_dir_path).unwrap();
    std::fs::set_permissions(&sock_dir_path, std::fs::Permissions::from_mode(0o700)).unwrap();
    let sock_path = sock_dir_path.join("omni-browser.sock");

    let state_dir = TempDir::new().unwrap();
    let hub_state_dir = TempDir::new().unwrap();
    let mutate_called = Arc::new(AtomicBool::new(false));
    let mutate_flag = Arc::clone(&mutate_called);

    let engine_slot: Arc<Mutex<Option<Arc<OmniGapEngine>>>> = Arc::new(Mutex::new(None));
    let slot_clone = Arc::clone(&engine_slot);
    let emitter: HostEmitFn = Arc::new(move |req_id: u64, op: String, _args: Value| {
        let guard = slot_clone.lock().unwrap();
        let eng = guard.as_ref().expect("engine initialized");
        let reply = match op.as_str() {
            "browser_listTabs" => json!([
                {
                    "id": "tab-sub-1",
                    "title": "Omni Subgraph Live",
                    "url": "https://example.org/subgraph",
                    "spaceId": "space-main",
                    "active": true,
                    "isDiscarded": false
                }
            ]),
            "browser_openTab" => {
                mutate_flag.store(true, Ordering::Release);
                json!({ "ok": true, "tabId": "tab-blocked" })
            }
            _ => json!({ "ok": true }),
        };
        eng.host_reply(req_id, true, &reply.to_string());
    });

    let cfg = json!({
        "stateDir": state_dir.path().to_str().unwrap(),
        "subgraphUds": {
            "enabled": true,
            "socketPath": sock_path.to_str().unwrap(),
        },
    });
    let engine = Arc::new(OmniGapEngine::new(&cfg.to_string(), Some(emitter)).unwrap());
    *engine_slot.lock().unwrap() = Some(Arc::clone(&engine));

    let status = engine.get_status_json();
    assert_eq!(status["transportModes"]["subgraphUds"]["running"], true, "{status}");
    assert_eq!(status["transportModes"]["subgraphUds"]["protocol"], "gap.ngc.v1");
    assert_eq!(
        status["transportModes"]["subgraphUds"]["boundEndpoint"],
        format!("unix://{}", sock_path.display())
    );
    let meta = std::fs::metadata(&sock_path).expect("subgraph socket exists");
    assert_eq!(meta.permissions().mode() & 0o777, 0o600);

    // Mount Omni Browser into a second independent external Supergraph purely via declarative gap.toml.
    let key_hash = hex_encode(&blake3_hash(b"external-hub-key"));
    let sqlite_path = hub_state_dir.path().join("hub.db");
    let hub_toml = format!(
        r#"
profile = "dev"

[auth]
allow_anonymous = false

[storage]
sqlite_path = "{sqlite}"

[federation]
node_id = "central-supergraph"
max_hops = 4

[[api_keys]]
id = "hub-caller"
key_hash = "{key_hash}"
tenant = "default"
scopes = ["read:all", "mutate:run"]

[[branches]]
id = "omni_browser"
protocol = "peer"

[branches.peer]
transport = "unix"
endpoint = "unix://{sock}"
"#,
        sqlite = sqlite_path.display(),
        sock = sock_path.display(),
    );
    let hub_cfg = GapConfig::from_toml_str(&hub_toml).unwrap();
    let sf = ServerFile::from_config_in_dir(hub_cfg, hub_state_dir.path().to_path_buf()).unwrap();

    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        let hub = EmbeddedGatewayBuilder::from_server_file(sf)
            .with_cedar_policy(
                r#"
                permit (
                    principal,
                    action in [Action::"Discover", Action::"Execute", Action::"Traverse", Action::"Mutate"],
                    resource
                ) when { principal.tenant == resource.tenant };
                "#,
            )
            .unwrap()
            .build()
            .await
            .unwrap();

        let tenant = TenantId::default_tenant();
        let mut principal = Principal::new("central-agent", PrincipalKind::Human, tenant.clone())
            .with_transport_origin(TransportOrigin::InProcess, None, None);
        principal.scopes = ["read".to_owned(), "read:all".to_owned(), "mutate:run".to_owned()]
            .into_iter()
            .collect();
        let snap = hub.assembled().snapshot_handle.pin();
        let ctx = RequestContext::try_new(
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
        .unwrap();

        let q_resp = hub
            .execute(ctx.clone(), "{ browser_listTabs { id title url active } }", Value::Null, None)
            .await;
        assert!(q_resp.errors.is_empty(), "external query failed: {:?}", q_resp.errors);
        let q_str = q_resp.data.unwrap().to_string();
        assert!(q_str.contains("tab-sub-1"), "expected tab-sub-1 in {q_str}");
        assert!(q_str.contains("<gap:untrusted"), "expected T2 spotlight wrapper in {q_str}");

        let m_resp = hub
            .execute(
                ctx,
                r#"mutation { browser_openTab(url: "https://example.org") { ok } }"#,
                Value::Null,
                None,
            )
            .await;
        assert!(!m_resp.errors.is_empty(), "T2 default must reject mutation: {m_resp:?}");
        assert!(!mutate_called.load(Ordering::Acquire), "mutation must not reach host emitter");

        hub.transport_controller().shutdown().await;
    });

    // Hot-toggle OFF cleanly removes the socket file.
    let off = engine.set_transport_modes_json(
        &json!({ "subgraphUds": { "enabled": false } }).to_string(),
    );
    assert_eq!(off["transportModes"]["subgraphUds"]["running"], false);
    assert!(!sock_path.exists(), "socket file must be unlinked on disable");

    engine.shutdown();
    let _ = std::fs::remove_dir_all(&sock_dir_path);
}

#[test]
fn discover_local_sockets_finds_sibling_and_skips_self_and_symlinks() {
    use std::os::unix::fs::PermissionsExt as _;
    use std::os::unix::net::UnixListener as StdUnixListener;

    let run_dir = std::path::PathBuf::from(format!("/tmp/omdisc-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&run_dir);
    std::fs::create_dir_all(&run_dir).unwrap();
    std::fs::set_permissions(&run_dir, std::fs::Permissions::from_mode(0o700)).unwrap();

    let self_sock = run_dir.join("omni-browser.sock");
    let music_sock = run_dir.join("omni-music.sock");
    let _music_listener = StdUnixListener::bind(&music_sock).unwrap();

    let link_sock = run_dir.join("evil-link.sock");
    std::os::unix::fs::symlink(&music_sock, &link_sock).unwrap();
    std::fs::write(run_dir.join("plain.txt"), b"not a socket").unwrap();

    let state_dir = TempDir::new().unwrap();
    let cfg = json!({
        "stateDir": state_dir.path().to_str().unwrap(),
        "subgraphUds": {
            "enabled": true,
            "socketPath": self_sock.to_str().unwrap(),
        },
    });
    let engine = OmniGapEngine::new(&cfg.to_string(), None).unwrap();

    let disc = engine.cua_doctor_json(
        &json!({
            "action": "discover_local_sockets",
            "runDir": run_dir.to_str().unwrap(),
        })
        .to_string(),
    );
    assert_eq!(disc["ok"], Value::Bool(true), "{disc}");
    let socks = disc["sockets"].as_array().unwrap();
    assert_eq!(socks.len(), 1, "expected only omni_music: {disc}");
    assert_eq!(socks[0]["id"], "omni_music");
    assert_eq!(socks[0]["listening"], Value::Bool(true));
    assert_eq!(socks[0]["endpoint"], format!("unix://{}", music_sock.display()));

    engine.shutdown();
    drop(_music_listener);
    let _ = std::fs::remove_dir_all(&run_dir);
}

#[test]
fn v220_a2a_lite_and_screenshot_artifact_ref_end_to_end() {
    use omni_gap_runtime::runtime::validate_artifact_ref_static_json;
    use std::os::unix::fs::PermissionsExt as _;

    // Minimal valid 1x1 PNG (68 bytes).
    const TINY_PNG_B64: &str =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let png_bytes = gap_sec::crypto::base64_decode(TINY_PNG_B64).unwrap();
    let expected_blake3 = blake3::hash(&png_bytes).to_hex().to_string();

    let state_dir = TempDir::new().unwrap();
    let cfg = json!({
        "stateDir": state_dir.path().to_str().unwrap(),
        "responseCacheEnabled": false,
    });
    let engine_slot: Arc<std::sync::Mutex<Option<Arc<OmniGapEngine>>>> =
        Arc::new(std::sync::Mutex::new(None));
    let slot_clone = Arc::clone(&engine_slot);
    let emitter: HostEmitFn = Arc::new(move |req_id, op, args| {
        let eng = slot_clone.lock().unwrap().clone().unwrap();
        let reply = match op.as_str() {
            "browser_captureScreenshot" => json!({
                "ok": true,
                "tabId": args.get("tabId").and_then(Value::as_str).unwrap_or("tab-1"),
                "url": "https://example.org",
                "title": "Example",
                "fullPage": args.get("fullPage").and_then(Value::as_bool).unwrap_or(false),
                "pngBase64": format!("data:image/png;base64,{TINY_PNG_B64}"),
                "untrusted": true
            }),
            _ => json!({ "ok": true }),
        };
        eng.host_reply(req_id, true, &reply.to_string());
    });

    let engine = Arc::new(OmniGapEngine::new(&cfg.to_string(), Some(emitter)).unwrap());
    *engine_slot.lock().unwrap() = Some(Arc::clone(&engine));

    let status = engine.get_status_json();
    assert_eq!(status["gapVersion"], "2.2.0");
    assert_eq!(status["runtimeEngine"], "rust-embedded-v2.2");
    assert_eq!(status["a2a"]["runtimeProfile"], "lite");
    assert_eq!(status["a2a"]["fleetIntrospectionEnabled"], false);
    assert_eq!(status["artifactPolicy"]["digestAlgorithm"], "blake3");
    assert_eq!(status["securityHardening"]["m22A2aLiteProfile"], true);
    assert_eq!(status["securityHardening"]["m22ArtifactRefEnabled"], true);
    assert_eq!(status["securityHardening"]["windowsUdsStubParity"], true);

    let doc = engine.cua_doctor_json(&json!({ "action": "doctor", "profile": "dev" }).to_string());
    assert_eq!(doc["ok"], true, "{doc}");
    assert_eq!(doc["healthy"], true, "{doc}");
    let checks = doc["checks"].as_array().unwrap();
    assert!(checks.iter().any(|c| c["id"] == "a2a.profile" && c["ok"] == true), "{doc}");
    assert!(checks.iter().any(|c| c["id"] == "artifact.policy" && c["ok"] == true), "{doc}");

    // End-to-end GraphQL browser_captureScreenshot -> ArtifactRef with zero inline base64
    let gq = engine.execute_json(
        &json!({
            "query": "query { browser_captureScreenshot(tabId: \"tab-1\", fullPage: false, ttlSecs: 120) { ok tabId url title fullPage untrusted artifact { artifactId uri mimeType byteSize blake3Digest width height ttlSecs trustTier expiresAt } } }"
        })
        .to_string(),
    );
    assert_eq!(gq["ok"], true, "{gq}");
    let raw_str = gq.to_string();
    assert!(!raw_str.contains("data:image/png"), "must not leak data: URI on wire: {raw_str}");
    assert!(!raw_str.contains(TINY_PNG_B64), "must not leak base64 payload on wire: {raw_str}");

    let row = &gq["data"]["browser_captureScreenshot"];
    assert_eq!(row["ok"], true, "{row}");
    let art = &row["artifact"];
    let uri = art["uri"].as_str().unwrap();
    assert!(uri.starts_with("file:///"), "expected file:/// URI: {uri}");
    assert_eq!(art["mimeType"], "image/png");
    assert_eq!(art["byteSize"], png_bytes.len() as u64);
    assert_eq!(art["blake3Digest"], expected_blake3);
    assert_eq!(art["width"], 1);
    assert_eq!(art["height"], 1);
    assert_eq!(art["ttlSecs"], 120);
    assert_eq!(art["trustTier"], "T2");
    assert!(!art["expiresAt"].as_str().unwrap_or("").is_empty());

    let local_path = uri.strip_prefix("file://").unwrap();
    let mode = std::fs::metadata(local_path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600, "artifact PNG must be mode 0600, got {mode:o}");

    // Static validator accepts the sealed ArtifactRef and rejects adversarial inputs
    let ok_val = validate_artifact_ref_static_json(&json!({ "artifact": art }).to_string());
    assert_eq!(ok_val["valid"], true, "{ok_val}");

    for bad_uri in [
        format!("data:image/png;base64,{TINY_PNG_B64}"),
        "javascript:alert(1)".to_owned(),
        "blob:https://example.org/id".to_owned(),
        "file:///tmp/../etc/passwd".to_owned(),
        "https://user:pass@example.org/a.png".to_owned(),
    ] {
        let mut bad = art.clone();
        bad["uri"] = Value::String(bad_uri.clone());
        let v = validate_artifact_ref_static_json(&bad.to_string());
        assert_eq!(v["valid"], false, "expected rejection for {bad_uri}: {v}");
    }

    let mut bad_digest = art.clone();
    bad_digest["blake3Digest"] = Value::String("not-a-hex-digest".to_owned());
    assert_eq!(
        validate_artifact_ref_static_json(&bad_digest.to_string())["valid"],
        false
    );

    let mut bad_ttl = art.clone();
    bad_ttl["ttlSecs"] = json!(0);
    assert_eq!(
        validate_artifact_ref_static_json(&bad_ttl.to_string())["valid"],
        false
    );

    // seal_artifact rejects non-PNG bytes and path escapes outside artifacts/
    let non_png = engine.seal_artifact_json(
        &json!({ "pngBase64": "bm90LWEtcG5n" }).to_string(),
    );
    assert_eq!(non_png["ok"], false, "{non_png}");

    let outside = state_dir.path().join("outside.png");
    std::fs::write(&outside, &png_bytes).unwrap();
    let escape = engine.seal_artifact_json(
        &json!({ "filePath": outside.to_str().unwrap() }).to_string(),
    );
    assert_eq!(escape["ok"], false, "must reject path outside artifacts/: {escape}");

    engine.shutdown();
}
