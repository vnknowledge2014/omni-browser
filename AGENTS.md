# AGENTS.md — OmniUltraAgent Kit for Antigravity IDE and 16 other agent hosts

> Auto-detected by Antigravity IDE v1.20.3+
>
> **Scope:** IDE orchestration — architecture, protections, workflows, IDE-specific features (compaction, cost routing, sandbox).
> For detailed DAG schema, sub-agent tool reference, runtime injection behavior, and inter-task isolation rules, see the **omni-server** meta-skill — `omni-server/SKILL.md` inside your host's skills directory. `omni adapter install <host>` implants it; `omni adapter targets` lists all 17 ready hosts and their drop-points (Antigravity: `~/.gemini/config/skills/`, Claude Code: `~/.claude/skills/`, …).

## Core Directives

1.  **Read Rules First**: Before starting any task, ALWAYS read `.agent/rules/*.md`. `omni run` goes further and **inherits** the rules other agent hosts already wrote (`.cursor/rules/`, `.cursorrules`, `CLAUDE.md`, …) — see "Project Rules, Prompt Overrides & Tool Gating".
2.  **Use `/bmad` Workflow**: The unified master workflow auto-routes to the right phase.
3.  **Plan → Act → Verify**: Write `implementation_plan.md` for major work. Run tests + linter to verify.
4.  **Context Budget**: Before designing DAGs, run `omni run --capabilities "_"` to learn sub-agent model limits. Use `budget_tokens` per task to prevent context overflow.

## Three-Layer Architecture

```
Layer 1: Agent Host (Brain) — Antigravity IDE, Claude Code, Cursor, Zed,
         OpenCode, Qwen Code, Copilot, Droid, Pi, Hermes, Codex, OpenClaw … (17 hosts)
  → Model selection, Knowledge Items, Rules, Workflows, Browser, Sandbox
  → Reads the implanted omni-server meta-skill (`omni adapter install <host>`)
    to learn how to drive the omni CLI — no MCP server involved
  → Handles: planning, research, DAG design, result interpretation

Layer 2: omni run CLI (Hands)
  → Enforces: skill search, memory recall, swarm execution, memory persistence
  → Cannot be skipped — runs as compiled Rust code

Layer 3: LLM Sub-Agents (Workers)
  → Powered by the provider each model resolves to: Ollama (local + :cloud tag),
    any OpenAI-compatible gateway (LiteLLM, llm-proxy, 9router, OpenRouter,
    vLLM, LM Studio, llama.cpp), or native Anthropic — see `providers:` in
    omni.config.yaml
  → Ephemeral: born per-task, destroyed after
  → Have tools: read_file, write_file, replace_in_file, patch, grep_search, list_directory, file_outline, diagnostics, skill_search, skill_content, skill_resource, tool_search, tool_content, web_search, web_fetch, http_request, dns_resolve, port_check, tls_inspect, sandbox_exec, web_crawl, pattern_scan, input_guard_test, prompt_test
  → `bash` is NOT granted by default to any role. Request it explicitly per DAG
    task (`"tools": ["bash", ...]`); otherwise the model will invent the call and
    it is rejected as an unknown tool. Prefer `sandbox_exec` for shell work.
    `bash` accepts `run_in_background` (detach; stdout+stderr go to
    `.agent/bg/job-<millis>.log`, read it on a later turn) and `timeout_secs`
    (foreground timeout, default 30, clamped 1..600). Permission checks run
    BEFORE the background decision — backgrounding grants nothing.
  → Multi-turn execution with auto tool-calling
```

## Agent Roles (10 roles)

| Role | Model Config | Purpose |
|------|-------------|--------|
| `coder` | `coder_model` | Code generation, write tools |
| `analyzer` | `analyzer_model` | Analysis, architecture, code intelligence |
| `reviewer` | `analyzer_model` | Code review (🔴🟡💭✅ structured output) |
| `tester` | `coder_model` | Test writing, TDD |
| `debugger` | `coder_model` | Root cause analysis, bug diagnosis |
| `security_auditor` | `analyzer_model` | Vulnerability scanning, compliance |
| `docs_writer` | `analyzer_model` | Documentation, README, API refs |
| `refactorer` | `coder_model` | Code cleanup, pattern migration |
| `planner` | `analyzer_model` | Architecture design, planning |
| `deployer` | `coder_model` | CI/CD, infrastructure, deployment |

