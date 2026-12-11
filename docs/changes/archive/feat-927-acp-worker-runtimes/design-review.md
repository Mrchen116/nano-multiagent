# feat-927-acp-worker-runtimes Design Review

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `b3b60442-1326-4584-986a-1ca8f1aa6cf7`)
- **Review Target**:
  - `docs/changes/feat-927-acp-worker-runtimes/spec.md`
  - `docs/changes/feat-927-acp-worker-runtimes/design.md`
  - `docs/changes/feat-927-acp-worker-runtimes/specs/`（7 份 delta-spec：`gateway/spec.md`、`gateway/agent-capabilities.md`、`gateway/global-agent.md`、`gateway/tool-approval.md`、`im/agents-nodes.md`、`im/desktop-client.md`、`im/ios-client.md`）
  - `docs/changes/feat-927-acp-worker-runtimes/milestones/M1-local-acp-worker-runtimes/`
  - 代码基线：`develop` @ `4e0cda295`
- **review_mode**: `full`
- **mode_reason**: 首轮 Gate 2 独立设计审查，完整覆盖需求、现状代码入口、关键架构决定、多端/代码生成契约、安全脱敏与审批边界、Agent Context 与内置 Skill 同步、前端体验表达、delta-spec 锚定与无回归，以及审查安排、Runbook 与 Milestone 退出标准。
- **started_at**: `2026-12-10T23:06:14+09:00`
- **completed_at**: `2026-12-10T23:12:42+09:00`
- **duration**: `6m 28s`

### Verdict

**Issues Found** — **4 CRITICAL / 5 WARNING**（不通过 Gate 2，需修订后复审）

### Coverage 与证据

1. **需求覆盖与范围边界（`spec.md` ↔ `design.md`）**：
   - 核对 `spec.md` 全部 4 组验收标准及非目标（取消 ACP Official Registry、锁定 ACP v1、无 UI OAuth/内嵌终端、iOS 无本地命令管理、无免审开关、SingleThread 不开放）：核心方向、命名空间 `acp:<slug>`、免重启热更新、不强杀既有运行中 Worker、严格拒绝 `session/resume` 静默降级等主线设计已对齐。
   - 发现 1 处数据流未闭合（`R1-W1`：Web/iOS 工作视图与活动弹窗缺少 `display_name` 来源）与 1 处交互决定未充分收口（`R1-W4`：`CustomAcpWorkersEditor` 的参数输入、三态掩码 env 与 Desktop 脏表单状态协同）。
2. **代码现状与真实入口核实**：
   - **共享契约与多端生成**：实查 `packages/product-contracts/src/worker-runtimes.ts`、`desktop-http.ts`、`desktop-local-wire.ts`、`im-control-http.ts`、`im-http-routes.ts`、`configuration.ts`、`client-parity.ts` 及 `scripts/generate-client-contracts.ts`、`scripts/generate-desktop-http.ts`、`scripts/render-desktop-local.ts`。确认 `worker_policy` 双端 fingerprint 规范化链路（`configuration.ts#L69-L77` 与 `apps/im-server/src/control.ts#L91, #L114`）向后兼容可行；但发现 `desktop-http.ts` 与 `render-desktop-local.ts` 无法直接承载方案所写的 Desktop 参数化 `PUT`/`DELETE` 路由及 regex/`record` schema（`R1-C4`）。
   - **执行节点层（`apps/node`）**：实查 `configuration.ts`、`worker-models.ts`、`main.ts`、`local-admin.ts`、`local-bridge.ts`、`capabilities.ts`、`capability-requests.ts`。确认单写者队列与热更新扇出入口成立，但 `worker-models.ts` 中 `spawnForProbe()` 对 Windows `.cmd/.bat` 仍用 `shell: true`、缓存结构仅按 `resolved_path` 判有效且无法保留自定义 ACP 握手失败/未登录状态（`R1-W2`）。
   - **DSH 集成与安全边界（`packages/dsh-integration`）**：实查 `local-workers/drivers.ts`、`cli-process.ts`、`worker-executable.ts`、`worker-permissions.ts`、`manager.ts`、`policy.ts`、`inspector.ts`、`cli-skills.ts`、`work-details.ts`、`global-mode.ts`（注意其不在 `local-workers/` 下，见 `R1-W5`）、`policy/approval.ts`、`credentials/redaction.ts`、`credentials/guard.ts` 与 `index.ts`。发现：① 外部 Worker 全出口均未接入 `SecretRedactionRegistry`，且 `<ownerRoot>/acp-worker-secrets.json` 未纳入 `credentials/guard.ts` Layer 1 路径守卫（`R1-C3`）；② `CliProcess` 遇非 JSON stdout 直接杀进程、`findWindowsWorker` 不支持显式绝对/相对路径（`R1-W2`）；③ `policy/approval.ts#L368, #L381` 扩展 `usesHostAutoReview(row.runtime)` 复用宿主 Auto 与主人私聊审批卡路径成立，但外部审批卡摘要亦须过脱敏器（并入 `R1-C3`）。
   - **个人助手、离线评测与中心服务**：实查 `packages/personal-assistant/src/inbox.ts#L255-L266`（`deletionSessionIds` 确需改为排除所有非 `dsh` 外部 Worker）、`runtime-assembly.ts`（本次未触及核心 PA/任务/主动/时钟宿主装配，无离线评测底座漂移风险）、`apps/im-server/src/control-routes.ts`、`agent-settings.ts`、`configuration-input.ts`、`control.ts`。
   - **Web / Desktop / iOS 端**：实查 `node-runtime-settings-section.tsx`、`desktop-local-computer-card.tsx`、`worker-policy-field.tsx`、`agent-work-api.ts`、`agent-work-panel.tsx`、`agent-work-delegation.tsx`、`agent-activity-popover.tsx`、`apps/desktop/Cargo.toml`（`axum 0.7`）、`apps/desktop/src/generated_desktop_http.rs`，以及 `src/IM/ios/NanoIM/Features/Agents/AgentModels.swift`、`AgentDelegationView.swift`、`Features/Me/NodeRuntimeSettingsView.swift`。
