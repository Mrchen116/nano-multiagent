# M1 一次性部署迁移隔离演练证据

- **演练脚本**：临时隔离演练脚本（在仓外 `tmpdir` 中使用真实 `apps/im-server/src/schema.sql`、`yaml` 与 `@nano/product-contracts/configuration` `agentConfigurationFingerprint` 执行，执行后清理临时目录）
- **演练结论**：**PASS**（`ok: true`）

## 覆盖场景与结果摘要

| 检查项 | 预期 | 实测结果 |
|---|---|---|
| 迁移前盘点 | 命中旧 `agent_profiles`（7 条）、旧 `configuration` 快照（1 条）+ 缺 `status` 旧 `cron` 快照（1 条）、Node YAML（7 条） | `legacyProfiles: 7, legacySnapshots: 2, legacyYamlAgents: 7` |
| 在途配置操作检查 | `agent_config_operations` 在途计数为 `0` | `0` |
| 单含 `schedule_update` | 原地替换为 `schedule_view, schedule_edit` 并保留原顺序 | `["read","schedule_create","schedule_view","schedule_edit","bash"]`，IM DB 与 Node YAML 指纹一致（`66a69c10...`） |
| 单含 `schedule_delete` | 原地替换为 `schedule_view, schedule_edit` | `["schedule_view","schedule_edit","read"]`，双侧指纹一致（`1bbc2719...`） |
| 混含 6 项旧工具（含 PA） | 首个 `EDIT_LEGACY` 处插入 `schedule_view, schedule_edit`，移除全部 4 个 retired 项并去重 | `["task_graph","schedule_create","schedule_list","schedule_view","schedule_edit"]`，双侧指纹一致（`d9bbbdd3...`）；PA 双侧指纹一致（`eb6fc9f0...`） |
| 仅含 `schedule_run`/`schedule_history` | 仅移除，**绝不越权补入** `schedule_view`/`schedule_edit` | `["read","write"]`，双侧指纹一致（`fc61b603...`） |
| 显式空 `[]`、离线 `is_stale=1`、已停用 Agent、现代 4 工具 | 空数组与现代条目不动；离线与已停用条目完成转换且双侧指纹一致 | 全部 9 组 `parity: true` |
| 快照精准清理 | 删除旧 `configuration` 快照及缺 `status` 的旧 `cron` 快照；**保留**已含三态 `status` 的新版 `cron` 快照 | `deletedSnapshots: 2`，`remainingNewCronSnapshots: 1`（`update-only` `status: "active"` 完好） |
| 中断续跑（DB + Node1 后中断，续跑 Node2） | Pass 2 对 DB 与 Node1 零修改，仅完成 Node2 剩余 3 条 | `resumePass2: { db: { updatedRows: 0, deletedSnapshots: 0 }, node1: 0, node2: 3 }` |
| 重复幂等（Pass 3）与跳过判据 | 二次/三次执行零修改；迁移后盘点三项全为 `0` | `idempotentPass3: { dbUpdated: 0, node1Updated: 0, node2Updated: 0 }`，`postInventory: { legacyProfiles: 0, legacySnapshots: 0 }` |
| 仓外备份还原回滚 | 还原后 IM DB 与 Node YAML 完整回到迁移前状态 | `rollbackRestoredLegacyProfiles: 7` |
