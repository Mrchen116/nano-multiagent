# bugfix-1109 Global 子任务读取与根工具撤回的同步

## 原始报告

> 组合 51170897105 报告与原始证据 /private/tmp/win-six-round4.8mGF5B4e/report.md。#894 已合入，目前 global-child-tools 399 行在本轮 Windows 全量未读到 child-reading 标记。
> 禁止简单延长等待或跳过。

## 现象 / 复现

[Windows 第四轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51170897105/job/158040146588) 片内单 worker，前七例通过。第八例 10.178s 后在 global-child-tools.test.ts:399 读到空串，未进入撤回阶段。前三轮同名用例 16.557、10.691、8.757s 均通过。全例期限 30s。

基线 f80bbfc79，Node 24.22.1，本机原用例正常通过。对照实验只在隔离子进程中延迟首次模型回合写 child-tools.json 约 1.35s，真实 DSH 子任务进入 turn/start 且已拿到 read，仍复现相同的 399 行错误。原始 Windows 未分段，不能反推该次具体卡点。

## 根因

feat-705 要求主 Agent 在委派后仍能处理新输入，一级 Worker 保持独立的原生工具范围。参见 [分层契约](../../specs/gateway/global-agent.md) 和 [原需求](../archive/feat-705-global-task-delegation/spec.md)。45cd9117c 引入测试时，session.submit 只确认受理，却立即用默认一秒轮询覆盖委派、子任务启动、首轮工具解析、调用与预执行，并把所有读错误替换成空串。原生读取尚未开始也会报成标记值错误。原成功条件还没有把结果关联到被挂起的具体调用。

只改该用例的同步和验证。区分子任务实际开始调用 read 与进入预执行阻塞点，保留标记值、活跃子任务阻断 handoff、根 usage、撤回、新输入、子工具、单一原生后代和成功结果。原有全例、读取标记和产品时限不变。无生产代码、协议、模型输入或权限变更，no spec delta。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| DSH | 同步是否命中真实子调用，能否挡住失权或未成功读取，是否保留根限制 | change-code-review | 独立复核原始报告、延迟反例、负向权限结果以及 macOS 和 Windows 全文件 |

关键旅程录屏不适用，仅改现有后端测试。
