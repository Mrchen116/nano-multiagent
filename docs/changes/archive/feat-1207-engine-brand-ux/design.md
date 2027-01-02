# feat-1207: 执行引擎去表单化连接体验与全链路真实品牌图标体系 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- `src/IM/frontend/src/features/settings/nodes/node-runtime-settings-section.tsx`、`node-runtime-guardrail-block.tsx`、`node-runtime-settings-section.css`、`nodes-page.css` 及桌面端 `src/IM/frontend/src/desktop/desktop-local-node-detail-sections.tsx`、`use-desktop-local-node.ts`：承载 Web 节点详情与桌面端本机节点详情的「执行引擎与安全审核」区域。当前存在 4 个明显的内部后台表单化缺陷：
  1. **零品牌识别**：上方的「你的 Chrome」卡片已有圆角图标徽标，但紧邻下方的内置引擎、Codex、Claude Code、Antigravity 与外部 ACP 引擎全部只有纯文字加方块复选框，没有任何品牌图标；
  2. **「左复选框 + 右可用胶囊 + 底保存设置按钮」的后台权限表反模式**：开关一个已就绪引擎需先勾选复选框、再滚到底部点击「放弃 / 保存设置」；且未勾选（未启用）的引擎右侧仍挂着绿色 `可用` 标签，语义自相矛盾；取消最后一个引擎勾选后还要等报错拦截；
  3. **工程黑话与内部路由前缀裸露**：按钮与标题使用 `添加本地 ACP 引擎`、`Codex CLI`、`Antigravity CLI` 等技术术语，模型摘要与安全审核下拉框在回退路径下直接暴露 `deepseek:deepseek-v4-flash`、`codexOAuth:gpt-6-luna` 等内部 `<provider>:` 路由前缀；
  4. **引擎连接管理与安全审核模型混塞同卡**：两个心智完全独立的概念挤在同一张长表单卡片内。
- `src/IM/frontend/src/features/settings/nodes/custom-acp-worker-modal.tsx`、`custom-acp-env-fields.tsx`、`custom-acp-worker-modal.css`：承载新增/编辑本地自定义 ACP v1 引擎的两阶段弹窗。当前新建阶段 1 首屏直接摊开空白的 `显示名称`、`可执行命令`、`启动参数` 与环境变量输入框，缺少常见工具品牌快捷入口，对普通商业用户门槛偏高。
- `src/IM/frontend/src/features/settings/models/model-services-panel.tsx`、`model-service-editor.tsx`、`models.css` 及 `src/IM/frontend/src/features/settings/agents/agent-model-field.tsx`、`worker-policy-field.tsx`、`agent-settings.css`：模型服务列表与添加选择器仍使用单字母圆圈（`serviceMonogram`），智能体「主运行引擎」与后台执行引擎策略仍为无品牌图标的纯文字 `<select>` / 复选框行，未能形成全产品统一的 AI 品牌识别体验。

### 既有约束

- **真实官方品牌 Logo 硬性保真要求**：用户明确要求所有品牌 Logo 必须采用真实官方矢量品牌图标，严禁手绘编造近似假图标。所有 SVG 路径直接原样取自本机参考库 `/Users/czj/Repos/opensource-hub/t3code`（`apps/web/src/components/Icons.tsx` 中的 `ClaudeAI`、`CursorIcon`、`KiroIcon`、`ACPRegistryIcon`、`OpenRouterIcon`、`OllamaIcon`；`apps/marketing/public/harnesses/antigravity.svg` 中的官方多色 `lobe-icons-antigravity`；`packages/provider-opencode/src/client.ts` 与 `packages/provider-grok/src/client.ts`）、`/Users/czj/Repos/opensource-hub/opencode/packages/ui/src/components/provider-icons/sprite.svg`（`openai`、`anthropic`、`deepseek`、`google`、`xai`、`alibaba`、`moonshotai`、`minimax`、`zhipuai`、`mistral`、`groq`、`perplexity`、`togetherai`、`siliconflow`、`lmstudio`、`cohere`、`github-copilot`、`azure`、`amazon-bedrock`）以及本仓 `src/IM/frontend/src/app/shell/nano-brand.tsx`（Crewden 官方气泡品牌标）。
- **ACP 预设启动命令真实性约束**：外部引擎弹窗中的品牌预设卡片启动命令与参数严格对齐 ACP 官方注册表（`https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json`）：`opencode` (`opencode` + `["acp"]`)、`cursor` (`cursor-agent` + `["acp"]`)、`gemini` (`gemini` + `["--acp"]`)、`kiro` (`kiro-cli` + `["acp"]`)、`kimi` (`kimi` + `["acp"]`)、`qwen` (`qwen` + `["--acp"]`)、`copilot` (`copilot` + `["--acp"]`)，不编造未经验证的 CLI 参数。
- **后端协议与桌面本机重启保护零破坏**：不修改 `packages/product-contracts`、`apps/im-server`、`apps/node` 或 `apps/desktop/src-tauri` 任何接口；完整保留自定义 ACP 引擎的两阶段零 Token 握手探测、模式单选、三态密文环境变量、主运行引擎占用防删保护，以及桌面端本机节点修改 `PATH` 等环境变量时的 `DesktopLocalSaveBar` 任务重启确认机制。
- **色板、源码体积与测试文件契约**：继续基于 `feat-1188-calm-commercial-palette` 与 `feat-1202-consumer-settings-ux` 色板/版心规范，通过 `test_web_palette_contract.py`（仅对集中存放官方品牌矢量路径的 `features/settings/shared/brand-svg-paths.tsx` 登记 `BRAND_MARK_FILES` 与 Kiro 官方品牌紫 `#9046FF` 行级豁免，严禁交互控件层深紫回流）、`scripts/check_source_size.py`（共享 SVG 数据拆分为内聚的品牌图标字典模块，避免撑大业务组件）与 `test_test_naming_and_size_contract.py`（新增/修改单测 `< 400` 行）。

