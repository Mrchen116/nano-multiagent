# refactor-1258-runtime-state-and-contracts: Review

## 范围与版本

- 本次问题与需求/设计位置：[motivation.md](motivation.md)、[design.md](design.md)、[design-review.md](design-review.md)（Gate 2 Round 3 `Approved`）
- 实际 `executed_base` / `validated_at`：`1f1fde243b5d3ec67b1a9d1b1e3670a96741a5d6` / `7459f7bf3081e8c45b1183a7801bebf3bec35544`（Round 1 `3eeaeecc2a66b52a82fb82efd0edadf79ffec46b` → Round 2 修复并闭环 `7459f7bf3081e8c45b1183a7801bebf3bec35544`）
- 最终 `effective_base` / `effective_through` 与保留依据：`789376dd7bb5f9368df159aa12c1454197a4256b` / `7459f7bf3081e8c45b1183a7801bebf3bec35544`（`1f1fde243..789376dd7` 仅含 Windows 侧边栏浏览器子 WebView 边界修复 PR #1052，与本单 0 文件重叠、无共享状态或契约交集，原评审与实测结论全部有效沿用）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| Desktop 本机局部 PATCH 全链路闭环（契约、双端 `shell_protocol` 17/18、Rust 宿主、Node `local-admin`、旧壳全量兜底） | `change-code-review` · 独立审查者 `cc2bced9-6924-48e8-b26a-7b721ba43fb9` · Round 1 `full` + Round 2 `closure + patch` | `pass` | `packages/product-contracts` 27 文件全绿（含 `desktop-shell-protocol.test.ts` 7/7）与 `check:client-contracts` 通过（`task-4219.log`、`task-4317.log`）；Node 3 套件 25/25 全绿含无变更局部 PATCH 免重启短路（`task-4330.log`）；Desktop Rust `host_server` 86/86 全绿且 `local_bridge` 8/8 零告警（`task-4257.log`、`task-4330.log`）；前端 `C1`/`C2`（含 `shellProtocol: 16` 旧壳回退）全绿（`task-4331.log`）。Windows 原生宿主构建与 `shell_protocol: 18` 实测按 Runbook 留给远端 CI。 |
| 单一数据源 `useInstantRuntimeController`（消除 Web/Desktop `useState + useEffect` 缓存回抄、统一 `503 receipt_lost`、双槽并发与本地化文案） | `change-code-review` · 独立审查者 `cc2bced9-6924-48e8-b26a-7b721ba43fb9` · Round 1 `full` + Round 2 `closure + patch` | `pass` | `use-instant-runtime-controller.ts`（391 行）消除 Web/Desktop 即时项镜像双写；前端 5 套件 28/28 全绿（含新增 `use-instant-runtime-controller.test.tsx` 3/3 覆盖 F-01/F-01b/F-02、`runtime-concurrency-guards.test.tsx` 4/4、`runtime-regression-guards.test.tsx` 5/5、`desktop-workspace.test.tsx` 7/7、`bind-confirm-page.test.tsx` 9/9）+ `tsc -b` + `vite build` 通过（`task-4331.log`）。 |
| 设备绑定 5 类结构化错误码 `DEVICE_BINDING_ERROR_CODES` 跨端闭环（IM / Rust / Swift / Web / iOS + 旧版字符串兜底） | `change-code-review` · 独立审查者 `cc2bced9-6924-48e8-b26a-7b721ba43fb9` · Round 1 `full`（Round 2 `retained`） | `pass` | `CLIENT_CONTRACT_ENUM_SPECS` 生成 `DeviceBindingErrorCodeContract` 至 `GeneratedContracts.swift` / `generated_contracts.rs` 并通过 `check:client-contracts` 与 `test_client_contract_parity.py`（`task-4219.log`、`task-4238.log`）；`identity.test.ts` 16/16 与 `bind-confirm-page.test.tsx` 9/9 全绿（`task-4253.log`、`task-4331.log`）。iOS 原生 Xcode 编译与单测按 Runbook 留给远端 CI。 |
| 双向集成审查（同步 `origin/develop` `1f1fde243`，含 `feat-1252-node-credential-privacy` PR #1054 与 `bugfix-1252` PR #1046） | `change-code-review`（集成审查）· 独立审查者 `cc2bced9-6924-48e8-b26a-7b721ba43fb9` · Round 1 `full`（Round 2 `retained`） | `pass` | 5 处重叠文件逐一核实完整保留 `feat-1252` 密封凭据链路（`channel_v2`、`requireChannelReader`、`secretEnvelopeSchema`、`pendingEnv` 脱敏、`nodeId` prop 与生成校验器）；合并树上 `sealed-channels.test.ts`、`node-secrets.test.ts`、`device-binding.test.ts`、`custom-acp-worker.test.tsx` 全绿（`task-4239.log`、`task-4253.log`、`task-4266.log`）。 |
| 最终 `corrected-delta` 与仓库治理门禁（源码行数、文档完整性、依赖边界、五端对称） | `change-code-review`（`corrected-delta`）· 独立审查者 `cc2bced9-6924-48e8-b26a-7b721ba43fb9` · Round 1 `full`（Round 2 `retained`） | `no spec delta` | `docs/specs/im/desktop-client.md` 与 `docs/specs/im/agents-nodes.md` 既有条款已覆盖用户可见契约，无需更新；`check_source_size.py` 阻断 0 份，`./scripts/docs-check`（262 篇 / 77 路由）、`test_runtime_dependency_contract.py` + `test_client_contract_parity.py`（29/29）与 `check_platform_parity.py`（34 文件）全绿（`task-4238.log`、`task-4317.log`）。 |

