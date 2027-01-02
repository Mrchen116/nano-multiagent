# feat-1207: 执行引擎去表单化连接体验与全链路真实品牌图标体系 — 设计审查报告

## Round 1

### Metadata

- **reviewer**: independent `change-design-reviewer` + `frontend-experience-review` subagent (`b8e4e7e6-e9ef-4e69-97c7-69c6beb6bdd5`)
- **target**: `docs/changes/feat-1207-engine-brand-ux/spec.md`, `docs/changes/feat-1207-engine-brand-ux/design.md`, `docs/changes/feat-1207-engine-brand-ux/prototype.html` @ worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1207-engine-brand-ux` (frozen HEAD `3ef50af0d78c6d48cf80bbce22486ceebda16637`, stacked on `unit/feat-1202-consumer-settings-ux`)
- **review_mode**: `full`
- **mode_reason**: Gate 2 首轮独立设计审查（R1 固定采用 `full` 模式，完整覆盖现状断言、关键设计决策、用户硬性品牌保真约束、原型视觉与交互自明性、现行契约 delta-spec、五端对齐矩阵、审查与录屏安排及 Milestone 落地边界）
- **started_at**: `2026-12-28T02:29:12+09:00`
- **completed_at**: `2026-12-28T02:37:45+09:00`
- **duration**: `8m33s`

### Verdict

`Issues Found` — `0 CRITICAL / 3 WARNING`（另有 `3 Recommendations` 可选改进建议）

### Coverage 与证据

1. **现状断言与真实组装入口核实（`pass`）**
   - 从产品组装入口逐一核实受影响源码：`src/IM/frontend/src/features/settings/nodes/node-details.tsx:194-224`（承载「你的 Chrome」与 `NodeRuntimeSettingsSection` 并列卡片）、`node-runtime-settings-section.tsx:331-642`、`node-runtime-guardrail-block.tsx:17-107`、`custom-acp-worker-modal.tsx:70-768`、`src/IM/frontend/src/desktop/desktop-local-node-detail-sections.tsx:212-558`、`use-desktop-local-node.ts:207-610`、`desktop-local-save-bar.tsx:9-163`、`src/IM/frontend/src/features/onboarding/onboarding-page.tsx:783-1086`（共享复用 `CustomAcpWorkerModal` 与 `ModelServicesPanel`）、`model-services-panel.tsx:524-621`、`model-service-editor.tsx:475-509`、`model-select.tsx:16-71`、`humanize-model-label.ts:22-41`、`agent-model-field.tsx:90-206` 及 `worker-policy-field.tsx:254-790`。
   - `design.md` 所列 4 项现状痛点均与生产源码逐行吻合：Web `NodeRuntimeSettingsSection` 与 Desktop `DesktopLocalNodeDetailSections` 当前均采用无图标勾选框 + 右侧固定绿色 `可用` 标签（即使 `checked === false`）+ 底部手动保存栏 + 同卡混塞安全审核模型，且 `node-runtime-guardrail-block.tsx:79,92` 仅剥离 `nano-<uuid>/` 而未剥离 `<provider>:`、`desktop-local-node-detail-sections.tsx:292,485` 直接裸露 `m.name` / `probe.default_model` 内部前缀；`ModelServicesPanel` 使用单字母 `serviceMonogram`；`AgentModelField` 使用无图标 `<select>`。

2. **用户硬性约束（100% 真实官方品牌矢量图标与 ACP 官方启动命令）核实（部分需补门禁豁免，见 `R1-W3`）**
   - 独立核对所有引用源仓库与官方注册表：
     - `/Users/czj/Repos/opensource-hub/t3code/apps/web/src/components/Icons.tsx`：`CursorIcon`（L137）、`KiroIcon`（L163）、`OpenAI`（L414）、`ClaudeAI`（L430）、`OpenRouterIcon`（L442）、`OllamaIcon`（L448）、`ACPRegistryIcon`（L466）均真实存在且与 `prototype.html` 矢量路径一致；
     - `/Users/czj/Repos/opensource-hub/t3code/apps/marketing/public/harnesses/antigravity.svg`：官方多色柔光遮罩 `Antigravity` SVG 路径与滤镜参数完全一致，`prototype.html` 同屏双实例（`p1-agy-*` / `p2-agy-*`）实测无 `<mask>` / `<filter>` ID 冲突；
     - `/Users/czj/Repos/opensource-hub/t3code/packages/provider-opencode/src/client.ts:11-18` 与 `provider-grok/src/client.ts:12-22`：官方 `OpenCode` 与 `Grok` 矢量路径完全一致；
     - `/Users/czj/Repos/opensource-hub/opencode/packages/ui/src/components/provider-icons/sprite.svg`：脚本核验 `design.md` 引用的全部 `19 / 19` 个 `<symbol id="...">`（`openai`、`anthropic`、`deepseek`、`google`、`xai`、`alibaba`、`moonshotai`、`minimax`、`zhipuai`、`mistral`、`groq`、`perplexity`、`togetherai`、`siliconflow`、`lmstudio`、`cohere`、`github-copilot`、`azure`、`amazon-bedrock`）100% 存在；
     - `src/IM/frontend/src/app/shell/nano-brand.tsx:19-44`：Crewden 官方气泡几何路径真实存在；
     - 实时核对 ACP 官方注册表 `https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json`：`opencode` (`opencode acp`)、`cursor` (`cursor-agent acp`)、`gemini` (`gemini --acp`)、`kiro` (`kiro-cli acp`)、`kimi` / `kimi-code` (`kimi acp`)、`qwen-code` (`qwen --acp`)、`github-copilot-cli` (`copilot --acp`) 7 组启动命令与参数全部精确匹配官方注册表定义，零编造参数。
   - **缺口**：`KiroIcon` 官方紫色 `#9046FF`（及 `NanoBrand` 的 `var(--im-brand)`）在放入 `src/IM/frontend/src/` 后会直接触发 `tests/contract/test_web_palette_contract.py` 拦截，而 `design.md` 未在决策与 `M1` 范围中声明对官方品牌 SVG 字典文件的色板豁免（见 `R1-W3`）。

