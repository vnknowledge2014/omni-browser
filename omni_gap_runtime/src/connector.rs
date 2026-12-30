use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::stream;
use gap_core::error::{NgcErrorCode, NgcErrorInfo};
use gap_ngc_sdk::connector::{BoxStream, CallScope, Connector, NgcResult};
use gap_ngc_sdk::error::{json_map_to_prost_struct, prost_struct_to_json_map};
use gap_proto::ngc::v1::{
    Capabilities as ProtoCapabilities, Complete, ConnectorDescription, DescribeRequest,
    DescribeResponse, Example, HealthRequest, HealthResponse, Limits, MetaSummary, MutateRequest,
    MutateResponse, MutationOutcome, OpKind, OperationDescriptor, Protocol as ProtoProtocol,
    QueryRequest, QueryResponse, RowSetChunk, ServingStatus, SideEffectHint, query_response,
};
use serde_json::{Map, Value, json};
use tokio::sync::oneshot;

const BROWSER_SCHEMA_SDL: &str = r#"
type BrowserTab {
  id: ID!
  title: String!
  url: String!
  spaceId: String
  active: Boolean!
  isDiscarded: Boolean
}

type BrowserTabContent {
  tabId: ID!
  title: String!
  url: String!
  content: String!
  untrusted: Boolean!
}

type BrowserDomNode {
  tag: String!
  text: String!
  href: String
  id: String
  role: String
}

type BrowserDomResult {
  tabId: ID!
  selector: String!
  nodes: [BrowserDomNode!]!
  wrappedContent: String!
}

type BrowserHistoryItem {
  url: String!
  title: String!
  visitedAt: String
}

type BrowserBookmark {
  id: ID!
  title: String!
  url: String!
  spaceId: String
  kind: String!
}

type BrowserSpace {
  id: ID!
  title: String!
  profileId: String!
  activeTabId: String
  tabCount: Int!
}

type BrowserSplitState {
  active: Boolean!
  layout: String
  focusedPane: Int
  pinned: Boolean
  paneIds: [String!]!
  paneUrls: [String!]!
}

type BrowserTabGroup {
  name: String!
  color: String
  collapsed: Boolean!
  tabCount: Int!
  tabIds: [String!]!
}

type BrowserAxNode {
  nodeId: ID!
  role: String!
  name: String!
  value: String
  masked: Boolean!
  bounds: String
}

type BrowserAxSnapshot {
  tabId: ID!
  url: String!
  title: String!
  nodeCount: Int!
  nodes: [BrowserAxNode!]!
  wrappedContent: String!
  includeDiff: Boolean!
}

type BrowserWebMcpTool {
  name: String!
  description: String
  readOnly: Boolean!
  consequential: Boolean!
  destructive: Boolean!
  untrustedContent: Boolean!
}

type BrowserWebMcpResult {
  tabId: ID!
  url: String!
  policyAllowed: Boolean!
  tools: [BrowserWebMcpTool!]!
}

type BrowserMacroResult {
  ok: Boolean!
  macroId: String!
  digestBlake3: String
  stepCount: Int!
  requiresApproval: Boolean!
  trustTier: String!
  macroJson: String!
  error: String
}

type BrowserActionResult {
  ok: Boolean!
  tabId: String
  spaceId: String
  url: String
  message: String
  closedCount: Int
  groupName: String
  color: String
}

type BrowserArtifactRef {
  artifactId: ID!
  uri: String!
  mimeType: String!
  byteSize: Int!
  blake3Digest: String!
  width: Int
  height: Int
  ttlSecs: Int!
  trustTier: String!
  expiresAt: String!
}

type BrowserScreenshotResult {
  ok: Boolean!
  tabId: ID!
  url: String!
  title: String!
  fullPage: Boolean!
  artifact: BrowserArtifactRef
  untrusted: Boolean!
  error: String
}

type Query {
  browser_listTabs: [BrowserTab!]! @cost(weight: 1)
  browser_listTabGroups: [BrowserTabGroup!]! @cost(weight: 1)
  browser_getTabContent(tabId: ID): BrowserTabContent! @cost(weight: 2)
  browser_queryDom(tabId: ID, selector: String!, limit: Int = 20): BrowserDomResult! @cost(weight: 2)
  browser_snapshotAxTree(tabId: ID, includeDiff: Boolean = false, maxNodes: Int = 250): BrowserAxSnapshot! @cost(weight: 2)
  browser_discoverWebMcp(tabId: ID): BrowserWebMcpResult! @cost(weight: 2)
  browser_captureScreenshot(tabId: ID, fullPage: Boolean = false, ttlSecs: Int = 300): BrowserScreenshotResult! @cost(weight: 3)
  browser_searchHistory(query: String, limit: Int = 10): [BrowserHistoryItem!]! @cost(weight: 2)
  browser_listBookmarks: [BrowserBookmark!]! @cost(weight: 1)
  browser_getActiveSpace: BrowserSpace @cost(weight: 1)
  browser_getSplitState: BrowserSplitState! @cost(weight: 1)
  browser_listSpaces: [BrowserSpace!]! @cost(weight: 1)
}

