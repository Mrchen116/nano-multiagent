# feat-986: Task 动态通过所属聊天交付 — 技术方案

> 对齐 [spec.md](spec.md)（2989d4576），代码基线 303b7ace4。设计期进一步确认：Global/PA 读 Inbox，SingleThread 沿用绑定聊天入口；群内 PA 提议自领、没有明确拍板人时不 @ 任何人；一个 M1 一起切换验收。

## Changelog

## 架构总览

**一次节点变化保存一条系统消息。IM 决定谁能收、谁被 @；聊天调度决定何时提醒；Task 保存谁现在可以推进什么。** 取消对同一变化的第二次模型投递。不给 Agent 增加新工具、系统联系人或任务专属未读队列。

以你把推进中的 n1 从 A 改派给 B 为例：

| 人或 Agent | 在哪里看到 | 何时处理 |
|---|---|---|
| 你 | 原群或关联话题的一行「你将『整理调研资料』从 @A 改派给 @B」 | 提交成功即可见 |
| A 正忙 | 下一模型请求前收到常规 Inbox 提醒，读到这一次改派 | 当前调用不强杀，后续停止推进 n1；其他工作保留 |
| B 空闲 | 被 @ 叫醒，读同一条动态，知道操作者、旧负责人、任务标识 | 查最新任务，仍由自己推进才接手 |
| C 同群且有接收资格 | 同一动态可读，未被 @ | 下一条高优消息或首条积压满十分钟，先到者合并提醒 |

若 A 自己执行改派，A 已有工具结果，表中的 A 行取消。其他人看到 A 是操作者，不把 A 当作发信人。上线前后的关键区别是**只有普通聊天入口向模型交付这条动态**。用户主动回看历史、工具返回操作结果和读取当前任务详情均不产生新派工。

## 现状分析

### 涉及范围

- IM 的 `apps/im-server/src/task-graphs.ts` 在修改事务内调用 `task-notifications.ts`。当前无条件加入新旧负责人，操作者名称进入正文前缀，`messaging.ts#persistTaskNotice` 又同时排 Relay 和写关注人索引。直接调换数据库 sender 会影响未读、权限和旁观触发器。
- `personal-agent.ts#sourceFacts/admitSource` 仅信任少数系统类型和主人私聊任务；PA 审核证据用底层用户身份，`personal-security.ts` 按 ID 标自己的话。生产样本见首文档，任务通知进入审核后丢失业务元数据，误记成联系人违规。
- `packages/personal-assistant/src/global-agent.ts` 特判任务忽略普通高优，`inbox.ts` 在调度、未读和 check 跳过任务，read 却能选中普通未消费行。`single-thread.ts` 对任务提前回执。`task-context.ts` 和 DSH 同名驱动追平并在 pre-step 注入，另有两侧 `task-execution.ts` 用 doing_wake 及轮次确认驱动执行。只删某一处会漏消息或重复启动。
- Web 主时间线系统行缺少普通消息定位锚点，话题列已有锚点；Web 与 iOS 都解析「姓名：」前缀。隐私记录链接已有来源会话和消息 ID。主线故障为源码推断，实施前需在受控同状态复现定位。

### 既有约束

遵循 [SPEC](../../../SPEC.md) 和仓库依赖契约。跨端形状在 product-contracts 定义，IM 不依赖 PA；DSH 仅经 integration 公开入口，Node 沿现有 stdio/client 接线。保留会话、团队、协作范围、排除、话题、生命周期、主人的授权与审批约束。任务历史和成员可改文字不能替代当前执行资格。

### 可复用能力

沿用图事务、幂等回执、系统消息、普通 Relay、接收资格、`chatDelivery`、Inbox 分页/去重/撤销、SingleThread 群背景与合并、已有 Thread 及原消息定位。保留任务现状查询、暂停控制、撤权、等待定时与成果交付。旧任务索引只为授权追溯、控制和既有数据收口服务，禁止用它再分发日常动态。

### 相关历史

