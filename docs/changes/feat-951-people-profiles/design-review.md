# feat-951 Design Review

## Round 1

- reviewer: Codex /root/m11design，target: f610d6b3c（含 f74993b3f），integration_target: 1c90031dc
- review_mode: full，mode_reason: 独立新 unit 首审，指定 preview 提交尚未并入工作树，分别核对两侧实现与契约。
- started_at: 2026-12-13T15:51:07+09:00，completed_at: 2026-12-13T15:52:27+09:00，duration: 80s
- Verdict: Issues Found，1 CRITICAL / 2 WARNING

### Coverage 与证据

- 独立查看 feat942/m13/after/people-390.png 与 account-390.png。只有一位真人时，其名下九个助手已占满一屏。收起列表中的助手，在个人主页分组，保留本人同序与搜索命中是合理取舍。账号昵称下可复用表单保存，须延续 auth-tenancy.md:269–273 的草稿保护。旧图仅用于判断现状，M1 另交 Compare，新增页面标示原入口。
- 1c90031dc 的 messaging.ts:1553 经 peoplePage 取目录。contacts.ts:84–99 同时在排序与游标比较中把本人排在末尾，两处均需换为名字加 ID 的一致次序并覆盖跨页重名。复用 agent-directory.ts:32–64 的 owner_user_id 映射和按查看者批量权限，自览再限团队公开。目录继续分页、防抖、无健康轮询，单人详情独立读取。agents-list-page.tsx:21–56 复用已授权助手联系人，PA 分离，团队筛选不扩大权限。
- im-settings-http.ts:12–16、35 的账号读写为合适边界。可选签名、空串清除、旧客户端省略保留与启动升级可行，无外部一次性迁移。M1 单组无并行写入冲突，Web 和 Desktop 共用，原生兼容性需验证生成契约。未涉及模型输入和工具语义。已选独立代码审查、前端体验、真实旅程与录屏，须验证双身份更新、收权与重连及原试用数据隔离。

### 历史问题闭环

首次审查，无历史问题。

### Issues

- R1-C1 — design.md「接口与数据流」「风险与回退」尚未收口真人签名同步的接收权限和新详情撤权路径。1c90031dc 的 human-avatar-projection.ts:70–109 也向共享可读会话的参与者、审核待加入成员的管理员广播，不能直接附加仅目录获授权者可见的签名。contact-updates.ts:42–71 对 people-directory 下结果按分页结构 data.pages.map 处理，单人对象混入会在撤权时抛错，独立键若只沿用当前失效逻辑则会留下旧资料。请明确通过授权重读或按可见者裁剪事件更新，单人缓存怎样同步撤权、阻止旧回复回填和重连复核。验收须包含无目录资格但共享聊天者、项目权限收紧及已打开的资料页。
- R1-W1 — specs/im/web-chat-ux.md 仅 ADDED。1c90031dc 的 docs/specs/im/web-chat-ux.md:46–54、649–658 仍要求首批同事及关联助手立即操作、目录直接列账号和助手并一键私聊。按新设计只展示头像与名字会被原契约判为回归。请针对两处 MODIFIED 保留其他场景，明确默认列表、搜索及主页各自承担的动作，并保留分页、防抖和既有聊天权限。
- R1-W2 — design.md「前端原型」已作废旧演示，未提供可核对的新布局或交互示意。桌面双栏初始与选中、手机从搜索进入主页再返回、本人编辑与他人发消息、助手搜索跨我的和团队的结果归属均是本次新增决策。请以最小宽窄屏示意或可复用画面说明这些关系及操作顺序，避免把助手再次常驻平铺，或让跨组命中看似属于当前分组。无需预先实现后端。

Recommendations：无。

## Round 2

- reviewer: Codex /root/m11design，target: b45572b8b，previous_target: f610d6b3c，integration_target: 1c90031dc
- review_mode: closure，mode_reason: 复核 Round 1 三项修订，范围和权限模型未扩展。
- started_at: 2026-12-13T15:53:10+09:00，completed_at: 2026-12-13T15:53:33+09:00，duration: 23s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### 历史问题闭环

