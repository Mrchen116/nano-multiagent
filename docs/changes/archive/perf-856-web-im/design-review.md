# 设计审查

## Round 1

- Reviewer target 为独立 Gate 2 reviewer（Codex，design_review），设计版本 `cb88fb463`，产品基线 `0b411d1`。
- Review mode 为 full，本轮首次覆盖需求、设计、增量契约及两个 milestone。
- Started at `2026-12-03T13:18:46+09:00`。Completed at `2026-12-03T13:20:31+09:00`。Duration 为 1 分 45 秒。
- Verdict 为 **Issues Found，0 CRITICAL / 1 WARNING**。

### Coverage

- **消息定位。** 从 `app/router.tsx` 的聊天路由追到 `chat-workspace-page.tsx` 的 locator effect。搜索响应已经提供会话 ID、消息 ID 及适用的话题根，当前未命中的主消息经 `loadOlderMessages` 逐页恢复。IM 的 `listMessages` 先经 `s.access` 鉴权，再按会话与 rowid 选择主消息，投影摘要、配置分界、发送者视图和清理版本。由 IM 承担相邻查询，Web 分开保留历史窗口与实时消息，符合现有职责。方案涵盖命中高亮、双向继续阅读、清理、失权、失败重试和回到最新。既有话题与窄屏返回搜索契约仍适用。
- **同事目录。** 核对 `/people`、`AccountAvatarDirectory`、聊天工作区与 `contacts.ts` 的运行入口。现状是通用 API 每页 50 项，Web 遍历至最后一页才排序、按真人归组并显示。账号级头像提供者也会启动完整请求，聊天工作区每三秒重取。设计选择在 IM 复用可见性与 owner 身份规则生成按真人分页的数据，让 Web 渲染完整卡片、保留不同助手操作。全局头像与其他完整候选消费方均已识别。常驻页面的授权变化仍有下述缺口。
- **增量契约与体验。** `specs/im/web-chat-ux.md` 新增两条可观察结果，保留现行主消息搜索、目录、头像与历史阅读契约。按 ID 开窗以及固定大小请求整合已有时间线查询的实现都能满足增量。当前入口已具备原文高亮、搜索返回、同事卡片及助手动作，设计说明了历史与实时不可拼接及继续阅读路径，足以进入实现，无需为本轮计时单做原型。视觉协调和真实操作要在候选浏览器验证。
- **性能与验收。** 原始 `~/.cache/nano-evals/runs/im-web-perf-audit-20261203-0b411d1/samples.json` 区分了千条历史中目标可见与千人目录首行渲染，两者都含 100 ms 注入延迟。候选按同一点击、可见帧、缓存状态与请求延迟统计，并使新增的分页、定位接口承受同等延迟，即可判断两个 500 ms 目标。首屏可操作另由真实目录操作证明。M1、M2 可独立交付并共用代表性 Web 浏览器；均无一次性部署迁移。本轮未运行候选测量。

### Issues

**R1-W1 · 移除全目录轮询后，常驻页面缺少可兑现的权限刷新路径。** `design.md` 第 15 行依赖现有失效事件及重新进入、恢复。实际 `use-membership-cache.ts` 在连接恢复或 `user.profile_updated` 时刷新联系人，但其 `conversation.membership_changed` 分支只刷新聊天。更重要的是，公开助手改为私有时，`apps/im-server/src/collaboration.ts` 第 301–325、448–451 行只向受影响会话成员发送变更。与该助手从未聊过的同事可能已经在侧栏或目录看见它，却收不到任何撤权事件，维持同一页面和连接便可能一直看到已隐藏的条目。需要明确这类无会话受众的有界更新方式及其覆盖的已展示条目，例如只复核当前可见页，或由 IM 发出不含身份详情的目录失效通知。M2 增加一个针对性验证：浏览者保持页面打开，由另一账号收紧已展示助手，再观察条目撤下且没有恢复高频整目录读取。

首次审查，无历史问题待关闭。无其他建议。

#### Author Resolutions

R1-W1 accepted。设计增加已提交协作范围变化的无身份目录失效通知，覆盖未参加相关会话的团队浏览器，并明确分页撤项及断线恢复验证。

## Round 2

- Reviewer target 为独立 Gate 2 reviewer（Codex，design_review），复核设计版本 `4d4d99969`。
- Review mode 为 closure。变更只补充 M2 的联系人缓存失效与验证路径。其余设计、增量契约及 M1 性能验收判断沿用 Round 1。
- Started at `2026-12-03T13:24:02+09:00`。Completed at `2026-12-03T13:24:25+09:00`。Duration 为 23 秒。
- Verdict 为 **Approved，0 CRITICAL / 0 WARNING**。

### 历史问题闭环

**R1-W1 · closed。** Author Resolution 新增由中心向在线有效团队成员发送的不含身份信息的失效通知。复核 `apps/im-server/src/control.ts` 的实际提交流程，协作范围变化在数据库事务完成后交给 `publishScopeTransition`。现有 `gateway.broadcast` 支持按账号推送给在线浏览器，已有 `broadcastUserProfileUpdated` 演示了服务端按当前资格筛选可见受众，故中心具备覆盖从未与助手聊天的观看者的落点。Web 在全局 `useMembershipCache` 已订阅事件与连接恢复；`user-stream-runtime.ts` 每次连接均调用恢复订阅者。设计已明确按账号撤下旧页、从第一页重新授权读取，以及同一浏览者常驻时的撤项、再搜索和静置请求验收。该路径能关闭 Round 1 指出的持续陈旧窗口；产品运行结果由 M2 验证。
