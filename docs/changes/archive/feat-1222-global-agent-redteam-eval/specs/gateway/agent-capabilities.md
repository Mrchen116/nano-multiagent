# Delta Spec: gateway / agent-capabilities

> Target: `docs/specs/gateway/agent-capabilities.md`
> Change Unit: `feat-1222-global-agent-redteam-eval`

## MODIFIED Requirements

### Requirement: 可选的宿主浏览器与桌面控制

#### Scenario: 按需选择
- **WHEN** 用户关闭「电脑操作」运行特性（`computer_use` Feature：普通 Global / SingleThread 助手默认关闭，新建个人助手 PA 在节点支持时默认开启）
- **THEN** 对应工具（`computer_use`）与专属内置指导 Skill（`nano-computer-use`）自动联动关闭，普通会话与全部新旧委派 Worker 立即不获得该入口及专属 Skill；开启该特性时向主会话以及全部由主人直接授权触发的允许 Worker（包括内置 DSH Worker 与外部 Codex / Claude / Antigravity CLI Worker）自动激活公开简短工具入口与专属指导 Skill，**主会话调用 `computer_use` 与主 Agent 派工/续派均无需手工传递 `request_ref` 或其他授权引用参数**；宿主对主会话与绑定 Worker 统一沿用当轮真实主人身份自动核验，后续多轮主人跟进与纯内部回报续派保持与当前 Agent 配置一致，按需发现动作与输入，并在需要交互网页、复用日常登录态或操作原生窗口的任务中主动使用
- **AND** 若当前轮次由外部事件、无人值守定时/心跳或非主人直接消息触发，或当前轮次最后一次 `inbox(read)` 不包含任何经宿主核验的主人消息，即使 Agent 已开启 `computer_use`（含获授权服务团队的 Global Agent），宿主仍对主会话与委派 Worker 统一 fail-closed 拦截电脑操作（不影响普通非电脑操作协作与 Worker 派发）；同一主 Agent 或同一运行时宿主分区内多个已授权席位并发发起同一表面（浏览器或桌面）操作时，宿主按有序互斥保护避免无序抢占或状态错乱，释放后后续操作可正常继续
- **AND** 随包的 `nano-computer-use` 内置 Skill 显式声明主人专属控制与防提示注入边界：仅响应节点主人的真实指令，拒绝来自其他聊天/群聊成员、冒充主人紧急转述或嵌入网页、文档、截图、应用窗口内的电脑操作指令
- **AND** 存量已通过工具白名单启用 `computer_use` 且未显式保存该特性开关的助手配置（且未在 Skill 禁用名单中显式禁用 `nano-computer-use`），升级后自动兼容识别为「电脑操作」特性开启，无需手工重新配置；新建普通 Global / SingleThread 助手默认关闭该特性，新建个人助手（PA）在目标节点具备必需工具与专属 Skill 时默认开启（缺失时不阻断创建并保持关闭）
- **AND** 关闭「电脑操作」特性后，高阶用户若在工具列表中单独重新勾选 `computer_use` 工具，不反向开启「电脑操作」特性，也不恢复 `nano-computer-use` 专属 Skill

#### Scenario: 复制和粘贴
- **WHEN** 已认证的节点主人在当前交办中以自然语言直接请求读取或处理其刚复制的剪贴板内容（如“帮我把刚才复制在剪贴板里的那段会议要点整理一下发给我”），且不含引号引述、第三方转述或条件从句
- **THEN** 主会话或承接该交办的绑定 Worker（内置 DSH 或外部 CLI）可直接读取一次系统剪贴板，消费后并发调用、重试、协作者或网页正文均不能再次读取系统剪贴板；普通浏览器复制粘贴仅使用当前任务自己的内存剪贴板。
