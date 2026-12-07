# refactor-881 一次性生产部署迁移提示词

> 适用范围与对象：仅适用于将包含 `refactor-881-skill-denylist-only` 完整实现（M1）的版本发布至个人生产环境（IM 服务端 SQLite 数据库与各已绑定生产节点如 `mac-mini`、`macbook-air`，及任意自定义 `NANO_OWNER_CONFIG_ROOT` 的节点）。仅存在本文档不构成生产操作授权；实际执行须由获授权的部署 Agent 按 `.agents/skills/prod-fleet-deploy/SKILL.md` 触发。

## 1. 路径解析、旧状态、目标状态与前提

- **动态路径解析**（备份目录严禁落在 Git 代码仓内）：
  - **IM 数据库**：以目标生产环境 IM 服务的配置路径（`IM_DB_PATH` / 生产启动脚本指向的 SQLite 文件）为准；
  - **节点配置与操作库**：各节点以 `OWNER_ROOT = $NANO_OWNER_CONFIG_ROOT`（未设置时默认为 `~/.nanoassistant`）下的 `OWNER_ROOT/config.yaml`（或节点实际启动配置路径）与同目录下的 `.dsh-runtime/<node_id>/configuration.sqlite3`（即 `<dirname(config.yaml)>/.dsh-runtime/<node_id>/configuration.sqlite3`）为准；
  - **受保护仓外备份目录**：统一放在代码仓之外的宿主备份目录，例如 `BACKUP_DIR="$OWNER_ROOT/deploy-backups/refactor-881-<timestamp>"`（IM 独立宿主机则使用该宿主受保护部署备份目录，遵循 `prod-fleet-deploy` 备份轮转）。
- **旧状态**：
  - IM 数据库 `agent_profiles` 表中可能存在 `skills_selection_mode` 为 `'explicit_allowlist'`、`'default_discovery'` 或 `NULL` 的存量记录（含普通 Agent、PA、已删墓碑行或 `is_stale = 1` 离线行）；
  - IM 数据库 `agent_settings_snapshots` 表中可能滞留含非 `'explicit_denylist'` 的 `section = 'configuration'` 缓存快照（即使对应 `agent_profiles` 行先前已在线迁为 `'explicit_denylist'`）；
  - 各节点 `OWNER_ROOT/config.yaml` 的 `agents[]` 中可能存在 `skills_selection_mode` 为 `'explicit_allowlist'`、`'default_discovery'` 或缺省该字段的条目。
- **目标状态**：
  - IM 数据库 `agent_profiles` 中**全部行**（含 PA、离线行与墓碑行）均满足 `skills_selection_mode = 'explicit_denylist'`，且 `skills_json` 为规范化 JSON 字符串数组（不含 `'skill-creator'`），语义均为禁用名单（`[]` 表示全部发现 Skill 默认可用）；
  - IM 数据库 `agent_settings_snapshots` 中不再存在任何 `skills_selection_mode` 不等于 `'explicit_denylist'` 的 `section = 'configuration'` 缓存快照；
  - 各节点 `OWNER_ROOT/config.yaml` 中每个 `agents[]` 条目均显式写入 `skills_selection_mode: explicit_denylist`，其 `skills` 与 IM 数据库对应 Agent 一致（老白名单已按升级前实际候选集转为补集，老默认发现转为 `[]`）。
- **实现前提**：
  - 目标发布版本已完整合入 `refactor-881` M1，CI 全绿；
  - 已在隔离副本环境完成以下验证并留存证据：① 非空 `explicit_allowlist`、显式空 `explicit_allowlist`、`default_discovery`、`NULL` mode、已删墓碑行、PA 记录与滞留旧快照的转换保真；② 重复执行迁移的幂等性；③ 模拟中途失败后的续跑与仓外备份恢复回滚；④ 新版本对未迁移旧模式数据的 fail-fast 拒载验证。

## 2. 执行时机与最小步骤

