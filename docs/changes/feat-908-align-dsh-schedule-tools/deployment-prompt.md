# feat-908 一次性生产部署迁移提示词

> 适用范围与对象：仅适用于将包含 `feat-908-align-dsh-schedule-tools` 完整实现（M1）的版本发布至个人生产环境（IM 服务端 SQLite 数据库与各已绑定生产节点如 `mac-mini`、`macbook-air`，及任意自定义 `NANO_OWNER_CONFIG_ROOT` 的节点）。仅存在本文档不构成生产操作授权；实际执行须由获授权的部署 Agent 按 `.agents/skills/prod-fleet-deploy/SKILL.md` 触发。

## 1. 路径解析、旧状态、目标状态与前提

- **动态路径解析**（备份目录严禁落在 Git 代码仓内）：
  - **IM 数据库**：以目标生产环境 IM 服务的配置路径（`IM_DB_PATH` / 生产启动脚本指向的 SQLite 文件）为准；
  - **节点配置与操作库**：各节点以 `OWNER_ROOT = $NANO_OWNER_CONFIG_ROOT`（未设置时默认为 `~/.nanoassistant`）下的 `OWNER_ROOT/config.yaml`（或节点实际启动配置路径）与同目录下的 `<dirname(config.yaml)>/.dsh-runtime/<node_id>/configuration.sqlite3` 为准；
  - **受保护仓外备份目录**：统一放在代码仓之外的宿主备份目录，例如 `BACKUP_DIR="$OWNER_ROOT/deploy-backups/feat-908-<timestamp>"`（IM 独立宿主机则使用该宿主受保护部署备份目录，遵循 `prod-fleet-deploy` 备份轮转）。
- **旧状态**：
  - IM 数据库 `agent_profiles` 表中可能存在 `tool_allowlist_json` 包含已下线工具名 `'schedule_update'`、`'schedule_delete'`、`'schedule_run'` 或 `'schedule_history'` 的存量记录（含普通 Agent、PA、离线 `is_stale = 1` 行或已删墓碑行）；
  - IM 数据库 `agent_settings_snapshots` 表中可能滞留含上述 4 个旧工具名的 `section = 'configuration'` 缓存快照，以及条目缺少三态 `status` 字段的旧 `section = 'cron'` 缓存快照；
  - 各节点 `OWNER_ROOT/config.yaml` 的 `agents[]` 中可能存在 `tool_allowlist` 数组包含上述 4 个旧工具名的条目。
  - **注（关于存量定时任务物理记录）**：各节点 `<DSH_HOME>/schedules/<sha256(agentId)>/schedule.json` 仍由 `@deepseek-ai/dsh-schedule@0.2.2-rc.5` v2 原生读取与调度（涵盖既有 `daily`/`weekly`/`at`/`every`/`cron` 与新 `rrule`），本次迁移**不改写也不删除**任何 `schedule.json` 物理任务文件，确保线上存量提醒零丢失。
- **目标状态**：
  - IM 数据库 `agent_profiles` 中所有非空 `tool_allowlist_json` 均不再包含 `'schedule_update'`、`'schedule_delete'`、`'schedule_run'` 或 `'schedule_history'`；原包含 `'schedule_update'` 或 `'schedule_delete'` 的白名单已按唯一确定性顺序规则转换为包含 `'schedule_view'` 与 `'schedule_edit'`，仅含 `'schedule_run'`/`'schedule_history'` 的白名单仅移除这两项而不额外提权（若原本 `tool_allowlist_json` 为 `NULL` 或不含上述 4 项，保持原样不动）；
  - IM 数据库 `agent_settings_snapshots` 中不再残留含上述 4 个旧工具名的 `section = 'configuration'` 快照，且不再残留缺少 `status` 字段的旧 `section = 'cron'` 快照（已含 `status` 的新版 `cron` 快照不受影响）；
  - 各节点 `OWNER_ROOT/config.yaml` 的 `agents[]` 中，所有 `tool_allowlist` 均不再包含上述 4 个旧工具名，且与 IM 数据库对应 Agent 的 `tool_allowlist` **元素集合与数组顺序完全一致**（保证 `agentConfigurationFingerprint` 一致，不触发 `operation_conflict`）。
- **实现前提**：
  - 目标发布版本已完整合入 `feat-908` M1，CI 全绿；
  - 已在隔离副本环境完成以下验证并留存证据：① 含 `schedule_update`/`schedule_delete`（单含、双含、混含 `schedule_run`/`schedule_history` 与其他工具）、仅含 `schedule_run`/`schedule_history`（验证不越权补入 `schedule_view`/`schedule_edit`）、显式空 `tool_allowlist: []`、`NULL` 白名单、PA 记录、离线行、墓碑行及旧 `configuration`/缺 `status` 的 `cron` 快照的转换保真，且转换后 IM DB 与节点 `config.yaml` 计算出的 `agentConfigurationFingerprint` 完全一致；② 重复执行迁移的幂等性（二次运行零修改，且对已含 `status` 的新版 `cron` 快照命中跳过判据）；③ 模拟中途失败后的续跑与仓外备份恢复回滚；④ 存量 `daily`/`weekly`/`cron` 定时任务在新版本中正常触发、查看、暂停、恢复与设置页展示。

