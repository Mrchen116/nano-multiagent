# Gateway Agent Capabilities Delta

> 目标文件: `docs/specs/gateway/agent-capabilities.md`

## MODIFIED Requirements

### Requirement: PA 内置 skill 启动自举

Gateway 随包提供 PA 产品说明书与当前产品定义的完整 Lark skill bundle。启动时，Gateway 以当前安装包原子同步至独立托管目录 `~/.nanoassistant/builtin-skills/`，按消费角色分为 `root/`（7 个仅主 Agent 可见的管家/治理类：`nano-memory`、`nano-proactive-care`、`nano-role-agreement`、`nano-agent-creation`、`nano-event-source-development`、`nano-ongoing-work`、`nanoassistant-docs`）、`shared/`（其余领域/执行类，主 Agent 与所有 Worker 共享）与 `personal/`（PA 专属 `tripai-skill`）；不再将随包内置 Skills 复制写入 `~/.nanoassistant/skills/` 或 `~/.agents/skills/`。这些目录是产品托管资源，本地修改和旧版本额外文件不保留；用户自己的全局 Skill 位于 `~/.agents/skills/` 完全不受影响。新建与默认发现中，随包内置 Skills 继续按各自角色/模式保持默认启用（`default_on`）并在设置页归入全局分组。资源刷新与飞书渠道调和均不改变 Agent 已保存的 Skill 禁用名单。绑定 Feishu channel 的 Agent 按单一禁用名单语义发现未被禁用的 Lark bundle，并默认沿用 Gateway 所在机器已登录的 Lark 用户身份；只有各 skill 的既有规则明确要求时才使用其他身份。

#### Scenario: 内置 Computer Use Skill

- **WHEN** Agent 未将 `cua-driver` 列入禁用名单
- **THEN** Agent 可发现并加载随包的官方 CuaDriver Skill 及其操作手册
- **AND** 已启用宿主电脑操作的任务优先使用共享入口；独立 CLI 可用且 Agent 已启用 Bash 时，独立操作继续遵守原有 Shell 审核。

#### Scenario: 新安装发现产品说明书与完整 Lark bundle

- **WHEN** Gateway 使用一个没有 PA 内置 skill 的全局 root 启动
- **THEN** Agent capabilities 和会话可发现产品说明书与完整 Lark skill bundle

#### Scenario: 升级刷新全部随包内置 skills

- **GIVEN** 全局 root 中已有旧版或本地改写的 PA 内置 skill 目录
- **WHEN** 新版本 Gateway 启动
- **THEN** 当前包仍声明的每个内置名称都呈现包内完整内容，旧版额外文件不残留

#### Scenario: 非内置用户 skill 保持不变

- **GIVEN** 全局 root 中存在名称不属于 PA 随包内置集合的用户 skill
- **WHEN** Gateway 刷新内置 skills
- **THEN** 该用户 skill 的目录和内容保持不变

#### Scenario: 刷新失败保留旧完整目录并继续启动

- **GIVEN** 某个内置 skill 在 staging 或切换时失败，且目标已有旧完整目录
- **WHEN** Gateway 执行启动刷新
- **THEN** 该名称恢复旧完整目录、其他名称继续刷新，Gateway 继续启动并暴露失败原因

#### Scenario: backup 清理失败不遮蔽已切换的新版本

- **GIVEN** 某个内置 skill 已成功切换到当前包版本，但旧 backup 的清理失败
- **WHEN** Agent 发现或读取该名称的 skill
- **THEN** Agent 仍只发现 canonical 新版本，旧 backup 不参与 skill discovery
- **AND** Gateway 暴露 cleanup 失败原因并可继续启动

#### Scenario: 共享全局 root 的并发 Gateway 刷新保持完整版本

- **GIVEN** 两个使用不同 config 的 Gateway 共享同一个用户全局 skill root
- **WHEN** 两个 Gateway 并发刷新随包内置 skills
- **THEN** 两次完整 bundle 刷新按顺序执行，不逐 skill 交错
- **AND** 先成功的刷新不被另一失败刷新回滚，Agent 不会发现混合版本 bundle

#### Scenario: 禁用名单不因资源刷新或飞书渠道调和改变

- **GIVEN** 某普通 Agent 或绑定飞书渠道的 Agent 已保存禁用名单（关闭了部分或全部内置 / Lark skills）
- **WHEN** Gateway 刷新内置资源、连接或重连 IM，或启动/调和静态与托管的飞书渠道
- **THEN** 该 Agent 已保存的禁用名单保持不变，不会重置为空，也不会被物化为白名单

#### Scenario: 绑定飞书渠道的 Agent 默认发现完整 Lark bundle

