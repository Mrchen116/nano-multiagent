# feat-1181: Solo → Team 一键邀请与场景化分享闭环 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **共享 HTTP 契约与查询白名单**：
  - `packages/product-contracts/src/im-http-query.ts`：更新 `'GET /im/v1/auth/invite-preview'` 为 `fields(['code'], ['agent'])`，放行可选 `agent` 查询参数。
  - `packages/product-contracts/src/im-identity-http.ts`：扩展 `invitePreview` 查询与响应体，新增可选 `agent` 公开摘要（`agent_id`、`display_name`、`signature`、`avatar_variant` 整数 `0..23`）。
  - 随契约脚本同步刷新的生成文件：`src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
- **IM 服务端**（`apps/im-server/src/identity-routes.ts`）：在 `invite-preview` 路由中，仅当邀请码有效且携带 `agent` 参数时，按与 `contacts.ts` 一致的 owner 有效状态与 `company:default` 空间口径校验该助手未陈旧、未停用、未待删除、非 PA 且 `collaboration_scope === 'team'`，仅读取公开签名 `agent_signatures.signature`（绝不读取仅主人可见的 `agent_profiles.description`）返回摘要；否则省略 `agent`。
- **Web / Desktop 共享前端**（`src/IM/frontend/src/`）：
  - 新增统一邀请轻弹窗模块 `features/team-invite/`（`solo-team-invite-store.ts`、`use-solo-team-invite.ts`、`solo-team-invite-dialog.tsx`、`solo-team-invite-dialog.css`），通过挂载在 `app/shell/app-shell.tsx` 的 `<SoloTeamInviteModalHost />` 承接全应用所有入口。
  - 常驻入口改造：
    - `desktop/desktop-workspace-switch-dialog.tsx`：新增 `initialMode?: "switch" | "join"`，团队切换器以 `"switch"` 打开，在 `isSoloOwnerSession` 下默认展示「当前团队 + 邀请同事 + 加入其他团队」（即使 `!hasRemotes` 也不再强跳加入表单）；明确标记为「加入团队」的调用点（如 `+` 菜单 `new-conv-join-team`、`OnboardingPage`）传 `initialMode="join"` 保持直达加入表单零回归。
    - `app/shell/app-shell.tsx`：Solo 个人模式（`isSoloOwnerSession && isSoloPersonalOnly`）下于头像上方展示同款静默灰色「邀请」图标，开团后自动收起并由原生「同事」Tab 接棒。
    - `features/chat/chat-workspace-page.tsx` 与 `features/chat/components/new-conversation-menu.tsx`：`+` 菜单项文案由「邀请同事 / 多设备」收口为「邀请同事」并呼出统一弹窗。
    - `features/people/people-directory-page.tsx`：在 Solo 已开团（`isSoloOwnerSession && !isSoloPersonalOnly`）态于顶部右侧提供「邀请同事」按钮，承接开团后左栏图标收起的复访路径。
  - 智能体场景化分享入口：`features/settings/agents/agent-behavior-fields.tsx` 与 `agent-detail-page.tsx`（最小接线改动）在 `isSoloPersonalOnly` 下仅对已有普通数字员工（`Boolean(agentId && !personal)`，严格排除 `agent-create-page.tsx` 与 PA）保留只读「协作可见范围」行并附次级「分享给同事」按钮；已开团态保留原三态 `<select>` 并在旁侧附次级「分享给同事 / 获取分享链接」按钮。
  - 原多设备设置页瘦身与文案统一：`features/settings/remote-access/remote-access-page.tsx` 标题与职责回归「多设备与远程连接」，原右下角第 3 步大卡片收口为顶部简洁状态条 +「管理邀请」按钮（呼出统一弹窗），并同步更新 `features/auth/pair-redeem-page.tsx`、`i18n/zh.json`、`i18n/en.json` 及 `features/navigation/in-app-im-link.test.ts` 中历史「多设备与团队邀请 / 同 Wi-Fi」旧表述。
  - 邀请链接解析与落地：`desktop/team-invite.ts` 与 `features/auth/team-invite-form.tsx` 兼容合法可选 `&agent=<agent_id>` 参数；`features/auth/auth-api.ts`、`features/auth/register-page.tsx`、`features/auth/oauth-complete-page.tsx`（放行 `/chat?openAgent=` 跳过新用户 `/onboarding` 拦截）与 `features/chat/chat-workspace-page.tsx`（消费 `openAgent` 时先从可见联系人解析非空 `display_name` 再建直聊，不可见时安全回退）闭合密码、邮箱验证码与 OAuth 三种注册方式的助手预览与直达对话落点。

### 既有约束

- **架构边界**：`src/IM/frontend` 仅依赖 `@nano/product-contracts` 与本包接口，不触及 DSH 或节点内核；本 unit 不修改 `apps/desktop/` Rust 宿主代码（所需 IPC 均已存在）。
- **查询白名单与类型契约**：所有 IM HTTP 查询键受 `packages/product-contracts/src/im-http-query.ts` 单点约束；`agent_profiles.avatar_variant` 在数据库（`apps/im-server/src/schema.sql:68`）及全仓契约中均为整数 `0..23`。
- **隐私与权限红线**：严守 `docs/specs/im/agents-nodes.md` 既有约定——`agent_profiles.description` 仅主人可见，对外公开简介只能使用 `agent_signatures.signature`；严守「普通数字员工三态（`owner_only` / `project` / `team`）、个人助手 PA 两态（`owner_only` / `team`）」与 `confirm_scope_widen` 放宽风险披露规则；保留 Solo 邀请码轮换（`rotate_invite: true`）与关闭邀请（`invite_enabled: false`）能力不回归。
- **产品体验与体量红线**：遵循 [Web IM 原则](../../../docs/product/web-im-principles.md)「对话优先」与 [Nano 前端体验案例](../../../docs/development/frontend-experience-cases.md)「操作权重」「状态与布局」；不触发 `check_source_size.py` 告警（`agent-detail-page.tsx` 已有 2711 行，只做极小 prop 接线与外部版本同步，新逻辑内聚在 `features/team-invite/` 小文件）；剪贴板写入仅在确认成功后才提示「已复制」。
- **Agent Context 影响评估**：无 Agent Context 影响（不改动模型可见工具、系统提示词、随包 Skill、通知语义或上下文恢复链路）。

### 可复用能力

- **桌面端网络状态与一键开关**：`getDesktopSoloNetwork` / `updateDesktopSoloNetwork`（`desktop/desktop-api.ts`）已完整可用。注意宿主 `apps/desktop/src/local_im/network.rs:153-176` 契约：Tailscale 失败或无局域网 IPv4 时返回 **HTTP 200 OK**（通过 `tailscale_error` 非空或目标 origin 为 `null` 表达软失败），且双通道均开启时 `active_share_origin` 优先返回 `tailscale_origin`——**直接复用并在编排 hook 中显式校验返回体**。
- **Solo 小团队开关、邀请轮换与团队名保存**：`getSoloTeamHosting` / `updateSoloTeamHosting`（支持 `invite_enabled: true/false` 与 `rotate_invite: true`）及 `updateTeamSettings`（更新团队名并广播 `team.settings_changed`）已完整可用——**直接复用**。
- **助手可见范围修改与缓存刷新**：`listAgentSummaries` / `getAgentConfig` / `updateAgentConfig(..., confirm_scope_widen: true)` 与 `usePersonalAgentEntry`（识别 PA）已在 `remote-access-page.tsx` 验证成熟——**抽成共享逻辑并在新弹窗复用**。
- **二维码与剪贴板**：`renderSafeQrSvg`（`features/settings/agents/qr-svg.tsx`）与 `useClipboardWrite` / `ManualCopy`（`hooks/use-clipboard-write.tsx`）——**直接复用**。
- **邀请预检与直聊创建**：`GET /im/v1/auth/invite-preview`（已限流 `30/60s`）与 `createConversation({ type: "direct", title, participants: [{ type: "agent", id }] })`（`features/chat/chat-api.ts`）——**扩展预检响应并直接复用直聊创建**。
- **Swift 侧邀请链接解析**：`src/IM/ios/NanoIM/Features/Auth/TeamInvite.swift` 通过 `queryItems?.filter({ $0.name == "invite" }).count == 1` 解析，已天然接受额外 `&agent=` 参数不报错——**无需改动原生 iOS 业务代码，仅刷新契约生成文件**。

### 相关历史

- `feat-1170-settings-center-and-team-ia`（已归档）：收口了导航与设置中心，保留了 `/settings/remote-access`；本 unit 在其基础上将 Solo → Team 建团/邀请能力提升为统一轻弹窗闭环，并让 `/settings/remote-access` 回归「多设备与远程连接」本职。

## 架构总览

- **Before**：Solo 界面无常驻邀请入口；建团、轮换与关闭邀请均埋在 `/settings/remote-access` 第 3 步且需先手动开启第 1 步网络开关；`CollaborationScopeField` 在 Solo 下整体隐藏；邀请链接不携带目标助手上下文。
- **After**：`AppShell` 全局托管单一 `<SoloTeamInviteModalHost />`，由团队切换器、Solo 左栏底部静默「邀请」图标（开团后自动收起并由「同事」页接棒）、`+` 菜单、普通数字员工配置页及多设备页顶部状态条共同唤起；弹窗内一键串行完成网络开启（显式校验 HTTP 200 软失败与目标通道 origin）、团队名保存、小团队开启与勾选助手升级，输出所见即所得完整邀请信息并内置「重新生成链接 / 关闭邀请」次级管理；被邀请人打开含可选 `agent` 参数的链接，经 `invite-preview` 安全校验（只返回公开签名 `signature`）后展示助手预览，密码/邮箱/OAuth 注册后自动直达该助手对话。

```mermaid
flowchart LR
  subgraph Entries["克制入口（对话区零打扰）"]
    E1["左上角团队切换器 (initialMode=switch)"]
    E2["Solo 左栏底部灰色邀请图标<br/>(开团后自动收起 -> 同事页接棒)"]
    E3["数字员工配置页<br/>协作可见范围旁分享按钮"]
    E4["多设备页顶部状态条<br/>管理邀请"]
  end

  Host["SoloTeamInviteModalHost<br/>(挂载于 AppShell)"]
  Hook["useSoloTeamInvite<br/>串行编排 + 软失败校验 + 幂等重试"]

  subgraph ExistingAPIs["既有接口 + 最小增量"]
    A1["Desktop Host IPC<br/>updateDesktopSoloNetwork"]
    A2["IM Server<br/>updateTeamSettings / updateSoloTeamHosting<br/>(enable / rotate / disable)"]
    A3["IM Server<br/>updateAgentConfig(confirm_scope_widen)"]
    A4["IM Server (扩展)<br/>GET /im/v1/auth/invite-preview?code&agent"]
    A5["IM Server<br/>POST /im/v1/conversations (direct)"]
  end

  Reg["RegisterPage / OAuth<br/>团队与公开签名预览 -> 直达对话"]

  E1 & E2 & E3 & E4 --> Host --> Hook
  Hook --> A1 & A2 & A3
  Host -. "完整邀请信息 (?invite&agent)" .-> Reg
  Reg --> A4
  Reg --> A5
