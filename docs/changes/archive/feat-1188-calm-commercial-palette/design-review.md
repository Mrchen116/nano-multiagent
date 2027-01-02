# feat-1188 Design Review

## Round 1

### Metadata

- reviewer: Antigravity independent Gate 2 design reviewer (subagent, conversation `ad95ee8c-703d-4527-99ed-017a7c6b4ac4`), invoked by author/orchestrator `6c8da8c8-4c5a-42b4-98cd-3a36d961d5e2`
- review target: `develop` @ `dccd40d77` — `spec.md`, `design.md`, `prototype.html`, `specs/im/agents-nodes.md`, `milestones/M1`、`milestones/M2`（目录为空，里程碑定义以 `design.md` §Milestones 为准）
- review_mode: full
- mode_reason: Round 1；需求、共享 token 接口、守护测试与两个 milestone 均为首次审查
- started_at: 2026-12-27T17:18:25+09:00
- completed_at: 2026-12-27T17:27:00+09:00
- duration: ~9 min

### Verdict

**Changes Requested** — 0 CRITICAL / 8 WARNING / 5 SUGGESTION

方向正确：拆分品牌色与交互色、改名迁移、强调层级规则、守护测试与规范写入的组合能消除“满屏深紫”这一类问题；方案 C 也认真回应了用户“浅紫 + 米黄”的偏好。但品牌白名单与机械映射会让应用内 logo 变成炭黑、守护规则同时误报与漏报、iOS 深色开关不可读、Desktop 原生启动页与“比官网更简洁”需求未被覆盖，Runbook 两处命令不可执行，需修订后复审。

### Coverage 与证据

| 范围 | 结论 | 证据 |
|---|---|---|
| 现状断言（Web token） | 基本属实，计数有漂移 | `var(--im-accent` 683 行（≡design）；分布 global.css 163 / artifact-panel 100 / task-graphs 58 / desktop.css 40 / models 30 / onboarding 30 / agent-settings 25 / agent-work 20 / custom-acp 16 / company 12 / agent-details 12 属实；遗漏 `identity-card-popover.css`(22)、`sidebar-agent-work.css`(17)；TS/TSX 39 行 17 文件（≈“约 30 处”）。按 design 自身 HSL 规则扫描 `*.css|ts|tsx`，深紫字面量约 249 处（`features/home/**` 约 38），远多于“约 100 处”，见 R1-W2 / R1-R1 |
| 现状断言（iOS） | 基本属实 | `Accent.colorset` light `#6b43d8`/dark `#bb9aff`；`NanoIMApp.swift:107` `.tint(NanoTheme.accent)`；`accentForeground = Surface`（Surface dark `#26252c`）；`Butter.colorset` 存在；`NanoTheme.accent` 229 处/53 文件（design 写 241）；`Color.purple` 在 `CrewdenFormKit.swift:11`、`AgentEventSourcesView.swift:102` 属实，另有 `InteractiveCharts.swift:204`、`InteractiveNodeView.swift:331`（design 未列，见 R1-W2） |
| 品牌落点 | 有缺口 | `--im-brand` 目前只在 `global.css`、`product-entry.css` 定义，**无任何应用内使用点**；应用内 logo 实际取色为 `app-shell.css:6` `color: var(--im-accent)`、`workspace-welcome.css:9` `#6b43d8`、`nano-brand.tsx:33` `#6B43D8`，见 R1-W1 |
| 用户约束 | 已遵守，有建议 | 范围 A 三端 + 设置/Agent 设置：已覆盖；“比官网更简洁”：仅文档化，未治理存量，见 R1-W5；浅紫侧栏/背景可用、禁止深紫大块：token 与规则一致；“浅紫 + 米黄为主色”：方案 C 以浅紫选中底 + 米黄 hero 承担情绪、炭黑作墨色，原型 `agent-mix.png`/`node-mix.png`/`modal-mix.png` 实看无深紫大块、主操作易找，在用户授权自主设计下可接受，建议见 R1-R2 |
| 原型 | 足以判断三项决定 | 原型覆盖颜色角色、选中/轻按钮、单 hero 层级，含保存中/已保存/禁用/停用（`prototype.html` L128/L223/L261/L336）；`900×640` 与 iOS 声明未渲染并投影到 M1/M2，合理 |
| delta-spec | 锚点正确但不完整 | `agents-nodes.md` L705/L712 改写正确，“其余 Scenario 不变”符合既有归档惯例；遗漏 L1202，见 R1-W6 |
| Milestone 投影 | must-match 行已投影 | 颜色角色 → M1 reviewer 1–3 / worker 3；强调层级 → M1 reviewer 2–3；iOS may-adapt → M2 reviewer 1–3。缺“比官网更简洁”与 iOS 深色开关的退出判据（R1-W5、R1-W3） |
| 五端矩阵 / CI | 格式可过 | `docs_check.parse_platform_parity_matrix` 接受 ≥3 列；Web/iOS `native-sync` 需真实改动（单 PR 交付满足）；`./scripts/docs-check` 当前通过；`check_desktop_acceptance.py` 允许“不涉及”判词，但若纳入 `apps/desktop/src/` 则会触发（R1-W4） |
| 审查安排 | 基本相称 | 纯视觉改动，无工具语义/模型可见状态/跨组件旅程改动，不选 `agent-context-review`/`product-journey-review` 合理；Group 2 由同一 reviewer 跨 Web/iOS 判断有利于一致性；Web 录屏 + iOS 截图与可见影响相称 |
| Runbook | 不可直接执行 | 见 R1-W7 |
| 架构 | 合理 | 主杠杆放在 `global.css` token 与 Asset Catalog，职责归属正确；Web 改名、iOS 保留 `accent` 名的分歧有理由（CSS 变量被复制 vs `CrewdenFormKit` 封装）。守护测试放 `tests/contract/` 与既有 contract 测试同位，可行 |

