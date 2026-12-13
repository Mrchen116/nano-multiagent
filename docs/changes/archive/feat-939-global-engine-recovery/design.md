# feat-939: Global 主运行引擎可靠性与故障恢复 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

基线 preview/desktop-solo-all-phases d88e1b320。cli-main-runtime 的 drainAgent 循环等 activeTurnPromise，握手和 send 在 activeTurnDone 前，onEnd 读取可变 slot，结束先续排队再检查配置。drivers 只在有 active 时把 exit 变成终态，空闲死亡可留存句柄。ACP 初始化请求已有 60 秒确认期限，prompt 刻意无此期限。Node main 在配置准备与生效时读快照，DSH integration 快照与配置应用等 whenIdle，通用 session.cancel 会停 Worker 和工作流。Global projectRootPage 中断只处理已读项，普通失败只在没有已读项时查首条 wake。IM gateway 已按 active_retry_relay_id 更新，但生命周期取消未必再收到回执。以上解释风险，不推断现场原因。

### 既有约束

保持 DSH 公开接入与进程边界，复用 typed contracts。单独分支，不触及私聊状态行。保留后台工作与既有安全、审批、身份和生命周期隔离。无推荐强杀静默阈值。

### 可复用能力

沿用 ConfigurationOperations 同 Agent 串行、prepare/persist/apply 回执，SessionRehydration、handoff、Inbox 通知快照、主轮 Work 和 IM 系统提示。进程回收只用已有 terminateRuntimeTree，禁止重启共享分区。CLI 独立执行、设置操作、重试归属可分别用确定性夹具验证。

### 相关历史

feat-926 失败回执，feat-932 主 CLI 与跨引擎轮换，bugfix-933 接入探测。不改变首次设置。

## 架构总览

设置 → IM 管理权限 → 节点按 Agent 串行 → 暂停目标新唤醒提交 → 校验后台占用 → 有界收束主轮 → 投影旧 Work/回执 → 按已有方式应用或保持配置 → 释放并恢复未处理唤醒。健康与具体重试按各自证据更新。重连沿用按需启动，返回“已重置连接，下次消息时重新连接”，不发送测试消息。

## 关键决策

- **分开协议确认和模型执行。** 驱动提供退出失效和活动信号。以当前驱动实例或代次隔离回调，覆盖启动、空闲、send、运行和停止。真实退出/通信断开使当前轮及时终结，下次工作拉起新驱动。握手保留有限期限，允许显式中止。能取到的文本、思考增量、工具、审批、重试、错误和退出只更新内部时间，不增加推理载荷或展示。无流式要求。认证与配额沿用暂停周期策略，其他执行、协议及网络错误走现有脱敏分类，当次失败后允许后续输入。无隐式跨引擎或重发。
- **只在用户明确操作时收束。** 先验证候选和占用，在写盘前阻止不安全操作。给自然结束短暂机会，CLI 请求停止，短期限后强制关闭该主进程树，确认回收失败则拒绝，不共用会关闭后台的注销路径来做重连。跨引擎时有活跃 Worker 或工作流须拒绝。DSH 只针对绑定根取消 fallback 和主轮，保留 Inbox，不走通用 stop，不能及时空闲时返回忙。各阶段在节点请求期限内收束（正常目标 10 秒内，CLI 停止宽限约 1 秒、回收约 5 秒，DSH 约 5 秒）。不因配置保存就发 healthy，成功主轮才证明健康。
- **原任务逐次结算。** 以冻结的 notification、实际消费和 relay 身份关联终态，覆盖同轮多 wake、未读中断及混合已读，不把无关历史未读归新轮。重投同 relay 幂等。成功只认原项实际处理，未完成的重试显示中断或失败并允许再次重试。停用时 IM 同事务终止活动重试并推送，迟到回执不能翻转。节点重启按持久记录恢复，明确中断或失去在途执行时结算，不将短暂断网等同于中断。

## 接口与数据流

