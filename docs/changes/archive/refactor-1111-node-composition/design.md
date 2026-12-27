# refactor-1111 · Node 进程装配与领域边界

> 对齐 [motivation.md](motivation.md) v1，基线 2dba889a3。以下行号均指该提交的 apps/node/src/main.ts。

## Changelog

## 现状分析

### 涉及范围

入口先读迁移报告、删除账本和配置，取得前台租约，然后创建运行时、Relay、渠道与 PA，最后启动本机桥和后台任务。当前跨域引用依赖模块级闭包的读取时点。例子是 551 行构造 RuntimePartitions 时就会同步执行 create，但其 start 才能访问后面创建的 Agent 生命周期和 Relay。把这些值直接解构传给构造器会提前读取。

改动限定在 apps/node/src 的入口和下表内部模块、对应测试、传输调用登记和共享装配扫描。apps/node/tsconfig.json 已覆盖 src 下的 TS。保留包唯一公开子路径 `@nano/node/evaluation-archive` 的 EvaluationArchive、ArchiveSession 及其类型和运行产物，main 不新增公开导出。IM、Channels、PA、CLI、DSH、评测和桌面作为实际调用对端验证。

### 既有约束

保持 SPEC.md 的包依赖方向。Node 只从 @nano/dsh-integration/client 管理 DSH 子进程，CLI 走 @nano/cli-runtime，PA 走产品 RuntimePort，进程间仍用现有 stdio、Relay、HTTP 和本机 IPC。无新循环、私有 import、数据副本或运行时补丁。原入口及新增手写生产文件目标各 ≤800 物理行，新增测试各 <400 行。按内聚职责评审，保留说明约束的注释和完整断言，不压格式、不提前加行数门禁、不向其他超限文件转移代码。

### 可复用能力

沿用 NodeConfiguration 和 ConfigurationOperations 的写入、持久回执与冲突处理，RuntimePartitions 的路由及依赖恢复，NodeAgentLifecycle 的 revision 和证明，NodeAgentDeletions 的去重与账本。沿用 WebRelayConnection 的传输队列、WorkSync 的上传协议、ProgressPublisher 的可替换进度、NodeTrajectory 的独立观察连接和 LocalWorkHub 的本机订阅。新模块负责把领域策略接到这些对象，不新增缓存、持久状态机或第二个分发器。

### 相关历史

#869 要求重连时先协调待删目标，再通知上传。#878、#883 区分 Windows 慢读取、延迟结果与持久操作。#879 保留 cold status 和 initialize 等待策略。#889 区分 CLI 整理回执与清理完成，#891 涉及逻辑时钟传输。#882 合入并收到实施指令后重新核对 develop、Windows 作业与其他专项的共享文件，基线语义有变则先修订受影响设计。

## 架构总览

main 保留进程资源所有权、加载与关停顺序、共享 PA 实际装配、更新和换址共用的准入状态。其他模块仅在显式创建或安装时接线，导入模块不启动服务。以下名称均在 apps/node/src 下，测试随所属领域提交。

| 内部模块 | 来源 | 对外提供与职责 |
|---|---|---|
| worker-catalog-service.ts | 95–302、1010–1024、1318–1340 | 创建一次目录管理器，提供 snapshot、刷新、设置写入、ACP 变更和失效通知，供 RPC 与本机桥共用 |
| node-command-handlers.ts | 1025–1253、1315–1317 | 创建完整 NodeHandlers，调用现有 dispatchNodeCommand 处理输入和回复 |
| relay-session.ts | 776–801、933–1009、1341–1370、1500–1509 | 创建实际 Relay、LAN 授权、轨迹与 Work 连接，持有当前注册恢复、生命周期同步 Promise 和 Work 可用状态 |
| relay-inbound.ts | 802–932、1254–1314 | 处理入站顺序、消息及事件确认、凭据唤醒。为注册恢复提供同一个按 Agent 去重的唤醒入口 |
| runtime-hosts.ts | 329–388、440–452、551–762 | 创建 CLI 与 DSH 分区宿主，持有 supervisor、CLI 实例、活跃会话与 CLI 健康集合，提供实例读取、健康通知与 dormant 回收 |
| runtime-recovery.ts | 467–550 | 管理分区消费者、就绪恢复任务和重试，提供安装、恢复、暂停后继续、取消计时器、等待在途收尾 |
| runtime-product-bridge.ts | 389–432、1559–1666、2002–2066 | 连接宿主调度与整理、注册双向产品调用、通知和逻辑时钟，按根会话跟踪产品调用 |
| channel-host.ts | 1372–1499 | 创建外部渠道、受管渠道、事件源、微信登录与本地凭据适配，返回原生命周期对象 |
| agent-configuration-service.ts | 1667–1999 | 创建配置操作、协调主会话恢复与切换，提供重启、重连和恢复中判断 |
| agent-lifecycle-host.ts | 2097–2226 | 创建停启和删除的真实宿主回调，沿用既有账本与证明 |
| local-node-service.ts | 2227–2415 | 创建本机管理桥，连接模型导入、运行设置、Work 读取、订阅及忙碌信息 |

