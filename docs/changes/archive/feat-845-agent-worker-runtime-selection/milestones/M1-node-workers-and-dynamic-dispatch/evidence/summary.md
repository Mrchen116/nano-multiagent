# M1 验收证据摘要：节点多引擎开放、零 Token 模型探测与 Global/PA 动态派发

- **Unit**: `feat-845-agent-worker-runtime-selection`
- **Branch**: `unit/feat-845-agent-worker-runtime-selection`
- **Milestone Commit**: `89a84ecbd`（含隔离 E2E 发现的 `apps/node/src/main.ts` 冷启动预热修复）
- **验证日期**: 2026-12-01

## 1. 自动化构建与测试矩阵

| 检查项 | 命令 | 结果 | 覆盖重点 |
|---|---|---|---|
| 全仓 TypeScript 构建 | `pnpm -r build` | PASS（8/8 packages） | 全工作区类型与导出边界 |
| 跨端契约生成一致性 | `pnpm exec tsx scripts/generate-client-contracts.ts --check` | PASS | Rust `generated_contracts.rs` 与 Swift `GeneratedContracts.swift` 与 TS 契约一致 |
| 架构依赖红线 | `pytest tests/contract/test_runtime_dependency_contract.py` | PASS（14/14） | DSH 公开边界与包依赖隔离 |
| Product Contracts | `pnpm --filter @nano/product-contracts test -- tests/runtime-rpc.test.ts tests/worker-runtimes.test.ts` | PASS（9/9） | 多选规范化、`worker_policy` 规范化、双端 `candidateFingerprint` 存量兼容、`runtime.workers.catalog.updated` |
| Node 多引擎与零 Token 探测 | `pnpm --filter @nano/node test -- tests/worker-models.test.ts` | PASS（4/4） | Codex (`app-server model/list`) / Claude (`control_request: initialize`) / Antigravity (独立临时目录 ACP `session/new`) 零 Token 探测、`<ownerRoot>/worker-models-cache.json` 唯一写者持久化、单飞刷新、失败降级 `cached`/`unavailable` |
| IM Server 控制面 | `pnpm exec vitest run apps/im-server/tests/worker-policy.test.ts` | PASS（2/2） | 创建（`POST /im/v1/nodes/:id/agents`）与编辑（`PATCH /im/v1/agents/:id/config`）`worker_policy_json` 落库、SingleThread 创建/编辑 422 拦截、双端 fingerprint 一致、`POST /im/v1/nodes/:node_id/workers/refresh` 独立刷新与 `revoked_runtimes` 投影 |
| DSH Integration 动态派发、恢复与缓存前缀 | `pnpm exec vitest run packages/dsh-integration/tests/local-worker-policy.test.ts packages/dsh-integration/tests/local-worker-dispatch-runtime.test.ts packages/dsh-integration/tests/context-cache-prefix-provider.test.ts packages/dsh-integration/tests/context-order-provider.test.ts` | PASS（12/12） | Codex/Claude/Antigravity 显式模型透传与 `onModelsObserved`、非节点默认模型 Agent 的 DSH 默认模型一致投影、停用默认引擎提示、DSH `pinnedModelRoute` 跨父配置 `revision` 变更与重启保持、`pinnedWorkerModel` 保持普通 Worker 内存/Dreaming 隔离、终局唤醒附带 `model=`、缩减 `workerPolicy` 不强杀既有 Worker 且拒绝新 `start`、目录刷新前后 `systemPrompt + tools` 静态缓存前缀字节 100% 不变 |
| Desktop Rust 本地服务 | `cd apps/desktop && cargo test` | PASS（35/35） | `POST /desktop/v1/local-node/refresh-workers`、多选 `worker_runtimes` 持久化与零引擎阻断 |
| Desktop 前端卡片 | `cd src/IM/frontend && npx vitest run src/desktop/desktop-workspace.test.tsx src/desktop/desktop-update-drafts.test.tsx` | PASS（11/11） | Desktop「这台电脑」多选复选框卡片、已安装/未安装混合展示、手动刷新、取消最后 1 项阻断保存 |

## 2. 隔离 E2E 真栈零 Token 探测实测

- **运行环境**: 独立 worktree 隔离栈 `./scripts/e2e-up.sh --profile daily`（`IM_URL=http://127.0.0.1:61213`，`node_id=wt-feat-845-agent-worker-runtime-selection-10485`，`.gateway-config.yaml` 配置 `worker_runtimes: ['dsh', 'codex', 'claude', 'antigravity']`）。
- **本机实测刷新**: 调用 `POST /im/v1/nodes/wt-feat-845-agent-worker-runtime-selection-10485/workers/refresh`，四个引擎全部实测返回 `enabled=true, available=true, model_probe_status="ready"`：
  - `dsh`: 8 个模型，默认 `codexOAuth:gpt-6.2-sol`
  - `codex` (`/opt/homebrew/bin/codex`): 10 个模型，默认 `gpt-6.2-sol`
  - `claude` (`/opt/homebrew/bin/claude`): 14 个模型，默认 `default`
  - `antigravity` (`/Users/czj/.local/bin/agy`): 8 个模型，默认 `gemini-4-neon`
