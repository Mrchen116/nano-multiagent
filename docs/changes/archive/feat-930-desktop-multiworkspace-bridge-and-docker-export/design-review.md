# Design Review: feat-930-desktop-multiworkspace-bridge-and-docker-export

## Round 1

- **reviewer**: independent Gate 2 design reviewer (`subagent:79290c74-5c7a-40d7-85a2-e7c4165772f5`)
- **target**: `docs/changes/feat-930-desktop-multiworkspace-bridge-and-docker-export/{spec.md,design.md,specs/im/desktop-client.md,specs/im/spec.md,M1/.gitkeep}` @ `a8a3bb5cf4342972b7db4c0e60f37a5a85e7fb0e`（分支 `unit/feat-930-desktop-multiworkspace-bridge-and-docker-export`，基线 `unit/feat-929-desktop-solo-multidevice-and-team-hosting` `36630e198`）
- **review_mode**: `full`
- **mode_reason**: Round 1 首次全量独立 Gate 2 设计审查（并入 `frontend-experience-review` 与 `agent-context-review` 设计模式专项判断）
- **started_at**: `2026-12-11T04:48:27+09:00`
- **completed_at**: `2026-12-11T05:04:54+09:00`
- **duration**: `16m 27s`

### Verdict

**Issues Found** — `4 CRITICAL, 4 WARNING`（另有 `2 Recommendations` 可选改进建议）

### Coverage & Evidence

1. **现状断言与架构红线核实（`AGENTS.md` / `SPEC.md`）**：
   - 已从工作树真实产品组装入口逐项核对 `apps/desktop/src/{config,host_server,local_im,local_node,lib,updater,read_history,tray}.rs`、`apps/node/src/{local-admin,local-admin-cli,local-bridge,local-connection,bootstrap,configuration,model-setup,providers,runtime-partitions,update-worker,main}.ts`、`packages/dsh-integration/src/{model-setup,client,agent-home}.ts`、`packages/dsh-integration/src/knowledge/{files,role-document,memory-documents,memory-index}.ts`、`packages/dsh-integration/node_modules/@deepseek-ai/dsh-credentials-local/lib/index.js`、`apps/im-server/src/{main,server,db,schema.sql,identity,media,user-avatars,agent-creation,configuration-input,control-routes,work-sync}.ts`、`Dockerfile`、`docker-compose.yml`、`packages/product-contracts/src/{desktop-http,desktop-local-wire}.ts`、`scripts/{build-desktop-archives,check_platform_parity}.py` 与 `scripts/contract-inventory/desktop-http.ts`。
   - **包依赖与职责方向判断**：`apps/desktop` 通过回环 `/desktop/v1/*` 与本地受管子进程（`apps/node` `local-admin`、`apps/im-server` `export-migration`）编排多工作空间、跨连接本地桥接及离线快照导出，不向 PA/Channels/IM 引入 DSH 依赖，不新增第二套内核 HTTP 服务，模型原始凭据只在本机私有目录与本地 IPC 流转，整体职责划分与 `SPEC.md` 边界相容。
   - **关键失配**：回到真实实现入口核对后，发现四项阻断实施落地的硬性契约/数据流断裂：Docker 镜像非 root `USER node`（UID `1000`）与 `./data:/data` `0o600` 宿主机绑定挂载冲突及 Gate 4 容器真实交付载体降级（`R1-C1`）、正式记忆仓库真实路径 `<agentHome>/memory/` 与内置 Git 干净度不变量失配（`R1-C2`）、运行期跨进程直写 `config.yaml`/`.credentials.yaml` 与 `NodeConfiguration` 串行队列/`NativeModelSetup.sync` 键格式/回环 `apiKeyEnv`/自定义 `nano-<uuid>` 重映射冲突（`R1-C3`）、以及导出副本库两处 SQL 表列不存在与迁移后原节点绑定助手永久离线的指引矛盾（`R1-C4`）。
2. **需求覆盖、用户约束与决定收口（`spec.md` ↔ `design.md` `D1`–`D4`）**：
   - `spec.md` 三大用户场景（多空间秒切并发保活、个人→团队本地复用模型与选择性克隆普通数字员工、一键导出 7×24 Docker 迁移包）与“全端统一称呼节点（Node）、PA 与私人会话绝不外泄、本机运行库零污染、密码零 `argv`/日志/`README` 暴露”的约束在目标层面对齐清晰。
   - 细节层仍有后台 `Solo` 运行态在 `!cfg.is_solo()` 下的多处地址/网络误操作（`R1-W1`）、`createAgent` 上游参数与 `ROLE.md`/Worker/Heartbeat/上游契约守卫遗漏（`R1-W2`）、移除空间重启回填“复活”与无会话节点回收/全局锁阻塞（`R1-W3`）需在编码前收口。
3. **五端对齐矩阵、前端体验（`frontend-experience-review` 设计模式）与原型边界**：
   - `./scripts/docs-check` 实跑通过（251 份受维护文档与五端对齐矩阵语法合法）；`Web (shared)`、`Desktop macOS/Windows (native-sync, shell_protocol 4->5 / 5->6)`、`iOS (platform-exempt)`、`Node (native-sync)` 处置分类合理（确实无新增客户端 `/im/v1/*` 协议）。
   - **原型边界判断**：本单元界面建立在既有 `DesktopWorkspaceSwitchDialog`、`/settings/remote-access` 卡片与 `/settings/models`、`/settings/agents` 标准弹窗之上，且蓝图已在 `feat-921/spec.md` 对齐，无需额外为流程补造 `prototype.html`。
   - **前端体验检查**：发现真实侧栏文件路径误写（实际为 `src/IM/frontend/src/app/shell/app-shell.tsx`）、切往未登录团队空间进入 `/login` 无侧栏全屏页时的多空间切换逃生入口缺口、`OnboardingPage` Step 0/1 状态联动以及 Docker 导出默认 `http://localhost:8011` 误导风险（`R1-W4`）。
4. **Agent Context 审查（`agent-context-review` 设计模式）**：
   - 本单元不改动系统提示词常驻前缀、工具 schema 或记忆自动注入协议，零常驻 token 膨胀、零 prompt cache 前缀抖动；但 `D4` 仅更新 `nanoassistant-docs/references/{getting-started,web-im-and-agents}.md` 而漏更新入口路由表 `nanoassistant-docs/SKILL.md`（`R1-W4`），会影响 PA 按需检索命中率。
5. **Delta-Spec、一次性部署迁移与审查安排 / Milestone（`M1`）**：
   - `specs/im/desktop-client.md` 与 `specs/im/spec.md` 锚定正确 canonical target，完整保留既有 4 个 Scenario，计数 `11 -> 13` 与 `docs/specs/im/spec.md:14` 一致；无服务端一次性部署迁移判断成立（无需 `deployment-prompt.md`）。
   - `## 本次审查安排` 已覆盖 `change-code-review`、`agent-context-review`（含真实 PA `session.v4.jsonl.zstd` 轨迹）、`product-journey-review` 与 `frontend-experience-review`（基于 `build-desktop-archives.py` 真实打包种子 `--isolated-root`），但 `G2` 与 `Runbook` 将 Docker 迁移包容器载体降级为同 UID 宿主机裸 `node` 进程（见 `R1-C1`），必须补齐容器 `USER node` 权限契约与 `docker-compose.yml` 真实载体校验。

### Historical Issues Closure

无（本轮为 Round 1）。

### Issues

#### `R1-C1` [CRITICAL] Docker 迁移包 `./data:/data` 绑定挂载 + `0o600` 归档权限与官方镜像非 root `USER node`（UID 1000）冲突导致容器启动即 `EACCES` 崩溃，且 Gate 4 G2 将容器真实交付载体降级为同用户宿主机裸 `node` 进程

- **位置**：
  - `design.md`：`D3.2`（第 152–157 行）、`## 本次审查安排` `G2`（第 233 行）、`## Runbook for Reviewer`（第 261 行）、`## Milestones` `M1`（第 271 行）
  - 生产代码依据：`Dockerfile`（第 80、96–98、114 行）、`docker-compose.yml`（第 18、27–28 行）、`apps/im-server/src/db.ts`（第 316 行）、`apps/im-server/src/media.ts`（第 67、245 行）、`apps/im-server/src/user-avatars.ts`（第 148、199 行）
