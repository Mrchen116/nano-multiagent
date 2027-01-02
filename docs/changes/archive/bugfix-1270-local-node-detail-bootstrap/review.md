# bugfix-1270 节点详情页自定义 ACP 行延迟出现修复审查

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`upstream/develop`（`e3c0bf186b`）；审查后依次为带上 develop CI 修复 `d7e56dae43` 的 rebase、以及 develop 合入 `feat-1264-change-unit-id-registry` 启用全局唯一编号登记后由 `bugfix-1264` 改号为 `bugfix-1270` 并基于 `db08dd3110` 重放（内容与审查时一致；审查时提交为 `b2fa0b34be`，重放后修复提交为 `8369645d00`）；随后维护者在 PR #1071 review 指出阻塞级取消竞态，修复提交 `13a6eb4758`（`use-desktop-local-detail-upgrade.ts` 等）经 `reviewer1264` delta 复审 `Approved`
- validated_at：`13a6eb4758`（独立审查者 `reviewer1264` 全量审查提出 1 个 warning 与 3 个 suggestion，修复并提交后完成 closure 复审；维护者 review 竞态修复后再经 delta 复审 `Approved`；审查时提交 `b2fa0b34be`）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 详情页进入时是否一定发一次 detail 请求（fresh 缓存、stale 缓存、后台 status 轮询在飞、空缓存/直接打开、非 managed、升级失败重试）且无重复/死循环；`inspectRequestHasDetail` 在 status/detail 请求、`mergeDesktopLocalInspect` 与各 `setQueryData` 注入路径的语义；是否保持 perf-1223 轻量轮询约定；新用例修前失败修后通过；fix.md 与实现一致 | `change-code-review` / 独立只读 subagent `reviewer1264`（full @ 审查时提交 `b2fa0b34be` 前的工作区、closure @ `b2fa0b34be`；本文档 `8369645d00` 为等价内容改号重放后的提交） | `pass` | 首轮结论 `Issues Found`（无 blocking）：1 个 warning（React StrictMode dev 下 effect 二次 setup 重复发 detail，共 3 次请求）与 3 个 suggestion（边界单测缺口、fix.md 内置引擎行数措辞、`inspectRequestHasDetail` 无参语义说明）。修复后 closure 复审 `Approved`：无残留 blocking/warning；复跑 3 个测试文件 18 passed、前端 `tsc -b`（5.9.3）EXIT=0、`use-desktop-local-node.ts` 800 行。 |
| 维护者 PR #1071 review 指出的取消竞态修复（`13a6eb4758`）：取消/过期检测不读 `signal` 的 token+fetchStatus 方案是否可靠（cancelQueries revert、被新 fetch 取代、StrictMode、scope 切换、unmount）；`notifyCancelledDetailFetch` 是否可能无限重试/重复 full；`requestedRef` 是否绑定已确认写入的 detail 快照；422 竞态回归用例修前失败修后通过；StrictMode 用例保持 | `change-code-review` / 独立只读 subagent `reviewer1264`（delta @ `13a6eb4758`） | `pass` | 结论 `Approved`（无 blocking/warning）：核对 TanStack v5 源码确认 cancelQueries revert→fetchStatus idle、invalidate/refetch cancelRefetch→token 递增均判 stale；不读 signal 使 `abortSignalConsumed=false`，StrictMode 不再误取消在飞请求；连续取消/卸载/并发轮询均收敛到一次有效 detail，无死循环；隔离副本回退 queryFn 到 `1ab8bdbb1e` 时新 422 用例失败（ACP 行找不到），修复后 8 passed、3 文件 19 passed、8 文件回归 87 passed、`tsc -b` EXIT=0、`use-desktop-local-node.ts` 800 行、source size 阻断 0。非阻断建议：归档文档同步本轮修复（已补齐）。 |

## Findings 与关闭

