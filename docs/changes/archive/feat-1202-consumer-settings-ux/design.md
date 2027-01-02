# feat-1202: 设置中心与助手配置面向消费者的商业产品体验重塑 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- `src/IM/frontend/src/features/settings/models/models-page.tsx`、`model-services-panel.tsx`、`model-service-editor.tsx`、`models.css`：承载「设置 · 模型」列表页、节点切换栏、AI 安全把关提示条、模型服务卡片、ChatGPT 订阅引导入口与模型服务编辑表单。当前存在 4 个突出的内部后台式体验缺陷：
  1. `.model-services .model-device label { flex: 1; max-width: 75% }` 迫使节点下拉框悬在宽白条中部，左右留出失衡空白；
  2. `ModelServiceEditor` 在非首次引导态对 `draft.models` 中的每一个模型同时摊开两列输入框（`模型 ID` + `模型显示名称`）和原生 `<details><summary>▶ 模型能力` 折叠三角，8 个模型即铺满 16 个常驻白框输入框与 8 个原生小三角，且「配置网络代理」「获取可用模型」「＋ 添加模型」均为无边界裸文字按钮（`.model-link`）；
  3. 服务卡片使用原生 `<details className="model-inventory"><summary>▶ 已配置 N 个模型` 与 `<details className="model-subscription"><summary>▶ 登录 ChatGPT 订阅`，未展开时看不到任何常用模型预览；
  4. AI 安全把关提示条在缺少 `model_display_name` 时直接把 `codexOAuth:gpt-6-luna` 等内部 `<provider>:` 路由前缀展示给终端用户。
- `src/IM/frontend/src/features/settings/settings-surfaces.css`、`settings-center.css`、`account/account-page.tsx`、`company/company-members-page.tsx`、`company/company-members-page.css`、`company/team-settings-card.tsx`、`policies/attachment-capacity-panel.tsx`、`nodes/nodes-page.css`：承载设置中心六个子页的容器框架与各页卡片。当前各子页版心宽度与字号各自为政（`models.css` 为 `784px / 23px`、`nodes-page.css` 为 `860px / 26px`、`settings-surfaces.css` 为 `960px / 30px`、`company-members-page.css` 为 `1000px / 28px`），页面 `<h1>` 与左侧导航词条不一致（导航为「账号与安全」「团队与成员」，右侧标题却显示「账号」「成员管理」），且账号页（`▶ 账号详情`）、团队页（`▶ 加入方式` + 原始复选框 + 未改名也常亮抢眼的「保存」主按钮）和存储容量页（`▶ 可见账号用量`）普遍依赖浏览器原生 `<details><summary>` 折叠三角。
- `src/IM/frontend/src/features/settings/agents/agent-detail-navigation.tsx`、`agent-detail-page.tsx`、`agent-details.css`、`agent-settings.css`：承载智能体管理与「助手设置」界面。当前 `.agent-subnav` 为细横线裸文字条，「模型与推理」顶部的当前配置摘要将引擎和带内部前缀的模型 ID 拼成普通灰字加裸链接「测试模型」，与主标签栏和卡片视觉脱节。

### 既有约束

- **配色与品牌契约**：本 unit 建立在 `feat-1188-calm-commercial-palette`（「浅薰衣草紫 `--im-tint*` + 暖米黄 `--im-hero: #ffd966` + 低饱和鸢尾紫小控件 `--im-action: #625694`」）之上，所有新增/调整样式必须严格消费 `tokens.css` 语义变量，通过 `tests/contract/test_web_palette_contract.py`（禁止高饱和大块深紫、零模糊硬偏移阴影与圆点网格背景）。
- **后端协议与乐观锁零破坏**：不修改 `packages/product-contracts`、`apps/im-server`、`apps/node` 或任何 HTTP/WS/RPC 载荷结构；保留模型配置 `revision` 乐观锁与冲突对比、只写密钥保护、离线草稿保留、独立只读 `discover` 请求竞态保护、账号并发保存保护，以及 Agent 设置的分组整组保存与能力开关即时提交契约。
- **单文件体积与测试契约**：修改源码文件须满足 `scripts/check_source_size.py`（不新增超限大文件；`agent-detail-page.tsx` 既有大文件通过抽离小型纯展示子组件避免膨胀），新增或修改测试文件满足 `tests/contract/test_test_naming_and_size_contract.py`（单测试文件 `< 400` 行，既有历史大测试文件只做必要的断言对齐或拆出独立新测试文件）。
- **桌面系统交互门禁**：不新增或无故改动 `scripts/check_desktop_acceptance.py` 监控的系统级剪贴板、文件选择、原生确认框或外链代码行，聚焦纯界面信息组织与表单交互。

