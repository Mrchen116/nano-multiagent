# feat-860: 长期记忆架构与 IM 原文检索升级 — 技术方案

> 对齐: [spec.md](spec.md) v1；实验证据与业界对比追溯见 [eval-and-decision-analysis.md](input/eval-and-decision-analysis.md)

## Changelog

- 2026-12-04（用户确认变更）：移除 `searchMessages` 的 `mode: 'literal' | 'lexical'` 分流，人类客户端 `GET /im/v1/messages/search`（`apps/im-server/src/messaging.ts`）与 Agent `search_messages` 共享同一套中英双语 FTS5 词法索引与精确子串兜底，并按词法命中定位人类搜索摘要窗口；HTTP 契约、`sort='recent'` 与 keyset 游标保持完全兼容，Web / Desktop / iOS 无需改客户端即统一获得双语分词搜索。

## 现状分析

### 涉及范围

- **M1（IM 原文词法检索升级）**：
  - `apps/im-server/src/schema.sql`、`apps/im-server/src/db.ts`：消息表 `messages` 与卡片搜索表 `message_interactive` 的建表与迁移；新增纯词法 `messages_fts` 虚表、`messages_fts_meta` 版本表、`DELETE` 清理触发器与启动幂等回填逻辑。
  - `apps/im-server/src/message-search.ts`（新增纯 TS 分词/片段提取模块 `apps/im-server/src/lexical-search.ts`）：替换原 62 行 `instr(lower(content), lower(?))` 子串扫描，统一为 Agent 端 `work.ts`（`action="search"`）与客户端 `messaging.ts`（`GET /im/v1/messages/search`，`sort="recent"`）提供 SQLite FTS5 + BM25 + 中英双语预分词 + `alternates` RRF 融合 + 温和近因加权 + 团队平权与 `system` 降权，并保留邮箱/URL/单汉字精确子串兜底与 `memoryRange` 截点过滤；`messaging.ts` 同步复用词法高亮词元定位客户端摘要窗口。
  - `apps/im-server/src/message-records.ts`、`apps/im-server/src/interactions.ts`、`apps/im-server/src/server.ts`、`apps/im-server/src/worker-permission-cards.ts`、`apps/im-server/src/collaboration.ts`、`apps/im-server/src/task-context-access.ts`、`apps/im-server/src/conversation-actions.ts`（L120 外部消息终态更新与 L344 会话分支批量复制）：全部 `messages.content` / `message_interactive.search_text` 写/改落点，统一接入 `syncMessageFts` 保持 `messages_fts` 同步。
  - `apps/im-server/src/work.ts`：`/im/v1/work` 的 `action="search"` 请求校验（新增可选 `alternates` 及互斥/上限检查）、分页游标快照升级至 `version: 3` 并严格向后兼容既有 v1/v2 快照，以及搜索结果片段投影（围绕命中位置截取 `<= 1,200` 字符并标注 `snippet_truncated: true` 与内部 wire `complete_message: false`，不改变 `action="read"` 全文语义）。
  - `packages/product-contracts/src/runtime-product-call.ts`：在 stdio RPC 契约 `productCalls.search_messages` 入参中补齐可选 `alternates` 字段声明。
  - `packages/dsh-integration/src/global-mode.ts`：`search_messages` 工具 schema 与描述（新增可选 `alternates` 参数及精简片段说明）。
  - `packages/dsh-integration/src/policy/retained-instructions.ts`：适配 `search_messages` 截断片段（`snippet_truncated: true`），不将其误判为完整人类指令写入 `messages` / `units`，也不将其误判为畸形分页分片触发 `instructions_incomplete`。
- **M2（长期记忆架构、索引、防丢护栏、前台校准与 Dreaming 频次）**：
  - `packages/product-contracts/src/knowledge.ts`：`DEFAULT_DREAMING_SCHEDULE.minSourceTokens` 默认值由 `600` 调整至 `2000`。
  - `packages/dsh-integration/src/knowledge/memory-documents.ts`（新增模块如 `memory-index.ts`、`memory-anchors.ts`）：更新三类角色 `MemoryDocuments.open()` 初始 `MEMORY.md` 种子模板（移除旧 `## Topics`）、`open()` 只读/容错保护的 `_index.md` 懒补建、目录与页面结构校验（`workstreams/completed/` 与 `projects/completed/` 适用 32K 上限）、硬锚点/引用全仓存活 Git diff 护栏、`MEMORY.md` 5 模块与动态区 `<= 2,500` 码元硬校验、更新 L381 报错文案、以及宿主机 0-LLM `_index.md` 生成与提交管理（校验阶段豁免 `_index.md` 防死锁）。
  - `packages/dsh-integration/src/knowledge/dreaming-agent.ts`、`packages/dsh-integration/src/knowledge/dreaming.ts`：Dreaming 首轮预注入有界上限（`<= 4,000` 码元）的 `_index.md` 概览、禁止 Dreaming 直接 `write/edit` `_index.md`、将 `start.head` 传入 `consolidationIssues()`、校验通过后由宿主机确定性刷新并提交 `_index.md`（宿主基础设施错误不退回模型修禁写文件）、更新 `isInitialSeedMemory()` 排除 `_index.md` 并兼容新旧种子文案、更新修复反馈文案。
  - `packages/dsh-integration/src/knowledge/dreaming-prompts.ts`：`timeline/daily/` 弹性内容准则与剥离主题溢出、活跃目录内按子主题拆页、`workstreams/completed/` 与 `projects/completed/` 完结归档、局部增量编辑、5 模块 `MEMORY.md` 与规则 Scope 并列、温和克制的首页更新引导。
  - `packages/dsh-integration/src/knowledge/document-memory.ts`：校准前台记忆授权边界开场白（3A）、收窄 L176 避免与 3B 冲突、按三态角色（`personal` / `global_expert` / `single_thread_expert`）分叉输出极简能力地图 + 2 句自主判断原则（3B）。
  - 随包内置 Skill 同步：`packages/personal-assistant/assets/skills/nano-memory/SKILL.md` 及 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md`）**：PA / Channels / IM 均不 import DSH；`packages/dsh-integration` 仅通过公开 exports 接入 DSH；节点与 DSH 使用 stdio 通信，不新增内核 HTTP 服务；严禁跨包相对路径绕过边界。
- **零重依赖约束（`spec.md` 非目标）**：不引入向量检索 / Embedding、外部向量数据库或 C/C++ 原生 SQLite 扩展（跨 macOS / Windows / Linux 零编译依赖）。
- **零新工具与保 Prompt Cache 约束（`spec.md` 非目标）**：本次不新增 `search_memory` 专用记忆工具；`_index.md` 不拼入前台日常常驻上下文；不修改前台现有同窗 `MEMORY.md` 快照复用策略。
- **模型侧完整态投影不变量**：`packages/personal-assistant/src/tool-references.ts`（L680）按 canonical `docs/specs/gateway/global-agent.md`（L401）剥离冗余 `complete_message`，完整消息不输出 `complete_message` 字段，截断片段通过 `snippet_truncated: true` 辨认。
- **既有记忆仓安全不变量**：`knowledge/proactivity-signals.md` 严禁进入前台常驻、前台文件读取/检索结果或 `_index.md`；`MEMORY.md` 总上限 `8,000` 码元及全局主体 `## 主动性与介入偏好 <= 2,000` 码元四档 H3 校验保持不变；`memoryRange`（`memory_after` / `memory_cutoff`）在 Dreaming 通过 `conversations` 回查 IM 时仍先于排序和分页严格过滤。