## 2. 执行时机与最小步骤

1. **停服前只读盘点、跳过判据与在途操作检查**：
   - 核查受保护的本地部署记录，并执行以下 3 项只读盘点：
     1. **IM `agent_profiles` 盘点**：
        ```sql
        SELECT agent_id, node_id, is_stale, tool_allowlist_json
        FROM agent_profiles
        WHERE tool_allowlist_json LIKE '%"schedule_update"%'
           OR tool_allowlist_json LIKE '%"schedule_delete"%'
           OR tool_allowlist_json LIKE '%"schedule_run"%'
           OR tool_allowlist_json LIKE '%"schedule_history"%';
        ```
     2. **IM `agent_settings_snapshots` 旧快照盘点**（仅匹配旧配置快照或条目缺失 `status` 的旧 `cron` 快照，绝不误匹配新版含 `status` 的 `cron` 快照）：
        ```sql
        SELECT agent_id, section, profile_version
        FROM agent_settings_snapshots
        WHERE (section = 'configuration' AND (
                 data_json LIKE '%"schedule_update"%'
              OR data_json LIKE '%"schedule_delete"%'
              OR data_json LIKE '%"schedule_run"%'
              OR data_json LIKE '%"schedule_history"%'))
           OR (section = 'cron' AND EXISTS (
                 SELECT 1 FROM json_each(data_json)
                 WHERE json_type(value, '$.status') IS NULL
               ));
        ```
     3. **各节点 `OWNER_ROOT/config.yaml` 盘点**：检查 `agents[]` 中是否存在 `tool_allowlist` 包含 `'schedule_update'`、`'schedule_delete'`、`'schedule_run'` 或 `'schedule_history'` 的条目。
   - **跳过判据**：仅当上述 1、2、3 三项盘点结果均为 `0` 时，跳过本迁移步骤并直接按常规部署发版。
   - **在途配置操作检查（必检，两侧均须为 0）**：
     - IM DB：`SELECT COUNT(*) FROM agent_config_operations WHERE status IN ('pending', 'gateway_applied', 'compensating');` 必须为 `0`；
     - 每个节点本地配置操作库（`<dirname(config.yaml)>/.dsh-runtime/<node_id>/configuration.sqlite3`）：`SELECT COUNT(*) FROM operations WHERE json_extract(receipt, '$.status') = 'pending';` 必须为 `0`（文件不存在视作 `0`；非 `0` 时等待在途配置保存收口后再继续）。
   - 将盘点计数与待迁移 `agent_id` 清单写入受保护的本地部署记录（严禁将原始生产数据或凭据写回代码仓）。
2. **停服与仓外完整备份**：
   - 先停止所有目标生产节点服务（等待 Node 与 DSH 子进程优雅退出），再停止 IM 服务。
   - 在代码仓外的 `$BACKUP_DIR` 完整备份：
     - IM SQLite 数据库一致性快照（优先 `sqlite3 "$IM_DB_PATH" ".backup '$BACKUP_DIR/im.sqlite3'"`，并保留原 `-wal`/`-shm` 若存在）；
     - 每个节点的 `OWNER_ROOT/config.yaml`（及 `<dirname(config.yaml)>/.dsh-runtime/<node_id>/configuration.sqlite3` 若存在）。
   - 保留渠道凭据、聊天记录、记忆仓库、`.dsh-runtime/`、`<DSH_HOME>/schedules/` 及所有无关配置原样不动。
