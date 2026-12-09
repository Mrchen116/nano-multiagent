# Design Review — feat-913-ai-collab-pair-avatar

## Round 1

- **Reviewer**: independent Gate 2 Design Reviewer (`change-design-reviewer` + `frontend-experience-review` design mode)
- **Target**:
  - `docs/changes/feat-913-ai-collab-pair-avatar/spec.md`
  - `docs/changes/feat-913-ai-collab-pair-avatar/design.md`
  - `docs/changes/feat-913-ai-collab-pair-avatar/specs/im/web-chat-ux.md`
  - `docs/changes/feat-913-ai-collab-pair-avatar/specs/im/ios-client.md`
  - 用户已审阅确认的视觉对比图（`pair-avatar-design-preview.png`）
- **review_mode**: `full`
- **mode_reason**: 首轮 Gate 2 独立设计审查，按流程完整核对现状断言、生产装配入口、关键决策、前端体验与视觉方案、delta-spec 忠实度、五端对齐矩阵、审查安排、Runbook 与 Milestone。
- **started_at**: `2026-12-09T20:48:40+09:00`
- **completed_at**: `2026-12-09T20:55:30+09:00`
- **duration**: `6m50s`

### Verdict

**Issues Found** — `0 CRITICAL` / `3 WARNING`

---

### Coverage 与证据

#### 1. 现状断言与实际生产装配入口核实

逐项对照 worktree 源码（`/Users/czj/Repos/nano-multiagent/.worktrees/feat-913-ai-collab-pair-avatar`）核实：

- **后端标题顺序与只读观察边界**：
  - `apps/im-server/src/conversation-name.ts:28` 确认 `type === 'direct'` 标题按 `members.filter(member => member.id !== readerId).map(member => member.display_name).join(' ↔ ')` 生成；`apps/im-server/src/messaging.ts:208,331` 确认 `participants` 与 `members` 保持同一 `ORDER BY cp.rowid` 顺序。
  - `apps/im-server/src/conversation-access.ts:30-45,128` 确认 `is_observer` 仅针对 `type === 'direct'`、2 位参与者且读者非成员的会话（`agent-agent` 或「他人 ↔ 本人 PA」）。
- **Web 生产入口与全部调用点**：
  - `src/IM/frontend/src/features/chat/chat-workspace-page.tsx:666,2042,2094,2143,2288` 确认 `workspaceActors` 将会话参与者注入 `<AvatarIdentities source="members">`，并挂载 `ConversationSidebar`、`MessagePane`、`PendingConversationPane`。
  - 全局检索 `directAvatarId` / `GroupAvatar` 确认全部 4 处会话级头像调用点均已被 `design.md` 覆盖：`conversation-sidebar.tsx:119-120`（列表行）、`conversation-sidebar.tsx:567`（消息搜索命中行）、`message-pane.tsx:1144,1235-1237`（桌面聊天顶栏）、`pending-conversation-pane.tsx:32-34`（桌面加载占位顶栏）。`public-groups-modal.tsx:33` 仅展示公开群、`in-app-toast.tsx` 不展示会话头像，无遗漏调用点。
  - `message-pane.tsx:1138-1156,1239` 核实 `directAgent` 确未排除 `is_observer || direct_kind === "agent-agent"`，且增加该守卫后同时保护桌面端头像点击与移动端标题点击，不影响时间线单条消息头像点击（`message-pane.tsx:1113-1135`）。
  - `global.css:1245-1269,1720-1728` 核实 `.chat-sidebar-row`（常规透明底落在 `--im-sidebar: #ffffff`、`:hover` 为 `var(--im-hover)`、`--active` 与 `--active:hover` 为 `#f1f1f1`，选择器优先级正确）与 `.chat-pane-header`（`var(--im-surface)`）；Web 无暗色主题切换，CSS 自定义变量 `--im-pair-cutout` 机制成立。
  - `person-avatar-consistency.test.tsx:37-41` 锁定 `<Avatar>` 的公开 Props 为 `"id" | "size" | "status"`；新增独立 `PairAvatar` 与 `ConversationAvatar` 而不扩写 `Avatar` Props，避免破坏既有契约。
