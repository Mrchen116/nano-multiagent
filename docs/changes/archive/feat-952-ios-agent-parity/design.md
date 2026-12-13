# feat-952 原生同事与助手 — 技术方案
## Changelog

## 现状分析
95b3b1d85 已有 SwiftUI 四栏、联系人增量、工作与配置页、创建草稿、账号裁剪和签名服务。桌面 Web 的同事与签名体验还没有接入原生；隐藏单线程与审批已落地。

## 架构总览
在 Native TabView 增加同事，保留原有 tag；复用 IMClient 的 people、contacts、me、config 及客户端通知，SwiftUI NavigationStack 导向个人资料、助手、聊天。仅公开字段进入联系人，旧端字段可缺省。不以本地权限替代服务端裁决。

## 关键决策
同事按人分页，独立读取真人详情，自己同序；登录态更换与明确撤权后废弃旧响应。助手目录保持分页搜索、PA 绑定与 owner_user_id 优先归属。自己的设置继续使用版本化保存与冲突处理，能力和自动化复用已有编辑器，按入口限定作用域。签名模式与旧介绍分离，未触碰不发布，清空停止自动。离开确认与系统返回、关 sheet、切 tab 协调，保留现有草稿和会话路由。工作内容仅来自已有可读取数据；没有对应运行能力时不展示虚假入口。

## 接口与数据流
GET people、people/:user_id、contacts；PATCH me 省略未改签名，清空传空串；配置读取 signature、signature_source/status，仅显式操作传 signature_mode，手填借用 description。客户端支持旧字段，遵循 IMHTTPReply 与已生成校验器，禁止绕过 IMClient。仅普通全局 DSH/Claude 支持自动签名。不新增模型上下文或后台轮询。

## 前端原型
沿用 Crewden 色彩与圆角、原生导航、Dynamic Type、SF Symbols 和系统返回。手机纵向示意：
- 聊天 / 同事 / 任务 / 智能体 / 我的。仅团队有同事；同事 → 搜索 → 真人行 → 头像与姓名、签名、发消息、个人助手、TA 的智能体。聊天头像打开名片。
- 智能体 → 搜索、我的/团队、分组列表 → 名字与签名、发消息和齿轮 → 概览 / 工作 / 能力 / 自动化。访客仅资料和获准工作。无大幅重复插画。
- 创建 → 头像、名字、ID、角色与电脑、工作区、引擎和更多设置，键盘不遮挡操作；资料页签名位于昵称下方。
- 实际同一 iPhone 模拟器与独立测试团队采集基线及新版。原来无独立主页则展示原入口并注明。不得用 Web 或示意图冒充。

## 五端对齐矩阵
| 平台 | 处置 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 已由 feat-942/951 实现 |
| Desktop (macOS) | platform-exempt | 共用已交付 Web |
| Desktop (Windows) | platform-exempt | 共用已交付 Web |
| iOS | shared | 原生构建、测试、截图与真实操作 |
| Node (macOS / Windows / Linux) | platform-exempt | 现有协议不变 |

## 本次审查安排
| 编组 | 能力 | 问题与证据 |
|---|---|---|
| 代码与契约 | change-code-review | 权限、签名与写入、离开保护、测试及 delta |
| 原生旅程 | frontend-experience-review、product-journey-review | 模拟器真实登录、找人、管理与编辑、前后画面、录屏 |

## 契约层增量 (delta-spec)
见 specs/im/ios-client.md，原生使用已发布的业务契约。
## 风险与回退
不改服务和存储，旧字段缺失时不回填或发布私人内容。回退仅客户端。
## 一次性部署迁移
无。
## Runbook for Reviewer
独立 daily IM 与 Gateway、iPhone 17 iOS 26.4，XCUITest 通过真实 UI 查看前后同一对象。测试账号及服务不复用生产。
## Milestones
| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 原生端到端对齐 | Gate 2 | 同期 | iOS | 构建、授权与交互回归、独立审查和真实模拟器 Compare |
