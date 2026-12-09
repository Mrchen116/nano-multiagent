# feat-883-computer-use-feature-and-skill: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)（含 `## 本次审查安排` 与 `## Changelog`）、[specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)、[specs/im/agents-nodes.md](specs/im/agents-nodes.md)
- 实际 `executed_base` / `validated_at`：`ac44fac3f`（`origin/develop`，已含 `refactor-881-skill-denylist-only`） / `4f440043fa593f0eb1f7ddef7eca06704c650459`（首轮审查），修复后 `validated_at`：`5ebf7f8fed414215ee73ebc15cc927221998e1ee`（G1 R2 复验）
- 最终 `effective_base` / `effective_through` 与保留依据：`aaf0740fe`（已合入 `feat-882`） / 当前交付分支 HEAD。G1 R2 已对 `4f440043f..5ebf7f8fe` 全部 5 个文件的代码与受影响 Context 增量完成独立复验并关闭全部 findings；交付前同步 `origin/develop`（`ac44fac3f -> aaf0740fe`）仅涉及删除已被 `feat-883` 移除的 `cua-driver/NANO.md` 及在 `docs/specs/gateway/agent-capabilities.md` 完整保留 `feat-882` 主人自动授权/fail-closed/表面互斥条款，`feat-883` 代码与 Context 逻辑零变更，经 `pnpm build` 与 `feat-882`/`feat-883` 联合回归复跑全部通过，保留 G1 与 G2 `pass` 结论（`retained`）。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `computer_use` Feature 契约、新建 PA 默认开启（含旧节点缺能力安全跳过）与普通助手默认关闭、存量 `tool_allowlist` 零迁移兼容、防误关保护、TS/iOS 镜像、`install.sh`、`PATH` 旁路移除与架构红线 | `change-code-review` · 独立审查者 G1（`f9ff2988-8981-4a2e-8336-21ef01bd5ef8`）· full（R1）+ closure/delta（R2） | **pass** | 全量 diff 逐文件核查；R1 发现的 `G1-1`、`G1-2`、`G1-4` 已在 `5ebf7f8fe` 修复并由 G1 R2 独立复验关闭。全仓构建与测试：`pnpm build`（含 `node scripts/build-node-release.mjs`）、`pnpm check:ios-runtime`、`pytest tests/contract/test_runtime_dependency_contract.py`（15/15）、`python3 scripts/docs_check.py`（0 error）、`python3 scripts/check_platform_parity.py`、Backend Vitest 17 文件（含 `computer-use-skill-gating.test.ts` 4/4 等全部通过）、Frontend Vitest 4 文件（41/41）+ `npm run build`、iOS `CapabilitySelectionTests`（6/6 via `xcodebuild test`）。 |
| 模型可见 `nano-computer-use/SKILL.md` 与 `browser.ts`/`desktop.ts` 动作对齐、物理分区 `computer/` 隔离与旧 `cua-driver` 清理、主 Agent / DSH Worker / Codex / Claude / Antigravity（含 `--add-dir` 与 0 噪音提示）/ SlashPicker / `restrictSelection` 热收紧全链路 | `agent-context-review` · 独立审查者 G1（`f9ff2988-8981-4a2e-8336-21ef01bd5ef8`）· full（R1）+ delta（R2） | **pass** | G1 亲自通读 `nano-computer-use/SKILL.md`（L1-65）并逐项核对 `browser.ts`（17/17 动作）与 `desktop.ts`（12/12 动作）；在 worktree 实际运行编译产物 `syncBuiltinSkills` + `changeCapability(off)` + `buildCliSkillContext`，实测关闭态（含默认开后手动关闭的 PA）三端 CLI 均 `hasDisabled=false, hasCu=false, addDirsHasComputer=false`，叠加其他禁用 Skill 时仅输出其他项；开启态 `nano-computer-use` 排在 26 个 `lark-*` 之前不被 8 KiB 截断。*限制*：未接入真实外部 LLM 验证主观工具选择倾向，结论基于真实产物、出站上下文快照与受控 DSH Worker 轨迹测试。 |
| 两份 delta-spec（`gateway/agent-capabilities.md`、`im/agents-nodes.md`）与现行 canonical specs 对齐与归并就绪度 | `change-code-review`（delta 校对）· 独立审查者 G1（`f9ff2988-8981-4a2e-8336-21ef01bd5ef8`）· R1 + R2 retained | **pass**（`retained`） | 对照已合入 `refactor-881` 的 `docs/specs/gateway/agent-capabilities.md`（L14-31、L290-299、L883-900）与 `docs/specs/im/agents-nodes.md`（L1285-1294）核对一致无冲突；R1 标记的 `implementation-mismatch`（G1-1 / G1-2）在 `5ebf7f8fe` 关闭后实现与 delta-spec 完全对齐。 |
| Web / Desktop 助手新建与编辑页「电脑操作」Feature 开关、两列网格外全宽 Chrome 配对引导卡片、开启态防误关阻断、Skills/Tools 联动、保存往返与节点「电脑」页非回归 | `frontend-experience-review` · 独立审查者 G2（`a18248fb-ac2d-433a-9f9a-6142904a607d`）· full（`4f440043f`）+ `retained`（`5ebf7f8fe`） | **pass**（`retained`） | G2 在隔离本地 E2E 栈（`http://127.0.0.1:55193`）真实浏览器访问 `/settings/agents/new`、`/settings/agents/e2e-global?view=config`、`/settings/agents/e2e?view=config`、`/settings/nodes` 并逐张检查 1280×900 与 390×844 截图及 DOM 度量：全宽对齐（`width=734` / `352`）、开关联动、Skills/Tools 阻断提示、保存刷新往返与电脑页非回归全部通过，0 CRITICAL / 0 WARNING。*限制*：缺能力节点 `available === false` 与旧配置保存前兼容由组件单测 `computer-use-feature.test.tsx` 覆盖而未在 E2E DB 造数实屏；iOS 按 `docs/development/frontend-experience.md` 策略（简单设置项/依赖同步）以 `CapabilitySelectionTests` 6/6 与代码核对验收，未启动 iOS 模拟器视觉实测。 |

