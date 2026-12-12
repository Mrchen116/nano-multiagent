# 非成员提及的显示与权限复核

## 范围与版本

- executed_base: `ff9ecef09c9138d73a02198ebaa51daff38358cc`
- effective_base: `ff9ecef09c9138d73a02198ebaa51daff38358cc`
- validated_at: `01ebf1a5a`、`4a187f265`（首轮含查询计数修订），`e12c0f661bcdc84399d7628f9a43b19ace80391f`（增量）
- effective_through: `e12c0f661bcdc84399d7628f9a43b19ace80391f`。之后仅归并已审契约和归档。
- G1 由独立审查者 mentions943review 执行，主 Agent 归集。[问题与实测边界](fix.md)。
- 集成核对时 develop 保持在首文档 ff9ecef09，之前已合入 #723。核对 PA 仍可按原格式提及会话之外的主人，IM 读取和 Web 仅显示查看者可见的名字，没有改变谁是成员、谁能发送或谁会收到通知。

## 审查结果

| 能力 | 判断 | 证据 |
|---|---|---|
| change-code-review | pass | 检查会话权限、联系人过滤、原文、查询次数、撤权和缓存。独立复跑 IM 16 项、Web 37 项，检查整段与增量差异。 |
| frontend-experience-review | pass | 1216×788 查看协作、刷新、搜索并返回。正文显示静态姓名，换行正常，只读提示清晰。 |
| product-journey-review | pass | 核对真实 IM 两名参与者、观察者身份、只读与搜索结果。另用受控权限事件验证撤回。 |
| 契约校对 | aligned | [Web 显示契约](specs/im/web-chat-ux.md) 只规定姓名显示与现有权限边界，无新增接口。 |

## Findings 与关闭

| 问题 | 首轮证据 | 增量复核 |
|---|---|---|
| G1-1 | contacts.changed 后正文撤回，列表与活跃搜索仍显示旧名 | e12c0f661 在目录变化时更新预览、重查当前搜索并取消旧结果。独立回放后正文、列表及搜索均从 @Eve 变为 @unknown。 |
| G1-2 | 搜索命中 20 个会话，取标题时又逐个解析未返回的末条预览，导致 21 次联系人候选查询 | e12c0f661 沿用读取权限，仅取标题和成员后按页补名。独立实测列表、搜索 1 条和 20 条各 1 次。 |

## 验证

本地证据 journeys/bugfix-943/FBKfrfjN。主流程在隔离服务使用受控协作历史，权限更新模拟使用受控 Web 响应与事件，查询计数使用真实内存 IM。无生产或原生客户端操作。

## 流程收口

- 总评：Approved
- 开放问题：无
- 最终 delta 校对：aligned
