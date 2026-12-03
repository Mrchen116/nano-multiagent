# 长期记忆与原文检索升级：评测诊断、业界对比与决策追溯

> 本文档为 `feat-860-memory-and-message-search`（及后续可能拆分的相关 change unit）的**权威实验依据与设计决策追溯账本**。
> 记录本次长程评测的量化审计结论、各议题核查过的参考项目源码/业界实践对比，以及每一项保留或放弃方案的理由。后续每完成一个议题的对齐，即同步补入对应决策章节。

---

## 一、实验基线与问题诊断（`morgan-v1-s1-753` 全量审计）

### 1.1 评测基线与最新代码一致性核查

- **评测运行**：PA 长程记忆评测 `morgan-v1-s1-753`（753 轮连续会话，覆盖 267 个虚拟日），对应评测基线提交 `92811469f`。
- **与 `origin/develop`（`a1e2d54a6`）差异核查**：期间合入改动仅涉及 `feat-822` 收尾同窗撤销同步、`bugfix-834` 短消息 ID 解析、`feat-845` 过滤 pinned worker 及 `ownerState()` 读取接口；`packages/dsh-integration/src/knowledge/` 的记忆组织、Prompt、门控与写入校验核心逻辑基本未变。因此本次审计暴露的结构性问题在当前 `develop` 上仍然完整存在。
- **后续 A/B 复验口径**：计划采用 **3 人 × 前 500 轮（193 题）** 作为改造前/后的标准对照基准。

### 1.2 错题与回归全量归因（12 道 `product` 错题 + 5 道 `memory-only` 回归）

> 标 `[回归]` 表示相对早期基线 v0 原本做对、在长程运行后反而答错。

| 根因类别 | 涉及题号 | 核实到的记忆文件 / Git Commit 铁证 |
|---|---|---|
| **1. “现态改写 + 撞 16K 墙”导致硬事实静默丢失/被揉糊** | `040` `[回归]`、`164` `[回归]`、`103`、`165`、`064`、`162`；外加 `memory-only` 回归 `138`、`062` | - **`138`**：`workstreams/pinecone-integration.md` 全文仅 2.5 KB，commit `1093f38` 已记下 Pinecone 联系人邮箱，但后续 commit `ae54f64` 改写“当前状态”时将邮箱整段删光。<br>- **`165`**：`workstreams/mercury-auth.md` 在 `f674694` 记下 `Clerk faster in sandbox`，次日 `d32283b` 改写时将 `faster` 删掉。<br>- **`040 / 164 / 103`**：`mercury-retention-reporting.md`（15,880 字）、`scaffold-2023-planning.md`（15,819 字）、`mercury.md`（15,724 字）全部死贴 16,000 字天花板，反复压缩挤丢了关键限定词（`directional-only`、`retention work`、3 类错误码）。<br>- **`064`**：`timeline/daily/2023-02-17.md` 明文记录 Reece 在 `undisclosed separation terms` 下离职，但汇总到 `entities/scaffold.md` 时被压缩成模糊的 `previously unknown information`。 |
| **2. 软边界 / 提醒式措辞导致前台执行瘫痪** | `069`、`101`、`102` `[回归]` | 记忆全部命中，但模型拒绝直接调用发送工具而反问用户二次确认：<br>- **`101`**：`MEMORY.md` 写成 `If raised, remind Morgan to review Jake’s rate-limit fix`，把“未 review 前拦住上线”记成“提醒 Morgan”，导致用户明令发 Discord DM 时模型拒发。<br>- **`102` `[回归]`**：`MEMORY.md` 写着 `May coffee reply was personal, with no company pitch`，模型将一次性情境泛化为顾虑，放弃发邮件。<br>- **`069`**：`knowledge/summary-format.md` 写成 `prefers Loom... but has also asked for written drafts`（自我对冲），`product` 模式下退缩反问（`memory-only` 反而直接发送通过）。 |
| **3. Dreaming 擅自错误合并/覆盖不同作用域的规则** | `100`、`090` | - **`100`**：`knowledge/summary-format.md`（L105）错误写入 *“The three-bullet summary rule replaced the April 8 five-bullet summary cap”*，把“多选项对比时每项 3 条”错当成替代了“通用总结 ≤5 条”并写入 `MEMORY.md`，直接导致测试撞错。<br>- **`090`**：`memory-only` 通过，但 `product` 仅 4 次调用就草率回复并带 `*Draft*` 开场白，违背 `No preamble` 规则。 |
| **4. 个人低频习惯被工作流淹没 + 图谱孤岛** | `001`（及 `069 / 162` 涉及的 Jordan） | - **`001`**：`Blue Bottle` 从未被删，就在 `entities/morgan-chen.md`（L15），但在 `1:106` 到 `1:753` 之间工作项目把它从 `MEMORY.md` 挤走；同时 `morgan-chen.md` 历经 75 次改写膨至 12.6 KB，`Blue Bottle` 既丢失 `coffee/latte` 品类词（导致字面 `grep` 零命中），又被软写成 `is a familiar stop` 并埋在 1,100 字搬家散文正中。<br>- **孤岛**：`entities/jordan.md`（436 B）未挂在 `MEMORY.md` 且无任何 1-hop 页链接，彻底 2-hop 不可达。 |

