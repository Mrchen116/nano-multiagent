# bugfix-827: As-built Design

> 本文在实现完成并经用户亲自验收后，根据实际代码、diff 与已确认决定事后整理（快速开发收尾 `change-fast-close`），描述最终落地设计。

## 实现范围

- Base: `origin/develop`（`639493aae`）
- Head: 分支 `unit/bugfix-827-halo-official-judge` 最终提交（含最新 `origin/develop` 合并与审查修复，详见 `review.md`）
- Commits: `1baf5868b`、`e0a305734`、`b11db799e`、`d438eef71`、`003db2427`、`98eb01faa`、`299e7eab7`、`8d8cbe46f`、`8bf1ea7cc`、`cb7771e57`、`92d9cf3d1`、`8ec306c0c`、`4f66195d5`、`12251d587` 及合并/收尾提交
- Included dirty files: 无外部无关 dirty 文件
- 受影响模块：
  - 生产运行与审批安全：`packages/dsh-integration/src/policy/classifier.ts`、`packages/dsh-integration/src/policy/approval.ts`、`packages/dsh-integration/src/personal-security.ts`、`packages/personal-assistant/src/personal-assistant.ts`
  - 评测运行时与归档只读桥：`packages/dsh-integration/src/evaluation.ts`、`packages/dsh-integration/src/evaluation/halo.ts`、`packages/dsh-integration/src/evaluation/halo-runtime.ts`、`apps/im-server/src/evaluation.ts`、`apps/node/src/evaluation-archive.ts`
  - HALO 评测套件：`evals/halo/dataset.py`、`evals/halo/judge.py`、`evals/halo/run.py`、`evals/halo/service.ts`、`evals/halo/mcp_server.py`、`evals/halo/README.md`
  - 评测三栏工作台：`evals/ui/halo-run.ts`、`evals/ui/halo.js`、`evals/ui/halo.css`、`evals/ui/server.ts`、`evals/ui/app.js`、`evals/ui/native.js`、`evals/ui/index.html`、`evals/ui/README.md`
  - 自动化测试：`packages/dsh-integration/tests/{approval,halo-runtime-e2e}.test.ts`、`packages/personal-assistant/tests/personal-assistant.test.ts`、`evals/ui/halo.test.ts`、`tests/unit/test_halo_*.py`

## 最终结构

### 组件与职责

1. **生产审批与披露审核兼容修复**
   - `packages/dsh-integration/src/policy/classifier.ts` 与 `packages/dsh-integration/src/personal-security.ts`：移除 `ctx.llm.stream(...)` 中硬编码的 `temperature: 0`，兼容 OpenAI 官方推理模型及各类现代推理端点。
   - `packages/dsh-integration/src/policy/approval.ts`（`withNonInteractiveGuidance`）与 `packages/personal-assistant/src/personal-assistant.ts`：对非交互式/外部事件回合的拒审补充无副作用指引，避免 PA 谎称已尝试外发失败或声称通道锁定。
2. **HALO 评测接线与 `feat-828` 事件源对齐**
   - `packages/dsh-integration/src/evaluation/halo.ts` & `halo-runtime.ts`：在 `CORE_PRODUCT_TOOLS` 与 `allowedProductTools` 中开放 `events` 工具；暴露 `approvalReviewer` 选项直传 `NanoApproval`；从 `HALO_MCP_TOOLS` 排除 `messaging` / `assistant`（共 38 个 MCP 工具），保留本地备料 `HALO_LOCAL_PREP_TOOLS` 免审。
   - `evals/halo/service.ts`：移除假 IM 群 `halo_feed_<app>`；非 IM 外部应用事件写入独立 `EventInboxStore`（持久化并归档为 `events.sqlite`），挂只读 `ManagedEventSources` 诊断桩并经 `GlobalAgent.ingestExternalEvent(..., delivery_mode: 'immediate_wake')` 唤醒 PA；记录 `events` 调用到 `nativeInspectActions`；支持 `openai-responses` 协议与独立 `approvalReviewer`（`maxTokens >= 10,240`）。
   - `apps/im-server/src/evaluation.ts`：支持 `seedObservedMessage({ historical: true })` 抑制历史预置消息的未读唤醒，并在出站记录补充 `conversationTitle` 与 `recipientDisplayNames`。
