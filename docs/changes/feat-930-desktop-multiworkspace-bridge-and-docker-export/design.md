# feat-930: Crewden Desktop 多空间秒切后台并发在线、跨空间轻量资产桥接与一键 Docker 迁移包 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

- Round 1 修订：全面收口 `R1-C1..C4`、`R1-W1..W4` 及 `R1-R1..R2`：
  1) **Docker 迁移包非 root 容器权限与真实容器载体校验（`R1-C1`、`R1-C4`、`R1-R1`、`R1-R2`）**：归档内改为 `seed-data/`（`ustar` `uid=1000/gid=1000`、`0o700`/`0o600` 私密权限）+ 命名卷 `crewden-data:/data` + 同镜像一次性初始化服务 `crewden-im-init`（`user: "0:0"` 幂等灌入数据并 `chown -R 1000:1000 /data && chmod 700 /data && chmod 600 /data/im_service.sqlite3 /data/.im_jwt_secret`），彻底消除 `root` 或 NAS 非 `1000` UID 解压时的 `USER node` `EACCES` 崩溃；修正副本库 SQL 为真实 `company_initialization(singleton, admin_id, active_ids)` 与 `node_binding_operations` / `bind_requests` 等表；在 `.github/workflows/docker-im.yml` 新增真实 Linux Docker 容器 `docker compose up -d` 跨 UID 迁移登录冒烟门禁（并如实记录本机 macOS 开发宿主无 `docker`/`podman` 守护进程的客观事实及本地初始化脚本 + 非 Solo `apps/im-server` 联动验证）；收口迁移后历史节点 `offline` 归因与通过「从个人空间导入」复用模型/克隆数字员工的清晰指引。
  2) **正式记忆目录 `<agentHome>/memory/` 与内置 Git 干净度不变量（`R1-C2`）**：修正记忆路径为 `<ownerRoot>/agents/<id>/memory/` 与 `_index.md`，排除 `knowledge/proactivity-signals.md` 并保留被正式记忆引用的 `knowledge/proactivity-policy.md`，`has_memory_files` 剔除默认空白种子态；在 `prepare-solo-agent-clone` 创建团队助手前预先建立 `<target_agent_id>/memory/` 并完成干净 `git init && git commit`（失败时幂等回滚清理），杜绝 Dreaming `'Uncommitted change'` 或回滚清空快照。
  3) **运行期模型导入串行入队、全量无前缀凭据同步、回环 `nano-local-proxy` 与自定义 `nano-<uuid>` 重映射（`R1-C3`）**：团队节点在线时改为经本地 `LocalNodeBridge` `importModels` 进入守护进程权威 `configuration.persistModels` 队列落盘（仅守护进程停止时离线写盘）；组装 `model.setup.sync` 快照时先读全量既有无前缀 `records`、为免密钥回环自定义服务剥离 `apiKeyEnv` 并补 `{ kind: 'api-key', key: 'nano-local-proxy' }`，向 `'ordinary'`、全部 `'personal:*'` 分区（`<dshRoot>/pa-*`）及 `ConfigurationInspector` 同步；同地址自定义服务复用既有 `nano-<team_uuid>` 时返回 `provider_name_map` / `model_name_map` 自动重写克隆助手的模型前缀。
  4) **后台 Solo 地址解耦、多空间防复活/无会话回收/分连接锁、克隆配置补齐与前端/手册细节（`R1-W1..W4`）**：新增 `cfg.solo_runtime_im_origin()` 解耦后台 Solo 与前台 `cfg.workspace_mode`，防止串绑远端、强刷前台 WebView 或误关 `tailscale serve`；`workspaces_initialized` 一次性回填防移除空间复活，基于 `.desktop-active.json` + `config.yaml` `node.user_id` 停机并新增 `HistoryStore::forget_origin`，生命周期锁与退避按 `storage_key` 细粒度隔离；克隆补齐 `skills_selection_mode: 'explicit_denylist'`、`model_fallbacks`、`ROLE.md <= 2000` 校验、同机 `worker_runtimes` 对齐、`heartbeat` 调度补写与 `desktopUpstreamHttp` 注册；修正 `src/IM/frontend/src/app/shell/app-shell.tsx` 路径并覆盖 `/login`、`/register`、`/onboarding` 全屏页多空间切换入口、引导页查询刷新、Docker `public_url` 显式必填与 `nanoassistant-docs/SKILL.md` 路由表同步。

## 现状分析

### 涉及范围

- **Desktop Rust 宿主（`apps/desktop`）**：
  - `apps/desktop/src/config.rs`：`PersistedHostConfig` 当前仅记录 `workspace_mode`、`im_origin` 与单一 `last_remote_im_origin: Option<String>`，无多工作空间列表与单空间后台驻留开关（`keep_alive_in_background`）。
  - `apps/desktop/src/host_server.rs` & `local_im.rs`：`handle_put_server`（`host_server.rs:1459-1463`）在 `Solo -> Remote` 时无条件停止 `Solo Node`、`Solo IM` 并清理 `tailscale serve`；且 `local_im.rs` 多处（`848, 897, 956, 1776, 1816, 1965, 2012`）与 `host_server.rs:1343` 依赖前台 `cfg.is_solo()` / `cfg.runtime_im_origin()`，尚不支持 `Solo` 在后台独立并发运行。
  - `apps/desktop/src/lib.rs`、`local_node.rs`、`read_history.rs`、`updater.rs`：`spawn_managed_node_supervisor`（`lib.rs:247-316`）仅巡检单一前台 `storage_key` 且整轮持有全局 `state.node_lifecycle` 单锁；`stop_all_managed_local_nodes`（`local_node.rs:588`）仅遍历 `sessions.by_origin`（已登出但仍在运行的节点无法凭会话表取到 `--owner-id`）；`HistoryStore`（`read_history.rs:558`）缺少无需 `user_id` 的整空间清除 `forget_origin(storage_key)`。
- **Node 本地管理与跨连接桥接（`apps/node`、`packages/dsh-integration`、`packages/product-contracts`）**：
  - 各空间按 `connections/solo-local` 与 `connections/<sha256(origin)[..16]>` 隔离 `config.yaml` 与 `.dsh-runtime/<node_id>/`（`'ordinary'` 分区凭据在 `<dsh_home>/.credentials.yaml`，各 `'personal:*'` 分区凭据在 `<dsh_home>/pa/<b64>/.credentials.yaml` 或 `<dsh_root>/pa-*`，磁盘键格式为 `"llm-pi-ai/<provider>"`，而运行期 `NativeModelSetup.sync` RPC 接收无前缀 `<provider>` 全量快照并对缺失键执行删除）。
  - 所有连接共享 `ownerRoot`（默认 `~/.nanoassistant`）：`<ownerRoot>/agents/<agent_id>/` 顶层存放 `ROLE.md`（创建期上限 2000 UTF-16 码元）与 `HEARTBEAT.md`，而正式记忆仓库位于子目录 **`<ownerRoot>/agents/<agent_id>/memory/`**（含 `MEMORY.md`、`_index.md`、`entities/`、`knowledge/`、`projects/`、`work-history/` 及内置 `.git` 仓库，`MemoryDocuments` 要求 Git 工作树干净无未提交更改）。
- **IM 服务端离线快照导出与容器载体（`apps/im-server`、`Dockerfile`、`docker-compose.yml`、`.github/workflows/docker-im.yml`）**：
  - 官方镜像 `ghcr.io/mrchen116/crewden-im:latest`（`Dockerfile:96-98, 114`）固定以非 root **`USER node`（UID `1000:1000`）** 运行并挂载 `/data`（含 `im_service.sqlite3`、`.im_jwt_secret`、`uploads/`、`message-images/`、`user-avatars/`）；`docker-compose.yml:27` 采用命名卷 `crewden-data:/data`。本机 `Solo IM` 房主由 `soloBootstrapAccount` 以未知随机密码创建且未开团前无 `company_initialization(singleton, admin_id, active_ids)` 记录。