```

## 关键决策

1. **在 `AppShell` 挂载单一 `<SoloTeamInviteModalHost />`，并显式拆分 `DesktopWorkspaceSwitchDialog` 的 `initialMode`**
   - **理由**：统一弹窗承接 5 处入口，避免重复挂载和路由切换中断；同时 `DesktopWorkspaceSwitchDialog` 现被 7 处复用且在 `!hasRemotes` 时默认直达加入表单（已有回归测试断言）。新增 `initialMode?: "switch" | "join"`：左上角团队切换器与「切换团队」传 `"switch"`（Solo 所有者态默认展示「当前团队 + 邀请同事，开启小团队 + 加入其他团队」，非 Solo 远端团队仅展示团队列表与「加入其他团队」），而 `+` 菜单「加入团队」/`OnboardingPage` 等传 `"join"` 维持零回归直达表单。
   - **拒绝备选**：修改 `DesktopWorkspaceSwitchDialog` 全局默认行为（会破坏「加入团队」单步直达体验与既有单测）。

2. **助手权限区块采用「三态诚实展示 + 只升不降 + 放宽风险提示」，且严格保护新建页与详情页草稿**
   - **理由**：新同事刚加入不在任何私密群，只有 `team` 档位立即可用；弹窗内如实展示每名普通数字员工当前权限（`私有` / `项目级` / `已团队公开`），勾选代表显式确认升级为 `team`（传 `confirm_scope_widen: true`），不勾保持原状绝不降级 `project`；只要勾选列表包含至少 1 个 `owner_only` 普通助手，就地展示一行放宽风险披露（记忆、工作区与工作记录将对团队成员可见，私人聊天与 PA 仍仅自己可见）；PA 默认排除，0 普通数字员工时隐藏该区块。
   - **`CollaborationScopeField` 与详情页联动约束**：`isSoloPersonalOnly` 下仅当 `Boolean(agentId && !personal)` 渲染只读「当前：私有」+「分享给同事」按钮（`agent-create-page.tsx` 无 `agentId` 与 PA 仍返回 `null`）；已开团态对普通数字员工保留原三态 `<select>` 并在旁侧提供「分享给同事 / 获取分享链接」。弹窗成功升级某助手后失效 `["settings", "agents", agentId]` 等查询；`agent-detail-page.tsx` 收到服务端新版 `profile_version` 且本地草稿未改动 `collaboration_scope` 时同步对齐 `draft.collaboration_scope` 与 `profile_version` 防止 409 冲突；若目标助手所属节点离线，弹窗内标记为「节点离线」并禁止勾选，避免误触发必败升级。

3. **连接方式置于主按钮上方，显式校验 `updateDesktopSoloNetwork` HTTP 200 软失败并补齐「已开团但网络关闭」恢复态**
   - **理由**：桌面宿主在 Tailscale 失败或局域网无可用地址时返回 HTTP 200 + `tailscale_error` / `active_share_origin: null`，不能依赖异常捕获判断是否成功；且双通道均开启时 `active_share_origin` 优先 Tailscale，前端必须按用户所选通道取对应 origin（选局域网取 `primary_lan_origin`，选 Tailscale 取 `tailscale_origin`）。当 `invite_enabled === true && !activeShareOrigin`（例如用户后来在多设备页关闭了全部网络入口）时，弹窗切入“重新开启网络入口”态，在主按钮上方提供同样的两段连接切换或中性局域网展示，点一下即恢复网络并呈现完整邀请信息。
   - **非宿主浏览器边界**：`isSoloOwnerSession && !isSoloHostDesktop`（如已配对手机浏览器）无法调桌面 IPC，跳过网络开关步骤，直接复用非回环 `window.location.origin`。

4. **所见即所得单一「复制邀请信息」主按钮 + 保留「重新生成链接 / 关闭邀请」次级管理 + 剪贴板真实反馈**
   - **理由**：去掉互相竞争的双复制按钮，弹窗底部直接展示完整可划选的邀请文案与链接 + 按需展开的二维码 + 唯一主按钮；若在已开团态修改了「团队名称」或新勾选了待升级助手，点击主按钮先自动调用 `PUT /im/v1/team/settings` 与 `updateAgentConfig` 持久化生效后再复制（失败则原位报错不误复制不一致文案）。在主按钮下方以低权重次级行提供「重新生成链接」（`rotate_invite: true`）与「关闭邀请」（二次内联确认后 `invite_enabled: false`），完整守住既有安全治理契约。剪贴板写入使用 `useClipboardWrite`：仅写入成功才原位提示「已复制邀请信息 ✓」，写入被拒时保持已开启态并渲染 `ManualCopy` / 手动复制提示，绝不误报已复制；弹窗状态反馈固定在顶部不遮挡主按钮，展开二维码时整个弹窗平滑滚动而不挤压助手列表。

5. **扩展 `invite-preview` 仅返回公开签名 `signature`（严禁暴露私有 `description`），并闭合密码、邮箱与 OAuth 直达对话链路**
   - **理由**：按 `docs/specs/im/agents-nodes.md:1595-1609`，`agent_profiles.description` 仅主人可见，公开简介只能读取 `agent_signatures.signature`；同时须对齐 `contacts.ts:38-51` 校验 `space_id = 'company:default'` 与 owner 真人账号 `membership_status = 'active'`，以及整数 `avatar_variant (0..23)` 类型。注册完成后（密码、邮箱验证码或 OAuth），只要账号已 `active` 且无更高优先级的 `/bind/confirm` 回跳路径，均创建/打开与目标助手的 1v1 对话并失效 `["chat", "conversations"]` 缓存，任何异常静默回退到常规 `/chat` 或 `/onboarding`。

## 接口与数据流

### 1. 共享契约与查询白名单增量

- `packages/product-contracts/src/im-http-query.ts`：
  ```ts
  'GET /im/v1/auth/invite-preview': fields(['code'], ['agent']),
  ```
- `packages/product-contracts/src/im-identity-http.ts`：
  ```ts
  export const invitePreviewAgent = z.object({
    agent_id: z.string(),
    display_name: z.string(),
    signature: z.string().nullable().optional(),
    avatar_variant: z.number().int().min(0).max(23).nullable().optional(),
  });

  // identityHttp.invitePreview
  query: z.object({
    code: z.string().max(128),
    agent: z.string().max(128).optional(),
  }),
  response: z.object({
    valid: z.boolean(),
    team_name: z.string(),
    inviter_display_name: z.string().optional(),
    agent: invitePreviewAgent.optional(),
  }),
  ```
- `identityRequests.invitePreview(code: string, agent?: string)` 与 `previewInvite(code: string, agent?: string)` 保持第二参数可选；同步运行 `npx tsx scripts/generate-client-contracts.ts` 更新 Swift 与验证器产物。

### 2. 服务端公开助手白名单查询（`apps/im-server/src/identity-routes.ts`）

仅当 `identity.checkInviteCode(input.code)` 有效且 `input.agent?.trim()` 非空时执行只读查询（owner 解析口径与 `contacts.ts:38-51` 一致）：

```sql
SELECT p.agent_id, p.display_name, s.signature, p.avatar_variant, p.owner_id
FROM agent_profiles p
LEFT JOIN agent_signatures s ON s.agent_id = p.agent_id AND s.owner_id = p.owner_id
LEFT JOIN agent_lifecycle l ON l.agent_id = p.agent_id
LEFT JOIN personal_agent_bindings b ON b.agent_id = p.agent_id
WHERE p.agent_id = ?
  AND p.is_stale = 0
  AND p.space_id = 'company:default'
  AND COALESCE(p.collaboration_scope, 'team') = 'team'
  AND COALESCE(l.desired, 'enabled') = 'enabled'
  AND b.agent_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id = p.agent_id)
