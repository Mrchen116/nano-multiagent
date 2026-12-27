# Windows 运行时测试设计独立审查

## Round 1

### Metadata

- reviewer: Codex /root/design1106，独立于作者
- target: 6be02456043558482ab9f4c64d8ca2bf93c8f7f7 的 incident.md、design.md 和 M1，基线 720d2fcb8
- review_mode: full
- mode_reason: 首轮完整核对六文件八项失败、生产接线、用户边界与验证方案。
- started_at: 2026-12-23T03:36:51+09:00
- completed_at: 2026-12-23T03:38:11+09:00
- duration: 0:01:20

### Verdict

Approved

0 CRITICAL / 0 WARNING

### Coverage 与证据

- 对账 51091637783、51112347408 的 common.tsv、new.tsv 与 51132986561 的 all-tests.tsv、all-failures.tsv。六文件 19 通过、8 失败，其中 6 项连续出现，另 2 项自第二轮出现。组合日志 1.txt:1475–1503、2.txt:1063–1097、3.txt:1203、4.txt:1205–1218、6.txt:4732 与 incident 一致。旧 owner SIGKILL 三项在本轮已过，完整文件复跑仍覆盖它们。
- 常驻与 SWR。apps/node/src/main.ts:94–97、305、1010–1024 组装真实目录、认证与检查。capability-requests.ts:116–162 的 mkdir 先于定时器，探针调用紧随计时器，等到探针再推进能定位真正起点。configuration-rpc.ts:114–121 的 residentMs 在 POSIX 为 15 秒、Windows 为 30 秒。届满前后分验并保留禁止回退，可检出过早和过晚响应。worker-models.ts:1255–1319 有独立的 60 秒 TTL、单飞、代次校验、落盘和状态通知。恢复实钟再独立复跑两项 SWR 并保留 100 ms 约束，可验证假时钟影响假设。
- 路径与工具。4.txt 显示凭据相同，差异在同一临时目录的长短路径。双方 realpath 仍能拒绝指向不同目录的同名路径，三次插件记录的凭据和缺失值须完整保留。packages/dsh-integration/src/index.ts:818、1020 取实际会话能力与候选目录。锁定的 dsh-base 0.2.2-rc.5 的 cordis.patch.yml:249–257、281–287 分平台启用 pwsh 或 bash，负断言、并发后完整集合、授权与相反工具缺席共同约束 live 隔离。#894 对应分支未修改本文件。
- 时限。providers.test.ts:113 起以回环 HTTP 接收四次真实请求并读终态，保留各次参数、终态和原 20 秒操作上限。configuration-inspector.ts:81–86、679–698 对自定义阻塞 profilePatch 直接启动 worker 计时。独立准备的只可为无关冷启动，不能预先启动阻塞检查或把首次检查的启动移出计时。设计保留进入标记、5 秒限制、6.5 秒内失败、释放目录和槽位、再次独立读与原 PID 存活，受原 15 秒操作保护。现有日志无法归因两项外层超时，按阶段取证后才可决定调整。
- Relay。apps/node/src/main.ts:783 与 packages/channels/src/index.ts:321–341 使用真实连接和心跳，im-chat-frames.ts:136 要求 ACK 有 node_id。2.txt:1072–1076 记录 B 未接受、RPC 未完成及心跳失败，补 ACK 只能解决夹具协议缺口。保留 50 个注册目标和冷恢复历史，A 阻塞期间 B 必须在 30 秒内进入模型并有回执，子会话不得读取，释放后核对恢复来源及读取次数。若 B 依然受阻，按设计保持 active 并另报，不能预先恢复 B 或缩减并发证明。
- 架构与契约。以上信号和合成响应归测试夹具，复用公开 RuntimeClient、PA、Channels 和同包实现即可，不需要生产测试开关或新共享接口。gateway/agent-capabilities.md:1286–1319、global-agent.md、relay-protocol.md 现行行为未改，无 delta、迁移、生成协议变化。仅维护测试，不新增工具语义、模型输入、跨端旅程或交付载体，五端矩阵与 change-code-review 独立复核适用，无原型或录屏需求。
- M1 单组覆盖全部指定文件。按设计保留原始失败、错误拒绝反例、本机与 Windows 全文件分母、运行 SHA 及测试 blob 对照，核对适用门禁与临时工作流删除。取证限独占分支、隔离目录和回环业务服务，不改现有 CI、不重跑六片。当前结论仅适用于设计，定向通过也不能推断整仓并行通过。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

R1-R1　Relay 阶段日志可并列记录同一输入下有无 A 阻塞时 B 的 RPC 开始、完成和模型标记时间，便于分辨公共初始化开销与跨根等待。