### 可复用能力

- **用**：`src/IM/frontend/src/app/shell/nano-brand.tsx` 的 Crewden 官方品牌气泡几何路径；`src/IM/frontend/src/features/settings/models/humanize-model-label.ts` 的 `humanizeModelLabel` 与 `serviceMonogram`（在 `feat-1202` 中已落地，用于剥离 `nano-<uuid>/` 与 `<provider>:` 前缀并提供未知自定义服务的首字母回退）；`nodes-page.css` 已有的 `.nodes-switch` 胶囊拨动开关样式；`CustomAcpWorkerModal` 已有的 `runProbe` / `submitPayload` / `AcpCreateModeStep` / `AcpEditModeField` 两阶段探测与草稿暂存管线。
- **改**：`NodeRuntimeSettingsSection` 与 `DesktopLocalNodeDetailSections`（拆分为「AI 执行引擎」即时开关品牌列表卡 + 独立「AI 安全与隐私把关」即时切换守护卡）、`CustomAcpWorkerModal`（阶段 1 顶部加入双列真实品牌预设卡片与渐进折叠命令区）、`ModelServicesPanel` / `ModelServiceEditor`（接入 `<BrandLogo />` 替换单字母头像）、`AgentModelField` / `WorkerPolicyField`（可视化真实品牌引擎选择卡与引擎行品牌徽标）。
- **不用**：不照搬 T3 Code 的左右分栏 `HOME` 目录表单或三步企业向导（Crewden 节点天然零配置自动发现本机内置引擎，无需把路径配置摊在主界面）。

### 相关历史

- `feat-1201`（ACP 保存前探测）：完善了自定义 ACP 引擎的只读探测与失败草稿暂存，本单在其基础上为新建阶段 1 增加品牌预设画廊与渐进披露，不改变阶段 2 及保存探测契约。
- `feat-1188-calm-commercial-palette` 与 `feat-1202-consumer-settings-ux`（本单前置叠栈分支）：确立了「浅薰衣草紫 + 暖米黄」色板、设置中心 `860px` 统一骨架、`humanizeModelLabel` 与紧凑模型编辑器；本单在此基础上补齐执行引擎去表单化与全链路真实品牌图标体系。

## 架构总览

本单改动全部收敛在 `src/IM/frontend/src/`（共享前端与桌面本机节点设置视图），通过单一权威的真实品牌图标模块串联三个用户选 AI 的核心触点：

```mermaid
flowchart TD
  BL["shared/brand-logo.tsx + brand-svg-paths.tsx<br/>100% 官方真实矢量 SVG（Crewden / T3 Code / OpenCode / ACP Registry）<br/>未知私有接口回退 serviceMonogram"]
  NR["NodeRuntimeSettingsSection (Web) & DesktopLocalNodeDetailSections<br/>Card 1: AI 执行引擎（真实品牌图标 + 即时胶囊开关 + 唯一引擎防误关）<br/>Card 2: AI 安全与隐私把关（独立守护卡 + 去前缀易读模型即时保存）"]
  ACP["CustomAcpWorkerModal + acp-brand-presets.ts<br/>双列真实品牌预设卡片一键预填 + 渐进折叠命令/环境变量 + 既有两阶段探测"]
  MS["ModelServicesPanel + ModelServiceEditor<br/>服务卡片 / ChatGPT 订阅卡 / 服务商目录真实品牌 Logo"]
  AG["AgentModelField + WorkerPolicyField<br/>主运行引擎 2×2 真实品牌可视化选择卡 + 后台策略引擎行品牌图标"]

  BL --> NR
  BL --> ACP
  BL --> MS
  BL --> AG
  NR --> ACP
```

- **Before**：节点执行引擎是没有图标的方块复选框表单 + 底部手动「保存设置」按钮 + 自相矛盾的绿字 `可用` 标签 + 同卡混塞的带 `codexOAuth:` 前缀安全审核下拉框；添加 ACP 引擎首屏是一堆空白命令行输入框；模型服务页是单字母圆圈；智能体选主运行引擎是干瘪的纯文字 `<select>`。
- **After**：全产品共享真实官方品牌矢量图标；节点执行引擎变为「品牌连接器行 + 右侧免重启即时胶囊开关（唯一开启项防误关）」+ 独立的「AI 安全与隐私把关」即时切换守护卡；连接其他引擎首屏点选品牌卡片即可一键探测接入；模型服务与智能体引擎选择器全链路品牌视觉统一。

## 关键决策

