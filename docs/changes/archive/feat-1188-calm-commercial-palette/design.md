# feat-1188: 应用内去“满屏深紫”，对齐简洁、轻快、温暖的成熟商业产品风格 — 技术方案

> 对齐: [spec.md](spec.md) v1（含 Q1–Q3 澄清）

## Changelog

## 现状分析

### 涉及范围

- **Web 与 Desktop 共用前端**（`src/IM/frontend/src/`，Desktop 主窗口 WebView 加载同一产物）：
  - [global.css](../../../src/IM/frontend/src/styles/global.css) L4–L44：唯一主交互色 `--im-accent: #6b43d8`、悬停 `--im-accent-2: #5732bf`、`--im-accent-soft`、`--im-accent-border`，品牌色 `--im-brand` 与主交互色同值；`@theme` 暴露 `--color-im-accent` 给 Tailwind 类 `bg-im-accent` / `text-im-accent`。通用按钮 `.im-btn-primary` 用 `--im-accent` 实心填充。
  - 全仓约 683 处 `var(--im-accent*)` 引用，其中 65 处为实心背景填充；重灾区：`global.css`(163)、`chat/artifacts/artifact-panel.css`(100)、`tasks/task-graphs.css`(58)、`desktop/desktop.css`(40)、`settings/models/models.css`(30)、`onboarding/onboarding.css`(30)、`settings/agents/agent-settings.css`(25)、`agent-work.css`(20)、`custom-acp-worker-modal.css`(16)、`company-members-page.css`(12)、`agent-details.css`(12)。
  - 官网之外约 211 处硬编码深紫绕过 token（含 8 位带透明十六进制与 `rgb()`），重灾区 `desktop/desktop.css`、`custom-acp-worker-modal.css`、`auth/auth-page.css`、`models.css`、`settings-center.css`、`execution-mode-field.css`、`agent-settings.css`、`identity-card-popover.css`、`sidebar-agent-work.css`；`accent-color: #6b43d8` 直接写在原生勾选/单选控件上；`onboarding.css` L597–L598 在局部重定义 `--im-accent: #5b3df5`，迁移时一并移除局部覆盖。
  - 品牌标识当前借用交互色：应用左栏 logo 取 [app-shell.css](../../../src/IM/frontend/src/app/shell/app-shell.css) L6 `color: var(--im-accent)`；`chat/components/workspace-welcome.css` L9 吉祥物 `#6b43d8`；`agent-cover.tsx` Agent 插画内含紫色（Agent 形象属 spec 非目标）。
  - 应用内已有官网式装饰：`settings/remote-access/remote-access-page.css` L35–L39/L71/L287 与 `onboarding/onboarding.css` L594–L615/L641/L809（注释“homepage neo-craft DNA”）使用硬偏移投影、粗描边与点阵。
  - 非交互的分类配色：Open Intelligent UI `--iui-purple`（图表分类色）、iOS `Features/Chat/InteractiveCharts.swift` L204 与 `InteractiveNodeView.swift` L331 `.purple`，属于数据可视化分类色，不是品牌或交互色。
- **Desktop 原生启动页**：[startup_page.rs](../../../apps/desktop/src/host_server/startup_page.rs) 内联 HTML/CSS，L92 品牌字 `#6B43D8`、L101 紫色进度渐变、L130 深紫实心按钮、L153 紫色焦点、L224 logo `#6B43D8`。
  - 约 30 处 TSX 内联 `bg-im-accent` / `var(--im-accent)`，集中在 `settings/agents/*`（事件源、Webhook 弹窗、插件、运行时验证、签名字段）和少量聊天卡片。
  - 设置中心：`settings/{account,general,nodes,models,company,policies,remote-access}/`、`settings-center.css`、`settings-surfaces.css`；桌面本机节点 `desktop/desktop-local-*`、`desktop/desktop*.css`。
  - Agent 设置与工作：`settings/agents/*`（列表、详情头、助手设置分区、能力/技能/插件/事件源、工作页、创建页、执行方式字段）与聊天侧栏 `chat/artifacts/sidebar-agent-work.css`。
  - 公开站点 `features/home/*` 自带 `--crew-*` 体系（[public-home.css](../../../src/IM/frontend/src/features/home/public-home.css) 首行注释 “Zero Deep-Purple Fatigue”），但 `product-entry.css` 仍有 5 处引用 `--im-accent*`。
