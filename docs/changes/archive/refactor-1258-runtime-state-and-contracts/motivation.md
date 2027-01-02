# refactor-1258: 节点即时设置局部 PATCH、去双写状态机与设备绑定结构化错误码重构

## Relations

- Related: `feat-1188-calm-commercial-palette`, `feat-1202-consumer-settings-ux`, `feat-1207-engine-brand-ux`

## 原始诉求

> 改了这么多轮，是因为架构上特别脏嘛
>
> 合入本pr后，开始新建unit做这些重构

（Agent 解读：承接前序商业化设置体验升级 `#984` / `#1024` / `#1025` 在多轮高强度故障注入复验中暴露的 3 处共同结构性债务，在不改变既有消费级 UI 与交互体验的前提下，从契约与状态机根部完成清债：① Desktop 本机节点保存支持按字段局部 PATCH；② Web 远端与 Desktop 本机节点的即时设置消除「Query 缓存 + 本地副本」双写同步；③ 设备绑定关键 HTTP `409` 子原因在共享契约中收口为结构化错误码。本次不包含 `agent-detail-page.tsx` 等无关历史大文件拆分，也不改变既有页面视觉与交互。）

## 澄清记录

- Q1: 本次重构是否与前序三叠 PR 的合入分离推进，先合入三叠再建新 unit？
  A: 用户明确确认先等三叠 CI 通过并按 `#984` → `#1024` → `#1025` 顺序合入 `develop`、清理 3 个开发 worktree，随后新建 `refactor` unit 推进这三项架构重构。

## 现状痛点

以下痛点均已基于最新 `origin/develop`（`47604671d`）源码核实，并在 `feat-1207` 的多轮并发与故障注入审查中实际触发过回归：

1. **Desktop 本机配置保存为全量覆盖契约，与 Web 远端局部 PATCH 语义割裂**
   - Web 远端节点配置接口（`apps/im-server/src/node-control-helpers.ts` 与 `packages/product-contracts/src/node-rpc.ts`）已支持仅传 `worker_runtimes` 或仅传 `tool_approval_model` 的按字段更新。
   - 但 Desktop 本机配置保存链路（`apps/desktop/src/host_server/node_lifecycle.rs` 与 `apps/node/src/local-admin.ts`）将缺失和 `null` 的 `tool_approval_model` 一律视作清除该字段（执行 `delete nextLlm.tool_approval_model`），且每次保存均需连同 `worker_runtimes`、`tool_approval_model` 与 `environment` 一并提交。前端不得不靠「不确定回执即整区锁死 + 全量重读」来规避旧值覆盖。
2. **节点即时生效设置在「服务端真值 ↔ Query 缓存 ↔ 本地 `useState` 副本」间三方双写**
   - `src/IM/frontend/src/features/settings/nodes/node-runtime-settings-section.tsx` 与 `src/IM/frontend/src/desktop/use-desktop-local-node.ts` 仍沿用旧版表单时代的模式：用 `useState` 保存 `selectedRuntimes` / `approvalModel` 副本，再通过 `useEffect` 从 Query 缓存回抄。
   - 升级为「拨开关即生效、同时允许并发编辑环境变量」后，任何回执丢失、自动回读乱序或并发切换都会引发旧快照回写覆盖新配置，目前只能依赖零散的 `syncEpochRef`、`cancelQueries` 与多组布尔锁进行防守，维护脆弱且两端逻辑重复。
3. **设备绑定 HTTP `409` 缺少共享结构化错误码，前端只能靠英文文案正则猜测终态**
   - `apps/im-server/src/identity.ts` 在 `/im/v1/device-binding/*` 中对「链接无效或已过期」「接收账号已锁定不符」「绑定已提交不可取消」全部返回 HTTP `409` 与纯英文字符串，未在 `packages/product-contracts` 中声明结构化错误码枚举。
   - `src/IM/frontend/src/features/chat/bind-confirm-page.tsx` 被迫通过正则匹配英文 `detail` 文案（如 `/receiving account already fixed/i`、`/binding cannot be cancelled/i`）判定终态与恢复出口，任何后端文案微调或新增分支都会静默破坏前端恢复逻辑。

