# refactor-1111 Node 进程装配设计审查

## Round 1

### Metadata

- reviewer: Codex 独立审查者 `/root/node_gate2`
- target: `923d875c026f3afec35f927fed19fd97d09a2ca7`，基线 `2dba889a3`，`motivation.md` v1 与 `design.md`
- review_mode: full
- mode_reason: Gate 2 首轮，独立检查完整设计、现状、约束与验收安排。
- started_at: 2026-12-23T10:30:31+09:00
- completed_at: 2026-12-23T10:33:22+09:00
- duration: 0:02:51

### Verdict

Approved

0 CRITICAL / 0 WARNING

### Coverage 与证据

基线到受审提交只增加两份文档和四个阶段目录占位。以下行号均为受审树，对照生产入口及真实调用对端。仅审设计，未运行产品、测试或 CI。#882 合入并收到实施指令后才能进入实施，届时要重核基线和 Windows 作业。

**电脑启停与维护。** 核对 `apps/node/src/cli.ts:199–215`、`foreground-lease.ts`、`main.ts:62–94,2416–2515`。监督进程先占用配置，直接启动从相同 ESM 实例取得租约。空节点启动管理宿主、启动日志、包含运行时 PID 的 ready、IM connected 分别保留。设计把 stopping、更新和换址的准入计数保留在进程入口，对照 `main.ts:174–222,802–860,2068–2096,2227–2254` 可保留设置嵌套计数、检查取消、更新时审批例外及忙碌复查。关闭先触发断连和运行时排空，宿主工具保留到排空结束，存活执行进程退出后释放锁。逐项失败继续清理并保留非零状态。M4 可从监督启动、失败释放和二次占用验证。

**命令与真实连接。** `main.ts:776–932,1010–1253,1315–1340` 用同一个 WebRelayConnection 接收入站和发送 ACK 关联的结果。实数 39 个 handler 与 `product-contracts/src/node-rpc.ts` 映射配合，`apps/node/src/node-rpc.ts` 已负责解码、非法输入、deadline 和等待回复。M1 复用该实现，目录服务由本机与远程共用。#883 的 `apps/im-server/src/node-rpc-policy.ts` 区分配置读取、角色读取和持久操作。读取在 Windows 获得 60 秒，配置 get 断开即拒绝，create/apply/status 保留回执，既有取消和迟到处理仍由 IM 决定。M2 保留检查、查询、生命周期和权限答复各自相对屏障的位置。

**恢复与删除。** `main.ts:501–550,933–1009`、`agent-lifecycle.ts:24–56`、`agent-deletion.ts:50–144` 证明注册快照、单目标迁移、分区恢复与 Work 开启分别有自己的条件。同步后的消息可只等目标。无待删项先放行 Work，有待删项先并发等目标并尝试删除，再检查当前注册、启用上传、等剩余迁移。单项目失败仍能报告。设计保留注册对象、分区代际和进程实例检查，区分重试与更新期间挂起。M4 沿用账本与停用证明，`main.ts:2097–2226` 的工作区见证、目标撤销、每批 250 项清单、Inbox 清除、redacted 通知及配置和分区移除顺序都有对应归属。无需另造恢复或删除状态机。

**队列、诊断和观察。** 对照 `packages/channels/src/index.ts:179–205,235–248,273–290,342–357`、`packages/personal-assistant/src/work-sync.ts:20–43,90–128,221–228,303–336`、`main.ts:933–945,1341–1370,1500–1509,1748,2268–2353`。相关模式保留普通与总在途 6/8、队列 256/258，控制优先。短断、撤权、缺能力、配置冲突各有处置与诊断。非 LAN 短断保留已启用的上传条件，进度另看 Relay。HTTP 401、403 node_not_registered 可重试，403 scope_not_allowed 经宽限与单条确认才可能隔离，409 与非法水位暂停。轨迹票据校验注册 epoch、节点、owner 和根绑定，断连关闭。本机 Work 另查删除标记、owner 和 Global 身份。M2 与 M4 的屏障及权限回归能区分这些失效路径。

