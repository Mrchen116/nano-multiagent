# feat-860-memory-and-message-search — Design Review Report

## Round 1

### Metadata

- **reviewer_target**: `docs/changes/feat-860-memory-and-message-search/` (`spec.md`, `input/eval-and-decision-analysis.md`, `design.md`, `specs/gateway/global-agent.md`, `specs/gateway/agent-capabilities.md`, `M1-im-message-lexical-search/.gitkeep`, `M2-long-horizon-memory-architecture/.gitkeep`)
- **reviewer_identity**: Independent Gate 2 `change-design-reviewer` subagent (`619ec466-f011-4445-ba42-337bb681421a`), incorporating `agent-context-review` (Design Mode)
- **review_mode**: `full`
- **mode_reason**: Round 1 initial Gate 2 design review; requires full independent verification against actual production wiring, canonical specs, user constraints, built-in skills, platform parity, and Agent Context impact.
- **started_at**: `2026-12-04T01:05:58+09:00`
- **completed_at**: `2026-12-04T01:16:00+09:00`
- **duration**: `10m 02s`

### Verdict

**Issues Found (Changes Requested)** — **2 CRITICAL, 6 WARNING**, 3 Recommendations.

### Coverage 与证据

1. **现状断言与实际生产装配核验**
   - **M1（IM 原文检索链路）**：逐跳核查 `packages/dsh-integration/src/global-mode.ts`（L183–185, L274）→ `packages/dsh-integration/src/product-bridge.ts` → `packages/product-contracts/src/runtime-product-call.ts`（L31）& `runtime-rpc.ts`（L273）→ `packages/personal-assistant/src/tool-references.ts`（L283–365, L644–689）→ `packages/personal-assistant/src/global-agent.ts`（L1203–1211, L1319–1328）→ `packages/personal-assistant/src/external.ts`（L731–742, L1050–1087）→ `packages/product-contracts/src/im-gateway-inputs.ts`（L80–85）& `im-gateway-results.ts`（L65–68）→ `apps/im-server/src/gateway.ts`（L710–730）→ `apps/im-server/src/work.ts`（L196–206, L352–428, L487–616）→ `apps/im-server/src/message-search.ts`（L1–62）→ `packages/dsh-integration/src/policy/retained-instructions.ts`（L57–100）。
   - 同时全量扫描 `apps/im-server/src/` 下所有 `messages` / `message_interactive` 写入与更新点及 `searchMessages()` 调用方，确认 `node:sqlite` / `db.ts` 迁移结构与既有单测（`apps/im-server/tests/conversation-search.test.ts`、`packages/personal-assistant/tests/tool-references.test.ts`）。
   - 核出 **1 项 CRITICAL（`R1-C2`）** 与 **2 项 WARNING（`R1-W1`、`R1-W2`）**。
   - **M2（长期记忆与 Dreaming 链路）**：逐一核查 `packages/product-contracts/src/knowledge.ts`（L20–26）、`packages/dsh-integration/src/knowledge/memory-documents.ts`（L10–705）、`dreaming-agent.ts`（L54–210）、`dreaming.ts`（L132–210, L487–800）、`dreaming-prompts.ts`（L1–176）、`dreaming-history.ts`（L115–130）、`document-memory.ts`（L65–290, L306–318）及 `tests/memory-documents.test.ts`（L56–77）。
   - 核出 **1 项 CRITICAL（`R1-C1`）** 与 **4 项 WARNING（`R1-W3`、`R1-W4`、`R1-W5`、`R1-W6`）**。

2. **关键决策与架构判断（职责、依赖方向、复用与代价）**
   - **依赖方向与架构红线**：M1 保持 IM 检索核心在 `apps/im-server`、工具 schema 在 `packages/dsh-integration/src/global-mode.ts`、协议类型在 `packages/product-contracts`（需补 `runtime-product-call.ts`），PA/Channels/IM 均不 import DSH，未新增内核 HTTP 服务或越界相对路径。
   - **职责归属与既有能力复用**：
     - 复用 `node:sqlite` 原生 FTS5 + `porter unicode61` 与纯 TS bigram 预分词（零向量、零 C 扩展）职责清晰、运维代价极低；
     - 复用 `read_messages` 全文/上下文能力、仅收窄 `search_messages` 片段长度是正确的读写职责分离；
     - 复用 `dreaming.ts` L564–604 既有快通道、仅调高 `DEFAULT_DREAMING_SCHEDULE.minSourceTokens = 2000` 避免了重复状态机；
     - 复用 `memory-documents.ts` 既有 `consolidationIssues` / `repositoryIssues` / `rollbackBatch` 钩子承接硬锚点 diff 与 5 模块动态区配额方向正确，但 `_index.md` 宿主机派生文件与既有全库扫描/链接校验的交互未闭合（见 `R1-C1`、`R1-W3`、`R1-W4`、`R1-W5`）。

3. **用户约束与非目标核对**
   - `spec.md` 与 `eval-and-decision-analysis.md` 全部核心用户决定均已映射进设计：零向量/零 C 扩展、可选 `alternates`（≤6）RRF、团队真人/Agent 平权仅降权 `system`、不设 `timeline/daily/` 小字数硬上限（维持 32K）、不新增顶级 `archive/`（仅 `workstreams/completed/` 与 `projects/completed/`）、零新增 `search_memory` 工具、`_index.md` 不进常驻上下文、`MEMORY.md` 5 模块与动态区预算隔离、`minSourceTokens = 2000` + 既有快通道、温和克制的首页更新引导、极简能力地图 + 2 句自主判断原则。

4. **Delta-Spec 核对**
   - `specs/gateway/agent-capabilities.md`：正确锚定 `docs/specs/gateway/agent-capabilities.md`，3 条 `MODIFIED Requirements` 均完整保留全部既有适用 Scenarios（3 + 3 + 11 条）。但 `R1-W4` 指出的硬锚点校验条件（“无迁入同批其他页”）略窄，会对“向未触及的既有规范页去重”这类合法实现造成误判，需同步放宽为“全仓现存合法主题/完结页中仍保留该锚点”。
   - `specs/gateway/global-agent.md`：锚定 `docs/specs/gateway/global-agent.md`，`MODIFIED` 保留了话题 Requirement 的全部 4 条 Scenario；但**存在冲突（见 `R1-C2`）**：未修改既有 Requirement `Agent 可搜索并回查允许访问的聊天历史`（L378–408，其中 `完整与分段消息` L401 规定“完整内容无需重复的完整状态标记”），同时新增 `ADDED Requirement` 却要求模型侧返回 `complete_message: true` / `complete_message: false`，既与既有 canonical 条款直接冲突，也与 `tool-references.ts` 实际剥离 `complete_message` 的生产行为不符。

