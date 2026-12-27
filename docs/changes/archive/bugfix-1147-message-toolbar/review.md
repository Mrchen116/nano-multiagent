# 消息操作栏独立审查

## 范围与版本

executed_base 和 effective_base 均为 289ada3f540bcb44b3378f78149c1b270d52d587。
validated_at: 21baa8c40bd62397a4c3243553f27a81f663fd12。独立 reviewer toolbar_review 完成全量及增量审查，最终 Approved。随后仅记录审查与归档。

## 审查结果

| 问题 | 能力与执行者 | 判断 | 决定性证据与限制 |
|---|---|---|---|
| 正文和动作边界 | change-code-review，独立 reviewer | pass | 共享气泡外定位，顶部翻边，悬停或聚焦期间监听所属滚动区，离开和卸载清理；未改复制、引用、附件或触摸菜单行为。 |
| 实际阅读与操作 | frontend-experience-review，独立 reviewer | pass | 隔离 IM 与实际 Web 1024×697 附件预览后选字，话题 Tab/Enter 引用，1024×425 滚动后一击回复。组件检查主聊、话题、短消息、代码复制与顶部操作。 |
| 回归 | 作者自测 | pass | 14 组 Chromium 组件场景，链接含普通及邮件地址。消息区、附件、分支、话题与选区五组 Vitest 170/170，前端类型检查通过。 |
| 当前保证 | 独立契约复核 | no spec delta | 恢复 web-chat-ux 正文选择优先和按需发现动作的既有要求，无协议或平台行为变化。 |

## Findings 与关闭

首审 bde551eed 发现 P2。鼠标保持悬停并滚动时栏顶被裁约 15px，按下按钮后才翻边，首次点击落空。21baa8c40 补滚动更新与解绑，独立复验同一条消息和滚动路径，按下前后按钮位置一致，首次松开即进入引用，主聊和话题组件均首击成功。

## 流程收口

- 开放问题：无
- 原始证据和短录屏保留在本机 toolbar-fix 目录，独立复验见 review-21baa。共享 Web 交互用 Chromium 验收，未实测原生客户端。