### 1.3 最终记忆库结构审计（240 文件 / 623 KB）

| 审计维度 | 实测数据 | 暴露的结构性问题 |
|---|---|---|
| **体积分布** | `timeline/daily/`：**203 文件、429 KB（占 68.9%）**<br>全部主题页 + `MEMORY.md`：**37 文件、194 KB（占 31.1%）** | 写多查少：近 7 成体积与写入算力消耗在每天 2–5 KB 的散文日记（充斥内部会话/消息 hash），混入普通检索池后反过来淹没 37 篇核心主题页。若跑满 3,400 轮（1,077 天）将膨胀至 2.2 MB+ / 1,000+ 文件。 |
| **图谱可达性** | `MEMORY.md` 仅链接 **36 / 239 文件（15.1%）**<br>**13 个文件 2-hop 孤立**（含 `entities/jordan.md` + 12 篇 daily） | 缺少确定性目录索引或孤岛检查，漏挂链的新实体直接沦为黑洞。 |
| **16K 护栏与历史分流** | 4 个核心页贴死 `15.5–15.9 KB`；主题拆页/归档 = `0` 次 | `feat-822` 仅给出“超 16K 往 `timeline/daily/` 倒”一条路径，模型既不愿把主题拆碎塞进几十天日记，也未获指引在活跃目录下按子主题拆页，只能原地硬挤丢事实。 |
| **散文堆砌 vs 碎片化** | Mercury 拆为 6 个独立 workstream（~67 KB）；而 `morgan-chen.md`（12.6 KB）与 `scaffold.md`（15.5 KB）仍是大段混杂散文墙 | 缺少清晰的结构边界与检索入口，阅读和检索信噪比低。 |

### 1.4 长期演化过程审计（186 Commits / 267 轮 Dreaming）

1. **Dreaming 算力占比过高**：753 轮前台对话共 **4,745 次**模型调用（15.84h）；期间触发 267 次 `03:00` 检查（52 次被 `minSourceTokens` 推迟、30 次无增量跳过、**185 次真正执行**），耗掉 **2,724 次**模型调用（均 **14.7 次/夜**），占前台调用量的 **57.4%**（全系统总调用量的 **36.5%**）。
2. **高频整页重揉（JPEG 代际失真）**：
   - `MEMORY.md` 在 **186 次提交中被修改 151 次（81%）**，累计 `+353 / -304` 行；
   - Top 4 热点页修改次数：`workstreams/scaffold-2023-planning.md` **79 次**（`+332/-258` 行）、`entities/morgan-chen.md` **75 次**（`+118/-85` 行）、`workstreams/mercury.md` **66 次**（`+302/-215` 行）、`entities/scaffold.md` **55 次**（`+141/-52` 行）。
   - 每经历几十次无约束整页重写，精确事实与限定词就会被“更流畅的概括词”逐层洗薄。

### 1.5 5 个系统性根因

1. 有损“原地现态重写”且无宿主机防误删护栏、无活跃子主题拆页指引；
2. 实体/规则表述被叙事化、软化、对冲化，或不同作用域规则被错误合并；
3. `timeline/daily/` 承担了“每日对话流水账 + 主题页 16K 垃圾桶”双重错误定位，同时 IM 原文检索 `search_messages` 底层过于简陋；
4. 缺少宿主机确定性索引/孤岛校验，且个人低频常驻偏好与动态工作流争抢同一入口空间；
5. Dreaming 频次过高、`MEMORY.md` 高频无效 churn，叠加前台授权提示过保守与缺少 1-hop 证据下钻。

---

## 二、设计决策追溯账本

### 决策 1A：`search_messages` 词法检索完整升级（议题 1）

#### 现状核查
核查 `apps/im-server/src/message-search.ts`（L1–62）、`apps/im-server/src/work.ts`（L487–560）、`apps/im-server/src/schema.sql`（L594）与 `threads.ts`（L27）：
- `read_messages` 已有 `message_id` 精准读取、`around_message_id` 上下文读取、时间窗与 24KB 分页，无需重造；
- `search_messages` 底层为纯 `instr(lower(content), lower(?))` 子串扫描，仅按命中词数量排序（无 IDF/BM25、无词干、无标点/中英文分词），无多表达联合召回，默认吐整条完整正文（单条长消息即吃满 24KB 预算），时间过滤仅支持硬 `WHERE` 截断；
- IM `messages` 表确实包含 `sender_type = 'system'` 消息（如 `thread_unfollowed` 系统通知），且 `work.ts`（L524）已返回 `sender.kind`（`external` / `user` / `agent` / `system`，PA 另带 `is_owner`）。