3. **架构与依赖方向判断**：
   - 符合 `AGENTS.md` / `SPEC.md` 架构红线：不向 PA/Channels/IM 引入 DSH 依赖，不新增内核 HTTP 服务。
   - 复用判断合理：抽离共享 `acp-driver.ts` 与 `probeAcpV1Models()` 服务 `antigravity` + `acp:<slug>`、复用 `approval.ts:bindWorker()` 与 `workerReportBridge` 避免了双栈维护；但复用的具体接线落点（`SecretRedactionRegistry` 外部 Worker 出口、`credentials/guard.ts` 路径守卫、`CliProcess` 安全包装与 `render-desktop-local.ts` 代码生成）需在设计中补齐闭合。
4. **Agent Context Engineering 与随包内置 Skill 同步（设计模式）**：
   - `delegate_worker` 工具 schema 将 `runtime` 放宽为静态 `string` 保持 Prompt Cache Prefix 稳定的决策正确。
   - 发现两处 Context 设计缺口（`R1-W3`）：`formatWorkerRuntimesContext()` 在单自定义 ACP 引擎且无模型列表时会返回 `null`，且不可用行硬编码 `CLI not found on node` 会误导模型对“未登录/握手失败”的归因；另外 `read_worker` 静态描述仍只枚举 4 个内置引擎（`R1-R3`）。
   - 随包内置 Skill 同步识别了 `nanoassistant-docs/references/skills-tools-memory.md`（建议同步核对 `web-im-and-agents.md`，见 `R1-R2`）。
5. **五端对齐矩阵、审查安排、Runbook 与 Milestone**：
   - 五端对齐矩阵行名与处置方式取值（5 端均为 `native-sync`）符合 `scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 规范。
   - **审查安排存在阻断缺陷（`R1-C1`）**：`agent-context-review` 证据方法被降级为纯静态读码与单元/集成测试断言，未要求消费代表性真实模型在隔离栈中的实际出站请求/轨迹原件。
   - 单 Milestone（`M1-local-acp-worker-runtimes`）垂直切分合理，无一次性部署迁移需求；Runbook 已指定 `--profile daily` 隔离栈与自包含本地 ACP v1 实测夹具脚本，待同步补充真实模型 Context 取证入口与上述缺口后即可闭环。
6. **Delta-spec 核对**：
   - `specs/gateway/spec.md`（计数 73 → 74，核实当前 `docs/specs/gateway/agent-capabilities.md` 确有 73 条 Requirement）、`specs/gateway/agent-capabilities.md`、`specs/gateway/tool-approval.md` 锚定正确。
   - `specs/im/desktop-client.md` 存在 **CRITICAL** 锚定错误（引用了不存在的 Requirement 标题并遗漏既有 Scenario，见 `R1-C2`）；其余 3 份 MODIFIED delta-spec（`gateway/global-agent.md`、`im/agents-nodes.md`、`im/ios-client.md`）存在 Scenario 保留边界不清问题（`R1-W5`）。

### 历史问题闭环

首轮（Round 1），无历史问题。

### Issues

#### `R1-C1` [CRITICAL] `## 本次审查安排` 将 `agent-context-review` 证据方法降级为纯静态读码与单测，缺少真实模型运行态取证

- **位置**：`docs/changes/feat-927-acp-worker-runtimes/design.md#L290-L296`、`#L327-L330`
- **证据**：
  - 本方案修改了主 Agent 工具定义（`delegate_worker` 的 `runtime` 放宽为自由 `string`）、模型可读的动态运行时上下文（`nano-worker-runtimes` 注入 `<runtime_id> (<display_name>)` 及不可用状态）以及随包内置 Skill（`nanoassistant-docs`）。
  - 但 `design.md` 编组 1（`change-code-review + agent-context-review`）的证据方法仅列为“审查完整 git diff、生成契约与单元测试/集成测试证据……核对 `nanoassistant-docs` 改动与 delta-spec 归并预览”，未要求从隔离运行栈（可复用编组 2 同一套 `--profile daily` 现场）亲自读取代表性真实模型的实际出站请求与轨迹原件，验证真实模型在面对动态 `runtime-context`（含显示名、未上报模型、未登录/不可用拒绝清单）与更新后的随包 Skill 时的实际理解与工具调用决策。
  - 按 `change-design-reviewer` 与 `agent-context-review` 强制要求：凡方案涉及新增/修改工具语义或返回状态字段、模型可读状态与通知、行为引导 Skill / Prompt 决策逻辑，把 `agent-context-review` 的证据方法降级为纯静态读码与单测/受控桩的，属于 `CRITICAL` 阻断项。
- **未修后果**：Gate 4 独立 `agent-context-review` 将因缺乏真实模型请求/轨迹原件而触发 `Blocked (Inconclusive)` 阻塞验收，或遗漏真实模型在自然语言点名自定义引擎显示名、未登录提示与无模型引擎派发时的误判。
- **修订方向**：在编组 1 与 Runbook / Milestone `[reviewer]` 退出标准中明确：`agent-context-review` 复用编组 2 同一套隔离 `--profile daily` 栈与本地 ACP v1 实测夹具，亲自读取真实 LLM 出站请求日志/轨迹原件（覆盖首次请求、用户按显示名点名派工、`list_runtimes` / 越权或不可用拒绝后的下一轮请求、Worker 终局唤醒与 `read_worker`），核实语义清晰、静态前缀稳定且无自定义环境变量明文外泄。

#### `R1-C2` [CRITICAL] `specs/im/desktop-client.md` delta-spec 锚定了不存在的 canonical Requirement 标题并遗失既有 Scenario

- **位置**：`docs/changes/feat-927-acp-worker-runtimes/specs/im/desktop-client.md#L1-L10`
- **证据**：
  - delta-spec 在 `## MODIFIED Requirements` 下声明了 `### Requirement: 桌面客户端提供本机后台服务与高阶运行环境的图形化受管配置`。
  - 实查 `docs/specs/im/desktop-client.md`（共 8 条 Requirement），不存在该标题；实际对应条款为 `docs/specs/im/desktop-client.md#L157` 的 `### Requirement: Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理`。
  - 该 canonical Requirement 下原有 4 个仍适用的 Scenario（`图形化查看本机节点状态与运行日志`、`图形化修改本机代理、多执行引擎开放与模型刷新、环境变量与安全审核模型并区分热更新与平滑重启生效`、`在「这台电脑」引导配对与断开日常 Chrome`、`本机配置校验失败或重启未就绪时保留原可用状态`），而当前 delta-spec 不仅改写了 Scenario 标题，还省略了其余 3 条仍适用 Scenario 及原 Scenario 中零引擎拦截、运行中节点目录真相源和 `PATH` 差异细则。