### 可复用能力

- **用**：`tokens.css` 已落地的 `--im-hero*`、`--im-tint*`、`--im-action*`、`--im-surface*`、`--im-success*` 语义色板；`settings-center-nav.tsx` 已有的 `settings.center.account`（「账号与安全」/ `Account & security`）和 `settings.center.company`（「团队与成员」/ `Team & members`）多语言词条（直接复用即可统一页头与左栏命名，无需修改共享 `src/IM/frontend/src/i18n/*.json`）；`lucide-react` 现有图标（`ChevronDown`、`ChevronUp`、`SlidersHorizontal`、`Plus`、`RefreshCw`、`ShieldCheck`、`Sparkles`、`Zap`）；`ModelSelect` / `ModelIdCombobox` 与 `ModelDiscoveryModal` / `ModelProxyDialog`。
- **改**：`ModelServiceEditor`（拆为连接卡与紧凑模型列表，支持单行按需展开）、`ModelServicesPanel`（服务徽标、模型预览胶囊、无原生三角展开与易读审核模型名）、`AccountPage` / `TeamSettingsCard` / `AttachmentCapacityPanel`（去除原生 `<details>` 三角、内嵌直出元数据与无障碍胶囊开关）、`agent-details.css` / `agent-detail-page.tsx`（胶囊分段子导航与结构化运行配置摘要条）。
- **不用**：不引入新的第三方 UI 组件库，不新建冗余的跨包配置字段。

### 相关历史

- `feat-1155`（统一设置中心 IA 与二级导航）：建立了左侧 `224px` 设置中心导航栏，但子页沿用了各自历史页面模板，留下了版心宽度、标题词条与卡片密度不一致的割裂感。
- `feat-1168`（节点与模型 AI 安全把关引导）：引入了模型页安全把关提示条与服务/模型徽标，本单保留其全部 `data-testid`（`models-guardrail-purpose-banner`、`models-return-to-origin-btn`、`models-guardrail-node-link`、`model-service-guardrail-badge`、`model-item-guardrail-badge`、`model-remove-last-guardrail-warning`）与查询参数深链行为。
- `feat-1188-calm-commercial-palette`（本单前置基线分支）：确立了「浅薰衣草紫 + 暖米黄」全产品色板与色板契约测试，本单在此基础上完成设置中心与助手配置的信息架构与交互质感升级。

## 架构总览

本次变更全部收敛在 Web / Desktop 共享前端的 `src/IM/frontend/src/features/settings/` 目录内，不跨包改动协议或运行时状态机：

```mermaid
flowchart TD
  SC["SettingsCenter (/settings/*)<br/>统一 860px 版心 · 24px 页头 · 16px 卡片语言"]
  MP["ModelsPage + ModelServicesPanel<br/>紧凑节点栏 · 易读安全模型胶囊 · 品牌徽标服务卡 · 订阅引导卡"]
  ME["ModelServiceEditor + CompactModelRow<br/>连接与凭据区块 + 可用模型紧凑单行列表（按需单行展开调参）"]
  AC["AccountPage<br/>名片式直出 @username / 角色 / ID / 加入日期 · 资料卡内聚保存栏"]
  TC["CompanyMembersPage + TeamSettingsCard<br/>dirty 感知保存按钮 · 无障碍胶囊拨动开关（允许公开申请）"]
  CP["PoliciesPage + AttachmentCapacityPanel<br/>现代胶囊展开成员用量明细（零原生 details 三角）"]
  AG["AgentNavigation + AgentModelSummaryBar<br/>分段胶囊二级子导航 · 引擎+易读模型胶囊 + 轻量测试模型按钮"]

  SC --> MP --> ME
  SC --> AC
  SC --> TC
  SC --> CP
  AG
```

- **Before**：设置中心 6 个子页版心从 `784px` 到 `1000px` 跳变、标题与导航名错位，到处散落浏览器原生 `▶` 折叠三角与裸文字链接；多模型服务编辑态把所有模型的输入框一次性铺满长屏；Agent 二级导航与模型摘要条像纯文本调试条。
- **After**：所有设置子页共享统一的 `860px` 商业级版心与页头规范，全站设置消除原生 `▶` 折叠三角；模型编辑态分层为「连接与凭据」与「可用模型紧凑行（按需展开单行调参）」；团队公开申请升级为直观胶囊开关且保存按钮按修改态降噪；Agent 设置拥有精致的分段胶囊子导航与结构化模型摘要条。

