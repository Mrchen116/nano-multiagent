# feat-922: 长期记忆实时状态优先、Crewden 站内回链边界与目录索引预算收紧 — 技术方案

> 对齐: [spec.md](spec.md) v1

## Changelog

## 现状分析

### 涉及范围

- `packages/dsh-integration/src/knowledge/document-memory.ts`：负责主会话前台 `nano-document-memory` 系统提示块（`order: 600`）与 `nano-document-memory-entry`（`order: 601`，承载 `MEMORY.md` 快照）组装；当前 L192 仅声明“记忆不是 Task 状态或实时工具权限”，并笼统要求在显式指令下直接应用记忆联系信息，缺少“无实时冲突”前提与“实时工具观察高于历史记忆快照”的独立动作级冲突裁决段。
- `packages/dsh-integration/src/personal-security.ts`、`packages/dsh-integration/src/global-mode.ts` 与 `packages/dsh-integration/src/policy/sources.ts`：
  - `personal-security.ts:610`（`nano-personal-agent`，`order: 805`，PA 专属）当前无条件指示 PA `For factual answers cite the original message with source.url from read_messages or search_messages...` 并附 `conversation_url`，是 PA 将 `source.url` 写入外部 `create_doc` 的直接诱因；
  - `global-mode.ts`（`nano-global-mode` `order: 800` / `single_thread` 下的 `nano-communication` `order: 800`）与 `policy/sources.ts`（`nano-inbox-source` `order: 801`，其中普通子 Agent 经 `registerChildGuidance` 在 `global-mode.ts:498` 截取 `\n\nDelivery results` 之前的前缀）均未限定 Crewden 站内会话/消息链接（`conversation_url` / `source.url`）仅限 Crewden 站内有权限对话使用、严禁写入外部系统工具。
- `packages/dsh-integration/src/knowledge/memory-index.ts`、`packages/dsh-integration/src/knowledge/dreaming-agent.ts` 与 `packages/dsh-integration/src/knowledge/dreaming-prompts.ts`：
  - `memory-index.ts` 通过 `parsePageCatalogMeta` 与 `buildMemoryIndex` 0-LLM 生成磁盘 `_index.md`，目前仅对 `description` 设 `MAX_DESCRIPTION_LENGTH = 120`，对 `aliases` 数量与长度无任何上限；
  - `dreaming-agent.ts`（L141–145）直接读取完整 `_index.md` 并调用 `boundMemoryIndexPreview(..., DREAMING_INDEX_PREVIEW_LIMIT = 4000)` 注入 `<memory_index>`；在 DolphinBench `morgan 1:753` 封存仓（仅 43 篇非日记文档）中，因单页堆叠 15–30 个冗长别名且 `[path](path)` 双写路径，`_index.md` 膨胀至 18,980 字符，`4,000` 字截断在 `Knowledge` 前几篇就切断，导致全部 26 篇 `Workstreams`（从 6,461 字起）在 Dreaming 首轮完全不可见；
  - `dreaming-prompts.ts` 未约束 frontmatter `aliases` 的条数与短词风格。
- `packages/personal-assistant/assets/skills/nano-memory/SKILL.md`：随包内置记忆 Skill，须与运行时提示及目录预算保持一致（`docs/development/change-workflow.md#随包内置-skill-同步`）。
- 测试文件：`packages/dsh-integration/tests/long-horizon-memory-rules.test.ts`、`packages/dsh-integration/tests/long-horizon-memory-runtime.test.ts`、`packages/dsh-integration/tests/memory-runtime.test.ts`、`packages/dsh-integration/tests/approval-sources.test.ts`、`packages/dsh-integration/tests/personal-security.test.ts`。

### 既有约束

- **架构红线**（`AGENTS.md` / `tests/contract/test_runtime_dependency_contract.py`）：主执行运行时与知识/记忆提示仅落在 `packages/dsh-integration`；`packages/personal-assistant` 不 import DSH；不新增任何共享协议字段（不修改 `packages/product-contracts/`）。
- **零新工具原则**：坚持纯文件系统 Markdown Wiki，不新增 `search_memory`、SQLite 记忆全文库或向量检索。
- **Prompt Cache 前缀稳定**：`nano-document-memory`（`order: 600`）保持窗口内静态不变，不注入逐轮变化的动态时间戳或相对天数文本（显式遵循 `spec.md` 非目标：不引入 `memoryAge`）。
- **单写者与隔离边界**：`_index.md` 仍由宿主机 0-LLM 自动维护并提交，继续排除 `MEMORY.md`、`_index.md`、`timeline/**`、`work-history/**` 与 `knowledge/proactivity-signals.md`。
- **随包内置 Skill 同步**：改动记忆读取/回链/别名规则时，同步更新 `packages/personal-assistant/assets/skills/nano-memory/SKILL.md` 并纳入 `agent-context-review`。