5. **内置 Skills、五端对齐、原型边界、审查安排与一次性迁移**
   - **内置 Skills**：全量扫描 `packages/personal-assistant/assets/skills/`，确认仅 `nano-memory/SKILL.md` 与 `nanoassistant-docs/references/skills-tools-memory.md` 受影响，与 `design.md` 一致；`nano-proactive-care` / `nano-ongoing-work` / `automation.md` / `overview.md` 无冲突旧指引。
   - **五端对齐矩阵**：运行 `docs_check.parse_platform_parity_matrix` 与 `scripts/check_platform_parity.py` 校验通过；但须解决 `R1-W1` 中 `messaging.ts`（`GET /im/v1/messages/search`）与 `searchMessages()` 共享实现的边界声明，以保证 Web/Desktop/iOS 的 `platform-exempt` 成立。
   - **原型边界**：本 unit 无前端/桌面/iOS UI 变更，无视觉或交互待决设计，不生成 `prototype.html` 符合规范。
   - **审查安排**：合并 `change-code-review` + `agent-context-review` 的单组安排与范围、证据方法匹配风险，合理且无过度编排。
   - **一次性部署迁移**：运行时幂等回填 `messages_fts`、按需生成 `_index.md`、存量未触及 `MEMORY.md` 零停机兼容，无需一次性部署提示词（需注意 `R1-W2` 的 v2 游标兼容与 `R1-W5` 的 `open()` 只读/容错安全）。

6. **Agent Context Review（设计模式）**
   - 前台消费链：确认 `_index.md` 不进常驻上下文保护了 Prompt Cache，且 `proactivity-signals.md` 在前台读/搜与 `_index.md` 均被硬性隔离；但发现 `search_messages` 实际出站 JSON 缺少 `complete_message`（`R1-C2`）以及 `document-memory.ts` L176 首句与 3B 自主原则存在语义张力、地图需按三态角色区分（`R1-W6`）。
   - 后台 Dreaming 消费链：发现 `_index.md` 预注入缺少固定预算硬上限可能导致首轮固定输入挤爆预算（`R1-W5`），以及 `memory-documents.ts` L381 错误文案仍引用 `Topics`（`R1-W3`）。
   - **实现后须观察项**：实施阶段 `agent-context-review` 须实际读取：① 前台 PA 与专家首轮出站系统上下文（核对 3A/3B 文本、角色目录区分与同窗 Prompt Cache 前缀不漂移）；② `search_messages` 超 1,200 字截断与未截断命中的实际模型可见 JSON（经 `ToolReferences.result()` 后）；③ Dreaming 首轮动态 user message（含预注入 `_index.md` 截断态）与 `nano-memory/SKILL.md` 加载后正文。

7. **Milestones 核对**
   - M1 与 M2 串联切分清晰、文件边界几乎无重叠；但 M1 范围须补齐 `apps/im-server/src/conversation-actions.ts`、`packages/product-contracts/src/runtime-product-call.ts`、`packages/dsh-integration/src/policy/retained-instructions.ts`（及按方案决定是否触及 `apps/im-server/src/messaging.ts`）。

---

### Issues

#### `R1-C1`（CRITICAL）：`_index.md` 在 `repositoryIssues()` 与 `consolidationIssues()` 中的校验顺序导致 `completed/` 搬迁、重命名与删页必然死锁回滚

- **位置**：`design.md` §关键决策 6（L99–101）、§接口与数据流 M2.1（L179–188）；对应实现 `packages/dsh-integration/src/knowledge/memory-documents.ts`（L279–305, L329–344, L477–546）与 `packages/dsh-integration/src/knowledge/dreaming-agent.ts`（L152–168）。
- **证据**：
  1. `design.md` L100 禁止 Dreaming 编辑 `_index.md`（`tools/pre-execute` 拒绝 `write`/`edit`），并声明“若通过 bash 误改，宿主机校验忽略其内容并在通过后覆盖重建”；`design.md` L187 规定 `syncMemoryIndex(library)` 在 **`repositoryIssues()` 与 `consolidationIssues()` 全部通过后** 才执行。
  2. 实际代码 `memory-documents.ts` L330–343 的 `collectMarkdown('')` 会收集记忆仓根目录下的**全部** `.md` 文件（包含 `_index.md`），随后 L504–544 对每个文件解析 AST 并校验全部相对 `.md` 链接是否存在。
  3. 当记忆仓已有上一轮宿主机生成的 `_index.md`（含 `- [workstreams/foo.md](workstreams/foo.md)`）后，下一轮 Dreaming 将 `workstreams/foo.md` 移入 `workstreams/completed/foo.md`、拆分重命名或删除任意主题页并提交：由于 Dreaming 不可修改 `_index.md`，校验阶段 `_index.md` 仍指向旧路径 `workstreams/foo.md`，`consolidationIssues()` 将直接报错 `Broken relative link "workstreams/foo.md" -> missing "workstreams/foo.md"`，随后 `dreaming-agent.ts` L180–183 将该错误发回 Dreaming 要求其在 3 次内修复——但 Dreaming 被宿主机禁止编辑 `_index.md`，3 次必败并触发 `rollbackBatch()` 回滚全批！
  4. 同理，若 Dreaming 通过 `bash` 意外修改了 `_index.md` 而未提交，`repositoryIssues()` L280（`gitChanges()`）会直接报 `{ path: '_index.md', reason: 'Uncommitted change' }`，根本到不了 `syncMemoryIndex()` 的“忽略并覆盖重建”。