- **证据**：
  1. `Dockerfile:96-98, 114` 在构建期执行 `RUN mkdir -p /data/uploads && chown -R node:node /data` 后切换为非特权 **`USER node`（UID `1000` / GID `1000`）** 并直接运行 `ENTRYPOINT ["node", "/app/apps/im-server/lib/main.js"]`（无 root 启动 `chown` 降权入口）；仓内官方 `docker-compose.yml:18, 27` 之所以可写，是因为使用了 Docker 命名卷 `crewden-data:/data`（空命名卷初始化时自动继承镜像内 `/data` 的 `1000:1000` 属主）。
  2. `design.md:152-157` 将迁移包的 `docker-compose.yml` 改为宿主机目录绑定挂载 **`./data:/data`**，同时将 `im_service.sqlite3`、`.im_jwt_secret` 置为 **`0o600`**（连同 `0o700`/`0o600` 的 `message-images/`、`user-avatars/`）打入 POSIX `ustar` `.tar.gz`。当运维者在真实云服务器或 NAS 执行 `tar -xzf <file_name> && cd crewden-im-migration && docker compose up -d` 时：
     - **在云服务器默认 `root`（UID 0）下解压**：GNU `tar` 对 `root` 默认启用 `--same-owner` 与 `--same-permissions`。无论 `ustar` 记录导出端 macOS UID（如 `501`）还是 `0:0`，解压出的 `./data` 与 `0o600` 文件属主都不是 `1000`；容器内非特权 `USER node`（UID `1000`）既无法读取 `/data/.im_jwt_secret` 与 `/data/im_service.sqlite3`，也无法在 `/data` 创建 WAL `-wal`/`-shm` 文件（`db.ts:316`），启动即 `EACCES: permission denied` 崩溃。
     - **在非 `1000` 普通账号（如 Linux 多用户 UID `1001`、群晖 NAS UID `1026`）下解压**：非特权 `tar` 无法 `chown 1000:1000`，解压出的 `0o600` 文件归属 `1001`/`1026`，容器内 UID `1000` 同样因 `EACCES` 崩溃。
  3. 与此同时，`design.md:233`（`G2`）与 `design.md:261`（`Runbook`）将迁移包验收降级为在同一开发机当前 OS 用户下直接运行宿主机 `node apps/im-server/lib/main.js serve`——不仅未验证生成的 `docker-compose.yml` 本身，更因进程 UID 与解压用户相同而完全掩盖上述 `USER node` 挂载崩溃，违反容器镜像真实交付载体的审查门禁要求。
- **未修后果**：用户在真实云服务器（`root`）或 NAS（UID ≠ 1000）执行方案生成的启动命令后容器立即 `EACCES` 无限重启，需求 3 在真实交付载体上不可用，而开发机裸 `node` 验收会出现假阳性通过。
- **修订方向**：
  1. 在 `D3.2` 收口容器 UID 与挂载权限设计（严禁将 `.im_jwt_secret` 或 SQLite 库放宽为全局可读 `0o644`/`0o666`；例如：在 `ustar` 头统一写入 `uid=1000, gid=1000` 并结合 `docker-compose.yml` 一次性初始化卷/属主步骤或兼容宿主机当前 UID 的运行策略，确保 `root` 与非 `1000` 普通用户解压后执行单条启动命令均可零手工排障跑通）；
  2. 在 `G2` 与 `Runbook` 中补齐基于导出 `docker-compose.yml` 与官方 `Dockerfile`（`USER node` UID `1000`）容器载体的真实启动与登录验收（并在 `apps/im-server` 测试中断言归档条目 `uid/gid/mode` 与 `docker-compose.yml` 契约）。

---

#### `R1-C2` [CRITICAL] `clone-solo-agent` 正式记忆目录路径、文件名及内置 Git 仓库状态三重失配——真实记忆库位于 `<agentHome>/memory/` 且要求 Git 工作树干净

- **位置**：
  - `design.md`：`现状分析`（第 17 行）、`D2.1`（第 105 行 `has_memory_files`）、`D2.3`（第 129 行 `finalize-solo-agent-clone`）
  - 生产代码依据：`packages/dsh-integration/src/knowledge/memory-documents.ts`（第 115–118、140–164、271–291、350–378、533–601、660–671、736–754 行）、`packages/dsh-integration/src/knowledge/memory-index.ts`（第 6、25 行）、`packages/dsh-integration/src/knowledge/files.ts`（第 58–61 行）
- **证据**：
  1. **记忆根目录写错层级**：`MemoryDocuments`（`memory-documents.ts:116` `this.root = join(agentHome, 'memory')`）与 `KnowledgeFiles`（`files.ts:60`）均将正式记忆文件存放在 **`<ownerRoot>/agents/<agent_id>/memory/`** 子目录下（仅 `ROLE.md` 与 `HEARTBEAT.md` 位于 `<agentHome>/` 顶层）。`design.md:17, 129` 却将 `MEMORY.md`、`entities/`、`knowledge/`、`projects/`、`work-history/` 写成直接位于 `<ownerRoot>/agents/<source_agent_id>/` 顶层并拷贝到 `<ownerRoot>/agents/<target_agent_id>/` 顶层，导致 `inspect-solo-assets` 探测不到记忆文件，且拷贝出的文件完全不在 `MemoryDocuments` 读取路径内。
  2. **文件名失配与默认种子误判**：
     - 宿主自动维护的索引文件真实名称为 `memory/_index.md`（`memory-index.ts:6` `MEMORY_INDEX_FILENAME = '_index.md'`），而非 `design.md:17, 129` 中的 `MEMORY_INDEX.md`；
     - 需排除的隐式信号观察池真实路径为 `memory/knowledge/proactivity-signals.md`（`memory-index.ts:25`）；而主动性策略细则真实路径为 `memory/knowledge/proactivity-policy.md`（`memory-documents.ts:585`，而非 `design.md:129` 写的 `proactive-policy.md`）——若源全局助手的 `MEMORY.md` 含指向 `knowledge/proactivity-policy.md` 的相对链接而克隆时排除了它，`consolidationIssues()`（`memory-documents.ts:668-670`）会判定为断链错误；
     - 所有助手首次启动时 `MemoryDocuments.open()`（`memory-documents.ts:140-148`）都会写入含 `memoryInitialSeedMarker`（`暂无已整理的长期记忆。`）的默认种子 `memory/MEMORY.md`；若 `has_memory_files` 不排除仅含默认空种子且无二级页的初始态，新建未使用的助手也会全部显示“含记忆文件”（此外还需考虑 `memory/USER.md` 旧版分段记忆存在时的识别或排除说明）。
  3. **未提交进目标 `memory/.git` 导致 Dreaming 报错或回滚清空**：
     - 按 `D2.3` 顺序，第 2 步 `POST /im/v1/nodes/:team_node_id/agents` 成功后，在线团队节点已立即启动目标助手并运行 `MemoryDocuments.open()`，在 `<ownerRoot>/agents/<target_agent_id>/memory/.git` 提交了空白种子 `MEMORY.md`；
     - 第 3 步 `finalize-solo-agent-clone` 排除 `.git/` 直接把源 `.md` 文件覆写进目标目录而不记录 Git 提交，会使全部拷贝文件在目标 `memory/.git` 中变为未提交/未跟踪（`dirty` / `??`）状态。后续一旦运行 Dreaming，`repositoryIssues()`（`memory-documents.ts:352-354`）会将全部拷贝页作为 `'Uncommitted change'` 报错；若修复失败触发 `rollbackBatch()`（`memory-documents.ts:740-745`），`git reset --mixed` + `git clean -ffdx` + `git checkout-index --all --force` 会**将拷贝的 `MEMORY.md` 回退回空白种子并彻底删光所有拷贝过来的二级记忆页**。
- **未修后果**：「拷贝当前记忆文件快照」在运行期要么完全读不到记忆，要么在首次 Dreaming 维护时发生脏仓库故障乃至被 Git 回滚清空。
- **修订方向**：将 `D2.1`/`D2.3` 的记忆源与目标路径修正为 `<ownerRoot>/agents/<id>/memory/`（排除 `.git/`、`knowledge/proactivity-signals.md`，保留被正式记忆引用的 `knowledge/proactivity-policy.md`，`has_memory_files` 剔除仅含默认空种子的状态），并在 `finalize-solo-agent-clone` 完成文件深拷贝后将其提交进目标 `<target_agent_id>/memory/.git` 基准 commit（同步刷新 `_index.md` 并确保运行中目标助手刷新最新快照）。

---

#### `R1-C3` [CRITICAL] `import-solo-models` 跨进程直写配置与运行中团队守护进程 `NodeConfiguration` 串行队列、`NativeModelSetup.sync` 凭据键契约、回环免密钥 `apiKeyEnv` 及自定义服务 `nano-<uuid>` 重映射冲突

- **位置**：
  - `design.md`：`D2.2`（第 109–113 行）、`D2.3`（第 127–128 行）
  - 生产代码依据：`apps/node/src/configuration.ts`（第 423–449 行）、`apps/node/src/model-setup.ts`（第 133、248、350–359、371–376 行）、`packages/dsh-integration/src/model-setup.ts`（第 34、171–179 行）、`packages/dsh-integration/node_modules/@deepseek-ai/dsh-credentials-local/lib/index.js`（第 570–609 行）、`apps/node/src/providers.ts`（第 204–226 行）、`apps/node/src/main.ts`（第 67、184、310 行）、`apps/node/src/runtime-partitions.ts`（第 118–124、278–317 行）
