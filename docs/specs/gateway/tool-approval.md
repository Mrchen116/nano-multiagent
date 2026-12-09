# Gateway - 工具审批

> 对齐: bugfix-914
> 上级: [Gateway Specification](spec.md)

## Purpose

本领域定义节点与工作区的自动审批策略、工具调用适用的授权范围、独立审核的证据和失败处理。配置与升级操作见[Auto 权限配置](../../operations/auto-permissions.md)。

## Requirements

### Requirement: Gateway 可统一选择自动工具权限分类模型

运维者可在 PA 顶层 LLM 配置中选择一个已注册模型,供当前 Gateway 内所有 Agent 与运行来源
的自动工具权限分类统一使用。该字段可省略,修改随 Gateway 重启生效。

#### Scenario: 不同 Agent 共用统一分类模型
- **GIVEN** 两个 Agent 分别使用模型 A 和 B,Gateway 配置选择已注册模型 C 作为自动工具权限分类模型
- **WHEN** 两个 Agent 从任一 PA 运行来源触发自动分类
- **THEN** 两次分类都使用 C
- **AND** 两个 Agent 的正常回复与工具后续运行仍分别使用 A 和 B

#### Scenario: 省略字段时保持按 Agent 复用
- **GIVEN** Gateway 配置未选择自动工具权限分类模型,两个 Agent 分别使用模型 A 和 B
- **WHEN** 两个 Agent 分别触发自动分类
- **THEN** 分类分别使用 A 和 B,Gateway 正常运行

#### Scenario: 配置未注册模型时拒绝启动
- **GIVEN** Gateway 配置选择的自动工具权限分类模型不在 `llm.providers` 中
- **WHEN** 运维者启动 Gateway
- **THEN** Gateway 拒绝启动并明确指出该字段的模型无效

#### Scenario: 专用分类模型失败时不改用 Agent 模型
- **GIVEN** Agent 使用模型 A,Gateway 选择模型 C 进行自动工具权限分类
- **WHEN** C 的分类调用在同一模型的既有重试后仍超时、失败或返回不可解析结果
- **THEN** Gateway 不改用 A 或其他模型重新分类
- **AND** 有人值守时进入既有显式审批,无人值守时遵守既有 unattended fallback

#### Scenario: 修改选择后重启才生效
- **GIVEN** 当前 Gateway 以模型 C 进行自动工具权限分类
- **WHEN** 运维者把配置文件中的选择改为 D,但尚未重启 Gateway
- **THEN** 当前进程继续使用 C
- **WHEN** 运维者重启 Gateway
- **THEN** 后续自动分类使用 D

### Requirement: Auto默认采用Codex规则且可配置为CC或DSH规则

#### Scenario: 默认审核规则
- **WHEN** 用户未选择其他Auto规则
- **THEN** 工具权限审核采用 Codex 规则，保留可信来源、拒绝计数、人工审批和无人值守分流；已有显式 CC 或 DSH 配置保持有效。

#### Scenario: CC与DSH审核使用去重后的指令和来源明确的历史
- **GIVEN** 当前使用 CC 或 DSH 审核规则
- **WHEN** Agent 在含运行快照、已加载 Skill 或多轮消息的会话中请求执行受审工具
- **THEN** 审核将已加载的项目指令（及该 Agent 私有目录 `~/.nanoassistant/agents/<agentId>/ROLE.md` 经宿主校验有效的已确认角色约定；在 CC 规则下提供长期职责范围参考而不覆盖用户限制或外发边界，在 DSH 规则下仅作约束）放在独立区，按原生指令更新顺序解释替换与移除；同一指令正文只保留最后一次出现，不重复序列化其 source 元数据。
- **AND** 历史沿用原生有效上下文，省略运行快照和 Skill 正文；保留用户原话及简短来源、工具调用和执行状态，最后一条是完整待审核动作。全局 Agent 私稿不视为已向用户提出的提议。
- **AND** Inbox 结果单独保留宿主提供的发送者、目标、消息标识、分页/部分内容及已有回复关系；只有本进程真实观察的消息具备 live 来源，恢复或继承后失去该来源的内容只作为历史背景。不会根据正文自称身份或补造回复关系。
- **AND** send_message 的结果保留实际状态和投递标识；只有 sent 证明提议已发送，accepted、held_for_revalidation、unknown 或错误不能替代送达。短确认必须结合原发送者与真实聊天理解。
- **AND** 通过 run_code 执行的 Inbox/发送子调用按公开执行事件恢复对应结果；已被原生压缩移出有效历史的调用不会因此重新进入审核。

