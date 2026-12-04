# feat-860-memory-and-message-search: Review

## 范围与版本

- 本次问题与需求/设计位置：
  - 需求：[spec.md](spec.md)
  - 技术方案：[design.md](design.md)
  - 批准的 delta-specs：[specs/gateway/global-agent.md](specs/gateway/global-agent.md)、[specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)
  - 四个强制审查问题：① M1 IM 词法检索底座完整闭合与客户端隔离；② M2 长期记忆架构、`_index.md` 防死锁闭环、硬锚点存活校验、`MEMORY.md` 5 模块与 `minSourceTokens=2000`；③ Agent Context 实际模型可见载荷独立核查（前景三角色快照、Prompt Cache 前缀稳定性、`search_messages` 工具定义与投影 JSON、Dreaming 系统/首轮输入含正常与超限截断 `<memory_index>`、内置 Skills）；④ 归并后 canonical specs 校对与文档完整性检查。
- 实际 executed_base / validated_at：
  - `executed_base`: `616b657e8112099fd7f39a883e408cfd2d84ea93`（`origin/develop`）
  - `validated_at`: `0548cff2cad774dac1730aad4bb99c15310067f9`（分支 `unit/feat-860-memory-and-message-search`，51 files changed, +3634/-214，工作区干净）
- 最终 effective_base / effective_through 与保留依据：
  - `effective_base`: `616b657e8112099fd7f39a883e408cfd2d84ea93`
  - `effective_through`: `0548cff2cad774dac1730aad4bb99c15310067f9`（审查期间未修改代码，全量 diff 与实测证据均直接对应冻结版本）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| **Q1. M1 正确性与完整性**：`messages` / `message_interactive` 全写/改/删点同步与启动幂等回填、`mode: 'literal' \| 'lexical'` 客户端隔离、纯 TS 双语预分词、单表达 `AND` + BM25、`alternates` 校验与 RRF(`k=60`)、字面兜底、无词过滤排序、温和近因、团队平权/`system` 降权、`memoryRange` 前置过滤、v1/v2/v3 游标兼容、`runtime-product-call.ts`、`tool-references.ts` 与 `retained-instructions.ts` 预览隔离 | `change-code-review` · 独立审查者 · full | **pass**（2 项非阻断观察 F-01 / F-02） | 1. 全量扫描 `apps/im-server/src/` 全部 `INSERT/UPDATE/DELETE` 语句，确认所有文本/卡片落点（`message-records.ts` L124/L142/L453、`interactions.ts` L89/L168、`conversation-actions.ts` L132/L361、`server.ts` L525、`worker-permission-cards.ts` L101、`task-context-access.ts` L152、`db.ts` L80/L305）均已同步 `messages_fts`，全部删除落点由 `trg_messages_fts_delete`（`schema.sql` L1077–1081）覆盖，其余 `UPDATE messages` 仅改非文本元数据列。<br>2. `messaging.ts` L1186 默认 `mode: 'literal'` 零回归；`work.ts` L518 仅 `action === 'search'` 切 `mode: 'lexical'`；v1/v2/v3 游标校验（`work.ts` L430–440）、`alternates` 参数校验（`work.ts` L202–221）、`runtime-product-call.ts` L31、`tool-references.ts` L680 剥离 `complete_message` 且保留 `snippet_truncated: true`、`retained-instructions.ts` L69–72 跳过截断预览均已逐行核实。<br>3. 独立执行测试：`npx vitest run apps/im-server/tests/lexical-message-search.test.ts apps/im-server/tests/conversation-search.test.ts packages/product-contracts/tests/runtime-rpc.test.ts packages/personal-assistant/tests/tool-references.test.ts packages/dsh-integration/tests/retained-instructions.test.ts` 全绿；`pytest tests/contract/test_runtime_dependency_contract.py` 15/15 通过。 |
