# Review: bugfix-1087-windows-onboarding-status-and-init-timeout

- **Verdict**: Approved
- **Reviewed HEAD**: `fa03f7275f5f873e5b0e509a06907991db3e2a9a`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, read-only subagent `df73b457-14d9-4bf4-8719-19f10bad4cdb`)

## 审查结果

| 审查维度 | 判断 | 说明 |
|---|---|---|
| 总体结论 | `pass` | Round 1 提出的 `medium` #1（`PersonalAgentDialog` 冷启动省略 `main_runtimes` 误报与无轮询）及 `low` #3（测试确定性）均已在 Round 2 完整闭环，零残余阻断项 |
| `configuration-inspector.ts` `initialize` 超时约束 | `pass` | `armDeadline(startupDeadline, 'startup_limit')` 严格受 `started + startupMs` 与更早 `input.deadlineAt`（`request_deadline`）约束；`initialize` 完成后仍保留完整 `managedWorkerMs`（Windows 30s / POSIX 7s） |
| Windows 启动静默预算与兼容性 | `pass` | `defaultStartupIdleMs(true, 30_000) = 60_000`（占 150s `startupMs` 的 40%，对齐 POSIX 7s/20s=35%），`defaultStartupIdleMs(false, 7_000) = 7_000` 不影响 POSIX；`packages/product-contracts/src/configuration-rpc.ts` 未改动，`inspection.start` 新增 `startup_idle_ms` 向后兼容 |
| `worker-models.ts` 单飞去重与竞态 | `pass` | `resolveInitialProbes()` 单飞去重且不覆盖已完成 `refresh()` 写入的 `lastProbes`；`cachedSnapshot()` 在 I/O 后二次复核 `lastProbes` 与 `hasWarmAuthCache()`，热态必命中 SWR；无外部 CLI 不误发 `onAuthChanged`，异常可重试、`custom_acp` 与 `auth_status === 'unknown'` 路径安全 |
| `model-setup.ts` 与 `main.ts` 接线 | `pass` | `main.ts` 接入 `cachedSnapshot` 且早于 `relay.start()` 注册 `onAuthChanged`；仅 `refresh_cli` 继续等待 `refresh()`，其余动作走非阻塞 `cachedSnapshot()` 并保留未传 `cachedSnapshot` 的向后兼容 |
| 前端冷启动 `main_runtimes` 处理 | `aligned` | `onboarding-page.tsx` 既有 2s 轮询自动恢复且第 2 步不再阻塞在「正在读取模型服务…」；`personal-agent-dialog.tsx` 已补充 `2000ms` 轮询与 `probingEngines` 加载态守卫，避免纯 CLI 用户误见无可用引擎 |
| 测试覆盖与文件行数 | `pass` | `model-setup-cold-status.test.ts`（250 行）、`configuration-inspection-deadlines.test.ts`（164 行）、`personal-agent.test.tsx`（285 行）均 `< 400` 行；`tsc` 构建、后端/前端定向 Vitest 与仓库契约检查全部通过 |
| `fix.md` 与架构红线 | `aligned` | 修复记录与实际 diff 完全一致，无跨包相对路径绕过、无新增 DSH private import 或导出面扩大 |

## 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/iOS | retained | src/IM/ios/Tests/AssistantCreationRecoveryTests.swift | 已核实 `src/IM/ios/NanoIM/Features/Agents/PersonalAssistantSetup.swift:273-279,492,510` 在 `.active` 态每 5 秒自动执行 `refresh()` → `readModel()`（`action: .status`），可自动轮询获取后续预热完成的 `main_runtimes`（≤5s 窗口内先展示空外部引擎列表并在下次轮询更新，与 Web `onboarding-page.tsx` 行为一致），无需改动原生代码 |

## Review Rounds

1. **Round 1 (`bab75f6559fb2a79c758429400af671ed6026f82`) — Changes Requested**:
   - Finding 1 (`medium`): `src/IM/frontend/src/features/personal-agent/personal-agent-dialog.tsx:36-45,93` 未配置 `refetchInterval`，冷启动省略 `main_runtimes` 时纯 CLI 用户会立即看到“所选电脑没有可用引擎…”且不会自动恢复 → 已在 `fa03f7275` 增加 `2000ms` 按需轮询与 `probingEngines` 守卫，并补 `personal-agent.test.tsx` 回归用例。
   - Finding 2 (`low`): `apps/node/src/worker-models.ts` 并发 `refresh()` 改 `resolved_path` 或早于 `main.ts:2436` 完成时可能触发一次幂等双广播；注入返回 `[]` 的 `probeExecutables()` 会持续预热（生产 `probeDesktopWorkers` 恒含 4 个内置项，不触发）；`onboarding-page.tsx` 无 API 模型时冷启动瞬态默认落到 `'api'` Tab（2s 轮询后自动切换）。均非阻塞，保留记录。
   - Finding 3 (`low`): `model-setup-cold-status.test.ts` 的 `refresh_cli` 未阻塞等待未完成探测且使用了固定 `setTimeout(30)`，未覆盖 `probeExecutables()` 抛错重试；`configuration-inspection-deadlines.test.ts` 的 `slow initialize` / `bounds initialize` 启动余量偏紧 → 已在 `fa03f7275` 全部加固。
2. **Round 2 (`fa03f7275f5f873e5b0e509a06907991db3e2a9a`) — Approved**:
   - Round 1 `medium` #1 与 `low` #3 全部关闭；核实 `creation/iOS` 已有 5s 自动轮询自愈（`retained`），零残余 `high` / `medium` 问题。
   - 非阻塞 `low` 注记：`model-setup-cold-status.test.ts:198` 的 `expect.poll(() => refreshDone, { timeout: 50 }).toBe(false)` 仅校验未同步完成，随后 `refreshGate.resolve(...)` 正确等待完成；后续如顺手整理可先等待 `refreshGate` 被调用一次再断言。

## 流程收口

- 开放问题：无
- 归档状态：已归档至 `docs/changes/archive/bugfix-1087-windows-onboarding-status-and-init-timeout/`