type Mutation {
  browser_openTab(url: String!, title: String, spaceId: String): BrowserActionResult! @cost(weight: 2)
  browser_navigate(tabId: ID, url: String!): BrowserActionResult! @cost(weight: 2)
  browser_click(tabId: ID, selector: String!): BrowserActionResult! @cost(weight: 3)
  browser_closeTab(tabId: ID!): BrowserActionResult! @cost(weight: 3)
  browser_fillForm(tabId: ID, selector: String!, value: String!): BrowserActionResult! @cost(weight: 4)
  browser_switchSpace(spaceId: ID!): BrowserActionResult! @cost(weight: 2)
  browser_groupTabs(tabIds: [ID!]!, groupName: String!, color: String): BrowserActionResult! @cost(weight: 2)
  browser_compileMacro(name: String!, traceJson: String!): BrowserMacroResult! @cost(weight: 2)
  browser_batchCloseTabs(tabIds: [ID!]!): BrowserActionResult! @cost(weight: 4)
}
"#;

pub type HostEmitFn = Arc<dyn Fn(u64, String, Value) + Send + Sync>;

pub struct HostDispatcher {
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    emitter: Mutex<Option<HostEmitFn>>,
}

impl Default for HostDispatcher {
    fn default() -> Self {
        Self::new(None)
    }
}

impl HostDispatcher {
    #[must_use]
    pub fn new(emitter: Option<HostEmitFn>) -> Self {
        Self {
            next_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            emitter: Mutex::new(emitter),
        }
    }

    pub fn set_emitter(&self, emitter: Option<HostEmitFn>) {
        let mut guard = self
            .emitter
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *guard = emitter;
    }

    pub fn complete(&self, req_id: u64, res: Result<Value, String>) -> bool {
        let tx = {
            let mut guard = self
                .pending
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.remove(&req_id)
        };
        if let Some(sender) = tx {
            let _ = sender.send(res);
            true
        } else {
            false
        }
    }

    pub async fn call(&self, op: &str, args: Value, timeout: Duration) -> Result<Value, String> {
        let emitter = {
            let guard = self
                .emitter
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.clone()
        };
        let Some(emit) = emitter else {
            return Ok(default_stub_response(op, &args));
        };

        let req_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            let mut guard = self
                .pending
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.insert(req_id, tx);
        }

        emit(req_id, op.to_owned(), args);

        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_closed)) => Err(format!("host channel closed while waiting for `{op}`")),
            Err(_elapsed) => {
                let mut guard = self
                    .pending
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                guard.remove(&req_id);
                Err(format!("host operation `{op}` timed out"))
            }
        }
    }
}

fn default_stub_response(op: &str, args: &Value) -> Value {
    let local_op = op.strip_prefix("browser.").unwrap_or(op);
    match local_op {
        "browser_listTabs" => json!([]),
        "browser_listTabGroups" => json!([]),
        "browser_searchHistory" => json!([]),
        "browser_snapshotAxTree" => json!({
            "tabId": args.get("tabId").and_then(Value::as_str).unwrap_or(""),
            "url": "",
            "title": "",
            "nodeCount": 0,
            "nodes": [],
            "wrappedContent": "<gap:untrusted source=\"browser-ax\"></gap:untrusted>",
            "includeDiff": args.get("includeDiff").and_then(Value::as_bool).unwrap_or(false)
        }),
        "browser_discoverWebMcp" => json!({
            "tabId": args.get("tabId").and_then(Value::as_str).unwrap_or(""),
            "url": "",
            "policyAllowed": true,
            "tools": []
        }),
        "browser_listBookmarks" => json!([]),
        "browser_listSpaces" => json!([
            {
                "id": "default",
                "title": "Main",
                "profileId": "default",
                "activeTabId": Value::Null,
                "tabCount": 0
            }
        ]),
        "browser_getActiveSpace" => json!({
            "id": "default",
            "title": "Main",
            "profileId": "default",
            "activeTabId": Value::Null,
            "tabCount": 0
        }),
        "browser_getSplitState" => json!({
            "active": false,
            "layout": Value::Null,
            "focusedPane": Value::Null,
            "pinned": false,
            "paneIds": [],
            "paneUrls": []
        }),
        "browser_getTabContent" => json!({
            "tabId": args.get("tabId").and_then(Value::as_str).unwrap_or(""),
            "title": "",
            "url": "",
            "content": "<gap:untrusted source=\"browser\"></gap:untrusted>",
            "untrusted": true
        }),
        "browser_queryDom" => json!({
            "tabId": args.get("tabId").and_then(Value::as_str).unwrap_or(""),
            "selector": args.get("selector").and_then(Value::as_str).unwrap_or(""),
            "nodes": [],
            "wrappedContent": "<gap:untrusted source=\"dom\"></gap:untrusted>"
        }),
        "browser_captureScreenshot" => json!({
            "ok": false,
            "tabId": args.get("tabId").and_then(Value::as_str).unwrap_or(""),
            "url": "",
            "title": "",
            "fullPage": args.get("fullPage").and_then(Value::as_bool).unwrap_or(false),
            "artifact": Value::Null,
            "untrusted": true,
            "error": "host callback unavailable"
        }),
        _ => json!({
            "ok": true,
            "tabId": args.get("tabId").and_then(Value::as_str),
            "spaceId": args.get("spaceId").and_then(Value::as_str),
            "url": args.get("url").and_then(Value::as_str),
            "message": format!("executed `{op}`"),
            "closedCount": Value::Null
        }),
    }
}

