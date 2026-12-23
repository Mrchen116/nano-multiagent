# feat-1118 设计审查

## Round 1

- reviewer: Codex /root/hd_design，独立 change-design-reviewer
- target: c0c7debce 的 spec.md、design.md、M1 骨架，对照 ccb5c8d88。两版差异仅本单元三个文件。
- review_mode: full
- mode_reason: 首轮核实 S1–S5、跨进程边界、契约增量和实际验收安排。
- started_at: 2026-12-23T13:19:01+09:00
- completed_at: 2026-12-23T13:20:45+09:00
- duration: 104s

### Verdict

Issues Found · 0 CRITICAL / 3 WARNING。需修订后复审。只审方案，未运行产品或判定实现通过。

### Coverage

- S1。apps/node/src/main.ts:638–653 在启动 Relay 前开放本机桥。packages/channels/src/index.ts:200–213、342–361 区分升级、撤销与重连。apps/node/src/relay-session.ts:126–211 另有本次注册恢复，适合按 registration 判断迟到结果并保留原调度。src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts:590–642、895–911 的连续策略拒绝与普通限速同走 cooldown，原因可在此标识，沿用 connection-notice.tsx 的恢复入口和离线优先级。与 docs/specs/im/desktop-client.md:142–143 短暂闪断静默兼容。
- S2。docs/specs/gateway/service-lifecycle.md:163 与 apps/node/src/local-admin.ts:964–980 区分活进程冲突和陈旧状态，保持只读检查、不对其他配置发信号。旧提示清除见 R1-W3。
- S3。packages/personal-assistant/src/work-sync.ts:69–135 独占暂停、重试与删除代次，signal 不解除暂停。inbox.ts:93、363、1850 的持久隔离账本支持只取计数。独立显示历史隔离与当前同步符合 docs/specs/im/gateway-relay.md 的重连投递约束，不触碰确认、退避或重放。
- S4。apps/node/src/capability-requests.ts:86–181、185–228 的读取与预览有最终结果、取消和驻留回退。agent-configuration-service.ts:326–395 的准备校验另有 InspectionError 与 RPC diagnostic_code。只按白名单记录各自最终结果，区分电脑默认、有效助手和操作，不把普通 agent_busy 当检查繁忙。原设置页适合用户主动重试。
- S5。apps/desktop/src/host_server/identity.rs:149–200、node_admin.rs:49–98 对本地会话、缓存成员状态、无会话 Bearer 回退和前后 epoch 已有约束。apps/node/src/local-admin.ts:945–1018 在完整检查前验证归属和进程出生时间。local-node-service.ts:73–83 与 packages/product-contracts/src/desktop-local-wire.ts:213–243 支持独立管理请求，避免扩大 ping。复用既有鉴权、设置页和提示即可，不需要新服务或模型上下文。
- 五端与 M1。Web 共享用户流，iOS 无原生和 IM 协议增量，Node 跨平台共享，桌面共用前端及本机协议。macOS 原生旅程与 Windows wire 证据须区分。单 M1 串起结构化状态、只读桥、展示和验收，无需拆分或迁移。设计选了独立代码、产品旅程与前端体验审查，内联状态和现有入口足以说明交互，无额外原型决定。验收前置见 R1-W2。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-W1** · design.md:54–56。只列归并目标，缺 docs/specs/CONTRIBUTING.md 要求的镜像增量 specs/im/desktop-client.md。请补实际 Requirement/Scenario，明确十秒门槛和确定性提示、恢复动作及失效范围、离线权限和诊断缺失。保留已有闪断静默与冲突保护。允许不同内部实现，避免将具体 SQL、桥方法或刷新组件写成长青保证。否则归档时无法核对哪些用户保证进入 current。
- **R1-W2** · design.md:37–52、62–70。现有 Runbook 未说明隔离账号和权限的可用来源、构建与启动、健康检查、驱动同版原生窗口和停止回收的方法。缺明确的录屏场景与视口。按 docs/development/frontend-experience.md「实施验收前置」给可执行命令或现有脚本，选一条明确的真故障及恢复路径，标明故障前、故障中、操作后对照与其余场景的补充证据。指出 Windows 检查实际覆盖的新协议路径，涉及原生 IPC 的平台按 change-workflow.md:59–60 对齐声明。仅有 wire 作业名无法判明新请求是否真正往返，亦不能替代 macOS 交互。
- **R1-W3** · design.md:27–35 与 S2。当前 src/IM/frontend/src/desktop/desktop-local-computer-card.tsx:164–194、459–473 同时依赖完整 inspect、宿主 contextError 与手动启动失败。重新读取 inspect 后旧配置进程即使已退出，当前节点仍停止时，旧 context 或 409 仍可显示冲突。请决定同一身份下主动复查成功、明确无冲突时怎样淘汰旧冲突及迟到结果，保留首次仅有监督错误的提醒和复查失败时的保护。覆盖“旧配置退出，当前节点尚未启动”的反例，保留现有 desktop-local-computer-card.test.tsx:77 起的三路来源断言。

