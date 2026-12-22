# bugfix-1096 Windows 本地 CLI 测试替身无法执行

## 原始报告与范围

用户要求“注意不要削弱CI的保障”。Step 1B 交接要求“拒绝误用真实外部 CLI。保留真实进程 argv 和秘密保护、身份、恢复、停止、清理、审批断言。”仅修复 CLI 测试替身和直接依赖其运行的跨平台观测。排除发行、更新、模型回退、轨迹、codex-approval-native 和配置检查专项。无产品体验变更。

## 现象与复现

[windows-2025 六片基线](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 的 job 157762927021 中 main-engine-recovery 38 项失败 37 项，首次恢复读 wire 得 ENOENT。local-worker-drivers 的 7 个失败含 Worker codex not found on PATH。worker-models 探针返回 null。Node、DSH 插件、委派、CLI Dreaming 与社交命令测试也有同构入口。范围按入口核实，不把所有超时或清理错误归因于此。

## 根因分析与修复方向

POSIX 用 chmod 和 shebang 启动脚本。Windows 直接指定脚本不能创建目标进程，裸名按目录查 .exe/.cmd/.bat，扩展名缺失和冒号拼接 PATH 还可能让查找越过替身。原 Linux 测试无法暴露此差异。统一测试侧入口，保留生产驱动和完整协议。若真实进程已收到请求仍未履约，另行归因，不改变预期掩盖问题。

## Requirement 受控 CLI 执行与回归保障

### Scenario 直接命令与恢复

WHEN Node 或主运行时启动显式测试命令，THEN 真实子进程记录请求、参数与身份，正常续接已有会话，冲突拒绝续接，停止和失败后按各用例回收。

### Scenario 外部 Worker 与插件

WHEN 运行按名称发现的 Worker 和插件测试，THEN 仅受控进程响应，审批、秘密隔离、工具调用、取消与清理结果在 Windows 和 POSIX 上受检。

## 1B 追加的生产故障范围

专项验收识别出两个运行时问题。用户经交接明确“两个运行时风险属于本次 1B 治理范围”“不能靠吞掉 EPERM、盲目 sleep、跳过失败或调大产品时限解决”。因此保留 M1 的测试替身边界，另在本单 M2 修正已证实的 CLI 生命周期问题。

- [受控复现](https://github.com/Mrchen116/nano-multiagent/actions/runs/51111960925/job/157834375726) 中进程 8148 已返回 ESRCH，Node exitCode 仍为 null，第二次 session/prompt 写入失效管道，随后才收到退出事件。强制在事件分发前观察退出时，进程 5152 上复现 write EPIPE。CLI 主引擎仅按异步通知判断进程能否继续使用。
- 两轮 Dreaming 在清理 stageRoot 时抛出 EPERM，覆盖正常提炼结束和握手超时两条路径。现有逻辑在短宽限届满后可早于 taskkill 完成而删除目录，握手未完成时甚至还拿不到 Worker，无法通过 Worker 判断资源是否释放。已验证时序不等于确认日常默认负载的发生频率。

## Requirement 进程退出与临时目录释放

### Scenario 主会话空闲时 CLI 已退出

WHEN 原进程在上一轮结束后已退出而宿主尚未收到退出事件，THEN 下一次输入经原会话恢复路径交给新进程，回复成功且无重复提交。未确认退出的活会话正常复用，写入后的失败仍禁止自动重放。

### Scenario Dreaming 关闭未完成

WHEN 正常结束或超时触发回收，真实 CLI 尚未完成进程树关闭，THEN 宿主保留原有超时和强制结算上限，不在进程占用时删除本批临时工作目录，关闭后完成删除。超时回执不被目录占用错误覆盖，后续批次可运行，其他文件系统错误保持可观察。

[Windows 关闭屏障实验](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112716969/job/157837044752) 不改运行时代码，延迟真实 taskkill 调用至看门狗返回。cmd.exe 5228 启动的 Node 7796 记录了同一工作目录。删除时 PID 5228 为 live，触发 EPERM，释放屏障时两者仍为 live。该顺序足以导致所见故障，不能据此认定历史每次 EPERM 都由同一个句柄造成。

## M2 补验发现的空闲通知缺口

[组合运行 51132986561 第 2 片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51132986561/job/157908357876) 确认 #889 输入 317ede3cb。用户交接要求“保留原断言，查进程终止完整性及真实清理，先定位，不能靠重跑放过”。两个失败均不属于整例超时。

1. 超时挂起场景在 await runner.whenIdle 后仍能探测到真实子 PID。whenIdle 只看已随结算释放的 inFlight，未跟踪继续执行的本批清理。
2. 握手超时场景的 EPERM 出现在测试跟踪器删除 nano-cli-dream-handshake-*，这个目录装有脚本及 .cmd 启动器。M2 已保护运行时工作目录的清理，本次失败点在另一处。清理时批处理可能仍持有启动器，不能仅凭目录名认定具体句柄。

### Scenario 调用方明确等待空闲

WHEN Dreaming 回执已交付但进程和暂存目录尚未释放，THEN busy() 和原强制结算时限不变，显式等待该助手 whenIdle() 的调用方要等已在收尾的相关进程树关闭和目录清理完成。等待期间不拦阻别的助手，握手测试在等待后才能拆除自己的可执行目录。