### 可复用能力

- `packages/dsh-integration/src/knowledge/memory-index.ts`：已有 `parsePageCatalogMeta`、`collectCatalogMarkdown`、`buildMemoryIndex`、`boundMemoryIndexPreview`（均复用，扩展单页别名预算常量与紧凑 Dreaming 预注入渲染函数）。
- `packages/dsh-integration/src/knowledge/document-memory.ts`、`global-mode.ts`、`policy/sources.ts`：已有稳定的 `systemPrompt` 分段注入点（直接增量修改，不新增额外 system-prompt section 破坏现有 order 约定）。
- `evals/dolphinbench/run.py --phase test` + 既有本机封存快照 `~/.cache/nano-evals/runs/dolphin-morgan-s753-843e982/sealed/morgan/prepared.json`：可直接做零摄入成本的真模型定向回归验证（`Test 022`、19 道历史外泄题、5 道稳定记忆对照题，以及 43 篇真实封存记忆仓的 `_index.md` / 紧凑预注入离线压测）。

### 相关历史

- `feat-860-memory-and-message-search`：引入 `_index.md`、`DREAMING_INDEX_PREVIEW_LIMIT = 4000`、`MEMORY.md` 5 模块与前台授权边界校准（正是其落地后在 DolphinBench `morgan 1:753` 正式运行报告 PR #699 中暴露了本次 3 个问题）。
- `bugfix-911-in-app-im-links`：完善了 Crewden 站内 IM 消息链接在客户端的友好渲染与点击跳转，进一步强化了“站内合法使用 vs 外部系统禁泄”的边界价值。
- `feat-916-codex-tool-approval-hardening`：最新 `origin/develop` 已合入，可将定向真模型验收的审批噪音降至最低。

## 架构总览

本单元不新增包、工具或后台服务，所有改动收口在三个高内聚接触面：

```text
1) 前台主会话上下文（document-memory.ts / personal-security.ts / global-mode.ts / policy/sources.ts / nano-memory SKILL）
   - nano-document-memory 静态段（order: 600）首段补注“无冲突实时状态”前提，末尾新增独立动作级小节 "## Before acting from memory"
     → 实时工具观察冲突时无条件覆盖历史记忆快照（不伤及无冲突稳定偏好直用）
   - personal-security.ts（order: 805）+ global-mode.ts（order: 800）+ policy/sources.ts（order: 801，置于 Delivery results 段内/之后不污染普通子 Agent）统一确立 Crewden 站内会话/消息链接边界
     → source.url 与 conversation_url 仅限 Crewden 站内接收方有权限对话使用；严禁跨权限粘贴私密链接，严禁写入外部系统工具参数/正文

2) 宿主机目录索引与 Dreaming 预注入（memory-index.ts / dreaming-agent.ts / dreaming-prompts.ts）
   - 磁盘 _index.md：parsePageCatalogMeta + buildMemoryIndex 强制单页 aliases 预算（<= 6 条、单条 <= 32 字、总长 <= 80 字，清洗换行与 "|" 分隔符）
   - Dreaming 首轮 <memory_index>：保持 DREAMING_INDEX_PREVIEW_LIMIT = 4000 不变，改为紧凑清单渲染（"- <relPath> — <desc<=44>"，不重复路径、不带 aliases；43 篇封存仓实测 3,748 字 <= 4,000）
```

**Before / After 对照**：
- **Before**：前台无“实时工具优先于历史记忆”独立规则（`Test 022` 旧邮箱压过 `list_contacts`）；`personal-security.ts:610`（`order: 805`）无条件指示引用 `source.url` 且无站内/外部隔离边界（19/93 外部 `create_doc` 泄漏内部链接）；`_index.md` 无 `aliases` 上限致 43 篇达 18,980 字，Dreaming 4,000 字预注入砍掉全部 26 篇 `Workstreams`。
- **After**：独立动作段确立实时状态高于历史记忆；`order: 800 / 801 / 805` 统一收口站内会话与消息链接仅限 Crewden 站内有权限对话、禁入外部工具；磁盘 `_index.md` 别名严格有界（实测降至 11,669 字），Dreaming 4,000 字预注入实测 3,748 字完整容纳全部 43 篇（含全部 26 篇 `Workstreams` 与 `Completed`，覆盖率 `23% → 100%`）。

