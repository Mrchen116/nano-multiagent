# refactor-1092 节点 RPC 策略与关联保护

> 对齐: motivation.md v1

## Changelog

## 现状分析

### 涉及范围

apps/im-server/src/node-rpc.ts 管理发帧、等待与连接，gateway.ts 在 accept 成功后确认回包。onboarding.ts 校验 setup 动作再发请求。只有前者及同目录策略文件和对应测试需要变动。

### 既有约束

IM 仅依赖 product-contracts 公共出口。保留 NodeRequest、配置恢复、Node 处理器和所有合法帧。未等待的普通/检查回包沿用已知类型吸收，不把它们当成仍有等待者的结果。

### 可复用能力

从 nodeCommands 派生 NodeCommand、responseType 与 inspection 标记，NodeInput<'node.setup.request'>['action'] 提供动作集合。保留 inspectionTimeouts 两参数、原超时常量导出、decodeNodeResult 与配置缓存，沿用现有 Vitest 与 tsc 门禁。

### 相关历史

bugfix-1086 记录 Windows 读取失败与迟到处理。当前超时记录匹配失败还可能落入普通回包集合，需与未命中记录分开。

## 架构总览

将分散的命令集合与嵌套判断换为 IM 内一张按命令索引的全表，setup 项持有按动作索引的全表。两表使用 satisfies Record，复用相同的完整策略值。每项明确 POSIX、Windows 毫秒预算、截止字段模式、迟到处理、是否响应取消与断开行为。禁止缺项默认值。

## 关键决策

- **分别表达超时与截止字段。** 默认类 10s 无截止，角色读取、配置读取及配置状态 10/60s 仅 Windows 携带。创建、应用、重启、重连 45/60s，签名和 CLI 探测 60s，运行验证 40s，控制更新和 ACP 删除 15s，Work 查询 5s，四种检查复用共享预算，以上均带截止。setup 在 Windows 全部 60s 带截止，POSIX status/cancel/remove 10s 无截止，refresh_cli 60s，discover/login/save/verify_save/confirm_save 30s，后两组带截止。
- **分开取消与断开。** 四种配置忽略调用者取消，断开后仅创建、应用、操作状态保留等待。其他请求可取消且断开即离线。仅检查在原连接仍有效时下发取消，保留错误映射。
- **有记录时先校验。** pending 优先，只有连接及类型均匹配才能交付结果。四种配置只在原连接仍有效时登记超时，保留 10 分钟、1024 条 FIFO、断开/复用/关闭清理。超时记录命中时错连接或错类型立即拒绝，匹配才重复确认并诊断，绝不回写操作。没有记录时只按策略派生的普通和检查类型吸收，未知帧和无关联配置拒绝。

## 接口与数据流

request 读取策略和对应平台预算，统一决定计时器与 deadline_at，在 waiter 保留断开决策。accept 和 disconnect 依据上述规则处理。无需改变配置回执持有者、传输协议或服务调用签名。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 无 HTTP 或界面变化，回归设置接口 |
| Desktop (macOS) | platform-exempt | 无宿主变化，验证 POSIX 请求 |
| Desktop (Windows) | platform-exempt | 无宿主变化，模拟 Windows 全表与 45 秒读取 |
| iOS | platform-exempt | 无原生消费字段变化，检查生成契约 |
| Node (macOS / Windows / Linux) | shared | 复用现有帧和检查预算，两种平台策略及本机真实连接回归 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| IM RPC | 全覆盖是否强制，预算、取消、断开、回执是否保真 | change-code-review 实施后独立验收 | 基线与最终 diff、类型反例、计时与错帧测试、真实 IM 与 Node 线路日志，见 Runbook |

无新增跨进程旅程、可见交互、模型上下文、随包技能或安装载体变化，无关键旅程录屏。

## 契约层增量 (delta-spec)

IM docs/specs/im/agents-nodes.md 与 Gateway 均 no spec delta，合法调用的等待、能力检查与持久恢复不变。错误类型不能冒用超时配置请求，恢复既定关联约束。

## 风险与回退

最大风险是混淆相同预算下的不同断开与截止策略。用独立预算和行为断言防漂移。异常时回退实现提交。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。使用锁定依赖和仓库支持的 Node，pnpm -r --if-present build 后运行 pnpm exec vitest run apps/im-server/tests/node-rpc*.test.ts apps/im-server/tests/e2e/node-rpc-release.test.ts，后者在临时目录和动态回环端口启停实际 IM 与 Node。对照原始日志和源码复核，不需要生产凭据或外部模型。平台标记模拟仅证明服务端决策。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-policy | 收口命令与动作策略 | 无 | 1 | apps/im-server/src/node-rpc* 及其测试 | [reviewer] 慢节点读取、设置预算、断开取消、迟到与持久恢复保持不变，错帧拒绝。[worker] 遍历目录和动作，Windows ≥ POSIX，实测超时前后、截止字段与迟到接收，缺项编译失败、错误类型红绿、线路回归、生成契约与库存检查通过。 |