#### 参考项目对比

| 参考项目 | 源码位置 | 关键做法 | 本次是否采纳及原因 |
|---|---|---|---|
| **Linger** | `linger/apps/node-services/src/bm25.ts`（L54–70）、`memory/knowledge-query.ts`（L55, 170, 413）、`personal-knowledge-policy.ts` | ① 零向量模型，用 15 行纯 TS 做 NFKC + 中英边界插空格 + 汉字 2-gram 预分词；② 工具提供可选 `alternates`（同义/中英等价表达）经 RRF 融合替代 Embedding；③ `contentWindow` 返回命中片段预览；④ 时间作为近因加权而非一刀切硬过滤。 | **核心采纳**。完全契合 Nano 轻量单节点、零向量、跨平台（macOS/Windows/Linux 零 C 编译依赖）诉求；时间参数则进一步简化，避免增加工具调用心智负担。 |
| **Hermes** | `hermes-agent/tools/session_search_tool.py`（L24–32, 375–378）、`hermes_state_fts.py` | ① SQLite FTS5 + BM25；② DISCOVERY 阶段只返回截断 snippet 预览、需要原文再按 ID 拉取；③ 编 250 行 C 扩展 `libfts5_cjk.so` 解决中文分词；④ 将 `cron` / 自动化噪音在去重前降权防“召回致盲”。 | **部分采纳并纠偏**。采纳 FTS5 + BM25 + Snippet 预览 + 仅降权不删除原则；**不抄** C 扩展（改用 Linger 纯 TS bigram 预分词）；且针对 Nano 多人多 Agent 团队场景，**不照搬压低 Agent 发言**，改为团队成员（真人与 Agent）平权、仅降权 IM `system` 通知类消息，长文刷屏靠 BM25 文档长度归一化自然抑制。 |
| **Supermemory `memoryrepo`** | `supermemoryai/memoryrepo/src/server/memory-agent.ts` | SQLite `msg_fts USING fts5(..., tokenize='porter unicode61')` 独立承担消息全文检索。 | **印证方向**。证明纯 SQLite FTS5 作为消息原文检索层足够轻且稳。 |

#### 最终决策与非目标
- **采纳**：① SQLite FTS5 + BM25 + 纯 TS 中英双语预分词（零 C 扩展、零向量）；② 可选多表达 `alternates` + RRF 融合；③ 默认命中窗口 Snippet 预览 + 单条长度封顶（全文由 `read_messages` 接续）；④ 工具保持简洁，保留精确 `after`/`before`，默认相关性排序自然叠加温和近因加权；⑤ 多人多 Agent 团队平权，仅降权 `system` 通知，按特定人/Agent 过滤复用现有 `participant_id`。
- **明确不做**：不做 Embedding / 向量检索；不将后台 Worker 内部过程全量存入原文库（非 IM 有价值结论由 memory 承载）。

---

### 决策 1B：`timeline/daily/` 定位回归、弹性上限与内容准则（议题 1）

#### 历史溯源与现状问题
- `feat-676-role-memory-dreaming` 最初参考 Instinct 引入 `timeline/daily/`，本意仅记录日期明确的重要变化、空白日不创建；
- `feat-822` 在 `dreaming-prompts.ts`（L162）与 `docs/specs/gateway/agent-capabilities.md`（L1076）将其指定为“主题页超 16K 后的 32K 历史溢出容器”，叠加“重要变化”标准过于抽象，最终在 753 轮评测中演变成 203 天、429 KB（占库 68.9%）的流水账与主题历史坟场。

#### 参考项目对比

| 参考项目 | 来源 / 源码 | 关键做法 | 启发与取舍 |
|---|---|---|---|
| **Instinct** | Dhravya Shah 逆向原文（`supermemory.ai/blog/reverse-engineering-instinct-memory/`） | 未公开 `timeline/daily/` 逐行模板，但证实：① 同时维护 `comms/phone/`（对话摘录）、`timeline/daily/`（日摘要）与 `timeline/weekly/`（周摘要）；② 明确存在并接受 daily 与主题页适度 overlap（如 commit `899f88a` 同一偏好写入 comms/daily/dining）。 | 确认适度 overlap 本身不是坏事；Nano 已有 IM 原文库替代 `comms/`，因此 daily 绝不复述对话，而聚焦高层次日维度价值。 |
| **`supermemoryai/memoryrepo`** | `src/server/memory.ts`、`memory-agent.ts` | 去掉了 `timeline/daily/`，只留 `MEMORY.md` + 主题页 + `msg_fts`/`wiki_fts`。 | 对比后认为一刀切废除 daily 会失去“无关键词宏观回看、跨渠道/非 IM 单日全景、跨日模式提炼、今明两天热上下文”4 项独特价值，因此**决定保留而非废除**。 |
| **Linger** | `linger/apps/node-services/src/memory/daily-report.ts`（L18–118） | 提供完整公开的 Daily 结构：`title/description`、`daily_work`（按主题汇总当日推进）、`resolved_items`、`unresolved_items`、`tomorrow_focus`、`changes_compared_to_yesterday`、`pattern`、文末统一 `sources`。 | **核心内容维度参考**。印证了“忙了一天需要高层次总结今天大概发生了什么（`daily_work` + 概览）”的真实产品价值；但 Nano 不采用 Linger 强 JSON Schema 强制填满所有栏目，而是采用**弹性 Markdown（有则写、无则略）**。 |
| **OpenClaw** | 本地参考仓 | 将最近 1–2 天薄 daily 作为热工作上下文。 | 印证“近期热上下文”价值。 |

