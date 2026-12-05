# feat-852 真实模型验证结果（DeepSeek，2026-12-03）

本目录是 PR #619（feat-852 前瞻意图引擎 + 意图演进）的**真实模型验证**结果，
替代 #619 中由 scripted-LLM stub 得到的验证结论。完整报告见
[`real-model-verification-report.md`](real-model-verification-report.md)（中文原文），
可复核的证据摘要在 [`evidence/`](evidence/) 下。证据的收录与不收录口径遵循
本仓 [Nano Evidence](../../../development/evidence.md) 的保存约束（见下文
「证据收录口径」）。

## 验证方式

- **模型**：DeepSeek（请求模型名 `deepseek-chat`；冒烟响应自报服务端映射为
  `deepseek-flash`），经凭据代理（dynamic credentials surrogate，执行方全程不见
  密钥原文）接入 DSH 的 Anthropic 兼容端点
  `https://api.deepseek.com/anthropic/v1/messages`。
- **适配层只有三项**（薄代理，如实清单）：地址映射、模型名改写
  （DSH 原样发送的 `codexOAuth:gpt-6.2-sol` → `deepseek-chat`）、凭据注入。
  请求体其余字段与响应字节流原样透传。探针证明端点接受 DSH 的真实请求形态
  （`thinking: {type: adaptive}`、`output_config`、`max_tokens: 128000`、
  list 型 system、流式 tool_use 分块），**零字段裁剪/剥离**。
- **判定口径**：只认引擎自身的 `intentions.sqlite3` 账本与审计日志
  （`intention_log`）、phase 驱动判定日志与代理请求记录。不以截图或界面观感判定。
- **场景**：PR 本体 7 步跑 2 轮；feat-852 的 update / dedup / quiet / afterwindow
  各 1 轮。主人消息为自然中文，无脚本标记；意图的 goal 与 cue 关键词全部是
  模型自己的措辞。同一场景最多跑 2 轮，FAIL 按归类定格，未重跑刷 PASS。

## 结果摘要（逐项以报告为准）

- **探针：PASS**（见 `evidence/probe-output.txt`、`evidence/probe2-dsh-shape.txt`）。
- **引擎侧机制在真实模型下逐项得到验证**：意图创建、无关事件不触发、
  匹配事件触发 + wake 接受、安静时段顺延与窗口结束后浮现
  （run 2 账本序列 created→ready→quiet_deferred→issued→completed_repeat）、
  过期作废、外部事件轮次禁建意图、意图修订（update）、紧急意图绕过安静时段。
- **驱动断言 FAIL 共 6 处，没有一处是引擎缺陷**，归类为：
  1. 模型决策差异（4 处）：把「以后有合同消息就提醒」注册成 repeat 意图
     （完成后重挂而非退休）；纯时间提醒首选原生 `schedule_create` 而不用
     intentions 工具（功能达成，但未走引擎）；cue 关键词只写中文、与注入的
     英文事件不匹配（update 后半、dedup、quiet 的 digest 部分）。
  2. 环境 staging（run 1 的 step3/step6）：时区未上报且主人本地时间落在
     引擎安静时段内，浮现被正确顺延，驱动等待窗内等不到 issued；
     run 2 在修正后正向观察到同一机制。
  3. 驱动断言措辞 1 处：断言要求英文子串，模型写入的是中文 cue；
     审计数据本身完整。

## 如实声明（与报告原文口径一致）

- **无截图、无视频**。本验证环境（无头 VM）无法提供可信的真实连续录屏
  （CDP screencast 被节流，ffmpeg x11grab 未实测），按验证标准不拼凑静帧
  冒充录屏。本目录只交账本导出、判定日志与探针输出作为证据。
- **run 1 账本原件已丢失**：执行期间运行环境多次重启并清空 /tmp，
  run 1 的栈与账本原件随之丢失（step7 因此未跑完）。run 1 的判定依据是
  保留下来的 `phase-pr619.txt` 与 run 1 代理请求记录（定位见下文）。
- **dedup 的「重复 occurrence 去重」逻辑本身未被真实模型演练到**：三条注入
  事件均为英文、模型 cue 只有中文关键词，全部卡在关键词匹配之前；
  其引擎正确性目前仍只有 stub 轮证据。
- step6「忙时保持 ready → 忙完 issued」的完整链在单一轮次内未闭合
  （run 1 有前半、run 2 有后半），如实记录，未拼凑。
- run 3 的两份中间账本快照（after-update / after-dedup）经核查为无数据表的
  空文件（快照时数据尚在未保留下来的 WAL 中），故未收录原件；
  run 3 中段证据以 phase 日志与 final 账本导出为准。

## 收录的证据（`evidence/`）

| 文件 | 内容 |
|---|---|
| `probe-output.txt`、`probe2-dsh-shape.txt`、`anthropic-probe.py` | 端点探针输出与探针脚本 |
| `smoke-test-chat-completions.json` | DeepSeek 冒烟调用的原始响应 |
| `phase-pr619.txt`、`phase-pr619-run2.txt` | PR 本体 7 步两轮的驱动判定日志（断言与 PASS/FAIL 原文） |
| `phase-update-run3.txt`、`phase-dedup-run3.txt`、`phase-quiet-run3.txt`、`phase-afterwindow-run3.txt` | feat-852 四个 phase 的驱动判定日志 |
| `phase-update-run2.txt` | 被运行事故中断的 update 首轮尝试，仅含首条消息，无判定 |
| `intentions-run2-pr619-ledger.json` | run 2 账本（`intentions.sqlite3`）的全表 JSON 导出 |
| `intentions-run2-pr619-transitions.md` | run 2 账本的状态变迁可读摘要（由导出生成） |
| `intentions-run3-final-ledger.json`、`intentions-run3-final-transitions.md` | run 3 结束时账本的同类导出与摘要 |
| `fixtures.json`、`fixtures-run2.json`、`fixtures-run3.json` | 各轮驱动 fixtures（其中 webhook token 已脱敏为 `REDACTED`，原件在仓外归档） |

注：phase 判定日志的原始文件名为 `phase-*.log`，因仓内 `.gitignore` 全局忽略
`*.log`，入仓时改名为 `phase-*.txt`，内容未做任何修改。

## 证据收录口径（遵循 Nano Evidence 的保存约束）

以下原始材料按本仓证据政策不入仓（数据库、原始 LLM 对话与完整 prompt、
完整服务日志只在仓外归档，仓内记录定位与摘要），原件保留在执行方的本地
证据归档 `真实验证/证据/real-model-20261203/`（执行方本机路径），可按需提供：

- **代理全量请求记录（原始 LLM 对话）**：`proxy-requests.jsonl`（run 1，6.2 MB）、
  `proxy-requests-run2.jsonl`（run 2，8.6 MB）、`proxy-requests-run3.jsonl`
  （run 3，4.1 MB）。三轮的判定结论已由 phase 日志与账本导出在仓内可复核；
  run 1 的判定除 phase 日志外亦依据 run 1 代理记录。
- **账本数据库原件**：`intentions-run2-pr619.sqlite3`、
  `intentions-run3-final.sqlite3`（均为 WAL checkpoint 后的自包含单文件，
  存于本地归档的 `checkpointed/` 子目录）。仓内收录其全表 JSON 导出与
  状态变迁摘要，内容与原件一致。
- **E2E 栈拉起日志** `e2e-up*.log`（含 PID、本机路径与测试账号信息）：
  不入仓；各轮栈拉起成功由 phase 日志的存在与内容佐证。
