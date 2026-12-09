# Review & Verification Record — `feat-892-agent-credential-handoff-and-dynamic-mcp`

- **Change Unit**: `feat-892-agent-credential-handoff-and-dynamic-mcp`
- **Branch**: `unit/feat-892-agent-credential-handoff-and-dynamic-mcp`
- **Reviewed HEAD**: `cd04eb987` (implementation range `7bbe5e640..cd04eb987`)
- **Final Verdict**: **Approved** (both independent review groups passed Round 2 with 0 CRITICAL / 0 WARNING)

## 1. Automated Verification Matrix

| Suite / Gate | Command / Scope | Result |
|---|---|---|
| Workspace build | `pnpm -r build` (all 8 workspace packages) | **PASS** (0 errors) |
| Runtime dependency redline | `pytest tests/contract/test_runtime_dependency_contract.py` | **15/15 PASS** |
| Cross-language crypto vectors (Node) | `packages/channels/tests/credential-handoff-crypto.test.ts` | **PASS** (byte-for-byte X25519+HKDF-SHA256+AES-256-GCM + 6-field AAD) |
| Product contracts | `packages/product-contracts/tests/capabilities.test.ts` | **PASS** |
| IM Server unit & Fastify HTTP | `apps/im-server/tests/{credential-requests,credential-requests-http,personal-agent}.test.ts` | **PASS** (422 retry, 409 conflict, expiry wakeup, PA + ordinary Agent 1:1 owner DM ACL, deletion purge) |
| DSH integration & Dynamic MCP & CLI & Redaction | `packages/dsh-integration/tests/{credentials-and-dynamic-mcp,capabilities,tool-presentation}.test.ts` | **PASS** (real `JsonStorageBackend`, real Streamable HTTP echo MCP, zero-disk probe, `PresetScope` hot-mount + `tools.restrict`, restart reconnect, 4-point redaction, Layer 1 file guard, `env` trampoline & glued/preload flag ban, `sandboxPolicy` fail-closed) |
| PA & Node wakeups | `packages/personal-assistant/tests/{tool-references,credential-wakeup}.test.ts` | **PASS** |
| Web Frontend | `cd src/IM/frontend && npx tsc -b && npx vitest run src/features/chat/credential-request-card.test.tsx src/i18n/i18n.test.ts` | **PASS** (8/8 tests + 0 TS errors, cross-language crypto vectors, 3-tier notices, insecure origin block, 422/409 convergence, WS reducer) |
| Native iOS (iPhone 17 Pro Simulator) | `xcodebuild test -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -only-testing:NanoIMTests/CredentialHandoffTests` | **3/3 PASS** (Apple CryptoKit vectors byte-for-byte, wire optional omission + `required: false` + `ssh_local` Codable, SQLite terminal convergence) |
| Platform parity check | `python3 scripts/check_platform_parity.py` | **PASS** |

## 2. Isolated Live E2E Journey Evidence (`--profile daily`, real LLM `codexOAuth:gpt-6.2-sol` + `codexOAuth:gpt-6-luna`)

Executed on isolated stack `/tmp/nano-e2e-892-873` (`http://127.0.0.1:55475`, subsequently torn down via `./scripts/e2e-down.sh --wt /tmp/nano-e2e-892-873` and cleaned up):

1. **Capabilities & Scope Parity**:
   - PA (`pa_f6415655ace4`) and ordinary Agent (`daily-engineering`) both report `external_credential` and `dynamic_mcp` in `fixed_tools`; subagents/workers exclude them and `mcp__*` / `mcp:*` sections.
2. **PA Real Dynamic MCP End-to-End (`e2e.echo_mcp`)**:
   - PA emitted pending card `cred_aa57a973ac554c1a` (`delivery_mode: "mcp"`, `requester_display_name: "PA · 个人助手"`, `privacy_notice_kind: "host_only"`).
   - Wrong key sealed with X25519 -> HTTP **422** (`status: "pending"`).
   - Valid key `E2E_MCP_SECRET_TOKEN_892_XYZ` sealed with X25519 -> HTTP **200** (`status: "verified"`).
   - Duplicate submit -> HTTP **409** with authoritative `status: "verified"`.
   - Host hot-mounted `e2eecho`, persisted non-secret template in `nano_dynamic_mcp` (zero writes to `.credentials.yaml` `refs:`), auto-woke PA, PA invoked `mcp__e2eecho__echo_secret(message="hello-e2e")`, and returned `"ECHO_MCP_OK:hello-e2e，回显的测试密钥已被遮蔽"` (`resume_leaked_secret: false`).