#### Scenario: CC与DSH审核请求预计超过独立模型窗口
- **GIVEN** 当前使用 CC 或 DSH 审核规则
- **WHEN** 完整审核输入的原生估算值加本阶段输出预留超过审核模型声明的窗口
- **THEN** 不提交该次模型请求，记录为审核不可用并走既有人值守/无人值守分流；不计为安全拒绝，不裁掉授权或待审参数，不切换审核模型。
- **AND** 估算不是供应商精确分词；供应商实际返回的超限或其它错误仍按原失败路径处理。

#### Scenario: 子 Agent 统一采用委派权限
- **WHEN** 原生 DSH 普通 subagent、Workflow child 或后台知识维护子任务执行工具
- **THEN** 使用原生 `approval=never`；Auto 放行才可执行，不放行时返回阻断原因交回父 Agent，不发起子 Agent人工审批卡，也不借无人值守 fallback 扩权。
- **AND** 既有工具范围、Auto 规则和父级指令来源继续生效；父级补充指令后的重试仍需重新判定。

#### Scenario: 外部 worker 的 Auto 请求
- **WHEN** 外部 Worker 发起交互提问
- **THEN** 原请求取消，问题与选项交回原父级；父级可以补充业务信息。
- **WHEN** Codex 或 Claude 内置 Auto 向宿主升级一项可单次放行的具体动作，或 Antigravity 的一次宿主 Auto 判定需要人工
- **THEN** 有人值守时，根会话绑定的主人在与该 Agent 的 Nano IM 私聊看到 Worker 标签、运行时、ID 和实际请求的动作、目标及原因；只有主人答卡可放行该次调用。Codex/Claude 不接受第二个模型审核，Antigravity 按根会话的人类原话和已有审批规则作出判定。
- **AND** 无人值守按所属 Agent 配置的 fallback 处理；终局拒绝、仅支持持续授权的请求、取消和过期均不能以迟答或父级消息放行。拒绝或无人值守决策向父级回报。宿主绑定的内部通信工具继续直接可用。

#### Scenario: 配置切换规则
- **WHEN** 运维者选择DSH默认规则并重启节点完成生效
- **THEN** 后续工具权限判定使用DSH规则；独立审核模型选择仍按既有契约，不能改用另一条并行审批链或绕开产品来源规则。
- **AND** 配置生效前已发出的审批仍对应原请求，迟答不复活取消调用。

#### Scenario: 规则切换不改变审核模型失败处理
- **GIVEN** 节点配置了独立审核模型
- **WHEN** 该模型在已有重试后仍失败或无有效判定
- **THEN** 不自动换回执行Agent模型复审；有人值守/无人值守分别走既有分流。

#### Scenario: 逐Agent选择与节点继承
- **WHEN** 用户为 Agent 明确选择 CC 或 Codex，或清空选择回到节点继承
- **THEN** 明确选择优先于节点规则；空值沿用节点既有 Codex/CC/DSH 规则，节点未配置时采用 Codex，不改变 Auto 开关、工具权限、审核模型或其他 Agent。
- **AND** Codex 的证据保留和预算恢复遵循“Codex Auto 按风险与授权进行独立、有界的审查”，不沿用 CC/DSH 的不裁剪超窗处理。

#### Scenario: 下一轮切换保持进行中请求
- **WHEN** 新策略经所属节点成功应用
- **THEN** 既有聊天的下一轮新回复使用该策略并保留历史；正在执行的整轮与已发出的人工审批仍保持原策略和原动作关联。
- **AND** 既有普通可接续子会话恢复后使用所属 Agent 当前已生效的审批配置，任务历史和原始委派授权证据继续可用。

