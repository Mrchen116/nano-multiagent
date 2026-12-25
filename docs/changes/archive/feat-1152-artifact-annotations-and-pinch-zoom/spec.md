# feat-1152: 附件批注可靠锚定（HTML DOM/W3C 选择器、MD/PDF 上下文、浮卡跟随、图片跳转）与 Mac 触控板双指捏合缩放

## Relations

- Builds on: `docs/changes/archive/feat-1010-artifact-viewer/`（右侧并行 Artifact 工作台）、`docs/changes/archive/feat-1011-quote-and-attachment-annotations/`（七类附件锚点批注）

## 原始需求

> 侧边栏的这个html的批注，选一个区域之后，但是html本身是可以上下动的，很奇怪，这个能力参考的啥的，别人咋做的
> （附截图：`a_6f78de-image.png`；原交互原型：`a_cec86e-prototype.html`；原批注标在「主会话」标签的「禅 09:40 本周上线清单（含 iOS 回归）已整理完毕…」气泡，批注正文「没必要高亮。」，锚点为 `html-region`，`x=206 y=248 w=425 h=226 viewport_width=831 viewport_height=631` 且带原文摘录；重开原型回到默认「侧边话题」标签后，① 虚线框错位罩在另一段对话上。）

> raft是DOM锚定？

> 那就学习他们的吧。其他类型的东西有类似的问题吗

> ok

> （引用「补 Markdown/PDF 的前后文上下文匹配、悬浮卡随滚动跟随/收起，以及图片放大跳转滚到目标点」）这个是参考raft吗，我怕我们搞的又是自己瞎搞，我们要跟业界学习

> （引用「图片放大跳转自动滚到图钉属于对标 Figma 补我们已有图片批注的小体验缺口，跟前面三项不耦合，放后面顺手修就行，不必强绑。」）也做吧。另外，图片，我在mac上双指划开无法放大，很奇怪

> 现在就开unit。

## 澄清记录

- **已确认方向 1（HTML 批注彻底告别玻璃壳视口坐标，学习 Raft / Porthole 与业界标准）**
  - 用户原话：`那就学习他们的吧。` / `这个是参考raft吗，我怕我们搞的又是自己瞎搞，我们要跟业界学习` / `现在就开unit。`
  - Agent 解读：参考 Raft 新版 Workspace Artifacts（`@botiverse/porthole`）与 W3C Web Annotation / Vercel Comments 做法，HTML 批注改为沙箱内基于 DOM 与 W3C 选择器的内容锚定，随整页滚动、内层滚动容器及 DOM 变更真跟随；当前视图中找不到目标节点/文本（如切到其他 Tab 或元素隐藏）时自动隐藏页面标记、绝不回退为视口百分比硬罩其他内容。历史已发送的旧 `html-region` 批注在列表与话题 `re:` 徽章中继续可读，但不再在活网页上常驻玻璃壳虚线框。

- **已确认方向 2（同步补齐 Markdown/PDF 上下文匹配、全格式悬浮卡随滚动跟随/收起、图片放大跳转滚到图钉、Mac 触控板双指捏合缩放）**
  - 用户原话：`其他类型的东西有类似的问题吗` / `ok` / `也做吧。另外，图片，我在mac上双指划开无法放大，很奇怪` / `现在就开unit。`
  - Agent 解读：
    1. **Markdown / PDF 文本批注**：对齐 Raft 新版 Artifacts（Porthole 统一对 HTML/MD/PDF 使用 `TextQuoteSelector`）及 W3C / Hypothesis 标准，补齐前后文上下文（`prefix` / `suffix`）与跨行内标签/跨 `<span>` 定位，解决同文档/同页重复短语总标第一个匹配处及跨格式漏标问题，Markdown 跳转优先滚至具体高亮句。
    2. **全格式悬浮输入/查看卡随滚动跟随或收起**：对齐 Raft（`ArtifactSelectionComposer` / `ArtifactCommentBubble`）与 Floating UI 标准（`autoUpdate` + `hide`），打开评论查看卡或输入卡后滚动内容时，卡片跟随锚点移动；锚点滚出可视区时不再死悬原位遮挡正文（只读查看卡与空白输入卡隐藏，含未提交文字的输入卡收起到容器边缘标记防丢草稿，滚回或点击边缘标记可恢复）。
    3. **图片放大跳转自动滚到目标图钉**：对标 Figma 侧边栏点评论自动平移画布至图钉的标准体验，图片放大超出可视区后，点击批注列表或话题 `re:` 徽章自动平滑滚动使目标图钉/选框进入视口中心并高亮。
    4. **Mac 触控板双指捏合缩放（图片 / SVG 与 PDF）**：同时支持 Chromium/Windows 的 `wheel (ctrlKey/metaKey)` 与 WebKit/Safari/macOS `WKWebView` 的 `gesturestart` / `gesturechange` / `gestureend` 连续缩放（参考 Raft 图片查看器双轨监听），且需在 macOS 真机桌面窗口核实手势送达（真机前台实测须提前与用户约时间，不打扰当前窗口）。

