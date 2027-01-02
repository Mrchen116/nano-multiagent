# feat-1220 设计审查

## Round 1

- **reviewer**: 独立 Gate 2 Design Reviewer (`change-design-reviewer`, subagent `d77a8d99-ec1d-428b-bb29-67aff622d4a3`)
- **target**: `docs/changes/feat-1220-resizable-agents-and-people-rails/{spec.md,design.md,milestones/M1-resizable-rails/.gitkeep}`（worktree 分支 `unit/feat-1220-resizable-agents-and-people-rails`，对照 `origin/develop`）
- **review_mode**: `full`
- **mode_reason**: Gate 2 首轮完整设计审查，逐项核实需求覆盖、真实前端组件/样式/路由挂载点、架构职责与依赖方向、五端对齐矩阵、delta-spec、审查与录屏安排及 milestone 骨架。
- **started_at**: `2026-12-28T22:34:36+09:00`
- **completed_at**: `2026-12-28T22:40:00+09:00`
- **duration**: `5m24s`

### Verdict

`Changes Requested` · **1 CRITICAL / 5 WARNING**（需修订设计文档后复审）。本次仅为 Gate 2 文档与方案审查，未修改任何文件、未运行产品或判定实现通过。

### Coverage 与证据

- **首文档与用户约束核对**：核对 `spec.md`（原始需求、Q1/Q2 澄清、智能体页与同事页两套 Requirement/Scenario、窄窗临时收敛保护、独立偏好存储与非目标边界）。需求拆解清晰，默认宽度 `280px`、范围 `216px–380px`、右侧最小 `340px`、无折叠拉手均与用户答复一致。
- **真实产品组装入口核实**：沿 `src/IM/frontend/src/app/router.tsx` → `App.tsx` → `AppShell`（`app-shell.css:4` 主导航栏 `88px`）→ `SettingsPageShell` 追踪并核对了全部 5 处 `AgentsRailDesktop` 挂载点（`agent-detail-page.tsx:1839, 2758`、`agent-profile-page.tsx:133`、`agent-create-page.tsx:639, 1273`）以及 `PeopleDirectoryPage`（`people-directory-page.tsx:148–225`、`people-directory.css:35–179`）。同时核对 `agents-rail-desktop.tsx`、`agent-settings.css`、`agent-details.css`、`agent-trajectory.tsx:301`、`agent-work.css:78`、`agents-rail-desktop.test.tsx`、`agent-directory-presence.test.tsx`、`people-directory-page.test.tsx`、`workspace-splitter.tsx`、`workspace-layout.ts`、`use-workspace-layout.tsx`、`use-is-mobile.ts` 与 `global.css`（`.im-agent-panel`、`.ws-splitter`、`.agents-overview`）。
- **架构与复用判断**：
  - 职责与依赖方向成立：新增中性共享原语 `src/IM/frontend/src/hooks/use-resizable-pane-width.ts` 与 `src/IM/frontend/src/components/resizable-pane-splitter.tsx`，不反向依赖 `features/chat/`，不将聊天四栏 `WorkspaceLayoutProvider` 及其折叠拉手/聚焦状态泄漏到非聊天页；直接复用 `global.css:3047–3089` 的顶层 `.ws-splitter` 样式（且 `.ws-splitter` 未声明 `display`，可与 Tailwind `hidden lg:block` 正常组合）保持与聊天页 S1 像素级一致。
  - `AgentsRailDesktop` 内部以 Fragment 收口 `<aside>` + `<ResizablePaneSplitter className="hidden lg:block" />`，避免侵入 `agent-detail-page.tsx` / `agent-profile-page.tsx` / `agent-create-page.tsx`（也避免不必要地触发 `ci_change_scope.py` 的 `settings` / `creation` 旅程门禁），取舍合理。
- **原型边界判断**：视觉语言（`.ws-splitter`）与默认宽/范围（`280px` / `216px–380px`）完全继承既有聊天页 S1 并经用户明确确认，不存在需通过视觉原型裁决的新信息架构或布局选择；不生成 `prototype.html` 符合 `prototype-and-runbook.md#原型的判断范围`。
- **契约、五端矩阵、CI 规则与 Milestone 骨架核对**：核对 `docs/specs/im/spec.md`、`docs/specs/im/web-chat-ux.md`、`scripts/docs_check.py`、`scripts/ci_change_scope.py`、`scripts/check_platform_parity.py`、`scripts/check_desktop_acceptance.py` 与 `docs/development/change-workflow.md`。`## 五端对齐矩阵` 五行名称与取值合法，已识别 `people/iOS` 关键场景复核，无一次性部署迁移；`milestones/` 下仅含 `M1-resizable-rails/.gitkeep`，结构合规。发现以下 1 项 CRITICAL 与 5 项 WARNING 需修订。

