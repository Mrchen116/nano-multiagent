# refactor-1092 设计审查

## Round 1

### Metadata

- reviewer: Codex 独立审查者 /root/design
- target: unit/refactor-1092-node-rpc-policy@850be279b，基线 2e9325081，motivation.md、design.md、M1-policy/
- review_mode: full
- mode_reason: Gate 2 首次审查，独立核对交接 Step 1A 第 2 项与当前生产组装路径。
- started_at: 2026-12-23T00:20:05+09:00
- completed_at: 2026-12-23T00:21:16+09:00
- duration: 71s

### Verdict

Approved — 0 CRITICAL / 0 WARNING

### Coverage 与证据

- **目录与防漏。** 交接稿的 31 项已过时。基线 `packages/product-contracts/src/node-rpc.ts` 的 nodeCommands 有 39 项，NodeCommand 从键推导，setupInput 有 9 个动作。onboarding.ts:79,108 校验动作并发出真正的请求。两张表受目录键及动作联合类型约束，可让缺项在 IM 构建及类型检查失败。现有 `apps/im-server/tsconfig.contracts.json` 包含 src 与 type-tests。M1 的编译反例和双平台行为断言各有作用，保留当前 CI 即可。
- **平台预算。** server.ts:453 装配 Gateway。gateway.ts:121–132,672 按注册的 managed Windows 标记提供平台和当前连接。对照 node-rpc.ts:128–145，设计正确区分配置/角色读取与应用操作、普通控制和 CLI、setup 慢动作与 status/cancel/remove、Work 查询与运行验证，保留四个检查命令沿用共享 inspectionTimeouts 的双参数。单看超时长度不能判断是否下发 deadline_at，M1 两项分别检查。
- **取消与断线。** gateway.ts:273,1777 调用 disconnect、close。node-rpc.ts:143–192,230–247 的配置四项均忽略调用者取消，其中 get 断线结束，其余三项保留等待。仅检查向仍匹配的原连接发送取消。按等待者保留断线决策能取代单独的响应类型清单，也保留检查错误映射。
- **迟到与持久性。** gateway.ts:917 根据 accept 返回值确认。基线 node-rpc.ts:208–223 命中超时配置 ID 却收到 node.agent.role 或 agent.capabilities 时仍可能返回 true。设计先拒绝命中记录的错连接或错类型，匹配时允许重复确认与诊断，保留 10 分钟、1024 条 FIFO、断线与复用清理，符合归档 bugfix-1086。无记录时沿用普通与检查白名单，未知帧及无关联配置仍拒绝。node-rpc-request.ts 在配置请求出错时保留未确认语义，control.ts:601–621 仍按操作 ID 和候选指纹确认结果。迟到诊断无需也不应写入持久状态。
- **架构与契约。** 等待、断线与关联由 IM 持有，帧描述与检查预算沿用 product-contracts 公开接口。无需修改节点、共用导出或其他线程负责的 Inspector、WorkSync。将同策略值复用或逐项内联都能满足约束。合法调用和 `docs/specs/im/agents-nodes.md` 的 ACK 丢失恢复场景保持不变，拒绝冒用 ID 的错帧恢复既定约束，no spec delta 成立。无持久格式变更或一次性迁移。
- **验收安排。** M1-policy 当前仅有占位文件，退出标准在 design.md。独立对照预期、计时边界、错误帧红绿及原有 node-rpc 测试可覆盖实现风险。核实 `tests/e2e/node-rpc-release.test.ts` 在隔离目录和随机端口启动 IM、Node，经过 HTTP 设置读取与实际双向帧，并观察检查取消。该路径与平台模拟证据各自有明确边界。五端矩阵完整，本次没有改变用户旅程、客户端交互、模型可读内容、安装载体或原生宿主，按代码审查收口且不录屏合理。本轮为设计审查，尚无实施或运行验收结论。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1 在 M1 验收时一并运行 `apps/im-server/tests/control.test.ts` 的 lost ACK 恢复与 `apps/im-server/tests/pa-binding-recovery.test.ts` 的 pending PA 恢复。现有 release 线路测试可证明帧交换，另两项可直接核对数据库先 pending、再按回执恢复的结果。

### Author Resolutions

R1-R1 accepted。control.test.ts 与 pa-binding-recovery.test.ts 均含丢失 ACK 后的状态断言，纳入 M1 的持久恢复验证。
