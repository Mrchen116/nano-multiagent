# bugfix-1109 Global 子任务读取与根工具撤回的同步

## 原始报告

> 组合 51170897105 报告与原始证据 /private/tmp/win-six-round4.8mGF5B4e/report.md。#894 已合入，目前 global-child-tools 399 行在本轮 Windows 全量未读到 child-reading 标记。
> 禁止简单延长等待或跳过。

## 现象 / 复现

[Windows 第四轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51170897105/job/158040146588) 片内单 worker，前七例通过。第八例 10.178s 后在 global-child-tools.test.ts:399 读到空串，未进入撤回阶段。前三轮同名用例 16.557、10.691、8.757s 均通过。全例期限 30s。

基线 f80bbfc79，Node 24.22.1，本机原用例正常通过。对照实验只在隔离子进程中延迟首次模型回合写 child-tools.json 约 1.35s，真实 DSH 子任务进入 turn/start 且已拿到 read，仍复现相同的 399 行错误。原始 Windows 未分段，不能反推该次具体卡点。

## 根因

feat-705 要求主 Agent 在委派后仍能处理新输入，一级 Worker 保持独立的原生工具范围。参见 [分层契约](../../../specs/gateway/global-agent.md) 和 [原需求](../feat-705-global-task-delegation/spec.md)。45cd9117c 引入测试时，session.submit 只确认受理，却立即用默认一秒轮询覆盖委派、子任务启动、首轮工具解析、调用与预执行，并把所有读错误替换成空串。原生读取尚未开始也会报成标记值错误。原成功条件还没有把结果关联到被挂起的具体调用。

只改本文件中子任务事件与可见性验证的同步。区分子任务实际开始调用 read 与进入预执行阻塞点，保留标记值、活跃子任务阻断 handoff、根 usage、撤回、新输入、子工具、单一原生后代和成功结果。原有全例、读取标记和产品时限不变。无生产代码、协议、模型输入或权限变更，no spec delta。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| DSH | 同步是否命中真实子调用，能否挡住失权或未成功读取，是否保留根限制 | change-code-review | 独立复核原始报告、延迟反例、负向权限结果以及 macOS 和 Windows 全文件 |

关键旅程录屏不适用，仅改现有后端测试。

## 修复

0250c94d8 仅修改 global-child-tools 第八例。先确认根有 read，再用已有 nativeChildren 等待父会话为 root 的真实子调用，记录子会话 ID 和 read 调用 ID。新增此阶段最多 8 秒。随后单独读取预执行标记，保留原 1 秒期限，不再把读取异常都转成空串。根工具撤回仍限 8 秒，继续验证 handoff 忙因、usage 不占用、根接收 release 和单个原生后代。

将读取前和下一轮子工具集写入独立文件，避免覆盖竞态，分别检查 read。检查返回值时只接受同一调用 ID 且 isError 为 false 的非投影结果。根接收标记仍限 1 秒，整例仍限 30 秒。无平台分支、全局超时或生产代码变化。24d5db606 移除取证工作流。

## 验证

- Windows 2025 在首轮子模型响应发出 read 之前注入 1350ms，旧版 [7772e9106](https://github.com/Mrchen116/nano-multiagent/actions/runs/51177266637/job/158062248458) 用时 9508ms，在 399 行复现空串；新版 [0250c94d8](https://github.com/Mrchen116/nano-multiagent/actions/runs/51177376692/job/158062623810) 同条件 10017ms 通过。同一新版先运行未注入的全文件 8/8，目标 8650ms。
- macOS 全文件 8/8，受控慢启动 1/1。负控让子任务从预执行阻塞恢复后实际拒绝 read，测试在对应调用结果的 isError 断言失败，未跳过权限约束。未执行真实外网业务或完整六片。

## 同文件 PR 验证新增的子任务观测问题

[PR #900 第 5 片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51178723265/job/158067487730) 在第一个 Native PA 场景仅收到两个 Work ID，期望三个。原始测试已捕获三个子任务的回合和模型记录，但把原生 turn/end 与可完整读取的 Work 目录混为一谈，且只比较 ID，一级 diagnostic 自身也会被当成有效记录。

DescendantReader.scan 在子记录暂不可取时输出 unavailable 诊断，不能展开其下级。GlobalAgent.projectChildren 将此视为未完成。对首次 session.work.children 读子会话元数据注入暂时 EBUSY，真实目录返回两个诊断，复现同一 132 行错误。原 CI 只列 ID，不断定当时的底层错误。保留完整 ID 集与 Super 隐藏下级的要求，仅在目录明确暂不可用时有界重新读取。越界 ID、其他诊断、RPC 失败和缺少记录均不得被忽略，持续不可用须失败。复验纳入现有独立审查。

4748ba13b 只对明确的 unavailable 诊断复扫一次，复扫前逐项检查 ID 未越过预期范围且没有其他诊断。无诊断的缺项直接失败，最终精确比较全部 ID、拒绝任何诊断。保留原 40 秒整例与 RPC 时限，不扩大 Work 可见范围。

macOS 注入首次暂时不可用时，复扫得到 3 个真实子会话，持续不可用则在无诊断断言失败。一次成功的元数据读取推迟返回 1350ms，仍一次读取完成，修后全文件通过 8/8。该增量只改第一组的目录观察，第八例与此前 Windows 验证版本相同。
