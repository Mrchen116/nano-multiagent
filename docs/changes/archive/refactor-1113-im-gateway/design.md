# refactor-1113 IM 网关职责与连接生命周期设计

> 对齐 [重构目标](motivation.md) v1，设计基线为 2dba889a3。

## Changelog

## 现状分析

### 涉及范围

`apps/im-server/src/server.ts:453–459,620–647,667–744,964–999` 创建一个 Gateway，安装 WebSocket 插件及两条路由，再挂接渠道、事件源回调和巡检。关闭服务时先通知连接，随后插件和服务清理资源。服务器已有 1,003 行，本单不往其中搬业务。

`apps/im-server/src/gateway.ts` 同时处理注册（627–828）、入站调度（829–1117）、回执（1118–1569）、Agent 消息（1570–1709）和两条 WS（1792–1999）。用户状态、广播和恢复（288–356、367–626）共享会话校验和逐接收人投影。运行中 Work、轨迹、设置、头像和评测会直接读取对应集合或连接引用。只把路由挪走会留下绝大部分耦合。

### 既有约束

IM 的跨包生产依赖只走 product-contracts 已公开入口。保留 `gateway.js` 的 Gateway、Connection、registerSockets、closeUserStream 及其调用签名，含 iOS 的 contract-server 类型导入。不可在实现中引用 Node、PA、Channels 或 DSH。保持构建扫描、断言和 CI 选路，禁止新增豁免。

### 可复用能力

- 沿用 server 的 isTrustedBrowserOrigin、identity 的 authenticateRuntime / consumeTicket / rateLimit 和 context 的 rateLimitSource。HTTP、预览与轨迹仍按原参数调用，避免把 WS 专用同 Host 判定扩大到其他入口。
- 复用 NodeRpc 与 node-rpc-policy、Work 与 work-sync、ChatStreaming、TaskGraphService、TrajectoryObservers、AgentLifecycles 和现有消息写入、目录权限、健康投影服务。只移动 Gateway 里的调用及领域编排，不复制表、创建新队列或更换数据库写入口。
- 现有控制、联系人、在线状态用例直接调用 register、replay，并替换 broadcast 或 validBrowserSessionIds。调用时读取当前实例方法，避免构造期捕获暂未安装的服务或过期方法。

### 相关历史

bugfix-1075 和 #877 固定握手前拒绝与就绪确认。#878 和 #883 固定 Windows 预算及迟到关联。#884 收拢用户流关闭码和 Work 错误类型。#896 已使 IM 测试可在 Windows 使用隔离文件、正确回收。正式实施等 #882 合入和主线程通知，先比较新基线的上述入口与验证命令。

## 架构总览

保留一个有实际路由和决策职责的 Gateway。用户流按每个服务实例共享连接，Node 入站资源按每条连接隔离，投递和业务处理按请求执行。模块在 `apps/im-server/src/` 内平铺，表中名称是实施落点。

| 模块 | 所有权、输入和结果 |
|---|---|
| gateway.ts | 组装现有服务，持有唯一 nodes、browsers、rpc、taskWrites。registerSockets 绑定真实 Fastify 路由、socket 事件，write 做共享出站校验。handleFrame 明确选择处理器，handle 校验回复。 |
| gateway-user-stream.ts | 单个服务的升级检查及请求标记。以请求、socket 和现有连接集合完成用户准入及逐出，返回该连接的控制帧、pong 和关闭处理。管理恢复计时器。 |
| gateway-user-events.ts | 根据当前会话、读者、空间和项目权限决定接收人，生成在线状态、实时与历史事件，使用同一脱敏路径并推进对应浏览器游标。 |
| gateway-node-stream.ts | 从运行凭据建立候选 Connection，按连接持有注册等待、帧计量及在飞请求。解码后调用 handle，校验注册响应、写回、安排恢复和收尾。 |
| gateway-registration.ts | 以连接、原始注册和已有节点表完成身份及配置校验、替换和持久收敛，返回原注册结果。关联处理能力变更、心跳和注册后的恢复动作，区分注册前后时序。 |
| gateway-delivery-receipts.ts | 输入连接和回执，区分外部来源、普通中继、重试与失败通知。维护原事务和提交后的发布，返回确认所需的来源或任务标识。 |
| gateway-task-commands.ts | 处理任务上下文、执行状态、停止凭证、任务图读写和错误映射，复用现有 tasks 与 PA 授权。 |
| gateway-agent-messages.ts | 处理会话建立、已发查询、Agent 发布、系统通知和配置边界。复用当前消息与 Work 入口，保持幂等和提交时机。 |