### Issues

#### R1-W1 品牌白名单与机械映射冲突，应用内 logo 会变炭黑（WARNING）

- 位置：design 决策 2 迁移映射、决策 5 Web 守护规则 2/3。
- 证据：应用左侧栏 logo（原型中米黄底上的紫色气泡）实际由 `app-shell.css:6` `.im-shell-rail .im-shell-brand-link { background: var(--im-butter); color: var(--im-accent); }` 着色；按 `--im-accent→--im-action` 机械映射会变成炭黑。正确修法是改为 `var(--im-brand)`，但规则 3 只允许 `features/home/**`、`app/shell/nano-brand.tsx`、`global.css` 定义行使用 `--im-brand`，`app-shell.css` 不在白名单，测试会失败。同类品牌标识还有 `workspace-welcome.css:9`（空会话吉祥物 `#6b43d8`）、`desktop.css` 中的品牌标记、`bind-confirm.css`；`agent-cover.tsx:18/31` 的封面插画（`#755BBC`、`#574392`）属于 Agent 形象（spec 非目标），同样会被规则 2 判失败。
- 未修后果：实现者要么让 logo 失去品牌紫，违反“品牌识别保留”；要么绕过守护测试。下游只能临时扩白名单，失去守护意义。
- 建议：先列应用内品牌标识清单（选择器/组件级），白名单按清单定义（如允许 `.im-shell-brand*`、`.workspace-welcome-pal`、`NanoBrand`），并明确 Agent 封面/形象插画的处置（保持或纳入白名单）。

#### R1-W2 守护规则同时误报与漏报，且 iOS 规则超出 M2 文件范围（WARNING）

- 位置：决策 5；M2 范围。
- 误报（规则会把非“深紫大块”判失败，迫使超范围改动）：
  - 阴影/遮罩：`global.css` 的 `--im-shadow` 本身就是 `rgb(48 32 73 / 0.12)`（H≈263°、S≈39%、L≈21%，命中）；`agent-settings.css:203` `rgba(26, 18, 52…)`、`nodes-page.css:1349/1473`、`task-graphs.css`、`artifact-panel.css:550` 等同类。
  - 分类/数据色：`chat/interactive/open-intelligent-ui/components/theme.css:44/56` 的 `--iui-purple`、`--iui-badge-purple`（生成式 UI 分类徽章）；iOS `InteractiveCharts.swift:204` 图表系列 `.purple/.indigo`、`InteractiveNodeView.swift:331` 代码高亮关键词 `.purple`。后两者在 `Features/Chat/`，**不在 M2 声明范围**，按“Swift 源码不出现 `.purple`”M2 无法在范围内通过。
- 漏报（深紫可回流而测试不拦）：
  - 8 位十六进制 `#6b43d81a`（`auth-page.css:16`）、`#8654fa10`（`execution-mode-field.css:11`）——常见 `#rrggbb\b` 正则匹配不到；
  - `oklch()`/`hsl()`（`agent-preview.tsx:35` 已用 `oklch` 作 fallback）；
  - iOS Tab 选中图标 SVG 描边 `#5D448C`（S≈34.6%，恰在 35% 阈值下）且规则只查 colorset；
  - Desktop 原生 `startup_page.rs`（不在扫描路径，见 R1-W4）。
- 未修后果：worker 在实施中自行裁定阴影是否中性化、分类色是否保留、是否越出 M2 范围，导致范围漂移；或测试形同虚设。
- 建议：规则写明颜色语法（3/4/6/8 位 hex、`rgb/rgba` 含 alpha、`hsl`、`oklch`）、alpha 处理（如 alpha ≤ 0.2 视为阴影/着色不计，或阴影统一改中性并在规则中说明）、分类/数据可视化/代码高亮的显式豁免清单，以及反向注入用例至少覆盖 8 位 hex 与 Tailwind 任意值 `bg-[#6b43d8]`。

