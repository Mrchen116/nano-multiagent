# refactor-1112 设计审查

## Round 1

### Metadata

- reviewer target: /root/chat_design_review（独立 change-design-reviewer，Gate 2）
- review_mode: full
- mode_reason: 首次审查 motivation.md、design.md 和 milestones/M1/.gitkeep，核对两入口的现状、边界、交付安排与可执行证据。
- target: b1603c133a7c27d45a1b5238cf10e376b6dcc6b0，base: 2dba889a3acbf04588cbb18d0be2c7c09cb7cf04
- started_at: 2026-12-23T10:31:01+09:00
- completed_at: 2026-12-23T10:33:58+09:00
- duration: 177s

### Verdict

**Issues Found**，0 CRITICAL / 3 WARNING。修订范围集中在恢复语义、草稿监听器的验证和验收启动命令。此轮只审设计，未运行客户端、服务或测试，未验收实现。

### Coverage 与证据

以下 Page、Pane 分别指 src/IM/frontend/src/features/chat/chat-workspace-page.tsx 和该目录下的 components/message-pane.tsx。

- 实际入口与职责。src/IM/frontend/src/app/router.tsx:41、102–103 挂载两个聊天路由，Page:2721–2805 按会话 key 连接阅读、详情、草稿和定位，Pane:2609、2818–2854 分别装配主气泡和话题正文。apps/desktop/src/host_server.rs:1105–1111 与 local_node.rs:1313–1398 说明隔离新根和显式开发目录可加载受审 dist，已有激活指针或 seed 会优先。核实实际资产哈希有必要。
- S1–S4。Pane:315–319、1190–1353、1532–1682、1800–1931 和 Page:1264–1306、1505–1654、2785–2788 支持把锚点、跳转与跟随按同层布局顺序保留，区分普通上翻、未读跳转和独立上下文窗口。单独的授权判断和可见性、话题遮挡、非成员检查共同决定已读。设计保留跳转中断、长短距离、本人发送优先级及非同 ID 实时消息不得插入历史窗口。
- S5–S9。Pane:451–465、3202–3307、3752–3892 及 Page:1113–1121、1423–1496、1666–1786、1882–1901、2417–2456 支持复用原有订阅、单一时间线、按身份的草稿和消息仓库。App.tsx:18 的全局 useMembershipCache 与 Page:1772 的当前页订阅各有职责。保留原有清理版本、撤权、转发和输入作用域比新增页面级 Context 或重复缓存更合适。重连与热重载有两处需补清，见 W1、W2。
- 契约与范围。docs/specs/im/web-chat-ux.md:129–190、1115–1134 和 desktop-client.md:102–105、247–271 为现有回归依据。保留消费者语义时 no spec delta 成立。用同层 hook 或专职子组件均可满足不变性，无需冻结具体文件名。不涉及模型输入、随包 Skill、Rust、iOS、Node 或一次性迁移。五端矩阵与共享入口相符。
- 专项设计审查。frontend-experience-review 认可保持原版交互、无待裁决视觉决定时免原型，宽窄屏及两原生端连续录屏可判定回弹与切换残影。product-journey-review 核对双账号收发、真实助手、离线重开、撤权、原生系统动作、现场保留与回收。performance-review 核对同平台同数据交替测量、冷暖分层、渲染与网络分拆、计数断言及尾部复查。以上仅判断方法。实施后必验平台或原始证据缺失应阻塞通过，不能用浏览器内核替代桌面。启动前置见 W3。
- 用户约束与 M1。基线物理行数为 4,477 和 3,202。单里程碑 A–H 串行合适，先收窄行与动作依赖，再拆同一会话生命周期，避免并行改写同一入口。按段构建和窄测、最终全量及独立审查可对账原入口和新增生产文件各 ≤800 行目标、新增测试每文件 <400 行硬约束。不得压缩、删断言、转嫁到其他大文件或弱化选路。#882 合入且另行授权前不进入实施。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-W1** · design.md:77–79、111–114、178–181。方案写刷新最新页合并已翻旧页，未限定普通刷新和事件流恢复的相反处理。Page:1454–1490 在已有旧页集合时保留旧消息，但 Page:1773–1785 的 onRecovery 在复核权限前主动清空该集合并移除当前上下文查询，原因是断线可能漏收 discard。若 E/F 拆分后在恢复时仍保留旧 ID，已撤下的旧消息可能残留。请明确恢复时清掉旧页保留资格、按原顺序复核与刷新，区分复核暂时失败时保留已加载正文；在 S7 对照普通刷新保留旧页和漏收撤回事件后恢复不复活旧消息。
- **R1-W2** · design.md:76、118、185–187。Pane:681–686 是前端唯一直接监听 desktopWindowEvents.reload 并持久化草稿的位置。apps/im-server/tests/window-bridge-inventory.test.ts:14–28 只复制固定文件集，其中写死 components/message-pane.tsx。scripts/contract-inventory/window-bridge.ts:38–40、104–110 要求真实 provider。若将监听随输入宿主迁出，整仓扫描仍可识别它，固定文件集测试却缺失 provider。scripts/ci_change_scope.py:141–162、582–594 也不保证普通 chat 路径运行该后端测试。请明确在 Pane 保留此会话级监听和清理，并在 D 段从仓根补跑 pnpm exec vitest run apps/im-server/tests/window-bridge-inventory.test.ts；核对热重载前保存当前草稿。无需改服务端或放松断言。
- **R1-W3** · design.md:166–174。就绪命令访问 /openapi.json，当前服务没有此路由也无对应静态文件。apps/im-server/src/server.ts:784–785、824–842、909 的路由及 404 分支表明按此检查会误判，失败即退出时还会提前拆栈。请采用 scripts/e2e-up.sh:352 同款 /health 探测。若需如命令所示禁用官方发行源回退，须在启动隔离 IM 前设置 IM_OFFICIAL_RELEASE_FALLBACK=0，该变量在 apps/im-server/src/server.ts:390–405 构建服务时读取，单给后启动的宿主不影响既有 IM。Windows 可达地址需明确采用本机隔离栈或受控转发，脚本 :233、340 仅绑定 127.0.0.1，不能直接跨机使用。