| **Q2. M2 正确性与完整性**：`_index.md` 生成/提交/排除、Dreaming `tools/pre-execute` 禁写、校验前清理与豁免防死锁、`syncMemoryIndex` 宿主故障直抛不回弹、`<= 4,000` 有界预注入与缺失兜底、`open()` 非只读干净仓 fail-soft 补建、全仓硬锚点存活 diff 校验（`startHead` 透传/跨页去重/`completed/` 迁移/显式撤回理由）、`MEMORY.md` 5 模块种子与校验（动态区 `<= 2,500`、未触及旧页兼容、触及 `## Topics` 拦截、L509/原 L381 文案修正）、`completed/` 32K 上限与 >16K 文案、`minSourceTokens=2000` 与 `isInitialSeedMemory` | `change-code-review` · 独立审查者 · full | **pass**（1 项非阻断观察 F-03） | 1. 逐行核查 `memory-index.ts`、`memory-anchors.ts`、`memory-documents.ts`、`dreaming-agent.ts`、`dreaming.ts`、`knowledge.ts`：`tools/pre-execute`（`dreaming-agent.ts` L116–117）对规范化后的 `_index.md` 拦截 `write`/`edit`；校验前 `discardIndexWorkingTreeChanges()`（L174）且 `repositoryIssues()`/`consolidationIssues()`/`observeBatch()` 跳过 `_index.md` 彻底杜绝删/移页死锁；`syncMemoryIndex()`（L181）于校验通过后确定性提交并在宿主 I/O 或 Git 故障时直抛中止；`open()`（`memory-documents.ts` L169–181）严格门控 `gitReady && fs.sandboxMode !== 'read-only'` + 仓干净 + 存在二级页且 `try/catch` fail-soft。<br>2. 硬锚点校验（`memory-documents.ts` L678–718 & `memory-anchors.ts`）从 `startHead` 抽提被改/被删既有活跃主题页锚点并与全仓现存合法活跃页及 `completed/` 并集比对（排除 `timeline/`、`work-history/`、`MEMORY.md`、`_index.md`、`proactivity-signals.md`），放行未触及规范页去重与显式撤回理由。<br>3. `DEFAULT_DREAMING_SCHEDULE.minSourceTokens = 2000`（`knowledge.ts` L24）；`isInitialSeedMemory()`（`dreaming.ts` L165–177）忽略 `_index.md` 并兼容新旧种子标记。<br>4. 独立执行测试：`npx vitest run` 覆盖 12 份定向测试（70/70 passed）及 `dreaming-runtime.test.ts`、`dolphinbench-evaluation.test.ts`、`evaluation-runtime.test.ts`（15/15 passed）。 |
| **Q3. Agent Context 审查**：亲自读取实跑出站模型可见载荷——前景三角色系统/运行时快照、Prompt Cache 前缀稳定性、`search_messages` 工具定义与投影 JSON、Dreaming 系统/首轮输入（正常缺文件兜底 & >4,000 截断 `<memory_index>`）及内置 Skills | `agent-context-review` · 独立审查者 · 实施模式（受控 provider 实际出站请求 + 真实 `Work`/`ToolReferences` 投影 + 静态 Skill 全文通读） | **pass**（无阻断或非阻断缺陷） | 1. 在 scratch 目录执行一次性捕获脚本（`inspect-context.mts`，不污染 worktree），直接读取出站 `llm/stream` 载荷与投影 JSON（原件留存于本机 scratch `captured-context.json`）：<br>   - **前景三角色快照**：`pa`、`paHuge`（磁盘 `_index.md` 12,322 字 + 含 `SECRET_SIGNAL_DO_NOT_LEAK` 观察池）、`global_expert`、`single_thread_expert` 全部实读确认：3A 授权边界与 3B 自主判断原则语义清楚无冲突；目录按三角色精确隔离（`single_thread_expert` 不含 `proactivity-signals.md` 说明与 `## 主动性与介入偏好` 种子）；`paHuge` 常驻快照不含 `<memory_index>`、不含 `contact-00`、不含 `SECRET_SIGNAL_DO_NOT_LEAK`；同一窗口跨 4 次 PA 调用（含 Dreaming 更新磁盘 `MEMORY.md` 并生成 `_index.md` 后）`system`、`messages[0]`、`messages[1]` 字节级完全一致（Prompt Cache 前缀零破坏）。<br>   - **`search_messages` 工具定义与模型可见投影 JSON**：实读工具定义 JSON，参数 `alternates`（`maxItems: 6`, `minLength: 1`）互斥约束与 1,200 字截断指引清晰；实读经 `Work` + `ToolReferences.result` 产出的模型可见 JSON：超长命中（`dd99daf0`）围绕 `"Blue Bottle"` 居中截取且两端补 `…`、带 `snippet_truncated: true`、省略 `complete_message`、无伪 `partial`；短命中（`670e9d7f`，`agent`）排在更早 `user` 命中前且无冗余标记；最新 `system` 通知（`f61b0f52`）降权排至末尾。<br>   - **Dreaming 整合输入**：实读系统提示（`messages[0]`，17,093 字，固定规则与批次材料严格分离）与首轮用户消息（`messages[1]`）：空仓缺 `_index.md` 时内存即时生成 `_No secondary memory pages yet._` 无 `ENOENT`；12,322 字大仓 `_index.md` 精确按行边界截断至 **3,880 字**（`<= 4,000`）并附 `... truncated; read full catalog at <root>/_index.md`，且 `<memory_index>` 不含 `proactivity-signals.md` 或 `timeline/daily/`。<br>   - **内置 Skills**：通读 `packages/personal-assistant/assets/skills/nano-memory/SKILL.md` 与 `nanoassistant-docs/references/skills-tools-memory.md`，与运行时提示完全一致，无过时 `## Topics`（仅标明已退役）、无 `timeline/daily/` 溢出旧指引、无 `not user authorization` 旧措辞、`minSourceTokens = 2000` 准确。<br>2. **验证深度限制**：本次验证为受控 provider 实际出站输入与确定性装配/投影核查，未执行真实外部大模型 500 轮长程记忆 A/B 评测（按 `design.md` Runbook，该评测属交付后独立活动，不阻塞本 unit 合并）。 |
| **Q4. Delta-spec 归并校对**：核对 `docs/specs/gateway/global-agent.md` 与 `docs/specs/gateway/agent-capabilities.md` 与批准 delta-spec 的一致性、既有 Scenarios 保留、冲突条款排查与 `scripts/docs-check` | `change-code-review` · 独立审查者 · corrected-delta | **pass**（aligned，1 项措辞清晰度观察 F-02） | 1. 逐条比对两份 delta-spec 中全部 5 项 `MODIFIED Requirements`（`global-agent.md` 2 项、`agent-capabilities.md` 3 项），与归并后 canonical spec 正文 100% 精确匹配，所有既有适用 Scenarios 完整保留。<br>2. 全量检索 `docs/specs/gateway/`，无残留 `Topics`、`minSourceTokens=600`、`timeline/daily` 主题溢出或 `不增加业务授权` 等冲突旧条款。<br>3. `./scripts/docs-check` 通过（`documentation integrity passed: 249 maintained Markdown sources, 75 required routes`）；`python3 scripts/check_platform_parity.py --base-ref 616b657e8112099fd7f39a883e408cfd2d84ea93 --head-sha 0548cff2cad774dac1730aad4bb99c15310067f9` 通过（`51 changed file(s) verified`）。 |