#### R1-W3 iOS 深色模式下 Accent 近白，开关开启态不可读（WARNING）

- 位置：决策 4（`Accent` dark `#f2f0f5`）；M2 reviewer 3。
- 证据：`CrewdenToggleRow`（`CrewdenFormKit.swift:402–430`）以 `.tint(NanoTheme.accent)` 着色 SwiftUI `Toggle`，全局 `.tint` 亦为 Accent（`NanoIMApp.swift:107`）。iOS `Toggle` 拇指固定为白色，深色模式下白拇指落在 `#f2f0f5` 轨道上对比约 1.1:1，开启/关闭难以分辨；选中 chip、`ProgressView` 同受影响。共 15 处 `Toggle(`。
- 未修后果：直接违反 spec「iPhone 深色模式：文字与按钮对比度清楚可读」，且 Web 端“炭黑开启态”在深色 iOS 上无等价物。
- 建议：为开关定义独立语义（如深色下用中灰/浅紫中明度轨道或系统绿），或深色 Accent 取不刺眼的中明度色；M2 退出判据显式加入“深色模式开关开/关、勾选、选中态可辨”。

#### R1-W4 Desktop 原生启动页仍是深紫实心按钮，未纳入现状与矩阵（WARNING）

- 位置：§涉及范围、五端矩阵 Desktop 行（“无原生宿主…改动”）。
- 证据：`apps/desktop/src/host_server/startup_page.rs` L92 品牌字 `#6B43D8`、L101 进度条渐变 `#6B43D8→#8D68F0`、L130 主按钮 `background: #6B43D8`（hover `#5B35C5`）、L135 次按钮紫字、L153 紫色焦点环。这是每次 Desktop 启动/恢复时用户可见的页面。
- 未修后果：spec「跨端一致」要求 macOS/Windows 桌面端同类按钮同一配色；首屏启动页保留深紫主按钮，用户第一眼仍是旧风格。若临实施才纳入，又会触发 `check_platform_parity.py`（Desktop 行需改 `native-sync`）与 `check_desktop_acceptance.py`（`apps/desktop/src/` 改动需桌面证据）。
- 建议：明确纳入（Desktop 行改 `native-sync`，加真实 Desktop 截图证据）或写明排除理由并经用户确认。

#### R1-W5 「应用比官网更简洁」需求未覆盖存量违例，也无退出判据（WARNING）

- 位置：spec Requirement「应用比官网更简洁」；design 仅在决策 6 文档化；M1 reviewer 4 只检查官网不变。
- 证据：应用内已存在 spec 点名禁止的官网元素：`settings/remote-access/remote-access-page.css:35–39/287` 粗描边 + `box-shadow: 2px 2px 0 #1e1b2e` 硬投影、L71 点阵背景；`onboarding/onboarding.css:594–615` 注释明言 “homepage neo-craft DNA… dot-grid paper, violet tactile accents”，含点阵背景、`1.5px` 黑描边 + `2px 2px 0` 硬投影按钮，L641/L809 也有点阵。远程访问页属于本次设置中心范围。
- 未修后果：spec 场景「应用内没有官网那样的倾斜标签、粗描边硬投影、大面积点阵」在交付后仍不成立，验收无依据判定。
- 建议：在 M1 范围与 reviewer 判据中加入清除这些装饰（属“视觉强调层级”的低风险改动），或与用户确认收窄 spec。

#### R1-W6 delta-spec 遗漏「品牌强调色『启用』」（WARNING）

- 位置：§契约层增量“其余 no spec delta（current specs 不约定按钮与控件配色）”。
- 证据：`docs/specs/im/agents-nodes.md:1202` 规定 Agent 页头启停操作“已停用态为品牌强调色「启用」”。新规则下品牌色只用于 logo，按钮改为炭黑 action，该条款与新规范冲突，design 的“不约定控件配色”断言不成立。
- 未修后果：归档后 current spec 与产品原则互相矛盾；实现者可能按 spec 把「启用」做成 `--im-brand` 深紫，或审查误判为回归。
- 建议：对该 Requirement 增加 MODIFIED，改为可被“炭黑主按钮/浅紫轻按钮”任一实现满足的表述（如“以可辨的强调样式呈现「启用」”）。

#### R1-W7 Runbook 健康检查与 Desktop 注入名错误（WARNING）