### 历史问题闭环

无（Round 1 首轮审查）。

### Issues

- **R1-C1 (CRITICAL) — Agent Work 视图原生轨迹 `<iframe>` 在向右拖拽分隔线时吞噬指针事件，导致拖拽卡死**
  - **位置**：`design.md` §涉及范围（L15）、§接口与数据流（L105）
  - **证据**：核实真实源码 `src/IM/frontend/src/features/settings/agents/agent-trajectory.tsx:301` 与 `agent-work.css:78`，智能体「工作」页（`/settings/agents/<id>?view=work`）右侧 `.im-native-trajectory` 内渲染沙箱 `<iframe sandbox="allow-scripts" ... />`。而 `design.md` 仅要求在拖拽期间为 `document.body` 挂载 `im-pane-resizing` 设置 `user-select: none; cursor: col-resize !important`，既未设置 `body.im-pane-resizing iframe { pointer-events: none; }`，也未明确指针捕获兜底。
  - **未修后果**：在用户明确要求的「工作」页场景（`spec.md:15, 31`）向右拖拽分隔线时，指针一旦进入右侧轨迹 `<iframe>`，外层 `window` 将收不到后续 `pointermove` 与 `pointerup` 事件，导致拖拽中断卡死且 `body.im-pane-resizing` 无法释放。
  - **修订要求**：在 `global.css` 的 `body.im-pane-resizing` 规则中显式增加 `body.im-pane-resizing iframe { pointer-events: none; }`（并可按需结合 `setPointerCapture` 保护），确保经过轨迹 iframe 时指针事件持续回流至外层拖拽监听。

- **R1-W1 (WARNING) — `Runbook for Reviewer` 中智能体工作页路由参数有误（`?tab=work` 应为 `?view=work`）**
  - **位置**：`design.md` §Runbook for Reviewer（L159）
  - **证据**：`design.md:159` 写明打开 `/settings/agents/<id>?tab=work`，但真实生产代码 `src/IM/frontend/src/features/settings/agents/agent-profile-page.tsx:35` 为 `const workRequested = params.get("view") === "work";`，`agent-detail-page.tsx:1210` 同样读取 `searchParams.get("view")`，仓库中不存在 `?tab=work` 参数（另见 `docs/specs/im/web-chat-ux.md:1326`）。
  - **未修后果**：实施者或审查者按 Runbook 打开 `/settings/agents/<id>?tab=work` 时，`workRequested` 为 `false`，对自有助手会静默落回 `<AgentDetailPage />`（概况页）而根本未挂载 `AgentProfilePage` 的 `<div className="agents-overview">` 分支，造成整条真实挂载路径漏验。
  - **修订要求**：将 Runbook 驱动路径修正为 `/settings/agents/<id>?view=work`（并明确同时覆盖他人公开助手主页 `/settings/agents/<other-id>` 或自有助手 `?view=work` 以验证 `AgentProfilePage` 挂载点）。

- **R1-W2 (WARNING) — `关键旅程录屏` 标记为「不录」，与用户可见交互变更不相称**
  - **位置**：`design.md` §本次审查安排（L139）
  - **证据**：`design.md:139` 写明 `**关键旅程录屏**: 不录`。但本 unit 直接在两个一级桌面页面新增直接操纵交互（悬停高亮、实时指针拖拽调宽、双击复位、窗口缩窄临时收敛与拉宽自动复原）。依据 `change-workflow.md#关键旅程录屏`（“新增或改变界面与交互……录 1～3 条关键旅程”）及 `change-design-reviewer/SKILL.md`（“有可见旅程却写不录、或无可见面却安排录屏，均作为 WARNING”），静态截图无法证明拖拽跟手性、无选字抖动及实时缩窗/复原过渡。
  - **未修后果**：交付物缺失可直观验收拖拽手感的录屏证据，违反流程约定。
  - **修订要求**：改为安排 1 条精简桌面关键旅程录屏（如 Chromium `1280×840` 覆盖智能体页与同事页的默认 280px、拖拽调宽、页内切换/刷新保持、双击复位及缩窗保护/拉宽复原，落盘路径遵循 `docs/development/journey-recording.md`），并同步投影到 M1 退出标准与 Runbook。

