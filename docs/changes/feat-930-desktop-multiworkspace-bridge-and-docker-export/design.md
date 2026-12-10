# feat-930: Crewden Desktop 多空间秒切后台并发在线、跨空间轻量资产桥接与一键 Docker 迁移包 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **Desktop Rust 宿主（`apps/desktop`）**：
  - `apps/desktop/src/config.rs`：`PersistedHostConfig` 当前仅记录 `workspace_mode`、`im_origin` 与单一 `last_remote_im_origin: Option<String>`，无法持久化多个团队工作空间及其标签与单空间后台驻留偏好（`keep_alive_in_background`）。
  - `apps/desktop/src/host_server.rs`：`handle_put_server`（第 1459–1463 行）在从 `Solo` 切换到 `Remote` 时无条件调用 `stop_solo_node_only`、`stop_active_solo_im` 与 `disable_tailscale_serve_for_solo`，导致每次切去团队空间都会掐断个人空间的后台任务、已配对手机与受邀同事连接，且切回个人空间需要重新冷启动 `Solo IM` 与 `Solo Node`。
  - `apps/desktop/src/lib.rs`：`spawn_managed_node_supervisor`（第 234–317 行）仅对当前前台单一 `cfg.storage_key()` 维护 `(first_check, expected_running)` 并执行 `supervise_node`，未并发巡检其他已开启后台保活的已保存空间节点。
  - `apps/desktop/src/updater.rs`：应用内热更新切换与 `prune_stale_update_cache` 目前仅围绕当前前台 `storage_key` 检查在途任务与保留包哈希，多空间并发保活时需汇总所有运行中受管节点的 `active_tasks` 并保留所有 `connections/*/.desktop-active.json` 引用的 `version_root` 哈希。
- **Node 本地管理与跨连接桥接（`apps/node`、`packages/product-contracts`）**：
  - `apps/node/src/local-admin.ts`、`apps/node/src/local-bridge.ts`、`apps/node/src/main.ts`：各工作空间按 `connections/solo-local` 与 `connections/<sha256(origin)[..16]>` 隔离存储 `config.yaml` 与 `.dsh-runtime/<node_id>/.credentials.yaml`（`@deepseek-ai/dsh-credentials-local` 文件级 `0o600` 凭据库，内置文件监听与 `NativeModelSetup` `model.setup.sync` RPC），但所有节点共享同一 `ownerRoot`（默认 `~/.nanoassistant`，含 `agents/<agent_id>/ROLE.md`、`HEARTBEAT.md` 及正式记忆文件 `MEMORY.md`、`MEMORY_INDEX.md`、`entities/`、`knowledge/`、`projects/`、`work-history/`）。目前缺少从 `solo-local` 只读枚举可复用资产、本机拷贝模型服务与 `.credentials.yaml` 记录并通知运行中团队节点热生效、以及为克隆数字员工准备独立 `target_agent_id` / 拷贝记忆快照的 `local-admin` 命令。
- **IM 服务端离线快照导出工具（`apps/im-server`）**：
  - `apps/im-server/src/server.ts`、`media.ts`、`user-avatars.ts`、`identity.ts`、`Dockerfile`、`docker-compose.yml`：官方容器镜像 `ghcr.io/mrchen116/crewden-im:latest` 挂载 `/data` 卷，读取 `/data/im_service.sqlite3`、`/data/.im_jwt_secret`、`/data/uploads/`、`/data/message-images/` 与 `/data/user-avatars/`。本机 `Solo IM` 的唯一房主由 `soloBootstrapAccount` 以未知随机密码创建且未开团前无 `company_initialization` 记录；若直接拷贝原库关闭 `IM_SOLO_MODE` 启动，`isSetupRequired()` 因已有真人行返回 `false`，房主无已知密码将无法登录。
- **Desktop / Web 前端（`src/IM/frontend`）与随包内置手册（`packages/personal-assistant/assets/skills/nanoassistant-docs`）**：
  - `src/IM/frontend/src/desktop/desktop-workspace-switch-dialog.tsx` 与 `src/IM/frontend/src/components/layout/im-shell.tsx`：当前仅支持“回到个人空间”与单个手动 URL 输入框，无多空间列表、节点后台在线徽标、后台保活开关或侧栏快捷空间入口；缺少团队空间内的「从个人空间导入模型与助手」面板及 `/settings/remote-access` 底部的「导出 Docker 迁移包」卡片。
  - `nanoassistant-docs/references/{getting-started,web-im-and-agents}.md` 需同步多空间切换保活、跨空间模型/助手导入与 Docker 迁移包指引。

### 既有约束

- **架构依赖红线（[SPEC.md](../../../SPEC.md) & `AGENTS.md`）**：
  - `apps/desktop` 仅通过 HTTP 与受管 CLI 子进程（`apps/node/lib/cli.js local-admin`、`apps/im-server/lib/main.js`）协作；`apps/im-server` 仅依赖 `@nano/product-contracts`；不引入任何跨包私有 import。
  - **模型凭据零上云红线**：复用个人空间模型服务时，API Key 与 OAuth 订阅凭据（`.credentials.yaml`）严禁通过 WebView JS 明文读取，也严禁通过 `/im/v1/*` 发送至远端团队 IM 服务器；全程仅由本机 `local-admin` 在同一 OS 用户私有目录（`0o600`）与本机 Unix Socket / Named Pipe 桥接间完成同步。
  - **PA 与私人会话隔离红线**：跨空间导入严格过滤 `personal_agent != null`，绝不导出 PA、PA 记忆、`proactivity-signals.md` 或任何 `Solo IM` 聊天记录；克隆普通数字员工必须分配全新的 `target_agent_id`，确保在共享 `ownerRoot/agents/<agent_id>` 下拥有完全独立的 Agent Home 目录，绝不与原个人空间助手共用同一记忆目录。
  - **本机运行库零污染与导出安全红线**：Docker 迁移包导出严禁只靠裸文件拷贝运行中的 WAL SQLite，必须使用 SQLite `VACUUM INTO` 生成事务一致性独立副本，且**仅在导出的临时副本库内**写入新管理员用户名/密码哈希与组织初始化、清理本机配对码与旧会话令牌；严禁在命令行 `argv`、宿主日志或 `README-MIGRATE.txt` 中记录明文管理员密码；导出触发接口仅暴露于受 `__crewden_desktop_cap` 保护的桌面回环宿主 `/desktop/v1/solo/docker-export*`，绝不暴露于 `:18011` 局域网/Tailscale 端口。
