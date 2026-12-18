# feat-1010 Review Report

## 范围与版本

- **Change Unit**: `feat-1010-artifact-viewer`
- **Branch**: `unit/feat-1010-artifact-viewer` (base: `origin/develop` `9ec08526f8ca3c0450f1876c54f18622a81da944`)
- **Reviewed HEAD**: `d54bec6a9ea7ba2d5e7824d33fd1d947401fb3f4`
- **Overall Verdict**: `pass`

## 审查结果

| 审查能力 | 审查轮次 | 判断 | 核心验证与证据摘要 |
|---|---|---|---|
| `change-code-review` | Round 2 | `pass` | 独立审阅完整 diff（含 `6aa0da6d1..a9e44f341`）；Round 1 提出的 3 CRITICAL、6 WARNING 与 5 SUGGESTION 全部关闭，新增 `/artifact-sandbox.html` HTTP-CSP 架构、Rust 非 ASCII UTF-8 字节偏移修复、fail-closed `workspace_root` containment、5 处 `workspace_html_tickets` 清理、SVG `<img>` 隔离、KaTeX 安全降级与前后台撤权隔离均已验证通过；`check:client-contracts`、`inventory:contracts`、`docs_check.py`、`check_platform_parity.py`、Rust/Node/IM-Server/Frontend 测试全绿。 |
| `frontend-experience-review` | Round 2 | `pass` | 独立复核隔离 E2E 实栈（`http://127.0.0.1:51998`）与实测截图；确认 `1280×840` 默认分栏（`0/9` 重叠）及 `1520×900` Thread+Artifact 并列态（`0/12` 重叠）附件卡片零重叠与全视口零水平溢出、`1024×768` 紧凑分栏收窄侧栏至 `236px` 且缩放后激活标签完全可见、Files 按钮与标签页间分隔清晰、工具栏文件名完整可读，整体视觉契合 Crewden 轻盈明亮风格。 |
| `product-journey-review` | Round 2 + Follow-ups | `pass` | 独立在真实 Chromium 浏览器走通端到端旅程：实测 IM 附件（Markdown+KaTeX/HTML/SVG/CSV/JSON/Diff/Code/Image/PDF/Binary）、本地挑选 `.html`/`.md` 文件（经 `/artifact-sandbox.html` 在 63ms 完成握手、交互按钮生效、`hotspots=1`、0 CSP 报错、可一键添加至聊天）、真实 `@E2E Agent` 回复的 fenced `html` 代码块一键在右侧打开（165ms 完成、按钮点击生效、外链热点可用）、非破坏性引用回聊并发送消息（右侧保持开启）、拖拽调宽持久与全宽展开还原、任务栏互斥以及 `820px`/`390px` 抽屉与 `Esc` 关闭；Follow-up 1（`657c7b51f`）实测 Thread+Artifact 内联并列、引用/添加路由到话题与移动端 `<768px` 轻量化全屏单文件预览（13/13 PASS）；Follow-up 2（`d54bec6a9`）实测惰性加载的多工作表 Excel（`.xlsx`/`.xls` 合并单元格、公式栏 `=SUM(C3:C6) → 547,000`、实时行筛选与工作表切换）、`pdfjs-dist` 同源 Worker 多页渲染（页码 `1 / 2`、125% 缩放、官方 `TextLayer` 划词直接引用回聊，0 CSP 报错）及图片放大后鼠标拖拽平移（12/12 PASS）。 |
| Delta-Spec 对齐 | Final | `aligned` | 已将 `design.md` `## 契约层增量 (delta-spec)`、Thread/移动端交互与 Excel/PDF.js/图片平移渲染增强同步归并至 `docs/specs/im/spec.md`（Web Chat UX 计数 `61 -> 62`）、`docs/specs/im/web-chat-ux.md` 与 `docs/specs/im/desktop-client.md`，并通过 `scripts/docs_check.py` 校验。 |

## 历史问题闭环 (Findings)

