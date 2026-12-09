# feat-885: 前瞻性条件等待、跨窗恢复与主动性记忆冷热分层 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

| 落点 | 当前职责与本次改动 |
| --- | --- |
| `packages/product-contracts/src/{task-graphs.ts,im-task-http.ts,task-execution.ts,client-parity.ts}` 与 `scripts/generate-client-contracts.ts` | 定义跨包共享的 `TaskWait`、`taskHttp` Zod 契约、`TaskResponsibility` 与跨端枚举表 `CLIENT_CONTRACT_ENUM_SPECS`，并生成 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `apps/desktop/src/generated_contracts.rs`。本次为 `TaskWait` 新增 4 个全可选字段（`kind`、`condition`、`expires_at`、`source_message_ids`），将 `TASK_WAIT_KINDS` 注册为 `TaskWaitKindContract`，在 `im-task-http.ts` 的节点/卡片 `details` 补充服务端只读投影 `wait_asked_user`（解析 `asked_user_id` 的展示名/头像，避免客户端裸显 UUID），并重新生成全部跨端契约产物。 |
| `apps/im-server/src/{task-graphs.ts,task-notifications.ts,gateway.ts}` | 负责任务图读写校验、schedule 证明核验、`executionSnapshot` 查询、系统通知投影与网关中继处理。本次扩展 `waitKeys` 与结构校验、在持有 `before` 的 `prepareWaits` / `executeTransaction` 中实现变更时才校验 `expires_at` 未来界限及“未更改 `schedule_id` 与负责人时保留既有定时元数据并豁免实时复检与 `> Date.now()` 复核”、在 `summary()` / `projectNodeCard()` / `get()` 统一投影 `wait_asked_user`、新增幂等的 `expireDueEventCues` 过期条件等待静默收口方法及 `task.execution.expire_waiting` 中继入口（遵守 PA 私人空间直接写边界与生产服务端时钟权威），并在 `taskNotices` 中针对过期 `event_cue` 自动收口剔除自身 `attention`、使用中性文案并抑制离态时的冗余 `'wait'` 变更子句。 |
| `packages/personal-assistant/src/{tool-references.ts,task-execution.ts}` 与 `apps/node/src/main.ts` | 负责模型短引用双向解析、`task.execution.snapshot` 节点侧投影与任务生命周期管理。本次在 `ToolReferences` 的 `resolveTaskWaitInput` / `projectTaskGraphObject` 中打通 `wait.source_message_ids`（`resolveMessageId` / `messageRef`，生成无前缀 8 位 hex 短引用）、将 `'wait_asked_user'` 加入 `actorField` 并补齐 `root` / `scope` / `breadcrumbs` / `children` 递归投影（防止 `task_graph(get, view="scope")` 泄漏 36 位裸 UUID）；在 `TaskExecution.snapshotAdmitted` 中同步投影 `wait.asked_user_id`（`userRef`）与 `wait.source_message_ids`（`messageRef`）并维护各 Agent 的最早待过期 `event_cue` 时间戳；在 `TaskExecution` 上新增 `expireDueEventCues(nowMs)`（覆盖全部已启用的 `global` 与 `single_thread` Agent，不依赖 `proactive_planning` 开关或 `lastActivitySeq > 0`），由节点后台周期 timer 与 `apps/node/src/main.ts` 的 `logicalClock.tickNode` 共同驱动。 |
| `packages/dsh-integration/src/{task-execution.ts,index.ts,features/task-graph-schema.ts,features/task-graphs.ts,knowledge/dreaming-prompts.ts}` | 负责主会话任务执行驱动、`task_graph` 工具定义/指引与夜间 `Dreaming` 提示词。本次在 `index.ts` 将 `timeZone` 回调传入 `TaskExecutionDriver`；在 `TaskExecutionDriver.prompt()` 透传全部 4 个新增 `wait` 字段；在 `agent/pre-step` 中基于 `snapshotEvents()` + `surface.nodes` 实现两类低噪恢复注入（`channel: 'task-recovery'`，按 `mode === 'global'` 区分提示语）：① `compact-checkpoint` 换窗后首个模型步骤单次恢复活跃 `doing` + `waiting` 清单（Coding Agent Todo List 机制，记录已处理 checkpoint 防止空任务换窗后中窗误触发，不破坏整窗 KV Cache 前缀）；② 同窗跨本地自然日或间隔 `>= 40` 条消息且存在无 `schedule` 等待任务、且本轮收到指定 `ordinary` 唤醒时做一次轻量防漂移刷新。同步更新 `task_graph` 工具 schema 与 `dreaming-prompts.ts`（硬禁 `one-off` 进 `MEMORY.md` 主动栏 + 正向规则采用 `条件 → 介入方式` 清晰写法）。 |
| `packages/personal-assistant/assets/skills/{nano-ongoing-work,nano-proactive-care,nano-memory}/SKILL.md` 与 `nanoassistant-docs/references/{automation,skills-tools-memory}.md` | 随包内置方法论与产品说明书。同步 4 类 `waiting` 正交组合建卡规则、发前 5 态裁决（`Wait / Observe / Act / Satisfied / Invalidated`）与原话核对、一次性意图真实送达后当步退役、以及长期主动性记忆冷热分离规范。 |
| `src/IM/frontend/src/features/tasks/{task-wait.tsx,task-focus-desk.tsx,task-detail-drawer.tsx,task-editor.tsx,task-stage-spine.tsx}`、`src/IM/frontend/src/features/chat/components/message-task-cards.tsx` 与 `src/IM/frontend/src/i18n/` | Web IM（Desktop macOS/Windows WebView 共享）任务焦点台、详情抽屉、编辑器与聊天活卡片。保持统一「等待中」徽章，在徽章旁与详情按 `wait.kind` 清晰展示对应要素（下次时间 / 等待成员名 / 触发条件与截止时间 / 外部状态），在详情增加次级弱化样式的快捷「关闭」按钮，并在 `TaskEditor` 编辑既有 `waiting` 卡片时支持修改 `reason` / `condition` / `expires_at`（追踪 `expires_at` 脏状态避免未触碰时被 `datetime-local` 精度改写）。 |
| `src/IM/ios/NanoIM/Features/Tasks/{TaskModels.swift,TaskPresentation.swift,TasksView.swift,TaskGraphView.swift,TaskEditorView.swift}`、`TaskEmbeddedCardsView.swift` 与生成产物 `Resources/NativeHTTPValidation.js`、`Client/GeneratedContracts.swift` | 原生 iPhone 客户端同源同步：扩展 `TaskWait` 与 `wait_asked_user` 解码、扩展 `TaskEditField` / `TaskConflict` 支持逐字段 409 并发合并等待字段、统一 `TaskWaitView` 展示四类等待（消除 `needsYouCard` 重复渲染 `wait.reason` 并放宽 `hasTimer` 判据对齐 Web）、采用折行布局在详情增加次级快捷「关闭」按钮、在 `TaskEditorView` 支持修改 `waiting` 条件/截止时间（同样追踪脏状态原样透传未修改的 `expires_at`）。 |
| `scripts/verify_prospective_waiting_8_scenarios.py`（复用 `proactivity_evidence.py` / `proactivity_im.py`） | 基于 `./scripts/e2e-up.sh --profile daily`（全员 `codexOAuth:gpt-6.2-sol` / `high` + Auto Gate `codexOAuth:gpt-6-luna`）构建隔离 8 场景真模型验收脚本，自动准备协作人测试账号、观察群、外部审批状态桩与确定性换窗触发，覆盖 `spec.md` 全部 8 类场景并解析 `$nano_llm_logs` 验证换窗单次注入与 KV Cache 稳定。 |

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md`）**：主执行运行时仅由 `packages/dsh-integration` 通过 DSH 公开 exports 接入；`packages/personal-assistant` 与 `apps/im-server` 不 import DSH；不引入第二套 Agent Loop 或与 `task_graph` 脱节的第二套待办账本。
- **正式记忆单写者与 KV Cache 稳定**：`.nanoassistant/memory/` 仍由离线 `Dreaming` 唯一写入，主会话 `MEMORY.md` 保持窗口起始快照；换窗恢复清单必须作为新窗口首步一次注入的独立系统消息，不在同窗后续普通回合反复改写系统提示前缀或机械重复粘贴。
- **权限与安全边界不退化**：`task-recovery` 恢复消息属于 `nano-system` 系统上下文（`policy/sources.ts` 归类为 `system_source`），永不构成真人授权；外部事件保持 fail-closed；`task-recovery` 不清除 `/stop` 围栏（加入 `externalWake` 排除表），也不进入 `Dreaming` 合格轨迹（`memory-source-view.ts` 自动过滤非 `task-context` 的 `nano-system`）；PA 的过期 `event_cue` 自动收口严守 `personal.conversation_id` 直接写边界，不绕过共享群 `personal_reviewed_delivery_required`。
- **向后兼容 `schema_version: 2`**：所有新增 `wait` 字段均可选，既有仅含 `reason`（与可选 `schedule_id` / `asked_user_id`）的存量 `waiting` 任务图无需数据迁移即可正常读写、展示与执行。
- **五端契约同步**：修改 `packages/product-contracts/src/{im-task-http.ts,client-parity.ts}` 后必须运行 `scripts/generate-client-contracts.ts` 同步生成 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `apps/desktop/src/generated_contracts.rs`，并遵守 `docs/specs/im/task-graphs.md` 的 iOS 逐字段 409 并发合并契约。

### 可复用能力

| 能力 | 选择与依据 |
| --- | --- |
| `TaskExecutionDriver`（`packages/dsh-integration/src/task-execution.ts`）与 `TaskExecution`（`packages/personal-assistant/src/task-execution.ts`） | **改（扩展 `prompt()` 投影、新增换窗恢复分支、挂载过期收口）**。`agent/pre-step` 已拉取归属本 Agent 的全部 `doing` / `waiting` 责任清单，零新增常规 RPC 即可检测 `compact-checkpoint` 与跨日防漂移并注入单次 `task-recovery`；`TaskExecution` 覆盖全部 `global` 与 `single_thread` Agent，天然无 `proactive_planning` 或 `lastActivitySeq` 盲区。 |
| `TaskExecutionDriver.limitation()` 的 `snapshotEvents()` + `surface.nodes` 扫描模式（`packages/dsh-integration/src/task-execution.ts:168-176`） | **用**。读取带 `event.time` 的当前窗口可见事件，精确判定 `compact-checkpoint` 首步、本地自然日跨越与消息间隔距离。 |
| `ToolReferences`（`packages/personal-assistant/src/tool-references.ts`）的 `resolveMessageId` / `messageRef` / `userRef` | **改（补齐 `wait.source_message_ids`、`wait_asked_user` 与 `view="scope"` 递归投影）**。复用同一短引用表，确保换窗恢复与 `task_graph(get/list)` 返回的 8 位无前缀 hex 短引用可直接传入 `read_messages(message_id=...)`，杜绝裸 UUID 泄漏。 |
| `attachHumanAvatars`（`apps/im-server/src/human-avatar-projection.ts:109-217`） | **用**。自动递归补齐含 `{ type: "user", display_name, user_id/id }` 的 `wait_asked_user` 头像版本，无需额外投影代码。 |
| `verify_pa_proactivity_24h.py` / `verify_global_agent_proactivity_24h.py` 与 `--profile daily` | **用（复用 `proactivity_evidence.py` / `proactivity_im.py` 并扩展 8 场景验收脚本）**。直接继承全员 `codexOAuth:gpt-6.2-sol`（`high`）+ Auto Gate `codexOAuth:gpt-6-luna` 配置与逻辑时钟控制。 |

### 相关历史

- `feat-785`：建立 PA 两阶段主动筹划、`proposed` 待拍板卡、渐进式目标图及无定时 `waiting` 语义；移除了旧 1 小时轮询闹钟，但尚未为无定时 `waiting` 补齐结构化触发条件与换窗恢复。
- `feat-793` & `feat-805`：建立 PA 与全局数字员工的四档常驻 `MEMORY.md` 主动偏好、物理隔离观察池 `proactivity-signals.md` 及多人作用域隔离；明确“仅人类针对 `proposed` 卡片的裁决入观察池”，使本次过期 `waiting` 自动关闭天然不污染负反馈。
- `feat-822`：确立 `MEMORY.md` 主动区 `<= 2,000` 码元硬配额与 `proactivity-policy.md` 拆离，强化了本次“一次性条件事项绝不进 `MEMORY.md`”的必要性。
- `feat-828`：建立独立 Event Inbox 与源级过滤的外部事件源，为场景 2/4 的外部到达线索提供统一入口。

## 架构总览

本方案在 Nano 既有架构内确立**「冷策略层（长期主动性记忆） × 热意图层（`task_graph.waiting` 前瞻状态机） × Todo-List 式换窗恢复」**的最小闭环，不增加独立存储或每条消息多轮分类流水线：

```mermaid
flowchart LR
  subgraph Cold["冷策略层（Dreaming 单写者）"]
    MEM["MEMORY.md\n## 主动性与介入偏好\n（严禁 one-off；条件 → 动作）"]
    SIG["proactivity-signals.md\n（仅人类 proposed 裁决）"]
    SIG --> MEM
  end

  subgraph Hot["热意图层（IM Server 单一权威）"]
    TG["task_graph nodes\nstatus=waiting\nwait={reason, kind?, condition?,\nexpires_at?, source_message_ids?,\nschedule_id?, asked_user_id?}"]
    EXP["expireDueEventCues\n（零 LLM 静默收口过期 event_cue）"]
    TG <--> EXP
  end

  subgraph Runtime["Node / DSH 主会话"]
    TE["TaskExecution\n· snapshot 短引用投影\n· 周期/逻辑时钟驱动 expireDueEventCues"]
    DRV["TaskExecutionDriver pre-step\n· prompt() 全字段透传\n· compact-checkpoint 首步单次恢复\n· 跨日/超长窗无定时 waiting 轻量刷新"]
    LLM["Root Agent 主会话\n5 态裁决 + read_messages 原话核对\n真实送达后 ONCE 当步退役"]
    TG --> TE --> DRV --> LLM
    TE --> EXP
    MEM -.->|"窗口快照 / 尾部去重"| LLM
  end

  subgraph Clients["多端呈现与纠偏"]
    WEB["Web / Desktop WebView\nTaskWaitInfo + FocusDesk + TaskEditor"]
    IOS["iOS 原生 SwiftUI\nTaskWaitView + TasksView + TaskEditorView"]
    TG <--> WEB
    TG <--> IOS
  end
