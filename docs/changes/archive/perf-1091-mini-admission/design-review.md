# perf-1091 设计审查

## Round 1

- reviewer: Codex 独立审查线程 /root/design
- target: unit/perf-1091-mini-admission @ 7a574ccbe186608b00a615175619561ab837199e，motivation.md v1 与 design.md
- review_mode: full
- mode_reason: 首次 Gate 2，覆盖调度协议、执行隔离、回退及人工重跑。
- started_at: 2026-12-22T23:51:14+09:00
- completed_at: 2026-12-22T23:52:28+09:00
- duration: 74s
- Verdict: Approved (0 CRITICAL / 0 WARNING)

### Coverage 与证据

1. 对照 16 份 GitHub jobs 与同 head 的 Mini dispatch 记录，按 run ID、attempt、merge SHA 核算首轮。8 个实际运行的 Mini 作业中，#869、#870 通过，#872、#875、#877 和 #878 的两个 run 领取后回退，#879 无领取。[#879](https://github.com/Mrchen116/nano-multiagent/actions/runs/51075758018) 13:58:37–13:59:32 UTC，距 [#878](https://github.com/Mrchen116/nano-multiagent/actions/runs/51075265295) 14:01:16 的 cloud 为 159 秒。#879 attempt 2 的 Mini 时间相同，托管作业另起。记录支持重叠与复用，无法单独判定下载或 CPU。设计将健康执行作为对照，未将该样本计为提速。
2. 实际入口 .github/workflows/ci.yml 的 ios-mini 只读 statuses，ios-test 依赖 changes 和 ios-mini。controller.py 的 poll 同步调用 execute，原 35 秒与 Action 50 秒窗口确会错失。复用 current、服务探针和 nonce，由单个执行线程保留生产保护，发现端只保留最老的一单，避免并发写 request.json 和新单插队。无需持久队列。新步骤协商保留 job 名与旧回执。35/50、220/240 秒分别给发送与轮询留余量，26 分钟可容纳四分钟候补及 19 分钟执行。失联、截止读失败与测试失败阻断，明确回退后仍执行完整托管范围。
3. launchd 以 nanoci、Nice 12 启动 worker.py，工作脚本经 worker.sb 隔离，run.sh 使用 -jobs 2。阶段在工作目录传递，独立 worker 负责采样，可信 controller 负责身份与生产复核。诊断字段不能决定测试结果。保留原资源门槛、下载和代理，未要求部署、重启或触碰其他 CI。
4. [GitHub 重跑作业 API](https://docs.github.com/en/rest/actions/workflow-runs#re-run-a-job-from-a-workflow-run) 覆盖指定作业及下游，[CLI 手册](https://cli.github.com/manual/gh_run_rerun) 指定 databaseId。可由维护者在查明环境故障后重跑 Mini，重新核对 attempt 与 merge，不能保证此时 Mini 一定可用。未发起重跑。
5. 仅内部 CI 调度，长期说明归 testing.md，无产品契约、模型输入、随包 Skill、界面或交付载体变化。no spec delta、五端豁免、无需原型或录屏均适用，无迁移。M1-ios 单组覆盖实际 Action shell、控制器、worker 与历史反例，独立代码审查匹配影响范围。新版本的健康交接、保护与失败保真留待实施验证，线上旧版本仅能验证兼容性。

### 历史问题闭环

首轮无历史问题。

### Issues

无。

### Recommendations

- R1-R1 在受控 Action 时序中覆盖同一上下文先有 busy、后有 claimed、最终 fail 的回执列表，确认旧 busy 不能盖过新终态。另核对 240 秒截止读失败时不输出 hosted。
