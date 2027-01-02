# Gate 4 审查汇总 — `feat-1280-agent-permission-modes`

## 范围与版本

- **Change Unit**：`feat-1280-agent-permission-modes`（Full）
- **分支**：`unit/feat-1280-agent-permission-modes`
- **基线（`executed_base`）**：`7ef65066d`（同步最新 `origin/develop` `8f013da75`）
- **受审版本（`validated_at`）**：`7c6128a744de6d834de42efdc768dbd3b2113431`
- **整体结论**：**`Approved`**
- **开放问题**：无

---

## 审查结果

| 编组 | 能力 | 判断 | 审查者 | 关键证据与结论 |
|---|---|---|---|---|
| Group 1 | `change-code-review` | `pass` | Independent Group 1 Reviewer (R1 → R2 → R3 → R4 on `7c6128a74`) | Round 1 全部 9 项代码/契约/iOS 缺陷与实机补丁（`REAL-CTX-1`、`REAL-CTX-2`、`shell_protocol` 单测同步）均已闭环复验，0 残留缺陷。 |
| Group 1 | `corrected-delta` | `aligned` | Independent Group 1 Reviewer (R2 → R4 on `7c6128a74`) | 8 份受影响 canonical specs（`docs/specs/gateway/{tool-approval,agent-capabilities,spec}.md`、`docs/specs/im/{agents-nodes,web-chat-ux,ios-client,personal-agent,spec}.md`）全部就地更新对齐，无冲突旧条款。 |
| Group 1 | `agent-context-review` | `pass` | Independent Group 1 Reviewer (R4 on `7c6128a74`) | 亲自核验真实 `agy.exe 1.6.7`（`gemini-4-hydrogen`）在隔离栈 `http://127.0.0.1:18791` 跑通的 4 轮原始轨迹（`cli-ledger-dump.json`、`conversation-messages.json`、`pa-delegated-operations.json`、`agy-capabilities-snapshot.json`，session `c4b5eb48-be0d-477b-9079-747832b8c52c`）：加载同步后的 `nano-agent-management/SKILL.md` 与 MCP schema，Turn 1 零误差核对 `dsh-helper`（`smart`）/ `agy-helper`（`plan`）/ `agy-inherit`（`default`）与 PA 自身（`accept-edits`），Turn 3 正确拒绝通过 `pa.update` 修改 PA 自身 `runtime_mode` 并引导至聊天权限胶囊/设置页，Turn 4 通过 `inbox(read)` 核验主人确认并提交 `crewden(request agent.update)` 生成真实待审批卡 `o_f133c6`（含团队共享风险提示、遵循 `reply_guidance` 不刷屏，prompt cache 命中 `165,895 / 173,461` = 95.6%）；DSH PA 线级装配与同源文案由 `agent-management-context.test.ts`（2/2）与 `sync-builtin-skills.test.ts`（4/4）锁定。 |
| Group 2 | `frontend-experience-review` | `Approved` | Independent Group 2 Reviewer (R1 → R2 on live `http://127.0.0.1:18790`, `92c4f92eb`) | 实测桌面端（`1280x800`）与移动端（`390x844`）视觉层级、全宽 `RuntimeModePicker` 卡片布局、冷缓存自定义 ACP 胶囊水合、高权限确认弹框团队共享暖色提示与文案、去重通知、以及真实待确认审批卡底部次要入口，全部通过。 |
| Group 2 | `product-journey-review` | `Approved` | Independent Group 2 Reviewer (R1 → R2 on live `http://127.0.0.1:18790`, `92c4f92eb`) | 实测 DSH 三档升级二次确认与零弹窗降级、双标签页 WS 实时同步、ACP 原生模式（`Ask`/`Auto`/`Turbo`）刷新持久化、节点默认热传播、非主人视角完全隐藏与 API 404 隔离，以及真实 `ACP Live` 待确认审批卡底部快捷切档 → 运行中 `mode_apply_timing: "next_turn"` 延后生效 → 人工放行 → 同 `session=fake-acp-sess-1` 续接 `mode=turbo`。 |

---