3. **架构职责、复用与数据流闭合核实（发现 2 项状态/交互边界问题，见 `R1-W1`、`R1-W2`）**
   - 职责边界清晰：全部改动收敛于 `src/IM/frontend/src/`，零后端协议、零 DSH 越界依赖、零持久化 schema 改动；共享矢量路径拆分到 `features/settings/shared/brand-svg-paths.tsx` + `brand-logo.tsx` 符合 `scripts/check_source_size.py`（800 行上限）内聚要求。
   - **状态语义缺口**：`apps/node/src/configuration.ts:800-809` 允许已启用引擎处于本机未安装或探测失败态（`enabled: true, available: false`），Desktop 还存在 `restart_required: true`；当前决策 2 与 `prototype.html:868` 只要 `enabled === true` 就渲染绿色 `已启用` 胶囊，未覆盖 `enabled && !available` / `restartRequired` 组合，与 `desktop-client.md` 冲突（见 `R1-W1`）。
   - **桌面即时保存状态流冲突**：`DesktopLocalNodeDetailSections` 若按 `design.md` 第 82 行在即时保存中复用 `saveError` / `saveNotice`，会触发 `DesktopLocalSaveBar`（`desktop-local-save-bar.tsx:30, 115`）在页面底部弹出冗余保存条及回退后失效的 `[放弃修改 / 保存设置]` 按钮（见 `R1-W2`）。