- **Warning 1（已关闭）**：`useEffect` setup 在 React StrictMode dev 下连续执行两次且闭包内 `detailUpgradeNeeded` 仍为 true，第二次 `refetch()` 以 `cancelRefetch: true` 取消第一次并重发 detail 请求（隔离副本实测 3 次请求）。修复：effect 内复查 `detailUpgradeRequestedRef.current`（`if (!detailUpgradeNeeded || detailUpgradeRequestedRef.current) return;`）；新增 `<StrictMode>` 回归用例（断言 1 次 status + 1 次 detail，250ms 后仍为 2 次），`b2fa0b34be`。
- **Suggestion 1（已关闭）**：补边界单测——新增 `shouldUpgradeStatusSnapshotToDetail` 直接单测（managed_online/managed_stopped、unbound/takeover_available/foreign_owner、flag undefined/true/false、workers/browser 组合），并抽取 `mockDetailFlowFetch` 共用，`b2fa0b34be`。
- **Suggestion 2（已关闭）**：fix.md 现象/根因中「5 个内置引擎行（含 CodeAgent CLI）」与公开仓库 `builtinWorkerRuntimes = ['dsh','codex','claude','antigravity']` 不符，已改为 4 个内置引擎行，`CodeAgent` 为自定义 ACP 行，`b2fa0b34be`。
- **Suggestion 3（已确认，无需改动）**：无参 `inspectDesktopLocalNode()`（`model-proxy-dialog.tsx`，独立 query key、只读字段）会被标 `inspectRequestHasDetail: false`，该字段语义为「本次调用是否显式请求 detail」；详情页升级判定另有 `workers/browser` 字段兜底且不共用缓存 key，无功能影响，已在 fix.md 记录。
- **维护者 review（阻塞级竞态，已关闭）**：PR #1071 review 指出 early full inspect 被保存路径 `cancelQueries` 取消后，迟到响应仍推进 `nextFetchModeRef="poll"` 且升级机会已被一次性 ref 消耗，显式 422 拒绝分支下详情页后续只做 status-only 轮询、ACP 行不恢复。修复（`13a6eb4758`）：`detailUpgrade` 控制器改为 token + `fetchStatus` 检测取消/过期，过期响应不推进 fetch mode 并在 full 过期时通知补发一次 detail；`requestedRef` 绑定已确认写入的 detail 快照（成功后重置）；新增维护者场景回归用例（挂起 full → PUT 422 → 放行迟到响应 → 补发 full、ACP 恢复、后续 status-only）。独立审查 delta 复审 `Approved`。
- **（非阻断 suggestion，已采纳）** 归档文档同步本轮修复：fix.md 增补第三轮说明与新增文件/用例/验证数据，review.md 更新 validated_at 与本行记录。
- 当前存活 Findings：无。

## 流程收口

- 重要目标和关键修复覆盖：从节点列表进入本机节点详情页时，若缓存仍是新鲜的 status-only 快照，详情页 mount 立即补发一次 detail 请求（`include_workers=true`、`include_browser=true`），自定义 ACP 引擎行与 Chrome 配对卡片、内置引擎探测详情立即出现，不再等待 10s 后台轮询；后台轮询仍保持轻量 status-only 并用 `mergeDesktopLocalInspect` 保留已加载的 workers/browser。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：no spec delta
- 多端说明：`Platform-Parity-Exempt`（仅修改共享前端中 Desktop 本机节点 inspect 的缓存标记与详情页升级逻辑及其单测，不改共享契约、IM 服务端或原生协议；Desktop macOS/Windows 共用同一前端代码，Web/iOS 无该 Desktop 本机节点 inspect 详情页）。
- 测试资源回收结果：仅使用本机前端依赖与独立 venv 验证，无后台进程或临时文件残留；隔离实验副本由审查者在仓库外创建并已清理。
- 交付范围与剩余事项：分支 `unit/bugfix-1270-local-node-detail-bootstrap` 的变更单元归档于 `docs/changes/archive/bugfix-1270-local-node-detail-bootstrap/` 并在 `docs/changes/ids/1270.md` 登记，PR 目标 `develop`，等待远端 CI 与维护者对第三轮修复复审（原 PR #1065 使用 `bugfix-1264`，因 develop 新合并的 `feat-1264-change-unit-id-registry` 已登记编号 1264 而改号为 `bugfix-1270` 重开 PR，旧 PR 已关闭）。限制：未在真机 Desktop 窗口录屏复现；证据为生产默认 `staleTime: 5s` 的「列表 → 详情」点击单测、422 取消竞态回归、StrictMode 单次请求用例、helper 单测（修前失败、修后通过）与全量前端单测/构建/文档门禁（全量 322 文件 2751 用例全部通过）。
