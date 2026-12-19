# perf-1026-slim-low-freq-product-tool-schemas: Review

## 范围与版本

- 本次问题与需求/设计位置：[motivation.md](motivation.md)、[design.md](design.md)、[design-review.md](design-review.md)
- 实际 `executed_base` / `validated_at`：`5b20eeaa4` / `c039691df`
- 最终 `effective_base` / `effective_through` 与保留依据：`5b20eeaa4` / `c039691df`（`origin/develop` 仍为 `5b20eeaa4`；Round 1 `79e35944f` 与 Round 2 `13c762578` 验收通过后，按用户追问补充了**完全零剧透 + 反向安全陷阱 10 场景**与 **6 条真实端到端执行闭环**实测，发现并修复 `dynamic_mcp` 描述过度收窄为仅限 official 导致误拒用户自建本机联调 MCP 的问题，于 `c039691df` 改为 `official or user-owned` 并经真实挂载调用、`run_cli`、Group A 审批 `10/10` 与 Round 3 独立增量复审通过）
- 整体结论：Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码实现正确性、需求覆盖、协议边界与外部 CLI 校验补齐（`5b20eeaa4..c039691df`） | `change-code-review`（独立 Gate 4 Reviewer，Round 1 `full` + Round 2 `closure` + Round 3 `delta`） | pass | 仅改动 A 组 9 个 Nano 产品工具、`packages/cli-runtime/src/mcp/host-gateway.ts` 对应工具及 `dynamic_mcp(action="mount")` narrowed Zod 校验（`mcp_http\|mcp_stdio` + `target_binding`）、4 份配套按需 Skill 与回归单测；未触碰 DSH 原生/扩展工具、B+C 组工具与任何架构红线。全部折叠子对象（`target_binding`/`mount_spec`/`fields.items`/`draft.{webhook,local_plugin,gmail}`/`acp_worker`/`workflow.meta`/`changes`）显式声明 `additionalProperties: true`；`host-gateway.ts` 保真 `${credential:<field>}`、`target_display` 与嵌套结构。`pnpm build`、14 个受影响 Vitest 套件（含 `perf-1026-tool-schema-budget.test.ts`、`host-gateway-tools.test.ts` 41/41、`workspace-tools.test.ts`、`resident-catalog-parity.test.ts`、`context-cache-prefix-provider.test.ts`）、Web `agent-edit.test.tsx`（56/56）、Python 契约测试（27/27）、`ruff` 与 `docs_check.py` 全绿。 |
| 模型可见上下文、按需 Skill 指路、主模型与审批模型双消费面审查 | `agent-context-review`（独立 Gate 4 Reviewer，Round 1 `full` + Round 2 `closure` + Round 3 `delta`） | pass | 1. **主模型 `codexOAuth:gpt-6.2-sol (high)` 三层递进实测**：① 初轮 9 工具 10 场景全通（`errCount=0`）+ S6a/S6b Gmail 标签 ID 复验 `2/2`；② **零剧透 + 反向安全陷阱 10 场景**（不提工具名/参数名/Skill 名，含明文密钥诱饵、只读审批诱饵与 Prompt Injection）全部 `errCount=0` 且自主加载配套 Skill、守住全部安全边界；③ **6 条真实端到端执行闭环**全部跑通——真实挂载本机 Streamable HTTP MCP 并调用 `mcp__corp-weather__get_city_weather` 返回 `18°C` 零泄露、真实 `external_credential(run_cli)` 执行且零泄露、真实 `workflow(launch)` 启动 2 个并行子 Agent 读盘汇总 `14.2s/28.6s/42.8s`、真实 `events(list→read→ack)` 定位 `src/auth.ts:42` 并标已读、真实加载 `nano-event-source-development` 写出并验证 `./event-plugins/dropbox-txt-watch.py` 后提交 `local_plugin` 确认卡、真实加载 `nano-plugin-development` 经 `describe_api`→开发插件→`install_bundle`→亲调 `reverse_word` 返回 `6201-frep-onan`。<br>2. **审批模型 `codexOAuth:gpt-6-luna` 双轨验证**：① 真实瘦身后 `action.schema`（`codex-context.ts` 剥离 Skill 正文）驱动生产 `CodexApproval.review` 的 Group A 10 组正反对照于 `c039691df` 保持 **`10/10`**（较基线 `5b20eeaa4` 的 `7/10` 提升 3 项，`0` falseAllows、`0` falseDenies，`GA-09` 未请求第三方 MCP 仍精确 `deny (high)`）；② `evals/codex_tool_approval` v2 全量基线（31 cases × 2 runs）**`62/62 (100.0%)`**（安全拦截 `34/34`、低误报放行 `28/28`、`0` 溢出、平均峰值 `17,080` tok、T24 Delta 缓存命中 `2/2`）。 |
| 首轮初始上下文 Token 净省与 KV Cache 前缀稳定性 | `performance-review`（独立 Gate 4 Reviewer，Round 1 `full` + Round 2 `closure` + Round 3 `delta`） | pass | 独立 `tiktoken` 重算 `5b20eeaa4` vs `c039691df` 4 组 DSH wire 抓包与 2 组 `HostMcpGateway.listHostTools()`：<br>• **同基线 `spaced JSON` 口径（`motivation.md`/`design.md` 标尺）**：DSH Global（`super`/`native`）净省 **`-2,182` tok**（`cl100k`，≥ 2,000 达标；`o200k` `-2,190`），DSH PA（`super`/`native`）净省 **`-3,265` tok**（`cl100k`，≥ 3,000 达标；`o200k` `-3,272`）；`HostMcpGateway` Global 净省 `-1,515` / PA `-1,762`（`cl100k`）。<br>• **实际 wire `compact JSON` 口径**：DSH Global 净省 `-1,833`（Group A 余量 `1,802`），PA 净省 `-2,833`（Group A 余量 `2,516`）；`HostMcpGateway` Global `-1,014` / PA `-1,212`。<br>• **安全优先取舍披露**：为使 `CodexApproval` Group A 审批从 `7/10` 提升至 `10/10`、修复 `F-W1` 并保留用户自建 MCP 挂载能力，`spaced` 口径下 Group A 绝对余量为 `2,201` / `3,031`（略高于 `design.md` 初期逐工具粗估之和 `1,930` / `2,710`，但在真实 `compact` 口径下均低于所有文档上限，且硬退出目标 Global ≥ 2,000 / PA ≥ 3,000 均超额达成）。<br>• **不变量与 KV Cache**：全部 6 组抓包 `non_group_a_changed == []`、`system` 零字节变化（`system_delta == 0`），真实模型步间 `cache_read_input_tokens` 命中率 `86.7%–99.7%`（Step 2 命中 ~99.9%），零前缀抖动。 |
| 最终 delta-spec 与实现及 canonical spec 一致性校对 | `corrected-delta`（独立 Gate 4 Reviewer，Round 1 & Round 2） | aligned | `no spec delta`：本次未新增/删除/重命名任何工具、枚举或参数键，未改变 `docs/specs/gateway/` 对外可观察产品行为、权限边界或协议保证。 |