### 可复用能力

- **`node:sqlite` 内置 FTS5 与 `porter unicode61`**（**用**）：已在当前运行环境实测通过（`CREATE VIRTUAL TABLE ... USING fts5(..., tokenize='porter unicode61')` 与 `bm25()` 原生可用），无需引入 `better-sqlite3` 或 C 扩展。
- **`packages/personal-assistant/src/tool-references.ts` 参数与结果投影**（**用**）：`resolveArguments` 与 `projectMessageRecord` 浅拷贝透传 `alternates` 与 `snippet_truncated`；L680 继续剥离 wire 层 `complete_message` 且对 `part_key='0', total_parts=1` 不附加假 `partial` 对象，与 `snippet_truncated: true` 天然兼容。
- **`apps/im-server/src/work.ts` 既有 `read_messages` 与游标快照表 `agent_work_query_snapshots`**（**用 + 改**）：`read_messages` 已具备 `message_id` / `around_message_id` 全文与上下文读取能力，本次不动其全文语义；`work.ts` 仅扩展 `action="search"` 的 `alternates`（快照升至 `version: 3` 并兼容 v1/v2）与片段截断投影。
- **`packages/dsh-integration/src/knowledge/dreaming.ts` 既有低量延后豁免快通道**（**用 + 微调**）：L564–604 已完整实现 `maxDeferDays`、`hasHumanTaskSignal`、`pendingMaterial`、`isInitialSeedMemory` 与 `check` 绕过逻辑，本次将 `DEFAULT_DREAMING_SCHEDULE.minSourceTokens` 调至 `2000`，并微调 `isInitialSeedMemory()` 兼容新种子与忽略 `_index.md`。
- **`packages/dsh-integration/src/knowledge/memory-documents.ts` 既有递归目录扫描、Markdown AST 链接校验与 Git 版本观察**（**改**）：底层 `collectMarkdown` 已支持任意层级子目录，复用并扩展其 `consolidationIssues`、`repositoryIssues` 与 `observeBatch` 钩子。

### 相关历史

- `feat-676-role-memory-dreaming`：确立 Markdown + Git 角色化文档记忆仓与 `timeline/daily/`（参考 Instinct 逆向）；原设计预留过 `archive/`，但落地白名单未开放。
- `feat-822-memory-capacity-and-gating`：引入 `MEMORY.md` 8K / 主动性 2K / 主题页 16K / 历史页 32K 硬护栏与 `minSourceTokens: 600` 默认门控，并将主题页超限历史指向 `timeline/daily/`；本次直接修正其在 `morgan-v1-s1-753` 暴露的副作用。
- `bugfix-834` / `feat-845`：近期仅调整短消息 ID 解析与过滤 pinned worker，不影响本 unit 核心设计边界。

## 架构总览

本方案分为两个耦合极低、依次咬合的层次：**M1 在 `apps/im-server` 夯实零向量 IM 原文词法检索底座**，**M2 在 `packages/dsh-integration` 重构长期记忆组织、宿主机不变量、按需索引与前台/后台提示词**。

```mermaid
flowchart LR
  subgraph M1["M1: IM 原文词法检索底座 (apps/im-server + product-contracts + dsh-integration)"]
    Write["消息/分支/交互卡片写入路径"] --> Sync["MessageSearchIndex\n(纯 TS 中英 Bigram 预分词)"]
    Sync --> FTS["SQLite messages_fts\n(FTS5 porter unicode61)"]
    Client["messaging.ts GET /im/v1/messages/search\n(sort=recent + 词法居中摘要)"] --> Search
    SearchTool["search_messages\n(query / alternates / keywords)"] --> Work["work.ts action=search (v3 cursor)"]
    Work --> Search["message-search.ts\n(FTS5 AND+BM25 + 子串兜底 + RRF\n+ 近因加权 + system 降权)"]
    FTS --> Search
    Search --> Snippet["Snippet 窗口裁剪 (<=1200 字)\nwire: complete_message=false + snippet_truncated=true\nmodel: 省略 complete_message, 保留 snippet_truncated"]
    Snippet --> Retained["retained-instructions.ts\n(预览不入完整指令缓存)"]
    ReadTool["read_messages\n(message_id / around)"] --> Work
  end

  subgraph M2["M2: 长期记忆与 Dreaming 架构 (dsh-integration + product-contracts + skills)"]
    Gate["dreaming.ts\n(minSourceTokens=2000 + 既有快通道)"] --> Dream["dreaming-agent.ts\n(预注入 <=4000字 _index.md)"]
    Dream --> Repo["正式记忆仓 (.nanoassistant/memory/)"]
    Repo --> Guard["memory-documents.ts 宿主机校验\n• 豁免 _index.md 防死锁\n• 5 模块 MEMORY.md + 动态区<=2500\n• 硬锚点/引用全仓存活 Diff 校验\n• 活跃子主题拆页 & completed/"]
    Guard -->|通过后 0-LLM 生成并提交| Index["_index.md\n(按需磁盘目录, 不进常驻)"]
    Repo --> FG["document-memory.ts + nano-memory\n• 常驻仅 MEMORY.md\n• 3A 精准授权边界\n• 3B 三态角色地图 + 2 句原则"]
    Index -.按需 read.-> FG
    Snippet -.需要原文时.-> FG
  end
```

- **Before**：`search_messages` 全表 `instr` 子串扫描并吐整条 24KB 正文；`timeline/daily/` 兼任 16K 主题页垃圾桶占库 68.9%；主题页撞墙无拆页指引且无防误删护栏；无 `_index.md` 产生孤岛；`MEMORY.md` 6K 大杂烩 `## Topics` 挤走低频习惯；前台笼统 `not user authorization` 致执行瘫痪；`minSourceTokens=600` 致 36.5% 算力耗于 Dreaming。
- **After**：`search_messages` 与人类客户端 `GET /im/v1/messages/search` 统一具备纯 TS 双语分词 + FTS5 索引与精确子串兜底（Agent 侧叠加 BM25 + 可选 `alternates` RRF + 1,200 字片段预览 + 团队平权）；`timeline/daily/` 回归弹性日摘要与跨渠道全景；活跃大主题就地拆子页、仅结项事项进 `workstreams/completed/`（专家 `projects/completed/`）；宿主机 diff 守住硬锚点并 0-LLM 维护按需 `_index.md`；`MEMORY.md` 5 模块 + 动态区 2,500 硬配额保住稳定偏好；前台按三态角色输出精准授权边界与极简地图；`minSourceTokens=2000` + 有界预注入 `_index.md` 降本减噪。