- **未修后果**：一旦 `_index.md` 生成，后续每一次事项结项归档（`workstreams/completed/` / `projects/completed/`）、主题拆页重命名或页面删除都会触发不可恢复的 3 次修复死循环并全批回滚，直接击穿 M2 核心场景。
- **修改要求**：
  - 在 `design.md` 中明确规定：`consolidationIssues()` 跳过宿主机派生文件 `_index.md` 的链接与容量校验；`repositoryIssues()` 明确豁免 `_index.md` 的脏改/未跟踪状态（或宿主机在校验前先重置/忽略 `_index.md` 的工作区改动，校验通过后由 `syncMemoryIndex` 确定性覆盖重建并提交）；
  - 明确 `syncMemoryIndex` 自身的写入/Git 异常不得退回给 Dreaming 当作“可修复仓库问题”让模型去修一个禁写文件，而应作为宿主基础设施错误清晰报错终止（不推进进度）。

---

#### `R1-C2`（CRITICAL）：`search_messages` 的 `complete_message` / `snippet_truncated` 契约与 `tool-references.ts`、`retained-instructions.ts` 及既有 canonical `global-agent.md` 存在三方冲突

- **位置**：`design.md` §可复用能力（L35）、§关键决策 3（L88）、§接口与数据流 M1.2（L151）；`specs/gateway/global-agent.md`（L52–56）；canonical `docs/specs/gateway/global-agent.md`（L378–408，尤其 L401）；实际代码 `packages/personal-assistant/src/tool-references.ts`（L665–687）、`packages/personal-assistant/tests/tool-references.test.ts`（L33）、`packages/dsh-integration/src/policy/retained-instructions.ts`（L67–90, L114, L139, L145）。
- **证据**：
  1. `design.md` L88/L151 与 `specs/gateway/global-agent.md` L55–56 均要求 `search_messages` 返回项在截断时附带 `snippet_truncated: true` 与 `complete_message: false`，未截断时返回 `complete_message: true`。
  2. 实际生产投影 `packages/personal-assistant/src/tool-references.ts` L680–684：
     ```ts
     const { part_key: _part, total_parts: _total, complete_message: complete, ...message } = projected;
     const isKnown = Number.isInteger(index) && Number.isInteger(total) && total >= index;
     messages.push({ ...message,
       ...(isKnown && !(index === 1 && total === 1) ? { partial: { first_part: index, last_part: index, total_parts: total } }
         : !isKnown && !complete ? { partial: { status: 'unknown' } } : {}) });
     ```
     `ToolReferences.result()` 会**显式删除** `complete_message`（`tool-references.test.ts` L33 明确断言 `expect(result.messages[0]).not.toHaveProperty('complete_message')`），这正是为了满足 canonical `docs/specs/gateway/global-agent.md` L401（`完整内容无需重复的完整状态标记；部分内容能被辨认`）。因此模型在真实生产中**永远看不到** `complete_message: true` 或 `complete_message: false`。
  3. 同时，`specs/gateway/global-agent.md` 没有 `MODIFIED` 既有 Requirement `Agent 可搜索并回查允许访问的聊天历史`（L378–408），而是另起一条 `ADDED Requirement` 要求 `complete_message: true` / `complete_message: false`，归并后同一份 canonical spec 中将出现两条互相矛盾的搜索结果完整性契约。
  4. 更严重的是，由于 `work.ts` 对截断片段输出 `part_key: "0", total_parts: 1`，经 `tool-references.ts` L680 剥离 `complete_message` 后既无 `complete_message` 也无 `partial`（仅剩 `snippet_truncated: true`）。而 `packages/dsh-integration/src/policy/retained-instructions.ts` L67（消费 `search_messages_result`）仅判定 `const partial = message.partial || message.complete_message === false;`，导致被截断的搜索片段被误判为**完整人类消息**缓存进 `messages` / `units`（若反之向其暴露 `complete_message: false` 但无 `first_part`/`last_part`/`total_parts`，L84–90 又会把整个 retained envelope 标成 `instructions_incomplete`）。
- **未修后果**：M1 实现要么违背自家 delta-spec（模型根本收不到 `complete_message`），要么破坏 `tool-references.test.ts` 与 canonical L401 约定，并在安全敏感的 `retained-instructions.ts` 中将截断搜索片段当成完整用户指令或误触发 `instructions_incomplete`。
- **修改要求**：
  1. 区分 IM 内部 wire 协议与模型可见协议：`work.ts`（符合 `im-gateway-results.ts` L67 的 `complete_message: flag`）在片段截断时设 `complete_message: false` 且附 `snippet_truncated: true`，未截断且单片时 `complete_message: true`；经 `tool-references.ts` 投影到模型侧时**继续遵循 L401 省略冗余 `complete_message`**，截断片段以 `snippet_truncated: true` 明确标示；
  2. 将 `packages/dsh-integration/src/policy/retained-instructions.ts` 纳入 M1 范围，明确规定其对 `snippet_truncated: true` 片段的处置（不作为完整消息入 `messages` 缓存，也不当作畸形分片拖垮整份 retained instructions）；
  3. 修正 `specs/gateway/global-agent.md`：移除模型侧 `complete_message: true/false` 断言，并同步 `MODIFIED`（或收口合并）既有 Requirement `Agent 可搜索并回查允许访问的聊天历史`（L378–408），消除 canonical 契约自相矛盾。

---

#### `R1-W1`（WARNING）：M1 遗漏真实消息写入落点（`conversation-actions.ts`）与共享调用方（`messaging.ts` `GET /im/v1/messages/search`）

- **位置**：`design.md` §现状分析（L14）、§五端对齐矩阵（L239–242）、§Milestones M1（L289）；实际代码 `apps/im-server/src/conversation-actions.ts`（L120, L344）与 `apps/im-server/src/messaging.ts`（L1172–1207）。
- **证据**：
  1. `design.md` L14 列举了 6 个 `messages` 写/改/删同步落点，但全仓检索 `apps/im-server/src/` 发现遗漏了 `apps/im-server/src/conversation-actions.ts` 两处直接写表操作：
     - L120（`externalTerminal`）：`UPDATE messages SET content=?, ... WHERE id=?` 直接更新外部消息终态正文；
     - L344（会话分支 `branch`）：`INSERT INTO messages(...) VALUES(...)` 批量复制历史消息到新分支会话（`interactions.ts` L163 会同步复制卡片，但 `messages` 写入发生在 `conversation-actions.ts` L344）。
  2. `apps/im-server/src/messaging.ts` L1186 的客户端 HTTP 路由 `GET /im/v1/messages/search`（供 Web / Desktop / iOS 用户搜索）直接调用同一个 `searchMessages(db, { targets, kind, viewerId: user.id, terms: [term], action: 'search', sort: 'recent', cursor, limit: limit + 1 })`，并依赖返回字段 `interactive_search_text`、`sender_source_id`、`sender_display_name`、`created_at`、`id` 以及 `cursor` 游标分页和 `conversation-search.test.ts`（L13–144）既有字面匹配/排除行为。`design.md` 未提及 `messaging.ts` 这一调用方，同时在五端对齐矩阵中宣称完全不触及客户端搜索路径。