- **前端（`src/IM/frontend`）与随包内置手册（`packages/personal-assistant/assets/skills/nanoassistant-docs`）**：
  - 真实桌面侧栏壳组件为 `src/IM/frontend/src/app/shell/app-shell.tsx`（`.im-shell-rail`），无侧栏认证/引导全屏页（`/login`、`/register`、`/setup`、`/onboarding`）使用 `DesktopServerBar`；`DesktopWorkspaceSwitchDialog` 当前仅支持单地址切换；`nanoassistant-docs/SKILL.md` 主题路由表及 `references/{getting-started,web-im-and-agents}.md` 需同步第三期能力。

### 既有约束

- **架构依赖红线（[SPEC.md](../../../SPEC.md) & `AGENTS.md`）**：
  - `apps/desktop` 仅经 HTTP/本地 IPC 与受管 CLI 子进程（`apps/node`、`apps/im-server`）协作；Rust 宿主新增直调的任何 `/im/v1/*` 路由必须在 `packages/product-contracts/src/desktop-http.ts`（`desktopUpstreamHttp`）注册以通过 `pnpm inventory:contracts`。
  - **模型凭据零上云红线**：原始 API Key 与 OAuth 订阅授权凭据严禁暴露给 WebView JS 或上传至远端团队 IM；全程仅在本机私有文件（权限不宽于 `0o600`）与 `0o600` 本地 IPC 桥接内流转。
  - **PA 与私人会话隔离红线**：硬编码拒绝导出 `personal_agent != null` 的个人助手、PA 记忆、`knowledge/proactivity-signals.md` 或任何个人空间聊天历史；克隆普通数字员工强制分配全新 `target_agent_id`，物理隔离 `<ownerRoot>/agents/<source_id>/` 与 `<ownerRoot>/agents/<target_id>/`。
  - **本机运行库零污染与容器非 root 兼容红线**：Docker 迁移包必须使用 SQLite `VACUUM INTO` 在线生成独立快照副本，仅在副本库内写入新管理员凭据与组织初始化；`admin_password` 仅经子进程 `stdin` 传递（零 `argv`、零日志、零 `README` 明文）；生成的 `docker-compose.yml` 必须原生兼容官方镜像非 root `USER node`（UID `1000`），无论宿主机由 `root`（UID `0`）还是任意普通用户（如 `501`/`1001`/`1026`）解压均零 `EACCES` 且不将密钥放宽为全局可读。
- **Agent Context 影响判断**：
  - 本 unit 不改动常驻系统提示词前缀、工具 schema 或记忆自动注入格式，仅同步随包内置按需查阅技能 `packages/personal-assistant/assets/skills/nanoassistant-docs/SKILL.md`（`## 主题路由` 表新增多空间保活、跨空间导入模型/助手、Docker 迁移包路由词）与 `references/{getting-started,web-im-and-agents}.md`（Consumer：PA 按需调用 `skill` / `skill_view`；Context Lifecycle：按需静态文件，零常驻 token 增加、零缓存退化；Validation：`sync-builtin-skills.test.ts` + Gate 4 G1 基于真实 PA 会话 `session.v4.jsonl.zstd` 执行 `agent-context-review`）。

### 可复用能力

- **复用守护进程内 `NodeConfiguration.persistModels` 串行写队列与 `NativeModelSetup` `snapshot`/`sync`**：保证在线热导入模型与手动模型设置严格串行无覆盖，全量同步 `'ordinary'` 与全部 `'personal:*'` 分区并自动触发 `node.capabilities.changed`。
- **复用标准团队助手创建与更新契约（`POST /im/v1/nodes/:node_id/agents` + `PATCH /im/v1/agents/:agent_id`）**：配合创建前在独立 `<target_agent_id>/memory/` 预建干净 Git 提交的记忆快照，使团队节点 `MemoryDocuments.open()` 原生零冲突接管。
- **复用 `apps/im-server` 内置 `node:sqlite`、`bcryptjs` 与 `.github/workflows/docker-im.yml` 真实容器流水线**：由随包 Node 完成 `VACUUM INTO` 与 `ustar` `.tar.gz` 归档，并在 Linux Docker CI 中用真实构建镜像验证跨 UID `docker compose up -d` 启动与登录。

## 架构总览

```mermaid
flowchart TB
  subgraph DesktopHost["Crewden Desktop Rust Host (127.0.0.1:<host_port>)"]
    WSReg["Saved Workspaces Registry\n(workspaces_initialized + solo://local + N Team Origins\n按 storage_key 独立锁与退避槽位)"]
    MultiSup["Multi-Workspace Supervisor\n(solo_runtime_im_origin 解耦前台模式\n并发保活 Solo IM/Node + Team Nodes)"]
    ExportAPI["POST /desktop/v1/solo/docker-export\n& /reveal (严格 Cap Cookie + stdin 传密)"]
  end

  subgraph LocalDisk["本机私有目录 (~/.nanoassistant)"]
    SoloConn["connections/solo-local/\nconfig.yaml + .dsh-runtime/<id>/.credentials.yaml"]
    TeamDaemon["Team Node Daemon (connections/<team-hash>)\nLocalNodeBridge importModels -> persistModels 队列\n全量 snapshot 合并 + model.setup.sync 全分区"]
    AgentHomes["agents/<solo_id>/memory/ ──(预建干净 .git 快照)──> agents/<team_id>/memory/\n+ ROLE.md (initial_role) + HEARTBEAT.md"]
    SoloDB["solo-im/\nim_service.sqlite3 + uploads/\n+ message-images/ + user-avatars/"]
  end

  WSReg --> MultiSup
  SoloConn -->|"local-admin import-solo-models\n(在线走 IPC 串行队列 / 离线 0o600 落盘\n含 nano-local-proxy 与 nano-<uuid> 重映射)"| TeamDaemon
  AgentHomes -->|"desktopUpstreamHttp:\nPOST /im/v1/nodes/:id/agents\n(+ 可选 PATCH heartbeat)"| TeamIM["远端团队 IM Server"]
  ExportAPI -->|"VACUUM INTO 副本库初始化管理员\nseed-data (0600) + crewden-im-init -> crewden-data:/data"| TarGz["exports/crewden-im-migration-<ts>.tar.gz"]
  SoloDB -.->|"只读在线快照 (零改动原库)"| ExportAPI
```

## 关键决策

