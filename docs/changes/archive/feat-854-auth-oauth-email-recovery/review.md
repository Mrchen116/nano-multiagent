# feat-854-auth-oauth-email-recovery: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[specs/im/auth-tenancy.md](specs/im/auth-tenancy.md)、[specs/im/ios-client.md](specs/im/ios-client.md)、[specs/im/spec.md](specs/im/spec.md)
- 实际 `executed_base` / `validated_at`：`90f676f90`（`origin/develop`） / 首轮冻结审查 `916f9fb65`，定向复验冻结 `072da8666`
- 最终 `effective_base` / `effective_through` 与保留依据：`origin/develop` 保持 `90f676f90`（0 落后提交，无 rebase 冲突）；所有三组独立审查均在 `072da8666` 完成关闭复验并全部 `pass`；后续交付仅含 `review.md` 归集、已对齐 delta-spec 向 canonical `docs/specs/im/` 归并及 `docs/changes/archive/` 归档，不改变任何运行时实现，既有通过结论全部 `retained`。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 编组 1：后端认证底座、安全边界、Web/iOS 契约与最终 delta-spec 一致性 | `change-code-review` · 独立审查子代理 `c5b32ae7`（首轮 full `916f9fb65` → closure & corrected-delta `072da8666`） | `pass` | 核验 6 处 `password_hash` 真人谓词替换、OAuth 防 CSRF 与未验证邮箱防劫持、`exchange` 强绑定、改密 `onSend` 与无死锁会话轮换、SPA 回退白名单、`db.ts` 迁移顺序、HMAC 验证码 5 次锁定持久化、原子邀请码、管理员租户边界与零 CLI UI；`./scripts/docs-check`、`generate-client-contracts.ts --check`、`check-http-transports.py`、后端 4 套件 23/23、前端 10 套件 89/89 全通过；delta-spec 判定 `aligned`。 |
| 编组 2：Web 真实产品旅程（官网完整模式、邀请码模式、零配置自部署模式） | `product-journey-review` · 独立审查子代理 `e2ffed32`（首轮 full `916f9fb65` → closure `072da8666`） | `pass` | 基于隔离 `apps/im-server/scripts/auth-e2e-server.mjs`（`full` / `invite` / `minimal` / `closed`）在真实无头 Chromium（Playwright）完成邮箱 6 位验证码注册、账号安全改密不断线、Google/GitHub OAuth 登录与绑定、最后登录方式防锁死、邮箱找回密码与旧会话失效、管理员 15 分钟一次性重置链接、邀请码全流程与无邮件零 CLI 校验；复验 `072da8666` 确认 Google/GitHub OAuth 登录仅发 1 次 `POST /im/v1/auth/oauth/exchange`（200）并正常进入 `/onboarding` → `/chat`。 |
| 编组 2：Web 桌面端与窄屏前端视觉、信息层级与交互体验 | `frontend-experience-review` · 独立审查子代理 `e2ffed32`（首轮 full `916f9fb65` → closure `072da8666`） | `pass` | 视觉审阅 `1280x800` 与 `390x844` 中英文截图（首轮 44 张 + 复验 15 张）；复验 `072da8666` 确认 `/settings/company` 桌面与窄屏操作按钮零裁切、`/forgot-password` 与 `/reset-password` 终态单全宽主按钮无重复页脚链接、邀请码创建表单无双主按钮竞争、重置链接弹窗关闭文案准确。 |
| 编组 3：原生 iOS 平台认证集成、模拟器动态能力与原生交互体验 | `product-journey-review` · 独立审查子代理 `3b048465`（首轮 full `916f9fb65` → closure `072da8666`） | `pass` | 核验 `Debug.plist`/`Release.plist` 注册 `crewden` Scheme、iOS 端错误码与服务端完全对齐、`ASWebAuthenticationSession` 与 `Session.changePassword` 并发保护；在 iPhone 17 Pro 模拟器通过全量 `NanoIMTests`（285 XCTest + 50 Swift Testing）及复验 `AuthPhase1Tests`+`SessionTests`（16/16，含真实本地 IM 契约服务联调），并实机连接隔离 `auth-e2e-server.mjs` 截图核验 `full` / `minimal` / `closed` 三态渲染。 |

## Findings 与关闭

无存活 findings（首轮发现的 6 项去重阻塞缺陷与全部非阻塞打磨项均已在 `072da8666` 修复并通过独立关闭复验）：

