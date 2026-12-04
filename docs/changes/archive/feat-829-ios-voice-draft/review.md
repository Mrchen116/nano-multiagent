# feat-829 · 体验验收与独立代码审查

用户确认 Telegram / WhatsApp 风格（方向 C）iOS 模拟器截图与 32 秒实录视频后归并契约并归档。

## 交互重做与用户验收

初版（`67b59bf50`）采用常驻小圆钮 + 静态上滑取消条；用户查看模拟器截图后要求改为方向 C（按住全宽录音条 + 实时声波 + 左滑取消 + 上滑锁定免手按），同时完整保留可编辑草稿与多段追加。重做实现（`a2bfdfce1`）经 iPhone 17 Pro 模拟器实跑录像并逐帧排查修复两处内嵌麦克风叠加间距后，用户已确认「这个还可以，没问题」。

## 独立代码审查（`change-code-review`, full）

独立审查者（只读子代理）完整审查 `origin/develop..a2bfdfce1`，共提出 5 项代码问题与 1 项证据同步项，本轮全部关闭：

| Finding | 严重度 | 处置与闭合依据 |
| --- | --- | --- |
| 1. `audio-transcriptions.ts` 直连 `fetch` 未登记 `contract-inventory` | CRITICAL | 在 `scripts/contract-inventory/http-boundary.ts` 与 `external.ts` 注册固定端点 `fetch POST https://api.openai.com/v1/audio/transcriptions`；`pnpm inventory:contracts` 退出码 0（203/203 映射完整）。 |
| 2. 附件上传完成翻转 `hasSendable` 时 `VoiceDraftButton` 中途卸载可能卡在 `.holding` | HIGH | `VoiceDraftButton.onDisappear` 仅当 `wasTouching && voice.isHolding` 时取消录音；`.locked` 态已在卸载前切换 `phase`，不受影响。 |
| 3. 客户端中止转写或断开连接未中止上游 `fetch`，并发槽未立即释放 | MEDIUM | 监听 `reply.raw` `close` 事件组合 `AbortSignal.any([deadline, clientAbort.signal])` 并在 `finally` 清理；新增 `audio-transcriptions.test.ts` 断连重录测试（5/5 通过）。同时将 `content-type` 归一化为小写。 |
| 4. `ComposerTextView` 失焦或卸载时未清零 `composing`，可能卡住 `.ready` 追加 | MEDIUM | 在 `textViewDidEndEditing` 与 `dismantleUIView` 中清零 `editing` 与 `composing`。 |
| 5. `ConversationView` 的 `hasSendable` 读取 `store.drafts` 而非 `draft.wrappedValue` | LOW | 改为读取 `draft.wrappedValue`，恢复中的 `pending` 文本发送保持发送键与进度显示一致。 |
| 6. `review.md` 仍停留在初版 `67b59bf50` | MEDIUM | 已更新为本轮方向 C 实测与审查闭环记录，并归并 canonical spec 后归档。 |

## 证据

| 检查面 | 结果 |
| --- | --- |
| 服务端与契约 | `apps/im-server/tests/audio-transcriptions.test.ts` 5/5；`packages/product-contracts/tests/im-http-routes.test.ts` 3/3；`pnpm inventory:contracts`、`pnpm check:client-contracts`、`pnpm typecheck`、`check-http-transports.py`、`native-http-projections.ts` 均通过。 |
| iOS 单元测试 | Xcode 26.4.1 / iPhone 17 Pro 模拟器 `VoiceDraftTests`（3/3：草稿拼接、左滑取消/上滑锁定手势阈值、分贝电平归一化）与 `ComposerPasteTests`（1/1）全部通过。 |
| iOS 模拟器端到端 | `VoiceDraftUITests/testHoldEditLockAppendAndSlideLeftCancel` 1/1 通过：真实 `AVAudioRecorder` 录制 M4A，隔离 IM 在出站处用延迟 fixture 返回中文转写，验证空态单麦 → 按住全宽录音与悬浮锁 → 转写进草稿 → 键盘手工编辑 `(Zoom)` → 内嵌麦上滑锁定免手按 + 点击「转文字」追加 → 左滑红色取消护原草稿 → 锁定态红垃圾桶取消护原草稿；上游严格收到 2 次有效转写请求。 |
| 遗留限制 | 本机未配置生产 OpenAI 计费凭据，线上 `gpt-transcribe` 真实中文识别时延与组织额度待上线前实调；真机首次系统麦克风授权弹窗已在模拟器核对文案，真机音频中断与实网抖动在真机安装后复核。 |
