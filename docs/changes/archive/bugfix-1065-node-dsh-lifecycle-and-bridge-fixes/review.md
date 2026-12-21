# Review: bugfix-1065-node-dsh-lifecycle-and-bridge-fixes

- **Verdict**: Approved
- **validated_at**: `f332e42c12739123f924dbad3f58e18e8d0675f6`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, read-only subagent)
- **Open Questions**: None (closed)

## Verdict Summary

| 审查维度 | Verdict | 说明 |
|---|---|---|
| 总体结论 (`Verdict`) | `pass` | 4 项首轮 Findings 与可选加固项均已闭合，无残余阻断/高危问题 |
| 需求与根因覆盖 | `aligned` | `fix.md` 所列 7 项缺陷的根因、边界与异常路径全部覆盖 |
| 并发与状态机安全 | `pass` | `RuntimeSupervisor.suspend()` / `start()` / `shutdown()` 与 `reclaimDormantOrdinaryIfEmpty()` 并发及失败归属均已闭合 |
| 凭据与桥接安全 | `pass` | `nano-local-proxy` 占位凭据与遗留内联 `api_key` 保护完整，`dormant` 分区导入跳过 `runtime.start()` |
| 巡检与进程锁修复 | `pass` | `ConfigurationInspector` spawn 无 PID 清理与 `lifecycle.ts` Windows 探测失败保守降级均已闭合 |
| 契约与 Spec Delta | `no spec delta` | 纯内部缺陷修复，不改变公开产品契约或 `docs/specs/` |
| 回归测试充分性 | `pass` | 7 项修复及关键失败/并发分支均有针对性回归测试覆盖（89 vitest + 16 contract） |

## Review Rounds

1. **Round 1 (`45a9428e2`) — Changes Requested**:
   - Finding 1 (`high`): `RuntimeSupervisor.suspend()` 在 `finally` 中无条件复位 `client`/`stopping`，且 `reclaimDormantOrdinaryIfEmpty()` 吞错后仍标 `dormant` → 已修复并补回归测试。
   - Finding 2 (`high`): `stopOwned()` 未排空 `this.starting`、`start()` 单次 `if (this.suspending)` 及 `reclaimDormantOrdinaryIfEmpty()` 未循环等待 `starting` → 已修复并补并发回归测试。
   - Finding 3 (`medium`): `mergeImportedSoloModels` 未保护目标 Team 遗留内联 `matched.api_key` → 已修复并补回归测试。
   - Finding 4 (`medium`) & 可选建议：补齐 `lifecycle.ts` 锁探测失败与 `null` JSON 保护及 `createDaemonModelImporter` 休眠跳过回归测试 → 已全部补齐。
2. **Round 2 (`f332e42c1`) — Approved**:
   - 全部 4 项 Findings 与可选加固项闭合，无阻断/高危问题。
