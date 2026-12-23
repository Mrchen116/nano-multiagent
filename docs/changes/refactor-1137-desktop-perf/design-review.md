# 桌面基准独立设计审查

## Round 1

### Metadata

- reviewer: Codex /root/design
- target: refactor-1137-desktop-perf @ 4cb4d2a0d，motivation、design 与 M1/.gitkeep
- review_mode: full
- mode_reason: 首轮独立 Gate 2，覆盖全部决定和证据安排
- started_at: 2026-12-24T01:13:29+09:00
- completed_at: 2026-12-24T01:14:16+09:00
- duration: 47s

### Verdict

Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- 实际宿主 apps/desktop/src/lib.rs:709–777 在分派 headless 前按解析后的路径处理实例锁和 stop，并以 NoopUiBridge 启动宿主。config.rs:416–428 的隔离分支单独分配桌面、Nano、自启动且关闭旧连接发现。设计用独立目录、白名单环境、随包运行时、同根退出重启，适合测服务可用，不覆盖首窗。
- tests/integration/windows-e2e-smoke.mjs:24–195 持有就绪、刷新、节点、角色、绑定五字段、历史和回合 SQL。共享会话负责这些业务断言，旧入口保留开发和安装模式、预算、故障恢复及 nightly。windows/probes.mjs:24–63、87 起已有鉴权 pong、WS 与按随机输入驱动 inbox 和 send_message 的本地桩，可原地扩展收帧时间。手动入口只负责编排与报告，避免维护两套桌面流程。
- 两段各三轮覆盖首次与连续、原用户重开、历史和唯一性。单调计时分开 WS、历史读回与回合完成，能区分传输、持久化可见和下轮可发。保留条件、来源、失败与部分样本，脱敏回收和同机比较符合约束。手动执行无需调整工作流或引入跨机器阈值。
- docs/specs/im/desktop-client.md 产品行为不变，无 delta、一次性迁移、模型语义或视觉改动，无需原型与录屏。M1 串行无并行冲突。按 product-journey-review 设计模式核对，要求由独立 reviewer 读取指定 Mac CI 包的真实 CLI 六轮原始结果与控制台，另验失败和旧入口合同。桩只替代外部推理。Windows 实测由负责人安排，本轮不据 Mac 推断 Windows 结果。

### 历史问题闭环与 Issues

首次审查，无历史项，无阻断问题。

### Recommendations

- R1-R1 原验收记录第 23 行综合候选连续四次为 0.627–0.641 秒，建议修正 motivation 下界并注明旧首启含解包，避免与新样本直接混比。
- R1-R2 scripts/ci_change_scope.py:931 以 tests/integration/windows 前缀选择 Windows smoke。共享会话沿用该目录可保持后续单独修改时的覆盖，手动 CLI 可独立放置。

### Author Resolutions

R1-R1 accepted，按原表更正历史数字并注明解包。R1-R2 accepted，共享会话放入 windows/。补列五端矩阵，仅重述既有验证范围，设计与验收未变，retained R1。

### Author Resolutions 补充

实施审查 W1 accepted，Windows 计划任务不受隔离目录完整约束，增加一次性 Windows Sandbox 前置与普通账号拒绝。请求复核影响。
