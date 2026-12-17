# Review Record: feat-999-im-video-messaging

- **Change Unit**: `feat-999-im-video-messaging`
- **分支**: `unit/feat-999-im-video-messaging`（基线 `origin/develop` `6da7a9427`）
- **Reviewed HEAD**: `ae750f8ffad1bd8c66821b7cdc1b124808fc7d87`
- **validated_at**: `ae750f8ff`
- **整体结论**: `Approved`

## 审查结果汇总

| 编组 | 能力 | 判断 | 证据与要点 |
|---|---|---|---|
| `R1` | `change-code-review` | `pass` | 独立只读审查者（Round 1 发现 2 项边界问题 -> Round 2 逐行复核全部关闭后 `Approved`）：确认 HMAC 域隔离令牌（`video-stream-v1:`、900s TTL、时序安全比对）、`video-stream-url` 拒绝对 Gateway 签发、`video-stream` 每次 `Range`/`HEAD` 字节段实时复核会话有效性与 ACL 及全响应严格沙箱 CSP/`private, no-store`/`nosniff`/`no-referrer`、原始 `/attachments/:rid` 下载契约未退化、Desktop `host_server.rs` 严格原始路径白名单与 `Origin` 防护、`MessageVideo` 过期令牌重签与 `<video>` 错误可重试、iOS 读前 25 MiB 校验与单会话撤权首帧关闭/零持久缓存全部通过。 |
| `R1` | `delta-spec` | `aligned` | 核对 `docs/specs/im/{spec,conversations-messages,web-chat-ux,desktop-client,ios-client}.md`：5 份规格均更新 `> 对齐: feat-999`，`docs/specs/im/spec.md` 中 `Web Chat UX` Requirement 计数由 `57` 更新为 `58` 且与各文档实测一致；`scripts/docs_check.py`、`generate-client-contracts.ts --check`、`contract-inventory/index.ts --check` 与合约测试全部通过。 |
| `R2` | `frontend-experience-review` | `pass` | 独立体验审查者审阅 Web 桌面宽屏（`1280×800`）与移动窄屏（`390×844`）真实截图（`01`–`06`）与录屏抽帧总览：草稿缩略预览（首帧+时长胶囊+移除）、发送/接收气泡圆角视频卡片（默认不自动播放）、原地内联播放、深色剧场弹窗与窄屏布局均贴合 Crewden 视觉与普通 IM 交互常识，无溢出、截断或遮挡。 |
| `R2` | `product-journey-review` | `pass` | 在隔离 IM 栈（随机回环端口、独立 SQLite 与临时附件目录）通过真实 Chromium 完成发送方 Alice -> 接收方 Bob 端到端收发、默认不自动播放、内联点播、拖拽进度触发真实 HTTP `206 Partial Content`（7 次含中段字节寻址）、剧场弹窗互斥、双视频互斥、非成员越权 `404` 与原始下载安全头验证；产出 `18.68s` / `0.81 MiB` H.264 MP4 交互录像；多端验证边界声明透明准确。 |

## 问题与关闭

| 编号 | 来源 | 问题摘要 | 处置与复验结果 |
|---|---|---|---|
| `B1` | `R1 Round 1` | 前端 `MessageVideo` 未保存 `expires_at` 并在播放前重签，且 `<video>` 上报 `MEDIA_ERR_SRC_NOT_SUPPORTED` (`code === 4`) 时将 HTTP 401/5xx 误判为不可重试的格式不兼容。 | 已修复：`StreamMeta` 保留 `expiresAtMs`（提前 15s 自动重签），`<video>` 元素报错保持 `retryable: true`（服务端 `415` 保持不可重试）；补充单测并通过 R1 Round 2 复核关闭。 |
| `B2` | `R1 Round 1` | iOS `ProtectedVideoPlayerSheet` 在 `loadStream()` 返回前 `conversationID` 为 `nil`，收到单会话撤权通知时未能关闭。 | 已修复：通过 `targetConversationID` 同步从 `IMClient.protectedAttachmentTarget` 解析会话 ID 并增加 `revoked` 竞态防复活守卫；通过 Xcode 模拟器重编、16/16 XCTest 与 R1 Round 2 复核关闭。 |
| `N1` | `R1 Round 1` | iOS `AttachmentView` 对外部非托管视频 URL 未与 Web 保持一致回退普通附件行。 | 已顺手收口：`AttachmentView` 改为同时校验 `protectedAttachmentTarget != nil` 后再渲染 `ProtectedVideoCardView`。 |
| `N2` | `R1 / R2` | Web 待发视频本地预览弹窗播放未派发 `VIDEO_PLAY_EVENT` 与时间线视频互斥。 | 已顺手收口：`ComposerAttachmentCard` 预览 `<video>` 补充 `onPlay` 派发 `VIDEO_PLAY_EVENT`；`!signedIn` 占位态同步包裹 `.chat-message-video-fallback` 补齐内边距。 |

## 验证命令与多端覆盖摘要

- **契约与多端编译**：`generate-client-contracts.ts --check`、`generate-desktop-http.ts --check`、`generate-ios-interactive.ts --check`、`contract-inventory/index.ts --check`、`src/IM/ios/scripts/check-http-transports.py`、`tsc -p src/IM/ios/Runtime/tsconfig.json`、全 monorepo `tsc -b` + `tsc -p scripts/contract-inventory` 全部通过。
- **后端（`apps/im-server`）**：`vitest run apps/im-server/tests/media.test.ts`（4/4，含 Range `206`/`416`/`HEAD`、活会话/ACL 撤销、HMAC 域隔离、`415`、原始下载不退化）。
- **Web / Desktop 前端（`src/IM/frontend`）**：`vitest run` `message-video.test.tsx` (7/7) + `attachment-chip.test.tsx` (5/5) + `composer-attachment-card.test.tsx` + `composer-draft-store.test.ts` 全部通过；`tsc -b` + `vite build` 通过；隔离栈真实 Chromium E2E 与录屏通过。
- **Desktop 代理（`apps/desktop`）**：`cargo test --manifest-path apps/desktop/Cargo.toml video_stream_proxy`（2/2 通过；未单独录制 Tauri 桌面壳视频）。
- **iOS 原生（`src/IM/ios/NanoIM`）**：Xcode Simulator 全量编译成功 + 独立临时模拟器 `VideoAttachmentTests` (4/4) + `SendRecoveryTests` (12/12) 共 16/16 通过（未单独录制 iOS 模拟器交互视频）。
- **Node（`apps/node`）**：`vitest run apps/node/tests/file-transfer.test.ts`（2/2 通过）。
- **文档与合约**：`scripts/docs_check.py`（254 sources, 77 routes）与 `pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_client_contract_parity.py`（27/27）全部通过。

## 流程收口

- **最终结论**: `Approved`
- **开放问题**: `无`
- **真实交互验收录像（本机证据缓存路径，同步直传话题交付）**: `/Users/czj/.cache/nano-evidence/journeys/feat-999-im-video-messaging/01-im-video-send-receive-play.mp4`
- **证据说明文件**: `/Users/czj/.cache/nano-evidence/journeys/feat-999-im-video-messaging/README.md`
