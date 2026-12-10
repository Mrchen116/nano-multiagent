# feat-925 一次性生产部署迁移提示词：为既有 PA 双端补齐 `agent_management` 工具权限

> 适用范围与对象：仅适用于将包含 `feat-925-pa-agent-management` 完整实现（M1）的版本发布至个人生产环境（IM 中心 SQLite 数据库与各已绑定生产节点的 `OWNER_ROOT/config.yaml`，及任意自定义 `NANO_OWNER_CONFIG_ROOT` 的节点）。仅存在本文档不构成生产操作授权；实际执行须由获授权的部署 Agent 按 `.agents/skills/prod-fleet-deploy/SKILL.md` 触发。

## 1. 路径解析、旧状态、目标状态与前提

- **动态路径解析**（备份目录严禁落在 Git 代码仓内）：
  - **IM 数据库**：以目标生产环境 IM 服务的配置路径（`IM_DB_PATH` / 生产启动脚本指向的 SQLite 文件）为准；
  - **节点配置与操作库**：各承载目标 PA 的节点以 `OWNER_ROOT = $NANO_OWNER_CONFIG_ROOT`（未设置时默认为 `~/.nanoassistant`）下的 `OWNER_ROOT/config.yaml`（或节点实际启动配置路径）与同目录下 `<dirname(config.yaml)>/.dsh-runtime/<node_id>/configuration.sqlite3` 为准；
  - **受保护仓外备份目录**：统一放在代码仓之外的宿主备份目录，例如 `BACKUP_DIR="$OWNER_ROOT/deploy-backups/feat-925-<timestamp>"`（IM 独立宿主机则使用该宿主受保护部署备份目录，遵循 `prod-fleet-deploy` 备份轮转）。
- **旧状态**：
  - IM 数据库 `agent_profiles` 中存在已激活绑定（`personal_agent_bindings.status = 'active'`）、未过期（`is_stale = 0`）、未进入删除（不在 `agent_deletions`）且 `tool_allowlist_json` 已启用 `"agent_creation"` 的存量 PA，其 `tool_allowlist_json` 尚不包含 `"agent_management"`；
  - 对应 PA 所属节点的 `OWNER_ROOT/config.yaml` 中该 PA 条目的 `tool_allowlist` 同样尚不包含 `"agent_management"`；
  - IM 数据库 `agent_settings_snapshots` 中可能缓存着这些 PA 的旧 `section = 'configuration'` 展示快照。
- **目标状态**：
  - 仅针对上述**当前已激活且仍启用 `"agent_creation"` 的存量 PA**，在 IM `agent_profiles.tool_allowlist_json` 与对应节点 `OWNER_ROOT/config.yaml` 的 `agents[].tool_allowlist` 中，按**完全一致的确定性顺序规则**（原数组末尾追加 `"agent_management"` 并按首次出现去重）同步补齐 `"agent_management"`，确保双端 `tool_allowlist` 元素集合与数组顺序逐项一致（保证 `agentConfigurationFingerprint` 一致，后续设置页保存不触发 `operation_conflict`）；
  - 清理上述已迁移 PA 在 `agent_settings_snapshots` 中对应的 `section = 'configuration'` 缓存快照；
  - **明确不修改的对象**：
    - 已主动关闭 `"agent_creation"`（`tool_allowlist_json` 不含 `"agent_creation"`）的 PA：尊重主人先前的收紧选择，保持不动；
    - 未完成激活的 `personal_agent_bindings.status != 'active'` 记录、已标记 `is_stale = 1` 或已进入 `agent_deletions` 的记录；
    - 所有非 PA 普通/全局独立 Agent；
    - 所有既有渠道凭据、聊天记录、记忆仓库、`.dsh-runtime/`、定时任务与其他配置项。
- **实现前提**：
  - 目标发布版本已完整合入 `feat-925` M1，CI 全绿；
  - 已在隔离双端副本环境（IM SQLite + 节点 `OWNER_ROOT/config.yaml` + `configuration.sqlite3`）完成功能、指纹一致性、幂等性与回滚验证并留存证据（见第 4 节）。

## 2. 执行时机与最小步骤