1. **停服前只读盘点、在途操作检查与跳过判据**：
   - 核查受保护的本地部署记录，并执行以下 3 项只读检查：
     1. **IM `agent_profiles` 盘点**：
        ```sql
        SELECT agent_id, node_id, work_mode, is_stale, skills_selection_mode, skills_json
        FROM agent_profiles
        WHERE skills_selection_mode IS NULL OR skills_selection_mode != 'explicit_denylist';
        ```
     2. **IM `agent_settings_snapshots` 旧快照盘点**：
        ```sql
        SELECT agent_id, profile_version, json_extract(data_json, '$.skills_selection_mode') AS snap_mode
        FROM agent_settings_snapshots
        WHERE section = 'configuration'
          AND (json_extract(data_json, '$.skills_selection_mode') IS NULL
               OR json_extract(data_json, '$.skills_selection_mode') != 'explicit_denylist');
        ```
     3. **各节点 `OWNER_ROOT/config.yaml` 盘点**：检查 `agents[]` 中是否存在 `skills_selection_mode != 'explicit_denylist'`（含缺省）的条目。
   - **跳过判据**：仅当上述 1、2、3 三项结果均为 `0` 时，跳过本迁移步骤并直接按常规部署发版。
   - **在途配置操作检查（必检，两侧均须为 0）**：
     - IM DB：`SELECT COUNT(*) FROM agent_config_operations WHERE status IN ('pending', 'gateway_applied', 'compensating');` 必须为 `0`；
     - 每个节点本地配置操作库（`<dirname(config.yaml)>/.dsh-runtime/<node_id>/configuration.sqlite3`）：`SELECT COUNT(*) FROM operations WHERE json_extract(receipt, '$.status') = 'pending';` 必须为 `0`（若文件不存在视作 `0`；非 `0` 时等待在途配置保存收口后再继续，避免升级后重放旧模式 receipt）。
   - **分类计算目标禁用名单（趁旧版本仍在线完成采集）**：
     - **A. 已删墓碑行**（存在于 `agent_deletions` 且 `state = 'deleted'`，或 `skills_selection_mode IS NULL` 且 `skills_json IN ('[]', 'null')`）：直接映射为 `skills_selection_mode = 'explicit_denylist'`、`skills = []`（无需查节点能力）。
     - **B. `default_discovery`**（含 PA）：直接映射为 `skills_selection_mode = 'explicit_denylist'`、`skills = []`。
     - **C. `explicit_allowlist` 或 `skills_selection_mode IS NULL` 且 `skills` 非空**（含 `is_stale = 1` 离线行）：
       - 优先趁旧版本在线时从目标节点能力接口获取该 Agent 当前候选集 $C$；若节点离线或 `is_stale = 1` 无法调接口，则按已合入 `feat-880` 的实际目录扫描该 Agent 的本地候选集 $C$（顺序：`<workspace>/.agents/skills`、`<workspace>/.claude/skills`、`<workspace>/.codex/skills`、`~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills`、`OWNER_ROOT/builtin-skills/root`、`OWNER_ROOT/builtin-skills/shared`，若为 PA 再加 `OWNER_ROOT/builtin-skills/personal`；仅计入含 `SKILL.md` 的目录名/frontmatter `name`，**过滤口径**：始终排除 `skill-creator`；`work_mode = 'single_thread'` 排除 `nano-proactive-care` 与 `nano-event-source-development`；非 PA 排除 `personal/tripai-skill`）。
       - 计算目标禁用名单：$D = \text{sorted}(C \setminus \text{old\_allowlist})$（若原记录为显式空 `explicit_allowlist: []`，则 $D = \text{sorted}(C)$）。
   - 将盘点计数、需迁移的 `agent_id` 清单及目标映射写入受保护的本地部署记录（严禁把原始生产数据或凭据写回代码仓）。
2. **停服与仓外完整备份**：
   - 先停止所有目标生产节点服务（等待 Node 与 DSH 子进程优雅退出），再停止 IM 服务。
   - 在代码仓外的 `$BACKUP_DIR` 完整备份：
     - IM SQLite 数据库一致性快照（优先 `sqlite3 "$IM_DB_PATH" ".backup '$BACKUP_DIR/im.sqlite3'"`，并保留原 `-wal`/`-shm` 若存在）；
     - 每个节点的 `OWNER_ROOT/config.yaml`（及 `<dirname(config.yaml)>/.dsh-runtime/<node_id>/configuration.sqlite3` 若存在）。
   - 保留渠道凭据、聊天记录、记忆仓库、`.dsh-runtime/` 及所有无关配置原样不动。