- **未修后果**：归并阶段无法锚定到 canonical 目标；若直接替换会删除既有 Desktop 日志查看、Chrome 配对与配置失败回退契约，造成契约回归。
- **修订方向**：将 Requirement 标题严格对齐为 `### Requirement: Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理`，完整保留该 Requirement 下仍适用的 Scenario 与原 Scenario 的既有保证条款。

#### `R1-C3` [CRITICAL] 自定义 ACP 密文存储与脱敏链路存在两处实质安全缺口（外部 Worker 出口未接入 `SecretRedactionRegistry` + `acp-worker-secrets.json` 缺少 Layer 1 路径守卫）

- **位置**：`docs/changes/feat-927-acp-worker-runtimes/design.md#L49`, `#L111-L114`, `#L248-L263`
- **证据**：
  1. **外部 Worker 全出口未接线**：实查 `packages/dsh-integration/src/credentials/redaction.ts#L174-L258` 与 `packages/dsh-integration/src/index.ts#L536-L539`，`SecretRedactionRegistry` 目前仅覆盖 DSH 原生工具的 `tools/post-execute`、`tools/ptc-dispatch-log` 与 `recordToolPresentations`。而外部 CLI Worker 的所有实际出口——`packages/dsh-integration/src/local-workers/manager.ts` 中的 `onDetail`（同时写入 `pending` 同步至 IM Work 视图与 `history` 持久化表，后者当前仅调用正则 `redactSecrets()`）、`onReport` / `onEnd` / `workerReportBridge`（经 `deliver()` 直接写入 `latestReport`/`latestError` 并注入父 Global Agent 上下文）、`onPermission`（`index.ts#L213-L221` 的 `askWorkerOwner` 组装主人私聊审批卡 `reason`/`summary`）、`start()` 异常报错及 `CliProcess` stderr 退出诊断——**均未经过 `SecretRedactionRegistry`**。
  2. **分区级误脱敏与短值边界未定义**：`design.md#L112, #L250` 要求把自定义 ACP 的“所有非空 env 值”注册进分区共享 `SecretRedactionRegistry`。但用户常在自定义环境变量中同时填写非敏感常规值（如 `NODE_ENV=production`、`API_BASE_URL=https://...`），无差别注册进**分区共享** `SecretRedactionRegistry` 会导致同分区所有 Agent 的正常文本被持续误替换为 `[redacted]`；同时 `SecretRedactionRegistry` 有 `MIN_SECRET_LENGTH = 6` 阈值（`redaction.ts#L8`），短值边界也未说明。
  3. **密文落盘文件缺少 Layer 1 路径守卫**：`design.md` 将环境变量明文持久化在 `<ownerRoot>/acp-worker-secrets.json`，但实查 `packages/dsh-integration/src/credentials/guard.ts#L149-L200`，`installCredentialFileGuard` 仅拦截 `.credentials.yaml*`、`channel-credentials-v1.pem` 与临时 CLI 凭据目录，**未将 `<ownerRoot>/acp-worker-secrets.json` 纳入守卫**。同节点上任意 DSH Agent 或 `send_message(local_files=...)` 可直接读取或外发该文件。
- **未修后果**：自定义 ACP Worker 回显 API Key 时将通过 `onDetail`（IM Work 视图与持久化历史）、`onReport`/`onEnd`（父 Agent 上下文与聊天回复）或审批卡直接泄露明文；且同节点 Agent 可绕过脱敏直接读盘窃取 `acp-worker-secrets.json`；此外误把普通非密文 env 注册进全分区脱敏器会破坏无关会话文本。
- **修订方向**：
  1. 在 `design.md` 中明确将 `<ownerRoot>/acp-worker-secrets.json`（及同类受保护路径）加入 `packages/dsh-integration/src/credentials/guard.ts` 的 Layer 1 `isProtectedCredentialTarget()` 守卫，覆盖文件读写、目录搜索与附件发送；
  2. 明确外部 ACP Worker 的完整脱敏接线点（`onDetail` 写入 `pending`/IM Work 与 `history` 前、`onReport`/`onEnd`/`workerReportBridge` 进入 `deliver()` 前、`askWorkerOwner` 审批卡组装前、`CliProcess` 异常 stderr 与 `probeAcpV1Models` 诊断返回前）；
  3. 明确脱敏作用域与非密文常规值隔离策略（例如采用 Worker 实例/自定义 ACP 专属的 `SecretRedactionRegistry` 实例仅脱敏该 Worker 及其子工具出口，或明确区分/处理常规环境变量与敏感值，避免污染同分区无关 Agent，并说明长度边界）。

#### `R1-C4` [CRITICAL] Desktop 本地 HTTP 路由与 `render-desktop-local.ts` 代码生成契约存在无法落地的结构冲突

- **位置**：`docs/changes/feat-927-acp-worker-runtimes/design.md#L107`, `#L191`, `#L222-L223`, `#L285`
- **证据**：
  1. **代码生成器不支持 regex / record JSON Schema**：实查 `scripts/render-desktop-local.ts#L16-L17`，Rust 校验器生成器仅允许白名单关键字 `$schema,$defs,$ref,type,properties,required,additionalProperties,items,anyOf,oneOf,const,enum,minLength,minimum,maximum`，**不支持 `pattern`、`maxLength`、`propertyNames` 或对象形态 `additionalProperties`**（遇未支持关键字直接抛 `Unsupported <key>`）。而 `design.md` 的 `workerRuntimeSchema`（正则校验 `acp:<slug>`）与 `env_updates?: Record<string, string | null>`（`z.record(...)`）一旦进入 `desktop-local-wire.ts`，运行 `scripts/generate-desktop-http.ts` 将直接失败。
  2. **`desktopHttp` 不支持 `DELETE` 与 `:param` 路径参数**：实查 `packages/product-contracts/src/desktop-http.ts#L11, #L18-L22, #L197-L205` 与 `scripts/generate-desktop-http.ts#L142-L145`：`desktopHttp` 的 `Method` 仅允许 `'GET' | 'POST' | 'PUT' | 'ANY'`（不含 `DELETE`），`desktopRequest()` 不支持路径参数替换，生成的 Axum query-rejection 中间件使用静态字面量 `matches!(request.uri().path(), ...)` 匹配路径。现有 `/desktop/v1/local-node/*` 写操作（`browser`、`lifecycle`、`config`）全部采用静态路径 + JSON body 传参。
