# bugfix-1096 跨平台 CLI 测试入口

对齐 [incident](incident.md)。

## Changelog

## 现状分析

### 涉及范围
apps/node/tests 的启动与模型探测，packages/cli-runtime/tests 的恢复、认证和 Dreaming 等直接启动，packages/dsh-integration/tests 的本机 Worker、委派、审批、插件与社交命令。

### 既有约束
仅测试侧，保持包边界和所有业务断言。不改 CI、不加跳过、不全局延时、不用真实外部 CLI。

### 可复用能力
生产 worker-executable.ts 按 Windows 扩展名查找，cli-process.ts 在受控批处理启动前清除桥接变量。走原驱动，不在测试侧再实现查找与启动。

### 相关历史
bugfix-813 已打通 Windows Worker 批处理启动。此次使原先仅适配 POSIX 的替身也走此入口。

## 架构总览

各套件临时目录 → 仓库 tests 公共测试辅助函数 → 真实生产 spawn → Node 协议替身 → 既有 wire、PID、MCP 与审批断言。无新增生产依赖。

## 关键决策

- 统一由辅助函数返回可执行路径。POSIX 用原可执行脚本，Windows 写同目录 .cmd 调绝对 process.execPath 并以 %* 原样转发受控参数。脚本按 ESM/CJS 选择扩展，避免 Windows 误选无扩展旧文件，保留 argv 和退出码。认证探针的 shell 输出换为等价 Node 输出。
- 显式路径用返回值，裸名 PATH 按平台 delimiter 隔离替身并排除宿主同名 CLI，保留 Git 等必要工具。校验真实入口、路径空格和错误分支。用例结束恢复环境并回收进程与目录。
- 对批处理所走的 prompt 文件路径核对实际内容。秘密不进 argv，POSIX 保留 0600，Windows 读取真实 ACL 校验仅当前用户及可信系统管理主体可读。不得放宽为 Windows 仅检查文件存在。若真实进程或权限暴露产品问题，保留红灯与证据并报告。

## 接口与数据流

测试 helper 接收临时脚本路径与脚本或复用已落盘脚本，返回平台命令。按名测试在启动前布置私有 bin。子进程由原 RuntimeClient、CliMainRuntime、模型探针或工具入口创建。保留真实会话 ID、恢复失败不替换、停机杀进程、批准拒绝以及工具观测。以实际进程事件为同步条件。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无浏览器变更 |
| Desktop (macOS) | platform-exempt | 无宿主变更 |
| Desktop (Windows) | platform-exempt | 不涉及安装或桌面宿主 |
| iOS | platform-exempt | 无原生或协议修改 |
| Node (macOS / Windows / Linux) | shared | 同一组协议测试在 macOS、定向 Windows、Linux PR CI 运行 |

## 本次审查安排

| 编组 | 能力 | 阶段 | 问题与证据方法 |
|---|---|---|---|
| CLI | change-code-review | M1 | 对照基线、变更和原始 Windows 日志，独立核验可执行入口、环境隔离、真实协议与断言强度，复跑窄测 |

仅维护测试设施，无新用户旅程、产品画面或模型上下文变更，不录屏。

## 契约层增量 (delta-spec)

no spec delta。Gateway agent-capabilities、tool-approval 的引擎、凭据和审批保证不变，无生产接口或随包 Skill 变化。

## 风险与回退

避免宿主二进制污染、路径转义或 Windows 权限位误判。临时取证 workflow 仅自己的分支 push 触发，精确列出测试文件，交付前移除。回退测试改动即可。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。Node 24.22.1 与 pnpm 11.7.0，冻结安装后 pnpm -r --if-present build，pnpm exec vitest run packages/cli-runtime/tests/main-engine-recovery.test.ts 或替换为其他受影响文件。Windows 通过 GitHub Actions windows-2025 定向复核各套件，检查实际失败明细及无新增跳过。保留 run 与提交定位。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-cli | CLI 测试入口 | 无 | 单组 | 上述三处 tests 和公共测试辅助函数 | [reviewer] 直接命令与按名发现均由受控子进程履约，反例仍失败，秘密权限、身份、审批、停止与清理无削弱。[worker] 定向 Windows 与本机窄测、契约生成检查、inventory 和归档门禁留证，移除取证工作流。 |
