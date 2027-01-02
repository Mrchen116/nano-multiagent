# Design Review: feat-1275-agent-settings-ia

## Round 1

### Metadata

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `589c8175-7a1f-47ba-9aa9-5fc5b854aaa1`)
- **Target**: `docs/changes/feat-1275-agent-settings-ia/` (`spec.md`, `design.md`, `specs/im/agents-nodes.md`, `M1-agent-settings-ia/.gitkeep`) on `unit/feat-1275-agent-settings-ia` (base `origin/develop@7ef65066d`)
- **review_mode**: `full`
- **mode_reason**: R1 首次 Gate 2 独立设计审查，完整核验现状断言、产品组装入口、关键决策、接口/数据流、用户约束、delta-spec、五端对齐、审查安排与 Milestone。
- **started_at**: `2027-01-02T17:15:21+09:00`
- **completed_at**: `2027-01-02T17:20:10+09:00`
- **duration**: `4m 49s`

### Verdict

**Changes Requested** (`3 CRITICAL / 4 WARNING`)

### Coverage 与证据

- **现状断言与实际产品组装入口**：
  - 核查路由装配 `src/IM/frontend/src/app/router.tsx:148`（`/settings/agents/:agentId` 渲染 `AgentProfilePage`）及 `src/IM/frontend/src/features/settings/agents/agent-profile-page.tsx:148-159`：拥有者在全局助手「工作」页（`?view=work`）浏览时，`AgentDetailPage` **并未挂载**，点击 `⚙` 发生在 `AgentProfilePage` 内，随后才全新挂载 `AgentDetailPage`。设计方案未覆盖 `agent-profile-page.tsx`（见 `R1-C1`）。
  - 核查 `src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx`（2880 行）：L1218-1222 无 `?view=` 参数时默认 `activeSection = "config"`；L1226-1246 已有 `jumpTarget` 滚动聚焦机制并在 L1233 于 `activeSection` 切换时重置 `draft = baseConfig.current`；L1785-1792 的 `useBlocker` 已拦截所有 `?view=` 变更；不存在 `requestSectionChange`/`requestViewChange`（见 `R1-C2`、`R1-C3`、`R1-R1`）。
  - 核查目录链路：`agents-list-page.tsx`（91 行）、`agent-directory.tsx`（60 行）、`agents-rail-desktop.tsx`（123 行）、`personal-agent-entry.tsx`（165 行）、`agent-row.tsx`（124 行）、`agent-lifecycle.tsx`（416 行）、`public-agents.ts`（16 行）。`DirectoryAgent` 无 `node_id` 仅含 `node_name`，`AgentGroups` 不接收 `nodes` 参数（透传 `nodes={[]}`），PA 由 `AgentDirectory` 剥离给 `PersonalAgentEntry` 独立渲染（见 `R1-W1`）。
  - 核查中文称呼残余：`zh.json`、`agents-rail-desktop.tsx:68`、`agent-directory.tsx:56-57` 之外，`agent-lifecycle.tsx`（L117/121/123/200/295/355）与 `agent-profile-page.tsx:125` 仍有硬编码用户面 `Agent`（见 `R1-W4`）；随包产品手册 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md:91` 仍写有「智能体页」（见 `R1-W3`）。
- **设计决策、前端体验与架构判断**：
  - 桌面端保留 `AgentsRailDesktop`、右侧主区收敛为专注设置头 + 合并「外部连接」的单层设置导航，方向契合 `spec.md` 与 `docs/product/web-im-principles.md`（浅紫导航 + 暖黄主色聚焦单一主操作），未触及后端/契约红线，且将新导航组件落入 `agent-detail-navigation.tsx`（261 行）避免膨胀 2880 行存量 `agent-detail-page.tsx`，职责边界与 `scripts/check_source_size.py` 门禁方向正确。
  - 但存在三处未闭合的核心架构/体验缺口：① `returnSection` 未跨 `AgentProfilePage` 边界传递（`R1-C1`）；② 草稿重置与 `useBlocker` 设计断言自相矛盾（`R1-C2`）；③ 手机 390px 单行专注头信息预算与返回路径、默认 `config` 挂载的既有测试矩阵未收口（`R1-C3`）；④ 目录页操作栏注入接口与按需设备名计算层级选错（应在 `AgentDirectory` 基于未过滤全量自有助手计算，而非在 `AgentGroups` 对过滤后 `managed` 计算，见 `R1-W1`）。
  - 原型边界判断：本单是在既有 `agent-detail-navigation.tsx` 与 `agent-directory.tsx` 上的结构收拢，不因缺少 `prototype.html` 阻断；但 `390px` 专注设置头单行元素取舍与目录工具条在窄屏/搜索态的结构布局属于需要明确表达的设计决定（已分别归入 `R1-C3`、`R1-W1`）。
- **用户约束与已有测试**：
  - 核查 `agent-detail-page.test.tsx`、`agent-edit.test.tsx`、`agent-features-panel.test.tsx`、`agent-prompt-preview.test.tsx`、`agents-list-page.test.tsx`、`i18n.test.ts`、`App.test.tsx`、`agent-row.test.tsx`、`agents-rail-desktop.test.tsx`，确认受默认 `config` 态隐藏一级标签、单设备隐藏设备名与 `shell.tabs.agents` 改名影响的完整回归范围（见 `R1-C3`）。
- **Delta-spec 与五端对齐**：
  - `specs/im/agents-nodes.md` 目标 `docs/specs/im/agents-nodes.md` 存在且 `./scripts/docs-check` 通过（259 份文档、77 条必需路由），但与既有 `Requirement: Web 助手详情按用户目标组织`（L1651-1677）未建立清晰修订关系且断点 `≤640px` 与 `useIsMobile()`（`< 768px`）未对齐说明（见 `R1-W4`）。
  - 按 `scripts/ci_change_scope.py:242-304` 与 `scripts/check_platform_parity.py:113-128`，改动同时命中 `people`（`agent-directory.tsx`、`agents-list-page.tsx`）和 `settings`（`agent-detail-page.tsx`）两条关键场景，Stage 4 `review.md` 必须同时覆盖 `people/iOS` 与 `settings/iOS`（见 `R1-W3`）。
- **审查安排、录屏与 Milestone**：
  - `design.md` 将「关键旅程录屏」填为「不录」，不符合 `docs/development/journey-recording.md` 与本单可见多步设置/目录交互影响（见 `R1-W2`）。
  - 一次性部署迁移：确为「无」。
  - `M1-agent-settings-ia/.gitkeep` 与 `docs/changes/ids/1275.md`（`feat-1275-agent-settings-ia`）存在且一致。

### 历史问题闭环

无（R1 首次审查）。

### Issues

#### `R1-C1` [CRITICAL] 实际产品组装入口 `AgentProfilePage` 漏改，导致「从工作页进设置 → 返回工作」在真实产品中失效

- **位置**：`design.md` §现状分析（涉及范围）、§关键决策 #2、§接口与数据流、§Milestones（M1 范围）
- **证据**：
  1. `src/IM/frontend/src/app/router.tsx:148` 中 `/settings/agents/:agentId` 实际挂载的是 `<AgentProfilePage />`，而非直接挂载 `<AgentDetailPage />`。
  2. `src/IM/frontend/src/features/settings/agents/agent-profile-page.tsx:148-159` 显示：当拥有者查看全局助手「工作」页（`activeIsOwner && work`）时，`<AgentDetailPage />` **不会被渲染**，页面渲染的是 `AgentProfilePage` 自身的头部（含 `<AgentSettingsButton onClick={() => setParams({ view: "config" })} />`）与 `<AgentWorkPanel />`。
  3. 用户在「禅」的「工作」页点击 `⚙` 后，`AgentProfilePage` 切换 `?view=config` 并**全新挂载** `<AgentDetailPage />`；`design.md` 仅在 `AgentDetailPageContent` 内部新增 `returnSection` state/ref 且未将 `agent-profile-page.tsx` 列入改动范围，此时 `returnSection` 恒为初始值 `"overview"`，完全拿不到来源页 `"work"`。
- **未修后果**：`spec.md` 核心场景 1（「给禅换默认模型，再回到原来的工作」）与验收场景 1/3 在真实 Web/Desktop 产品中必定失效（点击返回只会回到「概览」而非「工作」），仅在绕过 `AgentProfilePage` 直挂 `AgentDetailPage` 的单测中假绿。
- **修订要求**：将 `agent-profile-page.tsx` 纳入改造与 M1 范围，设计跨 `AgentProfilePage ↔ AgentDetailPage` 的来源页传递机制（例如将 `returnSection` 提升至 `AgentProfilePage` 传入 prop，或通过 router `location.state` 携带 `{ returnSection, returnAgentId }` 并在 `agentId` 变化/目标不适用当前 `work_mode`/`main_runtime` 时回退 `"overview"`），并明确覆盖所有合法来源页（`overview`、`work`、`sessions`、`abilities`、`skills`、`plugins`、`automation`、`events`）的返回按钮文案。

#### `R1-C2` [CRITICAL] 未保存草稿生命周期与离开守卫设计断言与实际源码及 `spec.md` 直接矛盾

- **位置**：`design.md` §关键决策 #2/#3、§接口与数据流
- **证据**：
  1. `design.md` §关键决策 #3 声称：「经核查 `agent-detail-page.tsx`，`draft` 状态在 `AgentDetailPageContent` 顶层持有，切去 `channels` 再切回 `config` 不会清空未保存 `draft`！」
  2. 实际源码 `src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx:1227-1233` 在 `useEffect(..., [activeSection])` 中明确写着 `if (baseConfig.current && !localCapBusy) setDraft(baseConfig.current);`，即每次 `activeSection` 变化都会将 `draft` 重置回 `baseConfig.current`。
  3. 实际源码 `agent-detail-page.tsx:1785-1792` 的 `useBlocker` 对所有 `?view=` 变更（包括 `config → channels` 与 `config → overview/work`）在 `protectedEdit`（即 `isDirty`）为真时**已统一拦截**；源码中并不存在 `design.md` 引用的 `requestSectionChange` 或 `requestViewChange` 函数。
  4. `spec.md` 场景 1（L30）明确要求：「如果还没保存就想切换到外部连接、返回上一页或从左栏点另一个助手，仍会触发未保存离开确认防止丢草稿」，与 `design.md` 决策 #3 直接冲突。
- **未修后果**：实施者若按决策 #3 尝试绕过拦截放行 `config ↔ channels`，不仅违背 `spec.md` 未保存确认契约，还会在 L1233 静默丢弃用户的未保存表单草稿（且 `roleEditor` 也随之销毁）；同时照搬不存在的 `requestSectionChange`/`requestViewChange` 接口会导致守卫接线混乱。
- **修订要求**：
  1. 纠正错误源码断言，删去不存在的 `requestSectionChange`/`requestViewChange` 虚构接口，按真实 `useBlocker` 机制收口：`config` 存在未保存修改（表单或 `roleEditor.dirty`）时，点击单层导航「外部连接」或专注头「← 返回<来源页>」均经 `setActiveSection` 触发既有 `useBlocker` 确认对话框（「继续编辑」留原页保草稿，「放弃修改并离开」执行 `handleDiscard()` 后跳转）。
  2. 明确 `config` 与 `channels` 共用 `.agent-settings-layout` 及单层导航的挂载结构：确保单层导航仅通过 CSS 响应式切换桌面左侧栏与手机横向条（不以 `isMobile` 条件分支改变 `<AgentChannelsPanel />` 的 React 树位置，守住跨 768px 断点不丢已打开通道弹窗草稿的契约），并在 `activeSection === "channels"` 时暂停 `[data-group]` 滚动监听避免高亮错误回跳到 `"identity"`。

#### `R1-C3` [CRITICAL] 专注设置态隐藏一级标签对默认 `?view=config` 既有测试矩阵及手机 390px 专注头返回/布局边界评估缺失

- **位置**：`design.md` §关键决策 #1/#2/#4、§风险与回退 #1、§Milestones（M1 范围与退出标准）
- **证据**：
  1. `agent-detail-page.tsx:1218-1222` 在无 `?view=` 参数时默认 `activeSection = "config"`。仓库内多份既有测试以默认 `config` 态直接挂载 `<AgentDetailPage />` 后点击 `Capabilities`、`Automation`、`Work`、`对话`（Sessions）或断言 `设置` 按钮 `aria-pressed="true"`：
     - `agent-edit.test.tsx`（CI 登记的 `settings` 旅程测试，约 12 处，含 L151/155 脏草稿直接点 `Work`、L832 手机 `390px` 下点 `button[name="Agents"]` 返回目录）；
     - `agent-detail-page.test.tsx`（约 15 处，含 L328-340、L383、L404、L790、L1287 等）；
     - `agent-features-panel.test.tsx`（L176 等 7 处）；
     - `agent-prompt-preview.test.tsx`（L183、L208）。
     此外，`src/IM/frontend/src/i18n/i18n.test.ts:44` 断言 `i18n.t("shell.tabs.agents") === "智能体"`，`agents-list-page.test.tsx:66-72` 以单设备单助手断言显示 `"MacBook"`。`design.md` 风险 #1 与 M1 均漏列上述受影响套件。
  2. **手机 390px 专注设置头单行元素拥挤与返回语义未定义**：当前手机端设置页存在两个返回入口（`AgentIdentity` 的 `←` 回 `/settings/agents`，`aria-label="Agents"`；以及 `AgentNavigation` 的 `← 概览`）。`design.md` 架构图在单行 `FocusedSettingsHeader` 同时放入「`← 返回来源页` + 头像 + 名称/设置标识/在线态 + `管理` + 轻量发消息」，未明确：① 手机专注头是否移除回 `/settings/agents` 的 `agent-back`、仅保留单个 `← 返回<来源页>`；② 在 `390px`（内宽 `358px`）上，当助手名为长中文（如「家庭健康助手」）或处于已停用态（`AgentLifecycleAction` 在 `agent-lifecycle.tsx:229-241` 会同时渲染「启用」+「删除助手」两个按钮）时，单行元素如何取舍/隐藏以避免标题被挤没或横向溢出。
- **未修后果**：实施阶段会大面积破坏 6+ 份既有前端回归测试（含 CI 关键旅程测试）；且手机 390px 专注头在长助手名或已停用态下极易发生布局挤压或横向溢出，违反 `spec.md` 390px 无横向溢出验收标准。
- **修订要求**：
  1. 明确手机端（`< 768px` / `390px`）专注设置头的返回语义（例如单行仅保留 `← 返回<来源页>`，不叠放第二个返回箭头）与单行宽度预算裁剪规则（如隐藏冗余头像或大尺寸副信息、名称区 `min-width: 0; flex: 1` 单行截断、设置态下已停用助手不在顶部重复渲染「删除助手」按钮因底部已有删除卡）；
  2. 在风险与 M1 中完整列明受影响的既有测试文件（含 `agent-edit.test.tsx`、`agent-detail-page.test.tsx`、`agent-features-panel.test.tsx`、`agent-prompt-preview.test.tsx`、`agents-list-page.test.tsx`、`i18n.test.ts`、`App.test.tsx`）及迁移原则（如测试业务涉及 `Capabilities`/`Automation`/`Work` 时以对应 `?view=` 或先退出专注设置态进入，不削弱原测试的业务与草稿保护覆盖）。

---

#### `R1-W1` [WARNING] 目录页工具条组件接口与按需设备名的数据流未闭合

- **位置**：`design.md` §关键决策 #5、§接口与数据流
- **证据**：
  1. **宽屏工具条接口未定义**：`spec.md` 要求宽屏下「标题下方由一条内聚的工具条承接搜索框、`我的 / 团队` 分段切换与 `创建助手` 按钮（不再把创建助手孤零零甩到最右上角远离搜索区）」。源码中「创建助手 / 从其他团队导入助手」位于 `agents-list-page.tsx:54-67` 的 `<header>`，而搜索框与分段切换位于与桌面左栏复用的 `agent-directory.tsx:42-48`。`design.md` 仅写「宽屏工具条收拢在 `max-width: 960px` 内」，未说明如何把操作按钮从 `AgentsListPage` 传入 `AgentDirectory`（且隔离 `rail={true}` 的 `AgentsRailDesktop`），也未说明搜索词非空隐藏分段切换或手机窄屏换行时的工具条排版。
  2. **设备名消歧数据来源与计算层级失真**：`design.md` 写「`AgentGroups` 对 `managed` 列表计算 `shouldShowDevice(rows, nodes)` 并传入」。但 `public-agents.ts:5-11` 的 `DirectoryAgent` 仅包含 `node_name`（无 `node_id`），且 `personal-agent-entry.tsx:161` 的 `AgentGroups` 并无 `nodes` 参数（硬编码 `nodes={[]}`）。更重要的是，若仅在 `AgentGroups` 内对过滤后的 `managed` `rows` 统计：① 搜索命中单个助手时，`distinctDevices` 会临时跌为 1，导致多设备账号在搜索时设备名突然消失；② PA 在 `agent-directory.tsx:32` 被单独剥离给 `PersonalAgentEntry`，若 PA 在设备 A、另一助手在设备 B（或二者同名），仅查 `managed` 会漏判，且 `PersonalAgentEntry` 在手机端渲染的 `AgentRow` 也不会收到 `showDevice`。
- **未修后果**：实现时可能出现多设备账号搜索助手时设备名闪烁消失、PA 与普通助手跨设备却隐藏设备名，或工具条操作按钮结构与 `AgentsRailDesktop` 耦合冲突。
- **修订要求**：明确在 `AgentDirectory` 层基于**未过滤的全量本人拥有助手**（含绑定 PA 与全部 `managed`）按 `node_name` 去重数与 `display_name` 重名数计算 `showDevice`，同时传给 `PersonalAgentEntry` 与 `AgentGroups`；并明确 `AgentDirectory` 承接目录页主操作的 props 接口（如 `toolbarActions?: ReactNode`，仅 `!rail` 生效）及移动端换行布局。

#### `R1-W2` [WARNING] 「关键旅程录屏」填为「不录」，与本单可见多步交互影响及仓库录屏规范不符

- **位置**：`design.md` §本次审查安排（关键旅程录屏）
- **证据**：
  - `design.md` L102 写「关键旅程录屏: 不录；本次为已有助手设置与目录页面的信息架构精简，属于单页面局部布局与导航层级收敛，不新增跨进程/多端核心主流程」。
  - 按 `docs/development/journey-recording.md`：「判断看最终改动对用户的可见影响，而不是 unit 类型或改动文件」，「不录」仅限**可见旅程不变**的改动（评测、CI、内部重构、纯后端去重等），而设置面板与交互流程（如历史样例 `feat-910 模型设置`）属于需要录屏的可见旅程。本单包含多步动态可见交互（从「禅」工作页进专注设置 → 改模型触发未保存确认留页保草稿 → 保存 → 返回原工作页；单层设置导航内切换「外部连接」与配置分组并验证导航不跳动；390px 手机横向滚动胶囊条与首屏正文露出）。
  - `change-design-reviewer` 明确规定：「有可见旅程却写不录、或无可见面却安排录屏，均作为 WARNING。」
- **未修后果**：Stage 4 缺乏动态交互与滚动/拦截/返回连续性的视频证据，仅靠静态截图无法充分核验「导航稳定不跳动」「横向滚动流畅」「草稿保护与返回来源页连贯」。
- **修订要求**：将「关键旅程录屏」改为录制关键旅程（复用同一 `--profile daily` 隔离现场，分别在 `1280×800` 与 `390×844` 录制目录页 → 「禅」工作页 → 专注设置改模型/草稿拦截/保存 → 切换外部连接与配置分组 → 返回工作页，按 `docs/development/journey-recording.md` 合成 MP4 交付至 `~/.cache/nano-evidence/journeys/feat-1275-agent-settings-ia/`）。

#### `R1-W3` [WARNING] 五端关键场景复核漏列 `people/iOS`，且未做 `随包内置 Skill 同步` 核对

- **位置**：`design.md` §五端对齐矩阵、§本次审查安排、§Milestones（M1）
- **证据**：
  1. 查 `scripts/ci_change_scope.py:242-304` 与 `scripts/check_platform_parity.py:113-128`：本单修改 `agent-directory.tsx`、`agents-list-page.tsx` 命中 `people` 场景，修改 `agent-detail-page.tsx` 命中 `settings` 场景。`check_platform_parity.py` 会在 PR 校验中同时要求 `review.md` 的 `场景/端 | 判断 | 测试 | 理由` 表补齐 `people/iOS`（`src/IM/ios/UITests/LocalFirstLaunchUITests.swift`）和 `settings/iOS`（`src/IM/ios/Tests/AgentContractsTests.swift`）两行 `retained` 记录。`design.md` 仅提及「复核既有 iOS 助手设置测试」，漏掉了 `people/iOS`。
  2. 按 `docs/development/change-workflow.md#随包内置-skill-同步`，重命名角色称谓与操作入口属于必须核对随包内置 Skills 的触发条件。经查 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md:91` 仍写有「均可在**智能体页**顶部……」。`design.md` 完全未提及随包 Skill 核对与同步安排。