1. IM 新增 POST /im/v1/agents/:agent_id/reconnect，JSON {}，授权与编辑同级，限在线已启用 Global/PA。走 agent.runtime.reconnect 节点命令（agent_id，返回 {ok:boolean,message?:string}），校验归属和生命周期。按 Agent 排斥并发配置/重连，超时明确结果未确认。Web 与 iOS 编辑页在主引擎附近增加次要文字操作，确认可能中断当前工作，操作中禁重入，反馈与保存分开；主动切换亦提示中断风险。沿用现有控件，无新增视觉方向。卡片沿用 failed 可重试，增加 retry_interrupted 标识，重投清掉标识，不增加聊天控件。
2. Node 在准备阶段识别主模型、主引擎变化，复用同一收束入口。DSH 使用 integration 内部 typed RPC 检查目标占用及取消，快照不能吞掉未知占用。CLI 提供 recoverAgent(agentId: string, switching: boolean): Promise<void>，失败抛错，冻结续跑至 releaseRecovery(agentId: string)。旧轮终态落账后再轮换。配置失败也释放，写盘后异常沿用 pending 恢复，不虚报回滚。其他配置不主动中断。
3. Global 提供 holdRecovery(agentId)、settleRecovery(agentId)、releaseRecovery(agentId)；先挡新唤醒，允许入站落库，结算旧根投影后，按未执行的 Inbox 通知重排新唤醒，避免已读重放与丢失排队消息。CLI 旧 queuedInputs 中 Inbox 由宿主重排，其他未执行输入保留或在无法安全迁移时阻断。禁止旧驱动工具调用借用新轮授权。
4. Consumer 是当前 Global/PA 主模型。保持现有 ROLE、正式记忆、已授权工具、近期摘要与通知范围；同引擎优先 resume/load，明确不支持或会话丢失才按既有重建上下文并留 Work 提示。交接摘要只在新引擎就绪后注入，不用失败前历史替代待办指令。检查实际提示、消息关联和真实模型回复。无工具/Feature 参数变化，核对随包手册、离线评测装配。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 桌面和窄屏设置重连与重试卡 |
| Desktop (macOS) | shared | 同一 WebView 设置与卡片，无原生桥变更 |
| Desktop (Windows) | shared | 同一 WebView，Windows 回收分支用契约测试 |
| iOS | native-sync | SwiftUI 设置、确认和卡片，模拟器构建与观察 |
| Node (macOS / Windows / Linux) | shared | 真实驱动与模拟子进程、共享 Node 回归，记录实测 OS |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 执行与契约 | A–E 的隔离、终态归属、进程和上下文恢复是否可靠 | change-code-review、agent-context-review 实施后 | 冻结 diff、受控子进程与集成测试、真实模型请求和 Work、delta |
| 用户旅程 | 用户能否恢复并分辨旧工作结果 | product-journey-review、frontend-experience-review 实施后 | 同一隔离栈，真实 Web 设置与聊天、iOS 模拟器、可控 ACP 故障和真实模型，交接原始截图、日志和数据路径 |

**关键旅程录屏** 录 Web 约 1280×850 的 B/D 设置恢复及卡片结果，不作前后对照。iOS 补截图。

## 契约层增量 (delta-spec)

镜像 specs/gateway/global-agent.md（有界恢复、静默和不重放）、specs/im/agents-nodes.md（设置入口）、specs/im/gateway-relay.md（独立结算）。既有工作与记忆归属不变。

## 风险与回退

外部动作一旦发出无法撤回。未知结果如实中断，旧连接作废，用户检查工作记录后自行决定重试。新引擎失败沿用失败卡。回退同一提交集，旧客户端仍可识别 failed。无生产操作。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 独立 IM、Node、DSH 与 Web | ./scripts/e2e-down.sh | ./scripts/e2e-up.sh --profile daily | .e2e-ports.env 的 IM_URL 登录后节点在线 |

使用本机 Node 24、pnpm 与主仓 Python venv，pnpm install --frozen-lockfile、pnpm build、npm --prefix src/IM/frontend ci。交接 live 栈、隔离数据、模拟 ACP 脚本及版本；审查结束由主 Agent 清理。通过登录后的产品设置接入可控 ACP，消息触发错误、重试后沉默，重连或切换并检查旧卡、新回复和 Work，DSH 真实模型回合核对原始轨迹。故障矩阵补真实驱动协议子进程与精确 Inbox/IM 用例，不声称 Windows 现场复现。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-recovery | Global 恢复全链路 | 无 | 1 | CLI、DSH integration、PA、Node、IM、共享契约、Web/iOS 和测试 | [reviewer] A–E，设置和卡片可理解，恢复不伤其他工作，真实模型与受控 ACP 证据分列。[worker] 握手无响应、无输出长轮、拒绝取消、迟到、崩溃、无 resume、工具审批和活动、跨模型/引擎、新目标失败、多消息、停启与 PA，核对四类 CLI 与 DSH、上下文、跨端、类型与仓库门禁。 |

## P0 验证和应用边界（优先于上文）

### 实际入口与交互