- R1-C1 — Author Resolution 见 design.md:52–53、68。签名不进入共享会话资料广播、标题补齐和 namesOnly，改走按权限裁剪的联系人差量或失效重读。单人资料使用独立的查看者和目标键，避开分页补丁。收权或重连时取消旧请求、重置并按有效身份重查。已打开页面、项目收紧及仅共享聊天者均列入验收。closed。
- R1-W1 — Author Resolution 见 specs/im/web-chat-ux.md:1–23。比对 1c90031dc 的同名文档 :46–54、649–658，两处 MODIFIED 均保留原有场景。首屏只列真人，主页承接账号、助手与私聊，保留搜索、防抖、分页、名片提及和语言切换。closed。
- R1-W2 — Author Resolution 见 design.md:55–69。独立查看 feat951/before/people-1280.png 和 search-390.png。前者一个成员下列出七个助手，后者搜「工程」仍须从整组挑选。新示意区分桌面默认选中首人与窄屏进退，明确本人编辑、别人发消息，以及跨组搜索时按归属标识、清空恢复原选择。足以指导实施，实际操作与新 Compare 留待验收。closed。

Issues：无。Recommendations：无。

## Round 3

- reviewer: Codex /root/m11design，target: bf6e8e5d7
- review_mode: delta，mode_reason: M2 仅调整访客助手资料，retained_from: Round 2，通讯录、签名同步与权限不变。
- started_at: 2026-12-13T16:17:49+09:00，completed_at: 2026-12-13T16:18:07+09:00，duration: 18s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- 独立查看 feat951/after/agent-390.png、agent-1280.png。访客页身份栏下重复头像，窄屏插画区约 290px，管理人入口与签名都占在插画内。保留页头签名，把管理人资料与给本人发消息放在独立一行，能让两种私聊对象可辨认。现有主人页头与访客原图足以评审取舍。
- agent-profile-page.tsx:103–153 分流主人、访客和工作视图。访客独立挂载 AgentCover，原修改只覆盖 agent-detail-page.tsx:1666 的主人概览。复用 agent-detail-navigation.tsx:85 的 OverviewSignature，限非 PA、非工作视图且公开签名非空。保留 ownerContact 对用户 ID 的校验及私聊权限，无需修改创建页 :653 的封面实例或数据协议。
- specs/im/web-chat-ux.md:41–43 与用户要求一致。沿用宽窄屏真实同事视角与操作复核，检查签名展开、空值、资料和私聊目标及工作页切换，更新 Compare 第 15–16 页。无迁移或模型输入变化。

历史问题均已关闭。Issues：无。Recommendations：无。

## Round 4

- reviewer: Codex /root/m11design，target: 317962cab
- review_mode: delta，mode_reason: M3 澄清签名、Work、断网展示边界，仅新增同客户端账号响应隔离。retained_from: Round 3，资料布局与操作未变。
- started_at: 2026-12-13T16:47:48+09:00，completed_at: 2026-12-13T16:48:07+09:00，duration: 19s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- 对照 docs/specs/im/auth-tenancy.md:162–169、apps/im-server/src/contacts.ts:40–58，普通助手按现有协作范围投影签名，PA 分支不返回签名。团队公开的普通全局助手 Work 与轨迹保持团队可见，PA Work 仍限主人。用户已确认离线时同账号可保留合法已读内容，明确失权后仍清除，服务端继续按当前资格授权。无新增权限层或在线校验。
- account-page.tsx:44、91–105、208–225 的两处成功回调均先取消共用资料查询并写回，之后才读取当前身份。按账号区分查询键并在共用写回步骤核对当前真人 ID，能避免 A 的响应干扰 B 的读取、缓存、身份和后续失效操作。保留 use-membership-cache.ts:150 的前缀失效及 account-security-card.tsx:31 的安全设置独立键，无需新增依赖或令牌代际。
- M3 验收覆盖切号迟到、同账号正常保存与头像操作、草稿和缓存回归，需对照请求数确认没有附加校验。沿用 M1 的双身份和收权验证。无新布局、模型或迁移变化。

历史问题均已关闭。Issues：无。Recommendations：无。
