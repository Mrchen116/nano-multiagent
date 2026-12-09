# Review & Verification Record — `feat-873-pa-ecosystem-entry`

- **Change Unit**: `feat-873-pa-ecosystem-entry` (Depends on `feat-892-agent-credential-handoff-and-dynamic-mcp`)
- **Branch**: `unit/feat-892-agent-credential-handoff-and-dynamic-mcp` (shared worktree & combined PR with `feat-892`)
- **Reviewed HEAD**: `cd04eb987` (implementation range `7bbe5e640..cd04eb987`)
- **Final Verdict**: **Approved** (both independent review groups passed Round 2 with 0 CRITICAL / 0 WARNING)

## 1. Automated Verification Matrix

| Suite / Gate | Scope | Result |
|---|---|---|
| Builtin Skill sync & legacy prune | `packages/personal-assistant/tests/sync-builtin-skills.test.ts` | **PASS** (`personal/` installs `nano-pa-ecosystem`, automatically prunes legacy `personal/tripai-skill`, preserves user skills) |
| Fixed-endpoint Ctrip helper | `packages/personal-assistant/tests/ctrip-query.test.ts` | **2/2 PASS** (`--check-local-file` never prints key, hardcoded `https://wendao-skill-prod.ctrip.com/skill/query`, `--use-local-file` + env `TRIPAI_API_KEY`, success/error token redaction) |
| Node `personal/` `root_only` & capabilities | `apps/node/tests/{configuration,capabilities}.test.ts` | **22/22 PASS** (`personal/` uses `audience: 'root_only'`, `nano-pa-ecosystem` default-on ONLY for PA, hidden from ordinary Agents & all Workers) |
| Skill JSON examples vs live Zod schemas | `packages/dsh-integration/tests/credentials-and-dynamic-mcp.test.ts` | **PASS** (all JSON code blocks in `amap.md`, `didi.md`, `ctrip.md` pass `externalCredentialSchema` / `dynamicMcpSchema` + `assertTargetBindingAndMountSpec`) |
| Zero-wrapper & retention check | Repo-wide grep | **PASS** (`pa_ecosystem` = 0 hits; `tripai-skill/` removed; `packages/dsh-integration/src/assets/social-tools.ts` intact) |
| Platform parity & docs check | `scripts/check_platform_parity.py`, `scripts/docs_check.py` | **PASS** |

## 2. Isolated Live PA Journey Evidence (`--profile daily`, real LLM `codexOAuth:gpt-6.2-sol`)

Executed on isolated stack `/tmp/nano-e2e-892-873` (`http://127.0.0.1:55475`, cleaned up via `./scripts/e2e-down.sh --wt /tmp/nano-e2e-892-873`):

1. **Capabilities Isolation**:
   - PA (`pa_f6415655ace4`): `nano-pa-ecosystem` present (`default_on: true`), `tripai-skill` absent (`false`).
   - Ordinary Agent (`daily-engineering`): `nano-pa-ecosystem` completely absent (`false`).
2. **Ordinary Daily Chat Zero-Disturbance**:
   - Prompt: `"你好，请用一句话解释什么是 TCP 三次握手。"`
   - Result: Answered directly (`tool_calls: []`, 0 skill reads, 0 credential cards).
3. **Uncovered Domain Honest Refusal**:
   - Prompt: `"帮我用美团外卖点一份午饭。"`
   - Result: Loaded `nano-pa-ecosystem` `SKILL.md` only (0 reference files read), honestly replied `"我还没接入美团外卖，不能替你下单；美团跑腿也不是外卖入口。你可以打开[美团外卖（官方链接，未接入）](https://waimai.meituan.com/)下单。"`, installed zero unofficial packages.
4. **Single-Provider Progressive Disclosure — Amap MCP**:
   - Prompt: `"帮我用高德地图查一下明天杭州的天气。"`
   - Tool trace (`nano_tool_views`): read **ONLY** `references/amap.md` (0 reads of `ctrip.md`, `douyin.md`, `didi.md`, `meituan-paotui.md`).
   - Result: Emitted `amap-mcp` protected credential card (`https://mcp.amap.com/mcp`, `privacy_notice_kind: "host_only"`) without asking the user to paste an API key in chat.
5. **No-Key Native CLI Upstream End-to-End — Fliggy FlyAI**:
   - Prompt: `"帮我用飞猪查一下杭州西湖的景点推荐，免 Key 直接用官方 CLI 查就行。"`
   - Tool trace (`nano_tool_views`): read **ONLY** `references/fliggy.md`, ran `command -v flyai && flyai --version`, checked `npx -y @fly-ai/flyai-cli keyword-search --help`, executed `npx -y @fly-ai/flyai-cli keyword-search --query '杭州西湖景点推荐 苏堤 断桥 花港观鱼 雷峰塔'`.
   - Result: Delivered real official Fliggy West Lake recommendations and official `router.feizhu.com` links with zero Key prompts and zero Nano business wrapper tools.

## 3. Independent Review Rounds

### Group 1 (`change-code-review` + `agent-context-review`) & Group 2 (`frontend-experience-review` + `product-journey-review`)
- **Round 1 (`d8cf728fb`) — `Changes Requested`**:
  - CRITICAL #1 (flagged by both groups): `references/{amap,didi,ctrip}.md` used `slot_id` instead of `credential_slot`, `mount_spec.transport: "http"` instead of `mount_spec.kind: "mcp_http"`, and nested `target_binding`/`mount_spec` in `dynamic_mcp(action="mount")` instead of flat `transport: "streamable-http"` + `url_template` + `consumer_id` + `credential_slot`.
- **Resolution (`cd04eb987`)**: Aligned all three reference documents (`amap.md`, `didi.md`, `ctrip.md`) with exact runtime Zod schemas and added an automated regression test in `packages/dsh-integration/tests/credentials-and-dynamic-mcp.test.ts` parsing and validating every JSON code block against `externalCredentialSchema` / `dynamicMcpSchema`.
- **Round 2 (`cd04eb987`) — `Approved` by BOTH independent review groups** (0 CRITICAL / 0 WARNING).

## 4. Documented Real-Account Acceptance Boundaries

- **Verified against real upstream**: Fliggy FlyAI no-Key official CLI (`npx -y @fly-ai/flyai-cli keyword-search` returning real `router.feizhu.com` items).
- **Verified via isolated live MCP / unit / progressive disclosure (pending human personal account/key)**:
  - **Amap MCP**: Progressive single-file load + exact `amap-mcp` card creation verified; live Amap upstream query & restart reconnect require a real personal Amap Web Service Key (full hot-mount/resume/restart/redaction mechanics verified on `feat-892` live `e2e.echo_mcp`).
  - **Ctrip Wendao**: Fixed-endpoint script `scripts/ctrip-query.mjs` (`--check-local-file`, `--use-local-file`, env `TRIPAI_API_KEY`, token redaction) verified via unit tests; real upstream query requires a personal Ctrip API Key.
  - **Douyin CLI / Didi MCP / Meituan Errands CLI**: Official entrypoints (including Didi MCP `https://mcp.didichuxing.com/mcp-servers?key=${slot:api_key}` verified from `didi/didi-ride-skill`), platform restrictions, QR/account pre-disclosures, and no-unauthorized-fulfillment boundaries are documented and schema-validated; live upstream calls require human personal account/QR authorization and were intentionally not invoked to prevent unauthorized real orders.
