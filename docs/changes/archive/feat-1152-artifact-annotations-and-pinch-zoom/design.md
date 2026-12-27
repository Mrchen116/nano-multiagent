# feat-1152: 附件批注可靠锚定与 Mac 触控板双指捏合缩放 — 技术方案

> 对齐: `spec.md` v1（含 Q1 方案 A 确认）

## Changelog

- v1 (2026-12-24): 初版技术方案定稿，提交 Gate 2 独立设计审查。
- v2 (2026-12-24): 响应 Gate 2 Round 1 全部 6 项 CRITICAL、5 项 WARNING 与 3 项 NOTE：
  - 新增 `projectAttachmentAnnotationAnchorForAgent` / `projectAttachmentAnnotationForAgent` 并接入 `tool-references.ts`、`inbox.ts` 与 `work.ts`，彻底防止原始 `css_selector` / `prefix` / `suffix` / `text_start` / `text_end` 注入 LLM 上下文（C1）；
  - 升级 `apps/im-server/src/html-preview-bridge.ts` 注入时机至最早安全头部位置（优先 `<meta http-equiv="Content-Security-Policy">` 前，否则 `<head>` / `<html>` / `<!doctype>` 后或首个 `<script>` 前），并在 `window-bridge.ts` 对插值脚本中的 `<` 做 `\u003c` 转义（C2）；
  - 明确 HTML 沙箱内 `orphaned` vs 滚出视口判定、祖先 `overflow` 容器裁剪、`annotate-mode` 期间禁用外链 hotspot 拦截、SVG `classList`/纯 JS `cssEscape` 安全兜底，以及 `activateDocument()` 后自动重放模式/标记/跟踪状态（C3）；
  - 明确草稿态临时高亮（`__active-draft__`）以解决 `<textarea>` 聚焦清空选区后失去活锚的问题，以及离屏收起边缘胶囊不触发外部点击关闭、iframe 局部坐标转宿主视口坐标（C4）；
  - 明确 `usePinchZoom` 的 `"fit"` 实测起始倍率、WebKit 累计 `e.scale` 换算、焦点锚定滚动与 `Math.round` 显示，PDF 缩放期间 CSS 轻缩放+防抖重绘，以及图片跳转的精确 `scrollTo` 公式与 `onLoad` 延迟重试（C5）；
  - 明确 `scripts/contract-inventory/window-bridge.ts` AST 扫描约束并消除 Milestone `M2`/`M3` 文件并行冲突（C6）；
  - 收紧 `css_selector <= 600` + 客户端 UTF-8 字节预算守卫、外层 `.superRefine()`、保留 `prefix`/`suffix` 边界空格、补齐 `attachment-annotations.ts` 全部助手函数、Markdown KaTeX `.katex-mathml` 排除与 `useLayoutEffect` 清理、修正 Desktop 本地 HTML 范围声明、拆分独立 `<= 400` 行测试文件并修正 delta-spec 条款引用（W1–W5, N1–N3）。

## 现状分析

### 涉及范围

