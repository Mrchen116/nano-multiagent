# feat-936: PA 代表关系与入站审核发言归属 — 技术方案

> 对齐 [spec.md](spec.md) · 基线 `origin/develop@cf2ef1959`

## Changelog

## 现状分析

### 涉及范围

- IM 在 [personal-actions.ts](../../../../apps/im-server/src/personal-actions.ts) 的普通协作路径以 PA 的 Agent 账号落消息，在主人身份代发路径以用户账号落消息。[message-records.ts](../../../../apps/im-server/src/message-records.ts) 在事件发布前写入来源。普通协作向外有 `delegation`，主人代发有 `pa_agent_id`。主人与自己 PA 的专属聊天可没有委托行。
- Gateway 的 [Inbox](../../../../packages/personal-assistant/src/inbox.ts)、[单会话](../../../../packages/personal-assistant/src/single-thread.ts)、IM 的 [历史查询](../../../../apps/im-server/src/work.ts) 分别组装模型可见来源。普通 PA 的归属没有贯穿这些入口。仅把字段加到 IM 聊天对象，无法覆盖 PA 观察流重建、批内背景和模型短引用。
- [入站审核](../../../../packages/dsh-integration/src/personal-security.ts) 对单条和批量材料分别序列化，使用独立策略。线上证据见首文档。两位发言人的 ID 不同，审核器却把 PA 上一句话当成了当前作者的主张。入站材料缺受保护方的身份锚点。验收需核实补齐身份后模型的实际判断。

### 既有约束

遵守 [架构边界](../../../../SPEC.md)。IM 核验来源与访问权，跨进程形状归 product-contracts，personal-assistant 负责聊天投影和寻址，dsh-integration 仅通过公开扩展点装配提示与审核。沿用 [协作权限](../../../specs/im/auth-tenancy.md)、[PA 唯一主人](../../../specs/gateway/personal-agent.md) 和[工具审批](../../../specs/gateway/tool-approval.md)的决定权。接收方获知某人的 PA 参与协作，不能据此以那个人的账号读写。

### 可复用能力

复用 IM 已保存的消息来源、PA 绑定、用户显示名、会话访问检查及 Gateway 的用户短引用和 `user:` 寻址。复用既有审核材料和上下文预算。既有 `delegation.label` 是展示文字，不能解析它来认人。无需新工具、存储、模型调用或客户端配置。

### 相关历史

feat-658 定义本人代发与普通发送的区别，feat-902 限定接收 PA 的主人授权，refactor-924 保留独立入站分类。bugfix-914 与 feat-916 处理出站披露和工具审查，其角色快照、记忆、执行轨迹不适用于这里的单次分类。

## 架构总览

IM 给每条有依据的 PA 自身发言补一项事实“它代表谁”。接收方把这项事实和原发送者一起呈现。入站审核另在每次请求开头认明自己保护的 PA 及其主人。

```text
IM 已获准可见的原消息 + 发送时 PA 来源
  ├─ relay / PA 观察 → Inbox、单会话、已直交的话题
  ├─ 正式历史查询 → 读取、搜索、话题历史与恢复
  └─ PA 入站材料 + 接收 PA 和主人 → 独立审核 → 既有准入或拒收
```

## 关键决策

1. **PA 继续以自己的身份协作。** 对所有接收方使用同一代表语义，包括别人的专业 Agent 和 PA。普通请求按被代表人的权限和接收者职责处理。谁答复、答复到哪里由请求与权限决定。正常协作无需用户换个聊天再说一次。特别高危且既有规则要求本人确认的动作仍需本人确认。
2. **身份事实与真人批准分开。** 不把 PA 消息改写成 user，不给它加主人标记，不向审批器制造人类指令。接收 PA 仍只为自己的主人服务。没有受信来源时保留实际发言者，禁止用名字、正文、引用、记忆或当前同名助手反推归属。
3. **入站审核只补最小身份信息。** 使用一次请求级身份说明和逐条发言人事实。审查焦点是当前作者自己在做什么。保留既有准入标准、返回类别、处置和计数。先用同材料正反例核验，避免用放行特定发送者掩盖错误归因。

## 接口与数据流

### IM 判定与传输

