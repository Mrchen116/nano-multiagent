# bugfix-1108 准备截止与回收验收

## 范围与版本

- executed_base: `a5a3a7d8e65e51cc1fca13397e588da4de965391`
- validated_at: `4ae6318ff0ac6bbd1d32178bc87a7b0a5e904de6`
- effective_base: `ae1e0df01e6bb9599e2fea8e08ba2821495efbcc`
- effective_through: `64aea7f5ab34a6cb52e9f24a748f9a25eb135e87`
- [incident](incident.md) 五个场景及 [design](design.md) M1。独立设计审查四轮，独立代码审查 full 后复验，最终 Approved。

## 审查结果

| 业务问题 | 能力与执行者 | 判断 | 可复核结果及限制 |
|---|---|---|---|
| 到期终止、回执与实际退出 | change-code-review，独立 deadline_review | pass | [Windows 旧版](https://github.com/Mrchen116/nano-multiagent/actions/runs/51158022226/job/157995607744) 正常对照通过，延迟 EOF 时 18,020 ms 退出，21,614 ms 才开始审计，21,792 ms 超界。新增反例只延迟控制管道结束通知，保留真实进程、消息与 provider。修复后 [阶段诊断](https://github.com/Mrchen116/nano-multiagent/actions/runs/51158646312/job/157997760712) 两项均通过，延迟 EOF 时 18,013 ms 退出，18,015 ms 审计完成，18,097 ms 收尾。恢复普通构建完整文件 7/7。 |
| 迟到快照、封存与复用 | change-code-review，独立 deadline_review，closure | pass | 实际 runEvaluation 探针与最后写入探针见下方 R1。独立 macOS 12/12，覆盖短历史正常封存、超时与用量、跨实例取消和 runner，晚快照、挂起、迟到 EOF 分别 8,209、8,015、8,022 ms。 |
| Windows 操作预算与原断言 | change-code-review，独立对照原始日志和源码 | pass | [重开前 Windows Server 2025](https://github.com/Mrchen116/nano-multiagent/actions/runs/51160728012/job/158005005560) 在 12bd7b19d 完整文件 8/8，零跳过。挂起 18,152 ms、延迟通知 18,175 ms、晚快照 18,318 ms。保留冷启动、18 秒预算、严格小于 21 秒、整例 25 秒；挂起真实进入一次，核对磁盘用量、PID 和已退出。临时工作流使用 #882 的两个 helper 命令，至 f92966fd4 移除临时流程时实现与测试相同。 |
| 计时、重复取消及防误报 | 实施者自验与独立审查 | pass | macOS 墙钟前拨 6 秒时实际 8,036 ms，重复取消 8,076 ms。给真实清理额外增加 3.4 秒，11,449 ms 被原 11 秒上限拒绝。该反例有意超时，不计入通过数。 |
| 交付检查与接线 | 实施者自验 | pass | 本地 6 文件 20/20，Python 契约 26/26。pnpm typecheck、生成客户端、iOS runtime 和 inventory 通过，54 条 IM 探测全部挂载。单独编译旧测试发现 surfaceOp 字段声明缺漏，基线复现；补类型后独立严格检查通过且发射代码相同。评测 README、共享 PA 装配、文档和五端检查已核对。 |
| 契约、入口与相邻产品 | change-code-review，独立最终校对 | no spec delta | 沿用 Memory 准备限额、耗尽返回 incomplete 和 runner 只接收 ready 的约定。保留 PA/IM、模型调用和计分边界。HALO 与 DolphinBench 不走本候选取消路径。 |
| 重开后强制文件任务排队 | change-code-review，独立 deadline_review | pass | [旧实现压力反例](https://github.com/Mrchen116/nano-multiagent/actions/runs/51179071907/job/158068491978) 18,019 ms 确认退出，23,007 ms 才读用量，23,081 ms 返回。独立 macOS 复验修复后 8,077 ms 返回、确认一次调用和实际退出，独立 stat 到 13,008 ms 才完成。阻塞事件循环的独立反例 13,043 ms 仍被 11 秒上界拦住，私有目录从 1 到 0。 |
| 作业临时区与真实宿主回收 | change-code-review，独立 deadline_review | pass | [同机交叉对照](https://github.com/Mrchen116/nano-multiagent/actions/runs/51182393359) 32/32，系统临时盘与作业临时盘各 16 次，三库打开 1,528–3,800 与 102–196 ms，关闭 75–2,213 与 10–12 ms。只调整本测试文件的病例目录，保留真实 SQLite 及同步设置、控制器短目录与所有操作限额。 |
| 最终冻结版实测 | change-code-review，独立复核并复验 | pass | [Windows 2025 两机](https://github.com/Mrchen116/nano-multiagent/actions/runs/51184603603) db56b1c71，各完整文件 8/8、各 9 个随机病例根剩余零。附加两台各 6 对普通挂起及延迟断流共 24/24，18,024–18,040 ms，审计至宿主关闭不超过 14 ms。受控文件队列反例另计 2/2，返回 18,098、18,088 ms，stat 约 23 秒。macOS 独立 12/12，实施者含空格根目录 20/20，契约 26/26。 |

## Findings 与关闭

R1，CONFIRMED，WARNING，closed。受审 774a28c2a 在真实快照晚归时仍交付 ready。8 秒预算下独立 runner 探针将快照延至 11,302 ms，11,313 ms 收到 ready 并进入答题一次。计时器只能结束运行时，原先未核对宿主封存的最终交付条件。

实施者接受并补充设计审查，12bd7b19d 使宿主在封存过程中及交付前核对取消和单调时间。独立复验同一注入在 11,347 ms 收到 incomplete、零答题、无引用且 PID 消失。该超长注入只证明不会继续答题，不能作为准时返回样本。另一探针在已写入 prepared.json 后阻塞末次收据写到 8,210 ms，定时器尚未执行，最终仍撤回引用文件，返回值与磁盘收据均为 incomplete。

### 组合新增故障与复核

[组合第 4 轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51170897105) 延迟 EOF 用例 23,072 ms 违反 21 秒上界，重开单元。[无故障注入的连续对照](https://github.com/Mrchen116/nano-multiagent/actions/runs/51177222497) 24/24 未自然复现。受控占用文件工作线程出现实质性排队，因此强制取消的准备在确认退出后直接处理有限的本地记录与控制目录。正常操作、答题保留原文件路径。

[中间版](https://github.com/Mrchen116/nano-multiagent/actions/runs/51180034535) 强制排队 2/2、完整文件各 8/8，额外重复 22/24。[两次超界](https://github.com/Mrchen116/nano-multiagent/actions/runs/51180034535/job/158071839012) 记录审计后宿主关闭分别占 3,192、4,042 ms，第二次也未观察到 provider 进入。增加同机交叉对照后选择作业临时根。原始真实运行与受控排队是不同样本。独立复审通过，未变更真实数据盘选择、评分或运行上限。

## 流程收口

- 重要目标与关键设计覆盖：五个场景均复验，真实退出、迟到通知、晚快照、正常完成、重复取消与负向超时均有证据。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta。无用户界面、上线迁移、随包技能或新增模型可见信息。无需旅程录屏。
- 版本有效性：独立复核 db56b1c71 至 4ae6318ff 只删除临时工作流。目标增量 #889、#898、#890、#896、#880 涉及 CLI、测试、inventory 与桌面编译设定，复验真实原生 DSH 与 PA 路径。最后 #900 只改独立子任务读取测试和归档，组合树下子任务读取、正常挂起及迟到 EOF 3/3。归档仅移动单元、校正相对链接及记录审查。
- 证据边界：[历史运行](https://github.com/Mrchen116/nano-multiagent/actions/runs/51150599867/job/157969773512) 整例 23,853 ms 与 prepare 墙钟 23,836 ms 接近，没有当次分段日志。可复现迟到通知与晚快照两类缺陷，不能由此断言历史运行唯一根因。未自行执行 Windows 全六片、真实模型或线上部署。
