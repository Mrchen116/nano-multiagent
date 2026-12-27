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

## 修复

M1-fix（deb94282b）把更新和换址的接入控制提取为可直接测试的 createChangeGate。恢复时将操作编号交给 RuntimePartitions 释放在线分区。完整业务重放仍要求全部可用，事件源通过既有管理器独立恢复，继续检查停机、授权和启用状态。释放抛错仍清本地标记并上抛，调用方不会收到成功。

## 验证

- 基线 3823f183c 和修后在 macOS 使用独立目录、真实 RuntimePartitions 和两个 RuntimeClient，准备后仅终止临时 PA。修前普通模型快照被锁、事件源暂停、重启 PA 后再次准备失败。修后普通模型快照立即成功，恢复事件源回调被调用，重启 PA 后可再次准备。旧编号直接释放返回 released=false，旧恢复回调也未解新锁，新编号恢复后快照成功。
- Node 24.22.1，pnpm --filter @nano/node build 通过。Vitest 运行 runtime-partitions、personal-runtime-recovery、node-updater、local-node-service、update-process、node-windows-and-ready-fixes 和 update-barrier-native，7 文件 45 项通过。包含反方向失联、忙碌复查、停机及在线释放异常。运行时依赖契约 16 项通过。
- 事件源使用替身观察暂停与恢复调用。未连接真实外部事件源，未实际升级或换址。Windows 实机联验由上游统一执行。

- 独立审查补充旧释放响应在重连后迟到的场景。修前新增断言失败，c3921ca55 仅清匹配标记并跳过对新锁的恢复，分区测试 25 项通过。