## 关键决策

**进程按现有顺序构造，回调按现有时点读取。** main 持有同一份 config、agents、store、inbox、eventInbox 与 deletionLedger。每个模块只接收所需的已有类型或窄回调。保留原对象的实时 getter 及方法绑定。禁止模块反向 import main、全局依赖袋、万能代理和逐方法转发层。为减少跨域参数，相关资源由拥有者一起创建和返回。

**把构造和激活分开。** 启动前半段创建目录与 ACP 快照、宿主资源和调度、三个存储、分区工厂。目录服务的初始化读取与 inspector、认证变化监听分时安装。CLI 创建时即能拿到最新 ACP、脱敏器、调度和整理实例。分区构造期间只捕获接下来才会就绪的运行时、生命周期、配置操作与注册状态的读取函数。动态新增分区沿用同一工厂。

随后创建 modelSetup、verification、signatures 和真实 WebRelayConnection。构造连接时传入指向最终 inbound 的回调，连接尚未 start。把同一 relay 传给渠道、Work、PA 的 taskContextRelay、审批和命令回复。外部渠道接收回调延迟读取产品对象。PA 与 SingleThread 具备后注册 runtime.handle 和消费者，装配配置操作、恢复旧 transition、历史、心跳和时钟、更新器、删除与生命周期，最后完成命令及入站回调绑定。任何可从外部触达的 start 均在这些绑定之后。回调访问实际 registration、agents 和 processInstanceId，避免冻结初始快照。

**收敛状态所有权。** main 持有 stopping、updateHolding、admissions，普通 admitted 和显式例外共用计数及 finally 释放。保留设置操作的 node_updating 错误、导入忙碌检查、入站权限例外及嵌套计数。更新和换址共用 prepareChange/resumeChange，按 operationId 匹配，准备前后都检查 busy，成功暂停事件源，释放后恢复挂起的任务。逻辑钟忙碌判定和本机 activeTasks 继续使用各自的口径。runtime-hosts 只读配置模块提供的恢复中判断，配置模块通过宿主访问当前 CLI 和健康状态。恢复模块读取会话的注册代际，关闭时 main 先取消计时器再等待任务。

## 接口与数据流

### 进程与分区

- 保留 cli.ts 监督模式先加载 foreground-lease 后动态 import main.js、失败释放锁。直接 `node apps/node/lib/main.js --config <配置>` 继续使用同一 ESM 租约。保留连接目录保护、环境和 URL 覆盖顺序、绑定校验、技能与家目录迁移、检查器有条件启动及失败诊断。
- ordinary、按 binding 与 epoch 隔离的 personal、cli-main 仍由 RuntimePartitions 分派。启动前装入停止意图、冻结计划、待生效配置、绑定、历史与初始逻辑时刻。PA 获取 ordinary 模型快照后同步，依赖重启只恢复仍匹配的等待者。保留 Windows managed 的启动预算。普通分区失效时清活跃会话、取消相应审批并关闭受影响观察者，按原判据选择保持网关就绪或 unavailable。
- 按 2416–2466 启动本机桥、更新器、受管渠道与事件源、WorkSync。无助手时可离线启动管理宿主。随后启动逻辑钟、按条件异步预热目录、异步启动 Relay、启动 PA watchers、心跳、调度与维护计时器。保留 ready 输出、租约 ready、IM connected 三种信号及各自 PID。
- SIGTERM、SIGINT、Windows 监督 stdin 的 stop 共用幂等关闭。先拒绝新工作，取消探测和计时器、关闭轨迹，并发发起 relay.stop 与 runtime.shutdown。关闭本机入口，按 2485–2498 的先后顺序停止后台活动。保留宿主工具直到 runtime 排空，只对已停止的子进程登记证明。等断连、产品与恢复任务，再关账本关联存储。单项失败继续清理且设置非零退出码。仍存活的 supervisor 子进程退出后才释放租约。