> **Full role reference** (tools per role, aliases, personas): see the implanted `omni-server/SKILL.md` → "Role Master Reference".
>
> Models are configured in `omni.config.yaml` via `agents.coder_model` and `agents.analyzer_model`. Each model may be written as `provider/model` (e.g. `litellm/gpt-5.2`, `anthropic/claude-opus-5`) or as a bare name that resolves through `agents.default_provider`. Sub-agents run on whichever provider the model resolves to — Ollama, any OpenAI-compatible gateway, or native Anthropic. See "Model Routing" below.

## How to Use (via `omni run`)

### Decision Tree — Pick ONE mode per task:

| Task Type | Command | When |
|-----------|---------|------|
| **File modifications** (edit code, fix bugs, replace text, refactor) | `omni run "<task>"` | Sub-agents have `write_file`, `replace_in_file`, `grep_search` tools |
| **Analysis only** (understand structure, find info, plan) | `omni run "<task>" --dry-run` | Just need skill search + memory, no file changes |
| **Non-code tasks** (screenshots, browser, git, deploy) | Native tools directly | `omni run` agents can't do browser/git/deploy |

### Rules:
- **DO NOT** run `--dry-run` then redo the same work with native tools. That defeats the purpose.
- **DO** use `omni run` (without `--dry-run`) when the task involves editing files — even simple edits. The sub-agents have file tools.
- **DO** fall back to native tools only if `omni run` fails (swarm error).
- `omni run` agents are LLM-powered via the provider each model resolves to (Ollama, an OpenAI-compatible gateway, or native Anthropic — see `providers:` in `omni.config.yaml`). The 33 built-in tools are: `read_file`, `write_file`, `replace_in_file`, `patch`, `list_directory`, `grep_search`, `file_outline`, `smart_search`, `tool_search`, `tool_content`, `skill_search`, `skill_content`, `skill_resource`, `memory_recall`, `web_search`, `web_fetch`, code intelligence tools: `query_callers`, `query_callees`, `query_hierarchy`, `lsp_definition`, `lsp_references`, delegation: `spawn_subagent`, host escalation: `ask_host`, plus security tools: `http_request`, `dns_resolve`, `port_check`, `tls_inspect`, `sandbox_exec`, `web_crawl`, `pattern_scan`, `input_guard_test`, `prompt_test`. The exact per-role set is defined by `tools_for_role` in `src/commands/run/capabilities.rs` — run `omni run --capabilities "_"` to see it. `bash` is opt-in per DAG task only, and gated by the role's capability tier; it takes `run_in_background` (detached, logs to `.agent/bg/job-<millis>.log`) and `timeout_secs` (default 30, clamped 1..600) alongside `command`. Any CLI registered via `omni adapter` also becomes a callable tool. A whole run can be narrowed with `--tools` / `--exclude-tools` — see "Project Rules, Prompt Overrides & Tool Gating".

```bash
# Quick task — default DAG (analyzer → coder → reviewer)
omni run "add user authentication with JWT"

# Analysis only (no file edits) — use --dry-run
omni run "analyze which components use deprecated API" --dry-run

# Query model capabilities (IDE integration)
omni run --capabilities "_"

# Custom DAG designed by Antigravity
omni run --dag plan.json

# Validate skill quality (6-dimension scoring + security scan)
omni skill validate path/to/SKILL.md
omni skill validate --all
```

## Project Rules, Prompt Overrides & Tool Gating

### Inherited Project Rules

`omni run` injects project rules into every sub-agent. It reads omni's own layout **and** the conventions other agent hosts already wrote, in this priority order, de-duplicated by file name (the first source to supply a given name wins):