- **未修后果**：分支会话的消息在重启前全部漏入 `messages_fts` 导致搜索失踪；直接改动 `searchMessages()` 且未界定 `messaging.ts`（`sort: 'recent'` + `cursor` + `kind` + `viewerId`）的兼容契约，可能意外破坏 Web/Desktop/iOS 消息搜索或现有测试。
- **修改要求**：
  - 将 `apps/im-server/src/conversation-actions.ts`（L120 与 L344）纳入 M1 `messages_fts` 同步落点与 Milestone 范围；
  - 在 `design.md` 明确 `searchMessages()` 对 `messaging.ts`（`sort === 'recent'` + `cursor` + `limit` + `kind` + `viewerId` + `interactive_search_text`）的兼容或隔离边界，确保客户端 `GET /im/v1/messages/search` 行为无意外退化且 `platform-exempt` 成立。

---

#### `R1-W2`（WARNING）：M1 遗漏 stdio RPC 契约声明（`runtime-product-call.ts`）与旧版 v2 游标快照向后兼容（`work.ts`）

- **位置**：`design.md` §现状分析（L15–16）、§接口与数据流 M1.2（L140–143）、§Milestones M1（L289）；实际代码 `packages/product-contracts/src/runtime-product-call.ts`（L31）、`apps/im-server/src/work.ts`（L354, L393–416）、`apps/im-server/tests/conversation-search.test.ts`（L233–249）。
- **证据**：
  1. `packages/product-contracts/src/runtime-product-call.ts` L31 定义了 stdio 线协议校验：`search_messages: rpc(z.object({...history, query: text.optional(), keywords: ids.optional(), sort: text.optional()}), dataObject)`。`design.md` 未将其纳入 M1 修改范围，导致 `alternates` 未进入强类型产品契约与 `checkProductCall` 边界校验。
  2. `apps/im-server/src/work.ts` L414 校验分页游标时逐键比对 `Object.keys(newIdentity)`：`JSON.stringify(snapshot[k]) !== JSON.stringify(newIdentity[k])`。若保持 `version: 2` 并将 `alternates: alternates ?? null` 直接加入 `newIdentity`，则所有升级前已持久化的 `version: 2` 快照（缺少 `alternates` 键，`snapshot.alternates === undefined`）都会因为 `undefined !== 'null'` 被误判为 `400 invalid_cursor`（且违背 `conversation-search.test.ts` L233–249 对历史快照向后兼容的测试设计）。
  3. 此外，`work.ts` L354 对 `around_message_id` / 非 `search` action 的互斥参数检查尚未包含 `p.alternates`。
- **未修后果**：stdio 契约与工具 schema 脱节；升级部署后正在翻页的 v2 游标全部失效；非 `search` action 传入 `alternates` 可能未被拦截。
- **修改要求**：
  - 将 `packages/product-contracts/src/runtime-product-call.ts` 纳入 M1（为 `search_messages.input` 增加 `alternates` 字段声明）；
  - 在 `design.md` M1.2 明确 `work.ts` 对既有 v1/v2 快照的向后兼容策略（例如升级 `version: 3` 并在 `snapshot.version < 3` 且未传 `alternates` 时按对应旧身份键集合比对，复用 L408 既有模式），并明确在非 `search` action、缺 `query`、`alternates` 含空白串或超 6 条时返回 `400 invalid_arguments`。

---

#### `R1-W3`（WARNING）：`MemoryDocuments.open()` 初始种子仍含被禁的 `## Topics`，且 `isInitialSeedMemory()` 与 `memory-documents.ts` L381 文案未同步

- **位置**：`design.md` §关键决策 7（L103–105）、§接口与数据流 M2.3（L199–207）；实际代码 `packages/dsh-integration/src/knowledge/memory-documents.ts`（L127–134, L381）、`packages/dsh-integration/src/knowledge/dreaming.ts`（L154–162）。
- **证据**：
  1. `memory-documents.ts` L128–132 创建全新 Agent 记忆仓时，默认写入的 `MEMORY.md` 种子仍为 `## Topics\n\nNo topics saved yet.\n`。而 `design.md` L206 将 `## Topics` 列为校验报错项，但全文未提及更新初始种子模板。
  2. `dreaming.ts` L154–162 的 `isInitialSeedMemory()` 负责首次空白记忆建档快通道（绕过 `minSourceTokens = 2000`）：
     ```ts
     if (Object.keys(versions).some(path => path !== 'MEMORY.md' && path !== 'knowledge/proactivity-signals.md')) return false;
     const entry = await readFile(join(library.root, 'MEMORY.md'), 'utf8').catch(() => '');
     return !entry.trim() || entry.includes('No topics saved yet.');
     ```
     既**未排除 `_index.md`**，又硬编码匹配旧种子文案 `'No topics saved yet.'`。若仅改种子不改 `isInitialSeedMemory()`，新 Agent 首夜低量对话将失去空白建档快通道；若不改种子，新 Agent 出生即自带被废弃的 `## Topics`。
  3. `memory-documents.ts` L381 的主动性专区超 2K 报错提示仍写着 `place passive task/reply SOPs under Topics, knowledge/, or entities/`，与同函数 L206 禁止 `## Topics` 自相矛盾。
- **未修后果**：新建 Agent 首次整理与校验文案自相冲突，或意外破坏首次空白建档快通道。
- **修改要求**：在 `design.md` M2.3 中补充：① 更新 `MemoryDocuments.open()` 三类角色的 `MEMORY.md` 初始种子为 5 模块（无 `## Topics`）；② 更新 `isInitialSeedMemory()` 忽略 `_index.md` 并同时兼容新种子标记与旧 `'No topics saved yet.'`；③ 同步修正 `memory-documents.ts` L381 的报错指引。