```

- **Before**：`waiting` 仅支持自由文本 `reason` + 可选 `schedule_id`/`asked_user_id`；`TaskExecutionDriver.prompt()` 仅透传旧字段；不绑 `schedule` 的 `waiting` 卡在 `compact-checkpoint` 换窗后从主会话消失；过期 `event_cue` 滞留变僵尸卡；Web/iOS 不能直接编辑等待条件或快捷关闭等待卡；`Dreaming` 提示未硬性禁止 `one-off` 事项写入 `MEMORY.md` 主动栏。
- **After**：`wait` 支持 4 类正交结构化与原话证据链；`TaskExecutionDriver` 在所有唤醒路径透传完整 `wait` 字段，并在换窗首步单次恢复活跃清单（保 KV Cache）；过期纯 `event_cue` 由 `TaskExecution` 覆盖全部 Agent（含零对话日与单会话模式）确定性静默收口且不污染负反馈；Web 与 iOS 同源清晰展示四类等待并支持纠偏编辑（含 iOS 409 逐字段并发合并）与快捷关闭；`MEMORY.md` 严格只留可复用长期规则并采用清晰的「条件 → 介入方式」表达。

## 关键决策

1. **在既有 `TaskWait` 上正交扩展 4 个全可选字段（`kind`、`condition`、`expires_at`、`source_message_ids`）并注册 `TaskWaitKindContract`，不新建第二套热意图存储。**
   - 理由：延续 `feat-785` 反对三套割裂账本的原则；现实场景大量存在正交组合（如 `event_cue + schedule_id` 表示“等对方回复，周三 15:00 前未回则兜底催办”），正交字段可完整表达 4 类及复合场景、100% 兼容存量 `schema_version: 2`，且经 `CLIENT_CONTRACT_ENUM_SPECS` 自动生成 Swift/Rust 强类型枚举防止跨端漂移。
   - 拒绝备选：在 Node 本地另建独立 `watch_intentions` SQLite 表（会造成与 Web/iOS 任务面板分裂）；或将 `kind` 设为互斥严格联合类型（会阻断 `event_cue + schedule_id` 复合场景）。
   - 风险：模型若漏传 `assignee`（设为 `null`）会导致节点不进入 `task.execution.snapshot`。应对：在 `task-graph-schema.ts`、`nano-ongoing-work` 明确指导 Agent 为自身负责监控的 `waiting` 节点设置 `assignee: { type: "agent", id: <self> }`，并在 8 场景真模型 E2E 中直接断言。

2. **换窗恢复采用 Coding Agent Todo List 机制，复用 `TaskExecutionDriver` 的 `agent/pre-step` 基于 `snapshotEvents()` + `surface.nodes` 单次注入 `channel: 'task-recovery'`，严格限定换窗首步且绝不在普通轮次重复拼接。**
   - 理由：平时同窗内对话本身已可见，重复拼接浪费 Token 且破坏前缀缓存；将 `post-compaction` 严格限定为“`compact-checkpoint` 之后尚无 `assistant/message` 且尚无 `task-recovery`/`task-execution`/`task-reminder`”（并记录已处理 checkpoint seq），可彻底杜绝空任务换窗后中途新建任务引发的虚假中窗触发；配合基于真实事件时间戳 `event.time` 与 `ownerTimezone` 的低频 `waiting-refresh`（仅对无定时 `waiting` 任务跨自然日或间隔 `>= 40` 条可见消息时触发），同时守住 KV Cache 与长窗防遗忘。
   - 拒绝备选：每次唤醒尾部全量附带（Token 噪声大）；仅扫描无时间戳的 `deriveMessages()`（无法判定跨本地自然日）；或改写 System Prompt（破坏 KV Cache）。

3. **过期纯 `event_cue` 由 IM Server 幂等方法 `expireDueEventCues` 确定性静默收口，由 `TaskExecution`（而非 `ProactiveCoordinator`）按时钟推进触发。**
   - 理由：`ProactiveCoordinator` 仅覆盖开启 `proactive_planning` 且 `lastActivitySeq > 0` 的 `global` Agent，会漏掉关闭主动规划、零对话日、重启后无活动或 `single_thread` 的合法 `event_cue` 责任主体。挂载到 `TaskExecution`（由节点周期 timer + `logicalClock.tickNode` 驱动，按内存记录的最早待过期时间 `nextEventCueExpiryMs` 按需请求）可实现全模式零盲区、零空轮询；同时仅收口满足 `kind === 'event_cue' && expires_at <= now && (!schedule_id || next_check_at <= now)` 的纯事件等待，保留 `external_state`（超期需告知用户）与未到期复合 `schedule_id` 的正常唤醒。
   - 时钟与权限边界：生产环境（及 `IM_PUBLIC_MODE=1`）始终以 IM 服务端时钟为准，仅在非公网隔离 E2E 开启逻辑时钟标记时采信校验后的 `now_iso`；PA 仅自动收口自身拥有直接写权限的私人空间会话（`personal.conversation_id`），绝不绕过共享群外发审查边界。

4. **`wait_asked_user` 作为只读展示投影放在节点/卡片顶层（覆盖 `summary()`、`projectNodeCard()` 与 `get()`），并纳入 `ToolReferences` 投影与 `view="scope"` 递归，杜绝向模型泄漏 36 位裸 UUID。**
   - 理由：与 `created_by` / `assignee` 完全同构，自动复用 `attachHumanAvatars` 补齐头像，不污染持久化 `wait` 对象与变更比对；在 `ToolReferences.projectTaskGraphObject` 中加入 `'wait_asked_user'` 并补齐 `root` / `scope` / `breadcrumbs` / `children` 递归，确保模型看到的全部用户/消息引用统一为 `<= 8` 位短引用。

5. **Web 与 iOS 编辑既有 `waiting` 卡片时支持修改 `wait.reason` / `wait.condition` / `wait.expires_at` 并追踪 `expires_at` 脏状态，详情页采用折行布局与次级样式补齐快捷「关闭」按钮，且同步扩展 iOS 409 逐字段并发合并。**
   - 理由：解决 `<input type="datetime-local">` / `DatePicker` 往返精度失真导致误触 `expires_at` 变更校验的问题；在 IM Server 的 `prepareWaits` + `executeTransaction` 同步放行“未改 `schedule_id` 与负责人时的既有 `waiting` 文本/条件修订”；同时满足 iOS 窄屏防截断与既有逐字段并发合并契约。

## 接口与数据流

### 1. 共享契约、校验与过期收口（`packages/product-contracts` & `apps/im-server`）

```ts
export const TASK_WAIT_KINDS = ['scheduled', 'human_reply', 'event_cue', 'external_state'] as const;
export type TaskWaitKind = (typeof TASK_WAIT_KINDS)[number];