## 目标状态

1. **双端局部更新语义统一**：Desktop 本机节点配置保存链路（共享契约、Rust 宿主热更新桥与 Node 本地管理层）明确区分「未传该字段（保持原值不变）」与「显式传 `null`（清除审核模型恢复自动默认）」，使引擎开关、安全审核模型与需重启的环境变量彼此正交、互不覆写。
2. **节点即时设置单一数据源与串行/受控写模型**：Web 远端节点与 Desktop 本机节点的即时生效项（执行引擎开关、安全审核模型）以 Query 缓存为单一真值源配合受控的乐观更新/串行写入与过期响应丢弃机制，移除对即时项的 `useState` 镜像副本与 `useEffect` 回抄；仅需重启才保存的环境变量等表单草稿保留本地草稿态，两端共享一致的错误分类与恢复语义。
3. **设备绑定终态错误码类型化**：在 `@nano/product-contracts` 中为设备绑定失败语义定义结构化错误码（覆盖过期/无效、账号不符、已提交不可取消等），IM 服务端在保留既有 HTTP 状态码与兼容文本的同时返回稳定 `code`，前端（Web/Desktop/iOS 共享契约视图）按结构化 `code` 路由恢复路径，移除对英文错误文本的正则依赖。

## 用户侧验收标准（不变性）

本次为面向内部契约与状态机的结构重构，所有面向用户的视觉设计、文案语气、交互入口与已通过验收的故障恢复体验必须与重构前保持一致，且在并发与故障场景下具备等价或更强的防覆写保障：

- 用户在 Web 远端节点详情页与 Desktop 本机节点详情页中，均通过即时开关启停 AI 执行引擎、在独立「AI 安全与隐私把关」卡片切换审核模型，修改后原位反馈结果；Desktop 本机环境变量草稿仅在用户主动确认保存后才触发重启生效。
- 用户在设备绑定确认页完成授权等待、断网重查、主动取消或处理失效/错账号链接时，页面展示的进度、提示文案与可用按钮保持与当前一致。

### Requirement: 节点 AI 执行引擎与安全审核模型即时生效且互不覆写

#### Scenario: Web 远端与 Desktop 本机分别修改引擎与审核模型并遭遇回执丢失或乱序并发
- **GIVEN** 节点已启用内置引擎且处于在线状态，用户打开 Web 远端节点详情页或 Desktop 本机节点详情页
- **WHEN** 用户切换安全审核模型并在请求已落盘但响应丢失或延迟回读期间继续开关执行引擎（以及反向操作：先开关引擎丢回执，再切换审核模型或继续开关另一引擎）
- **THEN** 两项配置在界面显示与独立刷新后的服务端/本机真实状态完全一致，不存在任一项把另一项覆写回旧值或清空为默认、也不存在延迟返回的旧快照把刚开启的引擎静默关闭的情况

#### Scenario: Desktop 本机并发编辑环境变量期间执行即时开关
- **GIVEN** 用户在 Desktop 本机节点详情页展开「高级与诊断」并新增或修改尚未保存的环境变量
- **WHEN** 在途执行引擎开关或安全审核模型保存完成（无论成功、明确失败还是回执丢失触发核对）
- **THEN** 未保存的环境变量草稿与底部保存栏完整保留不被清空；随后用户点击保存后，本机最终生效配置同时包含最新环境变量、最新执行引擎与最新安全审核模型

#### Scenario: 明确拒绝与超时/中断后的原位恢复
- **GIVEN** 用户在节点详情页切换执行引擎或安全审核模型
- **WHEN** 节点明确拒绝变更，或请求超时/网络中断导致结果暂时无法确认
- **THEN** 明确拒绝时仅回退当前操作项并在对应卡片提示失败与重试；结果未明时提示待确认并提供重新核对能力，核对成功即同步真实状态且不误报仍使用旧配置

