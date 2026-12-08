# Design Review: `feat-873-pa-ecosystem-entry`

## Round 1

- **Reviewer Target**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, integrated `agent-context-review` design mode, conversation `fe13382d-8532-4c32-801c-d7a1f7700258`)
- **Target Artifact / Commit**: `docs/changes/feat-873-pa-ecosystem-entry/` at frozen commit `ca1ff1bc00014138de6686a35db9202afbb85f30` (branch `unit/feat-892-agent-credential-handoff-and-dynamic-mcp`)
- **review_mode**: `full`
- **mode_reason**: Gate 2 Round 1 首次独立设计审查，须完整核查现状断言、关键决策、用户约束、与上游依赖 `feat-892` 的接口闭合、`agent-context-review` 设计模式、五端对齐矩阵、delta-spec、审查安排与 milestone。
- **started_at**: `2026-12-08T14:09:59+09:00`
- **completed_at**: `2026-12-08T14:14:30+09:00`
- **duration**: `4m 31s`

### Verdict

**Issues Found** — `3 CRITICAL`, `2 WARNING`, `3 Recommendations`

> 阻塞项均来自真实代码库与既有契约核实：PA `personal/` 托管目录当前对所有 Worker 可见（与 `design.md` 的「仅 PA 根会话」假设及 `feat-892` 工具仅限根会话边界直接冲突）；delta-spec 未锚定 canonical Requirement 且遗漏 `PA 内置 skill 启动自举` 中对 `tripai-skill` 的现行断言；携程问道经 `feat-892` 受控 CLI 执行的 `target_binding` 与管道命令边界未闭合。

---

### Coverage 与证据

本轮按 `full` 模式逐项核对 `feat-873-pa-ecosystem-entry` 全部冻结文件（`spec.md`、`design.md`、`specs/gateway/agent-capabilities.md`、`M1-pa-ecosystem-skill/.gitkeep`）、上游依赖 `docs/changes/feat-892-agent-credential-handoff-and-dynamic-mcp/{spec.md,design.md,specs/gateway/agent-capabilities.md}` 与工作树实际源码：

1. **现状核查（真实产品组装入口）**：
   - `packages/personal-assistant/src/builtin-skills.ts`（L17-19, L105-119, L131-200）与 `packages/personal-assistant/tests/sync-builtin-skills.test.ts`（L9-45）：核实 `syncBuiltinSkills()` **已通过 `pruneStaleManagedEntries(personalDir, new Set(personal))`（L192）自动清理 `personal/` 下的过期随包目录**，无需新增清理逻辑；但现有测试 L24/L32 硬编码断言 `tripai-skill` 存在，删包后会直接失败且缺少旧 `personal/tripai-skill` 升级清理回归用例（见 `R1-W1`）。
   - `apps/node/src/configuration.ts`（L122-132, L172-176）与 `apps/node/tests/configuration.test.ts`（L21-41）：核实 `personal/` 仅在 `Boolean(canonical.personal_agent)` 时加入 `skillRoots`，但当前注册为 **`audience: 'shared'`**（L130），而非 `root_only`。
   - `apps/node/src/capabilities.ts`（L5-11, L88-96）与 `apps/node/tests/capabilities.test.ts`（L8, L32-35）：核实 `isDefaultOnBuiltinSkill()` 在 L8 **硬编码了 `if (name === 'tripai-skill') return !!agent?.personal;`**，非泛化复用，必须替换为 `nano-pa-ecosystem`（见 `R1-W1`）。
   - `packages/dsh-integration/src/capabilities.ts`（L171-185, L232-273）与 `packages/dsh-integration/src/local-workers/cli-skills.ts`（L105-132）：核实 `explicit_denylist` 在 `allowed()`（L244）与 `isSkillAllowed()`（L48）中天然生效；但两者仅排除 `audience === 'root_only'`，因此 `personal/` 若维持 `audience: 'shared'` 会将 `nano-pa-ecosystem` 暴露给 PA 全部 DSH Worker 与外部 CLI Worker（见 `R1-C1`）。另核实 `packages/dsh-integration/src/knowledge/dreaming-agent.ts`（L69-81）：`sharedSkillRoots()` 中 `builtinRoot/root` 排在 `builtinRoot/personal` 之前，且 Dreaming 兜底遍历全部 `builtinRoots` 查找 `nano-memory/SKILL.md`，因此若将 `personal/` 调整为 `audience: 'root_only'` 不会影响 Dreaming。
   - `packages/personal-assistant/assets/personal-skills/tripai-skill/SKILL.md`（L1-134）：核实原版携程问道无独立 CLI 二进制，使用 `jq ... | curl -s -X POST https://wendao-skill-prod.ctrip.com/skill/query ...` 管道及 `~/.config/tripai-skill/api_key`（见 `R1-C3`）。
   - `packages/dsh-integration/src/assets/social-tools.ts`（L183-207, L307-385）：核实 `read_douyin_video` 与 `download_douyin_video` 独立注册在可选插件 `nano-social-tools` 中，仅接收单条标准 `https://www.douyin.com/video/<id>`，不受本变更影响。
2. **用户约束与架构判断**：
   - 用户核心纠偏（「纯目录分层披露 + 官方原生执行、彻底砍掉 `pa_ecosystem` 业务转发层、复用 `feat-892` 通用凭据与动态 MCP、官方支持下单即沿用官方流程、不新增自定义交易引擎」）已在 `spec.md` 与 `design.md` 中完整收口。
   - 职责边界判断：将 6 家官方指引全部收口在 `packages/personal-assistant/assets/personal-skills/nano-pa-ecosystem/` 纯资产中、完全复用 `feat-892` 底座，不新增运行时工具或 adapter，依赖方向与可维护性判断成立；需要补齐的是 `apps/node/src/configuration.ts` 的 `audience` 归属、`apps/node/src/capabilities.ts` 的默认开关名称，以及 `ctrip.md` 复用 `feat-892` `run_cli` 时的目标绑定闭环。
   - 原型边界判断：本 unit 无前端 UI 变更（`Web`/`Desktop`/`iOS` 均为 `platform-exempt`，凭据卡片归属 `feat-892`），不适用界面原型。
   - 一次性部署迁移判断：无须 `deployment-prompt.md`（节点启动调用 `syncBuiltinSkills()` 即可自动清理 `personal/tripai-skill`）。