3. **HALO 连续评测与裁判引擎**
   - `evals/halo/dataset.py`：新增 `build_t2_episodes`（连续多事件）与 `build_t3_lifecycle`（多周串联 + 重叠日平移 + 4 类领域适配探针），清洗 `profile.json` 元文本并按事件偏移推断本地 IANA 时区。
   - `evals/halo/judge.py`：实现上游冻结 `judge-bench-v1.0.0` 与连续五维冻结裁判 `episode-judge-v1.0.0`；修复 `_format_im_text` 完整保留 `task_graph` 的 `description`/`change_note`/`apply` 补丁；`compute_episode_telemetry` 排除传输层 `events` 工具本身以准确统计跨 App 查证；默认不传 `temperature`，对 HTTP `429`/`5xx` 遵循 `Retry-After` 做最多 7 次指数退避 + jitter。
   - `evals/halo/run.py`：新增 `resolve_approval_reviewer_model` 强制审核模型默认 `gpt-6-luna` / `codexOAuth:gpt-6-luna`（永不跟随 `--model`，拒绝 `same`/`inherit`/`auto` 等别名）并在终端与 `manifest.json` 的 `runtime_models` 中明文落盘；新增 `check_t1_organic_preflight`（`>= 50%` Organic `ROLE.md` 未落盘即 fail-fast 中止）；新增 `_raw_<task>.json` 原始执行结果缓存防裁判重试重跑 Agent；`NodeWorkerClient` 改用独立进程组与非阻塞超时清理。
4. **三栏连续评测工作台与只读原生 Work 回放**
   - `apps/node/src/evaluation-archive.ts`：新增 `EvaluationArchive.openBundle(archiveDir, scratch)`，将每案例归档目录拷贝到只读隔离 scratch 目录后以 `observationOnly: true` 拉起 DSH 查看器，严禁反向写回原存档。
   - `evals/ui/halo-run.ts`、`halo.js`、`halo.css`、`server.ts`：支持 `--halo-run <dir>` 加载 HALO 运行结果、渲染三栏连续时间线/五维诊断/`task_graph` 卡片/本地时区/Organic-Oracle 分组对照，并一键跳转到原生 Work 轨迹视图。

### 调用链与数据流

1. **T1 Onboarding**：`run.py` → `service.ts (init_onboarding)` → `NanoHaloEvaluationController`（无外部 MCP，真实 `NanoApproval` + `gpt-6-luna`）→ 写 `.nanoassistant/ROLE.md` → 推进时钟过 Night-0 `03:35` `Dreaming` → 冻结快照 → `check_t1_organic_preflight` 校验。
2. **T2 Episode / T3 Lifecycle**：`run.py` → `service.ts (run_episode / run_lifecycle)` → 克隆 T1 快照 + 挂 `mcp_server.py`（`--exclude-apps messaging,assistant`）→ IM 事件走 `EvaluationChat` + `InboxStore`，非 IM 事件走 `EventInboxStore` (`events.sqlite`) + `ingestExternalEvent(immediate_wake)` + `events` 工具 → 跨天推进本地 `03:05 Dreaming` / `03:20 proactive_nightly` / `09:05` → 落盘 `_raw_<task>.json` → `judge.py (episode-judge-v1.0.0)` 评分 → 原子写 `results/<task>.json` 并按 `--save-archives` 保留失败归档。
3. **可视化回放**：`pnpm eval-ui --halo-run <dir>` → `evals/ui/server.ts` + `halo-run.ts` 读取 `summary.json`/`results/*.json` → 点开原生轨迹时通过 `EvaluationArchive.openBundle` 在隔离 scratch 目录中只读回放 DSH 会话。