- **未修后果**：Stage 4 执行 `python3 scripts/check_platform_parity.py` 会因漏填 `people/iOS` 复核表项而失败；随包产品手册仍残留已下线的「智能体页」称呼，PA 回答用户界面路径问题时与新版前端脱节。
- **修订要求**：
  1. 在 `design.md` §五端对齐矩阵与 §本次审查安排中明确列出 `people/iOS`（`LocalFirstLaunchUITests.swift`）与 `settings/iOS`（`AgentContractsTests.swift`）两项 `retained` 复核要求；
  2. 核对随包内置 Skill（至少覆盖 `nanoassistant-docs/references/web-im-and-agents.md:91`），若纳入同步，将其加入 M1 范围并在 §本次审查安排编组 1 合并 `agent-context-review`（按 `change-workflow.md` 规定）。

#### `R1-W4` [WARNING] 中文称呼清点遗漏 `agent-lifecycle.tsx` / `agent-profile-page.tsx` 硬编码，且 delta-spec 与既有条款关系及窄屏断点未收口

- **位置**：`design.md` §现状分析、§契约层增量、`specs/im/agents-nodes.md`
- **证据**：
  1. 实查源码发现，直接渲染在助手页头管理菜单与状态提示中的 `src/IM/frontend/src/features/settings/agents/agent-lifecycle.tsx`（L117 `'Agent 已删除'`、L121/123 `'该 Agent 不会处理/暂不处理'`、L200 `'停用 Agent'`/`'启用 Agent'`、L295 `'停用该 Agent？'`、L355 `'无法读取 Agent 状态'`）与 `agent-profile-page.tsx:125`（`'Agent 已删除'`）均存在面向中文用户的 `Agent` 硬编码，但未纳入 `design.md` 涉及范围或 M1。
  2. `docs/specs/im/agents-nodes.md` 已有 `Requirement: Web 助手详情按用户目标组织`（L1651-1677），其中 Scenario `主人日常使用与管理` 与 `离开当前助手编辑页` 已规定「设置独立进入……尝试切换主次页签……离开当前助手编辑页」。`specs/im/agents-nodes.md` 仅使用 `## ADDED Requirements` 新增并列 Requirement，未通过 `## MODIFIED Requirements`（或显式修订关系）更新既有条款中与设置态隐藏一级标签交互的部分；同时 delta 中把手机端单行横向滚动分组条硬写为 `≤640px`，但项目 `useIsMobile()` 断点为 `< 768px`（`src/IM/frontend/src/hooks/use-is-mobile.ts:4`）且 `agent-details.css` 在 `@container (max-width: 820px)` 即切为顶部单栏，直接写死 `≤640px` 易使 641–767px 平板/窄窗行为模糊或误判合规响应式实现。
