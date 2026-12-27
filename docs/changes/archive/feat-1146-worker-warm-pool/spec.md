# feat-1146: 外部 CLI 一级 Worker 分层热驻留池与优雅空闲生命周期

## Relations

- Related: `feat-907`（话题直交一级 Worker）、`bugfix-1052`（CLI-7/CLI-8 降级回收与桥接清理）、`feat-1030`（外部 CLI 主运行引擎 15 分钟休眠）

## 原始需求

- J 原话 1：“我觉得我们现在的这个做法是不合理的，T3 code明显更合理，你分析分析”
- J 原话 2：“会话闲置重启是什么意思？指的是worker 的进程停了吗？那T3 code会有类似的问题吗”
- J 原话 3：“我想睡觉了，你从一个成熟商业产品的角度去分析，应该怎么设计吧。并且自主推进实现和验证，到提pr。”

## 背景与商业产品判断

此前 Crewden 的主引擎与一级 Worker 存在明显割裂：
1. 外部 CLI 主引擎（`CliMainRuntime`）在回合结束后保留热进程 15 分钟（`idle_warm`），超时再休眠并按 `cliSessionId` 续接。
2. 外部 CLI 一级 Worker 在两条执行路径（DSH 主引擎 `LocalWorkers`、外部 CLI 主引擎 `LocalCliWorkers`）均在**回合结束 0 秒**立即调用 `close()`，经 `terminateRuntimeTree()` 对整棵子进程树执行 `SIGSTOP` + `SIGKILL`。
3. 实际体验痛点：
   - 多轮话题协作（尤其是 `antigravity` `agy acp --process-per-session`）每说一句话都冷启动，重跑 ~1 GB 打包解包与握手；
   - Worker 在回合中刚起好的临时本地预览服务（例如 `http://127.0.0.1:41735/prototype.html`）在回复发出的瞬间就被连坐杀死，用户点开即死链；
   - 另一方面，若照搬 T3 Code 对全部会话无上限常驻，在 16–24 GB MacBook Air 上同时推进 7–8 条话题时会驻留过多 CLI 进程造成内存吃紧。

从成熟商业产品视角，合理演进分两阶段解耦推进：
- **本单元（Phase 1，节点执行层立即可交付）**：建立跨 DSH / CLI 主引擎共享的 **外部 CLI Worker 分层热驻留池（`WorkerWarmPool`）与优雅空闲生命周期**——取消正常回合结束 0 秒强杀，按任务类型与运行引擎冷启动代价分级设置空闲保留窗口（直交话题：`codex`/`claude` 10 分钟、`antigravity`/自定义 ACP 15 分钟；普通后台 Worker：2 分钟），配合**有界双层优先 LRU 热池上限（默认最多 3 个空闲热 Worker）**与**启动前主动腾挪**，在 7–8 条并发话题下兼顾秒级续聊、即时预览可用与 MacBook Air 内存可控；同时保留全部失败/交还/停止/停用/休眠的 fail-closed 即时清理、释放空闲 `computer_use` 席位，并修复空闲热进程意外退出误拆话题委派的缺陷。
- **后续独立单元（Phase 2，显式非目标）**：宿主托管本地预览/长生命周期开发服务注册表（含 Desktop/Web/iOS 预览状态条、端口发现与显式停止按钮，以及对静态 HTML/构建目录的零 Worker 依赖托管）。该部分涉及跨端 UI 与命令执行审批边界，待主人醒后确认产品形态再独立推进，不在本 PR 内混入未经确认的 UI 或宿主命令执行入口。

## 范围与非目标

### 本单元范围内
- 在 `@nano/cli-runtime` 新增零 DSH 依赖的共享 `WorkerWarmPool` 策略与状态机。
- 同步接入两条外部 CLI 一级 Worker 管理路径：`LocalCliWorkers`（`packages/cli-runtime`）与 `LocalWorkers`（`packages/dsh-integration`），并在 `CliMainRuntime` 跨会话共享同一热池上限。
- 修正空闲热 Worker 在回合间自行退出的处理：有可恢复 `cliSessionId` 时静默释放死句柄并保留话题委派，下轮透明冷恢复，不再误触发 `onThreadTerminated`。
- 复用热 Worker 前执行完整性校验（进程存活、线程模式、插件工具面、电脑席位授权变更、模型/推理强度与自定义 ACP 配置指纹），任意漂移时先关后按原 `cliSessionId` 干净重建。
- 保持 `bugfix-1052`（异常/限流/鉴权失效即时回收）、`feat-907`（`thread_handback` / `undelegate` / `/stop` / 停词即时收回与主时间线 `/stop` 豁免直交话题）、空闲不占 `computer_use` 独占席位、`hibernateSession` 与节点停机清理全部成立。

### 非目标
- 不改变内置 DSH Subagent 的进程内执行模型。
- 不新增面向模型的工具定义或修改 Worker 系统提示词（不引入 Prompt Cache 变更或未经确认的新命令执行入口）。
- 不新增 Desktop / Web / iOS 界面组件或 IM HTTP 协议字段。
- 不放宽 `terminateRuntimeTree()` 对被回收 Worker 进程树的清理，避免孤儿后台进程长期泄漏。

## 验收标准

### Requirement: 外部 CLI 一级 Worker 正常完成回合后进入有界分层热驻留池而非 0 秒强杀