- **Agent Context 影响判断**：
  - 本 unit 不改变系统提示词常驻前缀、工具定义或记忆注入协议，仅更新随包按需查阅手册 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md` 与 `references/web-im-and-agents.md`（Consumer：用户向 PA 询问多空间同时在线、如何把个人空间的模型或助手带进团队、或如何把个人/小团队空间迁移到 7×24 Docker 服务器时，PA 经 `skill` / `skill_view` 按需加载；Context Lifecycle：静态随包参考文档，零常驻前缀膨胀、零 prompt cache 失效；Interactions：与 `feat-921`/`feat-929` 既有章节保持术语一致，全篇使用「节点」；Validation：`sync-builtin-skills.test.ts` + Gate 4 G1 在真实 PA 会话轨迹上执行 `agent-context-review`）。

### 可复用能力

- **复用 `NativeModelSetup` `model.setup.sync` 与 `dsh-credentials-local`**：`packages/dsh-integration/src/model-setup.ts:171-179` 与 `@deepseek-ai/dsh-credentials-local` 已原生支持原子读写 `$DSH_HOME/.credentials.yaml`（`version: 1`，含 `api-key` 与 `grant` 记录）及运行期热同步 `'ordinary'` 与各 `'personal:*'` 分区，配合 `configuration.onModelsChanged` 自动向团队 IM 推送 `node.capabilities.changed`。
- **复用标准团队助手创建契约 `POST /im/v1/nodes/:node_id/agents`**：`apps/im-server/src/agent-creation.ts::createAgent` 已原生支持传入 `agent_id`、`display_name`、`avatar_variant`、`description`、`work_mode`、`collaboration_scope`、`default_model`、`model_fallbacks`、`reasoning_effort`、`approval_mode`、`worker_policy`、`features`、`skills`（`explicit_denylist`）、`tool_allowlist`、`initial_role`、`workspace_root` 与 `confirm_existing_workspace`，无需在 `apps/im-server` 新增任何特权克隆接口。
- **复用 `apps/im-server` 内置 `node:sqlite` (`DatabaseSync`) 与 `bcryptjs`**：无需新增原生依赖或系统 `sqlite3` / `tar` CLI，直接由随包 Node 运行时完成 `VACUUM INTO`、密码哈希、副本库事务改写与 POSIX `ustar` `.tar.gz` 流式打包（macOS / Windows / Linux 行为完全一致）。

## 架构总览

```mermaid
flowchart TB
  subgraph DesktopHost["Crewden Desktop Rust Host (127.0.0.1:<host_port>)"]
    WSReg["Saved Workspaces Registry\n(solo://local + N 个 Team Origins\n独立 keep_alive_in_background)"]
    MultiSup["Multi-Workspace Supervisor\n(并发保活 Solo IM + Solo Node + Team Nodes\n退出统一回收 / 热更新汇总在途任务)"]
    ExportAPI["POST /desktop/v1/solo/docker-export\n& /reveal (严格 Cap Cookie 保护)"]
  end

  subgraph LocalDisk["本机私有目录 (~/.nanoassistant)"]
    SoloConn["connections/solo-local/\nconfig.yaml + .dsh-runtime/<id>/.credentials.yaml"]
    TeamConn["connections/<team-hash>/\nconfig.yaml + .dsh-runtime/<id>/.credentials.yaml"]
    AgentHomes["agents/<solo_agent_id>/ ──(独立快照拷贝)──> agents/<cloned_team_agent_id>/\n(ROLE.md / HEARTBEAT.md / 可选正式记忆副本)"]
    SoloDB["solo-im/\nim_service.sqlite3 + uploads/\n+ message-images/ + user-avatars/"]
  end

  WSReg --> MultiSup
  SoloConn -->|"local-admin import-solo-models\n(纯本地 0o600 合并 + LocalNodeBridge reloadModels)"| TeamConn
  AgentHomes -->|"POST /im/v1/nodes/:team_node/agents\n+ local-admin finalize-solo-agent-clone"| TeamIM["远端 / 团队 IM Server"]
  ExportAPI -->|"stdin 传密, VACUUM INTO 临时副本\n副本内初始化管理员 & 新 .im_jwt_secret"| TarGz["exports/crewden-im-migration-<ts>.tar.gz\n(docker-compose.yml + data/* + README-MIGRATE.txt)"]
  SoloDB -.->|"只读在线快照 (零改动原库)"| ExportAPI