## 关键决策

1. **决策 1（M1 分词、索引与搜索统一）：使用 SQLite `messages_fts`（`porter unicode61`）+ 纯 TS 中英双语预分词 + 启动幂等回填，Agent `search_messages` 与人类客户端 `GET /im/v1/messages/search` 共享同一套双语词法检索引擎**
   - **理由**：`node:sqlite` 原生支持 FTS5 与 `porter unicode61`；读写共用纯 TS 分词器（NFKC + 小写 + 中英边界插空格 + 连续汉字 2-gram）零编译依赖解决英文词干、连字符与 2 字中文高频词；客户端 `messaging.ts`（`GET /im/v1/messages/search`）继续保持 `sort: 'recent'`、keyset 游标与 HTTP 响应结构不变，Web / Desktop / iOS 零客户端改动即可共享双语分词搜索与按词法命中居中的摘要。
   - **拒绝备选**：① 向量 Embedding（非目标，资源重）；② C 分词扩展 `libfts5_cjk.so`（破坏三端部署简单性）；③ 通过 `mode: 'literal'` 长期将人类搜索框留在旧 `instr` 全表子串扫描。
   - **风险与缓解**：覆盖包括 `conversation-actions.ts`（L120/L344）在内的全部 `messages` / `message_interactive` 写/改落点同步 `messages_fts`，`DELETE` 由 SQL 触发器清理，启动按版本号与 `NOT EXISTS` 幂等回填。

2. **决策 2（M1 召回融合、兜底与排序）：单查询表达内词元 `AND` 匹配，主查询 `query` + 可选 `alternates`（≤6）走多路独立 FTS5 BM25 + RRF（`k=60`），保留精确子串兜底、无词过滤直出与温和近因加权，团队真人/Agent 平权仅降权 `system`**
   - **理由**：单条表达式内部 token 间采用 FTS5 `AND` 保证多词短语精度（如 `Old card content`、`rate-limit`），仅不同 `alternates` / 不同 `keywords` 间独立召回并用 RRF 融合；含邮箱/URL/单字等特殊串自动叠加精确 `instr` 兜底；无查询词（`terms.length === 0`，仅按 `participant_id` / `after` / `before` 过滤）时跳过 FTS 直接按 `tier ASC, created_at DESC, id DESC` 返回；相关性乘以温和近因 `1 + 0.15 / (1 + ageDays / 30)`；`user` 与 `agent` 同属 `tier 0` 平权，仅 `system` 排 `tier 1`。
   - **拒绝备选**：① 新增复杂软时间参数如 `near_date`（保持工具极简）；② 压低 `agent` 发言权重（违背团队平权）。

3. **决策 3（M1 片段窗口与 wire/模型层协议分层）：仅 `action="search"` 返回围绕命中截取的 Snippet（≤1,200 字符），IM wire 层标 `complete_message: false` + `snippet_truncated: true`，模型可见层由 `tool-references.ts` 按 canonical L401 继续省略 `complete_message` 并透出 `snippet_truncated: true`，`retained-instructions.ts` 显式识别预览不入完整指令缓存**
   - **理由**：在 `24,000` 字符页预算下每条封顶 `1,200` 字符即可单页装下 15–20 条不同命中；严格遵守 canonical `docs/specs/gateway/global-agent.md` L401（“完整内容无需重复的完整状态标记”）与 `tool-references.test.ts` 既定契约，避免向模型暴露冗余 `complete_message` 或伪造 `partial` 分页对象；同时修复 `retained-instructions.ts` L67，防止被截断的搜索片段被误缓存为完整人类指令或误触发 `instructions_incomplete`。
   - **拒绝备选**：① 改动 `tool-references.ts` 强行保留 `complete_message`（破坏 canonical L401 与既有单测）；② 改动 `action="read"` 全文协议。

4. **决策 4（M2 拆页与完结归档）：不新增顶级 `archive/`，活跃有效内容过大就地按子主题拆页，仅结项事项移入 `workstreams/completed/`（专家 `projects/completed/`）**
   - **理由**：只有工作流/项目具有明确“在途 → 结项”生命周期；`entities/` 与 `knowledge/` 原地维护（人员状态原地更新，被推翻决定原地标 `superseded`）避免跨一级目录搬迁断链与误归档。一级目录白名单不变，`workstreams/completed/**` 与 `projects/completed/**` 适用 `32,000` 码元宽松上限并在 `_index.md` 单列。
   - **拒绝备选**：① 顶级 `archive/`；② 仅靠 frontmatter `status: completed` 不移文件；③ 独立原子事实抽取库。

5. **决策 5（M2 硬锚点全仓存活校验）：在 `consolidationIssues(beforeVersions, initialDirtyPaths, startHead)` 中对本批触及的既有活跃主题页执行确定性硬锚点全仓存活检查**
   - **理由**：从 `startHead` 提取本批被改/被删既有活跃主题页中的两类高信噪比硬锚点（邮箱地址与显式消息证据指针）；只要该锚点仍在**当前记忆仓任一现存合法主题页或 `completed/` 页**（排除 `timeline/`、`work-history/`、`proactivity-signals.md`、`_index.md`、`MEMORY.md`）中保留即放行——既防静默误删，又彻底消除“把重复事实从项目页去重回未触及的既有 `entities/` 规范页”时的误报；若全仓均消失，仅当最新提交说明或变更正文含明确撤回/纠偏/遗忘说明时放行，否则打回修复（最多 3 次）。
   - **拒绝备选**：仅检查本批触及页（会误拦合法跨页去重）。

6. **决策 6（M2 按需 `_index.md` 生命周期与防死锁设计）：宿主机在 Dreaming 校验通过后 0-LLM 确定性生成并提交 `_index.md`，校验阶段豁免 `_index.md` 彻底杜绝删/移页死锁，Dreaming 预注入施加 `<= 4,000` 码元硬上限，前台 `open()` 仅在非只读干净仓 fail-soft 懒补建**
   - **理由**：彻底消灭 `entities/jordan.md` 类孤岛且不进前台常驻上下文（保 Prompt Cache）。为防止 `completed/` 搬迁/重命名/删页导致旧 `_index.md` 触发断链死锁回滚，明确：① 校验前宿主机忽略/重置工作区中对 `_index.md` 的任何意外改动，`repositoryIssues()` 与 `consolidationIssues()` 均跳过 `_index.md`；② Dreaming 通过全部校验后再调用 `syncMemoryIndex(library)` 确定性重建并提交 `_index.md`（若 `syncMemoryIndex` 自身发生 I/O 或 Git 故障，作为宿主基础设施错误直接中止且不推进进度，绝不发回模型修禁写文件）；③ Dreaming 首轮预注入 `_index.md` 施加 `<= 4,000` 码元硬截断上限（缺文件时内存即时生成），不挤爆固定输入预算；④ `MemoryDocuments.open()` 仅在 `fs.sandboxMode !== 'read-only'`、`.git` 可用且仓干净时 fail-soft 懒补建，绝不阻塞前台只读热路径。

