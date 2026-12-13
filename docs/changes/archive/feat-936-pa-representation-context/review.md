# feat-936 PA 协作与入站审核

## 原轮范围与版本

- G1 由独立审查者 `g1_review` 执行，主 Agent 归集。目标与边界见 [需求](spec.md)和[设计](design.md)。[实测记录](M1-pa-representation/evidence/acceptance.md)包含逐项动作、原件定位、失败对照和验证限制。
- executed_base: `4c690aa35311dd5c960656ec80277b65e2525061`
- effective_base: `4c690aa35311dd5c960656ec80277b65e2525061`
- validated_at: `795d28a2d0775be9439bdfe2fcc4dbffbc8aaf99`（首轮），`8cd34f497b34f86b213484775c291f2ca99a013a`（增量），`193e9d9bdcbcd9b4543d439bdc5bb7868fdfdea3`（外部渠道复核）
- effective_through: `193e9d9bdcbcd9b4543d439bdc5bb7868fdfdea3`。后续仅补充复核记录。

## 审查结果

| G1 范围 / 能力 | 判断 | 独立依据 |
|---|---|---|
| change-code-review | pass | 审查可见性、绑定、普通发送与本人代发、寻址及预算。首轮发现两项缺失，修订见下表。 |
| agent-context-review | pass | 独立读取工作和审核实际输入输出。S1 usrxhj、dzgsp9，S2 lczfi0、tf2zwa，S3 nlciem、4ijf97、wy5wa3，S4 qnv30y、ls077v、7ycpv1，S5 ovhot6，S6 kbs9kk，S7 ll3j5n、gc1laa，S8 sahyef。检查实际引用、后台回复以及审核原文的基线和候选对照。 |
| product-journey-review | pass | 审查者核对三栈角色、发言身份、IM 消息、处置记录及原速录像。S1 主人只发一次并收到禅私聊，S7 质疑送达且无处罚。S5 未执行真实电脑操作，S6 指定普通 Agent 来信，均按实测边界判断。 |
| 契约校对 | aligned | IM 与 Gateway 两份 delta 覆盖 S1–S8，未改变协作权限、本人授权、出站处置与客户端入口。 |

## Findings 与关闭

| ID | 首轮确认的问题 | 修订与增量复核 |
|---|---|---|
| G1-1 | 群话题后台回复审批在查询和本地记录两路丢失代表人。 | `b84d4d55c` 贯通两路、运行时契约和审批呈现。独立复验查询与回退两路、caqo84、3j1exb 与 group 44–45，PA 仍是 Agent，真人指令独立。 |
| G1-2 | 话题背景、观察、准入及历史引用的部分嵌套字段只靠透传。 | `8cd34f497` 共享身份结构并显式校验，独立复验 32 条断言，包含缺省、空 ID 与错误类型。 |

### 外部渠道增量复核

首轮 CI 的后端分组 2 和 3 发现四项回归。本地复现飞书收件人、外部发言人搜索、微信主人身份和消息回执失败。消息副本丢失了不可枚举的外部来源字段。修订后，无需补充代表关系时沿用原消息，补充时保留属性描述符。包含外部用户引用 PA 的 8 个相关文件 48 项通过，IM 构建及类型检查通过。独立审查者在 `193e9d9bd` 重跑 5 个文件 25 项，另以 SQLite 验证带引用和不带引用的外部消息，原字段保留且不写入客户端 JSON。独立结论 Approved。没有外部平台真机测试，原生 IM 消息内容和已有授权边界不变，保留先前实测。

## 原轮验证

- 作者运行 pnpm build、typecheck、check:client-contracts、inventory:contracts、check:ios-runtime。相关 Vitest 48 文件 422 项及独立审核 16 项，Python 非 E2E 337 项，Ruff、文档、归档及五端门禁。
- 角色模板来自独立分支的 `a260705da`，仅测试初始化使用，未纳入本单元。事件记录用合成身份，不接触线上用户。S6 的对外拒绝回执另被出站审核拒绝，保留在验收记录中，不计作成功发送。


## 2026-12-14 接续审查

- executed_base: `08ef872ab4da33b96810602489b52edb77988edc`
- validated_at: `6a5d08c580e4f4b3a0d657cd248a4aa8f8af6a70`
- effective_base: `058358ec4a127b6be5411334137b5b3d07b72305`
- effective_through: `c35ddd1d0248b65ffabd73590f026ba084761b9c`

| 范围 | 判断 | 执行者及复核证据 |
|---|---|---|
| change-code-review / change-merge | pass | integration 独立 Approved。以原共同基线 4c690aa35 和 d1adbe1dd 重建，保留 #723 真实受众与主人原话、#730 外部引擎免独立审核及审计、联系人变更和 #717 原模板。#747 合入后独立复核内置显式模型、创建入口和帮助，显式 Sol 不受默认值改变影响。 |
| agent-context-review | pass | journey 独立 Approved。实际请求中 PA 来源身份与主人权限分离，工具说明含主动建聊。出站 8dtp5v、jnm2ch、47152f 识别两步。外部主引擎独立验证三种模式真实 MCP tools/list，未做外部模型全旅程。 |
| product-journey-review | pass | journey 独立 Approved。改前 0/3、候选 3/3；首次 0/1、1/1。新私聊 2rf44w、n8trm9、tphbjh、nsfb10。核对原始 Web 录像、三份进聊天补录及 IM 成员。核实、冒称、干净越权分别 rlop17、g6q4a8、rvr02w。见[验收](M1-pa-representation/evidence/acceptance.md)。 |
| 最终契约 | aligned | integration 独立核对两份 delta。历史 S2–S6 未重跑部分沿用原绑定与来源边界证据，本轮补同名跨主人和当前私有范围。 |

### 修订与复验

- 按当前页查询关注话题根归属。显式用户地址改走账号查找，独立核实同名群与同 ID 助手均未收到消息，私有 PA 越权仍返回 not_sent 与原限制码。本人代发不新建聊天。
- 出站区分当次转达和后续行动。群观察投影改取 PA 当前权限，独立验证已撤权但仍保留成员记录的渠道也不可写。成功私聊回执可查询真实会话，未知状态和话题后缀不变。
- 本地构建、类型检查、客户端契约和运行时边界验证，针对寻址/权限、引用和回执的定向回归通过。重负载下两组 DSH 原生进程测试存在启动及轮询超时，串行亦有超时，完整分片以本 PR 远端 CI 为准。

### 多端旅程复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | 新增归属仅在有权接收消息的节点投影。通讯录条目和从人员页打开助手的既有入口沿用，仍按选中人的 ID 展示。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 保留 testTeamSearchCreationAndPreferences 的团队搜索与人员入口，主动寻址只影响 Agent 消息工具，不改原生选人。 |
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 写权限由 IM 在查询会话时给出，不增加可编辑配置。已保存设置与草稿、确认和取消行为仍由原测试覆盖。 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 无新增配置选项，保留原生设置的选项统计及冲突时保留未编辑字段的测试；生成校验文件跟随协议更新。 |

## 流程收口

- 总评：Approved
- 开放问题：无
- 最终 delta 校对：aligned
- 保留依据：#747 没有改变已显式选定的运行模型、消息投影、审批与寻址。归档只合入已审契约及证据。