- **未修后果**：实施后管理菜单与状态提示仍残留「停用 Agent / 启用 Agent」，违背 `spec.md` 称呼统一要求；归并 delta-spec 后 `docs/specs/im/agents-nodes.md` 存在两套局部重叠的助手详情导航条款，且窄屏断点口径不一致。
- **修订要求**：
  1. 将 `agent-lifecycle.tsx` 与 `agent-profile-page.tsx` 中的中文 `Agent` 用户文案纳入 M1 统一清单；
  2. 修订 `specs/im/agents-nodes.md`：锚定并保留 `Requirement: Web 助手详情按用户目标组织` 仍适用的非设置页与离开确认条款（按 `MODIFIED` 明确设置态收起主页一级标签后的离开确认覆盖返回来源页与切换外部连接），并将「手机窄屏 `≤640px`」收窄为行为级表述（如「在手机窄屏与容器收窄至单栏断点时切换为紧凑单行横向可滚动分组条，并在 390px 视口首屏露出可编辑正文且无横向溢出」）。

### Recommendations

- **`R1-R1`**：复用 `agent-detail-page.tsx:1226-1246` 既有的 `jumpTarget` ref 与 `useEffect([activeSection])` 滚动聚焦逻辑（含 `delete` 特殊定位）来承接「外部连接 → 配置分组」跳转，避免新增平行的 `pendingScrollGroupRef` + `useLayoutEffect`。
- **`R1-R2`**：统一 `design.md` 内部新增组件命名（文中混用了 `AgentSettingsSidebarNav` / `AgentSettingsSectionNav` 以及 `FocusedSettingsHeader` / `FocusedAgentSettingsHeader`），避免实施歧义。
- **`R1-R3`**：按 `frontend-experience-review`「继承现有产品，明确增量」建议，在 `design.md` 现状分析中补充链接原始基线截图/handoff（`B1-1.png`、`B1-2.png`、`B1-3.png`），便于 Stage 4 体验审查做前后对照。