## Findings 与关闭

本次审查**无阻塞（blocking / high / medium）存活 findings**。以下 3 项为低严重度非阻塞（non-blocking / optional）观察，供后续迭代参考，不影响当前交付：

- **F-01（low / non-blocking · CONFIRMED）**
  - **位置**：`apps/im-server/src/lexical-search.ts:243-269`（`extractSnippetWindow`）
  - **触发条件**：当某条超过 1,200 字符的长消息仅通过英文 Porter 词干变形命中（例如查询 `"deploying"`，正文中在偏移 2,000 处出现的是 `"deployed"` 而未出现字面 `"deploying"`）时，`extractSnippetWindow` 仅按原查询串及 `tokenizeSearchTokens` 字面词元执行 `indexOf`，未做词干匹配，导致 `matchIndex = -1` 并回退截取开头 1,200 字符，预览片段可能未包含命中的变形词位置。
  - **影响**：召回与排序本身正确，Agent 仍可通过 `snippet_truncated: true` 与 `read_messages(message_id=...)` 读回全文；仅在纯词干变形且命中位置远离消息开头时降低首屏预览命中可读性。
  - **建议与处置**：可选改进（非阻塞）— 后续可在 `extractSnippetWindow` 兜底阶段对长度 >= 4 的拉丁词元做前缀/词干近似定位；当前不阻断合并。