1. **建立零手绘编造的官方矢量品牌图标模块（`brand-logo.tsx` + `brand-svg-paths.tsx`），按引擎标识与服务商多维特征精准解析、登记精确品牌色契约豁免并对私有端点优雅回退**
   - **理由**：将从 T3 Code、OpenCode `provider-icons/sprite.svg` 与 Crewden `NanoBrand` 提取的官方真实 SVG 集中维护在独立纯展示模块 `features/settings/shared/brand-svg-paths.tsx` 中（其中 `Antigravity` 多色滤镜遮罩通过 `useId()` 生成实例级唯一 ID，防止同页多图标滤镜冲突；Crewden `dsh` 图标原样使用 `NanoBrand` 气泡与官方 `var(--im-brand)`，Kiro 图标原样保持 T3 Code `KiroIcon` 官方 `#9046FF` 色值，并在 `tests/contract/test_web_palette_contract.py` 的 `BRAND_MARK_FILES` 与 `DEEP_PURPLE_EXEMPTIONS` 中仅对该纯矢量字典文件添加精确行级豁免，确保 100% 品牌保真同时维持 UI 控件层零深紫回流）。运行时图标解析同时覆盖 `dsh`（Crewden）、`codex`（OpenAI）、`claude`（Claude）、`antigravity`（Antigravity）以及 `acp:<slug>`（按 `slug` / `acp.command` / `display_name` 识别 `opencode`、`cursor`、`gemini`、`kiro`、`kimi`、`qwen`、`copilot`、`grok`，其余自定义命令展示官方 ACP 三角丝带协议标）；模型服务图标解析同时匹配 `provider` ID、名称与 `base_url` 域名特征（覆盖 OpenAI/ChatGPT、Anthropic、DeepSeek、Google/Gemini、OpenRouter、xAI、Qwen/DashScope、Moonshot/Kimi、MiniMax、Zhipu/BigModel、Mistral、Groq、Perplexity、Together、SiliconFlow、Ollama、LM Studio、Cohere、Azure、Bedrock），仅在完全无法匹配已知品牌时回退 `serviceMonogram`；在 `ModelSelect` 下拉项中将品牌图标渲染在 `Select.ItemText` 相邻槽位之外，不干扰 Radix 键盘首字母匹配与无障碍纯文本名称。
   - **拒绝备选**：为迎合色板单测而篡改 Kiro `#9046FF` 或 Crewden 官方品牌色（违反用户真实品牌保真约束）；运行时从外部 CDN 动态拉取图标（受离线内网环境与 CSP/CORS 影响会产生闪烁或裂图）。

2. **节点执行引擎彻底去表单化：以 `role="switch"` 即时热保存胶囊开关替代「复选框 + 底部保存栏」，完整区分 `(checked, available, restartRequired)` 状态胶囊防止未就绪引擎冒充可用，并对唯一开启引擎实施防误关锁定**
   - **理由**：在 Web 节点（`updateNodeRuntimeSettings`）及运行中的桌面本机节点（无待重启环境变量草稿时调用 `saveDesktopLocalNodeConfig`），切换引擎列表与切换安全审核模型本身就是免重启热生效操作。改为拨动右侧 `.nodes-switch` 即刻乐观更新并提交保存（卡片头部显示轻量 `同步中…` / `✓ 已实时同步` 状态胶囊，失败自动回滚乐观状态并在卡片原位展示 `role="alert"` 中文错误提示），直接消灭 Web 端底部冗余的 `放弃 / 保存设置` 脏表单栏。当 `selectedRuntimes.length === 1 && checked` 时，将该唯一开启引擎的开关（及自定义引擎的删除按钮）设为禁用锁定态（附 `至少保留 1 项` 温和胶囊与悬浮说明），从交互源头避免零引擎报错。
   - **完整状态矩阵（严格遵守 `desktop-client.md` 未就绪不冒充可用保证）**：
     - `restartRequired === true`（桌面本机磁盘已装但运行中旧节点进程未加载路径）：无论开关开闭均优先显示警示胶囊 `已开启 · 需重启节点` / `需重启节点`，不显示绿色；
     - `available === true && checked === true`：唯一允许显示绿色 `.online` 胶囊 `已启用`（或 `已启用 · N 个模型`）的组合；
     - `available === true && checked === false`：显示中性胶囊 `可开启`；
     - `available === false && checked === true`：内置外部 CLI 显示警示胶囊 `已开启 · 未安装`（说明安装后自动生效），自定义 ACP 显示警示胶囊 `已开启 · 不可用`；
     - `available === false && checked === false`：内置外部 CLI 显示中性 `未安装`（仍允许用户预先拨开开关待安装后自动生效）；通过 `skip_probe` 暂存的未验证自定义 ACP 草稿显示 `待验证` / `不可用` 并禁用直接拨开开关，引导用户先点击该行「编辑」完成连接探测后再启用。自定义 ACP 列表行去掉生硬的 `acp:<slug>` 裸代码标签（仅在编辑弹窗头部展示只读 ID），完整保留有效模式胶囊（`acp-mode-pill-*` / `desktop-acp-mode-pill-*`）、紧凑「编辑」与二次确认「删除」操作。
   - **拒绝备选**：照搬 T3 Code 的左右分栏详情表单（在单栏设备详情页显得臃肿，且 Crewden 内置引擎无需用户手填 `HOME` 目录）；保留开关但仍要求点底部保存按钮（违背现代拨动开关的即时生效直觉）。
   - **风险与应对**：桌面端本机节点在「高级设置与诊断」中还包含需平滑重启本机服务的 `environment`（如 `PATH`）表单及手动输入自定义审核模型 ID（`__custom__`）。因此桌面端仅在 `!dirty`（无未保存的环境变量或 `__custom__` 文本草稿）且节点正常可写时对引擎开关和预设审核模型下拉执行即时热保存；一旦用户正在编辑高级环境变量或自定义模型文本框，`DesktopLocalSaveBar` 仍按原契约接管整组保存与运行中任务重启确认，零回归风险。