#### Scenario: 审批策略统一由节点与 Agent 配置继承，不再读取工作区局部 config.yaml
- **GIVEN** Agent 绑定的 workspace 中不存在或残留旧 `<workspace>/.nanoassistant/config.yaml`
- **WHEN** 节点加载审批规则并执行审核
- **THEN** 审批策略仅从 `~/.nanoassistant/config.yaml` 与该 Agent 自身配置继承合并，忽略工作区局部 `config.yaml`；CC/Codex 规则对自身记忆与 `ROLE.md` 的放行目标锚定于 `~/.nanoassistant/agents/<agentId>/`

### Requirement: Codex Auto 对普通工作区和临时文件编辑直接放行

路径解析以会话当前有效工作目录为相对路径基准，并以会话创建时绑定的不可变工作区根（及系统临时目录）作为授权边界根。

#### Scenario: 普通 Write/Edit/ApplyPatch
- **GIVEN** Codex Auto 已开启，工具自身约束允许，且没有需由模型解释的自定义审批规则
- **WHEN** Agent 通过 DSH 原生 `edit`、`write` 或 `apply_patch` 在当前绑定工作区或系统临时目录内创建、更新、删除或移动普通文件
- **THEN** 无需模型审核即可执行，补丁中的每个源路径与移动目标路径均通过同一边界与普通文件检查，现有工具执行约束继续生效。

#### Scenario: 越界、受保护路径与无法确认的补丁
- **WHEN** 任一目标路径（按会话有效工作目录解析后）或真实物理目标越界、指向非普通文件、命中受保护目录/文件，或补丁为空、语法无法解析、携带沙箱提权参数
- **THEN** 不获得免审放行，按原工具审批流程处理。

### Requirement: CC Auto 对普通工作区文件编辑直接放行

路径解析以会话当前有效工作目录为相对路径基准，并以会话创建时绑定的不可变工作区根作为唯一免审边界根。

#### Scenario: 普通 Write/Edit/ApplyPatch
- **GIVEN** CC Auto 已开启，工具自身约束允许，且未配置非默认自定义审批规则
- **WHEN** Agent 通过原生 `edit`、`write` 或 `apply_patch` 在绑定工作区内创建、更新、删除或移动普通文件
- **THEN** 无需分类模型审查即可执行，补丁涉及的全部源路径与移动目标路径均通过工作区边界与受保护文件校验，工具的读取与并发修改约束仍有效。

#### Scenario: 越界、受保护路径与无法确认的补丁
- **WHEN** 任一路径在绑定工作区外、真实目标越界、目标受保护、补丁语法无法解析或不能确认归属
- **THEN** 不获得工作区文件免审；相对路径基准变化、目录外路径或符号链接不会绕过权限约束。

### Requirement: 普通工具审批遵守当前有效执行上下文

#### Scenario: PA 长期跨聊天历史
- **GIVEN** PA 的消息库含长期、跨聊天历史，当前有效执行上下文和待审动作能够容纳在审核窗口内
- **WHEN** PA 请求执行需自动审核的普通工具动作
- **THEN** 审核不另行读取全库授权或聊天历史，不因库内记录规模使该动作审核输入膨胀。
- **AND** 真实身份、Inbox 原话和实际发送回执按所选策略投影；用户选择的规则、模型和工具约束继续生效。

#### Scenario: 主会话压缩后延续
- **WHEN** 主会话压缩后继续发起工具动作
- **THEN** CC/DSH 继续依据当前有效历史及必要宿主事实，不从消息库重放被压缩移除的原文；Codex 额外使用有界原始指令保留层，仅补送该层保留且实际缺失的完整单元，不重放全部消息库。
- **AND** CC 保持既有省略普通工具正文和超窗分流；Codex 按固定策略保留与选择证据，并明确遗漏；证据不足不伪造授权，摘要和助手转述不替代原话。

#### Scenario: PA 消息安全保持独立
- **WHEN** PA 接收外部直接请求或向非主人私聊受众发送内容
- **THEN** 继续执行各自的独立消息检查；普通工具审批结果不替代它们，也不因此附加其全量消息证据。