LIMIT 1
```

随后按 `contacts.ts:38-45` 查询该 `p.owner_id` 对应的首位真人 `users` 记录（`username NOT LIKE 'agent:%' AND username NOT LIKE 'shadow:%' AND username != 'system' ORDER BY rowid LIMIT 1`），仅当其 `membership_status === 'active'` 时返回 `{ agent_id, display_name, ...(signature ? { signature } : {}), avatar_variant }`；否则省略 `agent`。

### 3. 桌面与 Web 邀请链接解析与 OAuth 透传

- `desktop/team-invite.ts`：`TeamInviteTarget` 新增 `agentId?: string`；允许查询键集合为 `{"invite"}` 或 `{"invite", "agent"}`（各至多 1 次，`agent` 匹配 `/^[A-Za-z0-9._-]{1,128}$/`）；`joinDesktopInvite` 与 `TeamInviteForm` 同源导航保留 `&agent=...`。
- `register-page.tsx`：
  - `invitePreview` 状态键由 `{ code }` 升级为 `{ code, agentId }`，防止切换 `agent` 参数时命中陈旧缓存；
  - 密码/邮箱注册成功后，在 `accountEnabled(user) && !from.startsWith("/bind/confirm") && invitePreview?.agent` 时调用 `createConversation({ type: "direct", title: agent.display_name, participants: [{ type: "agent", id: agent.agent_id }] })` + `queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] })` 并 `navigate('/chat/' + chat.id, { replace: true })`（任何失败安全回退至 `destination`）；
  - OAuth 启动（`handleOAuth`）在 `!from.startsWith("/bind/confirm") && invitePreview?.agent` 时将安全站内 `returnTo` 设为 `/chat?openAgent=${encodeURIComponent(invitePreview.agent.agent_id)}`；`oauth-complete-page.tsx` 在账号已 `active` 且 `safeNext.startsWith("/chat?openAgent=")` 时与 `/bind/confirm` 同级豁免新用户 `/onboarding` 重定向，直达 `safeNext`；`ChatWorkspacePage` 消费一次 `openAgent` 时先从可见 Agent 联系人（`listContacts("", "agent")`）匹配该 `agent_id` 并取其非空 `display_name`（满足 `apps/im-server/src/messaging.ts:610-612` 非空 `title` 约束）再调用 `createConversation` 建直聊并 `replace` 清理查询参数（目标助手不可见或失败时静默清理参数并留在 `/chat`）。

### 4. 一键开启、轮换与分享主流程时序

```mermaid
sequenceDiagram
  actor Owner as Solo 所有者
  participant Modal as SoloTeamInviteDialog
  participant Host as Desktop Host IPC
  participant IM as IM Server
  actor Teammate as 被邀请同事
  participant Reg as RegisterPage

  Owner->>Modal: 改团队名 / 勾待公开助手 / 选连接方式并点主按钮
  opt 团队名与当前值不同
    Modal->>IM: PUT /im/v1/team/settings { name }
    IM-->>Modal: 更新团队名
  end
  opt 桌面宿主且目标通道未就绪
    Modal->>Host: updateDesktopSoloNetwork({ tailscale_enabled / lan_enabled: true })
    Host-->>Modal: 200 OK { tailscale_error?, tailscale_origin?, primary_lan_origin? }
    Note over Modal: 显式校验目标通道无 error 且 origin 非空<br/>不满足则中止并原位报错重试
  end
  opt 小团队邀请未开启
    Modal->>IM: PUT /im/v1/solo/team-hosting { invite_enabled: true }
    IM-->>Modal: invite_code / invite_url
    Modal->>IM: GET /im/v1/auth/me (刷新 team 投影解锁同事 Tab)
  end
  loop 每个勾选且尚未 team 的在线普通数字员工
    Modal->>IM: updateAgentConfig(id, { collaboration_scope: "team", confirm_scope_widen: true })
  end
  Modal-->>Owner: 按所选通道拼装完整邀请信息并写剪贴板（剪贴板被拒则提示手动复制）

  opt 后续安全管理
    Owner->>Modal: 重新生成链接 / 关闭邀请
    Modal->>IM: PUT /im/v1/solo/team-hosting { rotate_invite: true } 或 { invite_enabled: false }
  end

  Owner-->>Teammate: 发送完整邀请信息 (?invite=code&agent=id)
  Teammate->>Reg: 打开分享链接
  Reg->>IM: GET /im/v1/auth/invite-preview?code=code&agent=id
  IM-->>Reg: { valid: true, team_name, inviter_display_name, agent?: { display_name, signature, avatar_variant } }
  Reg->>IM: 账号密码 / 邮箱验证码 / OAuth 完成注册
  opt 有效 preview.agent 且无 /bind/confirm 优先回跳
    Reg->>IM: POST /im/v1/conversations { type: "direct", participants: [{ type: "agent", id }] }
    IM-->>Reg: conversation.id (失败则安全回退常规落点)
  end
  Reg-->>Teammate: 直达 /chat/<conversation.id>