[feat-635](../archive/feat-635-task-driven-execution/design.md) 的独立开工触发退役；[bugfix-693](../archive/bugfix-693-inbox-notice-coalescing/design.md) 的忙时合并语义、[bugfix-878](../archive/bugfix-878-task-thread-affinity/design.md) 的固定聊天和关联话题、[feat-885](../archive/feat-885-prospective-waiting-and-proactive-memory/design.md) 的等待复查及记忆来源约束保留。

## 关键决策

1. **系统是来源，actor 是操作人。** 保留消息存储和传输的现有非空身份字段供旧客户端及关联查询使用。模型面移除系统消息的 sender、自己发言标记和联系人归责，无需新建系统用户。操作人从经过鉴权的操作取，代理授权、操作人、任务负责人互不代替。
2. **投递资格与提及分开算。** 普通群聊天的可达成员都能收到，@ 只改变提醒优先级。排除操作 Agent 优先于角色合并、私聊、项目协作、话题关注和 PA 旁观。操作者读历史仍可见。保留投递时与实际消费时的双重权限检查。
3. **聊天统一调度，任务保留执行约束。** 不让一个任务既走 Inbox 又走独立开工或原文注入。接受普通聊天已消费后崩溃的可靠性边界。没有权限的 Agent 不能凭一条旧提醒继续推进。/stop 只保留原有停止保护，不借新调度重启刚刚中断的工作。
4. **不为新旧两套语义长期双写。** 一个 M1、一致版本的 IM 和 Node 切换，原生/浏览器靠新增可选字段兼容旧记录。停止后再切换的前置和旧队列处理见后文。

## 接口与数据流

### 1. 产生不可变的变化事实

`taskNotices` 对同一事务的旧图和新图按节点比较，一次计算文案、业务值和实际提及。创建、更新、领取、批准、删除、整图变更、停用冻结、暂停和过期待办收起所有入口共用。保留变更前节点来表达改派、删除和待拍板裁决。无业务变化无动态；请求重试复用已提交结果。先保存图、消息、索引和待发记录，成功提交后发布。删除保留原标识但取消无效详情链接。

在 `system_notice.kind=task_graph` 上延伸，复用 graph_id/node_id/scope_id、revision、event_time、actor、task_refs、change_kinds、previous_status/status、human_control、authorized_by 与 Thread 归属。新增标题快照、操作者显示名、变化的原/新负责人引用和显示名、实际 mention 目标。成员引用保留类型与稳定 ID；未发生分配变化不输出该差量，撤销分配明确为 null。创建时给初始状态及负责人，状态变化给前后值；要求、结果、等待只写变化类别，关系变化带类别和关联节点引用，删除标识原节点。标记批准/恢复来源必须依据操作及已核实控制，不能把所有进入 doing 写成真人批准。成员改名、退出和任务后改不能改写旧动态。

`packages/product-contracts/src/im-chat-http.ts` 的 notice 白名单、消息与预览、Relay、共享生成契约和 Swift 解码同步，避免未知字段被剥掉。跨端复用相同字段含义。IM 生成可脱离客户端版本阅读的正文，保留任务链接和真正的 mention token；正文不再以发信式姓名冒号开头。标题和名称做文本转义，成员输入里的 @、命令和链接文字不参与路由。只在确有真人控制时使用原有服务端证明，客户端不得填写通知来源。

### 2. 谁被 @、谁收到