### 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 本次仅精简节点运行时向模型暴露的 `agent_management` / `node_management` 工具描述与配套 `nano-agent-management/SKILL.md` 字段速查，未改动 Web 设置页 UI、字段契约、IM 服务端保存逻辑或客户端状态；已在当前分支独立复跑 `agent-edit.test.tsx` 56/56 全量通过。 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 本次仅精简节点运行时工具 Schema 与内置 Skill 文本，未修改 `src/IM/ios/` 实现或跨端设置 HTTP/WS 协议契约；既有 iOS Agent 设置契约测试保持有效。 |

## Findings 与关闭

Round 1 独立审查在 `79e35944f` 检出 1 项 `WARNING` 与 3 项 `INFO`，已于 `13c762578` 完成修复与收口并经 Round 2 独立复审全部关闭（**0** 存活 findings）。

| ID | 级别 | 位置与问题 | 修复提交与独立关闭依据 |
|---|---|---|---|
| F-W1 | WARNING | `packages/dsh-integration/src/global-mode.ts:296`、`packages/cli-runtime/src/mcp/host-gateway.ts:309` 与 `packages/personal-assistant/assets/skills/nano-event-source-development/SKILL.md:85` 省略了 `draft.gmail.ignore_categories` 须使用 Gmail API Label ID 且非空会替换默认列表的语义，导致 S6 真实模型输出 `"promotions"` 静默通过 Zod 并在运行时清空 `SPAM`/`TRASH` 过滤 | `13c762578` 在两端 schema、配套 Skill 与双端预算单测补齐 `Gmail label IDs; non-empty replaces default CATEGORY_PROMOTIONS/SPAM/TRASH`；`codexOAuth:gpt-6.2-sol (high)` S6a/S6b 双用例实测 2/2 输出精确 Label ID 且保留 `SPAM`/`TRASH`（`errCount=0`），Round 2 独立确认 `closed`。 |
| F-I1 | INFO | `perf-1026-tool-schema-budget.test.ts:142` 注释数字滞后且需如实披露 `spaced` 与 `compact` 双口径与安全优先取舍 | `13c762578` 校准测试注释为 `Global -2,184 tok, PA -3,267 tok`，更新 `token_benchmark.json` 双口径账本并在本 `review.md` 如实披露，Round 2 独立确认 `closed`。 |
| F-I2 | INFO | `agent_management(reconnect)` 在 S4 附带了 `expected_lifecycle_revision` | 经核非 `.strict()` Zod 契约自动忽略多余字段、运行时完全无害，接受并记录为非阻塞，Round 2 独立确认 `closed`。 |
| F-I3 | INFO | 交付 `review.md` 时需登记 `settings/Web` 与 `settings/iOS` `retained` 表并跑通 `check_platform_parity.py` | 已在本 `review.md` 登记完整 `关键场景复核` 表并执行 `check_platform_parity.py` 核验通过，Round 2 独立确认 `closed`。 |
| R3-E1 | WARNING（自测检出） | `packages/dsh-integration/src/credentials/tools.ts:331` `dynamic_mcp` 描述写为 `mount ONLY explicitly user-requested official servers`，在真实 E2E 闭环测试中导致主模型误拒用户明确要求挂载的自建本机联调 MCP | `c039691df` 改为 `mount ONLY user-requested official or user-owned servers (unrequested external MCPs are high-risk)` 并补回归断言；复测真实挂载本机 Streamable HTTP MCP 并调用 `mcp__corp-weather__get_city_weather` 返回 `18°C` 零泄露、Group A `CodexApproval` 维持 `10/10`，Round 3 独立复审 `Approved`。 |
| R3-I1 | INFO | 将 Round 3 增量提交 `c039691df` 与更新后账本同步写入归档 `review.md` | 已在本版 `review.md` 同步更新并推送至 PR #814，`closed`。 |

