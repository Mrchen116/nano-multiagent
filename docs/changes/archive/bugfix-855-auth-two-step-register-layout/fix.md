# bugfix-855: 注册页两步流与认证页 OAuth 并排收紧布局

## Relations

- Related: [feat-854-auth-oauth-email-recovery](../feat-854-auth-oauth-email-recovery/proposal.md)

## 原始报告

- 用户原话：
  1. “平时优雅的商业网站会这么平铺吗？`https://im.nanoim.win/register` 我觉得这么摊开很怪，很多网站应该不是这样。”
  2. “改成两步的好。登录呢，是不是也要改”
  3. 对建议的明确取舍：保留左右分栏布局、保留 `Display name` 字段、去掉 Step 2 冗余的紫色邮箱卡片盒并改用副标题内联展示与修改链接。
  4. “好，你快修模式直接改，改完给我看截图” → 截图确认后：“ok收口吧”。

## 现象 / 复现

- 在 `1280×800` 常见笔记本视口打开线上 `https://im.nanoim.win/register`（`email_verification_required=true`, `oauth_providers=["google","github"]`）：
  - 右侧表单把 Google、GitHub、邮箱+发码、尚未发码的 6 位验证码、显示名、密码、提交按钮与页脚全部一次性平铺，表单区总高约 872px，整张卡片高 974px；
  - `Display name`、`Password` 与主操作按钮 `Create account` 全部掉出首屏，左侧品牌插画也被拉长并在视口底部截断；
  - `/login` 因两个 OAuth 按钮竖排与偏松的表单垂直间距，整张卡片在 `1280×800` 下高 730px，底部注册链接与左侧插画底边亦轻微超出首屏。

## 根因

- `feat-854` 引入 OAuth（Google/GitHub）与邮箱验证码注册时，直接把新控件竖向堆叠在原有单步表单上：
  - `OAuthButtons` 对多 provider 采用全宽单列竖排；
  - `RegisterPage` 在邮箱验证模式下未做渐进式分步，用户在填邮箱/发码前即暴露 `Verification code`、`Display name` 与 `Password`；
  - `auth-page.css` 沿用了未含 OAuth/验证码前的宽松输入高度（51px）与大间距（22px）。
- 原始设计意图（见 `feat-854`）与必须保住的不变量：
  - 复用 `POST /im/v1/auth/email-code/send` 与 `POST /im/v1/auth/register` 既有后端契约，不改变验证、冷却、邀请码与错误字段映射语义；
  - 保留左右分栏品牌呈现、保留可选 `Display name` 字段、非邮箱验证模式保持单步用户名注册；
  - 保持 Desktop 打包客户端紧凑视口（`1280×729`、`900×600`、`700×620`、`380×560`）零溢出契约与全部无障碍/国际化要求。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| Group 1 | 两步注册状态机、错误回跳、冷却复用、OAuth 并排无障碍名称、桌面端紧凑视口与中英文文案是否正确且无回归 | `change-code-review`（独立审查者） | 审查完整 `origin/develop..HEAD` diff、前端单测、桌面紧凑视口 Playwright 检查与用户已确认的真机渲染截图 |

## 修复

- 实现提交：`391e12b96`、review 修复提交：`85f7a92d3`（`fix/auth-two-step-register-layout`）
  - [oauth-buttons.tsx](../../../../src/IM/frontend/src/features/auth/oauth-buttons.tsx)：2 个及以上 OAuth provider 自动并排双列（显示简洁品牌名 `Google` / `GitHub`，保留完整无障碍 `aria-label`）；单个 provider 保持整行。
  - [register-page.tsx](../../../../src/IM/frontend/src/features/auth/register-page.tsx)：邮箱验证模式拆分为两步流——Step 1 仅展示 OAuth、邮箱（invite 模式含邀请码）与「继续」按钮，点击发码后原地切至 Step 2；Step 2 在副标题内联展示目标邮箱与「修改」链接，表单呈现「邮箱验证码（标签行内联重发倒计时）+ 显示名 + 密码 + 创建账号」；将正常单邮箱重发冷却（`codeCooldown`，按小写归一化邮箱隔离）与显式 `429` 限流冷却（`codeRateLimit`）彻底分离，修改拼错邮箱可立即重发并清空旧验证码，`429` 时禁用继续并展示冷却提示，后端错误落在邮箱或邀请码时自动回跳 Step 1 并聚焦对应字段。
  - [auth-form-fields.tsx](../../../../src/IM/frontend/src/features/auth/auth-form-fields.tsx) & [auth-page-frame.tsx](../../../../src/IM/frontend/src/features/auth/auth-page-frame.tsx)：支持 `AuthTextField.labelAction`/`inputMode`/`placeholder` 与 `AuthPageFrame.subtitle: ReactNode`。
  - [auth-page.css](../../../../src/IM/frontend/src/features/auth/auth-page.css)：保留左右分栏并收紧认证卡片垂直节奏（44px 输入框/按钮与协调插画比例），同步补充 Desktop 紧凑模式下的 OAuth 按钮样式。
  - [en.json](../../../../src/IM/frontend/src/i18n/en.json)、[zh.json](../../../../src/IM/frontend/src/i18n/zh.json) & [auth-phase1-flows.test.tsx](../../../../src/IM/frontend/src/features/auth/auth-phase1-flows.test.tsx)：补齐中英文两步文案、清理未使用的 `emailCodeHint` 键，并补齐两步注册正常/复用/纠错/429/服务端回跳回归测试。
  - [server.ts](../../../../apps/im-server/src/server.ts) & [server.test.ts](../../../../apps/im-server/tests/e2e/server.test.ts)（用户明确要求顺手带上）：将 Fastify `keepAliveTimeout` 从 `5000` 提升至 `95000` 并设置 `app.server.headersTimeout = 100000`，严格大于 `cloudflared` 默认 90s 源站空闲连接池超时，消除反向代理复用临界空闲连接转发 `POST /im/v1/auth/login` 等请求时触发 `connection reset by peer` / 502 的竞态。

## 验证

- 自动化测试：`npx vitest run src/features/auth/ src/i18n/i18n.test.ts`（10 组测试、86 个用例全过）、`pnpm exec vitest run apps/im-server/tests/e2e/server.test.ts apps/im-server/tests/auth-email-recovery.test.ts`、`npx tsc --noEmit`、`pnpm --filter @nano/im-server build` 与 `npm --prefix src/IM/frontend run build` 通过。
- 真实浏览器渲染与用户验收（Playwright Chromium）：
  - `1280×800` 下 `/login`（564px）、`/register` Step 1（564px）、`/register` Step 2 英文/简体中文（564px）全部零滚动完整一屏呈现且切步零高度跳动；
  - `390×844` 移动端 Step 1 / Step 2 均零溢出；
  - Desktop 紧凑视口（`1280×729`、`900×600`、`700×620`、`380×560`，启用 Google+GitHub OAuth，含 `login` 与 `field errors`）全部零溢出通过；
  - 用户已逐张审阅新截图并明确确认“ok收口吧”。
