# bugfix-953 创建与配置审查

## 范围与版本

- 需求、方案与校正契约见 incident.md、design.md 和 specs/im。独立审查者为 review953，作者串行归集。
- executed_base: de596407056989e38535f2e5a9e3de00120bcb22
- validated_at: d6a52b3e6fe921b87cf08ee596b0b0f2f1153d2b
- effective_base: de596407056989e38535f2e5a9e3de00120bcb22
- effective_through: d6a52b3e6fe921b87cf08ee596b0b0f2f1153d2b
- 整体结论为 Approved。首轮完整审查 7f744beac，增量核对生成器 97de0cbae，复验 d6a52b3e6。后续仅归并受审 delta 和归档文档。

## 审查结果

| 目标 | 能力与执行者 | 判断 | 依据与限制 |
|---|---|---|---|
| 目标引擎、授权、版本和恢复 | change-code-review，review953 full + closure | pass | 生产创建、配置操作、节点目录与绑定来源，个人助手与受控节点测试含代建排队重验、跨所有者、旧请求恢复、审批锁、单线程创建禁令。实际重放 R1 后无替换。 |
| 输入与调用 | agent-context-review，review953 | pass | 亲阅 046cd91f-ed59-4206-8538-c5f7711e00f3 的 session.v4.jsonl.zstd。seq 9–15 首次系统、工具和 Inbox，21/29/37/45/47 原文、创建与 ROLE Skill、options 和下一请求，57/61/63/65 创建和交付。85/93/101/103/105/109/111/113 管理 Skill、实时目录、版本和局部更新。长目录截断后保留签名和推荐。产品手册修订为静态核验，未冒充本轮实际加载。 |
| 真实创建、代管、签名与克隆 | product-journey-review，review953 | pass | 真实 IM 私聊、消息、配置操作、ROLE、签名表，私有助手改名为版本 2，未切引擎。旅行角色签名安全拒绝，无法细分 SKIP 或内容规则。读书助手真实生成后手写、清空、改名保持空。双配置生成实际克隆请求，IM 返回 201 auto/pending。 |
| 表单与恢复提示 | frontend-experience-review，review953 | pass | Chromium 1440×900 实际前后截图、录屏、IM 与独立操作。无引擎保留草稿，换 Claude 后可用。单人隐藏范围，本机开放团队后默认 team，风险提示和按钮均可见。待恢复 GET 与桌面上下文为受控输入。 |
| 最终契约、集成与生成文件 | corrected-delta，review953 | aligned | IM agents-nodes 新增创建保证，personal-agent 收窄跨引擎保留例外。同引擎改名保留未传字段。现有消费者和服务端保证已核对，基线未前移。iOS 仅生成校验资源，生成器检查通过。 |

## Findings 与关闭

- 953-R1 首次 PA 未发送明确的 API 引擎，目录变化会换成 CLI，轮询也会替换已选 CLI。d6a52b3e6 固定已选引擎并提示重选。独立复验 POST 带 dsh，返回 422、未创建，主动改选 Codex 后保留名字、头像、请求键且仅创建一次。轮询失去 Codex 后未自动改用 Claude。待恢复弹窗提供登录与连接模型指引。
- 953-R2 产品手册仍称可选自动审批规则。d6a52b3e6 改为审批策略只读、电脑设置可配置审核模型。独立核对手册与现行契约一致。

## 流程收口

- 重要目标和关键设计覆盖见上表及 M1-consistency/progress.md。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对为 aligned。复验保留未改的真实模型、签名、克隆和授权证据。
- 关键旅程录屏与对照截图在本机随交付说明提供，不入仓。
- 审查者临时浏览器与 IM 均关闭。作者在独立复验后停止本单隔离栈，核对 53561 端口释放，工作树保留供审阅。
- 交付至 develop 的独立 Draft PR，未授权合并或部署。