- **iOS 原生**（`src/IM/ios/NanoIM/`）：
  - [Accent.colorset](../../../src/IM/ios/NanoIM/Assets.xcassets/Accent.colorset/Contents.json) 浅色 `#6b43d8` / 深色 `#bb9aff`，`SoftAccent.colorset` 为浅紫底；[NanoIMApp.swift](../../../src/IM/ios/NanoIM/App/NanoIMApp.swift) L107 全局 `.tint(NanoTheme.accent)`。
  - [CommonViews.swift](../../../src/IM/ios/NanoIM/UI/CommonViews.swift) 的 `NanoTheme`：`accent`、`softAccent`、`accentForeground = Surface`，另有 `warmText/warmBackground` 暖色。
  - [CrewdenFormKit.swift](../../../src/IM/ios/NanoIM/UI/CrewdenFormKit.swift)：`CrewdenButtonStyle` `.primary` 实心 accent，`.secondary` / `.compactChipAccent` 用 accent 文字 + softAccent 底；`CrewdenIconTone.brand`；L11 头像底色表含 `Color.purple`。`NanoTheme.accent` 共 229 处、53 个文件。
  - 设置/“我”：`Features/Me/*`（`MeView`、`Settings*View`、`ModelServicesView`、`NodeRuntimeSettingsView` 等）；Agent：`Features/Agents/*`（`AgentConfigView`、`AgentOverview`、`AgentSkillsView`、`AgentPluginsView`、`AgentEventSourcesView` L102 `Color.purple.opacity(0.14)`、`AgentWorkView` 等）；Tab 选中图标 `Tab*Selected.imageset` 为 SVG，描边 `#5D448C`（暗紫）。
  - `CrewdenIconTone.brand` 是设置与 Agent 行图标的默认色调（41 处显式使用加默认值）；`CrewdenToggleRow` 与全局 tint 使用 `NanoTheme.accent`。
- **文档**：[web-im-principles.md](../../product/web-im-principles.md) 视觉风格只有“活泼亲和”；[AGENTS.md](../../../AGENTS.md) 无风格指引；[frontend-experience.md](../../development/frontend-experience.md) 指向产品原则。
- **契约**：[agents-nodes.md](../../specs/im/agents-nodes.md) L705/L712 把工具锁定态写为“主题紫柔和锁定”，L1202 把已停用 Agent 的「启用」写为“品牌强调色”。

### 既有约束

- 零协议、零数据、零信息架构改动：不动 HTTP/WS/IPC、路由、字段、文案语义与交互流程（spec 非目标）。
- 公开站点 `features/home/*`、博客、下载页视觉保持不变（spec 非目标）；logo 与品牌标识本身不换。
- `check_source_size.py`：新文件 `< 800` 行，存量超限文件净增量 `<= 0`；本次以替换为主，不新增大文件。
- `check_platform_parity.py`：触及 `src/IM/frontend/src` 必须在《五端对齐矩阵》逐端声明；iOS `native-sync` 需要真实 Swift 源码改动。
- `check_desktop_acceptance.py`：前端与桌面源码改动需在 `review.md`/PR 声明桌面操作范围；本次只改启动页与界面配色，不改拖放、剪贴板、保存、快捷键、通知等系统交互，按“不涉及”申报并写依据。
- Web 当前无深色模式（`global.css` 无 `prefers-color-scheme`），不新增；iOS 已有深色外观，只做配色适配。

### 可复用能力

- **用** `global.css` `:root` token 与 Tailwind `@theme` 映射：改 token 即可让绝大多数组件统一跟随，是本次的主杠杆。
- **用** iOS Asset Catalog 的 light/dark colorset 与 `NanoTheme`：改 colorset 即可全局生效，`accentForeground = Surface` 在新配色下仍保证对比度。
- **用** 已有暖色：Web `--im-butter`、iOS `Butter.colorset` / `warmBackground` / `warmText`，作为米黄色系来源，不另造近似色。
- **改** `CrewdenButtonStyle`：新增 `.hero` 变体，调整 `.secondary` / `.compactChipAccent` 前景色。
- **不用** 公开站点 `--crew-*` 变量直接驱动应用：官网更花哨（硬投影、倾斜标签），应用只借用同族色值。

### 相关历史

- `feat-1183`（PR #974）节点页商业化重构：引入“白底外卡 + 1px 单层分割线”的扁平节奏，并已把节点保存条改为暖琥珀色（commit `2f8fbb567`）——本次沿用其结构，并把同类做法推广为全局规则。
- `feat-1170`（PR #961）统一设置中心与扁平单层行视觉基线，本次只改颜色与强调层级，不改结构。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 说明与验证投影 |
|---|---|---|
| Web | native-sync | 重建 `global.css` 色彩 token，迁移全部 `--im-accent*` 引用与硬编码紫色，逐页梳理设置中心与 Agent 设置/工作页强调层级；M1 浏览器真实入口验收。 |
| Desktop (macOS) | native-sync | 主窗口 WebView 共用 Web 产物；另改原生启动页 `apps/desktop/src/host_server/startup_page.rs` 的内联配色（不改启动逻辑、托盘、通知或 IPC）。M1 以真实 macOS Desktop 截图验证启动页与设置页。 |
| Desktop (Windows) | native-sync | 与 macOS 共用同一启动页源码和前端产物，无平台分叉；无可用 Windows 交互会话时在 review.md 记为缺口并写明原因。 |
| iOS | native-sync | 改 `Accent`/`SoftAccent` colorset，新增 `Hero`/`Brand` colorset，调整 `NanoTheme`、`CrewdenFormKit` 与设置/Agent 相关视图；M2 模拟器浅色与深色实测。 |
| Node (macOS / Windows / Linux) | platform-exempt | 节点进程与 CLI 无用户界面配色，不涉及。 |

## 架构总览

