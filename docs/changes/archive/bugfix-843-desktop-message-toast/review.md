# bugfix-843: Review

## 范围与版本

- 本次问题见 [fix.md](fix.md)，长期契约见 [delta-spec](specs/im/desktop-client.md)。
- `executed_base`: `0dd485d4f0e03acde18fe3c38a4788e42ea0b751`。独立初审 `validated_at`: `fb18988447b390dd19f86f5c00c2e4d5f663c348`；复审 `validated_at`: `f4e5e5b9e4f7d5a6821bb6dedb1b5b462b473481`。
- 归档时 `effective_base` 与 `executed_base` 相同，`effective_through` 为 `f4e5e5b9e4f7d5a6821bb6dedb1b5b462b473481`；此后仅合并已审 delta 到 current spec 并归档记录，代码和测试未变，结论保留。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| Mac、Windows 仅停掉新消息浮层，保留 Web、未读、审批与原生路径 | `toast-review`，独立代码审查，full + closure | pass | 核对实际宿主平台上下文注入及两条消费路径；修前两端 DOM 红，定向红绿覆盖兼容审批，复审版本聚焦 61/61。宿主投递及点击导航仅代码核对，未操作真实桌面客户端或发送真实消息。 |
| Desktop 长青契约增量与最终行为一致 | `toast-review`，独立 corrected-delta | aligned | 新增 Desktop 专有 Scenario；与原生通知、资格、未读及审批规则合读无冲突。 |

## Findings 与关闭

- P1（confirmed，初轮范围回归 → 后续按用户决策调整）：初轮原范围为保留审批浮层，因此曾在 `f4e5e5b9e` 补齐无 hint 审批豁免。后续产品评审中用户明确指出桌面端不应保留应用内左上角审批浮窗，且核实实际运行时所有人工审批均落在聊天内（`work_permission` 无真实运行时生产者），已与用户对齐改为在 Desktop 端彻底停用全部 `InAppToast`（覆盖新消息、提及、Agent 回复、`chat_permission`、无 hint `permission.request` 及 `work_permission`），保留聊天未读预览、原生系统通知与 Web 浮层，并同步更新契约与定向回归测试。无存活 findings。

## 流程收口

- 应用内渲染以合成流和真实 React 组件核验，不作为 macOS 或 Windows 系统通知中心呈现证据。未启动真实服务或生产客户端；Windows 未做真机验证。
- 本地全量前端以默认并行初跑 1417 通过、10 项出现在等待或超时；以 `--maxWorkers=2` 重跑这 7 个文件，135/135 通过。远端完整 CI 随 PR 核实。
- 不部署、不安装、不合并；保留已提交的开发 worktree 待 PR 审查，确认合入后按项目规则清理。