- **R1-W3 (WARNING) — `## 契约层增量 (delta-spec)` 与 M1 范围遗漏 `docs/specs/im/spec.md` 索引同步，且未写清 `ADDED`/`MODIFIED` 增量条款**
  - **位置**：`design.md` §契约层增量 (delta-spec)（L141–145）、§Milestones M1 范围（L172）
  - **证据**：`design.md` 声明向 `docs/specs/im/web-chat-ux.md` 补充新的 Requirement 与 Scenario，但 `docs/specs/im/spec.md:25` 登记了 `Web Chat UX` 的 Requirement 计数为 `72`，且 `scripts/docs_check.py:656–662`（`check_spec_area_indexes`）会严格校验该整数与 `web-chat-ux.md` 实际 `### Requirement:` 标题数完全相等；同时 `design.md` 既未将 `docs/specs/im/spec.md`（计数 `72 → 73`、`Covers` 摘要、`> 对齐: feat-1220`）列入 delta-spec 与 M1 文件范围，也未明确本次对 `web-chat-ux.md` 是 `ADDED` 新 Requirement 还是 `MODIFIED` 既有 `Requirement: 以人为中心的通讯录与个人主页`（L892）/ `Requirement: 根据用途寻找智能体`（L905）及其保留 Scenario 边界。
  - **未修后果**：按 M1 范围归并新 Requirement 将直接触发 `docs_check.py` `SPEC_REQUIREMENT_COUNT` 失败；且缺乏明确的 `ADDED`/`MODIFIED` 锚定条款，不利于下游 `change-code-review` 校对最终 delta-spec。
  - **修订要求**：在 `## 契约层增量 (delta-spec)` 中明确 `docs/specs/im/web-chat-ux.md` 的 `ADDED`（或 `MODIFIED`）Requirement 标题、关键 Scenario 与既有保留范围（聊天四栏、同事移动 `< 768px` 单栏、智能体 `< 1024px` 隐藏桌面侧栏均不变），并同步将 `docs/specs/im/spec.md`（`Web Chat UX` 计数 `72 → 73`、`Covers`、`> 对齐: feat-1220`）纳入 delta-spec 与 M1 范围。

- **R1-W4 (WARNING) — 窄窗下单击分隔线未拖动或触发 `pointercancel` 时无条件落盘会静默覆盖用户偏好宽度**
  - **位置**：`design.md` §关键决策 #5（L64）、§接口与数据流（L105）
  - **证据**：`design.md:105` 描述指针拖拽以当前 `effectiveWidth` 为起点，并“在 `pointerup` / `pointercancel` / 组件卸载时移除监听与 body 类、将最终宽度写入 `localStorage`”。若用户先在宽屏将同事页偏好调为 `380px`，再将窗口缩窄至 `768px`（容器宽 `768 - 88 = 680px`，`effectiveWidth` 临时压至 `339px`），此时用户仅**单击分隔线聚焦以准备键盘操作**（无横向位移 `dx === 0`），或双击复位前的首次抬起，或拖拽被 `pointercancel` 中断，按现方案无条件落盘当前 `effectiveWidth` 会将已保存的 `380px` 偏好静默覆写为 `339px`，违背 `spec.md:54–57`“不被临时压缩覆盖”约束；此外当 `disabled` 从 `false` 变为 `true`（如拖拽中窗口缩至 `< 768px`）时也未约定立即清理在途拖拽监听与 `body.im-pane-resizing`。
  - **未修后果**：窄窗下误点分隔线即破坏用户宽屏偏好，拉宽后无法恢复 `380px`；拖拽途中跨越移动断点可能残留全局 `im-pane-resizing` 光标/禁选态。
  - **修订要求**：明确仅在发生实际指针位移（`hasMoved` / `dx !== 0`）时才更新 `preferredWidth` 并在正常 `pointerup` 持久化；`pointercancel`、组件卸载或 `disabled` 切为 `true` 时只执行监听与 `body.im-pane-resizing` 清理（`pointercancel` 亦不提交未确认位移或按明确语义收口），并在单测中覆盖窄窗单击不污染偏好场景。