struct OpMetaSpec<'a> {
    name: &'a str,
    kind: OpKind,
    side_effect: SideEffectHint,
    idempotent: bool,
    cost_weight: u32,
    synopsis: &'a str,
    description: &'a str,
    trust_tier: &'a str,
    sets_taint: &'a str,
    compensation_op: &'a str,
    input_schema: Value,
    examples: Vec<Example>,
}

fn ex(intent: &str, gapql: &str, negative: bool) -> Example {
    Example {
        intent: intent.to_owned(),
        gapql: gapql.to_owned(),
        negative,
    }
}

fn op_desc(spec: OpMetaSpec<'_>) -> OperationDescriptor {
    let side_effect_level = match spec.side_effect {
        SideEffectHint::SeIrreversible => "IRREVERSIBLE",
        SideEffectHint::SeReversible => "REVERSIBLE",
        SideEffectHint::SeNone => "NONE",
        _ => "UNKNOWN",
    };
    let (requires_approval, approval_gate) = if spec.kind != OpKind::Mutation {
        ("false", "NONE")
    } else if spec.side_effect == SideEffectHint::SeIrreversible {
        ("true", "ALWAYS")
    } else if spec.side_effect == SideEffectHint::SeReversible {
        ("conditional", "CONDITIONAL")
    } else {
        ("false", "NONE")
    };
    let lan_peer_allowed = spec.kind == OpKind::Query && spec.side_effect == SideEffectHint::SeNone;

    let mut annotations = HashMap::new();
    annotations.insert("synopsis".to_owned(), spec.synopsis.to_owned());
    annotations.insert("side_effect_level".to_owned(), side_effect_level.to_owned());
    annotations.insert("requires_approval".to_owned(), requires_approval.to_owned());
    annotations.insert("approval_gate".to_owned(), approval_gate.to_owned());
    annotations.insert("approval_proof_domain".to_owned(), "gap-approval-v2".to_owned());
    annotations.insert("trust_tier".to_owned(), spec.trust_tier.to_owned());
    annotations.insert("sets_taint".to_owned(), spec.sets_taint.to_owned());
    annotations.insert(
        "lan_peer_allowed".to_owned(),
        if lan_peer_allowed { "true" } else { "false" }.to_owned(),
    );

    let input_schema = spec
        .input_schema
        .as_object()
        .map(json_map_to_prost_struct);

    OperationDescriptor {
        name: spec.name.to_owned(),
        kind: spec.kind as i32,
        description: spec.description.to_owned(),
        input_schema,
        side_effect_hint: spec.side_effect as i32,
        idempotent_hint: spec.idempotent,
        supports_dry_run: spec.kind == OpKind::Mutation,
        compensation_operation: spec.compensation_op.to_owned(),
        examples: spec.examples,
        cost_weight: spec.cost_weight,
        annotations,
        ..OperationDescriptor::default()
    }
}