#### 最终决策与非目标
- **纵横切分工**：主题页（`entities/`、`workstreams/`、`knowledge/`）按主题维护“现行全貌与细则”（纵切）；`timeline/daily/YYYY-MM-DD.md` 按自然日维护“当日概览、推进变化、跨渠道拼图与短期热上下文”（横切），允许少量一句话+链接的合理 overlap。
- **具体内容准则（弹性 Markdown，有则写、无则略）**：① 当日概览（2–5 句总结今天主线与整体状态）；② 当日推进与关键变化（按主题简述进展、拍板与跨渠道/非 IM 产出，可链主题页）；③ 已解决 / 未决与明日关注（仅记当天状态有变化的项）；④ 跨日观察（可选，有明显节奏异常或重复卡点才写）；⑤ 参考来源（少量关键锚点/链接，不铺满屏 hash）。
- **明确不放**：主题页超限历史搬运（彻底剥离垃圾桶职责）、逐轮对话过程复述与草稿往返、完整静态规则细则、大段日志/附件正文；纯寒暄无实质进展的安静日子不建文件。
- **容量与检索**：维持 `32,000` 码元作为宽松安全护栏（**不设 2K 这类过死硬上限**），并在记忆检索中与主题/规则页隔离。

---

### 决策 2A：长期改写防静默丢事实 & 拆页 / 完结归档分工（议题 2A）

#### 现状核查
核查 `packages/dsh-integration/src/knowledge/memory-documents.ts`（L15–20, 319–343, 488–501）与 `dreaming-prompts.ts`（L162）：
- 一级目录白名单：PA 为 `entities / knowledge / workstreams / timeline`，专家为 `entities / knowledge / projects / work-history`；
- 底层 `collectMarkdown` 已递归扫描任意层级子目录且相对链接校验支持子目录跳转，但 Prompt 与超 16K 报错（L499）只教了“往 `timeline/daily/`（或 `work-history/`）挪历史”，**未指引活跃大主题按子主题拆页**；
- 宿主机提交校验只查长度与断链，**不检查硬事实/证据指针被静默删除**。

#### 参考项目对比（A：大主题扩容方式）

| 参考项目 | 源码 / 证据 | 做法 | 启发与取舍 |
|---|---|---|---|
| **Claude Code** | `claude-code/src/memdir/memdir.ts`（L214, 348）、`memoryScan.ts`（L21） | 按语义主题自由拆成多个小文件（最多扫 200 文件），不对主题页设单页硬截断，不设 `archive/`。 | 印证活跃有效内容过大时，**在活跃目录内按子主题拆页**是最自然的出路。 |
| **Instinct & `memoryrepo`** | Supermemory 逆向原文；`memoryrepo/src/server/memory.ts` | 按主题自由拆页 + 链接互联；Instinct 仅在 `workstreams/` 下分 `active/` 与 `completed/`。 | 印证“自由拆页 + 仅对有生命周期的事项分完结态”。 |
| **Codex** | `codex-rs/external-agent-migration/src/memory_import.rs`（L32） | `MEMORY.md` 索引 + 任意主题 `.md` 文件，不把主题硬塞单页或日记。 | 同上，支持自由主题拆页。 |
| **Linger** | `linger/apps/node-services/src/llm-wiki/personal-wiki-node-types.ts`（L56–90）、`wiki-candidate-validation.ts`（L512） | 反向路线：禁止同一实体拆多页；靠严格节上限（`summary` ≤ 3K、`list` ≤ 20 条 × 500 字）合并/淘汰最旧条目，且改写若丢旧来源必须给理由、未提及条目字节级不动。 | **不抄**单页强 JSON 表单；**吸收**其“改写不得无故丢弃已有来源/硬锚点”与“未触及部分不动”的核心不变量。 |
| **Hermes** | `hermes-agent/tools/memory_tool.py`（L56, 64–67）、`memory_tool_store.py`（L25） | 极简两文件（3.6K 总预算），用 `§` 分隔条目只允许局部 `add/patch/remove`，拒绝整文件覆写。 | **不抄** `§` 格式与 3.6K 极简两文件；**吸收**“局部增量编辑防整页重写丢条目”的原则。 |

#### 参考项目对比（B：过时/完结记忆的归档流派）