### 命令、注册与恢复

- 使用强类型 NodeHandlers 全表（基线 39 项），保留 node-rpc.ts 的解码、invalid 回复、可取消检查、request_id、deadline_at 与回复 ACK 等待。保留 ROLE 本地直读、配置操作状态回查、Work 查询 owner 与 task wait 校验。IM 的 node-rpc-policy.ts 继续独占预算、断连和迟到关联策略。Windows 配置与角色读取 60 秒，配置 get 断连拒绝，create/apply/status 保留相关回执。不能把迟到的其他类型当成本次成功。
- inbound 按原顺序处理停止、取消、受准入限制的检查、异步删除通知、删除预览和 Work 查询、生命周期变更。已同步的 relay.message 等目标 waitFor，其他一般帧等本轮生命周期同步，再检查停止。保留观察、凭据、撤权、时区和更新通知在更新屏障前的位置。更新中普通投递不确认，权限答复仍可先交 WorkerApprovals 再回退到 SingleThread。保留 epoch、目标、事件启用与 revision 检查，外部事件按原结果 ACK。凭据唤醒只确认已交付项。
- 注册动态读取 token、配置、签名、密钥和能力，要求 relay_request_ids、work_sync_http、agent_lifecycle_v1。ACK 后先由 synchronize 保存整组生命周期并并发执行迁移，记录 Promise，给暖分区按注册和运行时代际安排恢复，再 start 分区。调用 startWorkWithPendingDeletions，空清单立即启用 Work，有清单则并行等目标迁移和删除尝试，单目标错误上报。确认仍为本次注册后 signal 与刷新进度，再等其余迁移。同步时区，安排 PA 状态、渠道与事件源 flush、凭据恢复，按原时点标记 connected。
- 注册初始化失败在同一有效 registration 上按 1–30 秒退避。独立的 recoverAfterReady 以 key 和 generation 去重，更新期间挂起。按原检查点核对当前目标、注册、分区代际或进程实例。任务停止、计划删除、产品恢复和知识/工作流消费者分别保持作用域。旧回调不能因读取新连接 ready 就重新激活旧任务。

### 连接、队列与诊断

| 情形 | 处置与证据 |
|---|---|
| Relay 暂时断线、心跳超时、普通注册拒绝 | Channels 负责退避、心跳和关联，未发与结果未知分别结算，传输层不自行重放。保留 stderr 的 im_relay、node_id、阶段、脱敏原因与耗时 |
| 握手 401/403、关闭 1008/4003、gateway_owner_mismatch | revoked 停自动连接，关闭 Work 可用性，撤销受管渠道与事件源。缺能力单独进入 upgrade_required。业务帧的普通拒绝不据此升级为撤权 |
| Relay 业务流量 | Channels 相关模式普通在途最多 6、总计 8，普通队列 256、总计 258，按 Agent 轮转和控制优先。冻结计划及生命周期报告保留 control。IM 仍独立限制帧、速率和并发 |
| 工作记录和可替换进度 | WorkSync 独占 HTTP 与连续游标，使用节点 token。普通非 LAN 瞬断不统一清已启用的 workAvailable，LAN 按原状态断开授权。ProgressPublisher 另需 relay.ready。本机 journal、流帧和进度仍走 LocalWorkHub |
| WorkSync 失败 | 按状态与 detail 成对分类。401、403 node_not_registered、404 scope_not_allowed 和 429 重试。403 scope_not_allowed 三次短宽限后缩批、单条确认，持续命中的坏记录才隔离。400 区分坏项、缩批与暂停，409 冲突和非法游标暂停。保留原警告与恢复记录，不以重连消除暂停或跳过水位 |
| 配置冲突与健康 | configuration_operations 的 operation_conflict 只报原有标识和差异字段。CLI 降级集合按原条件影响主动任务和本地展示，恢复时清本地状态，非恢复中的引擎切换仅对原 CLI 降级发送 healthy。保留 IM 的 DSH 故障来源及 PA 绑定与 epoch 级可用性 |

