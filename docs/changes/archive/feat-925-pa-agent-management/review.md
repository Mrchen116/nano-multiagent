# feat-925-pa-agent-management: Review

## 范围与版本

- 本次问题与需求/设计位置：[`spec.md`](spec.md)、[`design.md`](design.md)、[`deployment-prompt.md`](deployment-prompt.md) 与 [`design-review.md`](design-review.md)
- 实际 `executed_base` / `validated_at`：`6749e21336f2bef5b6797b22e42af94df7555469` / `52b2cfd6449926b46578d6004b34539427f7f428`（Group 1 R1 与 Group 2 全量实测位于 `ec4e6d189`；Group 1 R2 关闭复审位于 `52b2cfd64`）
- 最终 `effective_base` / `effective_through` 与保留依据：`effective_base=b0f31c855`（`origin/develop`） / `effective_through=c88582a54`；rebase 仅将 `feat-925` 三笔提交平滑迁移至最新 `origin/develop`，冲突仅发生在 `packages/dsh-integration/src/policy/approval.ts`（并存上游 `thread_reply` 与本变更 `agent_management`）、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`（并存上游话题直交段落与本变更 `agent_management` 段落）及由脚本重新生成的 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`，未改动任何已审查逻辑，并在 `c88582a54` 上重新通过全量构建、类型检查、契约检查与 26 个 Vitest（166 tests）+ 21 个 Python 契约测试，故完整保留既有独立审查结论。
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 1. 跨包契约、IM 服务端安全边界（统一目标守卫、`canAccessSpace`、`agent_deletions`、非 PA 过滤、写队列内双阶段复核、局部 patch 白名单、Feature 依赖校验、离线降级/拒写、版本乐观锁、`urls.chat` 纯只读、`tool_allowlist` 服务端兜底）与 `ConfigOperations`/role 复用正确性 | `change-code-review`（独立子 Agent `4a8079a3-97be-4171-8005-ae9f442cdab2`，R1 `ec4e6d189` + R2 `closure`/`patch` `52b2cfd64`，rebase 后 `c88582a54` 复跑回归沿用） | `pass` | R1 检出的 `G1-C1`（`NativeHTTPValidation.js` 漂移）与 `G1-W1`（`recoverEdit` 后缺二次 `admitWrite()`）已在 `52b2cfd64` 关闭并由 R2 独立复审确认；`c88582a54` 复跑 `pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`、`pnpm check:client-contracts`、`pnpm check:ios-runtime` 及 `apps/im-server/tests/personal-agent-management.test.ts`（28 tests）等 26 个 Vitest 文件（166/166）与 21/21 Python 契约测试全部通过。 |
| 2. 主 PA 专属工具/Skill 隔离、Prompt 缓存前缀稳定性、在线/离线去冗余工具输出与随包 Skills（`nano-agent-management`/`nano-agent-creation`/`nano-ongoing-work`/`nano-role-agreement`/`nanoassistant-docs`）一致性 | `agent-context-review`（独立子 Agent `4a8079a3-97be-4171-8005-ae9f442cdab2`，R1 `ec4e6d189` 亲读实测，R2 与 `c88582a54` 沿用） | `pass` / `retained` | 独立复跑捕获脚本并亲读真实出站模型请求与工具输出载荷（`review-context-evidence.json`、`context-wire-capture.json`）：① 主 PA 首次请求含静态 `agent_management` schema 与 `builtin-skills/personal/nano-agent-management` 索引，且缓存前缀在静态构造下保持稳定；② 在线/离线 `get` 返回均不含 `label_i18n`/`help_i18n` 与冲突 `enabled` 布尔值，且随包 Skill 与工具描述口径一致；③ 普通 Global/SingleThread Agent、DSH Worker 与外部 CLI Worker 真实出站请求均完全不含 `agent_management` 工具与 `nano-agent-management` Skill；关闭开关后工具即从模型请求移除且宿主与服务端双层拦截。 |
| 3. 最终 4 份 delta-spec（`im/personal-agent.md`、`gateway/personal-agent.md`、`gateway/agent-capabilities.md`、`gateway/global-agent.md`）与 `gateway/tool-approval.md` 边界校对 | `change-code-review` `corrected-delta`（独立子 Agent `4a8079a3-97be-4171-8005-ae9f442cdab2`，R1/R2） | `aligned` | 4 份 delta-spec 与实现及本次归并至 `docs/specs/` 的规范正文逐条一致；`docs/specs/gateway/tool-approval.md` 确认为 `no spec delta`（仅复用既有只读快速放行与 `external_event` fail-closed 写审批边界）。 |
| 4. 隔离真实多节点/多 Agent 栈端到端产品旅程（跨机器查 `node_id` 与 `workspace_root`、查看配置与 `ROLE.md`、常规修改与设置页读回一致、离线只读/拒写、并发冲突、越权/非主人/PA 自身/开关关闭拒绝、以及 `deployment-prompt.md` 双端停服迁移/指纹一致/幂等/回滚演练） | `product-journey-review`（独立子 Agent `fd13252c-1444-4091-bfd2-39e938f20882`，`ec4e6d189` 独立实测；`52b2cfd64` / `c88582a54` 经补充服务端 `tool_allowlist` 兜底与回归复跑沿用） | `pass` / `retained` | 独立启动真实 Fastify IM Server + 3 个真实 X25519 WS 节点 + 真实 YAML `NodeConfiguration` 验证 Journeys A/B/C/D 全通过：5 个设置页 HTTP 读回接口与 PA `get`/`get_role`/`update`/`update_role` 完全一致；离线节点返回 `status="offline"` 只读且 `update`/`update_role` 返回 `409 target_node_offline`；过期 `expected_profile_version` 返回 `409 profile_version_conflict`；跨用户、PA 自身、删除中目标、非主人 `source_message_id` 与关闭 `agent_management` 开关均被正确拒绝；`deployment-prompt.md` 在隔离 IM SQLite + 节点 YAML 副本上验证迁移后 `agentConfigurationFingerprint` 精确相等、重启后 `PATCH /config` 返回 `200`（无 `operation_conflict`）、重复运行幂等且可按备份完整回滚。 |

