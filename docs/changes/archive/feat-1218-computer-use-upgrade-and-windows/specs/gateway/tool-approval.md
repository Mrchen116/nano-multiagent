# gateway/tool-approval.md — Delta Spec (`feat-1218`)

> 目标文件: [`docs/specs/gateway/tool-approval.md`](../../../../specs/gateway/tool-approval.md)

## MODIFIED Requirements

### Requirement: 共享宿主操作按动作与目标进行一次权限判定

#### Scenario: 只读观察与纯导航
- **WHEN** 获授权的 Agent 或绑定 Worker 在自己的标签页或已绑定窗口中执行状态查询、应用/窗口只读列举（`list_apps`/`list_windows`）、只读观察（`snapshot`）、截图落盘（`screenshot`）、后台滚动（`scroll`）或后台合成光标移动（`move`），或短时复用同窗口已允准的纯导航快捷键
- **THEN** 宿主本地判定，通过后立即执行而不请求分类审核模型；调用身份或目标失效时停止。

#### Scenario: 修改页面或窗口、扩展桌面动作与多轮语义延续
- **WHEN** 内置引擎任务或所属节点已开启独立 AI 安全审核的外部引擎任务（含其绑定 Worker）打开或导航地址、启动原生应用（`launch_app`）、绑定窗口、点击（元素或截图坐标、右键/双击）、输入/设值、拖拽（`drag`）、发送编辑按键或安全快捷键、执行多步批处理（`run_steps`）、上传文件（含跨源重定向后对落地页面的写操作，以及在多轮对话中按同一会话上下文延续先前的网页或窗口操作），或显式请求 `delivery_mode: "foreground"` 的单步桌面操作
- **THEN** 宿主先执行确定性硬边界校验（阻断浏览器/终端/IDE/脚本角色、禁止 `launch_app` 携带 `urls`/参数、封禁系统级破坏与切窗热键及组合键字符串、要求像素操作前已取得最新窗口截图、`run_steps` 禁止单步覆盖目标或开启自动前台回退），再采集当前页面或窗口的真实观察证据，结合会话历史与人类授权进行一次独立 AI 审核：未获自动放行、审核不可用或关闭自动审批时，`single_thread` 有人值守轮次发起 IM 人工审批卡，而 `global` 主会话与任意绑定 Worker（包括内置 DSH Worker 与外部 CLI Worker）均走同一宿主席位与单次审批判定，未自动放行时将阻断原因交回调用方 Agent（不额外弹出 Worker 审批卡，也不借无人值守 fallback 放行 `computer_use`）；外部 CLI Worker 对其他原生工具仍走其既有审批路径。拒绝、撤销或执行前目标已改变时不投递原动作，且审批审计与工作视图不保留页面私有正文或剪贴板内容。
- **AND** 对显式请求 `delivery_mode: "foreground"` 的单步桌面动作，宿主标记独立前台接管边界（`access: "foreground"`），额外核实当轮会话已具备主人明确同意前台接管的指示（未获明确同意时直接拒绝并提示向主人确认，绝不静默升级），单步执行结束后后续步骤自动回到默认后台模式。

#### Scenario: 零 LLM API 节点下外部引擎的电脑写操作与普通工具拉平，同时严守系统剪贴板、前台接管与确定性硬边界
- **GIVEN** 所属节点未配置任何 LLM API（无独立 AI 安全审核），且某使用外部 CLI 或自定义 ACP 主运行引擎的助手（及其绑定 Worker）已开启 `computer_use`
- **WHEN** 助手在主人直接交互轮次中发起普通网页或桌面后台写操作（`open`/`navigate`/`new_tab`/`launch_app`/`bind`/`click`/`type`/`drag`/`key`/`run_steps`/`upload`，且不含 `delivery_mode: "foreground"`）
- **THEN** 宿主保留全部确定性硬边界（外部事件轮次强制 fail-closed、非主人代办 `return_to_agent` 拦截、无人值守轮次遵循 `unattendedFallback`、角色与系统热键封禁、工具开关与同表面互斥锁），在主人直接交互轮次中直接执行，不再对每一步普通后台写操作强制弹出人工审批卡
- **WHEN** 助手调用 `desktop:read_clipboard` 读取系统剪贴板
- **THEN** 不随普通写操作拉平放行，始终严守系统剪贴板隐私边界：仅允许主人直接交互轮次在明确剪贴板意图核验或人工确认后单次读取，外部事件、无人值守或后台 Worker 轮次一律 fail-closed 拒绝
- **WHEN** 助手调用携带 `delivery_mode: "foreground"` 的单步桌面操作（含 `run_steps` 顶层或单步指定 `foreground`）
- **THEN** 不随普通写操作拉平放行，始终严守可见前台接管边界：仅允许主人直接交互轮次经明确人工确认后单步执行，外部事件、非主人代办、无人值守（含 `unattendedFallback: "allow"`）或缺少人工确认时一律 fail-closed 拒绝

#### Scenario: 后台 Worker 自动授权解析、非主人/外部触发 fail-closed 与同分区并发保护
- **GIVEN** Agent 已开启 `computer_use`，且宿主负责为后台 Worker（内置 DSH 与外部 CLI）管理电脑操作席位
- **WHEN** 主 Agent 派发或续派后台 Worker，或同一主 Agent / 同一运行时宿主分区内多个已授权活跃席位并发发起 `browser` 或 `desktop` 操作
- **THEN** 宿主自动从主会话当轮已验证的直接主人消息或已消费 Inbox 主人消息解析授权证据并绑定或原地刷新席位（包括外部 CLI 主 Agent 派发的后台 Worker，统一经上下文门禁入口校验冻结派工来源，不得绕过门禁直调执行器）；一旦触发来源含外部事件、无人值守定时/心跳或非主人消息（含当轮未命中主人消息的 Inbox 读取），宿主自动 fail-closed 拒绝授予新席位并撤销该 Worker 既有席位；关闭 `computer_use` 或停止 Worker 时立即撤销席位与延续凭据
- **AND** 同一运行时宿主分区内不同活跃席位并发操作同一表面（`browser` 或 `desktop`）时有序互斥，执行完成、审批拒绝、抛出异常、调用中止或席位撤销时释放互斥占用且不阻塞后续请求，同时不影响 `single_thread` 人工审批卡挂起与放行流程
