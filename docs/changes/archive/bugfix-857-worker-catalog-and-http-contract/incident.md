# bugfix-857: 后台执行引擎探测、模型缓存、纯选择交互与无参 POST 契约修复

## Relations

- Related: feat-845, feat-850, refactor-840

## 原始报告

用户原话（来自会话 `246a0fdc-717b-43e4-862f-c5c049917fc9`，附 4 张线上 Crewden 2.5.0 截图）：

> 两个问题：
> 1. 为啥node页看到的是可用，agent页看到的是未安装
> 2. node页为啥看到都是默认gpt 5.4，咋可能agy是gemini的模型啊

> 问题3:按刷新直接报错了

> 问题4: 这里让人手动填id，怎么可能呢，我们参考的T3 code是选择的啊

> 这几项你觉得应该怎么改
>
> 我就强调一点，3的问题简直离谱。我们不是最近才做了网络收发端的全面防护吗，收发格式必一致才对啊

> 新建bugfix unit吧。
> 彻底移除手填框，所有能用的模型都列表里了啊，手选不是列表里也用不了

用户对“是否在服务端为旧版客户端保留空 Content-Type 兼容解析器”的明确批注（原话）：

> 不用兼容，我们应该有一些更新属于强制升级吧，不升级不能用了。很多产品都是这样

**Agent 解读（供设计与验收对齐）**：
用户在真实 macOS 节点（`macbook-air`，运行 Crewden Desktop 2.5.0 + 公网 `https://im.nanoim.win`）配置 Global / PA 后台执行引擎时，连续撞上 4 个互相串成一条故障链的问题：Node 页与 Agent 页对同一个外部 CLI（`agy`）的可用状态互相矛盾；所有外部 CLI 都被写死为同一个错误默认模型 `gpt-5.4`；点击「刷新可用模型」在公网环境下直接报 `415 Unsupported Media Type` 导致无法恢复；当模型列表为空时，Agent 页退化成让用户手填模型 ID 的输入框，且白名单区域常驻手动输入模型 ID。本 unit 需彻底修通这条链路，取消 `optional-json` 的裸 POST 口子且不保留旧客户端服务端兼容兜底，同时彻底移除所有手填模型 ID 输入框。

## 澄清记录

- Q1: 对于服务端是否需要为存量旧版客户端保留空 `Content-Type` 的 Fastify 兼容解析器？
  A: 不保留兼容，直接按严格契约收口（用户原话：“不用兼容，我们应该有一些更新属于强制升级吧，不升级不能用了。很多产品都是这样”）。
- Q2: Agent 配置页的模型白名单自定义输入，是彻底移除还是折叠进高级入口？
  A: 彻底移除所有手填模型 ID 输入框，所有可用模型统一从实时探测列表中选择（用户原话：“彻底移除手填框，所有能用的模型都列表里了啊，手选不是列表里也用不了”）。

## 现象与复现

**环境**：macOS（MacBook Air，节点 `macbook-air`），Crewden Desktop 2.5.0，连接公网 IM 服务 `https://im.nanoim.win`（Cloudflare + `cloudflared` 隧道转发至 Fastify）。

