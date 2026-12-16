# bugfix-994: 助手设置换模型失败、本地目录检视超时与刷新失败常驻

## Relations

- Related: feat-645-capability-dependencies, refactor-682-agent-catalog-lifecycle, perf-832-agent-creation, bugfix-969-first-agent-catalog, bugfix-975-inspection-reuse, feat-989-unified-agent-status

## 原始报告

用户主报告（对话 `f543644d-6fca-44a2-b577-54882c33ad53`）：

> 换不了模型

附图：`media_1797406250914_637ea8e4.jpg`（Crewden 桌面端，助手「禅」`nano-manager` · `macbook-air` · 在线；「模型与推理」将默认模型从 `codexOAuth:gpt-6.2-sol` 改为 `codexOAuth:gpt-6.3-astra · anthropic`，点击「保存修改」后底部保存栏出现红字：`暂时无法确认助手正在使用哪些功能。修改未保存，请稍后再试。`）。

关联报告（对话 `6458c30a-e064-4818-aeaf-32cfb00fe692`）：

> 为啥一直显示刷新失败
>
> 6458c30a-e064-4818-aeaf-32cfb00fe692 跟这个是不是有关系？一并研究
>
> 而且这个更诡异，测试的端到端环境都在本地，怎么会这么慢

附图：`media_1797407790662_11425233.jpg`（本地隔离 E2E 栈，助手「E2E Global Agent」已停用 · 设备在线；设置页顶部持续显示黄色横条：`刷新失败 上次确认 2026/12/16 16:05:46`）。

## 澄清记录

- Q1（用户）：从产品角度最合理应该怎么设计
  A（Agent 建议）：按变更影响面分层校验（改什么只校什么）；将编辑页目录刷新与保存关键路径解耦；报错诚实对症，不拿业务「功能占用」文案替技术超时背锅；高频换模型不被能力目录刷新失败连坐。
  用户回复：「改吧」
- Q2（用户）：6458c30a-e064-4818-aeaf-32cfb00fe692 跟这个是不是有关系？一并研究 / 而且这个更诡异，测试的端到端环境都在本地，怎么会这么慢
  A（Agent 核实）：两者同源，均由 `ConfigurationInspector` 7 秒硬超时（`catalog_timeout`）引起；本地慢源于每次检视冷启动一次性 Node + DSH + Cordis 子进程加载 ~1,612 个模块、现有助手无加载进度预算、预热进程 `spare` 命中率为 0%，以及 `knowledge.changed` 引发全节点缓存雪崩和后台双进程风暴。
- Q3（用户）：做了这些就完全根治了吗
  A（Agent 确认完整范围）：补齐三个深层病灶——止住 `knowledge.changed` 缓存雪崩与后台 `preview`+`spare` 风暴、放开无 `.env`/无自定义插件工作区的 `spare` 预热复用、解耦目录刷新失败与基本资料/模型编辑保存的锁死，并明确保留「真实第三方自定义插件或 `.env` 工作区首次仍独立冷启」的安全隔离边界。
  用户回复：「立项吧」

## 现象与复现

### 现象 1：在线节点上仅修改默认模型无法保存，且提示误导

- **环境**：macOS（`macbook-air`）运行 Crewden Desktop 节点与 DSH 运行时，本机同时运行多组并发构建/测试/模拟器导致 CPU 负载偏高（实测 `uptime` load average 约 294 / 360 / 291）。
- **步骤**：打开在线助手「禅」（`nano-manager`）设置页 → 「模型与推理」切换默认模型（未改动任何 Feature、工具白名单、Skill 选择、工作区或插件）→ 点击「保存修改」。
- **期望**：毫秒级或秒级完成模型合法性校验并保存成功，不受工具/Skill 扫描或机器短暂 CPU 波动阻塞。
- **实际**：约 7 秒后保存失败，底部出现红字「暂时无法确认助手正在使用哪些功能。修改未保存，请稍后再试。」（HTTP 503 `capability_usage_unavailable`）。本机 `~/.nanoassistant/connections/bf4c20a43cff4202/gateway.log` 第 34538–34542 行记录该次保存实际耗时 7,239 ms（`catalog.built` 3,607 ms + 进程冷启与销毁 3,592 ms），在 7,002 ms 处命中 `catalog_timeout`（`timeout_reason: "worker_limit"`）。

### 现象 2：本地端到端环境打开设置页偶发超时，且「刷新失败」横条常驻并锁死保存