4. **前端体验与原型独立走查（`frontend-experience-review` 设计模式）**
   - **原型必要性与标准检查**：本次涉及多卡片拆分、去表单化即时开关、弹窗预设画廊渐进披露与主引擎卡片化重构，确需 HTML 原型对齐。独立检阅 `/Users/czj/.cache/nano-evidence/feat-1207-prototype/` 全部 12 张 `1280×800` 与 `900×640` 2x Retina 截图，并使用 Playwright Chromium 独立驱动 `prototype.html` 实测全部交互分支：
     - **变化可辨与零布局跳动**：外层深色评审栏与模拟开关严格位于产品画布之外；Playwright 实测切换「标出本次新增：开/关」前后卡片 `boundingBox` 完全一致（`{"x":380,"y":398.5,"width":804,"height":355.5}`），关闭后产品区干净无残留标记；`900×640` 紧凑视口无水平溢出（`scrollWidth <= innerWidth`）。
     - **自明性（Let the UI speak for itself）与整页协调**：「AI 执行引擎」与上方既有「你的 Chrome」卡片共享统一的圆角图标块 + 标题胶囊 + 右侧轻量控件构图；仅页头 `+ 创建助手` 与弹窗主动作采用暖米黄 `--im-hero`，其余卡片内操作（`↻ 刷新模型`、`＋ 连接其他引擎`、柔鸢尾紫胶囊开关）主次分明、不抢占页面主体；唯一开启引擎防误关锁定（`disabled` + `至少保留 1 项`）、模拟超时自动回退 + 原位 `role="alert"` 报错、零模型 API 引导态、「连接其他 AI 引擎」双列品牌卡片一键预填 + 渐进展开自定义命令 + 阶段 2 模式单选并写回列表、以及模型服务与智能体 2×2 主运行引擎卡片切换均连贯自明。
     - **体验缺陷**：除 `R1-W1` 指出的未安装/探测失败引擎在开启态下误显绿色 `已启用` 外，其余视觉层级与交互路径成立（自定义外部引擎行的「编辑」入口与模式胶囊细节见 `R1-R1`）。

5. **契约层增量（delta-spec）、五端对齐矩阵、随包 Skill 与审查/录屏安排核实（`pass`）**
   - **delta-spec**：核对 `docs/specs/im/agents-nodes.md:1525-1565` 与 `docs/specs/im/desktop-client.md:203-226` 及 `./scripts/docs-check`（264 篇文档、77 条路由全绿）。修正 `R1-W1` 与 `R1-W2` 后，现行契约关于多引擎免重启热生效、零引擎防呆、未就绪不冒充可用、两阶段只读探测与桌面环境变量重启确认的全部业务保证均完整成立，`no spec delta` 判断准确。
   - **五端对齐矩阵与桌面原生验收范围**：5 个平台枚举精确合规；`agent-model-field.tsx` 命中 `scripts/ci_change_scope.py` 的 `creation` 旅程，`design.md` 已明确规划在 `review.md` 登记 iOS `retained` 证据；对照 `scripts/check_desktop_acceptance.py` 全部 12 类原生系统交互正则，本单改动不新增或变更任何桌面原生宿主系统交互。
   - **Agent Context 与随包内置 Skill**：全局检索 `packages/personal-assistant/assets/skills/`，确认无任何随包 Skill 依赖旧按钮文案（如 `添加本地 ACP 引擎`）或变更工具 schema/提示词，不涉及 `agent-context-review`。
   - **审查安排与关键旅程录屏**：`Group 1 (change-code-review)` + `Group 2 (frontend-experience-review)`（共享存活的 `--profile daily` 隔离真实 Web 栈，双视口实测全部 4 个真实路由入口）+ 同一隔离现场 `1280×800` 连续关键旅程录屏，与可见产品影响完全相称，Runbook 命令与健康检查可执行、无未落实前置。

### 历史问题闭环

N/A（本轮为 Round 1）。

### Issues