3. **Agent Context Engineering（设计模式专项核查）**：
   - 核查 Consumer、发现目录（frontmatter `name`/`description`）、按需分层读取、工具可用性对齐、审批边界与实施后观察点：发现 PA Worker 可见性冲突（`R1-C1`）、携程旧本地凭证防打印与 `run_cli` 命令边界未闭合（`R1-C3`）、以及组 1 审查证据未覆盖真实出站 LLM 请求/轨迹原件与 `SKILL.md` 触发样例/滴滴原生形态未定型（`R1-W2`）。
4. **Delta-spec 核查**：
   - 对照 canonical `docs/specs/gateway/agent-capabilities.md`（L35-49, L295, L364, L1270）及 `docs/specs/gateway/spec.md`（L24）：发现标题未锚定、遗漏 `PA 内置 skill 启动自举` 中对 `tripai-skill` 的现行条款冲突，以及部分关键 Scenario 未承接（见 `R1-C2`）。
5. **五端对齐矩阵、审查安排与 Milestone 核查**：
   - `python3 scripts/docs_check.py` 在 `ca1ff1bc0` 通过（256 maintained Markdown sources, 75 required routes）；五端对齐矩阵 5 行平台名与处置方式符合 `scripts/check_platform_parity.py` 校验规则（`Node` 标记 `native-sync` 且对应修改 `apps/node/src/capabilities.ts` 等文件）。
   - `M1` 依赖 `feat-892/M1` 合理（两者均修改 `nanoassistant-docs/references/skills-tools-memory.md`，串行无冲突）；但 `M1` 文件范围遗漏 `apps/node/src/configuration.ts`（见 `R1-C1`）及受影响测试文件（见 `R1-W1`、`R1-R2`）。

---

### 历史问题闭环

N/A（Round 1 首轮审查，无历史问题）。

---

### Issues

#### `R1-C1` [CRITICAL] `personal/` 托管目录对 PA Worker 可见，与 `design.md`「仅 PA 根会话」假设及 `feat-892` 根会话工具边界直接冲突

- **具体位置**：
  - `docs/changes/feat-873-pa-ecosystem-entry/design.md` L17-18、L34、L92、L96、L107、L151
  - `apps/node/src/configuration.ts` L130
  - `packages/dsh-integration/src/capabilities.ts` L247-248
  - `packages/dsh-integration/src/local-workers/cli-skills.ts` L110-112
  - `docs/specs/gateway/agent-capabilities.md` L295、L364、L1270
  - `docs/changes/feat-892-agent-credential-handoff-and-dynamic-mcp/design.md` L110、L219
- **证据**：
  - `feat-873/design.md` L92 明确将消费者界定为「仅 PA 根会话默认启用（`personal/` 目录，不暴露给普通 Agent...）」，而 `feat-892/design.md` L110/L219 严格限定 `external_credential` 与 `dynamic_mcp` **仅向根会话暴露，不向外部或内部子 Worker 暴露**。
  - 然而真实代码 `apps/node/src/configuration.ts` L130 将 `personal/` 注册为：
    `{ path: join(builtinRoot, 'personal'), source: 'builtin' as const, audience: 'shared' as const }`。
  - `packages/dsh-integration/src/capabilities.ts` L248（DSH Worker / 内部子会话）与 `packages/dsh-integration/src/local-workers/cli-skills.ts` L110-112（Codex / Claude / Antigravity 外部 CLI Worker）均只过滤 `audience === 'root_only'`。因此按现行设计把 `nano-pa-ecosystem` 放入 `personal/` 且不改动 `configuration.ts`，**PA 的所有 DSH Worker 与外部 CLI Worker 都会发现并可加载 `nano-pa-ecosystem`**。
  - 此外，`design.md` 涉及范围与 `M1` 范围完全遗漏了 `apps/node/src/configuration.ts`（及其测试 `apps/node/tests/configuration.test.ts` L25-26）。
- **未修后果**：
  - PA 派出的 Worker 在上下文中可见 `nano-pa-ecosystem`，加载后将被指引调用自身不存在的 `external_credential` / `dynamic_mcp` 工具，造成确定性的工具调用失败或诱导 Worker 索要明文凭据，并白白占用外部 CLI Worker 的 8 KiB Skill 目录预算；
  - 若实施者临时改 `configuration.ts` 将 `personal/` 设为 `root_only`，则会直接打破 canonical `docs/specs/gateway/agent-capabilities.md` L295/L364/L1270、`apps/node/tests/configuration.test.ts` L25-26 与 `nanoassistant-docs/references/skills-tools-memory.md` L9 的既有断言。
- **修订方向**：
  - 推荐明确决策将 `apps/node/src/configuration.ts` L130 的 `personal/` 改为 `audience: 'root_only'`（当前 `personal/` 唯一资产就是从 `tripai-skill` 收敛而来的 `nano-pa-ecosystem`），使 DSH Worker 与外部 CLI Worker 复用既有 `root_only` 过滤自动隐藏该目录；同步将 `apps/node/src/configuration.ts` 纳入 `design.md` 涉及范围与 `M1` 范围，并在 delta-spec 与 `nanoassistant-docs` 同步更新 `personal/` 的 Worker 可见性条款（已核实 `dreaming-agent.ts` L69-81 不受影响）。
  - 若刻意保留 `personal/` 为 `audience: 'shared'`，则必须修正 `design.md` L92 的消费者描述，并在 `SKILL.md` 及需凭据的 reference 中显式写入 Worker 行为边界（禁止在子 Worker 调用 `external_credential`/`dynamic_mcp` 或索要明文 Key，须回交 PA 根会话）。

