# feat-1152 Review Report

## 范围与版本

- **Change Unit**: `feat-1152-artifact-annotations-and-pinch-zoom`
- **Branch**: `unit/feat-1152-artifact-annotations-and-pinch-zoom` (base: `origin/develop @ 79443b452`)
- **Reviewed HEAD**: `79ef8fe39`（含 M1–M4 实现、Review Group 1/2 闭环、macOS `WKWebView` 真机捏合实测 `fccdeb0da`、Raft 对齐入模投影升级与真实 LLM 端到端验证及 Delta Round 3 `Approved`）
- **Overall Verdict**: `pass`

## 审查结果

| 审查能力 | 审查轮次 | 判断 | 核心验证与证据摘要 |
|---|---|---|---|
| `change-design-reviewer` | Round 2 | `pass` | Gate 2 独立文档审查通过（Round 1 `6 CRITICAL / 5 WARNING / 3 NOTE` 全部收口至 `design.md` v2；Round 2 `0 CRITICAL / 0 WARNING`），核实沙箱 HTML DOM/W3C 选择器锚定、MD/PDF 多节点上下文匹配、悬浮卡实时滚动跟随与离屏折叠、图片跳转居中滚动、双轨捏合缩放以及跨包/协议边界。 |
| `change-code-review` | Round 3 + Delta Round 3 | `pass` | 主体实现经 3 轮闭环（`40bf2ec6c` `Approved`）；后续 Raft 对齐入模投影增量经独立 Delta 审查 3 轮闭环（`79ef8fe39` `Approved`，0 CRITICAL / 0 WARNING），四份 canonical specs 已完整对齐。 |
| `agent-context-review` | Round 3 + Delta Round 3 | `pass` | 核对 Raft 对齐的两层入模投影（`formatAttachmentAnnotationWhereForAgent`、`formatAttachmentAnnotationForAgent`、`formatAttachmentAnnotationsBatchForAgent`、`projectAttachmentAnnotationAnchorForAgent`）与隔离 `--profile daily` 真实模型（`codexOAuth:gpt-6.2-sol` / `Personal Agent`）端到端实测：真实点击 `prototype.html`「主会话 · 短/长未读对比」页签内列表项后，模型精准收到页签上下文、`<= 200` 字符 `css_selector` 与显式隔离的 `Page text (from the attachment, quoted):` 原文，自主下载源码并准确指出第 321 行文案、第 97 行 `.msg.unread-flash .bubble` 高亮规则与第 88 行 `.bubble li` 样式；Delta Round 3 确认多行摘录保留换行且转义不可见/双向控制符。 |
| `frontend-experience-review` | Round 2 | `pass` | 在隔离活栈（`1360×860`）结合真实 `prototype.html`、`image.png`、多重复短语/跨行内标签 Markdown 与双页 PDF 核验全部截图与原速 MP4；Round 1 的窄抽屉单行截断、边缘回收胶囊层级与关闭清空高亮均已修复，Round 2 对 `7b7eaad96` 判定 `Approved`。 |
| `product-journey-review` | Round 2 + Real LLM | `pass` | 完整走通 2 条 Chromium 原速旅程录屏 + 1 次隔离 `Crewden 1152` macOS 真机双指捏合验证（用户确认图片与 PDF 手感 OK）+ 1 次真实 LLM（`codexOAuth:gpt-6.2-sol`）`html-dom` 批注端到端理解验证，全部通过且零控制台报错。 |

## 关键场景保留复核（平台一致性门禁）

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | 本变更仅在 `packages/product-contracts/src/im-chat-http.ts` 新增可选向后兼容的 `html-dom` 锚点（含可选 `headings`/`region`）及 Markdown/PDF W3C 上下文定位字段，不涉及联系人目录与个人主页接口或交互。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 已通过 `generate-client-contracts.ts` 自动同步 `NativeHTTPValidation.js` 且通过 `check:client-contracts`；新增字段均可选且向后兼容，不改变 iOS People/通讯录契约与既有行为。 |

## 审查发现与闭环记录