外部 CLI 一级 Worker（覆盖 DSH 主引擎 `LocalWorkers` 与外部 CLI 主引擎 `LocalCliWorkers`）在回合正常 `completed` 且未发生交还或交付异常时，按任务类型与运行时冷启动代价进入共享热驻留池，保留 CLI 进程与私有桥接供短时续聊与刚产出的本地预览无缝复核，同时通过有界优先 LRU 上限控制节点内存。

#### Scenario: S1 直交话题与普通后台 Worker 正常回合结束保留热进程并支持零冷启动续聊
- **GIVEN** Global 或 PA 主 Agent（DSH 或外部 CLI 主引擎）已派发一个外部 CLI 一级 Worker（直交话题或普通后台），并已建立 `cliSessionId`
- **WHEN** 该 Worker 正常完成一轮回复（`state === 'completed'`，未调用 `thread_handback`，进程仍存活）
- **THEN** 宿主不立即终止该 CLI 进程，按层级调度空闲回收定时器（直交话题 `codex`/`claude` 默认 10 分钟、`antigravity`/自定义 `acp:*` 默认 15 分钟；普通后台 Worker 默认 2 分钟），定时器均调用 `.unref()` 不阻塞进程退出
- **AND** 若用户或主 Agent 在空闲窗口内发送下一条消息且运行配置与授权未漂移，宿主取消该空闲定时器并直接复用同一热 CLI 进程执行，不重新 `openCliWorker` 冷启动
- **AND** 若该 Worker 在刚结束的回合中持有 `computer_use` 席位，回合结束进入热闲置时立即释放独占席位，下轮复用时按最新授权重新绑定

#### Scenario: S2 多话题并发下通过有界优先 LRU 与启动前腾挪守住节点内存上限
- **GIVEN** 热池默认上限为 3 个空闲热 Worker（`maxWarmIdle = 3`，支持配置/环境变量覆盖；`0` 表示禁用热池）
- **WHEN** 节点在多个并发话题与后台任务间切换，新进入热池或即将冷启动新 CLI Worker 使空闲热进程数达到上限
- **THEN** 宿主按双层优先级淘汰最久未使用的空闲热 Worker：优先淘汰最老的普通后台（`background`）热 Worker，其次淘汰最老的直交话题（`thread`）热 Worker；正在运行（`starting`/`running`）的 Worker 永不被热池淘汰
- **AND** 当热池已被 `thread` 级空闲热 Worker 占满时，新完成的 `background` Worker 不驱逐任何 `thread` 热 Worker，直接即时关闭
- **AND** 即将冷启动或冷恢复一个新 CLI 进程且当前空闲热池已达上限时，宿主在拉起新进程前先淘汰 1 个最低优先级空闲热 Worker，避免峰值内存叠加
- **AND** 被淘汰或空闲超时的 Worker 经 `terminateRuntimeTree()` 彻底清理其子进程树与私有桥接，同时完整保留持久化 `cliSessionId`，后续再有消息时自动冷恢复续聊

### Requirement: 终结态、交还、能力漂移与空闲意外退出保持 fail-closed 与无损自愈

热驻留仅服务于健康的连续协作，不得引入陈旧鉴权、越权能力、僵尸连接或因空闲进程退出误杀已委派话题。

#### Scenario: S3 失败、中断、交还、收回、停用与休眠即时关闭（fail-closed）
- **WHEN** Worker 回合以 `failed` 或 `interrupted` 结束（含鉴权失效/限流），或交付终局回报失败，或触发 `thread_handback`、`undelegate`、`stop`、话题 `/stop`、停词、`releaseThread`、`agent.disable`、`hibernateSession`（`closeIdle`）或节点关闭（`closeAll` / `stopRoot`）
- **THEN** 宿主立即取消其热池条目并关闭该 CLI 进程与桥接，不将其留置在热池中（主时间线 `/stop` 经 `stopRoot(..., { keepThreadDelegated: true })` 继续豁免无关的直交话题热 Worker）
- **AND** 下次由用户明确续做或重登后继续发送时，宿主重新拉起干净的 CLI 进程并通过原 `cliSessionId` 恢复会话

#### Scenario: S4 复用前检测到能力或配置漂移时自动干净重建
- **GIVEN** 一个外部 CLI Worker 当前处于空闲热驻留态
- **WHEN** 下一轮开始前其 `thread` 委派状态、插件工具面、`computer_use` 授权（新增或被撤销）、目标模型/推理强度或自定义 ACP 启动配置发生变化，或底层进程已处于 `ended` 状态
- **THEN** 宿主不复用旧热进程，先关闭旧进程与桥接，再基于最新配置与原 `cliSessionId` 重新拉起并执行

#### Scenario: S5 空闲热进程在回合间自行退出时不误拆直交话题
- **GIVEN** 一个直交话题外部 CLI Worker 已正常完成上轮回复（`state === 'completed'`）、处于空闲热驻留态且已记录可恢复的 `cliSessionId`
- **WHEN** 底层 CLI 进程在回合间因自身超时或外部信号退出（无进行中回合）
- **THEN** 宿主静默取消其热池条目并清理失效进程与桥接，保持 Worker 状态为 `completed` 且不解除话题委派、不触发 `onThreadTerminated`
- **AND** 当用户随后在该话题发来新消息时，宿主自动冷恢复原 `cliSessionId` 正常接续；仅当进程在运行中崩溃或无 `cliSessionId` 不可恢复时才按失败终止并回流主 Agent
