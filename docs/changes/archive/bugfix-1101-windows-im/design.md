# bugfix-1101 Windows IM 兼容与回归方案

> 对齐: incident.md

## Changelog

## 现状分析

### 涉及范围
IM 测试、scripts/contract-inventory 的脚本文本识别。本单只改测试与清单，不改 IM 生产导出、密钥或业务实现。实测如发现生产权限或迁移不符合既有承诺，保留失败、报告并协调另单，不能用替换断言掩盖。
### 既有约束
沿用 IM 到 product-contracts 边界，保留 HTTP、数据库和真实 socket 路径。禁止平台跳过、吞异常、全局加时、改变生产性能预算、修改 desktop-http.ts 及其清单。
### 可复用能力
Vitest 现有测试、系统 ACL、SQLite DELETE 日志、tar 和真实子进程，沿用 chore-1090 的 Windows helper 编译命令。
### 相关历史
两轮分片见 incident.md。其他线程独占 CI、节点、桌面 HTTP 与 Inspector，不合并其临时工作。

## 架构总览

按故障发生处修正可移植性。优先修正测试依赖的文件、工作目录、资源生存期和真实同步条件。保留原断言，并用相邻的合法输入证明拒绝条件准确。

## 关键决策

- 清单样本在工作区下使用独立临时根，直接解析同一套依赖，核实导入字面量及真实变异。发布脚本按 CRLF/LF 分行，旧库样本统一换行，保留原历史缺列和反例。
- 关闭顺序按资源依赖反向执行。进程记录退出信号与状态，防止对已退出进程二次等待。重启、登录、连接、Work 记录和规模断言均保留。耗时先用定向复验与阶段定位归因，必要时批量写入等量测试数据，局部等待以工作完成为条件并有上限，不改全局计时、真实业务截止或容量上限。
- 统计用真实 SQLite 日志路径冲突或写拒绝替代不可靠 chmod，恢复后重试。等待 worker ready 和队列排空，断言饱和且撤回后真实回环接收量为零。保留故障类别和应用可用性。
- POSIX 验证模式位，Windows 读实际 DACL，限制访问主体为当前用户和系统特权主体，真实拒绝创建时校验持久化报错。在隔离临时目录读取实际生成文件 ACL，不提前加固目录或事后修改生成物。结论限于实测用户目录，任意开放共享位置需另行评估。压缩包既查原始 uid/gid/mode 与 PAX，也用能处理 UTF-8 的真实 tar 解压验证中文附件和数据库。先区分宿主工具编码与归档格式，保留不变的标准归档与 Linux 容器目标。

## 接口与数据流

变异输入 → 真实 scanner 或被测服务 → 错误及合法对照 → 关闭连接和句柄 → 清理临时根。临时 push 工作流仅限 unit 分支、只读权限、windows-2025、锁定依赖与 helper、定向文件列表和 verbose 输出，交付前从最终树移除。原始日志保留在树外。跨轮汇总核对全名、exit code、文件与测试分母。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与验证 |
|---|---|---|
| Web | platform-exempt | 不改 Web，会话和统计接口回归 |
| Desktop (macOS) | shared | 共享 IM，POSIX 文件权限及导出回归 |
| Desktop (Windows) | shared | 共享 IM，在 Windows 实测 ACL、导出、进程与桥接清单，无宿主交互变更 |
| iOS | platform-exempt | 无原生变化，核对生成契约与窗口清单 |
| Node (macOS / Windows / Linux) | platform-exempt | 无节点契约变化，现有真实 IM 回环及命令清单回归 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Windows IM | 是否解决实际故障、保护私有文件与统计撤回、保留原分母、权限和故障断言 | change-code-review 实施后独立验收 | 两轮分片、定向 Windows 运行、POSIX 回归、原始日志、临时 workflow 与最终树差异 |

无新增交互、模型信息、跨进程用户旅程或安装载体，无关键旅程录屏。既有 CLI 和真实进程直接在临时目录验收，验证解包后本机 IM 启动和登录。容器交付未变，PR 的 docker-im 工作流另在 Linux 生成包、用实际 Compose 检查非 root 启动与历史，不宣称用 Windows 包在容器内启动。首轮独有的 relay-recovery 读锁需单独核实，保留精确计数。

## 契约层增量 (delta-spec)

docs/specs/im/{desktop-client,auth-tenancy,usage-telemetry,agent-work}.md 均 no spec delta。沿用私有文件、迁移源库、撤回、鉴权和历史保证。

## 风险与回退

避免把 Windows POSIX 模式位、宿主编码和调度噪声误判为产品行为。若需改变产品契约或独立的系统治理，报告协调。回退本单实现，无数据迁移。
## 一次性部署迁移
无。
## Runbook for Reviewer

无需常驻服务。Node 24.22.1 与 pnpm 11.7.0，pnpm install --frozen-lockfile 后构建工作区，pnpm exec vitest run 传入 M1 验证记录的定向文件。测试自建临时 DB、回环端口和进程并回收。Windows 用独立 Actions 运行原始日志和对应提交复核。无生产凭据。
## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-windows-im | 恢复 Windows IM 验证 | 无 | 1 | IM 测试、清单扫描 | [reviewer] 复核 incident 各场景和原始证据，Windows 与 POSIX 权限和失败语义、回执与容量不退化。[worker] 两轮失败并集逐项对照，Windows 定向全过，保留反例和分母，生成契约、inventory、架构和归档检查通过，移除临时工作流。 |