- **证据**：
  1. **跨进程并发覆写 `config.yaml`**：运行中的团队节点守护进程在 `NodeConfiguration`（`configuration.ts:423-449`）中以内存 `this.value` 为权威源、经进程内 `this.persistence` 队列写盘。`D2.2` 让外部 `local-admin import-solo-models` 子进程直接改写 `<team-hash>/config.yaml` 再通过 IPC 通知 `reloadModels`：只要守护进程在同一窗口期发生任意配置持久化（如 `ModelSetup`、创建/更新 Agent 或保存运行环境），守护进程内存中的旧 `this.value.llm` 就会直接把刚导入的 `llm.providers` 覆盖丢失。
  2. **`NativeModelSetup.sync` 键前缀差异会误删既有团队模型凭据 + PA 分区独立凭据库漏同步**：
     - 磁盘 `.credentials.yaml` 的 `records` 键带 `"llm-pi-ai/<provider>"` 前缀（`design.md:112`），而 `NativeModelSetup.sync(snapshot)`（`packages/dsh-integration/src/model-setup.ts:171-178`）要求 `snapshot.records` 以**无前缀 `<provider>`** 为键，且对 `this.providers ∪ snapshot.providers` 中任意 `snapshot.records[provider]` 缺失/为空的 provider 直接调用 **`deleteRecord(recordKeyFor(provider))` 删除其凭据**；
     - 同时每个 `'personal:*'` 分区拥有各自独立的 `DSH_HOME`（`<dshRoot>/pa-<hash>`，`runtime-partitions.ts:118-124`）及独立 `.credentials.yaml`。`D2.2` 第 3 步只把选中 provider 写进 `<team-hash>/.dsh-runtime/<team_node_id>/.credentials.yaml`（`'ordinary'` 分区），未说明 `reloadModels` 如何无损读取团队节点**全量（既有 + 新导入）**凭据记录（转换为无前缀 `<provider>` 键并遵守 `dsh-credentials-local` 的 `withFileLock`）后再同步至 `'ordinary'` 与全部 `'personal:*'` 分区及 `ConfigurationInspector`。
  3. **回环免密钥自定义服务（含 Gate 4 Runbook 的 `http://127.0.0.1:4000` `LLM_PROXY` / 本地 Ollama）热加载缺环境变量失败**：
     - `providerProfiles(config.llm)`（`providers.ts:209-222`）对 `!provider.credential_stored` 的回环自定义服务生成 `apiKeyEnv: "NANO_PROVIDER_<HEX>_KEY"`，依赖节点**进程启动时**（`main.ts:67, 184, 310`）一次性注入子进程的 `env[credential] = "nano-local-proxy"`。对已经启动的团队节点热导入此类服务时，运行中 DSH 子进程的 `process.env` 中并没有该环境变量；若未像 `ModelSetup.run`（`apps/node/src/model-setup.ts:350-359, 376`）那样剥离 `apiKeyEnv` 并写入 `"nano-local-proxy"` 凭据记录，热刷新后模型调用会直接因找不到 API Key 失败。
  4. **自定义服务幂等复用时的 `nano-<uuid>` 模型 ID 断裂**：
     - 自定义服务 `provider.name` 为随机 `nano-<uuid>`，模型引用格式为 `nano-<uuid>/<model.id>`（`apps/node/src/model-setup.ts:248`）。当 `D2.2`（第 111 行）按同 `base_url + protocol + display_name` 幂等复用团队节点已有的 `nano-<team_uuid>` 时，`D2.3` 克隆 Solo 助手携带的原 `default_model: "nano-<solo_uuid>/<model.id>"`（及 `model_fallbacks`）在团队节点上并不存在，导致克隆创建直接失败。
- **未修后果**：并发操作下模型导入静默回退、团队节点既有凭据存在被 `sync` 清空风险、免密钥本机代理模型（含验收 `LLM_PROXY`）热加载后无法对话、以及复用同地址自定义服务时克隆助手报模型不存在失败。
- **修订方向**：
  1. 团队守护进程在线时，将 `config.yaml` 的 `llm` 合并落盘与 `NativeModelSetup.sync` 统一收归守护进程内的 `configuration.serialize` / `ModelSetup` 串行队列执行（仅守护进程离线时由 `local-admin` 离线落盘）；
  2. `reloadModels` 组装 `model.setup.sync` 快照时必须覆盖团队节点合并后的**全量** `providers` 与无前缀 `records`（对回环免密钥自定义服务同步写入 `"nano-local-proxy"` 记录并移除未注入子进程环境的 `apiKeyEnv`），向 `'ordinary'`、全部 `'personal:*'` 分区及 `ConfigurationInspector` 同步；
  3. 自定义服务命中同 `base_url + protocol + display_name` 复用既有 `nano-<team_uuid>` 时，补齐缺失 `models` 并返回 `provider_name_map`（`nano-<solo_uuid> -> nano-<team_uuid>`），由 `prepare-solo-agent-clone` 自动重写源助手 `default_model`、`model_fallbacks` 与 `worker_policy` 中的模型前缀。

---

#### `R1-C4` [CRITICAL] `D3.2` Docker 迁移包副本库改写存在两处不存在的 SQL 表/列名（执行必报 `SqliteError`），且“Desktop 加入团队连节点即可让已迁移助手恢复在线”与节点新分配 `node_id` 机制自相矛盾

- **位置**：
  - `design.md`：`D3.2`（第 148–152、156 行）
  - 生产代码依据：`apps/im-server/src/schema.sql`（第 117、402–406、439–448、523 行）、`apps/im-server/src/identity.ts`（第 1128–1150、2673–2688 行）、`apps/im-server/src/work-sync.ts`（第 96–106 行）、`apps/node/src/bootstrap.ts`（第 16–35 行）
- **证据**：
  1. **`company_initialization` 列名错误**：`design.md:150` 写为 `company_initialization(singleton, admin_user_id, initialized_at)`；真实 `schema.sql:402-406` 定义为 `company_initialization(singleton INTEGER PRIMARY KEY CHECK(singleton=1), admin_id TEXT NOT NULL, active_ids TEXT NOT NULL)`（无 `admin_user_id` 与 `initialized_at`；真实初始化还需按 `identity.ts:1128-1150, 2675-2685` 维护 `active_ids` JSON、未开团源库房主 `agent_profiles`/`pa_binding_scopes` 默认 `owner_only` 保护及 `company_member_events`）。
  2. **`device_binding_operations` 表不存在**：`design.md:151` 写为 `DELETE FROM device_binding_operations;`；真实 `schema.sql` 中无此表，对应表名为 `node_binding_operations`（第 439 行）与 `bind_requests`（第 117 行）（此外还有一次性认证临时表 `auth_password_reset_links`、`auth_oauth_states`、`auth_oauth_exchanges`、`auth_email_codes` 以及动态建表且不打包 `.work-sync/` 目录时的未提交 `work_sync_parts` / `work_sync_uploads`）。按方案 SQL 执行将直接抛出 `SqliteError` 中断导出。
  3. **迁移后历史助手恢复在线路径断裂**：
     - `design.md:151` 称保留 `nodes`、`agent_profiles`、`personal_agents` 并置 `offline`，“**待用户节点接入后立即恢复在线**”，第 156 行又写明在 `README-MIGRATE.txt` 指导用户“**如何在 Crewden Desktop「加入团队」切入新服务器并连接节点**”。
     - 但根据 `apps/node/src/bootstrap.ts:16-35`，用户在 Crewden Desktop「加入团队」填入新 Docker 服务器 `public_url` 并连接本机节点时，客户端会在 `connections/<sha256(public_url)[..16]>/` 下生成**全新的 `node_id: computer-<new_uuid>`**，而迁移库中的全部既有 `agent_profiles` 与房主 PA 仍绑定在旧 `solo-local` 的 `node_id` 上（Nano IM 不支持跨 `node_id` 迁移既有 Agent，且若本机后台 `Solo` 同时在线，两个连接也不能双跑同一 `node_id` / 同一 `~/.nanoassistant/agents/<id>` 目录）。因此仅靠在 Desktop「加入团队 -> 连接节点」，迁移库里的原有助手将**永久处于 `offline`**。
