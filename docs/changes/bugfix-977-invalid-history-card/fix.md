# bugfix-977 历史互动卡片损坏时保留整页消息

## Relations

- Related: feat-617-agent-interactive-responses

## 原始报告

用户原话「旧数据不用兼容，你可以帮我直接一次性改库。但是长期可靠性一定要做，开个thread快修。」本单只处理长期可靠性，单条畸形互动卡片不能让整页聊天历史不可用。现场报告为 2.8.0 b1495be56 最近 50 条中一条 catalog_version 非法。

## 现象 / 复现

通过内存 SQLite 和本机随机端口 Fastify 请求历史，修前 listMessages 返回 500，错误指向 items.0.message.interactive.catalog_version。

## 根因

feat-617 将公开 UI 和私有草稿隔离。写入检查只保证当时存入的卡片，Interactions.message 信任历史行，MessageRecords 直接解析提交 JSON。前者把问题推迟到整页响应校验，后者可能在构造消息时抛错。现场旧版卡片与当前协议不匹配。

## 本次审查安排

独立 change-code-review 核查混排、隐私、提交限制和 HTTP 证据。服务端故障用请求断言复现，无客户端改动或录屏。

## 修复

按当前协议逐条投影。无效卡片保留正文，空正文显示「互动卡片不可用」。拒绝继续交互。损坏的提交快照按缺失处理。保留现有写入和整页校验。

## 验证

apps/im-server/tests/interactive-messages.test.ts 真实回环 HTTP 覆盖摘要分页、定位、话题、详情及损坏 JSON。独立审查发现动态动作求值与同键发布重试两处回归，均在 06fda5cae 上补测复现。改为读取时只做结构检查，重试对比持久正文。Node 24.22.1 下卡片文件 22 项、含该文件的 10 个相关文件共 98 项通过，IM Server 类型检查通过。未操作生产数据。