3. **一次性数据转换（停服状态下执行）**：
   - **唯一确定性工具名映射算法**（IM DB 与全部节点 `config.yaml` 必须使用完全相同的算法，仅作用于明确为数组的 `tool_allowlist`，`NULL` / 缺省及显式空数组 `[]` 均保持原样）：
     1. 记 `RETIRED = {'schedule_update', 'schedule_delete', 'schedule_run', 'schedule_history'}`，`EDIT_LEGACY = {'schedule_update', 'schedule_delete'}`。若数组 `list` 不含 `RETIRED` 中任意一项，返回原数组不动。
     2. 查找 `firstEditIdx` = 首个命中 `EDIT_LEGACY` 的下标（若不存在则为 `-1`）。
     3. 构造新数组：
        - 若 `firstEditIdx >= 0`：遍历 `list`，在 `i === firstEditIdx` 处依次输出 `'schedule_view'`、`'schedule_edit'`，跳过所有属于 `RETIRED` 的元素，保留其余元素原顺序；
        - 若 `firstEditIdx === -1`（仅含 `'schedule_run'`/`'schedule_history'`）：直接过滤移除属于 `RETIRED` 的元素，不额外插入 `'schedule_view'` 或 `'schedule_edit'`，保留其余元素原顺序。
     4. 按首次出现顺序去重，保持所有元素相对顺序唯一确定（确保 IM DB 与节点 `config.yaml` 产出逐项一致的数组顺序与 `agentConfigurationFingerprint`）。
   - **更新 IM SQLite 数据库**（单事务 `BEGIN IMMEDIATE ... COMMIT`）：
     - 按上述唯一算法更新命中的 `agent_profiles.tool_allowlist_json` 与 `updated_at`；
     - 清理所有旧配置快照与缺失 `status` 的旧 `cron` 列表快照：
       ```sql
       DELETE FROM agent_settings_snapshots
       WHERE (section = 'configuration' AND (
                data_json LIKE '%"schedule_update"%'
             OR data_json LIKE '%"schedule_delete"%'
             OR data_json LIKE '%"schedule_run"%'
             OR data_json LIKE '%"schedule_history"%'))
          OR (section = 'cron' AND EXISTS (
                SELECT 1 FROM json_each(data_json)
                WHERE json_type(value, '$.status') IS NULL
              ));
       ```
     - 事务提交前断言以下两条只读检查均为 `0`：
       - `SELECT COUNT(*) FROM agent_profiles WHERE tool_allowlist_json LIKE '%"schedule_update"%' OR tool_allowlist_json LIKE '%"schedule_delete"%' OR tool_allowlist_json LIKE '%"schedule_run"%' OR tool_allowlist_json LIKE '%"schedule_history"%';`
       - `SELECT COUNT(*) FROM agent_settings_snapshots WHERE (section = 'configuration' AND (data_json LIKE '%"schedule_update"%' OR data_json LIKE '%"schedule_delete"%' OR data_json LIKE '%"schedule_run"%' OR data_json LIKE '%"schedule_history"%')) OR (section = 'cron' AND EXISTS (SELECT 1 FROM json_each(data_json) WHERE json_type(value, '$.status') IS NULL));`
   - **更新各节点 `OWNER_ROOT/config.yaml`**（先写同目录临时文件再原子 `rename`）：
     - 对每个 `agents[]` 条目，若 `tool_allowlist` 为数组且包含 `RETIRED` 中任一项，应用上述完全相同的确定性映射算法写回；其余字段与未命中条目保持原样不动。
4. **切换目标版本并启服**：
   - 先启动新版本 IM 服务，再依次启动新版本各生产节点服务。

## 3. 中断继续与失败回退

- **中断后继续**：
  - 迁移严格幂等：已完成映射的 `agent_profiles` 行与 `config.yaml` 条目不再包含 4 个旧工具名，且带 `status` 的新版 `cron` 快照不被命中，重复执行不会产生二次变更；IM 数据库在单事务内原子提交，节点 `config.yaml` 使用同目录临时文件原子替换。
  - 若在更新部分节点 `config.yaml` 时中断，重新核对剩余仍含旧工具名的节点继续执行即可。
- **失败回退**：
  1. 停止新版本节点与 IM 服务；
  2. 切回上一已验证发布版本；
  3. 从仓外 `$BACKUP_DIR` 完整还原 IM SQLite 数据库与各节点 `OWNER_ROOT/config.yaml`；
  4. 启动旧版本 IM 服务与各节点服务，确认节点恢复 `online`。

## 4. 验证边界（隔离验证 vs 生产有限核对）

- **隔离环境验证（交付前在 M1 验收完成，不推迟至生产）**：
  - 在隔离 SQLite + 节点 YAML 副本中演练：涵盖单含 `schedule_update`、单含 `schedule_delete`、双含并混含 `schedule_run`/`schedule_history`、仅含 `schedule_run`/`schedule_history`（确认仅移除不提权）、显式空 `[]`、`NULL`、PA 记录、离线行、墓碑行及旧 `configuration`/缺 `status` 的 `cron` 快照的完整转换；验证转换后 IM DB 与节点 `config.yaml` 的 `tool_allowlist` 数组顺序及 `agentConfigurationFingerprint` 完全一致、重复运行零变更且对新版含 `status` 的 `cron` 快照命中跳过判据、模拟中途失败后可续跑、按仓外备份可完整回滚，以及存量 `daily`/`weekly`/`cron` 定时任务在新版本中照常运行与展示。
- **生产环境有限只读核对（默认只读，不发测试消息、不改线上 Agent、不做写入式回归）**：
  - 核对 IM 服务与全部生产节点状态 `online`，启动日志无 `invalid_capability_dependencies`、`operation_conflict`、未知工具或配置同步报错；
  - 在 IM SQLite 执行只读核验：`agent_profiles` 与 `agent_settings_snapshots` 中 4 个旧工具名及缺失 `status` 的 `cron` 快照计数均为 `0`；
  - 只读核对各节点 `OWNER_ROOT/config.yaml`：无 `schedule_update`/`schedule_delete`/`schedule_run`/`schedule_history` 残留，且每个已迁移 Agent 的 `config.yaml` `tool_allowlist` 与 IM DB `agent_profiles.tool_allowlist_json` 元素内容及顺序完全一致，迁移计数与受保护本地部署记录一致；
  - 观察 2–3 分钟无异常重启或同步告警即结束核对。无额外显式授权不执行任何生产写入式验证。
