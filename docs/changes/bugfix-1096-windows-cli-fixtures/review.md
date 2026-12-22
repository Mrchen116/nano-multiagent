# bugfix-1096 审查记录

## 范围与版本

- [事故范围](incident.md)、[方案](design.md)与[分轮实跑](M1-cli/evidence.md)。原始基线 2e9325081。独立审查 executed_base 为 78388b111，validated_at 为 42cfa18bb。Windows 最后执行的测试提交 ae9b6f087 与受审版本的差异仅为移除临时 workflow 和证据记录。
- effective_base 为 4dad9a8f8，effective_through 为 9751b603c。同步 #887 只引入另外四套 DSH 测试、独立 ESM helper 和归档记录，无重叠入口。此前同步的 #884 检查时钟及 Work 同步、#886 发行替身均不替代被测驱动。原生最终两次运行均含 #884 和 #886。
- CLI 替身专项代码审查 Approved。Windows 整体验收 Blocked (Inconclusive)，保留 active 和 draft。最后一次定向运行未全绿。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 原报告 86 项与保真 | change-code-review，独立 review，full + closure | pass | [Windows 运行](https://github.com/Mrchen116/nano-multiagent/actions/runs/51109321928/job/157825115368) 逐文件对应 53 项 CLI、27 项 DSH、6 项 Node。审批、身份、argv、真实 ACL、退出和恢复断言保留。无新增跳过。 |
| 入口与环境 | 独立 review，反例复验 | pass | 三个混装目录哨兵、带空格的 Node 路径及带符号的参数与退出码。 |
| macOS 回归 | 独立 review + 作者 | pass | review 在 42cfa18bb 隔离 HOME 和 PATH 复跑 49/49。作者 ae9b6f087 同范围 117/117。 |
| 跨端和产品契约 | 独立 review | no spec delta | 仅测试和 unit 文档，既有 CI、运行时、工具上下文和随包技能不变。 |
| 定向套件全绿 | 独立 review + 作者 | fail | Windows 116/117，委派额外 3/3。握手超时用例清理 EPERM。见下方运行时记录。 |

## Findings 与关闭

- P1 混装 Git 目录可让缺失替身命中宿主命令。70324680c 筛掉含 CLI 的候选目录，Windows 验证混装前后查找与私有入口，独立复验关闭。
- P2 绝对解释器 shebang 在 Node 安装路径有空格时 ENOENT。70324680c 改为带引用的 POSIX exec，独立 macOS 验证带引号的脚本路径、特殊参数和退出码 13，关闭。
- 运行时观察未关闭。两次 Windows 清理错误都在 CliDreamingRunner.execute 删除暂存目录时发生。原本通过的握手超时用例现已能启动替身，尚不能排除批处理进程占用目录。另记录一次 idle-exit 后恢复错误。未证明默认配置下的复现条件，未改生产代码或扩大产品超时。

## 流程收口

- 重要目标和关键设计覆盖为真实进程启动、独立 PATH 和受控协议。代码审查通过，Windows 运行时清理验收未完成。
- 开放问题为上述 EPERM 和一次恢复失败的归因与复验。
- 作者复核已通过 Node 依赖构建、生成客户端契约、inventory（54 条 IM 请求，0 未挂载）、架构与测试规范 18 项、文档及五端矩阵。首次本地测试规范检查误用默认 origin/main，按 CI 实际 PR 基线 origin/develop 复核。
- 无前端体验变更，不适用录屏。临时 workflow 已移除，不合入、不发布、不部署。保留分支 worktree 供后续审查。
