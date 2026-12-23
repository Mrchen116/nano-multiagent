# IM 网关职责拆分设计审查

## Round 1

### Metadata

- reviewer: Codex 独立审查员 /root/gateway_design_review
- target: unit/refactor-1113-im-gateway@2d845b08a950b691a11dcd37f5f3d0ae8e9c1e34，基线 origin/develop@2dba889a3acbf04588cbb18d0be2c7c09cb7cf04
- review_mode: full
- mode_reason: 首轮，核对 motivation.md、design.md、M1-gateway/.gitkeep 与生产调用链及验收计划。
- started_at: 2026-12-23T10:30:32+09:00
- completed_at: 2026-12-23T10:32:58+09:00
- duration: 146s

### Verdict

Approved

0 CRITICAL / 0 WARNING。仅通过 Gate 2。实施仍须等待 #882 合入与主线程通知。

### Coverage 与证据

**现状与架构**。基线到受审版本只增加首文档、设计和空里程碑目录。下列路径除特别说明均相对 apps/im-server/src。server.ts:453–459、620–647、667–744、964–999 在创建 Gateway 后才安装部分回调，另有巡检和停服钩子。设计让 Gateway 在使用时读取回调，持有单份连接集合、NodeRpc 和任务写入表，保留实际路由、入站分发和出站校验。按服务存活的用户事件投影、按连接计量的输入、按请求完成的业务事务具有不同生命周期，拆开后仍可复用现有授权和写入路径。保留 register、broadcast、replay 等调用入口也兼顾已有直接调用方。无须新总线、复刻协议表、扩大 server.ts 或引入 Node、PA、Channels、DSH 实现依赖。

**首文档六个场景**。核对 design.md:44–78、132–137 的决定与验证投影。

| 场景 | 实际调用证据与审查判断 |
|---|---|
| 合法访问与拒绝 | identity-routes.ts:915–918 单独计签票并查看来源余额。server.ts:178–277 区分受信代理、非公开同源 IP 和 Solo。gateway.ts:1885–1938 升级前先查来源，升级后按同一请求去重，再消费票据。#877 的 403、429、Retry-After 和就绪确认可从真实 WS 观察。 |
| 多窗口与断线恢复 | gateway.ts:86–125、367–626、1936–1999 按 OPEN、活跃时间及连接时间逐出，恢复窗口先读有界头信息，重放与广播共用逐人脱敏，在线快照独立。保留 #884 的共享关闭码、4009、控制帧拒绝和定时清理。身份失效、越窗、成员移除和批量查询均有验收落点。 |
| 替换与撤权 | gateway.ts:201–223、277–287、627–828、1792–1884 校验后同步替换，原引用释放 RPC 和轨迹，当前引用才可下线。ACK 写出调用与随后恢复动作有序。apps/node/src/main.ts:786–977 和 packages/channels/src/index.ts:272–330 消费能力、关联与恢复，设计不改变对端。 |
| 迟到结果 | gateway.ts:126–137、674–681、862–923 与 node-rpc.ts 的 request、accept、disconnect 保留连接、请求 ID 和类型三项关联。node-rpc-policy.ts:32–104 的 39 个命令、9 个 setup 动作继续由原表管理。#878、#883 的 Windows 预算、临时检查、持久变更与超时缓存分别可验证，受控时钟与 Windows 运行证据分开。 |
| 消息回执与失败重试 | gateway.ts:1118–1569 分开外部来源、普通中继、逐人 sent/read、取消与终态，保留失败聚合锚点及提交后通知和窗口释放。接单不能当作已读。1570–1709 的消息、会话和配置边界仍需按原授权、幂等与 ACK 顺序执行。 |
| 补传、权限与暂停 | gateway.ts:829–899、981–1082 在暂停前等已有写入完成并复查身份，保留原始停止依据。work-sync.ts:220–264 在 HTTP 请求开始绑定身份和可选连接，按节点及全局限流，完成后释放。WS append 仍传当前连接。#884 的错误分类、分片、连续游标和旧报告隔离有对应回归。 |

**库存与资源**。scripts/contract-inventory/gateway-requests.ts:10–21、36–51 只认特定文件、方法和直接分支，relay-wire.ts:14–39 还识别二参 send 及事件字面量。typescript.ts:515–537、553–562 和 transport-owners.ts:8 对路由、监听、传输及 NodeRequest 有独立识别条件。保留实际入口与静态形态可避免丢失提供方。内存删除真实分支重扫比只过滤结果行更能验证扫描器。gateway.ts:224–245、1781–1999、server.ts:620、964–999 覆盖写积压、单帧、排队、在飞、心跳和回收，设计区分真实 WS 与需要受控构造的阈值。无需修改 CI 或新增豁免。

**契约与专项**。对照 docs/specs/im 下 gateway-relay、auth-tenancy、agents-nodes、agent-work、conversations-messages、task-graphs 及 docs/specs/gateway 下 relay-protocol、service-lifecycle，八处 no spec delta 合理。内部处理器用函数或窄接口对象均能满足相同观察结果。gateway-relay.md 的非 JSON 场景与 gateway.ts:1832、1867 可能存在基线差异，设计已安排同输入对照、独立报告，未据此放宽契约。无数据迁移。五端矩阵覆盖共享实现及 iOS 协议不变的依据。无新增界面、交互、模型内容或工具语义，原型、录屏与 Agent Context 专项不适用。

**product-journey-review 设计模式**。已核对 Runbook 所列测试路径和脚本入口。e2e/helpers.ts:83–85 拉起 IM，e2e/node-rpc-release.test.ts:50–91 使用编译后 Node。scripts/e2e-critical.sh 可选中 tests/e2e/critical_paths 的 IM 重启、创建后重启、批准与拒绝、用量回流，审批同时观察用户 WS、公开历史与文件结果。计划保留同版本独立可查证据，真实进程与受控竞态各有边界。此轮未安装依赖、启动服务、运行测试或触发 CI，运行结论留待实施后独立审查。

**里程碑与用户约束**。M1-gateway 覆盖全部场景，五次领域提交串行修改同一分发点，无与另一单并行改写 Node 或 PA 的安排。设计明确原文件和新增生产文件各以 800 物理行为目标，新增测试各严格少于 400 行，保留原有断言、全量回归及平台检查。以职责完整性和实际调用链核对尺寸，可防止把原大方法平移到杂项模块。按依赖逆序回退可行。

### 历史问题闭环

首轮，无历史 issue 或 Author Resolution。

### Issues

无。

### Recommendations

- R1-R1：在既定回执回归中选取一次权限范围撤回与迟到 sent/read 交错的样例。gateway.ts:1170–1183 允许特定已取消投递补记逐人事实，同时不重新推进已取消的中继。分别对照两处状态即可验证这条分支。

### Author Resolutions

- R1-R1 accepted。已核对基线 gateway.ts:1170–1183。带 agent_receipt 且因 collaboration_scope 取消、未标记 skipped 的投递，迟到 sent/read 仍可单调补记 message_receipts，relay_tasks 则保持 cancelled。将该交错作为 design.md「必验观察和新增保障」第 3 项下的回执样例，实施时对照两处持久结果。未改变首文档、设计、里程碑或验收范围。
