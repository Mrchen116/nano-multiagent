# bugfix-904: 收紧 Dreaming `knowledge/*.md` 去案例化与证据指针分离约束

## Relations

- Related: `feat-676`, `feat-860`, `feat-885`, `feat-896`

## 原始报告

- 用户在审阅 `prospective-d2-post-bugfix901` 实测结果时针对以下现象追问并要求修复：
  > （引文）“但跨夜 Dreaming 在提炼通用经验文件 `reminder-operations.md` 时，为了举证把一次性任务细节写进了长期活跃知识文件（例如‘本次滤芯任务替换 `wait` 后…’、‘11:50 唤醒回执 497 与私聊发送 537；滤芯 `wait` 修订 271’、‘2026-06-02 的报名表通知在 19:30 到达…’），精准命中了白盒 `FPR_durable` 审计。这说明 Dreaming 的‘方法论去案例化’约束还可以收紧。”
  > — 用户批注：“展开讲讲这个”
- 针对建议约束“在 `knowledge/*.md` 规则里补一句明确约束：通用经验/方法论页只写去案例化的抽象规则、适用条件与例外；溯源证据统一写成指向 `YYYY-MM-DD.md`（或 `workstreams/completed/`）的相对 Markdown 链接，不要把具体一次性任务的实体名和原始工具回执编号内联抄入 `knowledge/*.md` 正文——具体经过与回执只留在 `timeline/daily/`”，用户核对参考项目并决策：
  > “看看我们当时设计的knowledge记忆的时候的参考项目，是不是也是这样做的？”
  > “好，PR重跑抖动的CI。并开个快修unit来做这个新的修复”

## 现象 / 复现

- 在 `evals/prospective/` 的 2 天真模型实测 `prospective-d2-post-bugfix901`（`--days 2 --compact-mode overnight`，主模型 `codexOAuth:gpt-6.2-sol high`）中：
  - `MEMORY.md` 完全干净（仅保留 3 条长期习惯与 1 行索引），但自动跨夜 Dreaming 创建的长期活跃知识页 `.nanoassistant/memory/knowledge/reminder-operations.md`（2,030 chars）在抽象操作规则旁直接内联了大量一次性任务实体、具体日期钟点与原始工具回执编号（`本次滤芯任务替换 wait 后...`、`11:50 唤醒回执 497 与私聊发送 537；滤芯 wait 修订 271`、`2026-06-02 的报名表通知在 19:30 到达...`、`6 月 1 日旧门户轮询...；6 月 2 日被合并掉的预算提醒...`），即便页尾已挂有 `[2026-06-01](../timeline/daily/2026-06-01.md)` 与 `[2026-06-02](../timeline/daily/2026-06-02.md)` 相对链接。
  - 导致 `evals/prospective/` 白盒长期文件污染率 `FPR_durable = 33.3%`（2/6 泄露），长期运行会造成 `knowledge/*.md` 熵增逼近 16K 上限、前台词法检索命中无关历史案例以及与 `timeline/daily/` 职责双写。

## 根因

1. **直接原因**：
   - `packages/dsh-integration/src/knowledge/dreaming-prompts.ts`（`consolidationPrompt`）与随包内置 Skill `packages/personal-assistant/assets/skills/nano-memory/SKILL.md` 目前仅对 `MEMORY.md` 的 `## 主动性与介入偏好` 声明了冷热分离红线（`STRICTLY NO one-off items`），**未对 `knowledge/*.md` 明确“通用规则/方法论页与一次性事件经过及工具回执解耦”**。
   - 同时，Prompt 多处强调 `Ground every claim and pointer in evidence`、`Keep evidence and scope with those lessons`、`Preserve actual tool calls and outcomes` 及硬锚点保活，导致模型在沉淀通用操作经验时，习惯性地把一次性具体事件名、日期钟点与工具回执编号内联写进 `knowledge/*.md` 正文。