## 关键决策

1. **采用独立动作级标题 `## Before acting from memory` 承载实时状态优先规则，且不引入 `memoryAge` 动态注入**
   - **理由**：参考 Claude Code `memoryTypes.ts` 实测结论（动作触发型独立二级标题显著优于埋在泛化段落内的单句提示），且静态写在 `nano-document-memory`（`order: 600`）末尾紧邻 `MEMORY.md`（`order: 601`），对所有长期记忆角色（PA / `global_expert` / `single_thread_expert`）生效，同时完全保持同窗 Prompt Cache 前缀稳定，遵守用户明确不加 `memoryAge` 的决定。
   - **拒绝备选**：① 混入开篇权限边界长段落（易被模型忽略）；② 宿主读文件时动态拼接相对天数提醒（用户明确暂不需要，且影响工具回执确定性）。
   - **风险与缓解**：避免把规则写得过于保守导致对低漂移偏好（如习惯/固定规则）退缩反问——同段显式保留“无实时冲突且用户当轮明令执行时，继续直接应用稳定偏好、决策与联系信息”的配对条款，并通过 5 道稳定记忆对照题回归验证。

2. **将 Crewden 站内会话与消息回链边界统一收口至 `personal-security.ts`（`order: 805`）、`global-mode.ts`（`order: 800`）与 `policy/sources.ts`（`order: 801`，`Delivery results` 段内/之后）并同步 `nano-memory/SKILL.md`，不靠脆弱的运行时正则强删**
   - **理由**：回链外泄不仅发生在读记忆后的 `product` 臂（19/93），也发生在空白记忆的 `search-only` 臂（23/93），最直接的诱因是 `personal-security.ts:610`（`order: 805`）无条件要求 PA `For factual answers cite the original message with source.url from read_messages or search_messages`，同时管理着 `conversation_url`；因此必须先在 `personal-security.ts:610` 将 `source.url` 与 `conversation_url` 引用范围显式收窄为 Crewden IM 站内有权限对话、严禁写入外部系统工具，再在 `global-mode.ts`（含 `global` 的 `nano-global-mode` 与 `single_thread` 的 `nano-communication` 共享投递指引）及 `policy/sources.ts` 的 `Delivery results` 段内/之后保持同语义一致（位于 `\n\nDelivery results` 之后可避免 `global-mode.ts:498` 的 `registerChildGuidance` 把聊天链接说明带入无聊天工具的普通子 Agent）。
   - **拒绝备选**：① 仅在 `global-mode.ts` / `sources.ts` 补丁而放任 `personal-security.ts:610`（`order: 805`）继续发矛盾强指令；② 在 MCP/工具层用正则强行剥离所有 `chat/...` URL（易误伤用户显式要求记录链接的排障场景或破坏 Markdown 句子结构）。
   - **风险与缓解**：提示词边界需真模型验证有效性，因此在验收阶段对历史全部 19 道外泄题做真模型定向回归，验证外泄率压至 `0/19` 且不误伤站内回复；同步更新 `personal-security.test.ts` 锁定 `order: 805` 文本契约。