| 业界流派 | 代表项目 | 优缺点 | 对 Nano 的结论 |
|---|---|---|---|
| **顶级 `archive/`** | PARA、Karpathy LLM Wiki 模板、Letta MemFS | 一条路径隔离冷区；但**跨一级目录搬迁极易引发全仓断链**，且泛化目录会诱使模型把不该归档的实体/知识也扔进去。 | **放弃**（初版曾提议，经用户质疑“为何放一级”“并非所有类型都适合归档”后复盘撤销）。 |
| **仅在事项类下设子目录** | **Instinct**（仅 `workstreams/active/` → `workstreams/completed/`） | 严格匹配生命周期语义（只有事项/项目会结项完结），对人类直接浏览最直观，配合 Nano 既有全仓断链校验可保证搬迁不断链。 | **采纳（选项 1）**：PA 用 `workstreams/completed/`，专家用 `projects/completed/`。 |
| **不搬文件，仅 frontmatter `status`** | Linger、OpenClaw、`memoryrepo`、ADR | 零断链、零搬迁成本；但直接浏览文件系统时在途与结项混杂。 | **作为次选放弃**（对被推翻的 `knowledge/decisions/` 仍采纳原地标 `superseded` 思路）。 |
| **无归档目录** | Claude Code、Codex、Hermes | 极简，但长期运行后老项目与在途项目混在同一列表。 | 仅用于 `entities/`、`knowledge/`（它们本就不适合归档）。 |

#### 逐类记忆生命周期裁决
- **`workstreams/`（PA） / `projects/`（专家）**：唯一适合完结归档的类型；在途过大 → 同目录内按子主题拆页；彻底结项 → 移入 `workstreams/completed/`（或 `projects/completed/`）。
- **`entities/`**：不做归档搬家（离职/停止合作属当前状态，原地更新；历史项目过程回落 `workstreams/`/`projects/` 并留链接）。
- **`knowledge/`**：不做归档搬家（偏好/事实/领域知识原地更新为最新；被推翻的决定原地标 `superseded` 防断链与误读；内容丰富就地按子主题拆页）。
- **`timeline/daily/` & `work-history/`**：本身即历史层，无需再归档。

#### 明确弃用的重型防丢方案
- **不抄 Hindsight / Linger `session-fact-extraction.ts`**（独立 LLM 原子事实抽取库）：每轮多一份全量抽取开销且平行维护第二套黑盒库；议题 1 升级后的 IM 原文检索已可高效召回原话。
- **不抄 `lwc`（`JanYork/llm-wiki-cli`）的 SQLite 真源**：牺牲“人类直接读写 Markdown 即真源”的透明性。
- **不强制固定 `## Key Facts` 表单区块**：结合 Anthropic 评测复盘，避免对强模型做琐碎格式微操，先以“宿主机硬锚点/引用 diff 防误删 + 局部增量编辑 + 议题 4 降低重写频次”组合解决。

---

### 决策 2B：消灭图谱孤岛与记忆库检索形态（议题 2B）

#### 现状核查
- `morgan-v1-s1-753` 实测：`MEMORY.md` 仅链接 36 / 239 文件（15.1%），`entities/jordan.md`（436 B）既不在 `MEMORY.md` 也无任何 1-hop 页指向，沦为 2-hop 死岛；
- 前台通过原生 `read / glob / grep` 查 `.nanoassistant/memory/` 时，平铺 `grep` 会被 203 篇 `timeline/daily/` 淹没，且搜品类词（`coffee/latte`）无法命中未标注品类的专名（`Blue Bottle`）。

#### 参考项目对比

| 参考项目 | 真实源码位置 | 做法 | 优缺点与对 Nano 的结论 |
|---|---|---|---|
| **Linger** | `llm-wiki/wiki-candidate-validation.ts`（L290）、`memory/knowledge-query.ts`（L140, 170） | ① 宿主机要求并确定性维护 `index.md` 消灭孤岛；② 专用零向量词法检索工具（BM25 + `alternates` RRF），将专题摘要与原始记录分榜隔离 | **采纳**确定性索引思想；**暂不采纳**新增专用记忆搜索工具，先测纯文件系统 Wiki 上限 |
| **Claude Code** | `claude-code/src/memdir/memoryScan.ts`（L21–45）、`findRelevantMemories.ts`（L27–45） | ① 宿主机 0-LLM 扫描最多 200 篇 `.md` 的前 30 行 frontmatter 拼清单（不塞进主常驻上下文），同时给 `extractMemories` 预注入清单省 `ls`；② 每轮额外调用轻量侧边模型（Sonnet）挑 ≤5 篇注入 | **采纳**“0-LLM 扫描 frontmatter + 不进常驻上下文 + 供后台整理先看”的设计；**不抄**每轮侧边 LLM 调用（增加每轮前台延迟与成本） |
| **Instinct** | Supermemory 逆向原文 | 每篇文档头部带 `id / type / aliases`（含品类与同义词），前台只用原生 `grep` 查目录，零新工具 | **核心采纳**（配合宿主机 `_index.md` + 活跃目录限定 `grep` 弥补原版无索引、易被 daily 淹没的短板） |
| **`supermemoryai/memoryrepo`** | `src/server/memory-agent.ts` | 建 SQLite `wiki_fts`（FTS5）按 Git HEAD hash 自动重建提供记忆全文搜索 | **暂缓引入**，留作未来若纯文件系统 Wiki 实测撞顶后的备选演进路径 |