## 关键决策

1. **模型服务编辑器拆为「连接与凭据」与「可用模型」两层，多模型默认收拢为紧凑单行，单模型、新增空白行与校验异常行自动展开**
   - **理由**：用户编辑已有 5–10 个模型的服务时，最常见任务是「更换 API Key / 代理」「增删一个模型」或「单独调整某一个模型的参数」。紧凑单行让整个编辑表单在一屏内完整呈现头尾动作，点击目标行的「调参 / Configure」按钮即可原位展开全部字段；而当 `firstRun === true`、`draft.models.length === 1`、`!model.id.trim()`（刚点击「＋ 添加模型」或尚未填 ID）或该行存在 `reasoningErr` 时自动处于展开态，既不给单模型新手增加一次多余点击，也保持既有单模型编辑与新增模型测试流顺畅无阻。
   - **拒绝备选**：弹窗嵌套编辑单个模型（打断表单上下文，且与外层 `ModelDiscoveryModal` / `ModelProxyDialog` 双层弹窗冲突）；永远全部折叠含单模型服务（首次添加单模型服务时还要多点一次展开，徒增摩擦）。
   - **风险与应对**：用户在紧凑行折叠某模型后直接点「保存修改」时，若浏览器原生 `required` 输入框被卸载会导致无法聚焦空 ID。通过「空白 ID（`!model.id.trim()`）及存在 `reasoningErr` 的行强制自动展开」在状态派生层根除隐藏必填项失焦问题。

2. **具象化模型配置工具栏与次级操作按钮，彻底替换散落裸文字链接**
   - **理由**：「配置网络代理」「获取可用模型」「＋ 添加模型」承担明确的功能触发职责，此前全部使用无边框 `.model-link` 裸文字，看起来像内部调试入口。将其统一为带清晰边界与微图标的次级轻按钮（`.model-btn-tint` / `.model-btn-outline`），与暖米黄主提交按钮（`.model-primary`）拉开清晰主次。
   - **拒绝备选**：全部做成实心暖米黄按钮（多个主按钮同屏互相抢焦点）。

3. **模型服务列表修复节点栏排版、展示服务品牌首字母徽标与模型预览胶囊，并对缺少显示别名的内部模型标识做人类易读化展示**
   - **理由**：移除 `.model-device label` 的 `flex: 1; max-width: 75%` 拉伸，改为左侧紧凑包裹 `[设备图标胶囊 + ModelSelect]`、右侧锚定 `[● 在线状态胶囊]`；服务卡片头部增加温润米黄/浅紫品牌首字母徽标（如 `A` / `O` / `D` / `✦`），底部直接展示前 3 个模型的预览胶囊（超出显示 `+N`）与带现代 `ChevronDown` 图标的「已配置 N 个模型」展开按钮；ChatGPT 订阅入口在未连接时展示为带图标、价值说明与「登录 ChatGPT 订阅」动作按钮的引导卡片，点击后平滑展开登录面板。新增纯展示辅助函数 `humanizeModelLabel(raw)`：仅在界面回退展示原始模型字符串时剥离 `nano-<uuid>/` 与 `<provider>:` 内部路由前缀（如 `codexOAuth:gpt-6-luna` 展示为 `gpt-6-luna`），底层提交与存储的模型 ID 一字不改。
   - **拒绝备选**：修改后端返回的 `guardrail.model` 字段格式（会破坏节点与 IM 之间的模型路由匹配键）。

4. **统一设置中心 `860px` 版心与页头规范，复用既有 `settings.center.*` 导航词条对齐标题，零原生 `<details>` 三角**
   - **理由**：将 `settings-surfaces.css`（账号、通用、存储容量）、`models.css`（模型）、`company-members-page.css`（团队与成员）与 `nodes-page.css`（节点）统一到 `max-width: 860px; padding: 32px 28px 56px`（窄屏自适应紧凑内边距）、`<h1>` `24px / 700 / -0.025em`、副标题 `13.5px`、`16px` 圆角卡片。`AccountPage` 与 `CompanyMembersPage` 页头直接消费 `t("settings.center.account")` 与 `t("settings.center.company")`，既与左侧设置导航完全一致，又不改动 `src/IM/frontend/src/i18n/*.json`（避免牵动 `me-page` / `join-requests-entry` 的既有词条测试与全量跨端构建范围）。账号页将 `@username`、角色徽标、`data-testid="account-user-id"` 与创建日期直接整合在头像右侧身份元数据区；存储容量页将成员用量明细改为受控展开按钮，彻底清除原生 `▶` 三角。
   - **拒绝备选**：强制把成员列表也压窄到 `640px`（`860px` 足以舒适容纳成员列表的姓名、角色、状态与操作四列，同时与节点页 `860px` 完全一致）。