- **共享契约与客户端代码生成（`packages/product-contracts` + `scripts/generate-client-contracts.ts`）**：
  - `packages/product-contracts/src/chat.ts`：
    - `AttachmentAnnotationAnchor` 封闭联合由 7 类扩展至 8 类：保留 `html-region` 兼容历史已发批注；新增 `html-dom`（`target_kind: 'element' | 'text'`、W3C 风格 `css_selector?` / `quote?` / `prefix?` / `suffix?` / `text_start?` / `text_end?` / `label?`）；
    - 为 `md-section` 与 `pdf-page` 增量补充可选 W3C 上下文字段（`prefix?`、`suffix?`、`text_start?`、`text_end?`），完全向后兼容历史批注；
    - 更新 `formatAttachmentAnnotationAnchorLabel` 以清晰格式化 `html-dom`（优先可读 `label` 或截断 `quote`，避免向模型或用户展示冗长原始 CSS 路径）；
    - 新增 `projectAttachmentAnnotationAnchorForAgent(anchor)` 与 `projectAttachmentAnnotationForAgent(ref)` 投影助手（与既有 `projectChatReplyContext` 同层同风格），剥离仅供前端重锚的 `css_selector`、`prefix`、`suffix`、`text_start`、`text_end`，确保结构化 JSON 工具输出中同样零冗余、零不可信选择器注入。
  - `packages/product-contracts/src/im-chat-http.ts`：
    - 同步更新 `attachmentAnnotationAnchor` Zod `z.discriminatedUnion('kind', [...])`（新增 `html-dom` 分支及 `md-section`/`pdf-page` 可选上下文/位置字段），并将跨字段组合约束（`html-dom` 至少包含 `css_selector` 或 `quote`；`text_start` 与 `text_end` 必须成对出现且 `text_end >= text_start`）挂在外层 `.superRefine(...)` 上（遵循 Zod v4 约束），驱动 `chatHttp`、`chatRelayHttp` 与 `NativeHTTPValidation.js` 自动同步。
  - `packages/product-contracts/src/window-bridge.ts`：
    - 扩展 `htmlPreviewHostMessage`（新增 `annotate-mode`、`annotate-show`、`annotate-focus`、`annotate-track`、`annotate-clear-selection`，移除不再使用的 `describe-region`）与 `htmlPreviewFrameMessage`（新增 `annotate-selected`、`annotate-unselected`、`annotate-cancelled`、`annotate-anchored`、`annotate-activated`、`annotate-tracked`，移除 `region-described`），与 `scripts/contract-inventory/window-bridge.ts` 严格 1:1 对齐；
    - 扩展 `htmlPreviewBridgeScript(frame?)` 沙箱注入脚本：所有脚本内插字面量统一将 `<` 转义为 `\u003c` 防止闭合 `</script>`；在脚本头部立即捕获原生 DOM 原型方法并挂载至闭包内；在 `sandbox="allow-scripts"` 内延迟到 `document.documentElement` 就绪后创建 closed ShadowRoot 批注图层，实现元素悬停/点选、浏览态划词、W3C 选择器生成与多级重定位（`find()`）、祖先 `overflow` 容器裁剪与真实 `orphaned` 判定、捕获期 `scroll` + `resize` + `MutationObserver` 自动重绘与重锚，以及 `requestAnimationFrame` 节流的位置跟踪回报。
  - 运行 `npx tsx scripts/generate-client-contracts.ts` 同步生成 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`，确保 `pnpm run check:client-contracts` 与 `pnpm run inventory:contracts` 通过。
- **IM 中心服务端（`apps/im-server/src/`）**：
  - `messaging.ts`（`normalizeAnnotationAnchor`）：新增 `html-dom` 白名单重建与严格边界校验（至少包含 `css_selector` 或 `quote` 之一、`css_selector <= 600`、`quote <= 400`、`prefix/suffix <= 64`、`label <= 120`、`text_start`/`text_end` 成对非负整数且 `start <= end <= 50_000_000`）；对 `prefix`/`suffix` 仅清洗控制/零宽/双向字符（`[\x00-\x1f\x7f\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]`）并**保留首尾空格**以维系词边界消歧语义；为 `md-section` 与 `pdf-page` 补充可选 `prefix/suffix/text_start/text_end` 规范化；保持 `html-region` 校验兼容存量数据，维持 `MAX_ANNOTATION_JSON_BYTES = 4096` 与既有话题归属、幂等指纹（`message-attempts.ts`）和外部会话拒写规则不变。
  - `annotation-text.ts`：扩展 `extractAnnotationSearchText` 在 `anchor.quote` 为空时对 `html-dom` 回退检索 `anchor.label`，使纯元素批注可被全文检索与摘要覆盖。
  - `html-preview-bridge.ts`（`createHtmlPreviewBridgeTransform`）：升级服务端流式注入位置策略——在 `HEAD_SCAN_LIMIT_BYTES` 内若发现 `<meta http-equiv="Content-Security-Policy">` 仍插入其前；否则插入在最早安全头部位置（首个 `<script>` 之前，或 `<head>` / `<html>` / `<!doctype ...>` 标签之后；若无任何头标签则插入流首），保证桥接脚本先于文档内不可信 `<script>` 执行、可靠缓存原生 DOM 原型，同时跳过 UTF-16 BOM。
  - `work.ts`（`read_messages`）：对返回的 `attachment_annotation` 与 `attachment_annotations[]` 应用 `projectAttachmentAnnotationForAgent`，不向模型暴露原始 `css_selector`、`prefix`、`suffix`、`text_start`、`text_end`。
- **助手上下文与路由（`packages/personal-assistant/src/`）**：
  - `inbox.ts`（L1236–1237）与 `tool-references.ts`（L520–544）：对 `attachment_annotation` 与 `attachment_annotations[]` 应用 `projectAttachmentAnnotationForAgent`（与既有 `projectChatReplyContext` 并列），剥离前端重锚字段并保持 `attachment_message_id` / `attachment_id` 短 ID 压缩不变。
  - 复用 `@nano/product-contracts` 的 `formatAttachmentAnnotationAnchorLabel` / `formatAttachmentAnnotationForAgent` / `formatAttachmentAnnotationsBatchForAgent`，不改动 `single-thread.ts`、`global-agent.ts` 核心流程与任何内置 Skills。
- **Web / Desktop 共享前端（`src/IM/frontend/src/features/chat/`）**：
  - `attachments/html-preview-bridge.ts` 与 `attachments/html-preview-frame.tsx`：
    - 移除 `html-preview-bridge.ts` 内部重复维护的 `buildInlineSrcDocBridgeScript`，改为直接调用 `@nano/product-contracts/window-bridge` 的 `htmlPreviewBridgeScript({ nonce, parentOrigin })`，实现 IM 附件（`html_url`）、本地拖拽字节流（`srcDoc`）与内联代码块（`/artifact-sandbox.html`）的单一脚本真源（注：`apps/desktop/src/host_server/html_preview.rs` 仅服务于无 `annotationTarget` 的本地工作区只读 HTML，保留其轻量化外链桥接、不做修改）；
    - 为满足 `scripts/contract-inventory/window-bridge.ts` 的 AST 静态盘点规则，`html-preview-bridge.ts` 对每条 Host→Frame 消息保留显式 `postMessage({ ..., type: "<literal>" }, ...)` 字面量调用，对每条 Frame→Host 消息保留显式 `payload.type === "<literal>"` 分支；
    - 在 `useHtmlPreviewBridge` 中缓存最新 `annotateMode`、`marks`、`activeId`、`trackTarget` ref，并在每次 `activateDocument()`（含首次 load 与 `Source` ↔ `Preview` 切换）后自动重放；
    - `HtmlPreviewFrame` 在元素点选模式（`annotateMode.elements === true`）开启时对 `.chat-file-preview-html-hotspots` 设置 `pointer-events: none` / 隐藏，避免外链热点劫持点击事件。
  - `artifacts/text-anchor-matching.ts`（新增纯 DOM 共享模块）：实现扁平化文本索引（跳过 `.katex-mathml`、`svg`、`script`、`style`、`noscript`、`button`，跨行内标签与 PDF `<span>`、块级元素插虚空隔）、W3C `TextQuoteSelector` 上下文采集（`quote` + `prefix` + `suffix` + `text_start` + `text_end`，保留边界空格）、多级打分重定位（位置快路径 → 上下文打分 → 折叠空白匹配）以及按单个 `Text` 节点逆序分段包裹 `<mark data-artifact-highlight-id="...">` 与可靠解包清理（彻底消除跨标签 `surroundContents` 失败与 React 协调冲突）。
  - `artifacts/use-pinch-zoom.ts`（新增共享缩放 Hook）：双轨处理 Chromium/Windows `wheel (ctrlKey || metaKey)` 连续指数缩放与 WebKit/Safari/macOS `WKWebView` `gesturestart` / `gesturechange` / `gestureend` 连续累计倍率缩放（`clamp(startZoom * e.scale, min, max)`），手势期间抑制 `wheel` 防双触并附安全超时，阻止整页缩放，并在 layout commit 后通过 `useLayoutEffect` 保持指针/手势中心视口滚动锚点稳定。
  - `artifacts/attachment-annotations.ts`、`artifacts/attachment-annotations-panel.tsx`、`artifacts/artifact-content-view.tsx`、`artifacts/image-artifact-view.tsx`、`artifacts/pdf-artifact-view.tsx`、`artifacts/artifact-panel.css`：
    - 移除 `HtmlRegionOverlay` 拖框捕获与玻璃壳常驻虚线框（删除 `html-region-overlay.tsx` 并更新空态/工具栏提示文案与旧单测），HTML 工具栏切换为「点选元素批注」，浏览态划选 HTML 文字自动浮出「批注」胶囊；右侧批注列表显示 `orphaned`（当前视图未匹配）轻提示；历史 `html-region` 列表可读、点击跳转按 `quote` 调 `focusAnnotation` 尝试定位并在未命中时给出明确提示；
    - `attachment-annotations.ts` 完整实现 `html-dom` 映射并升级 `serializeAnnotationAnchorKey` / `anchorsOverlapSpot` 纳入上下文/偏移字段以支持同文档重复短语并存；
    - Markdown（`useLayoutEffect` 安全应用/清理）与 PDF（含懒加载页 `> 2` 先滚页再等 `textLayerSeq` 完成高亮跳转）接入 `text-anchor-matching.ts`，Markdown 跳转优先滚动并闪烁至具体 `<mark>` 高亮句，未命中时回退章节标题；
    - 将当前未提交的 `draftAnchor` 以临时高亮 ID `__active-draft__` 纳入 Markdown/PDF/HTML/Image 渲染与跟踪链路，解决 `<textarea>` 聚焦清空选区后无法跟随滚动的问题；`AttachmentAnnotationsPanel` 接入实时锚点跟踪器（含 iframe 局部坐标向宿主视口坐标换算与 `boundaryRef` 裁剪），离屏时隐藏只读查看卡与空白输入卡，将含未提交草稿的输入卡收起为面板顶/底边缘可点击恢复胶囊（且边缘胶囊豁免文档级外部点击关闭）；
    - `ImageArtifactView` 接入 `usePinchZoom`（从 `"fit"` 实测当前渲染占宽比作为 `startZoom` 防 5× 跳变，UI 显示 `Math.round(zoom)%`）与跳转自动平滑滚动居中目标图钉/选框（含图片尚未加载时的 `onLoad` 延迟重试）；`PdfArtifactView` 接入 `usePinchZoom`（缩放手势期间使用轻量化 CSS 视觉倍率预览，松手或停止约 140ms 后再防抖重绘 PDF.js canvas 与 TextLayer，避免 60Hz 闪烁与高亮丢失）。

### 既有约束

- 严格遵守 [SPEC.md](../../../../SPEC.md) 分层边界：`apps/im-server`、`src/IM/frontend`、`packages/personal-assistant` 仅通过 `@nano/product-contracts` 共享契约；不修改 DSH 运行时。
- **HTML 沙箱安全红线**：`<iframe sandbox="allow-scripts" referrerPolicy="no-referrer">`（严禁添加 `allow-same-origin`、`allow-top-navigation`、`allow-forms`、`allow-popups`）与既有纵深 CSP（`default-src 'none'`, `connect-src 'none'` 等）保持零放宽；桥接脚本在流头部先于文档脚本注入并缓存原生 DOM 原型；所有来自 iframe 的 `postMessage` 均经 `event.source === frameWindow`、`nonce`、`documentEpoch` 校验，坐标一律裁切到当前 iframe 视口尺寸，文本清洗不可见字符，仅作 UI 提示、绝不充当权限或触发自动发送。
- 所有新增与修改测试文件控制在 400 行软上限内（`tests/contract/test_test_naming_and_size_contract.py`）；public API 使用 Google 风格 docstring。
- 零数据库 DDL 迁移：继续复用 `messages.attachment_annotation_json TEXT` 存储。

### 可复用能力

- 复用 `packages/product-contracts/src/window-bridge.ts` 既有 `nanoHtmlPreviewBridge` 协议通道（`nonce` + `documentEpoch` 握手及 `scripts/contract-inventory/window-bridge.ts` 自动契约盘点）。
- 复用 `packages/product-contracts/src/chat.ts` 既有 `projectChatReplyContext` 模型投影模式。
- 复用 `feat-1011` 既有批注发送/原子批量提交（`attachment_annotations[]`）、`localStorage` 账号隔离草稿队列、宿主话题自动寻址、以及话题 `re: 文件名 · 锚点` 双向回跳骨架。

## 架构总览

```mermaid
flowchart LR
  subgraph Iframe["Sandboxed HTML iframe (sandbox='allow-scripts', opaque origin)"]
    Shadow["Closed ShadowRoot Layer<br/>(highlights, badges, element hover, clip rect)"]
    DomEngine["W3C Selector Engine<br/>(CssSelector + TextQuote + TextPosition)<br/>+ capture scroll / resize / MutationObserver"]
    DomEngine --> Shadow
  end

  subgraph Web["Web / Desktop WebView (src/IM/frontend)"]
    Bridge["useHtmlPreviewBridge<br/>(nonce + epoch + replay + rect clamping)"]
    TextMatch["text-anchor-matching.ts<br/>(Markdown & PDF W3C prefix/suffix + multi-node mark)"]
    Pinch["usePinchZoom<br/>(wheel+ctrlKey & WebKit gesture*)"]
    Panel["AttachmentAnnotationsPanel<br/>(__active-draft__ live tracking + offscreen edge pill)"]
    ImgPdf["ImageArtifactView & PdfArtifactView<br/>(pinch zoom + debounced PDF redraw + image jump scroll)"]
  end

  Bridge <-->|"postMessage (nanoHtmlPreviewBridge)"| DomEngine
  Bridge --> Panel
  TextMatch --> Panel
  Pinch --> ImgPdf
  Panel -->|"POST /messages (html-dom / md-section / pdf-page)"| IM["apps/im-server<br/>(messaging.ts normalize + early head bridge)"]
  IM -->|"projectAttachmentAnnotationForAgent"| PA["packages/personal-assistant<br/>(inbox.ts / tool-references.ts / work.ts)"]
