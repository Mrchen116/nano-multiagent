# Upstream Reference Repositories

这些仓库用于比较实现、验证设计假设和诊断行为。它们是研究输入；引用结论时仍需记录实际查看的 upstream commit，并回到 nano 当前代码和规范核实。

| 参考项目 | 本地路径 | 主要参考面 |
|---|---|---|
| Claude Code | `~/Repos/opensource-hub/claude-code` | agent core、coding agent harness |
| Codex CLI | `~/Repos/opensource-hub/codex` | coding agent core，与 Claude Code 对照 |
| openclaw | `~/Repos/opensource-hub/openclaw` | 多 channel 个人助手、heartbeat、cron、identity/soul |
| hermes-agent | `~/Repos/opensource-hub/self-evolution/hermes-agent` | 自进化、skills、子 agent、多终端 |
| opencode | `~/Repos/opensource-hub/opencode` | 多 provider/客户端、hook、共享 agent 内核 |
| Better Harness | `~/Repos/opensource-hub/better-harness` | Repository Harness 的工作循环、环境、反馈、门禁与变更安全 |
| dsh-superagent-prototype | `~/Repos/opensource-hub/dsh-superagent-prototype` | Global Agent 内部派工设计可参考其主会话路由、按 Ticket 分配独立执行会话、执行结果回报和中断恢复。 |
| Raft | `~/Repos/opensource-hub/raft-source` | 内部子 Agent 的分工与交付，以及共享工作区中具名 Agent 的任务分配、领取和消息触达。 |
| Linger | `~/Repos/opensource-hub/linger` | 本地个人助手（Another Me）、三层记忆与实体 Wiki、主动性隐式规则学习、Meta/AlterEgo 任务委派与内部记忆评测。 |
| Orca | `~/Repos/opensource-hub/orca` | Agent IDE（桌面 + 移动端伴侣 + 远程/SSH/云端执行）、多 Agent 编排与并行 worktree、Chat UI 与原生 CLI 切换、Bot（Slack/Linear/GitHub）协作与 Diff 行级批注反馈。 |

## 记录一次比较

研究页至少记录：

```text
recorded_at: <date>
nano_commit: <full sha>
upstream: <name>
upstream_commit: <full sha | not recorded>
scope: <files / subsystem / question>
current_landing: <nano code/spec/workflow | pending review>
```

本地路径只负责可发现性，不代表当前 checkout 就是历史研究使用的版本。缺少历史 upstream commit 时保留 `not recorded`，并限制结论的可复现性。