- **Q1（HTML 批注是否彻底去掉「拖矩形框选」，完全对齐 Raft 只保留「点选元素 + 划选文字」）**
  - 现状与差异：Raft 新版 Artifacts 彻底放弃了旧版消息附件里的 `html-region` 拖框，仅提供「浏览态划选文字」+「批注态悬停点选 DOM 元素」（含卡片、按钮、SVG/Canvas 容器等块级元素），零脱锚风险；备选方案 B 为额外保留「区域截图批注」。
  - 用户答复（原话）：`A`
  - Agent 解读：采用方案 A（完全对齐 Raft 新版）——彻底移除 HTML 预览的旧「拖矩形框选」入口，仅保留「浏览态直接划选文字批注」与「开启元素点选模式后悬停高亮、单击选中 DOM 元素批注」；工具栏入口清晰无二义性，彻底杜绝任何脱离 DOM 的静态框。历史已发送的旧 `html-region` 批注在话题流与批注列表中继续可读，但不再在活网页常驻玻璃壳虚线框。

## 现状与参考依据

### 1. 本仓现状核对（`origin/develop @ 79443b452`）

- **HTML 批注错位根因**：
  - `docs/changes/archive/feat-1011-quote-and-attachment-annotations/design.md`（L80–83、L209）与 `design-review.md`（`R1-C1`）在坚持 `sandbox="allow-scripts"`（无 `allow-same-origin`）边界时，排除了 Raft 的 `porthole` 协议并砍掉了滚动坐标上报，收口为父页透明覆盖层采集视口像素 `(x, y, w, h, viewport_width, viewport_height)`。
  - 后续体验迭代（`review.md` `U-UX3`，提交 `24bd74fa1`）在 `html-preview-bridge.ts` / `packages/product-contracts/src/window-bridge.ts` 补了 `describe-region` 摘词，同时把 `HtmlRegionOverlay`（`src/IM/frontend/src/features/chat/artifacts/html-region-overlay.tsx` L186–207）改为常驻 ① 图钉 + 虚线框，仍直接按 `x / viewport_width * 100%`、`y / viewport_height * 100%` 固定贴在容器壳上。结果在像 `a_cec86e-prototype.html` 这样同时含**多 Tab 切换、双层滚动（整页 + `.scroller`）与居中流式宽度（`.app { max-width: 520px }`）**的交互 HTML 中，常驻框在滚动、切 Tab、重开或拉宽面板时直接漂移罩在无关内容上。
  - 值得注意的是，`packages/product-contracts/src/window-bridge.ts` 与 `src/IM/frontend/src/features/chat/attachments/html-preview-bridge.ts` 已具备受控 `postMessage` 桥接（含 `nonce` + `documentEpoch` 校验，并已监听捕获期 `scroll`、`resize`、`MutationObserver` 实时同步外链热点），可在**不放宽 `sandbox="allow-scripts"`** 的前提下支撑沙箱内 DOM/文本锚定与几何回传。
- **Markdown / PDF 高亮与跳转缺口**：
  - `src/IM/frontend/src/features/chat/artifacts/attachment-annotations.ts`（L781–898 `applyPersistentTextHighlights`）仅保存裸字符串 `quote`（无 `prefix` / `suffix` 上下文与偏移），在整篇 `mdRoot` 或整页 `TextLayer` 中线性做单文本节点 `indexOf` 首次命中：重复词永远误标第一处，跨行内格式（加粗/行内代码/链接）或 PDF 跨 `<span>` 折行时只能退化到首行前 48 字甚至完全不亮；`artifact-content-view.tsx`（L1890–1898）点 Markdown 批注跳转只滚到章节标题而非具体高亮句。