pub fn build_browser_operations() -> Vec<OperationDescriptor> {
    vec![
        op_desc(OpMetaSpec {
            name: "browser_listTabs",
            kind: OpKind::Query,
            side_effect: SideEffectHint::SeNone,
            idempotent: true,
            cost_weight: 1,
            synopsis: "List open non-private, non-auth tabs",
            description: "List open non-private, non-auth browser tabs (id, title, url, spaceId, active, isDiscarded)",
            trust_tier: "T1",
            sets_taint: "NONE",
            compensation_op: "",
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
            examples: vec![ex("List open tabs", "query { browser_listTabs { id title url spaceId active } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_listTabGroups",
            kind: OpKind::Query,
            side_effect: SideEffectHint::SeNone,
            idempotent: true,
            cost_weight: 1,
            synopsis: "List Today tab group cards",
            description: "List Today tab group cards with color, collapsed state, and member IDs",
            trust_tier: "T1",
            sets_taint: "NONE",
            compensation_op: "",
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
            examples: vec![ex("List tab groups", "query { browser_listTabGroups { name color collapsed tabCount tabIds } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_snapshotAxTree",
            kind: OpKind::Query,
            side_effect: SideEffectHint::SeNone,
            idempotent: true,
            cost_weight: 2,
            synopsis: "Capture masked semantic AXTree snapshot",
            description: "Capture semantic accessibility tree with secret masking (CUA-005), spotlighting (CUA-002), and normalized [0..1000] bounds (CUA-013)",
            trust_tier: "T2",
            sets_taint: "A",
            compensation_op: "",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tabId": { "type": "string", "description": "Optional tab ID; defaults to active tab" },
                    "includeDiff": { "type": "boolean", "default": false, "description": "Include diff against prior snapshot" },
                    "maxNodes": { "type": "integer", "minimum": 1, "maximum": 1000, "default": 250, "description": "Max AX nodes returned (1..=1000)" }
                },
                "additionalProperties": false
            }),
            examples: vec![ex("Snapshot active tab accessibility tree", "query { browser_snapshotAxTree(includeDiff: false, maxNodes: 120) { tabId nodeCount wrappedContent } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_discoverWebMcp",
            kind: OpKind::Query,
            side_effect: SideEffectHint::SeNone,
            idempotent: true,
            cost_weight: 2,
            synopsis: "Discover page-declared WebMCP tools",
            description: "Discover W3C WebMCP navigator.modelContext tools respecting Permissions-Policy (CUA-004)",
            trust_tier: "T2",
            sets_taint: "A",
            compensation_op: "",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tabId": { "type": "string", "description": "Optional tab ID; defaults to active tab" }
                },
                "additionalProperties": false
            }),
            examples: vec![ex("Discover WebMCP tools on current tab", "query { browser_discoverWebMcp { tabId policyAllowed tools { name readOnly destructive } } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_getTabContent",
            kind: OpKind::Query,
            side_effect: SideEffectHint::SeNone,
            idempotent: true,
            cost_weight: 2,
            synopsis: "Extract spotlighted tab text",
            description: "Extract readable webpage text wrapped in <gap:untrusted> (sets taint A)",
            trust_tier: "T2",
            sets_taint: "A",
            compensation_op: "",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tabId": { "type": "string", "description": "Optional tab ID; defaults to active tab" }
                },
                "additionalProperties": false
            }),
            examples: vec![ex("Read active webpage text", "query { browser_getTabContent { tabId title url content untrusted } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_queryDom",
            kind: OpKind::Query,
            side_effect: SideEffectHint::SeNone,
            idempotent: true,
            cost_weight: 2,
            synopsis: "Query DOM nodes by CSS selector",
            description: "Query DOM nodes via CSS selector wrapped in <gap:untrusted> (sets taint A)",
            trust_tier: "T2",
            sets_taint: "A",
            compensation_op: "",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tabId": { "type": "string", "description": "Optional tab ID; defaults to active tab" },
                    "selector": { "type": "string", "minLength": 1, "description": "CSS selector" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 20, "description": "Max matching DOM nodes (1..=100)" }
                },
                "required": ["selector"],
                "additionalProperties": false
            }),
            examples: vec![ex("Extract links from current page", "query { browser_queryDom(selector: \"a[href]\", limit: 15) { tabId nodes { tag text href } } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_searchHistory",
            kind: OpKind::Query,
            side_effect: SideEffectHint::SeNone,
            idempotent: true,
            cost_weight: 2,
            synopsis: "Search non-auth browsing history",
            description: "Search local non-auth browsing history (sets taint B)",
            trust_tier: "T1",
            sets_taint: "B",
            compensation_op: "",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Search keyword" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 10, "description": "Max history items (1..=100)" }
                },
                "additionalProperties": false
            }),
            examples: vec![ex("Search history for GraphProtocol", "query { browser_searchHistory(query: \"GraphProtocol\", limit: 5) { url title visitedAt } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_listBookmarks",
            kind: OpKind::Query,
            side_effect: SideEffectHint::SeNone,
            idempotent: true,
            cost_weight: 1,
            synopsis: "List favorites and pinned bookmarks",
            description: "List favorites and pinned bookmarks across spaces",
            trust_tier: "T1",
            sets_taint: "NONE",
            compensation_op: "",
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
            examples: vec![ex("List saved bookmarks", "query { browser_listBookmarks { id title url spaceId kind } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_getActiveSpace",
            kind: OpKind::Query,
            side_effect: SideEffectHint::SeNone,
            idempotent: true,
            cost_weight: 1,
            synopsis: "Inspect active Omni Space",
            description: "Get active Omni Space metadata and tab count",
            trust_tier: "T1",
            sets_taint: "NONE",
            compensation_op: "",
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
            examples: vec![ex("Get active Space", "query { browser_getActiveSpace { id title profileId activeTabId tabCount } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_getSplitState",
            kind: OpKind::Query,
            side_effect: SideEffectHint::SeNone,
            idempotent: true,
            cost_weight: 1,
            synopsis: "Inspect split-view pane layout",
            description: "Inspect active split view pane layout, pinned status, and URLs",
            trust_tier: "T1",
            sets_taint: "NONE",
            compensation_op: "",
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
            examples: vec![ex("Inspect split view", "query { browser_getSplitState { active layout focusedPane pinned paneIds paneUrls } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_listSpaces",
            kind: OpKind::Query,
            side_effect: SideEffectHint::SeNone,
            idempotent: true,
            cost_weight: 1,
            synopsis: "List configured Omni Spaces",
            description: "List configured Omni Spaces and active tab metadata",
            trust_tier: "T1",
            sets_taint: "NONE",
            compensation_op: "",
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
            examples: vec![ex("List Spaces", "query { browser_listSpaces { id title profileId tabCount } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_captureScreenshot",
            kind: OpKind::Query,
            side_effect: SideEffectHint::SeNone,
            idempotent: true,
            cost_weight: 3,
            synopsis: "Capture non-auth tab screenshot as ArtifactRef",
            description: "Capture viewport or full-page PNG into sandboxed local storage and return a validated ArtifactRef (BLAKE3 + TTL, zero inline base64; sets taint A)",
            trust_tier: "T2",
            sets_taint: "A",
            compensation_op: "",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tabId": { "type": "string", "description": "Optional tab ID; defaults to active tab" },
                    "fullPage": { "type": "boolean", "default": false, "description": "Capture stitched full scrolling page" },
                    "ttlSecs": { "type": "integer", "minimum": 10, "maximum": 3600, "default": 300, "description": "Artifact retention TTL in seconds" }
                },
                "additionalProperties": false
            }),
            examples: vec![
                ex("Capture active tab viewport as ArtifactRef", "query { browser_captureScreenshot(fullPage: false, ttlSecs: 300) { ok tabId artifact { artifactId uri mimeType byteSize blake3Digest width height ttlSecs trustTier expiresAt } untrusted } }", false),
                ex("Do not return inline base64 data: URIs (MED-002)", "query { browser_captureScreenshot(fullPage: false, ttlSecs: 0) { ok } }", true),
            ],
        }),
        op_desc(OpMetaSpec {
            name: "browser_openTab",
            kind: OpKind::Mutation,
            side_effect: SideEffectHint::SeReversible,
            idempotent: true,
            cost_weight: 2,
            synopsis: "Open non-auth HTTP/HTTPS URL in tab",
            description: "Open a new browser tab to a validated non-auth http/https URL (REVERSIBLE)",
            trust_tier: "T1",
            sets_taint: "C",
            compensation_op: "browser_closeTab",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "url": { "type": "string", "pattern": "^https?://", "description": "Non-auth http:// or https:// URL" },
                    "title": { "type": "string", "description": "Optional initial tab title" },
                    "spaceId": { "type": "string", "description": "Optional target Space ID" }
                },
                "required": ["url"],
                "additionalProperties": false
            }),
            examples: vec![
                ex("Open docs page in a new tab", "mutation { browser_openTab(url: \"https://docs.rs\") { ok tabId url } }", false),
                ex("Do not open forbidden file:// or auth URLs", "mutation { browser_openTab(url: \"file:///etc/passwd\") { ok } }", true),
            ],
        }),
        op_desc(OpMetaSpec {
            name: "browser_navigate",
            kind: OpKind::Mutation,
            side_effect: SideEffectHint::SeReversible,
            idempotent: true,
            cost_weight: 2,
            synopsis: "Navigate tab to non-auth URL",
            description: "Navigate a tab to a validated non-auth http/https URL (REVERSIBLE)",
            trust_tier: "T1",
            sets_taint: "C",
            compensation_op: "browser_navigate",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tabId": { "type": "string", "description": "Optional tab ID; defaults to active tab" },
                    "url": { "type": "string", "pattern": "^https?://", "description": "Non-auth http:// or https:// URL" }
                },
                "required": ["url"],
                "additionalProperties": false
            }),
            examples: vec![
                ex("Navigate active tab to example.org", "mutation { browser_navigate(url: \"https://example.org\") { ok tabId url } }", false),
                ex("Do not navigate to javascript: URIs", "mutation { browser_navigate(url: \"javascript:alert(1)\") { ok } }", true),
            ],
        }),
        op_desc(OpMetaSpec {
            name: "browser_click",
            kind: OpKind::Mutation,
            side_effect: SideEffectHint::SeReversible,
            idempotent: false,
            cost_weight: 3,
            synopsis: "Click element by CSS selector",
            description: "Click an element matching selector in a non-auth tab (REVERSIBLE)",
            trust_tier: "T1",
            sets_taint: "C",
            compensation_op: "",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tabId": { "type": "string", "description": "Optional tab ID; defaults to active tab" },
                    "selector": { "type": "string", "minLength": 1, "description": "CSS selector of element to click" }
                },
                "required": ["selector"],
                "additionalProperties": false
            }),
            examples: vec![ex("Click primary submit button", "mutation { browser_click(selector: \"button[type='submit']\") { ok message } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_closeTab",
            kind: OpKind::Mutation,
            side_effect: SideEffectHint::SeIrreversible,
            idempotent: true,
            cost_weight: 3,
            synopsis: "Close a single tab (approval required)",
            description: "Close a browser tab (IRREVERSIBLE; always requires ApprovalGate)",
            trust_tier: "T1",
            sets_taint: "C",
            compensation_op: "",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tabId": { "type": "string", "minLength": 1, "description": "Target tab ID to close" }
                },
                "required": ["tabId"],
                "additionalProperties": false
            }),
            examples: vec![
                ex("Close tab-42 after approval", "mutation { browser_closeTab(tabId: \"tab-42\") { ok tabId message } }", false),
                ex("Do not invoke without user ApprovalGate", "mutation { browser_closeTab(tabId: \"tab-42\") { ok } }", true),
            ],
        }),
        op_desc(OpMetaSpec {
            name: "browser_fillForm",
            kind: OpKind::Mutation,
            side_effect: SideEffectHint::SeIrreversible,
            idempotent: false,
            cost_weight: 4,
            synopsis: "Fill non-auth form input (approval required)",
            description: "Fill a form field in a non-auth tab (IRREVERSIBLE; always requires ApprovalGate)",
            trust_tier: "T1",
            sets_taint: "C",
            compensation_op: "",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tabId": { "type": "string", "description": "Optional tab ID; defaults to active tab" },
                    "selector": { "type": "string", "minLength": 1, "description": "CSS selector for input/textarea" },
                    "value": { "type": "string", "description": "Non-secret text value to fill" }
                },
                "required": ["selector", "value"],
                "additionalProperties": false
            }),
            examples: vec![
                ex("Fill search box after approval", "mutation { browser_fillForm(selector: \"input[name='q']\", value: \"GraphProtocol\") { ok message } }", false),
                ex("Never pass passwords or secrets as literal value", "mutation { browser_fillForm(selector: \"input[type='password']\", value: \"secret\") { ok } }", true),
            ],
        }),
        op_desc(OpMetaSpec {
            name: "browser_switchSpace",
            kind: OpKind::Mutation,
            side_effect: SideEffectHint::SeReversible,
            idempotent: true,
            cost_weight: 2,
            synopsis: "Switch active Omni Space",
            description: "Switch active Omni Space by ID (REVERSIBLE)",
            trust_tier: "T1",
            sets_taint: "C",
            compensation_op: "browser_switchSpace",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "spaceId": { "type": "string", "minLength": 1, "description": "Target Space ID from browser_listSpaces" }
                },
                "required": ["spaceId"],
                "additionalProperties": false
            }),
            examples: vec![ex("Switch to work space", "mutation { browser_switchSpace(spaceId: \"space_work\") { ok spaceId message } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_groupTabs",
            kind: OpKind::Mutation,
            side_effect: SideEffectHint::SeReversible,
            idempotent: true,
            cost_weight: 2,
            synopsis: "Group tabs into Today Group Card",
            description: "Group browser tabs into a Dia/Comet-style Today Group Card (REVERSIBLE)",
            trust_tier: "T1",
            sets_taint: "C",
            compensation_op: "",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tabIds": { "type": "array", "minItems": 1, "items": { "type": "string" }, "description": "Non-empty list of tab IDs to group" },
                    "groupName": { "type": "string", "minLength": 1, "description": "Group card title" },
                    "color": { "type": "string", "enum": ["neutral", "amber", "rose", "violet", "blue", "emerald"], "default": "neutral", "description": "Group card accent color" }
                },
                "required": ["tabIds", "groupName"],
                "additionalProperties": false
            }),
            examples: vec![
                ex("Group tabs into an amber Research card", "mutation { browser_groupTabs(tabIds: [\"tab-1\", \"tab-2\"], groupName: \"Research\", color: \"amber\") { ok groupName color } }", false),
                ex("Do not pass unsupported color names", "mutation { browser_groupTabs(tabIds: [\"tab-1\"], groupName: \"Bad\", color: \"neon-pink\") { ok } }", true),
            ],
        }),
        op_desc(OpMetaSpec {
            name: "browser_compileMacro",
            kind: OpKind::Mutation,
            side_effect: SideEffectHint::SeNone,
            idempotent: true,
            cost_weight: 2,
            synopsis: "Compile trace into secret-free macro",
            description: "Distill verified browser action traces into a deterministic secret-free macro graph (CUA-012)",
            trust_tier: "T2",
            sets_taint: "NONE",
            compensation_op: "",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "minLength": 1, "description": "Macro identifier" },
                    "traceJson": { "type": "string", "minLength": 2, "description": "JSON array of verified ActionTraceEntry objects (e.g. [{\"op\":\"browserNavigate\",\"url\":\"https://example.com\",\"verified\":true}])" }
                },
                "required": ["name", "traceJson"],
                "additionalProperties": false
            }),
            examples: vec![ex("Compile a verified navigate trace", "mutation { browser_compileMacro(name: \"open_docs\", traceJson: \"[{\\\"op\\\":\\\"browserNavigate\\\",\\\"url\\\":\\\"https://docs.rs\\\",\\\"verified\\\":true}]\") { ok macroId stepCount trustTier } }", false)],
        }),
        op_desc(OpMetaSpec {
            name: "browser_batchCloseTabs",
            kind: OpKind::Mutation,
            side_effect: SideEffectHint::SeIrreversible,
            idempotent: true,
            cost_weight: 4,
            synopsis: "Close multiple tabs at once (approval required)",
            description: "Close multiple selected browser tabs at once (IRREVERSIBLE; always requires ApprovalGate)",
            trust_tier: "T1",
            sets_taint: "C",
            compensation_op: "",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tabIds": { "type": "array", "minItems": 1, "items": { "type": "string" }, "description": "Non-empty list of tab IDs to close" }
                },
                "required": ["tabIds"],
                "additionalProperties": false
            }),
            examples: vec![
                ex("Batch close two tabs after approval", "mutation { browser_batchCloseTabs(tabIds: [\"tab-1\", \"tab-2\"]) { ok closedCount message } }", false),
                ex("Do not pass an empty tabIds list", "mutation { browser_batchCloseTabs(tabIds: []) { ok } }", true),
            ],
        }),
    ]
}