| 轮次 | 来源 | 级别 | 问题摘要 | 状态 | 关闭提交与验证 |
|---|---|---|---|---|---|
| R1-1 | `change-code-review` | CRITICAL | Desktop Rust `inject_local_html_preview_bridge` 混用 Latin-1 字符偏移与原始字节偏移，非 ASCII UTF-8 文件在 `<meta CSP>` 前可能错位或 panic | closed | `a9e44f341`：改为直接扫描 ASCII 小写原始字节 `&[u8]`，新增中文 UTF-8 回归单测并通过 `cargo test --lib`（82/82）。 |
| R1-2 | `change-code-review` | CRITICAL | `buildSandboxedHtmlSrcDoc` 正则可能命中 `<!-- <head> -->` 注释内的标签 | closed | `a9e44f341`：改为跳过注释/`<script>`/`<style>` 的扫描器并对内联脚本字符串转义 `<` 为 `\u003c`，新增注释绕过回归测试通过。 |
| R1-3 | `change-code-review` | CRITICAL | `renderKatexHtml` 异常兜底直接返回未转义 `expr` 注入 `dangerouslySetInnerHTML` | closed | `a9e44f341`：异常返回 `null` 并以纯文本 React 节点渲染 `expr`。 |
| R1-4 | `product-journey-review` | CRITICAL | `iframe srcDoc` 继承父页 HTTP CSP `script-src 'self'`，阻断代码块与本地 `.html` 预览的内联脚本与外链热点桥 | closed | `a9e44f341`：新增静态独立沙箱宿主 `/artifact-sandbox.html`，在 `apps/im-server` 与 `apps/desktop` 均下发独立沙箱 HTTP CSP（不放宽主应用壳 `script-src 'self'`），通过 `useHtmlPreviewBridge` 完成一次性 `nonce` 握手；真实浏览器实测本地 `.html` 与 Agent 代码块 HTML 均 0 CSP 报错、交互与外链热点均正常。 |
| R1-5 | `frontend-experience-review` | CRITICAL | `1280px` 分栏与 `1520px` 话题+Artifact 并列时，聊天附件卡片双列挤压导致「预览」与下载图标重叠 | closed | `a9e44f341`：分栏下改用容器自适应网格 `repeat(auto-fill, minmax(min(100%, 228px), 1fr))`、话题栏单列并加固卡片内右侧留白与截断；独立实测 `1280px`（`0/9`）与 `1520px`（`0/12`）零重叠。 |
| R1-6 | `change-code-review` | WARNING | 无后缀本机工作区文件解析 `desktopMeta` 细化 `effectiveKind` 后触发重置清空元数据与聚焦变更检测 | closed | `a9e44f341`：移除重置 `useEffect` 中的 `effectiveKind` 依赖并补充无后缀 Markdown 回归单测。 |
| R1-7 | `change-code-review` | WARNING | 去重点击/切换语言触发重复拉取，HTML 源码懒加载缺少卸载中断清理 | closed | `a9e44f341`：保留未变更标签对象引用、`zhRef` 读取语言、补充源码拉取 `AbortController` 清理。 |
| R1-8 | `change-code-review` | WARNING | 跨会话转发附件打开落入原会话桶导致不可见，失权清理仅按顶层 key 删除 | closed | `a9e44f341`：统一在当前活跃会话打开并跨会话按源 `conversationId` 清理撤权附件，新增回归单测。 |
| R1-9 | `change-code-review` | WARNING | `togglePanel`/`closeTab` 在 `setByConversation` 更新器内调用外部状态 setter | closed | `a9e44f341`：通过 `byConversationRef` 将副作用移出状态更新器。 |
| R1-10 | `change-code-review` | WARNING | `authorize_and_resolve_workspace_read` 在 `workspace_root` 缺失时回退 `.parent()` | closed | `a9e44f341`：缺失 `workspace_root` 时严格 fail-closed 拒绝。 |
| R1-11 | `change-code-review` | WARNING | 触控设备上 `.im-code-actions` 缺少 `@media (any-hover: none)` 覆盖 | closed | `a9e44f341`：补充触控设备可见样式与隐藏态 `pointer-events: none`。 |
| R1-12 | `frontend-experience-review` | WARNING | `1280px -> 1024px` 缩放后当前激活标签滑出可视区、滚动标签 `×` 贴近文件计数按钮及工具栏文件名过早截断 | closed | `a9e44f341`：标签栏增加 `ResizeObserver` 自动滚动定位与 Files 按钮右侧分隔线，提升标题区 `flex-basis: 230px`；独立实测全部闭环。 |

## 自动化与实测验证清单

