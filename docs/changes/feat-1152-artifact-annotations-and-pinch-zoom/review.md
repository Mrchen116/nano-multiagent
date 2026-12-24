# feat-1152 Review Report

## 范围与版本

- **Change Unit**: `feat-1152-artifact-annotations-and-pinch-zoom`
- **Branch**: `unit/feat-1152-artifact-annotations-and-pinch-zoom` (base: `origin/develop @ 79443b452`)
- **Reviewed HEAD**: `7b7eaad96`（Group 1 通过于 `40bf2ec6c`，Group 2 通过于 `7b7eaad96`）
- **Overall Verdict**: `pass`（Web/Chromium 隔离 E2E 与全部独立审查通过；macOS 桌面 `WKWebView` 真机双指捏合待与用户约时间实测）

## 审查结果

| 审查能力 | 审查轮次 | 判断 | 核心验证与证据摘要 |
|---|---|---|---|
| `change-design-reviewer` | Round 2 | `pass` | Gate 2 独立文档审查通过（Round 1 `6 CRITICAL / 5 WARNING / 3 NOTE` 全部收口至 `design.md` v2；Round 2 `0 CRITICAL / 0 WARNING`），核实沙箱 HTML DOM/W3C 选择器锚定、MD/PDF 多节点上下文匹配、悬浮卡实时滚动跟随与离屏折叠、图片跳转居中滚动、双轨捏合缩放以及跨包/协议边界。 |
| `change-code-review` | Round 3 | `pass` | 独立代码审查经 3 轮闭环（Round 1 发现的 `4 CRITICAL / 7 WARNING / 6 NOTE` 见下表，Round 2 捕获的初次打开自动聚焦回归亦已修复），Round 3 对 `40bf2ec6c` 确认 `0 CRITICAL / 0 WARNING`，四份 canonical specs（`docs/specs/im/{spec,conversations-messages,web-chat-ux}.md` 与 `docs/specs/gateway/routing-delivery.md`）已完整对齐。 |
| `agent-context-review` | Round 3 | `pass` | 核对 `formatAttachmentAnnotationForAgent` 与 `html-dom-context-projection.test.ts`：单条与批量 `html-dom` 批注均向模型提供紧凑语义锚点（`element` 描述 + 摘录），不注入冗长 CSS 路径/HTML 片段，同时对 `target_label` / `css_selector` 中的方括号与换行做净化的 prompt 边界防护。 |
| `frontend-experience-review` | Round 2 | `pass` | 在隔离活栈（`1360×860`）结合真实 `prototype.html`、`image.png`、多重复短语/跨行内标签 Markdown 与双页 PDF 核验全部截图与原速 MP4；Round 1 的窄抽屉单行截断、边缘回收胶囊层级与关闭清空高亮均已修复，Round 2 对 `7b7eaad96` 判定 `Approved`。 |
| `product-journey-review` | Round 2 | `pass` | 完整走通 2 条端到端旅程录屏（HTML 选元素批注/容器内滚动裁切/跨标签失锚隐藏与恢复；Markdown 重复短语消歧与跨标签高亮/离屏非空草稿收起与恢复/图片捏合放大后点击居中滚动/PDF 捏合缩放）并验证话题 `re:` PDF 跳转，全部 PASS 且零控制台报错。 |

## 关键场景保留复核（平台一致性门禁）

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | 本变更仅在 `packages/product-contracts/src/im-chat-http.ts` 新增可选向后兼容的 `html-dom` 锚点及 Markdown/PDF W3C 上下文定位字段，不涉及联系人目录与个人主页接口或交互。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 已通过 `generate-client-contracts.ts` 自动同步 `NativeHTTPValidation.js` 且通过 `check:client-contracts`；新增字段均可选且向后兼容，不改变 iOS People/通讯录契约与既有行为。 |

## 审查发现与闭环记录