- **iOS 生产入口与调用点核实**：
  - `src/IM/ios/NanoIM/UI/AvatarIdentity.swift:83-89,104-160` 与 `AssistantPortrait.swift:4-50,92-157` 核实 `AvatarIdentity.conversation(_:selfID:)` 现状仅取单 peer，且 `portrait-personal-{0..3}` / `portrait-agent-{0..3}` 均配置为 `preserves-vector-representation: true` 与 `template-rendering-intent: "template"`。
  - `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift:33-36,344` 核实 `directContact` 确未排除 `is_observer == true || direct_kind == "agent-agent"`；消息级 `openActivity`（line 856）独立不受影响。
  - `src/IM/ios/NanoIM/Features/Chat/ChatInfoView.swift:71-81,257-288` 核实 `identityHeader` 确对 `is_observer == true` 单独手写了 `HStack(spacing: -15)` 且未过滤 `selfID`，收口到 `AvatarView(id: .conversation(chat, selfID: store.user.id), size: 64)` 合理。
  - `ChatListView.swift:242`、`NanoIMApp.swift:506`、`TaskEditorView.swift:275` 确均调用 `AvatarView(id: .conversation(...))`；但核实发现 `ChatStore.swift:1572` 禁止观察会话触发前台横幅、`TaskEditorView.swift:244` 仅加载 `can_write == true` 会话（详见 `R1-W2`）。

#### 2. 架构判断（职责、依赖方向与复用）

- **职责与边界**：变更严格收敛在客户端视图与本地身份解析层（Web `avatar.tsx` / `assistant-portrait.tsx` 及 3 个聊天面板，iOS `AvatarIdentity.swift` / `AssistantPortrait.swift` 及 `ConversationView` / `ChatInfoView`），不触及 `packages/dsh-integration`、`apps/node` 或 `apps/im-server`，完全符合 `AGENTS.md` 架构红线。
- **复用对比**：
  - Web 新增 `ConversationAvatar` 收口 4 处重复的 `group / direct` 分支，复用现有 `IdentityDirectory`、`useUserAvatarUrl`、`AssistantPortrait` 与 `GroupAvatar`，消除各调用点分散判断的维护成本；
  - iOS 扩展 `AvatarIdentity` / `AvatarFace` 支持 `.pair` 并在 `AvatarDirectory.resolve(_:)` 中递归解析两子身份，而非在视图层各自拆分或冻结静态快照，保证了联系人加载与自定义头像变更后的实时同步刷新。
- **接口一致性缺口**：`design.md` 中 `AssistantPortrait` 隔断轮廓参数在「关键决策 2」与「接口与数据流」写了两种不兼容签名（详见 `R1-W1`）。

#### 3. 前端体验与视觉设计判断（`frontend-experience-review` 设计模式）

- **原型边界**：用户明确要求出图对照并已审阅 `pair-avatar-design-preview.png` 拍板方案 1，无需强求额外 `prototype.html`。
- **实际画面观察与判断**：审阅 `pair-avatar-design-preview.png`（Web 1:1 侧栏/顶栏、2× 白底/选中灰底放大与 iOS 42×42 列表）确认：
  - 方案 1 准确解决“AI 协作列表全员撞脸 Personal Agent”的核心识别障碍；固定等宽槽位（Web 36/34px、iOS 42/64pt）保证与上方置顶单聊及下方群聊行标题左缘严格对齐；
  - 左上 `A`、右下 `B` 与标题 `A ↔ B` 顺序一致，降低图文对照成本；无底衬剪影在 36px 下比方案 2（圆底盘）面部清晰度明显更优；Agent `0.72` / 真人 `0.62` 的体量配平在 `Agent ↔ Agent`、`真人首字 ↔ PA`、`真人照片 ↔ PA` 组合中均协调；
  - 白底与 `#f1f1f1` 选中灰底上的轮廓隔断无硬边白环穿帮；
  - 需在实施期补充覆盖**真人在右下前景（`PA ↔ 真人`）**及中文双字首字母在 22px 圆章内的可读性核验（见 `R1-R2`）。