- **未修后果**：实施阶段运行 `pnpm exec tsx scripts/generate-desktop-http.ts` 会直接报错中断，迫使实施者临场偏离 `design.md` 路由定义或手改生成代码。
- **修订方向**：在 `design.md` 中收口 Desktop 本地接口与代码生成方案——推荐 Desktop 本地端点沿用既有静态路径模式（如 `POST /desktop/v1/local-node/acp-workers` 配合 `{ action: 'upsert' | 'delete', runtime_id, ... }`，或两个静态 `POST` 端点），并明确 `render-desktop-local.ts` 如何兼容 `workerRuntimeSchema` 及 `env_updates`（例如显式扩展 `render-desktop-local.ts` 支持 `pattern`/record，或在本地 wire 契约中将 `env_updates` 表达为 `Array<{ key: string; value: string | null }>` 并说明 `acp:<slug>` 在 Rust 校验器中的处理策略）。

#### `R1-W1` [WARNING] Work 视图与活动弹窗（Web / iOS）无法仅靠节点能力目录获取自定义 ACP 引擎 `display_name`

- **位置**：`docs/changes/feat-927-acp-worker-runtimes/design.md#L284`, `#L287`；对照 `spec.md#L44`, `#L87`, `#L103`
- **证据**：
  - 实查 `src/IM/frontend/src/features/chat/components/agent-activity-popover.tsx#L29-L34, #L149`、`src/IM/frontend/src/features/settings/agents/agent-work-panel.tsx#L526`、`src/IM/frontend/src/features/settings/agents/agent-work-delegation.tsx#L130` 与 `src/IM/ios/NanoIM/Features/Agents/AgentDelegationView.swift#L144`：这些视图仅请求 `/im/v1/agents/:id/work/*`，并不加载节点能力目录；且非节点拥有者的团队协作成员无权读取节点能力目录，自定义引擎删除后目录中也不再包含该项。
  - 当前 `packages/product-contracts/src/im-work-http.ts` 与 `work-events.ts` 仅含 `runtime`，未设计 `runtime_display_name` 快照字段，因此 `design.md` 所称“Work 视图与活动弹窗改为基于目录动态展示 `display_name`”在数据流上未闭合。
- **未修后果**：协作成员打开活动弹窗/Work 视图、或历史自定义 ACP 引擎改名/删除后，前端与 iOS 只能回退显示裸 ID（`acp:<slug>`），无法兑现 `spec.md` 中“查看该 Worker 的引擎名称”的体验承诺。
- **修订方向**：建议在 `worker_state` / Work 视图 DTO 中新增可选 `runtime_display_name?: string` 快照字段（由节点派工时写入并透传至 IM Work 视图与审批卡展示），同时保留对无该字段历史记录的优雅降级显示。

#### `R1-W2` [WARNING] 探测与 Windows 进程启动路径存在三处与真实代码不一致的缺口（`spawnForProbe` 仍用 `shell: true`、`findWindowsWorker` 不支持显式路径、`CliProcess` 非 JSON stdout 直接杀进程及缓存失效不完整）

- **位置**：`docs/changes/feat-927-acp-worker-runtimes/design.md#L39`, `#L126-L128`, `#L286`, `#L312`
- **证据**：
  1. `apps/node/src/worker-models.ts#L167-L176` 的 `spawnForProbe()` 对 Windows `.cmd/.bat` 直接传入 `shell: isWindowsBatch`（即 `shell: true`），若复用于用户配置的自定义 ACP `args[]`，会违反 `design.md#L39` 的无 Shell 命令注入约束（须改用与 `CliProcess` 等价的非 `shell: true` 安全包装并严格校验非法字符）。
  2. `packages/dsh-integration/src/local-workers/worker-executable.ts#L5-L15` 的 `findWindowsWorker(binary, searchPath)` 仅遍历 `searchPath` 并无条件拼接 `.exe`/`.cmd`/`.bat`，不支持用户填写绝对/相对路径（如 `C:\tools\my-acp.exe` 或已带扩展名的命令），会导致 Windows 自定义路径探测和启动失败。
  3. `packages/dsh-integration/src/local-workers/cli-process.ts#L77-L82` 在 stdout 出现任意非 JSON 行时直接 `fail(... protocol error)` 并关闭进程，并不具备 `design.md#L312` 声称的“忽略非 JSON 日志行”能力（需明确给通用 ACP 提供 opt-in 容错选项而不破坏既有内置 CLI 严格协议解析）。
  4. `apps/node/src/worker-models.ts#L24-L34, #L682-L703` 的 `WorkerModelsCacheFile` 与 `buildWorkerRuntimeCatalog` 仅按 `resolved_path` 判缓存有效性且 `available` 仅看可执行文件是否存在，无法在仅修改 `args`/`mode`/`env` 时失效旧模型缓存，也无法在后续常规 `snapshot()` 中保留“命令存在但握手失败/未登录/超时 → `available: false` + 分类 `detail`”与“握手成功但 0 模型 → `available: true` + `model_probe_status: 'unavailable'`”的区分。
- **未修后果**：Windows 探测存在批处理注入隐患或显式路径解析失败；输出启动 banner 的小众 ACP 进程运行时直接崩溃；修改参数/环境变量后仍展示陈旧缓存或把未登录引擎误标为可用。
- **修订方向**：在 `design.md` 中明确补齐：① 探测复用无 `shell: true` 的安全 Windows 批处理包装；② `worker-executable.ts` 扩展支持显式路径与已有后缀；③ `CliProcess` 增加 opt-in 非 JSON stdout 行忽略选项；④ `WorkerModelsCacheFile` / `WorkerModelCatalogManager` 为自定义 ACP 引入配置指纹（`command`+`args`+`mode`+`env_hash`）及结构化探测结果状态（区分 `ready`/`no_models`/`auth_required`/`handshake_failed`/`timeout`/`not_found`）。

#### `R1-W3` [WARNING] 动态 `runtime-context`（`formatWorkerRuntimesContext`）存在单引擎漏注入与不可用文案硬编码误导

