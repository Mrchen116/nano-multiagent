# bugfix-853: As-built Design

> 本文在实现完成后根据实际代码、diff 与已确认决定整理，描述最终落地设计（`change-fast-close` 事后补齐）。

## 实现范围

- Base: `f1958f1ff` (`origin/develop`)
- Head: `68ab0affe`（实现 commits：`d0317b92a`、`68ab0affe`）
- Included dirty files: 无（全部改动在独立 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/fix-frontend-stale-while-error` 内提交）
- 受影响模块：`src/IM/frontend/src/`（18 个页面/组件 `.tsx` 文件 + 6 个测试 `.test.tsx` 文件）

## 最终结构

### 组件与职责

采用统一的 **stale-while-error 渲染契约**（与仓内已有标杆 `nodes-page.tsx`、`agent-work-panel.tsx` 一致）：
- **阻塞错误态**：仅在首次加载尚无数据（`query.isError && data === undefined` / `!data` / `!agent` / `!usage`）时渲染 `role="alert"` 整页或整块错误态与重试按钮。
- **后台刷新失败态**：当 `data` 已存在且 `query.isError` 为真时，保持主内容区、编辑表单、弹窗与搜索框完全挂载，仅在区块上方或设备栏下方插入非阻断的 `role="status"` 提示条与重试按钮。

### 调用链与数据流

```
TanStack Query (refetchInterval / refetchOnWindowFocus / manual refetch)
  ├── 初次加载失败 (data === undefined, isError === true)
  │     └── 渲染 blocking error (role="alert") + Retry
  └── 已有缓存数据后刷新失败 (data !== undefined, isError === true)
        ├── 保持现有子树与本地 React state (draft / modal / search / focus) 挂载不变
        └── 并列展示 non-blocking stale notice (role="status") + Retry
              └── 下次轮询或点击 Retry 成功后自动清除 notice，不重置表单草稿
```

### 状态、数据与兼容性

- 无后端 API、协议、数据库或本地持久化 schema 变更；无需一次性部署迁移（无 `deployment-prompt.md`）。
- 提交安全边界保持不变：`AgentCreatePage` 在 `configurationError` 期间继续禁用提交按钮；`PersonalAgentSettings` 在 `state.isError` 期间继续由 `blocked` 阻止旧 revision 写入；`AgentProfilePage` 仍优先遵循已确认删除回执。

## 关键决策

| 决策 | 原因与约束 | 代码定位 |
|---|---|---|
| 按 `data === undefined` / `!agent` 区分首次失败与刷新失败 | TanStack Query 后台刷新失败保留旧 `data`；区分两态即可根治子编辑器被卸载的问题，且不改变冷启动报错行为 | 18 个已修改 `.tsx` 文件 |
| `NodeRuntimeSettingsSection` 设置 `refetchOnWindowFocus: false` | 该区块已有手动「刷新模型」按钮且承载多选/下拉配置草稿，切窗不应触发非预期重拉 | `src/IM/frontend/src/features/settings/nodes/node-runtime-settings-section.tsx` |
| `AgentCreatePage` 在 `capabilities` 已加载时由单一顶层 `role="status"` 提示刷新失败，子选择器不再重复接管错误态 | 避免出现 3 个重复 Retry 按钮以及在已有能力目录时把 Skills/Tools 选择器替换成报错块 | `src/IM/frontend/src/features/settings/agents/agent-create-page.tsx` |
| `ChatWorkspacePage` 侧栏 PA 入口在 `data !== undefined && isError` 时同时保留入口与重试按钮 | 侧栏普通会话列表仍过滤掉了 PA 会话 ID，直接替换入口会导致 PA 聊天完全不可达 | `src/IM/frontend/src/features/chat/chat-workspace-page.tsx` |
| 保持全局 `QueryClient` `retry: false` 不变 | 避免改变现有依赖快速失败语义的单元测试和错误提示时序，通过渲染层 stale-while-error 彻底隔离单次抖动影响 | `src/IM/frontend/src/app/providers.tsx`（未修改） |

## 失败路径、风险与回滚

- **失败路径**：若服务端持续不可用，用户可继续查看/编辑本地草稿，并在提交时由各表单既有的 mutation 错误与版本冲突校验兜底；点击提示条「重试」或等待自动轮询恢复后即可清除提示。
- **回滚**：纯前端渲染条件改动，回滚对应 commits（`d0317b92a`、`68ab0affe`）即完全恢复原状，无数据迁移残留。

## 与初始意图的差异

初版实现覆盖 16 处视图；独立代码审查进一步检出 `AgentCreatePage`（窗口聚焦重拉卸载 4 块创建配置表单）与 `ChatWorkspacePage`（5s 轮询失败导致 PA 侧栏入口消失及 `FirstUseWelcome` 闪烁），已一并修复并纳入本 unit。

## 本次审查安排（按实际实现校正）

| 审查编组 | 必须回答的问题 | 能力与所需证据 | 已有用户验收 / 证据定位与缺口 |
|---|---|---|---|
| 代码与全仓覆盖审查 | 18 处改动正确性、边界条件、全仓是否有遗漏及 spec delta 判定 | `change-code-review`（独立审查者） | 首轮审查 `f1958f1ff..d0317b92a` + 闭环复核 `d0317b92a..68ab0affe`，归集见 `review.md` |
| 真实入口与视觉验收 | 隔离真实 IM + Gateway 栈下断网/恢复保草稿与桌面/移动端布局 | 隔离 E2E + Chromium 实测截图 | 已完成 5 条真实浏览器旅程与 8 张截图验收；待用户审阅 PR #624 后合入 |

## 验证定位

- 用户验收：待用户审阅 PR #624（当前已完成代理侧真实隔离 E2E 浏览器实测与截图核验，未伪造用户本人操作）
- 自动化测试：`src/IM/frontend/src/features/stale-while-error.test.tsx`、`models-page.test.tsx`、`agent-profile-page.test.tsx`、`onboarding-page.test.tsx`、`node-runtime-settings-section.test.tsx`、`agent-create.test.tsx`
- 运行证据：隔离 E2E 实测（`scripts/e2e-up.sh` + Chromium 148 + `scripts/e2e-down.sh`）

## Canonical 文档影响

- Delta-spec：无（`no spec delta`）
- 归并目标：无
- 若无变更，原因：`docs/specs/im/agents-nodes.md` 已有列表刷新失败保旧数据、模型编辑器跨断线保留草稿、设置刷新保留草稿且不授权过期提交等既有契约条款；本次修复使剩余前端视图对齐既有契约，未引入新外部保证或协议变更。
