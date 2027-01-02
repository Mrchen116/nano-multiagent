# M2 交接修复进展

## 完成

- 主 PA 复用已有消息、用户和受托业务短引用。失败通知与话题根、成员与任务相关人、账号、邀请、事件源、设备和工作会话均按业务字段转换。邀请码、原文、请求键和原生定时安排 ID 不变。
- 轮询已经受理的操作时若回包丢失，返回原操作引用及请求键。首调失联、主动查询报错和取消等待沿用原处理。
- 精确中断先认领，只存终态回执。收到 pending 后重建执行服务、只查或重放原请求都不再发中断。没有可归因终态时仍报告待核实，不能仅凭当前空闲推断原轮次被中断。

## 验证

基于 6720d74c1、Node 24.22.1。先加回归，修前失败四项。主 PA 经 read_messages 取得的八位短值被原样转给 IM，成员、任务和话题仍有长引用，等待时丢失操作引用，节点把 pending 写进只追加的结果表。

- `vitest run --no-cache packages/personal-assistant/tests/{agent-management,tool-references,personal-assistant,task-execution,global-agent}.test.ts` 通过 142 项。tool-references 的 reuses read_messages 用例经 GlobalAgent.call、ToolReferences 和 PersonalAssistant.operate 发出重试和查询，两次送至 Relay 的都是原通知 UUID、原会话及受信 PA 身份。轮询丢包时仅一次请求和一次状态查询。
- `vitest run --no-cache --maxWorkers=1 apps/im-server/tests/{pa-account-operations,pa-work-operations}.test.ts` 通过 10 项。核对失败提示授权、本人确认、实际重试结果及中断对账。
- `tsc -p packages/personal-assistant/tsconfig.contracts.json` 与 `git diff --check` 通过。节点工具路径用受控 Relay 回包，IM 用独立数据库用例。本轮没有启动真实模型或跨进程 Relay。