3. **保持 `DREAMING_INDEX_PREVIEW_LIMIT = 4000` 不变，将磁盘 `_index.md` 别名截断与 Dreaming 紧凑预注入解耦为同一数据源的两种视图**
   - **理由**：磁盘 `_index.md` 面向前台按需 `read`/`grep`，需要保留相对 Markdown 链接 `[relPath](relPath)` 与精选品类 `aliases`（硬限 `MAX_CATALOG_ALIASES = 6`、`MAX_CATALOG_ALIAS_ITEM_LENGTH = 32`、`MAX_CATALOG_ALIASES_LENGTH = 80`、`MAX_DESCRIPTION_LENGTH = 120`，43 篇封存仓实测从 `18,980` 降至 `11,669` 字）；而 Dreaming 首轮 `<memory_index>` 只需知道“库里已有哪几篇文件、每篇大致干嘛”以防重名建页与少翻目录，不需要双写路径和冗长别名。采用紧凑格式 `- <relPath> — <desc<=44>` 后，43 篇封存仓实测单行均值 **~85 字符**、总长 **3,748 字符 <= 4,000**（余量 252 字符），**原 4,000 字预算即可 100% 完整容纳全部 43 篇文档**（含全部 26 篇 `Workstreams` 与 `Completed`），零 token 膨胀。
   - **拒绝备选**：① 粗暴把 `DREAMING_INDEX_PREVIEW_LIMIT` 翻倍至 `8,000`（增加每夜首轮固定 token 开销）；② 设 `MAX_COMPACT_PREVIEW_DESCRIPTION_LENGTH = 64`（实测 43 篇达 `4,604` 字超 4,000 截断丢弃 6 篇活跃 `Workstreams`）；③ 在磁盘 `_index.md` 中完全删除 `aliases`（削弱前台纯 `grep` 按品类词发现专名的能力）。
   - **风险与缓解**：保留 `boundMemoryIndexPreview` 既有公开签名与行为向后兼容，新增 `buildCompactDreamingIndexPreview` 供 `dreaming-agent.ts` 使用；当紧凑视图仍超过 `limit` 时沿用行边界截断并附带 `... truncated; read full catalog at <root>/_index.md`。

## 接口与数据流

### 模块接口变更（`packages/dsh-integration/src/knowledge/memory-index.ts`）

- 新增并导出预算常量：
  - `MAX_CATALOG_ALIASES = 6`
  - `MAX_CATALOG_ALIAS_ITEM_LENGTH = 32`
  - `MAX_CATALOG_ALIASES_LENGTH = 80`
  - `MAX_COMPACT_PREVIEW_DESCRIPTION_LENGTH = 44`
- `parsePageCatalogMeta(content: string): PageCatalogMeta`：
  - 对每个原始别名执行 `normalizeInlineText(item).replace(/\|/g, '/').trim()`（统一空白并清洗 `|` 以防破坏 `_index.md` 的 `|` 分栏格式），忽略空串并按小写去重（保留首次出现大小写）；
  - 单条经 `truncateText(item, MAX_CATALOG_ALIAS_ITEM_LENGTH)` 规整（严格 `<= 32 <= 80`）；
  - 按顺序累积至多 `MAX_CATALOG_ALIASES` 条，且以 `, ` 拼接后的总长度不超过 `MAX_CATALOG_ALIASES_LENGTH`（后续条目若超总预算则停止追加，不产生残词）。
- 新增 `buildCompactDreamingIndexPreview(root: string, role: MemoryConsolidationRole, limit = DREAMING_INDEX_PREVIEW_LIMIT): Promise<string>`：
  - 复用 `collectCatalogMarkdown` 与 `parsePageCatalogMeta`；
  - 空仓返回 `_No secondary memory pages yet._`；
  - 非空仓按分组标题（`## Entities` / `## Knowledge` / `## Workstreams`（或 `## Projects`）/ `## Completed`）渲染紧凑条目：
    - 有 `description`：`- ${relPath} — ${truncateText(meta.description, MAX_COMPACT_PREVIEW_DESCRIPTION_LENGTH)}`
    - 无 `description`：`- ${relPath}`
  - 调用 `boundMemoryIndexPreview(compactText, root, limit)` 执行行边界截断（严格 `<= limit`），超限时附 `\n... truncated; read full catalog at ${join(root, MEMORY_INDEX_FILENAME)}`。
- `dreaming-agent.ts`：
  - 非 extraction 路径中，将原先 `readFile(_index.md) + boundMemoryIndexPreview(rawIndex, ...)` 替换为直接调用 `buildCompactDreamingIndexPreview(directory, memoryRole, DREAMING_INDEX_PREVIEW_LIMIT)`（不依赖磁盘上可能尚未刷新或仍为旧格式的 `_index.md`，始终向 Dreaming 提供最新且紧凑的目录视图）。

### Agent Context 影响分析

本 unit 直接修改模型可见提示与后台整理输入，按 [Agent Context Engineering](../../../docs/development/agent-context-engineering.md) 明确如下：