## Findings 与关闭

- **G1-1**（`CRITICAL` · `confirmed` · **closed**）：
  - **位置与触发**：`packages/dsh-integration/src/local-workers/cli-skills.ts:135-143`。新建 PA 默认开启 `computer_use`，当用户通过 `changeCapability` 手动关闭后，`'nano-computer-use'` 会写入 `explicit_denylist`，导致 Codex / Claude / Antigravity 三端出站 `instructionsSuffix` 仍输出 `Disabled Skills: nano-computer-use` 噪音，违反 0 噪音契约。
  - **Resolution**：`5ebf7f8fe` 在 `!computerSkillAllowed` 时从 `deniedNames` 过滤 `'nano-computer-use'`，仅剩余非空时输出 `Disabled Skills` 段；在 `packages/dsh-integration/tests/computer-use-skill-gating.test.ts:87-115` 补充经 `changeCapability(off)` 关闭 PA 的三端回归断言。
  - **独立关闭依据**：G1 R2 在 `5ebf7f8fe` 上运行编译产物 `syncBuiltinSkills` + `changeCapability(off)` + `buildCliSkillContext`，证实纯关闭 PA 三端均 `hasDisabled=false, hasCu=false, addDirsHasComputer=false`，叠加其他禁用项时仅输出其他项，并复跑测试通过。
- **G1-2**（`WARNING` · `confirmed` · **closed**）：
  - **位置与触发**：`packages/dsh-integration/src/agent-config.ts:286`。`restrictSelection` 写成 `if (!next.toolAllowlist?.includes('computer_use') || next.features?.computer_use === false)`，导致关闭 Feature 后合法单独保留 `computer_use` 工具的助手在保存无关配置时被提前 `revokeAgent` 断电；且缺少 `restrictSelection` 单测覆盖。
  - **Resolution**：`5ebf7f8fe` 改为仅按 `!next.toolAllowlist?.includes('computer_use')` 触发 `revokeAgent`；在 `packages/dsh-integration/tests/computer-use-skill-gating.test.ts:183-234` 补充 `ConfigurationScopes.prototype.restrictSelection` 单测（覆盖同次保存关 `computer_use` + 开 `heartbeat` 只落盘 `false` 不提前泄露新开 Feature，以及独立保留 `computer_use` 工具时无关保存不误撤）。
  - **独立关闭依据**：G1 R2 核对代码并独立复跑 `computer-use-skill-gating.test.ts`（4/4 PASS）确认关闭。