| # | 操作与现象 | 期望行为 | 实测复现证据 |
|---|---|---|---|
| 1 | 同一台 `macbook-air` 上，Node 页本机卡片显示 Antigravity CLI（`agy`）为「可用」，但 Agent「禅」配置页的后台执行引擎列表显示其为「未安装」。 | Node 页与 Agent 页展示一致的真实执行可用状态；安装于常见用户目录（如 `~/.local/bin/agy`）的 CLI 能被节点进程发现并调度。 | 桌面进程 `PATH` 包含 `/Users/czj/.local/bin`，而运行中的 `launchd` Gateway 进程 `PATH` 仅含 `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`。 |
| 2 | Node 页展示 Codex、Claude Code、Antigravity 三个 CLI 的默认模型全部为 `gpt-5.4`。 | 各 CLI 展示自身实际探测到的默认模型与完整候选列表（本机绕过缓存实测：Codex 返回 `gpt-6.2-astra` 等 8 项，Claude 返回 `default` 等多项，Antigravity 返回 `gemini-4-neon` 等 8 项）。 | 本机 `~/.nanoassistant/worker-models-cache.json` 中三条记录在 2 毫秒内（`2026-12-01T16:21:45.326Z`–`.328Z`）写入，且全为单一模型 `gpt-5.4`。 |
| 3 | 在页面点击「刷新可用模型」直接报错 `415 Unsupported Media Type`，目录无法刷新。 | 点击刷新能正常触达在线节点并更新引擎与模型目录。 | 对公网 `https://im.nanoim.win/im/v1/nodes/macbook-air/workers/refresh` 发起无 body 裸 POST（即使显式加 `Content-Length: 0`）稳定返回 `HTTP 415 {"detail":"Unsupported Media Type"}`；同法测 `/im/v1/auth/ws-ticket` 与 `/im/v1/conversations/test/join` 同样 415；改发 `-H 'Content-Type: application/json' -d '{}'` 立即通过解析层进入鉴权并返回 `401`。本地直连 Fastify 传入 `Transfer-Encoding: chunked` 且无 `Content-Type` 的空 POST 100% 复现 `415 FST_ERR_CTP_INVALID_MEDIA_TYPE`。 |
| 4 | Agent 页展开外部引擎高级设置时，默认模型覆盖显示「留空以跟随引擎默认，或手动输入模型 ID」文本框，白名单区常驻「手动添加模型 ID（如 o4-mini）」输入框。 | 始终以选择器呈现可用模型（默认跟随引擎默认），拿不到模型目录时只展示清晰原因与刷新入口，不出现任何手填模型 ID 输入框。 | 源码 `src/IM/frontend/src/features/settings/agents/worker-policy-field.tsx` 在 `selectableDefaultOptions.length === 0` 时渲染 `<input type="text">`；白名单区无条件渲染手动添加模型 ID 输入框。 |

## 影响范围

- **受影响用户与平台**：所有使用公网 Cloudflare/`cloudflared` 部署并配置外部 CLI 后台引擎的用户；Web、Desktop（macOS / Windows）与 iOS 端凡触发 `optional-json` 且未发送 JSON body 的动作接口均受线上 415 影响（`im-http-routes.ts` 当前存在 12 条 `POST: 'optional-json'` 路由，其中 `workers/refresh`、渠道重连/重试、外部事件源 5 条操作、成员密码重置/邀请撤销等未发 JSON body）。
- **严重程度**：高。问题 1/2 导致目录失真与错误模型展示，问题 3 使线上恢复按钮和一批无参 POST 动作直接失效，问题 4 将后端故障暴露为无法使用的手填模型 ID 表单。
- **数据影响**：受单测写入污染的开发者本机存在 `~/.nanoassistant/worker-models-cache.json` 脏缓存（只影响模型探测快照缓存，不损坏业务消息或 Agent 配置）；生产其他用户无静默数据损坏，但缓存缺少过期/重启后台刷新会导致旧快照滞留。

## 根因分析（RCA）

### 原始设计意图与必须保住的不变量

- **`feat-845`（`59eb2b965`）与 `feat-850`（`390268873`）**：建立节点多 Worker 开放、零 Token 实时模型发现、本地快照缓存秒级读取与单飞刷新、以及 Agent 渐进披露式引擎与模型策略配置。
  - **必须保住的不变量**：常规能力读取保持零阻塞秒回（不因探测阻塞页面）；节点仍是 `worker-models-cache.json` 的唯一写入权威；派发常规任务默认省略模型参数以跟随引擎默认，避免误烧高价模型；越权或不可用引擎仍明确拒绝不静默降级；在线更新节点引擎开放范围与审批模型维持免重启热生效。
- **`refactor-840`（`01a3a6d8c` / `d450dcd4f`）**：统一跨边界 HTTP 契约，保证发端与收端在路由、方法、查询参数与请求体编码上受同一真源约束。
  - **必须保住的不变量**：全部客户端发端与服务端收端继续由 `packages/product-contracts` 单一真源生成并强校验，不引入绕过契约的临时直发或服务端宽松后门。

### 分项根因与引入点

1. **PATH 割裂与本机卡片数据源分裂（问题 1）**
   - **直接原因**：`apps/node/src/lifecycle.ts`（引入自 `58c1ff99e`）生成 macOS `launchd` plist 时将 `EnvironmentVariables.PATH` 硬编码为 `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`；`apps/node/src/local-admin.ts`（引入自 `c75e0415e`）的 `DEFAULT_SERVICE_PATH` 同样缺少 `~/.local/bin` 等常见用户级 CLI 安装目录。同时，`inspectConfiguredLocalNode()` 在 Gateway 运行期间仍在 Desktop 子进程上下文直接调用 `probeDesktopWorkers()`（继承 Desktop 更宽的 `PATH`），未向运行中的 Gateway 桥接读取真实状态；而实际执行 CLI Worker 的 `packages/dsh-integration/src/local-workers/drivers.ts` 在 macOS/Linux 上按 Gateway 自身 `PATH` 直接拉起 `agy`。
   - **为什么会进来**：探测入口与后台服务启动入口各维护一套默认 PATH，且本机卡片没有以运行中 Gateway 的实时能力快照为准。

