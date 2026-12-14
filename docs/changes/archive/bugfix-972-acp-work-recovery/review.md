# bugfix-972 恢复链审查

## 范围与版本
- validated_at: 1128806d8
- executed_base / effective_base 为 b1495be56，validated_at / effective_through 为 1128806d8。首轮 b00526b74，补验包含快照演练和五端矩阵。目标 develop 未推进，交付仅追加审查归档。
- 整体结论 Approved。覆盖 incident 和 design 的 M1-recovery。

## 审查结果
| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
|ACP 恢复语义、写入及离线原位修复|change-code-review，独立 review，full|pass|SDK 1.4.0 Schema、acp-driver 与 store/inbox 读写、脚本事务和部署边界。拒绝显式冲突，IM 不允许任意替换。|
|真实驱动休眠、历史与用户 Work|product-journey-review，独立 review，full|pass|Node 24.22.1 独立复跑 packages/cli-runtime/tests/main-engine-recovery.test.ts 和 apps/im-server/tests/e2e/work-registration-recovery.test.ts 共 29 项。持久 ACP 测试子进程三轮、真实 IM 进程认证 HTTP 传输，3205→3228，两 Agent 各补 11 条，重启后 3229，两个用户 Work API 均 current。|
|契约归并|change-code-review，独立 review|no spec delta|沿用 gateway/global-agent 失联恢复和 im/agent-work 不遗漏、主会话唯一性保证。|
|回归与构建|主 Agent 自检|pass|b00526b74 下两个运行包 CLI 与 PA 全部测试和 IM work-sync、work-production-chain、relay-recovery、work-registration-recovery 合计 628 项，依赖契约 16 项。pnpm build、typecheck、check:client-contracts、inventory:contracts、check:ios-runtime 通过。1128806d8 仅补演练和文档，复跑受影响测试通过。|

## Findings 与关闭
独立审查发现首轮 409 场景未演练本地身份误改后的快照还原。1128806d8 用一致副本修改本地主 ID、确认中心拒绝、还原原主并核实唯一性。积压出现后停止还原，保留新增工作。独立复验关闭。生产为人工核查，脚本只修指定注册。
## 流程收口
- 开放问题：无
- 最终 delta 校对：独立审查通过，归档无产品变化。Preview 66b54ed09 经临时索引检查不能直接套用，驱动恢复逻辑、测试夹具和 Inbox 上下文不同。
- 关键旅程录屏：本机缺内网 CodeAgentCLI，未录 Windows Desktop，未验证私有模型与 WSL。Work 后台补传以用户接口核对。
- 回收：测试关闭隔离进程和临时库，保留 PR worktree。仅交付草稿，不合入、不部署、不写现场。

## PR #757 CI 增量复审

- validated_at: 719eec7d7
- 独立 change-code-review（review，patch，81afbb844..719eec7d7）Approved。Windows 作业 151456750104 在进入宿主测试前解析失败。保留 Actions 选路与两组退出码检查，仅 PowerShell 内部两处使用 -ne。新增契约检查修前失败，修后本地 129 项通过，独立复跑选路契约 102 项通过。此次变更不涉及产品实现，保留前述验证。