- `pnpm run check:client-contracts`: PASS
- `pnpm run inventory:contracts`: PASS（`unownedTransports: []`, `fetchBypasses: []`, `desktopRegistration: []`, `httpQueryErrors: []`）
- `python3 scripts/docs_check.py`: PASS
- `python3 scripts/check_platform_parity.py --base origin/develop`: PASS
- `cd src/IM/frontend && npm run build && npx vitest run --maxWorkers=4`: PASS（212/212 测试文件全绿，测试文件均满足 `<= 400` 行软上限）
- `GITHUB_BASE_REF=develop python3 -m pytest tests/contract/test_test_naming_and_size_contract.py -q`: PASS (2/2)
- `npx vitest run apps/im-server/tests/media.test.ts apps/node/tests/desktop-local-admin.test.ts apps/desktop/tests/http-contracts.test.ts`: PASS (13/13)
- `cd apps/desktop && cargo test --lib`: PASS (82/82)
- 真实 Chromium E2E 旅程校验（`1440×900`、`1360×860`、`1280×840`、`1080×768`、`1024×768`、`1520×900`、`820×800`、`390×844`）: 原核心旅程 24/24 PASS + Thread/移动端旅程 13/13 PASS + Excel/PDF.js/图片平移旅程 12/12 PASS（0 console/CSP 报错），H.264 MP4 录屏与关键帧截图存档于 `~/.cache/nano-evidence/journeys/feat-1010/`

## 桌面原生验收记录

> 说明：本 PR 主体在合并 `origin/develop`（含 PR #795 桌面下载与系统动作体系）后完成了三项桌面体验融合（已下载文档在右侧 Artifact 优先本地预览、工具栏复用 `useDesktopDownload`、不支持格式在右侧展示 `DownloadActions`）。以下如实记录 macOS WKWebView 与 Windows WebView2 原生真机交互状态，未在原生桌面窗口实测的项均按契约标为 `缺口`。

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 剪贴板 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生窗口观察 | 已通过 Vitest 与 Chromium E2E 验证复制内容/失败提示，未在 macOS WKWebView 打包实测。 |
| 剪贴板 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 宿主环境，未在 Windows 真机窗口实测。 |
| 外链与协议 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生窗口观察 | 已通过 Rust `cargo test`（外链桥注入与 HTTP-CSP）与 Chromium E2E 校验，未在 macOS WKWebView 打包实测。 |
| 外链与协议 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 宿主环境，未在 Windows 真机窗口实测。 |
| 快捷键 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生窗口观察 | 已通过 Vitest 与 Chromium E2E 验证 `Esc`/面板缩放，未在 macOS WKWebView 打包实测。 |
| 快捷键 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 宿主环境，未在 Windows 真机窗口实测。 |
| 拖放 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生窗口观察 | 本单仅涉及 Artifact 分隔线/图片平移交互，未改动原生文件拖放通道，未在 macOS WKWebView 打包实测。 |
| 拖放 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 宿主环境，未在 Windows 真机窗口实测。 |
| 文件保存 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生窗口观察 | 已通过 `desktop-download.test.tsx`（25/25）与 `artifact-desktop-download.test.tsx` 验证与 PR #795 `useDesktopDownload`/`readDownloadedPreview` 融合，未在 macOS WKWebView 打包实测。 |
| 文件保存 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 宿主环境，未在 Windows 真机窗口实测。 |
| 文件选择 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生窗口观察 | 已通过 Chromium E2E 实测本地文件选择器预览与添加到聊天，未在 macOS WKWebView 打包实测。 |
| 文件选择 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 宿主环境，未在 Windows 真机窗口实测。 |
| 视频播放 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生窗口观察 | 已在右侧 Artifact 复用 `<video>` 流式播放与桌面代理分支，未在 macOS WKWebView 打包实测。 |
| 视频播放 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 宿主环境，未在 Windows 真机窗口实测。 |
| 右键 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生窗口观察 | `DesktopFileCard` 右键菜单「预览」已统一指向右侧 Artifact 工作台并通过组件单测，未在 macOS WKWebView 打包实测。 |
| 右键 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 宿主环境，未在 Windows 真机窗口实测。 |

## 流程收口

- **归档状态**: 已归档至 `docs/changes/archive/feat-1010-artifact-viewer/`
- **开放问题**: 无
- **E2E 临时资源**: 已通过 `./scripts/e2e-down.sh` 停止隔离服务并清理临时运行文件