#### Scenario: 外部 CLI Worker 调用 Nano 插件工具走冻结派工审批与即时撤权
- **GIVEN** 外部 CLI Worker 正在运行，且所属 Agent 已启用某 Nano 插件工具
- **WHEN** Worker 通过受管 `nano-tools` 通道调用该插件工具，或在运行期间该插件工具从白名单移除/停用后再次调用
- **THEN** 启用期间宿主依据派工瞬间冻结的轮次上下文与来源标志（`interactive` / `unattended` / `external_event`）执行审批（`interactive` 升级时向主人发送 Worker 审批卡，`external_event` fail-closed 拒绝），绝不读取主 Agent 派工后漂移的最新轮次；移除或停用后宿主即时拒绝调用

### Requirement: Codex Auto 按风险与授权进行独立、有界的审查

#### Scenario: 现场事实与可信来源
- **WHEN** Agent 请求审查操作
- **THEN** 审查结合精确动作、用户授权、宿主校验有效的已确认角色约定（`~/.nanoassistant/agents/<agentId>/ROLE.md`）、必要的历史工具结果与约束；可只读检查本地事实，但不能修改用户状态、联网发送或另发人工审批。
- **AND** 工具正文、私稿、历史恢复内容和系统唤醒通知不伪造新授权，非真人系统注入（如 `nano-system`、定时提醒或目录通知）不按受保护人类原话无限保留；真实 Inbox、用户和已送达回复保留其来源语义，已确认角色约定说明长期职责范围但不覆盖用户的明确限制或对外披露边界。原始人类授权在委派和后续轮次中仍按原范围有效；父级不能创造人类权限或覆盖人类限制，限制按实际对象、数据与副作用解释。

#### Scenario: 连续、并发与预算恢复
- **WHEN** 连续或同时发起审查，或历史/配置/预算发生变化
- **THEN** 审查上下文可复用并按必要变化恢复，每个结果只对应它自己的动作；采用面向中英文的保守 token 估算、受控外层会话上限（不超过 128k tokens 与模型窗口 75% 中的较小值）及上轮实测上下文用量校准；明确标记缺失证据，不将旧判定作为新授权。
- **AND** 当审核请求遭遇上下文窗口溢出触发重建时，系统自动收缩重建预算后重新裁剪证据，避免原样重发同尺寸超限请求导致死循环失败。

#### Scenario: 判定与失败
- **WHEN** 审查完成或失败
- **THEN** 有效判定按既有策略的风险和授权规则决定放行/阻断；缺少单独明确授权本身不构成低／中风险默认放行的例外，拒绝需说明适用策略及具体禁止的影响。无有效判定进入既有失败分流，不冒充 allow，不计为安全拒绝。
- **AND** 审计区分所选策略、快速放行、模型判定与不可用，并记录可获得的耗时和模型用量；缓存命中不作保证。

### Requirement: Nano Auto 的指定查询与会话计划记录不依赖分类审核

#### Scenario: 查询已有工作与记录当前会话计划
- **GIVEN** Agent 使用已开启的 Nano Auto，且工具自身权限与作用域允许调用
- **WHEN** 用户要求查看已有 Skill 列表、任务图、提醒列表与详情、Workflow 定义或运行记录、当前 goal，或者记录当前会话计划
- **THEN** `skill_manage list`、`task_graph list/get`、`schedule_list`、`schedule_view`、`workflow list/read`、`get_goal` 与 `todo_write` 不请求分类模型，并按原工具语义执行
- **AND** 工具可用性、确定性拒绝、作用域、ACL 与参数/执行约束保持有效；记录计划不会自动启动工作

#### Scenario: 相邻动作继续审核
- **GIVEN** Agent 使用已开启的 Nano Auto，且没有其它既有显式放行
- **WHEN** Agent 发起上述工具的其它写入、调度（含 `schedule_create`、`schedule_edit` 更新/暂停/恢复/删除）、编排或 goal 生命周期动作，或者执行 Bash/公开消息发送
- **THEN** 不因该工具或相邻工具具有查询功能而获得本批豁免，继续既有审批路径
- **AND** 缺席 action 的 Workflow 默认启动不属于查询

#### Scenario: Auto 关闭与 DSH 规则保持原路径
- **WHEN** 运维者关闭 Auto，或者选择 DSH 规则
- **THEN** 上述调用不继承本批新增豁免；Auto 关闭时保持原人工审批路径，DSH 规则下保持原审核路径

### Requirement: 审核请求 SHALL 使用原审核模型声明的推理能力