export interface TaskWait {
  reason: string;
  schedule_id?: string | null;
  owner_agent_id?: string | null;
  session_id?: string | null;
  next_check_at?: string | null;
  asked_user_id?: string | null;
  kind?: TaskWaitKind | null;
  condition?: string | null;
  expires_at?: string | null;
  source_message_ids?: string[] | null;
}
```

- **跨端枚举注册（`packages/product-contracts/src/client-parity.ts`）**：在 `CLIENT_CONTRACT_ENUM_SPECS` 新增 `TaskWaitKindContract`（`values: TASK_WAIT_KINDS`）；在 `im-task-http.ts` 扩展 `wait` Zod schema（新增 4 个 `.nullish()` 字段）并在 `details` 补充 `wait_asked_user: actor.nullish()`；运行 `scripts/generate-client-contracts.ts` 同步生成 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `apps/desktop/src/generated_contracts.rs`。
- **IM Server 两段校验（`apps/im-server/src/task-graphs.ts`）**：
  - **结构校验（`validateDocument(doc)`，无 `before` 入参）**：
    - `waitKeys` 扩展为 `['reason', 'schedule_id', 'owner_agent_id', 'session_id', 'next_check_at', 'asked_user_id', 'kind', 'condition', 'expires_at', 'source_message_ids']`。
    - `kind`：非空时校验属于 `TASK_WAIT_KINDS`。
    - `condition`：非空时为去除首尾空白的非空字符串，上限 `300` UTF-16 码元；空串或 `null` 归一化为删除该键。
    - `expires_at`：非空时须为可解析的 ISO 8601 时间字符串（`<= 128` 字符）；`null` 或空串归一化为删除该键。
    - `source_message_ids`：非空时须为字符串数组，最多 `10` 条，每条非空且 `<= 128` 字符，按出现顺序去重。
  - **变更态时间与定时校验（持有 `before` 的 `prepareWaits` 与 `executeTransaction`）**：
    - **`expires_at` 未来界限**：仅当 `n.wait.expires_at` 相对 `old?.wait?.expires_at` 为新增或变更时，校验 `Date.parse(n.wait.expires_at) > Date.now()` 且 `<= Date.now() + MAX_TASK_WAIT_MS`（180 天）；未变更时宽容放行，避免临期/刚过期卡片修改其他字段报错。
    - **未变更 `schedule_id` 的既有 `waiting` 元数据保留**：当 `old?.status === 'waiting' && old.wait?.schedule_id && n.wait?.schedule_id === old.wait.schedule_id && sameActor(old.assignee, n.assignee)` 时：
      1. `prepareWaits` 将客户端可能省略的 `{ owner_agent_id, session_id, next_check_at }` 从 `old.wait` 回填，直接返回 `{ node_id: n.id, wait: { ...n.wait, owner_agent_id: old.wait.owner_agent_id, session_id: old.wait.session_id, next_check_at: old.wait.next_check_at }, preserved: true }`（无需在纯文本条件修订时强依赖在线 `execution.inspect`）；
      2. `executeTransaction`（`task-graphs.ts:1032–1039`）在命中 `checked.preserved === true` 时核对 `schedule_id` 与 `owner_agent_id` 一致后直接接受该保留元数据，豁免 `Date.parse(checked.wait.next_check_at) > Date.now()` 复检；凡新建绑定、更换 `schedule_id` 或变更 `assignee` 仍严格走实时 `execution.inspect` 与未来时间校验。
  - **只读投影**：在 `summary()`（当 `subject.wait?.asked_user_id` 存在时）、`projectNodeCard()` 与 `get()` 返回的节点对象上，统一投影 `wait_asked_user: this.identity({ type: 'user', id: node.wait.asked_user_id })`（由既有 `attachHumanAvatars` 自动补齐头像版本）。
- **中继 RPC `task.execution.expire_waiting` 与通知语义（`apps/im-server/src/{gateway.ts,task-graphs.ts,task-notifications.ts}`）**：
  - 请求：`{ node_id, agent_id, now_iso?, request_id }`（经 `requireAgent` 鉴权）。
  - **时钟边界**：当 `process.env.IM_PUBLIC_MODE === '1'` 或未启用隔离逻辑时钟模式（`process.env.NANO_E2E_LOGICAL_CLOCK !== '1'`）时，忽略客户端 `now_iso`、强制使用 IM 服务端 `new Date().toISOString()`；仅在非公网隔离 E2E 逻辑时钟模式下校验并采信有效 ISO `now_iso`。
  - **PA 与普通 Agent 写边界**：对 PA 仅扫描其拥有直接未审写权限的私人空间会话（`conversation_id === personal.conversation_id`，不触碰共享群任务图，严守 `personal_reviewed_delivery_required`）；对普通 Global / SingleThread Agent 扫描其有写资格的会话中 `assignee.type === 'agent' && assignee.id === actor.id` 的节点。
  - **收口条件与 `taskNotices`**：在单事务内筛选 `node.status === 'waiting' && node.wait?.kind === 'event_cue' && node.wait?.expires_at && Date.parse(node.wait.expires_at) <= Date.parse(effectiveNowIso) && (!node.wait.schedule_id || (node.wait.next_check_at && Date.parse(node.wait.next_check_at) <= Date.parse(effectiveNowIso)))` 的节点；置 `node.status = 'closed'`、`delete node.wait`、`node.change_note = '等待窗口已过，自动收口'`、`node.updated_by_actor = { type: 'agent', id: actor.id }`。
  - **`taskNotices` 精确语义**：
    1. 当 `old?.status === 'waiting' && old.wait?.kind === 'event_cue' && n?.status === 'closed' && actor?.kind === 'agent' && actor.id === old.assignee?.id` 且变更说明表明过期自动收口时：从 `attention` 剔除 `'agent:' + actor.id`（抵消 `L43` 的 `add(old?.assignee)`），并将状态文案设为 `'等待窗口已过（已关闭）'`；
    2. 对 `L78` 的 `note('wait', ...)` 增加守卫 `if (old && n.status === 'waiting' && JSON.stringify(old.wait) !== JSON.stringify(n.wait))`——离开 `waiting` 状态时清除 `node.wait` 是正常清理，不再附加自相矛盾的“等待条件或下次检查时间已更新”。

### 2. 短引用映射、过期驱动与跨窗恢复数据流（`packages/personal-assistant` & `packages/dsh-integration`）

- **`ToolReferences` 完整覆盖（`packages/personal-assistant/src/tool-references.ts`）**：
  - `resolveTaskWaitInput`：保留既有 `asked_user_id` 解析，同时若 `Array.isArray(obj.source_message_ids)`，对其中每项字符串调用 `this.resolveMessageId(agent, item)`（兼容无前缀 8 位 hex 短引用与原始长 ID）。
  - `projectTaskGraphObject`：
    1. `actorField` 扩展为 `['created_by', 'updated_by_actor', 'assignee', 'wait_asked_user']`；
    2. `out.wait` 投影新增 `if (Array.isArray(w.source_message_ids)) w.source_message_ids = w.source_message_ids.map(item => typeof item === 'string' ? this.messageRef(agent, item) : item)`；
    3. 递归投影对象键补齐 `root`、`scope`（单对象）与 `breadcrumbs`、`children`（数组），确保默认 `task_graph(action="get", view="scope")` 零 36 位 UUID 泄漏。
- **`TaskExecution` 节点侧投影与过期驱动（`packages/personal-assistant/src/task-execution.ts` & `apps/node/src/main.ts`）**：
  - `snapshotAdmitted`：构造返回项时通过 `refs` 投影 `item.wait`（`asked_user_id -> refs.userRef`、`source_message_ids -> refs.messageRef`），完整保留 `reason / kind / condition / expires_at / schedule_id / next_check_at / owner_agent_id / session_id`；同步计算并缓存该 Agent 的 `nextEventCueExpiryMs`（所有活跃 `kind === 'event_cue'` 且满足无未到期 `schedule_id` 条件的最小 `Date.parse(expires_at)`，无则清除）。
  - `expireDueEventCues(nowMs)`：遍历所有已启用且启用了 `task_graph` 的 Agent（含 `global` 与 `single_thread`，不要求 `proactive_planning` 或 `lastActivitySeq > 0`），仅当 `nextEventCueExpiryMs` 未初始化（首次恢复/启动检查一次）或 `nowMs >= nextEventCueExpiryMs` 时调用 `relay.request('task.execution.expire_waiting', { node_id, agent_id, now_iso: new Date(nowMs).toISOString(), request_id })`，若有过期节点被关闭则触发 `this.changed(agentId, false)` 刷新缓存；由独立 `unref()` 周期 timer（60s，逻辑时钟模式下禁用）及 `apps/node/src/main.ts` 的 `logicalClock.tickNode(nowMs)` 驱动。

```mermaid
sequenceDiagram
  participant U as 用户 / Inbox 观察流 / 外部事件
  participant IM as IM Server (task-graphs)
  participant TE as Node (TaskExecution + ToolReferences)
  participant DRV as DSH (TaskExecutionDriver)
  participant LLM as Root Agent 主会话

  Note over LLM: 对话满窗触发 compact-checkpoint
  U->>LLM: 新消息 / 唤醒到达 (ordinary)
  DRV->>TE: product.task_execution.snapshot
  TE->>IM: task.execution.snapshot
  IM-->>TE: doing + waiting 节点（含完整 wait）
  TE->>TE: ToolReferences 投影 asked_user_id(u_xxx) & source_message_ids(8位hex)
  TE-->>DRV: TaskExecutionSnapshot
  DRV->>DRV: 扫 snapshotEvents()+surface.nodes：compact-checkpoint 后尚无 assistant/message 且尚无 task-recovery
  DRV->>LLM: 注入单次 <active-task-checklist trigger="post-compaction"> (channel='task-recovery')
  LLM->>LLM: 核对 condition & source_message_ids，执行 5 态裁决
  alt 命中条件 (Act)
    LLM->>IM: read_messages(message_id="01abc2ef") 核对原话
    LLM->>U: send_message 交付结果 (status="sent")
    LLM->>IM: task_graph(apply: status="done") 当步退役 + schedule_delete(若有)
  else Wait / Satisfied / Invalidated
    LLM->>IM: 保持 waiting 或静默置 done / closed
  end