### D1：多工作空间持久化注册表、后台 Solo 解耦与按连接细粒度并发巡检
- **理由**：消除切空间掉线与冷启动等待，彻底修复后台运行 `Solo` 时的前台耦合假设、移除空间重启“复活”、已登出空间孤儿进程及全局单锁卡顿（收口 `R1-W1`、`R1-W3`、`R1-W4`）：
  1. **一次性回填防“复活”的持久化模型（`apps/desktop/src/config.rs`）**：
     - `PersistedHostConfig` 新增 `#[serde(default)] pub workspaces_initialized: bool` 与 `#[serde(default)] pub saved_workspaces: Vec<SavedWorkspaceEntry>`（含 `storage_key`、`mode`、`im_origin`、`label`、`keep_alive_in_background: bool`、`last_used_at: u64`）；同时新增辅助方法 **`pub fn solo_runtime_im_origin(&self) -> String`**（恒根据 `self.solo_im_port` 返回 `http://127.0.0.1:<port>`，与前台 `self.workspace_mode` 完全解耦）。
     - **仅首次升级回填**：仅当 `!disk_cfg.workspaces_initialized` 时，一次性从 `solo://local`（若 `solo_available` 或已有 Solo 库/会话）、当前远端 `im_origin`、`last_remote_im_origin` 与 `sessions.by_origin` 回填初始列表并置 `workspaces_initialized = true` 落盘。此后用户通过 `action: "remove"` 移除某远端空间时，同步更新或清空 `last_remote_im_origin`（指向剩余最近使用的远端空间或 `None`），重启应用绝不把已删除空间重新加回。每次显式 `PUT /desktop/v1/server` 切服或 `forward_im_auth_establish` 登录/注册/配对成功时 `upsert` 目标空间并刷新 `last_used_at`。
  2. **后台 Solo 与前台模式彻底解耦（收口 `R1-W1`）**：
     - **独立 Solo 地址源**：`start_and_bootstrap_solo_for_bundle`、`stop_solo_node_only`、`rebootstrap_active_solo_session`、`sync_solo_access_policy` 统一读取运行中 `state.solo_im` 的 `runtime_origin` 或 `cfg.solo_runtime_im_origin()`，**绝不调用 `cfg.runtime_im_origin()`**，杜绝前台在 `Remote` 时把 `solo-local` 串绑到远端团队地址。
     - **后台静默启动与端口避让同步**：`start_and_rebootstrap_solo_im_process` 发生端口避让时始终更新并持久化 `cfg.solo_im_port = active_port`（仅当 `cfg.is_solo()` 为前台时同步更新 `cfg.im_origin`）；`spawn_solo_workspace_startup` 的继续运行条件由 `cfg.is_solo()` 改为 `cfg.should_keep_solo_running()`（当前前台为 Solo，或 `solo://local` 启用了 `keep_alive_in_background` 且本地已存在 `solo-im/im_service.sqlite3`），且当完成时若前台已是 `Remote` 空间，**绝不调用 `reload_webview` 或改写前台 `ActiveDaemonSession`**。
     - **后台网络与 `tailscale serve` 保活**：`reconcile_or_inspect_solo_network` 的启用判据由 `cfg.is_solo()` 改为 `cfg.is_solo() || state.is_solo_process_running()`，使切往远端团队空间期间后台 Solo 已开启的局域网访问、`tailscale serve` 映射与 `allowed_origins` 保持不断连；仅当用户显式将 `solo://local` 的 `keep_alive_in_background` 置为 `false`（且当前不在 Solo 前台）或应用退出时，才优雅停止 `Solo Node`、`Solo IM` 并清理 `tailscale serve`。
     - **`Remote -> Solo` 亚秒级热切回与未完绑定自愈**：`handle_put_server({ mode: "solo" })` 检测到后台 `ManagedSoloImProcess` 已健康在线时，同步 `cfg.im_origin = proc.runtime_origin`、校验/刷新 `sessions.by_origin["solo://local"]`，并检查 `connections/solo-local/.desktop-active.json` 是否已生成——若此前用户在首次准备中途切走导致 `Solo Node` 尚未绑定，则后台立即补跑一次 `Solo Node` 幂等连接，前台无需等待冷启动即刻进入个人空间。
  3. **按 `storage_key` 细粒度锁/退避巡检与无会话节点彻底回收（收口 `R1-W3`）**：
     - **细粒度生命周期锁与独立退避**：在 `HostSharedState` 中以 `node_lifecycle_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>`（按 `storage_key` 取锁）替代整轮持有的全局单锁，并为 `spawn_managed_node_supervisor` 维护 `HashMap<String, WorkspaceSupervisionSlot>`（含每个空间独立的 `first_check`、`expected_running` 与 `next_check_at: Instant` 30s 错误退避），彻底避免任一后台慢节点阻塞前台切服、托盘控制或其余健康空间巡检。
     - **覆盖已登出空间的停机与彻底移除**：
       - 新增通用停机辅助函数 `stop_managed_node_for_storage_key(paths, dev_root, lock, storage_key, runtime_origin, session_owner_hint)`：当 `sessions.by_origin` 因用户先点了「退出登录」已无记录时，直接扫描 `connections/<slug>/.desktop-active.json` 并从同目录 `config.yaml` 解析 `node.user_id` 作为 `--owner-id` 调用 `local-admin lifecycle stop`；`stop_all_managed_local_nodes`（应用退出 / `--stop`）同样扫描 `connections/*/.desktop-active.json` 全量目录，消灭已登出空间的后台孤儿节点；
       - `apps/desktop/src/read_history.rs` 的 `HistoryStore` 新增 `pub fn forget_origin(&mut self, storage_key: &str) -> std::io::Result<()>`，按空间擦除该 `storage_key` 下全部账号的本地已读消息缓存；`POST /desktop/v1/workspaces/manage` 执行 `action: "remove"`（仅允许移除非当前前台的 `remote` 空间）时，依次停机受管节点、删除 `.desktop-active.json`、清除 `sessions.by_origin[key]`、调用 `read_history.forget_origin(&key)`，并同步清理 `desktop-ui-active.json` 与 `state.updater.by_origin` 中该 origin 的记录；
       - **热更新边界**：既有的按连接热更新继续仅排空目标连接自身的 `active_tasks`（不因后台另一空间的在途任务无故阻塞当前空间热更新），`prune_stale_update_cache` 继续扫描全部 `connections/*/.desktop-active.json` 保护所有在用包缓存；整机退出或安装包覆盖升级时统一优雅关停全部空间进程。
  4. **全场景可达的桌面多空间切换器 UI（收口 `R1-W4`）**：
     - 在已登录工作台侧栏 `src/IM/frontend/src/app/shell/app-shell.tsx`（`.im-shell-rail` 顶部品牌区下方空间胶囊）以及无侧栏全屏页（`/login`、`/register`、`/setup`、`/onboarding` 的 `DesktopServerBar` 与 `SoloStartupErrorPage`）统一接入升级版多空间 `DesktopWorkspaceSwitchDialog`：确保即使切到一个未登录或不可达的远端空间，用户也能一键切回「个人空间」或其他已登录团队空间，绝不陷入死胡同。

