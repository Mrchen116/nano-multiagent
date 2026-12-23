# Gate 2 设计审查

## Round 1

- reviewer target: Codex /root/design，独立审查 7fba5f07d33966ae6379f6f24190eba94fe11df3 的 motivation.md 与 design.md
- review_mode: full
- mode_reason: 首轮，全量核对两端实际组装、权限边界与验收方法
- started_at: 2026-12-24T01:19:47+09:00
- completed_at: 2026-12-24T01:20:24+09:00
- duration: 37s

### Verdict

Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- IM 的 work.ts:147 构造 WorkRecords，work-records.ts:1741–1751 将 WorkSummaries.timeline 的结果转成分页响应。work-summaries.ts:82–103 依赖同助手、同节点、主会话和 runtime_switch 退役链，显式索引和稳定排序可原样保留。分别选出子父字段足以让维护行使用共享判断，不改变主行字段省略规则。
- 节点的 inbox.ts:138 组装 NodeWorkStore，local-node-service.ts:129 和 node-command-handlers.ts:283–286 使用其 query。node-work-store.ts:695–711 的左连接需要保留父存在性判断，缺父与两份已知记录都缺字段有不同含义。1102–1110 的递归与翻页仍归存储负责。local-work-projection.ts:589 的主会话判断不适用这条历史规则。
- gateway.ts:124 组装 TrajectoryObservers。trajectory.ts:67–93、217–230 确认 prepare 和 authorizeLocal 共用检查，维护子会话必须先验证当前节点、同助手同节点的 global_main 父会话。共享函数仅解析已确认的历史字段，不能替代查看资格、删除、绑定、未同步和普通会话判断。原始 runtime 与显示名足以保留 409，缺父仍是 404。
- product-contracts 的 im-work-http.ts:27、44 已有逐行与主会话可选布尔契约。复用字段并单处解析优先级能覆盖历史双向切换、未知值和旧 DSH；配置选择逻辑不能判断历史。公共包无 SQL、身份或平台依赖。按任务限定，800 行约束适用于本次规则主体及新增生产文件，既有 work-records.ts（1801 行）、node-work-store.ts（1194 行）只接入规则，避免无关拆分。
- 对照 docs/specs/im/agent-work.md:79–110，未改变现有 Scenario、客户端、用户旅程、模型可见内容或发行载体。无 delta、迁移、原型或录屏需要。M1 单组无并行冲突。共享向量配合 Runbook 的 IM 和本地服务实测，能对照列表与两种授权、跨节点和助手隔离、退役、分页及未同步分支。实施后仍需独立代码审查，本轮未编译或执行验收。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

无。