```

### 3. Agent Context 设计与生命周期核查

本次改动影响主会话的任务执行/恢复输入、`task_graph` 工具定义、随包 Skills 与 `Dreaming` 提示词：

- **Consumer**：
  1. **Global / PA 主会话**与 **启用 `task_graph` 的 SingleThread 主会话**：消费 `task_graph` 工具定义、随包 `nano-ongoing-work` / `nano-proactive-care` Skill、`TaskExecutionDriver.prompt()` 产出的 `task-execution` / `task-reminder`、以及换窗/防漂移时注入的 `<active-task-checklist>`（`channel: 'task-recovery'`）。
  2. **Dreaming 整合者（Stage 2）**：消费更新后的 `dreaming-prompts.ts` 与 `nano-memory` Skill。
- **Context Lifecycle**：
  - **`TaskExecutionDriver.prompt()` 全字段透传（`packages/dsh-integration/src/task-execution.ts:196`）**：同步透传 `wait` 的全部字段（`reason`、`kind`、`condition`、`expires_at`、`source_message_ids`、`schedule_id`、`next_check_at`、`asked_user_id`），使 `doing` 与 `schedule` 定时复查唤醒均能读取完整条件与原话短引用。
  - **触发与去重（基于 `snapshotEvents()` + `surface.nodes` 与 `index.ts` 注入的 `timeZone()`）**：
    - **`trigger="post-compaction"`**：逆序扫描 `agent.session.snapshotEvents()` 中位于 `surface.nodes` 的可见事件，定位最近的 `compact-checkpoint`（seq 为 `cpSeq`）。仅当 `cpSeq` 存在、未在内存 `recoveredCheckpointSeq` 中处理过、且在 `cpSeq` 之后**尚无任何 `assistant/message` 且尚无 `task-recovery` / `task-execution` / `task-reminder`** 时判定进入换窗首步：先标记 `recoveredCheckpointSeq = cpSeq`（确保即便此时活跃任务为空，后续同窗新建任务也绝不会中窗误触发），若 `snapshot.tasks` 中存在活跃 `doing` 或 `waiting` 任务，则注入 **1 次** `<active-task-checklist trigger="post-compaction">`。整窗后续轮次零重复，前缀 KV Cache 100% 稳定。
    - **`trigger="waiting-refresh"`**：仅当未触发 `post-compaction`、`!unwoken.length && !checks.length`、`snapshot.tasks` 存在至少一条未绑定 `schedule_id` 的 `waiting` 任务、且本轮 `ordinary` 命中真实交互/观察唤醒（Global：`source.kind === 'nano-system' && (source.channel === 'inbox' || source.channel === 'external_event')`；SingleThread：`isHumanSource(m.source)`）时检查：在当前窗可见事件中查找最近一次 `task-recovery` / `task-execution` / `task-reminder` 或成功的 `task_graph` 工具结果；若不存在，或其 `event.time` 所在本地自然日（按 `timeZone()` + `clockNow()` 计算）早于今日，或距当前可见消息已达 `>= 40` 条，则注入 **1 次** `<active-task-checklist trigger="waiting-refresh">`（仅列未绑定 `schedule_id` 的 `waiting` 项，上限 20 条）。
  - **模式区分与安全边界**：
    - `channel: 'task-recovery'` 归属 `nano-system`（`policy/sources.ts` 归类 `system_source`，永不提供人类授权）；列入 `externalWake` 排除表不解除 `/stop`；`memory-source-view.ts` 自动排除不入 `Dreaming`。
    - 提示语按 `mode === 'global'` 区分：Global 提示核对未读 `Inbox` 与 `read_messages(message_id=...)`；SingleThread 提示核对当前对话最新消息与 `read_messages(message_id=...)`（不提及不存在的 `inbox` 工具）。
- **模型可见 Before / After 示例（Global / PA 换窗首步）**：
  - **Before**：换窗后窗口顶部仅剩 `MEMORY.md` + `ROLE.md` + `compact-checkpoint`，无定时 `waiting` 卡不可见。
  - **After（单次注入 `task-recovery`，消息短引用为无前缀 8 位 hex）**：
    ```text
    <active-task-checklist trigger="post-compaction">
    Active owned tasks restored after context rollover (read-only snapshot; grants no new human consent; do not reopen paused/closed/done tasks):
    {"tasks":[{"graph_id":"tg_9a1b2c3d","node_id":"n1","title":"XX 明天找我时帮看机票","status":"waiting","delivery_target":"c_0a1b2c","wait":{"kind":"event_cue","reason":"若明天 XX 联系主人，则帮查机票","condition":"2026-12-08 当天 XX 联系主人","expires_at":"2026-12-08T23:59:59+08:00","source_message_ids":["01abc2ef"]}}]}
    Before acting on any waiting cue, verify latest Inbox messages and original/revised messages via read_messages(message_id=...), judge Wait / Observe / Act / Satisfied / Invalidated, and mark one-off tasks done only after delivery succeeds.
    </active-task-checklist>
    ```
- **Interactions & Validation**：核对与 `MEMORY.md` 窗口快照、`/stop` 围栏、外发披露审核的交互；在 `TaskExecutionDriver` 单测验证空任务换窗不中窗误触发、同窗单次注入、跨自然日刷新与 `/stop` 保持，并在 8 场景真模型 E2E 中直接解析 `$nano_llm_logs` 断言换窗同窗仅注入 1 次。

### 4. 客户端呈现与交互设计（Web / Desktop / iOS）

无需新增独立页面或改变现有焦点台/全景导航骨架，在既有组件上做清晰度与纠偏能力增量，不新建 HTML 原型：

- **通用显示规则（Web 与 iOS 一致）**：
  - 状态徽章严格维持「等待中」，按有效类型 `effectiveWaitKind(wait)`（显式 `wait.kind` 优先；缺省按 `asked_user_id -> human_reply`、`schedule_id || next_check_at -> scheduled` 兼容推断）在徽章旁与详情区分呈现：
    - `scheduled`：下次复查时间（`next_check_at`）+ 等待说明 + 定时健康诊断；
    - `human_reply`：等待成员名（优先 `wait_asked_user?.display_name`，兜底“对方”）+ 待答复问题；
    - `event_cue`：「触发条件」标签 + `wait.condition || wait.reason` + 可选「截至 MM/DD HH:mm」（`expires_at`）+ 可选复合「下次复查」；
    - `external_state`：「外部状态」标签 + `wait.condition || wait.reason` + 可选「下次复查」与「截至」。
- **编辑器脏追踪与详情交互布局**：
  - **编辑既有 `waiting` 卡片**：Web `TaskEditor` 与 iOS `TaskEditorView` 在编辑当前为 `waiting` 且保持状态仍为 `waiting` 的节点时，展示可编辑的「等待说明（`reason`）」「触发/解除条件（`condition`）」「截止时间（`expires_at`）」；当用户把状态切离 `waiting` 时立即隐藏等待区且 `update_task` 不附带 `wait`。
  - **`expires_at` 精度保护（防误触过时校验）**：Web（`<input type="datetime-local">`）与 iOS（`DatePicker`）均维护独立 `expiresDirty` 状态——用户未触碰截止时间控件时原样透传 `old.wait.expires_at` 原始 ISO 字符串；显式点「清除截止时间」时传 `null`；仅用户实际改选时间时才序列化新 ISO 字符串；同时原样保留 `kind`、`asked_user_id`、`source_message_ids` 与未变更的 `schedule_id`。
  - **iOS 409 逐字段并发合并**：在 `src/IM/ios/NanoIM/Features/Tasks/TaskModels.swift` 的 `TaskEditField` 与 `TaskConflict` 同步扩展 `waitReason`、`waitCondition`、`waitExpiresAt`，确保 409 冲突刷新时逐字段比对并保留用户本地对等待条件的编辑。
  - **详情快捷「关闭」按钮与窄屏布局**：Web `TaskDetailDrawer`（`flex-wrap`）与 iOS `TaskGraphView`（将原单行 `HStack` 改为支持自动折行的流式/双行分组布局，避免 375pt iPhone 屏尤其英文文案挤压截断）在保留「恢复推进 / 暂缓 / 先存着」同时，增加次级弱化样式（muted/secondary 边框，与主按钮区分防误点）的快捷「关闭」按钮（置 `status: 'closed'`）。
  - **iOS 存量一致性顺手修复**：消除 `TasksView.swift` `needsYouCard` 重复渲染两次 `wait.reason`，并将 `TaskWaitView.hasTimer` 统一为 `wait?.schedule_id != nil || wait?.next_check_at != nil || health != nil` 对齐 Web。

## 五端对齐矩阵

| 平台 | 处置方式 | 具体落点与验证投影 |
| --- | --- | --- |
| `Web` | `native-sync` | `src/IM/frontend/src/features/tasks/{task-wait.tsx,task-focus-desk.tsx,task-detail-drawer.tsx,task-editor.tsx,task-stage-spine.tsx}`、`message-task-cards.tsx`、`i18n/`；单测（含 `expiresDirty` 精度保护与四类渲染）+ 隔离栈浏览器实测焦点台、详情、编辑条件与关闭（含窄屏）。 |
| `Desktop (macOS)` | `shared` | 主窗口直接复用 `src/IM/frontend` 构建产物，并随 `scripts/generate-client-contracts.ts` 同步更新 `apps/desktop/src/generated_contracts.rs` 枚举定义；无原生 Electron IPC/托盘改动，由 Web 实测与构建校验覆盖。 |
| `Desktop (Windows)` | `shared` | 同上，直接复用 `src/IM/frontend` WebView 与共享生成契约 `apps/desktop/src/generated_contracts.rs`，无 Windows 原生宿主差异。 |
| `iOS` | `native-sync` | `src/IM/ios/NanoIM/Features/Tasks/{TaskModels.swift,TaskPresentation.swift,TasksView.swift,TaskGraphView.swift,TaskEditorView.swift}`、`TaskEmbeddedCardsView.swift` 及由 `scripts/generate-client-contracts.ts` 生成的 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift`；Swift 契约与单元测试覆盖解码、409 逐字段并发合并、`expiresDirty` 透传与四类展示。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `packages/product-contracts`、`apps/im-server`、`packages/personal-assistant`、`packages/dsh-integration`、`apps/node` 及随包内置 Skills；全套单测/集成测 + 隔离 `--profile daily` 8 场景真模型 E2E 验证（不依赖平台特有 API，三系统同构）。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
| --- | --- | --- | --- |
| **G1：代码、契约与模型上下文审查** | 1) 共享 `TaskWait` 契约、IM 两段校验/过期收口、短引用映射（含 `view="scope"` 与 `wait_asked_user`）、换窗首步恢复去重与五端（含生成契约与 iOS 409 合并）实现是否完整闭合、无权限与 KV Cache 回归？<br>2) 换窗恢复 `<active-task-checklist>`、`task-reminder` 全字段透传、`task_graph` 工具描述、更新后的随包 Skills 与 `Dreaming` 提示词在当轮 LLM 真实输入中是否语义清晰、无模式错配（SingleThread 不提 Inbox、短引用无 `m_` 前缀）且参数可直接调用？<br>3) 最终归并的 3 份 delta-spec 是否与代码一致？ | `change-code-review` + `agent-context-review`（合并同组，实施完成后） | 核对 diff、单测/构建结果、`scripts/check_platform_parity.py`、`scripts/docs-check`，并亲自读取 8 场景隔离 E2E 产出的 `$nano_llm_logs` / DSH session 原始出站请求（确认换窗首步单次注入、无裸 UUID、`task-reminder` 含完整 `wait`）与 `MEMORY.md` / `proactivity-signals.md` 产物。 |
| **G2：真实 8 场景产品旅程与前端体验审查** | 1) 在 `--profile daily`（全员 `codexOAuth:gpt-6.2-sol` / `high` + Auto Gate `codexOAuth:gpt-6-luna`）隔离栈下，全部 8 类用户场景是否真实跑通（防早产、换窗不丢、复合提前截胡与防马后炮、外部状态静默巡检、改期不误发、无指令宏观备料、禁区 0 建卡与两次成规、全局数字员工多人隔离与原路闭环）？<br>2) Web IM 任务焦点台、详情抽屉与编辑器对 4 类等待的呈现、条件修改（含未触碰 `expires_at` 不报错）与快捷关闭在桌面与窄屏是否清晰无挤压？ | `product-journey-review` + `frontend-experience-review`（共享同一隔离运行现场，实施完成后） | 复用同一隔离 `--profile daily` 实例（`$IM_URL` / `.e2e-daily.json` / `NANO_E2E_LOGICAL_CLOCK_SOCKET`），运行 `scripts/verify_prospective_waiting_8_scenarios.py` 并通过真实浏览器检查 Web IM 焦点台/详情/编辑流程与窄屏布局，结束按规则回收隔离资源。 |