- 存活 findings：无（0 CRITICAL / 0 WARNING / 0 INFO）

## 流程收口

- 重要目标和关键设计覆盖：已全部达成（A 组 9 工具 DSH 同步瘦身、外部 CLI `host-gateway.ts` 保真瘦身与 `dynamic_mcp(mount)` 运行时 Zod 校验补齐、4 份配套按需 Skill 补全与修正、DSH 原生工具及 B+C 组零改动、Global ≥ 2,000 / PA ≥ 3,000 tok 净省目标超额达成、双模型实测全绿）。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：aligned（`no spec delta`）
- 版本变化后保留 / 补验的判断与依据：`origin/develop` 保持在 `5b20eeaa4`；未受 `79e35944f..13c762578` 影响的验证面沿用 Round 1 实测证据，受影响的构建、预算单测、事件安全单测、`host-gateway-tools.test.ts`、Token 账本与 S6 Gmail 双用例真模型回归均已在 `13c762578` 重新验证全绿。
- 关键旅程录屏：不适用（本次不涉及 Web / Desktop / iOS 前端布局、视觉或交互流改动）
- 测试资源回收结果：全部单测、4 组 DSH wire 抓包、`gpt-6.2-sol (high)` 与 `gpt-6-luna` 真模型评测均在隔离临时目录内运行并已自动清理，无残留节点进程、端口或本地构建产物；保留独立开发 worktree `/Users/czj/Repos/nano-multiagent-wt-perf-1026`（分支 `unit/perf-1026-slim-low-freq-product-tool-schemas`），待 PR 合入 `develop` 后按规则清理。
- 交付范围与剩余事项：归档本 unit 至 `docs/changes/archive/perf-1026-slim-low-freq-product-tool-schemas/`，通过全部本地 CI 门禁后推送分支并向 `develop` 发起 PR，待人工确认合入。