LAN 授权前后均核对连接，沿用断开信号、同源限制和禁重定向。普通 IM 请求与附件动态取 gateway_access_token 或原 token。轨迹使用配置的 IM 和独立短期 ticket，校验 ready、node、owner、epoch、Agent 与 Global 根或合法历史绑定，失联关闭全部观察者。本机 Work 读取保持 owner、删除账本、Inbox 删除标记和 Global 过滤，保留长回合拼接、游标和订阅撤销。

### 配置与删除

运行设置、ACP 和认证变化复用同一目录，保留全体分区与 agents 的对象引用、模型失效范围和敏感值登记。配置操作仍按 operation、fingerprint 与 revision 校验。Global 重连先消费验证凭据，重启按既有路径续接被中断轮次。切引擎前校验占用与委派，按根会话暂停准入、结算旧 Work、保存交接、切换分区并更新原配置对象，保留删除已失效可选字段的步骤。恢复已有 transition 时先 hold，再恢复业务。失败按原操作释放范围处理，保留待查回执。

启停沿用 machineBoot、processInstanceId、disabledThroughRevision 与持久停止证明。禁用时按目标取消渠道、审批、队列及事件源。永久删除核对非 PA、已确认停用的相同 revision、工作区和待配置项。沿用 ledger 的 plan、runtimePurged、complete 恢复点及重复报告。清理目标 CLI 宿主和可用的 ordinary DSH，保留外部 CLI 全局目录。分批每次至多 250 项向 IM 登记删除清单，再 purge Inbox 并通知 workSync.redacted，清理目标引用、配置与分区，按条件回收 ordinary。各阶段保留本机订阅撤销，不把失败上报当作删除成功。

### 共享产品装配与时钟

main 保留对 assemblePersonalAssistantRuntime 的直接调用，使用 runtime.product、external 和 taskContextRelay 的实际分工。沿用返回的 tasks、taskContext、globalAgent 与 proactive，SingleThread 与 WorkerApprovals 分别装配。产品桥注册 session 可写身份、宿主锁、凭据、MCP、调度、任务上下文、知识与产品调用。保持按 operationId 记录、按根 session 排空，schedule.delete 仍走 ScheduleDeletions。现有和后加分区都只安装一次 scoped 知识与工作流消费者。

时钟启用时向 PA、Heartbeat、HostScheduler 与 CliDreamingRunner 注入同一读时函数。活跃 DSH 先 clockOnly，再推进其宿主计划，再对全部可用分区 advance。CLI 自行推进本分区计划及整理，按 settle 保留前后 drain；#889 用 whenSettled 等回执，whenIdle 才等待进程和目录清理。随后按原顺序 tickLogicalClock，主动规划前执行 heartbeat，保留忙碌时的再推进、真实计时器互斥和 Windows 管道令牌边界。

对照 packages/personal-assistant/src/runtime-assembly.ts、evals/pa-eval-rig.ts、dolphinbench/service.ts、owner-chat-product.ts 及复用 rig 的 halo、triggerbench、prospective。评测沿用自己的时钟和宿主输入。无新增宿主钩子或接线差异，无需改评测 README。交接摘要对 DSH 仍在原提交点按 Agent 和会话一次消费，历史提示不授予权限。保持提醒文本、来源、投递顺序及工具结果，未改变模型信息选择、注入、更新或恢复规则。核对随包 nano-ongoing-work、nano-memory、nanoassistant-docs 所依赖的产品语义，无技能改动。若实施发现模型输入或消费时机有变化，先撤回偏差，涉及设计变更须重新审查并加入真实模型上下文验证。

### 保护检查覆盖

保留 tests/contract/test_evaluation_worker_wire.py 对 main 和所有评测入口的正向检查，把裸构造扫描从 main 扩至 apps/node/src 全部生产 TS，保留既有评测扫描。对照原有覆盖，验证新模块中引入裸构造会被拒绝。scripts/contract-inventory/transport-owners.ts 只更新实际产生 WebSocket 调用的逐文件路径，与 IM、Desktop 专项合并时保留各自登记。该脚本目录触发全量 CI，沿用原选路。

