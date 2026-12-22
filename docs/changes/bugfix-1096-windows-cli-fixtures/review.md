# bugfix-1096 审查记录

## 范围与版本

- validated_at: c6c0c6d573896779556533bef437da905360c6e1

- [事故和追加授权](incident.md)、[设计](design.md)、[M1 替身实跑](M1-cli/evidence.md)、[M2 运行时复验](M2-lifetime/evidence.md)。
- M1 原始基线 2e9325081。独立复审 78388b111..42cfa18bb。M2 最终独立审查 executed_base 为 c8498c97b，validated_at 为 c6c0c6d57，effective_base 为 c8498c97b，effective_through 为 c6c0c6d57。整体结论 Approved。
- Windows 运行 98fc83879 到最终审查版本的差异是移除临时 workflow、记录证据和同步 #883 的 IM RPC 策略及其测试。不会改变 CLI 的启动、生命周期或测试入口。#884 检查时钟及 Work 同步、#886 发行替身、#887 ESM 测试均已包含在 M2 实跑中。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 原报告 86 项与保真 | change-code-review，独立 review，full + closure | pass | [M1](https://github.com/Mrchen116/nano-multiagent/actions/runs/51109321928/job/157825115368) 逐文件对应 53 项 CLI、27 项 DSH、6 项 Node。M2 全部纳入。审批、身份、argv、真实 ACL、退出和恢复断言保留。无新增跳过。 |
| 入口与环境 | 独立 review，反例复验 | pass | 复核三个 Windows 混装目录哨兵，macOS 带空格 Node 路径及带符号参数与退出码。 |
| 进程退出与恢复 | change-code-review，独立 review，M2 full | pass | 复核原 PID 已退出后到 Node 通知间发生的 EPIPE，及修复后唯一的下一轮提交和成功回复。保持会话身份和禁止重放。 |
| 目录和进程树关闭 | change-code-review，独立 review，M2 full | pass | [Windows 实跑](https://github.com/Mrchen116/nano-multiagent/actions/runs/51114120054/job/157841977448) 119/119，重点 18/18，关闭屏障另验。父子进程退出后删除本批目录，保留原有强制结算与错误可见性。 |
| macOS 回归 | 独立 review + 作者 | pass | 独立 M1 复跑 49/49，M2 在最终树隔离 HOME 和 PATH 复跑 61/61。作者 M2 同范围 119/119，另验 ACP 和进程相关 15/15。 |
| 跨端、产品契约和集成 | 独立 review | no spec delta | Gateway 主会话恢复及沙箱关闭按原有保证执行。未改变模型信息、工具、凭据规则、随包 Skill、客户端协议或既有 CI。 |

## Findings 与关闭

- P1 混装 Git 目录可让缺失替身命中宿主命令。70324680c 筛掉含 CLI 的候选目录，Windows 验证混装前后查找与私有入口，独立复验关闭。
- P2 绝对解释器 shebang 在 Node 安装路径有空格时 ENOENT。70324680c 改为带引用的 POSIX exec，独立 macOS 验证带引号的脚本路径、特殊参数和退出码 13，关闭。
- M1 初验 Windows 116/117。握手超时清理 EPERM，另一次健康批次清理 EPERM，以及空闲退出后恢复错误，曾阻止归档。M2 在用户追加范围内先修订设计并通过 Gate 2 R2。63267d99f 修正进程复用和目录回收，独立复核旧版本反例、实跑和回收日志后关闭。具体发生率未知，未向真实账户或生产环境外推。
- 无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖了真实进程启动、隔离 PATH、协议保真、复用前退出判断和进程树关闭后清理。
- 开放问题：无
- 作者复核已通过 CLI 编译与类型检查，生成客户端契约、inventory（54 条 IM 请求，0 未挂载）、架构与测试规范 18 项、文档及五端矩阵。首次本地测试规范检查误用默认 origin/main，按 CI 实际 PR 基线 origin/develop 复核。
- 最终 delta 校对为 no spec delta。审查后的报告和归档路径调整不改变验证对象。
- 无前端体验改动，不适用录屏。临时取证 workflow 已移除，无常驻服务。保留开发 worktree 供草稿审查，合入后由任务接手者清理。
- 交付中文 draft PR 到 develop，远端 CI 单独报告。不合入、不发布、不部署。