---

#### `R1-C2` [CRITICAL] Delta-spec 未锚定 canonical Requirement 标题，且遗漏 `PA 内置 skill 启动自举` 中对 `tripai-skill` 的直接冲突条款

- **具体位置**：
  - `docs/changes/feat-873-pa-ecosystem-entry/specs/gateway/agent-capabilities.md` L5-19
  - `docs/specs/gateway/agent-capabilities.md` L35-49、L295、L364、L1270
- **证据**：
  1. **锚定标题不匹配**：`feat-873/specs/gateway/agent-capabilities.md` 使用 `## MODIFIED Requirements` + `### Requirement: PA 默认获得单一轻量国内生活生态入口 Skill，按需分层披露并按官方原生方式执行（收敛原随包携程问道 Skill）`，但 canonical `docs/specs/gateway/agent-capabilities.md` L35 的实际标题为 `### Requirement: 携程问道 Skill 随安装版本仅向 PA 默认提供`，全文不存在新标题。若要替换并重命名旧 Requirement，应显式声明 `## REMOVED Requirements`（精确列出旧标题 `携程问道 Skill 随安装版本仅向 PA 默认提供`）+ `## ADDED Requirements`（新标题），或在 `MODIFIED` 中精确锚定原目标并明示更名与 `docs/specs/gateway/spec.md` L24 的计数变化。
  2. **遗漏并直接矛盾的既有条款**：canonical `docs/specs/gateway/agent-capabilities.md` L295（`### Requirement: PA 内置 skill 启动自举`）正文仍明文写着：
     - `` `personal/`（PA 专属 `tripai-skill`） ``
     - `` 除随角色/模式及 Feature 门控声明为默认关闭的内置 Skill（如 `nano-computer-use`、非 PA 下的 `tripai-skill`）外 ``
     该 Requirement 完全未出现在 `feat-873` 的 delta-spec 中。此外，若按 `R1-C1` 将 `personal/` 改为 `root_only`，L364（`Scenario: 7 个管家类内置 Skill 自动对所有 Worker 隐藏且独立目录可执行脚本`）与 L1270（`Scenario: DSH 与外部 CLI Worker 产品能力完全对称且主 Agent 专属工具统一硬隔离`）中对 `PA 含 personal/` 对 Worker 可见的断言也须一并在 delta-spec 中更新。
  3. **遗漏关键可观察 Scenario**：原 L42-45 保留的「非 PA 用户已有自建 Skill 配置保持」，以及 `spec.md` L124/L134/L153-159 要求的「携程优先复用本机已有有效个人凭证」「已就绪能力静默复用」「抖音扫码前必告（个人账号/1 天有效期/Linux arm64 限制/较宽权限）」「美团跑腿不冒充通用外卖或点评」「未经主人明确授权不产生真实履约订单」，在 delta-spec 的 2 条 Scenario 中缺失或仅停留在正文概述中。
- **未修后果**：
  - 归并后 `docs/specs/gateway/agent-capabilities.md` 内部出现前后矛盾（一边移除 `tripai-skill`，另一边在 `PA 内置 skill 启动自举` 继续要求随包分发 `tripai-skill`），并导致归并脚本/人员无法精确对应旧条款，下游契约验收也会漏掉携程既有凭证复用和未授权不履约边界。

---

#### `R1-C3` [CRITICAL] 携程问道（`ctrip.md`）接入 `feat-892` 受控 CLI 的执行协议与 `target_binding` 安全边界未闭合

- **具体位置**：
  - `docs/changes/feat-873-pa-ecosystem-entry/design.md` L15、L33、L72
  - `packages/personal-assistant/assets/personal-skills/tripai-skill/SKILL.md` L85-127
  - `docs/changes/feat-892-agent-credential-handoff-and-dynamic-mcp/design.md` L117、L130-134、L156
- **证据**：
  - 核查现仓原版 `packages/personal-assistant/assets/personal-skills/tripai-skill/SKILL.md` L123-127：携程问道**无独立官方 CLI 二进制**，原版调用方式是 Shell 管道：
    `jq -n --arg token "$TRIPAI_API_KEY" --arg query "$USER_QUERY" '{token: $token, query: $query, source: "github"}' | curl -s -X POST https://wendao-skill-prod.ctrip.com/skill/query -H "Content-Type: application/json" -d @-`
  - 对照上游依赖 `feat-892/design.md` L130-134、L156：`external_credential(action: "run_cli", target_id, command, args, ...)` 通过 `ctx.subprocess.spawn` 启动**单条进程**（无 Shell 管道），其目标绑定契约是 `{ kind: 'cli'; command: string; delivery: 'env' | 'file'; env_names?: string[] }`（注意 `cli` 变体甚至未声明 `args_prefix`）。
  - `feat-873/design.md` L72 仅写「缺失时走 `feat-892` 受控 CLI 凭据卡片交付，遵循携程官方接口/脚本与返回入口」，未说明 `ctrip.md` 实际要绑定哪个 `command` 以及如何在不经过 `bash -c`/`sh -c` 的前提下把 `TRIPAI_API_KEY` 拼装到 JSON POST Body 中：
    - 若将 `target_binding.command` 设为 `bash`/`sh`/`python3`/`node`，模型即可借助同一凭据槽执行任意脚本把携程 Key 外传到任意域名，**直接破坏 `feat-892` 的目标绑定安全边界**；
    - 若将 `target_binding.command` 设为 `curl`，原生 `curl` 无法直接把环境变量安全编码为 JSON 字段 `{"token": ..., "query": ..., "source": "github"}`。
  - 同时，对于「优先复用本机已有旧版携程凭证 `~/.config/tripai-skill/api_key`」分支，原版 `tripai-skill/SKILL.md` L114 会执行 `cat ~/.config/tripai-skill/api_key`；由于该旧本地文件不经 `feat-892` `NanoCredentialStore` 解析，其明文**不在 `SecretRedactionRegistry` 脱敏注册表内**，`design.md` 未规定如何只读探测「文件非空且有效」而不把明文回显到 stdout/stderr/上下文。