### Author Resolutions (Round 1)

- `R1-C1`（`AgentProfilePage` 入口与 `returnView` 贯通）：已将 `agent-profile-page.tsx` 纳入涉及范围与 M1，改用 React Router `location.state.returnView` 贯通 `AgentProfilePage(work/profile) ↔ AgentDetailPage(config/channels)`，切换 `config ↔ channels` 时透传并在 `agentId` 变化或模式不兼容时回落 `"overview"`。
- `R1-C2`（草稿守卫与跨断点渠道草稿）：已对齐源码实际行为（`agent-detail-page.tsx:1233` 与 `L1785-1792` `useBlocker`），移除不存在的 `requestSectionChange`/`requestViewChange` 叙述，明确 `config` 与 `channels` 共用单一 `.agent-settings-layout` 并以 CSS 响应式切换以保证跨 768px 不卸载外部连接弹窗。
- `R1-C3`（默认 `?view=config` 既有测试矩阵与 390px 专注头布局）：已在 `design.md` 补充 §既有测试迁移与回归清单（覆盖 `agent-detail-page.test.tsx`、`agent-edit.test.tsx`、`agent-features-panel.test.tsx`、`agent-prompt-preview.test.tsx`、`i18n.test.ts`、`App.test.tsx`、`agents-list-page.test.tsx`），并明确 390px 专注头保留 `agent-back`（回目录）与「← 概览/工作」返回按钮、轻量图标发消息以及已停用双按钮态自动折行防横向溢出规则。
- `R1-W1`（目录工具条插槽与全量未过滤设备名消歧）：为 `AgentDirectory` 明确 `toolbarActions?: ReactNode` 非 rail 插槽；在搜索过滤前对全部自有助手（含个人助手）计算 `distinctNodeNames.size > 1 || hasDuplicateDisplayName` 并传入 `AgentGroups` → `AgentRow(showDevice)`。
- `R1-W2`（关键旅程录屏）：已在 §本次审查安排与 M1 退出标准纳入 `--profile daily` 隔离现场 `1280×800` 与 `390×844` 双视口关键旅程录屏。
- `R1-W3`（五端关键场景 `people/iOS` + `settings/iOS` 与随包 Skill 同步）：已在 §五端对齐矩阵与 M1 显式要求 `review.md` 登记 `people/iOS`（`LocalFirstLaunchUITests.swift`）和 `settings/iOS`（`AgentContractsTests.swift`）两行 `retained`；纳入 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md:91`（「智能体页」→「助手页」），并在编组 1 合并 `agent-context-review`。
- `R1-W4`（硬编码称呼清理与 delta-spec 收口）：将 `agent-lifecycle.tsx` 与 `agent-profile-page.tsx:125` 纳入 M1；`specs/im/agents-nodes.md` 改为 `MODIFIED` 锚定 `Requirement: Web 助手详情按用户目标组织` 并以行为级响应式口径替代硬编码 `≤640px`。
- `R1-R1` / `R1-R2` / `R1-R3`：全部采纳——复用既有 `jumpTarget` ref、统一组件命名为 `FocusedAgentSettingsHeader` / `AgentSettingsSidebarNav`，并在 §现状分析补充引用 `B1-1.png`～`B1-3.png`。


## Round 2

### Metadata

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `589c8175-7a1f-47ba-9aa9-5fc5b854aaa1`)
- **Target**: `docs/changes/feat-1275-agent-settings-ia/` (`design.md`, `specs/im/agents-nodes.md`, `design-review.md`) on `unit/feat-1275-agent-settings-ia` (base `origin/develop@7ef65066d`)
- **review_mode**: `delta`
- **mode_reason**: R1 提出 `3 CRITICAL / 4 WARNING` 后，作者对 `design.md` 的组件接口/状态流/审查安排/M1 范围及 `specs/im/agents-nodes.md` 的 `MODIFIED` 锚定做了有界修订，需求目标（`spec.md`）与整体架构边界未变；本轮逐项核实 R1 全部问题闭环，并复查修订波及面。
- **started_at**: `2027-01-02T17:22:58+09:00`
- **completed_at**: `2027-01-02T17:24:30+09:00`
- **duration**: `1m 32s`

### Verdict

**Approved** (`0 CRITICAL / 0 WARNING`)

### Coverage 与证据

- **本轮 delta 覆查范围**：
  - `AgentProfilePage ↔ AgentDetailPage` 来源页贯通：核查 `design.md` §架构总览、§关键决策 #2、§接口与数据流 #5，确认 `agent-profile-page.tsx` 已入 M1 范围，采用 React Router `location.state.returnView` 透传并在 `config ↔ channels` 保留、`agentId` 变化或模式不兼容时回落 `"overview"`。
  - 草稿守卫与跨 768px 外部连接弹窗保活：核查 `design.md` §关键决策 #3/#4、§接口与数据流 #2，确认已对齐 `agent-detail-page.tsx:1233`（重置草稿）与 `L1785-1792`（`useBlocker`），移除虚构守卫函数，复用既有 `jumpTarget` ref，且 `config`/`channels` 共用单一 `.agent-settings-layout` 以 CSS 响应式切换不卸载 `<AgentChannelsPanel />`。
  - 390px 专注设置头布局与既有测试迁移矩阵：核查 `design.md` §关键决策 #5、§既有测试迁移与回归清单、§风险与回退 #1/#2，确认移动端保留 `agent-back` + 紧凑返回来源页 + 轻量发消息图标 + 管理菜单，多动作/长名称态自动 `flex-wrap: wrap` 防横向溢出；全部受影响测试套件均已显式清点。
  - 目录工具条与全量未过滤设备名消歧：核查 `design.md` §关键决策 #6、§接口与数据流 #3/#4，确认 `AgentDirectory` 新增非 rail `toolbarActions?: ReactNode` 插槽，设备名消歧在搜索过滤前对全部自有助手（含 PA）计算 `distinctNodeNames.size > 1 || hasDuplicateDisplayName`。
  - 审查安排、关键旅程录屏、五端关键场景与随包内置 Skill 同步：核查 `design.md` §随包内置 Skill Context 影响说明、§五端对齐矩阵、§本次审查安排、§Milestones，确认已纳入 `--profile daily` 双视口（`1280×800`、`390×844`）关键旅程录屏、显式列明 `people/iOS` 与 `settings/iOS` 两项 `retained` 复核、纳入 `web-im-and-agents.md:91` 同步并在编组 1 合并 `agent-context-review`。
  - Delta-spec 与文档检查：逐句比对 `specs/im/agents-nodes.md` 与 `docs/specs/im/agents-nodes.md:1651-1677`，确认 `## MODIFIED Requirements` 完整保留 `Requirement: Web 助手详情按用户目标组织` 下全部 4 个既有 Scenario 并准确更新专注设置视图与离开确认条款，目录与称呼条款归入 `## ADDED Requirements`，断点表述为行为级口径；实测 `./scripts/docs-check` 通过（259 份文档、77 条必需路由）。