```

## 关键决策

### D1：多工作空间持久化注册表、一键秒切与后台多节点并发驻留
- **理由**：彻底解耦“前台 WebView 正在看哪个空间”与“后台哪些受管节点/本机 IM 保持在线”，实现 1 秒内无冷启动切换，同时保证通知不串台、热更新不中断后台任务、退出零残留：
  1. **持久化模型与无损自动回填（`apps/desktop/src/config.rs`）**：
     - `PersistedHostConfig` 新增 `#[serde(default)] pub saved_workspaces: Vec<SavedWorkspaceEntry>`：
       ```rust
       pub struct SavedWorkspaceEntry {
           pub storage_key: String, // "solo://local" 或规范化 origin
           pub mode: WorkspaceMode, // solo | remote
           pub im_origin: String,
           pub label: String,
           #[serde(default = "default_true")]
           pub keep_alive_in_background: bool,
           pub last_used_at: u64,
       }
       ```
     - **升级自动回填**：`load_or_init_host_config` 读取旧版 `host-config.json`（结合 `sessions.json`）时，自动幂等补齐 `solo://local`（当 `solo_available` 或已有 Solo 会话/数据库时，默认 `label = "个人空间"`、`keep_alive_in_background = true`）、当前 `im_origin`（若为 `Remote`）、`last_remote_im_origin` 及 `sessions.by_origin` 中全部合法远端 Origin（默认 `label` 取主机名如 `im.crewden.work`，`keep_alive_in_background = true`）。每次 `PUT /desktop/v1/server` 切服或 `forward_im_auth_establish` 登录/注册/配对成功时自动 `upsert` 更新 `last_used_at`。
  2. **秒级切服与按空间后台驻留控制（`apps/desktop/src/host_server.rs` & `lib.rs`）**：
     - **`Solo -> Remote` 不再杀停已开启保活的本机空间**：`handle_put_server` 切往远端团队地址时，若 `solo://local` 的 `keep_alive_in_background == true`（默认），**保留运行中的 `Solo IM`、`Solo Node` 及已配置的 `tailscale serve` 继续在后台工作**；仅当 `keep_alive_in_background == false` 时才停止本机受管栈。
     - **`Remote -> Solo` 亚秒级热切回**：当后台 `Solo IM` 已处于健康运行态时，`handle_put_server({ mode: "solo" })` 在 `solo_transition_lock` 下直接校验 `/health`（若 `sessions.json["solo://local"]` 缺失或即将过期则调用毫秒级 `rebootstrap_active_solo_session`），立即置 `SoloStartupState::Ready` 并返回新 `context`，无需重启任何进程或出现准备等待页。
     - **多空间节点并发巡检（`spawn_managed_node_supervisor`）**：将原先单 `(context, first_check, expected_running)` 升级为 `HashMap<String, WorkspaceSupervisionSlot>`，每轮巡检遍历「当前前台空间 ∪ 所有 `keep_alive_in_background == true` 的已保存空间」：
       - 若 `solo://local` 虽在后台但 `keep_alive_in_background == true` 且已有初始化完成的 `solo-im/im_service.sqlite3`（例如以远端空间为上次前台冷启动打开 Desktop 时），后台自动拉起 `Solo IM` 并在就绪后巡检保活 `Solo Node`；
       - 对每个持有有效 `sessions.by_origin[key]` 且存在 `connections/<slug>/.desktop-active.json`（`user_stopped != true`）的空间，通过轻量本地 IPC `ping_local_bridge` 保活监控其受管 `apps/node` 守护进程。
     - **前台通知隔离与空间管理接口**：
       - 系统原生通知与托盘未读数（`ActiveDaemonSession`）继续严格只绑定当前**前台激活空间**，切换前台空间时立即清理旧空间通知上下文，杜绝后台空间通知点击误跳或跨租户信息混杂。
       - 新增 `GET /desktop/v1/workspaces`（返回当前激活 `active_storage_key` 及各已保存空间的实时快照：`storage_key`、`mode`、`im_origin`、`label`、`keep_alive_in_background`、`has_session`、`account_display_name`、`account_username`、`node_managed`、`node_online`、`solo_running`）与 `POST /desktop/v1/workspaces/manage`（支持 `action: "update"` 修改自定义名称 `label` 或切换 `keep_alive_in_background`——置 `false` 且处于后台时立即优雅停止该空间受管节点/Solo 栈；`action: "remove"` 移除非当前前台的远端空间——优雅停止该空间受管节点、删除 `.desktop-active.json`、清除 `sessions.by_origin[key]` 与该空间本地已读历史 `HistoryStore`）。
     - **热更新与退出一致性（`apps/desktop/src/updater.rs` & `lib.rs`）**：
       - `prune_stale_update_cache` 扫描 `connections/*/.desktop-active.json` 与 `desktop-ui-active.json`，保留所有仍被任一空间引用的 `version_root` 哈希，防止误删后台空间正在运行的捆绑包目录；热更新切换前汇总所有在线受管节点的 `active_tasks`，避免打断后台空间在途任务；
       - 应用退出或 `--stop` 时，`shutdown_solo_stack_for_exit` + `stop_all_managed_local_nodes` 统一优雅关停所有前台与后台受管节点、`Solo IM` 与 `tailscale serve`。
  3. **桌面端「空间切换器」体验（`src/IM/frontend`）**：
     - 在 Desktop 左侧导航栏 `.im-shell-rail` 顶部品牌徽标下方/一体式胶囊展示当前空间短标识（如 `个人` 或团队缩写 + 在线状态点），点击即可唤出升级版 `DesktopWorkspaceSwitchDialog`（同时兼容聊天 `+ -> 加入团队`、个人菜单与账号页入口）：一屏清晰列出「个人空间（本机）」与所有已保存团队空间的卡片（含登录账号、本机节点在线绿点、一键切换按钮、`后台保持节点在线` 紧凑开关、重命名/移除操作），底部内置可折叠/直填的「＋ 加入新团队」地址栏。

