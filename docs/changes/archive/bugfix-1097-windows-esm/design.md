# bugfix-1097 Windows 生成模块与检查进程测试

对齐 [incident](incident.md)。

## Changelog

## 现状分析

### 涉及范围

仅 packages/dsh-integration/tests 下 model-fallback、trajectory-runs、codex-approval-native、configuration-inspector 四个 .test.ts 及必要 helpers。三个插件共四处包入口，另有一个生成 owner 的编译入口。

### 既有约束

维持公开 exports、原始异常和所有业务断言，不修改生产 Inspector、deadlines、产品资产、现有 CI 或其他线程。无全局延期、跳过或真实外部模型调用。

### 可复用能力

沿用原生 RuntimeClient、独立临时 home、真实 ConfigurationInspector、租约文件和现有 PID 身份校验。client.ts 只在 POSIX 预加载 inspection-owner-watch；Windows 的 stopInspectionGroup 经 terminateRuntimeTree 调 taskkill /T /F，initialize 先核身份再回收。

### 相关历史

refactor-1019 引入常驻目录检查，本次保留按需隔离和后台释放语义。chore-1090 揭示平台差异，不能将路径错误与生产回收失败合并判定。

## 架构总览

测试生成器 → 已解析入口的 file URL 字面量 → 真实 Node ESM loader → 原生运行时与受控插件。文件读写、profile 路径和 cwd 仍用宿主文件名。

## 关键决策

- 用 Node 的 pathToFileURL 和 JSON 序列化统一处理生成 import，覆盖盘符、空格与特殊字符。诊断观察失败仅补充上下文。
- 保留 POSIX 的 ps 非僵尸探测及真实负 PID 信号暂停。Windows 用信号 0 探活，只有 ESRCH 表示退出。清理中断在真实树终止后、删除租约前暂停独立 owner。可响应和阻塞场景只杀 owner，核对租约，调用真实 initialize 再验证两 PID。不得在断言前由测试杀后代。异常安全清场限定本次夹具，清场不能充当成功证据。
- 保持 PID 复用反例和合法对照。原 shell 假快照如改为跨平台输入，仅替换该例的进程发现结果，其他场景经过真实系统命令。

## 接口与数据流

保留原模型适配器、真实工具效果文件、轨迹事件及图像请求序列。owner 生成独立后代并写 PID，测试先证实两者存活，再按事故阶段强杀，检查未篡改租约、退出、回收计数、空目录和下一次真实检查。无法证明时保留失败并移交。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 不改浏览器代码和协议 |
| Desktop (macOS) | platform-exempt | 不改桌面宿主 |
| Desktop (Windows) | platform-exempt | 不改原生桌面和安装包 |
| iOS | platform-exempt | 不改 Swift 或客户端契约 |
| Node (macOS / Windows / Linux) | shared | macOS 与 windows-2025 实跑同组测试，Ubuntu 走 PR 后端选路 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 原生夹具 | 26 例能否达到原断言，两平台树回收与异常是否真实 | change-code-review，实施后独立验收 | 对照基线和冻结 diff，核读 Actions 原始日志及本地窄测，核查测试进程与失败路径 |

关键旅程录屏不适用。无可见界面、产品旅程、模型信息或交付载体变更。

## 契约层增量 (delta-spec)

no spec delta。沿用 docs/specs/gateway/agent-capabilities.md 的备用模型、按需检查和 POSIX 父检查器退出保证，gateway/tool-approval.md 和 im/agent-work.md 的审批与轨迹保证均未变化。

## 风险与回退

Windows 若出现真实遗孤或终止时序问题，保留失败、定位证据并通知生产负责人。可单独回退测试提交。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。Node 24 与锁定 pnpm 安装后执行 pnpm --filter '@nano/dsh-integration...' -r --if-present build，再以 pnpm exec vitest run --reporter=verbose 传入上述完整四路径。检查基线与本分支独占临时 windows-2025 workflow 日志、测试名及失败退出码，交付前移除临时文件。每次使用独立 runner、临时目录与受控插件，不跑全量 Windows 分片。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 原生夹具 | 无 | A | 上述四文件和测试 helper | [reviewer] 核实两个 Requirement 的真实结果及无断言退化；[worker] 对照基线反例，在 Windows 和 macOS 执行四文件，保留原始日志、生成契约与归档门禁证据 |