- **环境**：全本地回环 E2E 隔离栈（无公网、无真实 LLM 调用），本机伴随 Xcode/前端并发构建。
- **步骤**：打开已有助手「E2E Global Agent」设置页。
- **期望**：本地标准工作区目录读取在亚秒级或稳定有界时间内完成；若偶发短暂超时，应明确提示超时并在负载回落后可自动恢复，且不影响查看或修改基本资料与模型。
- **实际**：`ConfigurationInspector` 冷启动超时（504 `catalog_timeout`），IM 返回 `last_known + error: timeout` 且 `ready: false`。前端顶部持续挂着黄色「刷新失败」横条不自动重试，同时整页因 `ready: false` 进入只读/禁止保存态，连改名字、换模型都被阻断。

## 影响范围

- **受影响用户与平台**：所有使用 Web、Desktop（macOS / Windows）、iOS 管理助手设置的用户，以及运行 Node 节点（macOS / Linux / Windows，尤其 macOS 重负载开发机与本地 E2E 环境）的助手。
- **严重程度**：**高（核心可用性阻塞）**——用户在节点完全在线的情况下无法给助手切换模型或修改基础资料；本地 E2E 与真实使用均反复出现 7s 超时与常驻「刷新失败」黄条。
- **数据完整性**：无数据损坏，未保存草稿被保留；但失败状态与误导文案导致用户误判为助手正在执行不可中断任务或能力服务异常。

## 根因分析（RCA）

本次故障并非单一代码笔误，而是 **5 个结构性问题在同一条配置读写链路上叠加放大** 的结果：

1. **写路径无条件触发全量冷启 catalog 检视（违背 `feat-645` 原始隔离原则）**
   - `feat-645-capability-dependencies` 设计明确要求「关闭保护不能扩成『Agent 一忙任何设置都不可改』」「普通模型/显示配置不建立这些 hold」。
   - 但在实际实现（`packages/dsh-integration/src/index.ts:1026-1031`，由 `ce77ecb557` 引入、`caa1985ebe` 延续）中，`configuration.prepare` 对**任何**保存请求（哪怕只改默认模型、推理强度或名字）都无条件调用 `preview(..., catalogOnly=true)`，新起一次性 DSH 子进程完整执行 `ctx.agents.create`、扫描全部工具与 103 个 Skill、枚举 workflows 并遍历全部 provider/model 计算 `model_reasoning`，最后只取出 `tools`/`skills` 名称列表。
2. **节点捕获所有 `prepare` 异常并吞为 `capability_usage_unavailable`**
   - `apps/node/src/main.ts:1733-1739`（由 `ffcc243aa3` 引入）的 `catch (error)` 在非新建路径下既不记录错误日志，也不区分错误类型，直接将 `catalog_timeout`、`catalog_busy`、`catalog_cancelled` 等任何底层异常全部映射为 `{ ready: false, error_code: 'capability_usage_unavailable' }`。
   - `apps/im-server/src/control.ts` 的 `safeRejections` 也未收录 `catalog_timeout`，导致节点超时无法诚实透传到客户端。
3. **现有助手检视无模块加载进度预算，且预热进程 `spare` 命中率为 0%**
   - `refactor-682` 为隔离临时 Session 写入与未知插件风险，引入一次性子进程 `ConfigurationInspector`。实测本机 `gateway.log` 816 次完整样本：空闲时总耗时 1.5s–2.2s（其中冷启 + 初始化 + 销毁占 1.1s–1.7s，约 70%），CPU 繁忙时冷启飙升至 2.7s–5.6s、`catalog.built` 升至 2.0s–3.6s，总计 5.0s–7.2s。
   - `bugfix-969`（`6fa854105`）仅为 `nodeCatalog = true`（首次新建助手的节点目录）引入了基于真实模块加载进度的 `startupMs = 20_000` 预算；现有助手设置读取与保存校验仍保持 `startupMs = 0, workerMs = 7_000`，将 ~1,612 个模块的冷加载与扫描挤在同一 7 秒硬上限内。
   - 同时，`perf-832` 引入的 `spare` 预热机制在 `configuration-inspector.ts:79-91, 178` 仅允许 `freshDefaultWorkspace && readdir(cwd).length === 0` 领用。实测本机 `gateway.log` 全部 881 次 `inspection.start` 中：`spare.ready` 预热 300 次，`prewarmed: true` 命中 **0 次**；标准无 `.env`/无自定义插件的现有助手和 E2E 工作区全部被迫冷启。