- **`R1-W1` [WARNING] 节点执行引擎状态胶囊未区分「已开启但本机未安装 / 探测失败 / 需重启节点」，会将未就绪引擎误标为绿色 `已启用`**
  - **位置**: `docs/changes/feat-1207-engine-brand-ux/design.md` 关键决策 2（第 60 行）；`docs/changes/feat-1207-engine-brand-ux/prototype.html` `initState()` 与 `renderEngines()`（第 850–855、867–872 行）。
  - **证据**:
    1. 节点后端 `apps/node/src/configuration.ts:800-809` 允许 `worker_runtimes` 包含当前本机未安装或探活失败的引擎（`enabled: true, available: false`），桌面本机节点还存在磁盘已安装 CLI 但运行中节点进程尚未加载新路径的 `restart_required: true`（`src/IM/frontend/src/desktop/desktop-local-node-detail-sections.tsx:280, 400-407`），以及通过 `skip_probe: true` 暂存的未验证 ACP 草稿（`enabled: false, available: false`）。
    2. 现行契约 `docs/specs/im/desktop-client.md:213-215`（本单声明 `no spec delta`）明确规定：「未安装或握手/认证失败的外部工具清晰标示为未就绪而不冒充可用」「若本机磁盘上已安装某外部 CLI 但运行中的旧节点进程尚未加载该路径，页面将其展示为当前节点不可用并明确提示『需重启节点后生效』，不冒充可用」。
    3. 当前 `design.md` 决策 2 将状态胶囊定义为「已开启显示绿色 `已启用`（或含模型数），未开启但本机已安装显示中性 `可开启`，未安装显示 `未安装`」，`prototype.html:868-872` 也以 `eng.enabled ? '<span class="pill online">已启用...</span>'` 短路 `eng.available`（且原型初始数据 4 个引擎均为 `available: true`，未覆盖未安装或探测失败态）。
  - **未修后果**: 当用户开启尚未安装的内置外部 CLI、已启用的自定义 ACP 引擎命令丢失/认证过期（`enabled && !available`），或桌面端处于 `restartRequired` 时，该行会渲染绿色 `.online` `已启用` 胶囊与就绪摘要，冒充可用并直接违反 `desktop-client.md` 契约。需在决策 2 中明确 `(checked, available, restartRequired)` 完整状态矩阵：仅 `available && checked` 显示绿色 `已启用`；`restartRequired` 优先显示警示 `需重启节点`；`!available` 无论开关状态均不得显示绿色 `.online`（例如未开启时显示 `未安装` / 自定义 ACP `不可用` 或 `待验证`，已开启但未安装/不可用时显示警示态 `已开启 · 未安装` / `已开启 · 不可用`，并明确 `skip_probe` 未验证 ACP 草稿在列表行中是禁用直接拨开引导先「编辑」探活，还是允许拨动）。

- **`R1-W2` [WARNING] 桌面端本机节点即时热保存复用 `saveError` / `saveNotice` 会误触发底部 `DesktopLocalSaveBar` 脏表单保存栏**
  - **位置**: `docs/changes/feat-1207-engine-brand-ux/design.md` 接口与数据流（第 82 行），关联 `src/IM/frontend/src/desktop/desktop-local-save-bar.tsx:29-31, 50-53, 81, 115-153` 与 `src/IM/frontend/src/desktop/use-desktop-local-node.ts:257-261, 409-435`。
  - **证据**:
    1. `design.md` 第 82 行设计为：当 `!local.dirty && !local.requiresRestart && !writeLocked` 时，点击引擎开关或切换非 `__custom__` 安全审核模型调用 `local.applyInstantRuntimePatch`，「内部复用 `saveDesktopLocalNodeConfig`，失败回退并展示 `saveError`」。
    2. 核对 `desktop-local-save-bar.tsx:30` 的渲染守卫 `if (!dirty && !saveError && confirmBusyCount === null && !saveNotice) return null;`：现有 `configMutation` 成功时写入 `saveNotice`、失败时写入 `saveError`。若即时开关直接复用这两个状态字段：
       - 每次拨动开关成功后，页面底部仍会弹出 `DesktopLocalSaveBar`（`✓ 已免重启热更新生效。 [关闭]`），与卡片头部 `✓ 已实时同步` 重复且违背消除底部保存栏的设计目标；
       - 当保存失败且即时开关已将 `selectedWorkerRuntimes` 乐观状态回退为旧快照后，因 `saveError` 非空，`desktop-local-save-bar.tsx:115`（`dirty || saveError`）会在底部弹出带 `[放弃修改]` 与 `[保存设置]` 按钮的错误保存栏——此时点击 `[保存设置]` 提交的是已回退的旧状态而非刚才失败的开关变更，且 `use-desktop-local-node.ts:258` 在 `saveError` 非空期间会阻断 `syncDraftFromInspect` 自动同步。
  - **未修后果**: 桌面端本机节点的即时开关在成功和失败路径都会意外唤出底部粘性 `DesktopLocalSaveBar`，失败回退后更会出现底部 `[保存设置]` 按钮与实际已回滚状态脱节的交互错乱。需在接口与数据流中明确：`applyInstantRuntimePatch` 使用独立于 `DesktopLocalSaveBar` 的卡片原位同步状态与原位错误提示（同 Web `NodeRuntimeSettingsSection` 对齐），不写入表单级 `saveNotice` / `saveError`；同时明确当原本已保存为 `__custom__` 的审核模型在 `!dirty` 状态下被用户切回预设模型或自动默认时，清空 `customApprovalModel` 并直接走即时热保存。

