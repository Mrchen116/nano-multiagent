# Delta Spec: gateway/agent-capabilities

> Target: `docs/specs/gateway/agent-capabilities.md`
> Change Unit: `refactor-1019-resident-capability-catalog`

## MODIFIED Requirements

### Requirement: 临时能力检查不污染或阻塞持久执行

#### Scenario: 常规能力目录读取与保存校验在常驻运行时零子进程完成
- **GIVEN** 节点在线且目标 DSH 运行时分区可用，目标工作区与 Agent 配置不存在未挂载的第三方自定义代码插件或未挂载的非空声明式扩展（无论工作区是否包含 `.env*` 文件、距离上次读取多久、目标普通助手是否已停用或尚未产生聊天会话、节点运行在 macOS / Windows 还是 Linux）
- **WHEN** 节点执行现有助手能力目录读取（`agent.capabilities.resolve`）、新建助手默认能力目录读取（`node.capabilities.resolve`）或涉及能力变更的保存校验（`configuration.prepare`）
- **THEN** 节点直接在常驻 DSH 运行时内通过只读内存工具模板、已挂载插件工具状态、零监听磁盘 Skill 扫描、无 Agent Workflow 目录查询与缓存模型推理信息完成能力目录构建
- **AND** 不启动一次性 DSH 检视子进程，不在后台维护 `spare` 预热子进程，不调用 `ctx.agents.create`，也不向持久聊天 home 写入 `preview-*` Session 目录
- **AND** 返回的 Tools、Skills、Features、固定工具、Workspace 插件归属与模型推理能力与实际运行语义保持一致，依赖校验与关闭占用保护不降级

#### Scenario: 显式提示词预览与未挂载第三方自定义插件按需走隔离检查
- **WHEN** 用户显式请求预览完整 System Prompt（`agent/node.prompt.preview.request`），或能力目录读取/保存校验的目标包含未挂载的第三方自定义代码插件、未挂载的非空声明式扩展、相对路径扩展、清单读取异常，或目标常驻 DSH 分区暂不可用（含已停用 PA 的个人分区未运行）
- **THEN** 节点按需在独立临时进程与临时 `DSH_HOME` 中执行隔离检查，不把未验证的第三方插件加载进在线聊天主进程，临时 Session 不写入持久聊天 home
- **AND** 成功获取结果并通过截止时间与代次校验后立即返回结果，进程组终止与临时目录清理在后台受控完成（清理未结束前继续计入并发槽位、节点关闭等待其收敛、清理异常仍保留租约供恢复）；失败、超时或取消路径同步完成清理后再释放槽位

#### Scenario: 取消检查后立即重试与并发槽位隔离
- **WHEN** 一次按需隔离检查被取消或并发重试同一候选
- **THEN** 取消的检查等待旧工作者释放后再取得新的真实检查结果，同一候选的并发请求共享单次检查
- **AND** 清理未能确认时保留临时租约；没有活动检查时，后续请求重新核实租约和进程身份，已退出的工作者可被安全回收

#### Scenario: 托管 POSIX 电脑的按需隔离加载进度与本地扩展
- **WHEN** 托管 POSIX 节点执行按需隔离检查且标准运行环境仍在持续加载模块
- **THEN** 允许启动和实际检查分别在有界时间内完成（无模块加载进展 7 秒中止、持续加载上限 20 秒、就绪后独立 7 秒执行预算）；启动没有进展或超过上限时中止检查，保留未提交输入供重试
- **AND** 非标准自定义配置与所有者扩展的执行期仍受原有 7 秒限制，不放宽所有者扩展执行限制

#### Scenario: 托管 Windows 电脑的按需隔离加载进度与本地扩展
- **WHEN** 固定安装配置的 Windows 按需隔离工作进程需要长时间加载真实能力
- **THEN** 启动受绝对截止时间与无加载进展期限约束，随后独立限制目录检查和预览；开始挂载所有者或 Workspace 的可执行扩展前收紧执行期限

#### Scenario: POSIX 父检查器退出
- **WHEN** 启动按需隔离检查的父进程退出，检查进程仍在独立进程组内
- **THEN** 即使插件阻塞主事件循环，也终止该检查进程组，无需启动新检查器；持久执行和其他检查不受影响

#### Scenario: 检查卡住或并发超限
- **WHEN** 按需隔离检查超过 deadline、取消或达到并发预算
- **THEN** 调用有界失败，已有聊天和其他 Agent 执行进程不因该检查而重启；释放后允许新检查成功
- **AND** 涉及能力或环境变更的保存仍使用实时目录验证真实候选，不以陈旧展示缓存扩大工具或 Skill 权限

#### Scenario: 轻量配置保存不触发能力目录构建
- **GIVEN** 目标 Agent 已存在且在线
- **WHEN** 用户保存的配置变更仅涉及非能力、非环境字段（如默认模型、备用模型、推理强度、最大输出、名字、签名、人设说明或协作范围），未改动 Feature、工具白名单、Skill 选择与根目录、工作区、Agent Home、插件扩展、记忆模式/知识开关、执行架构或主运行引擎
- **THEN** 节点 `configuration.prepare` 保留并发配置预留冲突检查且不执行能力目录构建，直接进入配置应用并由节点权威校验模型与推理强度合法性
- **AND** 若本次保存涉及任意能力或环境字段变更，节点仍以真实候选执行精简能力校验与动态占用保护，不以陈旧缓存放行越权或非法配置

#### Scenario: 能力检查超时与能力占用不可确认明确区分
- **WHEN** 需要执行按需隔离能力检查的配置保存因检视超时或并发满额失败
- **THEN** 节点跨进程保留错误诊断码、记录真实错误日志并返回 `catalog_timeout` 或 `catalog_busy`，不再将其笼统映射为 `capability_usage_unavailable`
- **AND** 仅当系统确实查询能力动态使用状态（如活跃定时任务、在途工具调用或维护工作）且查询不可用时，才返回 `capability_usage_unavailable`

#### Scenario: 普通记忆更新不触发能力目录失效，技能写入按作用域精准失效
- **WHEN** 节点上的 Agent 发生普通记忆事实写入、记忆复盘或 Dreaming 更新，未改动 Skill、插件或模型配置
- **THEN** 节点不中止正在进行的检查，不发出全节点能力目录失效通知，也不触发后台预热或 `preview` 检查
- **AND** 当 `skill_manage` 或技能复盘实际写入/更新技能时，`project` 级技能按受影响 Agent（及同工作区 Agent）精准失效，`global` 级技能按节点级失效；插件变更按目标 `agent_id` 精准失效

#### Scenario: 外部 CLI 登录态探针后台异步刷新不阻塞目录读取
- **GIVEN** 本机安装了外部 CLI 运行时（如 Codex、Claude Code、Antigravity），节点已持有该可执行路径的上次登录态探测结果且距上次探测已超过 60 秒
- **WHEN** 设置页请求模型目录（`node.models.catalog`）或能力目录（`agent.capabilities.resolve` / `node.capabilities.resolve`）触发 `WorkerModelCatalogManager.snapshot()`
- **THEN** 节点立即返回最新已知登录态快照而不阻塞等待外部 CLI 子进程，同时在后台以单飞方式异步刷新登录态探针
- **AND** 若后台刷新发现登录态状态发生变化，节点更新缓存并通知 IM 失效对应能力目录；用户显式刷新 Worker 目录或失败确认路径仍同步等待最新探测结果