**宿主、健康与产品。** `runtime-partitions.ts:61–74,239–261` 的同步建分区使延迟读取成为必要条件。按设计在创建与激活之间安装回调，保留动态分区消费者和 ordinary 模型依赖恢复。核对 `main.ts:367–388,482–496,551–762,1509–1666,1982–2004`，CLI 降级集合、IM 的 DSH 故障和 PA 的 binding/epoch 可用性分开保存。重启与切换继续检查根会话、产品调用排空和交接的一次消费。共享装配保持 runtime.product、external、taskContextRelay 分工。对照 `main.ts:2005–2066` 与 `packages/cli-runtime/src/runtime/cli-main-runtime.ts:639–662`，时钟先推进 DSH 时间和计划，再推进可用分区，CLI 按 settle 排空，#889 的 whenSettled 等回执，清理完成另由 whenIdle 表示。PA 仍在主动规划前推进心跳。

**架构、范围与契约。** 模块按命令、连接、宿主、配置、启停与本机操作划分，复用配置写入、RuntimePartitions、Relay、PA 和账本的既有权威。入口保留资源生命周期，避免多个模块相互导入入口或复制可变集合。符合 `SPEC.md` 的 client、stdio、RuntimePort 分层。核对 `apps/node/package.json`、`tsconfig.json`、`src/evaluation-archive.ts`，内部 TS 已纳入构建，公开子路径及类型无需变化。对照 Gateway service-lifecycle、relay-protocol 与 IM gateway-relay、agent-work 的启停、回执和独立补传，设计列出的 Gateway 和 IM 条款均沿用。改用等价内部工厂也不会改变既有场景，no spec delta 成立。五端矩阵覆盖宿主差异，无持久格式或安装变更，无一次性迁移。入口和新增生产文件各以 ≤800 物理行为目标，新增测试每份 <400 行，保留注释和断言，不要求压行、转移到其他长文件、添加转发层或提前设门禁。

**实施与验收。** M1 到 M4 串行修改同一入口，每次都接入生产并配套回归。核对 Runbook 所列测试路径、根包命令、`node-rpc-release.test.ts` 的真实服务与构建进程、`global-relay-scale.test.ts:241` 起的真实入口回归，以及 `scripts/e2e-critical.sh` 的两项筛选。冻结历史帧和当前双端的证明范围已说明。按 product-journey-review 设计模式核对，隔离 daily 栈从 IM 查看设置并停启助手，观察另一助手，关键路径以真实 IM 与 Node/DSH 加受控上游检查断线恢复和历史回执，保留原始证据至审查完成再回收。Windows 编译宿主、Linux 分片和本机实测分列。用户可见流程、模型可读状态、工具语义、提示和生命周期没有目标变化，无原型或录屏需求。若实施改变模型信息或消费时机，当前结论不覆盖该变化。

**防回归检查。** `tests/contract/test_evaluation_worker_wire.py:12–26,99–123` 当前仅覆盖 Node 主入口和评测宿主。设计保留真实共享装配调用及评测正向检查，扩大全部 Node 生产 TS 裸构造扫描并用反例验证。对照 `scripts/contract-inventory/{relay-wire,gateway-requests,typescript,transport-owners}.ts`，识别依赖具体表达式、声明来源和逐文件登记。逐阶段比较 sourceFindings 并同步实际路径可以识别静默漏扫。`scripts/ci_change_scope.py:26–48` 对该脚本目录触发全量检查。方案没有弱化选路、断言或失败处理。

### 历史问题闭环

首轮，无历史 issue 或 Author Resolution。

### Issues

无。

### Recommendations

- R1-R1 可在 M1 证据中并列记录配置 get 与角色读取在调用方取消、链路断开、迟到回复三种情况下的结果。两者共享 Windows 预算，前者忽略调用方取消并关联迟到回复，后者允许取消并消费迟到回复。复用现有策略测试即可。

### Author Resolutions

- R1-R1 accepted。复核 apps/im-server/src/node-rpc-policy.ts 的 durable、temporary、slowWindows 及 node-rpc.ts 的 request、accept、disconnect。M1 将并列记录两项读取的既有行为。两者断连均拒绝等待，配置 get 忽略调用方取消，超时缓存命中时核对请求、连接和响应类型。角色读取允许取消，无等待者且未命中配置超时记录时按既有类型表吸收迟到回复。沿用 M1 的 RPC 策略与真实线路验收范围，核对实际覆盖，不预认测试结果。
- 作者核实无未决问题。受审首文档、设计和四个阶段骨架与 923d875c0 相同，未改变设计或实施边界。