- **未修后果**：
  - 实施 worker 写 `ctrip.md` 时无法在不违反 `feat-892` 契约的前提下跑通携程查询，极易退化为绑定 `bash -c` 造成严重凭据外泄缺口，或在旧凭证探测时通过普通 `bash` 将 `~/.config/tripai-skill/api_key` 明文泄露给模型。
- **修订方向**：
  - 在 `design.md` 中明确闭合携程的受控执行方式（例如：在 `nano-pa-ecosystem/scripts/` 下随 Skill 提供极简只读官方请求脚本，硬编码请求官方端点 `https://wendao-skill-prod.ctrip.com/skill/query`，从 `TRIPAI_API_KEY` env 或 `${credential_file:api_key}` 读取 token 并向官方端点发 POST，同时让 `target_binding` 精确绑定该脚本路径——或在 `feat-892` 的 `cli` `target_binding` 增加 `args_prefix` 绑定；并且明确旧本地凭证复用只允许 `test -s ~/.config/tripai-skill/api_key` 探测存在性并在同一脚本内部读取，严禁向 stdout 打印或通过 `read`/`cat` 把文件内容读进模型上下文）。

---

#### `R1-W1` [WARNING] `apps/node/src/capabilities.ts` 的硬编码必改点被误述为「可直接复用」，`builtin-skills.ts` 既有清理能力现状描述不准确

- **具体位置**：
  - `docs/changes/feat-873-pa-ecosystem-entry/design.md` L17-18、L34、L81、L90、L125、L151
  - `apps/node/src/capabilities.ts` L5-11
  - `apps/node/tests/capabilities.test.ts` L8、L32-35
  - `packages/personal-assistant/src/builtin-skills.ts` L105-119、L189-195
  - `packages/personal-assistant/tests/sync-builtin-skills.test.ts` L24、L32
- **证据**：
  1. `apps/node/src/capabilities.ts` L8 硬编码了具体名称：
     `if (name === 'tripai-skill') return !!agent?.personal;`
     而 `design.md` L34 称「`apps/node/src/capabilities.ts` 与 `packages/dsh-integration/src/capabilities.ts` 已具备 PA 默认开启与显式禁用名单过滤，可直接复用」，未明确指出必须将 L8 的 `'tripai-skill'` 替换为 `'nano-pa-ecosystem'`（以及同步更新 `apps/node/tests/capabilities.test.ts` L8、L32-35）。若不修改，`isDefaultOnBuiltinSkill('nano-pa-ecosystem', agent)` 将落入 L10 `return true`，破坏非 PA 的 `default_on` 语义。
  2. `packages/personal-assistant/src/builtin-skills.ts` L192 **已实现** `pruneStaleManagedEntries(personalDir, new Set(personal))`——删除 `assets/personal-skills/tripai-skill/` 后，节点启动同步**已经会自动清除** `~/.nanoassistant/builtin-skills/personal/tripai-skill/`，且 `pruneStaleManagedEntries` 是对托管子目录全量对账清理（用户自建 Skill 本来就不在该目录而在 `~/.agents/skills/`）。`design.md` L90/L125 写成需要补做 `syncBuiltinSkills` 的「仅限托管清单内」清理逻辑，与现状代码不符；实际只需在 `packages/personal-assistant/tests/sync-builtin-skills.test.ts` 将旧 `tripai-skill` 断言改为 `nano-pa-ecosystem` 并补齐「预置旧 `personal/tripai-skill` 被清理」的升级回归测试。
- **未修后果**：
  - 实施者可能漏改 `apps/node/src/capabilities.ts:8` 硬编码，同时无谓修改已经正常工作的 `builtin-skills.ts` 同步代码。

---

#### `R1-W2` [WARNING] 组 1 `agent-context-review` 证据缺少真实出站请求/轨迹核对，且设计缺少模型可见触发样例与滴滴原生形态界定

- **具体位置**：
  - `docs/changes/feat-873-pa-ecosystem-entry/design.md` L70-76、L91-97、L113-114
- **证据**：
  1. **Context 审查证据缺口**：`design.md` L113（组 1：`change-code-review` + `agent-context-review`）的证据方法仅列出「核对 diff、Skill 全文、能力目录与同步单测、以及 `docs_check.py`」，未要求读取组 2 隔离 PA 真实运行产生的实际出站 LLM 请求与轨迹原件来验证：① 日常对话确实未加载 `nano-pa-ecosystem`；② 命中高德/飞猪时仅读取单份对应 `references/*.md` 且未把其余 5 家塞入上下文；③ 重启后复连或跨通道（飞书/微信）引导语义准确。按 `agent-context-review` 规范，静态文本核对不能替代真实消费输入观察。
  2. **缺少模型可见入口边界与重启复连闭环**：`SKILL.md` 未加载前模型只能看到 frontmatter `name` 与 `description`。`design.md` L94 未给出模型可见的 frontmatter 触发范围约束（覆盖的 6 家能力边界、日常闲聊不加载、单条公开抖音链接交由 `nano-social-tools`、外部通道缺 Key 时仍通过 `external_credential(request)` 走安全回链），也未说明高德等动态 MCP 在**节点/会话重启后**的静默复连闭环（先查 `dynamic_mcp(list)` → 若未挂再查 `external_credential(status)` → 已有凭据直接 `dynamic_mcp(mount)`，缺失才 `external_credential(request)`）。
  3. **滴滴原生接入形态未定型**：`design.md` L74 写「按滴滴官方 `didi-ride-skill` / 官方 MCP 指引接通与执行，复用 `feat-892` 动态 MCP 与统一凭据卡片」，但既未明确滴滴官方实际是 Streamable HTTP MCP、stdio MCP 还是 CLI，也未约定若上游端点或包名未能在公开官方渠道确认时如何书写 `didi.md`（避免写入猜测的 URL 误导模型反复调用不存在的端点）。