## 契约层增量 (delta-spec)

- **Gateway Task Graphs**：[`docs/specs/gateway/task-graphs.md`](../../specs/gateway/task-graphs.md) → 对应增量见 [specs/gateway/task-graphs.md](specs/gateway/task-graphs.md)（`MODIFIED`：`waiting` 四类结构化与过期收口、`Task 恢复` 保留换窗不自拍续跑不变量并增加换窗首步清单恢复与超长同窗防漂移）。
- **Gateway Agent Capabilities**：[`docs/specs/gateway/agent-capabilities.md`](../../specs/gateway/agent-capabilities.md) → 对应增量见 [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)（`MODIFIED`：`Dreaming` 严禁 `one-off` 写入长期主动偏好、正向触发清晰区分条件与介入方式、过期等待自动收口不计负反馈）。
- **IM Task Graphs**：[`docs/specs/im/task-graphs.md`](../../specs/im/task-graphs.md) → 对应增量见 [specs/im/task-graphs.md](specs/im/task-graphs.md)（`MODIFIED`：多端四类等待信息清晰呈现、支持纠偏编辑条件与快捷关闭）。
- **Gateway Personal Agent / Global Agent / IM iOS Client**：`no spec delta`（PA 与全局数字员工两阶段主动唤醒、原会话归属与多人作用域契约未被推翻，iOS 客户端沿用 `docs/specs/im/task-graphs.md` 权威契约）。