- **位置**：`docs/changes/feat-927-acp-worker-runtimes/design.md#L273`, `#L278`；对照 `packages/dsh-integration/src/local-workers/policy.ts#L628`, `#L642`
- **证据**：
  1. 实查 `packages/dsh-integration/src/local-workers/policy.ts#L628`：当 `allowed.length <= 1 && !hasModelCustomization && !anyCatalogModels` 时，`formatWorkerRuntimesContext()` 直接返回 `null`。若节点仅开放 1 个自定义 ACP 引擎且该引擎未上报模型列表，主 Agent 将收不到 `nano-worker-runtimes` 动态上下文，无法知道 `acp:<slug>` 与其 `<display_name>` 的映射关系。
  2. 实查 `policy.ts#L642`：不可用分支硬编码输出 `- ${tag}: unavailable (CLI not found on node)`。对自定义 ACP 引擎而言，未登录、握手失败或超时同样会使 `entry.available === false`，硬编码“CLI not found”会误导模型给出错误排查建议。
  3. `policy.ts#L28-L58` 的 `AvailableWorkerSummary` 与 `WorkerRuntimeDiscoveryItem` 当前不含 `display_name`，主 Agent 调用 `list_runtimes` 或收到结构化拒绝清单时也拿不到自定义引擎的显示名。
- **未修后果**：单自定义 ACP 节点或认证失效场景下，主 Agent 缺少引擎映射或给出错误诊断文案。
- **修订方向**：在 `design.md` 中明确更新 `policy.ts`：① 只要 `allowed` 中包含自定义 ACP 引擎（或存在不可用引擎）即输出 `nano-worker-runtimes`；② 不可用行输出脱敏后的真实 `entry.detail` 摘要而非硬编码 `CLI not found on node`；③ `AvailableWorkerSummary` / `WorkerRuntimeDiscoveryItem` 补充可选 `display_name`。

#### `R1-W4` [WARNING] 新增 `CustomAcpWorkersEditor` 的核心交互决定与 Desktop 脏表单状态协同未在设计中收口

- **位置**：`docs/changes/feat-927-acp-worker-runtimes/design.md#L130-L133`, `#L284-L285`
- **证据**：
  - 按 `frontend-experience-review/references/prototype-and-runbook.md` 的设计表达要求，在较窄的 Web「节点详情抽屉」（`NodeRuntimeSettingsSection`）和 Desktop「这台电脑」折叠网格（`DesktopLocalComputerCard`）中新增自定义 ACP 引擎 CRUD 表单属于强耦合交互增量，但 `design.md` 未明确以下决定：
    1. **字面 `args[]` 输入方式**：如何保证用户可输入含空格参数而不被按空格误拆（如逐行/逐项输入控件）；
    2. **三态掩码环境变量编辑交互**：在窄容器内如何清晰呈现“已配置（脱敏隐藏，保持原值）”、“重新输入以覆写”、“标记清空”和“新增键”，防止占位符误提交；
    3. **与 `DesktopLocalComputerCard` 未保存草稿的状态协同**：实查 `desktop-local-computer-card.tsx#L476, #L557`，该卡片的开放引擎勾选、代理与节点全局环境变量共用底部保存按钮与 `dirty` 状态，而 `CustomAcpWorkersEditor` 的增删改会立即热生效；未说明在存在未保存勾选/代理草稿时新增或删除自定义 ACP 引擎如何局部同步引擎列表而不覆盖未保存草稿；
    4. **承载容器形态与视觉基线对照**：未明确在节点详情抽屉中采用原地展开卡片还是子弹窗，也未链接既有界面的基线布局说明。
- **未修后果**：实施阶段需自行猜定交互形态，易导致窄屏拥挤、参数解析偏差或 Desktop 表单状态丢失，引发 Gate 4 前端体验返工。
- **修订方向**：在 `design.md` 中补充「界面信息组织与关键交互决定」小节（必要时可附最小 Web 对照原型或基线结构说明），将上述 4 项交互与状态协同规则收口清楚。

#### `R1-W5` [WARNING] 其余 MODIFIED delta-spec 存在既有 Scenario 保留边界不清与 `design.md` 文件路径笔误

- **位置**：
  - `docs/changes/feat-927-acp-worker-runtimes/specs/gateway/global-agent.md`
  - `docs/changes/feat-927-acp-worker-runtimes/specs/im/agents-nodes.md`
  - `docs/changes/feat-927-acp-worker-runtimes/specs/im/ios-client.md`
  - `docs/changes/feat-927-acp-worker-runtimes/specs/gateway/agent-capabilities.md`
  - `docs/changes/feat-927-acp-worker-runtimes/design.md#L23`
- **证据**：
  1. `gateway/global-agent.md`、`im/agents-nodes.md` 与 `im/ios-client.md` 的 `## MODIFIED Requirements` 下均只列出了 1 条新增或改写的 Scenario，未保留同 Requirement 下仍适用的多条既有 Scenario（例如 `global-agent.md` 的 `read_worker` 原有 5 条 Scenario、`delegate_worker` 原有 4 条 Scenario；`agents-nodes.md` 两条 Requirement 原各有 2 条与 3 条 Scenario），且未显式标注“其余既有 Scenario 保持不变”或给出完整归并文本，按 `change-design-reviewer` 要求（“MODIFIED 保留仍适用的 Scenario”）在归并时存在误删风险。
  2. `gateway/agent-capabilities.md` 新增了独立 Requirement，但未与既有两条 Requirement（`节点多选开放后台执行引擎...` 与 `在线节点支持免重启热更新...`）建立交叉引用，容易让阅读者在归并后疑惑 `gateway.worker_runtimes` 是否仍仅限 4 个内置值。
  3. `design.md#L23` 将 `global-mode.ts` 归列在 `packages/dsh-integration/src/local-workers/` 路径下；实查其真实路径为 `packages/dsh-integration/src/global-mode.ts`。
- **未修后果**：delta-spec 归并时容易误删仍适用的既有 Scenario 或在 canonical 契约中留下并行口径冲突。
- **修订方向**：按 Nano delta-spec 归并规范补全各 MODIFIED Requirement 中仍适用的既有 Scenario（或对仅增量修订的条款给出精确完整归并块），补充 `agent-capabilities.md` 与既有两条引擎 Requirement 的衔接说明，并修正 `design.md#L23` 中 `packages/dsh-integration/src/global-mode.ts` 的路径。