#[derive(Clone)]
pub struct OmniBrowserConnector {
    dispatcher: Arc<HostDispatcher>,
    state_dir: PathBuf,
}

impl OmniBrowserConnector {
    #[must_use]
    pub fn new(dispatcher: Arc<HostDispatcher>, state_dir: PathBuf) -> Self {
        Self {
            dispatcher,
            state_dir,
        }
    }
}

fn value_to_rows(val: Value) -> Vec<prost_types::Struct> {
    match val {
        Value::Null => Vec::new(),
        Value::Array(items) => items
            .into_iter()
            .map(|item| match item {
                Value::Object(map) => json_map_to_prost_struct(&map),
                other => {
                    let mut m = Map::new();
                    m.insert("value".to_owned(), other);
                    json_map_to_prost_struct(&m)
                }
            })
            .collect(),
        Value::Object(map) => vec![json_map_to_prost_struct(&map)],
        scalar => {
            let mut m = Map::new();
            m.insert("value".to_owned(), scalar);
            vec![json_map_to_prost_struct(&m)]
        }
    }
}

fn value_to_object_map(val: Value) -> Map<String, Value> {
    match val {
        Value::Object(map) => map,
        Value::Null => {
            let mut m = Map::new();
            m.insert("ok".to_owned(), Value::Bool(true));
            m
        }
        other => {
            let mut m = Map::new();
            m.insert("ok".to_owned(), Value::Bool(true));
            m.insert("data".to_owned(), other);
            m
        }
    }
}