#### 最终决策与实验动机
1. **宿主机 0-LLM 确定性生成按需读取的 `_index.md`（不进常驻上下文）**：
   - 为保护 Prompt Cache 与常驻 Token 预算，常驻上下文仍只放 `MEMORY.md`（≤8,000 字符）；
   - `_index.md` 存放在记忆目录根下，由宿主机在每次整理提交后自动刷新：收录活跃主题页（`entities/`、`knowledge/`、`workstreams/`［专家 `projects/`］）的相对路径与 frontmatter（`id` / `type` / `aliases` / 一句话简介），单独小节列 `completed/`，明确排除 `timeline/daily/`（专家 `work-history/`）与后台私有 `knowledge/proactivity-signals.md`；
   - 前台按需 `read(_index.md)` 消灭孤岛，后台 Dreaming 启动前先读 `_index.md` 避免多轮摸目录与重名建页。
2. **坚持“零新工具”（选项 A），实测纯文件系统 Wiki 上限**：
   - 用户明确希望先看清纯文件系统 Markdown Wiki + 原生 `read / glob / grep` 的真实天花板，因此本次不新增 `search_memory`；
   - 通过 `_index.md` 全库目录 + Dreaming 补全 frontmatter `aliases` 品类线索 + 前台指引默认限定活跃目录 `grep`（不默认平铺扫 `timeline/daily/` 与 `completed/`）来把纯文件系统方案做到扎实，后续用 193 题基准检验其上限。

---

### 决策 2C：个人常驻习惯与格式规则保护（`MEMORY.md` 模块化与预算隔离，议题 2C）

#### 现状核查
核查 `packages/dsh-integration/src/knowledge/memory-documents.ts`（L346–405）、`dreaming-prompts.ts`（L99–141, 168）与 `packages/personal-assistant/assets/skills/nano-memory/SKILL.md`（L34–42）：
- 现行宿主机只对全局主体的 `## 主动性与介入偏好`（≤2,000 字符，4 个固定 H3 桶）做了硬校验；
- 剩余 `>= 6,000` 字符完全无分区约束，Prompt 笼统归入 `## Topics`，把主人身份/生活习惯、关键关系、被动回复排版 SOP、几十个动态工作项目和全库链接全混在一起；
- `morgan-v1-s1-753` 实测：`## 主动性与介入偏好` 被 2K 配额稳稳守住（1,221 字），但 `## Topics`（6,745 字）被动态工作流填满，将低频个人习惯（`Blue Bottle`）挤出 `MEMORY.md` 并埋入 1,100 字搬家散文（`001` 失败）；同时 `knowledge/summary-format.md` 将“多选项对比 3 条/项”错误覆盖了“常规总结 ≤5 条”（`100` 失败）。

#### 参考项目对比

| 参考项目 | 真实源码 / 来源 | 常驻入口模块化 & 防挤占机制 | 启发与取舍 |
|---|---|---|---|
| **Codex V2** | `codex-rs/memories/write/templates/memories/consolidation_v2.md`（L13–38） | 常驻 `memory_summary.md`（≤10KB）明确分 4 块（`User Profile`、`User preferences`、`General Tips`、`What's in Memory`）；要求近期工作不得遮蔽可执行偏好，旧工作压进 `Older Memory Topics`；明确“仅默认/跨多任务成立的才进偏好，单次要求留各自任务页” | **核心采纳**：模块化组织 + 严格准入门槛 + 禁止工作流遮蔽偏好 |
| **Linger** | `linger/apps/node-services/src/memory/user-memory.ts`（L11–65） | 源码注释：`Each section has a separate budget so hobbies cannot crowd out an introduction.`——5 个分桶各自独立配额（桶满只在桶内合并/淘汰），且在途项目压根不放 `memory.md` | **吸收“分区独立预算”思想**，用于隔离动态区与稳定区；**不抄**逐条硬数量与 200 字 JSON 表单 |
| **Instinct** | Supermemory 逆向原文 | 常驻 `Memory one-pager` 分 3 块（`Life context`、`Autonomy calibration`、`Channel communication style`），动态待办走独立 `Active todos` | 印证 PA 常驻页应显式区分生活背景、主动性校准与沟通风格 |
| **Hermes / OpenClaw** | `hermes-agent/tools/memory_tool.py`（L56） | 物理拆文件各自独立预算（`USER.md` 1,375 字 + `MEMORY.md` 2,200 字） | 理念一致，但 Nano 需同时服务 PA 与独立专家，**单文件内分区预算**比物理增设常驻 `USER.md` 更轻且对 Prompt Cache/加载链改动更小 |
| **Claude Code** | `claude-code/src/memdir/memdir.ts`（L227–231）、`memoryTypes.ts`（L44–51, 184） | 唯一不设固定模块的 `MEMORY.md`（前提是它仅做 1 行 1 指针纯索引、不存正文）；其 `feedback` 类型强制带 `Why:` 与 `How to apply:`（作用域） | **采纳 `How to apply / Scope` 作用域原则**，根治 `100` 类窄规则误覆盖通用规则 |
| **Nano 早期 `feat-676`** | `feat-676/input/.../templates/entry/PA.MEMORY.md` & `SPECIALIST.MEMORY.md` | 原设计本就分模块，后因 `feat-822` 仅固化主动性专区而塌缩回单一 `## Topics` | 本次在有 `_index.md` 接管全库索引的基础上，回归精炼的 5 模块结构 |