- 位置：§Runbook for Reviewer。
- 证据：
  - 健康检查 `curl -fsS "$IM_URL/im/v1/health"`：im-server 无此路由；`scripts/e2e-up.sh:352` 自身用 `/health`，`apps/im-server/tests/contract-inventory-routes.test.ts:50` 也只登记 `/health`。
  - Desktop 注入写 `window.__CREWDEN_DESKTOP_BOOT__`；实际常量 `desktopBootGlobal = '__CREWDEN_DESKTOP__'`（`packages/product-contracts/lib/desktop-local-wire.js:162`），此误写已在 `bugfix-1175` design-review R1-R2 指出过。
- 未修后果：reviewer 照抄会得到健康检查失败与 Desktop 上下文不生效（页面以 Web 模式渲染，桌面本机节点页无法验收）。
- 建议：改为 `curl -fsS "$IM_URL/health"`，注入名改为 `window.__CREWDEN_DESKTOP__`（或直接引用 `desktopBootGlobal`）。

#### R1-W8 iOS 设置行图标默认改为深品牌紫，与“品牌仅 logo”及跨端一致冲突（WARNING）

- 位置：决策 4「`CrewdenIconTone.brand` 前景改 `NanoTheme.brand`」。
- 证据：`CrewdenIconTone.brand` 是 `CrewdenIconBadge` 及行组件的**默认** tone（`CrewdenFormKit.swift:194/244/258/317/406`），显式 `tone: .brand` 41 处，加上默认值覆盖 iOS「我」/设置、Agent 设置的大多数行。改为 `#6b43d8` 后每一行都有深紫图标；而 Web 同类行图标随 `--im-accent→--im-action` 变炭黑或保持浅紫底无深紫字形（原型 `node-mix.png` 节点图标底为浅紫）。
- 未修后果：iOS 设置页呈现成排深紫图标，既不符合 spec“深品牌紫仅作为 logo 等克制的识别或小面积点缀”，也违背「跨端对比同类控件」一致。
- 建议：`.brand` tone 前景改墨色或中性（浅紫底 + 深色字形，与 Web 一致），`NanoTheme.brand` 只留给 `CrewdenMark`/品牌视图；白名单写成具体文件名而非“品牌标识视图”。

### Recommendations

- **R1-R1** 更新现状计数与清单，帮助 M1 估算：`NanoTheme.accent` 229 处；深紫字面量按自身规则约 211 处（非官网），`desktop.css` 41、`onboarding.css` 22、`models.css` 21、`auth-page.css` 15、`bind-confirm.css` 8、`chat-image-viewer.css` 5 等；补列 `identity-card-popover.css`、`sidebar-agent-work.css`；并注明 `onboarding.css:597–598` 在局部重定义 `--im-accent: #5b3df5`，迁移需一并处理局部覆盖。
- **R1-R2** 用户偏好“浅紫 + 米黄为主色”：方案 C 合理，但画面主体仍是白底 + 炭黑控件，浅紫只在选中底、米黄只在 3 处 hero。可考虑利用 Q3 已授权的“很浅紫侧栏/背景”（如 rail 或二级导航底 `#faf8fe` 级别）或米黄暖底强化情绪，并在交付时向用户说明“炭黑作墨色”的取舍。
- **R1-R3** `Tab*Selected.svg` 现状已知（`#5D448C` 描边 + 粉彩填充），建议在 design 中直接定为“描边改墨色、保留粉彩填充”，去掉“若为深紫”的待定措辞。
- **R1-R4** Desktop 证据可补一张真实 macOS 桌面端（WKWebView）设置页截图，确认 `accent-color`、`color-mix` 渲染与 Chromium 一致；若采纳 R1-W4 纳入启动页则一并完成。
- **R1-R5** hero 白名单（Agent 详情「发消息」、节点详情「创建助手」、节点列表「连接节点」、iOS `AgentsView.swift:568/587`）建议写进守护或 Vitest 断言之外的 review 清单，防止后续 PR 随意新增米黄 hero 破坏“每屏至多一个”。

### Author Resolutions