3. **将「AI 安全与隐私把关」拆分为紧邻下方的独立守护卡片，消除内部路由前缀并即时生效**
   - **理由**：「启用哪些执行引擎」与「由哪个轻量模型负责跨助手安全/隐私复查」属于并列的节点级能力。拆为独立 `.nodes-card`（左侧翠绿盾牌徽标块 + 标题「AI 安全与隐私把关」+ 一句话人话说明 + 右侧经 `humanizeModelLabel` 去前缀的模型选择器，选择即自动保存；零模型 API 时展示轻量引导卡），与上方「你的 Chrome」卡片视觉高度一致，卡片长度与阅读负担大幅下降。
   - **拒绝备选**：隐藏安全审核模型配置（高级用户需要指定更便宜轻快的专用把关模型来节省主力模型配额）。

4. **「连接其他 AI 引擎」弹窗采用「双列真实品牌预设画廊 + 渐进折叠命令详情」，支持重复添加自动防撞 `slug` 并无缝衔接既有两阶段零 Token 探测**
   - **理由**：在 `CustomAcpWorkerModal` 新建阶段 1 顶部提供 7 个经过 ACP 官方注册表核实的真实品牌预设卡片（`OpenCode`、`Cursor`、`Gemini CLI`、`Kiro`、`Kimi Code`、`Qwen Code`、`GitHub Copilot`）加第 8 张 `自定义工具 (ACP)`。打开弹窗默认预选首个尚未在 `existingIds` 中存在的品牌预设（若某预设已在节点连接则轻量标注 `已连接`，用户再次点选时自动派生不冲突标识如 `opencode-2`）并自动填好 `displayName`、`slug`、`command` 与 `argsText`，同时将底层命令输入框折叠在清爽的 `将探测本机命令：<cmd> <args> · [自定义路径与环境变量 ▾]` 摘要条后，普通用户一键点击「测试并连接」即可进入阶段 2 模式确认；点击「自定义路径与环境变量 ▾」或选择 `自定义工具 (ACP)`（以及编辑已有引擎）时完整呈现全部命令、参数与三态环境变量控件。
   - **拒绝备选**：做成必须走完 3 步才能测试的多页向导（增加不必要的点击步骤）。

5. **智能体「主运行引擎」升级为 2×2 真实品牌可视化选择卡片，同时保持 `#main-runtime` 双列横跨选择器与单焦点无障碍契约 100% 兼容**
   - **理由**：在 `AgentModelField` 中，当节点存在可选外部引擎（`showMainRuntimeSelector === true`）时，渲染带 `<BrandLogo />`、友好引擎名称（去掉冰冷的 `CLI` 后缀，如 `Crewden 内置引擎`、`Codex`、`Claude Code`、`Antigravity` 及自定义外部引擎名）与真实就绪/未就绪原因副标题的双列可视化选择卡（`data-testid="main-runtime-card-<rt>"`，未就绪且非当前选中项同步禁用），同时保持 `<select id="main-runtime" data-testid="main-runtime-select" tabIndex={-1}>` 作为 `.im-agent-field` 的直接子元素并以 `.im-sr-only` 视觉隐藏（既匹配 `agent-details.css` 的 `:has(> #main-runtime)` 横跨双列网格选择器、避免键盘双重 Tab 焦点，又完整保留 `aria-describedby="main-runtime-help"` 与 5 个既有主运行引擎集成测试兼容性），并在 `WorkerPolicyField` 的每个引擎策略行同步补齐 `<BrandLogo />`。
   - **拒绝备选**：完全移除 `<select>` 元素（会无谓破坏 5 个既有主运行引擎集成测试文件中的 `getByTestId("main-runtime-select")` 选择器）。

## 接口与数据流

- **后端 / 节点 / 共享契约**：零变更。继续复用 `getNodeCapabilities`、`updateNodeRuntimeSettings`、`refreshNodeWorkers`、`probeNodeAcpWorker`、`upsertNodeAcpWorker`、`deleteNodeAcpWorker` 及桌面端 `saveDesktopLocalNodeConfig`、`probeDesktopAcpWorker`、`upsertDesktopAcpWorker`、`deleteDesktopAcpWorker`。
- **即时保存与并发串行化数据流**：
  - Web `NodeRuntimeSettingsSection`：点击某引擎开关（`toggleRuntimeInstant(rt)`）或切换安全审核模型（`changeApprovalModelInstant(nextModel)`）时，记录操作前的快照 `(prevRuntimes, prevApprovalModel)`，立即乐观更新界面状态并调用 `updateNodeRuntimeSettings(nodeId, { worker_runtimes: nextRuntimes, tool_approval_model: nextModel || null })`；请求期间禁用并发开关点击或串行覆盖，成功后刷新 `["settings", "node-capabilities", nodeId]` 与关联查询并展示 `✓ 已实时同步`，失败时将乐观状态回退至服务端快照并写入 `saveError`（`role="alert"`）。
  - 桌面端 `DesktopLocalNodeDetailSections`：在 `useDesktopLocalNode` 中新增独立于 `DesktopLocalSaveBar` 表单草稿状态的卡片级即时同步状态（`instantRuntimePending`、`instantRuntimeNotice`、`instantRuntimeError`），绝不写入会唤出底部粘性保存栏或阻断 `inspect` 同步的表单级 `saveNotice` / `saveError`。当 `!local.dirty && !local.requiresRestart && !writeLocked` 且本机服务运行中时，点击引擎开关或切换非 `__custom__` 安全审核模型（含从已持久化的 `__custom__` 模型切回预设模型或自动默认时同步清空 `customApprovalModel = ""`）直接调用 `local.applyInstantRuntimePatch({ worker_runtimes, tool_approval_model })`（内部调用 `saveDesktopLocalNodeConfig`，成功在卡片头部展示 `✓ 已实时同步`，失败回退乐观状态并在卡片内展示 `role="alert"` 的 `instantRuntimeError`）；仅当用户正在编辑高级环境变量、输入 `__custom__` 文本框或本机服务已停止时，才设置 `dirty = true` 交由 `DesktopLocalSaveBar` 提交。