## Findings 与关闭

- **G1-C1（CRITICAL — 已关闭）**
  - 位置：`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`
  - 触发与影响：修改 `packages/product-contracts` 后未同步重生成客户端校验快照，`pnpm check:client-contracts` 失败。
  - 处置与关闭：`52b2cfd64`（rebase 后 `c88582a54`）执行 `pnpm exec tsx scripts/generate-client-contracts.ts` 重新生成快照；Group 1 R2 独立复审与 rebase 后 `pnpm check:client-contracts` 均以 exit 0 通过。
- **G1-W1（WARNING — 已关闭）**
  - 位置：`apps/im-server/src/personal-agent-management.ts`（`update()` 写队列路径）
  - 触发与影响：在 `await ops.recoverEdit(...)` 之后缺少二次 `this.admitWrite(...)` 复核，极端并发窗口下权限或目标状态可能在 `recoverEdit` 期间变化。
  - 处置与关闭：`52b2cfd64`（rebase 后 `c88582a54`）在 `recoverEdit` 返回后补齐二次 `this.admitWrite(...)` 复核；Group 1 R2 独立复审确认关闭。
- **PJR-OBS-1（非阻塞加固建议 — 已关闭）**
  - 位置：`apps/im-server/src/personal-agent-management.ts`（`handle()` 入口）
  - 触发与影响：Group 2 实测发现当 PA 设置页关闭 `agent_management` 开关时，宿主已阻止并移除工具，但直接向 IM 网关重放 `pa.agent.management` RPC 尚未校验 PA 自身 `tool_allowlist_json`。
  - 处置与关闭：`52b2cfd64`（rebase 后 `c88582a54`）在 IM 服务端增加纵深防御校验（若 PA 的 `tool_allowlist_json` 未启用 `agent_management` 则返回 `403 agent_management_disabled`）并补齐单测。

当前无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：跨机器查看名下其他独立 Agent 节点/工作目录/配置与 `ROLE.md`、常规配置与 `ROLE.md` 局部修改、独立 `agent_management` 工具与 PA 专属 `builtin-skills/personal/nano-agent-management` 分级确认引导、安全边界与既有 PA 停服双端迁移方案已全部实现并通过独立审查与真实验收。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：4 份 delta-spec 已校对为 `aligned`（`tool-approval.md` 为 `no spec delta`），并已同步归并至 `docs/specs/im/{spec,personal-agent}.md` 与 `docs/specs/gateway/{spec,personal-agent,agent-capabilities,global-agent}.md`。
- 版本变化后保留 / 补验的判断与依据：从 `52b2cfd64`（`executed_base=6749e2133`）rebase 至 `c88582a54`（`effective_base=b0f31c855`）后，已重跑 `pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`、`pnpm check:client-contracts`、`pnpm check:ios-runtime`、26 个 Vitest 套件（166/166）与 21/21 Python 契约测试全部通过；未引入新风险，完整保留 Group 1 与 Group 2 独立审查结论。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：隔离真实栈与双端迁移演练产生的所有子进程及临时目录均已清理核实（`NO_LEFTOVER_PROCS`、`NO_LEFTOVER_TMP`）；`.worktrees/feat-925-pa-agent-management` 按规则保留至 PR 合入后由合并或接手任务的 Agent 清理。
- 交付范围与剩余事项：推送 `unit/feat-925-pa-agent-management` 并向 `develop` 提交 PR；PR 合入且生产部署新版本后，若需为存量老 PA 开通 `agent_management`，按归档目录内的 `deployment-prompt.md` 执行一次性停服双端迁移。
