# refactor-881-skill-denylist-only: Review

## 范围与版本

- 本次问题与需求/设计位置：[motivation.md](motivation.md)、[design.md](design.md)、[deployment-prompt.md](deployment-prompt.md)、[specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)、[specs/gateway/external-channels.md](specs/gateway/external-channels.md)、[specs/im/agents-nodes.md](specs/im/agents-nodes.md)
- 实际 executed_base / validated_at：`origin/develop` (`a4bc316af`) / 设计基线 `891edf460` / 独立审查冻结提交 `1837bb74810c9072fc9fd2cbbec5b04a4f7fe340`
- 最终 effective_base / effective_through 与保留依据：`origin/develop` (`a4bc316af`) → 最终归档与收尾提交（相对 `1837bb74810c9072fc9fd2cbbec5b04a4f7fe340` 仅包含 G1/G2 提出的两项 `WARNING` 与两项 `NOTE` 的低风险定向收尾、canonical specs 归并与 unit 归档，已在最终提交上补跑构建、契约、受影响单测、`docs_check.py` 与 `check_platform_parity.py` 验证）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| **G1**: 全栈清除 `explicit_allowlist` / `default_discovery` / `migrateSkills` / `skills/migrate`、双层防反转边界、3 处评测 harness 保真、五端对齐、契约生成物与 delta-spec 校对 | `change-code-review`（独立审查子代理 `e2b274bc`，独立读 diff + 代码 + 证据） | **Approved** | 审查 `891edf460..1837bb74810c9072fc9fd2cbbec5b04a4f7fe340`（92 files, +494/-565）：生产代码与内置手册 `rg` 零残留；未触动 `tool_allowlist` 与 Feature 依赖规则；持久化读 / `node.register` / HTTP & RPC 输入与 `previewInput` 双层防反转闭合；离线旧快照 `readSettingsSnapshot` 降级保护闭合；`denylistExceptBuiltinSkills` 覆盖 39/39 内置 Skill；Desktop Rust / iOS Swift / Web / GeneratedContracts 对齐。发现 1 项 `WARNING`（`external-channels.md:464-468` 旧 allowlist 措辞）与 3 项 `NOTE`，已全部修复关闭。 |
| **G1 (Context)**: `agent_creation(action="options")` / `action="create"` 模型可见文案与默认值、`nanoassistant-docs` 手册、`cli-skills.ts` 外部 CLI 指令及 Prompt Cache 前缀 | `agent-context-review`（独立审查子代理 `e2b274bc`，独立实读 `e2e-journey-evidence.json` + 源文件） | **Approved** | 实读 `options` 输出与 `create` 载荷：`defaults` 为 `explicit_denylist` + `[]`，`fields.skills` 明确禁止从 `capabilities.skills[].default_on` 填充，`fields.features` 明确禁止将必需 Skill 写入 `configuration.skills`；`nanoassistant-docs` 保留后半句关闭说明；无 Prompt Cache 前缀回归。**限制披露**：本轮实测覆盖真实编译运行时的 `options` 输出与 `create` 载荷，未另录自由 LLM 多轮生成轨迹。 |
| **G2**: 隔离真实栈（IM + Node + DSH）Skill 禁用名单旅程、新 Skill 即时发现、SlashPicker `/commands` 联动、离线旧快照降级、PA `agent_creation` 旅程、以及 `deployment-prompt.md` 一次性迁移/幂等/续跑/回滚演练 | `product-journey-review`（独立审查子代理 `3f87298a`，独立操作隔离活栈 `http://127.0.0.1:60276` + 临时历史副本） | **Approved** | 在隔离真实栈验证创建省略 `skills` 落库 `[] + explicit_denylist`、工作区新增 `g2-live-skill` 立即出现在 `/commands`、PATCH 禁用/删除文件保真/重新启用均实时生效、`/skills/migrate` 返回 `404`、5 类非法旧模式/缺省 mode 请求返回 `422`、Feature 必需 Skill 保护返回 `422`、离线旧快照 `GET /settings` 稳定返回 `200`（`unavailable`/`last_known` 不报 500）；隔离副本 11 个 profile + 5 条旧快照演练验证 fail-fast、补集保真、重跑 0 变更幂等、中断续跑与完整回滚。发现 1 项 `WARNING`（节点本地配置操作库路径应为 `configuration.sqlite3`），已修复关闭。 |

## Findings 与关闭