```

### 5. 失败幂等恢复约束

`useSoloTeamInvite` 逐步检查最新服务端/宿主状态，重试时自动跳过已生效步骤：
- 团队名已保存则不重复提交；
- 目标网络通道已就绪则不重复关闭或覆盖；
- 若多个勾选助手中仅部分升级失败（例如某助手节点离线），明确在原位错误提示中列出具体失败助手名称与原因，保留未完成勾选项供重试，已成功升级的助手立即切换为「已团队公开」；
- 若业务开启全部成功但仅剪贴板写入被拒，保持已开启结果视图，展示 `ManualCopy` 手动复制提示，绝不误报「已复制」或引导重跑开启。

## 前端原型

- **要通过原型判断的设计决定**：
  1. Solo 常驻邀请入口的克制位置与生命周期（对话区零打扰、团队切换器并列项 + 左栏底部静默灰色「邀请」图标，开团后自动收起并由「同事」Tab 接棒）；
  2. 「邀请同事」独立弹窗的三态权限诚实呈现（只升不降、不降级项目级、勾选私有助手显示放宽风险披露、PA 排除、0 数字员工隐藏）；
  3. 主按钮上方连接方式呈现（Tailscale 就绪两段切换「Tailscale 跨网 | 局域网」、局域网中性文案 + 折叠「需要跨网访问？」、已开团但网络关闭的恢复态）；
  4. 所见即所得完整邀请信息框 + 按需二维码 + 单一「复制邀请信息」主按钮（含修改团队名持久化、顶部非遮挡反馈）+ 次级「重新生成链接 / 关闭邀请」控制；
  5. 普通数字员工配置页只读/三态分享入口、瘦身后多设备页与被邀请人落地页。
- **原型入口**：[prototype.html](prototype.html)（含深色评审顶栏、橙色仅演示控件与零布局抖动的橙色虚线变更标注开关）。
- **用户目标与体验方案**：Solo 用户从原生组织入口或数字员工配置页 1 次点击呼出轻弹窗，看清隐私边界、权限变化与连接方式后 1 键开启并复制完整邀请信息；同事打开链接即明确看到团队与助手公开简介，免审批加入后直达对话。
- **呈现方式与覆盖范围**：现有 Crewden Desktop 主界面背景 + 可交互增量（团队切换器、邀请弹窗全状态、智能体配置页分享入口、瘦身后多设备页）+ 被邀请人落地与首屏对话连续旅程。
- **交互边界**：聊天发送区、「任务」Tab、多设备页手机/节点配对按钮与「加入其他团队」表单为静态背景；网络耗时、软失败报错、团队名保存与剪贴板复制在原型内为本地模拟；iOS 原生页与移动端窄屏不在本原型范围内。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| `AppShell` 左侧栏 + `DesktopRailWorkspacePill` + `DesktopWorkspaceSwitchDialog` | 88px `#f7f5fc` 左侧栏，Solo 隐藏「同事」Tab，团队切换器在 `!hasRemotes` 时直跳「加入团队」表单 | 沿用 Crewden 原生紫白配色与纯净聊天区；拆分切换与加入模式，在 Solo 下补齐自然邀请入口且保持「加入团队」快捷项零回归 | 团队切换器以 `initialMode="switch"` 并列「邀请同事」与「加入其他团队」；Solo 下头像上方放同样式静默灰色「邀请」图标，开团后收起并在 `PeopleDirectoryPage` 提供「邀请同事」按钮 |
| `ChatWorkspacePage` 聊天列表与 `+` 菜单 | 干净会话列表 + `+` 菜单（旧「邀请同事 / 多设备」跳转 `/settings/remote-access`） | 沿用「对话优先」，绝不加推广卡片或内嵌分享条；统一 `+` 菜单项文案与目标 | 聊天区零新增视觉噪声；`+` 菜单改为「邀请同事」直开统一弹窗，「加入团队」维持 `initialMode="join"` |
| `AgentDetailPage` → `CollaborationScopeField` | Solo 个人模式下整体 `return null` 隐藏；团队模式下数字员工三态、PA 两态；与 `agent-create-page.tsx` 共用组件 | 保护新建页与 PA 默认私有规则不变；补齐已有数字员工的场景化分享抓手 | Solo 下仅 `Boolean(agentId && !personal)` 渲染只读「当前：私有」+「分享给同事」；已开团态在原三态 `<select>` 旁附次级按钮；同步 `profile_version` 防草稿冲突 |
| `RemoteAccessPage`（`/settings/remote-access`） | 标题「多设备与团队邀请」，第 3 步右下角大卡片承载开关/轮换/助手列表，含「同 Wi-Fi」旧文案 | 保留网络开关、手机/节点配对与 7×24 Docker 导出；剥离唯一建团入口并把开关/轮换迁入统一弹窗 | 标题回归「多设备与远程连接」，顶部以简洁状态条 +「管理邀请」呼出统一弹窗，全页及配对提示统一「局域网」与新页名 |
| `RegisterPage`（`/register?invite=...`） | 预检仅返回团队名与邀请人，注册后跳 `/chat` 或 `/onboarding` | 沿用免审批邀请校验与限流；补齐公开签名预览与密码/邮箱/OAuth 全路径直达对话 | 展示可选公开助手预览卡（只用 `signature`），注册成功自动建直聊跳转 `/chat/:id`，异常时安全回退 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| Solo 左栏底部静默「邀请」图标 + 团队切换器并列「邀请同事」 + 聊天区零新增元素 + 开团后收起并由「同事」页接棒 | `must-match` | `AppShell` / `DesktopWorkspaceSwitchDialog` / `PeopleDirectoryPage` | Desktop `1280×800`、`960×680`（Solo 个人态 & 已开团态） | `M1-R1`, `M1-W2` |
| 「邀请同事」弹窗：团队名持久化 + 三态诚实展示只升不降（含 `项目级` 保留、勾选 `私有` 展示放宽提示、PA 排除、0 数字员工隐藏） | `must-match` | `SoloTeamInviteDialog` | Desktop `1280×800`（含三态助手 / 仅 PA） | `M1-R2`, `M1-W2` |
| 「邀请同事」弹窗：主按钮上方连接方式（Tailscale 两段切换 / 局域网中性文案 + 折叠「需要跨网访问？」/ 已开团断网恢复态）+ 失败原位重试 | `must-match` | `SoloTeamInviteDialog` | Desktop `1280×800`（Tailscale / 局域网 / 已开团断网 / 失败重试） | `M1-R2`, `M1-W2` |
| 「邀请同事」弹窗已开启态：所见即所得邀请信息框 + 按需二维码（不挤压助手列表）+ 单一「复制邀请信息」主按钮（非遮挡反馈）+ 次级「重新生成链接 / 关闭邀请」 | `must-match` | `SoloTeamInviteDialog` | Desktop `1280×800`、`960×680`（3+ 助手 + 展开二维码态） | `M1-R2`, `M1-W2` |
| 普通数字员工配置页「协作可见范围」旁次级「分享给同事 / 获取分享链接」入口（Solo 新建页与 PA 排除） | `must-match` | `/settings/agents/:id` | Desktop `1280×800`（Solo 态 & 已开团态；数字员工 vs PA vs 新建页） | `M1-R3`, `M1-W2` |
| 被邀请人 `/register?invite=...&agent=...` 公开助手预览卡 + 注册直达对话（及目标助手失效回退） | `must-match` | `/register` | Web/Desktop `1280×800`（公开助手 / 通用链接 / 私有或不存在助手） | `M1-R4`, `M1-W1`, `M1-W2` |
| 瘦身后「多设备与远程连接」页顶部小团队状态条 + 统一「局域网」文案 | `may-adapt` | `/settings/remote-access` | Desktop `1280×800`（保留既有双栏卡片响应式换行） | `M1-R5`, `M1-W2` |
| 原型顶部深色评审栏、橙色演示控件与虚线标注框 | `out-of-scope` | 仅原型评审外壳 | N/A（真实产品不含任何评审外壳） | N/A |