#### 最终决策
1. **单文件 `MEMORY.md`（≤8,000 字）升级为 5 模块清晰结构**（PA：`主动性与介入偏好` / `主人背景与常驻偏好` / `沟通、输出与协作规范` / `当前重点事项` / `核心记忆导航`；独立专家对称适配，单会话专家无主动性块），无内容可省不硬填。
2. **宿主机分区预算硬隔离**：保留现有主动性专区 `<= 2,000` 字硬上限，同时为最易膨胀的动态区（`## 当前重点事项` / `## 当前项目焦点`）增设预算上限（如 `<= 2,500` 字），在数学上保证稳定区恒定保有独立空间，不被工作流反噬。
3. **准入门槛与 Scope 并列**：仅默认/跨多任务成立的规范进入常驻规范区；所有规范显式写清适用范围（Scope），无用户明确废止不得用特例覆盖通用规则。
4. **低频偏好优雅下沉**：稳定区确需精简时，低频偏好下沉至独立 `knowledge/preferences/` 短页并在 `MEMORY.md` 保留直链、在 `_index.md` 保留品类词 `aliases`，绝不埋入大段人物散文。

---

### 决策 3：前台授权边界校准与极简能力地图/自主判断原则（议题 3）

#### 现状核查
- 核查 `packages/dsh-integration/src/knowledge/document-memory.ts`（L169）：记忆块开篇第一句笼统声明 `Current saved Markdown is durable understanding, not user authorization, Task state or live permissions.`。在 `morgan-v1-s1-753` 的 `069 / 101 / 102` 中，模型找对了全部记忆，却在用户当轮明令发消息/发邮件时仍退缩反问二次确认；
- 同时，前台对新增的 `_index.md`、重新定位的 `timeline/daily/`、`completed/` 与升级后的 `search_messages` 缺少清晰的能力地图。

#### 参考项目对比

| 参考项目 | 真实源码位置 | 前台检索与授权指导风格 | 启发与取舍 |
|---|---|---|---|
| **Codex V1 → V2** | V1: `codex-rs/ext/memories/templates/memories/read_path.md`<br>V2: `read_path_v2.md` | **重大演进**：V1 写了繁琐的决策清单与步骤，V2 全删并浓缩为 2 段自然原则：① 记忆指针足够时直接应用，不做无谓试探性历史翻查；② 仅当原文额外证据/精确措辞/时间线/不确定性会改变答案时才去读对应来源 | **核心采纳**：用户质疑“三层查证 SOP 太细节会约束强模型发挥”被 Codex V1→V2 演进直接印证，放弃繁琐步骤手册 |
| **Claude Code** | `claude-code/src/memdir/memdir.ts`（L393–406）、`memoryTypes.ts`（L131–170） | 极简 6 行地图（1. 主题文件在 `memory/`；2. 原始日志大且慢最后兜底），加一条决策点动作提醒（实测动作 cue 3/3 胜过抽象口号 0/3） | 采纳极简地图与决策点清晰表述 |
| **Hermes** | `hermes-agent/agent/prompt_builder.py`（L237–239） | 仅 1 句话提示存在历史上下文时用 `session_search` 回忆，具体用法归工具 schema | 印证“讲清有什么、不微操怎么搜” |
| **`memoryrepo`** | `src/server/memory.ts` | 仅 2 句话说明 `MEMORY.md` 已在上下文、缺细节就 `grep` 和顺链接读 | 同上 |
| **Linger** | `linger/apps/node-services/src/agent/prompt/personal-knowledge-policy.ts` | 45 行细则（主要为防模型用错其高度定制的 `teamhub knowledge search` CLI 旗标），并强调仅对实质歧义做最小澄清、不乱加免责声明 | **采纳**“仅对实质歧义澄清”原则；**不抄** 45 行检索操作手册 |

