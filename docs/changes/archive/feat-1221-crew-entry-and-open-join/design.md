# feat-1221: As-built Design

> 本文在实现完成后根据实际代码、diff 与已确认决定整理（事后形成），描述最终落地设计。

## 实现范围

- Base: `11e49b4a0`（基于 `origin/develop`）
- Head: 待收口提交（当前位于 worktree `unit/feat-1221-crew-entry-and-open-join`）
- Commits: 尚未提交（全部变更位于当前工作区 dirty diff）
- Included dirty files:
  - `packages/product-contracts/src/im-identity-http.ts`
  - `packages/product-contracts/src/im-user-events.ts`
  - `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`（由 `scripts/generate-client-contracts.ts` 生成）
  - `apps/im-server/src/db.ts`
  - `apps/im-server/src/auth-config.ts`
  - `apps/im-server/src/identity.ts`
  - `apps/im-server/src/identity-routes.ts`
  - `apps/im-server/tests/team-admission.test.ts`
  - `apps/im-server/tests/solo-team-hosting.test.ts`
  - `src/IM/frontend/src/desktop/desktop-server-bar.tsx`
  - `src/IM/frontend/src/desktop/desktop.css`
  - `src/IM/frontend/src/desktop/team-invite.ts`
  - `src/IM/frontend/src/desktop/team-invite.test.ts`
  - `src/IM/frontend/src/features/auth/login-page.tsx`
  - `src/IM/frontend/src/features/auth/register-page.tsx`
  - `src/IM/frontend/src/features/auth/join-page.tsx`
  - `src/IM/frontend/src/features/auth/membership-page.tsx`
  - `src/IM/frontend/src/features/auth/team-invite-form.tsx`
  - `src/IM/frontend/src/features/auth/use-auth-config.ts`
  - `src/IM/frontend/src/features/auth/auth-page.css`
  - `src/IM/frontend/src/features/auth/team-join.css`
  - `src/IM/frontend/src/features/auth/team-admission.test.tsx`
  - `src/IM/frontend/src/features/auth/company-access.test.tsx`
  - `src/IM/frontend/src/features/auth/initial-setup-page.test.tsx`
  - `src/IM/frontend/src/features/settings/company/team-settings-card.tsx`
  - `src/IM/frontend/src/features/settings/company/company-members-page.css`
  - `src/IM/frontend/src/features/team-invite/use-solo-team-invite.ts`
  - `src/IM/frontend/src/features/team-invite/solo-team-invite-dialog.tsx`
  - `src/IM/frontend/src/i18n/zh.json`
  - `src/IM/frontend/src/i18n/en.json`
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/overview.md`
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md`
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`
- 受影响模块：Product Contracts、IM Server（Identity & DB migration）、IM Web/Desktop Frontend、PA 随包帮助文档。

## 最终结构

### 组件与职责

1. **契约层（`packages/product-contracts`）**：
   - `im-identity-http.ts`：新增 `authAdmissionModes`（`invite_only | approval_required | open_instant`）；将 `teamProjection` 与 `teamSettings` 解耦（`teamProjection` 维持既有字段避免触发 `desktopBootPayload` / `shell_protocol` 变更，`teamSettings` 新增可选字段 `welcome_note`、`open_join_enabled`、`open_join_max_members`、`open_join_max_members_ceiling`）；`authConfigResponse` 新增可选字段 `team_welcome_note`、`admission_mode`、`open_join_capacity_reached`。
   - `im-user-events.ts`：`team.settings_changed` strictObject 兼容新增的可选设置字段。
   - 重新生成 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 保持客户端契约校验同步。
2. **服务端（`apps/im-server`）**：
   - `db.ts`：新增不可变迁移 `team-open-join-v1`，为 `team_settings` 增加 `welcome_note`、`open_join_enabled`、`open_join_max_members` 列（零破坏性自动迁移，无需人工部署迁移提示词）。
   - `identity.ts` / `identity-routes.ts`：
     - 统一封装 `activeMemberCount()`（仅计 `active` 真人成员）、`openJoinMaxMembersCeiling()`（读取可选 `IM_OPEN_JOIN_MAX_MEMBERS`）、`publicAdmissionState()`（计算对外有效准入态而不泄露精确人数）与 `resolveUninvitedMembershipStatus()`（在注册/OAuth SQLite `BEGIN IMMEDIATE` 事务内原子判定 `active` 或降级 `pending`）；
     - `teamSettings()` 支持 `IM_TEAM_WELCOME_NOTE` 环境变量预设并在 DB 已保存时优先取 DB 值；Solo 模式下强制关闭开放加入且 `updateTeamSettings` 拒绝 `open_join_enabled: true`（`422`）；
     - `formatInviteRow` 与 `projectSoloTeamHostingState` 在生成的 `invite_url` 末尾附带 `&team=<encodeURIComponent(teamName)>` 作为跨服确认展示提示。
3. **Web / Desktop 前端（`src/IM/frontend`）**：
   - `desktop-server-bar.tsx`：当传入 `teamName` 时，折叠态以 `● 当前空间：<teamName> · 切换空间` 替代裸 IP 与黄色 HTTP 徽标；点击「切换空间」通过 Portal 渲染居中模态弹窗（含当前空间、`本机团队 · 私密独享`、已保存空间、默认留空的「加入其他团队」输入框支持纯地址与完整邀请链接自动识别跳转、以及低调的「网络代理设置」）；同步导出 `DesktopSoloSwitchFooterLink`。未传 `teamName`（如断网恢复页）保持原有技术服务条行为。
   - `team-invite.ts`：`parseTeamInviteInput` 支持可选 `team` 查询参数（长度 1–128、禁止控制字符）并新增 `formatInviteInputDisplay` 在粘贴时解码 `team` 中文便于阅读；`use-solo-team-invite.ts` 与 `solo-team-invite-dialog.tsx` 同步附带 `team` 参数。
   - `login-page.tsx`：标题展示 `登录「团队名」`，副标题优先展示 `team_welcome_note` 否则在 Desktop 远端登录态展示温暖且打消控制权顾虑的默认引导；开放加入/公开申请模式下页脚直链 `/register`（「注册」），仅限邀请模式下链 `/join`（「使用邀请加入」）。
   - `register-page.tsx`：统一承载邀请链接直入、免审批开放加入、公开申请/名额满降级三态；非受邀表单内嵌默认折叠的选填邀请码/链接输入（支持同服实时 `previewInvite` 校验与按钮动态切换、无效码原位拦截、跨服链接原地显示带团队名确认卡片并隐藏旧团队提交按钮）；并发抢满最后名额落入 `pending` 时带 `openJoinFilled` 路由状态跳 `/membership`；受邀页隐藏重复的本机团队页脚入口。
   - `join-page.tsx` / `team-invite-form.tsx`：开放模式访问 `/join`（非失效邀请）直接重定向 `/register`；仅限邀请或失效邀请态默认展开输入框（`defaultExpanded`）；跨服确认卡片优先大字展示目标团队名并精简确认提示。
   - `membership-page.tsx`：同时允许 `pending` 与 `rejected` 账号兑现同服邀请转正，并在并发满员降级时展示温和说明；Desktop 等待态底部提供切换本机团队入口。
   - `team-settings-card.tsx`：升级为团队名称 + 2 行 DIY 欢迎简介 + 三档加入方式单选卡（Solo 隐藏「开放加入」）+ 自动加入人数上限输入框与实时有效人数/满员状态提示。

### 调用链与数据流

- 公共发现：`GET /im/v1/auth/config` → `identity.teamSettings()` + `identity.publicAdmissionState()` → 前端 `useAuthConfig` + `effectiveAdmissionMode()` 驱动登录/注册/加入页呈现。
- 注册准入：`POST /im/v1/auth/register`（及 OAuth 首次注册）→ SQLite `BEGIN IMMEDIATE` 事务内执行 `checkAdmission()` → 有有效邀请码则消耗邀请并置 `active`；无邀请码则执行 `resolveUninvitedMembershipStatus()`，满足非 Solo + `open_join_enabled` + `activeMemberCount() < effectiveLimit` 时置 `active`（写 `open_join` 事件并广播联系人更新），否则置 `pending`（广播待审批计数）。
- 管理员配置：`PUT /im/v1/team/settings` → `identity.updateTeamSettings()` 持久化并广播 `team.settings_changed` → 在线客户端刷新团队设置与认证配置缓存。

### 状态、数据与兼容性

- **数据库迁移**：`team-open-join-v1` 仅对 `team_settings` 追加 3 个可空/带默认值（`DEFAULT 0`）列，存量库无缝升级，既有公开申请与仅限邀请行为零变化。
- **契约与旧端兼容**：新增响应字段均标记 `.optional()`，老客户端忽略未知字段；`teamProjection` 未增加字段，Desktop 宿主 `shell_protocol` 与 `contract_fingerprint` 保持零变更；旧邀请链接不带 `&team=` 时前端自动降级展示目标主机名。
- **隐私与安全**：`/im/v1/auth/config` 不暴露 `active_member_count` 或上限数值；`parseTeamInviteInput` 仅放行严格校验后的 `invite`/`agent`/`team` 参数，跨服确认前零网络探测；跨服 `team` 参数仅用于确认卡片提示，跳转后始终以目标服务端返回的权威 `team_name` 为准。

## 关键决策

| 决策 | 原因与约束 | 代码定位 |
|---|---|---|
| `teamProjection` 与 `teamSettings` 字段解耦 | 避免把仅管理员设置页需要的 `open_join_*` / `welcome_note` 塞入 `identityUser.team`，从而保持 `desktopBootPayload` 指纹与 `shell_protocol` 零变更，存量 Desktop 无需升级原生宿主即可热更 UI | `packages/product-contracts/src/im-identity-http.ts#L16-L27`, `apps/im-server/src/identity.ts#L490-L501` |
| 自动加入上限只限制「无邀请自动放行」，不阻断邀请码与手动批准 | 满足「满了就要申请或者邀请」的核心诉求，避免管理员每次特批成员都要先调高上限再调回 | `apps/im-server/src/identity.ts#L603-L619` |
| 并发抢满最后名额时静默降级 `pending` 而非报错 | 保护用户已填表单不被 403/500 打断，同时确保原子计数绝不超发免审名额 | `apps/im-server/src/identity.ts#L825-L838`, `src/IM/frontend/src/features/auth/register-page.tsx#L430-L438` |
| 未登录页「切换空间」改用居中模态弹窗而非内联折叠框 | 避免在登录表单中出现双主按钮冲突、重复本机入口和未操作即弹当前 IP 警告 | `src/IM/frontend/src/desktop/desktop-server-bar.tsx#L143-L320` |
| 邀请链接附带可选 `&team=` 展示参数 | 在确认前零跨站探测（兼顾安全与 Web CORS 限制）的前提下展示可读团队名，同时保留主机名供防钓鱼核对 | `apps/im-server/src/identity.ts#L2047-L2055`, `src/IM/frontend/src/desktop/team-invite.ts#L10-L89` |