### 原型走查

- **实际渲染与走查范围**：使用 Playwright 无头 Chromium 在 `1320×920` 与 `960×680` 视口逐屏渲染并实操验证了：标注开/关切换（0px 布局漂移）、Solo 个人态左栏与底部「邀请」图标、Tailscale 两段连接切换、已开团含三态助手勾选私有触发放宽风险提示、团队名编辑保存、展开二维码且不挤压助手列表、顶部非遮挡 Toast、重新生成链接与关闭邀请、已开团但网络关闭恢复态、仅 PA 隐藏助手列表态，以及被邀请人落地页；全程 0 控制台错误。
- **当前产品对照及代表性截图**：本轮原型文件即 [prototype.html](prototype.html)（可直接用浏览器或 Playwright 打开复现）；作者走查截图保存在当前会话 scratch 目录 `/Users/czj/.gemini/antigravity/brain/bf3e6908-f59c-46d8-bfb8-8799bafee673/scratch/`（`v5-seg-tailscale.png`、`v6-r2-modal-qr-toast.png`、`v6-r2-network-recovery.png`、`v3-pa-only-modal.png`、`06-invitee-landing.png`）。
- **体验判断与修正**：历经用户共审与 Gate 2 R1 独立审查，累计修正 8 处体验缺陷（移除聊天区促销元素；二态改三态只升不降并补私有放宽风险提示；合并为单一所见即所得「复制邀请信息」并补团队名持久化；修正「同 Wi-Fi / 异地 / 未检测到 Tailscale」文案；两段连接切换提至主按钮上方并补「已开团但网络关闭」恢复态；补回「重新生成链接 / 关闭邀请」控制；Toast 改至顶部不遮挡主按钮；展开二维码时整弹窗平滑滚动不挤压助手列表）。
- **未验证项**：真实 Tailscale CLI / 桌面宿主网络切换与原生剪贴板 API 行为留待 M1 真实环境验证。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与边界 | 验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | 实现 `SoloTeamInviteDialog`、常驻入口、数字员工配置页分享入口、多设备页瘦身与 `/register` 公开签名预览及直达对话 | `pnpm --filter @nano/im-frontend test` + 隔离 Chromium 端到端旅程验收 |
| `Desktop (macOS)` | `shared` | 主窗口 WebView 直接复用 `src/IM/frontend` 构建产物及既有 `soloNetwork` / `updateSoloNetwork` IPC，无 Rust 宿主改动 | 同 Web 共享验证；`review.md` 记录桌面原生「剪贴板」验收（实测或明确缺口） |
| `Desktop (Windows)` | `shared` | 同 macOS，主窗口 WebView 复用 `src/IM/frontend` 与既有 `soloNetwork` IPC，无 Windows 原生改动 | 同 Web 共享验证；`review.md` 记录桌面原生「剪贴板」验收（实测或明确缺口） |
| `iOS` | `platform-exempt` | 原生 iOS 客户端无本机 Solo 托管宿主，不承载 Solo 建团与网络开关；既有 `TeamInvite.swift` 已天然接受可选 `&agent=` 参数，`GeneratedContracts.swift` 与 `NativeHTTPValidation.js` 随契约脚本同步刷新 | `npx tsx scripts/generate-client-contracts.ts` 契约一致性检查；`review.md` 按 `check_platform_parity.py` 旅程门禁补齐 `account/iOS`、`settings/iOS` 及 `account/Web` 的 `retained` 核对行 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 无节点执行运行时、配置或 CLI 变更 | 无 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Group 1 · 代码与契约审查 | `im-http-query.ts` 与 `im-identity-http.ts` 契约增量与生成产物一致性、`invite-preview` 仅返回公开 `signature` 与 owner-active/`company:default`/非 PA 过滤、`parseTeamInviteInput` 校验、`useSoloTeamInvite` HTTP 200 软失败与幂等重试、三态只升不降与轮换/关闭邀请控制、以及 delta-spec 合并准确性 | `change-code-review`（Stage 4） | 审查完整 git diff、三包单测与三份 delta-spec，核验 `docs_check.py` / `check_source_size.py` / `check_platform_parity.py`（含 `review.md` `retained` 表） |
| Group 2 · 前端体验与端到端旅程审查 | Solo 入口克制度、弹窗三态诚实呈现/放宽提示/两段连接切换/所见即所得单一复制（含剪贴板失败兜底）/轮换与关闭邀请/失败原位重试/二维码滚动、数字员工配置页与新建页隔离、原多设备页瘦身与局域网文案，以及「所有者一键分享 → 同事注册直达对话」全链路闭环 | `frontend-experience-review` + `product-journey-review`（Stage 4，同组共享隔离运行现场） | 启动隔离 E2E IM + 前端服务，在 Chromium（`1280×800` 及窄宽 `960×680`）实操全路径，留存截图、关键旅程录屏及 `review.md` 桌面剪贴板验收记录 |