| Priority | Source |
|---|---|
| 1–2 | `.agents/rules/*.md`, `.agent/rules/*.md` |
| 3–4 | `.cursor/rules/*.{mdc,md}`, `.cursorrules` |
| 5–7 | `.windsurfrules`, `.clinerules`, `.github/copilot-instructions.md` |
| 8–10 | `CLAUDE.md`, `GEMINI.md`, `AGENTS.md` |

Files omni authored itself are skipped — they carry the `Auto-detected by Antigravity IDE` signature — so omni never feeds itself its own instructions. This is the reverse direction of `omni adapter install`, which pushes omni's meta-skill *into* a host.

### System-Prompt Overrides

- `.agents/SYSTEM.md` — **replaces** the role persona for the run.
- `.agents/APPEND_SYSTEM.md` — **appended** to whatever prompt the task ends up with.

Both are also read from `.agent/`; `.agents/` wins when both exist.

### Per-Run Tool Gating

```bash
omni run "audit this" --exclude-tools bash,write_file    # read-only run
omni run "trace the bug" --tools read_file,grep_search   # narrow to two tools
```

- `--tools <LIST>` **intersects** the role's default tool set — it narrows and **never** grants a tool the role lacks.
- `--exclude-tools <LIST>` is applied after `--tools`.
- Both take comma-separated names and apply run-wide; per-task `"tools"` in a DAG still applies on top.

## IDE Direct Context Access (No Ollama Required)

When Ollama is unavailable or IDE wants to work in parallel with swarm, use `omni context` to get enriched context directly from BM25 + SurrealDB:

```bash
omni context "implement JWT auth" --project my-app       # Plain text output
omni context "debug memory leak" --project my-app --json # JSON for programmatic use
omni context "refactor auth module" --limit 3             # Limit results per section
```

Returns 4 sections — **none require Ollama**:
1. **Skills** — BM25 in-memory index search (top matches from 1900+ skills)
2. **Memory** — SurrealDB fulltext search on project memories
3. **Reasoning Bank** — Past successful task trajectories
4. **Code Graph** — Matching symbols from `code_element` table

Use this in **Phase 1.5 (Dual-Engine Parallel)** of the `/bmad` workflow to enrich IDE prompts while Ollama handles coding tasks.

## Talking Back to omni — `omni a2a` (not log-watching)

When a swarm run needs a decision from you, or you need to ask omni's agents
something mid-run, use the CLI mailbox. It is bidirectional and blocking: you
call one command and it returns when there is something to say, so you never
poll and never pay tokens scraping omni's progress log.

```bash
# Ask omni's swarm and block until it answers (exit 3 = nothing arrived in time)
omni a2a ask --to swarm --body "which module owns auth?" --wait 120

# Wait for a question addressed to you, answer it by its id
MSG=$(omni a2a recv --as host --wait 300)
omni a2a send --to swarm --kind answer --reply-to "$(echo "$MSG" | jq -r .id)" --body "core/auth"
```

This is the CLI-only agent-to-agent channel. It exists precisely for hosts that
expose no interception hook for a custom protocol and speak only MCP for their
own tools — Antigravity among them: `omni adapter install antigravity` grants
the CLI `command(omni)`, so the model runs `omni a2a` directly instead of
watching omni's logs and reacting. Every host that can run a terminal command
gets the same channel, with no MCP server to stand up. Full envelope reference
and delivery guarantees: the implanted `omni-server` skill.

## Built-in Protections & Enhancements

