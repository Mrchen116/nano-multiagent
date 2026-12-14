# bugfix-977 历史卡片容错审查

## 范围与版本

- executed_base: b1495be56
- validated_at: ea1b57bf7
- effective_base: 8afca2a02
- 初审 06fda5cae，修复后由同一独立审查者复验。
- 范围见 [问题](fix.md) 与 [事后设计](design.md)。整体结论为 Approved。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 单张损坏与混排 | change-code-review，cardreview 独立审查 | pass | interactive-messages.test.ts 以 Fastify 真实回环请求验证摘要分页、定位、话题和详情，原正文与游标保留，损坏快照缺省 |
| 正常卡片与私有数据 | change-code-review，cardreview 独立复验 | pass | 同一 SQLite 记录在随机取值 0、0.99、0 时，历史和草稿均为 200，保留公开源码，排除私有注册表和草稿 |
| 发布重试 | change-code-review，cardreview 独立复验 | pass | 原请求复用回执，改正文为占位文本时返回 409 |
| 最终契约增量 | change-code-review，cardreview 独立校对 | aligned | design.md 的 Canonical 文档影响对应 MessageRecords、Interactions 和 Messaging 的读写路径 |

## Findings 与关闭

- R1，已关闭。读取时重新求值导致正常卡片显示不稳定。ea1b57bf7 提取纯结构解析，写入继续执行完整校验。独立复测同一记录的历史与草稿均稳定。
- R2，已关闭。显示文案干扰纯卡同键重试。ea1b57bf7 改为对比持久正文，独立复测原请求与变更请求均符合预期。

## 流程收口

- 开放问题：无
- 本地 Node 24.22.1，10 个文件 98 项通过，IM Server 类型检查通过。独立审查确认两处回归修复后契约一致。
- 隔离数据库与临时 HTTP 端口仅用于服务端回归，测试结束后关闭。未改前端，无新客户端交互录屏。未在生产部署此修复。
- 2026-12-14 用户明确确认「认可上述结果，可以归档」。验收依据为隔离 HTTP 结果，不代表生产验收。
- 同步 develop 至 8afca2a02。相较 b1495be56，#757 涉及 ACP、工作注册恢复和 Windows CI，不改变 IM 消息卡片、历史响应或发布身份。原独立代码结论保留。
- CI 增量复审 d54e6ad74，cardreview 独立裁决 Approved。PA 群聊寻址用例补齐生产快照必填的 source_summary、state 和 fields，原断言不变，3 文件 38 项通过。后续同步 develop 2a961f0ba 仅新增桌面更新链路，不改变历史读取、互动快照和授权逻辑。
- CI 追加复审 5e5cdc042，cardreview 独立裁决 Approved。运行 49242543530 的两次后端检查在 Work 恢复测试建数时命中 SQLite 写锁，该测试辅助连接的等待上限从 0 调到 5000 毫秒，生产设置与断言保持不变。Node 24.22.1 连续三次通过，IM Server 类型检查通过。同步 b72e4857d 的检查进程恢复改动不影响 IM 消息读取。