```

## 关键决策

1. **新增独立 `html-dom` 锚点类型，而非破坏性覆写 `html-region`**
   - 理由：生产及历史会话 SQLite 库中已存有旧 `html-region` 消息；新增封闭 `html-dom` 类型保证 100% 向前/向后兼容，老消息零迁移可读，新 HTML 批注统一生成 `html-dom`，彻底与旧视口坐标脱钩。
   - 拒绝备选：在 `html-region` 里塞可选 `css_selector` 混用两套坐标语义。
   - 风险：旧客户端容忍未知 `kind`；已核实 iOS 客户端 `ChatAttachmentAnnotationBatchItem` 使用 `anchor: JSONValue?` 且只读 `anchor?["quote"]`，零破坏。

2. **在既有 `sandbox="allow-scripts"` iframe 内部用 closed ShadowRoot 绘制 HTML 批注标记，服务端提前到头部注入，宿主掌握浮卡与状态**
   - 理由：参考 Raft `@botiverse/porthole/dist/shell/annotate.js`，标记画在文档内部封闭图层、监听捕获期 `scroll` + `resize` + `MutationObserver`，配合祖先 `overflow` 容器裁剪做到零漂移跟随与真实 `orphaned` 判定；服务端在首个 `<script>` 之前提前注入桥接脚本，确保原生原型捕获真正先于不可信页面脚本执行；浮卡、草稿与写权限仍完全掌握在宿主父页。
   - 拒绝备选：在父页透明覆盖层按 `postMessage` 批量画所有常驻框（高速滚动存在跨帧滞后抖动，且无法贴合内层 `overflow: auto` 容器裁剪）。
   - 风险：页面内脚本可能频繁改 DOM；通过 `MutationObserver` 120ms 防抖、`MAX_MARKS = 200`、单帧 rAF 合并与宿主坐标裁切控制。

3. **HTML 批注采用方案 A（仅保留浏览态划词 + 批注态点选元素，不保留旧拖框）**
   - 理由：已由 J 确认方案 A，对齐 Raft 新版 Artifacts，避免双模式心智负担并根除任何脱离 DOM 的静态框；`<canvas>` / `<svg>` / 卡片容器均可作为元素整体点选。

4. **Markdown / PDF 共用纯 DOM `text-anchor-matching.ts`，不将 Markdown / PDF 改造成 iframe**
   - 理由：保留现有 `MarkdownArtifactView`（`TaskGraphLink`、KaTeX、主题同步）与 `PdfArtifactView`（`pdfjs-dist` 同源 Worker）深度集成能力；通过跳过 `.katex-mathml`、按单个 `Text` 节点逆序分段包裹 `<mark>` 与 `useLayoutEffect` 对称清理，实现安全稳定的跨标签高亮与重复词消歧。

5. **悬浮输入/查看卡采用自研轻量实时锚点跟踪 + 草稿态临时高亮（`__active-draft__`）**
   - 理由：避免引入额外三方依赖，同时统一跟踪普通 DOM 锚点（含 `<textarea>` 聚焦后仍存活的 `__active-draft__` `<mark>`）与跨 iframe 的 `annotate-tracked` 回报，实现滚动跟随、只读/空卡离屏隐藏与有草稿边缘恢复胶囊。

6. **图片 / SVG 与 PDF 共享 `usePinchZoom` 双轨手势监听，PDF 缩放防抖重绘，并补齐 macOS 真机 `WKWebView` 核验**
   - 理由：双轨监听覆盖 Chromium/Windows `wheel (ctrlKey || metaKey)` 与 WebKit/macOS `WKWebView` `gesturestart`/`gesturechange`/`gestureend`；PDF 缩放手势期间用 CSS 视觉缩放避免 60Hz canvas/TextLayer 重建闪烁；`"fit"` 起始倍率按实际渲染宽度比换算避免跳变；提前约时间做 macOS 真机窗口实测。

## 接口与数据流

### 1. 共享契约与 Agent 投影（`packages/product-contracts`）

- `packages/product-contracts/src/chat.ts` & `im-chat-http.ts`：
  - 新增常量：`MAX_ANNOTATION_CONTEXT_LENGTH = 64`、`MAX_ANNOTATION_SELECTOR_LENGTH = 600`、`MAX_ANNOTATION_LABEL_LENGTH = 120`、`MAX_ANNOTATION_TEXT_OFFSET = 50_000_000`。
  - `AttachmentAnnotationAnchor` 新增 `html-dom` 分支（Zod + TS）：
    - `kind: 'html-dom'`
    - `target_kind: 'element' | 'text'`
    - `css_selector?: string`（`<= 600`）
    - `quote?: string`（`<= 400`）
    - `prefix?: string`（`<= 64`，保留边界空格）
    - `suffix?: string`（`<= 64`，保留边界空格）
    - `text_start?: number`（非负整数 `<= 50_000_000`）
    - `text_end?: number`（非负整数 `>= text_start`, `<= 50_000_000`）
    - `label?: string`（`<= 120`）
  - `md-section` 与 `pdf-page` 增加可选 `prefix?: string`、`suffix?: string`、`text_start?: number`、`text_end?: number`。
  - 外层 `attachmentAnnotationAnchor`（`z.discriminatedUnion('kind', [...]).superRefine(...)`）强制：
    - `html-dom` 至少包含非空 `css_selector` 或 `quote` 之一；
    - 凡出现 `text_start` 或 `text_end` 时必须成对提供且 `text_end >= text_start`。
  - 客户端提交前 UTF-8 字节预算守卫：序列化 `AttachmentAnnotationRef` 若超出 `MAX_ANNOTATION_JSON_BYTES (4096)`，优先按序裁剪 `prefix`/`suffix` → `css_selector` → `quote`（保证 `html-dom` 至少保留其一），杜绝大段 CJK 触发 HTTP 422。
  - `formatAttachmentAnnotationAnchorLabel(anchor)`：
    - `html-dom`：优先紧凑截断 `label`（`<= 48` 字），否则截断 `quote`（`<= 48` 字），否则按 `target_kind` 返回 `HTML element` / `HTML text`。
  - `projectAttachmentAnnotationAnchorForAgent(anchor)` / `projectAttachmentAnnotationForAgent(ref)`：
    - `html-dom` 仅投影 `{ kind, target_kind, label?, quote? }`（剥离 `css_selector`、`prefix`、`suffix`、`text_start`、`text_end`）；
    - `md-section` 仅投影 `{ kind, heading_id, heading_title, quote? }`；
    - `pdf-page` 仅投影 `{ kind, page, quote? }`；
    - 其余锚点原样透传。

### 2. HTML 预览桥接协议与沙箱算法（`packages/product-contracts/src/window-bridge.ts`）

- Host → Frame（`htmlPreviewHostMessage`，在 `html-preview-bridge.ts` 中均以显式 `postMessage({ ..., type: "<literal>" }, ...)` 发送以通过 `inventory:contracts`）：
  - `activate`: `{ documentEpoch }`
  - `annotate-mode`: `{ documentEpoch, elements: boolean, text: boolean }`
  - `annotate-show`: `{ documentEpoch, marks: Array<{ id, index, variant: 'posted' | 'draft', target_kind: 'element' | 'text', css_selector?, quote?, prefix?, suffix?, text_start?, text_end?, label? }>, activeId?: string | null }`（最多 200 条；包含草稿态临时项 `id: '__active-draft__'`）
  - `annotate-focus`: `{ documentEpoch, id?: string, target_kind?: 'element' | 'text', quote?: string, prefix?: string, suffix?: string, text_start?: number, text_end?: number, css_selector?: string }`
  - `annotate-track`: `{ documentEpoch, id: string | null, selection?: boolean }`
  - `annotate-clear-selection`: `{ documentEpoch }`
- Frame → Host（`htmlPreviewFrameMessage`，在 `html-preview-bridge.ts` 中均以显式 `payload.type === "<literal>"` 分发）：
  - `links`: `{ documentEpoch, links }`
  - `annotate-selected`: `{ documentEpoch, target_kind: 'element' | 'text', css_selector?, quote?, prefix?, suffix?, text_start?, text_end?, label?, rect: HtmlPreviewRect, inView: boolean }`
  - `annotate-unselected`: `{ documentEpoch }`
  - `annotate-cancelled`: `{ documentEpoch }`
  - `annotate-anchored`: `{ documentEpoch, results: Array<{ id: string, state: 'attached' | 'orphaned', rect?: HtmlPreviewRect, inView?: boolean }> }`
  - `annotate-activated`: `{ documentEpoch, id: string, rect: HtmlPreviewRect }`
  - `annotate-tracked`: `{ documentEpoch, id?: string, selection?: boolean, state: 'attached' | 'orphaned', rect?: HtmlPreviewRect, inView: boolean }`
- 沙箱内关键不变量：
  1. **早期注入与原型缓存**：`apps/im-server/src/html-preview-bridge.ts` 在首个 `<script>` 之前插入脚本（或 `<meta http-equiv="Content-Security-Policy">` 之前）；脚本最前即缓存原生 `Element.prototype.attachShadow`、`window.postMessage`、`MutationObserver`、`Range`、`NodeFilter`、`document.createTreeWalker`、`getComputedStyle` 等；脚本内插值全量执行 `<` → `\u003c` 转义。
  2. **真实 `orphaned` vs 滚出视口与内层滚动裁剪**：
     - 仅当目标缺失/脱离文档、`getClientRects().length === 0`，或元素/任一祖先存在 `display: none`、`visibility: hidden`、`opacity: 0`、`content-visibility: hidden` 时判为 `orphaned`（切 Tab 隐藏内容准确判 `orphaned`、隐藏图层标记并在右侧列表提示「当前视图未匹配」）；
     - 否则判为 `attached`：计算可视裁剪框 `clipRect`（将 `[0, 0, innerWidth, innerHeight]` 与每个 `overflow`/`overflowX`/`overflowY` 属于 `hidden|clip|scroll|auto` 的祖先元素 `getBoundingClientRect()` 依次求交），高亮块与编号徽标在 closed ShadowRoot 内按 `clipRect` 裁切绘制（避免越过 `.scroller` 压盖顶部固定 Tab 栏），并上报 `inView = intersectionArea(targetRect, clipRect) > 0`。
  3. **SVG 与选择器安全**：生成 `css_selector` 使用 `el.localName`、`el.classList`（绝不直接对 SVG `el.className` 调 `.split()`）、缓存的 `CSS.escape` 附纯 JS 兜底转义，并排除 closed ShadowRoot 宿主元素自身。
  4. **状态重放与外链热点避让**：`useHtmlPreviewBridge` 缓存最新 `annotateMode`、`marks`、`activeId`、`trackTarget`，每次 `activateDocument()` 后立即重放；当 `annotateMode.elements === true` 时对 `.chat-file-preview-html-hotspots` 关闭指针事件，避免点击 `<a>` 元素时直接打开外链。
  5. **坐标换算**：宿主将来自 iframe 的局部 `HtmlPreviewRect` 通过 `iframeEl.getBoundingClientRect()` 换算为宿主视口 `AnchorScreenRect`（`left = iframeRect.left + rect.x`, `top = iframeRect.top + rect.y`），先经 iframe 视口边界裁切再交给浮卡定位器。

### 3. 全格式辅助函数、浮卡实时跟踪与缩放数学

- **`attachment-annotations.ts` 完整映射**：
  - `serializeAnnotationAnchorKey`：`html-dom` 按 `target_kind + css_selector + quote + text_start + text_end + prefix + suffix` 编码；`md-section` 与 `pdf-page` 纳入 `text_start`/`text_end`/`prefix`/`suffix`，确保同段/同页重复短语草稿互不覆盖。
  - `anchorsOverlapSpot`：`md-section` 优先比对偏移/上下文再比对 `quote`；`pdf-page` 区分整页批注（无 `quote`）与划词批注（有 `quote` + 上下文/偏移），不再将同页所有划词批注混为同一热点；`html-dom` 按 `target_kind + css_selector + quote + 偏移/上下文` 精确判重。
  - 同步补全 `formatAnchorBadgeLabel`、`anchorQuoteText`、`anchorSortKey` 对 `html-dom` 的完整分支。
- **浮卡实时跟踪与离屏恢复（`AttachmentAnnotationsPanel` + `ArtifactContentView`）**：
  - 每次创建/编辑草稿时，将该未提交 `draftAnchor` 以临时项 `id: '__active-draft__'` 同步注入 Markdown/PDF `<mark>` 与 HTML `annotate-show` / `annotate-track`，即使 `<textarea>` 聚焦清空了 `window.getSelection()` 仍具备稳定的活锚。
  - 滚动导致 `inView === false` 时**不销毁** `draftAnchor` / `inspectTarget` 状态：只读查看卡与空白输入卡隐藏（滚回可视区自动恢复原位）；含非空文本的输入卡收起为贴附在预览区顶部或底部边缘的可点击恢复胶囊（根据目标在视口上方还是下方决定），点击胶囊自动滚动回目标锚点（HTML 调 `annotate-focus`，MD/PDF 滚到 `__active-draft__` `<mark>`，图片调平滑居中滚动）并重新展开聚焦 `<textarea>`；边缘胶囊挂载于面板内并豁免文档级 `pointerdown` 外部点击关闭逻辑。
- **图片跳转居中与双轨捏合缩放（`usePinchZoom`、`ImageArtifactView`、`PdfArtifactView`）**：
  - **图片跳转公式**：在 `.artifact-image-stage` 内按实际几何计算 `targetLeft = (frameRect.left - stageRect.left) + stage.scrollLeft + (anchor.x + anchor.w / 2) * frameRect.width - stage.clientWidth / 2`（纵轴同理），经 `[0, maxScroll]` 夹紧后 `scrollTo({ left, top, behavior: 'smooth' })`；若从话题 `re:` 徽标跳转时图片尚未 `complete`，暂存目标并在 `img.onLoad` 后执行一次居中滚动。
  - **`usePinchZoom` 契约**：
    - `gesturestart` 时将当前缩放快照为 `startZoom`（若图片处于 `"fit"`，实时以 `(frame.offsetWidth / stageInnerWidth) * 100` 计算初始数值倍率，彻底消除竖图初次捏合 5× 跳变）；
    - `gesturechange` 始终按 `clamp(startZoom * e.scale, min, max)` 计算（`e.scale` 为相对 `gesturestart` 的累计倍率）；手势激活期间抑制伴随 `wheel` 事件（附 600ms 安全解锁超时防 `gestureend` 丢失）；
    - `wheel (ctrlKey || metaKey)` 使用限幅连续指数缩放 `clamp(zoom * Math.exp(-clampedDeltaY * sensitivity), min, max)` 并 `preventDefault()`（`{ passive: false }`）；
    - 在 `useLayoutEffect` 中基于指针/手势焦点的相对比例修正 `scrollLeft`/`scrollTop`，所有 UI 百分比读数统一格式化为 `${Math.round(zoom)}%`。
  - **PDF 防抖重绘与懒加载页跳转**：`PdfArtifactView` 捏合/滚轮连续缩放期间先对页面容器应用轻量化 CSS 视觉倍率（`--pdf-preview-scale`），待手势结束（`gestureend`）或滚轮静默 140ms 后再提交实际 `zoomPref` 触发 PDF.js canvas 与 `TextLayer` 重绘；跳转至尚未渲染的懒加载页（`page > 2`）时先滚动 `[data-pdf-page="N"]` 进入视口，待该页 `textLayerSeq` 完成后再滚到并闪烁具体 `<mark>`。

### 4. Agent Context 影响说明

- **Consumer**：Single-Thread 主 Agent（`single-thread.ts`）、Global Inbox（`inbox.ts`）、PA 观察通道与工具引用投影（`tool-references.ts`、`global-agent.ts`）以及 `read_messages`（`apps/im-server/src/work.ts`）。
- **Context Lifecycle**：仅在消息携带 `attachment_annotation` / `attachment_annotations` 时参与格式化与结构化投影；普通消息零额外 token。不改动任何 Agent 工具名、参数或内置 Skills（`packages/personal-assistant/assets/skills/` 无需改动）。
- **Before / After**：
  - *Before*：HTML 批注向模型呈现 `[Attachment annotation on \`prototype.html\` · Region (206, 248, 425×226) (attachment_id=a_xxx)]`；结构化 `inbox.read` / `read_messages` 透传完整 `anchor` 对象。
  - *After*：文本提示词头呈现 `[Attachment annotation on \`prototype.html\` · div.bubble 本周上线清单… (attachment_id=a_xxx)]` + 引用摘录；结构化 `inbox.read`、`read_messages` 与 `ToolReferences` 统一经 `projectAttachmentAnnotationForAgent` 剥离 `css_selector`、`prefix`、`suffix`、`text_start`、`text_end`，零 token 膨胀且隔离不可信 HTML 属性注入。
- **Validation**：新增独立测试核实 `formatAttachmentAnnotationAnchorLabel`、`projectAttachmentAnnotationForAgent`、`inbox.read`、`read_messages` 与 `ToolReferences` 输出中绝不包含 `css_selector`/`prefix`/`suffix`/`text_start`/`text_end`，并由独立 `agent-context-review` 核验。

## 五端对齐矩阵

| 平台 | 处置方式 | 同步范围与验证投影 |
|---|---|---|
| `Web` | `native-sync` | `packages/product-contracts`、`apps/im-server` 与 `src/IM/frontend/src/features/chat/` 实现 HTML 沙箱 DOM/W3C 锚定与滚动跟随、Markdown/PDF 上下文匹配、全格式浮卡跟随/边缘收起、图片跳转自动滚动及图片/PDF 双轨捏合缩放；通过 Vitest 单测与隔离 Chromium E2E 验证。 |
| `Desktop (macOS)` | `shared` | 主窗口 WKWebView 共享 `src/IM/frontend` 构建产物，无 `apps/desktop/` 原生代码变更（若真机核验发现需原生适配则升级本行并补测试）；涉及 macOS 触控板双指捏合手势的真机窗口验收将在提前与用户约定的时间窗口内实测并记入桌面原生验收表。 |
| `Desktop (Windows)` | `shared` | 主窗口 WebView2 共享 `src/IM/frontend` 构建产物，继承全部批注锚定、浮卡跟随与 `wheel + ctrlKey` 缩放能力；由共享前端单测与构建覆盖。 |
| `iOS` | `platform-exempt` | 右侧并行 Artifact 面板、附件锚点批注及桌面触控板捏合均为桌面/Web 专属工作台能力；iOS `ChatAttachmentAnnotationBatchItem` 已按 `anchor: JSONValue?` 兼容新锚点并自动同步 `GeneratedContracts.swift` / `NativeHTTPValidation.js`，不改动 Swift 业务源码（`people/Web`、`people/iOS` 保留复核将在 `review.md` 填报）。 |
| `Node (macOS / Windows / Linux)` | `shared` | 模型上下文格式化与投影位于共享包 `@nano/product-contracts` 与 `packages/personal-assistant`，跨三系统统一生效、无 `apps/node/` 平台分支代码，由 PA 单测覆盖。 |

> 备注（关键场景复核）：因本次触及 `packages/product-contracts/src/im-chat-http.ts`，`scripts/check_platform_parity.py` 会提示复核 `people` 关键场景；本改动不涉及联系人目录与个人主页，收尾 `review.md` 按规范填报 `people/Web` 与 `people/iOS` 为 `retained` 并附对应回归测试路径。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1（代码 + 契约 + Agent Context 独立审查） | `html-dom` 及 `md-section`/`pdf-page` 扩展契约校验与向后兼容、HTML 早期头部注入与沙箱安全红线、`window-bridge` 契约盘点、`projectAttachmentAnnotationForAgent` 零泄露、历史 `html-region` 降级兼容、`text-anchor-matching.ts` 排除 `.katex-mathml` 与安全拆包裹、浮卡 `__active-draft__` 跟踪与边缘收起、`usePinchZoom` 防跳变与 PDF 防抖重绘，以及最终 delta-spec 对齐 | `change-code-review` + `agent-context-review`（合并派发，M4 完成后） | 审阅 `origin/develop..HEAD` 完整 diff；核实 `pnpm run check:client-contracts`、`pnpm run inventory:contracts`、`docs_check.py`、`check_platform_parity.py`、400 行测试门禁、IM/PA/前端全量相关单测及构建产物 |
| 编组 2（前端体验 + 真实产品旅程独立审查） | 多 Tab + 双层滚动交互 HTML（以 `prototype.html` 同构样本）划词与点选元素批注在整页滚、内层滚、调宽、切 Tab、重开后的跟随与失锚隐藏；Markdown 重复词/跨格式精确高亮与回跳；PDF 跨行高亮与捏合；全格式浮卡随滚动跟随与有草稿收起边缘标；图片放大跳转居中滚动与 `wheel+ctrlKey` / `gesturechange` 缩放 | `frontend-experience-review` + `product-journey-review`（合并派发，共享隔离 E2E 活栈） | 在隔离 worktree E2E 实栈（`./scripts/e2e-up.sh`）使用真实 Chromium 验证全场景并目视检查截图与录屏；macOS 真机桌面 `WKWebView` 双指捏合验收在约好时间后另行实测并如实记录于桌面原生验收表 |

**关键旅程录屏**：适用。在最终受审版本的隔离 E2E 现场按 `journey-recording.md` 录制关键旅程原速（×1）H.264 MP4 与关键帧总览图，存档于 `~/.cache/nano-evidence/journeys/feat-1152/`：
1. `01-html-dom-anchoring-and-scroll.mp4`（多 Tab + 内层滚动 HTML：划词 + 元素点选批注、整页与内层滚动跟随、切 Tab 失锚隐藏与切回自动复现、以及历史 `html-region` 不常驻错位框）；
2. `02-md-pdf-popover-and-image-zoom.mp4`（Markdown 重复词与跨格式高亮直达、浮卡随滚动跟随与有草稿边缘收起、图片放大后点击批注自动滚到目标图钉与平滑缩放）。

## 契约层增量 (delta-spec)

- **`docs/specs/im/conversations-messages.md`** + **`docs/specs/im/spec.md`**（`MODIFIED` 既有 Requirement：`聊天附件支持复用原消息话题的七类结构化锚点批注、原子批量提交与消息局部摘录引用` → 更新为八类封闭锚点集合，同步更新 `docs/specs/im/spec.md` 摘要中的「七类」表述；`Conversations and Messages` 计数保持 `55` 不变）：
  - 新增 `html-dom` 锚点（`target_kind`、`css_selector`、`quote`、`prefix`、`suffix`、`text_start`、`text_end`、`label` 校验与防伪），保留 `html-region` 向后兼容历史批注；为 `md-section`、`pdf-page` 增加可选上下文与偏移字段（`prefix`/`suffix`/`text_start`/`text_end`）。
- **`docs/specs/im/web-chat-ux.md`**（`MODIFIED` 既有 Requirement：`Web 聊天与话题支持桌面划词浮窗局部引用与附件就地悬浮锚点批注` 与 `Web IM 聊天支持右侧并行 Artifact 工作台与多格式文件查看`；`Web Chat UX` 计数保持 `67` 不变）：
  - HTML 批注由「父页透明矩形拖框」更新为「沙箱内浏览态划词 + 批注态点选 DOM 元素、随整页/内层滚动及 DOM 变更跟随、祖先滚动容器裁剪、失锚时隐藏标记并在列表标注未匹配、历史 `html-region` 不常驻玻璃框」；
  - Markdown/PDF 批注支持前后文消歧与跨标签高亮、Markdown 跳转直达高亮句；
  - 悬浮输入卡/查看卡随滚动跟随、滚出视口隐藏或将含草稿输入卡收起至边缘标记；
  - 图片放大后跳转自动平滑滚动居中目标图钉，图片/SVG 与 PDF 支持 Chromium `wheel+ctrlKey` 及 WebKit `gesturestart/gesturechange/gestureend` 双轨双指捏合连续缩放。
- **`docs/specs/gateway/routing-delivery.md`**（`MODIFIED` 既有 Requirement `自动正文和 send_message 能写进话题` 下的附件批注投递 Scenario；`Routing and Delivery` 计数保持 `27` 不变）：
  - 明确 `html-dom` 锚点向 Agent 投影紧凑可读元素/文本标签与引用摘录，且 `inbox.read` / `read_messages` / `ToolReferences` 统一剥离原始 `css_selector` 与 `prefix`/`suffix`/`text_start`/`text_end` 字段。

## 风险与回退

- **HTML 文档脚本对抗与性能**：恶意或重脚本 HTML 可能频繁触发 DOM 变动或试图篡改全局原型。应对：服务端在流头部首个 `<script>` 之前注入桥接脚本，脚本最前捕获原生 DOM 原型并对插值做 `\u003c` 转义；`MutationObserver` 重锚带 120ms 防抖与 `MAX_MARKS = 200` 上限；`scroll` 重绘使用单帧 `requestAnimationFrame` 合并；宿主独立裁切所有回传坐标。
- **macOS `WKWebView` 触控板手势差异**：Chromium 自动化只能模拟 `wheel+ctrlKey` 与合成 `GestureEvent`，无法 100% 等价真实 macOS 触控板在 Tauri `WKWebView` 中的系统事件投递。应对：前端完整实现双轨监听并写单测覆盖两种事件源，随后在提前与 J 约定的时间窗口内进行 macOS 桌面真机窗口实测，如发现 `WKWebView` 宿主侧拦截再做最小原生修正并如实记入桌面原生验收表。
- **回退方案**：新增 `html-dom` 类型及可选字段完全向后兼容，无数据库 DDL 变更；如需回退，直接回滚本 PR 即可无损恢复至 `origin/develop`。

## 一次性部署迁移

无。复用既有 `messages.attachment_annotation_json TEXT` 列，历史 `html-region` 与无上下文 `md-section`/`pdf-page` 记录无需数据迁移。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM Server + Gateway） | `cd /Users/czj/Repos/nano-multiagent/.worktrees/feat-1152-artifact-annotations-and-pinch-zoom && ./scripts/e2e-down.sh` | `cd /Users/czj/Repos/nano-multiagent/.worktrees/feat-1152-artifact-annotations-and-pinch-zoom && ./scripts/e2e-up.sh` | `source .e2e-ports.env && curl -fsS "$IM_URL/healthz"` |

**Review 驱动方式**：
1. 契约、文档与门禁核验：
   - `npm run typecheck`
   - `pnpm run check:client-contracts`
   - `pnpm run inventory:contracts`
   - `python3 scripts/docs_check.py`
   - `python3 scripts/check_platform_parity.py --base-ref origin/develop`
   - `GITHUB_BASE_REF=develop python3 -m pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py -q`
   - `npx vitest run apps/im-server/tests/quote-and-attachment-annotations.test.ts apps/im-server/tests/html-dom-annotations.test.ts apps/im-server/tests/attachment-annotations-batch.test.ts apps/im-server/tests/html-preview-bridge.test.ts packages/personal-assistant/tests/quote-and-attachment-annotations.test.ts`
   - `cd src/IM/frontend && npx vitest run --maxWorkers=4 && npm run build`
2. 真实隔离 E2E 旅程与录屏：
   - 启动隔离 E2E 栈后使用真实 Chromium 上传多 Tab + 内层滚动 HTML（复现 `prototype.html`）、重复短语+富文本 Markdown、多页折行 PDF 与大图样本，验证全场景并核对截图与录屏。

## Milestones

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| `M1` | 无 | `G1` | `packages/product-contracts/src/{chat,im-chat-http,window-bridge}.ts`、`apps/im-server/src/{messaging,annotation-text,html-preview-bridge,work}.ts`、`packages/personal-assistant/src/{inbox,tool-references}.ts`、生成产物与独立单测（`apps/im-server/tests/html-dom-annotations.test.ts`、`packages/personal-assistant/tests/html-dom-context-projection.test.ts`，均 `<= 400` 行） | `[worker]` `html-dom` 与 `md-section`/`pdf-page` 扩展契约、外层 `.superRefine()`、`projectAttachmentAnnotationForAgent` 接入、服务端早期头部注入与 `\u003c` 转义、客户端契约生成完成；`typecheck`、`check:client-contracts`、IM/PA 单测全绿。 |
| `M2` | `M1` | `G2` | `src/IM/frontend/src/features/chat/artifacts/{text-anchor-matching.ts,use-pinch-zoom.ts,image-artifact-view.tsx,pdf-artifact-view.tsx}` 及独立单测（`text-anchor-matching.test.ts`、`use-pinch-zoom.test.tsx`，均 `<= 400` 行） | `[worker]` 纯 DOM W3C 文本索引/消歧/多节点 `<mark>`（排除 `.katex-mathml`）、`usePinchZoom` 双轨手势（`"fit"` 换算、累计 `e.scale`、焦点稳定）、图片跳转居中滚动与 `onLoad` 延迟重试、PDF 缩放防抖重绘与懒加载页高亮跳转完成；新模块单测全绿。 |
| `M3` | `M1` | `G2` | `packages/product-contracts/src/window-bridge.ts`（沙箱 ShadowRoot W3C 引擎）、`src/IM/frontend/src/features/chat/attachments/{html-preview-bridge,html-preview-frame}.*` 及独立单测（`html-preview-dom-bridge.test.tsx`，`<= 400` 行） | `[worker]` HTML 沙箱内 closed ShadowRoot 图层、浏览态划词 + 批注态点选元素、SVG 选择器安全、祖先 `overflow` 裁剪与真实 `orphaned` 判定、`activateDocument()` 重放、外链 hotspot 避让完成；`inventory:contracts` 与桥接单测全绿。 |
| `M4` | `M2`, `M3` | `G3` | `src/IM/frontend/src/features/chat/artifacts/{attachment-annotations.ts,attachment-annotations-panel.tsx,artifact-content-view.tsx,artifact-panel.css}`、删除 `html-region-overlay.tsx`、更新 `attachment-annotations.test.tsx`、新增独立单测（`html-dom-annotations.test.tsx`、`popover-scroll-tracking.test.tsx`，均 `<= 400` 行）与 `docs/specs/` 增量同步 | `[worker]` 全格式集成完成：HTML 批注切换方案 A、历史 `html-region` 降级兼容、`__active-draft__` 实时浮卡跟踪与边缘恢复胶囊、Markdown `useLayoutEffect` 高亮直达；全量单测、400 行测试门禁、`docs_check.py`、`check_platform_parity.py` 与前端构建全绿。<br>`[reviewer]` 编组 1（代码+契约+Context）与编组 2（前端体验+真实隔离 E2E 旅程与录屏）独立审查全绿。 |