### D2：跨空间轻量资产桥接（守护进程串行模型热同步 + `<agentHome>/memory/` 干净 Git 快照克隆）
- **理由**：在不泄漏任何密钥或私人数据的前提下，与 `NodeConfiguration` 内存队列、`NativeModelSetup.sync` 契约及 `MemoryDocuments` Git 不变量 100% 严丝合缝对齐（收口 `R1-C2`、`R1-C3`、`R1-W2`、`R1-W4`）：
  1. **只读枚举可桥接资产（`GET /desktop/v1/local-node/solo-assets` + `local-admin inspect-solo-assets`）**：
     - 仅在 Desktop `Remote` 模式下对已认证团队用户开放；若当前团队连接 `connections/<team-hash>/config.yaml` 已绑定其他账号（`node.user_id != caller.owner_id`），返回 `team_node_status: { ownership: 'foreign_owner', ... }` 且**清空 `model_services: []` 与 `agents: []`**，严防借机登录窥探机主本机资产。
     - `has_memory_files` 精确检查 **`<ownerRoot>/agents/<agent_id>/memory/`**：仅当存在除 `knowledge/proactivity-signals.md` 以外的二级 `.md` 页（位于 `entities/`、`knowledge/`、`projects/`、`work-history/`），或 `memory/MEMORY.md` 存在且去除空白后既非空也非默认初始种子文本（不含唯一 `暂无已整理的长期记忆。` / `No topics saved yet.`）时才为 `true`。同时返回 `role_chars`（`ROLE.md` UTF-16 长度）与 `required_worker_runtimes` 供前端即时提示。
  2. **守护进程串行化的模型服务与全分区凭据同步（`POST /desktop/v1/local-node/import-solo-models`，收口 `R1-C3`）**：
     - Rust 宿主按当前团队 `storage_key` 获取细粒度生命周期锁并校验团队本机节点已绑定于 `caller.owner_id`：
     - **同服务幂等合并与 `nano-<uuid>` 重映射规则（在线/离线共用纯函数）**：
       - 原生服务（`provider.native === true`）按 `provider.name` 匹配合并 `models`；
       - 自定义服务（`!provider.native`）若在团队节点已存在相同 `(base_url, protocol, display_name)` 的自定义服务 `nano-<team_uuid>`，则直接复用该 `nano-<team_uuid>`、补齐缺失 `ModelDefinition`（将模型 `name` 重写为 `nano-<team_uuid>/<model.id>`），并产出映射表 `provider_name_map[solo_provider_name] = team_provider_name` 与 `model_name_map[solo_model_name] = team_model_name`！
     - **分支 A — 团队节点守护进程在线（主路径，经 `LocalNodeBridge` `importModels` 串行入队）**：
       1) `local-admin import-solo-models` 从 `solo-local/config.yaml` 与 `solo-local/.dsh-runtime/<solo_node_id>/.credentials.yaml` 读取选中服务的 `ModelProvider` 与凭据记录（解包 `"llm-pi-ai/<provider>"`），经 `0o600` 本地 IPC 发送 `importModels` 给运行中的团队节点守护进程；
       2) 守护进程校验 `ownerId`、`!modelSetup.busy && !updateHolding`，在权威 **`configuration.persistModels(...)` 串行队列**内执行：
          - 先向 `'ordinary'` 分区请求 `model.setup.snapshot` 取得团队节点当前**全量**无前缀 `existingRecords` 与 `existingProfiles`（绝不遗漏团队节点原有服务凭据，防止 `NativeModelSetup.sync` 误删既有记录）；
          - 基于合并后的 `nextLlm` 计算 `nextProfiles = providerProfiles(nextLlm).providers`，构造完整无前缀 `mergedRecords`：
            - 若导入服务带真实凭据（`api-key` 或 `openai-codex` `grant`），置 `mergedRecords[targetName] = importedRecord`、`provider.credential_stored = true` 并删除 `nextProfiles[targetName].apiKeyEnv`；
            - **回环免密钥服务热加载保障**：若导入服务为无真实密钥的非原生非 Gemini 服务（如 `http://127.0.0.1:4000` `LLM_PROXY` 或本地 Ollama），与 `ModelSetup.run`（`apps/node/src/model-setup.ts:350-359, 376`）完全一致地置 `mergedRecords[targetName] = { kind: 'api-key', key: 'nano-local-proxy' }` 并删除 `nextProfiles[targetName].apiKeyEnv`，使运行中无该启动环境变量的 DSH 子进程立即可调；
            - 团队节点原有未改动服务原样保留 `existingRecords[name]` 与 `existingProfiles[name]`；
          - 向 `'ordinary'` 分区及**每一个活跃 `'personal:*'` 分区**（`<dsh_home>/pa/*`）并发执行 `partition.runtime.request('model.setup.sync', { providers: nextProfiles, records: mergedRecords })`（由 `dsh-credentials-local` 内部 `withFileLock` 原子写入各分区 `0o600` `.credentials.yaml`），落盘 `config.yaml`，并触发 `onModelsChanged`（自动刷新 `ConfigurationInspector` 并向团队 IM 推送 `node.capabilities.changed`）。
     - **分支 B — 团队节点守护进程离线**：在确认无活跃守护进程后，由 `local-admin` 在本地原子写入合并后的 `<team-hash>/config.yaml` 及 `<team_dsh_home>/.credentials.yaml`（连同已存在的 `<team_dsh_home>/pa/*/.credentials.yaml`，`0o600`）。
  3. **普通数字员工完整契约克隆与 `<target_agent_id>/memory/` 干净 Git 快照（`POST /desktop/v1/local-node/clone-solo-agent`，收口 `R1-C2`、`R1-C3.4`、`R1-W2`）**：
     - 宿主在 `desktopUpstreamHttp`（`packages/product-contracts/src/desktop-http.ts`）正式注册上游契约常量 `CREATE_NODE_AGENT`（`POST /im/v1/nodes/:node_id/agents`）与 `PATCH_AGENT`（`PATCH /im/v1/agents/:agent_id`），确保 `pnpm inventory:contracts` 零未登记调用：
       1) **本地预检、模型/Worker 自动对齐与记忆 Git 预建（`local-admin prepare-solo-agent-clone`）**：
          - 严拒 `personal_agent != null`（`403 personal_agent_export_forbidden`）；
          - 读取 `<ownerRoot>/agents/<source_agent_id>/ROLE.md`（剔除默认未定稿占位文本；若超过 `2000` UTF-16 码元上限则返回明确 `422 role_too_long` 中文提示引导先精简职责文档，避免上游静默失败）；
          - 若 `auto_import_required_models !== false`，自动对源助手 `default_model`、`model_fallbacks` 及 `worker_policy.runtime_models.dsh` 引用的 Solo provider 先执行上述 `import-solo-models`，并用返回的 `model_name_map`（及同 `(base_url, protocol, model.id)` 映射）重写候选配置中的全部模型名称（无缝处理 `nano-<solo_uuid>` → `nano-<team_uuid>`）；
          - 若源全局助手 `worker_policy.allowed_runtimes` 包含外部 CLI（`'codex' | 'claude' | 'antigravity'`）且当前同一台电脑上的团队节点尚未在 `gateway.worker_runtimes` 开启该引擎，自动通过本地 `updateLocalNodeConfig` / `updateRuntimeSettings` 在同机团队节点开启对应 `worker_runtimes`；
          - 分配不与 `<ownerRoot>/agents/*` 及团队节点既有 `agents` 冲突的全新 `target_agent_id`（`<slug>-team-<4hex>`），**在调用团队 IM 创建前**预先初始化 `<ownerRoot>/agents/<target_agent_id>/`：
            - 若源助手存在非空 `HEARTBEAT.md` 则写入 `<ownerRoot>/agents/<target_agent_id>/HEARTBEAT.md`（不预写 `ROLE.md`，留给 `createAgent` 的 `initial_role` 原子初始化）；
            - 若 `memory_strategy === 'copy_snapshot'` 且源 `<ownerRoot>/agents/<source_agent_id>/memory/` 存在有效记忆：建立 `<ownerRoot>/agents/<target_agent_id>/memory/`，深拷贝 `MEMORY.md` 及 `entities/`、`knowledge/`（**保留** `knowledge/proactivity-policy.md` 防止相对链接断裂，**严格排除** `knowledge/proactivity-signals.md` 与旧版个人 `USER.md`）、`projects/`、`work-history/` 下的 `.md` 文件，调用 `buildMemoryIndex` 生成最新 `memory/_index.md`，并在 `<ownerRoot>/agents/<target_agent_id>/memory/` 内执行 `git init && git add -A && git -c user.name=Crewden -c user.email=memory@crewden.local commit -m "Import memory snapshot"`——使团队节点随后创建助手打开 `MemoryDocuments.open()` 时直接挂载一个**100% `git status` 干净的正式记忆库**，彻底杜绝 `'Uncommitted change'` 与 Dreaming `rollbackBatch()` 清空快照！
       2) **标准团队 IM 创建与可选 `heartbeat` 调度补齐**：
          - Rust 宿主调用 `desktop_http::CREATE_NODE_AGENT`（显式携带 `skills_selection_mode: "explicit_denylist"`、`skills`、`tool_allowlist`、重映射后的 `default_model` 与 `model_fallbacks`、`reasoning_effort`、`approval_mode`、`work_mode`、`worker_policy`、`features`、`collaboration_scope`、`initial_role`、`avatar_variant`、`description`、`workspace_root: workspace_strategy === 'reuse_source' ? source_workspace_root : null`、`confirm_existing_workspace: workspace_strategy === 'reuse_source'`）；
          - 若源助手配置有非空 `heartbeat` 调度参数（`agent.heartbeat`），紧随 `201` 创建结果（基于返回的 `profile_version`）调用一次 `desktop_http::PATCH_AGENT` 补齐 `heartbeat` JSON（若源助手使用了显式非默认 `knowledge` 本地配置亦同步对齐）；
          - **异常回滚**：若 `CREATE_NODE_AGENT` 失败，宿主立即调用 `local-admin cleanup-solo-agent-clone` 删除预建的 `<ownerRoot>/agents/<target_agent_id>/`，保证磁盘无孤儿残留。
  4. **前端团队引导联动与交互细节（收口 `R1-W4.2`）**：
     - 仅当 `solo_initialized === true`、团队节点非 `foreign_owner` 且存在可导入模型或普通数字员工时，才在远端团队 `/onboarding`（Step 1 连接模型顶部提示卡）、`/settings/models` 与 `/settings/agents`（「从个人空间导入」按钮 → `SoloToTeamBridgeDialog`）展示导入入口；
     - 在 `/onboarding` Step 1 点击「一键复用个人空间模型服务」成功后，立即 `invalidateQueries(['node-setup'])` 与 `['nodes']`，使引导页实时感知已注册模型并解锁进入 Step 2；
     - 在克隆助手选择 `项目级（project）` 时原地显示微提示：“导入后将该助手拉入目标私密群，群内成员即可看到并与之协作”。

