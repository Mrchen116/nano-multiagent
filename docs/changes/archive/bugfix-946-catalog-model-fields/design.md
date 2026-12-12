# bugfix-946 模型 ID 编辑的完整字段转换

对齐 [incident](incident.md)。初版 Web 修复 689a98c4a 已在独立实施分支，未交付。因审查新发现升级为 Full，本设计覆盖首版及接下来的修正。

## Changelog

## 现状分析

### 涉及范围

Web 的 model-service-editor、model-select、ModelsPage 回归；iOS 的 ModelServiceModel、ModelServicesView 和 ModelServiceContractsTests。两个客户端都把编辑结果发给已有节点 setup，节点不应猜测哪些值是旧模型自动填入的。

### 既有约束

[模型服务](../../../specs/im/agents-nodes.md)、[原生模型服务](../../../specs/im/ios-client.md) 保持手填入口、验证后保存、失败保留草稿。模型 ID 是请求标识，目录 name 映射 display_name，不填内部引用 name。保持其他行和自定义服务、能力验证、推理配置与默认模型。不改变传输或模型可见信息。

### 可复用能力

保留 689a98c4a 中完整 CatalogFields 和单一 catalogFields 映射、Swift 原有 catalogModel.draft 和行 editorID、既有保存编码。现有 Web 点击与键盘输入可区分，Swift 有独立目录菜单。恢复这两类意图的区分。

### 相关历史

feat-588 支持内置目录及手填，feat-910 更换选择控件。G1 在首轮关闭前发现逐字前缀、同项复选和原生端三个缺口，均归 M1 修正。

## 关键决策与数据流

- 目录点选（含重新选同一项）直接完整填入目录默认值。键盘输入一段 ID 最终未命中时，使用这次输入开始前的手填覆盖，不能把输入过程中短暂命中的目录当作下一次判断的原始值。Web 仍支持键入完整目录 ID 时自动显示该项能力。其他字段编辑、换行、显式选择均结束上一次输入的临时状态，临时状态不序列化。
- 完整快照和旧目录逐字段比较，未改过的默认值清空，不同的已编辑值保留。历史数据没有字段来源，已有值恰好与原目录相同按默认值处理。目录缺失或自定义服务不猜测来源，保留已有值。保存仍走已有校验及 ID 去首尾空白。
- 原生文本编辑只在离开旧目录时清理一次。后续输入不从中间 ID 重新认定来源。显式菜单选择复用原完整转换。临时编辑状态不进入请求，不改编辑行身份。
- 变更只改草稿处理，未改视觉和交互入口，无新原型。回退时整体还原本单元实现，不迁移已存数据。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 真实页面和隔离 IM，受控节点，核实模型字段 |
| Desktop (macOS) | shared | 相同 Web 表单和序列化，类型检查和页面回归 |
| Desktop (Windows) | shared | 相同 Web 表单和序列化，类型检查和页面回归 |
| iOS | native-sync | 原生编辑绑定与实际 Codable 请求，模拟器实际手填与菜单重选，运行 ModelServiceContractsTests |
| Node (macOS / Windows / Linux) | platform-exempt | 无节点实现和协议变化 |

## 本次审查安排

| 编组 | 问题 | 能力及阶段 | 证据 |
|---|---|---|---|
| G1 | 三项审查发现、实际消费、同项重选与前缀、合法覆盖、平台一致与契约 | change-code-review、product-journey-review、frontend-experience-review，提交后 | 对照受控请求、浏览器截图录屏、Swift 原生模型测试和实际绑定 |

关键旅程录屏为 Web 1366×940 原速前后对照，覆盖单项目录改为手填、重选同项恢复默认值，以及两项目录有覆盖值时逐字输入 text-mini-private。iOS 在专用模拟器用原生入口连续手填、菜单重选和再次手填保存，用截图与转发记录复核。

## 契约层增量 (delta-spec)

no spec delta。恢复既有目录选择与独立编辑保证，未改变厂商、节点、权限与协议。

## Runbook for Reviewer

无常驻服务变更。基于 Web Vite 构建，仓外 compare.mts 以随机端口启动真实 IM，注册隔离用户，受控节点目录回执，Playwright 登录操作后自动停服并回收。无真实厂商密钥前置。复核 Web 表单和 IM 转发字段，检查 Swift 绑定，核对 Xcode 模拟器 ModelServiceContractsTests 编码证据。仅证明至节点输入边界。

同一 G1 由独立审查人核实生产表单→IM→受控节点的整个结果。compare.mts 使用 vision-pro 单项目录；prefix.mts 增加 text-mini，先改 Team model、64000、4096 和纯文本，重新点选 Vision Pro 检查默认值恢复，再改四项并逐字输入 text-mini-private，检查中途与最终的草稿及保存请求。Enter 确认选项与点击均属主动选择。iOS 用同一个隔离 IM 服务和两项目录，在专用模拟器中登录账号，经我的→模型服务→测试电脑→添加服务，选内置提供商、手动编辑 ID 后重选目录项，再手填提交。审查实际画面中的可理解性与字段变化，结合收到的请求判定未勾选和未提供的区别。保留独立驱动、截图、原始请求摘要、版本与可复跑命令，审查完成前保留服务、构建和设备。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-catalog | 保留独立编辑并清理继承值 | 无 | 单组 | Web settings/models 及 iOS Features/Me 与相应测试 | [reviewer] 离开目录、前缀手填、明确点选、保留用户改值与空态。[worker] 两组 Web 连续操作和转发、原生编辑重选画面与请求、Swift 模拟器测试、编译和三项原发现的反例取证。 |
