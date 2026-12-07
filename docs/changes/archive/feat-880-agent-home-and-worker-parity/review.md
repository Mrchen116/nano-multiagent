# feat-880-agent-home-and-worker-parity: Review

## 范围与版本

- **本次问题与需求/设计位置**：[spec.md](spec.md)、[design.md](design.md)、[deployment-prompt.md](deployment-prompt.md) 与 `specs/` 下 5 份 delta-spec（`gateway/agent-capabilities.md`、`gateway/service-lifecycle.md`、`gateway/tool-approval.md`、`gateway/global-agent.md`、`im/agents-nodes.md`）。
- **实际 executed_base / validated_at**：
  - `executed_base`: `6f8812e69d15c0ddc0dd97af19f87d5dc47b98ad`（`origin/develop` merge-base）
  - 首轮审查 `validated_at`（`pre_fix_head`）: `28f8cde5884b0edd13175953f2ba6b49c1cf525e`（M1 `a981e7ae0` + M2 `28f8cde58`）
  - 闭环复验 `validated_at`: `fbe63eac271dce097e9cbe523f94418475153de4`（修复提交）
- **最终 effective_base / effective_through 与保留依据**：
  - 全部代码与 Context 改动在 `fbe63eac271dce097e9cbe523f94418475153de4` 冻结并通过独立复验；后续仅执行本 `review.md` 记录、5 份 delta-spec 归并至规范 `docs/specs/`、以及 unit 归档移动，未修改任何运行时代码、提示词或工具契约，故 G1/G2 结论沿用有效。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| M1 + M2 代码正确性、架构红线、delta-spec 一致性与平台对齐 | `change-code-review` · 独立子代理 G1（首轮全量 `28f8cde58` → 修复后闭环复验 `fbe63eac2`） | **pass** | 首轮检出 1 CRITICAL（`G1-1`）与 5 WARNING（`G1-2`~`G1-6`）及 3 项 NOTE（`G1-7`）；修复提交 `fbe63eac2` 后经独立复验全部关闭。`docs_check.py`、`check_platform_parity.py`、`pytest tests/contract/test_runtime_dependency_contract.py`（15/15）及定向回归 24/24 全绿。 |
| Root / DSH Worker / 外部 CLI Worker / Approval Classifier 实际模型可见 Context | `agent-context-review` · 独立子代理 G1（静态提示/schema/组装检查 + 可控 Provider 实测轨迹 + 增量复审 `fbe63eac2`） | **pass** | 独立核验 6 处代码文案、6 组随包内置 Skills、Root `ROLE.md`/记忆路径、DSH Worker `computer_use` 席位与 7 个 `root_only` Skill 隔离、外部 CLI `buildCliSkillContext` UTF-8 截断与 `Disabled Skills` 保留、既有 Agent `prompt-preview` 只读注入 `ROLE.md` 与新建 Agent 隔离、以及 `reviewWorkerPluginCall` 冻结派工审批上下文。限制：G1 未直连外网实盘模型，外部 CLI 与隔离栈端到端实测由 G2 补齐。 |
| 隔离真实产品栈四大核心用户旅程（多 Agent 共仓与删除、标准 `.agents/skills/` 与 `builtin-skills`、存量迁移幂等、DSH + 外部 CLI Worker 能力全对称与硬隔离） | `product-journey-review` · 独立子代理 G2（隔离真实 IM Server + Node + 临时 Git 仓 + 可控 `claude` CLI stub，`28f8cde58`） | **pass** | 四大旅程全部实测通过（双 Agent 共仓创建 HTTP 201 零 `.nanoassistant/` 污染、删除 A 保留 B 与共享仓；7 `root_only` / 32 `shared` / 1 `personal` 内置 Skill 托管与脚本语法通过；存量共仓迁移与重启幂等；DSH 单次 `computer_use` + 伪造 ref 拒绝 + 外部 CLI `nano-tools` 互动审批与 `external_event` fail-closed）。发现 1 WARNING（`G2-1`）与 2 NOTE（`G2-2`、`G2-3`），已在 `fbe63eac2` 修复并由 G1 独立关闭与单测固化。 |

## Findings 与关闭

