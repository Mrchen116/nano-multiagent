---
status: research-snapshot
recorded-at: 2026-11-26
nano-baseline: 5dbfdb5c0
source-baseline: linger@c8564edc; muse-agent@1b6f936124; persona@9fa6477345; persona-extensions@f08a0d19e7; openclaw@0dfea099d6f
current-owner: pending-adoption
---

# Personal Agent 用户 Context 来源全景对比

## 1. Nano 当前基线与核心缺口

在 `5dbfdb5c0` 基线下，Nano Personal Agent 的背景信息主要来自：

1. **Nano 内部 IM 会话**：PA 直接参与的会话，以及 owner 经 `personal_sources` 显式授权旁观的会话（按 10 分钟窗口批处理提供给 PA，配 `inbox` / `conversations` / `read_messages` / `search_messages`）。
2. **飞书生态**：托管飞书通道（`packages/channels/src/feishu.ts`）与本机已登录身份复用的 27 个 `lark-*` skills（IM、邮箱、日历、云文档、妙记、知识库、通讯录等）。
3. **本机工作区与角色记忆**：文件/Shell 工具、`cua-driver`、`tripai-skill`，以及由 Dreaming 异步维护的角色记忆（`MEMORY.md` 与主题/历史页）。

**核心缺口**：当前背景高度集中在“内部 IM + 飞书办公态”，缺少个人社交 IM（尤其是微信）、个人邮箱与生活账单、手机随身系统感知、Mac 本地零配置个人数据库与日常已登录浏览器、语音/会议录音，以及首日冷启动历史导入。

## 2. 七大维度横向对比矩阵

| 维度 | Nano PA (`5dbfdb5c0`) | Linger (`c8564edc`) | Muse (`1b6f936124`) | Instinct | Persona (`9fa6477345`) |
|---|---|---|---|---|---|
| **1. 即时通讯与社交** | Nano IM + 飞书 | Slack、Discord、Facebook | Messenger、IG/Threads DM、Slack、Mac 本地 WhatsApp 搜索、Android 短信/RCS | 原生驻留 iMessage / WhatsApp / SMS（含群聊协同） | 飞书 (`lark-cli`)、Mac 本地 iMessage (`chat.db`)、Telegram（MTProto 个人号全历史）、Discord、X、微信 (`iLink` channel) |
| **2. 邮件、日历与云端连接器** | 飞书邮箱/日历/文档 + 携程查询 | 18 个 Composio 连接器（Gmail、Outlook、GCal、Notion、GitHub、Linear、Figma、Granola 等），10 分钟轮询 | 45+ SaaS 连接器（Google/MS 全家桶、Notion、GitHub、Plaid 银行流水、Tessie 车联、航旅、Spotify 等）+ 直连 IMAP/SMTP | Google Workspace + **专属 Agent 副邮箱**（收验证码、账单、机酒预订） | IMAP/Gmail/Outlook 多文件夹游标归档、GitHub（`involves:@me`）、85+ 市场扩展（高德、Readwise、RSSHub、1Password 等） |
| **3. Mac 桌面本地与浏览器** | 工作区文件 + `cua-driver` | **复用用户日常已登录 Chrome**（Playwright 扩展）+ 桌面无障碍树 CUA | 配对 Mac App 后**免 OAuth 直读本地库**：`Mail`、`Messages`、`Notes`、`Calendar`、`Reminders`、`Contacts`、`WhatsApp` + 已登录 Chrome | 云端浏览器 + 加密 Vault（执行态代填登录态与支付卡，不暴露明文给模型） | 多机跨平台组网（`personal`/`work` 信任域）、`node relay` 本地库读取、远端笔记目录 `kb.remote_folders`、Coding Agents 状态 |
| **4. 手机原生系统感知** | `NanoIM` iOS 仅承载聊天与管理 UI | 移动端聊天客户端 | **iOS**：HealthKit、HomeKit、相册、通讯录、日历、提醒、定位、系统分享；**Android**：**通知栏实时流**、短信、通话记录 | 短信/WhatsApp 随身入口 | **30+ `phone_*` MCP 工具**（支持 APNs 静默推送后台唤醒手机）：通讯录、日历、地理围栏提醒、190 项 HealthKit（含锁屏快照）、相册/截图、定位/路线、快捷指令、系统分享 |
| **5. 语音、会议与硬件** | 无原生录音同步链路 | LiveKit + Soniox 实时会议录音转写，归档入夜间 Wiki | 全局 `fn` 听写 + ESP32 Home Link 局域网 IoT 发现桥 | 语音消息交互 | 手机/手表录音同步入库（会议纪要 `kind: meeting` + 全天随身录音复盘 `kind: day`） |
| **6. 冷启动与外部记忆导入** | 无冷启动导入 | **首日四源画像**：最近 6 个月/3000 封邮件 + 个人主页 URL + 上传简历文档 + 粘贴 ChatGPT/Claude 记忆摘要 | 一键导出提示词粘贴 + **100MB 跨平台聊天导出包（ChatGPT/Claude/Gemini ZIP）导入** | 预加载约 4,250 token 的 Git 托管个人档案 | Connector `History import` 按锚点回溯历史 + 本地外部笔记目录挂载 `kb.extra_dirs` |
| **7. 后台沉淀与上下文注入** | Dreaming 维护 `MEMORY.md` + 主题页 | 每晚 00:00 编译实体级个人 Wiki（客户/联系人/项目/主题）+ 主动打扰后 20 条消息隐式负反馈学习 | 7 个后台自进化循环（含每小时维护 `people/` 与 `groups/` 亲密度图谱、每日目标、夜间做梦） | Trusted Person 关系网络（按联系人信任等级控制跨人上下文协同） | 每 2 分钟四通道流水线维护 `~/.persona/data`（`chats/`、`people/`、`projects/`、`topics/`）+ AI 统一分拣 Inbox + 每轮用户消息前追加行级差量 `<persona-context>`（保 Prompt Cache） |

