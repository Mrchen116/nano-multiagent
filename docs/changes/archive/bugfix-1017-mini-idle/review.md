# Mini 空闲窗口审查
- validated_at: 971660110
- executed_base: db7201bc7
- 结论 Approved，no spec delta。仅开发工具，五端产品行为无变化。

| 问题 | 能力与执行者 | 判断 | 证据与限制 |
|---|---|---|---|
| 空闲率、拒接及保护 | change-code-review 独立 ci_review | Approved | 独立运行 49 项 Mini 测试，实测 macOS iostat 第二条报告第三列为空闲率。心跳周期小于 15 秒有效期。保留请求窗口复验、磁盘和内存保护。未亲自操作 Mini。 |
| #803 集成 | change-code-review 独立 ci_review | Approved | b50f6f73b 和 5ecc5e021 的候选树 020fb1214 已有 #797 的 npm ci、TypeScript 和 iOS 构建交集。真实运行 50282121546 已含 #797，和候选树仅差首文档。实机验证见 fix.md。 |
- effective_base: 0c078bafc
- validated_at: 9ab2f2026
- ci_review 补审 #798 增量 Approved。合入 #803 后目标树 9a24a9a54，与 a31b30a22 + 5ecc5e021 候选一致。引用菜单和请求体测试属于原 NanoIMTests 完整目标，未引入新权限。本单以 0c078bafc 为基线整理后组合树 f5231d4f 未变。该树 CI/Mini 合同 178 项通过，Ruff 和文档检查通过。GitHub 上 #803 的 Mini 实跑早于 #798，未将它计为新组合的原生验证。