---

#### `R1-W4`（WARNING）：硬锚点防误删仅扫描“本批新增/修改页”，会误拦合法的跨页去重（且缺 `startHead` 透传设计）

- **位置**：`design.md` §关键决策 5（L95–97）、§接口与数据流 M2.2（L190–197）；`specs/gateway/agent-capabilities.md`（L99）；实际代码 `packages/dsh-integration/src/knowledge/memory-documents.ts`（L313–316, L477–478）与 `dreaming-prompts.ts`（L162）。
- **证据**：
  1. `design.md` L194–196 与 `specs/gateway/agent-capabilities.md` L99 规定：若锚点从某被改活跃主题页消失，仅在“出现在**本批其他新增或修改页**”或含撤回说明时放行。
  2. 但 `dreaming-prompts.ts` L162 明确要求 `Keep one primary place per fact and use relative links elsewhere`。若 `alice@example.com` 此前已保存在 `entities/alice.md`（本批未修改），而 `workstreams/alpha.md` 中存在重复抄录，Dreaming 清理 `workstreams/alpha.md` 并改为链接 `[Alice](../entities/alice.md)` 时，`entities/alice.md` 不在 `batchAllTouchedContents` 中，将被误判为静默删除硬锚点并拦截！
  3. 实际上 `consolidationIssues()`（`memory-documents.ts` L477–478）已经全量读取了仓内全部常规 `.md` 文件；改为检查“**仓内全部现存非历史主题页及 `completed/` 页**仍保留该锚点”既更简单，又在不削弱防删保护的前提下彻底消除合法去重误报。
  4. 此外，现行 `consolidationIssues(beforeVersions, initialDirtyPaths)` 签名不含 `startHead`，`design.md` 需明确由 `dreaming-agent.ts` L153 将 `start.head` 透传进 `consolidationIssues()`（并说明首次无历史 commit 或 `startHead` 中不存在的新页如何安全跳过）。
- **未修后果**：Dreaming 按自身 Prompt 执行正常的重复事实收敛时被宿主机反复误拦甚至被迫编造撤回说明，导致额外 1–3 轮无效修复或整批回滚。
- **修改要求**：将硬锚点存活判定从“仅检查本批触及页”放宽为“检查当前记忆仓全部现存合法主题页及 `completed/` 页（排除 `timeline/`、`work-history/`、`proactivity-signals.md`、`_index.md`）”，并同步更新 `design.md` M2.2 与 `specs/gateway/agent-capabilities.md` L99，同时补齐 `startHead` 参数透传设计。

---

#### `R1-W5`（WARNING）：Dreaming 预注入 `_index.md` 缺少显式硬截断上限（可能撑爆固定输入容量），且 `MemoryDocuments.open()` 自动补建 `_index.md` 位于前台热路径缺少只读/容错保护

- **位置**：`design.md` §关键决策 6（L100）、§接口与数据流 M2.1（L188）、M2.4（L216）；实际代码 `packages/dsh-integration/src/knowledge/dreaming-agent.ts`（L117–136）、`packages/dsh-integration/src/knowledge/dreaming.ts`（L630–658）、`packages/dsh-integration/src/knowledge/memory-documents.ts`（L116–165, L170–174）与 `tests/memory-documents.test.ts`（L56–77）。
- **证据**：
  1. 在 `dreaming-agent.ts` L130 与 `dreaming.ts` L632–658 中，`navigation()` 是每次 `capacity.measure(input)` 的**固定前缀**；预算收缩循环（L635–658）只会裁剪 `current.batch.units` 与 `selectedPending`，**绝不裁剪 `navigation()`**。当记忆库增长至 100–200+ 篇主题页后，若未对预注入进 `navigation()` 的 `_index.md` 施加明确字符/token 硬上限（例如 `<= 4,000`–`6,000` 码元或按 `limit` 的有界比例提前截断并附完整磁盘路径），在较小上下文模型或大库场景下会直接挤压源材料配额，甚至触发 `Dreaming fixed input leaves no capacity for source material.` 异常。
  2. 同时，`design.md` 未说明当磁盘上尚不存在 `_index.md`（例如升级存量脏库首次进入 Dreaming）时 `navigation()` 是回退内存中即时生成还是省略，避免 `readFile('_index.md')` 抛出 `ENOENT`。
  3. `design.md` L188 要求在 `MemoryDocuments.open()` 打开已有干净仓时补建并提交 `_index.md`。但 `MemoryDocuments.open()` 被前台 `system-prompt/assemble` 热路径直接调用（`document-memory.ts` L165, L315），且 `memory-documents.test.ts` L56–77 明确测试 `fs.sandboxMode === 'read-only'` 时不得绕过只读策略。若 `open()` 中补建 `_index.md` 未检查 `sandboxMode !== 'read-only'`、`.git` 可用性及 fail-soft 兜底，遇到只读模式或坏文件时会直接导致前台对话崩溃。
- **未修后果**：大记忆库触发 Dreaming 固定输入超限失败；存量升级仓或只读 sandbox 下前台首轮对话可能因 `_index.md` 补建报错中断。
- **修改要求**：
  - 在 `design.md` 明确 Dreaming 预注入 `_index.md` 的硬上限（及超限时截断提示与缺失时兜底策略）；
  - 明确 `MemoryDocuments.open()` 补建 `_index.md` 仅在非只读（`fs.sandboxMode !== 'read-only'`）、`.git` 存在且仓干净时执行，并且 fail-soft（失败不阻塞 `open()` 与前台对话，留待下次 Dreaming 卫生修复）。

---

#### `R1-W6`（WARNING）：前台 Context 存在指令张力（`document-memory.ts` L176 与 3B 自主原则冲突）且能力地图未按三态角色区分