7. **决策 7（M2 `MEMORY.md` 5 模块、初始种子与动态区 `2,500` 码元硬配额）：单文件 `MEMORY.md`（≤8K）按 5 模块组织，同步更新初始种子与 `isInitialSeedMemory()`，明晰硬校验与软引导边界**
   - **理由**：沿用 `feat-822` 对主动性专区 `<= 2,000` 的成功分区硬预算模式。硬校验严格限定为 4 项：① 总长 `<= 8,000`；② 全局主体唯一 `## 主动性与介入偏好 <= 2,000`（4 个标准 H3 桶）；③ 本批新建/修改的 `MEMORY.md` 若含动态事项区（PA：`## 当前重点事项`/`## Current Focus`/`## Active Workstreams`；专家：`## 当前项目焦点`/`## Current Project Focus`/`## Active Projects`），严格 `<= 2,500` 码元；④ 本批新建/修改的 `MEMORY.md` 不再使用旧笼统标题 `## Topics`（存量未触及旧 `MEMORY.md` 不触发空整合）。其余稳定/导航模块允许无内容省略并支持中英文标题（软引导不硬拦）。同步将 `MemoryDocuments.open()` 三类角色初始种子替换为新模块种子（无 `## Topics`），同步更新 `memory-documents.ts` L381 报错文案，并更新 `dreaming.ts` `isInitialSeedMemory()` 排除 `_index.md` 且同时识别新旧初始种子标记。

8. **决策 8（Milestone 拆分为 M1 + M2）：按包边界与验证层次拆为 2 个串联里程碑**
   - **理由**：M1 聚焦 IM 原文词法检索底座（`apps/im-server` + `runtime-product-call.ts` + `global-mode.ts` + `retained-instructions.ts`），可独立全绿验证；M2 聚焦长期记忆架构、索引、防丢护栏与前后台提示/Skill（`packages/product-contracts/src/knowledge.ts` + `packages/dsh-integration/src/knowledge/` + 内置 Skills），依赖 M1 提供的升级后 `search_messages`。

## 接口与数据流

### M1：IM 消息词法检索接口与索引数据流

1. **SQLite 索引表与同步契约（`apps/im-server/src/schema.sql`、`db.ts`、`lexical-search.ts`）**：
   ```sql
   CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
     message_id UNINDEXED,
     content_tokens,
     interactive_tokens,
     tokenize = 'porter unicode61'
   );
   CREATE TABLE IF NOT EXISTS messages_fts_meta (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );
   CREATE TRIGGER IF NOT EXISTS trg_messages_fts_delete
   AFTER DELETE ON messages
   BEGIN
     DELETE FROM messages_fts WHERE message_id = OLD.id;
   END;
   ```
   - `messages_fts_meta` 记录 `tokenizer_version = 'v1'`；数据库初始化迁移时若版本号不匹配则清空重建，否则对 `NOT EXISTS` 缺失行执行幂等回填。
   - `syncMessageFts(db, messageId)`（支持批量 `syncMessagesFts(db, messageIds)` 给会话分支使用）：查询该消息的 `content` 与 `message_interactive.search_text`，经 `tokenizeSearchText` 生成 `content_tokens` / `interactive_tokens` 后原子替换 `messages_fts` 中对应行；接入全部写/改落点：`message-records.ts`、`interactions.ts`、`server.ts`（L522）、`worker-permission-cards.ts`（L99）、`task-context-access.ts`（L149）、`conversation-actions.ts`（L120 外部终态更新 & L344 分支复制）；删除由 `trg_messages_fts_delete` 自动兜底（覆盖 `message-records.ts` 与 `collaboration.ts` L249/L251 等所有 `DELETE FROM messages`）。
   - **纯 TS 预分词器 `tokenizeSearchText(text: string): string`**：`NFKC` → `toLowerCase()` → 汉字与拉丁/数字/下划线边界插空格 → 按 `[^\p{L}\p{N}_]+` 切分基础 token → 对长度 ≥2 的连续汉字串追加相邻 2-gram（`c[i] + c[i+1]`）。
   - **单查询表达式与精确兜底规则**：
     - 单条查询表达式分词后的多个 token 在 FTS5 `MATCH` 中采用 **`AND`** 语义（逐 token 双引号转义并剥离控制符），保证短语/多词精确度；仅不同 `alternates` 之间或不同 `keywords` 之间各自独立检索再经 RRF 融合；
     - 当原查询含邮箱 `@`、URL `://`/`/`、精确特殊符号、单汉字或 FTS 分词为空时，同步/回退执行 `instr(lower(m.content), lower(?)) > 0 OR instr(lower(i.search_text), lower(?)) > 0` 精确兜底；
     - 当 `terms.length === 0`（无查询词、仅按 `participant_id` / `after` / `before` 过滤）时，跳过 FTS 直接按 `tier ASC, julianday(created_at) DESC, id DESC` 返回，片段从正文开头截取 `<= 1,200` 字符。
   - **统一客户端与 Agent 搜索入口**：`searchMessages(db, options)` 在 `action === 'search'` 时统一走 `searchMessagesLexical`。`apps/im-server/src/messaging.ts`（`GET /im/v1/messages/search`）继续以 `sort: 'recent'`、keyset 游标与原有 HTTP 字段返回结果，并用 `analyzeLexicalQuery(term).highlightTerms` 居中定位摘要窗口（兼容多词分词与 `interactive_search_text`）；`apps/im-server/src/work.ts` 的 `action === 'read'` 继续走时间线直查。

