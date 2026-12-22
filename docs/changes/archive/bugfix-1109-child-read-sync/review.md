# bugfix-1109 Global 子任务读取同步审查

## 范围与版本

- executed_base: `f80bbfc79bc0c2f81def4e118185bfcc0166de45`
- validated_at: `4748ba13b015419ea78925a6962cda60d767cc40`
- effective_base: `1a6806dbd980fa5f6314be4b699698258a45820c`
- effective_through: `56a476da6d9b11465130419b73aec4dc9cfd7383`
- 仅 [fix](fix.md) 与 global-child-tools.test.ts 中的原生权限用例。独立 change-code-review 审查者 read_review 全量审查结论 Approved。

## 审查结果

| 问题 | 能力和执行者 | 判断 | 决定性证据与边界 |
|---|---|---|---|
| 旧测试误判与复现 | change-code-review 独立审查 | pass | 已核对第四轮 5.txt 的 568、1571–1593 及本机注入日志。原用例已见子任务启动且工具表含 read，调用仍未发出时标记等待就可过期。Windows 原件和新旧对照见 fix。原事故没有子任务分段，无法指定当次实际阻塞位置。 |
| 真实读取、撤回、接收与隔离 | change-code-review 独立审查 | pass | 新同步捕获真实子任务 read ID，双工具集、预执行、handoff、usage、根撤回与新输入、绑定同一调用结果及单一后代仍有检查。读取拒绝负控返回 isError true，击中预期断言。独立 macOS 目标 1/1，2.39s。 |
| Windows 版本与覆盖 | change-code-review 独立审查 | pass | 原版取证与基线测试 blob 均为 31126bbb，新版和首轮受审 24d5db606 均为 4cb0defda，末轮只改第一组 Work 目录观察。未注入全文件 8/8 与同延迟 1/1 分开计数；新增 8s 子调用准备上限，其余限时未放宽。 |
| Work 目录增量 | change-code-review 独立审查，delta 和 closure | pass | Native 精确三个 ID，Super 不显示二级，错误和持续不可用均失败。独立首读 stat 慢成功 1/1 和首读暂时不可用恢复 1/1，作者持续不可用反例按预期失败，全文件 8/8。原 Linux 失败日志只给 ID，未确定是同一底层原因。 |
| 项目门禁 | 实施者 | pass | macOS 8/8、18 项命名和依赖检查、生成契约、iOS runtime、inventory（54 条请求全部挂载）和文档检查通过。 |
| 最终契约校对 | change-code-review 独立审查 | no spec delta | 保持 Global 根和 Worker 的原有工具范围及工作交接语义，无生产与客户端变更。 |

## 增量审查

首轮批准后 PR 第五片失败，见 fix。对 c1c72dcca 的独立审查要求修改，因默认 1 秒的 waitUntil 也约束了正常目录分页，延迟 1350ms 的有效 stat 即可复现。4748ba13b 移除附加计时，只对暂不可用重读一次，其他异常直接失败。独立复核关闭该问题，最终 Approved。

## 流程收口

- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta
- 版本变化：Windows 取证后首组目录检查增量在 macOS 实验和复核，原目标第八例无变化。同步 #896 只涉及 IM 夹具、inventory 和归档，未改 DSH 原生工具和测试。未重跑 Windows 全六片。
- 无界面改动，不录屏。仅交付本单草稿 PR。