| Feature | What it does | Automatic? |
|---------|-------------|------------|
| **Input Guard** | Blocks prompt injection patterns (41 detectors across 9 categories: instruction override, role switching, jailbreak, context manipulation, encoding bypass, CJK injection, social engineering, template injection, padding detection) before task processing | ✅ Always on |
| **Anti-Pattern System** | Extracts `## Anti-Patterns` from skills, injects as negative guidance to agents | ✅ If skill has section |
| **Security Scanner** | 5-category skill security scan (command injection, secrets, file ops, network exfil, priv escalation). Blocks deployment on critical findings | ✅ On `omni skill validate` |
| **RAG Enricher + Graph RAG** | Queries `code_element` by vector similarity, injects top-3 code snippets enriched with 1-hop graph context (callers, callees, extends) as agent context. Cosine dedup against skill context | ✅ If code indexed + SurrealDB available |
| **Reference Skills** | Auto-loads best-matching `reference/` subdirectory file from skills by keyword overlap with task | ✅ If skill has `reference/` dir |
| **Budget Gate** | Prevents context overflow by gating context injection: Skills (always) > Memory (< High) > RAG (< Medium) | ✅ Always on |
| **Stream-Chain** | Passes upstream task outputs to downstream tasks via `system_prompt` injection (4096 char cap) | ✅ For multi-wave DAGs |
| **ReasoningBank** | Persists task trajectories (steps, outcome, model, confidence) and recalls past successes during memory phase | ✅ Requires SurrealDB |
| **Tool Output Spill-to-Disk** | Spills oversized tool outputs (>16KB) to `.agent/spill/<tool>-<timestamp>.txt` (retaining max 50 files) and injects a head+tail preview with file path + line count for targeted `read_file`/`grep_search` | ✅ Always on |
| **Static Write-Scope Check** | Validates per-task `write_scopes` globs before wave execution (`detect_write_scope_overlaps`) to catch parallel file-write collisions early | ✅ When `write_scopes` set |
| **System 1 Decision Engine** | Calibrated temperature scaling (`Laya` + `OpenJev` `/v1/systemone`) with `choice` (+ `"insufficient evidence"` abstention), rubric `score` (1..5), multi-head `noul`, and calibrated PARA classification in `omni dream` | ✅ On `omni decide` & `omni dream` |
| **Harness² Skill & Dream Hygiene** | Validates autotrigger descriptions, `scripts/*.{py,sh}` references, and 24K char context budgets on `omni skill validate`, and splits `omni dream` experiences into `[INV]` (Invariant) vs `[DOM]` (Domain) | ✅ On `skill validate` & `dream` |
| **Incremental Reindex** | After swarm execution, re-indexes changed files (new, modified, deleted) with mtime-based detection, AST-first relation extraction, and batch embedding. Graph + embeddings always stay in sync. If SurrealDB is down, saves fallback data to `.agent/fallback_data/` for later import via `omni index --import-fallback`. IDE agents: run `omni index` per rule in `development-process.md` | ✅ On `omni run`; rule-driven for IDE |

## Code Intelligence & Knowledge Graph

Omni indexes code into SurrealDB (`code_element`, `calls`, `imports`, `extends` tables) and provides tools to explore and analyze the graph:

```bash
# Export knowledge graph as JSON (React Flow compatible) or DOT (GraphViz)
omni graph --project my-project --output .omni/knowledge-graph.json
omni graph --project my-project --format dot --output graph.dot

# Interactive graph viewer in browser (D3.js force-directed)
omni graph --project my-project --serve
omni graph --project my-project --serve --port 9000  # Custom port

# Analyze impact of file changes (BFS on code graph)
omni impact src/commands/run/mod.rs      # Explicit file
omni impact                               # Auto-detect from git diff
omni impact --depth 5 --json             # Deeper traversal + JSON output
```

Sub-agents can also use code intelligence tools:
- `query_callers <name>` — find upstream consumers of a symbol
- `query_callees <name>` — find downstream dependencies
- `query_hierarchy <name>` — find type hierarchy (extends/implements)
- `lsp_definition <path> <line> [column]` — live go-to-definition via a language server (type-aware, no index)
- `lsp_references <path> <line> [column]` — live find-references via a language server (type-aware, no index)
- `file_outline <path>` — get file structure without full content (saves context)

### DAG Patterns

| Project Type | Typical DAG |
|-------------|-------------|
| **New feature** | `planner(design)` → `coder(implement)` → `tester(tests)` → `reviewer(review)` |
| **Bug fix** | `debugger(diagnose+fix)` → `tester(regression tests)` → `reviewer(review)` |
| **Refactor** | `planner(plan)` → `refactorer(A)` ∥ `refactorer(B)` → `reviewer(review)` |
| **Security audit** | `security_auditor(scan)` → `coder(fix)` → `security_auditor(verify)` |
| **Documentation** | `analyzer(analyze)` → `docs_writer(document)` → `reviewer(review)` |
| **Deployment** | `planner(plan)` → `deployer(implement)` → `tester(smoke tests)` |