- **全格式悬浮卡脱锚**：
  - `src/IM/frontend/src/features/chat/artifacts/attachment-annotations-panel.tsx`（L260–310）对新建批注输入卡（`draftAnchorRect`）与查看卡（`inspectTarget.rect`）仅按打开瞬间的屏幕坐标定位，只监听 `window.resize`、不跟踪滚动，文档滚动后浮卡滞留屏幕原位。
- **图片跳转与 Mac 双指捏合缺口**：
  - `src/IM/frontend/src/features/chat/artifacts/image-artifact-view.tsx`（L215–287）的图片图钉本身随 `.artifact-image-frame` 归一化 `[0, 1]` 缩放平移、不漂移，但 `artifact-content-view.tsx`（L1916–1930）跳转时仅闪 3.5 秒脉冲，未将放大的图片滚至目标图钉处。
  - `image-artifact-view.tsx`（L116–130）与 `pdf-artifact-view.tsx`（L175–189）均只监听 `wheel`（要求 `ctrlKey || metaKey`）且按固定步长跳档，完全未监听 WebKit/Safari/macOS `WKWebView` 触控板双指捏合触发的 `gesturestart` / `gesturechange` / `gestureend`，导致在 macOS 桌面端和 Safari 上双指划开无法放大。
- **与当前 `docs/specs/im/web-chat-ux.md` 的差异**：
  - 现行 `docs/specs/im/web-chat-ux.md`（L1295–1310）仍将 HTML 批注定义为「HTML 沙箱父页透明框选及桥接自动摘词」「HTML 或图片缩放选框」，本单实施后将同步修订该契约及 `docs/specs/im/conversations-messages.md`、`docs/specs/gateway/routing-delivery.md` 中相关条款。

### 2. 行业一手资料与参考仓核验（仅作体验与模式对照，不构成外部实现绑定）