- **未修后果**：`export-migration` 运行即因 SQL 语法/表列错误崩溃；修好 SQL 后用户按 `README-MIGRATE.txt` 操作仍无法让迁移库内的任何历史助手恢复在线。
- **修订方向**：
  1. 对齐 `schema.sql` 真实 schema：直接复用或严格对齐 `Identity` 的组织初始化与用户名格式/大小写唯一性校验逻辑写入 `company_initialization(singleton, admin_id, active_ids)`，并清理真实存在的全部临时凭据与未完成 `work_sync_*` 表；
  2. 在 `D3.2` 与 `README-MIGRATE.txt` 中收口节点与助手迁移契约：要么提供将原节点身份与 Agent Home 迁往新常驻服务器（或停用本机 Solo 后重绑原 `node_id` 到新 `IM_PUBLIC_URL`）的明确命令/步骤，要么如实说明“历史会话、成员、附件与助手档案完整保留；接入新服务器的新常驻节点后可通过『从个人空间导入』一键复用模型与克隆所需数字员工（或新建常驻服务器 PA）”，消除无法兑现的“连入新节点即自动恢复旧节点助手在线”断言。

---

#### `R1-W1` [WARNING] `Solo` 处于后台并发运行态时，`local_im.rs` 与 `host_server.rs` 多处依赖前台 `cfg.is_solo()` / `cfg.runtime_im_origin()`，会导致后台拉起串绑远端团队地址、误关 `tailscale serve` 及端口/节点失步

- **位置**：
  - `design.md`：`D1.2`（第 83–87、90 行）
  - 生产代码依据：`apps/desktop/src/local_im.rs`（第 848、897、956–969、1776–1784、1816–1827、1965、2012 行）、`apps/desktop/src/host_server.rs`（第 1343、1397–1435 行）、`apps/desktop/src/lib.rs`（第 334 行）
- **证据**：
  1. **后台拉起 Solo 时误取前台远端团队 Origin**：`D1.2`（第 86 行）要求当上次前台为远端空间、冷启动 Desktop 时在后台自动拉起 `Solo IM` 与 `Solo Node`；但现有 `start_and_bootstrap_solo_for_bundle`（`local_im.rs:1816`）与 `stop_solo_node_only`（`host_server.rs:1343`）通过 `state.host_config.read().unwrap().runtime_im_origin()` 获取目标地址——当前台是 `Remote` 时返回的是**远端团队服务器 URL**，会导致拿着 `SOLO_STORAGE_KEY`（`connections/solo-local/config.yaml`）向远端团队服务器发起 `connect`！同时 `spawn_solo_workspace_startup`（`local_im.rs:1965, 2012`）在 `!cfg.is_solo()` 时直接退出，且完成时无条件调用 `reload_webview(None)` 会强刷前台团队页面。
  2. **切到远端空间后误关后台 Solo 的 `tailscale serve` 与 `allowed_origins`**：`reconcile_or_inspect_solo_network`（`local_im.rs:848, 897, 956-969`）以 `let is_solo = cfg.is_solo()` 判定是否保留外部共享；一旦用户切到 `Remote` 空间（`is_solo == false`），任何带 `apply_changes: true` 的对账调用都会进入 `else if apply_changes` 分支关停 `tailscale serve` 并向 `Solo IM` 同步空 `allowed_origins`，违背 `spec.md:62`“默认不关停已开启的局域网/Tailscale 访问”。
  3. **后台端口避让与首次未绑定完切回漏拉 `Solo Node`**：`start_and_rebootstrap_solo_im_process`（`local_im.rs:1776`）仅在 `if cfg.is_solo()` 时更新 `cfg.solo_im_port`；若后台启动时 `18011` 被占用避让至新端口，或用户在首次准备页 `connections/solo-local/.desktop-active.json` 尚未写入前就切去了团队空间，随后 `Remote -> Solo` 热切回若仅检查 `Solo IM /health` 跳过 `Solo Node` 连接检查，会出现切回旧端口连接失败或 `supervise_node`（`lib.rs:334`）因缺 `.desktop-active.json` 永不拉起 `Solo Node`。
- **未修后果**：远端空间冷启动或切服过程中出现 `solo-local` 串绑、前台被意外刷新、后台手机/同事 Tailscale 连接掉线或切回个人空间后本机节点长期未连接。
- **修订方向**：在 `D1.2` 将 Solo 运行期地址完全收归 `state.solo_im` / `solo_im_port` 派生（与前台 `cfg.workspace_mode` 解耦），后台启动严禁触发前台 `reload_webview`；将 `reconcile_or_inspect_solo_network` 的保活条件改为“Solo 处于前台或后台运行中”；`Remote -> Solo` 热切回时从运行中 `ManagedSoloImProcess` 同步最新端口并确认 `solo-local/.desktop-active.json` 已就绪（缺失时自动补完 `Solo Node` 连接）。

---

#### `R1-W2` [WARNING] `D2.3` 克隆普通数字员工遗漏 `skills_selection_mode`、`model_fallbacks`、`ROLE.md` 2000 码元上限、外部 CLI `worker_runtimes` 预检、`heartbeat`/`knowledge` 配置同步及 `desktopUpstreamHttp` 上游契约注册

- **位置**：
  - `spec.md`：第 79 行
  - `design.md`：`D2.3`（第 127–129 行）、`接口与数据流`（第 168–208 行）
  - 生产代码依据：`apps/im-server/src/configuration-input.ts`（第 21–33、50–51、68–69 行）、`apps/im-server/src/agent-creation.ts`（第 258–270 行）、`packages/dsh-integration/src/knowledge/role-document.ts`（第 5、14 行）、`apps/node/src/configuration.ts`（第 197–205 行）、`scripts/contract-inventory/desktop-http.ts`（第 34–38 行）
- **证据**：
  1. `configuration-input.ts:69` 规定当 `skills` 非空数组时若未显式携带 `skills_selection_mode: 'explicit_denylist'` 直接返回 `422 invalid skills_selection_mode`；`design.md:128` 第 2 步请求字段列出了 `skills` 却漏传 `skills_selection_mode` 与第 1 步已校验过的 `model_fallbacks`。
  2. `configuration-input.ts:50` 限制创建期 `initial_role.length <= 2000` UTF-16 码元；若源助手磁盘 `ROLE.md` 曾被编辑器或工具写超 2000 码元（`role-document.ts:14` 会原样读出），创建请求会直接 `422` 失败。
  3. 若源全局助手 `worker_policy` 启用了 `'codex' | 'claude' | 'antigravity'`，而目标团队节点的 `<team-hash>/config.yaml` 尚未在 `gateway.worker_runtimes` 启用对应 CLI，`apps/node/src/configuration.ts:197-205` 会在创建时抛 `Worker runtime(s) not enabled on this node` 拒绝创建。
  4. 创建接口 `POST /im/v1/nodes/:node_id/agents` 不接受 `heartbeat` 调度设置（`agent-creation.ts:269` 固定置 `heartbeat_json: null`，`heartbeat` 仅在 `PATCH /im/v1/agents/:agent_id/config` 支持）且拒绝 `knowledge` 文件级配置（`configuration-input.ts:51`）；仅拷贝 `HEARTBEAT.md` 而不补同步源助手的 `heartbeat` 调度配置与 `knowledge` 模式会导致克隆助手能力配置不完整。
  5. `scripts/contract-inventory/desktop-http.ts:34-38` 强制拦截 `apps/desktop/src/` 中所有未绑定 `desktop_http::*` 生成常量的 `/im/*` 请求；Rust 宿主直调 `POST /im/v1/nodes/:node_id/agents`（及若需补写 `heartbeat` 的 `PATCH /im/v1/agents/:id/config`）必须在 `packages/product-contracts/src/desktop-http.ts` 的 `desktopUpstreamHttp` 中同步声明。
- **未修后果**：配置过技能黑名单、备用模型链、外部 Worker、心跳周期或超长 `ROLE.md` 的助手克隆失败或静默丢配置，且 `pnpm inventory:contracts` 门禁报错。
- **修订方向**：在 `D2.3` 补齐 `skills_selection_mode: 'explicit_denylist'`、`model_fallbacks`、`ROLE.md` 长度前置检查、同机 `gateway.worker_runtimes` 自动对齐、`heartbeat` 调度（非空时创建后补一次 `PATCH`）与 `knowledge` 本地配置同步、中途失败幂等清理，并将 Rust 侧新增上游 IM 调用纳入 `desktopUpstreamHttp` 生成契约。

---

#### `R1-W3` [WARNING] 多空间注册表与巡检存在移除空间重启“复活”、已登出空间受管节点/`HistoryStore` 无法彻底回收、以及全局 `node_lifecycle` 单锁跨空间阻塞问题

- **位置**：
  - `design.md`：`D1.1`（第 69–81 行）、`D1.2`（第 85–93 行）、`风险与回退`（第 243 行）
  - 生产代码依据：`apps/desktop/src/config.rs`（第 349–370、696–760 行）、`apps/desktop/src/local_node.rs`（第 583–615 行）、`apps/node/src/local-admin.ts`（第 596–598 行）、`apps/desktop/src/read_history.rs`（第 558–562、599–602 行）、`apps/desktop/src/lib.rs`（第 247–316 行）、`apps/desktop/src/updater.rs`（第 935–1014 行）、`apps/desktop/src/tray.rs`（第 831–853 行）