| ID | 来源 | 级别 | 问题摘要 | 状态 | 修复与复验 |
|---|---|---|---|---|---|
| G1-C1 | `change-code-review` | CRITICAL | `HtmlPreviewCard` 内联传入 `annotateMode` 对象导致每次滚动上报触发 60fps `annotate-track` 死循环 | closed | `fc006c0ed`：在组件层以 `useMemo` 稳定化 `annotateMode` 引用。 |
| G1-C2 | `change-code-review` | CRITICAL | `stripInvisible` 误删 `\n\r\t` 导致多行 Markdown/PDF 文本索引偏移与前缀/后缀错位 | closed | `fc006c0ed`：仅清理零宽不可见字符，保留换行与空白语义。 |
| G1-C3 | `change-code-review` | CRITICAL | HTML 桥接 `resolveMarkGeometry` 在 DOM 复用型标签页（如 `prototype.html` 切换 `侧边话题`/`主会话`）或隐藏元素上仍误贴编号图钉 | closed | `fc006c0ed`：增加隐藏元素早判、`textMatchesQuote(el, mark.quote)` 文本强校验并移除文本摘录失配时的裸 `css_selector` 回退；隔离 E2E `j1-05` 实测切标签后图钉彻底隐藏且归类 `Not in view`，切回原标签零孤立恢复。 |
| G1-C4 | `change-code-review` | CRITICAL | Markdown/PDF 对重复短语或跨 inline tag 高亮点击查看与回跳可能落在首个同名片段而非目标锚点 | closed | `fc006c0ed`：为 `<mark>` 绑定稳定 `data-annotation-id` / `data-annotation-ids` 并在列表与话题回跳时按锚点 ID 精准定位。 |
| G1-W1~W7 | `change-code-review` + `agent-context-review` | WARNING | CSS 选择器截断按字符而非段边界、`MutationObserver` 属性监听不全、三击选区 `endOffset=0`、PDF 缩放未按指针焦点锚定、图片同帧双轮滚缩放跳变、`__focus_miss__` 缺失失锚提示、Agent 提示头中标签方括号未净化 | closed | `fc006c0ed`：逐项修复并补充单测覆盖。 |
| G1-R2 | `change-code-review` | WARNING | Round 1 稳态化修复意外移除了新建批注悬浮卡初次打开时对 `<textarea>` 的自动聚焦 | closed | `40bf2ec6c`：仅在首次打开新建草稿时自动聚焦，避免滚动重定位期间反复抢焦点。 |
| E2E-V1 | 视觉旅程自检 | WARNING | 离屏非空草稿顶部回收胶囊锚定在 `.artifact-content-shell` 顶部，遮挡 `Preview \| Source` 工具栏 | closed | `11a83acb6`：改为锚定 `.artifact-body` 顶部（`top + 10px`），实测 `j2-02` 清晰位于工具栏下方。 |
| G2-W1~W3, N2 | `frontend-experience-review` + `product-journey-review` | WARNING | 窄抽屉状态徽章与作者名折行、离屏草稿回收胶囊 `z-index` 低于抽屉、话题 `re:` PDF 跳转未同步触发 `setPdfJumpTarget`、关闭 HTML 查看卡未清理 `activeInspectHtmlMarkId` | closed | `7b7eaad96`：逐项修复并经 Round 2 `Approved`。 |
| D-W1 | Delta `change-code-review` + `agent-context-review` | WARNING | `formatAttachmentAnnotationWhereForAgent` 从截断后 `css` 提取 `<tag>` 且优先读自由文本 `label`，深层选择器或英文文案标签可能误判 `<tag>` | closed | 改从截断前单行 `anchor.css_selector` 叶节点优先提取 `<tag>`，仅在叶节点无标签时回退 `label`，补单测覆盖。 |
| D-W2 | Delta `change-code-review` | WARNING | `collectSectionContext` 使用 `compareDocumentPosition` 未排除 `DOCUMENT_POSITION_DISCONNECTED (1)` 且未过滤隐藏 `.active` tab | closed | 入口短接非元素节点、排除 `(pos & 1)` 断连子树，并在可见 `[role="tab"]` 中优先选活跃项。 |
| D-W3 | Delta `agent-context-review` | WARNING | `compactAnchorLabelText` 与 `projectAttachmentAnnotationAnchorForAgent` 未同步净化/转义 `AGENT_UNSEEN_CHARS_RE`（含 `\u061C` 与 Unicode Tag 字符） | closed | 在 `compactAnchorLabelText` 剥离并在结构化 JSON 投影中转义 `AGENT_UNSEEN_CHARS_RE`，补单测覆盖。 |
| D-W4 | Delta `change-code-review` | WARNING | `html-preview-bridge.ts` 对未信 iframe `payload.headings` 先全量 `.map` 再 `.slice` | closed | `a42aca161`：改为 `.slice(0, MAX_HTML_HEADINGS * 4)` 预截断后再净化。 |
| D-R2 | Delta Round 2 `agent-context-review` | WARNING | `\p{Cc}` 误匹配 `\n`/`\r`/`\t` 导致多行摘录被转义为 `\u000a`、标签/标题跨行粘词及先截断后转义可能突破 200 字符上限 | closed | `79ef8fe39`：先归一化空白再剥离不可见字符、多行摘录按行保留 `\n`、选择器先转义后截断至 `<= 200` 字符并补回归单测，经 Round 3 `Approved`。 |