| ID | 来源 | 级别 | 问题摘要 | 状态 | 修复与复验 |
|---|---|---|---|---|---|
| G1-C1 | `change-code-review` | CRITICAL | `HtmlPreviewCard` 内联传入 `annotateMode` 对象导致每次滚动上报触发 60fps `annotate-track` 死循环 | closed | `fc006c0ed`：在组件层以 `useMemo` 稳定化 `annotateMode` 引用。 |
| G1-C2 | `change-code-review` | CRITICAL | `stripInvisible` 误删 `\n\r\t` 导致多行 Markdown/PDF 文本索引偏移与前缀/后缀错位 | closed | `fc006c0ed`：仅清理零宽不可见字符，保留换行与空白语义。 |
| G1-C3 | `change-code-review` | CRITICAL | HTML 桥接 `resolveMarkGeometry` 在 DOM 复用型标签页（如 `prototype.html` 切换 `侧边话题`/`主会话`）或隐藏元素上仍误贴编号图钉 | closed | `fc006c0ed`：增加隐藏元素早判、`textMatchesQuote(el, mark.quote)` 文本强校验并移除文本摘录失配时的裸 `css_selector` 回退；隔离 E2E `j1-05` 实测切标签后图钉彻底隐藏且归类 `Not in view`，切回原标签零孤立恢复。 |
| G1-C4 | `change-code-review` | CRITICAL | Markdown/PDF 对重复短语或跨 inline tag 高亮点击查看与回跳可能落在首个同名片段而非目标锚点 | closed | `fc006c0ed`：为 `<mark>` 绑定稳定 `data-annotation-id` / `data-annotation-ids` 并在列表与话题回跳时按锚点 ID 精准定位。 |
| G1-W1~W7 | `change-code-review` + `agent-context-review` | WARNING | CSS 选择器截断按字符而非段边界、`MutationObserver` 属性监听不全、三击选区 `endOffset=0`、PDF 缩放未按指针焦点锚定、图片同帧双轮滚缩放跳变、`__focus_miss__` 缺失失锚提示、Agent 提示头中标签方括号未净化 | closed | `fc006c0ed`：逐项修复并补充单测覆盖（`html-preview-bridge.test.ts`、`html-dom-context-projection.test.ts`、`use-pinch-zoom.test.ts`、`text-quote-matcher.test.ts`）。 |
| G1-R2 | `change-code-review` | WARNING | Round 1 稳态化修复意外移除了新建批注悬浮卡初次打开时对 `<textarea>` 的自动聚焦 | closed | `40bf2ec6c`：仅在首次打开新建草稿时自动聚焦，避免滚动重定位期间反复抢焦点。 |
| E2E-V1 | 视觉旅程自检 | WARNING | 离屏非空草稿顶部回收胶囊锚定在 `.artifact-content-shell` 顶部，遮挡 `Preview \| Source` 工具栏 | closed | `11a83acb6`：改为锚定 `.artifact-body` 顶部（`top + 10px`），实测 `j2-02` 清晰位于工具栏下方。 |
| G2-W1 | `frontend-experience-review` | WARNING | 批注抽屉窄宽度下状态徽章 `Not in view` 与作者名折成两行 | closed | `7b7eaad96`：徽章 `white-space: nowrap; flex-shrink: 0`、作者名 `min-width: 0; overflow: hidden; text-overflow: ellipsis`。 |
| G2-W2 | `frontend-experience-review` | WARNING | 离屏草稿回收胶囊 `z-index: 62` 低于批注抽屉 `95`，抽屉展开时被遮盖 | closed | `7b7eaad96`：抬升 `.artifact-draft-edge-pill` 至 `z-index: 96`（仍低于顶部工具栏弹出层）。 |
| G2-W3 | `product-journey-review` | WARNING | 话题内点击 PDF 批注 `re:` 徽章仅传 `scrollToPage`，未同步触发 `setPdfJumpTarget` 精准定位 `<mark>` | closed | `7b7eaad96`：同步在 `onJumpToPdfQuote` / `re:` 跳转链路设置 `pdfJumpTarget` 并在滚动完成后清理。 |
| G2-N2 | `frontend-experience-review` | NOTE | 关闭 HTML 查看悬浮卡时未清理 `activeInspectHtmlMarkId` 高亮状态 | closed | `7b7eaad96`：关闭 inspect popover 时同步重置 `activeInspectHtmlMarkId`。 |