Tasks with no dependency on each other **run in parallel** (same wave).

> **Full DAG schema, JSON format, and examples**: see the implanted `omni-server/SKILL.md` → "Swarm Execution — DAG Reference".
> Key fields: `id`, `title`, `role`, `depends_on`, `system_prompt`, `tools`, `model`, `budget_tokens`.

### DAG File Lifecycle

Antigravity creates custom DAG files directly in `.agent/memory/`:
1. Write DAG JSON → `.agent/memory/dag-<name>.json`
2. Run `omni run --dag .agent/memory/dag-<name>.json`
3. Omni auto-deletes the DAG from `.agent/memory/` after completion

> **Rule**: Never create DAG files in `/tmp/`. Always use `.agent/memory/`.

### Sizing Guidelines

| Scope | Agents | Example |
|-------|--------|---------|
| Small fix | 1-2 | `coder → tester` |
| Feature | 3-5 | `architect → coders → tester → reviewer` |
| Major refactor | 5-10 | `architect → many coders (parallel) → tester → reviewer` |
| **Don't overdo it** | >10 | Split into separate `omni run` calls |

## Model Routing

> **⚠️ MANDATORY:** Before designing any DAG, run `omni run --capabilities "_"` to get the **actual** models, context windows, and tools from the live config. Never assume model names from this document.

The swarm engine auto-selects models per role from `omni.config.yaml`:

| Role | Config Key |
|------|-----------|
| `coder` | `agents.coder_model` |
| `analyzer` | `agents.analyzer_model` |
| `debugger` | `agents.coder_model` |
| `security_auditor` | `agents.analyzer_model` |
| `docs_writer` | `agents.analyzer_model` |
| `refactorer` | `agents.coder_model` |
| `planner` | `agents.analyzer_model` |
| `deployer` | `agents.coder_model` |

### Provider Addressing (`provider/model`)

Every `*_model` value is a **model spec**, not a bare Ollama tag:

- `"kimi-k2.7-code:cloud"` — no prefix → resolved through `agents.default_provider` (default `"ollama"`).
- `"litellm/gpt-5.2"` — the `litellm` provider from the `providers:` map.
- `"anthropic/claude-opus-5"` — native Anthropic `/v1/messages`.

A prefix is only treated as a provider when that name is registered in `providers:`, so model ids that legitimately contain a slash (e.g. `meta-llama/Llama-3`) still work.

```yaml
# omni.config.yaml — top-level, between `memory:` and `agents:`
providers:
  ollama:                                 # local Ollama (default, no auth)
    protocol: ollama                      # ollama | openai | anthropic
    base_url: "http://127.0.0.1:11434"
  litellm:                                # `openai` covers OpenAI itself AND every
    protocol: openai                      # OpenAI-compatible gateway: LiteLLM,
    base_url: "http://127.0.0.1:4000/v1"  # llm-proxy, 9router, OpenRouter, vLLM,
    api_key_env: "LITELLM_API_KEY"        # LM Studio, llama.cpp server
  anthropic:                              # native /v1/messages — no gateway needed
    protocol: anthropic
    base_url: "https://api.anthropic.com"
    api_key_env: "ANTHROPIC_API_KEY"

agents:
  default_provider: "ollama"              # used for specs without a "provider/" prefix
  coder_model: "litellm/gpt-5.2"          # roles may sit on different providers —
  analyzer_model: "anthropic/claude-opus-5" # cheap local coder + strong hosted reviewer
```

> **🔑 API keys are read ONLY from the environment variable named by `api_key_env`** — never write a key into `omni.config.yaml` (it gets committed). Header values may interpolate `${ENV}`.
>
> **`memory.ollama_url` is a different endpoint**: it is the **embeddings** endpoint and stays Ollama-only. `providers:` governs chat/agent inference. Ollama is therefore optional for inference (if a hosted provider is configured) but still required for embeddings.