- **F-02（low / non-blocking · CONFIRMED · delta-spec wording clarity）**
  - **位置**：`docs/specs/gateway/global-agent.md:388-390`（`Scenario: 最近和筛选`）对照 `apps/im-server/src/message-search.ts:107-109, 185-203`
  - **触发条件**：`Scenario: 最近和筛选` 将「选择最新优先（`sort="recent"`）」与「仅按参与者/时间范围无查询词筛选（默认 `sort="relevance"`）」合写在同一 `WHEN` 中，并在 `THEN` 括号内注明「`system` 系统通知仍排在同等相关条件正常成员消息之后」。实际实现中，默认 `sort="relevance"` 的无词筛选确实将 `system` 降权（`message-search.ts:108`），而显式 `sort="recent"`（无论有词或无词，L109/L196）严格按消息时间倒序、不对 `system` 降权（与 `global-mode.ts:187`「`recent orders by message time`」及 `design.md:152` 一致）。
  - **影响**：运行时行为符合 `design.md` 与工具说明，仅 spec 括号短语对显式 `sort="recent"` 的边界读起来略有歧义。
  - **建议与处置**：可选文档微调（非阻塞）— 后续编辑时可将括号文字细化为「默认相关性无词筛选下 `system` 通知仍排在正常成员消息之后，显式 `recent` 严格按消息时间倒序」。

- **F-03（low / non-blocking · CONFIRMED）**
  - **位置**：`packages/dsh-integration/src/knowledge/memory-index.ts:140-166`（`collectCatalogMarkdown`）
  - **触发条件**：`buildMemoryIndex(root, role)` 与 `hasSecondaryCatalogPages(root, role)` 作为导出函数，在内部比较 `await realpath(abs) === abs` 前未先对入参 `root` 执行 `await realpath(root)`。如果外部调用方直接传入含符号链接前缀的路径（例如 macOS 下未经 `realpath` 的 `/var/folders/...`），`abs` 与 `realpath(abs)`（`/private/var/folders/...`）不等会导致所有文件被静默跳过。
  - **影响**：当前生产调用链全部经由 `MemoryDocuments.root` 传入（已在 `MemoryDocuments.open()` L129 执行 `await realpath(workspace)`），运行时不受影响；仅在未来有独立工具或测试直接传未规范化路径调用 `buildMemoryIndex` 时存在潜在静默空索引风险。
  - **建议与处置**：可选 1 行加固（非阻塞）— 在 `collectCatalogMarkdown` 入口先取 `const canonicalRoot = await realpath(root)` 再拼接 `abs`。

## 流程收口

- **重要目标和关键设计覆盖**：
  - `spec.md` 全部 7 组 Requirements（24 条 Scenarios）及 `design.md` 全部 8 项关键决策与 M1/M2 退出标准均已核实落地并具备对应自动化回归保护。
  - 架构红线（`test_runtime_dependency_contract.py` 15/15）、五端契约一致性（`check_platform_parity.py` 51 files verified）、零新工具/零向量约束、Prompt Cache 前缀不变性、`proactivity-signals.md` 隔离均已实测证实。
- **开放问题 / pending / inconclusive**：无（交付后 3 人 × 前 500 轮长程记忆 A/B 评测按 `design.md` 约定属交付后独立评测活动，不属当前 Gate 4 阻塞项）。
- **最终 delta 校对**：**aligned**（`docs/specs/gateway/global-agent.md` 与 `docs/specs/gateway/agent-capabilities.md` 与批准 delta-specs 100% 精确一致，无冲突条款，`./scripts/docs-check` 通过；仅 1 处非阻塞措辞清晰度观察 F-02）。
- **版本变化后保留 / 补验的判断与依据**：受审代码、Prompt/Context 与 canonical specs 均冻结于 `0548cff2cad774dac1730aad4bb99c15310067f9` 且后续零改动；仅按 `tests/contract/test_test_naming_and_size_contract.py` 的单文件 400 行软上限，将新建测试 `long-horizon-memory-architecture.test.ts`（552 行）等价拆分为 `long-horizon-memory-rules.test.ts` 与 `long-horizon-memory-runtime.test.ts`，并执行 unit 归档与提交本报告，全部 4 项 Gate 4 结论完整保留（`retained`）。
- **测试资源回收结果**：审查未启动任何常驻或隔离栈服务；临时上下文捕获脚本在 `finally` 中回收了全部临时目录与 `RuntimeClient` 子进程，仅在审查者会话专属 scratch 目录保留脱敏捕获样本，受审 worktree 保持零未跟踪测试文件（仅新增本报告 `review.md`）。
- **交付范围与剩余事项**：Gate 4 代码与 Context 联合审查 **通过（APPROVED）**；无阻塞项，可进入最终收口与交付流程。
