# Delta Spec: gateway (personal_assistant) - Global Agent

> 目标文件：`docs/specs/gateway/global-agent.md`（同步更新 `docs/specs/gateway/spec.md` 的 `Global Agent` Requirement 计数）

## ADDED Requirements

### Requirement: 外部 CLI 一级 Worker 采用有界分层热驻留与 fail-closed 回收机制

Global / PA 主 Agent（无论采用 DSH 主引擎还是外部 CLI 主引擎）派发的外部 CLI 一级 Worker（`codex`、`claude`、`antigravity` 及本地自定义 ACP v1 引擎 `acp:<slug>`）在正常完成回合且进程存活、已建立可恢复 `cliSessionId` 时，不再于回合结束 0 秒强杀，而是由宿主共享热池按任务层级与引擎冷启动代价保留热进程（直交话题：`codex`/`claude` 默认 10 分钟，`antigravity`/自定义 ACP 默认 15 分钟；普通后台 Worker 默认 2 分钟），并在有界双层优先 LRU 容量上限（默认每运行分区最多 3 个空闲热 Worker，启动新进程前满池预腾挪，优先淘汰普通后台且禁止后台任务驱逐直交话题）内复用热进程，同时对终结态、交还、能力漂移与空闲意外退出维持确定性 fail-closed 与无损自愈。

#### Scenario: 正常回合结束后分层热驻留、释放独占电脑席位并零冷启动复用
- **GIVEN** Global / PA 主 Agent 已派发一个外部 CLI 一级 Worker 且已建立 `cliSessionId`
- **WHEN** 该 Worker 正常完成当前回合（`completed`，未交还话题、未交付失败且进程存活）
- **THEN** 宿主立即释放该 Worker 持有的 `computer_use` 独占席位，并按其任务层级与运行引擎将其纳入共享热驻留池（直交话题 `codex`/`claude` 默认 10 分钟、`antigravity`/自定义 ACP 默认 15 分钟；普通后台默认 2 分钟）
- **AND** 若在空闲窗口内收到后续消息且底层进程存活、委派模式、插件面、`computer_use` 授权、模型/推理强度及自定义 ACP 配置未漂移，宿主取消空闲定时器并直接复用同一热进程执行，不触发冷启动
- **AND** 若配置或授权发生漂移，宿主先关闭旧进程与桥接，再按最新配置与原 `cliSessionId` 干净重建

#### Scenario: 多话题并发下通过有界优先 LRU 与预腾挪控制内存并在回收后无缝冷恢复
- **GIVEN** 同一节点分区存在多条并发直交话题与普通后台外部 CLI Worker
- **WHEN** 空闲热 Worker 数量超过默认上限（3 个）或即将冷启动新 CLI 进程时热池已满
- **THEN** 宿主优先淘汰最久未使用的普通后台热 Worker，再淘汰最久未使用的直交话题热 Worker（满池且全为直交话题时，新完成的普通后台 Worker 直接即时关闭而不驱逐直交话题；运行中 Worker 永不被热池淘汰）
- **AND** 被淘汰或空闲超时的热 Worker 经进程树清理彻底回收全部子进程与临时桥接文件，同时保留持久化 `cliSessionId` 供后续消息自动冷恢复

#### Scenario: 终结态、交还、停用与休眠即时关闭，空闲意外退出静默清理且不误拆话题
- **WHEN** 外部 CLI Worker 回合以 `failed` 或 `interrupted` 结束、触发 `thread_handback` / `undelegate` / `stop` / 话题 `/stop` / 停词 / 失权解除，或所属主会话执行空闲休眠、停用与节点停机
- **THEN** 宿主立即取消其热池条目并终止该 CLI 进程与桥接（主时间线 `/stop` 仍豁免无关的直交话题热 Worker），确保重新登录或权限变更后下轮拉起全新干净进程
- **WHEN** 处于 `completed` 空闲热驻留态且已记录 `cliSessionId` 的外部 CLI Worker 进程在回合间自行退出
- **THEN** 宿主静默清理该失效进程与桥接，保持 `completed` 状态与既有话题委派不断开，并在下轮消息到来时透明冷恢复原 `cliSessionId`；仅当运行中崩溃或缺少可恢复 `cliSessionId` 时才按失败终止并回流主 Agent