- **Agent Context 与随包内置 Skill 影响判断**：本次仅优化前端人类界面的品牌矢量图标、即时拨动开关、卡片拆分与弹窗预设交互，不改变任何模型可见的系统提示词、工具 schema、返回值通知或 `packages/personal-assistant/assets/skills/` 中的随包 Skill 描述，无 Context 生命周期影响。

## 前端原型

- **要通过原型判断的设计决定**：
  1. 节点详情页「AI 执行引擎」采用 100% 真实官方矢量品牌 Logo + 非矛盾状态胶囊（`已启用` / `可开启` / `未安装`）+ 右侧即时生效胶囊拨动开关（唯一开启项防误关锁定）后，是否彻底消除旧版「复选框 + 底部保存按钮」的后台权限表怪异感；
  2. 将「AI 安全与隐私把关」拆分为下方独立单行守护卡（翠绿盾牌徽标 + 去内部前缀模型选择即时生效 + 零模型 API 引导态）后，页面层次是否与上方「你的 Chrome」协调统一；
  3. 「＋ 连接其他引擎」弹窗首屏提供双列真实品牌预设卡片（OpenCode、Cursor、Gemini CLI、Kiro、Kimi Code、Qwen Code、GitHub Copilot + 自定义工具 ACP）并默认收起低频命令行细节，是否比空白命令行表单显著降低使用门槛且保留完整探测能力；
  4. 「设置 · 模型」服务卡片与「创建/设置智能体」主运行引擎 2×2 品牌选择卡是否形成全链路一致的成熟商业产品品牌视觉。
- **原型入口**：[prototype.html](prototype.html)
- **用户目标与体验方案**：用户在管理电脑节点引擎、接入新工具、配置云端模型服务或为智能体挑选驱动引擎时，始终通过熟悉的真实官方品牌图标在 0.1 秒内完成识别，高频开关与选择即时生效，低频命令行参数按需展开；Web 与 Desktop 共享同一套视觉与交互语言。
- **用户需要判断的问题**：真实品牌图标尺寸与底色块衬托是否清晰自然；即时开关与唯一开启项锁定提示是否清晰易懂；连接外部引擎弹窗的预设折叠密度是否恰当。
- **呈现方式与覆盖范围**：设置中心真实双栏导航环境 + 3 个可连续交互视图（① 节点执行引擎与安全把关守护卡、② 连接外部引擎品牌预设与两阶段探测弹窗、③ 模型服务与智能体主运行引擎品牌卡片）。
- **交互边界**：外层深色评审顶栏、橙色虚线新增标注开关与「切换：零模型 API 态」「模拟下次开关失败回退」严格置于产品画布之外；产品区内引擎开关拨动、唯一开启项锁定、安全把关模型切换、弹窗选品牌卡片/展开高级命令/两阶段探测并写入节点列表、智能体主运行引擎品牌卡点选均为真实可交互流程。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| `/settings/nodes/:nodeId`（Web `NodeRuntimeSettingsSection` & Desktop `DesktopLocalNodeDetailSections`） | `all-pages-comparison.md` #14 及用户上传截图：零品牌图标、方形复选框、未勾选仍标绿字 `可用`、裸露 `deepseek:` / `codexOAuth:` 前缀、安全审核混塞同卡、改完需点底部 `保存设置` | 沿用单栏设备详情流与上方 `你的 Chrome` 卡片语言（不引入 T3 Code 沉重的左右分栏路径表）；改善品牌辨识度与即时开关体验 | 拆为「AI 执行引擎」卡（38×38 真实官方品牌图标块 + 去前缀模型摘要 + 非矛盾状态胶囊 + 即时热保存胶囊开关 + 唯一开启项锁定）与独立「AI 安全与隐私把关」自动保存守护卡 |
| `CustomAcpWorkerModal`（节点页点击 `+ 添加本地 ACP 引擎`） | 首屏直接展示空白 `显示名称`、`可执行命令`、`启动参数` 与环境变量输入框，按钮标题含晦涩 `本地 ACP` 黑话 | 沿用两阶段零 Token 握手探测、模式单选、三态密文环境变量与未登录/超时草稿暂存；改善首屏上手门槛 | 入口改名 `＋ 连接其他引擎`；阶段 1 首屏展示 2 列真实官方品牌预设卡（自动预填标准 ACP 命令并折叠低频参数框），点选自定义或展开时呈现完整表单 |
| `/settings/models`（`ModelServicesPanel` + `ModelServiceEditor`） | `feat-1202` 已实现紧凑模型行，但服务头像与添加服务目录仍为单字母圆圈（`A` / `D` / `O`） | 沿用 `feat-1202` 紧凑列表与单行展开编辑器；补齐真实商业品牌质感 | 主流模型服务商与 ChatGPT 订阅卡统一渲染真实官方矢量品牌图标，仅未知私有接口回退首字母徽标 |
| `/agents/new` 与 `/settings/agents/:agentId?view=config`（`AgentModelField` + `WorkerPolicyField`） | 主运行引擎为无图标 `<select>` 下拉框（`内置引擎 (LLM API)` / `Codex CLI`…），后台执行引擎策略行无品牌图标 | 沿用主引擎热切换确认、模型与推理联动及后台策略渐进披露；提升选引擎直观度与品质感 | 主运行引擎升级为 2×2 真实品牌可视化选择卡片（保留 `.im-sr-only` 同步 `<select>` 无障碍与测试兼容），后台策略各引擎行补齐真实品牌图标 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| 节点详情「AI 执行引擎」卡片：真实官方矢量品牌图标（Crewden/Codex/Claude/Antigravity/外部引擎）、去内部前缀摘要、非矛盾状态胶囊、右侧即时生效胶囊拨动开关、唯一开启引擎锁定保护与失败自动回退提示 | `must-match` | `/settings/nodes/:nodeId`（Web 在线节点详情与 Desktop 本机节点详情） | `1280×800`、`900×640`（多引擎开启态 / 单引擎锁定态 / 开关切换同步态） | `M1-R1`、`M1-R2`、`M1-W1`、`M1-W2`、`M1-W5` |
| 节点详情独立「AI 安全与隐私把关」守护卡：盾牌徽标、去内部前缀易读模型选择即时保存、零模型 API 引导态 | `must-match` | `/settings/nodes/:nodeId` | `1280×800`、`900×640`（已配模型守护态 / 零模型 API 引导态） | `M1-R3`、`M1-W2`、`M1-W5` |
| 「连接其他 AI 引擎」弹窗：双列真实官方品牌预设卡片一键预填 + 命令摘要与渐进折叠高级参数 + 自定义工具完整表单 + 两阶段探测回执启用 | `must-match` | `/settings/nodes/:nodeId` 点击「＋ 连接其他引擎」及外部引擎「编辑」 | `1280×800`、`900×640`（预设收拢态 / 展开高级参数或自定义态 / 阶段 2 模式确认态） | `M1-R4`、`M1-W3`、`M1-W5` |
| 模型服务页与智能体主运行引擎/后台策略真实官方品牌图标：主流模型服务真实品牌图标 + 私有端点首字母回退 + 智能体主运行引擎 2×2 品牌选择卡 | `must-match` | `/settings/models`、`/agents/new`、`/settings/agents/:agentId?view=config` | `1280×800`、`900×640` | `M1-R5`、`M1-W4`、`M1-W5` |
| 外层深色原型评审顶栏、橙色虚线标注开关与演示模拟按钮 | `out-of-scope` | 仅原型评审外框；真实产品直接渲染应用主界面与真实节点状态 | N/A | N/A |