- **GIVEN** 绑定飞书渠道的 Agent 未禁用 Lark bundle 技能
- **WHEN** Gateway 启动或调和该飞书 channel
- **THEN** 该 Agent 按单一禁用名单语义直接发现完整 Lark skill bundle，无需物化额外启用名单

#### Scenario: 用户明确请求独立 Lark 事件监听

- **WHEN** 用户要求飞书绑定 Agent 监听并处理一种 Lark 事件
- **THEN** Agent 可使用内置 Lark event skill 建立独立监听
- **AND** 普通 Gateway Feishu 对话的入站与回复所有权不转交给该独立监听

#### Scenario: 7 个管家类内置 Skill 自动对所有 Worker 隐藏且独立目录可执行脚本

- **GIVEN** 一个 Global 主 Agent（含 PA）以及由其派出的 DSH 或外部 CLI Worker
- **WHEN** 检查主 Agent 与 Worker 可见的内置 Skills，并在 Worker 中读取内置共享 Skill 的参考文档或执行其脚本
- **THEN** `builtin-skills/root/` 下的 7 个管家类内置 Skill 仅对主 Agent 可见、对所有 Worker 均不可见；`builtin-skills/shared/`（PA 含 `personal/`）对主 Agent 与所有 Worker 均可见
- **AND** 不再向 `~/.nanoassistant/skills/` 或 `~/.agents/skills/` 写入任何随包内置 Skill 副本，脚本可从 `~/.nanoassistant/builtin-skills/` 直接执行

### Requirement: Workspace 和全局 Skill 使用禁用名单

Agent 统一采用单一禁用名单（`skills_selection_mode=explicit_denylist`），`skills` 保存禁用名称，空列表即表示默认发现并启用全部可用 Skill。配置界面仍以勾选表示启用；保存的是取消项，暂时缺失的禁用名称保留。不再支持 `explicit_allowlist`、`default_discovery` 或运行时在线自动迁移；存量历史旧模式配置通过一次性部署迁移转换，持久化读取遇到缺失或非 `explicit_denylist` 模式以及输入携带非空 `skills` 但省略模式时，运行时均显式报错拒绝。工具白名单不受影响。

#### Scenario: 新建或复制导入的技能默认可用

- **WHEN** 在 Agent 可发现的 Workspace 或共享全局 roots 新增有效 Skill
- **THEN** 后续模型步骤可发现并按名加载，无需修改启用名单或重启；共享全局新增技能对可访问该目录的 Agent 默认可用
- **AND** 其他 Workspace 的私有 Skill 不泄漏；同名覆盖仍按已有 roots 优先级

#### Scenario: 明确禁用在所有消费者一致生效

- **WHEN** 用户合法取消勾选不再被开启 Feature 需要的 Skill 并保存
- **THEN** 后续回复的目录、按名加载、显式命令、preview、distillation readiness 和 SlashPicker 一致排除该名称
- **AND** 重启、重新扫描或同名技能重新创建不会自动启用；旧回复沿配置安全边界收口

#### Scenario: 创建事实不覆盖用户禁用

- **WHEN** 前台或后台成功创建 Skill 并产生知识更新事实
- **THEN** 继续记录真实来源与通知，但不追加任何 Agent 的启用配置；是否可用由发现及禁用名单共同决定

#### Scenario: 禁用蒸馏技能时明确不可用

- **GIVEN** Agent 在禁用名单中禁用了会话蒸馏 Skill
- **WHEN** 用户请求生成或蒸馏 Skill
- **THEN** 返回明确的 distiller unavailable 结果，不因文件存在而放行

#### Scenario: 一次性部署迁移历史旧模式并拒绝运行时旧模式

- **GIVEN** 存量环境中存在旧的 `explicit_allowlist`、`default_discovery` 或缺失 mode 的配置
- **WHEN** 经升级配套的一次性部署迁移转换为 `explicit_denylist` 后启动新版本；或若跳过迁移直接向新版本传入/载入旧模式（含持久化缺失 mode 或非空 `skills` 省略 mode）
- **THEN** 经迁移后的 Agent 保持原有启用与关闭选择，此后新增 Skill 默认可用，且不再触发运行时在线迁移请求
- **AND** 未迁移的旧模式存储记录或非法输入被新版本明确拒绝报错，绝不静默按黑名单反转执行

### Requirement: skill-creator 内置默认可用，无需用户选择

#### Scenario: 新建、已有和旧配置升级

- **WHEN** 普通长期 Agent 开始任务、恢复或升级配置
- **THEN** 固定获得 skill-creator 的发现入口与简短学习触发指导，按需加载全文；旧 `skill_creation=false` 或 Skill 禁用名单不关闭这一个产品资产，不使合法配置无法启动。
- **AND** 其他 Skill 选择和底层工具权限保留；禁用真实操作工具时如实说明限制，Dreaming 不获得创建能力。
