# bugfix-1038-web-protected-attachments-and-windows-artifact-keys: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`origin/develop`（`04a90a67da432541866cde2e14cd3817442bce2d`）
- Reviewed HEAD：`92139ec88d08a76b658b28355faa05458d9a3900`
- validated_at：`92139ec88d08a76b658b28355faa05458d9a3900`
- effective_base / effective_through：`origin/develop`（`04a90a67da432541866cde2e14cd3817442bce2d`） / `92139ec88d08a76b658b28355faa05458d9a3900`（归档仅移动本单文档目录并新增本审查记录，产品与测试代码零改动）
- 整体结论：`Approved`

## 审查结果

| 审查项 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `WEB-2` Windows `file://`、反斜杠、扩展路径与盘符大小写工作区去重键规范化 | `change-code-review`（独立审查者 `pr-reviewer-ui`，`full` @ `92139ec88d08a76b658b28355faa05458d9a3900`） | `pass` | `normalizeDesktopWorkspacePath` 统一 `file:///C:/...`、`\`、`\\?\`、UNC 主机名与盘符小写化并保持 POSIX 大小写区分；`artifact-types.test.ts` 3/3 通过 |
| `WEB-4` `ConversationToolCard` 受保护图片与附件鉴权渲染（消除 401 与桌面新窗口回环误跳） | `change-code-review`（独立审查者 `pr-reviewer-ui`，`full` @ `92139ec88d08a76b658b28355faa05458d9a3900`） | `pass` | `conversation-tool-card.tsx:67` 改用 `<MessageImage>` 与 `<AttachmentLink>`，不再渲染受保护资源的裸 `<img>` / `<a target="_blank">`；`conversation-tool-card.test.tsx` 13/13 通过 |
| `WEB-5` `AttachmentLink` 递归子节点文本提取与 Web `anchor.download` 文件名回退 | `change-code-review`（独立审查者 `pr-reviewer-ui`，`full` @ `92139ec88d08a76b658b28355faa05458d9a3900`） | `pass` | `attachment-link.tsx:11-22,53-61,82` 递归提取 `children` 文本并在 Web Blob 下载使用 `inferredName`（回退 `"attachment"`），保留显式 `fileName` 最高优先级；`attachment-link.test.tsx` 通过 |
| 多端对齐与契约层核对（corrected-delta） | `change-code-review`（独立审查者 `pr-reviewer-ui`，`full` @ `92139ec88d08a76b658b28355faa05458d9a3900`） | `no spec delta` | `check_platform_parity.py` 与 `tsc -b` 均通过，使实现回归既有受保护媒体与文件去重语义 |

## 桌面原生验收表

桌面操作范围：文件保存

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 文件保存 | macOS WKWebView | 缺口 | — | — | — | 本次仅修复 Web 浏览器回退下载分支 `anchor.download` 文件名赋值与嵌套文本提取（Desktop `useDesktopDownload` 原已接收 `inferredName`）；当前自动化批次未启动独立 macOS WKWebView 原生桌面窗口交互会话 |
| 文件保存 | Windows WebView2 | 缺口 | — | — | — | 当前 macOS 开发宿主无可用 Windows WebView2 交互桌面会话 |

## Findings 与关闭

- 无存活 findings（0 CRITICAL / 0 WARNING）。

## 流程收口

- 重要目标和关键修复覆盖：Windows 工作区路径与 `file://` 去重键规范化、工具卡片受保护图片与附件鉴权渲染、以及 Markdown 附件链接下载文件名推断均已修复并通过独立审查。
- 开放问题：无
- 最终 delta 校对：`no spec delta`
- 版本变化后保留的判断与依据：归档提交仅移动 `docs/changes/bugfix-1038-web-protected-attachments-and-windows-artifact-keys/` 至 `docs/changes/archive/bugfix-1038-web-protected-attachments-and-windows-artifact-keys/` 并落盘 `review.md`，源码与测试与 `92139ec88d08a76b658b28355faa05458d9a3900` 完全一致。
- 关键旅程录屏：不适用（受保护附件组件复用、下载属性回退与路径键规范化修复，已在 `fix.md` 说明并由回归测试覆盖）。
- 测试资源回收结果：本单仅运行无状态 Vitest 与静态门禁检查，未启动常驻服务进程或临时端口；开发 worktree 按规范在 PR 合入前保留。
- 交付范围与剩余事项：分支 `unit/bugfix-1038-web-protected-attachments-and-windows-artifact-keys` 归档并提交 PR 至 `develop`（PR 正文同步标明 `文件保存` 两端桌面原生验收缺口），交远端 CI 与人工合入。
