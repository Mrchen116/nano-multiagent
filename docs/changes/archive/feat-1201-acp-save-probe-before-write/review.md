# feat-1201: 自定义 ACP 引擎保存前实时探测与无损编辑 — 独立审查与收口记录

- **Change Unit**: `feat-1201-acp-save-probe-before-write`
- **Branch**: `unit/feat-1201-acp-save-probe-before-write`
- **Executed Base**: `f22ca868f73c54f26d46fb1cbeea471f381fdc5d`
- **Validated At**: `e7ea31c01fd814ff1b80674860cd99a2c2e25495`
- **Reviewed HEAD**: `e7ea31c01fd814ff1b80674860cd99a2c2e25495`
- **Overall Verdict**: `Approved`
- **Spec Delta**: `aligned`（已归并至 `docs/specs/gateway/agent-capabilities.md`、`docs/specs/im/personal-agent.md` 与 `docs/specs/im/agents-nodes.md`）

## 审查结果

| 审查编组 / 能力 | 审查者 | 范围与版本 | 判断 | 关键证据与说明 |
|---|---|---|---|---|
| 编组 1：`change-code-review`（双写路径原子性、422 映射、弹窗交互与契约同步） | Independent Gate 4 Reviewer (`4d80baaf-4e03-4c66-a335-0f68e3452647`) | Round 1 (`f22ca868f..c0cb7689c`) + Round 2 Closure (`c0cb7689c..e7ea31c01`) | `pass` | 核验 `worker-models.ts`（`recordVerifiedProbe` 刷新 `lastProbes` + `bumpCustomGeneration` + `ready`/`no_models` 区分、`shouldSkipAcpSaveProbe`、`syncAfterMetadataEdit`）、`worker-catalog-service.ts`（按 `runtimeId` 分桶串行 `serializeAcpRuntime`、30s 探活后复检 `updating()` 与指纹校验）、`local-admin.ts`、`solo-bridge.ts`（`env_updates` 修正）、`node-control-helpers.ts`（`422 acp_worker_probe_failed`）及 5 份前端文件（`onClearError` 清除粘滞错、Step 2 草稿兜底、`OnboardingPage` 脱敏详情、仅改名直关与成功提示）；Round 1 两处兄弟契约 `delta-mismatch` 已于 `e7ea31c01` 闭合，`corrected-delta: aligned`。 |
| 编组 1：`product-journey-review`（真实隔离全栈 Web 浏览器旅程与录屏） | Independent Gate 4 Reviewer (`4d80baaf-4e03-4c66-a335-0f68e3452647`) | Round 1 (`c0cb7689c`) + Round 2 (`e7ea31c01`) | `pass` | 在 `./scripts/e2e-up.sh --profile daily` 隔离活栈（`127.0.0.1:53729`，节点 `wt-feat-1201-acp-save-probe-before-write-43531`）实测完整浏览器旅程并自看 1440×900 录屏（`feat-1201-acp-save-journey.webm`）及截图：编辑健康自定义 ACP 改错命令返 `422 acp_worker_probe_failed`、弹窗留页保表单、再编辑清除横幅、点「取消」后 `.gateway-config.yaml` 零变更且原引擎完好；仅改显示名返 `200` 立即关闭并显示「已更新『Live Fixture ACP v2』的显示名称。」且跳过探活（`checked_at` 不变）。 |
| 编组 1：`agent-context-review`（PA 内置 Skill 与真实模型端到端交互） | Independent Gate 4 Reviewer (`4d80baaf-4e03-4c66-a335-0f68e3452647`) | Round 2 (`e7ea31c01`) | `pass` | 核验修订后的 `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md:44` 并直读真实模型 `codexOAuth:gpt-6.2-sol` 驱动 PA `pa_6bd8099db70f` 的 127 行原始 DSH 会话轨迹（`pa-dsh-session.jsonl`）：Turn 1 加载新版 Skill 后调用 `node_management(action="upsert_acp_worker")` 传错误命令，收到真实 `Error: {"code":"acp_worker_probe_failed","message":"未找到命令 /nonexistent/pa-broken-acp"}`，复查确认原配置未变并如实汇报“未保存变更”；Turn 2 仅改显示名为 `PA Renamed ACP` 跳过探活直接生效（`checked_at` 保持不变）。 |

## 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/iOS | retained | `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift` | 本单仅在 Web `src/IM/frontend/src/features/onboarding/onboarding-page.tsx` 为桌面/Web 自定义 ACP 弹窗透传 `onClearError` 与 `getAgentConfigRequestDetail` 报错提取，未触及任何共享创建契约、IM 创建接口或 iOS 原生创建流程（iOS 端不提供本机节点自定义 ACP 配置弹窗），既有 iOS 助手创建恢复单测语义完全保留。 |

## Findings 与修复闭环

- **Finding #1（`docs/specs/im/personal-agent.md:191`，`WARNING` → `closed`）**：同步更新 PA `upsert_acp_worker` 先探后写与仅改名/仅禁用免探条款。
- **Finding #2（`docs/specs/im/agents-nodes.md:1435`，`WARNING` → `closed`）**：同步更新 Web 编辑弹窗 422 无损留页、错误清除、Step 2 草稿兜底与仅改名直关条款。
- **Finding #3（`nano-node-management/SKILL.md:44`，`WARNING` → `closed`）**：移除泄露的 HTTP `422`，改为与 PA 工具错误 JSON 一致的「错误码 `acp_worker_probe_failed`」。
- **Finding #4（PA 真实模型端到端 Context 证据，`CRITICAL` → `closed`）**：在 `--profile daily` 隔离栈完成真实模型两轮 PA 私聊实测并导出完整 `pa-dsh-session.jsonl` 与 `pa-real-llm-evidence.json`，经 Round 2 独立复审关闭。

## 本地验证证据

- `pnpm build` & `pnpm --filter @nano/personal-assistant run build`：passed
- `pnpm exec vitest run apps/node/tests/custom-acp-workers.test.ts apps/node/tests/solo-bridge-agents.test.ts apps/im-server/tests/node-runtime-settings.test.ts apps/im-server/tests/personal-node-management.test.ts`：26 passed
- `cd src/IM/frontend && npx vitest run src/features/settings/nodes/custom-acp-worker.test.tsx && npm run build`：6 passed, production build passed
- `pnpm exec tsx scripts/contract-inventory/index.ts --check`：0 errors
- `./scripts/docs-check`、`python3 scripts/check_source_size.py --base origin/develop` (0 blocking)、`python3 scripts/check_platform_parity.py --base-ref origin/develop`、`python3 scripts/check_change_unit_archived.py`：all passed
- 真实隔离栈与关键旅程录屏证据目录：`/Users/czj/.gemini/antigravity/brain/31fe76a9-71ef-4917-a7b7-eba6fa3d448f/scratch/feat-1201-evidence/`（`feat-1201-acp-save-journey.webm`、`e2e-journey-report.json`、`pa-real-llm-evidence.json`、`pa-dsh-session.jsonl`、`00-created-healthy-acp.png`、`01-edit-422-stay-open.png`、`02-rename-success.png`）

## 收口

- **最终裁决**：`Approved`
- **未关闭问题**：无
- **关键旅程录屏**：已于最终受审版本 `e7ea31c01` 在 `./scripts/e2e-up.sh --profile daily` 隔离栈 `1440×900` 录制并自看核验，位于 `/Users/czj/.gemini/antigravity/brain/31fe76a9-71ef-4917-a7b7-eba6fa3d448f/scratch/feat-1201-evidence/feat-1201-acp-save-journey.webm`（不提交仓库，随交付汇报给用户）