- **`R1-W3` [WARNING] 官方品牌矢量 SVG 原样色值（Kiro `#9046FF`、Crewden `--im-brand`）会被 `test_web_palette_contract.py` 拦截，且 `M1` 范围漏列色板契约豁免**
  - **位置**: `docs/changes/feat-1207-engine-brand-ux/design.md` 既有约束（第 22–25 行）、关键决策 1（第 55–57 行）、Milestones `M1` 范围（第 182 行），关联 `tests/contract/test_web_palette_contract.py:49-83, 148-181` 与 `tests/contract/palette_color_parser.py:165-170`。
  - **证据**:
    1. 用户在 `spec.md` Q1 明确给出硬性约束：「所有品牌 Logo 必须采用真实官方矢量品牌图标…严禁手绘编造近似假图标」；`design.md` 明确指定原样提取 T3 Code `Icons.tsx:165` 的 `KiroIcon`（含 `<rect width="1200" height="1200" rx="260" fill="#9046FF" />`，`prototype.html:818` 同值）与 `src/IM/frontend/src/app/shell/nano-brand.tsx:31` 的 Crewden 官方气泡标（`fill: 'var(--im-brand)'`），并要求在 `M1-W4` 通过 `test_web_palette_contract.py`。
    2. 对上述官方 SVG 实际运行 `palette_color_parser.deep_purples_in` 核验：`#9046FF` 的 HSL 为 `(264.0°, 100%, 63.7%)`，命中 `is_deep_purple === True`；一旦落入 `src/IM/frontend/src/features/settings/shared/brand-svg-paths.tsx`，`test_rule2_no_deep_purple_outside_exemptions` 立即报错失败；若 Crewden 内置引擎气泡标沿用 `NanoBrand` 的 `var(--im-brand)`，还会触发 `test_rule3_brand_token_only_in_brand_mark_files` 失败（`BRAND_MARK_FILES` 当前仅豁免 `nano-brand.tsx` 等 3 个文件）。而 `M1` 范围未包含 `tests/contract/test_web_palette_contract.py`。
  - **未修后果**: 实施阶段执行 `pytest tests/contract/test_web_palette_contract.py` 必然失败，或导致实施者为迎合单测而篡改 Kiro / Crewden 官方品牌色值，直接违背用户的真实品牌保真约束。需在决策 1 与 `M1` 范围中明确：将 `tests/contract/test_web_palette_contract.py` 纳入 `M1` 范围，仅对集中存放官方品牌矢量路径的 `features/settings/shared/brand-svg-paths.tsx` 添加精确行级品牌色豁免（以及明确 Crewden `dsh` 图标是登记入 `BRAND_MARK_FILES` 使用官方 `var(--im-brand)` 还是沿用原型 `#625694` `var(--im-action)`），确保 UI 控件层零深紫回流的同时 100% 保真呈现官方品牌标。

### Recommendations

- **`R1-R1` 外部自定义 ACP 引擎列表行的「编辑 + 二次确认删除 + 有效模式胶囊」与紧凑视口排版对齐**
  - `prototype.html:889` 在新增外部引擎后仅渲染了单个 `[移除]` 按钮，而 `spec.md`（点击既有外部引擎的「编辑」）与现行契约 `docs/specs/im/agents-nodes.md:1546` 要求保留 `[编辑]`、二次确认 `[删除]` 与显式有效模式的 `模式: <label>` 胶囊（`acp-mode-pill-*` / `desktop-acp-mode-pill-*`）。实施时建议去掉主列表行上生硬的 `<code className="nodes-code-tag">acp:<slug></code>` 内部前缀标签（仅在编辑弹窗头部展示只读 ID），保留紧凑的 `[编辑]`、`[删除]` 与模式胶囊，并在该外部引擎成为节点唯一开启引擎时同步禁用删除或给出防误删提示，确保 `900×640` 视口下不换行挤压。
- **`R1-R2` `AgentModelField` 隐藏 `<select id="main-runtime">` 的双列网格 `:has(> #main-runtime)` 兼容与无障碍单焦点处理**
  - 生产样式 `src/IM/frontend/src/features/settings/agents/agent-details.css:171` 依赖直接子选择器 `.agent-home .im-settings-model-fields > :has(> #main-runtime) { grid-column: 1 / -1; }` 让主运行引擎字段横跨双列网格。实施 2×2 可视化品牌选择卡时，建议保持 `#main-runtime` 为 `.im-agent-field` 的直接子元素（或同步扩展该选择器），为 `.im-sr-only` `<select>` 设置 `tabIndex={-1}` 与 `aria-hidden="true"` 防止键盘 Tab 出现双重焦点，并将未就绪引擎禁用态（`!ready && mainRuntime !== rt`）与未就绪原因副标题完整映射到对应品牌卡片按钮上。