- **`CR-1`（blocking / confirmed → closed in `072da8666`）**：`apps/im-server/src/identity.ts` 中 `verifyAndConsumeEmailCode` 在外层 `this.transaction` 内直接抛错导致 6 位验证码错误次数递增与 5 次锁定被 `ROLLBACK`。修复：改为返回布尔结果，先提交 `attempts`/`consumed_at` 更新后再抛出 `400 invalid_email_code`，并为 `POST /im/v1/me/email/confirm` 补充限流与 5 次锁定回归测试。独立关闭依据：编组 1 `c5b32ae7` 审查 `072da8666` diff 并实跑 `auth-email-recovery.test.ts` 通过。
- **`CR-2`（blocking / confirmed → closed in `072da8666`）**：Web `changeAccountPassword` 在 `withSessionLock` 内调用 `authFetch`，当 15 分钟 `access_token` 过期触发 401 刷新时会重入 `withSessionLock` 造成死锁。修复：新增直连 `changePasswordWithToken`，在锁内直接调用 `refreshTokens()` 完成过期刷新与 401 重试，并补充单元测试。独立关闭依据：编组 1 `c5b32ae7` 审查并通过 `auth-phase1-flows.test.tsx`。
- **`CR-3` / `IOS-1`（blocking / confirmed → closed in `072da8666`）**：iOS `CommonModels.swift` 中 5 个错误码字符串与服务端实际 wire code 不一致（`invalid_email`、`email_unverified_conflict`、`missing_verified_email`、`oauth_code_invalid`、`email_auth_disabled`），导致界面暴露原始蛇形错误码。修复：全部对齐服务端 wire code，补齐 `email_code_required` / `current_password_required`，并更新 `AuthPhase1Tests.swift` 断言。独立关闭依据：编组 1 `c5b32ae7` 与编组 3 `3b048465` 双重确认关闭。
- **`CR-4`（blocking / confirmed → closed in `072da8666`）**：`./scripts/docs-check` 报 `design.md` 缺少 `## 五端对齐矩阵` 及 `specs/im/auth-tenancy.md:80` 断链；delta-spec 漏同步 `bugfix-818` 与自定义头像存量条款且 `specs/im/spec.md` 计数陈旧。修复：补齐规范 5 端矩阵、恢复存量条款并修正相对链接、更新计数为 `22` / `24`。独立关闭依据：编组 1 `c5b32ae7` 实跑 `./scripts/docs-check` 通过并判定 `aligned`。
- **`WEB-1`（blocking / confirmed → closed in `072da8666`）**：`<AccountAvatarDirectory key={user?.id}>` 在 OAuth 登录 `setSession` 后重挂载 `<RouterProvider>`，导致 `OAuthCompletePage` 二次提交已消费的一次性短码并跳回 `/login`。修复：首帧立即 `history.replaceState` 清除 hash 并用模块级 `pendingExchange` 去重 Promise，增补重挂载回归单测。独立关闭依据：编组 2 `e2ffed32` 在真实 Chromium 实测 GitHub 与 Google 新老用户登录均只发起 1 次 200 换码并正常进入 `/onboarding` / `/chat`。
- **`WEB-2`（blocking / confirmed → closed in `072da8666`）**：桌面端 `/settings/company` 操作列固定 `92px` 导致 `Reset link` + `Approve` 并排溢出裁切。修复：调整 `.company-columns` 末列为 `minmax(196px, auto)` 并右对齐操作列。独立关闭依据：编组 2 `e2ffed32` 实测 `1280x800` 中英文与 `390x844` 移动端截图确认零裁切。
- **非阻塞打磨项（`CR-5`、`CR-6`/`IOS-3`、`CR-7`、`WEB-3`、`WEB-4`、`WEB-5`、`IOS-2`、`IOS-4`、`IOS-5` → 全部 closed in `072da8666`）**：同提供商重复绑定异常改走 OAuth 错误重定向、iOS 15 分钟有效期与关闭模式中文文案对齐、`/forgot-password` 加载/错误态与管理员态隔离、终态去除重复“返回登录”链接与全宽主按钮对齐、邀请码新建隐藏双主按钮与重置链接弹窗关闭按钮改“关闭”、展示重置链接失败错误态、iOS 邀请码输入框置顶与本地非空校验、弹窗内复制反馈/日期格式化/键盘交互收起，以及 `Session.changePassword` 通过 `refreshFlight` 串行化防止并发 401 竞态。

## 流程收口

- 重要目标和关键设计覆盖：能力发现（`GET /im/v1/auth/config`）、三种注册策略与邀请码管理、Google + GitHub 跨端 OAuth、邮箱 + 密码（6 位码注册、日常登录不发信、兼容老账号）、忘记密码（邮件 6 位码 + 管理员 15 分钟一次性链接 + 运维 CLI 兜底且端侧零 CLI 暴露）以及账号安全管理（改密/设密不断线、邮箱换绑、OAuth 绑定解绑防锁死）全部覆盖并经独立验证。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对：编组 1 已在 `072da8666` 确认 `specs/im/auth-tenancy.md`、`specs/im/ios-client.md`、`specs/im/spec.md` 为 `aligned`，随即归并至 canonical `docs/specs/im/` 并归档本 unit。
- 版本变化后保留 / 补验的判断与依据：代码实现冻结在 `072da8666`，之后仅做文档归并、归档与全量 CI 核查，不涉及运行时行为变化。
- 测试资源回收结果：三组审查期间启动的全部隔离 `auth-e2e-server.mjs` 进程、临时 SQLite/PID 文件与模拟器应用实例均已终止并核实端口释放；交付前同步清理 `/tmp/feat-854-*` 临时截图目录与 `/tmp/nano-ios-build-feat854` 构建缓存。
- 交付范围与剩余事项：推送分支 `unit/feat-854-auth-oauth-email-recovery` 并创建面向 `develop` 的 PR（不自动合入，PR 打开期间按规则保留本开发 worktree）。生产上线 Resend 发信与 Google/GitHub OAuth 时需在生产环境轮换 API Key 并按 `docs/operations/local-stack.md` 填入环境变量。
