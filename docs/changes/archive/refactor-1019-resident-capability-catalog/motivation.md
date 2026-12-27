# refactor-1019: 常驻只读能力目录（移除能力页冷启动子进程与预热包袱）

## Relations

- Related: refactor-682-agent-catalog-lifecycle, perf-832-agent-creation, bugfix-969-first-agent-catalog, bugfix-975-inspection-reuse, bugfix-994-settings-catalog-save-isolation

## 原始诉求

> 每次进到Agent的设置页面里面的能力的那个页面，就会很卡顿。是不是因为它需要在本地又起一个进程，又要去干什么之类的？你帮我分析一下。
>
> 那肯定是这个冷启动的问题啊。什么时候会冷启动？什么时候会不冷启动？我觉得要开一个进程，这个事情是不对的。很奇怪的，哪个成熟的商业产品会这样呢？
>
> 好，现在就立项。推倒历史包袱。有什么需要决策的关键点吗？
>
> 这个我也不知道怎么决策，我想要的就是现有的这些能力都在。但是性能变得很好。

## 澄清记录

- 用户明确目标：**现有全部能力与保护机制一个都不降级**（包括内置/插件工具、Skill 发现、Feature 依赖与关闭占用保护、Prompt 预览精确度、未知第三方代码插件的安全隔离边界、停用助手可读等），同时彻底推倒“每次打开能力页/读能力目录就要在本地冷起一次性 DSH 子进程”的历史包袱，让体验达到成熟商业产品的流畅水准。
- 由 Agent 依据产品与工程不变量收敛技术取舍：将现有助手能力读取、新建助手标准能力读取、以及能力变更保存校验全面改为常驻内存/轻量磁盘零子进程读取，删除 `spare` 预热机制；仅在显式点击「预览 System Prompt」及新建助手显式指向含未加载第三方代码插件目录时按需隔离，且不让进程清理阻塞结果返回；同步将外部 CLI 登录态探针改为后台异步刷新（SWR），避免同链路残余子进程阻塞。

## 现状痛点

### 实测基线（2026-12-18，`origin/develop` `0c078bafc`，全本地回环隔离栈）

在 macOS Air 本地回环隔离栈（`http://127.0.0.1:54534`，零公网延迟，测试期间 load average 约 `12.8`）下，通过真实浏览器点击与 `gateway.log` / `.im.log` 埋点实测：

| 场景 | 浏览器点击 → 能力页 Ready | 点「能力」Tab 后等待 | Node `inspection.done` | 耗时构成 |
|---|---:|---:|---:|---|
| 干净工作区 + 命中 `spare` 预热（`e2e-global`） | **2,232 ms** | 1,525 ms | 1,834 ms | 模块 3 ms + `initialize` 193 ms + `catalog.built` **1,405 ms** + 同步强杀清理 **225 ms** |
| 直接打开 `?view=abilities` + 命中 `spare`（`e2e`） | **1,970 ms** | — | 1,769 ms | 模块 2 ms + `initialize` 184 ms + `catalog.built` **1,382 ms** + 同步强杀清理 **193 ms** |
| 含 `.env.example` 工作区 / 未命中 `spare` 冷启（`e2e-peer`） | **3,929 ms** | 3,346 ms | 3,656 ms | 冷启加载 1,618 模块 **2,358 ms** + `initialize` 83 ms + `catalog.built` **1,005 ms** + 同步强杀清理 **202 ms** |
| 5 分钟内二次进入（命中 IM 缓存，`e2e-global`） | **729 ms** | **74 ms** | 0 ms | 零 Node RPC，证明前端切换本身不卡 |

### 结构性根因

