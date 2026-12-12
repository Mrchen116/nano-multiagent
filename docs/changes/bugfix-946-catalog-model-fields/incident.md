# bugfix-946 更换模型 ID 时移除旧目录模型自动填入的名称和能力

## Relations

Related: refactor-945、feat-588、feat-910。

## 原始报告

> merge，然后把全仓扫描的问题一一修复

## 现象 / 复现

[refactor-945 的初筛](../archive/refactor-945-agent-presence/M1-presence/progress.md) 命中四处模型字段组装。目录的 name 转为 display_name 是正确映射。沿实际输入继续查到保存时发现，离开目录选项时，旧模型的自动值仍跟随新 ID。

在 9a9cda3b8 的等价产品树 65ecaff1d 上，分别用 ModelsPage 测试和隔离 IM + Chromium，以受控节点返回一个带图片能力的内置目录项 vision-pro，显示名 Vision Pro，上下文 256000，输出上限 16384。用户在设置里新增内置服务，选中整段 ID，键入不在目录的 text-mini，点击测试并保存。四个旧值同时留在界面和 IM 转发的 models[0] 中。该实验检查发给节点的请求，未向模型厂商发请求。

预期是在目录中切换时采用所选模型的名称和能力，转为手填 ID 时清除旧目录自动值，不把无依据的能力交给测试保存。保留用户已有的独立编辑、同服务的其他行、自定义 API 的手填内容。模型 ID 和名称保持分离。

## 根因

[首次接入与日常模型管理](../../specs/im/agents-nodes.md)共用编辑器。[feat-588](../archive/feat-588-model-service-management/design.md) 要求保留已有配置并支持目录和手工编辑。`eff9d6daf` 最初实现查不到目录项时只传 ID，浅合并沿用其他字段。`2d58e2176` 替换控件后沿用了这一行为。初始化、首次接入、键盘输入和选择各自重写一套目录字段。可选属性让只更新 ID 的补丁可以编译。现有用例覆盖切换到第二个已知模型，未覆盖离开目录后保存。

## 扩大复现与影响范围

本单元起初按 Web lite 实施。对 689a98c4a 的独立 G1 审查确认原故障外还有三条需覆盖的路径，现升级为 Full，在后续修正前独立审查设计。首轮并未覆盖原生端。

- 逐字手填 text-mini-private 时，中间命中的另一个目录项 text-mini 会覆盖用户此前已单独改过的四个字段。原实现最终保存错误目录值，首版修复则清空了所有覆盖。
- 689a98c4a 中主动重新点选当前模型不再重填目录值。基线允许借此恢复默认值。
- iOS 文字框只写入 ID。原生草稿真实编码保留了 vision-pro 的名称和能力，复现相同原因。用户可能给节点提交与新 ID 不符的配置，未发现需要自动更改已保存数据的证据。

## 修复方向

区分手填过程、明确点选与已有手动编辑。使用同一组输入核实 Web、Desktop 共用页面和 iOS 草稿到请求的转换。保留自定义 API、非目标行、现有验证流程和默认模型。

### Requirement: 新 ID 不携带旧目录默认值

#### Scenario: 离开目录
- **WHEN** 用户将已选目录模型的 ID 改为目录外 ID 并提交
- **THEN** 表单和提交值均不继承旧目录自动填写的名称、上下文、输出和图片能力。

#### Scenario: 部分字段已由用户编辑
- **WHEN** 用户修改部分模型信息后，逐字输入另一个手填 ID，中途恰好经过完整的目录 ID
- **THEN** 最终保留单独编辑的值，其他旧默认值清除。其他行和自定义服务不变。

#### Scenario: 主动重新选择
- **WHEN** 用户在目录中重新点选同一项或改选其他项
- **THEN** 所选目录的名称和能力重新生效。

## 横向审计

下表按 6ef665a0a 扫描顺序记录，合并前在 65ecaff1d 复核消费者。行号为初筛位置。检查的是缺字段是否违反实际消费约定。

| # | 位置 | 字段与决定 |
|---|---|---|
| 1 | IM install.ts:83 | 本地清单检查主动排除 officialReleases，避免把远端命中当成本地发布。保留。 |
| 2 | IM messaging.ts:691 | 外部来源只接收用户消息字段，不能透传 task_cards、system_notice、interactive、interaction_reply、personal_source。保留白名单。 |
| 3 | IM worker-permission-cards.ts:57 | pending 由中心创建，决定和决策人后置；原始请求说明在 question，reason 还用于答复或失效。保留。 |
| 4 | Node model-setup.ts:233 | selected.id 在外层模型已显式传递，命中的是可选推理描述的内层对象。保留。 |
| 5 | DSH dreaming.ts:697 | extract 子任务在 opened 获得独立 handle，finally 释放，不能复制父句柄。保留。 |
| 6 | PA heartbeat.ts:123 | session.lookup 读取既有输入证据。admit 前后校验代次，提交完整 intent。保留。 |
| 7 | PA single-thread.ts:961 | 生命周期由 admission 和 executionPayload 写在外层，嵌套权限问题不重复填充。保留。 |
| 8 | PA work-projection.ts:117 | 跨页压缩摘要只需关联 ID、时间和 token 数，surfaceOp 不是此处消费输入。保留。 |
| 9 | PA worker-approvals.ts:72 | 外层携带经核验的 revision，回答时匹配原消息和原代次。保留。 |
| 10 | trajectory-ui navigation-model.ts:74 | 有原工具单元的按 callId 关联，独立执行项由 runId 和 launchRuns 标识。保留。 |
| 11 | Desktop desktop-server-bar.tsx:55 | 手动切换服务器合并启动上下文，保留已有 platform。 |
| 12 | Desktop desktop-server-switch-modal.tsx:37 | 接收上下文变动也是局部合并，平台不变。 |
| 13 | Desktop desktop-server-switch-modal.tsx:92 | 确认切换时只更新连接相关字段，保留平台。 |
| 14 | Web auth-session.ts:429 | OAuth 交换后前端会话仅持有 access_token 和用户，禁止把刷新凭证补入。 |
| 15 | Web conversation-sidebar.tsx:421 | x、y 已映射到 CSS left、top，无遗漏。 |
| 16 | Web model-service-editor.tsx:131 | 目录初始行是旧值来源，统一生成可编辑字段。 |
| 17 | 同文件 :454 | 首次接入选择也复用目录转换，保持原行为。 |
| 18 | 同文件 :471 | 手填离开目录只改 id，已复现旧值串入新模型。修正转换。 |
| 19 | 同文件 :475 | 点击目录选项走同一转换，避免分支再次分叉。 |
| 20 | Web task-graphs-page.tsx:115 | columns 由渲染子树遍历，不能写进 CSS 尺寸对象。保留。 |

其他入口对照执行了 6 个前端文件 71 例和 12 个后端及轨迹文件 97 例。包含 Dreaming 的套件在测试子进程移除宿主注入的 GIT_CONFIG_COUNT 后通过。原始失败为 Git 缺少配套配置键，任务摘要已成功抽取，与子句柄无关。未改宿主配置。