- **R1-W5 (WARNING) — Flex 布局切换遗漏关键 CSS 规则（`flex-basis` 覆盖 `width` 与 `.im-people-detail` 缺失 `flex: 1; min-width: 0`）及同事页 `!active` 挂载 `ResizeObserver` 时机缺口**
  - **位置**：`design.md` §涉及范围（L13–14）、§关键决策 #4（L60–61）、§接口与数据流（L76–104）
  - **证据**：
    1. `src/IM/frontend/src/features/settings/agents/agent-settings.css:151` 当前声明 `.im-agent-settings-rail { flex: 0 0 232px; min-width: 0; }`。在 Flexbox 中固定 `flex-basis` 优先级高于 CSS `width`；若样式仅改为 `280px` 而非 `flex: 0 0 auto`（或未在内联样式同步设置 `flexBasis`），内联 `width` 将被 `flex-basis` 覆盖导致拖拽完全无效。
    2. `src/IM/frontend/src/features/people/people-directory.css:87` 当前仅为 `.im-people-results, .im-people-detail { overflow-y: auto; min-height: 0; }`（此前依赖 Grid `minmax(0, 1fr)` 占满右栏并限制最小宽）。将 `.im-people-directory` 从 Grid 改为 Flex 后，若未给 `.im-people-detail` 补齐 `flex: 1; min-width: 0;` 且给 `.im-people-sidebar:not([hidden])` 设置 `flex: 0 0 auto; min-width: 0; border-right: 0;`，右栏将按内容收缩破坏 `.im-person-profile` 居中并在长文本/窄窗下产生水平溢出。
    3. `src/IM/frontend/src/features/people/people-directory-page.tsx:148–152` 在 `!active`（待审批账号）提前返回横幅、不挂载 `.im-people-directory`（此时 `containerRef.current === null`）。若 `useResizablePaneWidth` 的 `disabled` 仅传 `mobile` 而未纳入 `!active`（或未改用 callback ref），当账号在页内审批通过、`active` 从 `false` 切为 `true` 时，`ResizeObserver` 不会重新挂载，窄窗上限保护将失效。
  - **未修后果**：直接导致智能体栏宽不生效、同事页详情区排版塌陷/溢出，或待审批转正后窄窗保护失效。
  - **修订要求**：在 `design.md` 中明确：① `.im-agent-settings-rail` 改为 `flex: 0 0 auto; min-width: 0;`（移除固定 `232px` flex-basis）；② `.im-people-directory` 切为 Flex 时同步明确 `.im-people-sidebar:not([hidden]) { flex: 0 0 auto; min-width: 0; border-right: 0; }` 与 `.im-people-detail { flex: 1; min-width: 0; }`；③ 同事页传入 `disabled: mobile || !active`（或 `useResizablePaneWidth` 采用 callback ref 挂载 `ResizeObserver`）。

### Recommendations

- **R1-R1**：`useResizablePaneWidth` 建议在 `useLayoutEffect` 中先同步读取一次容器 `getBoundingClientRect().width` 再挂 `ResizeObserver`，避免同事页在 `768px` 窄窗且 `preferredWidth = 380` 时首帧以 `380px` 闪现一帧后才收敛至 `339px`。
- **R1-R2**：`agent-detail-page.tsx:1830` 的 `renderDetailState`（加载/报错/删除中态）右侧 `statePanel` 未使用 `.im-agent-panel` 且未显式加 `min-w-0`；可保持不改 `agent-detail-page.tsx`（避免无故触发 `settings/iOS` 旅程门禁），但在实测中核验长错误文案下不出现横向溢出。
- **R1-R3**：`## 五端对齐矩阵` 中 `Web` 行当前填 `shared`（可通过 `docs_check.py` 与 `check_platform_parity.py`），按 `scripts/check_platform_parity.py` 自测惯例（`Web` 为前端源码变更源端填 `native-sync`，`Desktop (macOS)` 与 `Desktop (Windows)` 为复用端填 `shared`）表述会更贴切。
- **R1-R4**：同事页在 `768px` 视口（主导航 `88px` + 容器 `680px`）左侧推至上限 `339px`、右侧保留 `340px` 时，`.im-person-profile` 两侧 `36px` 内边距与 `76px` 头像 + 操作按钮会压缩姓名列宽；建议在 `768×840` 真实 Chromium 实测时顺带检查中英文长姓名与 `Edit profile` 按钮排版可读性。

### Author Resolutions

