# M2 验收证据摘要：Global/PA Agent 渐进披露配置页（Web/Desktop/iOS）与全链路闭环

- **Unit**: `feat-845-agent-worker-runtime-selection`
- **Branch**: `unit/feat-845-agent-worker-runtime-selection`
- **Milestone Commit**: `161491980`（含真实浏览器走查发现的 `.im-worker-policy-root` 跨列排版修复）
- **验证日期**: 2026-12-01

## 1. Web / Desktop / iOS 自动化验证

| 检查项 | 命令 | 结果 | 覆盖重点 |
|---|---|---|---|
| Web Worker Policy 组件单测 | `cd src/IM/frontend && npx vitest run src/features/settings/agents/worker-policy-field.test.tsx` | PASS（6/6） | 默认收起摘要（跟随节点默认）、高阶两级展开（勾选子集、设为首选、单引擎默认覆盖与白名单收紧+手动补充、仅白名单展示手输框不重复）、手动输入框 Enter 防误提交、超目录自定义默认模型保留显示、非平台默认模型 Agent 的 DSH 白名单校验、节点关闭失效态（阻断保存+一键清理）、探测未就绪态、节点离线态 |
| Web Agent 详情页回归 | `cd src/IM/frontend && npx vitest run src/features/settings/agents/agent-detail-page.test.tsx` | PASS（31/31） | Agent 详情页配置加载、表单脏状态、生命周期与保存回归无退化 |
| Desktop 本地计算机卡片单测 | `cd src/IM/frontend && npx vitest run src/desktop/desktop-workspace.test.tsx src/desktop/desktop-update-drafts.test.tsx` | PASS（11/11） | Desktop「这台电脑」多选复选框标识、已安装/未安装混合展示（未安装项不误报默认模型可用）、手动刷新与零选择阻断 |
| Web 前端构建 | `cd src/IM/frontend && npm run build` | PASS | `tsc -b && vite build` 零错误 |
| iOS Swift 契约与编译测试 | `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild test -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -destination 'platform=iOS Simulator,id=1CE31893-672F-495A-B2B5-3ACF39A7A257' -only-testing:NanoIMTests/AgentContractsTests` | PASS（14/14） | `GeneratedContracts.swift`、`AgentModels.swift`、`AgentWorkerPolicyView.swift`、`AgentConfigView.swift`、`AgentsView.swift` 编译通过；`workerPolicyDecodesSerializesAndValidatesNodeSubsetsAndWhitelistCoupling` 覆盖多选子集、失效引擎检测、白名单默认模型联动校验 |
| 跨端同步检查 | `python3 scripts/check_platform_parity.py` | PASS（59 files） | Web / Desktop / iOS / Node 跨端对齐检查通过 |

## 2. 真实浏览器（Playwright）视觉与交互验收

- **运行环境**: 隔离栈 `http://127.0.0.1:61213`（真实 IM + Node + 4 个 live 探测引擎），仓外截图目录 `<appDataDir>/brain/10c0869d-7304-404f-af12-22960ba7c6bd/scratch/feat-845-e2e/`（不入库）。

| 截图 / 状态 | Viewport | 核验结论（对照 `design.md` 原型对齐契约） |
|---|---|---|
| `01-detail-collapsed-desktop.png` | `1280×900` | Global Agent 详情页默认仅展示轻量单行摘要栏（跟随节点默认 + 首选与已开放数 +「自定义引擎与模型」按钮），未膨胀主表单 |
| `02-detail-level1-expanded-desktop.png` | `1280×900` | 一级展开清晰呈现节点开放的 4 个真实探测引擎（`dsh`/`codex`/`claude`/`antigravity`）、可用标签、已发现模型数与默认模型、首选切换与顶部刷新按钮 |
| `03-detail-level2-codex-models-desktop.png` | `1280×900` | 二级 Codex CLI 模型抽屉完整展示 10 个真实探测模型的默认覆盖下拉框，与「开放全部可用模型」/「收紧为指定白名单」单选切换（全部模式下无多余手输框） |
| `04-detail-persisted-after-reload.png` | `1280×900` | 真实勾选 `dsh` + `codex`（默认 `dsh`）点击「Save Agent」保存并整页重载后，`worker_policy` 持久化还原为 `{"allowed_runtimes":["dsh","codex"],"default_runtime":"dsh"}`，且直接被 M1 4 场景真实派发消费 |
| `05-create-single-thread-hidden.png` | `1280×900` | `/settings/agents/new` 切换为 `single_thread` 模式后，`worker-policy-field` 完全不渲染 |
| `06-detail-mobile-390.png` | `390×844` | 窄屏自动折叠为单列布局，操作按钮换行清晰，零水平溢出与控件截断 |
| `07-detail-whitelist-mode-desktop.png` | `1280×900` | Codex 二级抽屉切换至「Restrict to allowlist」后展开 3 列模型复选网格，并仅在此模式显示底部 `Add model ID manually` + `Add` 手输兜底入口 |
| `09-desktop-local-card-multiselect-1280.png` | `1280×900` | Desktop「这台电脑」多选卡片展示明确复选框（已选紫色 `✓`、未选空框）、混合已安装/未安装状态（未安装仅显示「安装后自动探测可用模型」）与右上角刷新按钮 |
| `10-desktop-local-card-zero-block-1280.png` | `1280×900` | Desktop「这台电脑」取消全部引擎后内联呈现阻断提示且禁用「Save & restart to apply」 |
| `11-agent-revoked-runtime-1280.png` | `1280×900` | 节点停用 Codex 后摘要栏标示 `1 disabled on node`、自动展开警告条与「Remove disabled engines」一键清理按钮、失效行高亮且禁用保存（无重复底部报错） |
| `12-agent-probe-unavailable-1280.png` | `1280×900` | 外部 CLI 探测未就绪时明确提示不填模型仍可用，默认模型覆盖仅展示单个手输框，不出现重复输入框 |
| `13-agent-node-offline-1280.png` | `1280×900` | 节点离线时呈现离线提示条、缺失实时目录的外部引擎标示中性「Offline」标签（不误报未安装）、全部控件与保存禁用 |

## 3. 真实浏览器走查发现并修复的视觉缺陷

- **缺陷**: 初版 `<WorkerPolicyField>` 位于 `.im-settings-model-fields` 两列网格内时仅占左半列（50% 宽度），展开后行内标签与按钮较局促。
- **修复**: 在 `src/IM/frontend/src/features/settings/agents/agent-settings.css` 为 `.im-worker-policy-root` 添加 `grid-column: 1 / -1; margin-top: 4px;` 使其横跨整个模型区块全宽；重新 `npm run build` 并复拍 `01`–`07` 确认桌面端与 390px 窄屏视觉整齐平衡。

## 4. 端到端旅程闭环结论

- 完整验证 **节点多引擎开放与零 Token 实时刷新 → Web Agent 详情页渐进披露定制并持久化 `worker_policy` → 真实 LLM 对话按定制策略执行默认省略 / 显式切 `codex` / 指定 `dsh` 允许模型 / 越权 `claude` 严格拒绝** 全链路闭环。
- 隔离 E2E 栈已通过 `./scripts/e2e-down.sh` 回收，iOS 临时编译产物 `/tmp/nano-ios-build-feat845` 已清理。