5. **团队设置采用原生 checkbox 驱动的现代胶囊开关与修改态感知保存按钮；Agent 设置采用分段胶囊二级导航与结构化运行模型摘要条**
   - **理由**：在 `TeamSettingsCard` 中直接展示「加入方式 · 允许公开申请」行，内部保留 `<input type="checkbox">` 并叠加 `42×24` 胶囊轨道样式，既拥有成熟消费级 App 的拨动开关体验，又天然保持键盘空格切换与 `getByRole("checkbox", { name: t("teamSettings.allowApplications") })` 无障碍契约；团队名称「保存」按钮仅在 `(nameDraft ?? query.data.name).trim() !== query.data.name` 时启用并呈现暖米黄主按钮，未改动时置灰禁用，不再与下方「一键生成并复制邀请链接」双黄撞车。在 Agent 详情页中，`.agent-subnav` 改为浅灰紫底槽 + 纯白浮起激活胶囊（`padding: 4px; border-radius: 12px`），「模型与推理」顶部当前配置区抽为简洁的 `AgentRuntimeSummaryBar`，以胶囊分别展示运行引擎与易读模型名，并将「测试模型」升级为柔和浅紫胶囊按钮。
   - **拒绝备选**：自定义无 `<input>` 的 `div` 开关（丢失原生表单与无障碍测试兼容性）。

## 接口与数据流

- **后端 / 节点 / 共享契约**：零变更。`setupNode`（`status` / `discover` / `verify_save` / `confirm_save` / `login` / `remove` / `cancel`）、`/im/v1/me`、`/im/v1/team/settings`、`/im/v1/attachments/capacity`、`/im/v1/agents/:id/*` 的请求与响应字段完全不变。
- **前端局部视图状态**：
  - `CompactModelRow` / `ModelServiceEditor`：以稳定行键维护 `openRows: Record<number, boolean>` 与能力子面板 `openCapabilities: Record<number, boolean>`。行有效展开判定：
    `isRowExpanded = firstRun || draft.models.length === 1 || !model.id.trim() || Boolean(reasoningErr) || Boolean(openRows[index])`。
    用户点击「＋ 添加模型」时自动将新行设为展开并滚动/聚焦其 `Model ID` 输入框；在多模型服务（`draft.models.length > 1`）初始进入编辑态时，已填好 `id` 且无校验错误的既有模型默认收拢为单行摘要（展示 `model.display_name || model.id`、次级等宽 `id`、`图片输入` / `推理等级` 迷你胶囊、「调参 / Configure」切换按钮与「移除模型」按钮）。
  - `humanizeModelLabel(raw: string)`（新建轻量纯函数模块 `src/IM/frontend/src/features/settings/models/humanize-model-label.ts`，供 `ModelServicesPanel` 与 `AgentDetailPage` 复用）：先去掉 `nano-<uuid>/` 节点作用域前缀，若剩余字符串形如 `<provider>:<modelId>`（如 `codexOAuth:gpt-6-luna`、`anthropic:claude-sonnet-4-5`），提取冒号后的 `<modelId>` 用于纯界面可读标签展示；已有自定义 `display_name`（且不含内部路由前缀）时优先使用 `display_name`。
- **Agent Context 与随包内置 Skill 影响判断**：本次仅优化前端人类界面排版、折叠交互与纯视觉显示格式，不改变任何模型可见的系统提示词、工具 schema、返回值通知或 `packages/personal-assistant/assets/skills/` 中的随包 Skill 描述，无 Context 生命周期影响。

## 前端原型

- **要通过原型判断的设计决定**：
  1. 模型服务编辑态（原 `#16`）拆为「连接与凭据卡 + 可用模型紧凑单行列表（按需单行展开调参）」并将代理/获取模型/添加模型改为具象按钮后，是否彻底消除「一面墙白框裸表」的怪异感；
  2. 模型服务列表页（原 `#15`）左聚右锚节点栏、品牌首字母服务卡、模型预览胶囊与订阅引导卡是否清爽自然；
  3. 设置中心统一 `860px` 版心与页头词条、消除原生 `▶` 折叠三角、将团队公开申请改为胶囊拨动开关且按 `dirty` 降噪团队名保存按钮后，是否摆脱内部后台感；
  4. Agent 设置页分段胶囊二级子导航与结构化运行模型摘要条是否符合年轻温暖的成熟商业软件定位。