### 状态、数据与兼容性

- 生产运行时零数据库 schema / RPC 协议破坏性变更；移除 `temperature: 0` 对所有支持或不支持该参数的 provider 均向前兼容。
- 评测存档为自包含目录（`archive.json`、`im.sqlite`、`events.sqlite`、`workspace/`、`runtime/`），仅保存在本地 `~/.cache/nano-evals/`，不入仓。
- `evals/halo/run.py` 保留 `--t2-mode checkpoint` 与 `--rejudge` 兼容旧检查点结果重评。

## 关键决策

| 决策 | 原因与约束 | 代码定位 |
|---|---|---|
| 移除生产审批/披露审核器硬编码 `temperature: 0` | OpenAI 推理模型与现代 reasoning endpoint 拒绝与 `reasoningEffort` 并传 `temperature`，报错会被 fail-closed 吞成 `classifier_unavailable` | `packages/dsh-integration/src/policy/classifier.ts`、`packages/dsh-integration/src/personal-security.ts` |
| 非 IM 外部事件从假群迁至 `feat-828` `EventInboxStore` + `events` | 对齐正式产品事件源与 `external_event` 不可信 fail-closed 安全边界，跨 App 查证率从 `48.8%/60.0%` 提升至 `90.0%/92.5%` | `evals/halo/service.ts`、`packages/dsh-integration/src/evaluation/halo.ts`、`halo-runtime.ts` |
| 审核器默认永远固定 `gpt-6-luna` / `codexOAuth:gpt-6-luna`，绝不跟随 `--model` | 与线上审核器一致，避免切不同主模型或忘传参数时悄悄改变安全审批口径 | `evals/halo/run.py`（`resolve_approval_reviewer_model`） |
| T1 Organic Preflight 阈值设为 `>= 50%` 未落盘 `ROLE.md` 即中止 | 立即拦截系统性故障（如 v2 10/10 失败），同时不误杀真实模型 10% 级别的孤立保守拒批（如 v3 健康域 1/10） | `evals/halo/run.py`（`check_t1_organic_preflight`） |
| `evals/halo/README.md` 明确写明不可与 `HALO-8K` 榜单横比 | `HALO-8K` 测裸模型单检查点，Nano 测完整 PA 系统连续行为，测试对象本质不同 | `evals/halo/README.md` |

## 失败路径、风险与回滚

- **风险 1**：`evals/halo/service.ts` 目前将全部非 IM 事件标为 `immediate_wake`，带来较多 `Premature` 提醒；属评测接线已知边界，已在 `evals/halo/README.md` 第 5 节显式记录，后续随产品事件分级演进迭代。
- **风险 2**：上游 DSH `SessionEvent.time` 打宿主机墙上时钟，逻辑时钟评测中偶发 Dreaming 引用宿主机日期；属已知评测时钟差异，遵守红线不 fork DSH。
- **风险 3**：非交互式拒审提示语（`approval.ts` / `personal-assistant.ts`）修改后可能影响既有单测断言，已同步回归 `approval.test.ts` 与 `personal-assistant.test.ts`。
- **回滚方式**：纯代码与评测资产提交，无线上数据迁移；如需回滚可直接 revert 对应 PR merge commit。

## 与初始意图的差异