保留 relay-wire.ts 可识别的 frame.type 分支、gateway-requests.ts 的 relay.request 字面量、typescript.ts 识别的真实 Relay 和 Runtime 声明与 onNotification 回调，以及 ProductCall.method 分发。以构建后的 inventory:contracts --json 对比前后 sourceFindings 的边界、方向、操作和调用点，逐一解释路径变化与重复调用合并。检查命令、通知、产品方法、真实双端、公开导出无漏项，其他共享文件的变化独立核实。禁止通过宽类型、字符串拼接、目录豁免、缩减扫描或更改断言隐藏差异。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无页面或协议改动，以现有 IM 查看连接、回复和记录 |
| Desktop (macOS) | platform-exempt | 保留原宿主和 IPC，核验本机 Work 与单实例租约 |
| Desktop (Windows) | platform-exempt | 保留原宿主与管道协议，编译真实助手程序验证监督停止与锁 |
| iOS | platform-exempt | 无原生字段、提醒或交互变化，核对生成契约与既有 CI |
| Node (macOS / Windows / Linux) | shared | 同一 TS 入口，macOS 隔离进程、Linux 后端分片、Windows 真实宿主和全量后端回归分别报告 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Node 端到端 | 每项职责是否只有一个权威，实际进程是否走新接线，停止、恢复、命令、工作与时钟是否保真，测试能否捕获错误 | 独立 change-design-reviewer 审设计，实施后由未参与编写的同一验收者合并 change-code-review 与 product-journey-review | 按下方 Runbook 独立跟踪生产调用、核对基线与最终清单、重跑风险用例、操作真实 IM 和构建的 Node，检查各平台宿主证据。按里程碑存放脱敏索引 |

关键旅程录屏不适用。仅重排 Node 内部接线，已有可见旅程、画面和操作均不改变，无原型决策。验收仍从用户入口观察前后结果。

## 契约层增量 (delta-spec)

- Gateway 的 docs/specs/gateway/service-lifecycle.md、relay-protocol.md、routing-delivery.md、agent-capabilities.md、personal-agent.md、heartbeat-cron.md、external-channels.md、event-sources.md 均 no spec delta。启动、停止、可用性、身份、配置、投递、时钟与恢复保证沿用原条款。
- IM 的 docs/specs/im/gateway-relay.md、agents-nodes.md、agent-work.md、personal-agent.md 均 no spec delta。命令和回执、在线与健康、Work 水位和访问范围不变。本机和远端沿用各自读取路径。

## 风险与回退

最易遗漏的是过早读取闭包、断线后旧任务复活、删除顺序错位、关闭过早及扫描静默漏项。每个领域提交可独立构建并实际运行。用可控屏障和真实连接定位首次偏差，暂停后继提交，逆序回退依赖及对应登记，重建并以原隔离配置复核。不得为了让测试通过扩大超时、重试或排除范围。

## 一次性部署迁移

无。沿用配置、数据库、账本和安装入口。

## Runbook for Reviewer

以下均为实施期计划。先确认受审 SHA、工作树与构建对应。执行 `python3 scripts/dev_host.py check`，使用 Node 24.22.1、pnpm 11.7.0、Python 3.11+ 及项目开发虚拟环境。实施工作树运行 `pnpm install --frozen-lockfile`、`npm --prefix src/IM/frontend ci`、`pnpm build`。先留未改基线清单，后续每次改源码后重建 Node，涉及上游或最终验收时完整重建。依赖本地临时目录、动态回环端口、SQLite、构建的 DSH 与 CLI 测试夹具，不接生产、个人渠道或 Mini。

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 受审 Node 与配套隔离 IM | `./scripts/e2e-down.sh --wt "$WT_ROOT"` | `./scripts/e2e-up.sh --profile daily --wt "$WT_ROOT"` | 读取 .e2e-ports.env 与 .e2e-daily.json，确认当前 NODE_ID、进程、IM 电脑列表在线和本机管理可用 |

WT_ROOT 取受审独立工作树的绝对路径。daily 使用 dev_host 指定的测试模型目录，先查可用性，启动不发模型请求。审查者从该栈 IM 的电脑和助手设置读取角色、查看可用能力，在隔离测试助手上操作停用、启用，核对另一助手仍可访问。无生产身份或外部付费调用。真实消息、重启中心、离线后恢复与历史回执通过 `scripts/e2e-critical.sh` 的独立受控上游、真实 IM 与 Node/DSH 服务执行，重点复跑 `scripts/e2e-critical.sh -k 'gateway_recovers or orphan_receipt'`。保留独立观察需要的现场，审查完成后即使失败也执行 down，确认 PID 和端口回收。证据按 docs/development/evidence.md 保存于本地，以里程碑 evidence.md 记录版本、命令、结果和原件定位，不提交敏感内容。