### 原型走查

- **实际渲染与走查范围**：已使用 Playwright Chromium 在 `1280×800` 与 `900×640` 双视口（2x Retina）下实际渲染并走查 [prototype.html](prototype.html) 的全部 3 个视图与弹窗交互流程：包括标注开/关切换、点击「＋ 连接其他引擎」选择预设卡片、执行阶段 1 → 阶段 2 探测并将新引擎保存回节点列表、以及浏览模型服务与智能体 2×2 主运行引擎品牌卡。
- **当前产品对照及代表性截图**：原型走查截图保存在 `/Users/czj/.cache/nano-evidence/feat-1207-prototype/`（`s1-node-hl-1280x800.png`、`s1-node-clean-1280x800.png`、`s1b-node-after-add-1280x800.png`、`s2-modal-presets-1280x800.png`、`s2b-modal-step2-1280x800.png`、`s3-models-agent-1280x800.png` 及对应 `900x640` 全套截图），对照当前分支 `all-pages-comparison.md` 第 14、15、21b、23 项及用户上传的线上旧抽屉截图。
- **体验判断与修正**：
  1. 核对全部品牌图标渲染效果：Crewden 官方气泡标、OpenAI/Codex 六瓣结、Claude `#D97757` 十二芒星、Antigravity 官方多色柔光 `A` 标（同页渲染多处无 SVG filter ID 冲突）、DeepSeek 鲸鱼标、OpenCode、Cursor、Gemini、Kiro、Kimi、Qwen、GitHub Copilot 及 ACP 官方丝带标在 `38×38` / `34×34` 圆角浅底块中均边缘锐利、比例协调。
  2. 对照原 #14 节点详情页：拆出「AI 安全与隐私把关」并去掉复选框与底部保存栏后，每行引擎的阅读路径从「左勾选框 → 文字 → 右侧矛盾绿标 → 底部保存」简化为「左真实品牌标 → 名称与状态 → 右即时胶囊开关」，`900×640` 紧凑视口下头部按钮与卡片均无挤压换行错位。
  3. 对照原 `CustomAcpWorkerModal`：阶段 1 首屏默认收拢低频参数框后，弹窗高度减少约 40%，一屏完整呈现 8 张品牌卡片、命令预览条与底部「测试并连接」暖米黄主按钮。
- **未验证项**：无（原型全部关键状态均已实际渲染核验；下游 M1 将在隔离真实栈上完成端到端产品验收、关键旅程录屏及更新 `all-pages-comparison.md` 前后对照图）。

## 五端对齐矩阵

