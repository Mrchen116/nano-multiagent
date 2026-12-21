# bugfix-1038-web-protected-attachments-and-windows-artifact-keys: Web/Desktop 受保护附件渲染、下载文件名推断与 Windows 工作区文件去重修复

## Relations

- Related: feat-786, feat-1011, bugfix-1029

## 原始报告

客户端体验与 Windows Desktop 专项审计发现三项聊天附件与右侧工作区文件清单缺陷（`WEB-2`、`WEB-4`、`WEB-5`）：

1. **`WEB-2`（Windows Desktop 右侧工作区文件清单与页签重复）**：Agent 在工具调用中读写本地文件（如 `C:\Users\alice\ws\report.md`、`c:\...` 或 `C:/...`）并在回复正文中附上 `[report.md](file:///C:/Users/alice/ws/report.md)` 时，`canonicalArtifactKey` 直接拼接原始 `source.path.trim()`，导致同一文件在「会话文件」列表中重复出现 2–4 次，点击正文 `file://` 链接也会再开一个重复页签。
2. **`WEB-4`（`ConversationToolCard` 用裸 `<img>` / `<a target="_blank">` 渲染受保护消息图片与附件）**：展开 `inbox`、`read_messages` 或 `search_messages` 工具卡片时，卡片内消息图片和附件直接渲染为裸 `<img src={url}>` 与 `<a href={url} target="_blank">`，未经过 `authFetch` 鉴权读取。在 Web 浏览器中图片裂图、点击附件新标签页返回 `401` JSON；在 Crewden Desktop（macOS / Windows）中点击附件还会触发宿主的同源新窗口回环导航（`activate_route("/im/v1/conversations/...")`），把主窗口跳离聊天页。
3. **`WEB-5`（无显式 `fileName` 属性的 Markdown 附件链接下载为无扩展名 `"attachment"`）**：当消息正文通过 Markdown 链接引用不可直接预览的受保护附件（如 `[季度汇报.docx](/im/v1/conversations/.../attachments/...)` 或 `` [`archive.zip`](...) ``）时，`AttachmentLink` 在第 40 行仅判断 `typeof children === "string"`（漏掉 `react-markdown` 传入的子节点数组或行内 `<code>` 元素），且第 67 行写死 `anchor.download = fileName ?? "attachment"` 忽略了 `inferredName`，导致浏览器保存的文件名丢失原文件名和扩展名。

## 现象 / 复现

1. **Windows 工作区文件重复**：同一会话消息同时包含 `write_file` 工具路径 `C:\Users\alice\ws\report.md` 与正文链接 `file:///C:/Users/alice/ws/report.md` 时，`extractConversationArtifacts` 产出两条不同 `key` 的条目。
2. **工具卡片受保护媒体 401 / 桌面误跳转**：工具卡片 `detail.messages` 含 `/im/v1/conversations/<cid>/images/<iid>` 或 `/im/v1/conversations/<cid>/attachments/<aid>` 时，DOM 出现 `<a target="_blank">` 与裸 `<img>`，无 `Authorization: Bearer` 请求头。
3. **Markdown 受保护附件下载丢失文件名**：点击无 `fileName` prop 的 `<AttachmentLink href="/im/v1/conversations/c1/attachments/a1">[<code>archive.zip</code>]</AttachmentLink>`，触发的 `<a download>` 属性值为 `"attachment"` 而非 `"archive.zip"`。

## 根因

1. **`canonicalArtifactKey` 缺少 `desktop_workspace` 路径规范化**：`artifact-types.ts` 中 `baseNameFromPath` 已做过 `file://` URL 解码，但 `canonicalArtifactKey` 的 `desktop_workspace` 分支仅执行 `source.path.trim()`，未将 `file:///C:/...` 解码并剥离盘符前导 `/`、未统一 `\` 与 `/` 分隔符、未剥离非根末尾斜杠，也未统一 Windows 盘符大小写（`C:` vs `c:`）。
   - **原始设计意图与不变量**：`canonicalArtifactKey` 用于保证同一会话内相同工作区文件在右侧「会话文件」清单与打开页签中唯一去重；规范化必须在保持 Agent ID 隔离及 POSIX 大小写敏感路径不变的前提下，将同一 Windows/本地文件的等价路径与 `file://` URL 映射到同一规范键。