| ID | 严重度 / 证据 | 位置 | 摘要与影响 | Resolution 与独立关闭依据 |
|---|---|---|---|---|
| **G1-1** | `CRITICAL` / `confirmed` | `design.md:292` | `Desktop (Windows)` 标为 `native-sync` 但无桌面端代码改动，导致 `check_platform_parity.py` 失败。 | `fbe63eac2` 改为 `shared`（与 `Desktop (macOS)` 一致，Node 侧 Windows 原子同步与 `.cmd` 处理归属 `Node` 行）。G1 复验 `python3 scripts/check_platform_parity.py` 通过（86 files）。**closed** |
| **G1-2** | `WARNING` / `confirmed` | `src/IM/frontend/src/i18n/{zh,en}.json` | Web 插件页 `scope`、`waiting`、`confirmHelp` 仍残留“同一工作区共享”旧文案，与 `scopeHelp` 冲突。 | `fbe63eac2` 同步为每 Agent 独占语义；前端 `agent-plugins-panel.test.tsx` 通过；G1 独立复验关闭。**closed** |
| **G1-3** | `WARNING` / `confirmed` | `docs/specs/gateway/global-agent.md:551`、`policy.ts:73` | 缺少 `gateway/global-agent.md` delta-spec 以移除旧“默认 DSH 附带 `computer_request_ref` 拒绝”条款，且 `policy.ts` 残留未使用的错误码。 | `fbe63eac2` 补齐 `specs/gateway/global-agent.md` 并在 `policy.ts` 移除死错误码。G1 独立复验关闭。**closed** |
| **G1-4** | `WARNING` / `confirmed` | `apps/node/src/configuration.ts:339-368` | `removeAgent` 在 `writeFile` 与提前返回之后才 stash `agentHome`，崩溃重试可能残留孤儿目录。 | `fbe63eac2` 改为写前 stash（写失败自动回滚、重试即使配置已删仍继续回收）并在锁外无条件 `rm(homeStash)`；新增回归测试 `apps/node/tests/configuration.test.ts`。G1 独立复验关闭。**closed** |
| **G1-5** | `WARNING` / `confirmed` | `packages/dsh-integration/src/local-workers/manager.ts:814-825` | 活跃外部 CLI Worker 收到不含 `computer_request_ref` 的 `send` 时未主动释放既有 `computer_use` 席位。 | `fbe63eac2` 在 `Active` 暴露 `releaseComputer()` 并在无 ref `send` 时立即释放，与 DSH Worker 保持完全一致。G1 独立复验关闭。**closed** |
| **G1-6** | `WARNING` / `confirmed` | `packages/dsh-integration/src/local-workers/cli-skills.ts:133-161` | 固定字节切片可能截断多字节中文字符产生 `\uFFFD`，且大 `Disabled Skills` 列表可能被截断。 | `fbe63eac2` 引入 UTF-8 安全截断 `truncateUtf8Bytes`，先计算 `Disabled Skills` 精确字节预算再分配目录配额；新增 CJK + 45 项 denylist 单测。G1 独立复验并完成增量 Context 复审关闭。**closed** |
| **G1-7** | `NOTE` / `confirmed` | `skill-creation.ts:20`、`capability-requests.ts:42,68`、`nano-ongoing-work/SKILL.md:3` | `skill_manage.scope` schema 仍暴露 `'agent'`、新建预览未清空 `extensions.agent`、`nano-ongoing-work` 摘要提及 internal workers。 | `fbe63eac2` 全部收口（保留 `files.ts` 运行时兼容映射）。G1 独立复验关闭。**closed** |
| **G2-1** | `WARNING` / `confirmed` | `packages/dsh-integration/src/index.ts:675`、`document-memory.ts:163` | 既有 Agent 调用 `POST /im/v1/agents/:agent_id/prompt-preview` 未注入 `ROLE.md`。 | `fbe63eac2` 通过 `previewRoleHomes` 与只读 `readRole(config, false)` 在不建目录/不初始化记忆库前提下为既有 Agent 预览注入 `ROLE.md`（新建预览保持隔离）；新增 `ConfigurationInspector` 回归测试。G1 独立复验并完成增量 Context 复审关闭。**closed** |
| **G2-2** | `NOTE` / `confirmed` | `apps/node/src/agent-home-migration.ts` | 迁移 `plugins.json` 未将相对 `./` / `../` module 路径转为绝对路径或重映射到 `agentHome/plugins`。 | `fbe63eac2` 新增 `copyPluginsManifest` 解析相对路径并重映射 `dsh-plugins/*`，新增回归断言。G1 独立复验关闭。**closed** |
| **G2-3** | `NOTE` / `confirmed` | `scripts/e2e-up.sh:300-305` | E2E fixture 仍将 `initial_role` 写入旧 `<workspace>/.nanoassistant/ROLE.md`。 | `fbe63eac2` 改为直接写入 `$NANO_OWNER_CONFIG_ROOT/agents/<agentId>/ROLE.md`。G1 独立复验关闭。**closed** |

**当前存活 CRITICAL / WARNING findings**：**0**。

## 流程收口

- **重要目标和关键设计覆盖**：M1（Agent Home 解耦、两层标准 `.agents/skills/`、统一 `~/.nanoassistant/builtin-skills/{root,shared,personal}/` 托管与 `root_only`/`shared` 隔离、每 Agent 与节点两层插件、移除 `<workspace>/.nanoassistant/config.yaml`、多 Agent 共仓与删除、存量幂等迁移、Web/iOS/文案/内置 Skills 同步）与 M2（DSH Worker 单次 `computer_use` 与 6 路径回收、外部 CLI `nano-tools` 动态 MCP 桥与冻结派工审批、外部 CLI Skill 发现对齐、主 Agent 专属工具全 runtime 硬隔离）已全部闭合。
- **开放问题 / pending / inconclusive**：无。显式非目标（主 Agent 派工纪律重构、Worker 未来按参数选能力、多 Agent 并行 git worktree 写代码、Zen 线程归属）保持在范围外留待后续独立研究。
- **最终 delta 校对**：5 份 delta-spec 归并入规范 `docs/specs/`，完整保留既有 canonical Scenarios，并已通过 `python3 scripts/docs_check.py`。
- **版本变化后保留 / 补验的判断与依据**：修复提交 `fbe63eac2` 后已由 G1 对全部 10 项 findings 及受影响 Context 面完成独立闭环复验与增量 Context 复审，未引入新缺陷。
- **测试资源回收结果**：G2 隔离栈所有临时 Node / IM 进程与 `/tmp/g2-*` 临时目录均已停止并清理完毕，主仓与本机用户 `~/.nanoassistant/`、`~/.agents/` 全程未触碰。
- **交付范围与剩余事项**：交付 PR 指向 `develop`（不自动合并，保留开发 worktree 供审阅及合入后清理）；一次性生产目录迁移按 [deployment-prompt.md](deployment-prompt.md) 待本 PR 合入后由授权部署执行。