- **证据**：
  1. **已移除空间重启“复活”**：`D1.1` 将 `saved_workspaces` 定义为 `#[serde(default)] Vec<SavedWorkspaceEntry>` 并在 `load_or_init_host_config` 启动时无条件幂等补齐 `last_remote_im_origin`。当用户通过 `action: "remove"` 移除上次访问过的远端空间（或删光所有远端空间只留 `solo://local`）时，若未同步更新/清空 `last_remote_im_origin` 且区分“旧版首次迁移”与“用户已显式管理列表”，下次重启 Desktop 会把刚删掉的空间重新回填出来。
  2. **已登出/无会话空间的受管节点孤儿进程与 `HistoryStore` 清理缺口**：
     - 用户在某远端空间点击「退出登录」只会清除 `sessions.by_origin[key]`，并不会停止该空间的受管 `apps/node` 守护进程。现有 `stop_all_managed_local_nodes`（`local_node.rs:588`）只遍历 `sessions.by_origin`（与 `design.md:243` 所述“遍历 `connections/*/.desktop-active.json`”不符），且 `local-admin lifecycle --action stop`（`local-admin.ts:596`）强制要求传入匹配 `config.yaml` `node.user_id` 的 `--owner-id`。若在移除空间、关闭后台保活或退出客户端时不改为扫描 `.desktop-active.json` 并从同目录 `config.yaml` 回退读取 `node.user_id`，已登出空间的后台节点将无法被停止而沦为孤儿进程；
     - `HistoryStore`（`read_history.rs:558`）当前仅有需 `user_id` 的 `forget_identity(&Scope)`，移除无会话空间时需暴露按整空间前缀擦除的 `forget_origin(storage_key)`（并同步清理 `desktop-ui-active.json` 与 `state.updater.by_origin` 中该 origin 的残留项）。
  3. **全局单把 `node_lifecycle` 锁串行卡死前台操作 & 热更新边界表述偏差**：
     - `spawn_managed_node_supervisor`（`lib.rs:251-315`）目前在整轮巡检期间持有全局 `state.node_lifecycle` 锁并共享单一 30s 错误退避；多空间并发保活后，任一后台空间触发慢启动（15–30s）或报错退避，都会直接卡死前台空间的切服、节点配置、`import-solo-models` 与托盘节点操作（`tray.rs:831-853`），且拖慢其余健康空间的保活巡检；
     - 此外 `updater.rs:935-1014` 的 `prune_stale_update_cache` 本就已扫描全部 `connections/*/.desktop-active.json` 且仅清理 `cache/`（不删 `versions/<sha>`），`update-worker.ts` 也是按单连接独立排空切换；`D1.2` 应区分“单连接热更新（仅排空该连接自身在途任务，保留后台其他空间引用的缓存/版本不误删）”与“整机安装包覆盖重装（汇总提示全部在线受管节点在途任务）”，避免后台另一团队空间有长任务时无故阻塞当前空间独立热更新。
- **未修后果**：删除的远端空间重启复现、登出空间移除或退出后残留后台节点进程、后台慢节点阻塞前台切换/操作数秒至数十秒。
- **修订方向**：旧配置自动回填改为仅在未迁移旧 `host-config.json` 时一次性触发并在 `remove` 时同步维护 `last_remote_im_origin`、调用新增 `HistoryStore::forget_origin` 及清理 `desktop-ui-active.json`；停机回收统一基于 `.desktop-active.json` + `config.yaml` 内 `node.user_id` 回退；将节点生命周期锁与退避槽位改为按 `storage_key` 细粒度隔离，并厘清按连接热更新与整包重装的 `active_tasks` 汇总边界。

---

#### `R1-W4` [WARNING] 前端真实入口路径错误、未登录页多空间切换逃生口与团队引导页状态联动缺失、Docker 导出默认 `localhost` 误导及 `nanoassistant-docs/SKILL.md` 路由表漏更新

- **位置**：
  - `design.md`：`现状分析`（第 21–22、32 行）、`D1.3`（第 95 行）、`D2.4`（第 131 行）、`D3.1/D3.3`（第 137、160 行）、`D4`（第 164 行）
  - 生产代码依据：`src/IM/frontend/src/app/shell/app-shell.tsx`（第 73–94 行）、`src/IM/frontend/src/features/onboarding/onboarding-page.tsx`（第 98–107、236–253 行）、`src/IM/frontend/src/features/settings/remote-access/remote-access-page.tsx`（第 274–300 行）、`packages/personal-assistant/assets/skills/nanoassistant-docs/SKILL.md`（第 8、12、21–30 行）
- **证据**：
  1. **侧栏真实入口路径写错且遗漏无侧栏认证页逃生入口**：`design.md:21, 95` 引用的 `src/IM/frontend/src/components/layout/im-shell.tsx` 在仓库中不存在，真实组件为 `src/IM/frontend/src/app/shell/app-shell.tsx`（`.im-shell-rail`）。更重要的是，当用户切往一个尚未登录、会话过期或地址填错的远端团队空间时，界面停留在无 `AppShell` 侧栏的 `/login`、`/register` 或 `/onboarding` 全屏页——设计必须明确这些无侧栏页面上的「切换空间」入口全部统一唤起新版多空间 `DesktopWorkspaceSwitchDialog`，保证用户随时能一键切回个人空间或其他已登录团队空间。
  2. **团队首次引导页步骤与导入状态联动未闭环**：在 `onboarding-page.tsx:236-253` 中，远端团队引导为 3 步（Step 0 连接节点 -> Step 1 连接模型 -> Step 2 创建个人助手）。`D2.4` 需明确：仅当本机 Solo 已初始化且存在可复用模型/普通助手、且当前团队节点非 `foreign_owner` 时才展示导入提示（避免空态噪音或借机登录泄露机主资产）；在 Step 1 一键复用模型成功后须立即刷新 `['node-setup']` 与节点能力查询使引导自动解锁下一步；克隆助手选中「项目级（`project`）」时给出“导入后拉入目标私密群即可对群成员可见”的即时微提示。
  3. **Docker 导出默认 `public_url = "http://localhost:8011"` 易造成跨机部署失配**：导出迁移包的核心目标是迁往 NAS 或云服务器供手机与同事 7×24 访问；若前端弹窗默认预填 `http://localhost:8011`（`design.md:137, 160`），用户直接点击导出部署到服务器后，容器 `IM_PUBLIC_URL` 为 `localhost`，生成的同事邀请链接、OAuth 回调与 Origin 校验在外部设备访问时全部失效。应改为引导用户显式填写服务器真实访问地址（如 `https://im.example.com` 或 `http://192.168.x.x:8011`，仅提供显式“本机测试填 `http://localhost:8011`”快捷填入或校验提醒），并明确大附件打包期间的加载防重入反馈。
  4. **`nanoassistant-docs/SKILL.md` 主题路由表未同步**：`SKILL.md:8, 12, 21-30` 要求 PA 先查 `## 主题路由` 表只读最少相关 reference；`D4` 只改两篇 `references/*.md` 而未在 `SKILL.md` 路由表增补“多空间切换与后台并发在线”“跨空间复用模型/导入数字员工”“导出 Docker 迁移包 / 7×24 服务器迁移”路由关键词，会降低 PA 首次命中率。
- **未修后果**：用户在未登录远端页被困住无法一键切回其他已保存空间、引导页导入模型后步骤不推进、默认 `localhost` 导出的 Docker 服务外部同事访问异常、PA 回答新功能问题时漏查手册。
- **修订方向**：修正 `app-shell.tsx` 路径并覆盖 `/login`、`/register`、`/onboarding` 等全屏页的多空间切换器入口；明确 `OnboardingPage` Step 0/1 状态联动与空态/`foreign_owner` 隐藏规则；将导出弹窗 `public_url` 改为显式必填真实访问地址（带示例与本机测试快捷项）；在 `nanoassistant-docs/SKILL.md` 同步更新 `## 主题路由` 表。

### Recommendations

- **`R1-R1` 导出磁盘空间不足（`ENOSPC`）友好提示与中断暂存清理**：长期使用的个人空间 `message-images/` 体积可能较大，`VACUUM INTO` + 暂存拷贝 + `.tar.gz` 峰值约占 2 倍空间。建议在 `export-migration` 启动前顺带清理 `<output-dir>/.staging-*` 历史中断残留目录，对 `ENOSPC` 返回直观中文空间不足提示，并在导出成功卡片提醒上传至服务器后可按需删除本地归档释放磁盘。
- **`R1-R2` 收窄 `specs/im/desktop-client.md` 中的内部存储文件名耦合**：`specs/im/desktop-client.md` 锚定与既有场景保留均完整正确；在配合 `R1-C1` / `R1-C4` 修订方案时，建议第 55 行将“凭据文件（`0o600`）”保持在“本机私有凭据（权限不宽于 `0o600`）”的用户与安全契约层，第 71–72 行聚焦“按导出包随附 `docker-compose.yml` 与官方镜像契约启动后无锁死登录且业务数据完整可读”，为内部卷初始化方式保留合理实现弹性。