**关键旅程录屏**：录制 2 条关键旅程（Web/Desktop Chromium `1280×800`，无需前后对照，保存至本机 evidence 缓存目录不入库）：① Solo 模式下通过左栏底部「邀请」与数字员工「分享给同事」一键开启并展示所见即所得邀请信息（含开团后「同事」Tab 接棒收起底部图标及重新生成/关闭控制）；② 新同事打开带目标数字员工的分享链接，在注册页查看助手公开签名简介、完成注册并自动直达与该助手的一对一对话。

## 契约层增量 (delta-spec)

- **IM - Desktop Client**：[specs/im/desktop-client.md](specs/im/desktop-client.md)（目标 `docs/specs/im/desktop-client.md`）
- **IM - Auth & Tenancy**：[specs/im/auth-tenancy.md](specs/im/auth-tenancy.md)（目标 `docs/specs/im/auth-tenancy.md`）
- **IM - Agents & Nodes**：[specs/im/agents-nodes.md](specs/im/agents-nodes.md)（目标 `docs/specs/im/agents-nodes.md`）
- **其他包（Node / PA / Channels / DSH Integration）**：`no spec delta`

## 风险与回退

- **风险 1：桌面网络 IPC 返回 HTTP 200 软失败或双通道 origin 不匹配**。
  - **缓解**：`useSoloTeamInvite` 显式校验 `tailscale_error` 与目标通道 origin 非空，并按所选通道拼接链接，不盲信 HTTP 200 或默认 `active_share_origin`。