## 3. 各代表项目的关键设计机制

### 3.1 Linger：首日冷启动建档与隐式偏好演化
- **Onboarding 四源建档**（`apps/teamhub/internal/personalprofile/sources.go`、`internal/composio/context_sources.go`）：首次配置引导用户连接邮箱/日历/Slack/GitHub（其中邮件回溯拉取最近 180 天、最多 3,000 封）、填入个人网站、上传个人文档、粘贴外部 AI 记忆总结，首日生成五维个人档案（背景、沟通风格、工作方式、偏好、写作风格）。
- **已登录日常浏览器复用**（`docs/desktop-and-browser.md`）：通过扩展连接用户日常正在使用的已登录 Chrome，绕开无头浏览器反复登录鉴权问题。
- **隐式负反馈提取**（`docs/proactive.md`）：夜间回看每次主动通知后的 20 条用户互动，将吐槽、冷淡反应或作息冲突转化为持久免打扰与推送规则。

### 3.2 Muse：本机零 OAuth 直读与生活全连接
- **Mac 本地数据源直读**（`docs/devices/mac_app.md`）：利用本机客户端系统权限直接检索 Apple Mail、iMessage、Notes、Calendar、Reminders、Contacts 以及本地 WhatsApp 消息库，无需云端 OAuth 审批。
- **Android 通知流同步**（`subscriptions/device_syncs/subscription.md`）：对无开放 API 的第三方 App，通过手机系统通知栏流捕获实时事件摘要。
- **高频人物关系图谱**（`docs/self_improvement.md`）：后台按小时更新 `~/memory/people/` 与 `~/memory/groups/`，按互动亲密度排序人物上下文。

### 3.3 Instinct：专属代理邮箱与跨人信任边界
- **专属副邮箱（Agent Email）**：除连接主邮箱外，提供专门接收机酒行程单、账单收据、注册确认信的代理邮箱，低侵入获取高价值现实生活事件。
- **Trusted Person 网络**：显式定义配偶、家人、同事等关系边界，在群聊或跨 Agent 协调日程/转交文件时实施最小披露。

### 3.4 Persona：跨端节点中继、文件型知识库与保缓存快照
- **`node relay` 与 `PhoneTools`**（`docs/extensions/connectors.md`、`docs/apple/phone-tools.md`）：仅存在于本机的数据库（如 Mac 上的 `chat.db`）通过节点 RPC 只读暴露；iPhone 注册 `phone_*` 工具集，Hub 按需通过静默推送唤醒或走锁屏快照查询。
- **文件优先知识库**（`docs/assistant/knowledge.md`）：聊天、邮件、GitHub、录音统一落盘为 `~/.persona/data` 下的 Markdown 与元数据文件（正文默认保留 365 天），数据库与 `.search/` 仅做可重建索引，方便 Agent 直接用文件/搜索工具消费。
- **行级差量 `<persona-context>`**（`docs/assistant/assistant.md`）：不在 System Prompt 中放动态时间或未读状态，而是在用户消息前仅注入相比上轮发生变化的字段（时间/手机时区、今日会议、Needs-you 事项、待办），兼顾实时感知与 Prompt Cache 命中率。

## 4. Nano 后续候选方向（待逐项对齐）

1. **微信官方 iLink 聊天与富转发通道**（已启动 `feat-794-wechat-channel`）。
2. **iOS 客户端免付费账号可落地的原生感知与分享入口**（通讯录、日历/提醒、定位、相册/截图、录音、App Intents / 文档打开导入）。
3. **冷启动历史导入与个人邮箱（IMAP/Gmail/Outlook）接入**。
4. **Mac Node 本机原生数据源（Calendar/Reminders/Notes/Contacts/iMessage）与日常已登录 Chrome 桥接**。
5. **结构化人物/项目记忆目录（`people/`、`projects/`）与保缓存实时环境快照**。