2. **单测未隔离 `ownerRoot` 污染本机生产缓存 + 启动后缓存永不自愈（问题 2）**
   - **直接原因**：`apps/node/tests/worker-models-bridge.test.ts`（引入自 `feat-845` 提交 `59eb2b965`）里的 `baseNodeConfig(ownerRoot)` 仅将临时目录赋给 `gateway.workspace_base`，漏设 `gateway.environment.NANO_OWNER_CONFIG_ROOT`。当单测以 stub `probeCli: async () => ({ default_model: 'gpt-5.4', models: [{ id: 'gpt-5.4', is_default: true }] })` 执行 `refreshLocalNodeWorkers()` 时，`NodeConfiguration.ownerRoot` 回退到 `~/.nanoassistant`，将三个 CLI 全部写成单一 `gpt-5.4` 落盘到真实用户缓存文件。
   - **放大因素**：`apps/node/src/main.ts` 启动预热仅在 `model_probe_status === 'unprobed'` 时触发后台刷新；一旦缓存文件存在任何非空数据，状态固定为 `'cached'`，节点重启也不再做后台刷新，叠加问题 3 后彻底锁死。
   - **未知边界**：本机当时触发该单测的具体进程 PID 与命令行已无日志留存，但缓存文件 3 条记录在 2ms 内写入且全部为单一 `gpt-5.4` 的特征与该单测路径完全吻合。

3. **`optional-json` 双态契约 + 反代分块编码撞穿 Fastify 前置解析层（问题 3）**
   - **直接原因**：
     1. `refactor-840`（`01a3a6d8c` / `d450dcd4f`，后续 `feat-854` 提交 `2b9308c50` 沿用）在 `packages/product-contracts/src/im-http-routes.ts` 引入了 `POST: 'optional-json'`，允许同一条路由既可发 `application/json` + `{}`，也可发无 body、无 `Content-Type` 的裸 POST。
     2. `packages/product-contracts/src/im-control-http.ts` 的 `refreshWorkers`（以及 channel、event-source、identity 的多条无参 POST 操作）未绑定 `bodySchema`，导致 `imJsonOperation.request()` 发出无 body、无 `Content-Type` 的裸 POST；而同为 `optional-json` 的 `chatRelayHttp.wsTicket` 绑定了 `empty` schema 发送 `{}`，形成了同一规则下两种线缆形态的分裂。
     3. 线上请求经 Cloudflare + `cloudflared` 转发至源站 HTTP/1.1 Fastify 时，空 POST 会带有 `Transfer-Encoding: chunked` 且无 `Content-Type`。Fastify 的 `handle-request.js` 在 `preHandler` 之前判断 `isEmptyBody = transferEncoding === undefined && (contentLength === undefined || contentLength === '0')`，因 `transferEncoding` 存在而判定为非空，直接抛出 `415 FST_ERR_CTP_INVALID_MEDIA_TYPE`（`{"detail":"Unsupported Media Type"}`）。
   - **为什么防护网漏掉了它**：
     - 契约层允许了“无 body 裸 POST”这一在反代链路上不稳定的合法态；
     - `server.ts` 的请求格式校验挂在 `preHandler`，管不到它前面执行的 Fastify `contentTypeParser`；
     - 现有服务端测试全部走 `app.inject()` 或本地直连，未覆盖反代带 `Transfer-Encoding: chunked` 的真实 HTTP 形态。

4. **前端界面把模型目录缺失降级成手填模型 ID（问题 4）**
   - **直接原因**：`feat-845` 设计中引入了“探测未就绪时允许手动输入模型标识”的兜底交互（已写入现行契约 `docs/specs/im/agents-nodes.md` 与 `docs/specs/gateway/agent-capabilities.md`），实现上 `worker-policy-field.tsx` 在候选模型为空时将下拉框替换为文本框，并在白名单区常驻手填框。
   - **现行契约差异说明**：本 unit 按用户明确决定**废弃并替换**现行 `docs/specs/im/agents-nodes.md` 与 `docs/specs/gateway/agent-capabilities.md` 中“支持手动输入模型标识”的旧条款，改为纯列表选择 + 明确不可用态与刷新引导，后续在 `design.md` 与 delta-spec 中正式同步归并。