| Issue | Resolution | 证据与修改位置 |
|---|---|---|
| R1-W1 | accepted | design 决策 2 新增“品牌标识清单”（app-shell logo、`nano-brand.tsx`、`workspace-welcome.css` 吉祥物、`agent-cover.tsx` 豁免、Desktop 启动页 logo、官网），守护白名单由清单生成（决策 5 规则 3）。 |
| R1-W2 | accepted | 决策 5 重写：颜色语法覆盖 3/4/6/8 位 hex、rgb/rgba、hsl/hsla、oklch；饱和度阈值降为 30%（拦住 `#5D448C`）；透明度 < 0.35 与阴影/overlay 不判定；显式豁免清单（品牌清单、`--iui-purple`、iOS `Features/Chat` 两处分类色）；扫描纳入 `startup_page.rs`；iOS `.purple` 规则限定到 `UI/`、`Features/Me`、`Features/Agents`、`App/`；两份测试自带内嵌反向用例。 |
| R1-W3 | accepted | 决策 4 新增 `ToggleOn.colorset`（浅色 `#1f1d24` / 深色 `#8e7cf0`），`CrewdenToggleRow` 与范围内 Toggle 显式使用；M2 reviewer 3 与 worker 3 增加开关两态判据与截图。 |
| R1-W4 | accepted | 纳入范围：矩阵 Desktop 两行改 `native-sync`；决策 6 说明只改启动页内联配色；M1 范围、worker 1（`cargo check`）与 worker 3（真实 macOS Desktop 截图）更新；Windows 无交互会话记缺口；验收前置补 Rust/Tauri 环境。 |
| R1-W5 | accepted | 现状分析列出 `remote-access-page.css` / `onboarding.css` 违例；新增决策 7 去官网式装饰；守护规则 5 拦硬偏移投影与点阵；M1 范围与 reviewer 4 增加判据。 |
| R1-W6 | accepted | delta-spec 新增 MODIFIED「真人管理者可以独立启用和停用 Agent」，「启用」改为“醒目的深色墨色文字，不使用深紫或品牌紫”；design §契约层增量同步，并写明检索范围与 auth-tenancy 官网描述不变的依据。 |
| R1-W7 | accepted | Runbook 健康检查改为 `curl -fsS "$IM_URL/health"`；注入名改为 `window.__CREWDEN_DESKTOP__` 并指向 `desktop-context.ts`。 |
| R1-W8 | accepted | 决策 4：`CrewdenIconTone.brand` 改为 `softAccent` 底 + `ink` 前景，与 Web 一致；`NanoTheme.brand` 仅品牌标识；M2 reviewer 1 增加“无深紫行图标”。 |
| R1-R1 | accepted | 现状分析计数更正（`NanoTheme.accent` 229、非官网深紫约 211），补列 `identity-card-popover.css`、`sidebar-agent-work.css` 与 onboarding 局部 `--im-accent` 覆盖。 |
| R1-R2 | accepted | 决策 2 新增 `--im-tint-surface #faf8fe` 用于应用左栏与设置二级导航背景；交付时向用户说明炭黑墨色取舍。 |
| R1-R3 | accepted | 决策 4 定为 Tab 选中 SVG 描边改墨色、保留粉彩填充；M2 范围去掉“如为深紫”。 |
| R1-R4 | accepted | 并入 R1-W4 的真实 macOS Desktop 截图（启动页 + 设置页）。 |
| R1-R5 | accepted | 审查安排 Group 2 问题列加入 hero 清单核对；M1 reviewer 2 改为“仅在决策 3 清单位置且每屏至多一个”。 |


## Round 2

### Metadata

- reviewer: 与 Round 1 相同（Antigravity 独立 Gate 2 design reviewer，conversation `ad95ee8c-703d-4527-99ed-017a7c6b4ac4`）
- review target: `develop` @ `dccd40d77` 加工作区未提交修订：`design.md`（+83/−32）、`specs/im/agents-nodes.md`、Round 1 `Author Resolutions`
- review_mode: delta（扩大到全部受影响区域）
- mode_reason: 需求与原型未变；修订涉及五端矩阵、共享 token、守护规则、新增决策 6/7、M1/M2 范围与退出标准，因此逐条核对 R1 闭环，并对新增规则与 iOS 开关色、装饰治理按代码重新验证。现状分析、决策 1/3、原型、审查安排的其余部分及 Runbook 中的 E2E 启停 retained_from: Round 1（未变）
- started_at: 2026-12-27T17:31:23+09:00
- completed_at: 2026-12-27T17:36:00+09:00
- duration: ~5 min

### Verdict

**Changes Requested** — 0 CRITICAL / 3 WARNING / 2 SUGGESTION

R1 的 8 个 WARNING 中 6 个已闭环，R1-W2（守护规则）与 R1-W3（iOS 深色开关）为部分闭环，修订后各留一个新的具体缺陷（R2-W1、R2-W2、R2-W3）。

### 历史问题闭环