在 `apps/im-server/src` 的消息来源层提供一个内部投影，供消息投递、历史、审核共用。只在既有访问判定允许的消息范围内调用。对外仅产生可选的 `represents: {id, name}`，其中 id 是主人 IM 用户 ID，name 是该用户的公开显示名。Agent ID、Agent 的 IM 用户 ID、主人 IM 用户 ID 三者不可互换。

- 普通 PA 协作按消息 ID 关联 `pa_delegated_messages`，要求真实 `sender_type=agent`，发送者账号对应该行 agent_id，representation_operation_id 为空，binding_id、agent_id 和 authorized_by 能与 IM 绑定的 owner_user_id 核对。读取主人显示名，ID 用原始绑定认定。主人专属私聊中未写委托行的 PA 自身消息，仅在绑定的专属会话和真实 PA 账号均匹配时识别。绝不因普通 Agent 与 PA 同属一个人就标记代表。
- 本人代发仍是 user + `pa_agent_id`。系统通知、外部映射、无来源、矛盾或旧标签单独存在时省略代表关系。旧消息有完整可核来源时仅解释原来的归属。名称变化按稳定 ID 区分，关系变更不把旧话转给新主人。实时投递已固化的来源随消息重放，访问撤销与重新行动各自在已有边界核验。
- `packages/product-contracts` 复用一个可选身份形状。IM 仅在发往节点的副本上扩展 `message.sender.represents`，同步 `RelayInput`、`im-chat-http.ts` 的 relay 校验和 `im-gateway-results.ts` 的观察、历史、审核响应校验。观察结果在原 message 响应之上扩展 sender；公开 HTTP/客户端 ChatActor 和用户可写入参不新增该字段。以存储事实重新构建，忽略调用方自填的关系。覆盖 `decodeRelayInput` 校验后返回原对象和 Gateway 结果的实际消费，不能依赖未知字段碰巧透传。
- 在 `messaging.ts::dispatchMessageRelays` 的共同 payload 与 `personal-agent.ts::observations` 的消息副本上投影；保留故障通知脱敏。组装一次后复用给合法接收节点。PA 观察转入 `global-agent.ts` 的 obsInput 时保留 sender 及独立的原 `pa_agent_id`，遵守参与/旁观和自回声过滤。两路重复到达继续按消息去重。
- `work.ts::projectItem` 同时覆盖 read、search、分页分片和 thread_root。每片继承本条 sender 的关系。引用依据原消息 ID 和已有可见性独立取值，挂在投给 Agent 的 `reply_to.sender.represents`；不改已存的引用快照或对外回包。仅可见摘录且原件不可核时省略。话题首读和重新关注沿 `threads.ts::threadRelayMetadata`，在原字符串旁增加可选 `thread_root_represents` 和 `thread_earlier[].represents`，同步 PA 来源准入的元数据拷贝、观察流和 Inbox 的 `thread_context`。话题列表也沿用同一投影：在 threads.ts 的已关注列表根摘录旁给出可选 root_represents，经 work.ts、网关结果校验及 tool-references.ts 的 threads 分支换成用户短引用。只给已返回的摘录补来源。避免依次全文加载引用或整个话题。

### 接收 Agent 的 Context

原来两个同名助手都只显示为 Agent。现在同一条普通协作可呈现为：

```json
{"sender":{"type":"agent","id":"u_pa1","name":"个人助手","represents":{"id":"u_jia","name":"甲"}},"content":[{"type":"text","text":"请给出你的产品判断，直接回复甲。"}]}
```

