# feat-1206-desktop-workspace-folder-picker: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/feat-1206-desktop-workspace-folder-picker/spec.md`、`docs/changes/archive/feat-1206-desktop-workspace-folder-picker/design.md`（Gate 2 Round 2 Approved）
- 实际 `executed_base` / `validated_at`：`32d57427c`（`origin/develop`） / `06a7cfac3`（`06a7cfac3b082211ae55bff2814548145cc984f3`）
- 最终 `effective_base` / `effective_through` 与保留依据：`b08bb7521`（`origin/develop`） / `e4b4ff803`（在 `06a7cfac3` 独立审查后：`8e878081a` 仅按用户反馈打磨前端按钮文案去省略号、补充 `FolderOpen` 图标按钮样式与温和提示中展示目标文件夹名并经 macOS 真机截图 `06-polished-default.png` / `07-polished-selected.png` 复核；`e4b4ff803` 仅合入远端 `origin/develop` 增量 `32d57427c..b08bb7521`（PR #991 `feat-1201` 自定义 ACP 保存前探活、PR #992 `feat-1203` 桌面节点停止失败体验，均与新建 Agent 原生目录选择器无业务交集）并按共享契约要求将 `shell_protocol` 从 `10/11` 递增至 `11/12` 及重新生成 Rust 契约常量，未修改任何 `directory_picker` / `agent-create-page.tsx` / `confirm_existing_workspace` 业务实现，且已在 `e4b4ff803` 上全量复跑 Rust `cargo test --lib` 226/226、`http-contracts.test.ts` 6/6、Node `configuration` + `lifecycle` 29/29、前端单测与构建及 `test_desktop_packaging.py` + `test_runtime_dependency_contract.py` 33/33 全绿，原独立审查与 macOS 真机验收结论保留有效）
- 整体结论：`Approved`

桌面操作范围：文件选择

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| Desktop 契约/协议版本（macOS `9->10`、Windows `10->11`、`directoryPicker`）、宿主安全与单飞实现、Node `confirm_existing_workspace` 校验补齐及前端状态机正确性 | `change-code-review`（独立审查子代理编组 1，`full`） | pass | 独立复跑 `http-contracts.test.ts` (6/6)、`@nano/product-contracts test`、Node/IM/PA 配置与创建测试 (62/62)、前端创建页测试 (38/38)、`cargo test` (`directory_picker` 6/6, `boot_context` 2/2, `updater` 13/13) 与 `test_desktop_packaging.py` (16/16) 全绿；核对 `directory_picker.rs`、`host_server/directory_picker.rs`、`apps/node/src/configuration.ts` 与 `agent-create-page.tsx` 无阻塞缺陷。 |
| Desktop 新建助手工作区卡片视觉层级、文案精简、温和提示与手改阻断确认交互体验 | `frontend-experience-review`（独立审查子代理编组 1，`full`） | pass | 直接审阅 6 张真实 macOS Crewden WKWebView 截图（`~/.cache/nano-evidence/journeys/feat-1206-desktop-workspace-folder-picker/01`–`05`）：默认态「Choose folder…」自然融入卡片；`NSOpenPanel` Sheet 附着主窗；选中态输入行与 `Browse…` 等高对齐、隐藏冗余 `pathHelp`、薰衣草色温和提示与黄色二次确认框区分清晰。 |
| 最终规范契约增量校对（`agents-nodes.md`、`desktop-client.md`、`spec.md`） | `change-code-review`（独立审查子代理编组 1，`delta`） | aligned | `agents-nodes.md` 收窄非原生手输前置并增补本机原生目录选择 Scenario，`desktop-client.md` 新增宿主目录选择 Requirement（2 个 Scenario），`docs/specs/im/spec.md` 同步 `Desktop Client` 计数 `30 -> 31` 与 Covers 摘要；`python3 scripts/docs_check.py` 通过（261 maintained Markdown sources, 77 required routes）。 |
| 12 条用户可观察 Scenario 与真实 macOS Crewden Desktop 原生目录选择端到端旅程 | `product-journey-review`（独立审查子代理编组 2，`full`） | pass | 直连保活隔离 macOS `crewden-desktop`（PID `26105`, window `37157`, `1280×840`, `capabilities.directoryPicker === true`, `shellProtocol: 10`）经 `cua-driver` 实测原生 `NSOpenPanel` Sheet 弹出/取消保态/选定回填/重选取消/手改路径清除温和提示/恢复默认，核对落盘 `config.yaml`（`alpha-native-pick`、`beta-manual-edit`）与两份已有 `README.md` SHA-256 未覆盖，并核验录屏 `01-desktop-local-folder-picker.mp4`（47.03s）与 6 张截图，12/12 Scenario 全部通过。 |

### 关键场景复核（`JOURNEYS`）

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/iOS | retained | src/IM/ios/Tests/AssistantCreationRecoveryTests.swift | iOS 无本机节点及本地项目目录文件系统，保留既有自定义路径字符串输入与 `workspace_confirmation_required` 二次确认弹窗，已核对 `src/IM/ios/NanoIM/Features/Agents/AgentCreateView.swift`、`AgentModels.swift`、`AssistantCreationRecoveryTests.swift` 与 `AgentContractsTests.swift`；Node 端补齐校验后 iOS 既有确认分支同步受益。 |