## 关键决策

1. **连接权威留在一个实例。** Gateway 保留 valid、authenticate、requireAgent、disconnect、revoke、send 以及关闭顺序。注册模块只在原校验通过后安装新连接。传入同一对象和必要方法的窄类型视图，类型依赖用 import type。会话判断、授权和写入不能散到各模块重写。不新建通用总线、动态 handler 表或每个命令一个文件。
2. **真实传输与分发仍可静态检查。** 在 gateway.ts 中保留两条 `app.get` 的内联 websocket 选项、`socket.on("message", …)` 和原始 send。回调接收已建立的逐连接状态。域模块消费入站数据、调用现有 write 或关闭连接，不再注册第二套监听。handleFrame 在真实 `if (type === …)` 或字面量数组 includes(type) 分支直接调用对应领域方法，保留默认拒绝。Gateway 需要的 register、broadcast、replay 等入口只负责组合本实例的依赖，不为所有内部操作增加同名转发。
3. **同步边界保持同步。** 原来同步变更节点表、事务提交、浏览器接收范围和写入跟踪的路径不插入 await。跨帧任务只在既有注册等待与任务暂停处排序。外层统一生成普通 ACK 并核对 checkGatewayReply，保留各自的 result、agent.work.ack 和错误信封。
4. **一个里程碑，按领域连续提交。** 所有领域都会改同一个分发入口，不能并行改写。依次完成用户投影与准入、注册替换与 Node 传输、投递回执、任务命令、Agent 消息与分发收口。每步同提交带对应回归，单独可构建验证。原文件和新增手写生产文件目标各 ≤800 物理行，新增测试按领域各 <400 行。保留有用注释和可读格式，不把负担转嫁给其他超长文件。

## 接口与数据流

### 用户连接和事件

签票按 session 每分钟 10 次，查看来源配额不扣减。用户 WS 的 preHandler 先验证 Origin，再按来源每分钟 30 次计量，非法来源在 101 前返回 403，限流返回 429 和 Retry-After。保留静态许可、Solo 精确来源与 LAN 开关、非公开 HTTP 部署 IP 同源、受信代理协议推断各自的条件。升级后重验 Origin，通过同一个 req.raw 的 WeakSet 标记避免重复扣费，缺预处理标记仍走原检查。票据有效才逐出同用户最久未活动的 OPEN 连接，按 lastSeen、connectedAt 排序，保留最多 5 个。使用声明的 4009 / replaced。升级中止不占用户容量。

先加入集合并发 stream.ready，恢复前不投递普通广播。resume 或 30 秒兜底按当前身份取可见历史，超过 2,000 条、非零游标的 15 分钟过期窗口、超前游标及坏事件走各自 resync。先取有界头信息再读正文。保持批量会话、项目和会话读者查询，保留 PA 私有范围、发送者幂等键隔离、失败详情脱敏、头像和通知提示。结束时回到本次 top，按原条件补联系人变化和临时在线快照，不把在线状态写进历史。退出时清 timer 和集合项，会话撤销联动轨迹。

### Node 注册、替换和释放

1. Bearer 运行凭据只建立候选连接。注册核对 node、owner、epoch、撤权与账号状态，验证 Agent 归属、已删除和已迁走 PA、不可变工作模式、技能选择和设备密钥。注册前失败不替换现连接。
2. 保持旧 socket 关闭、新引用安装、旧 Work 断开、节点记录与更新注册的现有顺序。区分 managed 的 win32-x64 和 desktop-win32-x64，保留能力位。配置事务内保护进行中的操作，按本地配置收敛镜像并处理权限撤回。提交后按原顺序发布联系人、范围变化、标题、撤回消息和在线状态。保留现有事务边界，不把连接替换包装成数据库回滚。
3. 返回既有 epoch、临时 gateway_access_token、能力、生命周期、删除、时区与 PA 信息。保留目录版本观察和延迟预读时的数据库及连接检查。校验并调用 write 写注册 ACK 后，依序执行更新 reconnect、渠道、事件源、权限过期、已提交权限重放、投递 drain。回调在使用时读取。心跳仍负责状态变化、签名、待处理观察、凭据唤醒和删除重送。
4. 旧 close 先按连接释放 RPC 与轨迹。只有当前引用能删除 nodes、断开 Work 与中继、写 offline 并广播。撤权、心跳超时、服务器退出保留独立原因及关闭码。普通临时凭据只认可现连接，离线 WorkSync 仍按设备运行凭据授权。

