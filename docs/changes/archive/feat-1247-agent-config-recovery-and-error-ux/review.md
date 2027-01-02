# feat-1247-agent-config-recovery-and-error-ux: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)
- 实际 `executed_base` / `validated_at`：`4b4e800b0` / `abf0cfbb3ac34f955ad5245b31a810798a5af213`
- 最终 `effective_base` / `effective_through` 与保留依据：`4b4e800b0` / `abf0cfbb3ac34f955ad5245b31a810798a5af213`（无未审代码增量；归档阶段仅包含 canonical spec 归并、归档移动与本报告）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| M1–M3 实现正确性、需求与设计覆盖、跨端契约对称与架构边界、Delta-Spec 校对 | `change-code-review` · 独立审查者（subagent `b197f4ed-b22c-432b-b52b-e59e76bd626b`，R1 full + R2 closure） | pass | 复核全量 diff `4b4e800b0..abf0cfbb3`，独立运行 `pnpm run check:client-contracts`、`pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_client_contract_parity.py`（29/29）、`./scripts/docs-check`、DSH/Node/IM/Web Vitest（36/36）、四包 `tsc --noEmit` 与 iOS Simulator `NanoIMTests/AgentCapabilityQueueStoreTests`（8/8 `TEST EXECUTE SUCCEEDED`）；R1 发现的 `F-01`–`F-06` 全部关闭，Delta-Spec 判定 `aligned` |
| 真实隔离栈跨组件端到端旅程（Feature 开关 Optimistic UI 反拨防回跳、节点删除围栏人话报错/折叠诊断/跨 Tab 跳转、半删阻断 vs 未动数据非阻断关闭、待确认安全直删与不安全前置阻断） | `product-journey-review` · 独立审查者（subagent `5663a639-7760-4561-b951-bedd86f29459`，R1 live E2E + R2 live E2E closure） | pass | 亲自操作隔离真实栈 `./scripts/e2e-up.sh`（IM + Node + DSH + Web 生产构建，`http://127.0.0.1:50669` @ `abf0cfbb3`）并核验 `.im.log`、`gateway.log`、SQLite DB 与 `.gateway-config.yaml.deletions.sqlite3`；R1 `F-1` 能力页跨 Tab 跳转已闭环验证；客观边界：Windows OS 级 `EPERM` 句柄锁与 iOS 真机画面分别由故障注入单测与 iOS Simulator 单元测试覆盖 |
| 前端信息组织、人话文案、诊断折叠、无蒙层遮挡与两阶段删除横幅/卡片视觉体验 | `frontend-experience-review` · 独立审查者（subagent `5663a639-7760-4561-b951-bedd86f29459`，R1 + R2 closure） | pass | 逐张肉眼审阅活栈 Playwright 1440×900 真实截图（R1 14 张 + R2 8 张 `r2-01`–`r2-08`），验证能力页与底栏诊断折叠对齐无遮挡/截断、`查看删除状态` 跨 Tab 滚动聚焦、中文删除横幅人话副文案 + 折叠诊断、`purged=0` 底部删除卡共存、零 `pageerror` 与零重复浮层 |

### 未修改旅程的跨端沿用说明（Platform Parity Retained Matrix）

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 本单元仅修改 Agent 配置/删除错误恢复与能力开关队列，共享契约文件 `packages/product-contracts/` 与 `NanoIMApp.swift` 变动未改变人员目录、资料页与联系人隐私展示逻辑，沿用既有回归保护 |
| creation/Web | retained | src/IM/frontend/src/features/settings/agents/cli-main-runtime.test.tsx | 本单元仅扩展既有 Agent 配置保存、删除围栏恢复与能力开关队列，未修改 Web 创建向导表单与创建提交入口；相关 `gateway_applied` 迁移恢复在 IM 后端 `feat-1247-config-recovery-and-deletion.test.ts` 独立覆盖 |
| creation/iOS | retained | src/IM/ios/Tests/AssistantCreationRecoveryTests.swift | 本单元未修改 iOS 助手创建流程及 `AgentCreateView.swift` 表单交互，新增 `knownRuntimeRecoveryReason` 保持向后兼容，创建恢复测试保持有效 |
| account/Web | retained | src/IM/frontend/src/features/settings/account/account-page.test.tsx | 共享路由表 `im-http-routes.ts` 仅在 `/im/v1/agents/:agent_id/deletion` 新增 `DELETE` 方法，不涉及账号设置页逻辑或接口变更 |
| account/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 共享 `GeneratedContracts.swift` 仅新增 `settingsDismissDeletion` 声明，不涉及 iOS 账号登录、退出或个人账号设置流程 |

## Findings 与关闭