### Recommendations

- **`R1-R1`**：`packages/dsh-integration/src/local-workers/cli-skills.ts#L155-L157` 当前仅对 `claude` 注入 `.agents/skills/` 项目/用户目录索引，对其余外部 CLI 仅注入 `builtin` Skill 索引。小众 ACP Agent 通常不会原生扫描 `.agents/skills/`，建议评估为 `acp:<slug>` 在 8 KiB 预算内同步注入 `.agents/skills/` 索引，或在 `nanoassistant-docs` 中明确说明该边界。
- **`R1-R2`**：同步随包内置 Skill 时，建议一并核对 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md#L34`（涉及外部 CLI Worker 审批卡与工作模式说明），保持手册各引用页口径一致。
- **`R1-R3`**：`packages/dsh-integration/src/global-mode.ts#L217` 中 `read_worker` 的静态工具描述目前硬编码列举 `(DSH, Codex, Claude, Antigravity)`，建议顺带更新为覆盖本地自定义 ACP 引擎（静态不变，不影响缓存前缀），避免模型误以为 `read_worker` 不支持观测 `acp:<slug>` Worker。

### Author Resolutions

- **`R1-C1`**：`accepted` — 在 `design.md` 的 `## 本次审查安排`（编组 1）、`## 接口与数据流 §6`、`## Runbook for Reviewer` 与 `## Milestones`（`[reviewer]` & `[worker]`）明确：`agent-context-review` 共享编组 2 同一套隔离 `--profile daily` 运行栈与本地 ACP v1 实测夹具，亲自读取 `.dsh-runtime` 轨迹与本机 `llm_logs` 真实出站请求原件（覆盖首次请求前缀稳定、用户按显示名点名派工、单引擎无模型、不可用/未登录拒绝清单后下一轮、Worker 终局唤醒与 `read_worker`），且在两个编组全部收口前禁止关闭隔离栈。
- **`R1-C2`**：`accepted` — 修正 `docs/changes/feat-927-acp-worker-runtimes/specs/im/desktop-client.md`，将 Requirement 标题严格对齐 `docs/specs/im/desktop-client.md#L157` 的 `Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理`，完整保留全部 4 条仍适用 Scenario 及既有热更新/重启/`PATH` 差异条款。
- **`R1-C3`**：`accepted` — 在 `design.md`（`§现状分析`、`§关键决策 2`、`§接口与数据流 §2/§4`、`§五端对齐矩阵`、`§Milestones`）与 `specs/gateway/agent-capabilities.md` 补齐三项闭环：① 将 `<ownerRoot>/acp-worker-secrets.json` 注册入 `packages/dsh-integration/src/credentials/guard.ts` Layer 1 `isProtectedCredentialTarget()` 守卫；② 改为为每个自定义 ACP Worker（及每次探测）创建独立的 `SecretRedactionRegistry` 实例，避免非敏感常规 env 污染同分区无关 Agent，并显式说明 `MIN_SECRET_LENGTH = 6` 阈值边界；③ 逐一列出并绑定外部 Worker 全部 6 个出口（`onDetail` 写入 `pending`/IM Work 与 `history` 前、`onReport`/`onEnd`/`workerReportBridge` 进 `deliver()` 前、`askWorkerOwner` 审批卡前、`start()`/`activate()` 与 `CliProcess` stderr、`probeAcpV1Models()` 诊断、`inspector.ts` `read_worker`）。
- **`R1-C4`**：`accepted` — 在 `design.md`（`§现状分析`、`§关键决策 3`、`§接口与数据流 §1/§3`、`§五端对齐矩阵`、`§Milestones`）收口 Desktop 路由与代码生成方案：① Desktop 本地接口改为两个静态 `POST` 路由（`POST /desktop/v1/local-node/acp-workers/upsert` 与 `POST /desktop/v1/local-node/acp-workers/delete`），完全契合 `desktop-http.ts` 与 `generate-desktop-http.ts` 静态路径匹配；② 全端统一将 `env_updates` 改为确定数组 `Array<{ key: string; value: string | null }>`，消除 `z.record`；③ 明确扩展 `scripts/render-desktop-local.ts` 支持 `maxLength` 与 `^acp:[a-z0-9][a-z0-9._-]{0,63}$` 纯 Rust ASCII 谓词（零新 Cargo 依赖）。
- **`R1-W1`**：`accepted` — 在 `design.md`（`§关键决策 1`、`§接口与数据流 §1`、`§五端对齐矩阵`、`§Milestones`）与 `specs/gateway/global-agent.md`、`specs/im/agents-nodes.md`、`specs/im/ios-client.md` 新增可选 `runtime_display_name?: string` 快照字段（覆盖 `WorkerRecord`、`RuntimeWorkerChange`、`WorkWorkerFields`、Work HTTP DTO、`WorkerPermissionRequest.worker` 与 iOS `AgentWorkModels.swift`），确保协作成员视角及引擎改名/删除后仍可准确呈现引擎名称。
- **`R1-W2`**：`accepted` — 在 `design.md`（`§现状分析`、`§关键决策 4`、`§接口与数据流 §2`、`§Milestones`）与 `specs/gateway/agent-capabilities.md` 补齐四项加固：① 探测与运行共用无 `shell: true` 的安全 Windows 批处理包装；② `worker-executable.ts` 扩展支持显式绝对/相对路径与已带后缀命令；③ `CliProcess` 新增 opt-in `ignoreNonJsonStdout?: boolean`（仅对通用 `acp:<slug>` 与 `probeAcpV1Models()` 开启）；④ `WorkerModelsCacheFile` 增补 `config_fingerprint`（`command`+`args`+`mode`+`env` 哈希）与结构化 `probe_outcome` / 脱敏 `probe_detail`。
- **`R1-W3`**：`accepted` — 在 `design.md`（`§关键决策 5`、`§接口与数据流 §6`、`§Milestones`）与 `specs/gateway/global-agent.md` 明确更新 `policy.ts`：① 允许集合含任意自定义 ACP 引擎或存在不可用引擎时即使仅 1 项无模型也输出 `nano-worker-runtimes`；② 不可用行输出脱敏真实 `entry.detail` 替代硬编码 `CLI not found on node`；③ `AvailableWorkerSummary` 与 `WorkerRuntimeDiscoveryItem` 补充可选 `display_name`。
- **`R1-W4`**：`accepted` — 在 `design.md` 新增 `§接口与数据流 §5 界面信息组织与关键交互决定`，明确 `CustomAcpWorkerModal` 独立弹窗承载、逐行字面 `args[]` 输入、三态掩码环境变量编辑以及与 `DesktopLocalComputerCard` 脏表单草稿的局部合并协同规则，并同步投影至 `specs/im/agents-nodes.md`、`specs/im/desktop-client.md` 与 `M1` 退出标准。
- **`R1-W5`**：`accepted` — 补全 `specs/gateway/global-agent.md`、`specs/im/agents-nodes.md` 与 `specs/im/ios-client.md` 中所有 `MODIFIED` Requirement 下仍适用的既有 Scenario；在 `specs/gateway/agent-capabilities.md` 新增与既有 3 条执行引擎 Requirement 的显式衔接说明；修正 `design.md` 中 `packages/dsh-integration/src/global-mode.ts` 路径归属。
- **`R1-R1` / `R1-R2` / `R1-R3`**：`accepted` — 一并采纳三项建议：在 `cli-skills.ts` 为 `acp:<slug>` 注入有界 8 KiB 的项目/全局/内置 Skill 索引；同步核对并更新 `nanoassistant-docs/references/web-im-and-agents.md`；同步更新 `global-mode.ts` 中 `read_worker` 静态工具描述覆盖本地自定义 ACP 引擎。