## 风险与回退

- **风险 1：模型创建条件型 `waiting` 时未将 `assignee` 设为自己，导致该卡不进入 `task.execution.snapshot`。**
  - 缓解：在 `task-graph-schema.ts`、`nano-ongoing-work` 与 `nano-proactive-care` 明确要求 Agent 为自己负责监控的 `waiting` 卡片设置 `assignee: { type: "agent", id: <self> }`；在 8 场景真模型 E2E 中直接断言 `gpt-6.2-sol` 实际落库的 `assignee` 与 `wait` 字段。
- **风险 2：换窗恢复消息被误当成普通外部输入，解除 `/stop` 或污染 `Dreaming` 记忆。**
  - 缓解：`channel: 'task-recovery'` 明确列入 `TaskExecutionDriver` 的 `externalWake` 排除表，且 `memory-source-view.ts` 自动跳过；通过专项单测验证 `/stop` 后换窗恢复不自动重启任务、`Dreaming` 轨迹不包含 `task-recovery`。
- **风险 3：编辑带 `schedule_id` 的复合 `waiting` 卡的文字条件时，因节点短暂离线或 `next_check_at` 临近导致 `schedule` 校验失败。**
  - 缓解：IM Server 在 `prepareWaits` 与 `executeTransaction` 双段对未变更 `schedule_id` 与 `assignee` 的纯文本/条件/截止修订返回并接受 `preserved: true` 保留元数据，仅在新增或更换 `schedule_id` 时强制实时核验。