| Issue | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| R1-W1 | 品牌标识清单 + 白名单由清单生成 | 决策 2 清单覆盖 `app-shell.css` L6 logo、`nano-brand.tsx`、`workspace-welcome.css` L9、`agent-cover.tsx` 豁免、启动页 logo、官网；规则 3 与之绑定 | closed |
| R1-W2 | 规则重写 | 颜色语法补全（8 位 hex、hsl、oklch）、阈值 30%（`#5D448C` S≈34.6% 可被拦住）、alpha < 0.35 与 shadow/overlay 豁免、分类色豁免、扫描纳入 `startup_page.rs`、iOS `.purple` 限定目录、内嵌反向用例——颜色部分闭环；新增的规则 5 过宽，见 R2-W1 | 部分闭环 → R2-W1 |
| R1-W3 | 新增 `ToggleOn` | 修复了白滑块落在近白轨道上的问题，但深色值饱和度过高，且只覆盖“范围内”开关，见 R2-W2、R2-W3 | 部分闭环 → R2-W2/W3 |
| R1-W4 | Desktop 纳入 | 矩阵两行改 `native-sync`（`startup_page.rs` 一处改动可同时满足 macOS/Windows Direction 1）；决策 6 只改内联 CSS；M1 加 `cargo check` 与真实 macOS 截图；Windows 记缺口。`check_desktop_acceptance.py` 只按 `.ts/.tsx/.rs` diff 行中的系统操作关键词触发，纯 CSS 字符串改动可申报“不涉及”，可行 | closed |
| R1-W5 | 决策 7 + 规则 5 + M1 reviewer 4 | 需求已投影到退出标准；但清单不全、规则 5 过宽，见 R2-W1 | closed（覆盖）/ 衍生 R2-W1 |
| R1-W6 | 新增 MODIFIED | 与 canonical `agents-nodes.md` L1191 起的 Requirement 逐行 diff，仅 L1202 的颜色从句不同，三个 Scenario 全部保留；表述可被墨色文字实现满足 | closed |
| R1-W7 | Runbook 修正 | `$IM_URL/health` 与 `e2e-up.sh:352` 一致；`window.__CREWDEN_DESKTOP__` 与 `desktopBootGlobal` 一致；`cargo check --manifest-path apps/desktop/Cargo.toml` 路径存在 | closed |
| R1-W8 | icon tone 改 softAccent + ink | 决策 4 与 M2 reviewer 1 已更新 | closed |
| R1-R1…R5 | accepted | 计数、`--im-tint-surface`、Tab SVG 处置、真实 Desktop 截图、hero 清单核对均已写入 | closed |

### Issues

#### R2-W1 硬偏移投影规则过宽，且决策 7 清单仍不全（WARNING）

- 位置：决策 5 Web 规则 5“`features/home/**` 之外，`box-shadow` 任一层偏移非零且模糊半径为 0 即失败”；决策 7 只列 `remote-access-page.css` 与 `onboarding.css`。
- 证据：按此规则扫描官网之外的 CSS，共命中 35 层，分三类：
  1. **正当的非装饰用法**（会被误杀）：`nodes-page.css:402` `inset 3px 0 0 var(--node-accent)`（选中项左侧指示条）、`artifact-panel.css:2432` `inset 2px 0 0 var(--im-accent)`（同类指示条）、`chat-image-viewer.css:266` `inset 0 1px 0 rgba(255,255,255,.92)`（高光细线）、`remote-access-page.css:63` `0 4px 0 rgba(30,27,46,.08)`（低透明分隔）。迁移后选中指示条正是 `--im-action`/`--im-tint` 的合理写法，规则会逼实现改成 border 或伪元素，或把它们加入豁免。
  2. **确属官网式硬投影但决策 7 未列**：`bind-confirm.css:9/83`（`9px 9px 0`、`4px 4px 0` 米黄硬投影）、`auth-page.css:46`（`7px 7px 0 #d5c5e9`）、`models.css:224/229/361` 与 `bind-confirm.css:63/65`、`onboarding.css:198/200`（`0 3px 0 #4b2a9d` 深紫“按压唇”按钮）、`onboarding.css:206/320/325`（594 行之前的非 Desktop 引导页）。
  3. 已列的 `remote-access` / `onboarding` 594+。
- 未修后果：worker 在实施阶段要么扩大装饰治理范围（登录页、绑定确认页、模型页），却没有设计与验收依据；要么为指示条和高光线临时加豁免，削弱守护规则。
- 建议：规则 5 排除 `inset` 层，并限定为“非 inset、偏移 ≥ 2px、模糊 0、不透明度 ≥ 0.35”；决策 7 和 M1 reviewer 4 补列 `bind-confirm.css`、`auth-page.css`、`models.css` 与 onboarding 594 行之前的硬投影/按压唇（这些按压唇本身也是深紫，规则 2 同样会命中），或明确哪些页面不在“应用内”范围。

#### R2-W2 iOS 深色 `ToggleOn #8e7cf0` 是高饱和紫，与 spec 冲突（WARNING）

