# bugfix-1240-artifact-utf8-and-pdf-windowing: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`origin/develop`（`4b4e800b0`）
- Reviewed HEAD：`5039e5158`
- Validated At：`5039e5158`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| R3-11：截断 UTF-8 多字节尾裁剪、服务端 `x-crewden-truncated` 识别与三条文本预览路径统一解码（含坏字节/NUL 负路径） | `change-code-review` + vitest 回归核验（`5039e5158`） | `pass` | `trimIncompleteUtf8Tail` 按 RFC 3629 校验 2/3/4 字节起始与续字节，不掩盖 `0x80`/`0xFF`/过长/代理项等非法尾字节；`readBoundedTextPreview`、`local_file`、`html_local` 均收敛至 `decodeBoundedUtf8Bytes`；单测覆盖 512 KiB 全字节切分偏移及二进制负路径全部通过 |
| R3-12：PDF 查看器单共享观察器、离屏 Canvas/TextLayer 回收与缩放有界重绘 | `change-code-review` + vitest 回归核验（`5039e5158`） | `pass` | 50 页 PDF 仅创建 1 个共享 `IntersectionObserver`；滑出窗口后取消在途任务、调用 `page.cleanup?.()`、`canvas.width/height = 0`、清空 TextLayer 并重置 `textLayerSeq = 0`；外层 `[data-pdf-page]` 尺寸与批注锚点保持不变；缩放至 150% 仅重绘当前视口窗口（<=4 页） |
| R3-13：放大（150%–400%）与窄侧栏下当前页追踪及工具栏页级批注归属 | `change-code-review` + vitest 回归核验（`5039e5158`） | `pass` | `resolveMostVisiblePdfPage` 以可见交集面积为主、视口垂直中心距离为平局决胜；150% 缩放 650×650 视口下（整页占比 ~0.218 < 0.45）滚动到第 3 页时页码更新为 `Page 3 / 3` 且批注按钮提交 `page = 3` |
| 前端类型检查、回归单测、源码行数与多端豁免门禁 | `tsc -b --noEmit` / `vitest` / `check_source_size.py` / `check_platform_parity.py`（`5039e5158`） | `pass` | 5 个测试文件 40/40 通过；`tsc -b --noEmit` 0 错误；生产源码阻断 0 份（`artifact-content-view.tsx` 3774→3768 行，`pdf-artifact-view.tsx` 754 行，`pdf-windowing.ts` 78 行，`attachment-preview.ts` 370 行，新增测试 381 行 <= 400 行）；`Platform-Parity-Exempt` 理由完整明确 |
| Canonical spec 一致性校对 | 代码与行为核对（`5039e5158`） | `no spec delta` | 本单修复截断 UTF-8 误判与 PDF 查看器既有渲染/页码追踪缺陷，不改变共享协议、服务端或用户产品契约 |

## Findings 与关闭

- **当前存活 Findings**：无。

## 流程收口

- 总评: Approved
- 开放问题: 无
- 重要目标和关键修复覆盖：R3-11（UTF-8 截断预览 3 条路径 + 尾字节裁剪漏洞）、R3-12（PDF 单观察器窗口化与离屏驱逐）、R3-13（缩放态准确当前页追踪与工具栏批注页码）均已根治并完成自动化回归验证。
- 最终 delta 校对：`no spec delta`
- 测试资源回收结果：本单仅在独立 worktree 运行 vitest 与静态检查，未启动常驻服务或占用端口，无残留临时资源。
- 交付范围与剩余事项：分支 `unit/bugfix-1240-artifact-utf8-and-pdf-windowing` 归档至 `docs/changes/archive/bugfix-1240-artifact-utf8-and-pdf-windowing/`，提交 PR 至 `develop` 等待合入与后续清理。