- **回退方案**：所有新增 `wait` 字段均为可选，回滚代码后存量 `schema_version: 2` 任务图保持可读（旧版前端忽略未知字段，旧版 IM 仅需回滚提交即可无损恢复，无不可逆数据库结构变更）。

## 一次性部署迁移

无。所有新增 `wait` 字段均为可选兼容扩展，历史任务图与既有 `MEMORY.md` 随后续正常对话与夜间 `Dreaming` 平滑演进，无需停机或一次性迁移脚本。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
| --- | --- | --- | --- |
| 隔离 IM + Node Gateway（`--profile daily`，含 `NANO_E2E_LOGICAL_CLOCK_SOCKET` 与 `NANO_E2E_LOGICAL_CLOCK=1`） | `"$REPO_ROOT/scripts/e2e-down.sh" --wt "$WT_ROOT"` | `NANO_E2E_LOGICAL_CLOCK=1 NANO_E2E_LOGICAL_CLOCK_SOCKET="$WT_ROOT/.e2e-clock.sock" "$REPO_ROOT/scripts/e2e-up.sh" --profile daily --wt "$WT_ROOT"` | `source "$WT_ROOT/.e2e-ports.env" && curl -fsS "$IM_URL/openapi.json" >/dev/null && test -S "$WT_ROOT/.e2e-clock.sock" && cat "$WT_ROOT/.e2e-daily.json"` |