### 桌面原生验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 文件选择 | macOS WKWebView | 实测 | e4b4ff803 | 在隔离 Solo macOS `crewden-desktop`（`1280×840`）新建 Agent 页点击「Choose folder」（带文件夹图标按钮、无省略号），于主窗附着原生 `NSOpenPanel` Sheet（初始位于 `workspaces`、含 `New Folder`）分别执行取消、选中已有目录 `project-alpha` 确认、自定义态点击「Change」再取消、手改路径为 `project-beta` 触发服务端确认并勾选提交、及点击「Use default」恢复默认 | 取消保态无报错；选定 `project-alpha` 回填规范化绝对路径、提示条明确显示选定文件夹名且一次提交落盘 `alpha-native-pick`；手改路径立即清除温和提示并触发真实 `workspace_confirmation_required` 勾选后创建 `beta-manual-edit`；两份已有 `README.md` 均未覆盖；未提前创建不存在子目录；「Use default」干净回退默认态 | `/Users/czj/.cache/nano-evidence/journeys/feat-1206-desktop-workspace-folder-picker/`（`01-desktop-local-folder-picker.mp4`、`01`–`07` 截图、`README.md`）与编组 2 独立 `cua-driver` 实测（`06a7cfac3` 主流程 + `8e878081a` UI 复核；`e4b4ff803` 仅合入 `origin/develop` 并递增 `shell_protocol` 至 `11/12`，未改动目录选择器实现，已复跑 226 项 Rust、契约与前端构建测试全绿） |
| 文件选择 | Windows WebView2 | 缺口 | — | — | — | 当前开发与审查主机为 macOS（`Darwin 25.5.0 arm64`），无可用 Windows 交互桌面会话执行 `IFileOpenDialog`（`FOS_PICKFOLDERS`）真机交互实测；Windows STA/COM 实现位于 `apps/desktop/src/directory_picker.rs`，编译与单测由 CI Windows job 覆盖 |

## Findings 与关闭

无存活阻塞或需修复 findings（0 blocking）。

- **非阻塞可选维护记录（不阻断交付）**：编组 1 记录 `apps/desktop/src/directory_picker.rs` 中 `PickerGuard` 在 `tx.send(...)` 之后随作用域自然 drop，极端程序化连续调用下建议可改为在 `tx.send(...)` 之前显式 `drop(guard)` 以提供严格 happens-before；人工点击交互不受影响，记作后续可选优化。

## 流程收口

- 重要目标和关键设计覆盖：已完整覆盖 `spec.md` 全部 3 条 Requirement / 12 个 Scenario 与 `design.md` 关键决策（含真机实测发现并补齐的 Node 端 `confirm_existing_workspace` 真实校验）。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：已完成，`docs/specs/im/agents-nodes.md`、`docs/specs/im/desktop-client.md` 与 `docs/specs/im/spec.md` 均由编组 1 校对为 `aligned` 且通过 `docs_check.py`。
- 版本变化后保留 / 补验的判断与依据：独立审查主版本为 `06a7cfac3`；`8e878081a` 仅调整前端按钮文案/图标/选定文件夹名展示并经前端单测/构建及真机截图复核；`e4b4ff803` 仅合入 `origin/develop`（`b08bb7521`，PR #991 `feat-1201` 与 PR #992 `feat-1203`，无业务交集）并同步递增 `shell_protocol` 至 macOS `11` / Windows `12` 与重生成 Rust 契约常量，已复跑 Rust 226/226、契约 6/6、Node 29/29、Python 33/33 与前端单测/构建全绿，其余审查判断保留有效。
- 关键旅程录屏（适用时）：已交付 `/Users/czj/.cache/nano-evidence/journeys/feat-1206-desktop-workspace-folder-picker/01-desktop-local-folder-picker.mp4`（47.03s，H.264 `1470×956`，含 `README.md` 与 6 张关键帧截图，桌面/前端源码与 `06a7cfac3` 一致，另附 `06a7cfac3` 下手改路径触发真实二次确认截图 `05-manual-edit-triggers-confirm.png`）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：已在全部独立审查收口后通过 `crewden-desktop --isolated-root /tmp/crewden-feat-1206-mac --stop` 优雅停机并删除 `/tmp/crewden-feat-1206-mac`、`/tmp/crewden-feat-1206-samples` 及临时快照文件，`ps` 核实无残留进程；本机验收证据目录 `~/.cache/nano-evidence/journeys/feat-1206-desktop-workspace-folder-picker/` 按规范保留供人工查看。
- 交付范围与剩余事项：分支 `unit/feat-1206-desktop-workspace-folder-picker` 归档完成并推送创建指向 `develop` 的 PR；Windows WebView2 真机 `IFileOpenDialog` 交互缺口已在《桌面原生验收表》与 PR 正文显式标注，待 Windows 环境或发行候选验证补齐。