- **风险 2：`invite-preview` 暴露私有 `description` 或停用成员助手**。
  - **缓解**：SQL 仅联查 `agent_signatures.signature` 绝不读 `description`，并校验 `space_id = 'company:default'`、owner `active`、未停用、未删除、非 PA 与 `collaboration_scope = 'team'`；保留原有 `30/60s` 限流。
- **风险 3：多步开启部分成功或详情页草稿版本冲突**。
  - **缓解**：每步实时更新缓存，失败保留用户输入与未完成勾选项并点名具体失败助手供重试；`agent-detail-page.tsx` 对无冲突的外部 `collaboration_scope` 变更同步对齐 `profile_version`。
- **回退方案**：新增弹窗与 `invite-preview` 可选 `agent` 字段完全向后兼容，可整单 `git revert` 无损回退，无数据库 schema 变更。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E IM + 前端同源服务 | `./scripts/e2e-down.sh --wt /tmp/nano-e2e-1181` | `./scripts/e2e-up.sh --wt /tmp/nano-e2e-1181 --profile daily` | `curl -fsS http://127.0.0.1:<im_port>/health` 返回 `{"status":"ok"}` |

**Review 驱动方式**：
- 单元测试覆盖 `im-http-query.ts` / `im-identity-http.ts` 契约、`apps/im-server` `invite-preview` 白名单过滤（含私有 `description` 不外泄、停用 owner、整数 `avatar_variant`、`project`/`owner_only`/PA 过滤）及 `src/IM/frontend` 全部弹窗/入口/解析/注册/OAuth 落点逻辑。
- 端到端产品与体验验收基于隔离 E2E 服务，使用 Playwright/Chromium 在 `1280×800` 与 `960×680` 实操全链路，并在 `review.md` 补齐 `check_platform_parity.py` 旅程 `retained` 表与 `剪贴板` 桌面原生验收记录。