## Round 2

### Metadata

- **Reviewer**: independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `b3b60442-1326-4584-986a-1ca8f1aa6cf7`)
- **Review Target**:
  - `docs/changes/feat-927-acp-worker-runtimes/spec.md`（未改动，`retained_from: Round 1`）
  - `docs/changes/feat-927-acp-worker-runtimes/design.md`（修订版）
  - `docs/changes/feat-927-acp-worker-runtimes/specs/`（5 份修订 delta-spec：`gateway/agent-capabilities.md`、`gateway/global-agent.md`、`im/agents-nodes.md`、`im/desktop-client.md`、`im/ios-client.md`；`gateway/spec.md` 与 `gateway/tool-approval.md` 未改动，`retained_from: Round 1`）
  - `docs/changes/feat-927-acp-worker-runtimes/milestones/M1-local-acp-worker-runtimes/`
  - 代码基线：`develop` @ `4e0cda295`
- **review_mode**: `full`
- **mode_reason**: 本轮修订触及核心安全边界（Layer 1 文件守卫与 Worker 级 6 出口脱敏）、共享接口与代码生成契约（Desktop 静态 `POST` 路由、`env_updates` 数组、`runtime_display_name` 快照与 `render-desktop-local.ts` 扩展）、审查安排、Milestone 退出标准及 5 份 delta-spec，按规范采用 `full` 模式全面复审（未受影响基线项引用 Round 1 证据）。
- **started_at**: `2026-12-10T23:18:37+09:00`
- **completed_at**: `2026-12-10T23:19:47+09:00`
- **duration**: `1m 10s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**（通过 Gate 2，允许进入实施阶段）

### Coverage 与证据

1. **需求与用户约束对齐**：
   - `spec.md` 未变化（`retained_from: Round 1`）；修订后的 `design.md` 完整覆盖全部 4 组验收标准及非目标边界（无 ACP Official Registry、锁定 ACP v1、无 UI OAuth/嵌入式终端、iOS 无本地命令/env 管理、无免审开关、SingleThread 不开放），并补齐了工作视图/活动弹窗引擎显示名与窄容器交互闭环。
2. **代码现状、共享接口与代码生成核实**：
   - 核实 `apps/node/src/main.ts#L341-L342` 与 `packages/dsh-integration/src/index.ts#L603, #L650-L653`：`initialize` 已通过 `nodeDshHome` 与 `channelKeyPath` 驱动 `installCredentialFileGuard`，将 `<ownerRoot>/acp-worker-secrets.json` 注册入 `CredentialGuardOptions` 与 `isProtectedCredentialTarget()` 与既有架构完全契合。
   - 核实 `packages/product-contracts/src/desktop-http.ts` 与 `scripts/render-desktop-local.ts`：Desktop 本地接口改为静态 `POST /desktop/v1/local-node/acp-workers/upsert` 与 `POST /desktop/v1/local-node/acp-workers/delete`，全端统一 `env_updates?: Array<{ key: string; value: string | null }>`（零 `z.record`），并显式扩展 `render-desktop-local.ts` 支持 `maxLength` 与 `acp:<slug>` 纯 Rust ASCII 谓词，消除了 Round 1 发现的全部代码生成阻塞。
   - 核实 `src/IM/ios/NanoIM/Features/Agents/AgentWorkModels.swift#L68-L73, #L181-L228`：`AgentWorkSession`、`AgentActivitySession` 与 `AgentDelegationNode` 均可直接增补可选 `runtime_display_name: String?`，与 `WorkerRecord` / `RuntimeWorkerChange` / `im-work-http.ts` / `WorkerPermissionRequest.worker` 快照链路闭合。
   - 双端 fingerprint 兼容、离线评测底座（未触及 PA 核心组装与评测宿主）与架构红线（`AGENTS.md` / `SPEC.md`）无变化，沿用 Round 1 核实证据（`retained_from: Round 1`）。
3. **安全、探测、Context 与前端体验判断**：
   - **安全与脱敏**：Layer 1 `credentials/guard.ts` 拦截 `<ownerRoot>/acp-worker-secrets.json` + 每个自定义 ACP Worker（及每次探测）独立 `SecretRedactionRegistry` 实例覆盖全部 6 出口 + 明确 `MIN_SECRET_LENGTH = 6` 阈值边界，既防读盘与输出回流，又避免非敏感常规 env 污染同分区无关 Agent。
   - **探测与 Windows 启动**：探测与运行共用无 `shell: true` 的安全 Windows 批处理包装、`worker-executable.ts` 扩展支持显式路径/已有后缀、`CliProcess` 增加 opt-in `ignoreNonJsonStdout`、`WorkerModelsCacheFile` 引入 `config_fingerprint` + 结构化 `probe_outcome` / 脱敏 `probe_detail`，闭合全部运行期与重启后快照状态。
   - **Agent Context 与随包内置 Skill**：`delegate_worker` 与 `read_worker` 静态定义保持跨自定义 ACP 增删零漂移；`formatWorkerRuntimesContext()` 在含自定义 ACP 或不可用引擎时单引擎也输出、不可用行输出脱敏真实 `entry.detail`、`AvailableWorkerSummary` / `WorkerRuntimeDiscoveryItem` 补齐 `display_name`；`cli-skills.ts` 为 `acp:<slug>` 注入有界 8 KiB 项目/全局/内置 Skill 索引；同步覆盖 `nanoassistant-docs` 的 `skills-tools-memory.md` 与 `web-im-and-agents.md`。
   - **前端体验决定**：`§接口与数据流 §5` 明确了独立 `CustomAcpWorkerModal`（480–560px）、逐行字面 `args[]` 输入、三态掩码 env 控件，以及与 `DesktopLocalComputerCard` 脏表单草稿的局部合并协同，设计表达足以指导实施与 Gate 4 体验验收。