- **原型入口**：[prototype.html](prototype.html)
- **用户目标与体验方案**：用户在日常维护模型密钥、增删/微调模型、管理团队准入或调整助手配置时，第一眼只看到高频核心摘要与唯一主操作，低频参数按需原位展开且不丢失上下文；Web 与 Desktop 共享同一套响应式界面。
- **用户需要判断的问题**：紧凑模型行的信息密度与「调参 ▾ / 收起 ▴」原位展开交互是否顺手；整体浅紫 + 暖米黄控件层级是否主次分明。
- **呈现方式与覆盖范围**：现有设置中心导航框架背景 + 4 个核心场景的可交互增量（模型编辑、模型列表、团队与账号卡片、Agent 设置）。
- **交互边界**：外层深色评审顶栏与橙色虚线标注开关（「标出本次新增：开/关」）严格独立于产品画布之外；模型行「调参 / 收起」「＋ 添加模型」「×」、团队名称修改激活「保存」按钮、公开申请胶囊开关及场景切换均可真实点击交互；左侧全局主栏与未选中的设置页仅作真实环境背景。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| `/settings/models` 编辑态 (`ModelServiceEditor`) | `all-pages-comparison.md` #16：8 个模型铺开 16 个白框输入框与 8 个 `▶ 模型能力` 原生三角，裸文字操作散落 | 沿用单页内原地编辑与草稿保护（不拆多页向导）；改善多模型视觉过载与控件无边界感 | 分离「连接与凭据」与「可用模型」区块，具象化工具栏按钮，多模型默认收拢为单行摘要并支持单行原位展开调参 |
| `/settings/models` 列表态 (`ModelsPage` + `ModelServicesPanel`) | `all-pages-comparison.md` #15：节点名悬空居中，安全提示裸露 `codexOAuth:`，服务卡与订阅卡依赖 `▶` 原生三角 | 沿用节点切换、安全把关跳转深链与一次性授权码流程；改善扫描效率与品牌亲和力 | 节点栏左聚右锚，审核模型名去内部前缀，服务卡加首字母徽标、模型预览胶囊与现代展开按钮，订阅入口改为引导卡 |
| `/settings/account`、`/settings/company`、`/settings/policies` | `all-pages-comparison.md` #11/#17/#18：版心 `960px`/`1000px` 与模型页 `784px` 跳变，标题与左栏不一致，多处 `▶` 原生三角，团队名保存按钮常亮抢戏 | 沿用分组卡片结构、乐观更新与即时公开申请保存；统一跨页骨架与现代控件语义 | 统一 `860px` 版心与页头词条；账号身份区直出 ID/加入时间；团队公开申请改为胶囊开关、团队名保存按修改态激活；存储明细改用现代展开按钮 |
| `/settings/agents/:agentId?view=config` (`AgentNavigation` + `AgentDetailPage`) | `all-pages-comparison.md` #21/#21b：二级导航为细底线裸字条，当前模型摘要拼成带协议前缀的灰字加裸链接 | 沿用左侧分组锚点索引与底部粘性保存栏；提升二级导航可点感与运行配置可读性 | `.agent-subnav` 升级为圆润分段胶囊；「模型与推理」运行摘要改为引擎胶囊 + 易读模型名胶囊 + 轻量「测试模型」胶囊按钮 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| 模型服务编辑态：连接与凭据 + 可用模型紧凑单行列表（默认收拢多模型、单行展开调参、新增空白行自动展开、具象工具栏按钮） | `must-match` | `/settings/models`（编辑含多模型的服务及添加模型） | `1280×800`、`900×640`（收拢态 / 单行展开态 / 新增空白行态） | `M1-R1`、`M1-W2`、`M1-W5` |
| 模型服务列表态：左聚右锚节点栏、去内部前缀的安全把关条、带首字母徽标与模型预览胶囊的服务卡、无原生 `▶` 的订阅引导卡 | `must-match` | `/settings/models` | `1280×800`、`900×640`（含已配置多模型服务 + 安全把关开启态） | `M1-R2`、`M1-W2`、`M1-W5` |
| 设置中心统一 `860px` 骨架、导航一致页头、账号身份元数据直出、团队 dirty 感知保存与公开申请胶囊开关、存储成员明细现代展开 | `must-match` | `/settings/account`、`/settings/general`、`/settings/nodes`、`/settings/models`、`/settings/company`、`/settings/policies` | `1280×800`、`900×640`（未修改态 / 编辑修改态 / 开关切换态） | `M1-R3`、`M1-R4`、`M1-W3`、`M1-W5` |
| Agent 详情分段胶囊二级子导航与「模型与推理」结构化引擎/易读模型摘要条 + 轻量「测试模型」胶囊按钮 | `must-match` | `/settings/agents/:agentId?view=config`（及 `abilities` / `automation` 二级导航） | `1280×800`、`900×640` | `M1-R5`、`M1-W4`、`M1-W5` |
| 外层深色原型评审顶栏与橙色虚线标注开关 | `out-of-scope` | 仅原型评审外框；真实产品直接渲染主导航与设置工作区 | N/A | N/A |