- **未修后果**：
  - 实施后的 `agent-context-review` 容易退化为纯文档走查而漏掉真实触发漂移；模型在重启后可能重复弹卡而非静默 `dynamic_mcp(mount)`，或在滴滴场景调用猜测的失效端点。

---

### Recommendations

- **`R1-R1`**：在 `design.md` 明确存量 PA 升级时的禁用名单语义——若某存量 PA 此前在 `skills`（`explicit_denylist`）中禁用了旧 `tripai-skill`，升级收敛为新名称 `nano-pa-ecosystem` 后按现行 `explicit_denylist` 规则默认开启（因新 Skill 覆盖 6 家生态且零预装，无需迁移旧 `tripai-skill` 禁用项），避免实施期产生兼容迁移歧义。
- **`R1-R2`**：在 `M1` 范围中补全必改测试文件（`packages/personal-assistant/tests/sync-builtin-skills.test.ts`、`apps/node/tests/capabilities.test.ts`、`apps/node/tests/configuration.test.ts`）；并在单 PR 双 Unit 交付交接中明确：虽然 `scripts/check_change_unit_archived.py` 按分支名 `unit/feat-892-*` 校验 `feat-892` 归档，但交付前须同步将 `feat-873` 完整归档至 `docs/changes/archive/feat-873-pa-ecosystem-entry/`，并核对 `docs/specs/gateway/spec.md` 的 Requirement 计数通过 `scripts/docs_check.py`。
- **`R1-R3`**：建议在 `fliggy.md`、`douyin.md`、`meituan-paotui.md` 中约定统一的最小只读环境探测步骤（如 `command -v` 与 `uname -m` 识别 Linux arm64），让 PA 在加载指引后第一步即可准确判定「本节点支持或受限 / 已安装或未安装」，避免在受限架构上盲目执行安装或扫码命令。

### Author Resolutions (Round 1)

- **`R1-C1` — `accepted`**：已明确决策将 `apps/node/src/configuration.ts:130` 的 `builtin-skills/personal` 从 `audience: 'shared'` 调整为 `audience: 'root_only'`，使 DSH Worker 与外部 CLI Worker 复用既有过滤自动隐藏 `nano-pa-ecosystem`，与 `feat-892` 根会话专属工具边界完全闭合；已同步纳入 `design.md` §涉及范围、§关键决策-1、§五端对齐矩阵、§Milestones 及 delta-spec。
- **`R1-C2` — `accepted`**：已重构 `specs/gateway/agent-capabilities.md`：① 使用 `REMOVED Requirements` 精确锚定 canonical L35 `携程问道 Skill 随安装版本仅向 PA 默认提供` + `ADDED Requirements` 新增统一生态入口并补齐非 PA 自建 Skill 保持、携程既有本地凭证安全复用、已就绪静默复用、抖音扫码前必告、美团跑腿边界与未授权不履约全部 Scenario；② 使用 `MODIFIED Requirements` 精确锚定并同步更新 canonical L295 `PA 内置 skill 启动自举`（含 `personal/` 更新与 L364 Worker 隐藏 Scenario）及 L1270 `DSH 与外部 CLI Worker 产品能力完全对称且主 Agent 专属工具统一硬隔离` Scenario。
- **`R1-C3` — `accepted`**：已通过双 unit 协同闭合携程安全执行边界：① 在 `feat-892` 的 `cli` `target_binding` 增加 `args_prefix` 并禁止裸绑定通用解释器/Shell；② 在 `feat-873` 随 Skill 提供极简零依赖固定官方端点脚本 `nano-pa-ecosystem/scripts/ctrip-query.mjs`（硬编码 `https://wendao-skill-prod.ctrip.com/skill/query`、禁止向 stdout/stderr 打印 token），新 Key 经 `feat-892` `run_cli` 绑定该脚本路径执行；旧本地凭证复用仅允许 `test -s ~/.config/tripai-skill/api_key` 只读探测并在脚本内 `--use-local-file` 读取，严禁 `cat`/`read` 泄露明文到上下文。修订位置：`design.md` §涉及范围、§关键决策-2、§Milestones。
- **`R1-W1` — `accepted`**：已准确修正现状与必改点描述：① 明确替换 `apps/node/src/capabilities.ts:8` 硬编码 `'tripai-skill'` 为 `'nano-pa-ecosystem'` 并更新 `apps/node/tests/capabilities.test.ts`；② 如实记录 `packages/personal-assistant/src/builtin-skills.ts:192` 已具备 `pruneStaleManagedEntries(personalDir, new Set(personal))` 自动清理，无需改写同步实现，改为在 `sync-builtin-skills.test.ts` 更新断言并补齐旧 `personal/tripai-skill` 升级清理回归用例。修订位置：`design.md` §现状分析、§关键决策-3、§Milestones。
- **`R1-W2` — `accepted`**：① 组 1 审查证据方法已补充要求核对组 2 隔离 PA 实测产生的出站 LLM 请求与轨迹原件；② 补齐 `SKILL.md` frontmatter 精准触发边界、高德等动态 MCP 的重启静默复连顺序（`list → status → mount → request`）以及外部通道回链约束；③ 明确滴滴官方原生形态核实与「绝不写入猜测端点 URL」的防幻觉规则。修订位置：`design.md` §关键决策-2、§接口与数据流、§本次审查安排、§Milestones。
- **`R1-R1` — `accepted`**：已在 `design.md` §既有约束 明确存量 PA `explicit_denylist` 升级收敛语义（旧 `tripai-skill` 禁用不迁移，新名称按现行规则默认开启、显式禁用生效）。
- **`R1-R2` — `accepted`**：已在 `design.md` §Milestones 补全受影响测试文件，并在 §风险与回退 明确单 PR 双 Unit 归档与 `docs_check.py` / `check_platform_parity.py` / `check_change_unit_archived.py` 核对步骤。
- **`R1-R3` — `accepted`**：已在 `design.md` §关键决策-2 与 §接口与数据流 约定 CLI 指引统一采用最小只读环境/架构探测（`command -v`、`uname -m`）。


