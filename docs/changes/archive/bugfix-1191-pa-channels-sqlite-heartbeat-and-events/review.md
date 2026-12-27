# bugfix-1191: 修复 PA/Channels SQLite 锁超时、HEARTBEAT CRLF/BOM、事件源启动失败残留、长休眠定时调度与渠道凭据/微信 Windows 缺陷 — 审查记录

- **Change Unit**: `bugfix-1191-pa-channels-sqlite-heartbeat-and-events` (Bugfix lite)
- **Executed Base**: `66c80c9f565ebaa7b1aef7ac21b531fa60d7e0bb`
- **Pre-Fix Reviewed HEAD**: `55659b37d0ca220a24986dd5c63344e132abff47`
- **Reviewed HEAD (`validated_at`)**: `92362772575d428902dc953ebfbe0c616032bd21`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, subagent `bb1a74a1-ced0-457e-94ee-8f6a5ef1a86d`)
- **Overall Verdict**: `Approved`

## 审查结果表

| 维度 | 判断 | 依据 |
|---|---|---|
| 长休眠定时调度 `resolveDueOccurrence`（`recurrence.ts`） | pass | `every` 闭式求解 + 其余周期 `O(log Δt)` 单调二分，涵盖 DST / `COUNT` / `UNTIL` / 4 位年份边界，新增 4 组长休眠用例全过 |
| 事件源启动失败回滚（`event-sources.ts`、`event-source-types.ts`） | pass | `startItem()` 失败按 `incarnation` 清除 `this.instances` 并调 `runtime.stop()`，同 revision reconcile 真实重试，类型拆分后源码规模 0 阻断 |
| `HEARTBEAT.md` CRLF/BOM 与 SQLite `busy_timeout` | pass | `heartbeatTasks()` 入口剥 BOM 与 CRLF 归一；全部 8 个 PA SQLite 存储与 WeChat 读写/只读连接均在 WAL 前设置 `PRAGMA busy_timeout=5000;` |
| `ChannelKey` Windows ACL 与 WeChat 文件名/清理加固 | pass | 新建私钥先对空 `.tmp` 加 owner-only NTFS DACL 并回读校验，再写入与重命名且异常回滚；`sanitizeWeChatFileName` 覆盖复合后缀保留设备名与截断后尾部空格/点 |
| 依赖边界与类型检查 | pass | 4 个受影响包构建 0 错误，`check_source_size.py` 0 阻断，契约 pytest 19/19 通过 |
| 契约 Delta 对齐 | no spec delta | Bugfix lite 内部调度、存储与渠道可靠性修复，无外部协议或行为契约变更 |

## 审查发现处置

- `[HIGH][F1]` `packages/channels/src/wechat/inbound.ts:25-40`：`sanitizeWeChatFileName()` 未拦截 `CON.tar.gz` 等复合后缀保留设备名，且在 `.slice(...)` 之前剥离 `[. ]+$` 会在截断后重新引入尾随空格。已在 `923627725` 改为截断后再去尾随点/空格，并按首点前段匹配保留设备名，补齐全部回归用例，闭环复审确认 **closed**。
- `[MEDIUM][F2]` `packages/channels/src/channel-credentials.ts:31-42,99-131`：Windows 新建密钥先写盘重命名再设 ACL 存在明文宽权限暴露窗口与失败不回滚风险，且缺少 `GetAccessControl()` 回读验证。已在 `923627725` 改为先对空 `.tmp` 施加并校验 owner-only DACL，再写入与原子重命名（异常回滚删除 `.tmp`），重载旧密钥继续修复 ACL，闭环复审确认 **closed**。
- `[LOW][Note]` `packages/cli-runtime/tests/windows-recurrence-long-sleep.test.ts`：补充显式 `UNTIL` RRULE 回归用例，闭环复审确认 **closed**。

## 流程收口

- **总评**: `Approved`
- **开放问题**: 无