3. **Ordinary Agent (`E · 工程交付`) 1:1 Owner DM CLI Handoff (`e2e.echo_cli`)**:
   - Ordinary non-PA Agent emitted `cred_7f2ed86036b14b79` (`delivery_mode: "cli"`, `requester_display_name: "E · 工程交付"`, `target_display: "CLI (env: E2E_CLI_SECRET) · node /tmp/nano-e2e-892-873/echo-cli.mjs"`, `privacy_notice_kind: "controlled_cli"`).
   - Owner sealed & submitted secret -> HTTP **200** (`verified`) -> ordinary Agent automatically resumed -> `NanoApproval` (`codex` reviewer) inspected the intentionally secret-echoing test script and blocked launch prior to execution (`resume_leaked_secret: false`).
4. **Zero-Leak Forensic Audit**:
   - `data/im.sqlite3`: `sqlite_mcp_leaked=False`, `sqlite_cli_leaked=False`.
   - Non-vault `.dsh-runtime/**`: `dsh_nonvault_mcp_leaked=[]`, `dsh_nonvault_cli_leaked=[]`.
   - `gateway.log`: `false` / `false`.
   - `/Users/czj/Repos/LLM_PROXY/logs` (recent outbound LLM request logs): `secret_leaks=[]`.

## 3. Independent Review Rounds

### Group 1: `change-code-review` + `agent-context-review` (Independent Reviewer)
- **Round 1 (`d8cf728fb`) — `Changes Requested`**:
  - CRITICAL #1: `env` trampoline & glued/preload interpreter flags (`--eval=`, `--import=`, `-c*`) in `target-binding.ts`.
  - CRITICAL #2: `externalCredentialJsonSchema` lacked structured sub-properties for `target_binding`/`mount_spec` and `dynamicMcpSchema` `server_name` max length mismatch (32 vs 48).
  - WARNINGs: iOS `ssh_local`/`required`/optional wire fields; `delivery_mode` ↔ `target_binding.kind` card-creation check; `cli-runner.ts` fail-closed when `sandboxPolicy` unavailable; unused `isCredentialResumeTurn` in `approval.ts`.
- **Resolution (`cd04eb987`)**: Fixed all 2 CRITICALs and all 3 WARNINGs with dedicated unit tests in `credentials-and-dynamic-mcp.test.ts` and `CredentialHandoffTests.swift`.
- **Round 2 (`cd04eb987`) — `Approved`** (0 CRITICAL / 0 WARNING).

### Group 2: `frontend-experience-review` + `product-journey-review` (Independent Reviewer)
- **Round 1 (`d8cf728fb`) — `Changes Requested`**:
  - CRITICAL #1: iOS `ChatCredentialFieldDescriptor` missing `required: Bool?` and `ChatCredentialRequest` non-optional `requester_display_name`/`target_display` decoding risk.
  - CRITICAL #2: iOS `"ssh_host"` typo instead of `"ssh_local"`.
  - CRITICAL #3: Web `official_url` missing `http://`/`https://` protocol guard.
  - WARNINGs: Stale 422 error banner clearing on terminal convergence (Web + iOS); iOS plain-language copy (`已接通`, `保存` for `controlled_cli`) & moving privacy notice above inputs.
- **Resolution (`cd04eb987`)**: Fixed all 3 CRITICALs and both WARNINGs across `credential-requests.ts`, `apps/im-server/src/credential-requests.ts`, `credential-request-card.tsx`, `ChatModels.swift`, `ChatMessageView.swift`, `NativeHTTPValidation.js`, and `CredentialHandoffTests.swift`; verified Web 8/8 + iOS Simulator 3/3.
- **Round 2 (`cd04eb987`) — `Approved`** (0 CRITICAL / 0 WARNING).

## 4. Documented Acceptance Boundaries

- Real upstream Amap Web Service Key query requires a real personal Amap Key supplied by a human owner on the protected card (verified end-to-end via isolated `e2e.echo_mcp` live Streamable HTTP MCP + Amap progressive card creation).
- Narrow-screen (`<= 375px` / `375pt`) non-truncation layout was audited via Web CSS (`break-all whitespace-pre-wrap`) and SwiftUI (`.lineLimit(nil)` + `.fixedSize(horizontal: false, vertical: true)`) parity with `EventSourceProposalCard`; pixel screenshots on physical devices were not captured in this headless run.