impl Connector for OmniBrowserConnector {
    async fn describe(
        &self,
        _request: DescribeRequest,
        _scope: CallScope,
    ) -> NgcResult<DescribeResponse> {
        let spec_hash = blake3::hash(BROWSER_SCHEMA_SDL.as_bytes())
            .to_hex()
            .to_string();
        let desc = ConnectorDescription {
            connector_id: "browser".to_owned(),
            connector_version: "2.2.0".to_owned(),
            ngc_version: gap_proto::NGC_WIRE_VERSION.to_owned(),
            protocol: ProtoProtocol::Mcp as i32,
            spec_hash,
            capabilities: Some(ProtoCapabilities {
                idempotency: true,
                dry_run: true,
                ..ProtoCapabilities::default()
            }),
            limits: Some(Limits {
                max_batch_size: 32,
                max_in_flight: 32,
                max_page_size: 200,
                default_timeout_ms: 25_000,
                max_response_bytes: 2 * 1024 * 1024,
            }),
            schema_sdl: BROWSER_SCHEMA_SDL.to_owned(),
            operations: build_browser_operations(),
            meta: Some(MetaSummary {
                node_categories: vec![
                    "Tab".to_owned(),
                    "TabGroup".to_owned(),
                    "Space".to_owned(),
                    "SplitView".to_owned(),
                    "Bookmark".to_owned(),
                    "HistoryEntry".to_owned(),
                    "DomNode".to_owned(),
                    "AxNode".to_owned(),
                    "WebMcpTool".to_owned(),
                    "ArtifactRef".to_owned(),
                ],
                edge_predicates: vec![
                    "IN_SPACE".to_owned(),
                    "IN_GROUP".to_owned(),
                    "CONTAINS_NODE".to_owned(),
                    "SPLIT_WITH".to_owned(),
                    "EXPOSES_TOOL".to_owned(),
                    "PRODUCED_ARTIFACT".to_owned(),
                ],
                synopsis_hint: "Omni Browser tabs, AXTree, WebMCP, ArtifactRef screenshots, spaces, and ApprovalGate-guarded actions".to_owned(),
            }),
            auth: None,
        };
        Ok(DescribeResponse {
            not_modified: false,
            description: Some(desc),
        })
    }