以 [spec 提及表](spec.md#task-动态的提及规则) 为准。按变化取并集，以类型与 ID 去重，再过滤实际成员、可通知资格及操作人，显示名绝不参与匹配。保留人类在时间线看到自身操作。具体裁决如下：

- 待拍板：主人专属私聊由对应真人拍板。群内 PA 提议并自领、无明确真人决策者时只展示「PA 提出了任务『…』，待拍板」，不猜主人、群主或所有真人。按节点的 `proposed_for_user_id` 确定拍板人，负责人本身不证明其有拍板职责。待拍板时指定、换人或取消指定都要留下动态，保留变更前后的拍板人，只提及新指定的真人。批准进待办不叫人开工，进入推进中再提及负责人。
- 以最终状态与变更前责任选人。新进入 doing 提及新负责人；doing 保持且改派提及原、新负责人；执行要求变化指向仍在推进的负责人。从推进中退回待办时提醒操作前负责人暂停该项工作，不另发停止控制。暂停指向暂停前负责人，关闭/删除用操作前仍承担 doing/waiting 的 Agent。完成/待确认取创建者与直属父负责人。未变化的后代不级联。标题、单纯关系和其余不要求行动的变动不引入 @。同一人既在文字中又需被 @ 时原位显示一次。
- 以结构化实际提及生成正文、mention 事实与 attention 列表，不能从正文再推导。原 `attention_actor_ids` 仅作派生投影，不用无类型 ID 匹配接收方。任务列表、聊天内文案与提及高亮同步。私聊按普通私聊高优，即使没有 @；被叫醒不表示任务获准执行。

### 3. 一条聊天投递路径

1. IM 在 `persistTaskNotice → enqueueRelays` 从普通聊天候选人开始，先排除同一操作 Agent，再核生命周期、节点、会话、协作范围、排除、话题资格。群主线无须在关注集合；有效话题保留原 root，显式 @ 可按已有提及规则到达未关注成员，其余遵守普通话题接收/退订边界。话题失效创建时回主线，不补投第二条；已落话题消息保持原归属。任务控制仅限具备执行资格者，普通聊天可达不要求启用 Task 工具。
2. 同步调整 `threads.ts`、`deliveryFacts`、`personal-agent.ts#sourceFacts`、旁观恢复、`schema.sql` 现有 trigger 及已安装库的 trigger 更新。不能因关注话题、消息 sender 或任务关联强行记为 @。任务在有权接收的群话题内仅实际 @ 走高优。已关注但未被 @ 的 Task 按普通群背景处理，未关注且未被 @ 不进入该成员积压。普通话题回复按原高优处理。IM 的 sourceFacts 和 threadRelayMetadata 合并后保留真实 addressed_to_agent，PA attention.ts 不再用 followedThread 覆盖任务实际提及。PA 纯旁观保留原只读与提醒限制，不能冒充成员。参与与旁观同时到达按 Agent+原消息 ID 只消费一次，以服务端当前资格和真实提及为准，重投不能重置时间或造新提醒。操作者排除在 Relay、观察回放、准入、重连均按同一可信 actor 判断。特殊停止路径用 human_control 记录的原真人，不能误把被暂停者当操作者。
3. Global/PA 移除 `outsideScope/restrict` 的任务豁免、`isTaskNotice` 对高优/关注/普通门控的绕行、仅关注人接收限制及 `InboxStore` 的 schedule/check/unread 排除。统一经过 receive、classify、现有 wake/后台合并、check、read、commitRead。禁止解析系统正文为控制命令；已委派话题保留任务动态由根 Agent 处理的权限边界，不能同时投 root 和 worker。普通 Inbox 提醒只含来源和计数。未提及可立即主动读，读完撤销相应到期提醒。批量高优刷新不越过 PA 对普通成员消息的审核。
4. SingleThread 移除接收任务就直接回执的分支。按绑定聊天的既有 high/群背景、合并、提交、重验与回执路径，单条和合并输入均使用下述系统投影；不可把整批标成真人或丢失混合批中的真人来源。继续允许 NO_REPLY，保留审批、故障、已确认成果及 Thread 交付。无第二个 inbox 工具。
5. `task-context-access.ts` 的资格撤销仍由权限事务产生。当前有权成员看到的公开动态也走同一个发布入口；失权对象只得既有最小撤权控制，不能取得公开正文、标题和成员。其他系统类型沿用各自原可达范围、提醒与专属操作，不把故障、退订或自进化通知群发。

### 4. Agent Context：谁消费、如何呈现

**Consumer / Before → After**。之前同一事实可能被当作 PA 本人发言送审、在 pre-step 注入一份 Task 原文、再触发开工提示。改后在 PA 宿主共享的消息呈现逻辑按可信来源分支，普通发言不变。Global/PA 的 inbox.read 项、SingleThread 普通聊天输入、历史/搜索返回的系统消息共用以下语义。示例 ID 是示意，输出经 `tool-references.ts` 的正常短引用映射，保留现有聊天/Thread target 与时间格式。

```json
{
  "id":"m_741215", "type":"system", "event":"task_graph",
  "conversation_id":"c_123456", "time":"2026-12-16 10:00:00",
  "actor":{"type":"user","id":"u_123456","name":"J"},
  "graph_id":"tg_53ebeddc","node_id":"n1","revision":5,
  "title":"整理调研资料",
  "changes":{"assignee":{"from":{"type":"agent","id":"agent-a","name":"A"},
                         "to":{"type":"agent","id":"agent-b","name":"B"}}}
}
```

- 无 actor 时省略。非 Task 系统消息复用系统来源和已有必要专属字段（如处理失败的类别与原消息引用），不丢专属安全提示。无 sender 或发信联系人风险标签。协议要求的内部来源 ID 只用于归属与审计。排查 `presentation.ts`、工具结果短引用、消息详情、搜索、Inbox 摘要、引用/历史背景及外部 CLI 桥，不能二次合成发送者。一般用户消息仍有 sender，普通 @ 的时序与引用规则不变。
- **Context Lifecycle**：变化事实在保存时冻结；提醒不带正文。按现有会话/话题顺序读取，动态作为一个有界结构化条目计入分页字数、条数和快照，不能由普通正文分片重复生成。超大关系集只标关系类型和本节点及详情入口，保留关键标识和前后责任；对超长展示文本依现有预算截断并标明。读取成功沿用原消费确认；重试、旧游标、历史读取核销和重启共享原消息身份，不记新的任务确认。未读资格检查也覆盖已组装未送模型的缓存。
- **准入**：IM 依据实际存储来源判断内部 system，排除 provider/代表发言及客户端自称。以 `pa.source.admit` 返回的服务端系统事实统一取代仅主人 Task/指定失败通知的免审条件，先清除来包同名信任标记。PA 只在既有可读、未排除且身份有效时跳过入站分类，保持非主人，不能凭系统消息执行主人控制。系统通知所属操作人不作为违规联系人；在 `incident` 写入、待审旧记录重验处同样按原消息排除系统，防止迟到裁决创建事件。原本受限的联系人来源、工具审批、外发审核和特殊失败通知的接收边界保持。
- 普通输入审核的 previous/timeline 背景也按系统来源呈现，不标 is_reviewed_pa；混批中不把系统项列为待决。普通用户伪造完全相同文字仍按原流程。标题、姓名和备注均为数据，禁止插值到系统指令或授权证明。自由文本的进一步内容审核按首文档延后。
- **Interactions**：Dreaming 在适用时从已准入、尚未消费、复核仍可见的实际聊天记录只读 peek，复用同一投影和原 ID，不调醒、不产生读回执。该条与已消费轨迹按原 ID 去重，旧历史标签仍可读。主动规划保持只按现有人类活动触发，不把系统动态计作新真人活动。Worker 不新获 Inbox/任务权限。新提示沿用固定能力段，不能每条通知重复插入说明。

#### Dreaming 与工具结果

- **从可信来源识别**。在 `memory.sources.refresh` 现有批次读取中复用已提交的 `ingestions`、对应读调用与实际返回片段，关联 session、turn、toolCallId、消息原 ID；SingleThread 取已实际投递的 input/batch 成员身份。仅对有宿主摄入证据的系统项提供内部来源标注（原会话、原消息 ID、真实 actor 类型、裁决事实、发生时间），与 `pendingTaskContext` 复用同一身份。只供整理器核实，不给主模型再投一份。不能把普通文本 JSON、名字或仿写的角色字段当作证据。已准入未读仅沿 Global/PA 的既有 peek 范围，重验权限，权限不可核实时不取材。短引用最多 8 位，去重用内部原 ID。
- **已读和未读相遇**。`knowledge/{dreaming,memory-sources,memory-source-view}.ts` 在预算裁剪前提取本批合格标识，系统动态按原角色标记；保留原始工具返回和重复读取轨迹，不删整条工具结果或相邻普通聊天。将本批已读、待整理未读及可信旧 task-context 归并为一次业务事实，已读优先。原 `hasHumanTaskSignal` 与批内 ID 集合同时查这些来源。真人拍板即使已读也进入低增量例外，含对提议的批准、暂存、关闭或删除。保留原有可信人工控制信号，普通仿写、自收起及单纯自动提醒不触发拍板。历史记录仅在原生来源可信时按旧格式解释。
- **跨周期**。按主体用 `integratedTaskContextIds` 区分已整理和新事实，覆盖已读、未读及旧来源。合格未读先整合后再读，保留工具经历但标注该项已整合，不再计算为新决策、不再突破低增量门槛或单独形成第二份材料。同批多条独立决定分别计。按实际入选的批次保留 ID 与来源、推进截点；与现有成功提交一起确认，失败或预算未选中不提前核销，续跑按原批恢复。更新 `dreaming-state` 与测试，不能把短 ID、图 ID 或整次工具调用作为去重单位。

### 5. 执行边界与旧机制退出

**删除的是派工唤醒，保留的是权威任务状态、控制和定时检查。**

| 落点 | 退出与替代 | 必须保留 |
|---|---|---|
| IM task-graphs、任务 DTO、product-contracts/task-execution、短引用 | 停写、停返 doing_wake、unwoken_doing，取消专用版本比较。旧文档未知字段不参与读写决策 | revision 冲突、真实当前责任、操作权限、resume_request、冻结和等待 |
| PA task-execution/store、运行时装配、Node、评测宿主 | 移除开工水位、ack 调用和接口、按责任建 session 或补跑。变更信号仅失效状态或维护等待计划 | 受控停止、生命周期、执行状态查询、等待校验、到期清理 |
| DSH task-execution/index、审批与 CLI adapter | 移除 idle poke、开工 followup、轮末确认、运行中 task-execution/reminder 派工分支。保留真正到期的 Schedule 分支，清除派工提示和重复整表注入 | 只在原有换窗/等待条件下提供现状恢复清单，禁止据此开新轮；保留授权、成果交付和运行失败处理 |
| task-context 双侧与 runtime-control-rpc | 普通 Task 不再 prepare/push 到模型或独立 commit。缩窄到资格、停止控制、撤销和已有输入清算；读权限索引不能当成第二个收件箱 | 已消费轨迹、来源复核、停止事实与独立审批证据 |

具体执行约束：

1. 读取派工后按现有 `task_graph get` 查询最新节点、根目标、父路径、讨论与交付 target；只有当下仍归本人且有效推进中的任务才按派工执行。多条积压按真实顺序解释，最终状态裁决。提议或待办不能因为提醒自动开工，Agent 在本轮自领从操作结果继续。任务功能关闭的成员仅以聊天权限获知变化，不能藉此取得执行工具或授权。
2. 任务暂停、改派、关闭直接改变服务端责任，保留状态失效通知及执行前复核。运行中按原生可中断边界刷新已知任务的资格，失效时禁止沿旧责任继续，影响限对应节点。现有变更信号不能再自行提交模型输入。有关联的任务操作在宿主以当前事实重新核验，保持合法协作者编辑权限与版本冲突；不要因改派粗暴取消整个会话。已进入执行的外部调用不能回滚，普通 shell 等无任务归属的动作不能由消息保证硬中断。模型在下次聊天提醒后先读变更、再核实，不能声称仅靠提示完全阻止外部副作用。
3. `/stop` 仍做 block、cancel、drain、持久暂停、确认后解除隔离；失败保留 pending。用受信原消息 ID、控制范围和时间记录供模型与独立审批识别停止/恢复，不能从文案生成或提升普通内容。停止触发的同一条暂停消息对被停止者保留 context_only 语义，只随下一有效输入可读，不新排高优或十分钟定时；其余成员照常。UI 主动暂停单项不套用这条例外，按表 @。真人单项恢复只解除对应暂停。控制事实不包含任务通知正文，不成为第二条派工。既有 Schedule 仍核对任务状态与归属后工作。
4. `single-thread.ts`、DSH `index.ts` 的任务轮识别与 `policy/approval.ts` 现依赖 task-execution/task-change。替换为宿主验证的聊天系统任务来源，维持 SingleThread 可见审批与 NO_REPLY、Global 显式发送和原有权限回退，不能把系统消息映射成人类输入或拿到其他未授权能力。同步 `features/task-graphs.ts`、工具描述、外部 CLI 主引擎提示、`nano-ongoing-work`、`nanoassistant-docs/references/{automation,overview}.md` 实际涉及的说法，删除“被动不唤醒”和“独立开工”指引。保持原工作交付目标。
5. **资格追踪**：新动态在原 IM 事务对实际可收对象保存原 ID 的资格引用（沿用 task_context_index，含有资格的 PA 观察路径），不能仅登记 @ 对象。保留 capture/revoke 与先前撤销永久覆盖旧引用。普通 relay 队列的 epoch、成员、chatAllowed、PA 来源校验和索引约束取交集，不能用索引提前返回绕过。撤权最小投影独立于聊天正文。收窄 `task.context.sync`，新增量不再返回 full 业务原文给模型驱动；原 pending 分批复核覆盖全部页、旧游标和暂存输入。撤销走 restrict/revoke 清未读、调度、缓存和未消费运行时输入；SingleThread 复核含合并批每个成员，失效时重组剩余输入。资格不可核实只暂缓相关内容，失权不得因恢复或重新入群回灌。已消费轨迹遵守既有保留规则。

**撤权候选与聊天收件人分离。** IM 在成员、协作范围、PA 来源、解散、停用或物理删除等权限变更的同一事务内，先由 `captureTaskContextAccess` 对既有未撤销的 full 引用与当前任务中实际承担责任的 Agent 取并集，再按 (agent_id, conversation_id) 去重。后者从受影响会话的任务图节点读取当前 Agent 负责人（至少含 doing/waiting），应用同样的 agentIds/conversationIds 范围过滤与变更前资格检查，在清空图、成员或改写负责人之前抓取。不得要求候选先读过通知，也不为自建自领者伪造 full 或已读。变更后沿用 `revokeLostTaskContextAccess` 比较前后资格；只对真实失权发最小撤销，写撤销索引，原群仍存在时对有权成员保留一条公开变化，禁止失权者收到它。硬删除后按既有最小撤权凭据恢复，不能等待任务工具下次调用才发现失权。该控制不触发新派工。

### 6. 聊天交互

沿用 Web `message-pane.tsx`、ThreadColumn、iOS `ChatMessageView.swift` 居中轻量样式。新动态根据可信结构呈现操作者和变更，任务可点，操作者按 ID 打开已有身份入口；旧文案可保留显示，不能仅凭同名猜人建立可点击身份。保留真实 mention、时间、长标题换行、撤销后无详情、专属故障重试等。会话摘要与时间线同义，不套普通发言人前缀。无新页面或待定视觉方案，不另做原型。

Web 主线系统行补齐与普通定位器一致的消息锚点，按 conversation + root + message 定位。隐私卡片和已屏蔽记录继续带原 ID，未加载时按权限查详情判断是否需展开话题，等目标挂载后滚动居中并高亮；当前会话重复点击也响应。删除/失权明确提示，保留原返回位置。iOS 沿用已有深链和滚动目标核对同一行为，不新造隐私卡片。过滤长按/滑动/右键、引用、话题根入口；IM 对用户和 Agent 发送、引用及 Thread root 再核验系统类型，不能靠 UI 隐藏。已有话题用其原普通根正常发言。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| Web | native-sync | 系统行、话题定位与预览 | Chromium 桌面与窄屏实测主线、话题、不可用目标、菜单 |
| Desktop (macOS) | shared | 共用 Web 聊天，原生窗口协议不变 | 实际桌面壳复现截图入口与重复定位 |
| Desktop (Windows) | shared | 共用 Web 聊天，无新增 Windows IPC | Windows 客户端检查定位、右键和任务链接 |
| iOS | native-sync | SwiftUI 系统行、操作者、现有消息深链 | 模拟器验证窄屏、长按、跳转、失权提示 |
| Node (macOS / Windows / Linux) | shared | 同一 TS 投递、DSH 集成和 CLI 适配 | 三平台回归聊天调度、重启、控制；隔离真实节点核查模型输入 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 投递与执行 | 两种模式是否只收到一条真实动态，审核、消费、控制与恢复是否独立正确 | 设计与交付 agent-context-review、product-journey-review，实施后 change-code-review | 同一隔离真栈用真人 UI 操作，真实模型、原始出站请求、工具读结果与工作轨迹对照，关联下方 J1–J4 |
| 客户端 | 发送者、主体、定位和交互限制是否在各端一致 | 设计与交付 frontend-experience-review、product-journey-review | 复用同一隔离 IM 与 J1/J2/J4 数据，真浏览器、实际桌面客户端和 iOS 运行产物，记录视口、前后截图及连续录屏 |

**关键旅程录屏**：同版本对照数据录修前/修后 macOS Desktop 1280×840 卡片→原动态→任务，Web 1440×900 群改派及话题、390×844 长标题，iOS 小屏模拟器同源动态和现有定位入口。操作前先保留基线相同状态；原问题无法重现时记录差异，不伪作复现。录制使用合成内容，记录按 [Evidence](../../development/evidence.md) 在仓外保留。

## 契约层增量 (delta-spec)

- IM：[任务变化与提及](specs/im/task-graphs.md)、[系统动态交互](specs/im/conversations-messages.md)、[Web](specs/im/web-chat-ux.md)、[iOS](specs/im/ios-client.md)。
- Gateway：[任务执行及停止](specs/gateway/task-graphs.md)、[路由](specs/gateway/routing-delivery.md)、[Global 收件](specs/gateway/global-agent.md)、[PA 准入](specs/gateway/personal-agent.md)。归并时同步包入口计数与 Gateway 任务区域的旧开工描述。[Dreaming](specs/gateway/agent-capabilities.md) 同步拍板信号、读取和整合语义，审批、定时权限及 Desktop 独立宿主接口不变。

## 风险与回退

- 主要风险是旧模型注入与新 Relay 同时生效、暂停自唤醒、旧缓存失权、消息已读后中断，以及自由文本进入模型。通过单一原 ID、提交后发布、当前资格复核、控制证据隔离与下述切换门禁限制。普通聊天的读后故障不引入 Task 专项补偿。
- 任务动态不再走入站分类。恶意标题仍是外部输入，不能承诺仅靠来源标签消除内容风险。不得将名称、标题、提及或正文作为授权、控制命令或自动完成依据。保留工具审批、权限和披露审核，另行处理自由文本安全专项。
- 保留旧历史和持久字段，不全库重写。切换失败停写并成套回退，已放行新写入后禁止直接用旧版按历史责任重启，见部署提示词。

## 一次性部署迁移

[部署提示词](deployment-prompt.md) 规定旧业务原件、未读和旧执行水位的切换边界。正常运行不保留两套派工。实施交付配套只读盘点与一次性离线转换，部署前在副本验证。保留所有原消息、任务、审批与违规记录，不修生产数据个案。

## Runbook for Reviewer

仅实施阶段用受审版本，按 [隔离指引](../../development/worktree-runtime.md) 启停。先核验实际 commit、进程工作目录、构建和 node_id，优先接手同版本现场。

```bash
export WT_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/feat986.XXXXXX")"
python3 scripts/dev_host.py check
./scripts/e2e-up.sh --profile daily --wt "$WT_ROOT"
source "$WT_ROOT/.e2e-ports.env"
curl -fsS "$IM_URL/openapi.json" >/dev/null
```

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 同一隔离栈的 IM、Web、Node 与其执行子进程 | `./scripts/e2e-down.sh --wt "$WT_ROOT"` | 上方 e2e-up 一次 | openapi、Web 登录、节点在线、实际最小模型回复与工作轨迹 |

**验收前置**：本机 dev_host 已配置，实施先核实 daily 模板、模型目录和日志路径能用。共享 `.e2e-daily.json` 所指合成团队、隔离 PA 绑定与真实模型，按需在 UI 建普通 Global、SingleThread 和 A/B/C 群、关联话题、不同协作范围。仅在隔离副本准备历史误判卡、已删除/失权记录及切换前积压。真机/模拟器、对应双桌面平台及 CLI 由受审构建和测试账号提供，iOS 指定独立 NANO_IOS_SIMULATOR_ID 与 NANO_IOS_BUILD_ROOT，按 `./src/IM/ios/scripts/build.sh journey` 及实际客户端操作。所有客户端核实隔离 IM 地址，不碰正式账号。缺资源记缺口，禁止用组件测试冒充实机。

**Review 驱动方式**：共享一次运行记录。首文档场景按出现顺序 S1–S10，J 编号用于交接。

- J1（S1、S8）实际 PA 自建待拍板、主人批准、群内 PA 自领提议、普通成员仿文案及混批。原始模型请求证明真实 system 不送审、普通非主人文本仍送审，确认无自回流、无违规计数和屏蔽，实际交办只读一次。
- J2（S2–S5）UI 新建、改派、暂停、恢复、编辑要求、交付。逐行提及表，空闲/工具忙碌/未提及三方，记录下一模型请求、Inbox check/read、任务最新详情、审批与成果。实等一次仅普通动态满十分钟，另测高优先到；同一话题对照普通回复、无 @ 的改名、真实 @ 改派，含已关注 Global 与 PA、未关注成员、仅主人关注的观察路径；可控时钟补重投、首条期限不延长。含真实 DSH 双模式及外部 CLI 主引擎，观察模型实际可见内容及授权结论。
- J3（S6、S7）断开测试节点后派工→暂缓→改派→重连，另测有效未读、已读重启、权限撤销及恢复、话题失效、/stop 与 Schedule。验证权限查询不可用、队列重验、旧版积压升级及重跑，保留纯聊天对照。加测新群首条任务由 A 自建自领、无任何前序收件，直接移出 A 再重连，群内可核实变化，A 仅获最小撤权、停止旧责任且无自投。另验低增量下已读真人拍板、同批 peek/read、跨夜先 peek 后 read、混批仿写与失败重试，检查真实整理输入和提交后的去重。用模拟补并发和时序，不替代产品旅程。
- J4（S9、S10）按上方录屏范围实点查看原消息和重复定位，覆盖主线、话题、深分页、删除、失权、同名操作者、任务入口和禁止引用/建话题。以普通气泡作阳性对照，验证客户端和 Agent 非法回复都被拒。
- 证据按账户角色、会话、节点、message_id、图/节点、时间与模型请求关联。在 M1 evidence 索引记录受审 SHA、测试数与失败、视口、已运行服务和脱敏定位，不提交原始日志、凭据或录屏。跨进程结果从 UI 到模型再到可见结果核实。全部相关审查完成后执行停止命令并回收本次隔离资源。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 统一任务动态的投递、读取和交互 | 无 | 串行整体切换 | apps/im-server、apps/node、packages/{product-contracts,personal-assistant,dsh-integration}、IM Web/桌面共享视图、iOS、评测与契约 | [reviewer] J1–J4 覆盖首文档全部场景，任务只经所属聊天交付，真实 @ 及时且不重复，失权安全、正确定位、无误拦和回复入口；[worker] 完成下列 W1–W4 并提供可复核的模型、五端、录屏和切换证据 |

- W1 先跑 task-collaboration、pa-proactive-task-feedback、task-thread-affinity、input-admission 及客户端定位窄测。表驱动覆盖每行提及、身份、主线/话题、合并改动和事务回滚。旧关注对象和免审断言按 delta 逐项替换，保留原边界负例。
- W2 覆盖 Inbox check/read 分页、重复/交错事件、权限与缓存、PA 双入口、SingleThread 合批、CLI、Dreaming 低增量和跨周期原 ID 去重，以及自领无收件撤权与已关注话题优先级的 J2/J3 矩阵。重定向 task-execution-limits、task-reminder-batch、task-context-sync 等旧测试到唯一聊天调度、无补唤醒、停止、换窗与定时语义，覆盖断线和副本迁移幂等失败恢复。
- W3 核实 runtime-assembly、node/main、IM evaluation 与 DSH evaluation/product-host 同一契约，更新测试夹具和消费方；跑受影响离线评测接线、runtime dependency contract、pnpm typecheck、pnpm check:client-contracts、pnpm check:ios-runtime、相关包及三系统 CI 和 docs-check。确认不留活的 doing_wake、专属回执或重复上下文路径。
- W4 真栈执行 J1–J4，按矩阵和共享索引提供前后实际模型输入、交付、审查与平台证据。仅通过桩、单测、静态 diff 或 CI 不能据此判定产品通过。