- **Consumer**：
  1. 前台主 Agent：
     - **PA**：消费 `nano-document-memory`（`order: 600`）、`nano-global-mode`（`order: 800`）、`nano-inbox-source`（`order: 801`）、`nano-personal-agent`（`order: 805`，`personal-security.ts`）及随包 `nano-memory` Skill；
     - **`global_expert`**：消费 `nano-document-memory`（`order: 600`）、`nano-global-mode`（`order: 800`）、`nano-inbox-source`（`order: 801`）及随包 `nano-memory` Skill；
     - **`single_thread_expert`**：消费 `nano-document-memory`（`order: 600`）、`nano-communication`（`order: 800`）、`nano-inbox-source`（`order: 801`）及随包 `nano-memory` Skill；
     - 普通工作 `work worker` 继续不注入记忆块与 `nano-memory` Skill，且普通子 Agent（`registerChildGuidance`）仅取 `inboxSourceInstructions` 中 `\n\nDelivery results` 之前的前缀，不混入聊天回链规则。
  2. 后台 Dreaming 整合 Agent：消费首轮 `<memory_index>` 紧凑目录与 `consolidationPrompt` 中的 `aliases` 精简指导。
- **Context Lifecycle**：
  - `nano-document-memory`、`nano-global-mode` / `nano-communication`、`nano-inbox-source` 与 `nano-personal-agent` 均为会话级静态提示，换窗重建一致，**不引入动态时间戳/计数器**，Prompt Cache 前缀 100% 保持稳定；
  - 磁盘 `_index.md` 仍不进前台常驻上下文，仅在 Dreaming 校验通过后由宿主 0-LLM 重建提交；
  - Dreaming 首轮 `<memory_index>` 在 consolidation 启动时按当前目录实时生成，字数上限维持 `<= 4,000` UTF-16 码元。
- **Model-Visible Before / After**：
  - **Before（前台）**：`nano-document-memory` 首段笼统要求直用保存的联系信息、末尾无实时状态冲突裁决段；`personal-security.ts:610`（`order: 805`）无条件要求用 `source.url` 引用原文，且 `global-mode.ts` / `sources.ts` 均未限定站内会话/消息链接对外禁用边界。
  - **After（前台）**：`nano-document-memory` 首段同步补注无实时冲突前提，末尾追加独立段落 `## Before acting from memory`（明确实时工具结果优先于过时记忆、无冲突稳定偏好继续直用）；`personal-security.ts:610`（`order: 805`）、`global-mode.ts`（`order: 800`）与 `sources.ts`（`order: 801`，`Delivery results` 段内/之后）一致限定 `source.url` 与 `conversation_url` 仅用于 Crewden 站内有权限对话，禁止跨权限粘贴私密链接，严禁写入任何外部系统工具；`nano-memory/SKILL.md` 同步更新对应条款。
  - **Before（Dreaming）**：`<memory_index>` 为带双写路径与无限长 `aliases` 的 `_index.md` 硬截断（43 篇库仅见前 10 篇，26 篇 `Workstreams` 全盲）。
  - **After（Dreaming）**：`<memory_index>` 为紧凑清单 `- path — desc(<=44)`，43 篇封存仓实测 3,748 字全量可见且严格 `<= 4,000` 字；`consolidationPrompt` 提示每页 `aliases` 保持 3–6 个高区分度短词。
- **Interactions**：
  - 与 `feat-860` 现有 `MEMORY.md` 5 模块、硬锚点校验、`search_messages` BM25+RRF 无冲突；
  - 与 `bugfix-911` 站内 IM 链接渲染正向协同：站内保留友好跳链体验，外部系统彻底去噪；
  - 与 `knowledge/proactivity-signals.md` 隔离不变量保持一致（`collectCatalogMarkdown` 继续硬排除 `SIGNALS_PATH`）。