### D3：一键导出 7×24 Docker 迁移包（`crewden-im-init` 跨 UID 权限适配 + 真实 `schema.sql` 副本改造）
- **理由**：彻底解决官方镜像非 root `USER node`（UID `1000`）在云服务器 `root` 或 NAS 非 `1000` UID 下挂载宿主机 `0o600` 目录必崩的痛点，严格对齐 `schema.sql` 真实表列，并在 Linux Docker 容器真实载体上闭环验证（收口 `R1-C1`、`R1-C4`、`R1-W4.3`、`R1-R1`）：
  1. **回环特权入口、显式 `public_url` 与 `stdin` 传密（`apps/desktop` + `apps/im-server`）**：
     - 新增仅绑定于 Desktop 回环宿主（受 `__crewden_desktop_cap` 保护）的 `POST /desktop/v1/solo/docker-export` 与 `POST /desktop/v1/solo/docker-export/reveal`。
     - 请求体：`{ admin_username: string, admin_password: string, public_url: string }`——**不再隐式默认 `"http://localhost:8011"`**；前端导出弹窗将「服务器访问地址（`IM_PUBLIC_URL`）」作为显式必填项（若当前已开启 Tailscale HTTPS 则预填该 `https://*.ts.net` 地址，否则留空展示示例 `https://im.your-team.com 或 http://192.168.1.100:8011`，附带一个显式「本机试用填 `http://localhost:8011`」快捷胶囊与导出中防重入加载态）。
     - Rust 宿主拉起 `node <bundle>/apps/im-server/lib/main.js export-migration --source-db <solo_im_db_path> --output-dir <desktop_home>/exports`，通过子进程 `stdin` JSON 传入含 `admin_password` 的参数后立即关闭 `stdin`，零 `argv`/日志明文残留。
  2. **在线 `VACUUM INTO`、真实 `schema.sql` 副本改造与跨 UID 容器卷种子编排（`apps/im-server/src/docker-migration-export.ts`）**：
     - **启动前残留清理与 `ENOSPC` 诊断（采纳 `R1-R1`）**：启动时先清理 `<output-dir>/.staging-*` 历史中断残留临时目录；导出全程捕获 `ENOSPC` 并转换为可读中文空间不足提示。
     - **前置校验（对齐 `identity.ts`）**：校验源库含唯一本机 Owner；校验 `admin_username` 非空、最长 64 字符、`!isReservedUsername`，且大小写不敏感查询 `SELECT 1 FROM users WHERE id != ? AND lower(username) = lower(?)` 无重名冲突（冲突返回 `409 username_already_taken`）；校验 `admin_password` 为 `8` 字符至 `72` UTF-8 字节；校验 `public_url` 为无路径/查询/内嵌凭据的合法 `http(s)://` Origin。
     - **在线一致性快照与精确 `schema.sql` 事务改写（收口 `R1-C4.1`、`R1-C4.2`）**：
       - 在 `<output-dir>/.staging-<uuid>/crewden-im-migration/seed-data/` 执行 `VACUUM INTO '<staging_seed>/im_service.sqlite3'`（源库零写入零阻塞）；
       - 打开副本库，计算 `bcrypt(admin_password, 12)`，在单事务内：
         1) 若源库此前尚未开启团队托管（`company_initialization` 为空），先确保房主名下既有 `agent_profiles.collaboration_scope` 与 `pa_binding_scopes` 保持 `'owner_only'` 私有保护；
         2) 更新本机 Owner 行：`UPDATE users SET username = ?, password_hash = ?, membership_status = 'active', is_company_admin = 1 WHERE id = ?`；
         3) 收集副本库中全部有效真人成员 ID（`owner_id` ∪ 已通过 `feat-929` 邀请注册的 `membership_status = 'active'` 真人 ID，升序去重 JSON 编码为 `active_ids`），写入真实表列 **`INSERT OR REPLACE INTO company_initialization(singleton, admin_id, active_ids) VALUES (1, ?, ?)`**，并在新初始化时写入 `company_member_events(actor_id, user_id, action) VALUES ('local_operator', ?, 'initialize')`；
         4) 清理真实存在的一次性与本机专属状态表：`DELETE FROM solo_pairing_codes; DELETE FROM solo_team_hosting; DELETE FROM auth_sessions; DELETE FROM auth_ws_tickets; DELETE FROM auth_password_reset_links; DELETE FROM auth_oauth_states; DELETE FROM auth_oauth_exchanges; DELETE FROM auth_email_codes; DELETE FROM bind_requests; DELETE FROM node_binding_operations;`（对按需动态创建的 `work_sync_parts`、`work_sync_uploads` 先查 `sqlite_master` 存在即清空），并执行 `UPDATE nodes SET status = 'offline'`；
         5) 执行 `PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;` 后关闭句柄。
     - **兼容官方镜像非 root `USER node`（UID `1000`）的归档与 `docker-compose.yml`（收口 `R1-C1`）**：
       - 在 `<staging_seed>/` 下写入全新 256-bit `.im_jwt_secret`（`0o600`）并拷贝 `uploads/`、`message-images/`、`user-avatars/`（跳过 `.*.tmp`）；POSIX `ustar` 归档器统一为归档条目写入 `uid = 1000, gid = 1000`，目录权限 `0o700`、敏感数据文件 `0o600`（绝不放宽为全局可读 `0o644`）；
       - 生成的 `docker-compose.yml` 与仓内官方命名卷 `crewden-data:/data` 对齐，并内置使用**同一官方镜像**（零额外镜像拉取）的一次性初始化服务 `crewden-im-init`：
         - `crewden-im-init` 以 `user: "0:0"`、`restart: "no"` 挂载 `./seed-data:/seed:ro` 与 `crewden-data:/data`：当 `/data/im_service.sqlite3` 尚未存在时执行 `cp -a /seed/. /data/`（后续容器重启或升级幂等跳过，绝不覆盖新产生的线上数据），随后执行 `chown -R 1000:1000 /data && chmod 700 /data && chmod 600 /data/im_service.sqlite3 /data/.im_jwt_secret`；
         - 主服务 `crewden-im` 声明 `depends_on: { crewden-im-init: { condition: service_completed_successfully } }`，保持镜像默认非 root **`USER node`（UID `1000`）** 挂载 `crewden-data:/data` 运行（支持 `CREWDEN_IM_IMAGE` 环境变量覆盖镜像标签供离线内网或 CI 验证使用）。无论运维者在云服务器以 `root`（UID `0`）还是在 NAS/Linux 以任意普通 UID（`501`/`1001`/`1026`）解压并运行 `docker compose up -d`，均 100% 零 `EACCES` 一次启动成功！
     - **诚实清晰的迁移后节点与助手说明（收口 `R1-C4.3`）**：
       - 在 `README-MIGRATE.txt` 与导出完成弹窗中如实说明：启动后全部历史聊天、图片与文件附件、自定义头像、受邀同事账号及历史助手档案归属均完整保留（原个人空间本机节点在新服务器中初始标为离线，与原电脑上的个人空间保持独立不冲突）；在 Crewden Desktop 点击「加入团队」登录新服务器并连接节点后，可通过「一键复用个人空间模型服务」与「从个人空间导入助手」秒级就绪新团队节点上的模型与数字员工，上传确认正常后可删除本地 `.tar.gz` 归档释放磁盘空间。

