# bugfix-953 创建与配置审查

## 范围与版本

- 需求、方案与校正契约见 incident.md、design.md 和 specs/im。独立审查者为 review953，作者串行归集。
- executed_base: de596407056989e38535f2e5a9e3de00120bcb22
- validated_at: a9716b70482e87fca86ed202a2a188c615c7f049
- effective_base: de596407056989e38535f2e5a9e3de00120bcb22
- effective_through: a9716b70482e87fca86ed202a2a188c615c7f049
- 整体结论为 Approved。首轮完整审查 7f744beac，增量核对生成器 97de0cbae，复验 d6a52b3e6。M2 在原 PR 的 b58132f62 上重开同一单元，沿用原审查者，增量复核至 a9716b704。此后仅归并已审契约与归档记录。

## 审查结果

| 目标 | 能力与执行者 | 判断 | 依据与限制 |
|---|---|---|---|
| 目标引擎、授权、版本和恢复 | change-code-review，review953 full + closure | pass | 生产创建、配置操作、节点目录与绑定来源，个人助手与受控节点测试含代建排队重验、跨所有者、旧请求恢复、审批锁、单线程创建禁令。实际重放 R1 后无替换。 |
| 输入与调用 | agent-context-review，review953 | pass | 亲阅 046cd91f-ed59-4206-8538-c5f7711e00f3 的 session.v4.jsonl.zstd。seq 9–15 首次系统、工具和 Inbox，21/29/37/45/47 原文、创建与 ROLE Skill、options 和下一请求，57/61/63/65 创建和交付。85/93/101/103/105/109/111/113 管理 Skill、实时目录、版本和局部更新。长目录截断后保留签名和推荐。产品手册修订为静态核验，未冒充本轮实际加载。 |
| 真实创建、代管、签名与克隆 | product-journey-review，review953 | pass | 真实 IM 私聊、消息、配置操作、ROLE、签名表，私有助手改名为版本 2，未切引擎。旅行角色签名安全拒绝，无法细分 SKIP 或内容规则。读书助手真实生成后手写、清空、改名保持空。双配置生成实际克隆请求，IM 返回 201 auto/pending。 |
| 表单与恢复提示 | frontend-experience-review，review953 | pass | Chromium 1440×900 实际前后截图、录屏、IM 与独立操作。无引擎保留草稿，换 Claude 后可用。单人隐藏范围，本机开放团队后默认 team，风险提示和按钮均可见。待恢复 GET 与桌面上下文为受控输入。 |
| 最终契约、集成与生成文件 | corrected-delta，review953 | aligned | IM agents-nodes 新增创建保证，personal-agent 收窄跨引擎保留例外。同引擎改名保留未传字段。现有消费者和服务端保证已核对，基线未前移。iOS 仅生成校验资源，生成器检查通过。 |

## M2 独立增量审查

review953 对 b58132f62 至 a9716b704 的裁决为 Approved。原有 M1 结论中涉及外部引擎限制与旧签名过滤的部分由本轮覆盖。

| 目标 | 能力与执行者 | 判断 | 依据与限制 |
|---|---|---|---|
| 自动与手动选择、授权边界 | change-code-review，review953 | pass | 核对 IM 创建与后台任务、配置版本、Node 摘要及运行时资格，覆盖所有主引擎、换机与切换、80 字手写与清空、PA 排除、迟到结果及联系人权限。 |
| 引擎上下文和工具隔离 | agent-context-review，review953 | pass | 亲阅 CLI 回环原始请求、离线模型模板、ACP 协议及工具拒绝记录。Codex 和 Claude 均无工具或预埋私人资料，测试认证不代表线上推理。Antigravity 仅实测未登录握手及拒绝，成功由受控子进程覆盖。 |
| PA 指引与可见字段 | agent-context-review，review953 | pass | 亲阅真实 DSH PA 三次出站。创建 Skill 和 IM options 均说明所有全局主引擎可用、简述私有，只有 Codex 时推荐正确。额外的离线小模型咨询没有答对，未执行它提出的动作，不把问答质量计作通过。 |
| 签名真实旅程和界面 | product-journey-review、frontend-experience-review，review953 | pass | 亲阅 Chromium 三段视频、前后截图及原始 ACP 记录。仅 Codex 时新建与设置均可生成。离线 ACP 真实推理经 IM、Node 和 Web 确认一次生成、手写及清空。使用受控网关和配置回执。 |
| 最终 delta、分支集成 | corrected-delta，review953 | aligned | IM 的新建和签名规则与服务端、调用方一致。沿用已有字段。目标分支仍为 de596407。 |

## Findings 与关闭

- 953-R1 首次 PA 未发送明确的 API 引擎，目录变化会换成 CLI，轮询也会替换已选 CLI。d6a52b3e6 固定已选引擎并提示重选。独立复验 POST 带 dsh，返回 422、未创建，主动改选 Codex 后保留名字、头像、请求键且仅创建一次。轮询失去 Codex 后未自动改用 Claude。待恢复弹窗提供登录与连接模型指引。
- 953-R2 产品手册仍称可选自动审批规则。d6a52b3e6 改为审批策略只读、电脑设置可配置审核模型。独立核对手册与现行契约一致。

## 流程收口

- 重要目标和关键设计覆盖见上表、M1-consistency/progress.md 和 M2-signatures/progress.md。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对为 aligned。复验保留未改的真实模型、签名、克隆和授权证据。
- 关键旅程录屏（M2 新建、设置与离线生成，版本 b58132f62 / a9716b704）与对照截图在本机随交付说明提供，不入仓。
- 审查者临时浏览器与 IM 均关闭。作者在独立复验后停止本单隔离栈，核对 53561 端口释放，工作树保留供审阅。
- 交付至 develop 的独立 Draft PR，未授权合并或部署。
