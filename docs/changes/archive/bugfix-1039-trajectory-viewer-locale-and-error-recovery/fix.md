# bugfix-1039-trajectory-viewer-locale-and-error-recovery: 原生轨迹视图中英文跟随与 iframe 加载异常恢复修复

## Relations

- Related: feat-589, feat-1029

## 原始报告

客户端与轨迹查看器专项审计发现原生轨迹视图三项用户体验缺陷（`TRAJ-2`）：

1. **轨迹 iframe 语言硬编码为 `'zh'`**：当用户将 Crewden 界面切换为英文（`en`）时，`agent-trajectory.tsx:134` 在 `nano-trajectory-init` 消息中仍固定传入 `language: 'zh'`，宿主层状态栏、返回按钮与无支持引擎提示也固定输出中文文案，导致英文界面下原生轨迹工具栏、页签、表头与状态条仍显示中文。
2. **iframe 静态资源加载失败或握手超时后永久卡在 `'loading'`**：当 `/im/trajectory-viewer/` 因瞬时断网或网关 `502` 未能成功加载执行 `boot.js`（未发出 `nano-trajectory-ready`）时，宿主层 `TrajectoryFrame` 无 `onError` 与握手超时兜底，`state` 永远停留在 `'loading'`（`"正在连接节点并读取原生轨迹…"`），隐藏了「重新读取」重试按钮并展示空白框。
3. **`boot.jsx` 末尾无条件发送 `status('ready')` 覆盖初始中断态**：`packages/dsh-trajectory-viewer/src/boot.jsx:200` 在 `start()` 结束时无条件调用 `status('ready')`，若 `retainedSession.getSnapshot().openState` 在初始绑定完成时已处于 `'error'`（且后续无新的订阅变更事件），初始中断提示会被立即覆盖成“已连接 · 实时更新”。

## 现象 / 复现

1. 在 `i18n.language = 'en'` 下渲染 `<AgentTrajectory />`，`postMessage` 发出的 `nano-trajectory-init` 中 `language` 仍为 `'zh'`，顶部状态栏显示中文 `"正在连接节点并读取原生轨迹…"`。
2. WebSocket 正常建立，但 iframe 静态脚本未返回 `nano-trajectory-ready` 或触发 `<iframe onError>` 时，界面一直停留在加载文案，不出现 `重新读取` / `Reload` 按钮。
3. `boot.jsx` 在 `retainedSession.getSnapshot().openState === 'error'` 的初始快照下仍末尾执行 `status('ready')`。

## 根因

1. `packages/dsh-trajectory-viewer/src/config-forms.ts` 与 `packages/trajectory-ui` 本身已支持 `'zh' | 'en'` 语言配置，但宿主组件 `agent-trajectory.tsx` 未订阅 `useTranslation()` 动态传入当前语言，也未对宿主自身的连接状态、面包屑与重试按钮做双语映射。
   - **原始设计意图与不变量**：宿主负责鉴权、生命周期、语言上下文透传及失败重试，沙箱 iframe 保持零凭据不透明隔离；修复必须保持 `window-bridge` 消息契约与零凭据边界完全不变，并在中文环境下保持既有文案兼容。
2. `TrajectoryFrame` 仅处理了 `prepare` HTTP 异常与 WebSocket `onclose`/`onerror`，假定同源静态 iframe 必定执行 `boot.js` 并发送 `nano-trajectory-ready`，忽略了静态资源加载失败或返回错误 HTML 页导致永不握手的边界。
   - **不变量**：一旦 `nano-trajectory-ready` 正常到达，或 WebSocket / `prepare` 先行报错进入重试/错误流，必须立即清理 iframe 握手定时器，绝不覆盖真实连接错误码（如 `1013` 自动重试或 `1008` 撤权清理）。
3. `boot.jsx` 在 `await reference.ready` 之后才注册 `retainedSession.subscribe(...)`，并在 `start()` 末尾直接假设会话处于 `'open'` 而发送 `status('ready')`，未检查当前 `retainedSession.getSnapshot().openState`。

## 多端说明

Platform-Parity-Exempt: Web/Desktop DSH trajectory iframe locale forwarding and load/openState recovery; native iOS does not embed the DSH trajectory iframe.

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| UI 代码与回归审查（`pr-reviewer-ui`） | 英文/中文语言是否正确透传至 `nano-trajectory-init` 且宿主状态与控制按钮同步双语化；iframe `onError` 与握手超时是否安全切入 `'error'` 展示重试入口且在正常握手或连接先行关闭时清理定时器；`boot.jsx` 是否在初始 `openState === 'error'` 时发出 `'interrupted'` 而非 `'ready'`；`window-bridge` 静态契约盘点是否保持零偏差 | `change-code-review` | `git diff origin/develop...HEAD`、`pnpm --filter @nano/dsh-trajectory-viewer build`、`vitest run src/features/settings/agents/agent-trajectory.test.tsx`、`window-bridge-inventory.test.ts` 与 `tsc -b` |

**关键旅程录屏**: 不录：本单修复轨迹 iframe 语言参数透传、静态加载超时重试状态机与初始错误快照守卫，由构建校验与组件状态机回归单测精确覆盖。

## 修复

- 在 `src/IM/frontend/src/features/settings/agents/agent-trajectory.tsx`：
  - 接入 `useTranslation()`，将 `viewerLanguage`（`'zh' | 'en'`）传入 `nano-trajectory-init`，并对宿主加载/就绪/中断/错误状态提示、重试与返回按钮、嵌套面包屑及外部引擎不支持提示提供完整中英双语文案（切换语言时保留阅读位置书签平滑重建 iframe）；
  - 为 `<iframe>` 增加原生 `error` 事件监听与 `IFRAME_HANDSHAKE_TIMEOUT_MS`（`10s`）握手超时保护：若静态资源失败或超时未收到 `nano-trajectory-ready`，主动关闭悬挂连接、切换 `state` 至 `'error'` 以显示重试按钮，且在收到 `nano-trajectory-ready` 或连接先行报错/卸载时立即取消定时器与监听。
- 在 `packages/dsh-trajectory-viewer/src/boot.jsx`：
  - 根据 `init.language === 'en'` 同步本地化沙箱侧回退提示文案；
  - 在 `start()` 末尾检查 `retainedSession.getSnapshot().openState`，若初始即为 `'error'` 则发送 `status('interrupted', ...)`，仅在非 `'error'` 时发送 `status('ready')`。
- 在 `src/IM/frontend/src/features/settings/agents/agent-trajectory.test.tsx` 新增英文 locale 透传与双语状态断言、iframe 超时与 `onError` 重试恢复、以及 `boot.jsx` 初始 `openState === 'error'` 守卫回归测试。

## 验证

- `pnpm --filter @nano/trajectory-ui build && pnpm --filter @nano/dsh-trajectory-viewer build` 通过。
- `pnpm --dir src/IM/frontend exec vitest run src/features/settings/agents/agent-trajectory.test.tsx` 通过。
- `pnpm exec vitest run apps/im-server/tests/window-bridge-inventory.test.ts` 通过。
- `pnpm --dir src/IM/frontend typecheck`（`tsc -b`）通过。
- `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1039-trajectory-viewer-locale-and-error-recovery` 通过。
