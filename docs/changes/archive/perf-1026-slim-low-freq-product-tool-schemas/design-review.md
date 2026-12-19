# perf-1026-slim-low-freq-product-tool-schemas: Design Review

## Round 1

### Metadata
- `reviewer`: Gate 2 Design Reviewer (`change-design-reviewer`, read-only)
- `target`: `unit/perf-1026-slim-low-freq-product-tool-schemas` @ `0309fe4b8`
- `review_mode`: `full`
- `completed_at`: `2026-12-19T17:50:33+09:00`

### Verdict
`Issues Found`（3 CRITICAL / 4 WARNING / 3 INFO）

### Findings
- `R1-C1` [CRITICAL]: 遗漏安全关键消费者 `CodexApproval`（`action.schema` 直接喂给 `gpt-6-luna` 且剥离 Skill 正文），且 `evals/codex_tool_approval` 仅测 `bash`/`write` 对本次 9 工具零覆盖。
- `R1-C2` [CRITICAL]: `packages/cli-runtime/src/mcp/host-gateway.ts` 存在 4 项与 DSH 的协议/占位符/校验差异（`${credential:<field>}`、嵌套 `dynamic_mcp`、`target_display` 必填、`dynamic_mcp(mount)` 缺运行时 Zod 兜底）。
- `R1-C3` [CRITICAL]: `node_management.acp_worker` 缩减方案未在决策 1 收口，且 `nano-node-management/SKILL.md` 缺少 `env_updates` 数组对象结构、`enable` 与 `mode` 类型说明。
- `R1-W1` [WARNING]: `skill-creator/SKILL.md` 存在 `scope="agent"` 与 `skill_manage` 枚举 `['project', 'global']` 冲突。
- `R1-W2` [WARNING]: 漏列 `external-event-security.test.ts:204` 的 `gmail_message_id` 断言、折叠子对象须显式设 `additionalProperties: true`、示例含不存在键 `file_arg_flag?`。
- `R1-W3` [WARNING]: 修改 `personal-security.ts` 与 `nano-agent-management/SKILL.md` 命中 `JOURNEYS["settings"]`，须规划 `review.md` `settings/Web`、`settings/iOS` `retained` 表。
- `R1-W4` [WARNING]: `workflow` 4 条关键运行不变量、`single_thread` 无 `nano-ecosystem` 场景、双模型分工与 `HostMcpGateway` token 账本需明确。
- `R1-I1`–`R1-I3` [INFO]: `Allowed keys:[^.]*\bmain_runtime\b` 精确正则、`ALLOWED_CHANGE_KEYS` 源头对齐与 `resident-catalog-parity.test.ts` 回归。

## Round 2

### Metadata
- `reviewer`: Gate 2 Design Reviewer (`change-design-reviewer`, read-only)
- `target`: `unit/perf-1026-slim-low-freq-product-tool-schemas` @ `7b1f68b12`（增量 `0309fe4b8..7b1f68b12`）
- `review_mode`: `incremental`
- `completed_at`: `2026-12-19T18:16:00+09:00`

### Verdict
**`Approved`**（0 CRITICAL / 0 WARNING / 2 INFO）

### Resolution Summary
- `R1-C1`–`R1-C3`、`R1-W1`–`R1-W4`、`R1-I1`–`R1-I3` 全部核验关闭；字段契约、预算加总（Global `≤ 1,930` / 净省 `≥ 2,000`；PA `≤ 2,710` / 净省 `≥ 3,000`）、`docs_check.py` 与 `check_platform_parity.py` 均通过。
- Non-blocking INFO：`R2-I1`（`host-gateway.ts` `dynamic_mcp(action="mount")` 按 `mcp_http | mcp_stdio` 子集做 `safeParse`）、`R2-I2`（同步微调 `design.md:113` `≤ 390` 与 `motivation.md:57` 双模型口径）。