### 原型走查

- **实际渲染与走查范围**：已通过 Playwright Chromium 在桌面常规视口 `1280×800` 与紧凑分屏视口 `900×640` 下实际渲染并走查 [prototype.html](prototype.html) 的全部 4 个场景，覆盖标注开启/关闭切换、点击第 1 行「调参 ▾」原位展开与收起、点击「＋ 添加模型」新增自动展开行、输入团队名称激活暖米黄「保存」按钮，以及切换「允许公开申请加入」胶囊开关。
- **当前产品对照及代表性截图**：原型走查截图保存在 `/Users/czj/.cache/nano-evidence/feat-1202-prototype/`（`s1-models-edit-hl-1280x800.png`、`s1-models-edit-clean-1280x800.png`、`s1-models-edit-expanded-1280x800.png`、`s2-models-list-1280x800.png`、`s3-team-account-1280x800.png`、`s4-agent-config-1280x800.png` 及对应 `900x640` 截图），与当前产品截图（`all-pages-comparison.md` 中的 #11–#22b）逐页对照。
- **体验判断与修正**：
  1. 对照原 #16 模型编辑页：5 个模型在收拢态下仅占约 `240px` 高度，用户无需滚动即可同屏看到 API Key 与保存按钮；点开单个模型的「调参 ▾」后原位出现淡紫底抽屉编辑框，上下文清晰不跳页。
  2. 走查 `900×640` 窄桌面视口时确认 `form-grid-2` 在 `< 960px` 自动单列折行，无横向溢出或按钮挤压。
  3. 走查 `s3-team-account-1280x800.png` 时发现 `.pill-switch` 的 `0.15s` CSS 过渡在自动化连续点击截图中会出现半途灰紫帧，已即时修正原型开关样式，确保开启态与关闭态对比鲜明。
- **未验证项**：无（原型全部关键状态均已实际渲染核验；下游 M1 将在隔离真实栈与真实数据上完成端到端产品验收及前后并排截图对照）。

## 五端对齐矩阵