2. **工具、RPC 契约与 `/im/v1/work` 协议增量**：
   - `packages/dsh-integration/src/global-mode.ts` & `packages/product-contracts/src/runtime-product-call.ts`：
     - `search_messages` 新增可选 `alternates?: string[]`（最多 6 条非空同义或跨语种表达，仅可与 `query` 搭配）。
   - `apps/im-server/src/work.ts` 校验与游标兼容：
     - 当 `p.alternates !== undefined` 时，若 `p.action !== 'search'`、缺少非空 `p.query`、`p.keywords !== undefined`、`p.around_message_id` 存在、`!Array.isArray(p.alternates)`、任一项非字符串或去空白后为空、或去重后超过 6 项，均返回 `400 invalid_arguments`；
     - 快照版本升至 `version: 3`（`v3Identity` 在 `v2Identity` 基础上新增 `alternates: alternates ?? null`）；续页校验按 `snapshot.version` 分流：v1 比对 `identity`（禁止传 `keywords`/`sort`/`sender_source_id`/`around_message_id`/`alternates`），v2 比对 `v2Identity`（禁止传 `alternates`），v3 比对 `v3Identity`，100% 向后兼容存量运行中游标。
   - **排序、融合与片段投影（`action === 'search'`）**：
     - 权限、`targets`、`threadRoot`、`after`/`before`、`participant_id`/`sender_source_id` 与 `memoryRange` 全部先于排序生效；
     - `sort === 'relevance'` 时，每路查询（主 `query` + 各 `alternates`，或各 `keywords`）独立取 `bm25(messages_fts, 0.0, 1.0, 0.8)`（取负为正）及字面兜底得分，按 `rrf = sum(1 / (60 + rank_i))` 融合并乘以温和近因 `1 + 0.15 / (1 + ageDays / 30)`；最终按 `tier ASC`（`sender_type === 'system' ? 1 : 0`，`user` 与 `agent` 同为 `0`）、`score DESC`、`created_at DESC`、`id DESC` 排序；
     - 响应投影（仅 `action === 'search'`）：`m.content.length > 1200` 时调用 `extractSnippetWindow(m.content, matchTerms, 1200)`（无词时取开头 1,200 字符），裁剪处补 `…`，wire 层返回 `snippet_truncated: true`、`complete_message: false`；未截断且单片时 wire 层返回 `complete_message: true`（不附 `snippet_truncated`）；经 `tool-references.ts` L680 投影到模型侧时按 canonical L401 省略 `complete_message`、保留 `snippet_truncated: true`（不构造伪 `partial`）；`action === 'read'` 全文 24,000 字符分片语义完全不变。
   - **`packages/dsh-integration/src/policy/retained-instructions.ts` 适配**：
     - 对 `message.snippet_truncated === true` 的搜索命中：视为有意裁剪的预览，**不写入 `messages` 完整消息缓存，不作为完整 `unit` 入队，且不置 `incomplete = true`**（保持既有对真实分页 `partial` / 缺失分片的严格检查不变）。

```mermaid
sequenceDiagram
  participant Agent as Global/PA Agent
  participant Ref as tool-references.ts & retained-instructions.ts
  participant Work as im-server/work.ts
  participant Search as message-search.ts
  participant FTS as SQLite messages_fts

  Agent->>Work: search_messages(query, alternates?, after?, before?, participant_id?)
  Work->>Work: 校验权限/target/alternates/memoryRange/v1-v3 cursor
  Work->>Search: searchMessages(db, { action: 'search', ... })
  loop 主查询 + 每个 alternate（单表达内 AND）
    Search->>FTS: tokenizeSearchText → FTS5 MATCH + bm25()
    Note right of Search: 含邮箱/URL/单字等特殊串时叠加 instr 子串兜底
  end
  Search->>Search: RRF(k=60) 融合 + 温和近因加权 + tier(system=1, user/agent=0)
  Search-->>Work: 有序命中消息 ID 列表
  Work->>Work: extractSnippetWindow(<=1200 chars) + 24KB 页预算
  Work-->>Ref: wire: snippet_truncated=true, complete_message=false (截断时)
  Ref->>Ref: 剥离 complete_message, 保留 snippet_truncated; 预览不入完整指令缓存
  Ref-->>Agent: { messages: [...snippet, snippet_truncated?], next_cursor }
  opt 需要某条完整正文或前后文
    Agent->>Work: read_messages(message_id / around_message_id)
    Work-->>Agent: 完整正文与上下文
  end
```

### M2：记忆仓校验、`_index.md` 生成与 Dreaming 数据流

1. **宿主机目录索引生成与防死锁契约（`packages/dsh-integration/src/knowledge/memory-index.ts`、`memory-documents.ts`、`dreaming-agent.ts`）**：
   - `buildMemoryIndex(root: string, role: MemoryConsolidationRole): Promise<string>`：
     - 递归扫描合法活跃一级目录（PA：`entities`、`knowledge`、`workstreams`；专家：`entities`、`knowledge`、`projects`），**严格排除** `knowledge/proactivity-signals.md`、`timeline/**`、`work-history/**`、`MEMORY.md`、`_index.md`；
     - 将 `workstreams/completed/**`（专家 `projects/completed/**`）单独归入 `## Completed` 分组，其余按一级目录分组、相对路径字典序排列；
     - 解析每页前 30 行可选 YAML frontmatter（`id` / `type` / `aliases` / `description`），无 `description` 时回退取首 `# H1` 或首行非空文本（≤120 字）；每页渲染单行（如 ``- [entities/jordan.md](entities/jordan.md) | aliases: ... | 简介``）；头部附自动生成注释。
   - **校验顺序与防死锁闭环**：
     - `dreaming-agent.ts` 的 `tools/pre-execute` 拒绝 Dreaming 对 `_index.md` 调用 `write`/`edit`；
     - Dreaming 结束后，宿主机在执行校验前先忽略/清理工作区中对 `_index.md` 的任何意外未提交改动（已跟踪则 `checkout` 恢复，未跟踪则清理）；
     - `repositoryIssues()` 与 `consolidationIssues()` 均显式跳过 `_index.md`（不检其脏态、不检其容量、不检其旧相对链接），确保 `completed/` 搬迁、拆页重命名或删页绝不因旧 `_index.md` 死锁回滚；
     - 全部校验通过后，宿主机调用 `syncMemoryIndex(library)` 确定性重建 `_index.md`，若内容变化则原子写入并执行宿主机单文件提交（`chore(memory): refresh _index.md`），随后再调用 `observeBatch` 记录成功并推进进度；若 `syncMemoryIndex` 自身发生 I/O 或 Git 故障，直接作为宿主基础设施错误抛错中止（不推进进度、不发回模型修禁写文件）。
   - **有界预注入与 `open()` fail-soft 懒补建**：
     - `dreaming-agent.ts` 在 `navigation()` 中预注入 `_index.md` 概览，施加硬上限 **`<= 4,000` UTF-16 码元**（超限时按行边界截断并附提示 `... truncated; read full catalog at <root>/_index.md`）；若磁盘尚无 `_index.md`，在内存中即时调用 `buildMemoryIndex()` 生成有界预览，不抛 `ENOENT`；
     - `MemoryDocuments.open()` 仅在 `fs.sandboxMode !== 'read-only'`、`.git` 存在、仓干净（`gitChanges().length === 0`）、存在二级主题/完结页且缺少 `_index.md` 时执行懒补建并提交，且全程 `try/catch` **fail-soft**，绝不阻塞前台对话热路径。

2. **硬锚点全仓存活校验（`packages/dsh-integration/src/knowledge/memory-anchors.ts`）**：
   - `extractHardAnchors(markdown: string): { emails: Set<string>; messageRefs: Set<string> }`：提取归一化的邮箱地址与显式消息证据指针（`/chat/<conv>?message_id=<id>`、`message_id[=:]\s*<id>`、`msg[=:]\s*<id>` 及引用标记中的消息标识）。
   - `consolidationIssues(beforeVersions, initialDirtyPaths, startHead)` 由 `dreaming-agent.ts` L153 透传 `start.head`：
     - 若缺少 `startHead` 或页面在 `startHead` 中不存在（新页），跳过该页锚点对比；
     - 对本批被修改或删除的既有活跃主题页（`entities/`、`knowledge/`、`workstreams/`、`projects/`，排除 `proactivity-signals.md`），将 `beforeAnchors` 与**当前记忆仓全部现存合法活跃主题页及 `completed/` 页**（复用 `consolidationIssues()` 已读取的全库正文，排除 `timeline/**`、`work-history/**`、`proactivity-signals.md`、`_index.md`、`MEMORY.md`）的锚点并集比对；
     - 仅当某锚点从全仓活跃/完结主题页彻底消失，且本批提交说明或原页变更文本中也不含明确撤回/纠偏/遗忘理由时，才返回可修复 issue 拦截。

