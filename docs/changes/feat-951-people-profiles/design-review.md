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