| 平台 | 处置方式 | 依据与验证投影 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend/src/features/settings/**` 为本次消费级设置中心与助手配置重塑的主实现载体，由 Vitest 组件测试与隔离 `--profile daily` 真实浏览器端到端走查验证（投影至 `M1-R1`..`M1-R5`、`M1-W1`..`M1-W5`）。 |
| `Desktop (macOS)` | `shared` | 桌面端主窗口 WebView 直接承载同一套 `src/IM/frontend` 设置中心与 Agent 设置前端 bundle，且 `GeneralSettingsPage` 桌面专属卡片沿用统一 `.settings-frame` / `.settings-card` 规范，不改动 Tauri Rust 原生宿主系统交互。 |
| `Desktop (Windows)` | `shared` | 与 macOS 桌面端同样通过 WebView2 共享 `src/IM/frontend` 前端 bundle，无 Windows 原生宿主或安装器差异。 |
| `iOS` | `platform-exempt` | 本单仅重塑 Web/Desktop 共享设置页与 Agent 设置页的桌面/响应式布局与表单折叠交互，不修改任何 `packages/product-contracts` 或 `im-server` 接口；iOS 原生客户端（`MeView.swift`、`AgentConfigView.swift` + `CrewdenFormKit.swift`）已采用原生分组紧凑卡片与原生 `Toggle` 控件，其配色已在基线 `feat-1188` 同步，既有 `account/iOS` 与 `settings/iOS` 行为保持不变（将在 `review.md` 按规范登记 `retained` 与对应测试）。 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | `apps/node` 守护进程无 GUI 设置界面，且节点模型配置 RPC 载荷与状态机在本次保持零改动。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| `Group 1` | 重构后的紧凑模型编辑器、团队公开申请开关、账号卡片与 Agent 设置是否完整保留乐观锁、只写密钥、离线草稿、并发竞态、无障碍标签与五端/色板门禁，且无规范违规或回归风险？ | `change-code-review`（Stage 4） | 审查 `unit/feat-1202-consumer-settings-ux` 相对基线 `unit/feat-1188-calm-commercial-palette` 的完整 diff、Vitest 测试套件、Python 色板与仓库契约测试、`./scripts/docs-check` 及五端/桌面验收脚本输出。 |
| `Group 2` | 在真实运行的产品中，模型列表与多模型编辑页是否彻底告别「一面墙输入框裸表」，设置中心六个子页与 Agent 设置页是否真正达到简洁、温暖、统一的成熟消费级商业产品体验，且窄桌面视口下无挤压错位？ | `frontend-experience-review`（Stage 4） | 共享同一套隔离 `--profile daily` 真实 Web 运行栈（含已配置多模型服务与真实 Agent 阵容），在 `1280×800` 与 `900×640` 视口下从真实浏览器入口独立走查 `/settings/account`、`/settings/general`、`/settings/nodes`、`/settings/models`（列表态 + 多模型编辑收拢/展开/新增态）、`/settings/company`、`/settings/policies` 与 `/settings/agents/:id?view=config`（及 `abilities` / `automation` 二级导航），对照 `prototype.html` 全部 `must-match` 项。 |

**关键旅程录屏**: 需要录制。在同一隔离 `--profile daily` 真实 Web 环境以 `1280×800` 视口录制一条连续关键用户旅程视频（保存至 `/Users/czj/.cache/nano-evidence/journeys/feat-1202-consumer-settings-ux/`）：从「设置 · 模型」列表查看紧凑节点栏与服务预览胶囊 → 点击「编辑」进入多模型服务紧凑编辑态 → 单行点开「调参」修改显示别名并点击「＋ 添加模型」体验自动展开 → 切换浏览「账号与安全」「团队与成员」（拨动公开申请胶囊开关、体验团队名称修改态保存按钮）「存储容量」的统一无原生三角界面 → 打开「智能体 · 助手设置」切换分段胶囊二级导航并触发「测试模型」；同时生成所有改动页面的「改前（`develop` 原版）vs 新版」双栏并排 Markdown 截图对比供用户总体验收。

## 契约层增量 (delta-spec)

- `docs/specs/im/agents-nodes.md`：`no spec delta`。本次模型配置与 Agent 配置改动仅优化前端分组呈现、多模型行默认折叠交互、二级子导航视觉样式与模型标签的纯前端去前缀可读化展示，所有配置字段、乐观锁、即时保存与模型验证生命周期均完全处于现行契约保证范围内。
- `docs/specs/im/auth-tenancy.md`：`no spec delta`。账号资料编辑、团队名称保存与 `public_application_enabled` 准入开关的读写接口、权限边界和生效语义完全不变。
- `docs/specs/im/web-chat-ux.md`：`no spec delta`。聊天主链路、搜索与消息渲染不在本单改动范围内。

## 风险与回退

- **多模型折叠态下的表单校验可见性风险**：若某个模型行的 `id` 为空或自定义推理档位参数为空而该行处于折叠态，用户点击保存时看不到具体哪一行报错。**缓解**：在 `ModelServiceEditor` 中令 `!model.id.trim()` 或 `Boolean(reasoningErr)` 的行无条件自动展开（不可折叠为空白无效行），并在顶层校验提示之外直接暴露有误字段。
- **既有测试选择器回归风险**：`models-page.test.tsx`、`guardrail-models-nodes.test.tsx`、`account-page.test.tsx`、`company-access.test.tsx` 对按钮 `aria-label`、`role` 与 `data-testid` 有密集断言。**缓解**：完整保留所有既有 `data-testid`、表单控件 `aria-label`、单模型默认展开行为与公开申请原生 `checkbox` 无障碍角色；仅对直接断言旧 `<details>` DOM 节点的单测同步更新为 `aria-expanded` 断言，并新增多模型紧凑行折叠/展开测试。
- **回退方案**：本单在独立分支 `unit/feat-1202-consumer-settings-ux`（基于未合入 Draft PR #984 `unit/feat-1188-calm-commercial-palette`）上开发，无数据库或配置持久化迁移；若需回退，直接丢弃或回滚该分支前端提交即可零副作用恢复。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 全栈（`im-server` + `node` + Web 前端静态构建，固定日常阵容 `--profile daily`） | `./scripts/e2e-down.sh --wt /Users/czj/Repos/nano-multiagent/.worktrees/feat-1202-consumer-settings-ux` | `npm --prefix src/IM/frontend run build && ./scripts/e2e-up.sh --wt /Users/czj/Repos/nano-multiagent/.worktrees/feat-1202-consumer-settings-ux --profile daily` | 读取 `.e2e-ports.env` 中的 `IM_URL`，执行 `curl -fsS "$IM_URL/health"` 返回 `200` |

**Review 驱动方式**:
1. `Group 1 (change-code-review)` 在 `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1202-consumer-settings-ux` 中核对 `git diff unit/feat-1188-calm-commercial-palette...HEAD`、前端全量 Vitest 与构建结果、色板及五端门禁脚本输出。
2. `Group 2 (frontend-experience-review)` 直接连接上述存活的隔离 `--profile daily` Web 入口（使用 `.e2e-ports.env` 中的 `IM_URL` 与 `.e2e-daily.json` 中的测试账号 `nano` / `nano1234` 登录，通过 SPA 路由切换保持单条 `/im/ws` 连接避免重连限流），在 `1280×800` 与 `900×640` 视口逐页实测设置中心 6 个子页与 Agent 设置页；所有独立审查与关键旅程录屏完成前不得执行 `e2e-down.sh`。

**验收前置**: 无（复用本地 `--profile daily` 自动种子化的多模型服务与日常 Agent 阵容，无需外部私有账号或付费凭据）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | `m1-consumer-settings-ux`：设置中心与助手配置消费级商业体验重塑 | 无 | `G1` | `src/IM/frontend/src/features/settings/**`（含 `models/`、`account/`、`general/`、`company/`、`policies/`、`nodes/nodes-page.css`、`agents/`、`settings-surfaces.css`、`settings-center.css` 及对应 `*.test.tsx`） | `[reviewer]` **M1-R1**：编辑多模型服务时页面清晰分为「连接与凭据」与「可用模型」两块，代理/获取可用模型/添加模型均为具象按钮，已保存多模型默认收拢为紧凑单行，支持单行展开调参并保存生效，新增空白模型或存在校验错误时自动展开。<br/>`[reviewer]` **M1-R2**：「设置 · 模型」列表页节点选择栏左聚右锚无悬空大白条，AI 安全把关条显示去内部路由前缀的易读模型名，服务卡展示品牌首字母徽标与模型预览胶囊且支持现代展开/收起，ChatGPT 订阅入口为友好引导卡，无浏览器原生 `▶` 折叠三角。<br/>`[reviewer]` **M1-R3**：设置中心六个子页在桌面（`1280×800`）与紧凑视口（`900×640`）下拥有统一的 `860px` 版心、与左栏导航一致的页头标题及统一 `16px` 卡片视觉语言；账号身份卡直出用户名/角色/账号 ID/创建日期，存储容量成员明细采用现代展开控件，全站设置消除原生 `▶` 三角。<br/>`[reviewer]` **M1-R4**：「团队与成员」页将「允许公开申请」呈现为带说明的现代胶囊拨动开关并可即时切换生效；团队名称未改动时保存按钮置灰克制，修改后高亮可保存，不与邀请链接主按钮争抢焦点。<br/>`[reviewer]` **M1-R5**：Agent 详情与「助手设置」二级子导航呈现为圆润分段胶囊，「模型与推理」运行配置摘要以清晰胶囊展示引擎与易读模型名，配合轻量胶囊按钮正常触发「测试模型」。<br/>`[worker]` **M1-W1**：前端 TypeScript 类型检查（`tsc --noEmit`）、全量 Vitest 测试套件、`npm --prefix src/IM/frontend run build` 生产构建全部通过。<br/>`[worker]` **M1-W2**：新增/更新多模型紧凑行默认收拢、单行展开调参、新增空白行自动展开、`humanizeModelLabel` 去前缀展示的组件测试并全部通过。<br/>`[worker]` **M1-W3**：新增/更新团队设置 dirty 感知保存与公开申请开关、账号元数据直出及存储容量展开交互测试并全部通过。<br/>`[worker]` **M1-W4**：通过 `test_web_palette_contract.py`、`./scripts/docs-check`、`check_source_size.py`、`test_test_naming_and_size_contract.py`、`check_platform_parity.py` 与 `check_desktop_acceptance.py` 全部仓库门禁。<br/>`[worker]` **M1-W5**：在隔离 `--profile daily` 真实环境完成全部 `must-match` 原型对照自检，保存 `1280×800` 关键旅程录屏及全部改动页「原版 vs 新版」并排对比截图证据。 |