- **`R1-R3` 品牌预设重复添加时的 `slug` 防撞与 `ModelSelect` 图标槽位解耦**
  - 在 `CustomAcpWorkerModal` 中，若节点 `existingIds` 已包含某预设（如 `acp:opencode`），建议在预设卡片上轻量标注「已连接」，默认优先预选首个尚未添加的品牌预设，并在用户再次点选已添加预设时自动生成不冲突 `slug`（如 `opencode-2`）避免直接点击「测试并连接」即报 ID 冲突；在 `ModelServiceEditor` 为 `ModelSelect` 扩展品牌图标（`icon?: ReactNode`）时，建议将图标渲染在 Radix `Select.ItemText` 之外的相邻槽位，以免 SVG 节点干扰 Radix 下拉的键盘首字母匹配与纯文本无障碍名称。

### Author Resolutions

- **`R1-W1` (`accepted`)**：已在 `design.md` 关键决策 2、`M1` 退出标准及 `prototype.html` 中补齐 `(checked, available, restartRequired, isCustom)` 完整状态胶囊与开关行为矩阵：仅 `available && checked && !restartRequired` 显示绿色 `已启用`；`restartRequired` 优先显示警示 `已开启 · 需重启节点` / `需重启节点`；`!available && checked` 显示警示 `已开启 · 未安装` / `已开启 · 不可用`；通过 `skip_probe` 暂存的未验证自定义 ACP 草稿显示 `待验证` 并禁用直接拨开开关（引导先点击「编辑」探活）。同时在 `prototype.html` 初始数据中将 `Antigravity` 设为 `available: false` 以直观呈现 `未安装` ↔ `已开启 · 未安装` 状态切换并重新渲染双视口原型截图。
- **`R1-W2` (`accepted`)**：已在 `design.md` 接口与数据流及 `M1-R2`/`M1-W2` 中明确：桌面端 `useDesktopLocalNode` 为非 `dirty` 的即时热保存维护独立卡片级状态（`instantRuntimePending`、`instantRuntimeNotice`、`instantRuntimeError`），绝不写入触发底部 `DesktopLocalSaveBar` 或阻断 `inspect` 同步的表单级 `saveNotice` / `saveError`；从已持久化的 `__custom__` 审核模型切回预设模型或自动默认时同步清空 `customApprovalModel` 并直接走即时热保存。
- **`R1-W3` (`accepted`)**：已在 `design.md` 既有约束、关键决策 1 与 `M1` 文件范围中纳入 `tests/contract/test_web_palette_contract.py`（及 `src/IM/frontend/src/components/model-select.tsx`），明确仅对纯官方矢量字典文件 `features/settings/shared/brand-svg-paths.tsx` 登记 `BRAND_MARK_FILES`（支持 Crewden `NanoBrand` `var(--im-brand)`）与 `DEEP_PURPLE_EXEMPTIONS`（Kiro 官方 `#9046FF` 行级豁免），既 100% 保真官方品牌色又严防交互控件层深紫回流。
- **`R1-R1` (`accepted`)**：已在 `design.md` 关键决策 2 与 `prototype.html` 中同步：自定义 ACP 列表行去除裸 `acp:<slug>` 代码标签，完整保留有效模式胶囊（`模式: <label>`）、紧凑「编辑」与二次确认「删除」（唯一开启引擎时同步锁定删除按钮）。
- **`R1-R2` (`accepted`)**：已在 `design.md` 关键决策 5 中明确保持 `#main-runtime` 为 `.im-agent-field` 直接子元素（兼容 `agent-details.css` `:has(> #main-runtime)` 横跨双列网格）、设置 `tabIndex={-1}` 避免键盘双重焦点，并将未就绪禁用态与原因副标题同步到品牌选择卡。
- **`R1-R3` (`accepted`)**：已在 `design.md` 关键决策 1、关键决策 4 与 `prototype.html` 中同步：已连接的品牌预设标注 `已连接`、默认预选首个未添加预设、重复添加时自动生成不冲突 `slug`（如 `opencode-2`），并在 `ModelSelect` 中将图标置于 `Select.ItemText` 相邻槽位之外。


