# Review: refactor-1019-resident-capability-catalog

## 范围与版本

- **Change Unit**: `refactor-1019-resident-capability-catalog`
- **分支**: `unit/refactor-1019-resident-capability-catalog`（基线 `origin/develop` @ `27b707d9b`）
- **Reviewed HEAD**: `30440e257487cbbd01c335f7f6d9e33648026788`
- **validated_at**: `30440e257487cbbd01c335f7f6d9e33648026788`
- **整体结论**: `Approved`

---

## 独立审查结果

| 审查项 | 能力 / 角色 | 判断 | 关键证据 |
|---|---|---|---|
| G1 代码、安全边界与契约审查（Round 2） | `change-code-review`（独立只读审查子代理） | `Approved` | Round 1 的 4 项阻塞发现与 3 项非阻塞观察均已关闭，验证 `30440e257` 全部通过 |
| Delta-Spec 对齐校对 | `change-code-review` | `aligned` | `specs/gateway/agent-capabilities.md` 已与最终实现完全一致并合并至 `docs/specs/gateway/agent-capabilities.md` |
| G2 真实隔离栈产品旅程与性能对比验收 | `product-journey-review`（真实 `./scripts/e2e-up.sh` + 真实浏览器 + `gateway.log` / `.im.log`） | `Passed` | 常规能力目录读取与保存全程零子进程（Node `87–206 ms`，IM `93–248 ms`），停用助手可读（`166 ms`），依赖拦截与显式提示词预览正常，临时 E2E 栈已完整清理 |
| 自动化测试与契约校验 | Vitest / Pytest / `pnpm build` / `docs_check` / `check_platform_parity` | `Passed` | `resident-catalog.test.ts`（11 组逐字段等价 + 隔离/并发采样全绿）、`resident-catalog-and-swr.test.ts`（3/3）、`configuration-inspector.test.ts`（13/13）、`configuration-inspection-deadlines.test.ts`（11/11）、`configuration-inspection-prewarm.test.ts`（3/3）、`bugfix-994-settings-save-isolation.test.ts`（7/7）、`capabilities.test.ts`（7/7）、`fresh-workspace-catalog.test.ts`（3/3）、`workspace-tools.test.ts`（1/1）、`apps/node`（17/17）、`apps/im-server`（71/71）、`tests/contract/`（22/22）、`check:client-contracts`、`docs_check.py`、`check_platform_parity.py` 全部通过 |

---

## 真实隔离栈性能对比（Before vs After）

同机隔离栈（`./scripts/e2e-up.sh`，`e2e-global` 干净工作区、`e2e-peer` 含 `.env.example`、`e2e` 直接访问 `?view=abilities`、`e2e` 能力保存与显式预览提示词）：

| 场景 | 优化前基线（`develop`） | 优化后（`refactor-1019`） | 对比与说明 |
|---|---|---|---|
| `e2e-global` 首次打开能力页（干净工作区，IM 缓存未命中） | Node `1,834 ms` / IM `1,839 ms` / 浏览器 Tab→Ready `1,525 ms`（总 `2,232 ms`） | Node **`116 ms`** / IM **`123 ms`** / 浏览器 Tab→Ready **`729 ms`**（与 0 请求本地缓存命中 `700 ms` 持平） | Node/IM 提速 **15.0×**（**-1,716 ms**），**0 子进程** |
| `e2e-peer` 首次打开能力页（含 `.env.example`，IM 缓存未命中） | Node `3,656 ms` / IM `3,660 ms` / 浏览器 Tab→Ready `3,346 ms`（总 `3,929 ms`） | Node **`206 ms`** / IM **`248 ms`** / 浏览器 Tab→Ready **`684 ms`** | Node/IM 提速 **14.8×**（**-3,412 ms**），**0 子进程** |
| `e2e` 直达 `?view=abilities`（IM 缓存未命中） | Node `1,769 ms` / IM `1,775 ms` / 浏览器 `1,970 ms` | Node **`112 ms`** / IM **`124 ms`** / 浏览器 **`813 ms`**（刷新 **`223 ms`**） | Node/IM 提速 **14.3×**（**-1,651 ms**），**0 子进程** |
| `e2e` 能力开关保存（`PATCH` → `configuration.prepare`） | 约 `1,800–3,600 ms`（需起子进程） | Node **`100–156 ms`**（`validation_only: true`） | **0 子进程**，双向依赖拦截与落盘一致 |
| 停用 `e2e-peer` 后查看能力页 | 需走检视链路 | 浏览器 **`166 ms`**（5 Features / 84 Skills / 42/48 Tools 完整可读） | 停用助手可读性不降级 |
| 显式点击「预览系统提示词」 | 按需隔离检视器 | 按需隔离检视器成功返回 `16,861` 字符完整提示词，成功路径异步 `cleanup.done` 仅延迟 `40–47 ms` | 精确完整提示词预览能力 100% 保留 |

---

## 问题与关闭记录（G1 Round 1 → Round 2）

| # | 问题 | 状态 | 修复依据 |
|---|---|---|---|
| 1 | `ToolSelection.withToolChangeSuppressed` 并发多键采样下保存/恢复布尔 `changing` 可能导致永久关闭 `tools/change` 刷新 | `closed` | `packages/dsh-integration/src/capabilities.ts` 改为独立 `suppressCount` 引用计数，与 `changing` 共同守卫 `tools/change` |
| 2 | `buildResidentTools` 未将 live 工作区挂载与声明式扩展按 `(agentId, canonicalAgentHome)` / `(agentId, manifestPath)` 隔离 | `closed` | `workspace-tools.ts` / `agent-config.ts` / `resident-catalog.ts` 拆分两类只读访问器并精确按资格字段按需合并 |
| 3 | `ConfigurationInspector.inspectCandidate` 等待释放槽位或 `pendingReleases` 后缺少 `generation`/`abort`/容量复检 | `closed` | `packages/dsh-integration/src/configuration-inspector.ts` 捕获入口 `generation`、引入 `awaitPendingWithAbort` 并在循环中复检状态 |
| 4 | 缺少 `globalPluginTools` 跨 Agent 隔离、live 声明式扩展等价与移除防泄漏、`preview` 隔离目录与并发多键采样无污染单测 | `closed` | `packages/dsh-integration/tests/resident-catalog.test.ts` 补齐端到端回归测试并通过 |

---

## 流程收口

- **开放问题**: `无`
- **存活阻塞项**: `0`
- **Spec 合并**: 已将 `specs/gateway/agent-capabilities.md` 合并至 `docs/specs/gateway/agent-capabilities.md`（`> 对齐: refactor-1019`）
- **归档状态**: 已归档至 `docs/changes/archive/refactor-1019-resident-capability-catalog/`
