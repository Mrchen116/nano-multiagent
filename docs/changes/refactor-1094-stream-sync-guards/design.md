# refactor-1094 实时流与检查预算的类型约束

对齐 motivation.md v1

## Changelog

## 现状分析

### 涉及范围

gateway.ts 用户 socket 与 server.ts 定期校验发出关闭码。Web user-stream-runtime.ts 和 Swift UserStream.swift 消费。apps/node/src/main.ts 实例化 packages/personal-assistant/src/work-sync.ts，服务是 IM work-sync.ts → work.ts → work-records.ts。配置检查的冷启动、常驻复用都在 configuration-inspector.ts。

### 既有约束

保持 product-contracts 为跨包协议来源。用户流和节点连接、轨迹观察是不同协议。只改用户流和共用写缓冲的等值关闭码。桌面原生 notifications.rs 是另一个消费者，核对既有分支，不改本单授权范围外的 Rust 宿主。

### 可复用能力

复用 generate-client-contracts.ts 生成 Swift 枚举，保留现有客户端状态机、确认游标、二分、重试和子进程清理。无新运行时或超时框架。

### 相关历史

#869 仅对 403 scope_not_allowed 宽限后缩批隔离；#877 修复 Web 连续 1008；#879 初始化阶段无进度。当前均已修复，缺少编译期约束。

## 架构总览

共享线协议值，动作由消费者持有。Inspector 阶段与预算在 integration 内部绑定。

## 关键决策

- **区分已知和未知。** USER_STREAM_CLOSE_CODES 覆盖用户流发出的 1001、1003、1008、1009、1013、4009，保留旧 4009 出口。Web 用穷尽表或 switch，Swift 生成 Int 枚举并无 default 穷尽 switch。未知值沿用普通失败。Swift 的 1008 保留原错误，HTTP 429/503、取消优先。Web 保留 ready、健康连接重置、1008 递增、1013 冷却、4009 前后台处理。
- **按状态和 detail 联合判定。** product-contracts 定义 WorkSync 已知 HTTP 错误及状态并派生 WorkSyncErrorCode，约束 IM 同步路由、事件解码与记录追加的显式错误发出点。PA 用穷尽策略替代三个 Set。400 invalid_event/invalid_scope 可缩批且单条可隔离，invalid_sequence/invalid_arguments 只缩批。仅 403 scope_not_allowed 宽限后确认隔离。保留其他错误和错配状态的原始 detail，按原 400/409/413 暂停，其余退避，保留 Retry-After。局部错误和通用 HTTP 框架错误不冒充已知协议。
- **阶段决定超时。** InspectionPhase 判别联合与穷尽映射约束阶段参数、截止时间及可选原因，调用者不能传任意 reason。受管恢复与启动可按进度刷新静默预算且不越启动上限，initialize 仅用启动上限，catalog/preview 用执行预算，owner plugin 只缩短。非受管从开始共享 worker 总预算，resident 独立预算，所有路径保留更早请求截止及原有相等边界。保持日志 stage 和清理行为。

## 接口与数据流

网关关闭 → Web/Swift 分类 → 原重连路径。上传失败 → SyncError 保留外部输入 → 精确分类 → 原批次或分片处理。检查器阶段切换 → 一次计算截止与原因 → 定时器及同步到期检查读取同一结果。

## 五端对齐矩阵

| 平台 | 处置方式 | 影响与验证投影 |
|---|---|---|
| Web | native-sync | 用户流运行时关闭矩阵和退避测试 |
| Desktop (macOS) | shared | WebView 共用 Web 测试；宿主独立通知连接原码值不变 |
| Desktop (Windows) | shared | 同一 WebView；宿主通知不变，不宣称实机 |
| iOS | native-sync | 生成 Swift 枚举、原生分类与连接测试 |
| Node (macOS / Windows / Linux) | shared | PA 同步和 integration 预算共用实现，实跑同步、子进程与 Windows 预算用例 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 分类与不变性 | 新增项漏分支能否逃逸，现有行为是否保留 | change-code-review 实施后 | 对照首文档、生产调用链、隔离反例诊断、真实 WS 和同步测试、子进程、Swift 原生分类、生成与 inventory 输出 |

无新增或变化的跨进程旅程、视觉交互、模型输入、随包 Skill 或安装载体，仅收紧原实现的内部类型，不录屏、不做原型。

## 契约层增量 (delta-spec)

- IM auth-tenancy、gateway-relay、agent-work、ios-client 与 Gateway agent-capabilities 均 no spec delta。线值、授权、用户可观察结果、预算和恢复保证不变。

## 风险与回退

错误分类过宽可能跳过合法数据，测试 403 未知与状态错配。超时阶段错配以编译负例与慢初始化测试核对。可回退本单。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。使用 Node 24.22.1、pnpm 冻结依赖、前端 npm 依赖及 Swift 工具链。pnpm exec vitest run 运行 IM WS、PA WorkSync、configuration-inspection-deadlines 测试，客户端用前端 vitest 与 Swift 原生分类检查。测试创建临时服务和子进程并自行关闭。运行 pnpm check:client-contracts、pnpm inventory:contracts 和受影响包类型检查。原始输出在本机 /private/tmp/nano-1094-evidence，iOS 整体构建按远端 CI 实际选路记录。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 分类与阶段 | 无 | A | 以上协议、消费者、生成物和测试 | [reviewer] 连接恢复、工作记录隔离、初始化均符合 motivation；[worker] 漏项与非法阶段反例被拒、对应合法对照通过，生成契约、inventory、窄测和类型检查通过 |