1. **停服前只读盘点、跳过判据与在途操作检查**：
   - 核查受保护的本地部署记录，并执行以下 3 项只读盘点：
     1. **IM `agent_profiles` 待迁移 PA 盘点**（严格限定 `b.status = 'active'`、非 stale、非删除中、含 `agent_creation` 且不含 `agent_management`）：
        ```sql
        SELECT p.agent_id, p.owner_id, p.node_id, p.profile_version, p.tool_allowlist_json
        FROM agent_profiles p
        JOIN personal_agent_bindings b
          ON b.agent_id = p.agent_id AND b.status = 'active'
        WHERE p.is_stale = 0
          AND p.node_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id = p.agent_id)
          AND EXISTS (SELECT 1 FROM json_each(p.tool_allowlist_json) WHERE value = 'agent_creation')
          AND NOT EXISTS (SELECT 1 FROM json_each(p.tool_allowlist_json) WHERE value = 'agent_management');
        ```
     2. **IM `agent_settings_snapshots` 关联旧快照盘点**（针对本次待迁移 PA 的 `section = 'configuration'` 快照）：
        ```sql
        SELECT s.agent_id, s.section, s.profile_version
        FROM agent_settings_snapshots s
        JOIN personal_agent_bindings b
          ON b.agent_id = s.agent_id AND b.status = 'active'
        JOIN agent_profiles p ON p.agent_id = s.agent_id
        WHERE s.section = 'configuration'
          AND p.is_stale = 0
          AND NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id = p.agent_id)
          AND EXISTS (SELECT 1 FROM json_each(p.tool_allowlist_json) WHERE value = 'agent_creation')
          AND NOT EXISTS (SELECT 1 FROM json_each(p.tool_allowlist_json) WHERE value = 'agent_management');
        ```
     3. **各承载上述 PA 的节点 `OWNER_ROOT/config.yaml` 盘点**：确认待迁移 PA 在对应节点的 `agents[]` 中存在、`tool_allowlist` 为数组、包含 `"agent_creation"` 且尚未包含 `"agent_management"`，且迁移前与 IM DB 中的 `tool_allowlist_json` 一致（若某节点离线不可达或双端已存在未解释漂移，立即中止该 PA 迁移并先查明原因，**严禁只改 IM DB 而不改对应节点 `config.yaml`**）。
   - **跳过判据**：仅当第 1 项与各节点对应待迁移 PA 计数均为 `0`（且无残留旧快照待清理）时，跳过本迁移步骤并直接按常规部署发版。
   - **在途配置操作检查（必检，两侧均须为 0）**：
     - IM DB：`SELECT COUNT(*) FROM agent_config_operations WHERE status IN ('pending', 'gateway_applied', 'compensating');` 必须为 `0`；
     - 每个受影响节点本地配置操作库（`<dirname(config.yaml)>/.dsh-runtime/<node_id>/configuration.sqlite3`）：`SELECT COUNT(*) FROM operations WHERE json_extract(receipt, '$.status') = 'pending';` 必须为 `0`（文件不存在视作 `0`；非 `0` 时等待在途配置保存收口后再继续）。
   - 将待迁移的 `(agent_id, node_id)` 清单及盘点计数写入受保护的本地部署记录（严禁将原始生产数据或凭据写回代码仓）。
2. **停服与仓外完整备份**：
   - 先停止所有受影响生产节点服务（等待 Node 与 DSH 子进程优雅退出），再停止 IM 服务。
   - 在代码仓外的 `$BACKUP_DIR` 完整备份：
     - IM SQLite 数据库一致性快照（优先 `sqlite3 "$IM_DB_PATH" ".backup '$BACKUP_DIR/im.sqlite3'"`，并保留原 `-wal`/`-shm` 若存在）；
     - 每个受影响节点的 `OWNER_ROOT/config.yaml`（及 `<dirname(config.yaml)>/.dsh-runtime/<node_id>/configuration.sqlite3` 若存在）。
   - 保留渠道凭据、聊天记录、记忆仓库、`.dsh-runtime/`、定时任务及所有无关配置原样不动。
