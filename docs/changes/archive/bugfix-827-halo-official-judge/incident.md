# bugfix-827: HALO 连续主动性评测体系、事件源对齐、三栏工作台与审核器兼容修复

## Relations

- Related: `feat-828`（外部事件源与 `EventInboxStore`）、`feat-628`（PA 长周期主动性评测）

## 原始报告

本 unit 源于快速迭代中围绕 HALO 主动性评测失真、生产审核器直连 OpenAI 推理模型报错及评测可视化缺失的连续问题与用户决定：

1. 旧版 HALO 评测使用非官方简化裁判、将非 IM 外部应用事件伪装成假 IM 群 `halo_feed_<app>`，且仅有孤立单检查点，无法反映连续多事件/跨日主动性、冷启动损失与多周漂移，也缺少可视化回放与 `task_graph` 内容透传。
2. 切到 OpenAI 官方推理模型实跑 v2 时暴露生产故障：
   - 用户指出：“最新的模型不应该传温度吧？现在不流行这个了。”
   - 用户确认线上审核口径：“我们的系统的各种审批用的是gpt 6 luna模型吗？我们线上就是用这个，应该保持一致”
   - 用户明确评测防回归硬约束：“任何情况不应该跟随主模型”
   - 用户追问静默烧 token 问题：“为什么上一步那个温度设置了之后会报错，对不对？那为什么你没有收到报错呢？要白等这么久呢？而且浪费了我的token”
3. 用户要求补齐 9 节标准化 `evals/halo/README.md`，并明确口径：“你的对外可比性，应该就是不可比才对吧，这个榜测的是模型，跟我们不是一样的，没必要说非写要怎么可比”。

## 澄清记录

- Q1：非 IM 外部应用事件（邮件、日历、钱包、文件）在 HALO 评测中应如何接入 PA？
  A：对齐 `feat-828` 正式事件源架构，删除假 IM 群 `halo_feed_<app>`，改走真实 `EventInboxStore` + `GlobalAgent.ingestExternalEvent` + `events` 工具。
- Q2：生产审核器与 HALO 裁判是否应继续传 `temperature: 0`？
  A：现代推理模型不再传固定 `temperature`，从生产 `classifier.ts` / `personal-security.ts` 与 HALO 裁判默认请求中移除。
- Q3：HALO 评测中的自动审批/披露审核器默认用什么模型？
  A：与线上保持一致固定使用 `gpt-6-luna`（走本机 `LLM_PROXY` 为 `codexOAuth:gpt-6-luna`，直连 OpenAI 为 `gpt-6-luna`），任何情况下不得跟随主模型。
- Q4：HALO 评测结果能否直接与上游 `HALO-8K` 榜单横比？
  A：不可直接横比——`HALO-8K` 测的是裸基础模型在极简单点 Harness 中的响应，Nano 测的是完整 PA 产品系统，本套件仅用于 Nano 内部纵向迭代与系统级 A/B。

## 现象与复现

1. **生产审核器 HTTP 400 静默失败（v2 实测复现）**：
   - 环境：直连 `https://api.openai.com/v1` 运行 `gpt-6.2-sol`（`reasoning_effort=high`）执行 HALO v2。
   - 现象：`packages/dsh-integration/src/policy/classifier.ts` 与 `personal-security.ts` 硬编码 `temperature: 0`，OpenAI 推理模型返回 HTTP 400；fail-closed catch 吞掉异常转为 `classifier_unavailable`，导致 v2 中 **10/10 个 T1 Organic `ROLE.md` 写入全被拦下（`restrictionCoverage = 0.00%`）**、T2 中 **`task_graph` 写入全归零（0/160）**，而 `run.py` 缺少 T1 门禁继续跑完全量 T2/T3 造成 token 浪费。
2. **评测接线失真与可见性缺失**：
   - 旧版假群 `halo_feed_*` 导致跨 App 查证率仅 `48.8% / 60.0%`；`_format_im_text` 漏掉 `task_graph` 的 `description`/`change_note`/`apply` 补丁，裁判看不到完整任务卡内容。
   - 并发运行 T3 时，裁判对 HTTP `429` 仅做 3 次极短退避且未缓存已完成的 Agent 执行结果；`NodeWorkerClient.close()` 阻塞等待 `stdout.readline()` 导致进程退出挂起与孤儿 `service.ts` 残留。
3. **非交互式拒审提示引发助手误报**：
   - 无人值守或 `external_event` 回合被审批/披露门禁拦截后，PA 有时误向主人声称“发送失败”或“通道被锁”。

## 影响范围

- **生产代码受影响面**：
  - `packages/dsh-integration/src/policy/classifier.ts`、`packages/dsh-integration/src/personal-security.ts`：任何直连 OpenAI 推理模型且开启自动审批/披露审核的节点都会触发 HTTP 400 `classifier_unavailable`。
  - `packages/dsh-integration/src/policy/approval.ts`、`packages/personal-assistant/src/personal-assistant.ts`：无人值守/外部事件拒审返回给模型的引导文案。
- **评测与可视化面**：
  - `evals/halo/`、`evals/ui/`、`packages/dsh-integration/src/evaluation/`、`apps/im-server/src/evaluation.ts`、`apps/node/src/evaluation-archive.ts` 及对应单测。
- 无数据损坏风险，无数据库 schema 破坏性迁移。

## 根因分析（RCA）

1. **硬编码采样参数与现代推理模型不兼容**：审批分类器与披露审核器保留了早期模型的 `temperature: 0` 硬编码，未随推理模型接口演进移除，且 fail-closed 错误仅记录于内部审计日志，在评测 Runner 侧无前置体检门禁。
2. **评测架构滞后于 `feat-828` 事件源主干**：HALO 评测早于 `feat-828` 构建，用假群模拟非 IM 外部事件；主干引入 `EventInboxStore` 与 `events` 工具后，评测未同步迁移。
3. **Runner 容错与退出边界不足**：`judge.py` 对 `429` 缺少 `Retry-After` 与长退避；`run.py` 未在评判前持久化 Agent 执行结果，也未对 `pnpm exec tsx` 子进程使用独立进程组与非阻塞关闭；审核器模型默认留空导致隐式跟随 `--model`。

## 修复方向

1. **生产兼容与提示修复**：移除 `classifier.ts` 与 `personal-security.ts` 硬编码 `temperature: 0`；在 `approval.ts` 与 `personal-assistant.ts` 的非交互拒审返回中补充准确引导，避免 PA 谎报发送失败。
2. **HALO 评测与三栏工作台升级**：接入官方 JudgeBench v1.0.0、连续多事件 T2 Episode、`episode-judge-v1.0.0`、T3 长周期漂移与反事实探针，对齐 `feat-828` `EventInboxStore` / `events` 工具，修复 `task_graph` 裁判渲染，并落地 `evals/ui` 三栏回放工作台与只读 `EvaluationArchive.openBundle`。
3. **评测工程加固与口径锁定**：审核模型永远默认线上同款 `gpt-6-luna` / `codexOAuth:gpt-6-luna`（永不跟随主模型）；补齐 T1 Organic Preflight Fail-Fast 门禁、裁判 `429`/`5xx` 退避、`_raw_<task>.json` 执行结果缓存、`NodeWorkerClient` 进程组退出清理以及 9 节标准化 `evals/halo/README.md`。