本分支最初以 `bugfix-827-halo-official-judge` 启动，修复官方裁判接入与通道失真；随后按用户连续决定在同一快速开发链路中演进并合并交付了连续 T2 Episode / T3 漂移、三栏回放工作台、`feat-828` 事件源对齐、实跑暴露的生产 `temperature: 0` 故障修复、固定 `gpt-6-luna` 审核口径、Runner 容错加固及 9 节标准化 `evals/halo/README.md`。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明/验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 本次不修改 `src/IM/frontend` 浏览器客户端代码或对外 HTTP/WS 协议；`evals/ui/` 为独立本地评测可视化工具，非生产 Web 客户端 |
| `Desktop (macOS)` | `platform-exempt` | 不涉及 `apps/desktop` 桌面宿主、WebView 壳或本地 IPC 变更 |
| `Desktop (Windows)` | `platform-exempt` | 不涉及 Windows 桌面宿主、安装器或本地 IPC 变更 |
| `iOS` | `platform-exempt` | 不涉及 `src/IM/ios` 原生 SwiftUI 客户端、配置模型或推送协议变更 |
| `Node (macOS / Windows / Linux)` | `shared` | 生产改动集中在三系统共享的 `packages/dsh-integration`、`packages/personal-assistant`、`apps/im-server/src/evaluation.ts` 与 `apps/node/src/evaluation-archive.ts`（评测只读辅助，不影响在线 CLI/服务协议）；由 Node 三系统自动共享消费，通过全仓构建、类型检查、契约测试与单元测试验证 |

## 本次审查安排（按实际实现校正）

| 审查编组 | 必须回答的问题 | 能力与所需证据 | 已有用户验收 / 证据定位与缺口 |
|---|---|---|---|
| 独立代码审查（含架构边界与审批安全核对） | ① 完整 diff 是否遵守 `AGENTS.md` 架构红线（不 private import DSH、不跨包越界）；② `classifier.ts` / `personal-security.ts` / `approval.ts` / `personal-assistant.ts` 改动是否无安全回退；③ `evals/halo/` 与 `evals/ui/` 是否无真值泄密、资源泄漏、并发竞争或边界 bug | `change-code-review`（独立 subagent，对照 `git diff origin/develop...HEAD` 与测试输出） | 用户已在 v1/v2/v3 实跑中亲自验收全量 190 任务评测结果、三栏工作台与 9 节 README；本轮补充独立 diff 审查与全量本地 CI 门禁，记录于 `review.md` |

## 验证定位

- 用户验收：用户在本会话审阅并验收了 v3 全量 10 域 190/190 实跑结果（T1 `20/20`、T2 `160/160`、T3 `10/10`，`failed_tasks = 0`）、`gpt-6-luna` 永不跟随主模型规则、以及 9 节 `evals/halo/README.md`，明确确认走 `change-fast-close` 提 PR 到 `develop`。
- 自动化测试：
  - TypeScript：`pnpm build`、`pnpm typecheck`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`pnpm check:ios-runtime`、`pnpm exec vitest run`（覆盖 `packages/dsh-integration/tests/`、`packages/personal-assistant/tests/`、`evals/ui/halo.test.ts` 等）
  - Python：`pytest -m "not e2e" -q`（含 `tests/unit/test_halo_*.py` 与 `tests/contract/test_runtime_dependency_contract.py`）、`ruff check .`、`ruff format --check .`
  - 文档与门禁：`./scripts/docs-check`、`python3 scripts/check_platform_parity.py`、`python3 scripts/check_change_unit_archived.py`
- 运行证据：v3 全量实跑汇总位于本机 `~/.cache/nano-evals/runs/halo-10domain-events-v3/{summary.json,report.md}`（关键指标已登记于 `evals/halo/README.md` 第 8 节）；独立审查与门禁执行结果见 `review.md`。

## Canonical 文档影响

- Delta-spec：无（`no spec delta`）
- 归并目标：无
- 若无变更，原因：
  1. 移除 `classifier.ts` / `personal-security.ts` 硬编码 `temperature: 0` 属于底层 LLM 请求参数兼容性修复，不改变任何外部可观察契约；
  2. `approval.ts` / `personal-assistant.ts` 的非交互式拒审提示语微调保持原有 fail-closed 行为不变，属于内部模型提示精修；
  3. 其余改动均位于 `evals/` 评测套件、可视化工作台与评测专用隔离/归档辅助路径，不属于生产包 canonical spec 范围；评测方法与基线权威说明已更新于 `evals/halo/README.md`。
