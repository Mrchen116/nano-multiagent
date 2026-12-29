# bugfix-1249: 桌面左侧栏「创建个人助手」按钮样式缺失与 `.im-settings-action` 作用域割裂

## Relations

- Related: feat-1216

## 原始报告

> 为什么「创建个人助手」按钮这么丑（已有 Bug，来自 feat-1216）
>
> 这是桌面左侧边栏里的 CSS 作用域漏配导致的，不是本次改坏的（引入于 feat-1216/M2 提交 591d52bfa，develop 上原本如此）：
>
> 按钮在 personal-agent-entry.tsx 使用了 className="im-settings-action agents-pa-create-btn"。
> 按钮的内边距、字号、最小高度、圆角只写在 .im-agent-settings :is(.im-btn, .im-settings-action) 下（agent-settings.css）：padding: 5px 11px; min-height: 32px; font-size: 13px;。
> 但在桌面左侧导航栏（agents-rail-desktop.tsx）里，外层容器类是 .im-agent-settings-rail，没有 .im-agent-settings；而 .agents-pa-create-btn（agent-settings.css）只写了紫底白字，没补 padding / min-height / font-size / line-height。
> 结果 Tailwind Preflight 把 <button> 的 padding 清成 0，字号又继承了正文的 16px，文字就死死贴在紫色边框上，看着像个没样式的紫色药丸。
>
> 帮我分析下这个问题
>
> 治本解决。推进到pr提交，并给我截图对比修复前后效果

（附原始问题截图：桌面左侧边栏「我的」标签下，「尚未创建个人助手」虚线卡片内的紫色「创建个人助手」按钮文字紧贴紫色边框，无内边距、字号过大。）

## 现象 / 复现

1. 在 Web 或 Desktop（macOS / Windows）客户端进入任意助手的详情页、资料页或新建助手页（宽屏 `lg` 布局下左侧显示桌面导航栏 `AgentsRailDesktop`），且当前账号尚未创建个人助手（或已删除个人助手处于空态）。
2. 在左侧栏「我的」视图中可见「尚未创建个人助手」引导卡片（`.agents-pa-section.agents-pa-create-card`），其内「创建个人助手」按钮（`.im-settings-action.agents-pa-create-btn`）呈现为：
   - `padding: 0`（被 Tailwind Preflight 清零），文字死贴紫色边框；
   - `font-size: 16px`（继承正文默认字号），未命中 `13px / 550 / line-height: 20px / min-height: 32px`；
   - 圆角 `6px` 并非来自按钮自身样式，而是意外命中了为列表行 `<AgentRow>` 编写的 `.im-agent-settings-rail .agents-pa-section > button { border-radius: 6px; outline: none; }`，同时导致键盘 `:focus-visible` 轮廓被 `outline: none` 吞掉。
3. 对比 `/settings/agents` 目录页（`AgentsListPage`，外层有 `.im-agent-settings`）：同一 `<PersonalAgentEntry>` 组件在该页面下按钮样式正常。

## 根因

1. **引入提交**：`591d52bfa`（`feat-1216/M2`）在 `src/IM/frontend/src/features/settings/agents/personal-agent-entry.tsx` 新增空态引导卡片及 `.im-settings-action.agents-pa-create-btn` 按钮，并在 `src/IM/frontend/src/features/settings/agents/agent-settings.css` 定义了 `.agents-pa-create-card` 与 `.agents-pa-create-btn`。
2. **原始设计意图与必须保住的不变量**（追溯 `docs/changes/archive/feat-1216-agent-deletion-ux-and-pa-deletion/`）：
   - `feat-1216` 的目标是当用户未创建或已删除个人助手时，在助手目录（覆盖目录页 `AgentsListPage` 与桌面侧栏 `AgentsRailDesktop` 共用的 `<AgentDirectory>` → `<PersonalAgentEntry>`）提供清晰可见的「创建个人助手」恢复入口，点击直接复用 `PersonalAgentDialog`。
   - 必须保住的不变量：
     - `.im-settings-action` 在助手设置目录页、详情/新建页、桌面侧栏（`.im-agent-settings-rail`）以及未来可能的弹窗/独立容器中均保持自洽的按钮盒模型、排版、主色变体与键盘焦点态；
     - 不破坏 `.im-agent-settings` 内已有 `.im-btn` 收窄覆写与移动端（`@media (max-width: 767px)`）`min-height: 40px` 触控高度；
     - 不破坏 `agent-create.css`（`.im-agent-create .im-create-actions .im-settings-action`）、`agent-details.css`（`.agent-home ... .im-settings-action`）等更高优先级特化样式；
     - 桌面侧栏中已绑定 PA 的列表行 `<AgentRow>`（`.im-agent-settings-rail .agents-pa-section > button`）圆角与行交互保持原样，且不再误伤创建引导卡片 CTA 按钮的 `outline` 与焦点环。