- **磁盘缓存落盘**: `.gateway-owner/wt-feat-845-agent-worker-runtime-selection-10485/worker-models-cache.json`（`version: 1`）正确持久化 3 个外部 CLI 探测结果，后续 `GET /im/v1/nodes/:node_id/capabilities` 秒回不阻塞。

## 3. 隔离 E2E 真实 LLM 4 场景派发取证

- **受测 Agent**: `daily-engineering`（经 Web 配置页真实保存 `worker_policy: {"allowed_runtimes": ["dsh", "codex"], "default_runtime": "dsh"}`）
- **会话定位**: 对话 `c_rlz2mp`，DSH 主会话 `87674d95-76cf-49f2-912a-7d72e4ddabc8`（模型 `codexOAuth:gpt-6.2-sol`，直连 Codex OAuth 通道；脱敏上下文追踪归档于仓外 scratch `<appDataDir>/brain/10c0869d-7304-404f-af12-22960ba7c6bd/scratch/feat-845-e2e/live_context_trace.json`）

| 场景 | 实际 `delegate_worker(start)` 入参 | 工具返回摘要 | 实际执行结果与验证点 |
|---|---|---|---|
| **S1 默认省略** | `{"action":"start","label":"...","message":"..."}`（省略 `runtime` 与 `model`） | `{"ok":true,"worker_id":"worker-d130bd37...","runtime":"dsh","model":"codexOAuth:gpt-6.2-sol","state":"starting"}` | DSH Worker 会话实测使用 `codexOAuth:gpt-6.2-sol`，`runtime-context` 未污染子代理（命中 0 次），返回 `S1-DEFAULT-OK daily-engineering` |
| **S2 显式外部引擎 + 省略模型** | `{"action":"start","runtime":"codex","label":"...","message":"..."}`（省略 `model`） | `{"ok":true,"worker_id":"worker-85d1ad55...","runtime":"codex","model":"gpt-6.2-sol","state":"running"}` | 真实 Codex CLI Worker 启动并完成，返回 `S2-CODEX-OK` |
| **S3 显式指定允许模型** | `{"action":"start","runtime":"dsh","model":"codexOAuth:gpt-6-luna","label":"...","message":"..."}` | `{"ok":true,"worker_id":"worker-df6d86c4...","runtime":"dsh","model":"codexOAuth:gpt-6-luna","state":"starting"}` | DSH Worker 会话记录模型精确锁定为 `codexOAuth:gpt-6-luna`（无 fallback 串味），返回 `S3-LUNA-OK` |
| **S4 越权引擎严格拒绝** | `{"action":"start","runtime":"claude","label":"...","message":"..."}` | `{"ok":false,"code":"worker_runtime_not_allowed","message":"Worker runtime \"claude\" is not allowed...","available_workers":[dsh, codex]}` | 未创建任何兜底 Worker（Work API 总计仅 3 个 Worker），主 Agent 如实向用户说明 `claude` 不允许且列出当前允许的 `dsh`（默认）与 `codex` |

- **Work API 实测观测**: `GET /im/v1/agents/daily-engineering/work` 的 `other_executions` 精确返回 3 条完成态后台执行记录（无第 4 条兜底记录）：`worker-d130bd3791dd0111ab8444539d3169fa`（`runtime: "dsh"`，会话模型 `codexOAuth:gpt-6.2-sol`）、`worker-85d1ad55dcefbc09e9360eba015b92c2`（`runtime: "codex"`，默认模型 `gpt-6.2-sol`）、`worker-df6d86c4e8d2edec7826373a65f151a3`（`runtime: "dsh"`，会话模型 `codexOAuth:gpt-6-luna`）。
- **非前缀动态上下文与缓存命中**：主会话中 `Available background worker runtimes (omit runtime & model by default):` 仅在原生 DSH `<system-reminder>`（`user/message` seq 11）注入 1 次，静态 `systemPrompt` 与工具 schema 保持零漂移；5 轮实测累计 `cache_read_tokens = 96256 / 97807`（**98.4% 缓存命中率**）。

## 4. 隔离 E2E 发现并修复的真实缺陷

- **缺陷**: 冷启动预热探测在后台完成后调用 `publishCatalogChange()`，在服务启动阶段广播 `node.catalog.changed` 导致并发 `GET /im/v1/agents/:id/capabilities` 被取消返回 HTTP 503。
- **修复**: 修改 `apps/node/src/main.ts`，冷启动仅预热 `item.enabled === true` 的外部 CLI 且仅落盘更新本地缓存（`notifyCatalogChanged = false`），不再主动中断进行中的能力读取；仅在 Desktop 显式执行 `local.workers.refresh` 时通知目录变更。修复后重新启动隔离栈并全链路复验通过。

## 5. 资源回收状态

- 已执行 `./scripts/e2e-down.sh` 回收全部隔离栈进程与端口，确认 `.im.pid` / `.gateway.pid` 已清除且零残留进程。
