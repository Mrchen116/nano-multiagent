# feat-1202: 设置中心与助手配置面向消费者的商业产品体验重塑 — Design Review

## Round 1

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`subagent:4b6734f8-5f6d-43a1-96c8-4698c2d7f51d`, skills: `change-design-reviewer` + `frontend-experience-review`)
- **target**: [spec.md](spec.md), [design.md](design.md), [prototype.html](prototype.html) @ `afdbe4e34450a7e9737073f6ecc8d0fa296ef2a8` (branch `unit/feat-1202-consumer-settings-ux`, base `unit/feat-1188-calm-commercial-palette` @ `84a40a9ab`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，对需求覆盖、现状断言、架构边界、前端体验与原型、契约增量、五端对齐矩阵、审查安排及 Milestone 执行全量审查。
- **started_at**: `2026-12-28T00:44:19+09:00`
- **completed_at**: `2026-12-28T00:50:20+09:00`
- **duration**: `6m01s`

### Verdict

- **Verdict**: `Approved`
- **CRITICAL**: 0
- **WARNING**: 0
- **Recommendations**: 4

### Coverage 与证据

#### 1. 现状断言与实际产品组装入口核实

从前端真实路由组装入口 `src/IM/frontend/src/app/router.tsx`（`/settings/account` → `AccountPage`、`/settings/general` → `GeneralSettingsPage`、`/settings/nodes` → `NodesPage`、`/settings/models` → `ModelsPage`、`/settings/company` → `CompanyMembersPage`、`/settings/policies` → `PoliciesPage`、`/settings/agents/:agentId` → `AgentDetailPage`）与左侧导航 `src/IM/frontend/src/features/settings/settings-center-nav.tsx` 逐项核实 [design.md](design.md) 的现状分析，全部与基线代码及实拍截图（`all-pages-comparison.md` #10–#24）一致：

- **模型页与多模型编辑器**：`models.css:10` 中 `.model-services .model-device label { min-width: 0; max-width: 75%; margin: 0; flex: 1; }` 确实导致节点选择下拉在宽白条中部悬空（对应基线 #15）；`model-service-editor.tsx:547-681` 对 `draft.models` 每项同时摊开两列输入框与原生 `<details><summary>模型能力` 三角，且 `配置网络代理`（`model-services-panel.tsx:464`）、`获取可用模型`（`model-service-editor.tsx:534`）、`＋ 添加模型`（`model-service-editor.tsx:538`）均为无边框 `.model-link` 裸文字按钮（对应基线 #16）；`model-services-panel.tsx:683, 713, 744` 在安全把关提示条直接回退裸露 `codexOAuth:gpt-6-luna`，服务卡模型列表与订阅入口均依赖原生 `<details>` 折叠框。
- **设置中心跨页骨架与命名割裂**：版心与主标题字号当前分布在四套样式（`models.css:2,6` `784px / 23px`、`nodes-page.css:21,98` `860px / 26px`、`settings-surfaces.css:13,38` `960px / 30px`、`company-members-page.css:9,34` `1000px / 28px`）；`i18n/{zh,en}.json` 中 `settings.account.title`（「账号」/ `Account`）与 `company.title`（「成员管理」/ `Team members`）确与左栏 `settings.center.account`（「账号与安全」/ `Account & security`）和 `settings.center.company`（「团队与成员」/ `Team & members`）不一致，且 `i18n.test.ts:92-97`、`me-page.tsx:192`、`join-requests-entry.tsx:95` 直接消费 `company.title`，因此复用既有 `settings.center.*` 词条而不篡改 `company.title` 原键值是准确且零副作用的方案。
- **原生折叠三角与按钮主次冲突**：`account-page.tsx:419`（`▶ 账号详情`）、`team-settings-card.tsx:51`（`▶ 加入方式` + 原始 checkbox，且未改名时 `保存` 仍常亮 `im-btn-primary` 与下方 `CompanyInvitesCard` 暖米黄主按钮并列争抢焦点，对应基线 #17）、`attachment-capacity-panel.tsx:121`（`▶ 可见账号用量`）均已核实。
- **Agent 二级导航与模型配置摘要**：`agent-detail-navigation.tsx:180` + `agent-details.css:214-224` 的 `.agent-subnav` 确为顶边细线 + 底边下划线文字条，`agent-detail-page.tsx:2234-2240` + `runtime-verification.tsx:22-28` 确将 `当前配置 · 内置 API · codexOAuth:gpt-6.2-sol` 与裸文字 `测试模型` 拼成单行灰字（对应基线 #21、#22）。

#### 2. 需求覆盖、关键决策与架构边界判断

- **用户诉求与场景闭环**：完整覆盖用户提出的「面向年轻人的简洁、活泼、温暖成熟商业产品（应用内比官网更简洁工整）」「彻底解决 #16 模型编辑表单怪异裸表感」「消除设置中心与 Agent 设置页的死板内部后台感，在 `feat-1188` 基础上充分验证后再整体合入 `develop`」三项核心诉求，[spec.md](spec.md) 的 3 项 Requirement / 7 个 Scenario 均在 [design.md](design.md) 的 5 项关键决策与 `M1` 退出标准中闭环落位。
- **职责归属、依赖方向与既有能力复用**：所有改动严格收敛在 `src/IM/frontend/src/features/settings/**` 视图与样式层，不触碰 `packages/product-contracts`、`apps/im-server`、`apps/node` 或 DSH 边界，符合 `AGENTS.md` 架构红线。`humanizeModelLabel(raw)` 作为纯展示层格式化函数放置在 `features/settings/models/`，仅作用于缺少可读别名时的 UI 标签展示，底层表单草稿、`verify_save` / `confirm_save` 提交载荷、`guardrail.model` 路由匹配及 `AgentConfig.default_model` 存储键保持原样，职责清晰且无跨层耦合风险。
- **异常与状态机保护**：`isRowExpanded = firstRun || draft.models.length === 1 || !model.id.trim() || Boolean(reasoningErr) || Boolean(openRows[index])` 兼顾了首次引导/单模型零额外点击、多模型默认收拢、新增空白行自动展开，以及空 `id` 或自定义推理档位校验错误强制展开防隐藏失焦；模型配置 `revision` 乐观锁、冲突对比、只写密钥保护、独立只读 `discover` 请求竞态隔离、`TeamSettingsCard` 原生 `<input type="checkbox">` 无障碍角色均得以完整保留。
- **源码体积与测试软上限契约**：经核对 `scripts/check_source_size.py` 与 `tests/contract/test_test_naming_and_size_contract.py`，`agent-detail-page.tsx`（2726 行）属存量白名单大文件，`models-page.test.tsx`（881 行）与 `account-page.test.tsx`（482 行）属存量测试文件；方案明确通过抽离小型展示子组件控制源码体积、将新增测试拆入 `< 400` 行的行为命名独立测试文件，符合仓库门禁约束。

#### 3. 前端体验与原型独立评审（`frontend-experience-review` 设计模式）

- **原型必要性与五项评审标准独立验证**：本次重塑涉及跨页信息层级重组与多模型表单渐进展开交互，提供 [prototype.html](prototype.html) 确有必要且范围恰当。审查者使用 Playwright Chromium 在 `1280×800` 与 `900×640` 两个视口下独立驱动 [prototype.html](prototype.html)，并复查 `/Users/czj/.cache/nano-evidence/feat-1202-prototype/` 全部 12 张走查截图与基线截图 #10–#24：
  1. **决策明确**：外层深色评审顶栏直接列出 3 个核心体验判断点与交互说明，无需先读 `design.md` 即可理解评审目标。
  2. **环境真实**：完整还原左侧 `82px` 主导航栏、`224px`（窄屏 `188px`/`196px`）浅薰衣草紫设置中心二级导航及日常多模型/团队配置数据密度。
  3. **变化可辨**：深色顶栏与橙色虚线框严格位于产品画布之外；独立实测点击 `#toggle-hl` 切换「标出本次新增：开 / 关」时，卡片坐标与尺寸偏移均为 `0px`（零布局抖动），关闭后产品画布干净无评审残留。
  4. **交互完整**：独立实测初始 5 个模型行默认收拢（`.compact-model-drawer` 数量为 `0`），点击首行「调参 ▾」原位展开浅紫底参数抽屉，点击「＋ 添加模型」自动追加第 6 行并处于展开态；场景 3 中未改名时团队名保存按钮禁用置灰（`已保存`），输入新名称后自动切换为可点击的暖米黄 `btn-butter`（`保存`），点击公开申请胶囊开关即时切换 `aria-checked="true"` 并给出状态反馈；`900×640` 视口下双列网格自动折为单列，无横向溢出。
  5. **场景可控**：4 个核心场景切换清晰，状态反馈独立显示在顶栏副条中，不污染产品区域。
- **自明性、视觉协调与操作权重判断（`pass`）**：
  - *Let the UI speak for itself*：模型编辑页拆为「连接与凭据」与「可用模型」后，字段分组与紧凑模型行摘要（显示名 + 等宽 ID + `图片输入` / `思考档位` 胶囊）无需长段说明即可一眼辨认当前启用了哪些模型、具备什么能力；账号身份卡将 `@username · 账号 ID · 加入日期` 直接排入头像右侧副信息行，省去毫无必要的「▶ 账号详情」二次点击。
  - *把新增操作放回整页看*：在遵循 `docs/product/web-im-principles.md`「浅薰衣草紫 + 暖米黄」四色分工的前提下，具象化后的「配置网络代理」「↻ 获取可用模型」采用浅紫轻按钮（`btn-tint`），「＋ 添加模型」采用白底细边次按钮，不与底部暖米黄主行动按钮「保存修改」争抢主视觉；团队页在团队名未改动时将「保存」降噪为禁用态次按钮，使整页仅保留「一键生成并复制邀请链接」一个暖米黄主按钮，消除了基线 #17 双黄按钮撞车的问题；Agent 详情页的分段胶囊 `.agent-subnav` 与结构化运行模型摘要条和下方分组卡片圆角、底色自然呼应，明显褪去了内部调试后台感。
  - 原型演示层与真实产品契约的细微差异（如原型场景 1 顶栏与底栏同时放了「保存修改」、场景 2 服务卡右下角放了跳页按钮而非原位展开明细）已在 `design.md` 正文及 `M1-R1`/`M1-R2` 明确了正确产品行为，详见下方 `R1-R1` 实施提醒，不构成阻塞问题。

#### 4. 契约层增量 (`delta-spec`)、五端对齐、随包 Skill 与审查安排核对

- **`delta-spec` 核实**：逐条核对 `docs/specs/im/agents-nodes.md`、`docs/specs/im/auth-tenancy.md` 与 `docs/specs/im/web-chat-ux.md`。现行契约规定的是模型/Agent 配置读写语义、乐观锁、模型测试生命周期、备用模型折叠契约、团队公开申请即时生效及账号紧凑身份元信息语义，未锁定旧 `<details>` DOM 或平铺输入框布局；本次改动完全处于现行契约保证范围内，`no spec delta` 判断准确。
- **五端对齐矩阵与仓库门禁核实**：在 worktree 中实际运行 `./scripts/docs-check` 与 `python3 scripts/check_platform_parity.py --base-ref unit/feat-1188-calm-commercial-palette` 均全部通过。`## 五端对齐矩阵` 对 `Web` / `Desktop (macOS)` / `Desktop (Windows)`（`shared`）、`iOS`（`platform-exempt`，并准确识别了修改 `account-page.tsx` 与 `agent-detail-page.tsx` 将命中 `scripts/ci_change_scope.py` 的 `account/iOS` 与 `settings/iOS` `JOURNEYS`，提前规划在 `review.md` 登记 `retained` 与对应 iOS 测试）及 `Node`（`platform-exempt`）的声明合法且完备。同时核对了 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`，其中对「团队设置 → 公开申请」与「助手设置 → 模型与推理 → 测试模型」的描述与新界面完全一致，无随包内置 Skill 漂移。
- **审查安排与关键旅程录屏核实**：本次无工具 schema、模型可见状态/Prompt 或跨进程后端改动，无需选 `agent-context-review`；`## 本次审查安排` 选定 Stage 4 `change-code-review` + 基于存活隔离 `--profile daily` 真实全栈与真实浏览器的 `frontend-experience-review`（覆盖 `1280×800` 与 `900×640` 全部 6 个设置子页与 Agent 设置交互态），并安排了同现场 `1280×800` 连续关键旅程录屏与全页面改前/新版双栏并排截图对比，证据方法与可见影响高度相称，Runbook 启动/健康检查/回收边界清晰，无未落实前置资源。
- **Milestone 投影核实**：单 Milestone `M1` 范围聚焦，4 项原型 `must-match` 全部双向投影至 `[reviewer]`（`M1-R1`..`M1-R5`）与 `[worker]`（`M1-W1`..`M1-W5`）退出标准。

### 历史问题闭环

首次审查（Round 1），无历史遗留问题。

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

- **`R1-R1`（操作权重与原型对齐细节）**：[prototype.html](prototype.html) 场景 1 为方便首屏演示在页面顶栏和卡片底栏各放了一组「取消 / 保存修改」按钮，且展开抽屉中省略了 `上下文窗口` 与 `最大输出 token` 两个数字框；场景 2 服务卡右下角使用了跳往编辑态的「管理模型 →」按钮。实施 `M1` 时请严格以 [spec.md](spec.md) 与 [design.md](design.md) Key Decision 1 / Key Decision 3 / `M1-R1` / `M1-R2` 为准：① 模型编辑表单仅保留底部单一 `.model-footer` 主提交栏（紧凑行收拢后已同屏可见，避免同屏出现两个暖米黄主按钮违反 `web-im-principles.md` 强调层级）；② 展开抽屉内完整保留 `模型 ID`、`模型显示名称`、`上下文窗口`、`最大输出 token`、`支持图片输入` 与自定义 `推理等级` 全部字段；③ 服务列表卡保持 `已配置 N 个模型 / N models configured` 的 `aria-expanded` 原位展开/收起交互及展开列表内的 `data-testid="model-item-guardrail-badge"`。
- **`R1-R2`（条件分支下残留的原生 `<details>` 清理）**：除 [design.md](design.md) 已点名的 5 处 `<details>` 外，`src/IM/frontend/src/features/settings/models/model-service-editor.tsx:682`（内置服务商 `!custom` 模式的 `<details><summary>高级设置</summary>`）与 `src/IM/frontend/src/features/settings/company/company-invites-card.tsx:485`（存在失效邀请链接时的 `<details className="company-invite-history">`）在对应分支触发时仍会渲染浏览器原生 `▶` 小三角。建议在 `M1` 中一并替换为现代受控展开按钮或统一隐藏原生 marker 并配 `ChevronDown` 图标，确保所有数据分支下彻底兑现 `M1-R2` / `M1-R3` 的零原生 `▶` 退出标准。
- **`R1-R3`（`humanizeModelLabel` 冒号标签边界与同页一致性）**：实现 `humanizeModelLabel(raw)` 时，剥离 `nano-<uuid>/` 与 `<service>/` 作用域前缀后，建议仅在冒号前缀为纯服务商路由标识（如 `codexOAuth:`、`anthropic:`、`kimiCoding:`、`mimo:` 等字母标识，且冒号后不是 `7b` / `14b` / `latest` / `free` 等模型尺寸或版本 tag）时剥离 `<provider>:`，防止误截断 Ollama / OpenRouter 风格的合法模型名（如 `qwen2.5:7b`、`deepseek-r1:free`）。此外建议在 `AgentModelField`（`agent-model-field.tsx:18` 的 `modelLabel` 回退显示）与 `AgentOverviewPanel`（`agent-summary-panels.tsx:161` 的安全把关模型摘要）一并复用该函数，避免 Agent 页面顶部运行摘要已展示干净模型名而下方下拉框或概览页仍裸露 `codexOAuth:` 前缀（见基线截图 #22）。
- **`R1-R4`（紧凑模型行展开态的稳定行键）**：[design.md](design.md) 提到 `openRows: Record<number, boolean>`；实施时建议为每条 `EditableServiceModel` 分配单调递增的本地行 UID 作为 `openRows` 的键（而非直接用数组下标 `index`），避免用户在展开第 2 行时删除第 1 行导致展开状态错位到下一行。


### Author Resolutions

- **`R1-R1`**: `accepted` — 实施 `M1` 时严格遵循 `design.md` Key Decision 1 / Key Decision 3：模型编辑表单仅保留底部单一 `.model-footer` 主提交栏；展开抽屉内完整保留全部 6 类字段（模型 ID、模型显示名称、上下文窗口、最大输出 token、支持图片输入、自定义推理等级）；服务列表卡保留 `aria-expanded` 原位展开/收起模型明细与 `data-testid="model-item-guardrail-badge"`。
- **`R1-R2`**: `accepted` — 在 `M1` 中将 `model-service-editor.tsx` 内置服务商的「高级设置」与 `company-invites-card.tsx` 的失效链接历史区一并升级为带 `ChevronDown` 的受控展开按钮（保留 `data-testid="company-invite-history"`），消除全部条件分支下的原生 `▶` 三角。
- **`R1-R3`**: `accepted` — `humanizeModelLabel(raw)` 在剥离 `nano-<uuid>/` 与 `<service>/` 作用域后，仅在冒号前为合法服务商标识且冒号后不是 `7b`/`8b`/`14b`/`32b`/`70b`/`latest`/`free`/`fp16`/`q4*` 等模型标签时剥离 `<provider>:`（注意保留 `NodeRuntimeSettingsSection` 既有 `外部引擎用 deepseek:deepseek-v4-flash` 显式 `display_name` 断言不回退），并在 `ModelServicesPanel`、`AgentDetailPage`、`AgentModelField` 与 `AgentOverviewPanel` 的原始模型 ID 回退展示处统一复用。
- **`R1-R4`**: `accepted` — 为 `EditableServiceModel` 分配本地单调递增 `row_key` 用于维护紧凑模型行与能力抽屉的展开状态，避免删除前置行时展开态错位。
