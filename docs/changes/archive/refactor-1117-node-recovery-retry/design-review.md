# Node 就绪恢复的有界重试设计审查

## Round 1

### Metadata

- reviewer: Codex 独立审查者 `/root/retry_design`
- target: `d00ba51cd5eeb6d4c8f559fd7d39f153b9363de0` 的 motivation.md、design.md，基线 `97cd4ebba71332a0f9a84a79bfc1a3363100c160`
- review_mode: full
- mode_reason: Gate 2 首轮，覆盖全部需求、设计决定、生产入口与验收安排。
- started_at: 2026-12-23T13:03:10+09:00
- completed_at: 2026-12-23T13:04:30+09:00
- duration: 0:01:20

### Verdict

Approved

0 CRITICAL / 0 WARNING

### Coverage 与证据

受审差异仅两份文档和 M1 目录占位。本轮针对方案核实基线源码与测试可观察点，未执行实现、测试、服务或 CI。

**生产入口和所有权。** `apps/node/src/cli.ts:215` 加载 main，`main.ts:233–261,409–422,638–655` 在启动 Relay 前接好两个对象。对照 `relay-session.ts:126–212,295–297` 和 `runtime-recovery.ts:123–159,196–202`，两处均由业务失败后排一次不保活的等待，从 1 秒倍增到 30 秒，无总次数预算。设计按注册或键的代次独占实例，在调用回调前释放槽位，才能兼顾失败后再排、重复安排不推进和成功后静默。复用 event-plugin-host 的崩溃重启表或 platform-io 的有限重试会引入不同的终止条件。保留业务层和原集合，收拢仅有的相同等待、取消逻辑，职责与复杂度合适。

**连线、换代与上传。** 注册首轮直接 await，注册对象和 ready、stopping 一起判定有效性。预热分区还要核对运行时代次。对照 `agent-deletion.ts:114–143`，无待删时可先放开 Work 再等其余迁移，有待删时要等相关目标处理并复核 current。保留 initialized 可以避免仅 connected(true) 失败后重复打开 Work。旧在途失败必须由原闭包复核 current，取消计时器无法单独保证此项。非 LAN 短断允许已开启的 HTTP 继续，进度另受 ready 约束，见 `relay-session.ts:128–141,257–278`。设计保留这些区别。

**助手、更新与停机。** `runtime-hosts.ts:250–257,413–429` 的普通分区、CLI 分区和模型依赖分别使用分区与注册组合或进程实例判据。`runtime-recovery.ts:132–186` 对同键同代的已完成项也去重，按助手和分区独立恢复。保留微任务首轮、执行前及失败后与 Map 项比对、更新期间挂起和解除时续跑，可防止重复准入或丢掉退避进度。`main.ts:86–90,511–531,672–735` 确认更新解除另有全局恢复，停机先置 stopping 再取消两类等待，关库前 settle 已准入任务。设计未扩大更新屏障或提前放弃在途恢复。

**授权与投递。** `packages/channels/src/index.ts:198–217,270–290,342–364` 保留握手、撤权终止、未确认投递结算和带抖动的网络重连。`packages/personal-assistant/src/work-sync.ts:18–28,94–109,195–228,255–336,387–430` 另管连续 ACK、暂停、范围拒绝宽限和单条确认。现有 work-sync 和 web-relay 套件分别覆盖短暂与持续 403、畸形行与健康同批记录、撤权及未知结果不重放。调度器没有错误分类权，不改变桥、诊断、监督器或其他包。

**契约与验收。** 对照 gateway/service-lifecycle 的注册门禁和断线恢复、gateway/relay-protocol 的终态回执、im/gateway-relay 的幂等重传与 im/agent-work 的记录语义，维持 no spec delta 合理。更换内部调度实现只要保持这些行为仍符合契约。五端矩阵与实际改动一致，无模型可读状态、客户端交互、交付载体或迁移变化，无需原型、录屏和 Agent Context 专项。

M1 同步切换两处并可整体回退，无平行写入冲突。计划通过假钟驱动两处真实回调并用超限、无法续排、旧代次干扰等反例校验断言。独立代码及产品旅程审查可对照两类原件。其一是 `test_gateway_im_resilience_critical_path.py` 经 `scripts/e2e-resilience.sh` 观察同一节点进程跨 IM 重启恢复、先开节点后开 IM 上线。其二是 `test_orphan_receipt_recovery_critical_path.py` 从真实聊天入口检查两次重启后的恢复索引、投递记录和消息 ID。前者仅证明上线，后者验证持久回执收敛，精确的退避时序仍需回调反例。保留原件供独立核查，沿用适用 CI、契约检查和文件规模限制。#906 的 14 项旧失败按原记录独立列出，不计作通过。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1 可在旧注册异步失败的反例中让新注册已排好自己的首次重试，再释放旧失败。观察新注册仍按原期限只执行一次，并检查 Work 开启次数，能同时识别误取消和误复用新实例。

### Author Resolutions

- R1-R1 accepted。旧注册仍在 await runtime.start 时，新注册可能已安排重试。将新等待置于时间轴中间再释放旧失败，分别观察计时器、实际 start 及 Work 开启次数。属于 M1 既有换代测试范围。
- 作者核对未发现实质异议。受审首文档、设计与骨架均未变。
