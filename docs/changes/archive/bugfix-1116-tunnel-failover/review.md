# bugfix-1116 生产隧道恢复审查

## 范围与版本

- 需求及复现见 [fix.md](fix.md)，仅涉及生产隧道、测试、部署指引。
- executed_base: 46df09d7051c351d2f2d4d7348e39e29bb2679dd
- validated_at: 51995addaaa7102ddccea95f2f28108da35c860f
- effective_base 与 executed_base 相同，effective_through 与 validated_at 相同。同步时 develop 无新增变更，沿用独立复验结果。
- 整体结论 Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 物理出口切换、虚拟路由拦截与恢复 | change-code-review 独立 reviewer，完整审查及补验 | pass | 独立复跑 test_prod_tunnel_health.py 和 test_production_http_probe.py 共 11 项。模拟 Wi-Fi 旧版预检退出 1，新版退出 0。路由接口单独变化使稳定性采样失败。 |
| 旧版恢复操作与常规部署保护 | 同一 reviewer 复验 | aligned | 部署 skill 和 runbook 仅对旧版因 en0 限制停运且符合恢复条件时允许单独升级守护脚本。 |
| 业务与客户端契约 | 主执行者自检 | no spec delta | 仅修改部署入口。生产拓扑已同步，IM、Gateway、鉴权、客户端协议未变。 |

## Findings 与关闭

原手册的双门禁会卡住旧版 Wi-Fi 故障恢复。51995adda 限定例外后经独立复验关闭，无遗留发现。

## 流程收口

- 开放问题：无
- 最终 delta 校对：运维文档与实际入口一致。脚本格式化前后 AST 相同。
- 关键旅程录屏不适用，后台进程通过公网和连接状态验证。未在生产人为切换网卡。
- 本地测试服务已退出。保留 PR worktree 到合入后。持续采样为生产恢复验收，由部署方独立记录。
