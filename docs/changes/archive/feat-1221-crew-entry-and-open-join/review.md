# feat-1221: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/feat-1221-crew-entry-and-open-join/spec.md`、`docs/changes/archive/feat-1221-crew-entry-and-open-join/design.md`、`docs/changes/archive/feat-1221-crew-entry-and-open-join/delta-spec.md`
- 实际 `executed_base` / `validated_at`：`11e49b4a0` / `unit/feat-1221-crew-entry-and-open-join` 工作区收口版（归档提交后覆盖全部代码与文档变更）
- 最终 `effective_base` / `effective_through` 与保留依据：`11e49b4a0` → 最终收口提交；全部 6 项独立代码审查 findings 均已修复并经独立复审闭环，全部后端、前端、契约校验与构建均在最终版本通过
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码正确性、事务并发原子性、安全边界与契约兼容性 | `change-code-review`，独立只读审查子代理（conversation `a9a1cf2d-e8f2-4562-9a08-5fc8704888b5`），独立复审闭环 | pass | 初审检出 6 项问题（`F-01`–`F-06`），修复并补齐回归单测后经同一独立 reviewer 复审全部关闭，最终裁决 `Approved` |
| 随包内置帮助文档同步一致性 | `agent-context-review`（合并于独立代码审查子代理核对 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/`） | pass | 核对 `overview.md`、`getting-started.md`、`web-im-and-agents.md` 与最新准入策略、欢迎简介及注册体验一致；未改动 `SKILL.md` 路由或工具 schema |
| Delta-spec 与 Canonical 契约对齐 | 独立代码审查子代理校对 + 主会话归并至 `docs/specs/im/auth-tenancy.md` 与 `docs/specs/im/desktop-client.md` | aligned | `delta-spec.md` 标题与行为经独立复审确认 `Aligned`，已归并至目标 canonical specs 并更新对齐编号至 `feat-1221` |
| Desktop 与 Web 登录、注册、空间切换与团队设置体验 | 用户亲自验收（复用用户基于隔离预览服务 `http://127.0.0.1:65419` 与 15 张实拍截图走查 `auth_experience_walkthrough.md` 的多轮确认） | pass | 用户逐轮评审并确认最终两处小瑕疵修复后明确指示收尾 |
| 自动化单测、客户端契约与生产构建 | 本地自动化验证（IM server + product-contracts + frontend Vitest & Vite build + CI 治理脚本） | pass | 后端 3 套件 10/10、前端核心 auth/desktop/settings/team-invite/membership-cache 套件全绿、`pnpm check:client-contracts` 与前后端 build 均 0 错通过 |

## Findings 与关闭

