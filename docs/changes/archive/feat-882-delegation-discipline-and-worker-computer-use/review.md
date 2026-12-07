# feat-882-delegation-discipline-and-worker-computer-use: Review

## 范围与版本

- **本次问题与需求/设计位置**：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)（Gate 2 Round 2 `Approved`）
- **实际 `executed_base` / `validated_at`**：
  - `executed_base`：`a4bc316aff4ffb0775df0bc182276b11833a972e`（`origin/develop`）
  - G1 首轮冻结版本：`624cd4041412d87e348598f3a40e51ef9db8187a`
  - G1 `closure` 复验版本：`8001784dd0431eabb6dcd5578e672848658b2c27`（仅修复 `design.md` 五端矩阵中 `Node` 处置方式 `F-G1-01`）
- **最终 `effective_base` / `effective_through` 与保留依据**：
  - `effective_base`：`a4bc316aff4ffb0775df0bc182276b11833a972e`（与 `origin/develop` 同步，无上游冲突）
  - 归并 canonical specs（按已校对 `aligned` 的 3 份 delta-spec 原样归并）、写入 `review.md` 并执行归档迁移（及归档相对路径调整）属于纯归档/契约同步增量，未改动任何实现代码、随包 Skill 或测试；全部 G1 代码、Context 与 delta-spec 结论均保留有效（`retained`）。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| Q1. 零开关 `computer_use` 自动授权、fail-closed、`workerAuth(epoch)`、运行中 CLI 非阻断 `send`、同分区表面 FIFO 互斥锁与 `single_thread` `ask` 保留、静态门禁与架构红线 | `change-code-review`（独立审查者 `712aa640-60bd-4b3b-9f9c-7fc5f09aa19c`，R1 `full` @ `624cd4041` + R2 `closure` @ `8001784dd`） | `pass` | 核对 `host.ts`/`manager.ts`/`approval.ts`/`global-mode.ts`/`agent-config.ts`/`policy.ts` 全量 diff；9 个相关 Vitest 套件（26 tests）全绿；3 个新测试文件均 `< 400` 行（333/387/220）；`test_runtime_dependency_contract.py` 15 passed；`F-G1-01` 修复后 `check_platform_parity.py`（23 changed files）与 `docs_check.py` 均通过。 |
| Q2. 普通 Global Root、PA Root、DSH 一级 Worker、外部 CLI Worker 模型可见输入与 3 处随包内置 Skill | `agent-context-review`（独立审查者 `712aa640-60bd-4b3b-9f9c-7fc5f09aa19c`，实施模式实读 @ `624cd4041`，@ `8001784dd` `retained`） | `pass` | 审查者亲自启动真实 `RuntimeClient` + 受控 fixture provider 捕获并通读 4 类消费者出站原件（`pretty-report.txt` 1,616 行）与 3 处随包 Skill 原文：确认零 `computer_request_ref` 残留、零特化沙箱补丁、单 Worker 闭环/禁加载流程 Skill/禁拆双一级 Worker/业务级验收/先取证再派工完整到位，且普通 Global 严格不含 PA 专属工具名（`send_user_message`/`personal_sources`/`agent_creation`）。**限制 / 未验证项**：真实生产 LLM 在复杂多步 Skill 代码仓中是否持续自律遵守该提示词约束，属于受控装配单测之外，需在后续真机/线上试用观察。 |
| Q3. 最终 Delta-Spec 校对（`gateway/{agent-capabilities,global-agent,tool-approval}.md`） | `change-code-review`（独立审查者 `712aa640-60bd-4b3b-9f9c-7fc5f09aa19c`，`corrected-delta` @ `624cd4041`，@ `8001784dd` `retained`） | `pass` | 3 份 delta-spec 均判定 `aligned`，完整保留全部仍适用 canonical Scenarios 且与最终实现一致；其余域为 `no spec delta`。 |

## Findings 与关闭

- **`F-G1-01`**（`CRITICAL` | `CONFIRMED`）
  - **位置**：`design.md:231`（《五端对齐矩阵》`Node (macOS / Windows / Linux)` 行）
  - **触发条件与影响**：声明 Node 为 `native-sync` 但本 unit 未修改 `apps/node/`，导致 `python3 scripts/check_platform_parity.py` 失败（`NATIVE_SYNC_MISSING`）。
  - **Resolution**：`accepted`（提交 `8001784dd`）。将 Node 处置方式改为 `shared`（通过共享内嵌包 `packages/dsh-integration` 与 `packages/personal-assistant` 继承全部变更，不改动 `apps/node/` 外壳），并在 `design.md` `## Changelog` 记录。
  - **独立关闭依据**：独立审查者 `712aa640-60bd-4b3b-9f9c-7fc5f09aa19c` 于 `8001784dd` 核实 diff（仅 `design.md` +3/-1 行）并独立复跑 `python3 scripts/check_platform_parity.py` 与 `python3 scripts/docs_check.py` 双双退出码 `0`，判定 **`closed`**。
- **`F-G1-02`**（`INFO` | `PLAUSIBLE`，非阻断观察）
  - **位置**：`packages/dsh-integration/src/computer/host.ts:687-690, 716-748`
  - **说明**：`signal` 中止监听在 `execute()` 期间触发时即刻释放表面锁以防故障后端死锁排队者；作为刻意防死锁取舍保留记录，不阻断交付。

当前存活阻断/警告 findings：**`0 CRITICAL / 0 WARNING`**。

## 流程收口

- **重要目标和关键设计覆盖**：`spec.md` 全部 4 项 Requirements 与 `design.md` M1 全部 `[reviewer]` / `[worker]` 退出标准均已落实并由独立审查者验证通过。
- **开放问题 / pending / inconclusive**：无阻断项；真实生产 LLM 在复杂多步工作流 Skill 代码仓中的长期自律遵守效果显式记为受控装配单测之外的待真机观察项。
- **最终 delta 校对**：3 份 `gateway` delta-spec 经独立审查者判定 `aligned`，已按原文归并至 `docs/specs/gateway/{agent-capabilities,global-agent,tool-approval}.md`（仅更新这 3 份文件的 `> 对齐: feat-882`）。
- **版本变化后保留 / 补验的判断与依据**：`624cd4041 -> 8001784dd` 仅修改 `design.md` 五端矩阵行，已由独立审查者完成 `closure` 复验并保留代码/Context/delta-spec 结论；随后的 canonical spec 归并、写入 `review.md` 与 `git mv` 归档仅涉及文档收尾；CI 复核发现 `dreaming-runtime.test.ts` 匹配句首大写的 `'They do not inherit your conversations or memory'`，仅将 `global-mode.ts` 中 `, but they do not inherit` 拆句为 `. They do not inherit`（零语义变化），`dreaming-runtime.test.ts`（6/6）与 `delegation-context-discipline.test.ts`（2/2）全绿，其余 G1 结论维持 `retained`。
- **测试资源回收结果**：本轮测试与独立审查使用的所有临时目录（`/tmp/nano-*`）均在 `finally` 中自动清理，未启动任何常驻隔离 E2E 进程；开发 worktree `.worktrees/feat-882-delegation-discipline-and-worker-computer-use` 按 PR 合入前保留规则保留供评审与后续修改。
- **交付范围与剩余事项**：推送 `unit/feat-882-delegation-discipline-and-worker-computer-use` 并发起面向 `develop` 的 PR，等待远端 CI 全部通过后交棒人工审查与合并（不自动合并）。