3. **为什么这类错能进来（结构性根因）**：
   - `agent-settings.css` 中 `.im-settings-action` 被“半作用域化”拆裂成两段：第 16–18 行的 `border` / `background` / `color` / `cursor` / `:hover` / `:disabled` 是全局裸类，但第 15 行的全部盒模型与排版属性却为了顺带覆写 `.im-btn` 而写成了 `.im-agent-settings :is(.im-btn, .im-settings-action)`；第 14 行 `:focus-visible` 与第 19 行 `.im-settings-action-primary` 也仅挂在 `.im-agent-settings` 下。`.im-btn` 离开 `.im-agent-settings` 后有 `global.css` 兜底，但 `.im-settings-action` 离开 `.im-agent-settings` 就变成“有颜色没尺寸”的半成品。
   - `.agents-pa-section` 一类两用（既包裹助手列表行 `<AgentRow>`，又复用于引导卡片 `.agents-pa-create-card`），导致第 159 行 `.im-agent-settings-rail .agents-pa-section > button { border-radius: 6px; outline: none; }` 误伤了卡片内主操作按钮。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与前端体验审查 | 1. `.im-settings-action` 盒模型/排版/主色/焦点态是否已彻底脱离 `.im-agent-settings` 依赖实现自洽，且未回归现有设置页/新建页/详情页/移动端按钮样式？<br>2. L159 选择器收窄后，桌面侧栏 PA 空态 CTA 与已绑定 PA 列表行是否互不误伤？<br>3. 桌面左侧栏修复前后真实浏览器渲染截图是否视觉协调、文字留白正常、焦点态清晰？ | `change-code-review` + `frontend-experience-review` | 独立审查者核对最终 diff、前端单测/样式回归测试，并亲自查看修复前后真实 Chromium 渲染截图（桌面左侧栏 + 列表页对比）与原始计算样式证据。 |

**关键旅程录屏**: 不录：本次仅修复静态按钮 CSS 作用域与焦点环样式缺陷，不涉及多步流程、加载过渡或跨页面状态流转；改以真实 Chromium 修复前后同视图截图及计算样式对照作为视觉验收证据。

## 修复

- 提交：
  - `6d2397a2f`（`fix(bugfix-1249/M1-fix): make .im-settings-action self-contained and fix desktop rail PA CTA focus ring`）
  - `ed4d1cd00`（`fix(bugfix-1249): make .desktop-proxy-inline-btn self-contained and add CSS scope contract guard`）
  - `ccb53c309`（`fix(bugfix-1249): harden CSS scope contract guard and make .im-feature-checkbox self-contained`）
