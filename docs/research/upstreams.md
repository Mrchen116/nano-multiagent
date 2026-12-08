# Upstream Reference Repositories

这些仓库用于比较实现、验证设计假设和诊断行为。它们是研究输入；引用结论时仍需记录实际查看的 upstream commit，并回到 nano 当前代码和规范核实。

下表路径相对于本机 `reference_root`（见 [本机开发配置](../development/local-development.md#本机开发配置)）。未配置时可以查看 `~/Repos/opensource-hub`，仍需确认目录真实存在。`python3 scripts/dev_host.py check` 只报告 `reference_root` 是否存在，不证明其中某个仓库的 commit。

| 参考项目 | 相对路径 | 主要参考面 |
|---|---|---|
| Claude Code | `claude-code` | agent core、coding agent harness |
| Codex CLI | `codex` | coding agent core，与 Claude Code 对照 |
| openclaw | `openclaw` | 多 channel 个人助手、heartbeat、cron、identity/soul |
| hermes-agent | `self-evolution/hermes-agent` | 自进化、skills、子 agent、多终端 |
| opencode | `opencode` | 多 provider/客户端、hook、共享 agent 内核 |
| Better Harness | `better-harness` | Repository Harness 的工作循环、环境、反馈、门禁与变更安全 |
| dsh-superagent-prototype | `dsh-superagent-prototype` | Global Agent 内部派工设计可参考其主会话路由、按 Ticket 分配独立执行会话、执行结果回报和中断恢复。 |
| Raft | `raft-source` | 内部子 Agent 的分工与交付，以及共享工作区中具名 Agent 的任务分配、领取和消息触达。 |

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