**Review 驱动方式**：
1. 静态与单测/契约校验：运行 `pnpm build`、各受影响包 Vitest（`product-contracts`、`im-server`、`personal-assistant`、`dsh-integration`、`src/IM/frontend`）、`scripts/check_platform_parity.py`、`scripts/docs-check` 与 iOS `swift test`（macOS 可用时）。
2. 8 场景真模型产品旅程验收：在隔离 `--profile daily` 栈（P / E / Q / PA 全员 `codexOAuth:gpt-6.2-sol` / `high`，Auto Gate / PA 审核 `codexOAuth:gpt-6-luna`）上运行 `python3 scripts/verify_prospective_waiting_8_scenarios.py --wt "$WT_ROOT"`（场景 1/3 通过 `/compact` 或原生 `new_context` / 隔离小 `context_window` 确定性触发真实 `compact-checkpoint`，脚本同时解析 `$nano_llm_logs` / DSH session 轨迹断言换窗同窗内 `<active-task-checklist>` 精确出现 1 次），并在浏览器访问 `$UI_URL`（测试账号 `nano` / `nano1234`）核验 4 类等待卡片展示、条件修改与快捷关闭。
3. Context 审查：读取该轮验收保存的 `$nano_llm_logs` / DSH session 原始请求，亲自核查换窗首步 `<active-task-checklist>`、同窗去重、无前缀 8 位 hex 短引用 `read_messages` 回查、`task-reminder` 全字段透传、`MEMORY.md` 不含 `one-off` 及 `proactivity-signals.md` 归因。

**验收前置**：
- 本机通过 `python3 scripts/dev_host.py check`，且 `codexOAuth:gpt-6.2-sol`（`high`）与 `codexOAuth:gpt-6-luna` 模型通道可用。
- iOS 原生编译/测试需本机 Xcode / `swift test` 可用；Web 实测需隔离 `$UI_URL` 与浏览器自动化工具可用。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
| --- | --- | --- | --- | --- | --- |
| `M1-prospective-waiting-and-proactive-memory` | 前瞻性条件等待、跨窗恢复、冷热记忆分层、多端呈现与 8 场景真模型验收 | 无 | 1 | `packages/product-contracts/src/{task-graphs.ts,im-task-http.ts,task-execution.ts,client-parity.ts}`、`scripts/generate-client-contracts.ts`、`apps/im-server/src/{task-graphs.ts,task-notifications.ts,gateway.ts}`、`packages/personal-assistant/src/{tool-references.ts,task-execution.ts}`、`packages/personal-assistant/assets/skills/{nano-ongoing-work,nano-proactive-care,nano-memory,nanoassistant-docs}/`、`packages/dsh-integration/src/{task-execution.ts,index.ts,features/task-graph-schema.ts,features/task-graphs.ts,knowledge/dreaming-prompts.ts}`、`apps/node/src/main.ts`、`apps/desktop/src/generated_contracts.rs`、`src/IM/frontend/src/features/tasks/`、`src/IM/frontend/src/features/chat/components/message-task-cards.tsx`、`src/IM/frontend/src/i18n/`、`src/IM/ios/NanoIM/Features/Tasks/`、`src/IM/ios/NanoIM/Features/Chat/TaskEmbeddedCardsView.swift`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`scripts/verify_prospective_waiting_8_scenarios.py` 及对应测试 | **`[reviewer]`**：1) 在 `--profile daily`（全员 `codexOAuth:gpt-6.2-sol` / `high` + Auto Gate `codexOAuth:gpt-6-luna`）隔离栈通过全部 8 类用户场景（单次 `event_cue` 防早产/确定性换窗不丢/命中晚绑定退役/下午不重复/改口撤回/零对话日过期静默收口；`event_cue + schedule` 提前截胡删闹钟、到点前回复防马后炮、真未回兜底；`human_reply` 零轮询且换窗后极简回复接续；`external_state` 静默巡检与变更触发；`scheduled` 改期原位替换且旧时间不误发；冷策略规则触发夜间备料早报；显式禁区零建卡零提醒与隐式两次成规；全局数字员工私聊条件等待不串群且单人局部边界不关团队职责）；2) Web IM（含窄屏）及原生 iOS 契约清晰呈现四类等待关键信息（不改变统一「等待中」徽章，详情操作行窄屏不挤压），支持用户修改等待条件/截止时间（未改截止时间不误报）或快捷关闭且关闭后不再触发；3) 读取当轮模型请求原件确认换窗恢复仅注入一次且前缀缓存稳定、无裸 UUID 泄漏、无前缀 8 位 hex 短引用可直接调用、`task-reminder` 透传完整 `wait`、`MEMORY.md` 不收录 `one-off` 事项且过期收口不污染负反馈池。<br>**`[worker]`**：1) `pnpm build`、全部受影响包单测/集成测（覆盖 `wait` 四类两段校验与未变 `schedule_id` 保留、`wait_asked_user` 投影、短引用含 `view="scope"` 双向映射、`expireDueEventCues` 幂等与 PA 写边界/时钟边界及 `taskNotices` 语义、`TaskExecutionDriver` `prompt()` 透传/换窗首步单次注入/空任务换窗不误触/跨日刷新与 `/stop` 保持、`Dreaming` 提示与校验、Web 任务组件与 `expiresDirty` 编辑器测试、iOS `swift test` 含 409 逐字段并发合并、以及 `scripts/generate-client-contracts.ts` 零漂移）全绿；2) `scripts/check_platform_parity.py` 与 `scripts/docs-check` 通过；3) 交付可重复执行的 `scripts/verify_prospective_waiting_8_scenarios.py`（含确定性换窗触发与 `$nano_llm_logs` 单次注入断言）并在隔离栈实跑全绿，保留脱敏验收摘要与日志定位，完成隔离资源回收。 |