### 帧、业务与资源

- 非注册帧保留原注册等待，检查外层帧、操作输入、当前连接引用、有效身份和 payload.node_id。保留删除、生命周期报告与冻结查询的专用前置，副作用操作还要校验实际 Agent 和 lifecycle_revision。不要将未知操作放行。错误保留 request_id、journal_id、message_type 与 422 详情，业务 403 只在连接身份失效时按原策略关闭。GatewayReplyError 仍关闭 1011，交由节点核对可能已提交的操作。
- 维持 capabilities / progress 专用分支和后续 rpc.accept 的顺序。现有策略覆盖 39 个命令、9 个 setup 动作。配置超时只吸收原连接、类型、请求 ID 匹配的回复并记录诊断，缓存保持 10 分钟和 1,024 条。普通迟到按声明类型消费，错误关联不完成其他等待。保留配置读断开拒绝、持久变更保留、临时检查取消、Windows 配置及角色读取 60 秒和各自截止字段。
- 按 node_id 与 agent_id 跟踪 PA 提交和任务图创建、应用、删除，暂停先等待已知写入 settled，再检查当前权限。保留 Work 停止意图与原聊天控制消息的来源校验。会话切换按原事务退役前序，配置边界持久成功或幂等命中后才确认。HTTP WorkSync 保留请求开始时捕获的连接、每节点 1 和全局 8 的许可、哈希与连续游标、分片和错误配对，不以 WS 在线为先决条件。WS append 仍传当前连接。
- 外部来源单独查权。relay 接单、送达、已读与终态各自推进，取消、重复和迟到保持原处理。重试、停止与普通失败分开处理，保留按会话、话题、轮次和健康周期的合并、锚点选择、Agent 反弹限额和防环。事务内的数据与事件记录、提交后的健康投影、提示发布及投递窗口释放维持原顺序。
- 保留 Node 3,000 帧/分钟、2 MiB 单帧、4 MiB 排队、16 在飞，用户 120 帧/分钟、64 KiB 单帧。出站积压超过 4 MiB 关闭，超限和过大分别保留 1013、1009。保留 finally 释放在飞计数、控制帧拒绝、5 秒巡检、45 秒用户 ping、90 秒失活处理及停服时 RPC、轨迹、中继和连接回收。用户流继续用共享关闭码和 closeUserStream。

### 库存和对端约束

`scripts/contract-inventory/gateway-requests.ts:37–51` 按文件、方法名和分支 AST 发现实际提供方。PA 仍落 personal-agent.ts，渠道和事件源仍落 server.ts 的实际处理器。保留 node-notice 的二参 send 以及可被 relay-wire.ts 识别的事件字面量。typescript.ts:515–537、553–562 会探测传输归属和 NodeRequest 签名，transport-owners.ts 精确登记文件。保留原位置能避免与 Node 线程同时编辑登记表。禁止空分支、假调用、全目录豁免或复制协议名清单。若库存漏检，先查实际调用形态，超出本设计的扫描器变更需重新协调。

对端核对 `apps/node/src/main.ts:786–977,1316` 的注册能力、epoch、命令分发及恢复开启 Work 的时机，以及 `packages/channels/src/index.ts:270–330` 的请求关联、截止和心跳。PA 的 work-sync 继续消费原错误分类。Node 同期重构以合入后实际调用位置为准，重跑同树双向契约。两端不共享新实现。

## 五端对齐矩阵

