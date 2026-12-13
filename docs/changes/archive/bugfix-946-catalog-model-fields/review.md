# bugfix-946 模型目录字段与手动编辑

## 范围与版本

- executed_base: 87b23db1b
- validated_at: 4e381ea1c
- effective_base: 87b23db1b
- effective_through: 4e381ea1c
- 整体结论: Approved
- 对照 [incident](incident.md)、[design](design.md) 和 [M1 证据](M1-catalog/progress.md)。首版实现 689a98c4a 基于 9a9cda3b8，独立审查 catalog_review 提出修订。Full G1 最终由 catalog_final 独立审查集成树。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 字段来源与保存边界 | change-code-review，catalog_final full | pass | 检查初始化、首次接入、原生编辑绑定、手填、点击与 Enter、setup 序列化、IM 和节点消费。输入中的暂态信息不随模型发送。既有值等于目录默认时按继承判断。 |
| 从用户操作到测试节点 | product-journey-review，catalog_final full | pass | 对照两套 Chromium 前后录屏及节点收到的字段，独立重走鼠标重选与键盘确认。新 ID 无旧值，经过临时匹配的独立覆盖完整。对照原生真实手填、重选、再次手填与保存请求。受控节点回执不证明真实厂家连接和节点持久化。 |
| 字段变化和可编辑性 | frontend-experience-review，catalog_final full | pass | Web ID、名称与展开能力位置稳定，空态有可选与默认提示。原生键盘上方能保存，重选后恢复原名，再次手填显示可选提示。图片未勾选不等价于请求显式 text，已查转发。 |
| 集成与其他候选 | change-code-review，catalog_final 集成审查 | pass | 9a9cda3b8 至 87b23db1b 的联系人和提及变更不改变模型设置。核查 gateway、IMClient 及扫描位置变化，复读其余 16 处。测试证据见 M1。 |
| 契约 | change-code-review，catalog_final | no spec delta | 恢复既有模型服务选择、手填、验证和回退的语义，无新权限、接口、模型策略或随包技能要求。 |

## Findings 与关闭

- G1-1 closed。主动编辑后的 text-mini-private 中途匹配 text-mini。Web 改为从本次输入开始的行恢复用户值，独立验证请求完整。
- G1-2 closed。同项重选恢复默认值，鼠标和键盘确认均由审查人验证。
- G1-3 closed。Swift 模型绑定、原生 UI 和编码用例共同验证新 ID 不携带旧目录信息，支持菜单重选。

## 流程收口

- 覆盖范围为上述全部目标和三项原始发现。无存活 findings。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta。4e381ea1c 后仅归档和报告，原审查证据有效。
- 录屏与说明：仓外 journeys/catalog-optional-fields，Web 1366×940 原速两组对照，另有模拟器实际截图与转发日志。未实测独立桌面宿主或真机。
- 资源：驱动已停服并清理数据库，专用模拟器已删除。保留证据和开发 worktree 供后续交付，合入后按项目规则清理。
- 交付：本地提交及审查闭环，后续合入与部署单独授权。