- **R1-C1**: `accepted` — 已核实 `agent-trajectory.tsx:301` 沙箱 `<iframe>`，在 `design.md` §涉及范围、§关键决策 #5、§接口与数据流、§风险与回退与 M1 退出标准中显式增加 `body.im-pane-resizing iframe { pointer-events: none !important; }` 并纳入真实 Chromium 工作页跨 iframe 拖拽验证。
- **R1-W1**: `accepted` — 已核实 `agent-profile-page.tsx:35` 读取 `params.get("view") === "work"`，已将 `design.md` §Runbook for Reviewer 与 §本次审查安排及 M1 退出标准修正为 `/settings/agents/<owned-id>?view=work` 并显式补充 `/settings/agents/<other-id>`。
- **R1-W2**: `accepted` — 已在 `design.md` §本次审查安排改为安排 1 条 Chromium `1280×840` 桌面关键旅程录屏（落盘 `~/.cache/nano-evidence/journeys/feat-1220-resizable-agents-and-people-rails/01-agents-and-people-resizable-rails.mp4` + `README.md`），并同步投影到 M1 退出标准与 Runbook。
- **R1-W3**: `accepted` — 已在 `design.md` §契约层增量 (delta-spec) 明确 `docs/specs/im/web-chat-ux.md` 的 `ADDED` Requirement 标题、3 条 Scenario 与既有保留边界，并同步将 `docs/specs/im/spec.md`（`> 对齐: feat-1220`、`Covers` 摘要、`Requirements` 计数 `72 → 73`）纳入 delta-spec、§涉及范围与 M1 范围。
- **R1-W4**: `accepted` — 已在 `design.md` §关键决策 #5 与 §接口与数据流明确采用独立 `dragWidth` 预览态，仅在 `hasMoved` (`dx !== 0`) 且正常 `pointerup` 时提交并持久化 `preferredWidth`；单击、`pointercancel`、卸载与 `disabled` 切换为 `true` 时只做清理且不覆写 `preferredWidth` / `localStorage`，并纳入 M1 单测退出标准。
- **R1-W5**: `accepted` — 已在 `design.md` §涉及范围与 §关键决策 #3/#4 明确 `.im-agent-settings-rail { flex: 0 0 auto; min-width: 0; }`（含内联 `width` + `flexBasis`）、`.im-people-sidebar:not([hidden]) { flex: 0 0 auto; min-width: 0; border-right: 0; }`、`.im-people-detail { flex: 1; min-width: 0; }` 以及同事页传入 `disabled: mobile || !active`。
- **R1-R1**: `accepted` — 已在 `design.md` §关键决策 #5 与 §接口与数据流加入 `useLayoutEffect` 首帧同步 `getBoundingClientRect().width` 测量。
- **R1-R2**: `accepted` — 已在 `design.md` §风险与回退补充对 `renderDetailState` 加载/报错态的实测核验（保持不侵入 `agent-detail-page.tsx`）。
- **R1-R3**: `accepted` — 已在 `design.md` §五端对齐矩阵将 `Web` 行更新为 `native-sync`。
- **R1-R4**: `accepted` — 已在 `design.md` §本次审查安排、§风险与回退、§Runbook 与 M1 退出标准纳入 `768×840` 长中英文姓名与 `Edit profile` 排版实测。

## Round 2

- **reviewer**: 独立 Gate 2 Design Reviewer (`change-design-reviewer`, subagent `d77a8d99-ec1d-428b-bb29-67aff622d4a3`)
- **target**: 修订后的 `docs/changes/feat-1220-resizable-agents-and-people-rails/design.md` 与 `design-review.md`（`spec.md` 与 `milestones/M1-resizable-rails/.gitkeep` 未变更）
- **review_mode**: `delta`
- **mode_reason**: `spec.md`、核心架构边界与单 Milestone 结构未发生实质变化；本轮针对 Round 1 的 1 项 CRITICAL、5 项 WARNING 及 4 项 Recommendations 在 `design.md` 内完成有界修订，复核全部修订段与波及面（其余未改动段与架构判断 `retained_from: Round 1`）。
- **started_at**: `2026-12-28T22:42:17+09:00`
- **completed_at**: `2026-12-28T22:42:48+09:00`
- **duration**: `31s`

### Verdict

`Approved` · **0 CRITICAL / 0 WARNING**。仅为 Gate 2 设计通过，尚无产品实现或实测结论。

### Coverage 与证据