- **位置**：`design.md` §接口与数据流 M2.4（L217–223）；实际代码 `packages/dsh-integration/src/knowledge/document-memory.ts`（L168–177）。
- **证据**（`agent-context-review` 设计模式核查）：
  1. `document-memory.ts` L176 首句现为：`Read the complete relevant pages before applying a conclusion.`。若仅按 `design.md` L218–223 替换 L169（3A）并在 L175 补入 3B（“记忆已清楚给出所需信息时直接应用，不做无谓历史翻查”），而未同步改写 L176 首句，则前台主 Agent 当轮同时看到“先读完相关页面再下结论”和“记忆已清楚时直接应用、不做无谓翻查”两条矛盾指令，削弱 3B 降延迟与防犹豫的效果。
  2. `document-memory.ts` L170–175 同时服务 `personal`、`global_expert`、`single_thread_expert` 三种角色。`design.md` L223 把能力地图写成一条混合表述，未明确按角色分叉输出（PA 对应 `workstreams/`、`workstreams/completed/`、`timeline/daily/`；专家对应 `projects/`、`projects/completed/`、`work-history/`；`single_thread_expert` 不得出现主动性专区或 `proactivity-signals.md` 说明）。
- **未修后果**：前台模型收到矛盾引导或看到不属于自身角色的目录名（例如专家去读不存在的 `timeline/daily/` 或 `workstreams/completed/`），降低 1-hop 定位准确率并增加无谓工具调用。
- **修改要求**：在 `design.md` M2.4 明确同步修订 `document-memory.ts` L176 首句（收窄为“需要引用或核实子页细节时读完整相关页面，不凭断章片段臆断”），并明确能力地图按 `resolveMemoryConsolidationRole(config)` 三态分叉输出对应目录名。

---

### Recommendations

- **`R1-R1`**：在 `design.md` M1.1（L137）明确单条查询表达式的 FTS5 组合语义为 token 间 **`AND`**（仅多 `alternates` / 多 `keywords` 之间做独立路召回 + RRF 融合），并补充 `terms.length === 0`（无查询词、仅按 `participant_id` / `after` / `before` 过滤）时的直出排序与从头截取 1,200 字片段逻辑，避免实现时误用单表达式内 `OR` 导致 `conversation-search.test.ts` L80（`Old card content`）与连字符词查询精度退化。
- **`R1-R2`**：在 `design.md` M2.3（L204–206）明确 `MEMORY.md` 5 模块校验的硬/软边界：确认硬校验仅针对 ① 总长 `<= 8,000`、② 全局主体唯一 `## 主动性与介入偏好 <= 2,000`、③ 存在动态事项区时 `<= 2,500`、④ 禁止旧标题 `## Topics`；其余 4 个模块允许无内容时省略且中英文标题由 Prompt 引导而不做过死硬名单拦截，以免误伤合理英文/双语首页。
- **`R1-R3`**：当前仓库运行 `python3 scripts/docs_check.py` 存在 5 个与本 unit 无关的存量坏链（位于 `docs/README.md:115` 与 `docs/research/studies/**`，涉及 `linger-memory-and-evaluation-2026-11-27` 与 `feat-785-pa-proactivity`）；本 unit 自身文档与 `check_platform_parity.py` 均无违规。实施收尾跑 CI 校验时可提前留意该基线状态。

### Author Resolutions

- **`R1-C1`（accepted）**：核实 `memory-documents.ts`（L279–305, L329–344, L504–544）确实全库扫描并校验根目录 `.md` 链接与脏改。已在 `design.md` §关键决策 6、§接口与数据流 M2.1、§Milestones M2 与 `specs/gateway/agent-capabilities.md` 明确：① 校验前清理/忽略工作区中对 `_index.md` 的意外改动；② `repositoryIssues()` 与 `consolidationIssues()` 均显式跳过 `_index.md`；③ 全部校验通过后再调用 `syncMemoryIndex` 重建并提交 `_index.md`，且其 I/O/Git 失败按宿主基础设施错误中止而不退回模型修复。
- **`R1-C2`（accepted）**：核实 `tool-references.ts` L680 剥离 `complete_message`、`retained-instructions.ts` L67 未识别 `snippet_truncated` 且 canonical `docs/specs/gateway/global-agent.md` L401 规定完整内容不输出冗余完整标记。已在 `design.md` §现状分析、§既有约束、§关键决策 3、§接口与数据流 M1.2、§Milestones M1 明确区分 wire 层与模型可见层，并将 `retained-instructions.ts` 纳入 M1（预览不入完整指令缓存也不触发 `instructions_incomplete`）；同时重写 `specs/gateway/global-agent.md`，改为 `MODIFIED` 既有 `Agent 可搜索并回查允许访问的聊天历史`，消除与 canonical L401 的冲突。
- **`R1-W1`（accepted）**：核实 `conversation-actions.ts`（L120 外部终态更新、L344 会话分支复制）及 `messaging.ts` L1186 客户端 `GET /im/v1/messages/search` 共享调用 `searchMessages()`。已在 `design.md` 将 `conversation-actions.ts` 纳入 M1 同步落点，并在 `searchMessages()` 引入 `mode?: 'literal' | 'lexical'`（默认 `'literal'` 供 `messaging.ts` 保持零回归，`work.ts` 传 `'lexical'`），同步澄清 `## 五端对齐矩阵`。
- **`R1-W2`（accepted）**：核实 `packages/product-contracts/src/runtime-product-call.ts` L31 与 `work.ts` L393–416 v2 快照比对逻辑。已将 `runtime-product-call.ts` 纳入 M1，明确 `work.ts` 升至 `version: 3` 快照并严格兼容 v1/v2 存量游标，补齐 `alternates` 非 `search`/缺 `query`/空白/超 6 项返回 `400 invalid_arguments`。
- **`R1-W3`（accepted）**：核实 `memory-documents.ts` L128–132 初始种子与 L381 文案及 `dreaming.ts` L154–162 `isInitialSeedMemory()`。已在 `design.md` §现状分析、§关键决策 7、§接口与数据流 M2.3、§Milestones M2 补充更新三类角色初始种子（去除 `## Topics`）、修正 L381 文案，并更新 `isInitialSeedMemory()` 忽略 `_index.md` 且兼容新旧种子标记。
- **`R1-W4`（accepted）**：核实跨页去重至未触及既有实体页会被仅查本批触及页的策略误拦。已在 `design.md` §关键决策 5、§接口与数据流 M2.2、§Milestones M2 与 `specs/gateway/agent-capabilities.md` 放宽为检查全仓现存合法活跃主题页及 `completed/` 页，并明确 `dreaming-agent.ts` L153 将 `start.head` 透传进 `consolidationIssues()`。
- **`R1-W5`（accepted）**：核实 `navigation()` 固定输入不参与预算收缩循环且 `MemoryDocuments.open()` 处于前台只读热路径。已在 `design.md` §关键决策 6、§接口与数据流 M2.1、§Milestones M2 与 `specs/gateway/agent-capabilities.md` 为预注入 `_index.md` 设定 `<= 4,000` 码元硬截断与缺文件内存兜底，并限定 `open()` 懒补建仅在非只读干净仓 `try/catch` fail-soft 执行。
- **`R1-W6`（accepted）**：核实 `document-memory.ts` L176 与 3B 存在指令张力且三态角色目录不同。已在 `design.md` §接口与数据流 M2.4、§Milestones M2 与 `specs/gateway/agent-capabilities.md` 同步收窄 L176 首句并按 `personal` / `global_expert` / `single_thread_expert` 三态分叉能力地图。
- **`R1-R1`（accepted）**：已在 `design.md` §关键决策 2、§接口与数据流 M1.1 明确单表达式 FTS5 `AND` 语义与 `terms.length === 0` 过滤直出排序/开头 1,200 字片段逻辑。
- **`R1-R2`（accepted）**：已在 `design.md` §关键决策 7、§接口与数据流 M2.3 明确 `MEMORY.md` 4 项硬校验与其余模块中英双语软引导边界。
- **`R1-R3`（accepted）**：已记录仓库无关基线坏链状态，本 unit 自身产物经核验无坏链与平台矩阵违规。