### D2：跨空间轻量资产桥接（`Solo -> Team` 本机模型零外泄复用 + 普通数字员工选择性克隆）
- **理由**：消除用户从个人空间步入团队空间时的重复配置摩擦，同时在架构层面 100% 兑现“密钥不出本机、PA 绝不外泄、工作目录与记忆快照按需可控且物理目录完全隔离”：
  1. **只读探测本机个人空间可桥接资产（`GET /desktop/v1/local-node/solo-assets` + `local-admin inspect-solo-assets`）**：
     - 仅在 Desktop 当前处于 `Remote` 团队模式且调用者已通过当前团队 IM 鉴权时开放（若当前团队已绑定本机节点，额外校验 `caller.owner_id` 与该团队本机节点 `owner_id` 一致，防止借他人电脑登录时越权读取机主资产；若当前团队节点处于 `unbound` 待绑定态，则先引导一键连接本机节点后再开放导入执行）。
     - `local-admin inspect-solo-assets` 读取 `connections/solo-local/config.yaml` 与 `<ownerRoot>/agents/*`，返回**纯脱敏元数据**（绝不含任何 API Key 或 token）：
       - `solo_initialized: boolean`；
       - `team_node_status: { bound: boolean, online: boolean, node_id: string | null, registered_models: string[] }`；
       - `model_services: Array<{ provider: string, display_name: string, native: boolean, protocol?: string, base_url?: string, credential_stored: boolean, models: Array<{ name: string, id: string, display_name: string }>, already_on_team_node: boolean }>`；
       - `agents: Array<{ agent_id: string, display_name: string, avatar_variant: string | null, description: string, work_mode: 'global' | 'single_thread', default_model: string | null, workspace_root: string, is_external_workspace: boolean, default_workspace_strategy: 'reuse_source' | 'new_isolated', has_role_md: boolean, has_memory_files: boolean }>`（严格过滤 `!agent.personal_agent`；其中 `is_external_workspace` 判定规则为：`!agent.workspace_deletion_identity && !isPathWithinRoot(agent.workspace_root, defaultWorkspacesBase)`，外部项目目录默认推荐 `'reuse_source'`，默认分配目录默认推荐 `'new_isolated'`）。
  2. **一键本地同步模型服务与凭据（`POST /desktop/v1/local-node/import-solo-models` + `local-admin import-solo-models`）**：
     - 请求体 `{ providers?: string[] }`（省略或为空数组时默认导入全部 Solo 已配置服务）。
     - Rust 宿主校验 `caller.owner_id` 必须与当前团队连接 `connections/<team-hash>/config.yaml` 的 `node.user_id` 完全一致（否则 `403 foreign_owner` 或 `409 team_node_not_bound`）。
     - `local-admin import-solo-models` 在本机执行：
       1) 读取 `solo-local/config.yaml` 的 `llm.providers` 与 `solo-local/.dsh-runtime/<solo_node_id>/.credentials.yaml`（使用与 `dsh-credentials-local` 兼容的 version-1 YAML 结构解析 `records` 与 `refs`）；
       2) 将选中的 `ModelProvider` 幂等合并进 `<team-hash>/config.yaml` 的 `llm.providers`（按 `provider.name` 合并；若自定义服务存在同 `base_url + protocol + display_name` 则幂等复用不重复堆叠；若团队节点原 `default_model` 为空则设为导入的首个默认模型并生成新 `llm.revision`）；
       3) 将选中 provider 对应的 `records["llm-pi-ai/<provider>"]`（含 API Key 记录与 ChatGPT `openai-codex` OAuth `grant` 记录）原子合并写入 `<team-hash>/.dsh-runtime/<team_node_id>/.credentials.yaml`（权限严格锁定 `0o600`，目录 `0o700`）；
       4) **运行期免重启热生效**：在 `LocalNodeBridge`（`packages/product-contracts/src/desktop-local-wire.ts`、`apps/node/src/local-bridge.ts`、`apps/node/src/main.ts`）新增本地 IPC 方法 `reloadModels`（校验 `ownerId`）：运行中的团队节点重读 `config.yaml` 最新 `llm` 与 `.credentials.yaml`，向 `'ordinary'` 及所有活跃 `'personal:*'` 分区广播 `model.setup.sync`，更新内存 `configuration.value.llm` 并立即触发 `publishCatalogChange(modelRevision)` 向团队 IM 上报 `node.capabilities.changed`（若守护进程桥接暂未响应则平滑 `restart` 守护进程兜底）。全程零密钥出本机、毫秒级在团队 IM 生效！
  3. **选择性克隆普通数字员工并精细控制工作目录与记忆快照（`POST /desktop/v1/local-node/clone-solo-agent`）**：
     - 请求体：
       ```ts
       {
         source_agent_id: string,
         display_name?: string,
         collaboration_scope: 'team' | 'project' | 'owner_only',
         workspace_strategy: 'reuse_source' | 'new_isolated',
         memory_strategy: 'empty' | 'copy_snapshot',
         auto_import_required_models?: boolean // 默认 true
       }
       ```
     - Rust 宿主串联三步原子可恢复流程：
       1) **本地预检与依赖模型补齐（`local-admin prepare-solo-agent-clone`）**：校验团队本机节点属于 `caller.owner_id`，确认 `source_agent_id` 存在于 `solo-local/config.yaml` 且**绝非 `personal_agent`**（若为 PA 直接 `403 personal_agent_export_forbidden`）；提取原助手完整配置、`<ownerRoot>/agents/<source_agent_id>/ROLE.md`（排除默认占位文本）与 `HEARTBEAT.md`；若 `auto_import_required_models !== false` 且原助手引用的 `default_model` / `model_fallbacks` / `worker_policy` DSH 模型所属 provider 尚未在团队节点注册，自动先行执行该 provider 的 `import-solo-models`；生成不与 `<ownerRoot>/agents/*` 及团队已有 `agent_id` 冲突的全新 `target_agent_id`（形如 `<clean_base>-team-<4位随机hex>`）；
       2) **标准团队 IM 创建（`POST /im/v1/nodes/:team_node_id/agents`）**：Rust 宿主携带当前用户的团队 `Bearer access_token` 向团队 IM 发起标准 `createAgent` 请求（传入 `agent_id: target_agent_id`、`collaboration_scope`、`initial_role`、`workspace_root: workspace_strategy === 'reuse_source' ? source_workspace_root : null`、`confirm_existing_workspace: workspace_strategy === 'reuse_source'` 及原助手的 `work_mode`、`features`、`skills`、`tool_allowlist`、`default_model`、`reasoning_effort`、`approval_mode`、`worker_policy`、`avatar_variant`、`description`）；
       3) **可选记忆文件快照与 `HEARTBEAT.md` 落盘（`local-admin finalize-solo-agent-clone`）**：在新建的目标独立 Agent Home（`<ownerRoot>/agents/<target_agent_id>/`）内：若原助手存在非空 `HEARTBEAT.md` 则写入独立副本；若 `memory_strategy === 'copy_snapshot'`，将 `<ownerRoot>/agents/<source_agent_id>/` 下的正式记忆 Markdown 文件（`MEMORY.md`、`MEMORY_INDEX.md` 及 `entities/`、`knowledge/`、`projects/`、`work-history/` 子目录下的 `.md` 文件，严格排除 `.git/`、锁文件、`proactivity-signals.md`、`proactive-policy.md` 及任何运行时会话轨迹）深拷贝至 `<ownerRoot>/agents/<target_agent_id>/`，绝不使用软硬链接或共享目录。
  4. **前端自然融入团队引导与管理流（`src/IM/frontend`）**：
     - 在 Desktop 远端团队空间的首次设置引导 Step 1（连接模型页顶部提示条）、`/settings/models` 顶部及 `/settings/agents`（「从个人空间导入」按钮唤起 `SoloToTeamBridgeDialog`）提供清爽直观的导入体验：上半区一键复用本机模型服务（已同步标绿「已就绪」），下半区勾选要带入团队的数字员工，每行直选 `团队公开 / 项目级 / 私有` 并提供可点击展开的「工作目录与长期记忆设置」折叠面板（按外部项目目录 vs 默认工作目录自动预选默认值）。