Default model names are defined in `omni.config.default.yaml` (provisioned by `omni setup`). To change models, edit `omni.config.yaml` — all docs, agents, and tooling automatically pick up the new values.

## Workflow

Single unified workflow: **`/bmad`** — auto-detects task type and routes to the right phase. See `.agent/skills/bmad/SKILL.md`.

**Full pipeline (for new features/integrations):**
```
Phase 0: RESEARCH → Phase 0.5: BRAINSTORM → Phase 0.7: PLAN (+ Self-Critique)
    → Phase 1: BUILD (omni run) → Phase 2: VERIFY → Phase 3: REVIEW (Two-Stage)
```

**Phase 3 Two-Stage Review** uses a Custom DAG (`dag-review.json`):
1. `analyzer` checks spec compliance against `implementation_plan.md`
2. `reviewer` checks code quality, patterns, security (depends on step 1)


## Skills & Tools

All domain skills (`~/.config/_skills_/`, 1900+ skills) and bundled CLI tools (`~/.config/_tools_/`, e.g. `OmniTransCLI`, `OmniMusicCLI`) are centrally governed by **`omni-server`** and routed by **`/bmad`**. Never install standalone domain skills or bundled CLI tools into `~/.gemini/config/skills/`. Sub-agents search skills autonomously via `skill_search` → `skill_content`. **Never load all skills at once — agents search on demand.**

**Path-scoped activation:** a `SKILL.md` may declare `globs:` (alias `paths:`) and `always_apply:` (alias `alwaysApply:`) in its frontmatter — the spellings Cursor, Qwen and oh-my-pi already use, so a skill written for another host needs no edit. `always_apply` attaches the skill to every run; `globs` attaches it when the work touches a matching file. A skill with no globs is never path-attached and stays purely relevance-ranked.

Bundled CLI tools are synced to `~/.config/_tools_/` (`OmniTransCLI` / `omnitrans`, `OmniMusicCLI` / `omnimusic`). Sub-agents discover and use them via `tool_search` → `tool_content` → `bash`. IDE hosts browse them via `omni tools list/search/read` (or MCP stdio via `omnimusic mcp`).

## Security Data Zone

Blue Team and Red Team workflows write output to `.agent/security/` (not `.agent/memory/`):

```
.agent/security/
├── blue/                    ← Blue Team pipeline output (defensive)
│   ├── guardrail-rules.md
│   ├── adversarial-report.md
│   ├── detection-rules.md
│   ├── monitoring-config.md
│   ├── compliance-report.md
│   └── remediation-plan.md
├── red/                     ← Red Team pipeline output (offensive)
│   ├── attack-surface.md
│   ├── pentest-report.md
│   └── exploits/
├── compliance/              ← Shared compliance docs
│   ├── ai-policy.md
│   ├── risk-register.md
│   └── architecture.md
└── history/                 ← Regression snapshots
    └── regression-YYYYMMDD.md
```

> `.agent/memory/` is reserved for **DAG temp files only** (auto-cleaned after `omni run`).

## Important Notes

- **No API Server Required**: `omni run` connects to SurrealDB and the configured provider endpoint directly.
- **Graceful Degradation**: If SurrealDB or the configured provider endpoint is unreachable, `omni run` degrades gracefully.
- **Security**: All file operations have path traversal protection + .bak backups.
- **Security Tools**: 9 native security tools for red/blue team workflows (http_request, dns_resolve, port_check, tls_inspect, sandbox_exec, web_crawl, pattern_scan, input_guard_test, prompt_test).

## Security Sandbox Config

The `sandbox_exec` tool runs commands inside a Docker container. **Disabled by default.**

```yaml
# omni.config.yaml
security:
  sandbox:
    enabled: true                    # Must be explicitly enabled
    image: "omni-sandbox:latest"     # Docker image name
    max_timeout_secs: 120            # Max command timeout
    max_memory_mb: 512               # Container memory limit
    allowed_tools:                   # Whitelist (default: 35+ tools)
      - nmap
      - nuclei
      - sqlmap
    dangerous_tools:                 # Require HITL approval
      - hydra
      - hashcat
```

