# iOS 语音草稿设计审查

## Round 1

- reviewer target 为 `/root/design_review`，独立审查 feat-829 Gate 2。
- review_mode 为 full。首轮核对全部需求、现有入口、服务职责、delta 和 M1 退出标准。
- started_at 为 2026-11-30T01:28:46+09:00，completed_at 为 2026-11-30T01:29:54+09:00，duration 为 68 秒。
- **Issues Found · 0 CRITICAL / 2 WARNING**

### Coverage

- 正式 App 从 `NanoIMApp.swift` 的聊天导航进入 `ConversationView`，再由会话消息打开 `ThreadView`。前者用 `ChatStore.setDraft` 保存草稿，后者使用独立的 `@State draft`。两者都已有可写判定和显式发送路径。共享录音与转写操作、完成时由各自输入框追加到当时的草稿，可以保留手工修改和现有发送语义。
- 按住、松手、上滑、二次追加、首次授权后重新按住、取消与失败后的键盘恢复均有明确的交互结果。保留已有附件与发送控件、仅在录音或等待时显示进度，足以进入 SwiftUI 实施。实际空间、手势及反馈能否辨认需看 M1 原生录像。
- `IMClient.request` 已接受原始字节，IM 的 `server.ts` 装配 Fastify 鉴权与各路由。每个账号只从所连 IM 取得文字，运营者的 key 留在服务侧。复用现有用户身份、按用户的请求限流，让音频仅在本段请求期间流转，可以避开附件持久化和 Agent 执行链。OpenAI 官方列出 M4A、multipart 文件上传、`gpt-transcribe` 及返回的 JSON `text`；订阅福利支持领取到一个 API organization，具体账号的可用余额仍需现场核对。[文件转写](https://developers.openai.com/api/docs/guides/speech-to-text) · [订阅额度](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions)
- 单个 milestone 同时覆盖 iOS 与 IM，单个开发者可连贯完成。隔离群聊的模拟器录像可证明操作和草稿编辑，provider fixture 须标注；真实 OpenAI 识别质量只能由真实音频请求核实。旧数据沿用原草稿与消息格式，没有迁移任务。

### Issues

- **R1-W1 · 服务端契约的归并位置与职责说明冲突。** 当前 `delta-spec.md` 把服务端行为放在 `docs/specs/im/spec.md`，该入口把具体 Requirement 交给 area，还明确写有“不调用 LLM”。照原设计归并会同时保留这一绝对描述和服务端调用 OpenAI 转写的行为，维护者难以判断中心允许调用什么。请在包入口把允许的调用明确限定为成员主动请求的文件语音转写，并将共享使用范围与请求结果放进合适的 area。按项目约定将 iOS 与服务端增量分别镜像到 unit 的 `specs/im/`，用可归并的 Requirement/Scenario 定位已有契约与新增保证。[IM 契约入口](../../specs/im/spec.md) · [归并规范](../../specs/CONTRIBUTING.md)
- **R1-W2 · 首次授权没有说明录音的实际接收方。** 用户场景强调发消息前草稿仅本人可见，设计中首次交互只要求麦克风授权；实际上松手就会把语音经 IM 送往 OpenAI。现有设计允许实施成笼统的“用于语音输入”，成员无法据此决定是否交出这一段录音。可以沿用首次权限步骤，写明松手后的接收方与用途，并在接受后才允许录制上传。无需为日常口述增加重复确认。[Apple 审核指南 5.1.2(i)](https://developer.apple.com/app-store/review/guidelines/#data-use-and-sharing)

### Recommendations

- R1-R1 · 当前 `identity.ts` 的 `accountEnabled` 同时覆盖个人空间已启用者和活跃公司成员。“同一 IM 的用户”可直接沿用此产品资格。验收普通成员时，可用个人空间已启用、尚未加入公司的账号核对这一点。
- R1-R2 · `ConversationView` 的“仅发送文字，保留附件”也会发消息，`pending` 时展示冻结的发送内容。实现共用录音控件时，把这个发送入口和冻结状态纳入现有“处理中禁止发送、仅对可编辑草稿追加”的判定。

历史闭环为首轮，无旧问题。

### Author Resolutions

- R1-W1 accepted。design 的契约归属与 specs/im/ 两份 delta 定义入口修订和 area 归并。
- R1-W2 accepted。权限用途写明 OpenAI 接收录音，授权后重新按住录制。
- R1-R1/R1-R2 accepted。沿用 accountEnabled 与两种发送入口的冻结规则。

## Round 2

- reviewer target 为 `/root/design_review`，复核 feat-829 Gate 2。
- review_mode 为 closure。改动集中在契约归属、用户范围和首次授权说明，实施入口、上游接口、录像要求及 milestone 沿用首轮。retained_from 为 Round 1。
- started_at 为 2026-11-30T01:30:38+09:00，completed_at 为 2026-11-30T01:30:50+09:00，duration 为 12 秒。
- **Approved · 0 CRITICAL / 0 WARNING**

### 历史问题闭环

- **R1-W1 · closed。** Author Resolution 将两端增量落入 `specs/im/`。复核两份 ADDED Requirement，服务端在 `conversations-messages.md` 规定个人空间或公司有效账号可以得到原语言文字，产生草稿时不会创建消息或附件。该文件及 design 的“契约归属”也指明归并包入口 Purpose 时要限定成员主动文件转写。原生编辑保证由 `ios-client.md` 承接，各自有可归并的 Scenario。
- **R1-W2 · closed。** Author Resolution 将服务去向加入首次授权。design 明确在麦克风系统授权前展示录音经当前 IM 发往 OpenAI 转文字的用途，仅在授权后重新按住时录制。iOS delta 同步了这项用户保证。模拟器中实际展示的文字与录音过程由 M1 验证。

本轮无新增问题与建议。

作者补记：按 docs-check 的格式将 R2 已审查的 iOS 范围补入五端对齐矩阵，交互、服务边界及验收范围沿用 R2。