agent-detail-page 与 AgentConfigView 的已保存值为“当前”，保留原选择器表示候选。创建页 agent-create-page/AgentsView、onboarding 和 PA 创建没有“当前”。即使只有 DSH，编辑页也提供次要重连操作。复用切换确认及保存区域，直接展示候选显示名和模型（无模型用引擎默认），“先验证能否回复，可能用少量额度。通过后将中断当前处理”按场景裁剪。无需额外堆叠确认。重连以原配置验证，不承诺故障期间可用。

验证中原位显示对象、取消、忙状态，重复点击不多发；切换目标、离开或取消使本次结果作废，不能续用旧例外授权。收到通过才进入不可撤回的应用，显示“已验证，正在切换”等，最终以节点回执为准。错误保留草稿，明确旧配置仍在、登录/额度/网络/无有效回复等可证原因及重试路径。超时或不支持标准验证才在次级操作明示风险并允许继续，不把网络错误、空答或拒绝包装为超时；用户明确继续时也执行占用保护。应用被拒绝、结果待确认和成功分开，待确认时引导刷新，不假定回滚。

### 验证协议与隔离

- 新增 POST /im/v1/nodes/:node_id/runtime-verification，所属节点管理权限，转 node.runtime.verify。请求 {action:'verify',verification_id,main_runtime,default_model?,reasoning_effort?,setup_operation_id?} 或 {action:'cancel',verification_id}。verification_id 为每次随机 UUID。返回 {status:'verified'|'failed'|'timeout'|'unsupported'|'cancelled',code?:string,ticket?:string}，只带安全分类。节点独立执行，有界（目标 30 秒，传输另留回收余量），按 ID 取消，校验过期，清理临时资源。断线或客户端取消永远不直接触发写操作。
- 创建、修改、重连请求另带 runtime_verification: {ticket:string,allow_unverified?:boolean}，不入配置指纹。重连 body 相应替代上文空对象。IM 原有写链向节点透传，节点核对短期随机一次性凭据，绑定实际引擎、模型、推理选项、节点配置版本（含 ACP 启动配置和密钥变化），只有本次 timeout/unsupported 且显式同意才放行例外。过期、篡改与明确失败均不允许跳过。若旧调用无验证凭据则节点仍在首次创建/模型或引擎变化前自动验证。按已有 operation_id 绑定已准入写事务，重放已准入操作不重复调用模型。验证不占用配置写锁，失败不创建正式工作。服务修改沿用 ModelSetup / probeModels 真实请求、撤销和提交，首次引导同一次 setup 成功且模型、服务版本等价时按 operation id 一次性复用，不复用历史目录缓存。API 保存失败保留原值，不做隐式降级。
- 内置调用 DSH 公开 llm.stream，单独无工具请求，使用实际路由和凭据，独立 AbortSignal，不调用改写配置的 setup.test。不走备用。CLI 在空临时目录用真实驱动、候选参数和网络，不注入角色、工作区、记忆、Skills 或宿主 MCP，不开放工具审批，按协议限制内置工具、写入与外部操作，拒绝权限请求。只发固定短文本要求回复 READY。必须以真实助手文本确认，不接受驱动生成的成功摘要；ACP 必须 session/prompt。不能约束的第三方程序自身行为不作沙箱承诺。完成、失败或取消都关闭探测进程与临时目录。活动验证独立于卡住的旧执行，绝不将试答直接作为业务健康或旧卡成功。

### 提交、回执和恢复

- 验证和应用两个请求分离。重连和写入以 Agent 互斥，忙时拒绝重连。写请求传到期时间，排队后和任何首次中断前查期限、生命周期、配置版本。过期不得开始中断。写盘前若同 Agent 有影响切换的 Worker、工作流或其他占用则拒绝，DSH 同引擎改模型同样检查所有要等的会话，有界等 idle，快照检查不吞错。不碰其他 Agent。写盘后仅同操作恢复，旧执行保持入口冻结，应用和释放按回执重入，节点重新上线时从已写入配置恢复；未确认明确 pending，不重复中断已应用的目标。不能以 Promise.race 让旧动作晚到。跨引擎 Work 先记录退役与 supersedes 再发新轮，核对连续两次切换不产生 main_session_conflict。
- Inbox 将 wake 的本批交办项按调度次序冻结映射到当时的 relay_task_id，和展示给模型的全未读快照区分。重试必须有独立尝试标识，旧 read、旧 wake 不凭复用的 seq 取新 payload。按实际读记录判成功；未消费的当次重试即使轮成功也以未完成可重试收束，旧已终结项不重排。仅未执行且未消费的排队消息换新调度序号继续。恢复检查持久状态，保留未执行消息，不重做已有副作用。主轮健康按发生顺序为准，避免重试回执按补发时间覆盖新健康；解除 CLI 本地调度暂停不产生远端成功证据。