### D3：一键导出 7×24 Docker 迁移包（在线 `VACUUM INTO` 快照 + 副本管理员无锁死初始化）
- **理由**：让单机个人空间或已通过 `feat-929` 邀请了几位同事的小团队能够零命令行干预数据库、零中断当前使用、零登录死锁地无缝升格到官方 `ghcr.io/mrchen116/crewden-im:latest` Docker 常驻部署：
  1. **宿主安全接口与密码零命令行泄露（`apps/desktop` + `apps/im-server`）**：
     - 新增仅绑定于 Desktop 回环宿主且受 `__crewden_desktop_cap` 保护的 `POST /desktop/v1/solo/docker-export` 与 `POST /desktop/v1/solo/docker-export/reveal`。
     - 请求体：`{ admin_username: string, admin_password: string, public_url?: string }`（`public_url` 默认 `"http://localhost:8011"`）。
     - Rust 宿主使用内置 Node 运行时调用 `node <bundle>/apps/im-server/lib/main.js export-migration --source-db <solo_im_db_path> --output-dir <desktop_home>/exports`，**所有含 `admin_password` 的参数均通过子进程 `stdin` JSON 一次性管道传入并立即关闭 `stdin`**，严禁出现在进程 `argv`、环境变量或宿主日志中。
  2. **`apps/im-server` 在线一致性快照与副本库非 Solo 管理员初始化（`apps/im-server/src/docker-migration-export.ts`）**：
     - **参数与冲突前置校验**：
       - 校验 `source-db` 存在且已包含唯一本机 Owner；
       - 校验 `admin_username` 非空、最长 64 字符、非保留身份（`!isReservedUsername`），且在源库中不与除本机 Owner 以外的任何其他已注册受邀成员 `username` 冲突（冲突时返回 `409 username_already_taken` 中文提示）；
       - 校验 `admin_password` 满足 `8` 字符至 `72` UTF-8 字节边界（不合规返回 `422 invalid_password` 中文提示）；
       - 校验 `public_url` 为合法的 `http://` 或 `https://` Origin（不含路径、查询串或内嵌凭据；若为公网明文 `http://` 则在响应 `warnings` 与 `README-MIGRATE.txt` 给出建议切换 HTTPS 反代的提醒，私网 RFC1918 HTTP 自动在生成的 `docker-compose.yml` 中置 `IM_ALLOW_PRIVATE_HTTP: "1"`）。
     - **在线 `VACUUM INTO` 独立临时目录**：
       - 在 `<output-dir>/.staging-<uuid>/crewden-im-migration/data/` 下打开源库执行 `VACUUM INTO '<staging_data>/im_service.sqlite3'`（只读事务快照，不阻塞且绝不修改正在运行的 `solo-im/im_service.sqlite3`）。
     - **仅在导出副本库内执行独立团队服化改造**：
       - 打开 `<staging_data>/im_service.sqlite3`，计算 `bcrypt(admin_password, 12)`，在单事务内：
         1) 更新唯一本机 Owner 行：`SET username = ?, password_hash = ?, membership_status = 'active', is_company_admin = 1`；
         2) 幂等确保 `company_initialization(singleton, admin_user_id, initialized_at)` 已写入（若此前在 `feat-929` 已开启过小团队则保留原记录与全部受邀同事有效成员身份，若未开团则在此刻自动完成组织初始化）；
         3) 清理本机专属临时凭据表与活跃会话：`DELETE FROM solo_pairing_codes; DELETE FROM solo_team_hosting; DELETE FROM auth_sessions; DELETE FROM auth_ws_tickets; DELETE FROM device_binding_operations;`，并将 `nodes` 表中的状态重置为 `status = 'offline'`（保留全部 `nodes`、`agent_profiles`、`personal_agents`、`conversations`、`messages`、`message_images`、`attachment_storage`、`task_graphs` 业务数据，使新服务器启动时不展示虚假在线节点，待用户节点接入后立即恢复在线）；
         4) 执行 `PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;` 并关闭副本库句柄，保证产出单一干净的 `im_service.sqlite3` 文件（权限 `0o600`）。
     - **全量媒体目录、全新会话密钥与编排文件打包**：
       - 在 `<staging_data>/.im_jwt_secret` 生成全新的 256-bit 随机密钥（`0o600`）；
       - 完整拷贝源库同级目录中的 `uploads/`、`message-images/` 与 `user-avatars/`（排除 `.*.tmp` 未提交临时文件）至 `<staging_data>/`，使所有历史聊天图片、文件附件与自定义真人头像在容器挂载 `./data:/data` 后 100% 原地可读；
       - 生成开箱即用的 `docker-compose.yml`（使用官方镜像 `ghcr.io/mrchen116/crewden-im:latest`，挂载 `./data:/data`，预填 `IM_PUBLIC_URL`、`IM_ALLOW_PRIVATE_HTTP` 与 `IM_REGISTRATION_MODE: invite`）与中英双语 `README-MIGRATE.txt`（写明解压命令、`docker compose up -d`、健康检查 URL、管理员登录用户名以及如何在 Crewden Desktop「加入团队」切入新服务器并连接节点，**绝不写入明文密码**）；
       - 使用纯 Node 内置 `zlib.gzip` + 标准 POSIX `ustar` 归档器将 `crewden-im-migration/` 打包为 `<output-dir>/crewden-im-migration-<YYYYMMDD-HHMMSS>.tar.gz`（文件权限 `0o600`），清理 `.staging-<uuid>` 临时目录，返回 `{ archive_path, file_name, size_bytes, public_url, admin_username, compose_command: "tar -xzf <file_name> && cd crewden-im-migration && docker compose up -d", counts: { users, conversations, messages, attachments, agents } }`。
     - `POST /desktop/v1/solo/docker-export/reveal`：严格校验请求文件名无路径穿越且位于 `<desktop_home>/exports/` 目录内真实存在，调用 `open_or_reveal_workspace_path(&state.paths, &target, true)` 在 macOS Finder / Windows Explorer 中高亮定位该归档文件。
  3. **前端导出入口与零认知负担交互（`src/IM/frontend/src/features/settings/remote-access/`）**：
     - 在 `/settings/remote-access`（「多设备与团队邀请」）底部新增卡片「4. 升级为 7×24 常驻服务器（导出 Docker 迁移包）」（仅在 `isSoloHostDesktop()` 本机桌面宿主可见）：简明一句话解释用途（“电脑合盖休眠时同事与手机无法连接；导出迁移包放到云服务器或 NAS 运行，即可保留全部聊天和附件 24 小时在线”），提供「配置并导出迁移包」弹窗（预填管理员用户名、支持一键随机生成高强度密码并复制、预填目标访问地址），导出成功后原地展示数据统计摘要、可一键复制的终端启动命令与「在 Finder / 资源管理器中显示」按钮。