1. **读能力目录绑死“一次性子进程 + 临时 Agent”**：`refactor-682` 为绕开 `ctx.agents.create` 遗留 `preview-*` Session 目录及坏插件卡死聊天主进程，将 `agent.capabilities.resolve`、`node.capabilities.resolve` 和 `configuration.prepare` 全部路由到 `ConfigurationInspector`，每次未命中 IM 5 分钟缓存就新建临时 `DSH_HOME`、冷启 Node + DSH + Cordis 子进程加载 ~1,618 个模块、创建临时 Agent、全量扫描工具/Skill/Workflow/模型推理、再 `SIGKILL` + `ps` 轮询 + `rm -rf`。
2. **`spare` 预热既脆弱又治标不治本**：仅限 macOS 且 120 秒空闲即销毁；工作区含任意 `.env` / `.env.*`（含 `.env.example`）或存在 `plugins.json` 即禁用；即便命中 `spare`，仍需执行 `initialize` + `ctx.agents.create` + 全量扫描（1.4s）和同步销毁（~200ms），且结束后立刻后台补起下一个 `spare` 进程继续消耗 CPU。
3. **清理同步阻塞响应**：`ConfigurationInspector.run` 在 `finally` 中 `await this.release(slot)`（含 150ms 固定延迟 + `SIGKILL` + `ps` 轮询 + `rm -rf`）完成后才向 IM 返回已算好的目录结果，平白增加 ~200ms 延迟。
4. **同链路存在其他同步子进程探针**：`workerModelCatalog.snapshot()` 在 60 秒 auth 缓存过期后会同步等待 `codex login status` / `claude auth status` / `agy login --status` 子进程结束，给能力与模型目录叠加额外冷启动延迟。

## 目标状态

1. **常规能力读取与保存校验彻底零子进程**：
   - 现有助手能力目录读取（`agent.capabilities.resolve`）、新建助手标准目录读取（`node.capabilities.resolve`）以及涉及能力变更的保存校验（`configuration.prepare`），在 macOS / Windows / Linux 全平台均不再拉起一次性 DSH 子进程、不创建 `preview-*` Session、不调用 `ctx.agents.create`。
   - 改为由常驻 DSH 运行时内存只读提供内置工具表、已注册插件工具与元数据、动态 MCP 工具、模型推理档位缓存与 workflow 目录，并结合轻量磁盘 `SKILL.md` / 插件清单扫描完成完整能力投影。
2. **彻底移除 `spare` 预热机制**：不再在节点启动或检视结束后后台空跑预热 DSH 进程，消除 120s 空闲销毁、`.env` 误杀与额外常驻内存/CPU 消耗。
3. **保留全部现有能力与安全隔离边界**：
   - 内置/插件工具、Skill 列表与来源分组、Feature 依赖及关闭占用保护、命令与 workflow、已停用或刚重启尚未聊过天的助手可读性全部保持与现有行为一致。
   - 仅在用户显式点击「预览 System Prompt」或新建助手显式选到包含未加载第三方自定义代码插件的已有目录时，按需触发隔离检查；且隔离进程拿到结果后即刻返回，进程终止与临时目录清理转入后台有序完成（仍受并发上限与孤儿租约保护）。
4. **外部 CLI 登录态刷新后台异步化（SWR）**：`workerModelCatalog.snapshot()` 在已有上次结果时直接返回并后台刷新过期探针，不再阻塞能力目录与模型目录响应。
5. **可量化性能目标**：在相同本地回环隔离栈与未命中 IM 缓存的条件下，无论工作区是否含 `.env*`、距上次访问多久、运行在何种操作系统，Node 侧能力目录解析 **< 300 ms**（标准路径目标 **< 150 ms**），浏览器从点击助手到能力页 Ready **< 800 ms**（较冷启基线 3,929 ms 提速 > 80%，较预热基线 2,232 ms 提速 > 65%）。

## 用户侧验收标准（不变性）

### Requirement: 常规能力读取与能力保存零子进程冷启动

#### Scenario: 未命中缓存且工作区含 .env 文件时打开能力页亚秒就绪
- **GIVEN** 节点在线且助手使用 DSH 主运行时，工作区包含 `.env` 或 `.env.example`，且 IM 能力缓存为空或已超过 5 分钟
- **WHEN** 用户在 Web、Desktop 或 iOS 打开助手设置并进入「能力」页
- **THEN** 节点不启动一次性 DSH 检视子进程，不创建临时 `preview-*` Session 目录
- **AND** 能力页在亚秒级解锁可编辑，展示完整的 Features、Tools、Skills、Models 与推理档位，结果与实际运行时一致