| 参考维度 | 直接来源与可核对依据 | 核心机制摘要 |
|---|---|---|
| **HTML / MD / PDF 沙箱内 DOM 与 W3C 选择器锚定** | 本机参考仓 `raft-source`（新版 Workspace Artifacts：`packages/shared/src/workspaceArtifacts.ts` L45 & L447–462、`ArtifactReviewContext.tsx` L432–443、`@botiverse/porthole/dist/shell/annotate.js` L238–366 & L413–441 & L1329–1342、`packages/content-worker/scripts/raft-content-pdf-text-browser-smoke.ts` L13–14）；[W3C Web Annotation Data Model](https://www.w3.org/TR/annotation-model/)；[Hypothesis Fuzzy Anchoring](https://web.hypothes.is/blog/fuzzy-anchoring/)；[Vercel Toolbar Comments](https://vercel.com/docs/workflow-collaboration/comments) | Raft 新版 Artifacts 弃用了其旧版消息附件的 `html-region` 像素框（旧版见 `attachmentPreviewSurfaces.tsx`），将 HTML/MD/PDF 统一转为 W3C `CssSelector` + `TextQuoteSelector(exact/prefix/suffix)` + `TextPositionSelector`；支持点选元素与划选文字，整页与内层滚动真跟随、`MutationObserver` 重锚，找不到标 `orphaned` 不绘制（与 Vercel `detached` 退场一致）。 |
| **悬浮输入/查看卡随滚动跟随与滚出收起** | `raft-source`（`ArtifactSelectionComposer.tsx` L148–205、`ArtifactCommentBubble.tsx` L53–76、`artifactTrackedPlaces.ts` L171–189）；[Floating UI `autoUpdate`](https://floating-ui.com/docs/autoUpdate) & [`hide`](https://floating-ui.com/docs/hide) | 锚点在视口内时浮卡随滚动实时同步位置；锚点滚出视口（`referenceHidden` / `!inView`）时自动隐藏，含未提交文字的输入卡收起为框边小标记以防丢草稿。 |
| **图片放大跳转自动滚到目标图钉** | [Figma Help Center](https://help.figma.com/) 评论导航说明（注：已核实 `raft-source` `ArtifactContent.tsx` L221–239 与 `attachmentPreviewSurfaces.tsx` L79 无图片区域批注能力） | 点击侧边栏评论条目时，画布自动平移/滚动至目标图钉位置并聚焦。 |
| **Mac 触控板双指捏合缩放（WebKit + Chromium 双轨）** | `raft-source`（`packages/content-worker/src/markdown.ts` L839–859）；[Apple `WKWebView.allowsMagnification`](https://developer.apple.com/documentation/webkit/wkwebview/1414975-allowsmagnification) | Chromium 监听 `wheel`（`ctrlKey`），WebKit/Safari/macOS `WKWebView` 需同步监听 `gesturestart`/`gesturechange`/`gestureend`（连续 `event.scale`），且须在 macOS 真机 `WKWebView` 核实事件送达。 |

## 范围与非目标

- **本单范围**：
  1. **HTML 沙箱批注重构（DOM + W3C 选择器锚定，方案 A）**：
     - 彻底移除旧「拖矩形框选」入口；浏览态支持在沙箱 HTML 内直接划选文字发起批注；开启元素点选模式后悬停高亮页面 DOM 元素、单击选中发起批注（支持卡片、按钮、段落及 SVG/Canvas 等元素容器）。
     - 批注锚点记录 W3C 风格结构化定位信息（元素选择器 / 文本摘录与前后文上下文 / 位置偏移及可读摘要），在 iframe 内随整页滚动、内层滚动容器滚动、窗口尺寸变化与 DOM 切换（如切 Tab）实时跟随或重定位。
     - 当锚点在当前视图/状态中不存在或不可见（如重开多 Tab 原型落在另一标签）时，页面上**隐藏对应标记不误罩**，并在右侧批注列表清晰标示为当前视图未匹配。
     - 兼容历史已发布的旧 `html-region` 批注（列表与话题 `re:` 徽章可读、跳转尽量按摘录定位），但取消活网页上的玻璃壳常驻虚线框。
     - 严格保持 HTML `sandbox="allow-scripts"`（无 `allow-same-origin`）与纵深 CSP 安全边界，不向不受信任页面暴露宿主凭据或写权限；所有来自 iframe 的坐标与文本回传按不可信 UI 提示校验裁切。
  2. **Markdown 与 PDF 批注上下文与跨标签精准高亮**：
     - Markdown 与 PDF 划词批注补齐前后文上下文（`prefix` / `suffix`）与位置消歧，解决同文档/同页重复词误标第一处的问题；支持跨加粗/行内代码/链接及 PDF 跨 `<span>` 折行的完整高亮。
     - 点击 Markdown 批注或话题 `re:` 徽章时，优先滚动并闪烁至具体高亮句（未命中时回退至对应章节标题）。
     - 兼容既有无 `prefix`/`suffix` 的历史批注。
  3. **全格式悬浮输入卡 / 评论查看卡滚动跟随与滚出收起**：
     - 代码/Diff/JSON、CSV、Markdown、PDF、HTML 与图片中，打开就地悬浮输入卡或评论查看卡后滚动文档/画面时，浮卡实时跟随锚点移动并保持在面板可视边界内。
     - 当锚点滚出可视区域时：只读查看卡与空内容输入卡自动隐藏（滚回可视区或重新点击可恢复）；含未提交草稿文字的输入卡自动收起并在容器对应边缘保留可点击恢复标记，不丢失用户输入。
  4. **图片 / SVG 放大后点击批注自动滚到目标图钉**：
     - 当图片/SVG 处于放大或超出可视区状态，点击右侧批注列表条目或话题 `re:` 徽章时，平滑滚动图片视口使目标图钉/选框居中可见并触发高亮脉冲。
  5. **图片 / SVG 与 PDF 补齐 Mac 触控板双指捏合缩放**：
     - 在 macOS 桌面端（`WKWebView`）、Safari 以及 Chromium/Windows 浏览器中，对图片/SVG 与 PDF 预览执行触控板双指张开/捏合手势可平滑连续放大与缩小（并阻止误触发整页/整窗缩放）；双指捏合在图片上保持与图钉/选框 1:1 贴合、不漂移。
     - 涉及 macOS 桌面真机窗口（`WKWebView`）的前台交互核验须提前与用户约定时间窗口，绝不打扰用户正在操作的窗口。

- **明确非目标（不纳入本单）**：
  - 不放宽 HTML 预览沙箱（严禁加 `allow-same-origin`、`allow-top-navigation`、`allow-popups` 或放宽主应用壳 CSP）。
  - 不实现 Raft 风格多版本 Artifact 发布、独立内容子域名 Worker、`porthole.use(...)` 页面主动回调协议、Resolve/Reopen 状态机或 Markdown 宽屏独立页边栏改造。
  - 不为 Excel（`.xlsx` / `.xls`）新增单元格/行级批注。
  - 不修改原生 iOS 客户端单栏预览布局（共享契约保持向后兼容，新增可选字段不破坏旧端解码与展示）。
  - 本单不包含自动合入或生产部署授权。

## 用户场景

### 场景 1：在可滚动、多标签的交互 HTML 原型上做批注与重开回看
用户在右侧 Artifact 面板打开 Agent 发来的交互原型（如 `prototype.html`，含顶部 Tab 切换、按钮与内嵌可滚动聊天区）。用户在「主会话」标签下直接划选某段气泡文字（或点击批注按钮后悬停单击某个气泡元素）留下批注「没必要高亮。」。提交后，页面对应气泡旁出现清晰标记：用户上下滚动整页或滚动内层消息列表、拖动调整侧边栏宽度时，标记始终贴着该气泡一起移动。之后用户切回「侧边话题」标签或关闭重开该 HTML（默认落在「侧边话题」）：原来标在「主会话」的批注**不会**错位罩在「侧边话题」的对话上，而是在页面上自动隐藏，右侧批注列表仍完整保留该条批注并提示当前视图未显示；一旦用户切回「主会话」标签，该批注标记自动重新贴回原气泡。

### 场景 2：在含重复短语和富文本格式的长 Markdown / 多页 PDF 中精准高亮与回跳
用户在长 Markdown 设计稿的第三节划选了一段包含**加粗**和行内代码的文字（其中短语在第一节也曾出现过），或在多页 PDF 中跨两行划选一句话并批注。提交并刷新页面后，高亮准确落在第三节那句完整文本上（不会误标到第一节的重复词，也不会因行内标签或 PDF 折行而漏标）；点击话题里的 `re:` 徽章或右侧批注条目，视口直接滚到那句高亮并闪亮提示。

### 场景 3：打开评论卡片或写批注中途上下滚动核对上下文
用户在代码、Markdown、PDF 或 HTML 中点击某条标记打开评论查看卡，或选中一处打开悬浮输入卡写到一半，想上下滚动几行核对上下文。滚动过程中卡片顺滑跟着原位置走；当原位置滚出视口后，只读查看卡自动收起不挡视线，写了半截话的输入卡缩成面板顶/底边缘的一个轻巧恢复标记，用户核对完点一下边缘标记或滚回原处即可接着写完发送，草稿不丢。

### 场景 4：Mac 上双指捏合放大图片 / PDF，并点击批注定位到图钉
用户在 macOS Crewden 桌面端（或 Safari）打开一张长截图/架构图或 PDF，直接在触控板上双指划开即可顺滑连续放大细节、双指捏合缩小，不会把整个应用界面一起放大，图片上的已有批注图钉始终紧贴画面原像素位置。放大浏览左上角时，用户点击右侧批注列表里位于右下角的第 2 条批注，图片视口自动平滑滚动把右下角的第 2 号图钉带到视野中央并高亮闪烁。

## 验收标准

### Requirement: 沙箱 HTML 批注基于 DOM 与 W3C 文本选择器锚定、随滚动跟随并在失锚时隐藏

#### Scenario: HTML 内划选文字与点选 DOM 元素批注在滚动、内层滚动与调宽时真实跟随
- **GIVEN** 用户在非外部原生会话的右侧 Artifact 面板中打开一个可滚动、含内嵌滚动容器且支持交互状态切换的 HTML 附件（运行于严格 `sandbox="allow-scripts"` 沙箱）
- **WHEN** 用户在浏览态划选 HTML 正文文字发起批注，或在工具栏开启元素点选模式后悬停高亮并单击页面中的某个 DOM 元素发起批注（不再提供旧的矩形拖框模式），提交后执行整页上下滚动、内层滚动容器滚动以及拖动调整右侧面板宽度
- **THEN** 页面内对应文本高亮/元素边框与编号标记随目标内容同步移动，不滞留在原视口位置，也不放宽 iframe 沙箱或主应用安全策略
- **AND** Agent 在话题入站上下文中仍清晰获得目标附件文件名、可读位置摘要、引用摘录及用户批注内容

#### Scenario: 切到其他标签或重开导致目标不在当前视图时自动隐藏标记不误罩
- **GIVEN** 用户在多状态 HTML（如双 Tab 原型）的 Tab B 中对某元素或文本提交了批注
- **WHEN** 用户切回 Tab A，或关闭后重新打开该 HTML 落在默认 Tab A
- **THEN** Tab A 页面上不渲染该条批注的悬浮标记或虚线框，绝不误罩到 Tab A 的其他内容上；右侧批注列表仍完整展示该批注并明确提示其在当前视图未匹配/位于其他视图
- **AND** 当用户再次切回 Tab B 使目标节点重新出现在 DOM 中时，该批注标记自动重新贴回原目标元素/文本

#### Scenario: 历史旧版 `html-region` 批注保持可读且不再在活网页常驻错位框
- **GIVEN** 某历史话题中已存在旧格式 `html-region` 附件批注
- **WHEN** 用户打开该 HTML 附件及批注列表或查看话题内 `re:` 徽章
- **THEN** 历史批注与摘录在话题流与右侧批注列表中完整可读，但活网页上不再常驻固定视口百分比虚线框；点击历史批注跳转时尽量按已存摘录定位，未命中则在批注栏清晰提示

### Requirement: Markdown 与 PDF 原文批注支持前后文上下文消歧与跨标签高亮

#### Scenario: 重复短语与跨格式/跨行划词精准高亮且点击回跳直达高亮句
- **GIVEN** 用户打开包含重复短语及加粗/行内代码等行内格式的 Markdown 附件，或包含多行折行与重复短语的 PDF 附件
- **WHEN** 用户在后半段划选重复短语或跨行内标签/跨行文本提交批注，刷新重新打开该附件，并从右侧批注列表或话题 `re:` 徽章点击跳转
- **THEN** 原文高亮精准落在用户实际划选的那一处完整片段（不误标全文/全页首个重复出现处，不因跨行内格式或 PDF 多 `<span>` 折行而截断或漏标）
- **AND** Markdown 跳转优先滚动并闪烁定位到对应高亮句（若原文变动未命中再降级定位到所属章节标题）；既有不含上下文的历史批注仍向后兼容

### Requirement: 全格式就地悬浮输入卡与查看卡随滚动跟随并在锚点离屏时优雅收起

#### Scenario: 打开批注输入卡或查看卡后滚动内容不悬空脱锚且不丢草稿
- **GIVEN** 用户在代码、CSV、Markdown、PDF、HTML 或图片预览中打开了就地悬浮查看卡或新建批注输入卡
- **WHEN** 用户滚动当前文档或平移缩放画面，使目标锚点先在视口内移动、随后完全滚出可视区域，再滚回视口
- **THEN** 锚点仍在视口内时，浮卡同步跟随锚点移动并约束在 Artifact 面板边界内
- **AND** 锚点完全滚出视口时，只读查看卡与空白输入卡自动隐藏不挡正文；已输入文字但未提交的输入卡自动收起并在面板顶/底边缘保留可点击恢复的轻提示，草稿内容不丢失，滚回或点击边缘提示后可原位继续编辑

### Requirement: 图片与 SVG 放大状态下点击批注自动滚动定位至目标图钉

#### Scenario: 放大图片超出视口后点击批注列表或话题徽章平滑滚至目标图钉
- **GIVEN** 用户在右侧 Artifact 面板将已含多个区域/打点批注的图片或 SVG 放大至超出当前视口
- **WHEN** 用户从右侧批注列表或话题内 `re:` 徽章点击一条当前位于视口外的图片批注
- **THEN** 图片容器自动平滑滚动，将对应图钉/选框带入可视区域中心附近并播放高亮脉冲，图钉始终与图片目标像素对齐

### Requirement: 图片、SVG 与 PDF 支持 macOS 触控板双指捏合及跨平台平滑缩放

#### Scenario: 在 macOS 桌面端、Safari 与 Chromium 中双指划开/捏合平滑缩放图片与 PDF
- **GIVEN** 用户在 macOS Crewden 桌面端（`WKWebView`）、Safari 或 Chromium/Windows 浏览器中打开右侧 Artifact 面板的图片、SVG 或 PDF 预览
- **WHEN** 用户在预览区域内使用触控板双指划开（放大）或双指捏合（缩小）
- **THEN** 图片、SVG 或 PDF 按手势连续平滑缩放至合理上下限内，不误触发整个应用窗口或浏览器整页缩放；缩放过程中图片上的已有批注图钉与选框始终紧贴原目标位置不漂移
- **AND** macOS 桌面真机窗口（`WKWebView`）须在提前与用户约定时间后完成真实触控板手势核验（不以 Chromium 自动化单方面替代 WebKit 验收）