- **修订范围核实**：逐行核对修订后的 `design.md`（L1–197）及 `design-review.md` 末尾 `### Author Resolutions`（确认 Round 1 原文未被改动），并核对 `docs/development/journey-recording.md` 与 `scripts/check_platform_parity.py` 对修订新增规则（录屏落盘路径、`Web: native-sync` 双向校验）的约束。
- **未受影响部分**：需求边界（`spec.md`）、共享原语职责与单向依赖方向、`.ws-splitter` 样式复用、原型边界（免原型）及 `milestones/M1-resizable-rails/.gitkeep` 骨架均保持 `retained_from: Round 1`。
- **新引入回归检查**：
  - `## 五端对齐矩阵` 将 `Web` 调整为 `native-sync` 后，本单确有 `src/IM/frontend/src/` 生产源码修改，符合 `check_platform_parity.py` 双向检查；`Desktop (macOS)`/`Desktop (Windows)` 为 `shared`，`iOS`/`Node` 为 `platform-exempt`，且 `people/iOS` 关键场景保留项明确投影至 `review.md`。
  - 关键旅程录屏路径采用纯文本反引号（`~/.cache/nano-evidence/journeys/feat-1220-resizable-agents-and-people-rails/01-agents-and-people-resizable-rails.mp4`），未写仓库外 Markdown 链接，不会触发 `docs_check.py` `BROKEN_LINK`，符合 `docs/development/journey-recording.md`。
  - `design.md` 无模板注释、无 `TBD`，`## Changelog` 保持为空。

### 历史问题闭环

| Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| **R1-C1** | `accepted` | `design.md` §涉及范围（L15）、§既有约束（L26）、§关键决策 #5（L72）、§接口与数据流（L117）、§风险与回退（L164–165）、§Runbook（L183）与 M1 退出标准（L197）均已明确增加 `body.im-pane-resizing iframe { pointer-events: none !important; }` 并纳入真实 Chromium 工作页跨轨迹 iframe 拖拽验证。 | `closed` |
| **R1-W1** | `accepted` | `design.md` §既有约束（L26）、§关键决策 #5（L72）、§本次审查安排（L143, L145）、§契约层增量（L150）、§Runbook（L183–184）与 M1 退出标准（L197）已全部修正为 `/settings/agents/<owned-id>?view=work` 并显式覆盖 `/settings/agents/<other-id>`，全文不再存在 `?tab=work`。 | `closed` |
| **R1-W2** | `accepted` | `design.md` §本次审查安排（L145）已改为安排 1 条 Chromium `1280×840` 桌面关键旅程录屏（含光标与点击高亮、落盘 `~/.cache/nano-evidence/journeys/feat-1220-resizable-agents-and-people-rails/`、`ffmpeg` 关键帧自看、不入仓），并同步投影到 §Runbook（L186, L188）与 M1 退出标准（L197），符合 `docs/development/journey-recording.md`。 | `closed` |
| **R1-W3** | `accepted` | `design.md` §契约层增量（L149–155）已明确 `docs/specs/im/web-chat-ux.md` 的 **ADDED** Requirement 标题、3 条 Scenario 与既有保留边界（聊天四栏、智能体 `< 1024px`、同事 `< 768px`），并同步将 `docs/specs/im/spec.md`（**MODIFIED**：`> 对齐: feat-1220`、`Covers` 摘要、`Requirements` 计数 `72 → 73`）纳入 §涉及范围（L17）、§既有约束（L24）、§契约层增量（L155）与 M1 范围（L197）。 | `closed` |
| **R1-W4** | `accepted` | `design.md` §涉及范围（L11）、§关键决策 #5（L71）、§接口与数据流（L116–119）、§Runbook（L186）与 M1 退出标准（L197）已明确独立 `dragWidth` 预览态，仅在 `hasMoved`（`dx !== 0`）且正常 `pointerup` 时才提交并持久化 `preferredWidth`；单击、`pointercancel`、组件卸载与 `disabled` 切为 `true` 均只清理不覆盖用户偏好，并纳入单测与 Chromium 实测覆盖。 | `closed` |
| **R1-W5** | `accepted` | `design.md` §涉及范围（L13–14）与 §关键决策 #3/#4（L58, L62–63）已明确 `.im-agent-settings-rail { flex: 0 0 auto; min-width: 0; }`（含内联 `width` + `flexBasis`）、`.im-people-directory` Flex 布局、`.im-people-sidebar:not([hidden]) { flex: 0 0 auto; min-width: 0; border-right: 0; }`、`.im-people-detail { flex: 1; min-width: 0; }` 及同事页传入 `disabled: mobile || !active`。 | `closed` |
| **R1-R1~R4** | `accepted` | `useLayoutEffect` 首帧同步测量、`renderDetailState` 风险验证、`Web: native-sync` 与 `768×840` 长姓名/按钮排版核查均已准确合入 `design.md`。 | `closed` |

### Issues

无。

### Recommendations

无。