```mermaid
flowchart LR
  subgraph Before
    A1["--im-accent #6b43d8"] --> B1["主按钮 / 开关 / 勾选 / 链接 / 选中 / 徽章 / Tab 下划线"]
    A1 -. 同值 .- C1["--im-brand logo"]
  end
  subgraph After
    T["浅紫 tint\n选中底 · 轻按钮 · 信息标签 · 锁定态"]
    H["米黄 hero\n每屏一个最重要入口 · 重点标签"]
    I["炭黑 action\n常规主按钮 · 开关/勾选开启 · Tab 下划线 · 链接"]
    BR["深品牌紫 brand\n仅 logo 与小面积品牌标识"]
  end
```

Before：一个深紫 token 同时承担品牌与所有交互，任何新控件默认长出深紫。After：拆成四个语义角色，**浅紫 + 米黄构成主色调与情绪**，炭黑只作为文字与常规主按钮的“墨色”保证对比度和商业感，深品牌紫被限制在 logo 等白名单位置。

## 关键决策

1. **主色调为浅紫 + 米黄，炭黑作墨色承担常规主按钮与开启态控件**
   - 理由：用户明确倾向“浅紫色跟米黄色……比较年轻和温暖”，且接受侧边与背景的很浅紫色（spec Q3）。但浅紫/米黄作为大量实心主按钮会对比不足或过跳；官网同样是“炭黑主按钮 + 米黄重点 + 浅紫点缀”。因此浅紫负责大面积选中底、轻按钮、信息标签与锁定态，米黄负责每屏唯一的最重要入口与重点标签，炭黑负责常规主按钮（保存、下载、确认）、开启的开关/勾选/单选、Tab 下划线与链接文字。原型方案 C 已渲染对照（见 §前端原型）。
   - 拒绝备选：A 全炭黑（温暖感偏弱，不符合用户对浅紫 + 米黄的偏好）；B 全米黄（设置页大面积黄色偏跳，开关与勾选的黄色对比度不足）；中紫实心按钮（仍是“AI 感”色块）。
   - 风险：炭黑主按钮过多会显得沉重。对策：决策 3 的强调层级规则限制每个区块至多一个实心主按钮。

2. **Web 拆分语义 token 并完整迁移，移除 `--im-accent*` 名称**
   - 新 token（定义在 `global.css` `:root` 与 `@theme`）：

     | Token | 值 | 用途 |
     |---|---|---|
     | `--im-action` / `--im-action-hover` / `--im-action-fg` | `#1f1d24` / `#3a3741` / `#ffffff` | 常规主按钮；开启的开关、勾选、单选（`accent-color`）；Tab/分段选中下划线；链接文字（配下划线） |
     | `--im-hero` / `--im-hero-hover` / `--im-hero-fg` | `#ffd862` / `#f7cb45` / `#2b2214` | 每屏唯一的最重要入口 |
     | `--im-tint` / `--im-tint-strong` / `--im-tint-border` / `--im-tint-fg` | `#f1edfb` / `#e6dff8` / `#ddd3f5` / `var(--im-text)` | 导航与列表选中底、轻按钮（图标按钮、次级强调）、信息标签、锁定态、推荐项浅底 |
     | `--im-tint-surface` | `#faf8fe` | 应用左侧主导航栏与设置中心二级导航的背景（用户已接受“侧边很浅的紫色”，增强浅紫 + 米黄的整体氛围）；位于该背景上的选中项使用 `--im-tint-strong` 以保持可辨 |
     | `--im-butter` / `--im-butter-soft` / `--im-butter-fg` | `#fff0b5`（沿用）/ `#fff6d8` / `#6b4e0e` | 重点/推荐标签、个人空间暖底（沿用现有用户气泡等） |
     | `--im-focus` | `#b9a9ee` | 输入框与键盘焦点环（浅紫，3px 25% 透明外圈） |
     | `--im-brand` | `#6b43d8`（沿用） | 仅用于下方“品牌标识清单”中的位置 |

   - **品牌标识清单**（唯一允许深品牌紫的位置，守护测试白名单由此生成）：

     | 位置 | 文件 / 选择器 | 处理 |
     |---|---|---|
     | 应用左栏 logo | `app/shell/app-shell.css` 的 logo 选择器（L6）、`app/shell/nano-brand.tsx` | 改为 `var(--im-brand)`，保持紫色 logo |
     | 工作区欢迎吉祥物 | `chat/components/workspace-welcome.css` L9 | 改为 `var(--im-brand)` |
     | Agent 插画 | `agent-cover.tsx` | Agent 形象属 spec 非目标，保持原样并豁免 |
     | Desktop 启动页 logo | `apps/desktop/src/host_server/startup_page.rs` 的 logo `<path fill>` | 保持 `#6B43D8` |
     | 官网 | `features/home/**` | 非目标，整体豁免 |

   - 迁移映射（机械替换后逐页复核）：`--im-accent`→`--im-action`、`--im-accent-fg`→`--im-action-fg`、`--im-accent-2`→`--im-action-hover`、`--im-accent-soft`→`--im-tint`、`--im-accent-border`→`--im-tint-border`；Tailwind `*-im-accent`→`*-im-action`。硬编码紫色按其角色改为上述 token。`features/home/product-entry.css` 的 5 处改指 `--im-brand` 或 `--crew-*` 以保持官网现状。
   - 理由：只改值不改名会让“accent=深紫”的旧认知继续误导后来者和 Agent；完整改名让每个使用点表达语义，配合决策 5 的守护测试防回退。
   - 拒绝备选：保留 `--im-accent` 作兼容别名（新代码仍会选它，且无法区分 action 与 tint 语义）。
   - 风险：`--im-accent` 被用作文字/图标色或 `color-mix` 着色的地方迁移后变为炭黑或灰调。对策：M1 逐页复核设置中心与 Agent 页，需要浅紫氛围的位置（锁定态、选中、推荐、信息标签）改用 `--im-tint*`；其余区域（聊天、任务、产物面板）接受机械映射结果并在验收中目检主界面。