## 修复方向

1. **统一服务 PATH 与本机卡片数据源（解决 #1）**
   - 统一 macOS/Linux 默认服务搜索路径与 Gateway 启动环境构造逻辑，纳入常见用户级 CLI 目录（如 `~/.local/bin`），并确保实际外部 CLI Worker 启动路径与探测路径一致，做到“探测可用即实际可调度”。
   - 本机节点运行中时，Desktop 本机卡片通过本机桥接读取运行中 Gateway 的实时引擎目录；若本机已安装某 CLI 但运行中的旧 Gateway 进程尚未加载该路径，明确提示需重启节点生效，消除 Node 页与 Agent 页状态打架。
2. **堵死单测污染生产缓存并增加缓存自愈（解决 #2）**
   - 修复 `worker-models-bridge.test.ts` 并全量审计节点单测的 `ownerRoot` 隔离；在节点测试环境建立全局写入护栏，阻止未隔离配置目录的测试写入真实用户 `~/.nanoassistant`。
   - 节点启动时保持缓存秒级返回，同时对已有缓存（`'cached'` 或超过周期）在后台异步执行零 Token 刷新并广播更新，避免脏缓存或陈旧列表永久滞留。
3. **彻底移除 `optional-json` 裸 POST 歧义并补齐反代形态回归测试（解决 #3）**
   - 按用户决定**不在服务端添加旧版客户端空 `Content-Type` 兼容解析器**。
   - 将 IM HTTP 契约中的 `optional-json` 动作路由统一收口为严格 `json`（发端统一绑定空对象 schema 并始终携带 `Content-Type: application/json` 与 `'{}'`），同步核对 Web、Desktop 与 iOS 全部发端及桌面本地接口契约。
   - 补充契约层静态/单测约束（禁止 JSON 动作接口发出无 body/无 `Content-Type` 请求）与真实 HTTP 套接字测试（验证反代 `Transfer-Encoding: chunked` 场景下所有规范 JSON 请求稳定通过、违规裸请求被一致拦截）。
4. **彻底移除手填模型 ID 输入框，改为纯选择交互（解决 #4）**
   - 默认模型覆盖与允许模型白名单全部移除手填模型 ID 输入框，仅从该引擎实时探测到的可用模型列表选择；默认模型始终提供「跟随引擎默认」与实时候选列表。
   - 若某助手已保存的模型 ID 不在当前探测列表中，以清晰标示保留可见并引导重新选择或恢复默认，不提供新输入任意字符串的能力。
   - 当节点离线、CLI 未安装、探测失败或列表暂不可得时，在原位清晰展示具体原因与「刷新可用模型」入口，保持常规「跟随引擎默认」不受影响。

## 范围与非目标

- **范围**：
  - `packages/product-contracts`、`apps/im-server`、`apps/node`、`packages/dsh-integration`、`src/IM/frontend`，以及受跨边界 HTTP 契约变更影响的 Desktop / iOS 发端同步与 `docs/specs/` 契约更新。
  - 修复方案与回归验证覆盖以上 4 项问题及所有受影响的 `optional-json` 路由。
- **非目标**：
  - 不为旧版客户端在 IM 服务端保留空 `Content-Type` 兼容解析器。
  - 不在界面上保留任何“手动输入模型 ID”的常驻或折叠输入框。
  - 不改变 SingleThread 模式、不改变 `feat-845` 已确认的默认省略模型防误烧策略、不改变常规能力读取零阻塞秒回语义。

## 验收标准

### Requirement: 同一节点上 Node 页与 Agent 页展示一致且真实可调度的外部 CLI 状态

#### Scenario: 安装在用户常用目录的外部 CLI 被节点发现并保持双页一致
- **GIVEN** 某 macOS/Linux 电脑已在常见用户目录（如 `~/.local/bin`）安装外部 CLI（如 `agy`），且节点已启用并在线运行
- **WHEN** 用户分别查看 Node 管理页与该节点下 Global / PA Agent 的后台执行引擎配置页
- **THEN** 两页对该引擎的可用状态与默认模型展示完全一致，均显示为可用且展示该 CLI 实际探测到的默认模型，且主 Agent 实际委派后台工作到该引擎时能成功拉起执行