#### Scenario: 原模型不支持 low
- **WHEN** 所选审核模型声明可调推理能力
- **THEN** 支持 low 时使用 low，否则使用该模型声明的默认档位或首个支持档位；未声明可调能力时不强设 low。
- **AND** 保留同一审核 provider/model、完整适用证据、判定规则及失败分流，不通过换模型或删证据放行。

### Requirement: Codex 独立审核通过原生只读工具调查

#### Scenario: 文件后段与关联证据
- **WHEN** 独立审核需要核实待审动作
- **THEN** 可使用 read/read_image/glob/grep 的原生读取、图像和查找能力，不受专用调查器仅文件开头或固定目录首批限制。
- **AND** 无 bash、网络、写入或委派权限；需要命令调查而无法得到的事实保持未知。

### Requirement: Codex 审核保留原始指令及完整性边界

#### Scenario: 长会话、委派与重建
- **WHEN** 审核经历长历史、子 Agent 委派、fork 或上下文重建
- **THEN** 独立保留有界的完整真人原话与必要多轮问答/回复背景、可信来源及顺序；在 PA 场景下，保留层限定于最近 3 天内的主人参与会话（排除 `observer` 观察会话）及直接主人输入与宿主核验的任务控制事实，按同会话连续时间线（跨分页并衔接已送达消息）为主人原话保留紧邻多条前文（3–5 条）与显式引用目标并将相邻轮次合并为可读连贯片段，按单会话 3k tokens、总计 8k tokens 控制上限；首次或重建审核时独立完整呈现，增量复用轮次仅对照审核器已有历史补送新增未送达片段，后续限制/撤回同样适用。
- **AND** 父 Agent 转述、历史摘要、记忆和旧 allow 不产生新真人授权。

#### Scenario: 子 Agent 启动后收到新授权或撤回
- **WHEN** 原生子 Agent 的工具调用进入 Codex Auto 审核
- **THEN** 从其绑定的根会话补入已接收的有界真人原话，保留消息来源和作用范围，覆盖委派之后收到的授权、限制和撤回。其他根会话的证据不参与该审核。
- **AND** 模型审核期间这份证据发生变化时，旧判定失效，在现有预算内使用更新后的证据重审。无法确认所属根会话、无法完成重审或审核记录落盘期间证据再次变化时，按审核无结论处理。

#### Scenario: 不完整原话与时间窗口边界
- **WHEN** 保留层覆盖范围之外存在更早历史，或窗口内的原始指令无法在总配额/单会话配额内完整提供、存在未拼齐分片或来源不全
- **THEN** 保留层头部以中性说明标清覆盖时间范围（如最近 3 天主人参与会话），仅在窗口内真正发生截断、分片缺失或压缩后无原话时输出不完整警示并明示剩余证据非完整授权；不截掉限制留下半条许可，不因系统长期运行超过时间窗口本身而永久触发不完整警示。

### Requirement: 共享宿主操作按动作与目标进行一次权限判定

#### Scenario: 只读观察与纯导航
- **WHEN** 获授权的 Agent 或绑定 Worker 在自己的标签页或已绑定窗口中执行状态查询、只读观察、截图落盘、后台滚动，或短时复用同窗口已允准的纯导航快捷键
- **THEN** 宿主本地判定，通过后立即执行而不请求分类审核模型；调用身份或目标失效时停止。

#### Scenario: 修改页面或窗口与多轮语义延续
- **WHEN** 任务打开或导航地址、点击、输入或上传文件（含跨源重定向后对落地页面的写操作，以及在多轮对话中按同一会话上下文延续先前的网页或窗口操作）
- **THEN** 宿主采集当前页面或窗口的真实观察证据，结合会话历史与人类授权进行一次审批：未获自动放行或关闭自动审批时，`single_thread` 有人值守轮次发起 IM 人工审批卡，而 `global` 主会话与任意绑定 Worker（包括内置 DSH Worker 与外部 CLI Worker）均走同一宿主席位与单次审批判定，未自动放行时将阻断原因交回调用方 Agent（不额外弹出 Worker 审批卡，也不借无人值守 fallback 放行 `computer_use`）；外部 CLI Worker 对其他原生工具仍走其既有审批路径。拒绝、撤销或执行前目标已改变时不投递原动作，且审批审计与工作视图不保留页面私有正文或剪贴板内容。