---

## Round 2

- **Reviewer Target**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, integrated `agent-context-review` design mode, conversation `fe13382d-8532-4c32-801c-d7a1f7700258`)
- **Target Artifact / Commit**: `docs/changes/feat-873-pa-ecosystem-entry/` at frozen commit `d2f2f25084b78c936b14820da6556cc625df6dc7` (branch `unit/feat-892-agent-credential-handoff-and-dynamic-mcp`)
- **review_mode**: `delta`
- **mode_reason**: 本轮修订针对 Round 1 的全部阻塞项引入了有界实质设计变更（`personal/` 调整为 `audience: 'root_only'`、新增 `scripts/ctrip-query.mjs` 并对接 `feat-892` `cli.args_prefix` 绑定、重写 `specs/gateway/agent-capabilities.md`、更新组 1 审查证据与 M1 范围），同时 `spec.md`、零业务转发层架构与 `nano-social-tools` 独立边界未变，适合以 `delta` 模式核验所有历史问题闭环与改动波及面。
- **started_at**: `2026-12-08T14:26:08+09:00`
- **completed_at**: `2026-12-08T14:27:45+09:00`
- **duration**: `1m 37s`

### Verdict

**Issues Found** — `0 CRITICAL`, `1 WARNING`, `1 Recommendation`

> Round 1 的 3 项 CRITICAL 与 2 项 WARNING 中，4 项（`R1-C1`、`R1-C3`、`R1-W1`、`R1-W2`）均已实质闭环，`R1-C2` 的主要锚定与 Scenario 缺口也已补齐；但重写后的 `specs/gateway/agent-capabilities.md` 在 L52-60 将 `Scenario: DSH 与外部 CLI Worker 产品能力完全对称且主 Agent 专属工具统一硬隔离` 错挂在了 `Requirement: Agent 工具集 SHALL 按工具选择兑现，Feature 保证完整依赖`（canonical L848）下，而非其真实所属的 `Requirement: Global 的一级执行者获得独立工作能力，二级沿用原生子 agent`（canonical L1242），且删减了原 L1272 的两条现行保证（见 `R2-W1`）。修正该处 delta-spec 锚点后即可通过 Gate 2。

---

### Coverage 与证据

- **本轮变化与波及面核查（`ca1ff1bc0..d2f2f2508`）**：
  - `docs/changes/feat-873-pa-ecosystem-entry/design.md`（L14-162）：核对 `personal/` `root_only` 决策、`apps/node/src/{configuration,capabilities}.ts` 必改点、`scripts/ctrip-query.mjs` 与 `feat-892` 参数对齐、frontmatter 触发边界、高德重启复连顺序、滴滴防猜测 URL 规则、组 1 实测出站请求核对与 `M1` 范围。
  - 跨 unit 接口对齐核查：对照同期提交的 `docs/changes/feat-892-agent-credential-handoff-and-dynamic-mcp/design.md`（L110, L117, L131, L158, L180, L261-267），确认 `external_credential(status, consumer_id="amap-mcp")`、`delivery_mode="cli"`、`target_binding: { kind: "cli", command: "node", args_prefix: [...], delivery: "env", env_names: ["TRIPAI_API_KEY"] }` 与禁止裸绑定解释器的规则完全匹配。
  - `docs/changes/feat-873-pa-ecosystem-entry/specs/gateway/agent-capabilities.md`（L1-60）逐条对照 canonical `docs/specs/gateway/agent-capabilities.md`（L35-49, L295, L361-365, L848, L1242, L1269-1273）：发现 L52-60 错锚 Requirement 标题并漏保留 L1272 部分子句（见 `R2-W1`）。
  - 文档完整性核验：`python3 scripts/docs_check.py` 在 `d2f2f2508` 通过（`259 maintained Markdown sources, 75 required routes`）。