#### Scenario: 本机已安装但运行中的旧节点进程尚未加载该路径时给出明确提示
- **GIVEN** 本机已存在某外部 CLI 可执行文件，但当前运行中的节点进程因启动环境未刷新尚无法定位它
- **WHEN** 用户查看该电脑的本机管理卡片与 Agent 配置页
- **THEN** 页面不会一处报「可用」、一处报「未安装」，而是明确告知用户当前运行中的节点进程无法访问该引擎并提示重启节点后生效

### Requirement: 节点模型缓存不受测试污染且能自动刷新恢复

#### Scenario: 测试运行不会改写开发者真实本机模型缓存
- **GIVEN** 开发者在已安装 Crewden 的本机运行节点与跨包自动化测试
- **WHEN** 全部单元测试执行完成
- **THEN** 本机真实用户目录下的模型缓存文件不被测试改写，且任何未隔离用户配置根目录的写入测试都会直接失败阻断

#### Scenario: 节点重启后能够从旧缓存自动恢复为各 CLI 的真实模型目录
- **GIVEN** 节点本地模型缓存中存在陈旧或错误快照，且外部 CLI 在本机正常登录可用
- **WHEN** 节点重新启动或用户点击「刷新可用模型」
- **THEN** 节点仍先即时返回当前视图不阻塞启动，随后在后台完成各已启用外部 CLI 的零 Token 刷新并同步最新真实模型列表与默认模型（例如 Codex、Claude Code、Antigravity 各自返回对应的真实模型，而非共用错误值）

### Requirement: 所有无参 JSON 动作接口在公网反代链路上收发一致且不再触发 415

#### Scenario: 经公网反向代理触发刷新可用模型及其他无参动作接口均正常送达
- **GIVEN** 用户通过公网反向代理访问 Crewden（Web、Desktop 或 iOS），节点在线且已登录鉴权
- **WHEN** 用户点击节点或 Agent 配置页的「刷新可用模型」，或触发其余原 `optional-json` 动作操作（如渠道重连、事件源重试/轮换令牌、加入会话等）
- **THEN** 所有客户端均发送完整合法的 JSON 请求体与 `application/json` 媒体类型，服务端不再返回 `415 Unsupported Media Type`，刷新请求实际送达在线节点并返回最新模型目录

#### Scenario: 契约层不再存在收发不一致的裸 POST 口子
- **GIVEN** 开发者新增或修改任意 JSON 动作类 HTTP 接口
- **WHEN** 运行跨边界契约测试与服务端真实 HTTP 测试
- **THEN** 任何未携带 JSON 请求体与 `application/json` 头的动作定义都会被契约测试拦截，服务端亦不会为无头裸 POST 留后门

### Requirement: Agent 模型配置仅通过实时探测列表选择并彻底移除手填模型 ID

#### Scenario: 模型目录可用时通过选择器配置默认模型与允许范围
- **GIVEN** 节点在线且已探测到某外部引擎的可用模型列表
- **WHEN** 用户在 Agent 创建或编辑页展开该引擎的模型设置
- **THEN** 默认模型提供「跟随引擎默认（显示探测到的默认模型）」及全部探测到的候选模型供选择，允许模型范围仅通过探测列表勾选配置，页面上不存在任何手动输入模型 ID 的文本框

#### Scenario: 模型目录暂不可得时给出清晰原因与刷新入口而不出现手填框
- **GIVEN** 某外部引擎因节点离线、本机未安装或探测失败而暂时没有可用模型列表
- **WHEN** 用户在 Agent 配置页查看该引擎的模型设置
- **THEN** 页面清晰说明无法获取模型列表的具体原因，在线时提供「刷新可用模型」按钮，并保持「跟随引擎默认」不受阻断，绝不展示手动输入模型 ID 的文本框

#### Scenario: 历史已保存的失效模型 ID 可见且可清理
- **GIVEN** 某 Agent 此前保存了一个已不在当前探测列表中的默认模型或白名单模型 ID
- **WHEN** 用户打开该 Agent 配置页展开对应引擎设置
- **THEN** 页面清晰标示该历史项不在当前可用列表中，用户可将其切换为探测列表内的模型、移除或恢复「跟随引擎默认」，但不能再手动输入新的任意模型 ID