| 平台 | 处置方式 | 依据与验证投影 |
|---|---|---|
| Web | shared | 原用户流和事件格式不变，真实 WS 检查握手、恢复、脱敏与逐出，保留 Web 回归。 |
| Desktop (macOS) | shared | 沿用共享页面与 IM 服务。保留代理升级、通知提示及原生回归，不改宿主。 |
| Desktop (Windows) | shared | 保留同源 IP、退避、慢节点预算与断开处理，核对 Windows 安全网实际结果。 |
| iOS | platform-exempt | Swift 握手、生成关闭码、重放字段和事件含义均不变。保留生成契约检查和 iOS 原生 CI，无 Swift 源码变更。 |
| Node (macOS / Windows / Linux) | shared | 对端无改动，核对实进程注册重连、历史 RPC 样例、平台预算与 Work 补传。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 网关职责与连接恢复 | 原有入口能否真实到达处理器，授权、事务、资源和旧连接隔离有无变化，用户能否重连继续使用 | change-code-review 与 product-journey-review，实施后同组独立审查 | 从 server 和实际 Node 注册双向追踪，检查逐提交 diff、测试负例和库存前后结果。按下方 Runbook 独立检查同 SHA 的真实 IM、Node、用户 HTTP 与 WS 结果，原件暂留隔离目录，结论定位到 M1 证据和 review.md。 |

**关键旅程录屏**：不录。内部职责迁移不改变用户可见旅程、界面、反馈或交互，无原型取舍。保持既有模型可见内容、来源、排序、交付及恢复时机，不改工具、Prompt 或随包技能。通过既有跨进程重启、权限和消息回归核对交付，没有新的自然语言决策能力或安装载体。若发现可见或模型消费差异，先阻止回归，不把差异作为本次新增行为。

## 契约层增量 (delta-spec)

- IM 的 `docs/specs/im/gateway-relay.md`、`auth-tenancy.md`、`agents-nodes.md`、`agent-work.md`、`conversations-messages.md`、`task-graphs.md` 均为 no spec delta。权限、可见性、确认、重放、状态和恢复规则不变。
- Gateway 的 `docs/specs/gateway/relay-protocol.md` 和 `service-lifecycle.md` 为 no spec delta。双向帧、执行与重试策略不变。
- 已知疑点单列。gateway-relay 要求非 JSON 文本返回 invalid_message，但基线 gateway.ts:1832、1867 直接把 JSON.parse 异常消息放入错误帧。现有 chat-relay-http-contract:60–64 覆盖的是可解析但结构错误的输入。实施前在隔离连接发送原始非 JSON 文本确认，并单列基线及候选结果交主线程。不得将异常文本固化成新契约，禁止借重构修改既有行为。

## 风险与回退

首要风险是迁移时提前捕获未安装的回调、重复计量、让旧连接修改新状态、移动事务后通知或遗漏权限路径。以同一初态比较真实帧序列和持久结果，跨端库存与资源检查并行作为约束。若候选引入差异，回退受影响提交及依赖它的后续提交。无双写、数据回退或开关。

## 一次性部署迁移

无。

## Runbook for Reviewer

以下是实施后验证计划。使用最终受审 worktree 根目录和同版本构建，先确认主线程已解除实施等待。CI 同版 Node 24.22.1、pnpm 11.7.0、Python 3.12 项目开发环境，在独立 worktree 核对 `python3 scripts/dev_host.py check`、Node 与包管理器版本。需要可写临时目录、独立 SQLite、回环随机端口和子进程。已有 helpers、测试用户和本地 recording provider 提供资源，不需要外部模型、生产账号、Mini 或安装包。

无手工常驻服务。Vitest 的 e2e/helpers.ts 启动真实 IM 子进程，node-rpc-release 在回环 IM 上启动编译后的 Node，critical_paths 使用真实 IM、Node 与 DSH。各自 fixture 负责启停、临时配置、身份、workspace 和退出清理。Code review 核对进程退出、计时器、端口和目录回收。保留脱敏断言及受审 SHA，原始日志仅在仓外供独立审查。控制时钟和模拟平台仅证明相应分支。

### 分领域验证

在干净环境先执行 `pnpm install --frozen-lockfile`、`npm --prefix src/IM/frontend ci`、`pnpm build`。根目录执行下列命令，按所改领域先窄后宽。每次变更后对真实子进程重建对应产物。