    async fn query(
        &self,
        request: QueryRequest,
        _scope: CallScope,
    ) -> NgcResult<BoxStream<QueryResponse>> {
        let op = request.operation;
        let args = request
            .arguments
            .as_ref()
            .map(prost_struct_to_json_map)
            .map_or_else(|| Value::Object(Map::new()), Value::Object);

        let requested_ttl = args
            .get("ttlSecs")
            .or_else(|| args.get("ttl_secs"))
            .cloned();

        let mut val = self
            .dispatcher
            .call(&op, args, Duration::from_secs(20))
            .await
            .map_err(|msg| NgcErrorInfo::new(NgcErrorCode::Internal, msg))?;

        let local_op = op.strip_prefix("browser.").unwrap_or(op.as_str());
        if local_op == "browser_captureScreenshot" {
            if let Value::Object(ref mut obj) = val {
                let existing_artifact = obj.get("artifact").cloned();
                let is_ok = obj.get("ok").and_then(Value::as_bool).unwrap_or(false);
                if let Some(ref art) = existing_artifact
                    && !art.is_null()
                {
                    if let Err(err) = crate::artifact::validate_artifact_ref_value(art) {
                        obj.insert("ok".to_owned(), Value::Bool(false));
                        obj.insert("artifact".to_owned(), Value::Null);
                        obj.insert("error".to_owned(), Value::String(err));
                    }
                } else if is_ok
                    && (obj.contains_key("filePath")
                        || obj.contains_key("file_path")
                        || obj.contains_key("pngBase64")
                        || obj.contains_key("png_base64")
                        || obj.contains_key("dataUrl")
                        || obj.contains_key("data_url"))
                {
                    let mut seal_req = obj.clone();
                    if !seal_req.contains_key("ttlSecs") && !seal_req.contains_key("ttl_secs")
                        && let Some(ref ttl) = requested_ttl
                    {
                        seal_req.insert("ttlSecs".to_owned(), ttl.clone());
                    }
                    let sealed =
                        crate::artifact::seal_screenshot_artifact_value(&self.state_dir, &Value::Object(seal_req));
                    if sealed.get("ok").and_then(Value::as_bool).unwrap_or(false) {
                        obj.insert(
                            "artifact".to_owned(),
                            sealed.get("artifact").cloned().unwrap_or(Value::Null),
                        );
                    } else {
                        obj.insert("ok".to_owned(), Value::Bool(false));
                        obj.insert("artifact".to_owned(), Value::Null);
                        obj.insert(
                            "error".to_owned(),
                            sealed
                                .get("error")
                                .cloned()
                                .unwrap_or_else(|| Value::String("failed to seal screenshot artifact".to_owned())),
                        );
                    }
                }
                for raw_key in [
                    "filePath",
                    "file_path",
                    "pngBase64",
                    "png_base64",
                    "dataUrl",
                    "data_url",
                ] {
                    obj.remove(raw_key);
                }
                obj.entry("untrusted".to_owned()).or_insert(Value::Bool(true));
                obj.entry("fullPage".to_owned()).or_insert(Value::Bool(false));
                obj.entry("tabId".to_owned()).or_insert_with(|| Value::String(String::new()));
                obj.entry("url".to_owned()).or_insert_with(|| Value::String(String::new()));
                obj.entry("title".to_owned()).or_insert_with(|| Value::String(String::new()));
            }
        }

        let rows = value_to_rows(val);
        let rows_total = rows.len() as u64;
        let items = vec![
            Ok(QueryResponse {
                chunk: Some(query_response::Chunk::Rows(RowSetChunk {
                    foreach_index: 0,
                    rows,
                    last_for_index: true,
                    error: None,
                })),
            }),
            Ok(QueryResponse {
                chunk: Some(query_response::Chunk::Complete(Complete {
                    rows_total,
                    upstream_calls: 1,
                    ..Complete::default()
                })),
            }),
        ];
        Ok(Box::pin(stream::iter(items)))
    }