- **`F-01` [Major]（已关闭）**：`src/IM/frontend/src/desktop/team-invite.ts` 的 `formatInviteInputDisplay` 在原样输出 `team` 值时可能破坏含 `&`/`#`/`+`/`\`/`%` 的合法团队名并允许参数注入/绕过凭据与片断校验。**Resolution**：校验凭据/片断并先过 `parseTeamInviteInput`，输出 `team` 时保留 `[%&#+=\\\r\n\t]` 编码，在 `team-invite.test.ts` 补齐 3 类回归用例。独立 reviewer 复审确认关闭。
- **`F-02` [Major]（已关闭）**：`apps/im-server/src/identity.ts` 的 `updateTeamSettings` 在 `input.welcome_note === undefined` 时误将 `IM_TEAM_WELCOME_NOTE` 环境变量回退值写入 SQLite。**Resolution**：改为从原始 `team_settings.welcome_note` 列读取保持 `NULL`，在 `team-admission.test.ts` 补齐回归测试。独立 reviewer 复审确认关闭。
- **`F-03` [Major]（已关闭）**：`src/IM/frontend/src/features/auth/register-page.tsx` 邮箱验证两步注册 Step 1 未校验可选邀请码并在 `invite_invalid` 时误跳 `/join?reason=invalid`。**Resolution**：抽取共享 `resolveOptionalInviteForSubmission()` 统一覆盖 Step 1 与最终提交，Step 1 按钮在 `optionalInviteBusy` 期间禁用并原位处理 `invite_invalid`，在 `team-admission.test.tsx` 补齐回归测试。独立 reviewer 复审确认关闭。
- **`F-04` [Major]（已关闭）**：`register-page.tsx` 编辑可选邀请码时残留旧 `optionalInvitePreview`，且将瞬时网络错误 `tryAgain` 误判为永久无效码。**Resolution**：输入变更导致 `(code, agentId)` 变化时立即清理旧缓存，仅在匹配 `(code, agentId)` 且明确 `valid: false` 时短路，网络错误提交时重新触发 `previewInvite`，已由 `team-admission.test.tsx` 覆盖。独立 reviewer 复审确认关闭。
- **`F-05` [Minor]（已关闭）**：`src/IM/frontend/src/features/settings/company/team-settings-card.tsx` 的 Solo 判定未纳入 `authConfig.solo_mode`，且存在服务端人数上限天花板时 placeholder 仍提示「留空则不限」。**Resolution**：补入 `Boolean(authConfig?.solo_mode)` 并新增上限感知 placeholder（`teamSettings.openJoinMaxCeilingPlaceholder`）。独立 reviewer 复审确认关闭。
- **`F-06` [Minor]（已关闭）**：`src/IM/frontend/src/desktop/desktop-server-bar.tsx` 模态弹窗的 `Escape` 监听在嵌套 `DesktopWorkspaceSwitchDialog` 打开时误关外层弹窗。**Resolution**：增加 `if (isImeComposing(event) || dialogOpen) return;` 保护。独立 reviewer 复审确认关闭。

当前无存活 findings（0 blocking / 0 open）。

## 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 本单仅更新团队成员页的 `TeamSettingsCard`，未修改助手设置页面与保存协议；已实跑 `agent-edit.test.tsx`（56/56 通过）确认无回归 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 本单仅新增团队设置可选字段并保持既有 `teamProjection` 不变，已同步生成 `NativeHTTPValidation.js`（`pnpm check:client-contracts` 通过），iOS 助手设置与契约无变化 |
| account/Web | retained | src/IM/frontend/src/features/settings/account/account-page.test.tsx | 本单仅涉及未登录认证入口与管理员团队设置，未修改个人账号资料与安全设置；已实跑 `account-page.test.tsx`（11/11 通过）确认无回归 |
| account/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | `identityUser` 与 `teamProjection` 保持向后兼容，未改动原生 iOS 个人资料保存路径，部分更新 `PUT /im/v1/team/settings` 已通过 `F-02` 修复保留 `welcome_note` 不被覆盖 |

## 流程收口

- 重要目标和关键设计覆盖：登录空间化与隐私引导、模态「切换空间」与跨服邀请链接直达、去分叉统一注册页表内选填邀请码、中心化带上限免审批开放加入与自动降级、Solo 边界与团队设置 DIY 全部覆盖并验证。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：已按独立 reviewer 复审意见校准标题与范围并完整归并至 `docs/specs/im/auth-tenancy.md` 与 `docs/specs/im/desktop-client.md`。
- 版本变化后保留 / 补验的判断与依据：修复 `F-01`–`F-06` 后已完整重跑前后端单测、客户端契约校验与前端构建，并经独立 reviewer 复审通过；用户已确认的视觉体验未发生破坏性回归。
- 关键旅程录屏（适用时）：不适用（快速开发收尾，用户已基于实时预览与 15 张实拍走查截图亲自验收，未要求另行录屏）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：隔离预览服务已通过 `./scripts/e2e-down.sh` 停止并核实退出；开发 worktree `.worktrees/feat-intranet-entry-and-open-join` 按 PR 合入前保留规则保留，待 PR 合入 `develop` 后清理。
- 交付范围与剩余事项：归档 unit、提交分支 `unit/feat-1221-crew-entry-and-open-join`、推送远端并创建面向 `develop` 的中文 PR，待远端 CI 与人工合入。
