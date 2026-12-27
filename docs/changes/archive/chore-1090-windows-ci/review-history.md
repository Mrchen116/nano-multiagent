# chore-1090 审查与未关闭项

## 范围与版本

- 本次问题见 spec.md，设计和验收编组见 design.md。
- executed_base 为 4dad9a8f8，validated_at 为 0d479cbe9。后续仅临时取证入口与其还原、记录补充；d5f2f29b6 与受审提交同树。原始结果和各版本差异见 [M1 证据](M1/progress.md)。
- 独立审查者 /root/validation 总评 **Blocked (Inconclusive)**。保留 active 与草稿，不申请合入。六片按要求执行、输出真实失败，但仍有组合失败待归因。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 既有门禁和选路 | change-code-review 独立全量与增量 | pass | 比较原 11 个 CI job，除新增输出与两个调用未改原选择与命令。独立选路契约 119 项通过，实施者扩展 186 项通过。每日调用依赖已存在的 develop dispatch，未实测合入后首次触发 |
| 新装、对话与中途退出 | product-journey-review 独立 Windows 原始记录 | pass | [源码实跑](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112957057/job/157837906389) LAN、Solo 与节点 7.676 秒、冷检查、角色、首回复、强杀后回合收口和记录保留、第三轮 WS 回复、四份日志扫描 |
| 隐性故障 | change-code-review 独立反例与实跑 | pass | 旧基线 LAN 判红、节点超时和 503 均阻断，日志测试覆盖原生拒绝格式、异常与合法对照 |
| 带旧数据升级及故障注入 | product-journey-review 独立 Windows 原始记录 | pass | [安装作业](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112957057/job/157837905639) 旧包首回复、DataRoot、候选 29671ac0、40 秒慢启动、PA 与历史、三类进程中断恢复、两类异常后的健康事件、重连、换址、四份日志与卸载 |
| Windows 六片结果 | change-code-review 独立组合证据 | fail | [六个 job](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408)均校验组合版本并真实判红，2799 通过、148 失败、17 跳过 |
| 新增失败归因 | change-code-review 独立抽查 | inconclusive | 同机对照首次选中 12 个标题，旧基线全通过、组合 11 项通过，模型连接重试未收口。其余标题另补实测见 M1。尚不能将差异归到某个提交 |
| 契约与随包技能 | change-code-review 独立 delta 校对 | no spec delta | 仅增补 CI 和验证，不改变产品、协议、工具或模型消费信息，无技能或迁移要求 |

## Findings 与关闭

- LAN 换址曾只观察本地地址，现从新 IP 实际收信并检查 notice、ack 和 pending 清除。403 目标记录在恢复后检查重试总数，扫描限制三次退避和一次隔离，补原生 rejected (400) 红灯反例。ee8840256 独立检查关闭。
- 已安装产物曾通过命令行指定数据根。c5f471765 改用安装器落点，注册表和真实读取双重核实，独立关闭。
- 早期源码链接无法解析、旧版握手差异、日志扫描内存耗尽、进程归属误拒等问题均保留首次证据。修订后的两个真实作业已由独立审查者复核通过。
- #883 在本次冻结后合入。独立增量静态复核显示相关模型设置、能力、角色与创建的预算和断开处理保持既有保证；上述 Windows 实跑不包含它。

## 流程收口

- 未关闭项为 Windows 后端失败及其归因。按委派范围交主线程协调，不更改既有断言、跳过范围或各专项产品文件。
- 无界面或可视交互改动，验收对象为无头 CI，未录屏。模型为本地受控服务，不代表外部模型或正式发行。
- 隔离目录按宿主路径及进程归属清理，安装测试在临时 hosted runner 卸载。保留 PR 开发 worktree 与仓外证据供后续审查。

## 接手增量与复验

- 独立审查者 /root/windows_validation。执行基线 a5a3a7d8e，首轮受审 3e36f3a5c，定向复验 03ed2cdef。设计 Round 3 已通过。阶段性总评仍为 **Blocked (Inconclusive)**，最新集成的完整六片尚待实跑。前述历史失败和阻塞原文保留。
- W-400，已确认并关闭。首轮发现真实 WorkSync 400 只写错误详情，普通失败可能未被扫描命中。执行者在隔离 IM 的响应钩子与安装退出断言修复，独立 reviewer 另用真实 Fastify 注入并复核 Windows 日志，定向增量 Approved。详见 [M1 原始作业与证据](M1/progress.md#worksync-普通-400-漏报与关闭)。

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 原有门禁与单 worker | change-code-review 独立增量 | pass | 原 11 个 CI 作业等价，复验 119 项合同，Ubuntu、PR 原有并行和 45 分钟未改。Windows nightly 完整六片命令只增加片内 worker 限制 |
| 普通 400 报错 | change-code-review 独立 closure | pass | 两项反例通过；独立验证事件、游标、上传分片和 preHandler 前的 400 均触发记录，普通非 WorkSync 路径不误判 |
| 新装中断和带数据升级 | product-journey-review 独立增量与 closure | pass | 核对 51161971480 和 51166684756 的实际 checkout、源码、稳定安装包摘要、原址升级、故障恢复、日志和卸载；仅限该版本和合成模型 |
| 最终后端与每日入口 | change-code-review 独立增量 | pending | 组合取证与正式六片分开，取得后者证据前保持 active，不申请合入 |

## 第五轮独立增量核验

/root/windows_validation 对本地 2e7f31eb6、基线 ae1e0df01 和[第五轮联合实跑](M1/progress.md#第五轮组合与桌面复核)进行了 change-code-review 与 product-journey-review 增量核验。原 11 项作业保障等价，Windows 探针与 reusable 相对 03ed2cdef 未变。源码和原址升级混沌两项通过。临时入口无法证明正式 PR 选路或合入后每日派发。

审查快照含 5 个已结束的后端分片，2562 项通过、1 项失败、15 项跳过。片 1 触发 15 秒超时，整体 **Blocked (Inconclusive)**。片 5 在独立审查后完成，执行者复核 443 通过、2 跳过。此补充未改变审查裁决，保持 active。