#### 4. Delta-Spec、五端对齐矩阵、审查安排与 Runbook

- **Delta-Spec (`specs/im/web-chat-ux.md`)**：准确锚定 `docs/specs/im/web-chat-ux.md` 的 `Network 展示 Agent 私聊并标识只读`，完整保留原 4 个 Scenario，增量条款聚焦用户可观察结果（不锁死 CSS 变量或像素比），与 `聊天身份与群聊选择信息清楚可辨` 及窄屏顶栏隐藏头像规则无冲突。
- **Delta-Spec (`specs/im/ios-client.md`)**：准确锚定 `docs/specs/im/ios-client.md` 的 `iOS 独立客户端保持 IM 业务与权限契约` 并保留其余 4 个 Scenario，但在 `聊天输入和身份延续 Web 体验` 中将只读观察会话写入「横幅」「关联会话」，与同文档 `前台提醒与后台限制明确`（只读观察会话始终不触发前台轻提示）及 `TaskEditorView` 仅列可写会话存在契约张力（详见 `R1-W2`）。
- **五端对齐矩阵 & 文档门禁**：在 worktree 运行 `python3 scripts/check_platform_parity.py` 与 `./scripts/docs-check` 均通过；五端处置（Web `shared`、Desktop macOS/Windows `shared`、iOS `native-sync`、Node `platform-exempt`）准确。
- **审查安排与 Milestone**：单一编组 `code-and-experience-review`（`change-code-review` + `frontend-experience-review`）覆盖本改动全部核心风险且无冗余 Gate；但 `Runbook for Reviewer` 缺少 Web 视觉核验在仅有 `vite dev --port 4179` 时如何注入认证与会话/受保护头像数据的明确驱动方式（详见 `R1-W3`）。

---

### 历史问题闭环

首轮审查（Round 1），无历史遗留问题。

---

### Issues

#### `R1-W1` [WARNING] `design.md` 中 `AssistantPortrait` 轮廓隔断接口签名自相矛盾

- **位置**：`docs/changes/feat-913-ai-collab-pair-avatar/design.md` 第 73 行（关键决策 2）与第 96 行（接口与数据流）
- **证据**：
  - 第 73 行写明：`AssistantPortrait` 新增可选 `cutoutColor?: string`，在主体路径底层绘制一条 `strokeWidth="12" strokeLinejoin="round"` 的同形状轮廓路径，默认取 `var(--im-pair-cutout, var(--im-surface, #ffffff))`。
  - 第 96 行写明：`AssistantPortrait` 新增可选 `cutout?: boolean`（为真时在主体 `<path>` 下方叠加 `stroke="var(--im-pair-cutout, var(--im-surface, #ffffff))"` 的隔断轮廓）。
- **未修后果**：实施者与后续 code reviewer 面对同一组件的两种不同 prop 契约（布尔开关 vs 颜色字符串）。鉴于 Web 隔断色已由容器层 CSS 变量 `--im-pair-cutout` 统一驱动，建议两处统一收口为 `cutout?: boolean`（或在确需覆盖颜色时统一写明单一签名）。

#### `R1-W2` [WARNING] iOS 需求、delta-spec 与 M1 退出标准把只读观察会话写入「顶部消息横幅」与「关联会话」，与既有静默/可写约束冲突且导致 reviewer 验收条款不可实测

- **位置**：
  - `docs/changes/feat-913-ai-collab-pair-avatar/spec.md` 第 23、38–39、50 行
  - `docs/changes/feat-913-ai-collab-pair-avatar/specs/im/ios-client.md` 第 30 行
  - `docs/changes/feat-913-ai-collab-pair-avatar/design.md` 第 23、53、156 行（M1 `[reviewer]` 第 1 条）