## Findings 与关闭

1. **F-01**（`high` / `CONFIRMED`）：`src/IM/frontend/src/features/settings/nodes/use-instant-runtime-controller.ts`（L116-140, 195-315）在 `onMutate` / `recheckSlot` 递增共享 `epochRef` 时未解除被取消兄弟槽位的 `reconciling: true`，导致并发正交修改失败或双槽连续手动核对时兄弟槽位永久锁死。
   - **Resolution**：新增 `releaseCancelledSiblingReconciling`（在 `onMutate` 与 `recheckSlot` 推进 `epochRef` 时立即释放兄弟槽位 `reconciling: false`）与 `reconcileSiblingWithSnapshot`（在 `onSuccess`、`onError` 自动回读成功与 `recheckSlot` 手动核对成功 3 处联动核销兄弟槽位），新增 `use-instant-runtime-controller.test.tsx` 覆盖 `F-01` 与 `F-01b`。
   - **独立关闭依据**：独立审查者 `cc2bced9-6924-48e8-b26a-7b721ba43fb9` 在 `7459f7bf3` 复核代码与 `task-4331.log`（28/28 全绿）确认 **`closed`**。
2. **F-02**（`medium` / `CONFIRMED`）：`use-instant-runtime-controller.ts`（L159, 174）在兄弟槽位核销未生效时传入 `new Error("not_applied")`，Desktop 侧 `localizeConfigSaveError` 未识别该哨兵而向用户展示原始内部字符串 `"not_applied"`。
   - **Resolution**：在 `UseInstantRuntimeControllerOptions` 增加显式 `formatNotAppliedError(target, actualSnapshot)`，Web 与 Desktop 均返回本地化产品文案，并新增 `F-02` 单测断言告警栏不暴露 `"not_applied"`。
   - **独立关闭依据**：独立审查者 `cc2bced9-6924-48e8-b26a-7b721ba43fb9` 在 `7459f7bf3` 复核代码与 `task-4331.log` 确认 **`closed`**。
3. **F-03**（`medium` / `CONFIRMED`）：`apps/node/src/local-admin.ts`（L1161）收窄热更新分支后，运行中节点收到无变更局部 `environment` / `proxy` PATCH 会误入 `409 active_tasks_running` 与重启路径。
   - **Resolution**：补充 `if (wasRunning && !envChanged && !hasRuntimesPatch && !hasApprovalPatch) return { ok: true, restarted: false, running: true };` 短路，并在 `apps/node/tests/desktop-local-admin.test.ts` 新增带在途任务的无变更局部 PATCH 回归用例。
   - **独立关闭依据**：独立审查者 `cc2bced9-6924-48e8-b26a-7b721ba43fb9` 在 `7459f7bf3` 复核代码与 `task-4330.log`（25/25 全绿）确认 **`closed`**。
4. **Note**（非阻塞）：`apps/desktop/src/host_server/tests/local_bridge_fast_path.rs:3` 的 `apply_desktop_autostart_flag` 在 macOS 下产生未使用导入告警；已加 `#[cfg(windows)]` 门控并在 `task-4330.log` 确认 0 warning **`closed`**。

无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：`motivation.md` 与 `design.md` M1 全部退出标准已 100% 落地并通过独立审查。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：`no spec delta`（`docs/specs/im/desktop-client.md` 与 `docs/specs/im/agents-nodes.md` 均无需变更）。
- 版本变化后保留 / 补验的判断与依据：Round 2（`3eeaeecc2..7459f7bf3`）定向补验了受影响的前端并发控制器、Node 本地管理与 Rust `local_bridge` 测试；未变更的契约生成、设备绑定 409 与 `feat-1252` 集成结论有效 `retained`；`origin/develop` 新增提交 `789376dd7` 与本单 0 文件重叠。
- 关键旅程录屏：不适用（本 unit 为纯内部契约与状态机重构，不改变任何用户可见视觉布局、页面流程或交互形态）。
- 测试资源回收结果：本单未启动常驻隔离服务，前端临时 `src/IM/frontend/dist/` 已清理核实。
- 交付范围与剩余事项：归档本 unit、推送分支 `unit/refactor-1258-runtime-state-and-contracts` 并创建指向 `develop` 的 PR；保留 `.worktrees/refactor-1258-runtime-state-and-contracts` 待 PR 合入后清理，iOS Xcode 与 Windows 原生 CI 在 PR 上自动校验。