## 失败路径、风险与回滚

- **失败路径**：无效/过期可选邀请码由前端实时预检拦截，服务端仍保留 `403 invite_invalid` 防静默降级；Solo 实例调用 `PUT /im/v1/team/settings { open_join_enabled: true }` 返回 `422`；超运维上限 `IM_OPEN_JOIN_MAX_MEMBERS` 返回 `422`；网络不可达或未获 `teamName` 时 `DesktopServerBar` 回退为技术地址条便于排障。
- **风险**：纯密码开放加入若被脚本刷号可能占满自动加入名额，已有注册频率限流（`register:source` 5/15m、`register:service` 100/h）兜底，且满员仅优雅降级为待审批、停用小号即自动释放名额。
- **回滚**：管理员可随时在「团队设置」切回「仅限邀请」或「公开申请（需审批）」即时生效；代码回滚不影响存量库读兼容性（新增列可被旧代码忽略）。

## 与初始意图的差异

- 讨论中进一步明确：内网与外部中心化服务采用完全统一的模型，不做内外网特判，仅通过管理员设置（外部默认关闭免审批）区分策略；
- 体验走查过程中将未登录页「切换空间」从内联展开改为独立模态弹窗，并打磨了默认引导语与本机空间措辞以打消用户对本地 Agent 控制权与隐私的顾虑。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend` 直接更新登录/注册/加入/等待/团队设置页，覆盖单测与浏览器走查截图 |
| `Desktop (macOS)` | `shared` | 桌面主窗口 WebView 复用 `src/IM/frontend`（含 `DesktopServerBar` 模态弹窗与本机团队入口）；未改动原生宿主路由与 `shell_protocol` |
| `Desktop (Windows)` | `shared` | 同 macOS 共享 WebView 前端体验与 `DesktopServerBar` 契约，经 `win32-x64` 启动上下文单测与 Playwright 实拍走查验证 |
| `iOS` | `platform-exempt` | 本次契约扩展仅新增向后兼容可选字段并同步重新生成 `NativeHTTPValidation.js`（`pnpm check:client-contracts` 通过）；iOS 原生认证界面沿用既有 `public_application_enabled` 与邀请流程不受影响，无需改动 Swift 源码 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 本次仅涉及 IM 服务端成员准入与 Web/Desktop 认证界面，不改动节点执行运行时与节点连接协议（同步更新了随包帮助文档 `nanoassistant-docs`） |

## 本次审查安排（按实际实现校正）

| 审查编组 | 必须回答的问题 | 能力与所需证据 | 已有用户验收 / 证据定位与缺口 |
|---|---|---|---|
| 代码正确性、契约兼容与安全边界 | 开放加入计数事务原子性、Solo 边界、跨服邀请校验、前后端契约与随包帮助文档一致性 | `change-code-review` + `agent-context-review`（合并核对随包 `nanoassistant-docs` 变更） | 派发独立 code review 子代理审阅完整 diff 与测试/构建证据 |
| 登录注册与空间切换体验 | 各准入模式与 Desktop/Web 入口是否低阻力、清晰无错位 | 用户已亲自基于隔离预览服务与 15 张实拍走查截图（`auth_experience_walkthrough.md`）逐轮确认验收 | 直接复用已确认的用户验收结论，不重复跑独立体验审查 |

## 验证定位

- 用户验收：用户已基于隔离 worktree 预览服务（`http://127.0.0.1:65419`）与全场景 15 张 Desktop/Web 实拍截图走查（`auth_experience_walkthrough.md`）逐轮评审、确认 2 项收尾微调并明确批准收尾。
- 自动化测试：
  - `pnpm check:client-contracts`（`generate-client-contracts.ts --check` & `generate-desktop-http.ts --check`）
  - `apps/im-server/tests/team-admission.test.ts`、`identity-http-contract.test.ts`、`solo-team-hosting.test.ts`
  - `src/IM/frontend` auth / desktop server bar & switcher / company settings / team-invite / membership-cache 全套 Vitest 单测
  - `pnpm --filter @nano/product-contracts build`、`pnpm --filter @nano/im-server build`、`src/IM/frontend` `npm run build`
- 运行证据：Playwright 针对实时隔离服务拍摄的 Desktop & Web 15 张关键路径截图；预览服务已通过 `./scripts/e2e-down.sh` 停止并回收。

## Canonical 文档影响

- Delta-spec：`delta-spec.md`
- 归并目标：`docs/specs/im/auth-tenancy.md`、`docs/specs/im/desktop-client.md`