### Recommendations

- R1-R1。复核缓存时同时检查 desktop-local-computer-card.tsx:154、279，features/settings/nodes/nodes-page.tsx:37 与 desktop/use-desktop-updater.ts:113 的共享 query key。生命周期响应缺省诊断时，旧快照不能由对象合并重新出现。

### Author Resolutions

- R1-W1 增加 specs/im/desktop-client.md 三个场景。
- R1-W2 补充隔离启动、驱动、观察、回收、窗口、录屏和真实 Windows 管道验证。
- R1-W3 明确复查成功时清除旧监督与手动冲突，复查失败保留，拒绝迟到数据。
- R1-R1 采纳，检查完整读与生命周期结果合并、身份切换。

## Round 2

- reviewer: Codex /root/hd_design，独立 change-design-reviewer
- target: 8c3a58212，按 c0c7debce..8c3a58212 对照修订及 Author Resolutions。
- review_mode: delta
- mode_reason: 新增镜像契约、冲突复查判定及跨平台验收投影，核对这些决定与旧保护的交互。
- retained_from: Round 1。首文档、业务源、原鉴权与只读桥设计、M1 边界未改。
- started_at: 2026-12-23T13:21:31+09:00
- completed_at: 2026-12-23T13:21:57+09:00
- duration: 26s

### Verdict

Approved · 0 CRITICAL / 0 WARNING。仅为 Gate 2 设计通过，尚无产品实测结论。

### Coverage 与历史问题闭环

- R1-W1 · closed。作者新增 specs/im/desktop-client.md。三个 ADDED 场景覆盖 S1–S5，区分持续十秒与确定性错误、历史隔离和正在失败的操作，限定只读与失效范围。可换用等效的状态聚合方法，现有失联静默、生命周期与离线操作规则继续生效。
- R1-W2 · closed。作者补全隔离入口和真实断连恢复路径。apps/im-server/src/main.ts:70–82 支持临时库初始化，apps/desktop/src/config.rs:34–69 支持指定根、构建、回环服务与停止。packages/product-contracts/src/im-chat-http.ts:382 的两条 WS 路径允许代理单独切断节点，窗口可对照正常、超过门槛并刷新、操作、恢复。录屏、双语视口和补充用例已划分。现场补充说明将 IM 和代理限制出站，桌面使用独立环境、HOME 和根目录，保留进程出生校验所需的 ps，以实际套接字核实回环。Windows 修订为 native-sync，.github/workflows/ci.yml:478–491 确认现有作业会运行计划新增管道往返和身份拒绝的测试文件。该项待实施取证，不推断 WebView2 画面已验证。
- R1-W3 · closed。作者在关键决策补充同一上下文主动复查的成功条件。旧进程退出、当前仍停机时，完整读确认冲突解除即可淘汰旧监督错误和启动 409。保留首报与读取失败的保护，区分旧请求与新冲突，未引入代为启停。
- R1-R1 · accepted。作者将多处读取和变更响应合并纳入身份切换检查，沿用 Round 1 标注的缓存位置执行验证。

### Issues

无。

### Recommendations

无新增。
