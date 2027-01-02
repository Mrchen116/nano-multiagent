# feat-1273 后续候选：DSH 0.4.0-rc.2 有价值的新特性清单

本文档记录本次从 DSH `0.2.2-rc.5` 升级至 `0.4.0-rc.2` 后，内核已具备（或已打通底座）但**不在 `feat-1273` 中默认开放给用户**的高价值新特性，供后续按产品优先级独立评估与立项。

> **状态说明**：本清单仅作候选备忘与技术评估依据，不构成已批准的产品需求或自动开放授权；每项启用前均需独立确认与 Crewden 现有体系的边界和交互。

---

## 高优先级候选（与 Crewden 核心体验互补度高）

### 1. MCP 按需加载工具（`McpToolLoader` / `mcp__<server>__load_tools`）与 MCP OAuth 自动刷新
- **DSH 来源**：`0.3.0-rc.1` 起新增，位于 `@deepseek-ai/dsh-mcp-client`（`tool-loading.ts`、`oauth.ts`、`oauth-credentials.ts`）。
- **核心机制**：
  - 将某个 MCP Server 标记为按需加载后，DSH 不再把该 Server 的全部工具 JSON Schema 一次性注入模型工具列表，而是在系统提示词中仅输出精简的「工具名 + 一行摘要」索引，并暴露 `mcp__<server>__load_tools`；模型需要时按名动态挂载到当前 Agent 作用域。
  - 同时补齐了 MCP 端点的 OAuth 授权流程与凭据自动刷新。
- **对 Crewden 的价值**：
  - 缓解接入大型动态 MCP（数十个工具）时上下文膨胀与 KV Cache 抖动；
  - 弥补当前动态 MCP 卡片以 API Key / Bearer Token 为主、缺少标准 OAuth 自动续期的问题。
- **与现有体系边界**：
  - 需与 Crewden 现有的通用安全凭据交接与按 Agent 隔离的动态 MCP 底座结合（不能绕开 Agent 隔离、脱敏与主人授权边界）；
  - 注意：`0.4.0-rc.2` 仅提供按 MCP Server 维度的按名 `load_tools`，尚不是跨全部内置工具的通用关键词/语义 `tool_search`。
- **后续切入建议**：优先针对高工具数动态 MCP（如工具数超过阈值自动切换按需加载）单独立项设计。

### 2. 辅助模型多槽位配置（`dsh-auxiliary-model`）
- **DSH 来源**：`0.4.0-rc.1` 新增，位于 `@deepseek-ai/dsh-auxiliary-model`（默认挂载 `session-title`、`timeline-report`、`translation`、`auto-review` 槽位）。
- **对 Crewden 的价值**：
  - 允许将轻量后台任务（会话标题、翻译、摘要/时间线、自动审查、Dreaming/整理等）与主对话旗舰模型解耦，降低成本与延迟；
  - 与 Crewden 现有的节点级「安全审核模型（`tool_approval_model`）」思路天然契合，未来有机会统一为清晰的「辅助模型」配置面。
- **与现有体系边界**：
  - Crewden 当前已有节点级的 `tool_approval_model` 配置及 Web/iOS/Desktop 多端契约；直接暴露 DSH 全部 4 个槽位会造成设置项重复与用户理解负担。
- **后续切入建议**：结合节点级安全审核模型与后台整理（Dreaming）的真实成本诉求，统一规划产品侧“轻任务辅助模型”配置模型后再接入。

### 3. 会话全文搜索（`dsh-session-search-sqlite` 与模型搜索工具）
- **DSH 来源**：`0.4.0-rc.1` 新增，位于 `@deepseek-ai/dsh-session-search` / `@deepseek-ai/dsh-session-search-sqlite`。
- **对 Crewden 的价值**：
  - 支持对历史会话的标题、正文、思考过程与工具调用做本地 SQLite 全文索引检索，并可向模型提供检索工具，提升长周期回溯“之前某次排查/执行细节”的精准度。
- **与现有体系边界**：
  - 需与 Crewden 现有的文档记忆检索、聊天消息搜索（`search_messages`）、Agent 隔离/删除清理（永久删除 Agent 必须同步清理索引防泄露）以及隐私脱敏规则做好边界划分，避免出现“搜索工具”与“记忆/历史回查”职责打架。
- **后续切入建议**：作为独立记忆与历史检索增强议题评估，重点核查隐私隔离、磁盘占用与删除清理闭环。

---

## 中优先级候选（按场景需求择机评估）

### 4. 多目录工作区（Workspace 多本地目录）
- **DSH 来源**：`0.4.0-rc.1` 新增。
- **对 Crewden 的价值**：支持单个数字员工同时在多个本地仓库/目录协作（例如前后端分仓、代码仓 + 文档仓）。
- **与现有体系边界**：Crewden 当前的文件自动审批、受保护路径检查、`workspace_root` 契约与多端设置表单全部以单工作区为安全基准；扩展到多目录需要系统重审路径授权与审批 UX。

### 5. 实验性会话自动续跑（`session-auto-resume`）
- **DSH 来源**：`0.3.0-rc.1` 新增实验性插件。
- **对 Crewden 的价值**：节点重启或异常中断后，对被中断的在途任务提供自动或显式确认续跑体验。
- **与现有体系边界**：Crewden 已有自维护的 `RuntimeSupervisor`、重启恢复与中断通知语义，需避免双套续跑机制叠加导致重复执行或误触发副作用。

### 6. 新工具注册体系（`dsh-tool-registry-native` / `dsh-tool-registry-ptc` 与 `exec-host-policy`）
- **DSH 来源**：`0.4.0-rc.1` 重构，替代旧 `tool-executor-native` / `tool-executor-ptc`；PTC 运行时统一为 `scoped-repl`。
- **对 Crewden 的价值**：
  - 工具 `guidance` 严格跟随工具可见性自动收口，后续可据此进一步精简 Crewden 自定义系统提示词；
  - `scoped-repl` 与 `tool-registry-ptc` 为后续重启 `feat-770-ordinary-agent-ptc`（普通 Agent / Dreaming 启用 PTC）和跨宿主执行策略（`exec-host-policy`）提供了更干净的底座。

---

## 仅备案、不建议直接引入（与 Crewden 自有体系直接重叠）

| DSH 新增能力 | DSH 定位 | Crewden 现状与不直接引入原因 |
|---|---|---|
| DSH 自带 Computer Use（`cua-macos` / `cua-windows` / `cua-mcp`） | DSH 桌面端键鼠与投屏控制 | Crewden 已深度集成并五端对齐自有 `cua-driver` + 后台优先/主人专属鉴权门控，双套并存会造成权限与焦点冲突 |
| DSH 官方连接器账号体系（`deepseek-auth` / `cli-account` / Linear/飞书/企微/钉钉连接器） | DSH 桌面插件市场连接器 | Crewden 已有按 Agent 隔离的通用安全凭据交接 + `nano-ecosystem` 三层隔离落点 |
| DSH 内置 IM 机器人适配器（飞书/QQ/Telegram） | DSH 单机插件直连 IM | Crewden 由 `packages/channels` + `apps/im-server` + PA 路由统一管理多通道、权限与主人边界 |
| DSH 前端专属功能（Forge 代码审阅页、侧栏 Office 预览、`/side` 侧栏对话、语音输入/朗读） | DSH 自带 Web/Desktop 壳 UI | Crewden 使用自有 Web/Desktop/iOS 客户端，不依赖 DSH 前端壳 |