### Requirement: 设备绑定确认页按明确终态与临时故障提供一致的恢复出口

#### Scenario: 链接首次无效或等待确认期间过期失效
- **GIVEN** 用户打开无效/过期绑定链接，或在已点击确认并进入等待本机确认阶段后该绑定操作过期失效
- **WHEN** 页面读取或刷新绑定状态收到明确失效结果
- **THEN** 页面立即停止等待与轮询，隐藏取消按钮，展示清晰的失效提示以及「查看连接指引」和「返回首页」恢复入口，不同屏出现矛盾的等待提示

#### Scenario: 接收账号与绑定操作已锁定账号不符
- **GIVEN** 当前登录账号与该绑定链接已锁定的接收账号不一致
- **WHEN** 页面读取绑定状态收到账号不符错误
- **THEN** 页面展示账号不符提示并保留可见的「切换账号」与重新连接指引，提示文案与页面可用入口保持一致

#### Scenario: 等待本机确认期间遭遇临时网络中断或服务不可用
- **GIVEN** 用户已确认绑定并处于等待本机确认状态
- **WHEN** 状态刷新遭遇临时网络故障或服务暂不可用（非终态失效）
- **THEN** 页面保留已识别的节点名与绑定进度，提供「重新检查」与可用的「取消」按钮；点击取消成功终止绑定后返回聊天首页，点击重新检查在恢复后可继续推进至完成状态

## 影响范围

- **共享契约**：`packages/product-contracts`（Desktop 本机配置保存输入契约区分未传与 `null`；设备绑定错误码常量/类型定义）及由其生成的 Rust / Swift 契约文件。
- **Desktop 宿主与 Node 本地管理**：`apps/desktop/src/host_server/`（本机配置保存与热更新桥接）、`apps/node/src/local-admin.ts`（区分 `undefined` 与 `null` 的配置合并语义）。
- **IM 服务端**：`apps/im-server/src/identity.ts`（设备绑定 `IdentityError` 携带结构化 `code`，同时保留原 HTTP 状态码与兼容 `detail`）。
- **Web / Desktop 前端**：`src/IM/frontend/src/features/settings/nodes/`、`src/IM/frontend/src/desktop/`、`src/IM/frontend/src/features/chat/bind-confirm-page.tsx` 及对应单测/并发回归测试。
- **iOS 核对**：核对生成的 Swift 契约与 `src/IM/ios` 设备绑定/节点设置调用方兼容性（在设计阶段的《五端对齐矩阵》明确标注）。
- **非目标**：不重构 `agent-detail-page.tsx` 等无关大文件；不改动现有 UI 视觉样式、文案风格与信息架构；不修改用户已保存的本地配置文件格式。

## 迁移与回滚策略

- **向后兼容与渐进迁移**：
  - Desktop 本机保存接口保持对全量载荷的兼容（旧调用方继续传完整对象时行为与原有一致）；仅当请求显式省略某字段时保留磁盘/运行态现有值，显式传 `null` 才清除 `tool_approval_model`。
  - IM 设备绑定接口保持原有 HTTP 状态码（含 `409`）与兼容错误消息字段，仅新增结构化 `code` 字段；前端优先按 `code` 判定，在面对旧版服务端未返回 `code` 时保留兜底判断，确保灰度或版本错配期间零中断。
  - 无任何持久化配置 schema 破坏性变更，无需数据迁移或一次性部署脚本。
- **行为不变保证与回滚**：
  - 保留并扩展既有全部回归测试（`runtime-regression-guards.test.tsx`、`runtime-concurrency-guards.test.tsx`、`bind-confirm-page.test.tsx`、`desktop-workspace.test.tsx` 以及新增的 Node `local-admin` / Rust 宿主 / IM `identity` 局部 PATCH 与结构化错误码测试）。
  - 若上线后发现异常，由于未引入持久化格式变更，可直接回滚对应提交，不影响现有节点配置与在线会话。