- **G1-3**（`NOTE` · `confirmed` · **closed**）：
  - **位置与触发**：`packages/personal-assistant/assets/skills/nano-computer-use/SKILL.md:15,41` 将浏览器截图路径写为 `PNG`，而 `browser.ts` 实际输出 JPEG（`.jpg`）。
  - **Resolution & 关闭**：`5ebf7f8fe` 将两处改为 `image`（桌面第 59 行保留 `PNG`），G1 R2 亲自通读全文确认关闭。
- **G1-4**（`NOTE` · `confirmed` · **closed**）：
  - **位置与触发**：`src/IM/frontend/src/features/settings/agents/capability-editor.tsx:204` 计算被撤回 Skill 时未对 `nano-computer-use` 使用 `isComputerUseSkillActive`。
  - **Resolution & 关闭**：`5ebf7f8fe` 对齐 `isComputerUseSkillActive`，与 `capability-state.ts` 和 `CapabilitySelection.swift` 三端同构，G1 R2 核对确认关闭。
- **G2-1 / G2-2 / G2-3**（3 项非阻塞 `NOTE` · `confirmed` · 记录保留不阻断）：
  - `G2-1`：既有复用组件 `browser-pairing-section.css` 的 `.browser-pairing-btn { white-space: nowrap }` 在 390px 窄屏 + 49 字符超长 E2E 节点名展开态下按钮略宽（默认收起态与常规短节点名无溢出，非本次改动引入）。
  - `G2-2`：`en.json` 中 `feature.computer_use.help` 含 `computer_use tool` 轻微底层命名（不影响理解）。
  - `G2-3`：`agent-behavior-fields.tsx` 中 `feature.unavailable` 提示沿用既有 `dreaming.unavailable` 模式，未额外挂 `aria-describedby` 与禁用态光标。

无存活的阻塞 findings（0 CRITICAL / 0 WARNING）。

## 流程收口

- **重要目标和关键设计覆盖**：`computer_use` Feature 化（新建 PA 节点支持默认开启 / 普通助手默认关闭 / 存量零迁移兼容）、专属 `nano-computer-use` Skill 独立 `computer/` 物理分区替换 `cua-driver`、主 Agent / DSH Worker / 外部 CLI Worker / SlashPicker / 离线摘要全链路门控与 0 噪音、Web/Desktop 全宽就地配对引导卡与 iOS 镜像同步、`install.sh` 与 macOS `PATH` 旁路清理、随包产品手册与两份 delta-spec 均已覆盖并验真。
- **开放问题 / pending / inconclusive**：无。
- **最终 delta 校对**：已由独立 G1 审查者确认与 `docs/specs/gateway/agent-capabilities.md` 及 `docs/specs/im/agents-nodes.md` 完全对齐，可直接归并。
- **版本变化后保留 / 补验的判断与依据**：`4f440043f -> 5ebf7f8fe` 的 5 文件修复已由 G1 R2 独立补验（代码 + Context）全量关闭；delta-spec 无改动保留 G1 R1 结论；G2 前端无任何视觉/交互/文案改动，保留 `4f440043f` 实屏通过结论。
- **测试资源回收结果**：隔离 worktree E2E 栈已通过 `./scripts/e2e-down.sh` 停止，临时日志/配置/PID（`.im.pid`、`.gateway.pid`、`.e2e-ports.env`、`.e2e-jwt-secret`、`.gateway-config.yaml`、`.im.log`、`gateway.log`）及 iOS `/tmp/nano-ios-feat-883` 均已清理并核实无残留。
- **交付范围与剩余事项**：完成 canonical specs 归并、unit 归档、全量本地门禁复检后，推送 `unit/feat-883-computer-use-feature-and-skill` 并创建目标为 `develop` 的 PR；PR 合入前保留本开发 worktree，不自动 merge。