3. **强调层级规则：每个区块至多一个实心主按钮，每屏至多一个米黄 hero**
   - 规则：执行命令的主动作用炭黑实心；同区块其他动作用白底细边次按钮或浅紫轻按钮；危险动作用白底红字细边（不用红色实心，除最终确认弹窗）；页面级“最重要的前进动作”用米黄 hero，每屏只一个。
   - 本次在范围页面的 hero 位置：Agent 详情头「发消息」、节点详情头「创建助手」、节点列表头「连接节点」；弹窗（如连接节点弹窗）内已是单一焦点，其唯一主按钮保持炭黑，不叠加 hero；其余页面不设 hero。iOS 对应：Agent 主页「发消息」（`AgentsView.swift` 主行动按钮）；实施时若发现其他页面确有更合适的唯一页面级入口，按本规则评估并记入 review，不为凑数增加。
   - 理由：用户反馈的核心是“一大堆紫色按钮”，单纯换色而不减少实心按钮数量，会变成“一大堆黑色按钮”。

4. **iOS 保留 `NanoTheme.accent` 名称、改为墨色语义，新增 `hero` 与 `brand`**
   - `Accent.colorset`：浅色 `#1f1d24` / 深色 `#f2f0f5`（`accentForeground = Surface` 自动得到白字/深字）；`SoftAccent.colorset`：浅色 `#f1edfb` / 深色 `#2b2734`；新增 `Hero.colorset` 浅色 `#ffd862` / 深色 `#f5c94a` 与 `HeroForeground` `#2b2214`；新增 `Brand.colorset` 浅色 `#6b43d8` / 深色 `#bb9aff`。
   - `NanoTheme` 增加 `hero`、`heroForeground`、`brand`、`toggleOn`；`CrewdenButtonStyle` 新增 `.hero` 变体与 `crewdenHero` / `crewdenHeroFull`；`.secondary` / `.compactChipAccent` 前景改 `NanoTheme.ink`（浅紫底 + 深色字）；`CrewdenIconTone.brand`（设置与 Agent 行图标默认色调）改为 `softAccent` 底 + `ink` 前景，与 Web “浅紫底、深色字”一致，避免几乎每行都出现深紫图标；`NanoTheme.brand` 只用于品牌标识视图。
   - **开关单独用色**：新增 `ToggleOn.colorset` 浅色 `#1f1d24` / 深色 `#9c93c4`（低饱和灰紫，饱和度约 29%）。iOS Toggle 的滑块恒为白色，若沿用深色外观近白的 Accent 会无法分辨开关；高饱和紫又违反深色模式无刺眼紫的要求。两种外观角色一致：都是“与轨道底色拉开明度的中性墨色系”。**全 App 所有 `Toggle`**（含范围外的 `Features/Chat/ChatInfoView.swift` 置顶/免打扰与 `InteractiveControls.swift`）统一显式 `.tint(NanoTheme.toggleOn)` 或经 `CrewdenToggleRow`，避免深色外观下继承近白 tint。
   - `Color.purple` / `.purple`：`UI/` 与 `Features/Me`、`Features/Agents` 内改为 `NanoTheme.softAccent` 等语义色；`Features/Chat/InteractiveCharts.swift`、`InteractiveNodeView.swift` 的 `.purple` 是数据可视化分类色，保持并豁免。
   - Tab 选中图标：`Tab*Selected.imageset` SVG 描边 `#5D448C` 统一改为墨色 `#1f1d24`、保留粉彩填充（含深色外观的对应资源或模板渲染）；全局 `.tint` 随 Accent 自动变墨色。
   - 理由：在 Apple 平台 “accent/tint” 即交互强调色，是平台惯用语义；229 处引用改名收益低、风险高。Web 改名是因为 CSS 变量名直接被复制成新代码，iOS 由 `CrewdenFormKit` 组件封装为主要入口，守护测试改为约束颜色值与 `brand` 使用范围。