4. **`knowledge.changed` 引发全节点目录缓存雪崩与后台双进程风暴**
   - `apps/node/src/main.ts:1916` 将 `knowledge.changed`（记忆整理/复盘等与能力目录无关的事件）与 `configuration.catalog.changed` 等同处理，直接调用 `publishCatalogChange()`：`inspector.invalidate()` 立刻中止所有在途检视并销毁 `spare`，随后向 IM 发送 `node.capabilities.changed`。
   - `apps/im-server/src/gateway.ts:720-731` 收到后清除整个节点所有 Agent 的 5 分钟缓存，并无条件在后台调用 `readNodeCreationCapabilities`（触发一次 `agent_id: 'preview'` 冷启检视），结束后 `CapabilityRequests.catalog:81` 又触发 `inspector.prewarm()`（再起一个 `spare`）。本机日志中因此产生 340 次无人请求的后台 `preview` 检视和 300 次无效 `spare`，持续消耗 CPU、抢占 `maxWorkers = 2` 槽位并打断用户的正常设置与保存。
5. **前端将「能力目录就绪」与「整页可编辑/可保存」强耦合，且超时横条无自愈**
   - `apps/im-server/src/control-routes.ts:510` 以 `ready: !!live && !activeOperation(profile)` 表示整页就绪；Web 端 `use-agent-settings-state.ts` 与 `agent-detail-page.tsx:1298`（及 iOS 同类逻辑）据此在能力目录超时时把整页连同基本资料、默认模型、推理强度一并锁死为只读/不可保存。
   - 收到 `last_known + error: timeout` 后，前端统一显示笼统的「刷新失败」且不做有限退避重试，导致偶发超时后横条永久滞留。

### 必须保留的既有不变量

- **不把未知插件或临时预览写回聊天主进程**：含真实第三方插件或项目 `.env` 的工作区仍须在隔离临时检查进程中执行，`refactor-682` 的进程边界与孤儿租约回收不变。
- **能力依赖与关闭占用保护不降级**：凡实际新增、修改或撤销 Feature / 工具白名单 / Skill / 工作区 / 插件 / 记忆模式 / 执行架构 / 主运行引擎的保存，仍须经过真实候选能力校验与动态占用保护（`capability_in_use` / `invalid_capability_dependencies` / `capability_unavailable`），不得拿陈旧缓存扩大工具或 Skill 权限。
- **真正卡死的进程仍有界中止**：模块加载无进展或插件挂死仍受 7 秒无进展上限与绝对超时保护，不得无限挂起。
- **模型与推理强度合法性仍在节点侧权威校验**：跳过 catalog 检视的轻量保存依然须由节点权威校验模型存在性与推理强度兼容性，非法参数明确拒绝。

## 修复方向

在一个 Full bugfix unit 内从根源系统性修复整条「配置目录读取—预热复用—失效广播—保存校验—客户端状态与报错」链路：

1. **止住无关失效与后台进程风暴**：拆分记忆知识变化与真实能力目录变化，不再由普通记忆更新触发全节点 catalog 失效；IM 收到能力变更通知时只按范围失效缓存，改为按需懒加载，取消每次变更都在后台自动拉起 `preview` + `spare` 双进程的行为。
2. **消除标准工作区 70% 冷启开销并防止重负载误杀**：将 `spare` 预热复用条件收敛为真正需要原生启动 `cwd` 的安全边界（不含 `.env` 且无自定义工作区插件的目录即可领用，含现有助手与本地 E2E 工作区）；对确实需要冷启的工作区统一启用 `bugfix-969` 同款基于真实模块加载进度的启动预算（停滞 7s 必杀，持续加载上限 20s，加载完再享独立 7s 执行预算）。
3. **写路径按变更范围短路并精简能力校验**：对已有 Agent，未涉及能力与环境字段的轻量保存（模型、备用模型、推理强度、名字、签名、人设、协作可见范围等）跳过冷启 `preview()` 直接校验并生效；确实需要能力校验时走精简目录检查，不顺带计算全量 `model_reasoning` 与 `workflows`。
4. **前后端解耦与诚实对症体验（五端对齐）**：
   - 节点/IM/Web（Desktop 共享）/iOS 明确区分「检视超时（`catalog_timeout`）」与「无法确认功能占用（`capability_usage_unavailable`）」，节点记录真实失败日志；
   - 节点在线且无在途配置操作时，能力目录刷新失败/超时仅保护依赖最新目录的「能力」区块修改，不阻断「基本资料」「模型与推理」「协作与权限」等轻量配置的编辑与保存；
   - 设置页收到能力目录超时降级时，清晰区分超时原因并执行有限次退避静默自愈（成功后自动消除提示，不制造重试风暴）。

