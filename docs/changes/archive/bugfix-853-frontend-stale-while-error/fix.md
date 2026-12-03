# bugfix-853: 前端后台轮询与窗口聚焦刷新失败时保留已加载视图与编辑草稿

## Relations

- Related: [docs/specs/im/agents-nodes.md](../../../specs/im/agents-nodes.md), [docs/specs/im/web-chat-ux.md](../../../specs/im/web-chat-ux.md)

## 原始报告

> 体验非常差在于，我明明已经在编辑了，然后没有按任何保存，突然跳到这，哪怕真的断网的，为啥不能页面先不变呢？？？？？？？然后等2分钟自己又恢复到 [Image: image.png; ref=image_ce8dfc9c-a208-46fd-aa80-a4ccfc776a40] 。是不是有很多页面都有这种弱智逻辑，完全不符合商业软件的设计。

（附图 1：「AI 模型与 API」页面整页被替换为「暂时无法读取电脑列表。重试」；附图 2：约 2 分钟恢复后自动跳回「AI 模型与 API」服务列表页，正在编辑的未保存草稿丢失。）

## 现象 / 复现

1. 登录 Web / Desktop WebView，进入「AI 模型与 API」（`/settings/models`），点击某模型服务的「编辑」或「+ 添加服务」，输入未保存的服务名与 API Key。
2. 在不点击保存的情况下，后端 `/im/v1/onboarding` 返回 503 或出现一次瞬时断网/超时。
3. 页面在 3 秒内被整页替换为「暂时无法读取电脑列表。重试」，正在编辑的表单直接消失；网络恢复后，下一次 3 秒轮询成功，页面跳回默认服务列表页，未保存草稿永久丢失。
4. 全仓排查发现，共 18 处 Web / Desktop 前端页面与组件存在同类反模式。

## 根因

1. 全局 `QueryClient`（`src/IM/frontend/src/app/providers.tsx`）配置 `retry: false`，而多个页面开启了 3s–15s 的 `refetchInterval` 或沿用默认的 `refetchOnWindowFocus: true`。
2. TanStack Query 在已有缓存 `data` 的情况下，后台刷新只要单次失败，`isError` / `error` 即变为真值（此时 `data` 仍保留上次成功快照）。
3. 渲染层直接以 `query.isError ? <Error /> : <Content />`（或 `if (query.isError) return <Error />`）做条件分支，未区分「首次无数据加载失败（`data === undefined`）」与「已有数据时的后台刷新失败」。
4. 一旦 `isError` 置真，父级直接卸载子组件（如 `ModelsPage` 卸载 `<ModelServicesPanel>`、`AgentProfilePage` 卸载 `<AgentDetailPage>`、`OnboardingPage` 卸载整个引导卡片、`AgentCreatePage` 卸载 4 块配置表单），导致子组件内精心维护的草稿保护、离线提示与冲突比对状态全部被销毁；待网络恢复后又重新挂载全新的初始状态。

**必须保住的不变量**：
- 首次加载无缓存数据且失败时，仍展示明确的阻塞错误态与重试按钮，不得伪装成空列表或不可用。
- 已有数据时后台刷新失败，绝不卸载主视图、表单、弹窗或搜索输入，仅以非阻断 `role="status"` 提示条提供重试入口；配置提交/变更仍在刷新失败或未确认时保持受保护（如 `AgentCreatePage`、`PersonalAgentSettings` 禁用过期提交）。
- 权限撤销、已删除确认等显式终态（如 `AgentProfilePage` 删除回执）保持既有语义。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与全仓覆盖审查 | 18 处修复是否严格遵守 stale-while-error 不变量、不破坏冷加载报错/权限/提交保护、无同类高危遗漏、无需新增 canonical spec delta | `change-code-review`（独立审查者） | 审查 `f1958f1ff..d0317b92a` 与闭环补丁 `d0317b92a..68ab0affe` |
| 真实入口与视觉交互验收 | 真实隔离 IM + Gateway 栈与真实 Chromium 浏览器下，编辑态断网/503 轮询失败与恢复是否保草稿、提示条排版在桌面/移动端是否协调 | `frontend-experience-review` / 隔离 E2E 实测 | `scripts/e2e-up.sh` + Chromium 实测 5 条旅程与 8 张实拍截图 + `scripts/e2e-down.sh` 回收验证 |

