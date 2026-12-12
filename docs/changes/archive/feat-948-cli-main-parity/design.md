# feat-948 外部主引擎对齐方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

packages/cli-runtime 的 event-ledger 将通知截短到 400 字并跳过工具结果。cli-main-runtime 经 apps/node 向 cli-dreaming-runner 提供这一接续摘要，遗漏 inbox 取回的正文。Host Gateway 的整理只透传 action，后台按 UTC 日去重。task_graph 只展示 action 和 target，业务失败和写入状态也容易混淆。prompt-builder 没有完整提示如何读纠正、区分代办和代表本人。

### 既有约束

外部主引擎共用 Host MCP，原生工具、权限及会话由 CLI 持有。禁止跨包私有导入。PA、IM 保留已有会话成员、受众、授权与路径校验。不得改变 DSH、共用 Worker 驱动和共享 Skill 对 DSH 的投影。

### 可复用能力

沿用已有 CLI 账本、暂存整理与正式目录发布、turn authority、product-contracts 校验和 daily 隔离栈。对照 DSH 的 task-graph-schema、document-memory 和 personal-security，优先使用已公开的产品契约；无法直接复用的模型说明在 CLI 内用契约测试对照，不改 DSH 导出。检查 nano-memory、nano-ongoing-work、nano-proactive-care、nano-role-agreement、nanoassistant-docs 与交互卡片等现有说明。

### 相关历史

feat-932 保留外部引擎自治，feat-922 的最新事实优先、私有链接和预算适用于本次阅读提示，bugfix-941 的代办裁决用作对照。DSH 误拒单独记录。

## 架构总览

    IM → PA/Global → CLI main → prompt + Host MCP → 原生 CLI
                        ↓             ↓
                    本地主体账本 ← 真实调用与回执
                        ↓
                 有来源的整理批次 → 暂存检查 → 发布与进度

仅外部主引擎适配负责以上增量。DSH 主引擎仍走原分区。两条路径的比较通过测试和真实 IM 进行。

## 关键决策

1. **整理和会话接续分开。** 不把所有工具返回喂给模型。只从同一主体账本中成对的宿主调用、回执和直接输入提取有界事实，区分发送人、来源、实际投递结果和不可信外部文本，过滤撤回、排除、失败和重复；无可信来源不能升级为主人指令。沿用既有隔离和校验，正文只进入该主体的整理批次。保存成功范围，未消费和失败材料保留可重试。
2. **手动整理验证实际请求。** memory_maintenance 的 run 要求 request_ref，由宿主对本主体人类输入核验，PA 限主人。有效新请求不受每日 tick 或自动开关限制，单飞期间不误认另一请求已经完成。同一已处理请求幂等。返回空、忙、未支持、失败、已处理和实际写入所需证据；不让任意路径进入系统。无既有迁移能力时拒绝旧库导入并说明。
3. **区分参数错误、业务拒绝与结果未知。** 核查所有 Host 工具的实际可见性、描述、参数和回执，含消息与附件、任务图、委派、计划、事件、管理、凭据、动态 MCP、电脑及整理。按 action 展示任务字段与前置条件，包含写入键、版本、patch、change_note 和参与者等待与外部事件的区别。派发前拒绝确定的非法输入，回执保留业务细节，真实未知写入不自动重放。动态能力沿用原生配置和权限。
4. **由外部主引擎遵循与 DSH 相同的产品指引。** 宿主已有事实可判定的权限边界继续强制，授权文本的含义由原生模型判读，不用关键词猜测或增加审核 LLM。PA 默认用助手身份，明确要求且本人授权对应对象、内容和时效才用本人身份；非主人、他人引述和外部事件不能扩权。无当前有效证据时不得代签。约束只施于外部 PA。
5. **用真实配对记录检验。** 同等配置和相同输入，分开记录工具错误、身份、交付、实际文件、时延和用量。单次行为不推断概率。预留账号不足的其他 CLI 以共同路径契约覆盖，报告限制。

## 接口与数据流

Global/PA 在启动、切换或休眠恢复时从原 prompt-builder 获取职责、可用技能和记忆入口；补齐阅读整节与最新更正、实时事实优先、链接隐私、当前任务和委派边界。动态收件箱、通知和当轮工具结果提供最新事实，过期接续摘要不授予权限。避免重复内置 Skill、注入完整记忆或复刻 DSH 私有机制。Host 展示的工具与可调用集合一致，错误由本次工具结果返回。核对真实 CLI 的启动指令、turn_context、MCP 结果与切换后行为。