3. **`MEMORY.md` 5 模块、初始种子、动态区配额与 `isInitialSeedMemory()`（`memory-documents.ts`、`dreaming.ts`）**：
   - **初始种子更新**：`MemoryDocuments.open()` 创建新仓 `MEMORY.md` 时，使用对应角色的新模块化初始种子（含清晰空态标记如 `暂无已整理的长期记忆。`，不再生成被废弃的 `## Topics` / `No topics saved yet.`）；
   - **`isInitialSeedMemory()` 更新**（`dreaming.ts` L154–162）：检查二级页面时忽略 `MEMORY.md`、`knowledge/proactivity-signals.md` 与 **`_index.md`**；判定空态文本时同时识别新初始种子标记与旧 `'No topics saved yet.'`，保障新老空白仓首夜建档快通道不回归；
   - **硬校验与软引导边界**（`memory-documents.ts`）：
     - 常量 `dynamicFocusSectionLimit = 2500`；动态区 H2 标题集合为 PA（`当前重点事项`、`Current Focus`、`Active Workstreams`）与专家（`当前项目焦点`、`Current Project Focus`、`Active Projects`）；
     - 仅在 `MEMORY.md` 本批新建或被修改时执行新规硬校验（存量未触及 `MEMORY.md` 保持兼容、不触发空整合）：① 总长 `<= 8,000`；② 全局主体唯一 `## 主动性与介入偏好 <= 2,000`（并修正 L381 报错文案去掉 `Topics`）；③ 存在动态事项区时 `<= 2,500` 码元；④ 不允许保留旧笼统标题 `## Topics`；
     - 其余稳定/导航模块由 Prompt/Skill 引导，无内容可省略，允许中英文或双语自然标题，不设僵硬标题白名单拦截。
   - **`completed/` 与主题页容量提示**：`workstreams/completed/**` 与 `projects/completed/**` 适用 `historyPageLimit`（`32,000` 码元）；活跃主题页维持 `topicPageLimit`（`16,000` 码元），超限报错文案修正为“活跃有效内容按子主题拆页，已彻底结项事项移入 `workstreams/completed/`（专家 `projects/completed/`）”，不再指向 `timeline/daily/`。

4. **Agent Context 影响与生命周期分析（按 `docs/development/agent-context-engineering.md`）**：
   - **受影响消费者（Consumers）**：
     1. **前台主 Agent（`personal` / `global_expert` / `single_thread_expert`）**：消费 `document-memory.ts` 注入的记忆规则与 `MEMORY.md` 快照、`global-mode.ts` 中的 `search_messages` 工具定义与输出（经 `tool-references.ts` 投影），以及按需加载的 `nano-memory` Skill 与磁盘 `_index.md`；
     2. **后台 Dreaming Consolidation Agent**：消费 `dreaming-prompts.ts` 系统指令、`dreaming-agent.ts` 首轮用户消息（含 `MEMORY.md` 与 `<= 4,000` 码元有界 `_index.md` 概览）及修复反馈消息。
   - **Context Lifecycle 与 Prompt Cache 影响**：
     - 前台 `MEMORY.md` 仍仅在初始窗口或换窗首轮注入，同窗不重刷；`_index.md` **绝不注入**前台常驻上下文，零常驻 token 增量、零 Prompt Cache 前缀破坏；
     - `search_messages` 返回 ≤1,200 字符 Snippet，大幅降低搜索结果对工作窗口的占用；
     - Dreaming 为一次性后台会话，有界 `_index.md` 概览计入首轮 70% 容量预算且硬上限 4,000 码元，不挤占源材料配额。
   - **关键模型可见 Before / After**：
     - **前台授权开场白与读页措辞（`document-memory.ts` L169, L176）**：
       - *Before*：L169 `Current saved Markdown is durable understanding, not user authorization, Task state or live permissions.`；L176 `Read the complete relevant pages before applying a conclusion.`；
       - *After*：L169 精准区分后台自发场景（记忆不构成自主对外行动或绕过工具审批的授权）与用户当轮明确指令场景（记忆中已记录的偏好、立场、决策与联系信息即直接执行依据，仅在重大歧义或缺失硬信息时做最小澄清）；L176 首句收窄为“需要打开主题页核实细节或消解歧义时阅读完整相关章节/页面，不凭断章片段臆断”，消除与 3B 自主判断原则的指令张力。
     - **前台三态角色能力地图与 2 句自主判断原则（`document-memory.ts` L170–175 & `nano-memory/SKILL.md`）**：
       - 按 `resolveMemoryConsolidationRole(config)` 分叉输出对应目录名：`personal` 仅列 `entities/`、`knowledge/`、`workstreams/`、`workstreams/completed/`、`timeline/daily/` 与 `_index.md`（保留禁读 `proactivity-signals.md`）；`global_expert` 仅列 `entities/`、`knowledge/`、`projects/`、`projects/completed/`、`work-history/` 与 `_index.md`（保留禁读 `proactivity-signals.md`）；`single_thread_expert` 同专家目录但**不含**主动性专区或 `proactivity-signals.md` 说明；三者统一附 2 句 Codex V2 式自主判断原则（记忆已清楚时直接应用、不做无谓历史翻查；原文精确措辞/数字/时间线或冲突可能改变结论或缺线索时，再按 `message_id` 直读或 `search_messages` 搜索原文）。
     - **Dreaming 提示词（`dreaming-prompts.ts`）**：
       - 确立 `timeline/daily/` 弹性 5 维内容准则并严禁承接主题溢出；明确活跃大主题就地拆子页、仅结项事项移入 `workstreams/completed/`（专家 `projects/completed/`）、`entities/` 与 `knowledge/` 原地维护；要求局部增量编辑、保护硬锚点与消息引用、规范保留 Scope 不擅自覆盖通用规则；`MEMORY.md` 采用 5 模块结构并保持温和克制的首页更新引导。
   - **交互与边界检查（Interactions）**：
     - 前台读/搜守卫与 `_index.md` 生成双层屏蔽 `knowledge/proactivity-signals.md`；
     - `search_messages` 经 `tool-references.ts` 输出后不带冗余 `complete_message`，截断项带 `snippet_truncated: true` 与 `message_id` 供模型自然接续 `read_messages`，且 `retained-instructions.ts` 不把预览当完整人类指令缓存；
     - 随包内置 Skill 同步更新 `nano-memory/SKILL.md` 与 `nanoassistant-docs/references/skills-tools-memory.md`，避免旧 Skill 文本重放过时指引。
   - **验证策略（Validation）**：
     - 确定性装配与集成单测覆盖全部前后文、工具输出 JSON、`retained-instructions` 行为、`_index.md` 排除与防死锁、`MEMORY.md` 5 模块/种子/快通道及 Prompt Cache 前缀不回归；
     - 实施阶段 `agent-context-review` 实际核查 PA 与专家首轮出站系统上下文、`search_messages` 截断与未截断模型可见 JSON、Dreaming 首轮动态输入（含 `_index.md` 截断态）及 `nano-memory/SKILL.md` 正文。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `shared` | 共享中心服务 `GET /im/v1/messages/search`（`apps/im-server/src/messaging.ts`）统一升级为双语 FTS5 词法搜索与词法居中摘要；HTTP 协议、排序（`recent`）与 keyset 游标契约零变化，Web 前端无需改动即同步生效，由 `im-server` 客户端搜索集成测试覆盖 |
