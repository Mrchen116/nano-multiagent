# bugfix-962 独立审查与验收

## 范围与版本

- 按 [原始问题](incident.md)、[事后设计](design.md) 和 [契约增量](specs/im/agents-nodes.md) 检查新装创建、配置及 PA 代建。用户指定快修，尚待亲验。
- executed_base / effective_base 为 origin/develop `82e605000`。独立审查者 `/root/review962` 全审至 `59486035f`，再审修订和补充证据至 `7ea1cc1d2`。validated_at: `7ea1cc1d2`。effective_through: `7ea1cc1d2`。其后仅补记录，未跟踪现场与临时 XCUITest 不进 PR。
- 整体结论 Approved，限本单元范围。首轮 Changes Requested，两项 P2 已独立关闭。起初未取得的界面和真实模型证据已补审。

## 审查结果

| 要求 | 能力与执行方式 | 结论与证据 |
|---|---|---|
| 目录选择、首次创建、重试与契约 | change-code-review，独立全审与补丁复审 | 通过。Web 相关 151 项，修订后重跑 PA 相关 49 项。IM 50 项，含 CLI、ACP、无引擎、落库和丢回执恢复。用户主动清空旧配置的原有协议不变。 |
| 新建和配置界面 | frontend-experience-review，独立观察 | 通过。真实单模型节点 wt-one-23518 对照原版和修后 Web，选项从 2 变 1。双模型普通创建从空值变成具体预选，配置页保留另一模型。iPhone 模拟器同一节点的原生菜单从 3 项变为 2 项。 |
| 首次个人助手 | product-journey-review，独立观察浏览器操作和数据库 | 通过。wt-live-96638 上改选 Codex OAuth 后提交，实际 PA 已 active 且具体模型已落库。该次基线 IM 接受前端显式字段，视频结束时仍在准备，最终状态另查数据库。iOS PA 覆盖编译和草稿提交测试，未操作真机。 |
| PA 读取指导与推荐、代建 | agent-context-review + product-journey-review，独立亲读 DSH 轨迹和 IM 存储 | 通过。隔离真实模型会话 406a19a3 的 seq 26/29 读取创建 Skill，42/45 返回工具目录与推荐，裁剪后仍可读具体模型，57/58/61 创建 kapok962，65/66 送达结果。修后 IM 的 kapok962 和浏览器新建 f-model 均写入 deepseek:deepseek-v4-flash。 |

## Findings 与关闭

- F1（P2）代理管理已有助手从 Codex 切到内置，只传引擎且回执丢失时，写入的模型与重试指纹不符，出现 503 后误报 409。修订保留既有管理路径针对有效电脑默认的空模型语义，创建路径仍保存具体模型。复审者用内存库复跑隐式与显式两组，均在 503 后恢复为 updated，版本只增加一次。
- F2（P2）首次个人助手多模型菜单可能同时出现来自不同服务的同名模型。Web 与原生个人助手现在按服务名区分，提交原引用。重名模型改选与提交测试通过。两项均由 7ea1cc1d2 修正，无存活问题。

## 流程收口

- 作者补验将隔离节点 wt-fixed-13755 的默认模型改为 codexOAuth:gpt-6.2-sol 并重启，重新读取 setup 及两个助手 config，两个主模型仍为 DeepSeek。原生本地 XCTest 395 项通过、1 项需真机跳过，Swift Testing 72 项通过。
- 共享 Web 页面由桌面主窗口复用。未进行正式桌面安装、Windows 实机、iOS 真机和正式发行首聊验收。并行高负载时曾出现能力目录 504，待目录就绪后重试通过，未修改产品超时。
- 前后截图、浏览器录像和脱敏读回记录保存在本工作树 `.e2e-962-evidence/index.html`，不提交。临时服务、独占模拟器、数据库和原始轨迹由本会话在证据归集后回收。保留 Draft PR 工作树。
- 尚未取得用户亲验，未归并长期契约或归档。归档检查待亲验后补齐。无历史迁移、合入、部署或正式包发布。