### D4：随包内置手册（含 `SKILL.md` 路由表）同步与 `shell_protocol` 递增
- 递增 `scripts/build-desktop-archives.py` 中的 `CURRENT_DESKTOP_SHELL_PROTOCOL`：macOS `4 → 5`，Windows `5 → 6`。
- 同步更新 `packages/personal-assistant/assets/skills/nanoassistant-docs/SKILL.md`（在 `## 主题路由` 表的 `getting-started.md` 与 `web-im-and-agents.md` 行补齐“多空间秒切与后台节点并发在线、从个人空间复用模型服务与导入数字员工、一键导出 7×24 Docker 迁移包”路由关键词）以及 `references/getting-started.md`、`references/web-im-and-agents.md` 正文。

## 接口与数据流

### 1. Desktop 宿主契约增量（`packages/product-contracts/src/desktop-http.ts`）

- `GET /desktop/v1/workspaces` → `DesktopWorkspacesSnapshot`（返回 `active_storage_key` 与包含 `storage_key`、`mode`、`im_origin`、`label`、`keep_alive_in_background`、`is_active`、`has_session`、`account_display_name`、`account_username`、`node_managed`、`node_online`、`solo_running`、`last_used_at` 的 `items`）。
- `POST /desktop/v1/workspaces/manage`（`action: 'update' | 'remove'`） → `DesktopWorkspacesSnapshot`。
- `GET /desktop/v1/local-node/solo-assets` → `DesktopSoloBridgeAssets`（脱敏模型服务摘要 + 非 PA 普通数字员工列表含 `has_memory_files` / `role_chars` / `default_workspace_strategy` + 团队节点归属/在线状态；`foreign_owner` 时置空资产数组）。
- `POST /desktop/v1/local-node/import-solo-models`（请求 `{ providers?: string[] }`，响应 `{ ok: true, imported_providers: string[], imported_models: string[], provider_name_map: Record<string, string>, model_name_map: Record<string, string>, hot_reloaded: boolean, default_model: string }`）。
- `POST /desktop/v1/local-node/clone-solo-agent`（请求 `{ source_agent_id: string, display_name?: string, collaboration_scope: 'team' | 'project' | 'owner_only', workspace_strategy: 'reuse_source' | 'new_isolated', memory_strategy: 'empty' | 'copy_snapshot', auto_import_required_models?: boolean }`）。
- `POST /desktop/v1/solo/docker-export`（请求 `{ admin_username: string, admin_password: string, public_url: string }`）与 `POST /desktop/v1/solo/docker-export/reveal`（请求 `{ file_name: string }`）。
- `desktopUpstreamHttp` 新增登记：`createNodeAgent`（`POST /im/v1/nodes/:node_id/agents`）与 `updateAgent`（`PATCH /im/v1/agents/:agent_id`）。

### 2. Node 本地管理、本地 IPC 与 IM 离线导出子命令（`desktop-local-wire.ts` & `apps/im-server`）