2. **`ConversationToolCard` 绕过了受保护媒体组件**：`conversation-tool-card.tsx:64` 在展示工具返回的消息附件时手写了 `<a target="_blank"><img></a>`，未复用聊天正文统一使用的 `<MessageImage>`（`authFetch` + Blob URL + 换号自动销毁）与 `<AttachmentLink>`（Desktop 原生下载 / Artifact 工作台预览 / Web `authFetch` Blob 下载）。
   - **不变量**：外部/非受保护普通链接仍由 `<MessageImage>` 与 `<AttachmentLink>` 保持原有回退渲染；受保护会话资源一律走当前登录态鉴权且绝不触发 `target="_blank"` 裸导航。
3. **`AttachmentLink` 子节点文本提取不完整且 Web 下载忽略了 `inferredName`**：`feat-1011` 为 `useDesktopDownload` 传入了 `inferredName || "attachment"`，但 Web `download()` 分支仍遗留旧代码 `anchor.download = fileName ?? "attachment"`；同时 `react-markdown` 渲染链接子节点时常传入数组或嵌套 React 元素（如 `<code>`、`<strong>`），仅检查 `typeof children === "string"` 无法提取文件名。
   - **不变量**：显式传入 `fileName` prop 时仍具有最高优先级；未传 `fileName` 时递归提取 `children` 可读文本，为空时再回退 `baseNameFromPath(href)` 与 `"attachment"`。

## 多端说明

Platform-Parity-Exempt: Web/Desktop React protected attachment rendering, DOM anchor download filename fallback, and Windows file:// workspace artifact key deduplication; native iOS uses ProtectedImageView and has no Desktop workspace panel.

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| UI 代码与回归审查（`pr-reviewer-ui`） | `canonicalArtifactKey` 是否完整覆盖 Windows 盘符大小写、`\`/`/`、`file://`（含编码字符、行号锚点与 UNC）且不破坏 POSIX 大小写区分；`ConversationToolCard` 是否对受保护图片与文件统一走 `<MessageImage>` / `<AttachmentLink>` 且无裸 `target="_blank"` 泄漏；`AttachmentLink` Web 下载是否正确使用递归提取的 `inferredName`；`attachment-link.tsx` 触发的桌面原生验收记录是否齐全合规 | `change-code-review` | `git diff origin/develop...HEAD`、`vitest run` 三组定向单测、`tsc -b` 类型检查、`check_desktop_acceptance.py` 与 `check_platform_parity.py` |

**关键旅程录屏**: 不录：本单为受保护附件组件复用、下载属性赋值与路径去重键规范化修复，由定向组件与纯函数回归测试精确覆盖。

## 修复

- 在 `src/IM/frontend/src/features/chat/artifacts/artifact-types.ts` 新增 `normalizeDesktopWorkspacePath` 并接入 `canonicalArtifactKey` 的 `desktop_workspace` 分支：解码 `file://` URL（剥离 query/hash 与 Windows 盘符前导 `/`、保留 UNC 主机路径）、剥离 `\\?\` 扩展路径前缀、将 `\` 转为 `/`、去除非根末尾 `/`、统一小写化 Windows 盘符前缀（`C:` -> `c:`）与 UNC 主机名。
- 在 `src/IM/frontend/src/features/chat/components/conversation-tool-card.tsx` 将工具卡片消息中的图片与附件分别改为 `<MessageImage>` 与 `<AttachmentLink>` 渲染，消除受保护资源裸 `<img>` / `<a target="_blank">` 请求。
- 在 `src/IM/frontend/src/features/chat/attachments/attachment-link.tsx` 新增 `extractNodeText` 递归提取 React `children` 文本参与 `inferredName` 推断，并将 Web Blob 下载统一改为 `anchor.download = inferredName || "attachment"`。
- 新增 `artifact-types.test.ts`、`attachment-link.test.tsx` 并在 `conversation-tool-card.test.tsx` 补充受保护图片与受保护文件附件鉴权渲染回归用例。

## 验证

- `pnpm --dir src/IM/frontend exec vitest run src/features/chat/artifacts/artifact-types.test.ts src/features/chat/components/conversation-tool-card.test.tsx src/features/chat/attachments/attachment-link.test.tsx` 通过。
- `pnpm --dir src/IM/frontend typecheck`（`tsc -b`）通过。
- `python3 scripts/check_desktop_acceptance.py --base-ref origin/develop --head-sha HEAD` 与 `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1038-web-protected-attachments-and-windows-artifact-keys` 通过。