4. **Delta-spec、五端对齐矩阵、审查安排与 Milestone**：
   - 运行只读链接与矩阵脚本核验：`docs/changes/feat-927-acp-worker-runtimes/` 下 0 断链；`parse_platform_parity_matrix()` 5 端行名与处置方式（全 `native-sync`）0 报错。
   - 全部 7 份 delta-spec 均正确锚定 canonical 目标（`gateway/spec.md` 与 `gateway/tool-approval.md` `retained_from: Round 1`），5 份修订文件完整保留了同 Requirement 下仍适用的既有 Scenario 与保证条款。
   - `## 本次审查安排`、`## Runbook for Reviewer` 与 `## Milestones` 明确要求编组 1（`agent-context-review`）共享编组 2 同一套 `--profile daily` 隔离栈与本地 ACP v1 实测夹具，亲自读取 `.dsh-runtime` 轨迹与 `llm_logs` 真实模型出站请求原件，且在两编组收口前禁止执行 `e2e-down.sh`。无一次性部署迁移需求。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 编组 1 `agent-context-review` 共享 `--profile daily` 隔离栈与本地 ACP 夹具并亲读真实 LLM 请求/轨迹原件，收口前不关栈 | 核对 `design.md#L330-L331`, `#L364-L365`, `#L373`（M1 `[reviewer]` #3 & `[worker]` #3），覆盖首次请求、按显示名点名派工、无模型/不可用拒退后下一轮、终局唤醒与 `read_worker` 原件取证及隔离栈保活约定 | `closed` |
| `R1-C2` | 修正 `specs/im/desktop-client.md` canonical Requirement 标题并完整保留 4 条既有 Scenario | 核对 `specs/im/desktop-client.md#L5-L24` 与 `docs/specs/im/desktop-client.md#L157-L176`，Requirement 标题逐字匹配，4 条 Scenario 及零引擎拦截、运行中目录真相源、`PATH` 差异提示与失败回退条款完整保留 | `closed` |
| `R1-C3` | 注册 `<ownerRoot>/acp-worker-secrets.json` 至 Layer 1 `credentials/guard.ts`；改为 Worker 级独立 `SecretRedactionRegistry` 并接通全 6 出口 | 核对 `design.md#L44, #L50-L51, #L113-L125, #L229, #L268-L283, #L373` 与 `specs/gateway/agent-capabilities.md#L9, #L24-L28`，并与 `apps/node/src/main.ts#L341-L342` / `packages/dsh-integration/src/index.ts#L650-L653` 真实接线入口对齐 | `closed` |
| `R1-C4` | Desktop 改为静态 `POST .../upsert` 与 `.../delete`，统一 `env_updates` 数组，扩展 `render-desktop-local.ts` | 核对 `design.md#L13-L14, #L126-L134, #L177-L191, #L211, #L242-L243, #L321, #L373`，消除 `DELETE`/`:param`/`z.record`/未支持 JSON Schema 关键字冲突，零新 Cargo 依赖 | `closed` |
| `R1-W1` | Work / 活动弹窗 / 审批卡 / iOS 模型补充可选 `runtime_display_name` 快照 | 核对 `design.md#L108-L111, #L209, #L320, #L323, #L373`、`specs/gateway/global-agent.md`、`specs/im/agents-nodes.md`、`specs/im/ios-client.md` 及 `AgentWorkModels.swift#L68-L228` | `closed` |
| `R1-W2` | 探测/运行共用无 `shell: true` 包装、`worker-executable.ts` 显式路径、`CliProcess` opt-in 非 JSON stdout 容错、`config_fingerprint` + `probe_outcome` 缓存 | 核对 `design.md#L17, #L21, #L40, #L49, #L135-L145, #L233, #L322, #L373` 与 `specs/gateway/agent-capabilities.md#L9, #L14, #L16` | `closed` |
| `R1-W3` | `policy.ts` 单自定义 ACP/不可用引擎必输出 `runtime-context`、不可用行输出真实脱敏 `entry.detail`、摘要补 `display_name` | 核对 `design.md#L24, #L149, #L306-L309, #L373` 与 `specs/gateway/global-agent.md#L41` | `closed` |
| `R1-W4` | 新增 `§接口与数据流 §5` 锁定独立 Modal、逐行字面 `args[]`、三态掩码 env 与 Desktop 脏表单局部合并协同 | 核对 `design.md#L286-L300`、`specs/im/agents-nodes.md#L35-L46`、`specs/im/desktop-client.md#L12, #L15` 与 `M1` 退出标准 | `closed` |
| `R1-W5` | 补全 3 份 MODIFIED delta-spec 既有 Scenario、`agent-capabilities.md` 衔接说明及 `global-mode.ts` 路径修正 | 核对 `specs/gateway/global-agent.md`（5+4 Scenario 完整）、`specs/im/agents-nodes.md`（3+3 Scenario 完整）、`specs/im/ios-client.md`（2 Requirement 完整且相对链接零断链）、`specs/gateway/agent-capabilities.md#L7` 及 `design.md#L24` | `closed` |
| `R1-R1` / `R1-R2` / `R1-R3` | 一并采纳三项可选建议 | 核对 `design.md#L24, #L28, #L109, #L139, #L308, #L310-L311, #L373` 均已落位 | `closed` |

### Issues

无（0 CRITICAL / 0 WARNING）。

### Recommendations

无新增建议。