- **证据**：
  - Canonical `docs/specs/im/ios-client.md:180`（`前台提醒与后台限制明确`）明确规定：“只读观察会话 SHALL 始终不触发前台轻提示、不产生未读计数，也不计入底部聊天入口的总未读角标”。
  - 生产代码 `src/IM/ios/NanoIM/Features/Chat/ChatStore.swift:1572` 显式用 `$0.is_observer != true` 屏蔽观察会话触发横幅；`src/IM/ios/NanoIM/Features/Tasks/TaskEditorView.swift:244` 显式过滤 `$0.can_write == true && $0.dissolved_at == nil`，只读观察会话不会出现在任务关联会话选择器中。
- **未修后果**：虽然 `NanoIMApp.swift:506` 和 `TaskEditorView.swift:275` 因复用 `AvatarView(id: .conversation(...))` 在组件层天然支持 `.pair`，但把「iOS 横幅」和「关联会话」直接写进只读观察会话的用户验收 Scenario、delta-spec 和 M1 `[reviewer]` 退出标准，既与 canonical 静默契约产生语义冲突，也会令独立 reviewer 无法在真实用户路径中触发并验证“只读观察会话的 iOS 顶部消息横幅双头像”。建议在 `spec.md`、`specs/im/ios-client.md` 与 M1 `[reviewer]` 中将观察会话的用户可见入口收口为实际可达的 iOS 入口（聊天列表/搜索与会话详情头），同时在 `design.md` 说明 `NanoIMApp` 横幅与 `TaskEditorView` 会话选择器因共享 `AvatarIdentity.conversation` 自动兼容 `.pair`，且不改变观察会话零提醒与仅列可写会话的既有契约。

#### `R1-W3` [WARNING] `Runbook for Reviewer` 未写明 Web 真实浏览器视觉核验的数据/认证驱动方式

- **位置**：`docs/changes/feat-913-ai-collab-pair-avatar/design.md` 第 136–150 行（`Runbook for Reviewer`）与第 156 行（M1 `[worker]` 第 3 条）
- **证据**：
  - `src/IM/frontend/vite.config.ts:5,24-41` 将 `/im` 代理到 `VITE_IM_PROXY_TARGET ?? "http://127.0.0.1:8021"`。
  - `design.md` 仅给出 `npm --prefix src/IM/frontend run dev -- --host 127.0.0.1 --port 4179` 与首页 `200` 探测，并声明“无常驻服务改动”，未说明 Playwright 访问 `http://127.0.0.1:4179/` 时如何进入已登录的 `/chat` 工作区并构造所需的 5 类代表性会话（含受保护真人照片 `/im/v1/users/*/avatar`、悬停/选中态与消息搜索结果）。
- **未修后果**：仅启动 Vite 开发服务器访问 `/chat` 会因后端不可达/未登录重定向至登录页，无法复现真实构建页面的渲染截图；按 `frontend-experience-review` 规则，缺少可复核的真实渲染视觉证据将直接触发 `Blocked (Inconclusive)`。建议在 Runbook 中明确约定驱动方式（例如：在 `vite dev --port 4179` 上通过 Playwright `page.route` 拦截 `/im/v1/*` 注入登录态、代表性 AI 协作会话列表、消息搜索命中与受保护头像图片响应，或改用隔离 `./scripts/e2e-up.sh`），并写明截图保存定位（不提交仓库）与清理命令。

---

### Recommendations

- **`R1-R1`（iOS 矢量剪影隔断实现与子面配色细节）**：
  - `portrait-agent-3.svg`（四角星）与 `portrait-personal-3.svg`（水滴）存在显著凹角和非对称重心，若采用“微放大版（`scaleEffect`）”做 `.destinationOut` 镂空，凹角与左上肩部会扩边不足而漏出后层穿帮；建议在 `design.md` 直接明确采用**8 向小半径偏移描边**（配合 template `Image` 显式 `.foregroundStyle(.black)`），确保 8 种剪影在任意尺寸下均匀隔断。
  - `AssistantPortrait.swift:152` 当前在 `AvatarView` 最外层统一施加 `.foregroundStyle(color(swatch.foreground))`；实现 `.pair` 时须由每个子面独立计算并应用各自的 `swatch`，避免两个子头像错误共享外层空 `paletteSeed` 的前景色。另外 Swift `struct AvatarIdentity` 不能直接持有递归存储属性 `(AvatarIdentity, AvatarIdentity)?`，可通过内部 `indirect enum` 或子数组存储。
