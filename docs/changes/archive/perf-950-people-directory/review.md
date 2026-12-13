# perf-950 同事目录与状态投递审查

## 范围与版本

- 目标为 preview/desktop-solo-all-phases。独立核对 02da0c287 至 5cba31b18，保留 bugfix-949 中的建群修复。同事页采用本次明确的新要求。
- executed_base: 1cd6b96f452eaccc9c5d72c4c63541db1ddf867f
- validated_at: d2e93c026d88ffada741ad05e02c796b025dfc94
- effective_base: 1cd6b96f452eaccc9c5d72c4c63541db1ddf867f
- effective_through: d2e93c026d88ffada741ad05e02c796b025dfc94
- 整体结论: Approved

## 审查结果

| 要求 | 能力与执行者 | 判断 | 证据与边界 |
|---|---|---|---|
| 归属、访问与状态投递 | change-code-review，perf950_review 独立审查 | pass | 目录、重连与实时事件均校验归属与可见范围。项目解散、PA 失去公开资格、会话撤销、主人停用和详情裁剪有测试。同步 preview 后相关代码未变。 |
| 目录能否按权限找人和联系助手 | product-journey-review，同一审查者独立重放 | pass | 隔离 IM 与 Chromium 中，点击同事、公开 PA 各创建私聊并进入对应聊天，均为 201。收回公开权限后搜索结果清空，清除搜索后也不再显示。复核两组 SQL 与浏览器记录，详见 M1-directory/progress.md。 |
| 归属可辨，其他入口状态正常 | frontend-experience-review，同一审查者实测和对照录屏 | pass | 1366×820 下保留同事名下的 PA 标签和助手资料箭头。目录未随状态改变。设置列表和详情侧栏仍能自动显示黄绿灰。 |
| 防止重新引入逐条读取 | potato-engineering，实施者验证 | pass | 先在旧版复现，再用目录身份契约、SQL 禁读断言、查询次数预算、实际页面与事件回归约束变更。 |

## Findings 与关闭

G1 无新增问题。设计阶段的状态适用范围和实测方法已在第二轮确认。大组状态集中变化前后均无额外 HTTP 请求，降幅来自服务端减少重复读取与合并搜索。其他入口仍使用共享用户流。

## 流程收口

- 开放问题 / pending / inconclusive：无。
- 最终契约校对 aligned，两个变更条目并入 docs/specs/im/web-chat-ux.md。受审版本后仅整理规范和归档。
- 保留本地隔离录屏、日志与两组数据。受控触发健康与权限变化。未实测原生桌面壳、iOS 界面、真实节点或公网性能。
- 临时 IM、浏览器、数据库已回收。保留独立分支和工作区，无部署。