### Author Resolutions

- **`R1-C1`**：`accepted`。已修订 `design.md` `D3.2`、`G2`、`Runbook`、`M1` 及 `spec.md`、`specs/im/desktop-client.md`：
  1) 迁移归档改为 `seed-data/`（`ustar` 统一写入 `uid=1000, gid=1000`、目录 `0o700`、敏感库与密钥 `0o600`，绝不放宽为全局可读）+ 命名卷 `crewden-data:/data` + 复用同一官方镜像的一次性初始化服务 `crewden-im-init`（`user: "0:0"`，在 `/data/im_service.sqlite3` 不存在时幂等灌入数据并 `chown -R 1000:1000 /data && chmod 700 /data && chmod 600 /data/im_service.sqlite3 /data/.im_jwt_secret`），主服务 `crewden-im` `depends_on: service_completed_successfully` 以默认非 root `USER node`（UID `1000`）运行，彻底解决 `root`（UID `0`）或 NAS 非 `1000` 普通账号解压启动的 `EACCES` 崩溃；
  2) 经探测本机 macOS 开发宿主客观未安装 `docker` / `podman` / `orbctl` 守护进程，已在 `design.md` 如实声明并将 `.github/workflows/docker-im.yml`（新增 Step 8 真实 Linux Docker 容器跨 UID 解压 + `docker compose up -d` 启动 `USER node` 容器 + 管理员登录与附件读取冒烟）纳入 `M1` 范围与必跑交付门禁，配合本地初始化脚本 + 非 Solo `apps/im-server` 端到端旅程双重覆盖。
- **`R1-C2`**：`accepted`。已修订 `design.md` `现状分析`、`D2.1`、`D2.3` 与 `M1`：正式记忆源与目标路径均修正为 `<ownerRoot>/agents/<agent_id>/memory/`（索引文件为 `memory/_index.md`），排除 `knowledge/proactivity-signals.md` 与旧版个人 `USER.md`，保留被正式记忆引用的 `knowledge/proactivity-policy.md`；`has_memory_files` 显式剔除仅含默认初始种子标记（`暂无已整理的长期记忆。` / `No topics saved yet.`）且无二级页的空态；并在调用团队 IM `createAgent` 前于独立 `<target_agent_id>/memory/` 预建快照、刷新 `_index.md` 并完成干净的 `git init && git commit`（创建失败时由 `cleanup-solo-agent-clone` 幂等清理），确保团队节点 `MemoryDocuments.open()` 挂载时 `repositoryIssues() == []` 且绝不被 Dreaming `rollbackBatch()` 清空。
- **`R1-C3`**：`accepted`。已修订 `design.md` `D2.2`、`D2.3` 与 `接口与数据流`：
  1) 团队守护进程在线时，经 `LocalNodeBridge` `importModels` 将模型与凭据合并收归守护进程内的权威 `configuration.persistModels` 串行队列执行（仅守护进程离线时走离线 `0o600` 落盘），消除跨进程覆写 `config.yaml` 竞态；
  2) 在线热同步先调用 `'ordinary'` 分区 `model.setup.snapshot` 读取团队节点全量既有无前缀 `records`，合并新凭据（对免密钥回环自定义服务如 `LLM_PROXY` 同步剥离 `apiKeyEnv` 并写入 `{ kind: 'api-key', key: 'nano-local-proxy' }`），随后向 `'ordinary'` 分区、全部活跃 `'personal:*'` 分区（`<dsh_home>/pa/*`）及 `ConfigurationInspector` 执行完整 `model.setup.sync`；
  3) 同 `(base_url, protocol, display_name)` 自定义服务幂等复用既有 `nano-<team_uuid>` 时补齐缺失 `models` 并返回 `provider_name_map` / `model_name_map`，由 `prepare-solo-agent-clone` 自动重写克隆助手 `default_model`、`model_fallbacks` 与 `worker_policy` 中的模型名称。
- **`R1-C4`**：`accepted`。已修订 `design.md` `D3.2`、`spec.md` 与 `specs/im/desktop-client.md`：
  1) 副本库 SQL 严格对齐 `apps/im-server/src/schema.sql` 与 `identity.ts`：使用真实 `company_initialization(singleton, admin_id, active_ids)`、大小写不敏感重名校验、未开团源库 `agent_profiles`/`pa_binding_scopes` 默认 `'owner_only'` 保护，并清理真实存在的 `node_binding_operations`、`bind_requests`、一次性 `auth_*` 临时表及按需存在的 `work_sync_parts`/`work_sync_uploads`；
  2) 收口迁移后节点与助手说明：历史会话、消息、附件、头像、受邀成员与历史助手档案完整保留（原个人空间本机节点在新服初始标为 `offline` 以避免与原电脑本机空间冲突），在 `README-MIGRATE.txt` 与导出成功页如实引导用户接入新服务器节点后通过「一键复用个人空间模型服务」与「从个人空间导入助手」秒级就绪新团队节点助手。
- **`R1-W1`**：`accepted`。已在 `D1.1`/`D1.2` 新增与前台模式解耦的 `PersistedHostConfig::solo_runtime_im_origin()`，后台 Solo 启动与停机绝不读取前台 `cfg.runtime_im_origin()`、绝不调用前台 `reload_webview` 或篡改前台通知会话；端口避让始终写回 `solo_im_port`；`reconcile_or_inspect_solo_network` 改为“Solo 处于前台或后台运行中”均保持 `tailscale serve` 与 `allowed_origins`；`Remote -> Solo` 热切回时同步实时端口并自愈补检 `solo-local/.desktop-active.json`。
- **`R1-W2`**：`accepted`。已在 `D2.3` 与 `接口与数据流` 补齐 `skills_selection_mode: "explicit_denylist"`、重映射后的 `model_fallbacks`、`ROLE.md <= 2000` UTF-16 码元前置校验、同机团队节点 `gateway.worker_runtimes` 自动对齐、源助手 `heartbeat` 调度创建后 `PATCH` 补齐、创建失败幂等清理，并将 `createNodeAgent` 与 `updateAgent` 注册进 `packages/product-contracts/src/desktop-http.ts` `desktopUpstreamHttp`。
- **`R1-W3`**：`accepted`。已在 `D1.1`/`D1.2` 新增 `workspaces_initialized: bool` 一次性回填并在 `remove` 时同步维护 `last_remote_im_origin` 防止重启复活；停机与退出回收统一扫描 `.desktop-active.json` 并从 `config.yaml` 回退读取 `node.user_id` 覆盖已登出空间；`HistoryStore` 新增 `forget_origin(storage_key)` 并同步清理 `desktop-ui-active.json`；将 `node_lifecycle_locks` 与 30s 退避槽位改为按 `storage_key` 细粒度隔离，并厘清单连接热更新与整机退出的任务排空边界。
- **`R1-W4`**：`accepted`。已修正侧栏真实路径为 `src/IM/frontend/src/app/shell/app-shell.tsx`，并在 `/login`、`/register`、`/setup`、`/onboarding` 的 `DesktopServerBar` 及错误页统一唤起多空间切换弹窗提供切回逃生口；明确 `OnboardingPage` 空态/`foreign_owner` 隐藏及 Step 1 导入模型后刷新 `['node-setup']` 自动推进与 `project` 范围微提示；将 Docker 导出 `public_url` 改为显式必填（附本机试用快捷填入与加载防重入）；在 `D4` 纳入 `packages/personal-assistant/assets/skills/nanoassistant-docs/SKILL.md` `## 主题路由` 表同步。
- **`R1-R1`**：`accepted`。已在 `D3.2`/`D3.3` 纳入启动前 `.staging-*` 残留清理、`ENOSPC` 中文空间不足诊断与上传后清理本地归档提示。
- **`R1-R2`**：`accepted`。已同步收窄 `specs/im/desktop-client.md` 第 55、71–73 行措辞，聚焦本机私有凭据权限上限与按随附 `docker-compose.yml` 及官方镜像契约启动后的用户可观察保证。


---

## Round 2