## 自动化与实测验证清单

- `cd src/IM/frontend && npx tsc -b --noEmit && npx vitest run && npm run build`: PASS（29/29 测试文件，169/169 用例，零警告构建）
- `npx vitest run packages/product-contracts/tests/window-bridge-inventory.test.ts apps/im-server/tests/html-dom-annotations.test.ts apps/im-server/tests/quote-and-attachment-annotations.test.ts apps/im-server/tests/attachment-annotations-batch.test.ts packages/im-bridge/tests/html-preview-bridge.test.ts packages/personal-assistant/tests/html-dom-context-projection.test.ts packages/personal-assistant/tests/quote-and-attachment-annotations.test.ts`: PASS（7/7 测试文件，19/19 用例）
- `pnpm -r build`: PASS
- `pnpm run typecheck`: PASS
- `pnpm run check:client-contracts`: PASS
- `pnpm run inventory:contracts`: PASS（6,107 条契约观测，0 错误）
- `python3 scripts/docs_check.py`: PASS（260 份 Markdown 源，77 条路由）
- `python3 scripts/check_platform_parity.py --base-ref origin/develop`: PASS
- `GITHUB_BASE_REF=develop python3 -m pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py -q`: PASS（18/18）
- 隔离 E2E 真实 Chromium（`http://127.0.0.1:53380`，桌面 `1360×860`，零页面与控制台报错）原速 H.264 MP4 录屏与截图证据：
  - `~/.cache/nano-evidence/journeys/feat-1152/01-html-dom-anchoring-and-scroll.mp4`（`j1-01`–`j1-06` PNG）
  - `~/.cache/nano-evidence/journeys/feat-1152/02-md-pdf-popover-and-image-zoom.mp4`（`j2-01`–`j2-05` PNG）

## 桌面原生验收记录

> 说明：本变更在 Web/Chromium（`wheel (ctrlKey || metaKey)` 与合成 WebKit `gesturestart`/`gesturechange`/`gestureend` 双轨路径）及单元/E2E 中已完成全量验证；macOS 桌面端 `WKWebView` 原生触控板双指捏合需在用户约定的时间窗口于本机实测，避免打扰当前前台窗口。

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 触控板双指捏合缩放（图片 / SVG / PDF） | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生窗口观察 | 双轨 `usePinchZoom` 已通过 `use-pinch-zoom.test.ts` 与 Chromium E2E（含合成 WebKit `gesture*` 事件将图片缩放至 `220%`、PDF 缩放至 `80%`）校验；真实 macOS 触控板在 Tauri `WKWebView` 窗口的放大/缩小手感及是否触发页面级缩放待与用户约时间真机实测。 |
| 触控板双指捏合缩放（图片 / SVG / PDF） | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 宿主环境；Chromium `wheel (ctrlKey)` 路径已通过单测与隔离 E2E 验证，未在 Windows 真机窗口实测。 |

## 流程收口

- **归档状态**: 保持在 `docs/changes/feat-1152-artifact-annotations-and-pinch-zoom/`（待完成约定的 macOS 桌面 `WKWebView` 双指捏合实测并获用户确认后再归档及开 PR；无合入/部署授权）
- **开放问题**: 需与用户约定时间实测 macOS 桌面 `WKWebView` 触控板双指捏合缩放，确认无需在 Tauri 原生层追加手势拦截补丁
- **E2E 临时资源**: 已通过 `./scripts/e2e-down.sh` 停止隔离服务并清理临时运行文件