## Round 2

### Metadata

- **reviewer**: independent `change-design-reviewer` + `frontend-experience-review` subagent (`b8e4e7e6-e9ef-4e69-97c7-69c6beb6bdd5`)
- **target**: `docs/changes/feat-1207-engine-brand-ux/spec.md`, `docs/changes/feat-1207-engine-brand-ux/design.md`, `docs/changes/feat-1207-engine-brand-ux/prototype.html` @ worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1207-engine-brand-ux` (frozen HEAD `007187cb88d24206a34c64878674bb5fdde4b89e`, stacked on `unit/feat-1202-consumer-settings-ux`)
- **review_mode**: `delta`
- **mode_reason**: `git diff 3ef50af..007187c` 仅包含围绕 Round 1 问题与建议的有界设计收口（`design.md` §既有约束、§关键决策 1/2/4/5、§接口与数据流、§Milestones `M1`，`prototype.html` 状态矩阵/自定义 ACP 操作行/预设防撞同步及对应双视口重渲染截图），`spec.md`、架构总览、delta-spec、五端对齐矩阵、审查编组、录屏计划与 Runbook 保持不变
- **started_at**: `2026-12-28T02:42:28+09:00`
- **completed_at**: `2026-12-28T02:44:05+09:00`
- **duration**: `1m37s`

### Verdict

`Approved` — `0 CRITICAL / 0 WARNING`（另有 `1 Recommendation` 可选实施细节提示）

### Coverage 与证据

- **`retained_from: Round 1`**：`spec.md` 需求与验收标准、前端生产组装入口核实、官方品牌矢量 SVG 源与 ACP 官方注册表 7 组启动命令真实性、`no spec delta` 判断、五端对齐矩阵、随包 Skill 零影响核查、Stage 4 审查编组与关键旅程录屏计划、Runbook 可执行性在 `3ef50af..007187c` 间无变化，继续沿用 Round 1 核实证据。
- **本轮增量与波及范围核实（`pass`）**：
  1. **状态矩阵与原型视觉/交互复验（`frontend-experience-review` 设计模式，`pass`）**：独立检阅更新后的 `/Users/czj/.cache/nano-evidence/feat-1207-prototype/s1-node-clean-1280x800.png`、`s1c-node-enabled-uninstalled-1280x800.png`、`s1b-node-after-add-1280x800.png` 与 `s1b-node-after-add-900x640.png`，并使用 Playwright Chromium 实测新版 `prototype.html`：
     - `Antigravity` 初态（`available: false, enabled: false`）展示中性 `未安装`；拨开开关后（`available: false, enabled: true`）展示暖琥珀色 `.pill.warn` `已开启 · 未安装` 与说明「已预先开启 · 在本机安装对应工具后将自动生效」，不再误显绿色 `已启用`，完全符合 `docs/specs/im/desktop-client.md:213-215`「未就绪不冒充可用」契约；
     - 新增自定义 ACP 引擎 `OpenCode` 后，列表行去除生硬的 `acp:opencode` 裸标签，清晰呈现 `已启用 · 3 个模型` + `模式: Auto` + 右侧紧凑 `[编辑]` / 二次确认 `[删除]`（点击 `[删除]` 原地切换 `[确认删除] [取消]`）+ 即时胶囊开关；当关闭其余引擎仅剩 `OpenCode` 唯一开启时，其开关与 `[删除]` 按钮同步禁用锁定（`disabled === true`），`900×640` 紧凑视口零水平溢出（`scrollWidth <= innerWidth`）；
     - 再次打开「＋ 连接其他引擎」弹窗时，`OpenCode` 预设卡片自动标记 `已连接`、默认焦点自动顺延至首个未连接预设 `Cursor`，再次点选 `OpenCode` 并保存可无冲突生成第二实例（`acp:opencode-2`）。
  2. **桌面端即时热保存与 `DesktopLocalSaveBar` 状态解耦核实（`pass`）**：`design.md` §接口与数据流（L88）明确在 `useDesktopLocalNode` 中引入独立于表单草稿的卡片级状态（`instantRuntimePending`、`instantRuntimeNotice`、`instantRuntimeError`），非 `dirty` 且服务运行中的引擎开关与预设审核模型切换（含从已保存的 `__custom__` 切回预设/自动默认时清空 `customApprovalModel = ""`）不触碰驱动 `DesktopLocalSaveBar`（`desktop-local-save-bar.tsx:30, 115`）及阻断 `inspect` 同步（`use-desktop-local-node.ts:258`）的 `saveNotice` / `saveError`，数据流闭合无冲突。
  3. **官方品牌色保真与色板契约门禁对齐核实（`pass`）**：`design.md` §既有约束（L25）、§关键决策 1（L56）与 §Milestones `M1`（L188）已将 `tests/contract/test_web_palette_contract.py` 纳入范围，仅对纯官方矢量字典文件 `features/settings/shared/brand-svg-paths.tsx` 登记 `BRAND_MARK_FILES`（Crewden `NanoBrand` `var(--im-brand)`）与 `DEEP_PURPLE_EXEMPTIONS`（Kiro 官方 `#9046FF` 行级豁免），兼顾 100% 官方品牌保真与 UI 控件层色板纪律。

