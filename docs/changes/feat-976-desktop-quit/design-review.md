# Desktop 退出设计审查

## Round 1

### Metadata
- reviewer target 为独立 reviewer /root/design，feat-976-desktop-quit，5b53f1c03
- review_mode 为 full，mode_reason 为首次 Gate 2，核查全量方案与 M1
- started_at 2026-12-14T16:13:55+09:00，completed_at 2026-12-14T16:14:51+09:00，duration 56s

### Verdict
Issues Found，1 CRITICAL / 2 WARNING

### Coverage 与证据
- 客户端入口见 lib.rs:674–695、tray.rs:109–129、870，现有退出只限制历史和认证，local_im.rs:1349 与 local_node.rs:733 以下另行串行清理。单次进入、隐藏、独立计时和认证完成后再停 Solo 合理。关窗保留、显式退出、系统关机需分别观察。
- Desktop 管理团队目录和宿主生命周期，Node lifecycle.ts:577、628 管理锁与进程身份。并发分目录、共享截止、复核归属、保留手停偏好与现有分工相符。十秒上限含最后清理，100ms、1–2s 和忙时 5s 应各自取证。
- main.ts:2102–2138 当前先串行清理多项，runtime.shutdown 之后才 relay.stop。优先关入口、尽早通过已有 client.ts:191 和 index.ts:1949 取消并 flush 方向可行，避免另建执行循环。
- delta 锚定 desktop-client.md:68 正确，插入场景保留现有条款，须同时满足第 317 行无孤儿进程。单 M1 无并行冲突，无迁移或新增视觉方案。product-journey-review 计划包含真实隔离桌面产物和重启观察，Windows 实机缺口应单列，节点模拟不能代替实机。本轮只审设计。

### 历史问题闭环
首次审查，无历史问题。

### Issues
- R1-C1，design.md 接口与数据流第一项。lifecycle.ts:744–765 启动 detached 子进程后 unref，再等状态。若此时退出，stop 取不到 state，原 CLI 发现取消后返回或被限时结束，子进程仍可能稍后上线。请明确发布前的取消责任与发布后 stop 的交接，覆盖状态延迟发布时退出及退出后无迟到进程，含 Windows supervisor 所有权。
- R1-W1，delta-spec.md 由用户继续与 design.md 复用恢复语义有歧义。gateway/global-agent.md:322–327 规定进程中断的可续会话自动恢复，interrupted-work.ts:75–91 只识别 interrupted 并要求先核实外部动作。请明确取消后如何区分进程中断与用户主动停止、自动与手动继续的适用范围，验收已完成副作用不重复。若修改模型可见通知或状态，需选 agent-context-review。
- R1-W2，design.md Runbook 未安排可见退出响应录屏。按 docs/development/journey-recording.md 同一隔离现场安排短对照，记录退出操作、窗口响应和重开恢复，日志另证硬时限。

### Author Resolutions
- R1-C1 accepted，补充启动句柄与 Windows Job 交接。
- R1-W1 accepted，校正 delta 与原恢复契约。
- R1-W2 accepted，补充短录屏计划。均见设计末节。

## Round 2

### Metadata
- reviewer target 为独立 reviewer /root/design，feat-976-desktop-quit，f55088056
- review_mode 为 delta，mode_reason 为补充发布前回收责任及恢复、录屏判据，原接口与 M1 不变
- started_at 2026-12-14T16:18:36+09:00，completed_at 2026-12-14T16:18:56+09:00，duration 20s

### Verdict
Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据
retained_from: Round 1。核对 f55088056，仅调整 design.md 末节、delta-spec.md 恢复规则并写入 R1 报告。前述托盘入口、退出预算、组件职责、分组和里程碑仍适用。以下检查修订及相关验收，尚未实测。

### 历史问题闭环
- R1-C1 closed。Author Resolution accepted。交接与验证细节明确发布前 CLI 持有直接子进程句柄并负责取消，发布后按身份复核，Windows 复用 DesktopGatewayHost.cs:506–547 的 Job 归属和回收。延迟发布及退出后再次采样覆盖原竞态。
- R1-W1 closed。Author Resolution accepted。delta 与设计均保留 Global 原权限自动续办、核实未知结果和用户继续，排除用户主动停止，重启核对实际执行次数。无模型通知变化。
- R1-W2 closed。Author Resolution accepted。补充同场关窗、重开、退出响应短录屏，独立日志计时。

### Issues
无。