5. **用守护测试消灭“深紫回流”和“官网装饰外溢”这两类错误**
   - **颜色解析**：识别 `#rgb`、`#rgba`、`#rrggbb`、`#rrggbbaa`、`rgb()/rgba()`（逗号与空格语法）、`hsl()/hsla()`、`oklch()`（换算到 sRGB），统一转 HSL。
   - **“深紫”判定**：色相 245°–300°、饱和度 ≥ 30%、亮度 ≤ 62%，且不透明度 ≥ 0.35。透明度更低的叠加色（如 `#6b43d81a`）呈现为浅紫底，不判定；`box-shadow`/`text-shadow`/`filter: drop-shadow` 值与名称含 `shadow` 或 `overlay` 的变量定义行不判定（如 `--im-shadow` `rgb(48 32 73 / .12)`）。
   - **豁免清单**（写在测试顺部，每项附理由）：决策 2 的品牌标识清单；Open Intelligent UI 图表分类色 `--iui-purple`；iOS `Features/Chat/InteractiveCharts.swift`、`InteractiveNodeView.swift` 分类色。
   - `tests/contract/test_web_palette_contract.py`（M1）：
     1. `src/IM/frontend/src` 不再出现 `--im-accent` 与 `im-accent` Tailwind 类；
     2. 扫描 `src/IM/frontend/src/**/*.{css,ts,tsx}` 与 `apps/desktop/src/host_server/startup_page.rs`，豁免清单外不得出现“深紫”；
     3. `var(--im-brand)` 只允许出现在品牌标识清单文件；
     4. `--im-action`、`--im-tint*`、`--im-hero*`、`--im-focus` 的定义值不落入“深紫”判定；
     5. `features/home/**` 之外不得出现硬偏移投影与点阵背景。硬偏移投影：`box-shadow` 的非 `inset` 层，x 或 y 偏移绝对值 ≥ 2px、模糊半径为 0、颜色不透明度 ≥ 0.35（选中条 `inset 3px 0 0`、高光 `inset 0 1px 0`、低透明分隔线不判定）；点阵：`radial-gradient` 配合 `background-size` 的重复小圆点。
     6. 自带反向用例：对内嵌样本字符串断言 `#6b43d8`、`#5D448C`、`rgb(107 67 216)`、`oklch(0.5 0.2 290)`、`box-shadow: 4px 4px 0 #18171c` 会被拦住，`#6b43d81a`、`--im-shadow` 与 `#f1edfb` 不会。
   - `tests/contract/test_ios_palette_contract.py`（M2）：`Accent`、`SoftAccent`、`Hero`、`ToggleOn` colorset 各外观与 `Tab*Selected` SVG 颜色不落入“深紫”，`ToggleOn` 各外观饱和度 ≤ 40%；每个 `\bToggle(` 调用须经 `CrewdenToggleRow` 或其修饰链含 `.tint(NanoTheme.toggleOn)`（按调用而非按文件判定；`ProgressView` 等非开关控件的 `.tint(accent)` 不受影响）；`UI/`、`Features/Me`、`Features/Agents`、`App/` 的 Swift 源码不出现 `Color.purple` / `.purple`；`NanoTheme.brand` 只出现在定义处 `UI/CommonViews.swift`（iOS 品牌标识使用图片资源 `CrewdenMark`，见 `ChatContinuityTitle.swift`、`AuthView.swift`，不经颜色 token）；自带同类反向用例。
   - 理由：本问题是规范缺位导致的系统性回流（spec 根因），只修一次会再次出现；测试失败信息指向产品原则文档的用色纪律。

6. **Desktop 启动页纳入范围**
   - `startup_page.rs` 是每次打开 Desktop 都会看到的应用界面，属于 spec “应用内整体配色”范围。品牌字改墨色、进度条改浅紫到米黄的柔和渐变、主按钮改炭黑、焦点改浅紫 `#b9a9ee`，logo 保持品牌紫；只改内联 CSS 字符串，不改启动逻辑。
   - 理由：漏掉它会让用户每次启动先看到深紫大按钮，与“应用内去深紫”相悖。

7. **应用内移除官网式装饰**
   - 清理清单（按守护规则 5 判定的全部应用内违例）：`settings/remote-access/remote-access-page.css`（L35–L39、L71、L287）、`onboarding/onboarding.css`（L198/L200 深紫按压唇、L206、L320、L325、L594–L615、L641、L809）、`chat/bind-confirm.css`（L9、L63/L65 按压唇、L83）、`auth/auth-page.css`（L46）、`settings/models/models.css`（L224/L229/L361 按压唇）。硬偏移投影改为柔和阴影 token（`--im-shadow`）或 1px 细边，深紫“按压唇”改为普通按下态，粗描边改为 1px `--im-border`，点阵背景改为纯色或 `--im-tint-surface`；内容与布局不变。实施时以守护测试实际输出为准补齐清单。
   - 理由：spec 要求“应用内没有官网那样的倾斜标签、粗描边硬投影、大面积点阵或密集角色装饰”，现有这两处是已知违反点；守护规则 5 防止再引入。

8. **把风格定位与用色纪律写入长期规范**
   - [web-im-principles.md](../../product/web-im-principles.md) 的「Crewden 的视觉风格」改写为：定位（面向年轻人，简洁、活泼、温暖的成熟商业产品）；官网 vs 应用的分工（官网可更活泼花哨，应用更简洁安静，不用倾斜标签、粗描边硬投影、点阵与密集角色装饰）；四种颜色角色与强调层级规则（决策 1–3 的用户可理解版本）；红线“深紫或高饱和紫不做大块填充，很浅的紫可作侧边与背景”。
   - [AGENTS.md](../../../AGENTS.md) 开工路由表“前端产品取舍”行补一句指向该段；[frontend-experience.md](../../development/frontend-experience.md) 首段已指向产品原则，无需改动。