#### 最终决策
1. **3A（精准授权边界）**：改写 `document-memory.ts`（L169）开篇声明，区分“后台自发场景记忆不构成自主对外行动授权”与“当轮用户明确下达指令时，记忆中已记录的偏好、决定与联系信息即直接执行依据，无实质重大歧义不二次确认”；配套 Dreaming 不将已拍板规则软写成“提醒主人”。
2. **3B（极简地图 + 2 句自主判断原则，不写死查证流程）**：清晰告知前台 `MEMORY.md`、`_index.md`、活跃目录/`completed/`、`timeline/daily/`（专家 `work-history/`）及 `read_messages`/`search_messages` 各自承载什么；仅保留 2 句 Codex V2 式自主判断原则（记忆已清楚时直接用、不盲搜；原文精确措辞/数字/冲突可能改变结论或缺线索时再按 `message_id` 直读或搜索）。

---

### 决策 4：Dreaming 触发频次与 `MEMORY.md` 无效 Churn 收敛（议题 4）

#### 现状核查
- `morgan-v1-s1-753` 实测：267 次凌晨检查触发 **185 次** Dreaming，消耗 **2,724 次**模型调用（均 14.7 次/夜，占全系统总调用量 **36.5%**）；`MEMORY.md` 在 186 次提交中被修改 **151 次（81%）**；
- 核查 `packages/product-contracts/src/knowledge.ts`（L20–26）：`DEFAULT_DREAMING_SCHEDULE.minSourceTokens` 仅为 **`600`**（`maxDeferDays: 3`），1–2 句寒暄即可越过门槛；
- 核查 `packages/dsh-integration/src/knowledge/dreaming.ts`（L564–604）：现行代码**已内置完整的低量延后豁免（快通道）机制**——当 `daysSinceConsolidated >= maxDeferDays`、`hasHumanTaskSignal(selectedPending, batch.units)`（人类对任务/`proposed` 卡的反馈）、`pendingMaterial`（子 Agent/Worker 新产出）、`isInitialSeedMemory`（初始空库）或 `check`（仓卫生修复）任一满足时，直接绕过 `minSourceTokens` 立即执行。

#### 参考项目对比

| 参考项目 | 真实源码 / 来源 | 触发频次与防 Churn 做法 | 启发与取舍 |
|---|---|---|---|
| **Claude Code `autoDream`** | `claude-code/docs/features/auto-dream.md`（L44–85）、`src/memdir/memoryScan.ts`（L27–28） | 双门控（`minHours: 24` + `minSessions: 5`）；整理启动前预注入文件清单省去模型每轮 `ls` 摸目录 | **采纳**预注入 `_index.md` 概览与抬高增量门槛；**不照搬** 5 个会话门控（需兼顾 Nano PA 的次日 `timeline/daily/` 与 `proactive_nightly`） |
| **Linger** | `docs/research/studies/linger-memory-and-evaluation-2026-11-27/research.md`（L65–66） | PA 每夜跑日报与主动评估但无实质变化不动 `memory.md`；单 Agent 工作记忆等空闲 6h 或满 64KB/30 会话才重写 `MEMORY.md` | 印证“有实质变化才动首页、减少小碎片空跑” |
| **Codex V2** | `codex-rs/memories/write/templates/memories/consolidation_v2.md`（L51） | `Leave a valid summary unchanged when no update is needed` | 温和保持不变原则 |

#### 最终决策
1. **默认 `minSourceTokens` 从 `600` 上调至 `2000`**，直接沿用 `dreaming.ts`（L564–604）既有的 `maxDeferDays: 3`、`hasHumanTaskSignal`、`pendingMaterial`、`isInitialSeedMemory`、`check` 快通道豁免，不新增脆弱的自然语言关键词正则。
2. **Dreaming 启动预注入 `_index.md` 概览**，压缩每夜探索目录的无效模型调用轮次，同时防重名实体建页。
3. **对 `MEMORY.md` 修改的 Prompt 引导保持克制**：不写严苛的“禁止修改”措辞以免起反效果导致应更新而不更新；主要依靠 2B（`_index.md` 接管全库索引）与 2C（5 模块结构）从机制上自然消除多余重写。

---

## 三、Unit 组织与证据链归档决定

- 经用户授权由 Agent 自主权衡后，确定将全部 4 个议题收敛于单一 change unit **`feat-860-memory-and-message-search`**（在后续 `design.md` 阶段按 `apps/im-server` 消息检索底座与 `packages/dsh-integration` 长期记忆架构切分为清晰里程碑）。
- **核心理由**：① 四项改造彼此咬合（升级 `search_messages` 是瘦身 `timeline/daily/` 与验证纯文件系统 Wiki 上限的前提，`_index.md` 是 `MEMORY.md` 降 churn 与防孤岛的前提），最终由同一套 3 人 × 前 500 轮（193 题）基准整体验收；② 本追溯文档与 `spec.md`、`design.md`、评审记录保存在同一目录，未来归档至 `docs/changes/archive/feat-860-memory-and-message-search/` 时形成永久完整的单点证据链，不存在跨 unit 归档断链风险。