- **未受影响项**：
  - 整体后端/运行时分层边界（不触及 `packages/product-contracts`、后端 API、DSH 运行时）、源码 800 行门禁策略、一次性部署迁移（无）与 `M1-agent-settings-ia/.gitkeep` / `docs/changes/ids/1275.md`：`retained_from: Round 1`（本轮修订未改动上述边界与前提）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
| --- | --- | --- | --- |
| `R1-C1` | 纳入 `agent-profile-page.tsx`，改用 `location.state.returnView` 贯通 `AgentProfilePage ↔ AgentDetailPage` 并在跨助手/模式不兼容时回落 `"overview"` | `design.md` §现状分析、§架构总览、§关键决策 #2、§接口与数据流 #5、§Milestones (M1) 已完整闭合 | `closed` |
| `R1-C2` | 对齐 `agent-detail-page.tsx:1233` 与 `useBlocker`，移除不存在的函数引用，明确单一 `.agent-settings-layout` + CSS 响应式保活渠道草稿 | `design.md` §既有约束、§关键决策 #3/#4、§接口与数据流 #2 与源码及 `spec.md` 一致无矛盾 | `closed` |
| `R1-C3` | 补齐受影响既有测试迁移清单，并明确 390px 专注头返回键、单行预算与停用双按钮自动折行防溢出方案 | `design.md` §关键决策 #5、§既有测试迁移与回归清单、§风险与回退 #1/#2、§Milestones (M1) 已完整覆盖 | `closed` |
| `R1-W1` | 定义 `AgentDirectory.toolbarActions` 非 rail 插槽，改为搜索过滤前基于全部自有助手（含 PA）计算 `showDevice` | `design.md` §关键决策 #6、§接口与数据流 #3/#4 及 `specs/im/agents-nodes.md` 已闭合 | `closed` |
| `R1-W2` | 改为需要录制 `--profile daily` 隔离现场 `1280×800` 与 `390×844` 关键旅程录屏 | `design.md` §本次审查安排（关键旅程录屏）、编组 2、§Runbook、§Milestones (M1) 已统一更新 | `closed` |
| `R1-W3` | 补齐 `people/iOS` 与 `settings/iOS` 两项 `retained` 复核要求；纳入 `web-im-and-agents.md:91` 同步并合并 `agent-context-review` | `design.md` §随包内置 Skill Context 影响说明、§五端对齐矩阵、§本次审查安排编组 1、§Milestones (M1) 已落实 | `closed` |
| `R1-W4` | 纳入 `agent-lifecycle.tsx` 与 `agent-profile-page.tsx:125` 硬编码称呼；`specs/im/agents-nodes.md` 改为 `MODIFIED` 锚定既有 Requirement 并收窄断点表述 | `design.md` §现状分析/§关键决策 #7/M1 及 `specs/im/agents-nodes.md` L5-37 与 canonical spec 核对一致 | `closed` |

### Issues

无。

### Recommendations

- **`R2-R1`**：在 `AgentDirectory` 计算得到 `showDevice` 后，建议同步透传给 `PersonalAgentEntry` → `AgentRow`，使手机端（`agent-row.tsx:107-118`）个人助手行在单设备且无同名冲突时也与普通助手一致隐藏重复设备名。
- **`R2-R2`**：在 `AgentDetailPage` 点击 `⚙` 写入 `returnView` 时，若当前位于二级子页（`skills`/`plugins` 或 `events`），建议归并映射为其所属一级页（`"abilities"` / `"automation"`），保证从任意子页进入设置均有明确合理的返回目标。