---

## Round 2

### Metadata

- **reviewer_target**: `docs/changes/feat-860-memory-and-message-search/` (`design.md`, `specs/gateway/global-agent.md`, `specs/gateway/agent-capabilities.md`, `design-review.md` Round 1 `Author Resolutions`)
- **reviewer_identity**: Independent Gate 2 `change-design-reviewer` subagent (`619ec466-f011-4445-ba42-337bb681421a`), incorporating `agent-context-review` (Design Mode)
- **review_mode**: `delta`
- **mode_reason**: Revisions are bounded to closing all Round 1 issues (`R1-C1`, `R1-C2`, `R1-W1`–`R1-W6`) and recommendations (`R1-R1`–`R1-R3`) across `design.md` and the two gateway delta-specs, introducing targeted interface refinements (`mode: 'literal' | 'lexical'`, `version: 3` cursor snapshots, `runtime-product-call.ts`, `retained-instructions.ts` snippet guard, `_index.md` pre-validation reset/skip & 4,000-char cap, full-repo hard-anchor survival, and `MODIFIED` reconciliation of canonical `global-agent.md`). Core requirements (`spec.md`), `eval-and-decision-analysis.md`, milestone split, built-in skill inventory, and prototype boundary remain unchanged (`retained_from: Round 1`).
- **started_at**: `2026-12-04T01:24:41+09:00`
- **completed_at**: `2026-12-04T01:30:05+09:00`
- **duration**: `5m 24s`

### Verdict

**Approved** — **0 CRITICAL, 0 WARNING**, 0 Recommendations.

### Coverage 与证据

1. **变化范围与波及面核查（`delta`）**
   - **M1 改动与波及面**：核对 `design.md`（§现状分析 L11–18、§既有约束 L32、§可复用能力 L38–39、§关键决策 1–3 L83–94、§接口与数据流 M1.1–M1.2 L117–182、§五端对齐矩阵 L244–247、§Milestones M1 L294）与实际代码 `apps/im-server/src/message-search.ts`、`messaging.ts`（L1186）、`work.ts`（L354, L393–416, L492, L550–593）、`conversation-actions.ts`（L120, L344）、`packages/product-contracts/src/runtime-product-call.ts`（L31）、`packages/personal-assistant/src/tool-references.ts`（L680–684）及 `packages/dsh-integration/src/policy/retained-instructions.ts`（L60–90）：
     - `searchMessages(..., { mode?: 'literal' | 'lexical' })` 默认 `'literal'`，使 `messaging.ts`（`GET /im/v1/messages/search`）与 `work.ts` `action="read"` 零改动，`work.ts` `action="search"` 显式传 `'lexical'`，单表达式内 `AND` + 特殊串字面兜底 + 无词过滤直出均闭合；
     - `conversation-actions.ts`（L120 外部终态更新与 L344 会话分支批量复制）已纳入 `syncMessageFts` / `syncMessagesFts` 全写点清单；
     - `runtime-product-call.ts` 已补入 M1 范围；`work.ts` 快照升至 `version: 3` 并对 v1/v2 存量游标完整向后兼容；
     - IM wire 层（`complete_message: false` + `snippet_truncated: true`）与经 `tool-references.ts` L680 投影后的模型可见层（省略 `complete_message`，保留 `snippet_truncated: true`，不造伪 `partial`）清晰分层，且 `retained-instructions.ts` 显式忽略 `snippet_truncated: true` 预览（不入完整指令缓存、不置 `incomplete = true`）。
   - **M2 改动与波及面**：核对 `design.md`（§现状分析 L19–25、§关键决策 5–7 L100–109、§接口与数据流 M2.1–M2.4 L186–238、§Milestones M2 L295）与实际代码 `packages/dsh-integration/src/knowledge/memory-documents.ts`（L127–134, L170–174, L279–305, L313–344, L381, L477–546）、`dreaming-agent.ts`（L100–136, L151–183）、`dreaming.ts`（L154–162, L630–658）及 `document-memory.ts`（L168–177）：
     - 校验前清理/恢复工作区中对 `_index.md` 的意外未提交改动，`repositoryIssues()` 与 `consolidationIssues()` 均显式跳过 `_index.md`，通过后由 `syncMemoryIndex(library)` 重建并提交（自身 I/O/Git 故障按基础设施错误中止且不推回模型），彻底闭合 `completed/` 搬迁、重命名与删页死锁；
     - Dreaming 预注入 `_index.md` 施加 `<= 4,000` 码元硬截断与缺文件内存生成兜底；`MemoryDocuments.open()` 懒补建限定在 `fs.sandboxMode !== 'read-only'`、`.git` 可用且仓干净时 `try/catch` fail-soft 执行；
     - `MemoryDocuments.open()` 三类角色初始种子移除 `## Topics`，`isInitialSeedMemory()` 忽略 `_index.md` 并兼容新旧种子标记，`memory-documents.ts` L381 报错文案同步修正；
     - `consolidationIssues(beforeVersions, initialDirtyPaths, startHead)` 由 `dreaming-agent.ts` L153 透传 `start.head`，硬锚点存活检查覆盖全仓现存合法活跃主题页及 `completed/` 页，消除跨页去重至未触及页的误报。
   - **Delta-Spec 与自动化校验**：
     - `specs/gateway/global-agent.md`：已取消冲突的 `ADDED Requirement`，改为 `MODIFIED` 既有 `Agent 可搜索并回查允许访问的聊天历史`（完整保留 canonical L378–408 全部 6 条适用 Scenarios 并与 L401 “完整内容无需重复的完整状态标记”一致）与 `Global 的话题按一等 target 独立收发，未关注的话题不进 Inbox`（完整保留 4 条 Scenarios）。
     - `specs/gateway/agent-capabilities.md`：完整保留 3 条 `MODIFIED Requirements` 的全部既有适用 Scenarios（3 + 3 + 11 条），并同步落实前台三态角色地图与 L176 消歧、`4,000` 码元 `_index.md` 预注入上限、`_index.md` 校验豁免及宿主刷新失败边界、硬锚点全仓现存主题/完结页存活判定。
     - `scripts/check_platform_parity.py --head-ref unit/feat-860-memory-and-message-search` 对更新后的 `design.md` 与 M1/M2 代码路径列表复测通过（`platform parity check passed: 6 changed file(s) verified against origin/develop`）。
   - **Agent Context Review（设计模式复查）**：前台 `document-memory.ts` L169（3A）/ L170–175（三态角色极简能力地图 + 2 句自主判断原则）/ L176（收窄读页句消除张力）与 `search_messages` 实际模型可见 JSON（无冗余 `complete_message`、截断带 `snippet_truncated: true`）以及 Dreaming 4,000 码元有界 `_index.md` 预注入均语义清晰、无指令冲突、无 `proactivity-signals.md` 泄露且保护 Prompt Cache 前缀。
