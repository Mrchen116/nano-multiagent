# bugfix-1123 更新或换址中断后释放在线分区

## Relations

- Related: feat-596-node-update、feat-985-lan-address-update

## 原始报告

> 我在 3823f183c 对应代码运行真实 RuntimePartitions + 两个真实 RuntimeClient (ordinary+PA) 准备成功后仅杀掉隔离 PA 子进程，resumeChange('update') 返回、Node 已清 operationId，但普通模型操作仍报 Runtime is held for update，事件源保持 paused；即便重启 PA，新操作 prepare 仍 false，给存活 ordinary 发送匹配 id release 立即恢复。

## 现象 / 复现

在隔离普通和个人助手分区完成准备后中止个人助手，再取消更新。检查普通模型快照、事件源及个人助手重启后的下一次准备。

## 根因

a9fc640ee2 的单运行时可用性检查在 cf1befff9 引入多分区后仍套在整个恢复路径外，导致一个分区失联就跳过全部释放和事件源恢复。分区层已能向在线分区分别释放。feat-596 要求取消后恢复接入，feat-985 复用同一屏障且无法确认空闲时不得切换。保持准备前后忙碌检查、匹配操作编号、停机和事件源权限边界，真实释放异常须向上传递。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| Node | 是否释放在线分区且不误解新锁、不误报异常、保留停机及忙碌限制 | 独立代码审查 | 分区回归与隔离子进程探针 |

关键旅程不录屏。故障发生在后台进程间，使用模型快照与准备结果验证，不操作真实升级。