- **reviewer**: independent Gate 2 design reviewer (`subagent:79290c74-5c7a-40d7-85a2-e7c4165772f5`)
- **target**: `docs/changes/feat-930-desktop-multiworkspace-bridge-and-docker-export/{spec.md,design.md,specs/im/desktop-client.md,specs/im/spec.md,design-review.md}` @ `a06deb38a741e21621e81100a1168c05e8fca04e`（对比 `a8a3bb5cf4342972b7db4c0e60f37a5a85e7fb0e..a06deb38a741e21621e81100a1168c05e8fca04e`）
- **review_mode**: `delta`
- **mode_reason**: Round 1 检出的 8 项问题引发了围绕 Docker 跨 UID 命名卷种子初始化、`<agentHome>/memory/` 预建干净 Git 提交、守护进程内 `configuration.persistModels` 串行热同步与按 `storage_key` 细粒度锁的有界方案修订；采用 `delta` 逐项核实历史问题闭环及本轮新增机制与真实代码契约的一致性
- **retained_from**: `Round 1`（跨包依赖边界、`iOS platform-exempt` 判定、免建独立 `prototype.html` 判断、Agent Context 零常驻前缀膨胀判断及无服务端一次性部署迁移判断未发生变化，沿用 Round 1 代码核实结论）
- **started_at**: `2026-12-11T05:13:23+09:00`
- **completed_at**: `2026-12-11T05:18:07+09:00`
- **duration**: `4m 44s`

### Verdict

**Issues Found** — `0 CRITICAL, 1 WARNING`（另有 `1 Recommendation` 可选改进建议）

### Coverage & Evidence

1. **增量变更与真实代码核对范围（`a8a3bb5cf..a06deb38a`）**：
   - 审阅 `design.md`、`spec.md`、`specs/im/desktop-client.md` 与 `design-review.md`（`### Author Resolutions`）全部修订段落，并实跑 `./scripts/docs-check` 通过（252 份受维护 Markdown 文档、75 条必需路由）。
   - 对照生产代码再次核实本轮新增机制：
     - **容器跨 UID 初始化与 CI 真实载体（`D3.2` / `G2` / `Runbook`）**：核对 `Dockerfile:80, 96-98, 115` 与 `.github/workflows/docker-im.yml:7-21, 111-235` 并实测本机宿主环境（`docker` / `podman` / `orbctl` 确均未安装）。`seed-data/`（`ustar` `uid=1000/gid=1000`、`0o700`/`0o600`）只读挂载进同镜像一次性 `crewden-im-init`（`user: "0:0"`）幂等拷贝至命名卷 `crewden-data:/data` 并 `chown -R 1000:1000 /data && chmod 600 ...`，在云服务器 `root`、NAS 非 `1000` 普通 UID 与 Rootless Docker 下均可无 `EACCES` 启动且避免宿主机网络文件系统（SMB/NFS）上的 SQLite WAL 锁故障；同时因本单元修改 `apps/im-server/**` 与 `.github/workflows/docker-im.yml`，PR 会自动触发 `ubuntu-24.04` 真实 Docker 容器跨 UID `docker compose up -d` 门禁。
     - **记忆 Git 预初始化（`D2.1` / `D2.3`）**：核对 `packages/dsh-integration/src/knowledge/memory-documents.ts:129-188`——在调用团队 IM 创建助手前于 `<ownerRoot>/agents/<target_agent_id>/memory/` 写入快照、生成 `_index.md` 并完成 `git init && git add -A && git commit`，团队节点随后执行 `MemoryDocuments.open()` 时检测到 `memory/.git/HEAD` 已存在（第 151 行），直接以干净 Git 工作树（`gitChanges() == []`、`repositoryIssues() == []`）挂载，且创建失败时由 `cleanup-solo-agent-clone` 回滚清理，逻辑严密闭合。
     - **守护进程串行模型导入与全分区同步（`D2.2`）**：核对 `apps/node/src/configuration.ts:423-443`、`apps/node/src/main.ts:309-322` 与 `apps/node/src/runtime-partitions.ts:173-179, 318-329`——在线走 `LocalNodeBridge` `importModels` 进入 `configuration.persistModels` 队列，先从 `'ordinary'` 读取 `model.setup.snapshot` 保留全部既有无前缀 `records`，对免密钥回环服务写入 `{ kind: 'api-key', key: 'nano-local-proxy' }` 并移除 `apiKeyEnv`，向 `'ordinary'` 与活跃 `'personal:*'`（`<dsh_home>/pa/<base64url>`）同步并产出 `provider_name_map` / `model_name_map`，完全消除了跨进程覆盖与凭据误删风险。
     - **上游契约路径核对（`D2.3` / `接口与数据流`）**：对照 `packages/product-contracts/src/im-control-http.ts:58`、`im-http-routes.ts:40` 与 `apps/im-server/src/configuration-input.ts:47-96` 发现一处新增路由与负载契约失配（`R2-W1`）：方案将补写 `heartbeat` 的上游路由写成了不存在的 `PATCH /im/v1/agents/:agent_id`（真实路由为全量配置更新 `PATCH /im/v1/agents/:agent_id/config`），并将 HTTP 明确 `422` 拒绝的 `knowledge` 文件级配置混入该步描述。