| ID | 来源 | 位置 | 严重度 / 状态 | 问题描述与影响 | 处置与关闭依据 |
|---|---|---|---|---|---|
| `G1-W1` | G1 (`change-code-review`) | `docs/specs/gateway/external-channels.md:464-468` | `WARNING` / `CLOSED` | Canonical spec 场景 `managed 更新保持稳定 channel 身份与 Agent 能力` 仍保留 `显式非空 skill allowlist` 与 `幂等启用完整 Lark skill bundle` 旧措辞，归并后会与 `agent-capabilities.md` 冲突。 | 补充 [specs/gateway/external-channels.md](specs/gateway/external-channels.md) 增量并同步归并至 canonical `docs/specs/gateway/external-channels.md`（对齐 `refactor-881`），经 `docs_check.py` 校验通过。 |
| `G2-W1` | G2 (`product-journey-review`) | `deployment-prompt.md:9,45,57` & `design.md:134,224-226` | `WARNING` / `CLOSED` | 部署提示词中将节点本地配置操作库写为 `OWNER_ROOT/operations.db`，实际运行路径为 `<dirname(config.yaml)>/.dsh-runtime/<node_id>/configuration.sqlite3`（如未修正会导致部署前跳过节点侧 `pending` 校验与漏备份）。 | 已将 `deployment-prompt.md` 与 `design.md` 全部更正为 `<dirname(config.yaml)>/.dsh-runtime/<node_id>/configuration.sqlite3`，与 `apps/node/src/main.ts:65,977` 及 `packages/personal-assistant/src/configuration.ts:24,27` 完全一致。 |
| `G1-N1` / `G2-N1` | G1 & G2 | worktree 根目录 `:memory:*` 与 `.gateway-config.yaml.deletions.sqlite3-*` | `NOTE` / `CLOSED` | 本地验证产生的未追踪临时 SQLite 文件遗留在 worktree 根目录。 | 已随 `./scripts/e2e-down.sh` 一并清理，确认 `git status` 无未追踪临时文件。 |
| `G1-N2` | G1 (`change-code-review`) | `packages/product-contracts/src/configuration.ts:18-24` | `NOTE` / `CLOSED` | `canonicalAgentConfiguration` 对空字符串/空白或非字符串 `skills_selection_mode` 宽容转为 `null`，与 `parseAgentConfigurationFields` 严格拒绝口径略有差异。 | 已收紧 `canonicalAgentConfiguration` 对显式传入但非 `'explicit_denylist'` 的任意值统一抛出 `Invalid skills_selection_mode`，并在 `packages/product-contracts/tests/capabilities.test.ts` 补齐单测。 |
| `G1-N3` | G1 (`change-code-review`) | `src/IM/frontend/src/i18n/{en,zh}.json` | `NOTE` / `CLOSED` | 移除 `default_discovery` 后 `agents.form.access.skillsDefaultDiscovery` 翻译键不再被引用。 | 已从 `en.json` / `zh.json` 清理该死键并验证前端单测与构建通过。 |

## 流程收口

- **重要目标和关键设计覆盖**：已完成 `motivation.md` 与 `design.md` 全部 M1 目标：全栈收口单一 `explicit_denylist` 模型、移除 `explicit_allowlist`/`default_discovery`/在线 `migrateSkills` 与 `/skills/migrate`、建立持久化读与外部输入双层 fail-fast 防反转边界及离线旧快照安全降级、统一全创建入口为 `skills: [] + explicit_denylist`、更新 PA `agent_creation` 模型可见文案与 `nanoassistant-docs`、保持 3 处评测 harness 有效 Skill 集合不变，并交付经隔离 5 阶段演练验证的 `deployment-prompt.md`。
- **开放问题 / pending / inconclusive**：无阻塞或开放缺陷。唯一证据范围边界已如实披露（G1 Context 审查基于真实编译运行时的 `options` 输出与 `create` 载荷，未另跑自由 LLM 对话录轨）。
- **最终 delta 校对**：`specs/gateway/agent-capabilities.md`、`specs/gateway/external-channels.md`、`specs/im/agents-nodes.md` 已与最终代码实现逐项对齐并归并至对应 canonical specs（`docs/specs/gateway/{agent-capabilities,external-channels}.md` 与 `docs/specs/im/agents-nodes.md`），经 `python3 scripts/docs_check.py` 校验通过。
- **版本变化后保留 / 补验的判断与依据**：在冻结审查提交 `1837bb74810c9072fc9fd2cbbec5b04a4f7fe340` 之上仅做了 4 处极窄定向收尾（`configuration.ts` 空串严格校验、`i18n` 死键删除、`deployment-prompt.md` SQLite 文件名修正、`external-channels.md` 1 场景对齐与 canonical 归并/归档），补跑 `pnpm build`、`pnpm inventory:contracts`、`pnpm check:client-contracts`、`packages/product-contracts` 单测、Web 受影响单测、`python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py` 全部通过；原有全量 TS/Desktop/iOS/Web/迁移与活栈旅程判断保持有效。
- **测试资源回收结果**：已运行 `./scripts/e2e-down.sh` 停止本轮隔离 IM Server 与 Node Gateway 进程，删除 worktree 内临时 SQLite 文件、`src/IM/frontend/dist/`、`/tmp/nano-ios-build-881` 及迁移演练临时目录；确认无本轮遗留后台服务或临时目录。
- **交付范围与剩余事项**：归档至 `docs/changes/archive/refactor-881-skill-denylist-only/`，推送 `unit/refactor-881-skill-denylist-only` 并提交目标为 `develop` 的 PR；按规则保留开发 worktree 等待 PR 合入后再清理；不自动 merge。