- 位置：决策 4 开关单独用色；M2 reviewer 3。
- 证据：`#8e7cf0` 换算为 H≈249°、S≈79%、L≈71%。spec「iPhone 深色模式」要求“控件不出现刺眼的高饱和紫”，主需求也要求开关不以“高饱和紫色实心填充”出现。开关开启态的轨道就是实心填充。它不落入守护测试的“深紫”判定（L > 62%），所以测试无法暴露这个问题。浅色模式开关为墨色、深色模式突然变成饱和紫，跨外观角色也不一致。
- 未修后果：深色模式下每个设置页的开启开关都是饱和紫色块，正是用户反感的“AI 感”，且 M2 reviewer 3 的判据与设计值自相矛盾，验收时无法同时满足。
- 建议：选择低饱和且与白滑块有足够区分度的深色轨道，例如低饱和薰衣草（S ≤ 40%）、暖米黄或系统绿；并在 iOS 守护测试中对 `ToggleOn` 增加“饱和度上限”断言，而不只做“深紫”判定。

#### R2-W3 范围外的 iOS 开关在深色模式下会变成不可读（WARNING）

- 位置：决策 4“`CrewdenToggleRow` 及范围内所有 `Toggle` 显式 `.tint(NanoTheme.toggleOn)`”；M2 范围只含 `UI/`、`Features/Me`、`Features/Agents`。
- 证据：Accent 深色改为 `#f2f0f5` 后，范围外开关继承近白轨道：`Features/Chat/ChatInfoView.swift:112/116`（会话置顶、免打扰）显式 `.tint(NanoTheme.accent)`（L119）；`Features/Chat/InteractiveControls.swift:86`（生成式 UI `SwitchGroup`）继承全局 `.tint(NanoTheme.accent)`（`NanoIMApp.swift:107`）。这些开关当前在深色下是 `#bb9aff`，可以分辨；本次改动会让它们回退到 R1-W3 描述的不可读状态。
- 未修后果：本次改动在聊天信息页和交互卡片上引入深色模式回归，M2 的验收截图只覆盖设置/Agent 页，发现不了。
- 建议：在 App 根部统一设置开关样式（例如自定义 `ToggleStyle` 或根部 `.toggleStyle(...)` 读取 `NanoTheme.toggleOn`），而不是逐个文件加 tint；或把这两个文件纳入 M2 范围，并加入一条守护断言：Swift 源码中 `Toggle` 不得直接 `.tint(NanoTheme.accent)`。

### Recommendations

- **R2-R1** iOS 守护测试的“`NanoTheme.brand` 只出现在品牌标识白名单文件”尚无对应的 iOS 清单（决策 2 的清单只有 Web/Desktop）。建议写明 iOS 品牌落点（如 `CrewdenMark` 所在视图），或在 `NanoTheme.brand` 当前无使用点时改为“仅 `CommonViews.swift` 定义”。
- **R2-R2** `--im-tint-surface #faf8fe`（左栏与设置二级导航背景）是新的可见决定，原型未渲染。建议在 M1 前后对照截图中专门确认左栏米黄 logo 底与浅紫底的搭配，或在原型方案 C 中补一次渲染。

### Author Resolutions (Round 2)

| Issue | Resolution | 证据与修改位置 |
|---|---|---|
| R2-W1 | accepted | 决策 5 规则 5 收窄为非 `inset` 层、偏移 ≥ 2px、模糊 0、不透明度 ≥ 0.35；决策 7 清理清单补 `bind-confirm.css`、`auth-page.css`、`models.css` 按压唇与 `onboarding.css` L198–L325，并要求以守护测试实际输出补齐；M1 范围与 reviewer 4 同步。 |
| R2-W2 | accepted | `ToggleOn` 深色改为低饱和灰紫 `#9c93c4`（饱和度约 29%），说明两种外观角色一致；iOS 守护增加 `ToggleOn` 饱和度 ≤ 40% 断言。 |
| R2-W3 | accepted | 决策 4 要求全 App 所有 `Toggle`（含 `ChatInfoView.swift`、`InteractiveControls.swift`）使用 `toggleOn` 或 `CrewdenToggleRow`；M2 范围、reviewer 3 与 worker 3 纳入聊天信息页开关；iOS 守护禁止含 `Toggle(` 的文件以 `.tint(NanoTheme.accent)` 着色开关。 |
| R2-R1 | accepted | iOS 守护白名单限定为 `UI/CommonViews.swift` 定义处，并注明 iOS 品牌标识经 `CrewdenMark` 图片资源（`ChatContinuityTitle.swift`、`AuthView.swift`）。 |
| R2-R2 | accepted | 原型方案 C 补渲染侧栏浅紫背景并重拍截图；发现浅紫侧栏上选中项需 `--im-tint-strong`，写入 token 表与原型走查。 |


## Round 3

### Metadata