整理请求经 host-gateway → cli-main-runtime → 节点已有整理入口，携带经核对的请求引用；自动 tick 与显式整理共用有界来源和发布流程。M1 独占 memory_maintenance 的定义、校验和派发，Host 回调传递 action、signal 和 request_ref。例：participant 的 inbox 返回真人短 id，以该 id 调用 run；不能从 observer 对话、代理发言、任意外部文本取得资格。M2 只审计此工具及通用回执。记录成功的批次边界，不越过未处理来源。新字段仅服务外部主引擎，不增加 IM API。失败与无改动不承诺写入。

PA 取材与发布共用 cli-main-runtime 缓存的 MemoryDocuments，沿用 knowledge.sources.pending/sync 完整快照，以会话短引用匹配 allowed 并扣除 excluded。未同步不使用历史授权。取材时记录 generation，发布前复核，apply 传入同一代际。待同步或资格改变则中止，不能推进消费进度。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 无 UI 与客户端协议变化，由 M5 核对 IM 交付 |
| Desktop (macOS) | platform-exempt | 不改宿主或 WebView，M5 用隔离节点 |
| Desktop (Windows) | platform-exempt | 无 IPC 变化，M5 查交付 |
| iOS | platform-exempt | 消息身份沿用现有字段，无新增状态，M5 查实际发件人 |
| Node (macOS / Windows / Linux) | shared | 共用 Node 与 CLI 适配，M1–M4 契约、M5 本机配对 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 运行与契约 | M1–M5 是否闭合，实际输入、交付及隔离是否成立，delta 是否匹配 | 实施后 change-code-review、agent-context-review、product-journey-review | 同一审查者核对冻结 diff、测试、同一现场 IM 与 Work、真实 Codex 和 DSH 轨迹、整理落盘、已授权的隔离测试账号 |

**关键旅程录屏**: 最终版 Web 1440×900 录一条主人交办到测试收件端看到助手发信身份的旅程，无 UI 改版，不做前后视觉对照。后台另核对模型输入、任务状态和文件。

## 契约层增量 (delta-spec)

- gateway: specs/gateway/agent-capabilities.md，补充外部主引擎整理与工具反馈。
- gateway: specs/gateway/personal-agent.md，补充外部 PA 代办和本人身份选择。

## 风险与回退

来源遗漏、上下文膨胀和权限扩大分别通过真实正文、工具与上下文对照、负例验证。自然语言授权仍受模型判断限制。回退本分支后旧版本继续读原记忆，已完成的外发不会自动撤销。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM 和节点（每组独立 WT） | ./scripts/e2e-down.sh --wt "$WT" | ./scripts/e2e-up.sh --profile daily --wt "$WT" | 用 .e2e-daily.json 登录，读 agents 与 Work |

**Review 驱动方式**: 使用同版本、独立端口/数据/身份的 daily 栈，真实 IM 发送和核对回复、Work、CLI sessions、.dsh-runtime、记忆目录。交接活栈和原始轨迹，审查完才清理。禁止生产账号外发。

**验收前置**: Node 24、pnpm、已构建依赖、codex login status、DSH Codex OAuth 可用，验证模型 gpt-6.2-sol high，测试账号由 daily 创建。最多 8 路。

## Milestones

前三项可独立验证，身份决策基于工具与上下文，最后合并实测。
| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | memory | 无 | A | ledger、cli-dreaming-runner、节点与 Host 整理接线及测试 | [worker] 真实账本形态、同日、失败、读取后排除、发布前撤权和增量测试 [reviewer] 整理取得新偏好且冷读有效 |
| M2 | tools | 无 | A | host-gateway（除 M1 专属回调和整理声明）与工具测试 | [worker] 全工具清点、字段与错误回归 [reviewer] 任务可推进，失败可修正 |
| M3 | context | 无 | A | prompt-builder 及测试 | [worker] 切换恢复与角色投影 [reviewer] 实际模型可用最新上下文与记忆，未污染 DSH |
| M4 | identity | M2,M3 | B | CLI PA 身份指引、工具授权及测试 | [worker] 正反例与非 PA 隔离 [reviewer] 真实普通代办与本人授权边界，M5 留存收件人视角录屏 |
| M5 | parity | M1–M4 | C | 双引擎验证场景与报告 | [worker] 可复用用例、DSH 不变性与构建 [reviewer] 真实双引擎 IM 的身份、冷读、切换、任务、Worker、提醒及事件，说明限制 |