### Recommendations

- **R1-R1** · design.md:181。components/message-list-render-perf.test.tsx:14–30、76–112 以 Avatar 调用计数间接判断气泡渲染。若拆分后头像单独 memo，建议补能识别未变正文重建的观察点，避免仅凭头像零调用推导整行零渲染。
- **R1-R2** · design.md:76。components/message-actions.tsx:29、210 已有主区与话题共用的按钮和手势。新控制逻辑可用专职 hook 与其区分，避免同名遮蔽和把复制生命周期塞回既有展示组件。

### Author Resolutions

- R1-W1 accepted。Page:1456–1496、1725–1789 确认普通刷新和 onRecovery 对已翻页 ID 的语义相反。设计「访问、并发与恢复」及 M1 已区分两条路径与复核暂时失败、明确拒绝的结果。
- R1-W2 accepted。Pane:681–686 和 apps/im-server/tests/window-bridge-inventory.test.ts:14–28 确认固定入口。D 段、输入隔离与 M1 保留会话级监听、清理、热重载草稿与固定集测试。
- R1-W3 accepted。scripts/e2e-up.sh:233、340、352 和 apps/im-server/src/server.ts:390–405 确认回环监听、健康检查和回退开关读取时点。Runbook 改为启动 IM 前导出开关、探测 /health，并明确 Windows 回环转发及回收。
- R1-R1 accepted。原性能测试以 Avatar 调用为信号。Runbook 第 4 项与 M1 要求补独立正文渲染计数，保留原断言。
- R1-R2 accepted。已有 components/message-actions.tsx 属于操作展示。D 段明确使用独立控制 hook，避免重名和转移负担。
