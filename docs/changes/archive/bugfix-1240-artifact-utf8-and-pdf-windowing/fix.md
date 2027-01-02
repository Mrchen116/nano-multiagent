# bugfix-1240 Artifact 文本预览 UTF-8 截断误判与 PDF 查看器视口窗口化及当前页追踪修复

## 原始报告

- 来源：R3 专项审计项 **R3-11**、**R3-12**、**R3-13**。
  - **R3-11**：超过 512 KiB 的有效中文 / Emoji UTF-8 文本文件在截断预览时被误判为二进制文件无法预览。
  - **R3-12**：PDF 查看器将所有访问过的页面 Canvas 与 TextLayer 永久保留在内存中，且每次缩放都会同时重绘全部已访问页面。
  - **R3-13**：PDF 放大至 150%–400% 或在较窄侧边栏中浏览时，当前页码指示器卡死在第 1 页，导致工具栏「批注第 N 页」错误地附着到第 1 页。

## 根因

1. **R3-11（三条截断路径 + 尾字节裁剪缺陷）**：
   - **路径 A（Desktop 工作区文件预览）**：`apps/desktop/src/host_server/workspace_files.rs` 将大文件截断到恰好 512 KiB 并下发 `x-crewden-truncated: true` 与 `x-crewden-total-bytes`，但 `readBoundedTextPreview` 仅在收到字节数严格大于 `maxBytes` 时才将 `truncated` 置为 `true`，忽略服务端截断头，跳过尾部不完整 UTF-8 裁剪，导致 `TextDecoder("utf-8", { fatal: true })` 抛错并返回 `binary`。
   - **路径 B（本地文件选择 `local_file`）**：`artifact-content-view.tsx` 的 `readFileAsBoundedText` 直接 `file.slice(0, maxBytes)` 后严格解码，未在截断时裁剪末尾被腰斩的多字节 UTF-8 序列。
   - **路径 C（本地已下载 HTML 源码模式 `html_local`）**：`artifact-content-view.tsx` 的 `decodeBoundedUtf8` 直接切取前 `maxBytes` 字节后严格解码，同样未裁剪尾部不完整 UTF-8 序列。
   - **隐藏缺陷**：`trimIncompleteUtf8Tail` 对非合法多字节起始字节（如 `0x80`、`0xFF`）与纯续字节缓冲区误走裁剪分支，可能掩盖真实损坏或二进制尾字节。
2. **R3-12（PDF 页面无驱逐 + 2N 个观察器）**：
   - `PdfPageCard` 的 `shouldRender` 永久锁存为 `true`，滑出视口后永不释放 Canvas 显存与 TextLayer；每页各自创建 2 个 `IntersectionObserver`（共 `2N` 个）；缩放比例变更时所有历史访问页并发重新调用 `doc.getPage`、`page.render` 与 `TextLayer.render`。
3. **R3-13（基于整页面积占比的页码追踪在放大后失效）**：
   - `activeObserver` 使用 `entry.intersectionRatio >= 0.45`（相对整页面积的比例）。在 150%–400% 缩放或窄侧栏下，即便第 3 页铺满 100% 视口，其整页可见占比仍只有约 0.21（`< 0.45`），导致 `currentPage` 始终停留在 1。

## 多端说明

Platform-Parity-Exempt: 仅修复 Web/Desktop 共享前端的文本预览 UTF-8 截断解码与 PDF 查看器视口窗口化/当前页追踪，不涉及共享协议、IM 服务端或 iOS 原生代码变更

## 修复

1. **R3-11（统一严格截断解码）**：
   - 在 `src/IM/frontend/src/features/chat/attachments/attachment-preview.ts` 修复 `trimIncompleteUtf8Tail`，仅裁剪尾部合法且确实不完整的 2/3/4 字节 UTF-8 起始序列（含 RFC 3629 第二字节范围校验），保留孤立续字节、`0xFF` 等非法字节交由 `TextDecoder("utf-8", { fatal: true })` 判为二进制。
   - 导出统一函数 `decodeBoundedUtf8Bytes(collected, { truncated, totalBytes, trimToNewline })`；`readBoundedTextPreview` 读取 `x-crewden-truncated: true` 作为权威截断信号并优先解析 `x-crewden-total-bytes` / `x-crewden-file-size` 后委托给 `decodeBoundedUtf8Bytes`。
   - 将 `src/IM/frontend/src/features/chat/artifacts/artifact-content-view.tsx` 中的 `decodeBoundedUtf8`、`readFileAsBoundedText` 与 Desktop 工作区文本预览统一收敛到 `decodeBoundedUtf8Bytes` / `readBoundedTextPreview`（同时净减少 `artifact-content-view.tsx` 行数）。
2. **R3-12 + R3-13（父级单观察器窗口化 + 可见面积页码追踪）**：
   - 新增纯辅助模块 `src/IM/frontend/src/features/chat/artifacts/pdf-windowing.ts`：`resolveMostVisiblePdfPage` 基于 scrollport 与各 `[data-pdf-page]` 元素的真实可见交集面积（等面积时按距视口垂直中心距离决胜）计算当前页，25%–400% 缩放与任意侧栏宽度均准确；`computeRenderedPdfPages` 统一计算保留页集合（视口窗口页 + `currentPage ± 1` + `jumpTarget.anchor.page`）。
   - 重构 `src/IM/frontend/src/features/chat/artifacts/pdf-artifact-view.tsx`：移除每页 2 个 `IntersectionObserver`，改为父级单一共享 `IntersectionObserver`（`rootMargin: "900px 0px"`）配合 `requestAnimationFrame` 节流的 `scroll` 监听与尺寸/缩放联动。
   - 滑出窗口时保持外层 `.artifact-pdf-page` 尺寸与批注锚点稳定，取消在途渲染并调用 `page.cleanup?.()`，将离屏 Canvas 置零（`width = 0; height = 0`）、清空 TextLayer DOM 并重置 `textLayerSeq = 0`，回滚可见或跳转时重建 TextLayer 与批注高亮；缩放时仅重绘当前窗口内的少量页面。
3. **回归测试**：
   - 新增 `src/IM/frontend/src/features/chat/artifacts/artifact-utf8-and-pdf-windowing.test.tsx`（381 行），覆盖 2/3/4 字节 UTF-8 在 512 KiB 边界全偏移截断、坏字节负路径、`desktop_workspace` / `local_file` / `html_local` 三路径、50 页 PDF 单观察器/离屏驱逐/缩放仅重绘窗口、以及 150% 缩放下第 3 页追踪与批注提交。

## 验证

- 前端定向单测：`vitest --run` 运行 `artifact-utf8-and-pdf-windowing.test.tsx`、`attachment-preview.test.tsx`、`artifact-workspace.test.tsx`、`artifact-rich-viewers.test.tsx`、`attachment-annotations-interactive.test.tsx`，5 个测试文件 40/40 全部通过。
- 前端类型检查：`src/IM/frontend` 下 `npx tsc -b --noEmit` 通过（0 错误）。
- 仓库门禁：`check_source_size.py`、`check_change_unit_archived.py`、`check_platform_parity.py` 全部通过（无生产文件超限，`artifact-content-view.tsx` 从 3774 行降至 3768 行，新增测试文件 381 行 <= 400 行）。
