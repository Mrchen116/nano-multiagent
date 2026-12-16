# feat-995 一次性生产部署迁移提示词：为既有 PA 双端补齐 `node_management` 工具权限

> 适用范围与对象：仅适用于将包含 `feat-995-pa-settings-management` 完整实现（M1）的版本发布至个人生产环境（IM 中心 SQLite 数据库与各已绑定生产节点的 `OWNER_ROOT/config.yaml`，及任意自定义 `NANO_OWNER_CONFIG_ROOT` 的节点）。仅存在本文档不构成生产操作授权；实际执行须由获授权的部署 Agent 按 `.agents/skills/prod-fleet-deploy/SKILL.md` 触发。

## 1. 路径解析、旧状态、目标状态与前提

- **动态路径解析**（备份目录严禁落在 Git 代码仓内）：
  - **IM 数据库**：以目标生产环境 IM 服务的配置路径（`IM_DB_PATH` / 生产启动脚本指向的 SQLite 文件）为准；
  - **节点配置与操作库**：各承载目标 PA 的节点以 `OWNER_ROOT = $NANO_OWNER_CONFIG_ROOT`（未设置时默认为 `~/.nanoassistant`）下的 `OWNER_ROOT/config.yaml`（或节点实际启动配置路径）与同目录下 `<dirname(config.yaml)>/.dsh-runtime/<node_id>/configuration.sqlite3` 为准；
  - **受保护仓外备份目录**：统一放在代码仓之外的宿主备份目录，例如 `BACKUP_DIR="$OWNER_ROOT/deploy-backups/feat-995-<timestamp>"`。
- **旧状态**：
  - IM 数据库 `agent_profiles` 中存在已激活绑定（`personal_agent_bindings.status = 'active'`）、未过期（`is_stale = 0`）、未进入删除（不在 `agent_deletions`）且 `tool_allowlist_json` 已启用 `"agent_management"` 的存量 PA，其 `tool_allowlist_json` 尚不包含 `"node_management"`；
  - 对应 PA 所属节点的 `OWNER_ROOT/config.yaml` 中该 PA 条目的 `tool_allowlist` 同样尚不包含 `"node_management"`；
  - IM 数据库 `agent_settings_snapshots` 中可能缓存着这些 PA 的旧 `section = 'configuration'` 展示快照。
- **目标状态**：
  - 仅针对上述**当前已激活且仍启用 `"agent_management"` 的存量 PA**，在 IM `agent_profiles.tool_allowlist_json` 与对应节点 `OWNER_ROOT/config.yaml` 的 `agents[].tool_allowlist` 中，按**完全一致的确定性顺序规则**（原数组末尾追加 `"node_management"` 并按首次出现去重）同步补齐 `"node_management"`，确保双端 `agentConfigurationFingerprint` 完全一致、后续设置页保存不触发 `operation_conflict`；
  - 清理上述已迁移 PA 在 `agent_settings_snapshots` 中对应的 `section = 'configuration'` 缓存快照；
  - **明确不修改的对象**：
    - 已主动关闭 `"agent_management"`（`tool_allowlist_json` 不含 `"agent_management"`）的 PA：尊重主人收紧管理权限的选择，保持不动；
    - 未完成激活（`status != 'active'`）、`is_stale = 1` 或已进入 `agent_deletions` 的记录；
    - 所有非 PA 普通/全局独立 Agent；
    - 所有既有渠道凭据、聊天记录、记忆仓库、`.dsh-runtime/`、定时任务与其他配置项。
- **实现前提**：
  - 目标发布版本已完整合入 `feat-995` M1，CI 全绿；
  - 已在隔离双端副本环境（IM SQLite + 节点 `OWNER_ROOT/config.yaml` + `configuration.sqlite3`）完成功能、指纹一致性、幂等性与回滚验证并留存证据。

## 2. 执行时机与最小步骤

1. **停服前只读盘点、跳过判据与在途操作检查**：
   - 盘点 IM `agent_profiles` 中 `b.status = 'active'`、`is_stale = 0`、不在 `agent_deletions`、含 `"agent_management"` 且不含 `"node_management"` 的存量 PA 列表；
   - 核对各承载上述 PA 的节点 `OWNER_ROOT/config.yaml`：确认对应 `agents[]` 条目 `tool_allowlist` 为数组、含 `"agent_management"`、不含 `"node_management"`，且迁移前与 IM DB 的 `tool_allowlist_json` 一致（若节点不可达或双端已漂移，立即中止该 PA 迁移并先排查，**严禁单改一端**）；
   - **跳过判据**：IM 与各节点待迁移计数均为 `0` 且无残留旧配置快照时直接跳过迁移；
   - **在途配置操作门禁（两侧均须为 `0`）**：IM DB `agent_config_operations` 中 `status IN ('pending', 'gateway_applied', 'compensating')` 为 `0`，且各受影响节点 `configuration.sqlite3` 中 `status = 'pending'` 为 `0`。
2. **停服与仓外完整备份**：
   - 先停止受影响生产节点服务，再停止 IM 服务；
   - 在代码仓外 `$BACKUP_DIR` 完整备份 IM SQLite（`sqlite3 .backup`）及所有受影响节点的 `OWNER_ROOT/config.yaml`（与 `configuration.sqlite3` 若存在）。
3. **停服双端原子转换**：
   - 使用唯一确定性追加算法：仅对盘点命中的 PA 数组追加 `"node_management"` 并按首次出现去重；
   - 在 IM SQLite 单事务内更新命中 PA 的 `tool_allowlist_json` 与 `updated_at`（不改 `profile_version`），并删除这些 PA 的 `agent_settings_snapshots`（`section = 'configuration'`）；
   - 对每个受影响节点 `OWNER_ROOT/config.yaml` 使用同目录临时文件 + 原子 `rename` 同步应用完全相同的追加算法。
4. **切版启服**：先启新版本 IM 服务，再依次启新版本生产节点服务。

## 3. 中断继续与失败回退

- **中断继续**：迁移严格幂等，已追加 `"node_management"` 的记录不会重复追加；若多节点更新中途中断，保持停服补齐剩余节点后再启服。
- **失败回退**：停止新版本节点与 IM 服务 → 切回上一已验证版本 → 从 `$BACKUP_DIR` 完整还原 IM SQLite 与各受影响节点 `OWNER_ROOT/config.yaml` → 启服并确认节点恢复 `online`。

## 4. 验证边界

- **隔离环境验证（M1 交付前完成）**：在隔离双端副本构造 5 类样本（开启 `agent_management` 的激活 PA / 关闭 `agent_management` 的激活 PA / `pending` PA / 普通 Global Agent / 已含 `node_management` 的 PA），验证盘点、在途门禁、精准迁移、双端 `agentConfigurationFingerprint` 一致、幂等二次运行与备份回滚。
- **生产有限只读核对（默认只读）**：确认 IM 与所有节点 `online`、无 `operation_conflict` 或配置同步告警，核对待迁移盘点 SQL 为 `0` 行且受影响节点 `tool_allowlist` 与 IM DB 逐项一致；无额外授权不做生产写入测试。