### M1 追加验证与交接

上述两组覆盖 F–H。Web 桌面和窄屏实测新增 ACP 可握手但回复失败、慢验证取消和迟到、旧配置可用、改选后成功、已验证但应用拒绝。录制或连续截图。iOS 模拟器实测主入口与关键反馈。对照真实 API 模型与受控 CLI 子进程，检查没有正式副作用和重复验证，检查拒绝旧票、取消后新选择、DSH 活跃子任务、迟到应用、重试两次与乱序健康。主验收前用隔离 daily 栈通过真实产品入口准备，记录大模型请求和工具后输入。临时 ACP 夹具用独立标志控制验证和业务轮。原 M1 worker 与 reviewer 均增加以上标准。CLI 探测与恢复、客户端交互、Inbox/IM 重试归属可独立实施验证，Node、内置验证与集成由主 Agent 完成。

### API 服务编辑与写请求重发

Web ModelServicesPanel 和 iOS ModelServicesView（含共用的首次设置入口）沿用 ModelSetup 的实际探测，新增 setup action=verify_save，携带原 save 参数和客户端随机 operation_id。旧节点无法识别应报错，不回退为自动保存。节点验证后仅保留短期内存中的本次草稿与探测结果，operation.state=testing，phase 为 verified 或 unverified（只限实际验证超时或协议无法验证），不持久化密钥。客户端仅对仍在当前页面、同一次提交且草稿未改变的 verified 自动提交 confirm_save + operation_id，显示正在应用。unverified 需要用户选择有风险的“仍然保存”且 allow_unverified=true，成功只说已保存未验证。明确失败不得继续。取消请求带 operation_id，过期取消不影响后续提交，离开或改选废弃本次等待，节点超时自行清理。通过前可撤销，一旦授权应用则停止提供取消，复核 revision 后沿用原事务提交或回滚。不在页面显示密钥，跨源变更不得向新地址静默发送旧密钥。现有 save 供旧客户端按原契约先验证再应用，不接受绕过。本次实际验证过的服务 revision 和模型可在同次首次引导复用，风险继续不算已验证。M1 追加地址和密钥编辑、取消离开、过期取消、明确失败、超时例外和应用阶段反馈实测。

IM 将新请求的 runtime_verification 及原申请期限与 candidate_json 中的写操作元数据一起保存，不写入 Agent 配置、不进入指纹。首次请求与恢复时从同一记录重建，重发沿用原到期时间。节点对尚未准入的写请求校验原期限与原票，过期、丢票、配置变更拒绝，不降级自动验证。无票旧入口仅在原期限内首次自动验证。以 operation_id 为界，节点确已验证准入才写 pending 并恢复，同一操作仅丢回执时不重扣、不二次中断。M1 验证未送达、过期重发与已准入丢回执三种情形。

## M2 用户看过实物后的视觉与操作修订（覆盖原对应条款）

以用户提供的两张真实截图和已确认的布局为依据。保留 Crewden 白底 #ffffff、次表面 #f6f6f6、正文 #30263e、系统文字 #6d6676 和品牌紫 #6b43d8（复用变量与本机字体）。沿用聊天系统消息的居中、行高和边距，正文 12–13px。比较过缩小黄色卡片，但它仍与助手回复争抢视线，去掉警示底、描边、时间与重复标题，不另外做卡片原型。

    用户消息                         [请帮我整理今天的进展]
                   暂时没能完成这次请求  重试  ···
    设置固定操作区   设置已在别处更新，草稿已保留。   查看最新设置

- 头像点维持现状，单聊及协作不再堆叠横幅。错误简述优先使用有帮助的已知原因，未知用普通话术。无模型 ID、内部异常、诊断字段。管理者可直接重试，更多里用现有弹层风格提供工作、设置及折叠详情，保留登录和限流指引。Web 处理窄屏、点击外部和 Escape。iOS 原生菜单。按实时回执显示进行中、完成与中断，完成轻量勾选，中断保留防重复提示，群里保留主语。
- Web 配置保存信息只在固定底栏出现，打开聊天等非保存错误仍按原入口处理。冲突改用查看最新设置，按需查看最新已保存资料和引擎模型与草稿，可返回保留修改或明确放弃并载入，不擅自覆盖和提交。iOS 复用现有冲突核对区，去掉同一原因的重复警告。保持 pending、离线和权限保护。
- M2 改客户端展示，不改运行时或私聊状态行。沿用五端矩阵，Web 与 Desktop 共享，iOS 原生，Node 无改动。新增 im/web-chat-ux 与 im/ios-client 镜像，补充 im/agents-nodes。无迁移。
- 验收 I–J 用隔离 daily、真实 Web 桌面及 390px 视口和原生 iOS 模拟器，受控 ACP。原地重试、更多、恢复、中断、多人与权限投影，真实并发保存后只见一处反馈，能核对与保留草稿。Web 录屏，iOS 补截图，跨端同一后端故障不重复造数。独立代码与体验审查结合用户原图判断视觉和操作。其余 A–H 运行证据只沿用未变部分。