**验收前置**：无仓库外私有凭据或外部账号前置（复用隔离 `--profile daily` 模板与无头 Chromium）。

## Milestones

单 M1 交付：契约与查询白名单扩展、服务端公开签名过滤与前端邀请弹窗/入口/落地页构成同一条端到端闭环，体量紧凑且强耦合，无需拆分为多阶段。

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| `M1-solo-team-invite-and-share` | — | A | `packages/product-contracts/src/im-http-query.ts`; `packages/product-contracts/src/im-identity-http.ts`; `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`; `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`; `apps/im-server/src/identity-routes.ts`; `src/IM/frontend/src/features/team-invite/**`; `src/IM/frontend/src/app/shell/app-shell.tsx`; `src/IM/frontend/src/desktop/desktop-workspace-switch-dialog.tsx`; `src/IM/frontend/src/desktop/team-invite.ts`; `src/IM/frontend/src/features/chat/chat-workspace-page.tsx`; `src/IM/frontend/src/features/chat/components/new-conversation-menu.tsx`; `src/IM/frontend/src/features/people/people-directory-page.tsx`; `src/IM/frontend/src/features/settings/agents/agent-behavior-fields.tsx`; `src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx`; `src/IM/frontend/src/features/settings/remote-access/remote-access-page.tsx`; `src/IM/frontend/src/features/auth/auth-api.ts`; `src/IM/frontend/src/features/auth/register-page.tsx`; `src/IM/frontend/src/features/auth/oauth-complete-page.tsx`; `src/IM/frontend/src/features/auth/team-invite-form.tsx`; `src/IM/frontend/src/features/auth/pair-redeem-page.tsx`; `src/IM/frontend/src/features/navigation/in-app-im-link.test.ts`; `src/IM/frontend/src/i18n/{zh,en}.json`; 对应单测 | **`[reviewer]`** `M1-R1`: Solo 模式下聊天区零新增元素，团队切换器（`initialMode="switch"`）并列「邀请同事」与「加入其他团队」（「加入团队」入口仍直达表单），左栏底部显示静默灰色「邀请」图标，开团后原生「同事」Tab 出现、底部图标自动收起且「同事」页提供继续邀请入口；`M1-R2`: 「邀请同事」弹窗支持团队名编辑与持久化、三态权限如实展示只升不降（不降级项目级、勾选私有助手显示放宽提示、离线助手禁勾提示、PA 排除、0 数字员工隐藏）、主按钮上方连接方式选择（Tailscale 两段直选 / 局域网中性文案+折叠跨网说明 / 已开团断网恢复态）、HTTP 200 软失败与业务失败原位报错重试不丢输入（点名失败助手）、所见即所得完整邀请信息框+平滑滚动二维码+单一「复制邀请信息」主按钮（剪贴板拒绝时走手动复制不误报、反馈不遮挡按钮）+ 次级「重新生成链接 / 关闭邀请」控制；`M1-R3`: 已有普通数字员工配置页在 Solo 下只读展示「私有」+「分享给同事」、已开团态在原三态下拉旁附次级分享按钮（升级后详情页同步版本不发生草稿冲突），新建助手页与 PA 配置页无此入口；`M1-R4`: 同事打开带公开数字员工链接在 `/register` 看到团队名、邀请人与助手公开签名（绝不泄露私有 `description`），免审批经密码/邮箱/OAuth 注册后直达与该助手的一对一对话并刷新会话列表（`/bind/confirm` 保持优先），通用链接或私有/停用/不存在助手不泄露信息并安全回退常规落点；`M1-R5`: `/settings/remote-access` 瘦身为「多设备与远程连接」+ 顶部简洁状态条「管理邀请」，全流程及配对提示统一消除「同 Wi-Fi」「邀请异地同事」「未检测到 Tailscale，仅…」与旧页名残留。<br>**`[worker]`** `M1-W1`: `packages/product-contracts` 构建与 `generate-client-contracts.ts` 产物一致，`apps/im-server` `invite-preview` 单测覆盖公开签名返回、整数 `avatar_variant`、不返回 `description`、owner 非 `active`、`space_id`、私有/项目级/PA/停用/待删除/无效邀请码全部分支；`M1-W2`: `src/IM/frontend` 新增并全绿运行邀请弹窗（含 HTTP 200 软失败、双通道 origin、已开团断网恢复、轮换/关闭邀请、剪贴板失败兜底、团队名保存、三态只升不降、0 数字员工隐藏）、入口生命周期与 `DesktopWorkspaceSwitchDialog` 模式拆分、`parseTeamInviteInput` 兼容 `&agent=`、`RegisterPage`/OAuth 助手预览直达与回退及多设备页瘦身单测，附原型对齐截图/录屏证据；`M1-W3`: `review.md` 补齐 `check_platform_parity.py` 旅程 `retained` 表（`account/Web`、`account/iOS`、`settings/iOS`）与桌面原生 `剪贴板` 验收表，`python3 scripts/docs_check.py`、`python3 scripts/check_source_size.py --base-ref origin/develop`、`python3 scripts/check_platform_parity.py --base-ref origin/develop`、`python3 scripts/check_desktop_acceptance.py --base-ref origin/develop` 全数通过且工作区无未清理临时资源。 |
