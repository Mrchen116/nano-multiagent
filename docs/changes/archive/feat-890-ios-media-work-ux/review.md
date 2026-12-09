# feat-890: iOS 发图、看图与工作面板商业级体验改进 — 独立审查记录

- **Change Unit**：`feat-890-ios-media-work-ux`
- **分支**：`unit/feat-890-ios-media-work-ux`
- **审查范围**：`src/IM/ios/NanoIM/` 与 `src/IM/ios/Tests/`（严格限定 iOS 原生三处入口，无跨端/后端扩散）
- **独立审查模式**：`change-code-review` + `frontend-experience-review`（独立只读 Reviewer，未参与代码实现）
- **最终结论**：**Approved**（Round 2 复审 `0 CRITICAL / 0 WARNING / 0 NOTE`）

## Round 1（冻结提交 `fba68c3d6`）

- **结论**：`Changes Requested`（`0 CRITICAL / 2 WARNING / 5 NOTE`）
- **前端体验实测结论**：三条主路径全部 **PASS**（基于隔离 iPhone 17 Pro / iOS 26.4 模拟器实操 14 张截屏独立核对）：
  1. **发图（路线 A）**：紧凑 `68×68pt` 圆角缩略图条紧贴输入栏上方、无多余空白/无随机文件名/无常驻灰置「仅发送文字」、`+` 保持可用；点缩略图全屏预览且关闭不误删、角标 `×` 精准移除；配字时聊天上文清晰可读；点发送 0ms 清空输入区，气泡内呈现双图 2 列网格上传中进度与取消角标 `×`，上传完成后像素级零跳变收敛；弱网失败气泡显红 `!` 与重试叠层，一键重试恢复收敛。
  2. **看图（全屏缩放浏览器）**：点开设计对照长图进入黑底全屏浏览器（非白底 `Image` 表单），双击放大后 11pt 中文标注清晰可读，可自由拖动查看全图细节，关闭返回原消息。
  3. **工作面板（`AgentActivityView`）**：1 项进行中展开/收起及 0 项空闲均紧密贴合内容，消除了「查看工作记录」下方大片空白；5 项进行中自动升至 `.large` 可滚动；主会话空闲且存在后台进行中任务时顶部展示 `Working in the background`（不再与 `1 in progress` 矛盾）；任务行具圆角卡片、运行指示与右侧 `>` 清晰入口外观。

### Round 1 发现清单与处置

| ID | 级别 | 问题摘要 | 处置结果（Round 2 `0bc72c094`） |
|---|---|---|---|
| `CR-1` | `WARNING` | `ChatStore.consumeOptimisticForReedit` 在 Phase 2 非重试失败（如 `reply_target_not_found`）后未把已由 `pendingPhotos` 持有的照片 URL 从 `keptAttachments` 去重，会导致重新编辑及重发时图片重复；在 `resource_not_found` 时未重置 `keptPhotos.uploaded = nil`，导致重发复投过期 URL。 | **已修复**：从 `keptAttachments` 过滤 `ownedPhotoURLs`（保留普通文件附件不重复图片）；`resource_not_found` 时重置 `uploaded = nil` 并在 `applyReeditToMainComposer` 触发静默重传；新增单测 `testReeditAfterPhase2NonRetryableFailureDeduplicatesPhotosAndResetsExpiredResourceURLs` 覆盖两条路径。 |
| `CR-2` | `WARNING` | `ChatOptimisticPhotoGrid` 未区分可重试与不可重试（`413`/`415`）失败，不可重试照片仍展示 `点击重试 / Tap to retry`，与点击实际触发 `onReedit` 不一致。 | **已修复**：`OptimisticPhotoPresentation` 改传 `isNonRetryable`，不可重试失败叠层展示 `pencil` + `重新编辑 / Re-edit`（identifier `optimistic.photo.reedit`），可重试失败保留 `arrow.clockwise` + `点击重试 / Tap to retry`（identifier `optimistic.photo.retry`）。 |
| `FE-2` | `NOTE` | 浅色截图上的失败重试白色文案可进一步增强对比度。 | **已收口**：为重试/重新编辑提示增加 `Color.black.opacity(0.62)` 胶囊底衬。 |
| `CR-3` | `NOTE` | `draftPhotoTile` 与 `ChatOptimisticPhotoGrid` 在 `body` 内重复调用 `UIImage(data:)`。 | **已收口**：`addDraftPhoto` 预先解码写入 `localMediaImages`（键 `draft://<id>`，同享会话撤权/LRU/内存警告驱逐），视图优先同步读取缓存。 |
| `CR-4` | `NOTE` | `AgentActivityView` 缺 `.onDisappear { isSummaryVisible = false }`（侧滑返回取消场景）；`ChatStore.clearPending` 丢弃乐观项时未同步取消对应 `photoUploadTasks`。 | **已收口**：两处生命周期清理已补齐。 |
| `FE-1` | `NOTE` | Phase 1 上传期间气泡内照片转圈同时左侧 `OptimisticStatusIndicator` 也转圈。 | **已收口**：`OptimisticStatusIndicator` 仅在 `item.uploadingPhotoIDs.isEmpty` 时展示左侧发送中指示，Phase 1/Phase 2 视觉职责分明。 |

## Round 2 复审（冻结提交 `0bc72c094`）

- **结论**：**Approved**（`0 CRITICAL / 0 WARNING / 0 NOTE`）
- **核验结果**：`CR-1`、`CR-2` 及全部 4 项 `NOTE` 已按预期闭环，无回归；`delta-spec` 与 `docs/specs/im/ios-client.md` 及最终实现一致。

## 自动化验证记录（基于 `0bc72c094`）

- `xcodebuild test`（独占隔离模拟器 `NanoFeat890Verify` / iPhone 17 Pro / iOS 26.4）：
  - `NanoIMTests/AgentWorkParityTests`：11/11 passed
  - `NanoIMTests/ChatStateTests`：20/20 passed（含 5 项新增发图两阶段/取消/撤权/重新编辑去重与过期重置单测）
  - `NanoIMTests/OptimisticSendTests`：13/13 passed
  - `NanoIMTests/SendRecoveryTests`：12/12 passed
  - 合计：**56/56 passed，0 failures**
- `python3 src/IM/ios/scripts/check-http-transports.py`：passed（exit 0）

## 明确边界与真机未验证项

- 本次实操与截图均在**隔离 iOS 模拟器（iPhone 17 Pro / iOS 26.4）+ 隔离本地 IM 服务**完成，不等同于真机验收。
- 以下项需在后续真机试用时核验：真实触摸屏双指捏合缩放与惯性拖动、真机 12MP HEIC/JPEG 多图相册权限与连打配字、系统分享面板保存相册/AirDrop、无障碍大字号（AX1–AX5）与深色模式全量实拍、真实蜂窝/弱网切后台恢复以及连接真实 Gateway 节点时的 Work 二级页钻取。