- 修改文件：
  - `src/IM/frontend/src/features/settings/agents/agent-settings.css`：
    1. 将 `.im-settings-action` 的盒模型与排版样式（`display: inline-flex`、`min-height: 32px`、`padding: 5px 11px`、`border-radius: 6px`、`font-size: 13px`、`font-weight: 550`、`line-height: 20px`、`white-space: nowrap`）提升至 `.im-settings-action` 顶层规则自身，脱离 `.im-agent-settings` 祖先依赖，同时保留 `.im-agent-settings .im-btn` 对全局 `.im-btn` 的局部收窄覆写，并同步更新 `@media (max-width: 767px)` 移动端 `min-height: 40px` 规则；
    2. 补齐 `.im-settings-action:focus-visible` 与 `:is(.im-agent-settings, .im-agent-settings-rail) :is(button, a, summary):focus-visible` 键盘焦点环；
    3. 将主色变体改为 `.im-settings-action.im-settings-action-primary` 并补齐 `:hover:not(:disabled)` 悬停色，同步在 `.agents-pa-create-btn:hover:not(:disabled)` 补齐 `border-color: var(--im-accent-2)`；
    4. 将桌面侧栏行重置规则收窄为 `.im-agent-settings-rail .agents-pa-section:not(.agents-pa-create-card) > button`，避免误伤创建卡片 CTA 按钮的 `outline`；
    5. 将 `.im-feature-checkbox` 基础尺寸/圆角/主色（`width: 16px; height: 16px; border-radius: 4px; accent-color: var(--im-accent)`）提升至顶层自洽，修复 `agent-detail-page.tsx:423,2535`（外层无 `.im-settings-feature`）的存量孤立复选框。
  - `src/IM/frontend/src/desktop/desktop-proxy-fields.css`：
    - 将全仓审计检出的存量同类问题 `.desktop-proxy-inline-btn`（含 `.danger`、`:hover:not(:disabled)`、`:focus-visible`）提升为顶层自洽类，并保留 `.model-services button.desktop-proxy-inline-btn*` 覆盖 `.model-services button`，修复其在 `DesktopNetworkProxyDialog`（`.dnp-editor`）、`ModelProxyDialog`（`.onboarding-proxy`）与卡片模式下的脱壳失样式问题。
  - `src/IM/frontend/src/features/settings/agents/agents-rail-desktop.test.tsx`：
    - 新增样式与组件回归测试，注入真实 `agent-settings.css` 验证无 `.im-agent-settings` 祖先时桌面侧栏「创建个人助手」按钮的计算样式与关键 CSS 规则不变量。
  - `src/IM/frontend/src/test/css-scope-audit.ts` 与 `src/IM/frontend/src/styles/css-scope-contract.test.ts`：
    - 新增全仓前端 CSS 作用域契约静态防回归门禁（随 `npm test` 与 GitHub CI `Frontend checks` 自动运行；静态分析器置于 `src/test/css-scope-audit.ts`，测试文件保持在 400 行软上限以内），覆盖 `split-scope-control`（禁止半作用域控件类）与 `orphaned-scoped-control`（禁止脱壳使用纯祖先作用域控件类）两条不变量，并附反向挑战测试与 `.desktop-proxy-inline-btn` jsdom 计算样式验证。

## 验证

- **真实 Chromium 修复前后对照**（1440×900 @2x，`/settings/agents/agent-one` 桌面侧栏与 `/settings/agents` 目录页对照）：
  - 修复前桌面侧栏按钮：`padding: 0px`、`minHeight: auto`、`height: 26px`、`fontSize: 16px`、`fontWeight: 400`、`lineHeight: 24px`、`display: block`；Tab 聚焦时 `outlineStyle: none`；
  - 修复后桌面侧栏按钮：`padding: 5px 11px`、`minHeight: 32px`、`height: 32px`、`fontSize: 13px`、`fontWeight: 550`、`lineHeight: 20px`、`borderRadius: 6px`、`display: flex`（与列表页 `listDefaultStyles` 16 项计算样式完全一致）；Tab 聚焦时 `outlineStyle: solid`、`outlineWidth: 2px`、`outlineColor: rgb(107, 67, 216)`、`outlineOffset: 3px`。
- **全仓 CSS 作用域契约门禁与反向挑战**：
  - `npx vitest run src/styles/css-scope-contract.test.ts`（6/6 通过，~300ms 扫全仓 59 CSS + 290 TSX，0 违规）；
  - 独立反向探针验证：替换为 `origin/develop` 旧版 `agent-settings.css` 时稳定拦住 `.im-settings-action` + 2 处 `.im-feature-checkbox`；替换为 `origin/develop` 旧版 `desktop-proxy-fields.css`（含混合裸 `:focus-visible` 变体）时稳定拦住 `.desktop-proxy-inline-btn`。
- **前端测试与构建**：
  - `cd src/IM/frontend && npx vitest run src/styles/css-scope-contract.test.ts src/desktop/desktop-network-proxy.test.tsx src/features/settings/agents/agents-rail-desktop.test.tsx src/features/settings/agents/agent-detail-page.test.tsx` 全部通过（及此前 `src/features/settings/agents/` 全量 51 个测试文件全部通过）；
  - `cd src/IM/frontend && npm run build`：`tsc -b && vite build` 通过；
  - 仓库脚本检查：`python3 scripts/check_source_size.py`、`python3 scripts/docs_check.py`、`python3 scripts/check_change_unit_archived.py`、`python3 scripts/check_platform_parity.py`、`npm run check:interactive-assets` 均通过。