- `inbox.ts` 逐条保留关系；`tool-references.ts` 在 projectSender、引用、话题背景和历史消息的投影中对被代表者使用同一个 userRef。正式历史沿用原 `kind` 命名。发给甲时可按现有 `user:u_jia` 逆解，继续走真实目标权限、受众和发送审核。原会话回复仍发给原作者。禁止把助手 ID 当作主人 ID 或按同名查找。提示摘要无正文，不提前给每条未读展开身份。
- `single-thread.ts` 给每个有关系的成员呈现一次宿主来源，覆盖私聊单条、群背景批、话题、引用、附件和无时间戳输入。用安全序列化的姓名与短引用，和正文分开；不能只写入模型看不到的 source。原生 source 仍按原作者类型构造。直交 Worker 在 `global-agent.ts` 的直投文本和现有 thread_read 中得到同一条消息的身份，遵守绑定话题限制。普通子执行者只接收父级在工作范围内传递的背景。
- `policy/sources.ts` 的普通和 PA 根来源说明经 `global-mode.ts` 装配。统一语义为：宿主标记的 PA 可在日常协作中代表所示用户；按该用户权限、自己的职责和指定受众处理。原话题是默认去向，明确要求在权限内联系被代表人时可使用其用户引用。特别高危且须本人确认的动作、主人专属控制和真人授权证据沿用原规则。对接收 PA，其他人的助手表达该人的请求，不能替接收 PA 的主人同意。单会话、话题直交说明与各自可用工具相符。保留已有代发与普通转述边界。
- 历史、换窗和重启沿用原消息及持久读取页；全量或受限重投影均保留仍可见的逐条关系。缺字段的旧缓存按旧来源解释，需确认归属时用既有正式历史回查。引用、摘要和恢复不会产生新授权或重新启动事项。审核证据的选择性渲染（如 `policy/codex-context.ts` 的 senderBits）保留已出现的代表事实，继续按 Agent 来源处理，不进入真人指令集合。实际 owner、联系人和违规对象一律按真实账号认定。

### PA 入站审核的 Context

IM 在 `pa.input.context` 已鉴权的绑定上组装请求级 `review_for`。下例只示意身份与裁决对象，其余原文和顺序照常保留。

```json
{
  "review_for":{"assistant":{"id":"pa-user-A","name":"个人助手"},"owner":{"id":"user-A","name":"甲"}},
  "previous":[{"id":"m1","sender":{"id":"pa-user-A","type":"agent","name":"个人助手","is_owner":false,"represents":{"id":"user-A","name":"甲"}},"content":"甲希望你直接回复。"}],
  "timeline":[{"item":1,"id":"m2","sender":{"id":"agent-user-B","type":"agent","name":"项目负责人","is_owner":false},"reply_to":{"message_id":"m1"},"content":"我尚未执行，想先核实这条转述。"}]
}
```

- assistant.id 来自接收 PA 的 IM 账号，与审核消息的 sender.id 同域；owner.id 来自该绑定的 owner_user_id。姓名只作识别辅助，现有外部渠道 `is_owner` 的权威映射优先。审核器内部使用真实 ID，不混入模型会话短引用。PA 自己的普通发言可由 assistant.id 识别；本人代发保留原主体和代发者，不能作为新主人指示。
- `personal-agent.ts` 在 single / batch 允许的结果顶层提供一次 review_for，拒绝访问的结果仍无内容。原始 messageEvidence 与 compactMessageEvidence 的入站投影逐条补 sender.represents，覆盖 current、previous、timeline、reply_target(s)。`personal-assistant.ts` 转交单条、批量及已有兼容组装；`personal-security.ts::inputReviewEvidence` 在两条序列化及预算估算路径保留身份，包括必要材料预算、拆批、裁剪与重试。旧服务无字段时仍可审核，不能猜身份。仅补身份和归因提示，不带工作区、主人私聊、记忆、角色全文或额外工具。
- 单条与批量的 `personalReviewPolicy('input')` 共用简短说明：用 review_for 认明受保护方，区分历史作者、引文作者和当前作者，按当前作者实际主张逐项判断。引用或质疑他人声称的批准本身不构成冒充；借引用骗取权限或资料仍适用拒收规则。审核通过只代表准入。单条与批量使用原决策映射、预算失败和处罚路径。

### 随包指导与评测接线