## 五端对齐矩阵（`check_platform_parity.py`）

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| agents/Web | synced | src/IM/frontend/src/features/settings/shared/runtime-mode-picker.test.tsx | Web/Desktop 统一接入全宽 `RuntimeModePicker`、高权限二次确认与跨引擎切换权限重置提示（含 `agent-create.test.tsx` / `agent-detail-page.test.tsx`）。 |
| agents/iOS | synced | src/IM/ios/Tests/RuntimePermissionModesTests.swift | iOS 同步接入 `RuntimeModePickerRow` / `RuntimeModeSelectionSheet`、`PendingModeEscalation` 与跨引擎切换重置，由 macOS CI `Mini iOS` 编译并执行 XCTest。 |
| nodes/Web | synced | src/IM/frontend/src/features/settings/nodes/node-runtime-settings-section.test.tsx | Web/Desktop 节点设置引擎行统一内联「默认：…」权限模式切换与免重启热生效。 |
| nodes/iOS | synced | src/IM/ios/Tests/RuntimePermissionModesTests.swift | iOS `NodeRuntimeSettingsView` 同步支持逐引擎默认权限模式、高权限确认弹窗与未修改引擎不强制落盘。 |
| chat/Web | synced | src/IM/frontend/src/features/chat/components/permission-card.test.tsx | Web/Desktop 1:1 私聊顶部（含 `<640px` 移动端）常驻主人专属权限模式胶囊、待确认审批卡底部次要入口与主人专属切换提示。 |
| chat/iOS | synced | src/IM/ios/Tests/RuntimePermissionModesTests.swift | iOS 1:1 私聊导航栏与待确认审批卡底部同步接入 `ChatPermissionModeButton`（含 `personal` 工具保留与 WS 实时刷新）。 |
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | 本次变更仅涉及电脑运行引擎默认权限模式、每助手权限模式及主人专属 1:1 私聊入口；联系人/团队成员目录（`people`）不展示也不修改权限模式（保持主人私密边界），无需同步改动。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 本次变更仅涉及电脑运行引擎默认权限模式、每助手权限模式及主人专属 1:1 私聊入口；iOS 联系人/同事目录（`people`）不展示权限模式以严守主人私密边界，无需同步改动。 |

---

## 历史问题闭环

- **Group 1 R1（`a816fe15b` → `f0c014d6f`）**：全部 9 项已关闭（`G1-C1` DSH 旧 `approval_mode: 'codex'` 热传播、`G1-C2` PA `agent_management` schema 与测试、`G1-C3` iOS PA 工具保留与 WS 刷新、`G1-C4` iOS DSH 目录回显与 `PendingModeEscalation`、`G1-H1` PA `list`/`get`/`pa.profile` 目录传递、`G1-H2` canonical spec 冲突条款更新、`G1-W1` 跨引擎切换目标默认模式提示、`G1-W2` `db.ts` 与 `configuration.ts` 清理、`G1-W3` 空模式自定义 ACP 拒绝与 iOS 节点默认确认）。
- **Group 2 R1（`f0c014d6f` → `92c4f92eb`）**：全部 3 项已关闭（`G2-H1` 冷缓存/TTL 过期胶囊水合、`G2-H2` 设置页全宽 `RuntimeModePicker`、`G2-W1` Toast 去重定位与确认弹窗文案，并补齐 `ACP Live` 待确认审批卡实机验证）。
- **真实 `agy` 模型实测（`92c4f92eb` → `7c6128a74`）**：2 项实测发现全部闭环（`REAL-CTX-1` `agent_management(list)` 与 `pa.profile` 冷缓存水合、`REAL-CTX-2` `gateway-registration.ts` 节点注册持久化 `runtime_mode`），并同步更新 `test_desktop_packaging.py` `shell_protocol` 断言（`17`/`18`）。

---

## 流程收口

- **构建与检查**：`pnpm build`、`pnpm typecheck`、`pnpm run check:client-contracts`、`pnpm inventory:contracts`（55 passed）、`pytest tests/contract/test_runtime_dependency_contract.py`（17 passed）、`pytest tests/unit/test_desktop_packaging.py`、五包 `runtime-permission-modes.test.ts` + `agent-management-context.test.ts` + `sync-builtin-skills.test.ts`、Web 前端 `tsc -b` / Vitest / `vite build`、`check_platform_parity.py`、`change_unit_ids.py check`、`check_source_size.py`（阻断 0 份）全部通过。
- **隔离资源回收**：两轮隔离实机栈（`18790` Web/ACP E2E 与 `18791` 真实 `agy` PA Context）进程均已停止，临时目录 `%TEMP%\nano-feat1280-e2e` 与 `%TEMP%\nano-feat1280-agy-ctx` 均已删除核实。
- **远端 CI 覆盖**：iOS Swift 编译与 XCTest（`Mini iOS`）及 Desktop Rust 校验由 GitHub Actions CI 全量验收。