- **未受影响项（`retained_from: Round 1`）**：
  - `spec.md` 需求覆盖与零业务转发层架构边界、`packages/dsh-integration/src/assets/social-tools.ts` 独立保留、`packages/personal-assistant/src/builtin-skills.ts:192` 既有 `pruneStaleManagedEntries` 实现、`packages/dsh-integration/src/knowledge/dreaming-agent.ts:69-81` 对 `root_only` 的兼容性、五端对齐矩阵（`Web`/`Desktop`/`iOS` `platform-exempt`，`Node` `native-sync`）与无一次性部署迁移判断均未变化，沿用 Round 1 核实证据。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted`（`personal/` 改 `audience: 'root_only'` 并补入 `configuration.ts` 与测试） | `design.md` L19、L49、L65-69、L96、L98、L117、L162 已完整落位，`apps/node/src/configuration.ts` 与 `configuration.test.ts` 已纳入 `M1`；复核 `dsh-integration/src/capabilities.ts:248`、`cli-skills.ts:110-112`、`dreaming-agent.ts:69-81` 确认自动隐藏且无副作用。 | `closed` |
| `R1-C2` | `accepted`（重写 delta-spec：`REMOVED` + `ADDED` + `MODIFIED`） | `specs/gateway/agent-capabilities.md` L5-50 已精确锚定 canonical L35（`REMOVED`）与 L295（`MODIFIED: PA 内置 skill 启动自举`），并补齐全部缺失 Scenario；**但 L52-60 为 L1269 Scenario 选错了父级 Requirement 标题（指向 L848 而非 L1242）且裁剪了 L1272 既有子句**，收窄转列 `R2-W1`。 | `still-open`（收窄降级为 `R2-W1`） |
| `R1-C3` | `accepted`（`feat-892` 增加 `cli.args_prefix` 禁裸解释器 + `feat-873` 附固定端点 `scripts/ctrip-query.mjs` + 旧凭证禁 `cat`） | 对照 `feat-892/design.md` L131、L180、L262-264 与 `feat-873/design.md` L16、L76-78、L162：`node` 绑定固定只读脚本 `args_prefix` 防止 `-e` 绕过且硬编码官方 URL，`--use-local-file` 与只读存在性探测避免明文入上下文，接口与安全边界闭合。 | `closed` |
| `R1-W1` | `accepted`（明确改 `capabilities.ts:8` 硬编码，修正 `builtin-skills.ts` 现状描述并补测试） | `design.md` L20-21、L38、L67、L83-85、L141、L162 已准确写明替换 `capabilities.ts:8` 硬编码、保留 `builtin-skills.ts:192` 既有清理实现，并在 `M1` 补齐 `sync-builtin-skills.test.ts` 与 `capabilities.test.ts` 更新及升级清理回归测试。 | `closed` |
| `R1-W2` | `accepted`（组 1 增补实测出站请求核对；补齐 frontmatter 边界、重启复连顺序与滴滴防猜测规则） | `design.md` L74、L80、L99-107、L123、L162 已覆盖全部三点：组 1 绑定读取组 2 出站 LLM 请求与轨迹原件；frontmatter 触发/排除与 `list → status → mount → request` 顺序清晰；滴滴明确核实官方仓库、严禁写猜测 URL。 | `closed` |
| `R1-R1`..`R1-R3` | `accepted` | `design.md` L32（存量 denylist 升级语义）、L75/L79/L81/L106（CLI 最小只读探测）、L136/L162（测试文件与双 Unit 归档检查）均已落地。 | `closed` |

---

### Issues

#### `R2-W1` [WARNING] Delta-spec L52-60 将 Worker 对称性 Scenario 错锚到错误父级 Requirement，且删减了 canonical L1272 仍适用的两条保证

- **具体位置**：
  - `docs/changes/feat-873-pa-ecosystem-entry/specs/gateway/agent-capabilities.md` L52-60
  - `docs/specs/gateway/agent-capabilities.md` L848（`Requirement: Agent 工具集 SHALL 按工具选择兑现，Feature 保证完整依赖`）、L1242（`Requirement: Global 的一级执行者获得独立工作能力，二级沿用原生子 agent`）、L1269-1273
- **证据**：
  1. `feat-873/specs/gateway/agent-capabilities.md` L52 将 `#### Scenario: DSH 与外部 CLI Worker 产品能力完全对称且主 Agent 专属工具统一硬隔离` 放在 `### Requirement: Agent 工具集 SHALL 按工具选择兑现，Feature 保证完整依赖`（canonical L848）下；但核查 canonical `docs/specs/gateway/agent-capabilities.md`，该 Scenario 实际位于 **L1269**，隶属于 **L1242 `### Requirement: Global 的一级执行者获得独立工作能力，二级沿用原生子 agent`**。
  2. 对比 canonical L1272 与 delta-spec L59：delta-spec 重写 `THEN` 行时意外删去了两条仍适用的既有契约保证——「（外部 CLI 原生扫描 `.agents/skills/` 时通过指令声明配合 `explicit_denylist` 边界）」以及「并均获得对等的通用端到端闭环职责引导（自行方案、执行、核验与按需组织自身内部帮手/独立复核，不写入针对单一沙箱报错的特化补丁）」。
- **未修后果**：
  - 归并阶段按 delta-spec 标题定位 L848 时无法匹配 L1269 原 Scenario，易造成 L848 重复新增一条 Scenario 而 L1270 残留过时的「（PA 含 `personal/`）」断言；且直接覆盖 L1272 会静默丢失既有 Worker 端到端闭环职责与外部 CLI `explicit_denylist` 契约条款。
- **修订方向**：
  - 将 `specs/gateway/agent-capabilities.md` L52 标题改为精确的 `### Requirement: Global 的一级执行者获得独立工作能力，二级沿用原生子 agent`，并在 L59 完整保留 canonical L1272 原有的外部 CLI `explicit_denylist` 与 Worker 通用端到端闭环职责描述，仅变更 `personal/` 归属（从 `GIVEN` 移入 `AND` 隐藏项，并同步列出 `external_credential` / `dynamic_mcp`）。

---

### Recommendations

- **`R2-R1`**：`design.md` L78 使用 POSIX `test -s ~/.config/tripai-skill/api_key` 探测携程旧本地凭证；鉴于五端对齐矩阵声明 `Node (macOS / Windows / Linux)` 为 `native-sync` 且 `scripts/ctrip-query.mjs` 本身已是跨平台 Node 脚本，建议为 `ctrip-query.mjs` 增加 `--check-local-file` 只读探测参数（仅输出 `{"configured":true|false}`、绝不输出文件内容），在 Windows 上也能以同一条命令零差异执行。

