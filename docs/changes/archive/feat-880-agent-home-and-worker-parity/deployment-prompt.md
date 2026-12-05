# feat-880 一次性生产部署迁移提示词

> 适用范围与对象：仅适用于将包含 `feat-880-agent-home-and-worker-parity` 完整实现（M1 + M2）的版本发布至个人生产节点（`mac-mini` 源码部署节点与 `macbook-air` Desktop/Node 节点，及任何自定义 `NANO_OWNER_CONFIG_ROOT` / `node.workspace_base` 的旧版节点）。仅存在本文档不构成生产操作授权；实际执行须由获授权的部署 Agent 按 `.agents/skills/prod-fleet-deploy/SKILL.md` 触发。

## 1. 路径解析、旧状态、目标状态与前提

- **动态路径解析**（不写死 `~/.nanoassistant`）：
  - `OWNER_ROOT = $NANO_OWNER_CONFIG_ROOT`（未设置时默认为 `~/.nanoassistant`）；
  - 每个 Agent 的 `WORKSPACE` 以 `OWNER_ROOT/config.yaml` 中 `agents[].workspace_root`（缺省为 `node.workspace_base/<agent_id>` 或 `OWNER_ROOT/workspaces/<agent_id>`）为准。
- **旧状态**：
  - 各 Agent 的 `ROLE.md`、`HEARTBEAT.md`、`memory/`（含内嵌 `.git`）、`memory-backups/`、`memory-legacy/`、`maintenance/`、`dsh-plugins/`、`plugins.json`、`skills/`、`workflows/`、`config.yaml` 位于 `<WORKSPACE>/.nanoassistant/`；
  - 节点共享插件清单位于 `OWNER_ROOT/plugins.json`；
  - 随包内置 Skills 被复制在 `OWNER_ROOT/skills/` 中，与用户自装/自建的全局 Skill 混杂；
  - 绑定到外部 Git 代码仓的宿主 `.git/info/exclude` 可能含 Nano 自动追加的 `.nanoassistant/` 行。
- **目标状态**：
  - 每个已配置 Agent 拥有 `OWNER_ROOT/agents/<agent_id>/`（含 `ROLE.md`、`HEARTBEAT.md`、`memory/`、`memory-backups/`、`maintenance/`［含 `skill-state/`］、`plugins/`、`workflows/` 及 `.migrated-v1` 收据）；
  - 原 `<WORKSPACE>/.nanoassistant/skills/` 中非内置用户 Skill 迁入 `<WORKSPACE>/.agents/skills/`（收据记录 `copied_project_skills` 列表），原 `<WORKSPACE>/.nanoassistant/` 在关联同一工作区的全部 Agent 均迁完后归档移至 `OWNER_ROOT/backups/legacy-workspace-migration/`，代码仓内不再存在 `.nanoassistant/` 且已清理宿主 `.git/info/exclude` 中的 `.nanoassistant/` 注入行；
  - 原 `OWNER_ROOT/plugins.json` 迁至 `OWNER_ROOT/plugins/plugins.json`；
  - 原 `OWNER_ROOT/skills/` 中所有非内置用户 Skill 迁入 `~/.agents/skills/`（同名不覆盖，收据 `OWNER_ROOT/.layout-migrated-v1` 记录 `copied_global_skills`），旧 `OWNER_ROOT/skills/` 归档至 `OWNER_ROOT/backups/legacy-global-skills-<ts>/`；
  - 随包内置 Skills 统一独立托管于 `OWNER_ROOT/builtin-skills/{root,shared,personal}/`。
- **实现前提**：
  - 目标版本已完整合入 `feat-880` M1 与 M2，CI 全绿；
  - 已在隔离副本环境完成单 Agent、多 Agent 共仓、旧工作区 `config.yaml` 审计、`~/.nanoassistant/skills/` 非内置迁移、中断重跑幂等性与完整回滚的验收并留存证据。

## 2. 执行时机与最小步骤

1. **前置只读盘点与自定义配置审计（停服前）**：
   - 核查本地部署记录与 `OWNER_ROOT/.layout-migrated-v1` + 全部 Agent 的 `OWNER_ROOT/agents/<agent_id>/.migrated-v1`：若全部已存在且对应目标版本，则跳过迁移仅执行只读健康核对。
   - 盘点 `OWNER_ROOT/config.yaml` 中所有 `agents[].agent_id`、`workspace_root`、各 `<WORKSPACE>/.nanoassistant/` 文件计数、宿主仓库 `.git/info/exclude` 内容、`git status` 基线，以及 `OWNER_ROOT/skills/` 中非内置用户 Skill 列表。
   - **关键审计**：逐一检查每个 `<WORKSPACE>/.nanoassistant/config.yaml` 是否存在自定义 `auto_mode` 或 `self_evolution` 配置；若存在，在升级前将其有效覆盖合入 `OWNER_ROOT/config.yaml`（节点或对应 Agent 配置），防止移除局部 `config.yaml` 后策略静默回退。
   - 全部盘点结果写入受保护的本地部署记录（不把秘密或原始生产数据写回本仓）。