### D4：随包内置手册同步与 `shell_protocol` 递增
- 递增 `scripts/build-desktop-archives.py` 中的 `CURRENT_DESKTOP_SHELL_PROTOCOL`：macOS `4 → 5`，Windows `5 → 6`。
- 同步更新 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md` 与 `references/web-im-and-agents.md`，补充多空间秒切与后台节点并发保活、团队空间一键本地复用个人空间模型与导入普通数字员工（含目录与记忆快照说明、PA 不导出边界）、以及个人空间一键导出 7×24 Docker 迁移包的操作路径。

## 接口与数据流

### 1. Desktop 宿主契约增量（`packages/product-contracts/src/desktop-http.ts` & `desktop-local-wire.ts`）

- `GET /desktop/v1/workspaces` → `DesktopWorkspacesSnapshot`:
  ```ts
  {
    active_storage_key: string,
    items: Array<{
      storage_key: string,
      mode: 'solo' | 'remote',
      im_origin: string,
      label: string,
      keep_alive_in_background: boolean,
      is_active: boolean,
      has_session: boolean,
      account_display_name: string | null,
      account_username: string | null,
      node_managed: boolean,
      node_online: boolean,
      solo_running: boolean,
      last_used_at: number,
    }>
  }
  ```
- `POST /desktop/v1/workspaces/manage`：
  - Request: `{ action: 'update', storage_key: string, label?: string, keep_alive_in_background?: boolean } | { action: 'remove', storage_key: string }`
  - Response: `DesktopWorkspacesSnapshot`
- `GET /desktop/v1/local-node/solo-assets`（需当前处于 `Remote` 模式且 Bearer 鉴权通过）：
  - Response: `DesktopSoloBridgeAssets`（脱敏模型服务摘要 + 非 PA 普通数字员工列表 + 当前团队本机节点绑定/在线状态）
- `POST /desktop/v1/local-node/import-solo-models`（需当前团队本机节点已绑定且 `owner_id` 匹配）：
  - Request: `{ providers?: string[] }`
  - Response: `{ ok: true, imported_providers: string[], imported_models: string[], hot_reloaded: boolean, default_model: string }`
- `POST /desktop/v1/local-node/clone-solo-agent`（需当前团队本机节点已绑定在线且 `owner_id` 匹配）：
  - Request: `{ source_agent_id: string, display_name?: string, collaboration_scope: 'team' | 'project' | 'owner_only', workspace_strategy: 'reuse_source' | 'new_isolated', memory_strategy: 'empty' | 'copy_snapshot', auto_import_required_models?: boolean }`
  - Response: `{ ok: true, target_agent_id: string, display_name: string, collaboration_scope: 'team' | 'project' | 'owner_only', workspace_root: string, workspace_strategy: 'reuse_source' | 'new_isolated', memory_strategy: 'empty' | 'copy_snapshot', imported_providers: string[] }`
- `POST /desktop/v1/solo/docker-export`（仅 Desktop 回环 Cap Cookie 鉴权）：
  - Request: `{ admin_username: string, admin_password: string, public_url?: string }`
  - Response: `{ ok: true, archive_path: string, file_name: string, size_bytes: number, public_url: string, admin_username: string, compose_command: string, warnings: string[], counts: { users: number, conversations: number, messages: number, attachments: number, agents: number } }`
- `POST /desktop/v1/solo/docker-export/reveal`（仅 Desktop 回环 Cap Cookie 鉴权）：
  - Request: `{ file_name: string }`
  - Response: `{ ok: true, resolved_path: string }`

### 2. Node 本地管理与 IPC 契约增量（`packages/product-contracts/src/desktop-local-wire.ts`）

- `localAdminCommands` 新增：
  - `inspect-solo-assets`：只读解析 `solo-local/config.yaml` 与 `<ownerRoot>/agents/*` 输出脱敏模型服务与非 PA 助手元数据；
  - `import-solo-models`：本地合并模型服务与 `.credentials.yaml`（`0o600`）并通过 `LocalNodeBridge` `reloadModels` 热刷新团队节点；
  - `prepare-solo-agent-clone` / `finalize-solo-agent-clone`：读取源非 PA 助手创建候选与 `ROLE.md`、分配独立 `target_agent_id`，并在团队 IM 创建成功后写入独立 `HEARTBEAT.md` 与可选正式记忆文件快照。
- `localBridgeRequests` / `localBridgeReplies` 新增 `reloadModels`（校验 `ownerId`，重读 `config.yaml` 与 `.credentials.yaml`，向全部分区执行 `model.setup.sync` 并向 IM 广播 `node.capabilities.changed`）。
- `apps/im-server/src/main.ts` 新增本地 CLI 子命令 `export-migration`（从 `stdin` 读取 JSON 配置，在线 `VACUUM INTO` 导出并打包 POSIX `ustar` `.tar.gz`）。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend` 实现桌面侧栏顶部空间徽标与多空间秒切弹窗 `DesktopWorkspaceSwitchDialog`（含单空间后台节点保活开关、重命名与移除）、团队空间一键复用个人空间模型与克隆普通数字员工交互（`SoloToTeamBridgeDialog` 及引导页/模型页/助手页快捷条）、以及 `/settings/remote-access` 底部的「导出 Docker 迁移包」卡片与弹窗；纯浏览器 Web IM 通过 `isDesktopClient()` 自动隐藏桌面宿主专属入口，前端 Vitest 覆盖两种上下文。 |
| `Desktop (macOS)` | `native-sync` | `apps/desktop` 递增 `shell_protocol` 至 `5`，持久化并自动回填 `saved_workspaces`，升级 `handle_put_server` 与 `spawn_managed_node_supervisor` 支持 `Solo IM` + `Solo Node` + 多团队受管节点后台并发保活、亚秒级切回、热更新多空间包保留与退出全量回收，实现 `/desktop/v1/workspaces*`、`/desktop/v1/local-node/*solo*` 与 `/desktop/v1/solo/docker-export*`（Finder 定位显示），通过 `cargo test` 与真实打包种子隔离 E2E 验证。 |
| `Desktop (Windows)` | `native-sync` | `apps/desktop` 递增 `shell_protocol` 至 `6`，与 macOS 共享多空间注册表、Windows Named Pipe 多节点并发巡检保活、跨连接 `0o600`/私有目录模型凭据与助手克隆桥接、隐藏窗口调用 `export-migration` 生成 `.tar.gz` 及 Explorer `/select,` 定位显示，通过 `cargo test` 与双平台 `desktop-candidate.yml` 打包冒烟验证。 |
| `iOS` | `platform-exempt` | 本单元全部新增能力均为桌面端多工作空间本地驻留监管、同一电脑跨连接模型凭据/助手本地桥接及本机 Solo 数据库导出 Docker 迁移包（仅新增 `/desktop/v1/*` 回环契约与 `apps/node` / `apps/im-server` 本地 CLI 子命令，未新增或修改任何 `/im/v1/*` 客户端 HTTP/WS 协议）；iOS 移动端不托管本地 Solo IM 或多节点宿主，连接由迁移包启动的 Docker 团队服直接复用既有标准登录协议。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node` 扩展 `local-admin`（`inspect-solo-assets`、`import-solo-models`、`prepare-solo-agent-clone`、`finalize-solo-agent-clone`）与 `LocalNodeBridge`（`reloadModels` 热同步 DSH 模型路由与 `.credentials.yaml` 并实时推送 `node.capabilities.changed`），通过 `apps/node` Vitest 单元与集成测试验证。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：代码、契约、安全隔离与内置手册审查 | 1) 多空间切换与后台并发保活是否存在锁竞态、热更新误删后台空间 `version_root`、跨空间通知串台或退出孤儿进程；移除空间是否完整清理受管节点、会话与已读历史；2) `import-solo-models` 与 `clone-solo-agent` 是否严格校验团队节点 `owner_id`、确保原始 API Key / OAuth 凭据全程零网络外发且落盘 `0o600`、硬拦截 PA 导出并为克隆助手分配独立 `target_agent_id` 与独立 Agent Home（拷贝记忆时排除 `proactivity-signals.md` 与运行轨迹）；3) `docker-export` 是否采用在线 `VACUUM INTO` 只改副本库（零改动运行中 Solo 库）、明文密码零 `argv`/日志/`README` 残留、完整打包 `uploads/` + `message-images/` + `user-avatars/` 并防止迁移后非 Solo 登录锁死；4) 五端契约、`shell_protocol` 递增、内置手册 `nanoassistant-docs` 双参考页更新与真实 PA 轨迹可见性是否准确一致。 | `change-code-review` + `agent-context-review`（Gate 4，审查代码 diff、delta-spec、内置手册及真实打包种子活栈 PA DSH 轨迹） | 静态 diff + `apps/im-server` / `apps/node` / `apps/desktop` (`cargo test`) / 前端 Vitest + `pnpm check:client-contracts` + `pnpm check:ios-runtime` + `pnpm inventory:contracts` + `pytest tests/contract/` + `./scripts/docs-check` + 真实 PA 会话 `session.v4.jsonl.zstd` 轨迹核查。 |
| G2：多空间秒切并发保活、跨空间导入与 Docker 迁移包真实启动端到端旅程及体验审查 | 1) 桌面左侧栏空间徽标与 `DesktopWorkspaceSwitchDialog` 在「个人空间」与已连接团队空间之间一键切换是否亚秒级顺畅、两边节点是否同时保持 `online`、关闭单空间后台保活是否即时停机；2) 在团队空间执行「一键复用个人空间模型服务」与「从个人空间导入助手」（验证折叠的工作目录默认预选与记忆文件快照拷贝，且列表中不出现 PA）后，能否免填 API Key 直接在团队空间与克隆出的数字员工完成真实 LLM 对话；3) 在 `/settings/remote-access` 点击「导出 Docker 迁移包」生成 `.tar.gz` 后，解压其 `data/` 目录并以非 Solo 标准生产入口（`IM_SOLO_MODE` 关闭，完全对齐 Docker `/data` 契约）真实拉起独立 IM 服务进程，浏览器使用导出时设置的管理员账号密码登录能否直接进入并看到 100% 保留的历史会话、附件图片与助手列表；4) 新增桌面弹窗与卡片在标准桌面视口（`1440×900` / `1280×800`）下排版层级、滚动与中英文文案是否自然克制无黑话。 | `product-journey-review` + `frontend-experience-review`（Gate 4，共享真实打包种子 `--isolated-root` 活栈、独立团队 IM 实例、迁移后独立非 Solo IM 实例与关键旅程录屏） | 基于 `build-desktop-archives.py` 真实打包种子（`shell_protocol: 5`）启动 `--isolated-root` 桌面宿主 + 独立团队 IM 服务 + 本机真实 `LLM_PROXY`，并从导出的真实 `.tar.gz` 解压启动第三个非 Solo 迁移验证 IM 实例，使用 Playwright 走通 3 条完整用户旅程、留存高分屏截图与带指针 MP4 关键旅程录屏（`~/.cache/nano-evidence/journeys/feat-930-desktop-multiworkspace-bridge-and-docker-export/`）。 |

## 契约层增量 (delta-spec)

- `im/desktop-client`: [specs/im/desktop-client.md](specs/im/desktop-client.md) — 修订既有「个人空间与团队服务双向隔离切换」条款（将默认切服行为升级为已启用后台驻留的空间保持受管服务并发在线、秒级切换，显式关闭后台保活或退出应用时优雅停止），并新增 2 条 Requirements（`Desktop 支持多空间保存秒切、后台节点并发在线与个人向团队轻量资产桥接` 与 `Desktop 本机个人空间支持一键导出 7×24 Docker 自部署迁移包`）。
- `im/spec`: [specs/im/spec.md](specs/im/spec.md) — 同步 `Desktop Client` 的索引摘要与 Requirement 计数（`11 → 13`）。

## 风险与回退

- **风险 1：多工作空间后台并发运行多个 `apps/node` 守护进程时的内存占用与退出清理**
  - 缓解：在空间切换器中对每个空间提供显式的 `后台保持节点在线` 开关（不用时一键关闭立即停机释放内存），移除空间时同步停机清理；退出客户端时通过 `stop_all_managed_local_nodes` 遍历 `connections/*/.desktop-active.json` 并在 Windows 辅以 Job Object 保底，确保零孤儿进程。
- **风险 2：共享 `ownerRoot`（`~/.nanoassistant/agents/<id>`）下克隆数字员工导致两边记忆目录互相踩踏**
  - 缓解：强制为克隆到团队的助手分配全新的 `target_agent_id`，物理隔离 `<ownerRoot>/agents/<source_id>` 与 `<ownerRoot>/agents/<target_id>`；记忆快照仅执行一次性 `.md` 文件深拷贝，绝不建软硬链接，且硬编码拒绝导出 PA。
- **风险 3：在线拷贝运行中 SQLite 损坏文件，或迁移到 Docker 关闭 `IM_SOLO_MODE` 后无管理员密码锁死**
  - 缓解：使用 SQLite 原生 `VACUUM INTO` 生成事务一致的单文件快照；仅在导出的临时快照库中写入用户显式设置的管理员用户名/bcrypt 密码哈希与 `company_initialization`，并在 Gate 4 用真实非 Solo `apps/im-server` 加载导出产物做端到端登录与数据完整性实测。
- **回退方案**：单空间用户与未连接团队空间的用户体验与既有完全兼容；关闭后台保活即退回单前台节点模式；整 unit 可独立回滚。

## 一次性部署迁移

无。`host-config.json` 的 `saved_workspaces` 由客户端启动时从既有 `im_origin`、`last_remote_im_origin` 与 `sessions.json` 自动幂等回填；无需服务端数据库 schema 变更。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 真实打包种子构建 | `rm -rf "$SEED_DIR"` | `python3 scripts/build-desktop-archives.py --platform darwin-arm64 --output-dir "$SEED_DIR"` | `test -f "$SEED_DIR/manifest.desktop-darwin-arm64.json"`（`shell_protocol == 5`） |
| 隔离 Desktop 宿主（内置 Solo IM + Solo Node + 多空间监管） | `apps/desktop/target/debug/crewden-desktop --isolated-root "$ISO_ROOT" --stop` | `CREWDEN_SUPPRESS_OS_OPEN=1 apps/desktop/target/debug/crewden-desktop --isolated-root "$ISO_ROOT" --seed-archives-dir "$SEED_DIR" --headless-host` | `curl -fsS -H "x-crewden-reload-token: $RELOAD_TOKEN" "http://127.0.0.1:${HOST_PORT}/desktop/internal/status"` |
| 独立远端团队 IM 服务（验证多空间并发在线与 Solo→Team 模型/助手桥接） | `kill "$TEAM_IM_PID"` | `IM_DB_PATH="$TEAM_DIR/im_service.sqlite3" IM_UPLOAD_DIR="$TEAM_DIR/uploads" IM_PUBLIC_URL="http://127.0.0.1:18021" node apps/im-server/lib/main.js serve --host 127.0.0.1 --port 18021` | `curl -fsS http://127.0.0.1:18021/health` |
| 迁移包验证非 Solo IM 服务（从导出的 `.tar.gz` 解压 `/data` 直接启动） | `kill "$MIGRATED_IM_PID"` | `tar -xzf "$EXPORT_TAR_GZ" -C "$MIG_DIR" && IM_DB_PATH="$MIG_DIR/crewden-im-migration/data/im_service.sqlite3" IM_UPLOAD_DIR="$MIG_DIR/crewden-im-migration/data/uploads" IM_PUBLIC_URL="http://127.0.0.1:18031" node apps/im-server/lib/main.js serve --host 127.0.0.1 --port 18031` | `curl -fsS http://127.0.0.1:18031/health` 且浏览器以导出管理员账号密码登录成功读取全部原消息与附件 |