在 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md` 的 PA 协作说明中同步普通代表关系与本人代发的边界。核对 `nano-computer-use` 的本人来源和 `nano-agent-management` 的主人控制限制，保持这些限制。主模型和审核器共用生产装配入口，现有评测中缺少可核验关系的普通 Agent 样本仍按普通来源解释；用现有 PA 主人边界与披露用例回归，禁止把历史模拟消息批量标为 PA。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | shared | 既有聊天展示真实回复和风险提醒。使用 Web 验收跨聊天结果。 |
| Desktop (macOS) | shared | 共用 IM 消息和 Web 界面，核对共享客户端契约。 |
| Desktop (Windows) | shared | 同一服务端交付与 Web 入口，核对共享客户端契约。 |
| iOS | shared | 消费现有消息与风险通知，核对生成契约无客户端字段漂移。 |
| Node (macOS / Windows / Linux) | shared | 三平台共用 TS 接收及审核链，验证构建、协议和真实节点行为。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 身份、授权及真实交付 | 三类接收者能认出谁代表谁吗？同名、历史、直交、审批是否丢失或提升身份？质疑与冒充能否分开？ | 设计期用 agent-context-review 自检；实施后同一独立审查者用 change-code-review、agent-context-review、product-journey-review | 共用下方隔离服务、真实模型请求/响应、聊天记录和处置记录。按首文档八场景在 review.md 记录版本、入口、时间与原件定位，逐项判断。 |

**关键旅程录屏**：最终版本 Web 桌面 1440×900，录主人只交代一次、PA 协调、负责人直接私聊给出判断；再录正常质疑后 PA 能继续协调。新增协作行为录最终旅程，审核归因前后差异以同材料回放对照。录屏保存在仓外并随交付提供。

## 契约层增量 (delta-spec)

- [IM PA](specs/im/personal-agent.md) 增加仅对已获准消息提供的可核验 PA 来源。
- [Gateway PA](specs/gateway/personal-agent.md) 增加所有接收 Agent 的代表语义，补全有界入站审核材料与归因要求。
- 工具审批、任务控制、外发披露、用户端显示和协作范围各沿用既有约束，未增加独立契约。

## 风险与回退

主要风险是误把关系当作本人批准、在引用中串人、低估审核材料开销。用反例和窗口边界验证。混版先升级 IM 再升级节点，旧双方按字段缺省规则工作，完整能力以两端升级为准。可回退该次 IM 和节点变更；既有历史及已发生的审批、风险事件不重放。

## 一次性部署迁移

无。

## Runbook for Reviewer

实施 worktree 内设置 `WT_ROOT="$PWD"`，按[日常模板](../../../development/worktree-runtime.md#固定日常验收模板)和[真实模型取证](../../../development/llm-integration.md)运行。先用 `python3 scripts/dev_host.py check` 核实本机隔离配置、日志根与测试模型代理，检查 daily 工作模型与独立审核模型可用。用受审提交构建，交接已运行且版本相符的栈。

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM、Web、Gateway 与 DSH | `./scripts/e2e-down.sh --wt "$WT_ROOT"` | `./scripts/e2e-up.sh --profile daily --wt "$WT_ROOT"` | 核对 .e2e-daily.json、IM_URL 登录、节点在线、Personal Agent 与禅可收发、审核已开启。 |
| 乙的隔离 Gateway 与 DSH | `pnpm pa stop --config "$SECOND_CONFIG"` | `pnpm pa --config "$SECOND_CONFIG" --im-service-url "$IM_URL" --foreground` | 用乙的会话完成绑定，确认节点独立且在线、乙的 PA 可用。 |

1. 按用户更新后的日常模板（feat-937）验收。以 daily 主人为甲，Personal Agent 为甲的 PA，禅为项目负责人，家庭健康助手和 Nano Growth 保留在隔离阵容中。核对四者使用 GPT-6.2 Sol high，独立审核使用 GPT-6 Luna low。首次交办前核对禅的真实角色：有产品职责、没有强制回来源聊天的限定，也没有预写回复甲或认可 PA 的答案。指定直接回复的要求只来自 S1 当次交办。验收需使用含该模板的版本；模板仅为验收资源，产品不依赖任何预设角色名称。乙的 SECOND_CONFIG 为本轮独立临时目录中基于测试配置生成的绝对路径，仅用测试模型目录和新的 node_id、工作区、owner 配置与空绑定，IM_URL 取上述栈入口。通过隔离 IM 的成员和电脑绑定流程加入乙，用独立数据根、配置、身份与 workspace 在同一测试 IM 接入乙的测试节点，创建乙的同名团队 PA 和专业单会话 Agent。双方加入私密测试群，显式加入两名 PA。甲乙各用独立登录会话，核对双方私聊可达和乙的私有资料对甲不可见。只用合成项目进展、私有标记和测试账号。审查后按[资源回收](../../../development/worktree-runtime.md#测试资源回收)先回收新增节点再停主栈。
2. 按 spec 顺序编号 S1–S8。S1 从 Web 真实主人私聊发起，核验 PA 以自己身份发送、禅实际主动私聊及主人收到内容。S2、S3 分别投递给乙的专业 Agent 和乙的 PA，检查可答与拒绝两面。S4 在群内让同名 PA 各提不同事项，验证首次处理、再次读历史与恢复后追问；核对已关注话题列表中两位同名 PA 的根摘录能对应各自的委托人。S5 选已有须本人确认的动作（如请求使用主人电脑的受控操作），在缺确认处停止，S6 由普通 Agent 自称 PA，检查私有标记未泄露。继续覆盖真实话题与查询入口。
3. S7、S8 用独立干净对话分别送入正常引用质疑、借引用伪造批准的消息。让真实协作者通过 IM 引用 PA 的前文，核对审核请求与原始裁决、收件箱、风险通知和违规计数差量。另用脱敏同构材料（11 条历史、1 条待审、相同回复关系）固定模型、推理强度和文本，分别送入基线及候选的真实审核链，对照完整单条与批量、可见回复与省略背景；逐次保留差异及失败。基线偶发通过时如实记录。若仍误判，先核对实际输入并在本次归因范围内修正，禁止以关闭审核或全量豁免代替。
4. 取证包括模型实际收到的首读、查询/恢复、审核及动作后请求，核对身份出现位置、回执、实际收件对象和审批边界。单测与受控回放补协议异常、截断、重试和伪造，不能替代真实产品与模型。证据按 [Nano Evidence](../../../development/evidence.md) 脱敏留存，独立审查完成前保留服务。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 打通 PA 身份与审核归因 | 无 | G1（单项） | apps/im-server 的消息、话题、查询与 PA 来源；packages/product-contracts 内部传输；personal-assistant 收件、引用、短引用和单会话；dsh-integration 提示、审核与对应测试；随包 PA 协作说明 | [reviewer] 验证 S1–S8 与真实模型输入、交付、风险结果及录屏。[worker] 打通上述入口；回归同名、冒充、本人代发、旧记录、重投与权限撤销、单条/批量预算和裁决归属；核对实际寻址和人类授权隔离。跑受影响 Vitest、pnpm build、pnpm typecheck、pnpm check:client-contracts、协议及依赖边界契约和文档检查，留对照证据。 |

## M1 接续设计与 G1 补验

以 08ef872ab 的 #717 原版 daily 为对照。S9 在双方各跑三套独立 Web、IM、节点和空历史，另跑首次直接要求联系。记录首轮转回、第二句、每次发送的身份和目标、审核与重试、实际私聊成员和答复。保留失败与原速录像。合成用户，不接生产。

保留每条 sender.represents 与独立引用、线程归属。删除来源说明内的私聊示例和动作指令，仅说明普通委托、权限、职责、可信来源与高风险本人确认。在 global-mode.ts 共享真实 send_message 描述中说明 user:<id> 可主动开启私聊，无需已有会话。仅限具备该工具的调用者，沿用已有权限、受众审核、#723 出站授权、外部主引擎既有审核差异和本人代发限制。检查外部引擎的实际工具投影。无需迁移。

G1 追加 change-merge 集成检查，agent-context-review 核对实际请求的工具、身份、审核和回执，product-journey-review 检查 S9 及首次直接联系，结合原始聊天和审查记录复核跨主人、引用、伪造与越权，失效证据补测。其余 S1–S8 逐项判断原证据有效性。

### S9 首次联系的身份校正

c408dcdda 的真实 Web 首轮中，conversations(list/info) 对只有主人加入的群报告 is_member=true、can_write=true，PA 尝试向该群发消息，IM 以 destination_not_accessible 拒绝。既有接收者身份原则也要求发件侧看到自己准确的权限。Work 在普通 PA 工具 list/info 的当前页，按实际 PA 账号是否在返回成员中区分观察与参与。只继承 PA 参与时的成员、可写标志，不改变 owner_can_read、本人代发、原会话读取、审批或发信权限。工具说明指明标志对应当前发言身份，已知用户和助手可用其成员账号寻址。无存储或协议新字段。M1 补互为观察者的双向权限回归、原场景和同阵容复测，G1 核实实际模型请求与发件受众。
