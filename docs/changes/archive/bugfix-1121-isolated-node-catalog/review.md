# bugfix-1121 隔离节点目录审查

## 范围与版本

- 需求与约束见 [fix.md](fix.md)。
- executed_base: 3823f183cea9412541ed57e44972500150ff7234。
- validated_at: c4b8ce3fcf1659f4ac496acd8b158cc2ab5bee4c。后续仅记录证据和归档。
- 整体结论为 Approved。

## 审查结果

| 问题 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 挂载范围与授权 | 独立代码审查 review | pass | capability-requests.ts 的节点入口到 index.ts 创建临时 home，workspace-tools.ts 的直接挂载路径无需初始化 owner，真实 home 目录仍用完整路径。 |
| 声明扩展和工具顺序 | 独立代码审查 review 复核跨进程证据 | pass | agent-config.ts 保留声明加载与调度等待。复核 fresh-workspace-catalog.test.ts 的旧版失败、修复通过及移除等待后的失败日志。 |
| 请求语义 | 独立代码审查 review | no spec delta | 未修改权限、预览选择、请求期限、取消或清理，未更改共享接口或客户端。 |

## Findings 与关闭

独立审查未发现需修正的问题。审查者复核原始记录，未独立复跑。

## 流程收口

- 开放问题：无
- 受审产品代码和测试保持不变。没有客户端契约变化，无需归并 spec。
- 限于内部挂载路径，跨进程验证不涉及界面操作，不录屏。Windows 实机性能与向导联验由主线程另行执行，本次不声明实机提速。
- 测试 fixture 自行关闭子进程并删除临时目录。开发工作树保留到合入。
