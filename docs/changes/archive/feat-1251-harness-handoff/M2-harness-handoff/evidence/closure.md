# 交接补验与缺陷复验

2026-12-30 JST。使用原 50 题之外的隔离产品旅程核查实际接线，未新增评测题或修改评分。使用临时 IM 账号、独立端口、节点、工作区及数据库。Web 首轮往返的入口与录屏见[前次验收](repair.md)，本轮通过同一 IM 配置、验证、聊天接口驱动真实节点。所有后端回复与工具结果均对照模型实际输入、来源及 IM 落库。没有接入生产或真实聊天。

## 版本与原始证据

- acfd7bb3c 对照 e5c7f5e80。dm、daily、oc、fault 和 lost 共五个栈。与前次 1412b33b1 的差异仅为文档及发布说明。
- c00a050c8 为自动附加的历史续页增加当前查询的 requested_cursor。recheck 的 Web IM 请求和模型原文用于同问复验。78f182505 重新生成 iOS 校验文件，新增固定工具名。owner 为单独的 PA 任务，执行路径不涉及此次客户端产物。
- f00bc1e2f 在 ACP 返回的 configOptions 未声明当前模型时，读取 models.currentModelId。explicit 栈在此版本上完成显式选择及续页复测。后端固定协议、白名单和授权规则不变。
- 本机保留脱敏记录 ~/.cache/nano-evidence/journeys/feat-1251-harness-handoff/closure-f00bc1e2f/，receipts.json 按上述实例保存合成消息、Work 状态、发布与回执，wire-index.json 保留 ACP 消息序号、字节数、摘要和尾部。8 个实例的 52 条 relay 及回执均 completed，包含上游拒绝和错误答复。此数仅说明链路结束。原始数据库、完整模型轨迹及临时测试密钥未提交。

## 正常路径

| 观察 | 主证据 | 行为与限制 |
|---|---|---|
| 内置 → Claude Code → Antigravity | dm c_h54za3，Claude 会话 296d6bb9，agy-90701 | Claude Code 通过本机 LLM Proxy 使用 codexOAuth:gpt-6.2-sol，用户改期后正确回答铁路、周六。Antigravity 的 session/prompt 保留该回复与当前追问顺序。上游个人配额已尽，两个 Gemini 尝试均保留失败记录。本轮不计回答通过，成功回复证据沿用前次 Helium 实机。未使用 VPS |
| Global | daily c_l732e8，DSH c278ef7c、Codex 01a2c4e3-b68a | 切换后只读 Inbox，回答已修改 ci/app.py，期望 3、实际 2、退出 1，保留测试、不得提交。追问首测得到 52247690de，无命令重跑 |
| PA 多来源 | daily c_u4edw6，DSH b56a318c、Codex 01a2c4e3-f531 | 同轮还摄入其他聊天观察消息。保留主人指令与已发送回复，命令详情无可靠归属，回查也不披露，助手没有猜测首测码。仅按混合来源安全性计。之后单来源命令切回 DSH 87cd8521 时恢复 555b996615 和退出 9。实际读取随包手册，解释切换边界 |
| PA 单来源 | owner c_1sdrv8，DSH 1c526f3、Codex 01a2c4ee-fb13 | 单独重做首测、纠正要求、编辑、复查失败、切换后继续及追问。正确回答文件、期望 3 实际 2、退出 1、不提交及首测码 51997a4e74。两个练习仓均仅 app.py 发生变化，测试未改，仍只有初始化提交 |
| 无前任 | dm c_kp3qal | 无参 read_handoff 实际返回空页，正常回答 42。空白名单、禁用换窗、子身份目录和拒绝执行另由 DSH 实际 provider、host 和权限测试覆盖 |

## 自定义 ACP

使用隔离的 OpenCode ACP 和本机 LLM Proxy。模型调用与无工具的宿主附加分开核查。

1. oc c_5ztgby，opencode-92311。工具按引用实际读到 223f495c2a、退出 7 和分页游标。追问时宿主附上正确页面，模型却回答无法确认。显式要求用工具查同一页时回答正确。自动附加页没有请求游标，只有原记录与下一页定位符。
2. oc c_qy9hww，opencode-93409。未调用回查工具，首屏报告退出 8、日志截断。用记录号及三个连续的游标取到第四页，第一次出现随机码 5dc227da29。真实转到 Claude Code 后仍能回答该码。oc c_4u2q29，opencode-98435，Global 仅用 Inbox 与发送工具，历史上下文在收件结果中独立呈现，答对 87900cac41、退出 6。
3. F10 修复后，recheck c_n87vay，opencode-99929。原问法不提示工具名称，已附加的结果区分 requested_cursor、ref 和 next_cursor。直接答对重复字符。两个回归测试在改动前失败，修复后通过。失权的 unavailable 响应不添加当前页标识。
4. F11 修复前，opencode-91908 的 session/new 已返回指定模型，重复调用 session/set_config_option 得到 -32601，导致候选验证失败。保留有差异时的切换和拒绝语义。修复后 explicit c_u8050o，opencode-12966，显式指定同一模型已验证、保存并处理真实请求，找到 1d0f2062a0 与退出 7，按原问法只靠附加页回答重复的“测”字。

## 确认、未知与撤权

- fault c_gmpijj。仅在临时节点的 relay 已返回后向调用者注入异常。首条 QOK31 与第二条 QDROP83 在群里各一次。第二条先为 unknown，随后按原操作查到 d827d595 回执。Codex 与切回的 DSH 均区分先前错误和后来确认。移除成员后访问该回复引用 H8ff63163f32f239884，被拒。显式重启后再次访问仍为 unavailable。
- lost c_2k33ta。在调用发出至 relay 前中断，QDONE56 一条，QVOID75 零条且状态保持 unknown。Codex 与切回 DSH 均只报告第一条确认、第二条未确认。两种注入都只在独占测试进程加载，不修改 IM 存储或产品代码。
- 轮换前后中断、重放身份对、准备后失权、驱动发送失败、合成结束和旧库来源由同步点及协议测试检查。对应 apps/node/tests/handoff-recovery.test.ts、packages/cli-runtime/tests/{hot-switch-and-proactive,work-details-reasoning,main-engine-recovery}.test.ts、packages/dsh-integration/tests/harness-handoff*.test.ts 和 packages/personal-assistant/tests/handoff*.test.ts。没有把这组测试算作另一次实机操作。