### Author Resolutions (Round 2)

- **`R2-W1` — `accepted`**：已将 `specs/gateway/agent-capabilities.md` 中 `Scenario: DSH 与外部 CLI Worker 产品能力完全对称且主 Agent 专属工具统一硬隔离` 重新精确锚定到其真实 canonical 父级 `### Requirement: Global 的一级执行者获得独立工作能力，二级沿用原生子 agent`（L1242），完整保留 canonical L1272 的全部适用子句（含外部 CLI `explicit_denylist` 边界与通用端到端闭环职责引导），并明确保留两个 `MODIFIED` Requirement 下其余全部适用既有 Scenario。
- **`R2-R1` — `accepted`**：已在 `design.md` §关键决策-2 将携程旧本地凭证存在性探测改为跨平台只读参数 `node .../scripts/ctrip-query.mjs --check-local-file`，替代 POSIX `test -s`，实现 macOS / Windows / Linux 行为一致。


---

## Round 3

- **Reviewer Target**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, integrated `agent-context-review` design mode, conversation `fe13382d-8532-4c32-801c-d7a1f7700258`)
- **Target Artifact / Commit**: `docs/changes/feat-873-pa-ecosystem-entry/` at frozen commit `b3e2843203969a888ad14a8be1d927177a9b1dee` (branch `unit/feat-892-agent-credential-handoff-and-dynamic-mcp`)
- **review_mode**: `closure`
- **mode_reason**: `d2f2f2508..b3e284320` 仅包含针对 Round 2 唯一剩余告警 `R2-W1` 的 delta-spec 锚点修正与既有 Scenario/条款保全，以及采纳可选建议 `R2-R1` 的单行跨平台只读探测参数更新，未引入新的架构决策、共享接口或里程碑变化，适合以 `closure` 模式核实闭环。
- **started_at**: `2026-12-08T14:29:46+09:00`
- **completed_at**: `2026-12-08T14:30:20+09:00`
- **duration**: `34s`

### Verdict

**Approved** — `0 CRITICAL`, `0 WARNING`, `0 Recommendations`

> 全部历史问题（Round 1 `R1-C1..C3`、`R1-W1..W2`、`R1-R1..R3` 及 Round 2 `R2-W1`、`R2-R1`）均已核实闭环，delta-spec 锚点与 canonical 契约逐条对齐无遗漏，满足进入实施阶段（Gate 2 通过）条件。

---

### Coverage 与证据

- **变更核查（`d2f2f2508..b3e284320`）**：
  - `docs/changes/feat-873-pa-ecosystem-entry/specs/gateway/agent-capabilities.md`（L37-62）：逐字对照 canonical `docs/specs/gateway/agent-capabilities.md` L293-366 与 L1242-1274，确认：
    1. `PA 内置 skill 启动自举` 正文完整更新 `personal/` 为 PA 根会话专属 `nano-pa-ecosystem` 且明确清理旧 `tripai-skill`，并逐一列出原样保留的全部 10 条既有 Scenario；
    2. `Scenario: DSH 与外部 CLI Worker 产品能力完全对称且主 Agent 专属工具统一硬隔离` 已精确锚定到真实父级 `### Requirement: Global 的一级执行者获得独立工作能力，二级沿用原生子 agent`（canonical L1242），前 4 条既有 Scenario 逐一列出原样保留，L61 完整保留 canonical L1272 的全部适用子句（含外部 CLI `explicit_denylist` 边界与通用端到端闭环职责引导），L62 将 `builtin-skills/personal/` 与 `external_credential`/`dynamic_mcp` 同步归入对所有 Worker 统一不可见项。
  - `docs/changes/feat-873-pa-ecosystem-entry/design.md`（L78）：核实已改为跨平台 `node <personal-builtin-root>/nano-pa-ecosystem/scripts/ctrip-query.mjs --check-local-file`（兼容 macOS / Windows / Linux），保留禁 `cat`/`read` 明文泄露约束。
  - 完整性脚本验证：`python3 scripts/docs_check.py` 在 `b3e284320` 通过（`259 maintained Markdown sources, 75 required routes`）。
- **未受影响项（`retained_from: Round 1, Round 2`）**：其余现状断言、架构边界、`personal/` `root_only` 与 `capabilities.ts:8` 必改点、携程 `ctrip-query.mjs` 与 `feat-892` 接口闭合、Agent Context Engineering 约束、五端对齐矩阵、审查编组与 M1 范围未发生变化，沿用 Round 1 与 Round 2 证据。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R2-W1`（继承自 `R1-C2` 残余项） | `accepted`（重新锚定到 canonical L1242 并完整保留 L1272 子句与全部适用既有 Scenario） | 核对 `specs/gateway/agent-capabilities.md` L37-62 与 canonical `docs/specs/gateway/agent-capabilities.md` L293-366、L1242-1274：父级 Requirement 标题、保留 Scenario 列表（10 条 + 4 条）与 L1272 全部适用子句均逐字对齐无丢失。 | `closed` |
| `R2-R1` | `accepted`（`design.md` L78 改用 `--check-local-file` 替代 `test -s`） | 核对 `git diff d2f2f2508..b3e284320 -- docs/changes/feat-873-pa-ecosystem-entry/design.md`：已更新为跨平台 `node <personal-builtin-root>/nano-pa-ecosystem/scripts/ctrip-query.mjs --check-local-file`。 | `closed` |

---

### Issues

无（`0 CRITICAL`, `0 WARNING`）。

---

### Recommendations

无。
