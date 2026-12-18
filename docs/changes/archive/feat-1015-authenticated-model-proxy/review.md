# feat-1015-authenticated-model-proxy: Review

## 范围与版本

- 首文档与技术设计：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)
- executed_base：`origin/develop`（`a4f71dd23`）
- validated_at：`85bc97d9e087669b6b32a15f1c3a26066e5671df`（独立代码审查 Round 2、独立 Chromium 视觉体验与真实 Basic 鉴权代理端到端旅程审查 Round 2 均基于该提交完成）
- effective_base / effective_through：`origin/develop`（`a4f71dd23`） / `85bc97d9e087669b6b32a15f1c3a26066e5671df`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 编组 1 · 全栈契约、Rust 桌面宿主生成校验器、Node 本地管理与脱敏/回滚环境变量清理、统一前端组件实现与回归测试 | `change-code-review`（独立只读 subagent `11c277bb-82b9-4169-a71e-12482fa4607e`，R1 `full` @ `9d5efb424` → R2 `patch` @ `85bc97d9e`） | `pass` | R1 与 R2 均裁决 `Approved — 0 CRITICAL / 0 WARNING`；独立通过 `product-contracts`/`node`/`desktop` 5 个核心文件 40/40 用例（含真实 Basic 鉴权 CONNECT 特殊字符代理、`readLogTail` 先脱敏后检索、`process.env` 回滚与停用清理）、`pnpm run check:client-contracts`、`cargo check --manifest-path apps/desktop/Cargo.toml`、前端 3 个核心文件 36/36 用例、`test_runtime_dependency_contract.py` 16/16 及零 iOS 生成文件漂移 |
| 编组 1 · 两处代理入口（首次引导右栏、日常弹窗、本机节点高级设置）在 `1344×900` 与 `840×680` 的真实视觉与交互体验 | `frontend-experience-review`（独立审查 subagent `7c13b61d-369c-4d48-b87d-ae2e2757ce0d`，R1 @ `9d5efb424` → R2 @ `85bc97d9e`） | `pass` | R2 裁决 `Approved`；R1 抓出的 2 处视觉缺陷（`840×680` 日常弹窗底栏裁切 + `.desktop-proxy-inline-btn` 被 `.model-services button` 覆盖、首次引导两列凭据 8px 错位）及重复文案均已在 `85bc97d9e` 修复并经逐张截图复验（`labelTopDelta=0`、`inputTopDelta=0`、`overflowX=0`、`overflowY=0`，`取消`/`保存并重启` 固定可见） |
| 编组 1 · 经真实 Basic 鉴权回环代理端到端认证代理旅程与双视口录屏复核 | `product-journey-review`（独立审查 subagent `7c13b61d-369c-4d48-b87d-ae2e2757ce0d`，R2 @ `85bc97d9e`，真实本地 Basic 鉴权回环代理 + Chromium） | `pass` | R2 裁决 `Approved`；7/7 端到端旅程全部通过（无代理失败 → 粘贴 `http://corp_user:P@ss%3A123@127.0.0.1:<port>` 自动拆分与 CLI 继承提示 → 保存保留 API 草稿并经真实 `CONNECT` `Proxy-Authorization: Basic` 代理验证成功 → 本机节点不回显密码与日志脱敏 → 仅改执行引擎免重启热更新保留密码 → 冲突拦截 `invalid_proxy_credentials` → 显式清除密码生效）；刷新录屏与 13 张关键帧留存于 `~/.cache/nano-evidence/journeys/feat-1015-authenticated-model-proxy/journey-1344x900.webm` |
| 最终 delta-spec 与 canonical spec 校对（`agents-nodes.md`、`desktop-client.md`） | `change-code-review`（独立只读 subagent `11c277bb-82b9-4169-a71e-12482fa4607e`，R1 `corrected-delta` / R2 `retained`） | `aligned` | 2 份 delta-spec 均判定 `aligned` 并已归并至 `docs/specs/im/agents-nodes.md` 与 `docs/specs/im/desktop-client.md` |

## Findings 与关闭

- **Gate 4 R1 视觉阻塞项 1（已关闭）**：日常 `ModelProxyDialog` 在 `840×680` 下底栏（`取消`/`保存并重启`）超出容器被裁切，且 `.model-services button` 覆盖 `.desktop-proxy-inline-btn` 导致行内链接按钮变形 → `85bc97d9e` 在 `model-proxy-dialog.tsx` / `models.css` / `desktop-proxy-fields.css` 改为 flex 纵向固定底栏 + 内部滚动区，并提高 `.desktop-proxy-inline-btn` 与 `.desktop-proxy-cred-grid` 选择器优先级，R2 截图复验关闭。
- **Gate 4 R1 视觉阻塞项 2（已关闭）**：首次引导右栏 `代理账号（可选）` 与 `代理密码（可选）` 受 `onboarding.css` `:first-child` 规则影响上下错位 8px → `85bc97d9e` 在 `onboarding.css` 补齐 `.desktop-proxy-cred-grid > .model-field` 零外边距对齐，R2 截图复验关闭（`labelTopDelta=0`、`inputTopDelta=0`）。
- **Gate 4 R1 可选优化（已关闭）**：`DesktopLocalComputerCard` 副标题重复提及「命令行工具」→ `85bc97d9e` 已精简润色，R2 复验关闭。
- **当前存活 Findings**：无。

## 桌面原生验收

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 文件粘贴 | macOS WKWebView | 不涉及 | — | — | — | 规则误命中：`src/IM/frontend/src/desktop/desktop-proxy-fields.tsx` 中的 `onPaste` / `clipboardData.getData('text')` 仅用于纯文本输入框解析粘贴的 `http://user:pass@host:port` 代理地址并自动拆分账号密码，不涉及系统文件粘贴或附件上传。 |
| 文件粘贴 | Windows WebView2 | 不涉及 | — | — | — | 规则误命中：`src/IM/frontend/src/desktop/desktop-proxy-fields.tsx` 中的 `onPaste` / `clipboardData.getData('text')` 仅用于纯文本输入框解析粘贴的 `http://user:pass@host:port` 代理地址并自动拆分账号密码，不涉及系统文件粘贴或附件上传。 |

## 流程收口

- 重要目标和关键修复覆盖：全面支持企业认证 HTTP/HTTPS 代理，统一 `ModelProxyDialog`（首次引导/日常模型设置）与 `DesktopLocalComputerCard`（本机节点高级设置）表单体验；支持直接粘贴 `http://user:pass@host:port` 自动拆分为脱敏地址 + 账号 + 掩码密码、特殊字符自动 `encodeURIComponent` 编码、只写不回显密码与无关修改免重启热更新沿用、冲突保护、全链路日志/错误凭据脱敏、回滚/停用环境变量清理及清晰提示本地命令行工具继承代理。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`aligned`（已合并至 `docs/specs/im/agents-nodes.md`、`docs/specs/im/desktop-client.md`）
- 测试资源回收结果：Gate 4 独立隔离本地测试宿主、真实 Basic 鉴权回环代理、模拟上游模型与 headless Chromium 及 `/tmp/nano-verify-feat1015-*` 均已停止并清理核实，无残留进程或目录；证据录屏与 13 张关键帧截图保留于 `~/.cache/nano-evidence/journeys/feat-1015-authenticated-model-proxy/`。
- 交付范围与剩余事项：分支 `unit/feat-1015-authenticated-model-proxy` 已归档至 `docs/changes/archive/feat-1015-authenticated-model-proxy/`，创建目标为 `develop` 的 PR，保留开发 worktree 交棒审查与合并。
