# bugfix-855: As-built Design

> 本文在实现完成后根据实际代码、diff 与已确认决定整理，描述最终落地设计。

## 实现范围

- Base: `0b411d1a4f3328381ab5c8f4a7061af3324752d8` (`origin/develop`)
- Head: `85f7a92d3`（含代码实现与 review 修复提交）
- Commits: `391e12b96`, `85f7a92d3`
- Included dirty files: 无（全部改动在独立 worktree 中提交）
- 受影响模块：`src/IM/frontend/src/features/auth/`、`src/IM/frontend/src/i18n/`、`apps/im-server/src/server.ts`（按用户指示顺手带上生产 502 keep-alive 超时修复）

## 最终结构

### 组件与职责

- `OAuthButtons`（[oauth-buttons.tsx](../../../../src/IM/frontend/src/features/auth/oauth-buttons.tsx)）：在启用的 OAuth provider 数量 `> 1` 时渲染两列网格 `.im-auth-oauth-row--grid`，视觉文本为简洁品牌名（`Google` / `GitHub`），`aria-label` 保留完整本地化操作语义；单个 provider 维持全宽单列。
- `RegisterPage`（[register-page.tsx](../../../../src/IM/frontend/src/features/auth/register-page.tsx)）：在 `config.email_verification_required === true` 时以本地 `step: "email" | "details"` 与 `lastSentEmail` 驱动两步注册；非邮箱验证模式保持原有单步用户名注册；`closed` 模式保持不变。
- `AuthTextField`（[auth-form-fields.tsx](../../../../src/IM/frontend/src/features/auth/auth-form-fields.tsx)）与 `AuthPageFrame`（[auth-page-frame.tsx](../../../../src/IM/frontend/src/features/auth/auth-page-frame.tsx)）：为标签行提供可选 `labelAction`（供 Step 2 验证码重发倒计时复用），并允许 `subtitle` 传入富文本 `ReactNode`（供 Step 2 内联展示目标邮箱与「修改」按钮）。
- 样式表（[auth-page.css](../../../../src/IM/frontend/src/features/auth/auth-page.css)）：保留左右双栏结构，统一收紧输入/按钮最小高度至 44px 并协调左侧插画比例，使 `/login`、`/register` Step 1 与 Step 2 在桌面视口中拥有完全一致的卡片高度（564px）。

### 调用链与数据流

- Step 1 提交（`handleContinueEmail`）→ 本地校验 `inviteCode`（invite 模式）与 `email` → 若邮箱等于 `lastSentEmail` 且 `codeCooldown.remaining > 0` 直接切回 Step 2；否则调用 `POST /im/v1/auth/email-code/send` → 成功后启动冷却计时器、记录 `lastSentEmail` 并切到 Step 2 且自动聚焦 `#emailCode`。
- Step 2 重发（`requestEmailCode(false)`）→ 复用同一发码接口并在标签行展示倒计时；Step 2 提交（`handleSubmit`）→ 本地全量校验后调用 `POST /im/v1/auth/register`；若本地或服务端错误映射到 `email` / `inviteCode`，自动回跳 Step 1 并聚焦报错字段。

### 状态、数据与兼容性

- 后端 HTTP 契约、SQLite schema、iOS 客户端均无改动；无一次性部署迁移（不生成 `deployment-prompt.md`）。
- 仅构建并替换 Mini 公网 IM 静态前端产物即可生效，可随时按上一 commit 静态产物回滚。

## 关键决策

| 决策 | 原因与约束 | 代码定位 |
|---|---|---|
| 邮箱注册改为两步流，登录保持单步 | 注册多出邮箱发码与验证码输入，分步可消除首屏拥挤与未发码即露验证码框的违和感；登录仅两字段，单步对密码管理器自动填充最友好 | `src/IM/frontend/src/features/auth/register-page.tsx`, `login-page.tsx` |
| 保留左右分栏与 `Display name` 字段 | 用户明确要求保留品牌分栏与注册时填写显示名的能力 | `src/IM/frontend/src/features/auth/register-page.tsx`, `auth-page.css` |
| Step 2 邮箱与修改链接直接内联到副标题 | 消除外挂式紫色摘要盒的嵌套视觉噪声，并与 `/login`、Step 1 达成完全一致的 564px 卡片高度 | `src/IM/frontend/src/features/auth/register-page.tsx`, `auth-page-frame.tsx` |
| 多 OAuth provider 双列并排并保留完整 `aria-label` | 节省约 58px 垂直高度，使 `/login` 在桌面 Web 与打包桌面紧凑视口下均零溢出，同时兼容无障碍与现有测试选择器 | `src/IM/frontend/src/features/auth/oauth-buttons.tsx`, `auth-page.css` |

## 失败路径、风险与回滚

- 发码返回 `409 email_already_exists` 或 `400 invite_code_invalid`：停留在 Step 1 并在原位报错聚焦；
- Step 2 提交期间若邮箱被抢注或邀请码失效：自动切回 Step 1 并聚焦对应字段，已填信息保留；
- 发码 `429`：启动冷却计时器并在页面呈现明确提示；
- 回滚方式：直接回退本 PR 即可恢复旧布局，无数据迁移残留。

## 与初始意图的差异

- 讨论初期曾提议移除注册页 `Display name` 并新增 Step 2 摘要卡片；按用户现场评审反馈保留了 `Display name`、保留了左右分栏，并将 Step 2 摘要卡片简化为副标题内联展示。

## 本次审查安排（按实际实现校正）

| 审查编组 | 必须回答的问题 | 能力与所需证据 | 已有用户验收 / 证据定位与缺口 |
|---|---|---|---|
| Group 1 | 代码正确性、两步边界条件、回归风险、文案完整性与桌面视口兼容性 | `change-code-review`（独立 subagent） | 复用用户已亲自确认的桌面/移动端渲染截图；独立审查者核查完整 diff、单测与边界条件 |

## 验证定位

- 用户验收：本对话中已由用户逐张确认 `/login`、`/register` Step 1、`/register` Step 2（中/英）与移动端截图并指示收口。
- 自动化测试：`npx vitest run src/features/auth/ src/i18n/i18n.test.ts`、`npm --prefix src/IM/frontend run build`。
- 运行证据：Playwright 桌面 `1280×800`、移动 `390×844`、Desktop 紧凑模式 4 视口零溢出校验均通过。

## Canonical 文档影响

- Delta-spec：no spec delta
- 归并目标：无
- 若无变更，原因：[auth-tenancy.md](../../../../docs/specs/im/auth-tenancy.md) 描述的是注册/登录能力、校验规则与反馈契约，未限定注册表单单步/两步视觉排布；本次改动未改变任何外部协议、错误码或可见业务规则。
