# bugfix-1103 Windows Node 测试设计

## Changelog

## 现状分析
基线 c8498c97b。apps/node/tests 直接调用 bootstrapNode、downloadAttachment、Solo 导入、bindDevice、NodeConfiguration.removeAgent、updateLocalNodeConfig 和 IM 随包 install.sh。42f46ce96 引入 Windows 真锁，8e213f8cd 加强状态身份校验。既有 windows-host-wire 用 Windows 身份与 DACL 验收连接目录，service-path 提供平台和 exists 注入。沿用包边界及生成的宿主契约，不改安装脚本、产品、全局超时和收集范围。

## 架构总览、关键决策与数据流
- installer 在 POSIX 保留 Bash，在 Windows 用 Git for Windows Bash 和 MSYS 路径运行同一脚本。用本地 curl 替身、真实 Node 和 tar、离线 pnpm 入口；模拟 Linux 架构或 Darwin 驱动，测试固定下载、故障原因、回滚和重装。启动错误直接失败，禁止找不到替身时回落外网。
- migration 解析 JSON 对照绝对 module；Darwin 使用 POSIX 路径与目录谓词，保留真实目录存在性验证和独立 Windows PATH。bootstrap、file-transfer 和 solo-bridge-models 共享文件权限断言，POSIX 原掩码不变，Windows 读实际落盘 DACL，校验当前用户可读写且无额外普通主体授权。受管连接按原生私有目录模型验证，普通工作区只允许当前用户及系统和本机管理员，明确不推及共享父目录。加宽权限的负样本必须失败，不在断言前改文件权限。
- 两个恢复测试沿用真实拒绝删除共享的句柄，查清超时，优先收敛 Windows 持锁进程的握手、启动及释放；保持实际重命名、原始异常、重试和最终磁盘断言。只在证据表明集成耗时需要时对单个用例设有界预算，保留各阶段失败可见性。
- desktop-local-admin 保留真实 config、owner、工作区路径、LocalNodeBridge、失败注入和回滚。在代理测试内仅对 Windows 宿主 stop/start 边界做隔离，核验假进程身份并停止该进程，真实启动 Node 继承更新后的环境并主动崩溃，验证两轮子进程与父环境。其余调用走真实适配器，测试后还原。不声称 Windows 计划任务会继承 CLI 环境。按实跑拆解过长的独立管理场景或修正路径，不改 #889 负责的 CLI 和注册实现。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无浏览器改动 |
| Desktop (macOS) | platform-exempt | 无宿主变更，Node 本地测试回归 |
| Desktop (Windows) | platform-exempt | 无宿主变更，编译原生 helper 供测试 |
| iOS | platform-exempt | 无客户端协议变化 |
| Node (macOS / Windows / Linux) | native-sync | Windows 定向及本地 POSIX，Linux 由 PR CI 按选路验证 |

## 本次审查安排

| 编组 | 问题 | 能力 | 阶段 | 证据 |
|---|---|---|---|---|
| M1 | 原失败重现与保护强度、无跳过、无越界、最终契约 | change-code-review | 实施后独立审查 | 本单 incident、差异、九文件逐项原始日志及负样本 |

## 契约、风险与回退
gateway/service-lifecycle、im/agents-nodes、gateway/agent-capabilities 均 no spec delta。仅修测试，无新增跨进程产品旅程、交付载体、模型输入或界面，无原型、录屏、常驻服务和一次性部署迁移。若发现独立生产权限缺陷或需改产品语义，记录并升级协调。撤回本单测试差异即可回退。

## Runbook for Reviewer
无常驻服务。Node 24.22.1、pnpm 11.7.0 构建 @nano/node 依赖树，Windows 2025 按 #882 build-helpers.ps1 编译真实宿主。用 pnpm exec vitest run 加上述九文件，按本单证据逐项复核；#889 部分单独标记，用固定版本组合验证十足覆盖。临时分支 push workflow 在交付前移除。只做本地回环和离线响应。按原始日志核对所有失败与分母，执行生成契约、inventory、架构、文档和归档检查。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-node | Node 跨平台测试 | 无 | 串行 | 上述九文件及本包测试辅助 | [reviewer] 坏包、权限、越权、回滚、真实锁和恢复仍受保护。[worker] 保留首轮失败、Windows 九文件完整复验及 POSIX 对照、独立审查与门禁。 |
