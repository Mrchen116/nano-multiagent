# bugfix-1102 Windows DSH 工具与审批验证方案

对齐 [incident](incident.md)。

## Changelog

## 现状分析

### 涉及范围

测试限定 packages/dsh-integration/tests 下的 approval approval-workspace codex-file-approval capabilities global-child-tools model-policy personal-security perf-1026-tool-schema-budget unified-ecosystem-and-agent-skills workspace-tools eval-sandbox-tool-visibility agent-context-default context-revalidation-provider 对应 .test.ts。若确认同因生产故障，在本包对应入口最小修复，实质设计变化先复审。

### 既有约束

不改 DSH、包边界、生产策略和已有 CI，不放宽权限、预算、断言或全局时间。使用真实 RuntimeClient、原生工具、临时文件与本机受控 provider。

### 可复用能力

沿用 session.observe、session.capabilities、配置预览、HTTP captures 及文件系统的独立观察点。使用 Node 原生 tmpdir、realpath 和 join，不以受测实现决定期望。

### 相关历史

perf-1026 保护工具 schema，bugfix-1097 处理 Windows ESM。评测进程 RPC 依赖 bugfix-1098，基线缺失时单列组合验证版本，不复制其实现。

## 架构总览

保持运行链路。测试在输入端建立宿主有效的工作区、模型动作和本地插件，输出端按平台核对实际业务结果。按同一基线分组验证，保留原失败。

## 关键决策

- shell 由测试独立按 win32 精确投影为 pwsh，其余为 bash，检查反向缺席和空选择。实际执行输出标记，审批拒绝必须以原生工具名进入审核。Windows 仅附加精确命名、来源明确的内建 ACL Skill，保留完整用户选择及屏蔽断言。
- 临时文件用系统目录，保留 POSIX /tmp 分支覆盖。测试根按需要取真实路径，仍检验真实链接、穿越、外部与下游拒绝。区分序列化 JSON 与原文，只在正文语义处对齐换行，完整验证 Memory、Skill 和系统指令。
- 插件失败须看到原始错误和恢复结果。多次启动先测量阶段，保留轮次与每项等待条件，只有证据支持才调整特定重启用例的外层预算。RPC 先以独立运行和组合运行判定归属。

## 接口与数据流

受控请求进入 DSH，经授权、工具解析和执行，核查磁盘、审核记录、最终模型请求与重启结果。无新增 API。发现模型可见行为变化须重新评估专项与取证，禁止外部业务调用。

### 诊断路径与审批输入

在 macOS 带空格的临时根复现与 Windows 相同的插件错误缺失。workspace-tools.ts 的 WorkspaceOwner.refresh 仅以原生目录筛选 Error.stack，无法识别 Windows 或百分号编码的 ESM file URL。对 workspace、插件目录保留原生匹配并识别其 pathToFileURL 形式，按目录边界匹配，仍只在该挂载审计失败时返回已有限量诊断。以带空格工作区、原始错误、失败工具不可调用及修复重启为对照。

Consumer 为安装插件的 Agent，现有 application failed 和 activation-failed 字段不变，模型下一轮的 diagnostic 从仅有 never started 恢复为含本地模块错误，重装成功不携带旧错误。真实模型通过本地文件接入隔离 RuntimeClient 的 llm/stream，读取实际请求并选择安装、按诊断修复后重试，记录下一请求和真实执行结果，不接外网业务。无工具或权限扩展。

审批保留真实绑定根和有效目录对比。若 Windows 短名导致同一根误拒，仅允许绑定根与已解析真实根两种拼法，同时保留真实目标、词法、链接和受保护路径约束，不以任意别名获准。项目级与全局指令使用独立目录，对照原输入查明重复来源。额外策略改变另行协调。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无页面或协议变化 |
| Desktop (macOS) | platform-exempt | 不改桌面宿主 |
| Desktop (Windows) | platform-exempt | 无宿主或安装包变化，Windows 节点另验 |
| iOS | platform-exempt | 无原生消费变化 |
| Node (macOS / Windows / Linux) | shared | 本机及 Windows 定向运行，Linux 复核 PR 选路 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| DSH | S1–S3 是否保留所有策略与原始断言强度 | change-code-review + agent-context-review 实施后 | 独立复验、核对两轮原件和分支定向日志、平台反例、契约与差异，亲读真实安装诊断及重试输入 |

关键旅程录屏不适用，仅后端回归，不改变界面和交付载体。

## 契约层增量 (delta-spec)

Gateway [工具审批](../../../specs/gateway/tool-approval.md) 与 [能力](../../../specs/gateway/agent-capabilities.md) 均为 no spec delta，保护现有保证，无随包 Skill 变化。

## 风险与回退

Windows 磁盘短名和冷启动会掩盖失败，需保留逐轮日志。发现独立产品问题报告协调。可回退本单，不动共享工作流。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。按诊断路径段使用独立模型本地接续，原始输入、模型动作和工具返回位于实施证据目录。前置 Node 24.22.1、pnpm 11.7.0、锁定依赖和 pnpm build。按涉及范围运行 pnpm test --maxWorkers=1 加 13 个完整文件名。使用仅限本分支的临时 windows-2025 工作流，复用 #882 helper 命令，交付移除。核查原始日志、测试分母与退出码，保留失败的版本和定位。另查生成契约、inventory、文档和归档门禁。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 平台回归 | 无 | 1 | 上述文件 | [reviewer] S1–S3 原生结果与隔离均准确，独立识别平台错误，复核真实诊断与重试。[worker] 红例及对照、13 文件 Windows 与本机窄测完整分母、依赖边界、适用门禁。 |