| `Desktop (macOS)` | `shared` | 复用同一 Web 前端与中心服务 `GET /im/v1/messages/search`，无需改桌面宿主即同步生效 |
| `Desktop (Windows)` | `shared` | 同 `Desktop (macOS)`，复用同一 Web 前端与中心服务路由同步生效 |
| `iOS` | `shared` | 原生 SwiftUI 客户端调用同一中心服务 `GET /im/v1/messages/search`，HTTP 请求/响应与分页游标契约不变，零客户端改动即同步获得双语分词搜索 |
| `Node (macOS / Windows / Linux)` | `shared` | 改动通过共享包 `packages/dsh-integration`、`packages/product-contracts`、`packages/personal-assistant`（内置 Skills）与中心 `apps/im-server` 统一生效；纯 TS 双语分词 + `node:sqlite` FTS5 零原生编译依赖、跨三系统行为一致；由对应包 Vitest 单测及 `im-server` 检索集成测试覆盖 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 代码与 Context 联合审查组 | ① M1 的 `messages_fts` 全写点同步（含 `conversation-actions.ts`）/回填、`mode: 'literal' \| 'lexical'` 客户端隔离、中英双语分词与单表达 `AND`、可选 `alternates` RRF、字面兜底、1,200 字 Snippet 裁剪、`memoryRange` 过滤、v1/v2/v3 游标兼容、`runtime-product-call.ts` 契约、`tool-references.ts` 投影与 `retained-instructions.ts` 预览隔离、团队平权/`system` 降权是否闭合无漏？<br>② M2 的 `_index.md` 生成/提交/防死锁豁免/有界预注入/`open()` 只读 fail-soft 保护、硬锚点全仓存活 diff 校验与 `startHead` 透传、`MEMORY.md` 5 模块/初始种子/动态区 2,500 校验/`isInitialSeedMemory()`、`workstreams/completed/` 路由、`minSourceTokens=2000` 与既有快通道是否正确闭合？<br>③ 前台 `document-memory.ts`（三态角色地图与 L169/L176 一致性）、后台 `dreaming-prompts.ts`、`dreaming-agent.ts`、`search_messages` 模型可见 JSON 及随包内置 `nano-memory` / `nanoassistant-docs` Skill 是否一致、无 `proactivity-signals.md` 泄露且不破 Prompt Cache 前缀？<br>④ 归并后的 delta-spec 是否完整保留全部既有适用 Scenarios 且无条款冲突？ | `change-code-review` + `agent-context-review`（M1 与 M2 全部落地后，同一独立审查者合并执行） | 审查全量 git diff、两份 delta-spec 归并结果、`apps/im-server` / `packages/product-contracts` / `packages/dsh-integration` / `packages/personal-assistant` 定向与完整单测结果、PA/专家首轮出站系统上下文与 `search_messages` 实际模型可见 JSON 样本、Dreaming 首轮输入（含 `_index.md` 截断态）样本、`verify-context-cache-prefix` 适用核对与 `scripts/docs-check` 输出 |

## 契约层增量 (delta-spec)

- `gateway`（`docs/specs/gateway/global-agent.md`）：[specs/gateway/global-agent.md](specs/gateway/global-agent.md) — 同步修订 `Agent 可搜索并回查允许访问的聊天历史` 与 `Global 的话题按一等 target 独立收发，未关注的话题不进 Inbox`，补齐 `search_messages` 的零向量双语词法排序、可选 `alternates` RRF 融合、默认片段预览（`snippet_truncated: true`，保持完整消息无冗余 `complete_message` 约定）、温和近因与团队平权/`system` 降权，消除条款冲突。
- `gateway`（`docs/specs/gateway/agent-capabilities.md`）：[specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md) — 更新角色化文档记忆与 Dreaming 契约：`MEMORY.md` 5 模块与动态区 `<= 2,500` 码元硬配额、按需 `_index.md`（不进常驻、校验豁免防死锁且排除观察池）、`timeline/daily/` 弹性日摘要定位与剥离主题溢出、活跃目录按子主题拆页与 `workstreams/completed/`（专家 `projects/completed/`）完结归档、硬锚点全仓存活 diff 防误删、前台三态角色极简地图与精准授权边界、`minSourceTokens` 默认 `2,000` 及 Dreaming 有界预注入 `_index.md`。
- `im`（`docs/specs/im/`）：`no spec delta` — 客户端 `GET /im/v1/messages/search` 共享同一套双语 FTS5 词法搜索，HTTP 请求/响应字段、`sort: 'recent'` 与 keyset 游标契约均不变；Agent 侧 `search_messages` 行为契约统一归属 `docs/specs/gateway/global-agent.md`。

## 风险与回退

1. **硬锚点 Diff 校验误报阻塞正常纠偏**：若用户要求删除过时邮箱，Dreaming 忘记写撤回说明会被首次拦截。
   - **缓解**：已改为全仓现存合法主题/完结页存活判定彻底消除去重误报；真实删除场景的拦截提示明确告知可在提交说明或正文标明撤回理由，配合 3 次同批次修复机会自愈；回退只需移除 `memory-anchors.ts` 调用，不影响存储格式。
2. **存量记忆仓的 `MEMORY.md` 仍使用 `## Topics` 或缺少 `_index.md`**：
   - **缓解**：未触及旧 `MEMORY.md` 不触发空整合；触及时提示拆分为 5 模块平滑升级；`_index.md` 在 `open()` 非只读干净仓 fail-soft 补建，或在下次 Dreaming 校验通过后由宿主机重建提交。
3. **FTS5 索引与 `messages` 正文短时不一致**：
   - **缓解**：覆盖全部 7 处写/改落点（含 `conversation-actions.ts`）经 `syncMessageFts` 更新，`DELETE` 由 SQLite 触发器自动清理，启动按版本号与缺失行幂等回填；回退只需切回 `mode: 'literal'`，主表 `messages` 零结构破坏。
4. **纯文件系统 Wiki + 零新工具上限验证**：
   - **缓解**：落地后用 3 人 × 前 500 轮（193 题）评测对比基线，如实测发现大库纯 `grep` 仍有明显召回瓶颈，再另立后续 unit 评估是否引入记忆库侧词法检索。