### 历史问题闭环

- **`R1-W1` (`closed`)**
  - **Author Resolution**: `accepted` — 补齐 `(checked, available, restartRequired, isCustom)` 完整状态胶囊与开关矩阵，在 `prototype.html` 实装未安装开启警示态与 `skip_probe` 草稿锁定态并重渲染截图。
  - **本轮证据**: 核对 `design.md:59-67, 188`、`prototype.html:856-925`、`s1c-node-enabled-uninstalled-1280x800.png` 及 Playwright 实测输出（`1a. Initial Antigravity pill: 未安装` → `1b. Toggled ON Antigravity pill: 已开启 · 未安装 class: pill warn`），未就绪引擎绝不显示绿色 `.online`，与 `desktop-client.md` 完全一致。
- **`R1-W2` (`closed`)**
  - **Author Resolution**: `accepted` — 桌面端即时热保存改用独立卡片级 `instantRuntime*` 状态，与 `DesktopLocalSaveBar` 表单草稿状态解耦，并处理 `__custom__` 切回预设模型时的清理分支。
  - **本轮证据**: 核对 `design.md:88, 188` 对照 `desktop-local-save-bar.tsx:30, 115` 与 `use-desktop-local-node.ts:258`，即时开关成功/失败均在卡片原位反馈与回滚，不再误唤出底部粘性保存栏或阻断 `inspect` 同步。
- **`R1-W3` (`closed`)**
  - **Author Resolution**: `accepted` — 将 `tests/contract/test_web_palette_contract.py` 纳入 `M1` 范围，仅对 `features/settings/shared/brand-svg-paths.tsx` 登记 `BRAND_MARK_FILES` 与 Kiro `#9046FF` 行级豁免。
  - **本轮证据**: 核对 `design.md:25, 56-57, 188` 对照 `tests/contract/test_web_palette_contract.py:49-83, 148-181`，豁免粒度精确限定在纯矢量数据模块，不放开交互组件深紫限制。
- **`R1-R1` / `R1-R2` / `R1-R3`（上轮可选建议采纳核实）**
  - 均已在 `design.md:56, 66, 75, 79` 与 `prototype.html:894-919, 1045-1082, 1148-1166`（及 `s1b-node-after-add-1280x800.png` / `900x640.png`）妥善落实并经 Playwright 交互验证无回归。

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

- **`R2-R1` `ModelSelect` 真实路径确认**：`M1` 范围已包含 `src/IM/frontend/src/features/settings/models/**`（现行 `ModelSelect` 位于 `src/IM/frontend/src/features/settings/models/model-select.tsx`），实施时直接原地扩展该文件即可，无需在 `src/IM/frontend/src/components/model-select.tsx` 另建重复组件。

### Author Resolutions

- **`R2-R1` (`accepted`)**：实施阶段直接在现行位置 `src/IM/frontend/src/features/settings/models/model-select.tsx`（属于 `M1` 范围 `src/IM/frontend/src/features/settings/models/**`）原地扩展图标插槽，不在 `components/` 下另建重复文件。