### M2 随包手册核对

实施核对发现 nanoassistant-docs 的 web-im-and-agents 和 troubleshooting 仍引导用户点击旧横幅。按原同步规则改为消息旁的重试与更多，冲突只引导用户从保存区核对。仅变更按需读取的产品操作指引，加载路径、权限和主引擎不变。用隔离 PA 询问用户如何重试和核对设置，检查实际按需读取和答复，agent-context-review 合并到独立代码审查。

## M3 在 develop 新版上恢复（优先于旧入口描述）

基于 f11677712 与 develop 08ef872ab 的交集，保留新版创建向导、名册、权限、签名和引擎目录。沿用上表五端分工及 M2 操作布局。以 #747 160c730a、#748 d33efb13 合入后的行为为准，#746 78b75a0e 只作临时组合验证，不带入 #719。无迁移。

- 创建、首建 PA、切换和重连共享原验证与应用边界。内置显式选实际模型，禁止新增跟随平台默认的写入。CLI 保留原生环境、模型选项与签名检查。用户提交旁预告额度，单次点击直接开始，验证中可取消，明确失败不得继续。相同操作内已有该节点对同一候选的真实回复时直接传递原凭据至应用，不再试答。按实际解析后的服务、模型、密钥版本、选项及配置版本匹配，服务设置已试答并保存与紧接的创建若属于同一操作，使用节点签发的短期一次性凭据衔接，禁止跨操作全局缓存。取消或改选作废，配置冲突不得重放。
- 服务编辑以节点 #748 差量为唯一探测计划。只改名称零请求，新增或换一个 ID 只测一个，地址或密钥变化覆盖该服务全部候选，每个一次。确认应用消费已测结果，提示与计划一致。保持免密本地服务与原存储边界。保留 M1 工作隔离与按原轮结算，M2 单处冲突处理。同步 gateway/agent-capabilities、im/agents-nodes、原生与 Web 契约和随包帮助，不改变正式模型工具权限。
- [worker] M2 后在原 unit 内解决冲突，测试请求计数、迟到、跨端写、拒绝与独立终态，执行五端门禁。 [reviewer] 独立 change-code-review 复核组合树与 delta，合并 agent-context-review 对照真实模型输入与帮助。product-journey-review、frontend-experience-review 复核新版 Web 桌面与窄屏、macOS 桌面宿主、iOS 模拟器在隔离节点的创建、切换、重连和冲突。对照改前后同场景短片和截图、真实请求日志与受控故障，证据在 ~/.cache/nano-evidence/journeys/feat-939/M3。Windows 和 Linux 标明共享测试与实机边界。

M3 取代 §112 中已有服务编辑的例外。编辑时任一目标失败（含超时、不支持）即停，保留草稿和原值，全部目标通过才应用。新增服务沿用原超时或不支持时的显式风险选择，不签发成功凭据。仅本操作实际试答通过的目标可用于衔接，改名零凭据，改 B 后创建 A 仍需一次，创建 B 不再试答。客户端收到 verified 自动 confirm_save，无额外点击，零目标直接保存。

### M3 Codex ChatGPT 登录的真实试答

本机 0.177.3 已登录，旧实现因全局 AGENTS.md 直接拒绝。project_doc_max_bytes 只约束项目文档。空目录 + ephemeral + 原有关闭工具、MCP、历史、记忆和禁止模型回退策略继续生效。仅验证子进程在 macOS 有全局指令时用系统 sandbox-exec 限制读取，按解析后的 CODEX_HOME 传入两份文件的绝对路径参数，避免拼接策略字符串。无法可靠隔离时维持 unsupported，不允许静默转为普通会话。保持原环境与同一登录，无凭据复制、改写或登录切换。其他系统存在全局指令时仍提示无法标准验证。真实 app-server 最小 READY、受控文件访问与原文不变、失败无凭据和清理检查进入原代码与 Context 复审。不新增用户交互或迁移。