3. **一次性双端数据转换（停服状态下执行）**：
   - **唯一确定性追加算法**（IM DB 与全部受影响节点 `config.yaml` 必须使用完全相同的算法，仅作用于盘点命中的 PA 记录且 `tool_allowlist` 明确为数组）：
     1. 若数组 `list` 不含 `"agent_creation"` 或已含 `"agent_management"`，返回原数组不动；
     2. 否则生成 `[...list, "agent_management"]` 并按首次出现顺序去重，保留原有元素顺序不变（确保双端元素集合与顺序逐项一致，保证 `agentConfigurationFingerprint` 一致）。
   - **更新 IM SQLite 数据库**（单事务 `BEGIN IMMEDIATE ... COMMIT`）：
     - 仅对本次盘点命中的 PA 记录，按上述算法更新 `agent_profiles.tool_allowlist_json` 与 `updated_at`（不修改 `profile_version`、`skills_json`、`workspace_root` 等其他字段）；
     - 清理本次迁移 PA 的 `agent_settings_snapshots` 旧配置快照：
       ```sql
       DELETE FROM agent_settings_snapshots
       WHERE section = 'configuration'
         AND agent_id IN (<本次实际迁移的 PA agent_id 列表>);
       ```
     - 事务提交前断言步骤 1 第 1 项盘点 SQL 返回 `0` 行。
   - **同步更新对应节点 `OWNER_ROOT/config.yaml`**（先写同目录临时文件再原子 `rename`）：
     - 对每个承载本次迁移 PA 的节点，仅对本次迁移清单中的 `agent_id` 条目应用上述完全相同的确定性追加算法更新 `tool_allowlist`；其余字段、其他 Agent 条目与已关闭 `agent_creation` 的 PA 保持原样不动。
4. **切换目标版本并启服**：
   - 先启动包含 `feat-925` 实现的新版本 IM 服务，再依次启动新版本各生产节点服务。

## 3. 中断继续与失败回退

- **中断后继续**：
  - 迁移严格幂等：已完成追加的 `agent_profiles` 行与 `config.yaml` 条目已包含 `"agent_management"`，重复执行不会产生重复项或二次变更；IM 数据库在单事务内原子提交，节点 `config.yaml` 使用同目录临时文件原子替换。
  - 若在更新多个节点 `config.yaml` 时中途中断，保持停服状态核对剩余尚未追加 `"agent_management"` 的节点，按步骤 3 补齐后再统一启服（切勿在双端未对齐状态下提前启服）。
- **失败回退**：
  1. 停止新版本节点与 IM 服务；
  2. 切回上一已验证发布版本；
  3. 从仓外 `$BACKUP_DIR` 完整还原 IM SQLite 数据库与所有受影响节点的 `OWNER_ROOT/config.yaml`；
  4. 启动旧版本 IM 服务与各节点服务，确认节点恢复 `online`。

## 4. 验证边界（隔离验证 vs 生产有限核对）

- **隔离环境验证（交付前在 M1 验收完成，不推迟至生产）**：
  - 在隔离 IM SQLite + 节点 `OWNER_ROOT/config.yaml` + `configuration.sqlite3` 双端副本中构造 5 类样本：① 已激活且开启 `agent_creation` 的 PA；② 已激活但关闭 `agent_creation` 的 PA；③ 未激活（`status='pending'`）PA；④ 普通全局 Agent；⑤ 已包含 `agent_management` 的 PA。
  - 验证：
    1. 停服前盘点、跳过判据与在途操作门禁（存在 `pending` 操作时正确阻断）准确生效；
    2. 首次迁移仅更新样本 ① 的 IM `tool_allowlist_json`、清理其 `configuration` 快照并同步更新节点 `config.yaml`，样本 ②③④⑤ 零改动；
    3. 转换后双端计算出的 `agentConfigurationFingerprint` 完全一致，启动新版本后通过真实配置更新验证不触发 `operation_conflict`；
    4. 二次重复运行命中跳过判据且零修改（幂等）；
    5. 模拟多节点中途中断后续跑可收口，按仓外备份可完整回滚至原态。
- **生产环境有限只读核对（默认只读，不发测试消息、不改线上 Agent、不做写入式回归）**：
  - 核对 IM 服务与全部生产节点状态 `online`，启动日志无 `operation_conflict`、未知工具或配置同步报错；
  - 在 IM SQLite 执行只读核验：步骤 1 第 1 项待迁移盘点 SQL 返回 `0` 行；
  - 只读核对受影响节点 `OWNER_ROOT/config.yaml`：每个已迁移 PA 的 `tool_allowlist` 与 IM DB `agent_profiles.tool_allowlist_json` 元素内容及顺序完全一致，迁移计数与受保护本地部署记录一致；
  - 观察 2–3 分钟无异常重启或同步告警即结束核对。无额外显式授权不执行任何生产写入式验证。