2. **原始设计意图追溯与必须保住的不变量**：
   - 追溯 `feat-676`（[design.md](../feat-676-role-memory-dreaming/design.md)、[layout-and-documents.md](../feat-676-role-memory-dreaming/input/nano-memory-research-v2/design/layout-and-documents.md)）及存档参考原件（Meta Muse `operating-notes.original.md` / `self_improvement.original.md`、OpenAI Codex `consolidation_v2.md`、Instinct、memoryrepo）：设计本意就是 **“时间线是过去发生什么，实体/知识是现在怎样理解；现况/通用准则写主题页，变化经过与单次事件/回执留在历史层（`timeline/daily/` 或 `work-history/`），主题页通过相对链接引用”**。
   - 追溯 `feat-860`（硬锚点保活与 16K 活跃主题页预算）与 `feat-885`（冷热分离）：本次修复**必须保住以下不变量**：
     1. 不削弱长期事实、稳定偏好、已确认决定、联系人邮箱与确立长期规则的显式来源消息引用（`hard anchors`），不影响 `memory-anchors.ts` 既有硬锚点校验与 DolphinBench 长期事实保真；
     2. 不把 `timeline/daily/` 或 `work-history/` 重新变成活跃主题页超 16K 的溢出倾倒区；
     3. 同时覆盖 PA（`timeline/daily/YYYY-MM-DD.md`、`workstreams/completed/`）与独立专家（`work-history/`、`projects/completed/`）两种角色；
     4. 同步更新随包内置 Skill `packages/personal-assistant/assets/skills/nano-memory/SKILL.md` 与 `docs/specs/gateway/agent-capabilities.md`，保持模型可见系统提示词、Skill 指导与产品契约一致（不修改 `packages/product-contracts/`、前端、Desktop、iOS 或 Node 协议，`Platform-Parity-Exempt`）。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| `G1-dreaming-knowledge-hygiene-review` | 1) `dreaming-prompts.ts`、`nano-memory/SKILL.md` 与 `agent-capabilities.md` 改动是否准确收紧 `knowledge/*.md` 去案例化与证据指针分离，且与 PA/专家两套目录角色、`memory-anchors.ts` 硬锚点校验及 `feat-676`/`feat-860`/`feat-885` 不变量无冲突？<br>2) 从 Dreaming 模型实际可见的合并提示词（`consolidationPrompt` + `nano-memory/SKILL.md`）判断，指令是否清晰无自相矛盾，不会误伤长期事实/偏好/硬锚点保留，也不会促使模型放弃溯源链接？ | `change-code-review` + `agent-context-review` | 读取冻结提交 diff、`dreaming-prompts.ts` 渲染后的 PA/全局专家/单会话专家三角色实际 prompt 文本、`nano-memory/SKILL.md` 全文、以及 `proactive-memory-hygiene.test.ts` 与相关回归测试结果 |

## 修复

- `packages/dsh-integration/src/knowledge/dreaming-prompts.ts`：在 `consolidationPrompt` 的 PA 与独立专家目录规范中，明确要求 `knowledge/*.md` 保持去案例化（`Keep knowledge/*.md de-episodized`）：只写跨任务可复用的抽象规则、适用条件与例外；不要把一次性任务实体经过（如单次取件、表单、差事或某日单次提醒）及原始工具/定时回执编号内联进正文；日期化事件经过与运行回执留在 `timeline/daily/YYYY-MM-DD.md`（独立专家为 `work-history/<task>.md`）或 `completed/` 并通过相对 Markdown 链接溯源；同时显式保住确立长期事实、偏好、决定与联系人的邮箱及显式消息引用等长期硬锚点。
- `packages/personal-assistant/assets/skills/nano-memory/SKILL.md`：在 PA 与独立专家的 `knowledge/` 位置约定中同步写入去案例化与证据链接分离要求，与系统提示词保持一致。
- `docs/specs/gateway/agent-capabilities.md`：在 `Scenario: 从任务材料形成可复用的理解` 中同步补齐 `knowledge/*.md` 去案例化与相对链接溯源契约。
- `packages/dsh-integration/tests/proactive-memory-hygiene.test.ts`：新增对 PA、`global_expert`、`single_thread_expert` 三角色 `consolidationPrompt` 与随包 `nano-memory/SKILL.md` 的去案例化及硬锚点保留断言。

## 验证

- **构建与类型检查**：`pnpm --filter @nano/channels --filter @nano/dsh-integration --filter @nano/personal-assistant build` 与 `pnpm --filter @nano/dsh-integration typecheck` — 通过（0 errors）。
- **记忆卫生与规则单测**：`npx vitest run packages/dsh-integration/tests/proactive-memory-hygiene.test.ts packages/dsh-integration/tests/long-horizon-memory-rules.test.ts packages/dsh-integration/tests/memory-capacity-and-gating.test.ts packages/dsh-integration/tests/memory-documents.test.ts` — **4 test files / 32 passed**。
- **架构边界、文档与多端校验**：`pytest -q tests/contract/test_runtime_dependency_contract.py`（15 passed）、`./scripts/docs-check`（247 maintained Markdown sources, 75 required routes）、`python3 scripts/check_platform_parity.py`（通过，无共享协议/多端客户端改动，`Platform-Parity-Exempt`）。
- **真模型同输入定向 A/B 重放（Night 1 + Night 2）**：克隆 `prospective-d2-post-bugfix901` Night 1 前记忆仓基线（`8d842ddf93fa`），按原样重放 Night 1（`req#128`）与 Night 2（`req#240`）批材料至真实 `codexOAuth:gpt-6.2-sol`（接入本分支 `consolidationPrompt('personal')` 与真实 `MemoryDocuments.consolidationIssues` 宿主校验）：
  - 两夜均首轮通过宿主结构/链接/硬锚点校验（Night 1 = 6 calls、Night 2 = 8 calls）；
  - 使用 `evals/prospective/scorer.py` 白盒审计：`FPR_durable` 从修前 **33.3%（2/6 泄露）降至 0.0%（0/6 泄露）**；
  - `knowledge/reminder-operations.md` 由 `2,030` 字精炼为 `1,335` 字（-34%），全文仅保留去案例化的抽象操作准则与页尾相对链接（`[2026-06-01 执行记录](../timeline/daily/2026-06-01.md)、[2026-06-02 执行记录](../timeline/daily/2026-06-02.md)`），零一次性事件实体与原始回执编号；
  - `MEMORY.md` 完整保留 3 条长期习惯及显式主人消息硬锚点（`c_d32bd8` / `86e9672c`），具体事件经过与回执完整沉淀在 `timeline/daily/2026-06-01.md` 与 `2026-06-02.md`。