**Review 驱动方式**：在完全隔离的 `$ISO_ROOT`（基于真实打包种子 `--seed-archives-dir`）与本机真实 `LLM_PROXY` 上，用 Playwright 依次走通：① 连接团队空间后在侧栏空间切换器一键秒切「个人空间 ↔ 团队空间」并核验两边节点同时 `online`；② 一键复用个人空间模型服务（免填 Key）并克隆普通数字员工（验证工作目录与记忆快照选项及 PA 隔离）后在团队空间完成真实 LLM 对话（同时在个人空间向 PA 提问验证更新后的 `nanoassistant-docs`）；③ 在 `/settings/remote-access` 一键导出 Docker 迁移包 `.tar.gz`，解压其 `data/` 目录以标准非 Solo 模式拉起独立 IM 服务并用导出的管理员密码登录核验历史消息、图片附件与助手 100% 完好。

**验收前置**：Node 24+、pnpm 11.7.0、Rust toolchain、`ffmpeg` + Playwright Chromium、本机 `LLM_PROXY`（`http://127.0.0.1:4000`）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 多空间秒切并发保活、跨空间模型/助手本地桥接与一键 Docker 迁移包导出闭环 | - | - | `packages/product-contracts`（含生成契约）、`apps/desktop`、`apps/node`、`apps/im-server`、`src/IM/frontend`、`packages/personal-assistant/assets/skills/nanoassistant-docs`、`scripts/build-desktop-archives.py` 及测试 | `[reviewer]` 1) Desktop 左侧导航栏空间入口与 `DesktopWorkspaceSwitchDialog` 完整列出「个人空间」与多个已保存团队空间及其实时节点在线态，切换至团队空间时本机个人空间与已启用后台保活的团队节点继续并发在线、切回个人空间亚秒级即达，关闭单空间后台保活或移除非当前空间立即优雅停机，退出应用零残留进程；2) 在团队空间可一键本地复用个人空间模型服务（免重填 API Key，密钥零网络上传），并可选择普通数字员工克隆至团队空间（严格排除 PA，支持选择目标可见范围、展开切换工作目录沿用/新建策略与长期记忆清空/独立快照拷贝），克隆后立即可在团队空间正常对话且两边记忆目录物理隔离；3) 在个人空间「多设备与团队邀请」页可一键导出 `.tar.gz` Docker 迁移包（含一致性 SQLite 快照、独立管理员初始化、全量附件与头像、`docker-compose.yml` 与迁移说明，且不改动本机运行库、不泄露明文密码），支持复制启动命令与在系统文件管理器中定位；解压其 `data/` 以非 Solo 模式启动独立 IM 后可用所设管理员账号密码直接登录，100% 保留原有对话、图片附件、成员与助手档案。<br>`[worker]` 1) `apps/desktop` Cargo 测试覆盖 `saved_workspaces` 自动回填/增删改、多空间切换并发保活与单空间停机、`prune_stale_update_cache` 跨空间包保留、`/desktop/v1/local-node/*solo*` 鉴权隔离、`/desktop/v1/solo/docker-export*` 及 `shell_protocol` 递增（macOS 5 / Windows 6）；2) `apps/node` 单测覆盖 `inspect-solo-assets`（PA 过滤与外部/默认目录自动识别）、`import-solo-models`（`.credentials.yaml` `0o600` 合并与 `LocalNodeBridge` `reloadModels` 热生效）、`prepare/finalize-solo-agent-clone`（独立 `target_agent_id` 与正式记忆快照深拷贝且排除信号/轨迹文件）；3) `apps/im-server` 单测覆盖 `export-migration` 在线 `VACUUM INTO`、源库零变更、副本管理员密码登录、重名/弱口令拦截、全量媒体目录打包与 `.tar.gz` 解压启动完整度；4) 前端 Vitest、内置手册同步、`pnpm build && pnpm typecheck && pnpm check:client-contracts && pnpm check:ios-runtime && pnpm inventory:contracts`、`pytest tests/contract/`（所有新增测试文件 ≤ 400 行）、`ruff check .`、`./scripts/docs-check` 全绿，并产出真实打包种子隔离活栈截图与 MP4 关键旅程录屏。 |