5-layer safety: Docker isolation → Tool whitelist → Scope check → HITL gate → Resource limits.

## Platform Format

The host (Antigravity IDE, Claude Code, Cursor, Zed, …) uses whatever model the user selects in its own UI for high-level planning. Sub-agents run through whichever provider their model spec resolves to — Ollama, an OpenAI-compatible gateway, or native Anthropic — for swarm execution via `omni run`.

## IDE-Driven Proactive Compaction

Before designing DAGs, the IDE MUST:

1. **Query capabilities**: `omni run --capabilities "_"` → JSON with model context windows, tools per role
2. **Estimate context**: Calculate total tokens needed per task (task description + files + skills + memory)
3. **Compare vs budget**: Each model has a `context_window` from capabilities output
4. **Compact if needed**: IDE (powerful model) summarizes large files, splits tasks, or uses `file_outline` instead of full content
5. **Set per-task budget**: Use `model` and `budget_tokens` in DAG JSON to enforce limits

## Cost-Aware Routing

When designing DAGs, the IDE can optimize cost by:
1. Reading `model_pricing` from `omni.config.yaml` directly (not in `--capabilities` output)
2. Assigning cheaper models (analyzer) to simple sub-tasks
3. Only using expensive models (coder) for complex code generation

If `model_pricing` is not configured, use default pricing from `core/defaults.rs`.

## Additional CLI Features

> **Full documentation** for all features below: see the implanted `omni-server/SKILL.md` (in your host's skills directory — `omni adapter targets` lists every drop-point).

| Feature | Quick Reference | Details in SKILL.md |
|---------|----------------|--------------------|
| **Lifecycle Hooks** | `hooks:` in `omni.config.yaml` — 8 events (`pre_run`, `pre_wave`, `pre_task`, `post_task`, `post_wave`, `post_run`, `on_error`, `post_swarm_complete`) with env var injection | → "Lifecycle Hooks" |
| **Git Sandbox** | `omni run "task" --sandbox` — auto-merge on success, discard on fail | → "Sandbox Mode" |
| **Agent Evaluation** | `omni eval run suite.json` — test suites for agent quality | → "Agent Evaluation" |
| **Security Scanning** | `omni security scan --project app` — 21 patterns, CWE mapping, attack graph | → "Security Scanning" |
| **CLI Adapters** | `omni adapter add lint "eslint"` — CLI-first, no MCP | → "CLI Adapter Registry" |
| **Host Implants** | `omni adapter install\|verify\|uninstall\|targets <host>` — implants the embedded `omni-server` meta-skill (`SKILL.md` + `reference/*.md`) into a host's skills dir (+ an `omni *` permission where the host gates shell). 15 Ready hosts: antigravity, claude-code, opencode, oh-my-opencode, zed, cursor, qwen-code, copilot-cli, copilot-desktop, droid, deepseek, pi, oh-my-pi, hermes-agent, hermes-desktop. 1 Unsupported: `claude-desktop` (cloud/zip-upload skills only — `install` writes nothing and redirects to `claude-code`). The host's own model reads the skill and drives the CLI — **no MCP, by design**. Uninstall removes only omni's artifacts | → "Host Implants" |
| **IDE Context** | `omni context "task" --project app` — skills + memory + code graph, no Ollama needed | → "IDE Context" |
| **Bundled Tools** | `omni tools list` / `omni tools search "..."` / `omni tools read <Name>` — browse `~/.config/_tools_/` | → omni-server SKILL.md "Bundled Tools" |
| **Sync Tools** | `omni sync-tools` — install/update bundled tools + auto pip install CLI | → omni-server SKILL.md "Bundled Tools" |
| **Tools Index** | `omni build-tools-index` — rebuild BM25 search index for `~/.config/_tools_/` | → omni-server SKILL.md "Bundled Tools" |
