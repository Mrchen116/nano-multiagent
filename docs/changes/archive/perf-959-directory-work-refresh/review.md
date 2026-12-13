# perf-959 通讯录与助手工作页刷新审查

## 范围与版本

- 范围见 motivation.md 与 design.md 的 M1-refresh。独立审查者 review959（G1，full），主执行者汇总。设计审查见 design-review.md。
- executed_base / effective_base 为 de596407056989e38535f2e5a9e3de00120bcb22。
- validated_at: b8f84dc4194380ea823a2eb26a753132edc72170
- effective_through: b8f84dc4194380ea823a2eb26a753132edc72170
- 审查覆盖全部产品代码和回归测试。首次派工长 SHA 误录，审查者在实际 checkout 核实并按该 HEAD 完成，报告和归档不改变受审行为。
- 整体结论 Approved。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 权限、检索、PA 和设备时效、派工历史与恢复 | change-code-review，review959 独立 full | pass | 检查服务端授权后批读健康、按查看者脱敏、同一匹配条件、当前账号查询及增量撤权、快照来源、可见性与续页。保留时间窗和授权失败处理。 |
| 小、大目录，空闲与突发成本 | performance-review，review959 独立 full | pass | 核对三轮原始记录和小目录补测，详见 [度量](M1-refresh/measurements.md)。300 个助手完整查询 619→75 条 SQL，输入额外请求 39→0，工作事件前台 5→3、后台 5→0，空闲 PA 重写 2→0。RSS 受并行负载影响，补测大目录峰值高 7.77 MiB，GC 后堆接近，未证明内存或物理 I/O 减少。 |
| 从新聊天进入私聊、加载更多、撤权及断线 | product-journey-review，review959 独立 full | pass | 在真实构建与临时 IM 正常登录复跑。菜单检索、清空、私聊与末项通过。另挂起初次目录，后页联系人可经服务端搜索，释放清空后 55 个候选，后续检索无请求。挂起旧续页后隐藏再切回，释放后只补一次新续页，首项保留、末项更新。核对真实 WS 的撤权/恢复和断线补齐。未启动宿主、真实模型或公网服务。 |
| 契约与范围 | change-code-review，review959 独立 full | no spec delta | 搜索条件与权限、状态含义、进度和可达性保证不变，无新接口或模型输入。未触及消息、未读、回执、任务图、定时与执行侧。 |
| 构建及风险扩展 | 主执行者自检 | pass | 共享契约及 IM 构建、Web TypeScript 与 Vite 构建、pnpm check:client-contracts、团队成员 Chromium、IM 24 项、Web 86 项及运行时依赖 16 项通过。未在本机并行运行全仓 CI。 |

## Findings 与关闭

无存活 findings。实施中生成检查发现 schema 模块影响原生校验文件，另一次包根导出引入 Node crypto 导致浏览器构建失败。最终使用设计中的 im-chat-http 公开入口，重新构建和校验通过，原生文件无差异。

## 流程收口

- 重要目标和关键设计覆盖 M1-refresh 全部退出标准。以实际 HTTP、SQL、写入和恢复核验，不外推用户机器极限。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对为 no spec delta。无需部署迁移、内置 Skill 或其他客户端更改。
- 交付前 change-merge 集成检查核对远端 develop 与基线相同。联系人消费、PA 快照和 Work 可见性经独立审查覆盖；共享聊天页仅改 PA 快照，未动列表、话题或任务图。后续只有记录与归档，保留结论。
- 关键旅程录屏为 de5964070 和 b8f84dc41 的 Web 正常登录搜索、私聊与派工，随交付回复提供。
- 已关闭独立浏览器和两版回环服务，临时目录在本轮交付后回收。仅保留交付证据及待审工作树。
- 交付到 develop 的独立 Draft PR，跟进远端 CI。合并、部署和发布不在本轮范围。