#### Scenario: 新建助手与修改能力保存校验走零子进程快速路径且保护不降级
- **GIVEN** 节点在线，用户打开新建助手页（标准目录），或在现有助手能力页开启/关闭 Feature、工具或 Skill 并提交保存
- **WHEN** 系统读取默认能力目录或执行保存校验
- **THEN** 节点不启动一次性 DSH 子进程即可完成目录读取与候选校验
- **AND** 关闭正在被活跃任务/定时任务占用的能力、或提交缺失依赖的配置时，仍准确返回 `capability_in_use` / `invalid_capability_dependencies` / `capability_unavailable` 拒绝，不扩大实际执行权限

### Requirement: 特殊状态助手与边缘隔离场景能力不降级

#### Scenario: 已停用或重启后尚无活跃对话的助手仍完整展示工具、技能与插件
- **GIVEN** 某 DSH 助手当前处于已停用状态，或节点刚重启后该助手尚未产生活跃聊天会话
- **WHEN** 用户进入该助手的「能力」页查看或调整配置
- **THEN** 若该助手为标准配置（含随包 `dsh-agent-context`）或已在常驻进程挂载了插件，页面在不启动临时进程、不自动激活助手的前提下，仍准确展示该助手的全部内置工具、已装插件工具、Skills 与 Features
- **AND** 若该已停用/未活跃助手装有尚未挂载的第三方自定义代码插件（或已停用 PA 的个人分区未运行），系统在不激活该助手、不向线上聊天主进程加载第三方插件的前提下按需走隔离检查，依然准确展示其完整工具、技能与插件

#### Scenario: 显式 Prompt 预览与未知自定义插件目录保留隔离精确性与主进程安全
- **GIVEN** 用户在设置页主动点击「预览系统提示词」，或在新建助手时显式指向一个包含未加载第三方自定义代码插件的已有目录
- **WHEN** 节点执行该次按需预览或未知插件探测
- **THEN** 系统仍在隔离进程中精确完成预览或插件探测，异常/卡死插件不会阻塞或拖垮在线聊天主进程
- **AND** 成功获取结果后尽快返回响应，不因进程终止和目录清理的固定等待拖慢结果呈现，且临时目录与进程组仍可完全回收、无孤儿残留

### Requirement: 外部 CLI 登录态探测不阻塞设置页读取

#### Scenario: 超过 60 秒后重进设置页不等待外部 CLI 子进程
- **GIVEN** 本机安装了 Codex / Claude Code / Antigravity 等外部 CLI，且距离上次登录态探测已超过 60 秒（已有历史探测快照）
- **WHEN** 用户打开助手设置页触发模型或能力目录读取
- **THEN** 节点立即返回最新已知的登录态快照并在后台异步刷新探针，不阻塞当前设置页响应；若后台探针发现登录态变化，再触发能力变更通知更新缓存

## 影响范围

- **核心模块**：`packages/dsh-integration`（常驻只读能力目录 RPC、零 Agent 的工具/Skill/推理查询、移除 `spare` 预热、按需隔离进程异步释放）、`apps/node`（`CapabilityRequests` 路由到常驻只读目录、模型推理缓存、`WorkerModelCatalogManager` SWR 异步 auth 探针、移除节点启动 `inspector.prewarm()`）、`packages/product-contracts`（如新增常驻只读目录 RPC 契约）。
- **IM 与客户端**：`apps/im-server`、`src/IM/frontend`（Web / Desktop 共享）与 `src/IM/ios` 现有协议与界面契约原则上保持不变（如仅需轻量状态对齐将在 `design.md` 的五端对齐矩阵中逐项声明）。
- **明确不做**：不修改 DSH 上游包或引入 private import（严格遵守 `AGENTS.md` 架构红线）；不弱化权限/占用保护；不在本 unit 重构前端取消勾选交互或 Skill 虚拟列表。

## 迁移与回滚策略

- 纯运行时读取与缓存架构重构，无数据库 schema 变更，无配置格式破坏，无需一次性部署迁移脚本。
- 保留原有隔离检视器（收缩为 Prompt 预览与未知自定义插件目录的按需兜底），回滚只需切回旧版本代码，不遗留不兼容的磁盘状态或 Session 文件；启动时仍保留对既有 `.configuration-inspections` 残留孤儿租约的清理能力。
