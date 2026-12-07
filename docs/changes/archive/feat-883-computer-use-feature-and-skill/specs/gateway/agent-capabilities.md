# Delta Spec: gateway — agent-capabilities

> Target: `docs/specs/gateway/agent-capabilities.md`
> Change Unit: `feat-883-computer-use-feature-and-skill`

## MODIFIED Requirements

### Requirement: 可选的宿主浏览器与桌面控制

#### Scenario: 按需选择
- **WHEN** 用户关闭「电脑操作」运行特性（`computer_use` Feature：普通 Global / SingleThread 助手默认关闭，新建个人助手 PA 在节点支持时默认开启）
- **THEN** 对应工具（`computer_use`）与专属内置指导 Skill（`nano-computer-use`）自动联动关闭，普通会话与新委派均不获得该工具入口及专属 Skill；开启该特性时向主会话以及任意显式携带原话引用（`computer_request_ref`）绑定的允许 Worker（包括内置 DSH Worker 与外部 Codex / Claude / Antigravity CLI Worker）激活公开简短工具入口与专属指导 Skill，按需发现动作与输入（后续 `send` 续跑仅在重新传入原话引用时保留挂载，不传时立即回收席位并撤回工具），并在需要交互网页、复用日常登录态或操作原生窗口的任务中主动使用
- **AND** 存量已通过工具白名单启用 `computer_use` 且未显式保存该特性开关的助手配置（且未在 Skill 禁用名单中显式禁用 `nano-computer-use`），升级后自动兼容识别为「电脑操作」特性开启，无需手工重新配置；新建普通 Global / SingleThread 助手默认关闭该特性，新建个人助手（PA）在目标节点具备必需工具与专属 Skill 时默认开启（缺失时不阻断创建并保持关闭）
- **AND** 关闭「电脑操作」特性后，高阶用户若在工具列表中单独重新勾选 `computer_use` 工具，不反向开启「电脑操作」特性，也不恢复 `nano-computer-use` 专属 Skill

*(注：该 Requirement 下其余 Scenario——`两种浏览器身份`、`目标窗口失效与同名多窗口消歧`、`复制和粘贴`——保持不变。)*

### Requirement: PA 内置 skill 启动自举

*(主段摘要更新：托管目录 `~/.nanoassistant/builtin-skills/` 按消费角色与门控边界分为 `root/`（7 个仅主 Agent 可见的管家/治理类）、`shared/`（其余领域/执行类，主 Agent 与所有 Worker 共享）、`personal/`（PA 专属 `tripai-skill`）与 `computer/`（`computer_use` Feature 门控的专属内置 Skill `nano-computer-use`）。新建与默认发现中，除随角色/模式及 Feature 门控声明为默认关闭的内置 Skill（如 `nano-computer-use`、非 PA 下的 `tripai-skill`）外，其余随包内置 Skills 继续保持默认启用（`default_on`）并在设置页归入全局分组。其余主段约束保持不变。)*

#### Scenario: 内置 Computer Use Skill
- **WHEN** Gateway 完成内置 Skill 刷新，且某 Agent 的「电脑操作」运行特性处于关闭状态（含新建普通 Global / SingleThread 助手、未启用电脑操作的存量配置及手动关闭后的 PA）
- **THEN** 随包托管目录不再包含旧的 `cua-driver` 文档包，取而代之的是位于独立托管分区 `computer/` 的精简专属内置 Skill `nano-computer-use`
- **AND** 主 Agent、内置 DSH Worker 与全部外部 CLI Worker（含 Claude 目录挂载）均不会发现、挂载或加载 `nano-computer-use`（无额外禁用提示词噪音），且工作区或用户全局的同名目录不能遮蔽该内置 Skill
- **AND** 节点启动不再主动向通用命令搜索路径注入本机桌面驱动应用内部目录，受控电脑操作工具仍可通过固定应用路径正常调用本机桌面驱动
- **WHEN** 该 Agent 开启「电脑操作」运行特性（含新建 PA 默认开启态与存量兼容推导为开启的配置）
- **THEN** 主 Agent 与全部运行时 Worker 均可发现并按需加载随包的 `nano-computer-use` Skill，获得覆盖日常/隔离浏览器、配对恢复引导、本机桌面窗口消歧、剪贴板边界及高频动作速查的统一指导

### Requirement: Feature SHALL 保证完整依赖并与独立工具行为分离

#### Scenario: 开启 Feature 展开完整依赖
- **WHEN** 用户开启 Feature 或创建采用默认 Feature 的 Agent
- **THEN** 交互式回复需要 `send_message`、`skill` 和 `nano-interactive-ui`；插件开发与管理（`plugin_management`，默认开启）需要 `plugin_manager`、`cordis_inspect_list`、`cordis_inspect_query` 和 `nano-plugin-development`；电脑操作（`computer_use`，普通助手默认关闭、新建个人助手 PA 在节点支持时默认开启）需要 `computer_use` 工具和 `nano-computer-use` Skill；Task 需要 `task_graph` 与 Cron Feature；`skill-creator` 是固定内置指导，不再属于可选 Feature 或 Skill 名单，其实际操作遵守工具权限；Cron 需要 `schedule_create/list/update/delete/run/history`；Heartbeat 需要 `read`。
- **AND** 内置 document 消费不依赖旧 memory 条目工具；主 Agent/普通 child 对正式记忆只读，文件工具不能直接修改正式库。Dreaming 使用自己的受限维护工具集，不暗中开启父业务工具；缺少可运行所需资源须显示不可用，不能假报运行。
- **AND** 默认开启 Task 的初始配置同时开启 Cron；依赖缺失时显式启用动作失败，已关闭 Skill 不冒充可加载。

#### Scenario: 独立工具不恢复 Feature 行为
- **GIVEN** Feature 关闭而工具仍被合法独立选中
- **WHEN** Agent 调用 `plugin_manager`、`cordis_inspect_list`、`cordis_inspect_query`、`computer_use`、`task_graph`、`skill_manage`、`schedule_*` 工具，或 legacy 模式下可用的 memory
- **THEN** 操作按原授权与业务前置条件执行，不恢复 Feature 额外行为或已关闭的依赖 Skill（如 `nano-computer-use`）；document 不提供旧 memory 条目工具，Skill 工具不恢复自动 fork。

*(注：该 Requirement 下的 `Scenario: 合法关闭与共享依赖` 保持不变。)*