## 接口与数据流

无后端、协议或数据改动。前端颜色解析链：组件 CSS / Tailwind 类 → `global.css` 语义 token → 具体色值；iOS：视图 → `NanoTheme` / `CrewdenButtonStyle` → Asset Catalog colorset（light/dark）；Desktop 启动页：Rust 内联 HTML/CSS 字符串。

## 前端原型

- **要通过原型判断的设计决定**：主操作颜色（决策 1）、选中态与轻按钮浅紫底是否足够清楚（决策 2）、每屏一个米黄 hero 的强调层级（决策 3）。
- **原型入口**：[prototype.html](prototype.html)（默认展示采用的方案 C；A/B/现状 保留作对照）。
- **用户目标与体验方案**：用户在设置与 Agent 设置页第一眼读到分组、字段与状态，能立即找到唯一的最重要入口，不被成排深紫控件干扰；品牌仍可辨认。
- **用户需要判断的问题**：去紫后是否更简洁轻快、更像成熟商业产品，同时主操作仍易找到。
- **呈现方式与覆盖范围**：现有页面背景 + 局部配色对照。覆盖 Agent 设置页（列表选中、详情头、页签、分区导航、表单焦点、链接、开关、勾选、标签、危险/次要/主按钮）、节点详情页（hero、Chrome 卡、引擎勾选、保存）与“连接节点”弹窗（推荐项、唯一主下载按钮）。
- **交互边界**：开关、勾选、保存（模拟成功提示）、打开/关闭连接弹窗可操作；其余为静态背景；顶部深色栏与橙色虚线标注为演示，不属于产品。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| `/settings/agents/:id`（Agent 详情与助手设置） | `~/.cache/nano-evidence/feat-1183-stage4/07-web-agent-jump-1280.png`：深紫「发消息」、深紫齿轮底、深紫页签下划线、深紫选中分区、深紫“AI 生成/测试模型”链接 | 沿用布局、分区与文案；改善：去掉同屏 5 类深紫，降低视觉噪音 | 米黄「发消息」为唯一 hero；齿轮为浅紫轻按钮；页签下划线、链接、开关为炭黑；选中分区浅紫底深色字 |
| `/settings/nodes/:nodeId` | `~/.cache/nano-evidence/feat-1183-stage4/02-web-node-detail-top-1280.png`：深紫「创建助手」、深紫勾选框、深紫「连接 Chrome」文字、浅紫节点图标底 | 沿用 feat-1183 扁平结构与暖琥珀保存条；改善：去掉深紫实心与文字 | 米黄「创建助手」；勾选炭黑；「连接 Chrome」白底细边次按钮；图标底保留浅紫 |
| 「连接节点」弹窗 | `~/.cache/nano-evidence/feat-1183-stage4/09-web-connect-modal-1280.png`：深紫描边推荐卡、深紫实心下载按钮、深紫页签字 | 沿用信息结构；改善：推荐项不再靠深紫描边 | 推荐卡炭黑细描边 + 米黄浅底、米黄“推荐”标签；下载按钮炭黑；分段控件白底选中 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| 颜色角色分工（炭黑主按钮与开启态控件、浅紫选中与轻按钮、米黄唯一 hero 与重点标签、深紫仅 logo） | must-match | 设置中心全部分区、Agent 列表/详情/设置/工作页、连接节点弹窗 | `1280×800`、`900×640`；正常数据、保存中、保存成功/失败、禁用态 | M1 `[reviewer]` 1–3，M1 `[worker]` 3 |
| 强调层级（每区块至多一个实心主按钮、每屏至多一个米黄 hero、危险动作白底红字细边） | must-match | 同上 | `1280×800` | M1 `[reviewer]` 2–3，M1 `[worker]` 3 |
| 具体像素间距、圆角、阴影与原型逐像素一致 | may-adapt | 同上 | — | 沿用现有组件尺寸，原型只表达颜色与层级 |
| iOS 对应界面 | may-adapt | iOS「我」/设置、Agent 主页与设置 | iPhone 浅色 + 深色 | 按决策 3–4 的同一角色映射，M2 `[reviewer]` 1–3 |
| 原型顶部演示栏、方案切换与橙色标注 | out-of-scope | 仅 `prototype.html` | N/A | 产品不含 |

### 原型走查