从仓库根执行下列命令，分组窄测后跑完整组合。node-rpc-release 默认使用冻结历史帧和本次实际两端，不能当作历史二进制互通证明。

```bash
pnpm --filter @nano/node build
pnpm exec vitest run --maxWorkers=2 apps/node/tests/{node-rpc,worker-models,node-runtime-settings,custom-acp-workers,agent-role}.test.ts apps/im-server/tests/node-rpc*.test.ts apps/im-server/tests/e2e/node-rpc-release.test.ts
pnpm exec vitest run --maxWorkers=2 apps/node/tests/{global-relay-scale,work-progress,agent-lifecycle,trajectory,lan-identity}.test.ts packages/channels/tests/{web-relay,realtime-window}.test.ts packages/personal-assistant/tests/work-sync*.test.ts apps/im-server/tests/e2e/{relay-recovery,work-registration-recovery,work-production-chain}.test.ts
pnpm exec vitest run --maxWorkers=2 apps/node/tests/{cli-main-node-bootstrap,runtime-partitions,personal-runtime-recovery,logical-clock}.test.ts packages/cli-runtime/tests/{host-scheduler,cli-dreaming-timeout-watchdog,main-engine-recovery}.test.ts packages/dsh-integration/tests/{logical-clock-schedule-tools,agent-deletion-native}.test.ts
pnpm exec vitest run --maxWorkers=2 apps/node/tests/{lifecycle,bootstrap,configuration,node-updater,desktop-local-bridge,desktop-local-admin,local-work-direct}.test.ts
pnpm build
pnpm typecheck
pnpm inventory:contracts --json
pnpm check:client-contracts
pnpm check:ios-runtime
python -m pytest -q tests/contract/test_{runtime_dependency_contract,evaluation_worker_wire,test_naming_and_size_contract}.py
pnpm test
scripts/e2e-critical.sh
```

Windows 按受审 CI 的实际作业准备 C# 编译器与两个宿主程序，核对 lib 及 dist 位置，分别执行 `node --test apps/node/tests/windows-host-wire.test.mjs`、`node --test apps/node/tests/windows-host.test.mjs` 和 `node --test apps/node/tests/desktop-windows-host.test.mjs`。保留 Windows 后端、Linux 六片、打包和既有平台检查。分列真实系统、平台模拟、受控外部服务和未覆盖项。

## Milestones

采用四个顺序提交阶段，均改同一入口。先验证管理命令及目录，再建立真实连接的回归基线，随后验证宿主与产品接线，最后在前述边界稳定后迁移跨域的切换和删除。每阶段一同提交实际接线与回归，改动传输调用时同步精确登记。每阶段都跑真实 node-rpc-release、global-relay-scale 和受影响清单，防止拆出孤立模块。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-commands | 设置与命令 | 无 | 1 | main、worker-catalog-service、node-command-handlers、相关测试与 transport-owners | [reviewer] 角色、配置、取消与重试结果一致。[worker] 全表类型、慢读和错帧、检查取消、目录失效和本机共用写入路径通过，确认 ACK 前准入不释放。 |
| M2-relay | 连接与入站 | M1-commands | 2 | main、relay-session、relay-inbound、相关测试与登记 | [reviewer] 短断可恢复，撤权终止，慢助手不阻塞其他投递，轨迹和记录不越权。[worker] 新增或复用屏障测试覆盖旧注册、待删与快路径、更新中审批、LAN 与非 LAN 断线差异，核对诊断与 HTTP 分类。 |
| M3-runtime | 运行时与产品 | M2-relay | 3 | main、runtime-hosts、runtime-recovery、runtime-product-bridge、channel-host、相关测试、登记与 test_evaluation_worker_wire.py | [reviewer] 空节点与多引擎可用，提醒、整理、消息与历史保持一致。[worker] 实测分区依赖、CLI 慢清理、时钟顺序、一次消费与任务排空，核对共享 PA 调用、评测宿主和扫描反例。 |
| M4-lifecycle | 配置、启停与本机控制 | M3-runtime | 4 | main、agent-configuration-service、agent-lifecycle-host、local-node-service、相关测试与登记 | [reviewer] 切换和停止有保护，删除可恢复且仅影响目标，本机与远端保持原观察边界。[worker] 覆盖中断重启、停用证明、删除回执重放、退出前租约、更新与换址，核对全部职责、物理行数、公开导出、完整清单和跨平台回归。 |