    async fn mutate(
        &self,
        request: MutateRequest,
        _scope: CallScope,
    ) -> NgcResult<MutateResponse> {
        let op = request.operation;
        let args_map = request
            .arguments
            .as_ref()
            .map(prost_struct_to_json_map)
            .unwrap_or_default();

        if request.dry_run {
            let mut report = Map::new();
            report.insert("dryRun".to_owned(), Value::Bool(true));
            report.insert("operation".to_owned(), Value::String(op.clone()));
            report.insert("args".to_owned(), Value::Object(args_map.clone()));
            let mut res = Map::new();
            res.insert("ok".to_owned(), Value::Bool(true));
            res.insert("message".to_owned(), Value::String("dry_run validated".to_owned()));
            return Ok(MutateResponse {
                result: Some(json_map_to_prost_struct(&res)),
                outcome: MutationOutcome::OutcomeDryRun as i32,
                was_replayed: false,
                compensation_token: String::new(),
                error: None,
                dry_run_report: Some(json_map_to_prost_struct(&report)),
            });
        }

        let local_op = op.strip_prefix("browser.").unwrap_or(op.as_str());
        if local_op == "browser_compileMacro" {
            let name = args_map
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("macro")
                .to_owned();
            let trace_raw = args_map
                .get("traceJson")
                .and_then(Value::as_str)
                .unwrap_or("[]");
            let parsed_trace: Result<Vec<gap_ngc_browser::ActionTraceEntry>, _> =
                serde_json::from_str(trace_raw);
            let mut out_map = Map::new();
            match parsed_trace {
                Ok(entries) => match gap_ngc_browser::compile_browser_macro(&name, &entries) {
                    Ok(compiled) => {
                        let step_count = compiled.steps.len() as i64;
                        let macro_json = serde_json::to_string(&compiled).unwrap_or_default();
                        out_map.insert("ok".to_owned(), Value::Bool(true));
                        out_map.insert("macroId".to_owned(), Value::String(compiled.macro_id));
                        out_map.insert("digestBlake3".to_owned(), Value::String(compiled.digest_blake3));
                        out_map.insert("stepCount".to_owned(), Value::from(step_count));
                        out_map.insert("requiresApproval".to_owned(), Value::Bool(compiled.requires_approval));
                        out_map.insert("trustTier".to_owned(), Value::String(compiled.trust_tier));
                        out_map.insert("macroJson".to_owned(), Value::String(macro_json));
                    }
                    Err(err) => {
                        out_map.insert("ok".to_owned(), Value::Bool(false));
                        out_map.insert("macroId".to_owned(), Value::String(name));
                        out_map.insert("stepCount".to_owned(), Value::from(0));
                        out_map.insert("requiresApproval".to_owned(), Value::Bool(false));
                        out_map.insert("trustTier".to_owned(), Value::String("T2".to_owned()));
                        out_map.insert("macroJson".to_owned(), Value::String("{}".to_owned()));
                        out_map.insert("error".to_owned(), Value::String(err.to_string()));
                    }
                },
                Err(err) => {
                    out_map.insert("ok".to_owned(), Value::Bool(false));
                    out_map.insert("macroId".to_owned(), Value::String(name));
                    out_map.insert("stepCount".to_owned(), Value::from(0));
                    out_map.insert("requiresApproval".to_owned(), Value::Bool(false));
                    out_map.insert("trustTier".to_owned(), Value::String("T2".to_owned()));
                    out_map.insert("macroJson".to_owned(), Value::String("{}".to_owned()));
                    out_map.insert("error".to_owned(), Value::String(format!("invalid traceJson: {err}")));
                }
            }
            return Ok(MutateResponse {
                result: Some(json_map_to_prost_struct(&out_map)),
                outcome: MutationOutcome::OutcomeApplied as i32,
                was_replayed: false,
                compensation_token: String::new(),
                error: None,
                dry_run_report: None,
            });
        }

        let val = self
            .dispatcher
            .call(&op, Value::Object(args_map), Duration::from_secs(30))
            .await
            .map_err(|msg| NgcErrorInfo::new(NgcErrorCode::Internal, msg))?;
        let out_map = value_to_object_map(val);
        Ok(MutateResponse {
            result: Some(json_map_to_prost_struct(&out_map)),
            outcome: MutationOutcome::OutcomeApplied as i32,
            was_replayed: false,
            compensation_token: String::new(),
            error: None,
            dry_run_report: None,
        })
    }

    async fn health(
        &self,
        _request: HealthRequest,
        _scope: CallScope,
    ) -> NgcResult<HealthResponse> {
        Ok(HealthResponse {
            status: ServingStatus::Serving as i32,
            version: "2.2.0".to_owned(),
            details: None,
        })
    }
}