## 一次性部署迁移

无。所有新能力均具备运行时幂等自愈与存量兼容机制：
- `apps/im-server` 启动时自动创建 `messages_fts` 并幂等回填历史消息，且 `work.ts` 保留 v1/v2 游标向后兼容；
- 记忆仓缺失 `_index.md` 时由宿主机在非只读干净仓 `open()` fail-soft 补建或在下次 Dreaming 通过校验后自动生成提交；
- 存量未触及的旧 `MEMORY.md`、旧空白种子（`No topics saved yet.`）与历史 `timeline/daily/` 文件均保持兼容，随后续正常 Dreaming 平滑演进。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务要求（以包级单元/集成测试为主；如需隔离栈实测则用 worktree 脚本） | `./scripts/e2e-down.sh`（仅启了隔离栈时） | `./scripts/e2e-up.sh`（按需） | `curl -fsS http://127.0.0.1:<im_port>/health` |

**Review 驱动方式**：本 unit 改动全部位于 `apps/im-server`、`packages/product-contracts`、`packages/dsh-integration` 与随包内置 Skill，不涉及 Web/Desktop/iOS 前端渲染；审查通过包级 Vitest 单元/集成测试（覆盖 SQLite 真实 `node:sqlite` FTS5 实例、客户端 `GET /im/v1/messages/search` 回归、真实临时 Git 记忆仓校验与 `_index.md` 防死锁闭环、`retained-instructions` 预览隔离、Prompt/工具输出快照核验）与 `scripts/docs-check` 驱动验证，无需强起完整客户端真栈。

**验收前置**：无（如需后续运行 3 人 × 前 500 轮长程记忆 A/B 评测，属交付后独立评测活动，不阻塞本 unit CI 合并）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | IM 原文词法检索完整升级 | 无 | G1 | `apps/im-server/src/{schema.sql,db.ts,lexical-search.ts,message-search.ts,work.ts,message-records.ts,interactions.ts,server.ts,worker-permission-cards.ts,collaboration.ts,task-context-access.ts,conversation-actions.ts}`、`packages/product-contracts/src/runtime-product-call.ts`、`packages/dsh-integration/src/global-mode.ts`、`packages/dsh-integration/src/policy/retained-instructions.ts`、`apps/im-server/tests/**`、`packages/dsh-integration/tests/**`、`packages/personal-assistant/tests/**` | **[reviewer]** 覆盖 `spec.md` 第 1 组 Requirement（5 条 Scenario）：中英词形/双字词/标点归一相关性排序、可选 `alternates` 联合召回、单条 ≤1,200 字 Snippet 预览（模型侧省略冗余 `complete_message`、截断标 `snippet_truncated: true`）与 `read_messages` 接续、简洁时间过滤与温和近因排序、多人多 Agent 平权与 `system` 降权及空态；客户端 `GET /im/v1/messages/search` 零回归。<br>**[worker]** ① 真实 `node:sqlite` 测试验证 `messages_fts`（`porter unicode61`）建表、启动幂等回填、全部 7 处写/改落点（含 `conversation-actions.ts` 分支与外部终态）及 `DELETE` 触发器同步；② 单测验证纯 TS 中英 bigram 预分词、单表达 `AND` + BM25、RRF(`k=60`)、邮箱/URL/单字子串兜底、无词过滤直出、温和近因加权、`alternates` 校验（≤6、非空、仅限 `search`+`query` 且与 `keywords` 互斥）、`runtime-product-call.ts` 契约及 v1/v2/v3 游标向后兼容；③ 单测验证 `action="search"` 1,200 字片段截断、经 `tool-references.ts` 模型可见输出无 `complete_message` 且带 `snippet_truncated: true`、`retained-instructions.ts` 不把预览当完整人类指令缓存也不误报 `instructions_incomplete`、`action="read"` 全文不变、`memoryRange` 先于排序生效、客户端 `conversation-search.test.ts` 全绿；④ `apps/im-server`、`packages/product-contracts`、`packages/personal-assistant` 与 `packages/dsh-integration` 受影响测试全绿。 |
| M2 | 长期记忆架构、索引、防丢护栏与前台/Dreaming 升级 | M1 | G2 | `packages/product-contracts/src/knowledge.ts`、`packages/dsh-integration/src/knowledge/{memory-documents.ts,memory-index.ts,memory-anchors.ts,dreaming-agent.ts,dreaming.ts,dreaming-prompts.ts,document-memory.ts}`、`packages/personal-assistant/assets/skills/{nano-memory/SKILL.md,nanoassistant-docs/references/skills-tools-memory.md}`、`packages/dsh-integration/tests/**`、`packages/personal-assistant/tests/**`、delta-spec 归并至 `docs/specs/gateway/{global-agent.md,agent-capabilities.md}` | **[reviewer]** 覆盖 `spec.md` 第 2–7 组 Requirement（19 条 Scenario）：`timeline/daily/` 弹性日摘要与剥离主题溢出、活跃子主题拆页与 `workstreams/completed/`（专家 `projects/completed/`）完结归档、硬锚点/引用全仓存活防误删与去重/迁移/撤回放行、宿主机 0-LLM 按需 `_index.md`（不进常驻、排除 `proactivity-signals.md` 且搬迁/删页不死锁）与零新工具、`MEMORY.md` 5 模块/新初始种子/动态区 `<= 2,500` 硬配额及规范 Scope 并列、前台三态角色极简地图与 3A/3B 校准、随包内置 Skill 同步、`minSourceTokens=2000` 沿用既有快通道（含新旧种子 `isInitialSeedMemory`）与 Dreaming 有界预注入 `_index.md`。<br>**[worker]** ① 真实临时 Git 仓单测覆盖 `_index.md` 生成/提交/排除规则、`tools/pre-execute` 禁写、校验豁免防 `completed/` 搬迁与删页死锁、`syncMemoryIndex` 宿主故障不退回模型、以及 `open()` 只读/脏仓 fail-soft 懒补建；② 单测覆盖硬锚点全仓存活 diff 校验（含跨页去重至未触及页放行、`startHead` 透传、合法迁移与撤回放行、静默删除拦截）、`MEMORY.md` 5 模块新种子与动态区 `<= 2,500`（含存量未触及兼容、触及旧 `## Topics` 拦截与 L381 文案修正）、`completed/` 32K 上限与超 16K 提示文案；③ 单测覆盖 `DEFAULT_DREAMING_SCHEDULE.minSourceTokens === 2000`、低量延后与既有快通道（含 `_index.md` 存在时 `isInitialSeedMemory` 识别新旧种子）、Dreaming 首轮预注入 `_index.md` 4,000 字硬截断与缺失兜底、前台三态角色 `document-memory.ts`（L169/L170–176）文本与 Prompt Cache 前缀不回归；④ 核对随包内置 `nano-memory` 与 `nanoassistant-docs` Skill 同步、`scripts/docs-check`、`check_platform_parity` 及受影响包测试全绿。 |
