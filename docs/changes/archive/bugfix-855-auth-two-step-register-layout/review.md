# bugfix-855: Review

## 范围与版本

- 本次问题与需求/设计位置：[fix.md](fix.md)、[design.md](design.md)
- 实际 executed_base / validated_at：`0b411d1a4f3328381ab5c8f4a7061af3324752d8` → Round 1 `391e12b96` → Closure `85f7a92d3`
- 最终 effective_base / effective_through 与保留依据：`0b411d1a4f3328381ab5c8f4a7061af3324752d8..85f7a92d3`（后续文档归档提交不触及运行代码，审查结论保持有效）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 两步注册状态机、错误回跳、429 与重发冷却隔离、OAuth 并排无障碍名称、桌面紧凑视口与中英文文案完整性 | `change-code-review` · 独立 subagent `918d073e-fc9c-42d2-be35-57403b538038`（Round 1 + Closure） | `pass` | 全量 diff 核查 + `npx tsc --noEmit` 通过 + `npx vitest run src/features/auth/ src/i18n/i18n.test.ts`（10 files / 86 tests）全过；Round 1 发现的 4 项问题在 `85f7a92d3` 全部独立关闭 |
| 桌面 Web / 移动端视觉呈现与交互流 | 用户亲自验收 + Playwright Chromium 实测截图 | `pass` | `1280×800` 下 `/login`、`/register` Step 1、Step 2（中/英）均为 564px 零滚动；`390×844` 零溢出；Desktop 紧凑模式 4 视口零溢出；用户审阅所有截图后明确确认收口 |
| Canonical spec 影响核对 | `change-code-review` · 独立 subagent `918d073e-fc9c-42d2-be35-57403b538038` | `aligned` | `no spec delta` 准确：[auth-tenancy.md](../../../../docs/specs/im/auth-tenancy.md) 未限定注册页单步/两步排布，本次未改动任何后端协议或业务规则 |

## Findings 与关闭

| ID | 位置与问题 | 严重度 | Resolution | 独立关闭依据与版本 |
|---|---|---|---|---|
| CR-1 | `register-page.tsx`：Step 1 收到 `429` 时复用 `codeCooldown` 导致提示被隐藏、存在悬空 `aria-describedby` 且可能误进 Step 2 | high | 拆出独立 `codeRateLimit`，`429` 时清空 `lastSentEmail`、无条件展示冷却提示并禁用继续按钮 | `918d073e` 独立核对 `85f7a92d3` 代码与单测 → `closed` |
| CR-2 | `register-page.tsx`：点「修改」纠正拼错邮箱时受旧邮箱 60s 冷却阻塞并闪现误导提示，且切邮箱未清空旧验证码 | medium | 按小写归一化 `lastSentEmail` 隔离 `codeCooldown`，切新邮箱允许立即发码并清空旧 `emailCode` | `918d073e` 独立核对 `85f7a92d3` 代码与单测 → `closed` |
| CR-3 | `auth-phase1-flows.test.tsx`：缺少同邮箱复用发码次数、改邮箱清码、Step 1 `429` 与 Step 2 服务端回跳回归测试 | medium | 补齐上述 4 条边界用例并验证全过 | `918d073e` 独立执行 vitest（10 files / 86 tests passed）→ `closed` |
| CR-4 | `en.json` / `zh.json`：残留未使用的 `auth.register.emailCodeHint` | low | 从双语词表移除并验证 `auth.*` 键完全对称 | `918d073e` 独立核对 `85f7a92d3` → `closed` |

当前无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：两步注册流、保留左右分栏与显示名、副标题内联邮箱与修改入口、OAuth 并排双列与无障碍标签、桌面紧凑视口零溢出全部覆盖。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对（适用时）：`no spec delta`，已由独立审查者确认 `aligned`。
- 版本变化后保留 / 补验的判断与依据：`85f7a92d3` 仅修改 `register-page.tsx` 状态机逻辑、单测与未用 i18n 键，未改动任何 CSS 或组件布局结构，前期 Playwright 渲染与紧凑视口证据继续有效；按用户明确指示顺手带上的 `apps/im-server/src/server.ts`（`keepAliveTimeout: 95000` / `headersTimeout = 100000`）仅调整 HTTP Keep-Alive 超时常数并附带 `server.test.ts` 自动化断言验证，不影响前期前端审查结论。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：所有临时 Playwright 静态服务与浏览器进程已在脚本 `finally` 中关闭；截图保存在会话 scratch 目录，未进入仓内。
- 交付范围与剩余事项：提交 PR 至 `develop`，待 CI 通过后合入并部署至 Mini 生产环境，合入后清理开发 worktree。