```bash
pnpm exec vitest run apps/im-server/tests/{gateway-ws-origin,gateway-ws-ratelimit-and-eviction,contacts,tenancy,sync-unread-correctness,agent-status-unification,project-work-ws-and-watchdog-permissions}.test.ts
pnpm exec vitest run apps/im-server/tests/{node-connection,node-rpc,node-rpc-policy-contract,node-rpc-windows-and-disconnect,agent-lifecycle,config-drift-local-authority,work-sync}.test.ts
pnpm exec vitest run apps/im-server/tests/{relay-delivery,agent-health-and-failure-feedback,group-failure-notice-dedupe,group-failure-notice-epoch-capping,task-execution,messaging-model-invariants}.test.ts
pnpm exec vitest run apps/im-server/tests/e2e/{chat-relay-http-contract,node-rpc-release,relay-recovery,work-registration-recovery,work-production-chain,worker-permission-cards,trajectory}.test.ts
pnpm exec vitest run packages/channels/tests/{realtime-window,web-relay}.test.ts packages/personal-assistant/tests/{relay-admission,work-sync,work-sync-classification}.test.ts
pnpm exec vitest run apps/im-server/tests/{gateway-request-inventory,contract-inventory-typescript,contract-inventory-routes}.test.ts
scripts/e2e-critical.sh -k 'gateway_im_resilience or create_agent_via_im or permission_approval or token_usage'
```

### 必验观察和新增保障

1. 用户身份与恢复。实际取票，记录非法来源升级前 403、来源限流 429、合法 ready、同用户第六条连接替换及另一用户不受影响。分别查看断线重放、超窗 resync、联系人变化和成员退出前后的内容。保留现有 SQL 次数断言，检查无逐用户重复读。
2. 节点和 RPC。在真实 IM 与 Node 的创建、重启和审批旅程中，从公开接口看在线、历史延续、消息、审批后结果与 Work 用量。受控 WS 补测紧邻注册的业务帧、替换后旧 close、注册 ACK 与补投顺序。用 Gateway 入口结合可控时间验证超时后正确配置回包、重复、错类型、错连接、未知帧，检查正途仍能响应。对照 #883 的逐命令用例，不把 60 秒模拟推为 Windows 实机证据。
3. 消息和任务。核对接单、送达、已读、失败聚合、重试与停止的持久记录和不同接收人的实际帧。核对 PA 提交或任务图写入尚未完成时暂停的顺序，以及权限撤销、WorkSync 403、旧声明、分片和进度独立恢复。真实流程之外的受控竞态只证明对应路径。
4. 单独补测传输上限、积压关闭及计时器释放。优先通过现有真实 WS fixture，难以稳定构造的 bufferedAmount 或并发边界再用受控 socket 验证阈值两侧。按领域新增测试，不向已有超长测试堆积。库存负例在内存中删除实际分发分支并重扫，要求报告缺失提供方，不能只删结果行。检查两条实际 WS 路由及未知传输仍受检。

### 完整回归

```bash
pnpm build
pnpm typecheck
pnpm check:client-contracts
pnpm check:ios-runtime
pnpm inventory:contracts
python3 -m pytest -q tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py
pnpm exec vitest run apps/im-server/tests
pnpm test
```

对比基线与最终 `pnpm inventory:contracts --json` 的实际操作、方向、来源和未登记项，剔除提交号与行号等定位变化后逐项解释差异。核查每个文件物理行数、原断言和新增负例。保留全量后端六分片和按当前规则命中的 Web、Desktop、iOS、Windows 保障。记录各阶段真实通过、失败、原有跳过与未验范围，缺失必需证据时不得放行。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-gateway | 独立拆分并回归完整网关 | #882 合入及主线程通知 | 1，按领域串行 | apps/im-server/src/gateway.ts、上述同目录领域模块、apps/im-server/tests 下对应测试和本 unit | [reviewer] 验证首文档六个场景的合法与拒绝访问、窗口替换、重连撤权、慢配置、投递重试和工作同步与任务暂停均保持基线。独立检查真实 IM、Node 和用户流证据。[worker] 完成五次领域迁移，保留单一状态、协议选择、授权时序、资源与库存保障，满足尺寸目标并核对全部新增测试严格少于 400 行。按 Runbook 完成窄测、跨进程与全量回归，留存差异、负例和回收证据。 |