- **`R1-R2`（补充“真人在右下前景”与中文双字首字母可读性视觉核验）**：
  - 用户已确认的 `pair-avatar-design-preview.png` 中 4 组示例均为 Agent 在右下前景；建议在 M1 的 Web Playwright 与 iOS `ImageRenderer` 视觉核验中显式纳入 1 组「Agent 在左上、真人在右下前景（如 `Personal Agent ↔ jennywei` / `Personal Agent ↔ 林夏`）」样本，同步检查圆形 `box-shadow` / `Circle` 隔断环及 22px 圆章内中文双字首字母的清晰度。
- **`R1-R3`（Web `.chat-pair-avatar` 溢出与搜索缺省兜底）**：
  - `conversation-sidebar.tsx:96,567` 的 `.chat-sidebar-row-avatar` 无独立 CSS 规则，`.chat-pair-avatar` 应显式声明 `flex-shrink: 0; position: relative; display: inline-flex;` 且**不设置** `overflow: hidden`，防止 Agent 向外微探 `~1px` 及 `2px` 轮廓隔断被裁切。
  - `conversation-sidebar.tsx:567` 中消息搜索命中行的 `chat` 可能为 `undefined`，建议 `ConversationAvatar` 接受可选 `chat?: Conversation | null`（缺失时安全退回 `<Avatar id="" size={size} />`），让 4 处调用点都能零分支统一接入。

---

### Author Resolutions (Round 1)

- **`R1-W1`（已采纳修订）**：统一 `design.md`「关键决策 2」与「接口与数据流」的 `AssistantPortrait` 隔断轮廓签名为 `cutout?: boolean`（消费 CSS 变量 `var(--im-pair-cutout, var(--im-surface, #ffffff))`）。
- **`R1-W2`（已采纳修订）**：收口 `spec.md`、`specs/im/ios-client.md` 与 `design.md`（含 M1 `[reviewer]`）的 iOS 观察会话用户可见入口为「聊天列表与会话详情头」，明确保留只读观察会话零前台横幅与任务选择器仅列可写会话的既有契约，同时说明 `NanoIMApp` 横幅与 `TaskEditorView` 因共享 `AvatarIdentity.conversation` 自动兼容 `.pair`。
- **`R1-W3`（已采纳修订）**：补全 `design.md` 的 `Runbook for Reviewer`：明确在 `vite dev --host 127.0.0.1 --port 4179` 上通过 Playwright `page.route('**/im/v1/**', ...)` 与 WS 占位拦截注入登录态、6 类代表性会话、受保护真人头像与消息搜索结果，并写明截图位置与进程回收命令。
- **`R1-R1` / `R1-R2` / `R1-R3`（全部采纳）**：
  - `design.md` 明确 iOS 剪影 `.destinationOut` 采用 template `Image` 显式 `.foregroundStyle(.black)` 的 8 向小半径偏移描边、子面独立计算 `swatch`、`AvatarIdentity` 用 `indirect enum` 避免值类型递归；
  - Web 与 iOS 视觉核验纳入「Agent 左上 + 真人右下前景（含 22px 中文双字首字母与照片头像）」样例；
  - `.chat-pair-avatar` 显式不设 `overflow: hidden`，`ConversationAvatar` 支持可选 `chat?: Conversation | null` 零分支收口全部 4 处调用点。


---

## Round 2