## 自动化与实测验证清单

- `cd src/IM/frontend && npx tsc -b --noEmit && npx vitest run && npm run build`: PASS（257/257 测试文件，2,381/2,381 用例，零报错构建）
- `npx vitest run apps/im-server/tests/html-dom-annotations.test.ts apps/im-server/tests/html-preview-bridge.test.ts apps/im-server/tests/quote-and-attachment-annotations.test.ts apps/im-server/tests/attachment-annotations-batch.test.ts packages/personal-assistant/tests/html-dom-context-projection.test.ts packages/personal-assistant/tests/quote-and-attachment-annotations.test.ts`: PASS（6/6 测试文件，18/18 用例）
- `pnpm -r build`: PASS
- `pnpm run typecheck`: PASS
- `pnpm run check:client-contracts`: PASS
- `pnpm run inventory:contracts`: PASS（6,108 条契约观测，0 错误）
- `python3 scripts/docs_check.py`: PASS（261 份 Markdown 源，77 条路由）
- `python3 scripts/check_platform_parity.py --base-ref origin/develop`: PASS
- `python3 scripts/check_desktop_acceptance.py --base-ref origin/develop`: PASS
- `GITHUB_BASE_REF=develop python3 -m pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py -q`: PASS（18/18）
- 隔离 E2E 真实 Chromium 与真实 LLM（`codexOAuth:gpt-6.2-sol` / `Personal Agent`）证据：
  - `~/.cache/nano-evidence/journeys/feat-1152/01-html-dom-anchoring-and-scroll.mp4`（`j1-01`–`j1-06` PNG）
  - `~/.cache/nano-evidence/journeys/feat-1152/02-md-pdf-popover-and-image-zoom.mp4`（`j2-01`–`j2-05` PNG）
  - `~/.cache/nano-evidence/journeys/feat-1152/j3-real-llm-html-dom-reply.png`（真实点击 `prototype.html`「主会话 · 短/长未读对比」内列表项并由真实模型下载源码精准定位第 321 行文案与第 97 行 `.msg.unread-flash .bubble` 高亮规则）

## 桌面原生验收记录

> 说明：`usePinchZoom` 同时监听 `wheel (ctrlKey || metaKey)` 与 WebKit `gesturestart`/`gesturechange`/`gestureend`，因此命中桌面验收门禁的 `快捷键` 检查项。用户已在 `fccdeb0da` 的隔离 macOS 桌面应用 `Crewden 1152`（`--dev-repo-root` 直载 `UI bundle 'source'`）中真机实测图片 `screenshot.png` 与 PDF `sandbox.pdf` 双指捏合缩放通过；后续 `360be2c23` 及补丁仅调整 HTML `headings`/`region` 上下文透传与模型投影，未修改 `use-pinch-zoom.ts`，按门禁严格口径在最终提交下如实记为缺口。

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 快捷键 | macOS WKWebView | 缺口 | — | 在 `fccdeb0da` 隔离 `Crewden 1152` 窗口中于 `screenshot.png` 与 `sandbox.pdf` 执行 Mac 触控板双指捏合缩放 | 用户实测图片与 PDF 触控板双指捏合手感 OK；后续 `360be2c23` 起仅改 HTML 模型投影与 `headings`/`region` 透传（未动 `use-pinch-zoom.ts`），未在最新提交重跑原生窗口 `Cmd/Ctrl+滚轮` 与捏合复测 | 已于 `fccdeb0da` 由用户真机确认双指捏合通过；最新提交仅涉及 HTML 上下文透传未重测 |
| 快捷键 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生窗口观察 | 无本机 Windows WebView2 交互宿主环境，未在 Windows 真机窗口实测 |

## 流程收口

- **归档状态**: 保持在 `docs/changes/feat-1152-artifact-annotations-and-pinch-zoom/`（待用户确认是否归档及开 PR 到 `develop`；无合入/部署授权）
- **开放问题**: 无
- **E2E 临时资源**: 已通过 `./scripts/e2e-down.sh` 停止隔离服务并回收 `/tmp/nano-1152-trial` 临时桌面包