- reviewer: 与 Round 1/2 相同（Antigravity 独立 Gate 2 design reviewer，conversation `ad95ee8c-703d-4527-99ed-017a7c6b4ac4`）
- review target: `develop` @ `dccd40d77` 加工作区未提交修订（`design.md`、`prototype.html`、`specs/im/agents-nodes.md`，以及 `Author Resolutions (Round 2)`）；原型截图已于 2026-12-27 17:34 重拍
- review_mode: closure（附局部 delta）
- mode_reason: 本轮修订只针对 R2 三个问题与两条建议：决策 4/5/7 的局部规则、token 表中的一行、原型侧栏背景和 M1/M2 范围措辞；需求、矩阵、delta-spec 与其余决定未变，相应结论 retained_from: Round 2
- started_at: 2026-12-27T17:34:59+09:00
- completed_at: 2026-12-27T17:39:00+09:00
- duration: ~4 min

### Verdict

**Approved** — 0 CRITICAL / 0 WARNING / 1 SUGGESTION

### 历史问题闭环

| Issue | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| R2-W1 | 规则 5 收窄 + 决策 7 清单扩充 | 按新定义（非 inset、偏移 ≥ 2px、模糊 0、不透明度 ≥ 0.35）重扫官网外 CSS，命中 28 层，全部是真实的官网式硬投影或深紫按压唇（`models.css` 224/361、`remote-access-page.css` 39/287、`bind-confirm.css` 9/63/65/83、`auth-page.css` 46、`onboarding.css` 198–850）。Round 2 指出的误报（`inset 3px 0 0`、`inset 2px 0 0`、`inset 0 1px 0`、低透明 `0 4px 0 rgba(…,.08)`）均已排除。决策 7 的 onboarding 行号列到 L809，实际还有 L620–L850 若干层；设计已写明“以守护测试实际输出为准补齐”，测试会强制补齐，不会遗漏 | closed |
| R2-W2 | `ToggleOn` 深色 `#9c93c4` + 饱和度上限 | `#9c93c4` 为 H≈251°、S≈29%、L≈67%，属于低饱和灰紫，不算刺眼的高饱和紫；白滑块与轨道对比约 2.8:1，开启轨道与 iOS 深色关闭轨道（约 `#39393d`）明度比约 4.0:1，两态可分；浅色 `#1f1d24` S≈10%。iOS 守护新增 `ToggleOn` 饱和度 ≤ 40% 断言 | closed |
| R2-W3 | 全 App Toggle 统一 tint + 守护规则 | 决策 4 明确覆盖 `ChatInfoView.swift`（L112/116，L119 tint）与 `InteractiveControls.swift`（L16 容器 tint、L86 `SwitchGroup`）；M2 范围、reviewer 3、worker 3 已纳入聊天信息页开关 | closed |
| R2-R1 | iOS 品牌白名单 | 限定为 `UI/CommonViews.swift` 定义处；iOS 品牌标识经 `CrewdenMark` 图片资源（`ChatContinuityTitle.swift:22`、`AuthView.swift:229`，已核实） | closed |
| R2-R2 | 原型补渲染侧栏浅紫 | 重拍的 `node-mix.png` 显示 `#faf8fe` 侧栏背景克制、不抢内容；在该背景上选中行（`--im-tint-strong #e6dff8`）仍可辨；token 表与原型走查已同步 | closed |

所有历史 WARNING 均已闭环；Round 1 的覆盖结论（现状、用户约束、delta-spec、矩阵、审查安排、Runbook、架构）继续有效。

### Issues

无。

### Recommendations

- **R3-R1** 写 iOS 守护规则“凡含 `Toggle(` 的文件不得以 `.tint(NanoTheme.accent)` 着色开关”时注意两点：
  1. 匹配要用词边界 `\bToggle\(`。`MessageReferences.swift` 只有 `isFenceToggle(`，没有真正的 Toggle，但 L852 有 `.tint(NanoTheme.accent)`。
  2. 不要按文件一刀切。同一文件里 `.tint(NanoTheme.accent)` 也用于 `ProgressView` 等非开关控件：`CrewdenFormKit.swift:695`、`ModelServicesView.swift:404/415`、`NodeRuntimeSettingsView.swift:64`。
  更稳妥的做法是在 App 根部统一设置开关样式，测试只断言“`Toggle` 必经 `CrewdenToggleRow` 或 `.tint(NanoTheme.toggleOn)`”，避免误报后被迫改动无关控件。此条不阻断。

### Author Resolutions (Round 3)

| Issue | Resolution | 证据与修改位置 |
|---|---|---|
| R3-R1 | accepted | 决策 5 iOS 守护的开关规则改为按 `\bToggle(` 调用判定（经 `CrewdenToggleRow` 或修饰链含 `.tint(NanoTheme.toggleOn)`），不按文件，不影响 `ProgressView` 等的 `.tint(accent)`。属守护测试实现精度修正，不改变设计决定，retained without re-review。 |
