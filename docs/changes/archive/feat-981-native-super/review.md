# feat-981 Native 与 Super 执行架构审查

## 范围与版本
- 整体结论：Approved。core_review 独立完成代码、Agent Context 与集成审查，ui_review 独立完成 Web 和 iOS 体验、旅程与代码复审。

- [需求](spec.md)、[设计](design.md)、[设计审查](design-review.md)。单一 M1 同时核查协作方式、切换保护和设置。
- validated_at: `bd8287c9a`
- executed_base: `0a10dff15`
- effective_through: `2f83bb538`
- effective_base: `0a10dff15`。最初基线 620d2f5fb，同步 #762 的 6561dfbc6 保留退出和架构切换两种唤醒保护，纳入独立集成审查。Web / iOS 受审 8a9abba2a、5a08bb3f9，运行层 d2e5a081c、02791eaf3、5a08bb3f9、bd8287c9a。
- 证据在独立 worktree 的 output/feat981，下述会话均为隔离测试。真实模型与模拟节点分开判断。

## 审查结果

|问题 / 要求|能力、执行者与模式|判断|决定性证据 / 限制|
|---|---|---|---|
|创建与存量、独立保存|change-code-review，core_review；product-journey-review，ui_review|pass|日常模板的三位存量助手为 Super，mode981、cli981 和 PA 初始 Native。切换与重启互不影响，指纹缺省兼容和休眠策略由 main-runtime-contracts、worker-policy、worker-models 覆盖。|
|问号打开与返回|frontend-experience-review、product-journey-review，ui_review 独立走查|pass|Chrome 中英 320/390/671/1000，关闭、Esc、焦点、草稿与 PA 管理。原型两项 must-match 均对照，创建页改前 before2.png，改后 native1280.png、super1280.png、help1280.png、help390.png。iPhone 17 模拟器看 ios/execution-*.png 和 ios/after.xcresult，真实 IM 配合合成节点，非真机。|
|Native 直接处理|agent-context-review，core_review 独立查原始请求与 IM|pass|DSH 4db740e5 的系统提醒、工具清单、原生子执行 c5bf22b5 和最终发送，Codex 原生会话 01a27466 的 spawn_agent 与 wait_agent。未加拆分提示。真实外部 CLI 为 Codex，其余走驱动协议测试。|
|Super 分头推进与收回|product-journey-review、agent-context-review，core_review 及主 Agent|pass|ef2b7809 两次派工，A 在话题回复 1863，B 汇报后主 Agent 回复 2241。接管未解除时 409，随后 ended/undelegate。abc62d39 对同一 worker-c02c17fb 续办、停止，收到中断通知和公开停止回复。|
|权限与消息|agent-context-review，core_review|pass|真实 PA 4723de46、4d0d1b02 旁观只读、主人私聊回复。personal-security 测试执行 Native 及 Super 的授权与拒绝；外部 CLI 提醒不提供强隔离。|
|尚有工作|change-code-review 与真实栈|pass|运行中主会话与接管话题均得到 agent_busy，保留工作和原选择。iOS 合成 busy 后重试并重新打开。|
|空闲时切换与失败恢复|change-code-review、agent-context-review，core_review|pass|DSH 14924889 到 ef2b7809 的事件 13 交接用户原文和确认答复；Codex 01a27476、PA 4d0d1b02 新首轮和 IM 结果一致。真实 Node 注入 SQLite 事务中断，轮转前重启补做，轮转后重启保留 abc62d39；IM 回读 Super v6。|
|生成契约、依赖与多端|主 Agent 自检|pass|pnpm build、typecheck、check:client-contracts、inventory:contracts、check:ios-runtime，接口库存 52 项未挂载 0，架构与评测接线 22 项。Web 484 项和修订后 51 项。iOS 两组 14+26 项及原生旅程。能力检查和退出探针冷启动有超时，原断言原时限隔离复跑通过。|

## Findings 与关闭

- 核心 1，切回 Super 不得静默放宽原 DSH 策略。02791eaf3 显式拒绝不适用的设置，IM 和代管路径共用校验。另补定时送达前暂停和旧绑定复核。
- 界面 1–3，iOS 预览漏模式、Native 仍显示固定 Worker 工具、简化 PA 说明不齐。5a08bb3f9 用草稿构造预览，过滤过期工具目录，补首次设置说明与 delta。ui_review 独立复核通过。
- 核心 2–3，旧摘要缺公开事实、PA 及富消息错误透传内部发布载荷。5a08bb3f9 与 bd8287c9a 按会话和目标筛选已读输入及确认答复，只交接正文，排除旁观、撤权、未送达与其他聊天，完整 Inbox 29 项和真实切换均验证。core_review 独立确认关闭。
- 集成与条款，fe67d55e0 限定明确拒绝和待确认回放，2f83bb538 补全 DSH 根的内部通信、Super 专用 Worker 工具及索引。真实切换 Codex Super → DSH Native 时用隔离 Desktop 管理入口在轮转前模拟持久写失败并退出，重新启动只轮转至 eaf26784，IM 回读 DSH Native v3。其第 9、13、17、25 事件分别为 Native 系统段、历史交接、读取新消息和原聊天确认。退出测试走 local-admin 调用，未实际按原生 Cmd+Q。

## 流程收口

- 重要目标和关键设计覆盖：一个里程碑交付按助手固定的执行架构、原生协作与原有后台能力、圆形问号说明、切换和恢复。PA 保留既有授权边界，CLI 内不承诺对子调用者强隔离。
- 最终 delta 校对：运行层、设置和 iOS 消费条款归并至 SPEC.md 与 docs/specs，历史 Worker 可见性和 SingleThread 规则延续。随包技能纳入核查，PA 共享装配入口与离线评测时钟无新增分叉。
- 版本变化后保留依据：effective_base 0a10dff15，effective_through 2f83bb538。bd8287c9a 后仅契约、索引与归档，保留对应代码和实栈证据。
- 关键旅程录屏：Web 670362202、iOS 8a9abba2a、话题保护 5a08bb3f9。创建和问号、话题接管拒绝、回切、原生保存重试按流程在最终回复交付，后续正文筛选不改变录制画面。另以模拟器用例覆盖原生预览修订。
- 测试资源回收结果：独立 IM 和 Gateway 由 e2e-down 回收并核验进程、端口；两台一次性模拟器已删除。证据保留于本机。
- 开放问题：无
- 交付范围与剩余事项：提交 develop 的草稿 PR 并跟进 CI，不自动合并或部署。

## 开放 PR 补修 · 聊天头像近况

- executed_base 为 9278d2134，effective_through 为 d8490ba21，validated_at 为 2026-12-15T01:21:55+09:00。c9c3f617e 集成 #764，按合并后的契约重新生成 iOS 校验文件。4482077e9 记录用户确认的头像规则。
- ui_review 独立代码、体验和旅程增量复核 7ca8884ad..d8490ba21 结论 Approved。实测同一消息打开转发后取消，再打开头像进入工作记录。没有实际转发。
- Native 空闲头像原先仍显示零个子执行，修订后只显示主状态。Web 真实前后截图及相同受控运行数据对照确认 Native 保留最近工具且没有协作区，Super 继续显示协作列表。iOS 模拟器从 Native 近况进入工作记录并返回原消息，概览保留原有协作语义。活动响应仍按原权限返回工作数据。
- IM 3 项、Web 215 项、iOS 11 项和 1 条 UI 旅程通过，客户端契约、iOS 运行时、文档、归档及多端检查通过。截图保存在本机旅程证据目录 feat-981-native-super/avatar。已停止隔离服务并核实端口释放，已删除临时模拟器。