## 修复

提交：`d0317b92a`（16 处页面/组件修复 + 回归测试）、`68ab0affe`（关闭独立审查发现的 `AgentCreatePage` 与 `ChatWorkspacePage` 2 项遗漏 + 回归测试）。

- **P0 — 编辑态保草稿（5 处）**：`models-page.tsx`、`agent-profile-page.tsx`、`onboarding-page.tsx`、`node-runtime-settings-section.tsx`、`agent-create-page.tsx`。
- **P1 — 高频轮询视图保内容（8 处）**：`task-focus-desk.tsx`、`group-task-panel.tsx`、`message-task-cards.tsx`、`agents-list-page.tsx`、`people-directory-page.tsx`、`agent-activity-popover.tsx`、`desktop-node-onboarding-banner.tsx`、`chat-workspace-page.tsx`（PA 侧栏入口与 `FirstUseWelcome`）。
- **P2 — 次级设置区块保内容（5 处）**：`personal-agent-settings.tsx`、`agent-event-sources-panel.tsx`（含最近事件展开区）、`attachment-capacity-panel.tsx`、`node-details.tsx`、`node-connect-guide.tsx`。

Platform-Parity-Exempt: Shared Web/Desktop React TanStack Query stale-while-error rendering fix; iOS native Swift and Node daemon do not use TanStack Query.

## 验证

- **真实隔离 E2E 浏览器实测**（`scripts/e2e-up.sh` 隔离 IM + 真实 Gateway 节点 + Chromium 148）：
  - `/settings/models`（桌面 1280×800 & 移动 390×844）：进入 `Edit anthropic` 输入 `E2E-Unsaved-Service-Draft` 与 `sk-e2e-unsaved-secret` → 拦截 `/im/v1/onboarding` 返回 503 并等待真实 3s 轮询触发 → 编辑表单保持挂载、输入完整保留、显示非阻断紫色提示条且无整页报错；恢复接口后下一次 3s 轮询自动清除提示条且编辑器仍停留在原草稿。
  - `/settings/agents` 与 `/settings/agents/e2e-peer`：列表页与详情编辑页在 `/im/v1/contacts` 真实 3s 轮询返回 503 时保持列表与 `E2E-Unsaved-Agent-Name` 未保存草稿不卸载。
  - `/people`：搜索框输入 `nano`，`/im/v1/contacts` 5s 轮询返回 503 时搜索词与成员目录保持挂载并显示非阻断提示条。
  - `/tasks`：`/im/v1/task-graphs/focus` 3s 轮询返回 503 时任务聚焦台保持挂载，仅顶部展示 `.tasks-notice[role="status"]`。
  - `/settings/nodes` 电脑详情抽屉：勾选 `Codex CLI` 后触发 `window` focus，未触发 `capabilities` 重拉且勾选状态保持。
  - 实测结束后执行 `scripts/e2e-down.sh` 回收，核实进程停止、端口 `58685` 释放、临时目录已删除。
- **自动化检查**：
  - `npx tsc -b` 通过（0 errors）。
  - `npx vite build` 通过（2708 modules）。
  - Vitest 回归套件：全量 152 文件 / 1488 条用例通过；补丁 `68ab0affe` 后定向运行 `agent-create*.test.tsx`、`stale-while-error.test.tsx`、`personal-agent.test.tsx`、`chat-public-visitor.test.tsx` 全部通过。
  - `./scripts/docs-check` 与 `scripts/check_platform_parity.py` 通过。
