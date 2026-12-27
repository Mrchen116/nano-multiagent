# 桌面通知拆分设计审查

## Round 1

- reviewer: 独立 Codex 子代理 /root/design
- target: bf6821fbe33c1fd4907128effca1164832d151f8 的 motivation.md 与 design.md，基线 a9c3dffe02d5506c811586d23cefcb83a5324e25
- review_mode: full
- mode_reason: 首轮审查，覆盖全部决策及唯一里程碑。
- started_at: 2026-12-24T01:29:55+09:00
- completed_at: 2026-12-24T01:30:25+09:00
- duration: 30s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- 现状与契约。lib.rs:13 暴露 notifications，host_server.rs:373、393、495、514 分别清理、初始化、安装 macOS 委托并启动守护任务，tray.rs:521 实现真实桥。保留原有公开路径及具名导出能覆盖宿主、代理及外部消费者。desktop-client.md:117–130、416 的提醒、观察、角标与入群场景均未改动。可将回执解析放在未读模块或保留在事件处理处，两种实现均能满足原契约，no spec delta 成立。
- 架构。notifications.rs:1330、1397、1515 的生命周期、同步和读取循环共享 tracker、切换取消及断线状态。根模块保留这些入口和 WebSocket 所有权，符合 transport-owners.ts:7，也为 #920 留下原有接点。分类只负责识别和目标路由，未读由会话状态维护，凭据与分页读取复用既有 HTTP 能力。根文件原 1330–1985 行约 656 行，拆出桥、分类、平台、测试后可满足 800 行，无需额外运行时。
- 双端等价。notifications.rs:1180–1210 在平台分派前保护隔离路径及校验会话，host_server/sessions.rs:410 和 host_control.rs:48 已负责当前身份和链接解析。沿用这些检查和原生载荷即可保持冷启动、热点击与跨账号隔离。委托、Toast 身份注册与清理按平台隔离，测试可见扫描和 XML 辅助逻辑仍可跨端运行。
- M1 仅改通知模块，无并行写冲突。逐函数与测试清单对照、源码合同及大小门禁覆盖结构变化。需留意 notifications.rs:2476 黄金向量相对路径和 2438 回执测试归属。CI 的 ci.yml:425、510 在 macOS 和 Windows 运行完整 Rust 套件，可覆盖过滤 notifications:: 时未运行的 host_server/tests/session_lifecycle.rs。此处仅核验验证计划，未编译或执行测试。
- 单组件内部搬迁，交互、模型输入、交付载体与跨组件协议均不变。独立代码审查及双端 CI 与风险相称，无原型、录屏或部署迁移需求。

### 历史问题闭环

首次审查，无历史问题。

### Issues

无。

### Recommendations

无。

### Author Resolutions

同意审查结论，未发现需修订项。
