# feat-939-global-engine-recovery Review

## 范围与版本

- 针对 [需求 A–H](spec.md) 和 [设计及 P0 补充](design.md)，含先验证后切换、故障中恢复、卡片终态及跨端交互。
- executed_base 为 346275498，初审 validated_at 为 9045f0919，集成复审 914be3400。最终 effective_base 为 a7445c067，产品代码为 e085b5e65，测试补验至 6b1e26c91。
- effective_through: `6b1e26c91`
- 整体结论 Approved。此结论为工程与专项审查，用户仅确认方案，尚未亲自验收产品。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| A–E 故障隔离、重试归属与后台保护 | change-code-review 独立 code_review，差异审查及真实运行复验 | pass | 3f0ec35ea 实测两端混合输入均拒绝中断，原定时输入正常完成。450 ms 截止后拒绝交接并保留同一排队 ID。3b121289c 复查会话占用与能力占用分离。 |
| F–H 候选校验与应用 | change-code-review 独立 code_review，含 e085b5e65 窄复审 | pass | 验证凭据按配置一次消费，核对拒绝与待确认路径。真实 409 不再引用旧模型，复核 Web 回归及 iOS 冲突处理。 |
| 交接上下文和原请求 | agent-context-review 独立 code_review，原始模型请求与轨迹 | pass | 真实 ACP 转内置 b96cbc39… 第 15 项将限定范围的历史与当前 Inbox 分开，第 19–23 项只读当前交办，27–31 项发送一次并确认，36 完成。 |
| A–E 原任务与健康的不同结果 | product-journey-review 独立 journey，真实浏览器和本机节点 | pass | ACP 崩溃、重试拒停、再发两条消息、设置重连，收到新回复后旧卡仍显示中断，手动重试后才显示成功，Work 有独立记录。 |
| F–H 当前与候选、失败和撤销 | frontend-experience-review、product-journey-review 独立 journey | pass | Web 1280×850 和 390×844，握手后拒绝、延迟放行已验证响应、超时改选、拒绝无效凭据、真实 409、创建预告、原配置实际回复。独立核看 PA iOS 连续截图与测试结果。 |
| 平台与回归 | 主实施者自检和独立复核 | pass | [M1 证据](milestones/M1-recovery/progress.md)。Desktop 共用 Web 视图，未启动两端原生壳。iOS 26.4 模拟器验收重连，未单独操作并发冲突。其他系统按共享实现和契约核对。 |
| 当前行为与镜像 | change-code-review 独立 code_review，corrected delta | aligned | 限定同源凭据沿用，区分 Global 有界交接与 SingleThread 既有等待。4 份镜像归并到 gateway、im。 |
| 桌面单人模式首次创建 | change-code-review 独立 code_review，6b1e26c91 测试复查 | pass | 首轮远端 Web 仅此旧夹具未模拟验证接口。补齐后验证打开免试答、创建只试答一次且提交对应票据，保留首次创建次数和 owner_only 断言。Solo 与 onboarding 回归 39/39。 |

## Findings 与关闭

1. P1，CLI 与 DSH 仅按部分输入判断可中断，可能误停后台主轮。6d894d01c 增加保护后混合输入仍能复现。3f0ec35ea 保护整轮含 Codex 追加输入，复跑混合场景确认拒绝且继续执行。
2. P1，DSH 合并通知后早期重试失去归属。6d894d01c 传回被合并的通知 ID 并逐项结算，真实 Inbox 红绿和独立复跑 7/7 关闭。
3. P1，旧轮不响应取消时已撤下排队唤醒。6d894d01c 在超时拒绝时恢复原输入，独立释放旧请求后确认原通知进入后续请求。
4. P1，另一处已换模型时旧窗口拒绝提交却声称旧模型继续生效。e085b5e65 两端引导核对最新值，独立反向切换再现真实版本冲突，提示与重新加载一致。
5. 实测修正。目录超时时重连可用性由在线状态决定。忙时能力请求误报 500，3b121289c 去除非法会话占用，真实忙时能力查询和重连均为 200。交接提示限定历史，避免留存旧提醒。均经对应专项复查。

## 流程收口

- 重要目标和关键设计覆盖 A–H。边界为隔离实测和回归，未推断内网首发原因。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对 aligned。
- 版本变化后保留依据为 6d894d01c 真实上下文及 PA 截图，同步预览分支后复跑后端和 Web。914be3400 录制，后续混合轮、能力请求分别实测，e085b5e65 重录并发拒绝。随后仅改 Solo 测试及归档，产品和上下文结论保留。
- 关键旅程录屏为 01 自定义 ACP 切换、02 设置重连与旧卡结算（914be3400）、03 并发编辑应用被拒（Web e085b5e65）。
- 测试资源已回收，三个隔离栈和受控 API 监听已关闭，独立模拟器已删除。保留仓外验收证据及未合入的开发 worktree。
- 交付范围为指向 preview/desktop-solo-all-phases 的草稿 PR，无合并与部署。
