# refactor-947 集成审查

## 范围与版本

- 本次问题与需求/设计位置见 motivation.md、design.md 的 M1 与 G1。
- executed_base: ed3b3e789021282e7242b1a17daf2605928fc119
- validated_at: e7ff63042bbaab2712a39b9c7a04a318beebcfd8
- effective_base: ed3b3e789021282e7242b1a17daf2605928fc119
- effective_through: e7ff63042bbaab2712a39b9c7a04a318beebcfd8
- 整体结论: Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 双亲合成与契约 | change-code-review，G1 独立审查者 preview_integration，full 与 closure | pass | 共同基线 6ef665a0a，preview ed3b3e789，develop f36daa72e。保留历史读者查询四个参数、按人解析提及、单团队资格与项目群可见性。IM 七个文件 55 例、遥测授权及故障 26 例。iOS 修订见 G1-1。 |
| 设置状态、手填模型与撤权 | product-journey-review，G1 独立实测 | pass | 临时 IM 与 Chromium。列表和侧栏同一助手从原版绿绿灰变为黄绿灰，恢复与离线均经实时流。管理员停用成员后该成员及助手从目录消失，详情回到不可访问。改手填模型后受控节点只收到 ID。未连接外部厂商。 |
| 可辨识性与操作 | frontend-experience-review，G1 独立实测 | pass | 1366×820 列表与侧栏头像状态可辨，电脑仍单独展示，行布局和操作位置保持。1366×940 模型编辑保留代理入口。无新增布局设计。 |
| 历史错误保护 | potato-engineering，主执行者自检 | pass | 漏交健康字段触发类型错误，写死空值引发三条实际视图用例失败。Web 19 个文件 368 例通过。共享契约变更触发七类 CI 范围。 |

## Findings 与关闭

- G1-1 WARNING。首轮审查截至 b5a17f2fb，结论 Changes Requested。iOS ChatStore 在撤权前等待身份刷新。修订 e7ff63042 先处理联系人，完整失效和团队事件才更新身份。模拟器 ContactDirectoryPagingTests.swift 新断言修前为 1 次，修后为 0 次。独立审查者读取两次 Xcode 结果，复核无差量团队投影、分页撤权与模型选择共 14 例通过，关闭 G1-1。未验证真机或慢网 UI。

## 流程收口

- 重要目标和关键设计覆盖了本次合并交集，独立存量问题列入另交的全仓检查结果。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对为 aligned。保留已有单团队、非成员提及和运行状态约定，集成本身 no spec delta。
- b5a17f2fb 只补 Web 测试，e7ff63042 只改 iOS 及对应测试。保留 eb062a5cc 的浏览器录屏和实测证据。归档只改本单元文档。
- 关键旅程录屏采用预览原版和集成后同一宽屏路径的前后对照，随交付说明提供。
- 临时服务、浏览器与数据库已回收。模拟器与专属构建目录由主执行者收尾。仅向 preview/desktop-solo-all-phases 交付，不部署。