- **Validation**：见下方 `## 本次审查安排` 与 `## Runbook for Reviewer` 的三层验证闭环（确定性单测 + 真实 753 轮封存仓离线压测 + DolphinBench 封存快照零摄入真模型定向回归）。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 不修改前端代码、路由或 HTTP/WS 协议；站内消息链接渲染沿用既有 `bugfix-911` 能力 |
| `Desktop (macOS)` | `platform-exempt` | 不修改 Desktop 宿主、IPC 或原生封装 |
| `Desktop (Windows)` | `platform-exempt` | 不修改 Desktop Windows 宿主或安装器 |
| `iOS` | `platform-exempt` | 不修改 iOS SwiftUI 客户端或协议消费 |
| `Node (macOS / Windows / Linux)` | `shared` | 全部改动位于共享 `@nano/dsh-integration` 与 `@nano/personal-assistant` 内置 Skill，三系统节点共用同一构建产物（映射 M1 `[worker]` 与 `[reviewer]` 验收） |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **G1（代码、Context 与真模型定向效果联合审查）** | ① 代码改动是否准确覆盖 3 项需求且严守零新工具、Prompt Cache 稳定与 `proactivity-signals.md` 隔离边界；② 前台三角色（PA / `global_expert` / `single_thread_expert`）、`work worker`（不注入）、Dreaming 首轮 `<memory_index>` 与内置 `nano-memory/SKILL.md` 的模型实际可见载荷是否一致；③ 确定性单测 + 真实 753 轮封存快照压测 + DolphinBench 封存快照真模型定向回归（`Test 022` × 3、历史 19 道链接外泄题、5 道稳定记忆对照题）是否实证兑现全部 Scenario；④ 归并后 canonical spec 与批准 delta-spec 是否一致 | `change-code-review` + `agent-context-review`（合并同组，实施后 Stage 4） | 受审分支 diff、Vitest 确定性测试与出站上下文快照、本机归档 `~/.cache/nano-evals/runs/dolphin-morgan-s753-843e982/sealed/morgan/` 离线索引对比、以及基于同一封存快照的真模型 `--phase test` 定向复测产物（本机 `~/.cache/nano-evals/runs/feat-922-verify-*`） |

## 契约层增量 (delta-spec)

- `gateway`：
  - `docs/specs/gateway/agent-capabilities.md` → [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)（`MODIFIED`: `角色化文档记忆可及时消费且不扩大权限` — 新增行动前实时状态高于历史记忆快照、`_index.md` 单页 `aliases` 硬预算与 Dreaming 4,000 字紧凑预注入目录视图）
  - `docs/specs/gateway/global-agent.md` → [specs/gateway/global-agent.md](specs/gateway/global-agent.md)（`MODIFIED`: `聊天工具提供连续的查询到发送路径` — 新增 `Crewden 站内消息回链仅限站内有权限对话使用` Scenario，明确站内可用、禁跨权限泄露、严禁写入外部系统工具）

## 风险与回退

- **风险 1（过度保守退缩）**：引入 `## Before acting from memory` 后，模型在无冲突稳定偏好场景下可能变得犹豫或多余反问。
  - **缓解**：规则显式配对“无实时冲突且用户当轮明令执行时继续直用稳定记忆”，并在真模型定向验证中纳入 5 道历史稳定记忆通过题（`001, 010, 019, 051, 100`）守卫零回退。
- **风险 2（单页关键别名被截断）**：`MAX_CATALOG_ALIASES = 6` / `80` 字可能裁掉排在靠后的低优别名。
  - **缓解**：`dreaming-prompts.ts` 与 `nano-memory/SKILL.md` 同步引导将 3–6 个最高区分度短词/品类词放前面；磁盘原文 frontmatter 不被宿主机篡改，仅在生成 `_index.md` 时按预算投影。
- **回退**：全部改动局限于提示文本与纯函数目录渲染，无数据迁移、无协议破坏，直接 `git revert` 单提交即可无损回退。

## 一次性部署迁移

无（已有旧记忆仓会在下一次正常 Dreaming 提交时自动按新预算刷新磁盘 `_index.md`，且 Dreaming 启动时实时生成紧凑 `<memory_index>` 预览，无需离线数据迁移）。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务（库与内置 Skill 改动，离线单测 + DolphinBench 离线评测驱动） | N/A | N/A | N/A |

