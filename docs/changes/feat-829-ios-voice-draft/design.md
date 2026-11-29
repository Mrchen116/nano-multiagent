# feat-829 · iOS 语音草稿设计

## 现状与路径

ConversationView 用 ChatStore.setDraft 保存普通聊天草稿，ThreadView 持有话题内的本地 draft。两者已有可写权限和发送入口。feat-810 等近期 iOS 修复要求保持窄屏输入区和键盘收放可用。IMClient/Session 负责同源鉴权和会话轮换，Fastify IM 独立验证活跃成员。附件上传会持久化媒体，与草稿性质不同。

## 交互

输入区常驻 44pt 麦克风触点，保持原文、附件和发送可见。手指按下开始录音，输入区上方出现录音指示、计时、松手与上滑提示；上滑越过取消距离显示取消态，松开丢弃。首次系统麦克风用途说明写明松手后录音经当前 IM 发往 OpenAI 转文字，用户授权后才能录制。首次授权成功后提示重新按住，避免授权对话框消失后意外收音。VoiceOver 提供开始/结束动作。松手后显示转写进度，同一时间只处理一段；等待时可修改原文，发送在处理结束后恢复。完成后合并到当时的草稿末尾，照顾中英文边界，沿用原输入框编辑和发送。60 秒到时自动完成本段。空结果、权限和网络/服务错误均就地提示，允许重录。离开编辑位置、切换身份、录音中进入后台或收到音频中断时取消当前操作；临时音频在操作结束时删除。

## 服务边界

iOS 使用 AVAudioRecorder 录制单声道 AAC/M4A，POST /im/v1/audio/transcriptions，Content-Type: audio/mp4，body 为文件字节。只向当前 IM 发送。Fastify 对本路由限定 1 MiB，只接受活跃人类用户。每人最多一个并发、每分钟最多六次上游调用。IM 进程从 IM_OPENAI_TRANSCRIPTION_API_KEY 读取所属 API 项目密钥；固定 OpenAI HTTPS origin 和模型 gpt-transcribe。multipart 的 file/model 发给 /v1/audio/transcriptions，读取 JSON 的 text，最长等待 45 秒。原语言自动识别，单段结束后请求，免去维护实时连接。无服务密钥时返回 503，超额/繁忙 429，无文字/无效录音 422，其他上游故障 502/504。响应不缓存。音频与文字不写入 IM 数据库、附件、应用日志或聊天消息。
 
选型与额度依据：[文件转写](https://developers.openai.com/api/docs/guides/speech-to-text)、[模型价格](https://developers.openai.com/api/docs/models/gpt-transcribe)、[领取订阅额度](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions)。订阅额度归领取时绑定的 API organization，使用该组织的项目 key。既有实例升级后按需配置，无数据迁移。

## 契约归属

包入口 Purpose 将中心模型调用限定为成员主动提交的文件语音转写。成员共享行为归入 conversations-messages，编辑交互归入 ios-client，具体增量见 specs/im/。

## 五端对齐矩阵

| 端 | 策略 | 本次范围 |
| --- | --- | --- |
| Web | platform-exempt | 此次体验入口为 iOS 原生聊天。 |
| Desktop (macOS) | platform-exempt | 此次体验入口为 iOS 原生聊天。 |
| Desktop (Windows) | platform-exempt | 此次体验入口为 iOS 原生聊天。 |
| iOS | native-sync | 主聊天与话题回复接入原生录音和 IM 草稿转写，模拟器实测。 |
| Node (macOS / Windows / Linux) | platform-exempt | 转写由中心 IM 提供，用户节点无需运行。 |

## 运行与验证

独立 worktree 从 origin/develop 建立，隔离 IM 使用独立临时 DB、上传目录、loopback 高位端口和合成账号，结束后关停。iPhone 模拟器使用专用设备和 DerivedData。真实 App 进入群聊，首次录音、文字编辑、第二次追加，录像保留在仓库外。实时 OpenAI 调用需要有额度的项目 key；缺少时用隔离的 provider fixture 演示，并标注转写来源。窄测试覆盖权限、边界、错误、出站表单与草稿组合。独立审查代码、契约与原生交互证据，用户在 PR 前查看视频。

## Milestones

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
| --- | --- | --- | --- | --- |
| M1-voice-draft | 无 | 单阶段 | apps/im-server、src/IM/ios、IM 操作文档和本 unit | [reviewer] 在原生输入框完成两次口述和中间编辑，取消、错误保护原文。[worker] 服务端契约测试、iOS 构建与窄测试、模拟器实际视频，可核对真实服务及上游范围。 |

## Changelog
