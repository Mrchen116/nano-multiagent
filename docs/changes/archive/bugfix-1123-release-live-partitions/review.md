# bugfix-1123 分区恢复审查

## 范围与版本

- 对照 fix.md 复核更新和换址共享的接入与恢复逻辑。
- executed_base:  3823f183cea9412541ed57e44972500150ff7234。
- effective_base: ed121287186c89c8930d7b36b6d08b913317f157
- effective_through: 48a209e916507f444578b25bd710fd5724abc629
- 同步 #911 的隔离目录预览挂载及调度工具注册顺序，未修改更新 RPC、分区或 Node 接入路径，保留审查裁决。
- validated_at:  c3921ca55c8509a7fb07c6fc69b8794e7edc1d03。其后仅归档修复与审查记录。
- 整体结论为 Approved。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 单分区失联时释放、恢复与再次准备 | change-code-review，独立 reviewer，首轮和补验 | pass | 隔离双 RuntimeClient 探针显示 PA 退出后普通模型快照成功，PA 重启后再次准备成功。runtime-partitions.test.ts 覆盖双向掉线和事件源回调 |
| 旧编号、停机、忙碌及拒绝 | 独立 reviewer，代码与测试复核 | pass | change-gate.ts 及 runtime-partitions.test.ts，独立复跑 Node 24.22.1 分区测试 25 项通过。在线 RPC 异常上抛，不运行成功恢复 |
| 权限及契约 | 独立 reviewer，调用链校对 | no spec delta | 仍委托原事件源管理器过滤已关闭、撤权或停用来源，准备检查不放宽，恢复既有 service-lifecycle 行为 |

## Findings 与关闭

R1 首轮 deb94282b 的结论为 Changes Requested。旧 release 等待时重连并成功准备新操作，旧响应会清空新锁和恢复事件源。独立探针复现，新增测试修前在 updating 断言失败。c3921ca55 仅清除匹配标记并在新操作持锁时退出。独立 reviewer 复核差异并重跑 25 项通过，R1 已关闭。

## 流程收口

- 重要目标和关键设计覆盖见上表。
- 开放问题：无
- 最终 delta 校对：无契约变更。补验覆盖迟到响应，其他调用链未变。
- 关键旅程录屏不适用，后台进程使用隔离实测与回调记录。
- 探针仅使用临时进程和目录，完成后回收。
- 本轮交付至草稿 PR。Windows 实机联验另由上游安排，不含升级、部署或合入。