| 平台 | 处置方式 | 依据与验证投影 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend/src/features/settings/**` 为本次执行引擎去表单化与全链路真实品牌图标体系的主实现载体，由 Vitest 组件测试与隔离 `--profile daily` 真实浏览器端到端走查验证（投影至 `M1-R1`..`M1-R5`、`M1-W1`..`M1-W5`）。 |
| `Desktop (macOS)` | `shared` | 桌面端主窗口 WebView 直接共享 `src/IM/frontend` 前端 bundle，且本机节点专属视图 `src/IM/frontend/src/desktop/desktop-local-node-detail-sections.tsx` 与 `use-desktop-local-node.ts` 同步升级为同一套真实品牌图标、即时胶囊开关、独立安全把关守护卡与品牌预设弹窗，不触及 `apps/desktop/src-tauri` 原生宿主代码。 |
| `Desktop (Windows)` | `shared` | 与 macOS 桌面端同样通过 WebView2 共享 `src/IM/frontend`（含 `src/desktop/` 本机节点设置视图），无 Windows 原生宿主或安装器差异。 |
| `iOS` | `platform-exempt` | 本单仅升级 Web/Desktop 共享前端的矢量品牌图标、引擎即时拨动开关、本地 ACP 品牌预设弹窗与桌面/Web 引擎选择卡，不修改任何 `packages/product-contracts` 或 `im-server` 接口；iOS 原生客户端（`AgentCreateView.swift`、`AgentConfigView.swift`）已使用 iOS 原生分组选择器与原生 `Toggle` 控件，既有 `creation/iOS` 与 `settings/iOS` 旅程保持完好（将在 `review.md` 按规范登记 `retained` 与对应测试）。 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | `apps/node` 守护进程无 GUI 界面，且节点引擎热更新、ACP 探测/保存与模型配置 RPC 契约在本次保持零改动。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| `Group 1` | 新增真实官方品牌图标模块、节点引擎与安全把关即时热保存（含唯一开启引擎锁定、失败回滚与桌面端高级环境变量 `DesktopLocalSaveBar` 兼容）、ACP 品牌预设弹窗与智能体主引擎品牌卡是否零协议破坏、无竞态/无障碍回归，并通过全部单测与仓库门禁？ | `change-code-review`（Stage 4） | 审查 `unit/feat-1207-engine-brand-ux` 相对基线 `unit/feat-1202-consumer-settings-ux` 的完整 diff、前端全量 Vitest 与构建结果、Python 色板/体积/测试契约、`./scripts/docs-check` 及五端/桌面验收脚本输出。 |
| `Group 2` | 在真实运行的产品中，节点详情执行引擎与安全把关、连接其他引擎弹窗、模型服务页及创建/设置智能体引擎选择器是否全部呈现真实官方品牌图标、交互即时顺畅、彻底摆脱内部后台表单感，且在常规与紧凑桌面视口下排版稳健？ | `frontend-experience-review`（Stage 4） | 共享同一套隔离 `--profile daily` 真实 Web 运行栈，在 `1280×800` 与 `900×640` 视口下从真实浏览器入口独立走查 `/settings/nodes/:nodeId`（即时开关切换、唯一引擎防误关、安全把关模型切换、打开「＋ 连接其他引擎」体验品牌预设与自定义展开）、`/settings/models`（真实品牌图标与私有回退）、`/agents/new` 与 `/settings/agents/:id?view=config`（主运行引擎 2×2 品牌卡切换与后台执行引擎策略图标），逐项核对 `prototype.html` 全部 `must-match` 契约。 |

**关键旅程录屏**: 需要录制。在同一隔离 `--profile daily` 真实 Web 环境以 `1280×800` 视口录制连续关键用户旅程视频（保存至 `/Users/czj/.cache/nano-evidence/journeys/feat-1207-engine-brand-ux/`）：进入节点详情页查看全套真实官方品牌图标与独立安全把关守护卡 → 拨动引擎胶囊开关体验免保存按钮即时热生效 → 切换安全把关审核模型即时生效 → 点击「＋ 连接其他引擎」体验双列真实品牌预设卡片预填与展开高级配置 → 切换到「设置 · 模型」与「智能体 · 创建/设置」查看真实品牌服务卡片与 2×2 主运行引擎品牌选择卡；同时更新 `all-pages-comparison.md` 中受影响页面的前后并排高清截图供用户检阅。

## 契约层增量 (delta-spec)

- `docs/specs/im/agents-nodes.md`：`no spec delta`。现行契约要求节点详情支持开放执行引擎热更新、至少保留 1 个有效引擎、配置安全审核模型、两阶段新增/单页编辑本地自定义 ACP v1 引擎，以及 Agent 创建/编辑页支持切换主运行引擎与后台执行引擎策略；本次将引擎勾选+保存按钮升级为即时热保存胶囊开关、在阶段 1 顶部增加品牌快捷预填卡片并全链路展示真实官方品牌图标，所有业务不变量、探测生命周期与权限边界均完全在现行契约保证范围内。
- `docs/specs/im/desktop-client.md`：`no spec delta`。桌面端本机节点引擎与安全审核模型原本即支持运行态免重启热应用，而修改高级环境变量仍保持既有保存重启确认契约不变。

## 风险与回退

- **快速连续拨动引擎开关的并发覆盖风险**：用户连续快速点击两个引擎开关时，若旧请求晚返回可能覆盖新状态。**缓解**：每次即时保存基于最新目标集合发起并在 mutation `isPending` 期间对引擎开关与审核模型下拉施加短暂防并发保护（或按最新请求序号提交与刷新 `node-capabilities` 缓存），失败时回退至服务端权威 `serverEnabledRuntimes` / `serverApprovalModel` 并原位提示。
- **同页多个多色 SVG（如 Antigravity）的 `<mask>` / `<filter>` ID 冲突风险**：若硬编码静态 SVG `id`，第一处图标被隐藏或同屏渲染多处时会导致后续图标空白。**缓解**：在 `BrandLogo` 组件内使用 React `useId()` 为含 `<mask>` / `<filter>` / `<linearGradient>` 的品牌图标生成实例级唯一前缀，已在原型同屏多实例渲染中实测验证。
- **回退方案**：本单在独立叠栈分支 `unit/feat-1207-engine-brand-ux`（基于 `unit/feat-1202-consumer-settings-ux`）开发，零后端或持久化数据变更，随时可按提交无损回滚。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 全栈（`im-server` + `node` + Web 前端静态构建，固定日常阵容 `--profile daily`） | `./scripts/e2e-down.sh --wt /Users/czj/Repos/nano-multiagent/.worktrees/feat-1207-engine-brand-ux` | `npm --prefix src/IM/frontend run build && ./scripts/e2e-up.sh --wt /Users/czj/Repos/nano-multiagent/.worktrees/feat-1207-engine-brand-ux --profile daily` | 读取 `.e2e-ports.env` 中的 `IM_URL`，执行 `curl -fsS "$IM_URL/health"` 返回 `200` |

**Review 驱动方式**:
1. `Group 1 (change-code-review)` 在 `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1207-engine-brand-ux` 中核对 `git diff unit/feat-1202-consumer-settings-ux...HEAD`、全量前端 Vitest、构建及色板/体积/五端契约检查结果。
2. `Group 2 (frontend-experience-review)` 直接访问上述存活的隔离 `--profile daily` Web 入口（使用 `.e2e-ports.env` 中的 `IM_URL` 与 `.e2e-daily.json` 测试账号登录，通过 SPA 内路由切换复用单条 WebSocket 连接），在 `1280×800` 与 `900×640` 视口实测节点详情执行引擎、连接外部引擎弹窗、模型服务页及智能体创建/设置引擎品牌卡；所有独立审查与关键旅程录屏完成前不得提前执行 `e2e-down.sh`。

**验收前置**: 无（隔离 E2E 栈自带在线节点、已注册多模型服务目录与完整日常 Agent 阵容；桌面本机节点专属分支由 `desktop-local-computer-card.test.tsx` 及新增本机即时开关单测覆盖）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 执行引擎去表单化连接体验与全链路真实品牌图标落地 | 无 | `P1` | `src/IM/frontend/src/features/settings/shared/**`、`src/IM/frontend/src/features/settings/nodes/**`、`src/IM/frontend/src/desktop/desktop-local-node-detail-sections.tsx`、`src/IM/frontend/src/desktop/use-desktop-local-node.ts`、`src/IM/frontend/src/features/settings/models/**`、`src/IM/frontend/src/features/settings/agents/**`、`src/IM/frontend/src/components/model-select.tsx`、`tests/contract/test_web_palette_contract.py` | **`[reviewer]`** `M1-R1`：节点详情页「AI 执行引擎」展示 Crewden、Codex、Claude Code、Antigravity 及外部引擎的真实官方品牌矢量图标、去内部前缀模型摘要与严格区分 `(checked, available, restartRequired)` 的非矛盾状态标签（未安装/不可用/需重启绝不冒充绿色已启用），拨动右侧胶囊开关无需点底部保存按钮即免重启生效；`M1-R2`：节点仅剩最后 1 个开启引擎时开关与删除按钮自动锁定防误关并提示，保存失败时自动回退并在卡片原位展示清晰中文提示（桌面端即时开关不误触发底部 `DesktopLocalSaveBar`）；`M1-R3`：「AI 安全与隐私把关」作为独立卡片呈现，显示去内部前缀的易读模型名称且切换即自动生效（零模型 API 时展示引导入口）；`M1-R4`：「＋ 连接其他引擎」弹窗首屏提供双列真实官方品牌预设卡片一键预填（已连接项自动防撞 `slug`）并折叠低频参数，支持按需展开/自定义工具完整表单及两阶段探测启用；`M1-R5`：「设置 · 模型」服务卡片/订阅卡/服务选择器与「创建/设置智能体」主运行引擎 2×2 品牌选择卡（及后台策略引擎行）统一展示真实官方品牌图标（未知自定义接口优雅回退首字母徽标），`1280×800` 与 `900×640` 视口无挤压错位。<br/>**`[worker]`** `M1-W1`：落地官方真实矢量品牌图标模块（100% 源自本地 T3 Code、OpenCode `sprite.svg` 与 Crewden `NanoBrand`，实例级唯一 SVG filter/mask ID，并在 `test_web_palette_contract.py` 登记 `brand-svg-paths.tsx` 精确品牌色豁免）；`M1-W2`：完成 Web 与 Desktop 本机节点执行引擎即时热保存开关、完整状态矩阵、唯一引擎锁定与独立安全把关守护卡（桌面端卡片级即时状态与 `DesktopLocalSaveBar` 解耦）；`M1-W3`：完成 `CustomAcpWorkerModal` 官方 ACP 注册表品牌预设网格、重复 `slug` 防撞与渐进折叠交互，保持两阶段探测与三态环境变量单测全绿；`M1-W4`：完成模型服务与智能体主引擎品牌卡/后台策略品牌图标接入，通过全量 Vitest、`tsc`、前端构建、色板/源码体积/测试体积契约与五端/桌面门禁；`M1-W5`：在隔离 `--profile daily` 真实栈完成双视口截图与连续关键旅程录屏，将原型对照证据记入 unit 并更新 `all-pages-comparison.md`。 |