2. **停服与完整只读备份**：
   - 停止目标节点服务（等待 Node 与 DSH 子进程优雅退出，不强杀写盘会话）。
   - 在 `OWNER_ROOT/deploy-backups/feat-880-<timestamp>/` 完整备份：
     - `OWNER_ROOT/config.yaml`；
     - `OWNER_ROOT/plugins.json`（若存在）；
     - `OWNER_ROOT/skills/`（若存在）；
     - 每个 `<WORKSPACE>/.nanoassistant/`；
     - 每个 Git 代码仓的 `.git/info/exclude` 原文（若存在）。
   - 保留渠道凭据、`.dsh-runtime/` 及所有无关配置原样不动。
3. **切换目标版本并启动触发一次性幂等迁移**：
   - 切换目标代码/安装包版本并启动节点服务。
   - 节点内置幂等迁移器自动执行：
     - 迁移 `OWNER_ROOT/plugins.json` → `OWNER_ROOT/plugins/plugins.json`；
     - 迁移 `OWNER_ROOT/skills/` 中所有非内置用户 Skill → `~/.agents/skills/`（不覆盖已有同名）并归档旧目录，写入 `OWNER_ROOT/.layout-migrated-v1`；
     - 逐 Agent 迁移 `<WORKSPACE>/.nanoassistant/` 私有资产 → `OWNER_ROOT/agents/<agent_id>/`、非内置工作区 Skill → `<WORKSPACE>/.agents/skills/`、重算 Skill 统计哈希写入 `maintenance/skill-state/`，并写入 `OWNER_ROOT/agents/<agent_id>/.migrated-v1`；
     - 同一 `<WORKSPACE>` 关联的全部 Agent 均有 `.migrated-v1` 后，归档移走 `<WORKSPACE>/.nanoassistant/` 并从宿主 `.git/info/exclude` 移除 `.nanoassistant/` 注入行；
     - 原子同步 `OWNER_ROOT/builtin-skills/{root,shared,personal}/`。

## 3. 中断继续与完整失败回退

- **中断后继续**：
  - 节点与每 Agent 迁移均以目标文件“已存在不覆盖”与 `.migrated-v1` / `.layout-migrated-v1` 原子收据保证幂等；未写收据前源目录不移走。中途中断后直接重启目标版本节点即可安全续跑。
- **失败完整回退（含代码仓与全局目录闭环）**：
  1. 停止目标版本节点进程；
  2. 切回上一已验证发布版本；
  3. 从 `OWNER_ROOT/deploy-backups/feat-880-<timestamp>/` 还原 `OWNER_ROOT/config.yaml`、`OWNER_ROOT/plugins.json`（若原有）与 `OWNER_ROOT/skills/`（若原有）；
  4. 按 `OWNER_ROOT/.layout-migrated-v1` 记录的 `copied_global_skills` 列表，仅移除本次新复制到 `~/.agents/skills/` 的目录（不碰原本已存在的用户 Skill）；
  5. 对每个 Agent：还原 `<WORKSPACE>/.nanoassistant/`，按 `OWNER_ROOT/agents/<agent_id>/.migrated-v1` 记录的 `copied_project_skills` 列表精确移除本次新复制到 `<WORKSPACE>/.agents/skills/` 的目录（不碰仓库原有 Skill，保证 Git 仓库无残留未跟踪文件），并从备份原文还原宿主仓库的 `.git/info/exclude`；
  6. 移除本次新建的 `OWNER_ROOT/agents/` 与 `OWNER_ROOT/.layout-migrated-v1`（或移至故障诊断目录留存），启动旧版本节点确认恢复 `online`。

## 4. 验证边界（隔离验证 vs 生产有限核对）

- **隔离环境验证（交付前在 M1/M2 验收完成，不推迟至生产）**：
  - 隔离副本中验证：单 Agent 与双 Agent 共用同一 Git 仓库迁移、旧工作区 `config.yaml` 告警备份、旧 `OWNER_ROOT/skills/` 非内置用户 Skill 迁入 `~/.agents/skills/`、重复启动幂等性、中途模拟失败后续跑，以及完整回滚后代码仓 `git status` 与 `.git/info/exclude` 恢复原样。
- **生产环境有限只读核对（默认只读，不发测试消息、不建测试卡片、不做写入式回归）**：
  - 核对节点状态 `online` 且启动日志无报错或迁移异常；
  - 核对 `OWNER_ROOT/.layout-migrated-v1` 存在，且盘点出的全部非内置原全局用户 Skill 均可在 `~/.agents/skills/` 中找到；
  - 核对 `config.yaml` 中每个 Agent 的 `OWNER_ROOT/agents/<agent_id>/` 下均存在 `.migrated-v1`、`ROLE.md`（若原有）、`memory/MEMORY.md`（且 `memory/.git` 健康）及 `plugins/`（若原有）；
  - 核对 `OWNER_ROOT/builtin-skills/{root,shared,personal}/` 目录非空且 7 个 `root` / 全部 `shared` / PA `personal` 名称齐全；
  - 核对绑定外部 Git 代码仓的 workspace 下已无 `.nanoassistant/`，`git status` 未因升级新增未跟踪噪音；
  - 观察 2–3 分钟无异常重启或配置同步报错即结束核对。无额外显式授权不执行任何生产写入式测试。
