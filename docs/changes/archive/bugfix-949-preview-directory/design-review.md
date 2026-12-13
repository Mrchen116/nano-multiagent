# 预览版建群与同事目录设计审查

## Round 1

- reviewer target: Codex /root/preview_949_design · 822c6e884（基线 dd6d4cb25）
- review_mode: full
- mode_reason: R1 首审，核对 incident、设计、现行契约与实际入口。
- started_at: 2026-12-13T06:29:34+09:00
- completed_at: 2026-12-13T06:30:39+09:00
- duration: 65s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- **建群入口与所有权**。ChatListView.swift:166 当前只向 NewChatView 传登录用户 id。IMAuthModels.swift:3–8 提供对应 owner_id，CommonModels.swift:37–49 提供联系人两类归属字段。实施时从这个装配点传入登录人归属即可，不能把用户 id 直接与 owner_id 比较。NewChatView.swift:11、41–44、109–115、145–146 与 ChatAPI.swift:12–18 证实公开预填贯穿显示、确认重试和发包。design.md:29–30 将手选与推导分开，可随添加、移除同事自动重算，保留有效手选，受限时锁私密，并隔离私聊。
- **最终裁决与 Web 复用**。apps/im-server/src/messaging.ts:528–554、571–579 已按成员归属和协作范围裁决默认值、拒绝受限公开并校验跨群确认。Web 的 new-group-modal.tsx:35–45 与 chat-workspace-page.tsx:1769 起已有明确选值路径，chat-api.ts:283–293 才是未选时补公开的通用入口。去掉回填可直接沿用 IM 默认规则，无需修改授权、历史数据或上报端。
- **同事目录与竞争条件**。App.tsx:17 全局挂载 useMembershipCache，router.tsx:104 装配 /people。people-directory-page.tsx:33–42、166、177 读取按账号与搜索词分开的分页及其中 PA、普通助手。use-membership-cache.ts:87–105 当前仅匹配 contacts。design.md:31、35 共享解析及在途校验，可在当前各页已有助手行补写状态，区分缺失和 null，保留游标。迟到回复后复用当前数据匹配，避免重放旧行。撤权仍由 contact-updates.ts:54–70 取消旧查询并移除条目。继续用 avatar.tsx:12–24 处理颜色，无需第二条事件流或额外整页请求。
- **契约与边界**。conversations-messages.md:599–605、623，ios-client.md:267 和 web-chat-ux.md:992 已覆盖群默认、锁定、访问和同事头像三态。无 spec delta 合理。省略未选字段交由 IM 判断或按同样的成员规则显式计算，均可用实际权限核对。未见需要一次性迁移、模型上下文审查或额外原型的变化。
- **旅程、体验与里程碑**。design.md:37–65 的 G1 覆盖两个可见结果。原生从建群控件到实际请求再到非成员读权限，Web 从 Gateway 事件到不刷新页面的黄、绿、灰，均安排隔离环境和修前修后录屏。共享 Desktop 沿用 Web，节点行为不变。M1 单组无并行冲突，分页搜索、在途旧响应、跨账号和撤权反例由回归与独立复验覆盖。本轮仅评估方案和验证方法，实际画面、操作与权限结果留待实施后审查。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

无。

### Author Resolutions

R1 无待改项。按已审设计从 ChatListView 传递主人的 owner_id，保留与用户 id 的区别。