| ID | 严重度 / 状态 | 位置与现象 | 处置（Resolution） | 独立关闭依据与版本 |
|---|---|---|---|---|
| `F-01` | CRITICAL / closed | `apps/node/src/agent-lifecycle-host.ts:104` 将 `ordinaryDshHome` 错拼为 `join(home, '.dsh-runtime', 'ordinary')` 且单目标休眠回滚依赖 `skipOthers` 扫描 | 修正 `ordinaryDshHome = home || undefined`，在 `@nano/dsh-integration/client` 新增并导出单目标无扫描的 `rollbackDormantDeletionOwner`，补充实路径与兄弟文件保护单测 | `b197f4ed` R2 复核 diff 与 `deletion-fence-recovery.test.ts` 通过 @ `abf0cfbb3` |
| `F-02` | CRITICAL / closed | `apps/node/src/agent-deletion.ts:118-126` 在 `d.purge()` 完成前写入 `runtimePurged=true`，导致 `purge` 中途失败重试时跳过 `d.purge()` | 拆分 `purgeStarted?: true`（`d.purge()` 前落盘禁回滚）与 `runtimePurged?: true`（仅 `d.purge()` 成功后落盘），`remove()` / 配置服务 / 孤儿对账统一按 `hasDeletionPurgeStarted` 判定并补齐 `EPERM` 重试单测 | `b197f4ed` R2 复核 diff 与 `deletion-fence-recovery.test.ts` 通过 @ `abf0cfbb3` |
| `F-03` | CRITICAL / closed | 前端三处导入 `@nano/product-contracts/agent-deletion` 未在 `test_runtime_dependency_contract.py` 白名单登记 | 将纯浏览器安全契约子路径 `@nano/product-contracts/agent-deletion` 登记至 `ALLOWED['src/IM/frontend']`（避免引入含 `node:crypto` 的 root barrel） | `b197f4ed` R2 独立重跑 `test_runtime_dependency_contract.py` 29/29 通过 @ `abf0cfbb3` |
| `F-04` | WARNING / closed | `apps/im-server/src/agent-deletion.ts` 中 `POST /deletion/retry` 未动数据分支未纳入 `ConfigOperations.serialized` 及强制 `preview` | 对 `purged === 0` 重试分支复用 `serialized`、`tryBoundedConfigRecovery` 与强制 `agent.deletion.preview` 并补充 `409 agent_configuration_pending_unsafe` 保护单测 | `b197f4ed` R2 复核 diff 与 `feat-1247-config-recovery-and-deletion.test.ts` 通过 @ `abf0cfbb3` |
| `F-05` | WARNING / closed | 切主引擎被拒时 iOS 未排除 `invalid_agent_config` 且 Web/iOS 对未列入 `runtimeRecoveryReason` 的业务码退化为通用模型/连接文案 | Web 与 iOS 拆分 `knownRuntimeRecoveryReason`（未命中返回 `null`/`nil`）并回退 `formatAgentConfigError`，对 `invalid_agent_config` 包装错误继续推断删除围栏码并补齐双端单测 | `b197f4ed` R2 复核 diff、Web 单测及 iOS Simulator `AgentCapabilityQueueStoreTests` 8/8 通过 @ `abf0cfbb3` |
| `F-06` | WARNING / closed | 非阻断删除失败态下 `AgentDeletionCard` 被隐藏导致目录锚点空缺，且 `agent-profile-page.tsx:157` 仍以 `!deletionState` 门控生命周期状态 | `AgentDeletionCard` 仅对阻断删除隐藏、非阻断态保留并复用「重试删除」；`agent-profile-page.tsx:157` 改为 `!deletionBlocking` | `b197f4ed` R2 代码复核 + `5663a639` R2 活栈截图 `r2-07`、`r2-08` 通过 @ `abf0cfbb3` |
| `F-1` | CRITICAL / closed | 在「能力」页（`?view=abilities`）触发删除围栏报错后，点击「查看删除状态」按钮无响应（未切回 `config` Tab） | `scrollToDeletionStatus()` 无顶部横幅且不在 `config` 时设 `jumpTarget.current = "delete"` 并 `setActiveSection("config")`，挂载后自动滚动并聚焦删除状态/卡片 | `5663a639` R2 活栈点击实测 URL 跳转 `?view=config` 与聚焦截图 `r2-01`、`r2-02` 通过 @ `abf0cfbb3` |
| `F-2` | WARNING / closed | 中文删除失败横幅副文案直接透出原始英文 `operation.error_detail` | 新增 `formatDeletionFailureDetail` 在中文界面展示人话副文案并将原始英文错误收入可展开 `查看诊断信息` 折叠块 | `5663a639` R2 活栈截图 `r2-03`–`r2-06` 核验通过 @ `abf0cfbb3` |

当前无存活 CRITICAL / WARNING findings。

## 流程收口

- 重要目标和关键设计覆盖：已覆盖全部 4 项核心需求（跨 OS 路径归一化与两阶段删除围栏自愈、待确认配置迁移防倒灌收敛与安全免修直删、全链路结构化错误码与主动作归因、Web/Desktop/iOS 开关 Optimistic UI 与同步中反拨防回跳）及五端对齐矩阵。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`aligned`（组 1 R2 核验 `design.md` `## 契约层增量 (delta-spec)` 与最终实现及三份 canonical specs 完全一致，并已合入 `docs/specs/im/agents-nodes.md`、`docs/specs/gateway/service-lifecycle.md`、`docs/specs/im/ios-client.md`）。
- 版本变化后保留 / 补验的判断与依据：R1（`671a3f1b7`）→ R2（`abf0cfbb3`）的修复覆盖全部 8 项 findings 并经两组独立审查者逐项复验关闭；归档提交仅移动 `docs/changes/` 目录、合入已审 canonical specs 与写入本 `review.md`，未改任何运行时代码。
- 关键旅程录屏（适用时）：已交付 2 段原速 1440×900 H.264 MP4 录屏及关键帧拼图与说明文档，保存于 `~/.cache/nano-evidence/journeys/feat-1247/`（基于最终受审提交 `abf0cfbb3`）：`journey-a-optimistic-and-errors.mp4`（15.3s）、`journey-b-deletion-recovery.mp4`（10.2s）、`README.md`。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：两组独立审查收口后已执行 `./scripts/e2e-down.sh` 完整停服并清理 `.gateway-config.yaml.deletions.sqlite3*` 临时运行文件，无残留隔离进程；开发 worktree 按规则保留至 PR 合入后由合并者清理。
- 交付范围与剩余事项：向 `develop` 提交 PR 等待审阅与 CI 检查；不自动 merge，不修改或部署生产环境。