- **实际渲染与走查范围**：Playwright Chromium 渲染 `1320×1080` 画布内的 `1280×800` 产品区，逐一截取 4 种方案 × 2 个页面，以及弹窗（现状/方案 C/标注开启）。检查结论：方案 C 中米黄 hero 是同屏唯一暖色实心块，主操作易找；浅紫选中底与深色字可辨；炭黑开关/勾选在白底上对比清楚；无深紫大块。
- **代表性截图**：`~/.cache/nano-evidence/feat-1188-proto/`（`agent-{current,ink,butter,mix}.png`、`node-{current,ink,butter,mix}.png`、`modal-{current,mix,anno}.png`）。
- **侧栏浅紫背景**：方案 C 已补渲染 `--im-tint-surface` 侧栏背景（`agent-mix.png`、`node-mix.png` 重拍），浅紫氛围可见且不抢内容；选中行在浅紫侧栏上需更深一级的 `--im-tint-strong`，已写入 token 表，M1 前后对照截图再确认。
- **未验证项**：`900×640` 与 iOS 外观未在原型中渲染，由 M1/M2 真实产品验收覆盖。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Group 1 代码与规范一致性 | token 迁移是否完整无遗漏、映射语义是否正确（action/tint/hero/brand）；硬编码紫色是否清零；品牌标识清单与豁免清单是否与设计一致；守护测试是否真能拦住旧错（运行内嵌反向用例，并临时注入深紫/硬投影验证失败）；Desktop 启动页只改配色；官网是否未受影响；产品原则、AGENTS.md 与 delta-spec 是否准确 | `change-code-review`（Stage 4） | 完整 diff；`npx tsc --noEmit`、受影响 Vitest、`npm --prefix src/IM/frontend run build`；两份守护测试及反向注入验证；`check_source_size.py`、`check_platform_parity.py`、`check_desktop_acceptance.py`、`./scripts/docs-check` |
| Group 2 真实界面体验 | 设置中心各分区、桌面本机节点页、Agent 列表/详情/设置/工作页与 iOS 对应界面是否达到“简洁、轻快、温暖的成熟商业产品”，主操作易找、状态语义色可辨、品牌可辨认、无深紫大块；米黄 hero 仅出现在决策 3 的清单位置且每屏至多一个；远程访问与引导页无硬投影/粗描边/点阵；iOS 深色开关开关态可分辨；Desktop 启动页无深紫实心按钮；与官网同族但更安静 | `frontend-experience-review`（Stage 4，Web 与 iOS 同一审查者） | Web：隔离 `--profile daily` 真实服务，Playwright 在 `1280×800`、`900×640` 实操并截前后对照（基线取 `origin/develop` 构建或已有 feat-1183 截图）；Desktop 本机节点页按 feat-1183 方式注入 Desktop 上下文渲染；真实 macOS Desktop（本地构建的候选包连接同一隔离服务）截启动页与一张设置页；iOS：模拟器连接同一隔离服务，浅色与深色各截「我」/设置、节点、Agent 主页、Agent 设置（含开关开/关态） |

**关键旅程录屏**：录一段 Web `1280×800` 旅程：设置中心依次浏览各分区 → 节点详情 → 打开连接节点弹窗 → 进入 Agent 详情与助手设置、切换开关并保存成功。保存至 `~/.cache/nano-evidence/journeys/feat-1188-calm-commercial-palette/`。iOS 只需截图，不录屏（纯配色变化，无新交互流程）。

## 契约层增量 (delta-spec)

- `im / agents-nodes`：[specs/im/agents-nodes.md](specs/im/agents-nodes.md)——“设置 detail 页工具勾选态按存储真值渲染”中“主题紫柔和锁定”改为“浅紫柔和锁定（不使用深紫或高饱和紫实心填充）”；“真人管理者可以独立启用和停用 Agent”中已停用态「启用」由“品牌强调色”改为“醒目的深色墨色文字，不使用深紫或品牌紫”。
- 其余 `docs/specs/im/*`：no spec delta（已检索“紫 / 品牌 / accent / 强调色”，仅上述两处约定控件配色；`ios-client.md` “Web 与 iOS 共享配色”仍成立，并由本次进一步对齐；`auth-tenancy.md` 对官网“紫色眨眼气泡标识”的描述属官网与 logo，不变）。
- 产品原则 `docs/product/web-im-principles.md` 与 `AGENTS.md`：按决策 8 在 M1 直接修改（属于产品层长期事实，非 current spec）。

## 风险与回退

- **机械迁移误伤非范围页面**（聊天、任务图、产物面板中 `--im-accent` 被映射为炭黑/灰调）：属于 spec 的“主界面通用控件”范围，验收目检；若个别位置需要浅紫氛围改用 `--im-tint*`。
- **Vitest 断言写死颜色或类名**：迁移时同步更新断言，保持用户语义不变。
- **iOS 深色模式对比度**：墨色在深色外观为近白、hero 用较深米黄并配深色字、开关使用独立 `ToggleOn` 低饱和灰紫；M2 深色截图逐项核对。
- **Windows Desktop 启动页无实机**：启动页源码跨平台共用，缺少 Windows 交互会话时按桌面验收表记缺口。
- **回退**：纯样式与文档改动，无数据迁移；revert 对应 PR 即可恢复。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM + Gateway + 前端产物） | `./scripts/e2e-down.sh --wt /tmp/nano-e2e-feat-1188` | `npm --prefix src/IM/frontend run build && ./scripts/e2e-up.sh --wt /tmp/nano-e2e-feat-1188 --profile daily` | `source /tmp/nano-e2e-feat-1188/.e2e-ports.env && curl -fsS "$IM_URL/health"` |

（以上命令在实施 worktree 根目录执行。）