- `localAdminCommands` 新增 `inspect-solo-assets`、`import-solo-models`、`prepare-solo-agent-clone`、`cleanup-solo-agent-clone`。
- `localBridgeRequests` / `localBridgeReplies` 新增 `importModels`（携带 `ownerId`、选中 Solo `providers` 与对应凭据记录，进入运行中团队守护进程的 `configuration.persistModels` 串行队列执行合并、重映射与全分区 `model.setup.sync`）。
- `apps/im-server/src/main.ts` 新增 `export-migration` 子命令（`stdin` 读取参数 JSON，产出含 `seed-data/` + `crewden-im-init` `docker-compose.yml` + `README-MIGRATE.txt` 的 `.tar.gz`）。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend` 在 `app/shell/app-shell.tsx`（`.im-shell-rail`）与全屏认证/引导页 `DesktopServerBar` 接入多空间 `DesktopWorkspaceSwitchDialog`（含单空间后台保活开关、重命名与移除），在远端团队 `/onboarding`（Step 1 导入后自动刷新 `['node-setup']`）、`/settings/models` 与 `/settings/agents` 提供个人空间模型免密复用与普通数字员工克隆面板，并在 `/settings/remote-access` 提供显式必填 `public_url` 的「导出 Docker 迁移包」卡片与弹窗；纯浏览器 Web IM 自动隐藏桌面宿主专属入口，前端 Vitest 覆盖。 |
| `Desktop (macOS)` | `native-sync` | `apps/desktop` 递增 `shell_protocol` 至 `5`，实现 `workspaces_initialized` 防复活多空间注册表、`solo_runtime_im_origin()` 后台 Solo 解耦、按 `storage_key` 细粒度锁/退避并发巡检、无会话节点与 `HistoryStore::forget_origin` 回收、`/desktop/v1/workspaces*`、`/desktop/v1/local-node/*solo*`（含 `desktopUpstreamHttp` 上游创建/补写）与 `/desktop/v1/solo/docker-export*`（Finder 定位），通过 `cargo test` 与真实打包种子隔离 E2E 验证。 |
| `Desktop (Windows)` | `native-sync` | `apps/desktop` 递增 `shell_protocol` 至 `6`，与 macOS 完整共享多空间注册表、Windows Named Pipe 多节点细粒度巡检保活、跨连接模型凭据与助手克隆桥接、隐藏子进程调用 `export-migration` 及 Explorer `/select,` 定位显示，通过 `cargo test` 与双平台 `desktop-candidate.yml` 打包冒烟验证。 |
| `iOS` | `platform-exempt` | 本单元全部新增能力均为桌面端多空间本地驻留监管、同机跨连接模型凭据/助手本地桥接及本机 Solo 数据库导出 Docker 迁移包（仅新增 `/desktop/v1/*` 回环契约与 `apps/node` / `apps/im-server` 本地 CLI 子命令，未新增或修改任何客户端 `/im/v1/*` HTTP/WS 协议）；iOS 移动端不托管本地 Solo IM 或多节点宿主，连接迁移后的 Docker 团队服直接复用既有标准登录协议。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node` 扩展 `local-admin`（`inspect-solo-assets`、`import-solo-models`、`prepare/cleanup-solo-agent-clone`）与 `LocalNodeBridge`（`importModels` 入队 `configuration.persistModels`、处理回环 `nano-local-proxy` 与 `nano-<uuid>` 重映射、全分区 `model.setup.sync` 并推送 `node.capabilities.changed`），确保 `<target_agent_id>/memory/.git` 干净提交，通过 `apps/node` Vitest 验证。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：代码、契约、并发/权限边界与内置手册审查 | 1) 后台运行 `Solo` 时是否完全使用 `solo_runtime_im_origin()`（不串绑远端、不强刷前台 WebView、不误关 `tailscale serve`），移除空间是否防重启复活、覆盖已登出节点停机并清理 `HistoryStore::forget_origin`，多空间巡检是否按 `storage_key` 细粒度锁与独立退避隔离；2) `import-solo-models` 在守护进程在线时是否经 `LocalNodeBridge` 串行进入 `configuration.persistModels`、保留既有全量无前缀凭据、为免密钥回环服务写入 `nano-local-proxy`、同步 `'ordinary'` 与全部 `'personal:*'` 分区并正确重映射自定义 `nano-<uuid>` 模型前缀；3) `clone-solo-agent` 是否硬拦截 PA、校验 `ROLE.md <= 2000`、对齐 `skills_selection_mode: 'explicit_denylist'` / `worker_runtimes` / `heartbeat`，且拷贝记忆快照位于 `<target_agent_id>/memory/`（含 `_index.md`、保留 `proactivity-policy.md`、排除 `proactivity-signals.md`）并完成干净 `.git` 提交（`repositoryIssues() == []`）；4) `docker-export` SQL 是否完全匹配 `schema.sql`、归档 `ustar` `uid=1000/gid=1000` `0o600` + `crewden-im-init` 命名卷方案是否解决非 `1000` UID 解压的 `USER node` 权限冲突，以及 `nanoassistant-docs`（含 `SKILL.md` 路由表）与真实 PA 轨迹是否准确一致。 | `change-code-review` + `agent-context-review`（Gate 4，审查代码 diff、`.github/workflows/docker-im.yml`、delta-spec、内置手册及真实打包种子活栈 PA DSH 轨迹） | 静态 diff + `apps/im-server` / `apps/node` / `apps/desktop` (`cargo test`) / 前端 Vitest + `pnpm check:client-contracts` + `pnpm check:ios-runtime` + `pnpm inventory:contracts` + `pytest tests/contract/` + `./scripts/docs-check` + 真实 PA 会话 `session.v4.jsonl.zstd` 轨迹核查。 |
| G2：多空间秒切并发保活、跨空间导入与 Docker 迁移包端到端旅程、容器载体及体验审查 | 1) 桌面侧栏空间胶囊与未登录页 `DesktopServerBar` 唤起的多空间 `DesktopWorkspaceSwitchDialog` 在「个人空间 ↔ 多个团队空间」切换是否亚秒级顺畅、两边节点是否同时 `online`、关闭单空间后台保活或移除空间是否即时停机；2) 在团队空间（含 `/onboarding` Step 1 自动推进与 `SoloToTeamBridgeDialog`）一键复用本机回环 `LLM_PROXY` 模型服务（验证免密钥热加载可用）并克隆普通数字员工（验证目录默认预选、`<target_id>/memory/` 干净 Git 快照与 `heartbeat` 保留，且不出现 PA）后，能否免填 Key 直接在团队空间与克隆助手完成真实 LLM 对话；3) 在 `/settings/remote-access` 显式填写服务地址并导出 `.tar.gz` 迁移包后：一方面在本地执行归档内 `docker-compose.yml` 的 `crewden-im-init` 种子灌入脚本并以非 Solo `apps/im-server` 启动录制浏览器管理员登录、历史会话与图片附件/头像 100% 保留旅程（注：本机 macOS 开发宿主客观未安装 `docker`/`podman` 守护进程）；另一方面在 PR 必跑的 `.github/workflows/docker-im.yml` Linux Docker 流水线中以非 `1000` 属主解压真实导出包、执行 `docker compose up -d` 启动真实 `Dockerfile`（`USER node` UID `1000`）容器完成跨 UID 挂载、WAL 读写、管理员登录与业务数据完整性验收；4) 新增弹窗与卡片在 `1440×900` / `1280×800` 桌面视口下的布局、滚动与无黑话文案体验。 | `product-journey-review` + `frontend-experience-review`（Gate 4，共享真实打包种子 `--isolated-root` 活栈、独立团队 IM、本地迁移验证 IM + GitHub Actions `docker-im.yml` 真实 Linux Docker 容器冒烟） | 基于 `build-desktop-archives.py` 真实打包种子（`shell_protocol: 5`）启动 `--isolated-root` 桌面宿主 + 独立团队 IM + 本机真实 `LLM_PROXY` + 导出种子启动的非 Solo IM，Playwright 走通 3 条完整旅程并留存高分屏截图与带指针 MP4 录屏（`~/.cache/nano-evidence/journeys/feat-930-desktop-multiworkspace-bridge-and-docker-export/`），配合 PR `.github/workflows/docker-im.yml` 真实 Linux Docker 容器 `docker compose up -d` 全绿闭环。 |

## 契约层增量 (delta-spec)

- `im/desktop-client`: [specs/im/desktop-client.md](specs/im/desktop-client.md) — 修订既有「个人空间与团队服务双向隔离切换」条款（升级为按需后台并发保活与秒级切回），并新增 2 条 Requirements（`Desktop 支持多空间保存秒切、后台节点并发在线与个人向团队轻量资产桥接` 与 `Desktop 本机个人空间支持一键导出 7×24 Docker 自部署迁移包`）。
- `im/spec`: [specs/im/spec.md](specs/im/spec.md) — 同步 `Desktop Client` 的索引摘要与 Requirement 计数（`11 → 13`）。

## 风险与回退

- **风险 1：云服务器 `root` 或 NAS 非 `1000` UID 解压 `0o600` 迁移包导致官方镜像 `USER node`（UID `1000`）无权限读写 `/data`**
  - 缓解：采用 `seed-data/`（`0o600`）只读挂载进同镜像一次性 `crewden-im-init`（`user: "0:0"`）幂等初始化命名卷 `crewden-data:/data` 并 `chown -R 1000:1000 /data`，既保持宿主机与卷内 `0o600` 严格私密，又在任意宿主 UID 下单条 `docker compose up -d` 零 `EACCES` 启动，并由 `.github/workflows/docker-im.yml` 在真实 Linux Docker 容器上自动回归校验。
- **风险 2：克隆助手记忆快照未提交进 `<target_agent_id>/memory/.git` 或运行期模型导入与守护进程写盘冲突**
  - 缓解：在 `createAgent` 前预建独立 `<target_agent_id>/memory/` 并完成干净基准 Git commit；在线模型导入统一经 `LocalNodeBridge` 进入守护进程 `configuration.persistModels` 串行队列并全量无损同步 `'ordinary'` 与全部 `'personal:*'` 分区。
- **风险 3：多空间后台并发运行占用资源或慢节点阻塞前台**
  - 缓解：按 `storage_key` 细粒度隔离锁与退避槽位，每个空间均提供显式 `后台保持节点在线` 开关（关闭或移除空间按 `.desktop-active.json` + `config.yaml` 立即停机），应用退出全量扫描回收。
- **回退方案**：关闭单空间后台保活即退回单前台节点行为；整 unit 可独立回滚。

## 一次性部署迁移

无。`host-config.json` 的 `saved_workspaces` 由客户端在 `!workspaces_initialized` 时一次性自动回填；无服务端 schema 迁移。

## Runbook for Reviewer

| 服务 / 门禁 | 停止 / 清理命令 | 启动 / 验证命令 | 健康与成功判据 |
|---|---|---|---|
| 真实打包种子构建 | `rm -rf "$SEED_DIR"` | `python3 scripts/build-desktop-archives.py --platform darwin-arm64 --output-dir "$SEED_DIR"` | `test -f "$SEED_DIR/manifest.desktop-darwin-arm64.json"`（`shell_protocol == 5`） |
| 隔离 Desktop 宿主（内置 Solo IM/Node + 多空间细粒度监管） | `apps/desktop/target/debug/crewden-desktop --isolated-root "$ISO_ROOT" --stop` | `CREWDEN_SUPPRESS_OS_OPEN=1 apps/desktop/target/debug/crewden-desktop --isolated-root "$ISO_ROOT" --seed-archives-dir "$SEED_DIR" --headless-host` | `/desktop/internal/status` `ready: true` 且 `GET /desktop/v1/workspaces` 返回 `200` |
| 独立远端团队 IM 服务（验证多空间并发在线与 Solo→Team 模型/助手桥接） | `kill "$TEAM_IM_PID"` | `IM_DB_PATH="$TEAM_DIR/im_service.sqlite3" IM_UPLOAD_DIR="$TEAM_DIR/uploads" IM_PUBLIC_URL="http://127.0.0.1:18021" node apps/im-server/lib/main.js serve --host 127.0.0.1 --port 18021` | `curl -fsS http://127.0.0.1:18021/health` |
| 本地迁移归档验证实例（本机 macOS 无 `docker`/`podman` 守护进程，执行导出包初始化脚本并以非 Solo `apps/im-server` 启动） | `kill "$MIGRATED_IM_PID"` | `tar -xzf "$EXPORT_TAR_GZ" -C "$MIG_DIR" && cp -a "$MIG_DIR/crewden-im-migration/seed-data/." "$MIG_DATA/" && IM_DB_PATH="$MIG_DATA/im_service.sqlite3" IM_UPLOAD_DIR="$MIG_DATA/uploads" IM_PUBLIC_URL="http://127.0.0.1:18031" IM_REGISTRATION_MODE=invite node apps/im-server/lib/main.js serve --host 127.0.0.1 --port 18031` | `/health` `200`、`/im/v1/auth/config` `setup_required: false`，管理员登录成功读取 100% 历史会话、聊天图片附件、头像与同事账号 |
| 真实 Linux Docker 容器跨 UID 迁移冒烟（`.github/workflows/docker-im.yml` Step 8） | `docker compose down -v --remove-orphans` | 在 `ubuntu-24.04` 构建真实 `Dockerfile` 镜像，以 `root` 及非 `1000` UID 解压 `export-migration` 产出的 `.tar.gz`，运行 `CREWDEN_IM_IMAGE="$IMAGE" docker compose up -d` | `crewden-im-init` 退出码 `0`、`docker exec crewden-im id -u == 1000`、`/data/.im_jwt_secret` 权限 `600`、管理员 `POST /im/v1/auth/login` `200` 且历史消息/图片/头像读取通过 |

**Review 驱动方式**：在完全隔离的 `$ISO_ROOT`（真实打包种子 `--seed-archives-dir`）与本机真实 `LLM_PROXY` 上，用 Playwright 依次走通并录制：① 侧栏与认证页多空间一键秒切及双空间节点并发 `online`；② 团队空间一键免密复用回环 `LLM_PROXY` 模型（验证在线串行热同步与 `nano-local-proxy` 可调）及选择性克隆普通数字员工（验证 `<target_id>/memory/.git` 干净提交、目录策略及 PA 隔离）并完成真实 LLM 对话（同时在个人空间向 PA 提问获取真实 DSH 轨迹核验 `nanoassistant-docs`）；③ 一键导出 Docker 迁移包 `.tar.gz`、校验 `docker-compose.yml` 与 `ustar` 权限头、本地加载验证全量数据与管理员登录，并在 PR `.github/workflows/docker-im.yml` 验证真实 Linux Docker 容器 `docker compose up -d` 跨 UID 启动全绿。

**验收前置**：Node 24+、pnpm 11.7.0、Rust toolchain、`ffmpeg` + Playwright Chromium、本机 `LLM_PROXY`（`http://127.0.0.1:4000`）；真实容器启动由 GitHub Actions `ubuntu-24.04` Docker 环境执行。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 多空间秒切并发保活、跨空间模型/助手本地桥接与一键 Docker 迁移包导出闭环 | - | - | `packages/product-contracts`（含生成契约）、`apps/desktop`、`apps/node`、`apps/im-server`、`src/IM/frontend`、`packages/personal-assistant/assets/skills/nanoassistant-docs`、`scripts/build-desktop-archives.py`、`.github/workflows/docker-im.yml` 及测试 | `[reviewer]` 1) Desktop 侧栏 `app-shell.tsx` 空间入口与全屏页 `DesktopServerBar` 均能唤起多空间切换器，完整展示「个人空间」与各已保存团队空间及其实时节点在线态，切去团队空间时后台个人空间（含局域网/`tailscale serve`）与已启用保活的团队节点继续并发在线、切回亚秒级即达，关闭单空间保活或移除空间（含已登出空间）立即停机且重启不复活，退出应用零孤儿进程；2) 在团队空间（含引导 Step 1 自动推进与模型/助手管理页）可一键本地无损复用个人空间模型服务（免重填 Key、密钥零上传、免密钥回环代理与自定义服务重映射均直接可用），并可选择普通数字员工克隆至团队空间（硬排除 PA，支持可见范围、工作目录沿用/新建与 `<target_id>/memory/` 干净 Git 记忆快照拷贝，自动对齐 `worker_runtimes` 与 `heartbeat`），克隆后立即可在团队空间真实对话且两边记忆物理隔离；3) 在个人空间「多设备与团队邀请」页显式填写目标地址并一键导出 `.tar.gz` Docker 迁移包（源库零改动、明文密码零泄露、含 `crewden-im-init` 命名卷 `docker-compose.yml` 与全量附件/头像），在非 Solo 实例与真实 Linux Docker 容器（`USER node` UID `1000` 跨 UID 解压 `docker compose up -d`）下均零 `EACCES` 无锁死管理员登录，100% 保留原有对话、图片附件、头像与同事账号。<br>`[worker]` 1) `apps/desktop` Cargo 测试覆盖 `workspaces_initialized` 防复活回填、`solo_runtime_im_origin()` 后台解耦、按 `storage_key` 细粒度锁巡检、无会话节点停机与 `HistoryStore::forget_origin`、`/desktop/v1/local-node/*solo*` `foreign_owner` 隔离、`/desktop/v1/solo/docker-export*` 及 `shell_protocol` 递增（macOS 5 / Windows 6）；2) `apps/node` 单测覆盖 `inspect-solo-assets`（PA 过滤、`<agentHome>/memory/` 非空种子判定）、`import-solo-models`（在线 `LocalNodeBridge` `importModels` 串行队列、全量无前缀凭据保留、回环 `nano-local-proxy`、`pa/*` 分区同步与 `nano-<uuid>` 重映射）、`prepare/cleanup-solo-agent-clone`（`ROLE.md` 长度校验、独立 `<target_id>/memory/.git` 干净提交 `repositoryIssues() == []`、排除 `proactivity-signals.md` 保留 `proactivity-policy.md`）；3) `apps/im-server` 单测与 `.github/workflows/docker-im.yml` 覆盖 `export-migration` 在线 `VACUUM INTO`、源库零变更、真实 `company_initialization` / 临时表清理、`ustar` `uid=1000/gid=1000` `0o600` 头、`ENOSPC`/重名/弱口令拦截及真实 Linux Docker 容器跨 UID `docker compose up -d` 启动登录；4) 前端 Vitest、内置手册（含 `SKILL.md` 路由表）同步、`pnpm build && pnpm typecheck && pnpm check:client-contracts && pnpm check:ios-runtime && pnpm inventory:contracts`、`pytest tests/contract/`（所有新增测试文件 ≤ 400 行）、`ruff check .`、`./scripts/docs-check` 全绿，并产出真实打包种子隔离活栈截图与 MP4 关键旅程录屏。 |
