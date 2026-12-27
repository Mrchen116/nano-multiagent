# bugfix-1124 桌面历史恢复审查

## 范围与版本

- 范围见 fix.md。首轮 executed_base 为 3823f183c，validated_at 为 dc7841c5e，复核 979558b6c 与 d33e19337。
- effective_base 为 ed1212871，effective_through: 77e92ec9a。上游 #911 只调整 DSH 新工作区目录挂载、测试及文档，未改变桌面历史读写、身份或恢复路径。同步后复核保留原结论。
- 整体结论为 Approved。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 其他聊天变更后重新核对 | change-code-review，独立 history_review，full 与 closure | pass | desktop-history-recovery.test.tsx 延迟首次响应，单次及连续变更后共两次核对，最终按最后代际写入 |
| 失效与权限 | 同一独立审查者，full 与 closure | pass | 核对 read_history.rs、host_server/history.rs 和视口 retire。失权、撤回、清空、切号或离开视口后不重试旧文字 |
| 规范 | 同一独立审查者，契约核对 | no spec delta | 恢复 desktop-client.md 部分核对暂时失败的既有保证，无随包能力改动 |

## Findings 与关闭

- F1，dc7841c5e，恢复先于 B 失效开始时可能以旧代际重试，写入被拒后仍记完成。独立反例只写暂停。979558b6c 等待本地队列后单事件复核通过。
- F2，979558b6c，等待过程中 D 入队仍可能漏存。独立反例仅写两次暂停。d33e19337 等待新增失效完成后重试，独立复核 77e92ec9a 的单、双事件对照和两文件 32 项结果，均关闭。

## 流程收口

- 开放问题：无
- 最终 delta 校对为 no spec delta。仅修复缓存时序，无 UI 操作变化。以受控响应和写入记录复核，不录屏。
- 未启动真实服务，测试进程结束。保留工作树至合入。原生 Windows 联验由主线程安排，未以模拟宿主代替实机结论。
