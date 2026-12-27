# Mini 构建路径独立审查

## 范围与版本

- executed_base / effective_base 为 290dd68c63e023db27be32f280ff99c90c6c0866。同步时目标分支未前进。
- validated_at: 75690449eefaead9556ec92a39d513ebdfe890cc
- review1159 独立审查代码、部署说明、测试和 worker.py 到 run.sh 的实际调用，Approved。

## 审查结果

| 范围 | 判断 | 证据 |
|---|---|---|
| M1-fix 路径解析与隔离 | pass | 独立运行存储契约 19 项通过。核对 Mini 工具版本、路径、目录列举及控制文件拒绝结果，见 [验证](fix.md#验证)。 |
| 产品行为 | no spec delta | 仅 CI 沙箱及工具部署说明，无用户端契约变化。 |

## 流程收口

- 开放问题：无
- 结论：Approved

## 外盘临时写入复审

- effective_base 为 4c922bb25，合并 #936 的客户端与服务端增量未修改 Mini 规则和任务入口。
- effective_through: 16bdf00b358a3118172b79af6bc396a431b39e63
- review1159 对 a32055491..16bdf00b3 独立复审 Approved。复核实际 UID 和临时目录权限、原始 Xcode 失败日志、账户内原子替换和跨账户隔离。独立运行存储契约 19 项通过。无产品契约变化。

## 输入同步增量复审

- effective_base 为 527dace55，仅新增 bugfix-1161 首文档。
- effective_through: 3bd7886ee8a28b1b1b0c87ba389f259c393a06c3
- review1159 对 10e499e5f..3bd7886ee 独立复审 Approved。用 #952 原树复现旧版拒绝，新版恢复 677 项，改样本后命中 673 项。文件或祖先目录被换为链接时拒绝。同步契约复跑 10 项通过，无产品契约变化。