3. **一次性数据转换（停服状态下执行）**：
   - **更新 IM SQLite 数据库**（单事务 `BEGIN IMMEDIATE ... COMMIT`）：
     - 对每个需要迁移的 `agent_id`：更新 `agent_profiles SET skills_selection_mode = 'explicit_denylist', skills_json = <target_denylist_json>, updated_at = <utc_now> WHERE agent_id = <id>`；
     - 全量清理所有被迁移 Agent **及所有仍含旧模式 `skills_selection_mode` 的配置快照**：
       ```sql
       DELETE FROM agent_settings_snapshots
       WHERE section = 'configuration'
         AND (
           agent_id IN (<migrated_agent_ids>)
           OR json_extract(data_json, '$.skills_selection_mode') IS NULL
           OR json_extract(data_json, '$.skills_selection_mode') != 'explicit_denylist'
         );
       ```
     - 事务提交前断言以下两条只读检查均为 `0`：
       - `SELECT COUNT(*) FROM agent_profiles WHERE skills_selection_mode IS NULL OR skills_selection_mode != 'explicit_denylist';`
       - `SELECT COUNT(*) FROM agent_settings_snapshots WHERE section = 'configuration' AND (json_extract(data_json, '$.skills_selection_mode') IS NULL OR json_extract(data_json, '$.skills_selection_mode') != 'explicit_denylist');`
   - **更新各节点 `OWNER_ROOT/config.yaml`**（先写同目录临时文件再原子 `rename`）：
     - 对每个 `agents[]` 条目，若 `skills_selection_mode !== 'explicit_denylist'`，写入 `skills_selection_mode: explicit_denylist` 与对应的 `skills` 数组（与 IM DB 一致，且剔除 `'skill-creator'`）；已是 `explicit_denylist` 的条目保持原样不动。
4. **切换目标版本并启服**：
   - 先启动新版本 IM 服务，再依次启动新版本各生产节点服务。

## 3. 中断继续与失败回退

- **中断后继续**：
  - 迁移严格幂等：已是 `skills_selection_mode = 'explicit_denylist'` 的库行和 YAML 条目不会再次被求补集或覆盖；IM 数据库更新在单事务内原子提交，节点 `config.yaml` 采用临时文件原子替换。
  - 若在更新部分节点 `config.yaml` 时中断，重新核对尚未改为 `explicit_denylist` 的节点继续执行即可，绝不对已转为 `explicit_denylist` 的条目重复求补集。
- **失败回退**：
  1. 停止新版本节点与 IM 服务；
  2. 切回上一已验证发布版本；
  3. 从仓外 `$BACKUP_DIR` 完整还原 IM SQLite 数据库与各节点 `OWNER_ROOT/config.yaml`；
  4. 启动旧版本 IM 服务与各节点服务，确认节点恢复 `online`。

## 4. 验证边界（隔离验证 vs 生产有限核对）

- **隔离环境验证（交付前在 M1 验收完成，不推迟至生产）**：
  - 在隔离 SQLite + 节点 YAML 副本中演练：涵盖非空 `explicit_allowlist`、显式空 `explicit_allowlist`、`default_discovery`、`NULL` mode、已删墓碑行、`is_stale=1` 离线行、已迁移 `explicit_denylist`、PA 记录与滞留旧模式 `agent_settings_snapshots` 的完整迁移；验证转换后开关集合保真、重复运行零变更、模拟失败后可续跑、按仓外备份可完整回滚，以及未迁移旧库直接启动新版本时 fail-fast 报错且旧快照安全降级不报 500。
- **生产环境有限只读核对（默认只读，不发测试消息、不改线上 Agent、不做写入式回归）**：
  - 核对 IM 服务与全部生产节点状态 `online`，启动日志无 `invalid skills_selection_mode` 或配置同步报错；
  - 在 IM SQLite 执行只读核验：`agent_profiles` 非 `explicit_denylist` 计数为 `0`，且 `agent_settings_snapshots` 中 `section = 'configuration'` 非 `explicit_denylist` 计数为 `0`；
  - 抽查或全量只读核对各节点 `OWNER_ROOT/config.yaml`：所有 `agents[]` 条目均为 `skills_selection_mode: explicit_denylist`，且迁移计数与受保护本地部署记录一致；
  - 观察 2–3 分钟无异常重启或同步告警即结束核对。无额外显式授权不执行任何生产写入式验证。