2. **未变化项（`retained_from: Round 1`）**
   - `spec.md`、`input/eval-and-decision-analysis.md` 需求与决策追溯、架构依赖红线、内置 Skills 受影响清单（`nano-memory` 与 `nanoassistant-docs`）、原型边界判定、审查编组安排与无一次性部署迁移结论均未发生实质变化，沿用 Round 1 核查证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核查证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 校验前清理 `_index.md` 意外未提交改动；`repositoryIssues()` 与 `consolidationIssues()` 跳过 `_index.md`；通过后 `syncMemoryIndex` 重建提交且宿主故障不退回模型 | 核查 `design.md` L104–105, L191–195, L295 与 `specs/gateway/agent-capabilities.md` L99，闭环覆盖 `completed/` 搬迁、删页/重命名、bash 误改与宿主 I/O 失败全分支 | **closed** |
| `R1-C2` | 区分 IM wire 层与 `tool-references.ts` 模型层（省略 `complete_message`，保留 `snippet_truncated: true`）；将 `retained-instructions.ts` 纳入 M1；重写 `specs/gateway/global-agent.md` 为 `MODIFIED` 既有搜索 Requirement | 核查 `design.md` L18, L32, L38, L92–94, L153–155, L294 与 `specs/gateway/global-agent.md` L7–38（对比 canonical L378–408 全部 6 条 Scenario 完整保留且无 L401 冲突） | **closed** |
| `R1-W1` | 将 `conversation-actions.ts`（L120/L344）纳入 M1 写点同步；`searchMessages()` 引入 `mode?: 'literal' \| 'lexical'`（默认 `'literal'` 隔离 `messaging.ts`）并澄清五端对齐矩阵 | 核查 `design.md` L13–14, L83–86, L136, L142, L244–247, L294，客户端 `GET /im/v1/messages/search` 与分支写入落点均已覆盖且 `check_platform_parity.py` 通过 | **closed** |
| `R1-W2` | 将 `runtime-product-call.ts` 纳入 M1；`work.ts` 游标升至 `version: 3` 并完整兼容 v1/v2；补齐 `alternates` 非 `search`/缺 `query`/空白/超 6 项 `400` 校验 | 核查 `design.md` L15–16, L145–149, L294 与 `specs/gateway/global-agent.md` L15, L26–27，线协议、游标兼容与参数互斥均闭合 | **closed** |
| `R1-W3` | 更新 `MemoryDocuments.open()` 三类角色初始种子移除 `## Topics`；更新 `isInitialSeedMemory()` 忽略 `_index.md` 并兼容新旧种子；修正 `memory-documents.ts` L381 报错文案 | 核查 `design.md` L21–22, L108, L208–212, L295，新仓种子、空白建档快通道与 L381 文案一致无冲突 | **closed** |
| `R1-W4` | 硬锚点存活放宽为全仓现存合法活跃主题页及 `completed/` 页；明确 `dreaming-agent.ts` L153 透传 `start.head` 至 `consolidationIssues()` | 核查 `design.md` L100–102, L200–205, L295 与 `specs/gateway/agent-capabilities.md` L99，合法跨页去重至未触及既有页不再误报 | **closed** |
| `R1-W5` | Dreaming 预注入 `_index.md` 施加 `<= 4,000` 码元硬截断与缺文件内存兜底；`open()` 懒补建限定非只读干净仓且 fail-soft | 核查 `design.md` L104–105, L196–198, L223, L295 与 `specs/gateway/agent-capabilities.md` L87，固定输入容量与前台只读热路径均受保护 | **closed** |
| `R1-W6` | 收窄 `document-memory.ts` L176 首句消除与 3B 冲突；按三态角色分叉能力地图并屏蔽单会话专家的主动性/观察池文案 | 核查 `design.md` L24, L225–229, L295 与 `specs/gateway/agent-capabilities.md` L12，前台三态角色上下文一致无张力 | **closed** |

（附：Round 1 全部 3 条可选建议 `R1-R1`、`R1-R2`、`R1-R3` 亦已落实并核实。）

### Issues

无（0 CRITICAL / 0 WARNING）。

### Recommendations

无。