#### Scenario: 后台 Worker 自动授权解析、非主人/外部触发 fail-closed 与同分区并发保护
- **GIVEN** Agent 已开启 `computer_use`，且宿主负责为后台 Worker（内置 DSH 与外部 CLI）管理电脑操作席位
- **WHEN** 主 Agent 派发或续派后台 Worker，或同一主 Agent / 同一运行时宿主分区内多个已授权活跃席位并发发起 `browser` 或 `desktop` 操作
- **THEN** 宿主自动从主会话当轮已验证的直接主人消息或已消费 Inbox 主人消息解析授权证据并绑定或原地刷新席位（不跨不同聊天会话拼接窗口上下文；多轮主人跟进更新上下文，纯内部/Worker 回报唤醒轮在同授权纪元且原请求未撤回时延续既有席位；运行中未挂载电脑入口的外部 CLI 收到主人普通跟进时不被抛错阻断），不要求主 Agent 传递授权引用参数；一旦触发来源含外部事件、无人值守定时/心跳或非主人消息（含当轮未命中主人消息的 Inbox 读取），宿主自动 fail-closed 拒绝授予新席位并撤销该 Worker 既有席位；关闭 `computer_use` 或停止 Worker 时立即撤销席位与延续凭据
- **AND** 同一运行时宿主分区内不同活跃席位并发操作同一表面（`browser` 或 `desktop`）时有序互斥，执行完成、审批拒绝、抛出异常、调用中止或席位撤销时释放互斥占用且不阻塞后续请求，同时不影响 `single_thread` 人工审批卡挂起与放行流程


### Requirement: 通用凭据交接与动态 MCP 工具遵循来源隔离、独立 fail-closed 与续办交互审批边界

Gateway 对 `external_credential`、`dynamic_mcp` 与动态挂载的 `mcp__*` 工具执行以下审批规则：
1. 只读状态查询（`external_credential(status)`、`dynamic_mcp(list)`）直接放行；真人私聊直接触发的 `external_credential(request)` 允许直接发起受保护卡片（由真人在卡片上显式核对目标并提交完成授权）。
2. `external_credential` 与 `dynamic_mcp` SHALL NOT 因 `alwaysAllowTools` 被静默放行；变更或执行动作（`clear`、`run_cli`、`mount`、`unmount`）及动态挂载的 `mcp__*` 工具继续遵循既有 Auto 审核或显式人工审批策略。
3. 外部事件（`external_event`）、定时任务（`schedule`）、心跳（`heartbeat`）及其他无人值守来源对 `external_credential(request | clear | run_cli)` 与 `dynamic_mcp(mount | unmount)` 实施独立 fail-closed 拒绝，**不受 `unattendedFallback: 'allow'` 影响**。
4. 经活态核验属于主人合法授权的 `single_thread` 凭据续办轮，在工具审批路由中按有人值守交互会话处理并保留原主人请求上下文，避免在关闭 Auto 时被误判为无人值守而直接拒绝。

#### Scenario: 外部事件与无人值守来源独立 fail-closed 拒绝凭据与动态挂载操作
- **GIVEN** 某 Agent 即使配置了 `unattendedFallback: 'allow'` 或包含 `alwaysAllowTools`
- **WHEN** 外部事件、定时任务或心跳轮尝试调用 `external_credential(request | clear | run_cli)` 或 `dynamic_mcp(mount | unmount)`
- **THEN** 宿主直接 fail-closed 拒绝，不发起凭据卡片、不挂载/卸载 MCP、也不执行受控 CLI

#### Scenario: `single_thread` 凭据续办轮保留交互审批路由而不被误拒
- **GIVEN** 一个关闭 Auto 审批的普通 `single_thread` Agent，主人在私聊卡片完成高德 MCP 凭据验证并触发自动续办
- **WHEN** 续办轮调用刚挂载的高德原生 MCP 工具或受控 CLI 命令
- **THEN** 该调用按有人值守交互路由进入正常审批流程（而非按无人值守被静默拒绝），且保留原主人请求作为审核依据
