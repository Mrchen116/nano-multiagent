# bugfix-977 As-built Design（事后形成）

## 实现范围

IM Server 已存消息的读取与对应互动入口。

## 最终结构

列表、定位、详情、话题经 MessageRecords.projectMessage。Interactions.message 返回 undefined 表示无卡，null 表示存储损坏，正常返回白名单字段。publicCard 复用现行 HTTP 字段契约与静态语法检查，核对保存的源码和动作表，不重新执行动态表达式。发布仍执行完整校验，同键重试对比持久正文。source 拒绝损坏卡片，发送时的可选私有背景跳过坏卡。publicSnapshot 仅返回契约解析后的字段。

## 关键决策

在单条数据边界处理错误，保留原消息、排序和游标。额外解析仅用于有卡片或提交的消息。

## 失败路径、风险与回滚

数据库和授权错误仍向上传递。无迁移或旧版兼容。回退代码会恢复坏卡导致整页失败的风险。

## 与初始意图的差异

增加对提交快照损坏的隔离。未扩展至其他类型的消息损坏。

## 本次审查安排

独立 change-code-review，核对现行响应及交互权限。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | HTTP 历史分页返回普通正文 |
| Desktop (macOS) | shared | WebView 使用同一历史响应 |
| Desktop (Windows) | shared | WebView 使用同一历史响应 |
| iOS | platform-exempt | 现有普通正文及可选卡片字段，无需新增解码逻辑 |
| Node (macOS / Windows / Linux) | platform-exempt | 节点协议和生命周期不变 |

## 验证定位

见 fix.md。仅服务端 HTTP 实测，未做客户端实机验收。

## Canonical 文档影响

已归入 [会话与消息](../../../specs/im/conversations-messages.md) 的损坏互动卡片条款。