### Historical Issues Closure

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted`：`seed-data/`（`0o600`）+ `crewden-im-init`（`user: "0:0"`）命名卷 `crewden-data:/data` 初始化 + `.github/workflows/docker-im.yml` Step 8 真实 Linux Docker 跨 UID `docker compose up -d` 门禁 | 核实 `Dockerfile:80, 96-98`、`.github/workflows/docker-im.yml:7-21` 触发路径及本机无容器守护进程事实；任意解压 UID 下 `0o600` 私密性与 `USER node`（`1000:1000`）读写权限及真实容器载体门禁全部闭合 | `closed` |
| `R1-C2` | `accepted`：修正为 `<ownerRoot>/agents/<id>/memory/` 与 `_index.md`，保留 `knowledge/proactivity-policy.md`、排除 `knowledge/proactivity-signals.md` 与空种子态，并在 `createAgent` 前预建干净 `.git` commit | 核实 `memory-documents.ts:116, 151-179, 350-378`：预建 `.git/HEAD` 后 `MemoryDocuments.open()` 直接无脏状态接管，`cleanup-solo-agent-clone` 覆盖异常清理 | `closed` |
| `R1-C3` | `accepted`：在线经 `LocalNodeBridge` `importModels` 入队 `configuration.persistModels`，基于 `model.setup.snapshot` 全量合并无前缀 `records`、补齐回环 `nano-local-proxy`、同步 `'ordinary'` + `'personal:*'` 并输出 `model_name_map` | 核实 `configuration.ts:423-443`、`main.ts:309-322`、`runtime-partitions.ts:318-329` 与 `apps/node/src/model-setup.ts:350-359`：并发队列、凭据保留、免密钥回环热加载与自定义 `nano-<uuid>` 重映射全部闭合 | `closed` |
| `R1-C4` | `accepted`：对齐 `company_initialization(singleton, admin_id, active_ids)` 与真实临时表名，收口 `spec.md`/delta-spec/`README-MIGRATE.txt` 中迁移后原节点离线与跨空间导入指引 | 核实 `apps/im-server/src/schema.sql:117, 402-406, 439`、`identity.ts:1128-1150, 2675-2685` 与 `work-sync.ts:96-106`：SQL 表列完全匹配，用户指引真实可兑现 | `closed` |
| `R1-W1` | `accepted`：新增 `solo_runtime_im_origin()` 解耦前台模式，后台启动不刷前台 WebView，后台运行保持 `tailscale serve`，热切回同步端口并补检 `solo-local/.desktop-active.json` | 核实 `design.md:74, 77-80` 与 `local_im.rs`、`host_server.rs` 对应入口，后台 Solo 串绑与断连隐患已消除 | `closed` |
| `R1-W2` | `accepted`：补齐 `skills_selection_mode`、`model_fallbacks`、`ROLE.md <= 2000`、同机 `worker_runtimes`、`heartbeat` 补写与 `desktopUpstreamHttp` 注册 | 前 5 项均已闭合；唯独新增的 `heartbeat`/`knowledge` 补写上游路由路径（误写为 `PATCH /im/v1/agents/:agent_id`）及全量请求体/文件级字段边界存在偏差，转入 `R2-W1` 跟踪收口 | `still-open`（收敛为 `R2-W1`） |
| `R1-W3` | `accepted`：`workspaces_initialized` 一次性回填、基于 `.desktop-active.json` + `config.yaml` `node.user_id` 停机、`HistoryStore::forget_origin`、按 `storage_key` 细粒度锁与退避槽位 | 核实 `design.md:74-75, 82-86` 与 `config.rs`、`local_node.rs`、`read_history.rs`、`lib.rs`，防复活、无会话节点回收与并发锁隔离均已闭合 | `closed` |
| `R1-W4` | `accepted`：修正 `src/IM/frontend/src/app/shell/app-shell.tsx`、接入全屏页 `DesktopServerBar` 逃生切换、引导 Step 1 状态刷新、Docker `public_url` 必填及 `nanoassistant-docs/SKILL.md` 路由表同步 | 核实 `app-shell.tsx`、`desktop-server-bar.tsx`、`onboarding-page.tsx` 与 `nanoassistant-docs/SKILL.md:21-30`，全部闭合 | `closed` |

### Issues

#### `R2-W1` [WARNING] `D2.3` 与 `接口与数据流` 中补写 `heartbeat` 的上游路由误写为不存在的 `PATCH /im/v1/agents/:agent_id`（真实契约为全量配置更新 `PATCH /im/v1/agents/:agent_id/config`），且将 HTTP 禁止的 `knowledge` 文件级字段混入该步表述

- **位置**：
  - `design.md`：`可复用能力`（第 42 行）、`架构总览`（第 64 行）、`D2.3`（第 111、122 行）、`接口与数据流`（第 168 行）
  - 生产代码依据：`packages/product-contracts/src/im-control-http.ts`（第 28、58 行 `controlHttp.configure`）、`packages/product-contracts/src/im-http-routes.ts`（第 40 行）、`packages/product-contracts/src/desktop-http.ts`（第 160–175 行 `desktopUpstreamHttp`）、`apps/im-server/src/configuration-input.ts`（第 28–33、47–96 行，尤其第 51、53 行）
- **证据**：
  1. **路由路径不存在**：`design.md` 第 42、111、168 行均将更新助手配置的上游路由写为 `PATCH /im/v1/agents/:agent_id`（并在 `desktopUpstreamHttp` 登记 `updateAgent: PATCH /im/v1/agents/:agent_id`）。核对 `packages/product-contracts/src/im-control-http.ts:58`（`configure: imJsonOperation('${agent}/config', 'PATCH', profile, updateProfile)`）与 `im-http-routes.ts:40` 可知，`apps/im-server` 并无 `PATCH /im/v1/agents/:agent_id` 路由，唯一合法的路由为 **`PATCH /im/v1/agents/:agent_id/config`**（在 `desktop-http.ts` 中应直接引用 `upstream(controlHttp.configure.route.url, controlHttp.configure.route.method)` 与 `upstream(controlHttp.create.route.url, controlHttp.create.route.method)`）。按当前文档路径实现会导致运行期 `404` 及 `pnpm inventory:contracts` 上游契约对账失败。
  2. **请求体为完整候选配置而非局部单字段 patch**：`parseConfigurationInput(value, false)`（`apps/im-server/src/configuration-input.ts:53, 79-96`）与前端既有调用（`remote-access-page.tsx:193-209`）均要求 `PATCH /im/v1/agents/:agent_id/config` 携带完整 `UpdateConfigurationInput`（含 `profile_version`、`display_name`、`description`、`features`、`skills`、`skills_selection_mode: "explicit_denylist"`、`tool_allowlist`、`collaboration_scope`、`default_model`、`model_fallbacks`、`reasoning_effort`、`approval_mode`、`worker_policy` 及 `heartbeat`）；若仅传 `{ profile_version, heartbeat }`，既会因缺 `display_name` 触发 `422`，也会把省略的可选配置字段重置。
  3. **`knowledge` 为节点本地 `config.yaml` 专属字段，HTTP 严禁传入**：`design.md:122` 在 `PATCH_AGENT` 同一句括号内写“（若源助手使用了显式非默认 `knowledge` 本地配置亦同步对齐）”；而 `configuration-input.ts:51` 明文规定 `if (['knowledge', 'memoryMode', 'memory_mode', 'legacyMemory', 'dreaming'].some(key => key in p)) fail(422, 'Memory mode and maintenance budgets are file-only settings')`。若下游实现误将 `knowledge` 放进 HTTP 请求体将直接触发 `422`（非默认 `knowledge` 只能在创建落盘后由本地 `apps/node` 侧对齐 `<team-hash>/config.yaml`，不经由团队 IM HTTP 接口）。
- **未修后果**：下游按 `design.md` 契约章节登记并调用 `PATCH /im/v1/agents/:agent_id` 时将直接遭遇 `pnpm inventory:contracts` 失败或运行期 `404` / `422` / 配置字段被意外重置。
- **修订方向**：将 `design.md` 第 42、111、122、168 行的上游更新路由统一修正为 `controlHttp.configure`（`PATCH /im/v1/agents/:agent_id/config`），注明补写 `heartbeat` 时连同刚创建的完整候选字段 + `profile_version` 一并提交，并将非默认 `knowledge` 的对齐明确划归本机 `apps/node` 本地配置同步（严禁放入 `/im/v1/*` HTTP 请求体）。

### Recommendations

- **`R2-R1` `docker-compose.yml` 中 `crewden-im-init` 显式覆盖镜像 `entrypoint`**：由于官方镜像 `Dockerfile:115` 定义了 `ENTRYPOINT ["node", "/app/apps/im-server/lib/main.js"]`，生成 `docker-compose.yml` 中的同镜像初始化服务 `crewden-im-init` 时请显式声明 `entrypoint: ["/bin/sh", "-ec"]`（而非仅写 `command:`），防止 Shell 脚本被当作 `apps/im-server/lib/main.js` 的 CLI 参数传入。


### Author Resolutions

- **`R2-W1`**：`accepted`。已修订 `design.md`（`Changelog`、`可复用能力`、`架构总览`、`D2.3`、`接口与数据流`）：
  1) 将补写 `heartbeat` 调度的上游路由与生成常量统一修正为真实契约 **`PATCH /im/v1/agents/:agent_id/config`**（在 `desktopUpstreamHttp` 中直接引用 `controlHttp.create` 与 `controlHttp.configure`）；
  2) 明确 `PATCH /im/v1/agents/:agent_id/config` 必须携带含 `profile_version`、刚创建的完整 `UpdateConfigurationInput` 字段与 `heartbeat` 的全量负载；
  3) 明确文件级 `knowledge` 配置严禁放入任何 `/im/v1/*` HTTP 请求体，非默认 `knowledge` 仅由本机 `local-admin finalize-solo-agent-clone`（或守护进程本地队列）在本地 `<team-hash>/config.yaml` 同步。
- **`R2-R1`**：`accepted`。已在 `design.md` `D3.2` 明确为同镜像初始化服务 `crewden-im-init` 显式声明 `entrypoint: ["/bin/sh", "-ec"]`，覆盖官方 `Dockerfile` 默认的 `ENTRYPOINT ["node", "/app/apps/im-server/lib/main.js"]`。


---

## Round 3

- **reviewer**: independent Gate 2 design reviewer (`subagent:79290c74-5c7a-40d7-85a2-e7c4165772f5`)
- **target**: `docs/changes/feat-930-desktop-multiworkspace-bridge-and-docker-export/{design.md,design-review.md}` @ `1ad724a14afd02e900b13583938a4efcdd30f2e7`（对比 `a06deb38a741e21621e81100a1168c05e8fca04e..1ad724a14afd02e900b13583938a4efcdd30f2e7`）
- **review_mode**: `closure`
- **mode_reason**: 本轮 diff 仅针对 Round 2 唯一剩余问题 `R2-W1`（及 `R1-W2` 残余项）与可选建议 `R2-R1` 做局部契约消歧，无新增需求、架构边界或 Milestone 变化；采用 `closure` 核实历史问题闭环证据
- **started_at**: `2026-12-11T05:20:12+09:00`
- **completed_at**: `2026-12-11T05:21:00+09:00`
- **duration**: `48s`

### Verdict

**Approved** — `0 CRITICAL, 0 WARNING`

### Coverage & Evidence

- 已核对 `git diff a06deb38a741e21621e81100a1168c05e8fca04e..1ad724a14afd02e900b13583938a4efcdd30f2e7` 中 `design.md`（第 8–10、41、63、110、121、148、167、171 行）与 `design-review.md`（第 267–273 行），并实跑 `./scripts/docs-check` 通过（252 份受维护 Markdown 文档、75 条必需路由）。
- 同时核实建议 `R2-R1` 已在 `design.md:148` 采纳落地（`crewden-im-init` 显式声明 `entrypoint: ["/bin/sh", "-ec"]` 覆盖 `Dockerfile:115` 的 `ENTRYPOINT ["node", "/app/apps/im-server/lib/main.js"]`）；未受影响部分沿用 Round 1（`full`）与 Round 2（`delta`）已核实通过的证据。

### Historical Issues Closure

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R2-W1`（含 `R1-W2` 残余项） | `accepted`：将补写 `heartbeat` 的上游路由修正为 `controlHttp.configure`（`PATCH /im/v1/agents/:agent_id/config`）并携带完整 `UpdateConfigurationInput` + `profile_version` + `heartbeat`，明确禁止任何 `/im/v1/*` 请求体携带 `knowledge`/`memoryMode`/`dreaming`（非默认 `knowledge` 仅经本机 `apps/node` 本地配置队列同步 `<team-hash>/config.yaml`） | 核对 `design.md:41, 63, 110, 121, 167, 171` 与 `packages/product-contracts/src/im-control-http.ts:58-59`、`im-http-routes.ts:40`、`apps/im-server/src/configuration-input.ts:47-96`：上游路由路径、生成常量、全量请求体与文件级字段隔离均 100% 契合真实代码契约 | `closed` |

### Issues

无。

### Recommendations

无。
