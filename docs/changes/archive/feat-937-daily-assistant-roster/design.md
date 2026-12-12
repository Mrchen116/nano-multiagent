# feat-937: 日常验收四人模板 — 技术方案

> 对齐 [spec.md](spec.md) · 基线 cf2ef1959

## Changelog

## 现状分析

### 涉及范围

`config/e2e/daily/team.yaml` 和 project 资料固定了 P/E/Q 分工，shared_role 强制回复来源聊天。`scripts/e2e_daily.py` 在每次启动生成独立副本，经产品 API 建 PA、私密群，回读配置写入交接清单。两个长场景脚本选择 E/Q，现有 unit 和 E2E 测试按旧 ID 检查。

### 既有约束

保持测试数据隔离和初始零聊天。用户指定角色与模型优先。只读核对生产的公开名称、职责和协作档位，测试使用虚构输入和自己的 ID。

### 可复用能力

继续使用现有 daily 入口、角色文件迁入、PA 创建、模型覆盖与独立审核装配。Luna 已在目录声明 low，`review-session.ts`、`personal-security.ts` 优先选择 low。无需增加运行时参数。

### 相关历史

feat-936 需要验收专业 Agent 在明确交办后直接联系主人，旧 shared_role 会导致冲突。本模板不预设该案例的答案。

## 架构总览

同一 daily 入口加载新版角色和合成资料，经已有 prepare → Node 注册与角色迁入 → seed → 交接清单。服务端执行逻辑和产品对外接口沿用现状。

## 关键决策

- 模板版本 2。Personal Agent 使用正式创建的 PA 与默认个人职责，禅（daily-zen，team）负责产品判断和工程交付，家庭健康助手（daily-family，project）负责家庭资料与关怀，Nano Growth（daily-growth，project）负责采用、传播和增长。均 Global。采用四位线上角色的分工，保留单节点测试拓扑。
- 工作模型全部 codexOAuth:gpt-6.2-sol high，独立审核 codexOAuth:gpt-6-luna low。继续使用 Codex Auto、无工作模型回退、关闭 heartbeat。保留单次显式工作模型覆盖。清单中注明 low 的运行时选择语义，真实请求核对实际 effort。
- 主人和三位专业助手组成私密群“日常协作”，PA 观察该群并有单独主人私聊。协作范围遵循真实产品，以便测试对同主人和跨人协作的差异。

## 接口与数据流

- 给新版角色写简洁的合成职责，保留隔离约束与共享目录。替换 project 中旧角色任务示例，兼顾产品、增长和虚构家庭协作，不带真实家庭信息。按需读取相关资料。删除强制回复来源聊天的模板句，去向交给每次请求及产品规则。角色进入既有 ROLE.md，启动不默认派工或运行模型。按 run 隔离，重启不复用上轮约定。
- 交接文件沿用 agents、personal、group、project。以角色 ID 识别，核对实际注册名称、作用范围及模型。日常模板使用新版本请求标识，保持现有创建与就绪检查。专项脚本 `verify_prospective_waiting_8_scenarios.py` 和 `verify_global_agent_proactivity_24h.py` 使用新阵容中的禅承担 E、Nano Growth 在专项副本经正式角色设置临时承担 Q，沿用已有团队可见设置及 24h 专用职责。旧清单仍可定位旧 E/Q，禁止按角色顺序猜测。仅在专项运行时设置，下一次 fresh daily 自动恢复。
- 同步启动脚本说明、docs/README.md、开发流程及 worktree-runtime 的入口、分工、模型、验证方法。现有普通配置和独立测试夹具中的相似文本按真实依赖判断。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | shared | 日常环境经现有 IM 页面或 API 观察成员和回复。 |
| Desktop (macOS) | platform-exempt | 仅修改隔离测试预置数据，桌面宿主未参与。 |
| Desktop (Windows) | platform-exempt | 仅修改隔离测试预置数据，桌面宿主未参与。 |
| iOS | platform-exempt | 无客户端或传输契约变动。 |
| Node (macOS / Windows / Linux) | shared | 复用已有角色配置与模型装配，验证真实节点。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 日常验收 | 四位身份、模型、审核、角色输入与真实回答是否符合要求？旧专项能否定位角色，启动是否隔离？ | 实施后同一独立审查者使用 change-code-review、agent-context-review、product-journey-review | 共用真实日常栈、四人会话、审核请求、清单、测试与 diff，review.md 定位。 |

**关键旅程录屏**：此变更仅调整开发侧种子数据，未变更产品操作和聊天交互机制。通过真实 IM 会话与模型原件验收模板，不录产品旅程；feat-936 另验跨聊天交付。

## 契约层增量 (delta-spec)

no spec delta。开发验收模板的长期说明在 docs/development/worktree-runtime.md，产品具备的能力、权限、接口和模型选择逻辑不变。随包 Skill、生产 prompt 与评测宿主无需更新。

## 风险与回退

回归覆盖模板加载、默认模型和显式覆盖、两类专项选择、真实首启与同目录重启。角色错误时回退模板及配套脚本、文档和测试后在隔离环境重新起栈。禁止修改运行中的其他验收现场。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 日常 IM、Web、Gateway、DSH | `./scripts/e2e-down.sh --wt "$WT_ROOT"` | `./scripts/e2e-up.sh --profile daily --wt "$WT_ROOT"` | 用 .e2e-ports.env 或启动输出定位 IM_URL，核对 .e2e-daily.json 及登录后四位身份、私聊与群成员。 |

实施者按 worktree-runtime.md 准备新的独立绝对路径 WT_ROOT。通过 dev_host.py check 核对测试模型目录和本地日志，确认 Sol high、Luna low 可用。先跑 tests/unit/test_e2e_daily.py 和 tests/e2e/test_daily_acceptance_environment_e2e.py，再用真实测试主人登录，在产品私聊向四位分别提出职责内的合成问题，并让 PA 联系团队可见的禅以观察独立审核。比对角色、实际主请求和审核请求与回复，不依赖模型自述。专项做入口与选择回归，长期逻辑时钟行为依原测试范围。与审查者共享现场和脱敏定位，结束后回收。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 更新共享模板并验证 | 无 | G1（单项） | config/e2e/daily、脚本、对应测试及开发说明 | [reviewer] 首文档四场景，重点核对角色与模型真实输入、响应和隔离。[worker] 日常配置测试、真实启动与重建、专项角色寻址、文档及补丁检查通过，保留可核查请求和清单。 |