- **Reviewer**: independent Gate 2 Design Reviewer（同 Round 1 reviewer）
- **Target**:
  - `docs/changes/feat-913-ai-collab-pair-avatar/spec.md`
  - `docs/changes/feat-913-ai-collab-pair-avatar/design.md`
  - `docs/changes/feat-913-ai-collab-pair-avatar/specs/im/ios-client.md`
  - `docs/changes/feat-913-ai-collab-pair-avatar/design-review.md`（Round 1 Author Resolutions）
- **review_mode**: `closure`
- **mode_reason**: 本次修订完全围绕 Round 1 的 3 条 WARNING（`R1-W1`、`R1-W2`、`R1-W3`）与 3 条 Recommendations（`R1-R1`、`R1-R2`、`R1-R3`）做局部消歧与接口/Runbook/契约收口，未改变核心需求、架构边界、五端处置或 Milestone 划分；其余未受影响项沿用 `retained_from: Round 1` 证据。
- **started_at**: `2026-12-09T20:57:27+09:00`
- **completed_at**: `2026-12-09T20:58:15+09:00`
- **duration**: `48s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING`

---

### Coverage 与证据

- **闭环范围**：逐行复核修订后的 `spec.md`、`design.md`、`specs/im/ios-client.md`，并重新在 worktree 运行 `python3 scripts/check_platform_parity.py` 与 `./scripts/docs-check`（均 0 错误通过）。
- **未受影响项**：`retained_from: Round 1`（后端 `conversation-name.ts` 顺序与 `conversation-access.ts` 观察边界、Web/iOS 生产装配入口与调用点覆盖、Web CSS 悬停/选中优先级与 `Avatar` Props 锁定测试、方案 1 视觉评估、`specs/im/web-chat-ux.md` delta-spec、五端对齐矩阵及审查编组，均未发生实质变化且 Round 1 证据仍有效）。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-W1` | 统一 `design.md`「关键决策 2」与「接口与数据流」的 `AssistantPortrait` 隔断轮廓签名为 `cutout?: boolean` | 核实 `design.md:73` 与 `design.md:98` 均已统一为 `cutout?: boolean` 且消费 `var(--im-pair-cutout, var(--im-surface, #ffffff))`，文档内已无残留 `cutoutColor` | `closed` |
| `R1-W2` | 将 iOS 观察会话用户可见验收入口收口至聊天列表与会话详情头，保留零前台横幅与可写任务选择器契约，并说明共享组件自动兼容 | 核实 `spec.md:23,38-39,50`、`specs/im/ios-client.md:30`、`design.md:23,53,124,158`（M1 `[reviewer]` #1/#2）全部一致收口到列表/搜索与会话详情头，显式保留观察会话静默零横幅及 `TaskEditorView` 仅列 `can_write == true` 的既有边界，无契约冲突且 `[reviewer]` 条款均可实测 | `closed` |
| `R1-W3` | 补全 `Runbook for Reviewer` 的 Web Playwright 接口/WS 拦截驱动方案、代表性样本与清理命令 | 核实 `design.md:148-150` 与 `design.md:158`（M1 `[worker]` #3）明确了 `vite dev --host 127.0.0.1 --port 4179` 配合 `page.route('**/im/v1/**', ...)` 与 `page.routeWebSocket('**/im/ws*', ...)` 注入登录态、6 类代表性会话、受保护 `/im/v1/users/*/avatar` PNG、搜索命中与悬停/选中态，以及截图输出位置与 `pkill` 回收命令，端到端可执行 | `closed` |

同时确认全部 3 条 Round 1 Recommendations 已落地闭环：`R1-R1`（`design.md:78-79,101,103,158` 明确 iOS 8 向偏移描边 + 显式 `.foregroundStyle(.black)` + 子面独立 `swatch` + `AvatarIdentity` `indirect enum`）、`R1-R2`（`design.md:148-149,158` 纳入 `PA ↔ 林夏` 前景真人及 22px 中文双字首字母核验）、`R1-R3`（`design.md:75,97,158` 明确 `.chat-pair-avatar` 不设 `overflow: hidden` 且 `ConversationAvatar` 接受可选 `chat?: Conversation | null`）。

---

### Issues

无。

---

### Recommendations

无。