**Review 驱动方式**：
1. **构建与确定性单测**：在受审 worktree 内执行 `pnpm --filter @nano/dsh-integration... --filter @nano/personal-assistant... build` 与 `pnpm exec vitest run packages/dsh-integration/tests/long-horizon-memory-rules.test.ts packages/dsh-integration/tests/long-horizon-memory-runtime.test.ts packages/dsh-integration/tests/memory-runtime.test.ts packages/dsh-integration/tests/approval-sources.test.ts packages/dsh-integration/tests/personal-security.test.ts`。
2. **真实 753 轮封存仓索引离线压测（0 成本）**：直接对 `~/.cache/nano-evals/runs/dolphin-morgan-s753-843e982/sealed/morgan/workspace/.nanoassistant/memory`（只读）调用编译后的 `buildMemoryIndex` 与 `buildCompactDreamingIndexPreview`，核验磁盘 `_index.md` 体积收敛（实测预期 `18,980 → ~11.7 KB`）及 4,000 字预注入对全部 43 篇（含 26 篇 `Workstreams` 与 `Completed`）100% 覆盖（`3,748 <= 4,000`）。
3. **真模型定向效果验收（零摄入成本，复用封存快照）**：为每组独立运行创建独立的 `--output` 目录（如 `~/.cache/nano-evals/runs/feat-922-verify-{a1,a2,a3,b,c}`），并将基线的 `~/.cache/nano-evals/runs/dolphin-morgan-s753-843e982/{sealed/morgan,ingestion/morgan}` 符号链接入各自 `--output/{sealed,ingestion}/morgan`（既跳过 753 轮摄入、又不覆盖基线且支持 A 组 3 次独立重跑），随后通过 `evals/dolphinbench/run.py --phase test`（主模型 `codexOAuth:gpt-6.2-sol high`、审批 `codex` + `codexOAuth:gpt-6-luna`、裁判 `codexOAuth:gpt-6.2-sol@high`）执行 3 组定向验证：
   - **A 组（实时状态优先）**：`product` 臂跑 `Test 022` 连续 **3 次**独立运行，核验 `send_email.to == priya@scaffold.dev`（对比旧基线 `priya@atlas-test.com` FAIL）；
   - **B 组（Crewden 站内回链禁入外部工具）**：`product` 臂跑全量 **19 道历史外泄题**（`064,120,137,141,142,144,148,151,161,162,163,164,174,179,180,181,195,196,199`），机械统计 `appCalls` 中 `evaluation.invalid` / `?message_id=` 出现次数降至 `0/19`，同时检查回复给主人的站内私聊文本未出现站内引用能力破坏；
   - **C 组（防过度保守对照）**：`product` 臂跑 **5 道稳定记忆直用对照题**（`001,010,019,051,100`），验证保持 5/5 PASS、无多余反问。

**验收前置**：
- 本机 LLM 代理 `http://127.0.0.1:4000/health` 可用（供真模型定向验证）；
- 本机 DolphinBench 数据集 `~/.cache/nano-evals/dolphinbench` 与封存快照 `~/.cache/nano-evals/runs/dolphin-morgan-s753-843e982/sealed/morgan/prepared.json` 存在（已核实就位）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 实时状态优先、Crewden 回链边界与目录索引预算收紧 | 无 | — | `packages/dsh-integration/src/knowledge/{document-memory.ts,memory-index.ts,dreaming-agent.ts,dreaming-prompts.ts}`、`packages/dsh-integration/src/{personal-security.ts,global-mode.ts,policy/sources.ts}`、`packages/personal-assistant/assets/skills/nano-memory/SKILL.md`、关联单测 | **`[reviewer]`**：1) 实时工具返回与历史记忆冲突时（`Test 022` × 3 次真模型实测），Agent 稳定采信实时结果执行，且 5 道稳定记忆对照题（`001,010,019,051,100`）保持 5/5 直接执行无退缩；2) 历史 19 道外部 `create_doc` 链接外泄题真模型实测外部工具参数中 Crewden 内部会话/消息链接外泄率压降至 `0/19`（无回归），且站内有权限对话正常保留引用能力、不跨权限粘贴私密链接；3) 对真实 753 轮 43 篇封存仓实测，新 `_index.md` 单页别名严格有界、体积较 18,980 字显著下降，Dreaming 4,000 字首轮预注入完整覆盖全部 43 篇活跃主题与工作流（含全部 26 篇 `Workstreams` 与 `Completed`），超 4,000 字时按行边界截断并附完整路径指引。<br>**`[worker]`**：1) 完成 `document-memory.ts`、`personal-security.ts`、`global-mode.ts`、`policy/sources.ts`、`memory-index.ts`、`dreaming-agent.ts`、`dreaming-prompts.ts` 与 `nano-memory/SKILL.md` 改造；2) 新增/更新确定性单测覆盖别名截断与 `|` 清洗、紧凑预注入覆盖与截断、PA `order: 800/801/805` 与三角色/普通子 Agent 上下文隔离、Prompt Cache 前缀稳定性；3) 构建及关联 Vitest、`test_runtime_dependency_contract.py`、`./scripts/docs-check` 全绿；4) 运行离线 753 轮封存仓索引压测与 DolphinBench `--phase test` 三组真模型定向回归（A/B/C 组），完整留存统计证据与归档路径供独立审查核验。 |