**Review 驱动方式**：
- Group 1：在实施 worktree 运行上述构建、类型检查、Vitest、两份守护测试与 CI 检查脚本；对守护测试做一次反向验证（临时在设置页 CSS 写入 `#6b43d8` 实心背景与 `box-shadow: 4px 4px 0 #000`，确认测试失败后撤销）；`cargo check --manifest-path apps/desktop/Cargo.toml`确认启动页编译。
- Group 2：Web 连接隔离服务（端口见 `.e2e-ports.env`），Playwright Chromium 实操截图；Desktop 本机节点页沿用 feat-1183 的 `window.__CREWDEN_DESKTOP__` 注入（参见 `src/IM/frontend/src/desktop/desktop-context.ts`）与 `/desktop/v1/*` 拦截；真实 macOS Desktop 按 [apps/desktop](../../../apps/desktop) 的本地构建说明启动候选包，观察启动页后连接隔离服务；iOS 用独立模拟器（`NANO_IOS_SIMULATOR_ID`）`./src/IM/ios/scripts/build.sh build` 后以 Debug `NANO_IM_BASE_URL` 指向同一隔离服务，切换系统浅色/深色截图。

**验收前置**：Playwright Chromium、`ffmpeg`、Rust/Tauri 本地构建环境、Xcode 与可用 iOS 模拟器（`xcrun simctl list devices available` 核验）；Windows 交互会话无（启动页 Windows 端记缺口）。所有依赖该现场的审查完成前不执行 `e2e-down.sh`。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Web/Desktop 配色体系与设置、Agent 页梳理 + 规范 | 无 | A | `src/IM/frontend/src/**`（token、全部 `--im-accent*` 与硬编码紫迁移、品牌标识清单、设置中心与 Agent 页强调层级、决策 7 清单内文件去官网式装饰、`features/home/product-entry.css` 保持官网现状）、`apps/desktop/src/host_server/startup_page.rs`（仅内联配色）、`tests/contract/test_web_palette_contract.py`、`docs/product/web-im-principles.md`、`AGENTS.md`、相关 Vitest | `[reviewer]` 1. Web 与桌面端主界面、设置中心全部分区（含桌面本机节点）、Agent 列表/详情/设置/工作页及 Desktop 启动页无深紫或高饱和紫实心块，浅紫只作侧栏与选中底、轻按钮、标签与锁定态，logo 品牌可辨；<br>2. 每区块至多一个实心主按钮、米黄 hero 只在决策 3 清单位置且每屏至多一个，主操作易找，次要与危险动作视觉退后但可辨；<br>3. 保存成功/失败、警告、危险、禁用、在线/离线/失败/等待审批、已停用 Agent 的「启用」等状态仍清晰可辨，`1280×800`、`900×640` 下无回归；<br>4. 应用内（含远程访问、引导、绑定确认、登录与模型页）无硬偏移投影、按压唇、粗描边或点阵装饰，与官网同族但更安静；官网首页、博客、下载页外观不变；<br>5. 从 AGENTS.md 可进入产品原则读到风格定位与用色纪律。<br>`[worker]` 1. `npx tsc --noEmit`、受影响 Vitest、前端 build、桌面 crate `cargo check` 通过；<br>2. `test_web_palette_contract.py`（含内嵌反向用例）通过，临时注入深紫或硬投影时失败；`check_source_size.py`、`check_platform_parity.py`、`check_desktop_acceptance.py`（申报“不涉及”及依据）、`./scripts/docs-check` 零阻断；<br>3. 隔离真实服务前后对照截图、真实 macOS Desktop 启动页与设置页截图、原型对照结论记入 unit，录制关键旅程。 |
| M2 | iOS 配色体系与设置、Agent 页对齐 | 无 | A | `src/IM/ios/NanoIM/Assets.xcassets/{Accent,SoftAccent,Hero,HeroForeground,Brand,ToggleOn}.colorset`、`Tab*Selected.imageset`（SVG 描边改墨色）、`UI/CommonViews.swift`、`UI/CrewdenFormKit.swift`（`.hero`、`.secondary`、icon tone、toggle row）、`Features/Me/*`、`Features/Agents/*` 中的强调层级、开关 tint 与 `Color.purple`、全 App 其余 `Toggle` 的 tint（含 `Features/Chat/ChatInfoView.swift`、`InteractiveControls.swift`）、`tests/contract/test_ios_palette_contract.py`、相关 iOS 单测 | `[reviewer]` 1. iOS「我」/设置（含节点、模型、团队）与 Agent 主页、设置、工作相关页面无深紫实心块与深紫行图标，按钮、选中、开关、链接、Tab 选中图标与 Web 呈现同一角色分工；<br>2. Agent 主页「发消息」为米黄 hero，其余主按钮为墨色；<br>3. 深色模式下无刺眼高饱和紫，文字与按钮对比清楚，开关开/关两态一眼可分（含聊天信息页置顶/免打扰）；状态语义色可辨。<br>`[worker]` 1. `./src/IM/ios/scripts/build.sh build` 与 `test` 通过；<br>2. `test_ios_palette_contract.py`（含内嵌反向用例）通过，临时注入 `Color.purple` 或深紫 colorset 时失败；<br>3. 模拟器浅色/深色截图（含设置页与聊天信息页置顶/免打扰开关两态）记入 unit。 |

M1 与 M2 文件范围不相交、验证环境不同（浏览器 vs 模拟器），可真实并行；两份守护测试分文件避免冲突。