## 验收标准

### Requirement: 轻量设置变更不受能力目录检视阻塞

#### Scenario: 仅切换模型或修改基础资料在节点繁忙或目录检视受限时仍可快速保存
- **GIVEN** 节点在线且助手已存在，用户仅修改默认模型、备用模型、推理强度、名字、签名、人设说明或协作范围，未改动 Feature、工具白名单、Skill 选择、工作区、插件、记忆模式、执行架构或主运行引擎
- **WHEN** 用户提交「保存修改」，即使此时能力目录检视处于慢启动/高负载或刚发生目录超时
- **THEN** 节点不启动临时能力检视子进程，直接校验模型与参数合法性并快速保存生效
- **AND** 若所选模型或推理强度在节点上非法，节点明确拒绝并保留草稿，不静默回退或污染既有配置

#### Scenario: 实际修改能力或工作区时仍执行真实能力依赖与占用保护
- **GIVEN** 节点在线且助手已存在
- **WHEN** 用户关闭正在被活跃定时任务或工具调用占用的能力，或开启缺失必需资源的能力，或切换工作区/插件
- **THEN** 节点仍执行真实候选校验与动态占用保护，正确返回对应的占用或依赖拒绝（如 `capability_in_use`、`invalid_capability_dependencies`、`capability_unavailable`），不因陈旧缓存放行越权或非法配置

### Requirement: 诚实区分检视超时与能力占用不可确认

#### Scenario: 能力保存校验超时时显示超时原因而非「无法确认正在使用哪些功能」
- **GIVEN** 用户修改了需要能力目录检视的配置项，且节点侧检视超过时限
- **WHEN** 保存失败返回到 Web、Desktop 或 iOS 客户端
- **THEN** 客户端展示节点响应超时相关的明确提示并保留全部草稿，不再错误提示「暂时无法确认助手正在使用哪些功能」
- **AND** 仅当系统确实查询能力运行占用状态且该查询不可用时，才返回并展示能力占用不可确认提示

### Requirement: 本地目录读取避免无效风暴、加速标准工作区并防止慢加载误杀

#### Scenario: 普通记忆更新不引发全节点目录失效与后台检视风暴
- **GIVEN** 节点在线且已有缓存的助手能力目录
- **WHEN** 节点上发生普通记忆/知识整理更新（未改变 Skill 文件、插件或模型配置）
- **THEN** 节点不中断正在进行的配置检视，不触发全节点目录缓存清空，也不在后台自动启动无人请求的 `preview` 与 `spare` 进程

#### Scenario: 本地标准工作区与重负载冷启动均可稳定完成能力目录读取
- **GIVEN** 现有助手使用不含项目 `.env` 与自定义工作区插件的标准工作区（含本地 E2E 环境），或使用含自定义扩展的工作区且本机处于高 CPU 负载
- **WHEN** 用户打开助手设置页刷新能力目录，或提交涉及能力的配置保存
- **THEN** 标准工作区可复用预热检查进程显著缩短响应时间；需原生冷启动的工作区在模块持续加载期间不被 7 秒总预算误杀，而真正无进展卡死时仍在 7 秒内有界中止并释放资源

### Requirement: 能力目录刷新失败不锁死轻量设置且支持超时自动恢复

#### Scenario: 目录超时降级后仍可编辑保存模型且顶部提示可自愈
- **GIVEN** 节点在线、无进行中的配置变更，打开设置页时能力目录刷新超时并返回上次确认快照
- **WHEN** 用户查看设置页并在不改动能力开关的前提下修改默认模型或基础资料
- **THEN** 页面提示明确区分「目录刷新超时（当前显示上次确认结果）」，「基本资料」「模型与推理」等轻量设置保持可编辑且可正常保存，仅依赖实时目录的能力修改受保护
- **AND** 前端在超时后自动执行有限次退避静默重拉（不形成重试风暴），一旦刷新成功即自动消除顶部异常横条并恢复完整能力编辑；节点真正离线或存在未决配置操作时仍保持整页只读保护
