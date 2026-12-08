# refactor-893: 收口生产与离线评测共享的 PA 运行时装配 — 技术方案

> 对齐: motivation.md v1

## Changelog

## 现状分析

### 涉及范围

- `packages/personal-assistant/src/runtime-assembly.ts`（新增）与 `packages/personal-assistant/src/index.ts`：定义并导出共享装配函数 `assemblePersonalAssistantRuntime` 及其类型。
- `apps/im-server/src/evaluation.ts`：为 `EvaluationChat` 增加 `attachTaskRuntimeHooks`，支持在构造 `EvaluationChat` 后再绑定由 `assemblePersonalAssistantRuntime` 生成的网关帧与等待校验钩子。
- `apps/node/src/main.ts`：将分散在约 902–1272 行的 `TaskExecution`、`GlobalAgent`、`TaskContext`、`ProactiveCoordinator` 构造、交叉绑定、逻辑时钟切换、逻辑时钟 tick、watcher 启停及 `task.execution.changed` / `task.wait.validate` 路由收口为调用 `assemblePersonalAssistantRuntime`。
- `evals/halo/service.ts`、`evals/dolphinbench/service.ts`、`evals/owner-chat-product.ts`：全部迁移至 `assemblePersonalAssistantRuntime`，消除手抄构造与前置可变引用，同时在 `dolphinbench` / `owner-chat-product` 同步 `EvaluationChat.setLogicalNow` 与 `attachTaskRuntimeHooks`。
- `tests/contract/test_evaluation_worker_wire.py`：新增轻量静态合约校验，防止 `apps/node/src/main.ts` 与 `evals/` 宿主退化为直接裸实例化 PA 核心类。
- `docs/development/change-workflow.md` 与 `evals/{halo,dolphinbench,memory}/README.md`：在开发流程补充克制的《离线评测底座同步》小节；在已采用 9 节契约的 `evals/halo/README.md` 与 `evals/dolphinbench/README.md` §5/§9 留存接线记录，在仍属 legacy 格式的 `evals/memory/README.md` 既有《与真实 PA 的一致性及保留差异》/《边界与维护位置》中简明更新共享装配说明（不迁 9 节模板）。

### 既有约束

- **架构依赖红线**（`AGENTS.md` & `tests/contract/test_runtime_dependency_contract.py`）：
  - `packages/personal-assistant` 仅可依赖 `@nano/channels` 与 `@nano/product-contracts`，严禁 import DSH 或 `apps/im-server`。
  - `apps/node` 仅通过 `@nano/dsh-integration/client` 与 `@nano/personal-assistant` 交互；禁止跨包相对路径绕过导出边界。
- **Node 停机顺序约束**（`apps/node/src/main.ts:1268-1281`）：
  - `tasks.stopExpiryWatcher()` 与 `proactiveCoordinator.stop()` 必须在 `runtime.shutdown()` 之前完成，而 `globalProduct.stop()` 必须在 `runtime.shutdown()` 之后完成，以保障最后回执与生命周期记录有序落盘。
- **壁钟 vs 逻辑时钟约束**（`TaskExecution.useClock` & `ProactiveCoordinator.useClock`）：
  - 调用 `useClock(fn)` 会设置 `hostClock = true` 并禁用壁钟 `setInterval`；因此在未启用 `logicalClock` 的生产节点中，构造期**不得**默认调用 `tasks.useClock` / `proactive.useClock`，仅在宿主显式调用 `paRuntime.useClock(fn)` 时原子切换。
- **评测 README 契约**（`tests/contract/test_eval_suite_readme_contract.py`）：已采用 9 节契约的套件（如 `halo`、`dolphinbench`）改动接线时同步更新 §5 与 §9 并保持 9 个二级标题顺序不变；位于 `_LEGACY_UNMIGRATED_SUITES` 的 legacy 套件（如 `memory`）仅更新其既有接线说明章节，不擅自改写为 9 节模板以免破坏白名单最小化校验。
- **Memory adapter 指纹约束**（`evals/memory/plan.ts:67`、`evals/memory/cli.test.ts:34`）：保留 `evals/owner-chat-product.ts` 路径及对外函数签名 `createOwnerChatProduct`。

### 可复用能力

- `GlobalAgent`、`TaskContext`、`TaskExecution`、`ProactiveCoordinator`（均位于 `packages/personal-assistant/src/`）：复用，保持各核心类职责与内部行为不变，仅由新模块组合装配。
- `EvaluationChat.setLogicalNow` 与既有 `onGatewayFrame` / `taskRuntimeHooks`（位于 `apps/im-server/src/evaluation.ts`）：复用并补充 `attachTaskRuntimeHooks` 方法，保持构造函数参数向后兼容。
- `tests/contract/test_evaluation_worker_wire.py`：复用现有 Python 评测接线合约测试文件，在同文件增加 PA 共享装配防旁路测试，不额外蔓延分散的门禁脚本。

### 相关历史

- `feat-885`：为生产 `apps/node/src/main.ts` 接入 `tasks.useClock`、`tasks.expireDueEventCues` 与 `tasks.startExpiryWatcher`，但未同步 `evals/halo/service.ts` 与 `apps/im-server/src/evaluation.ts`。
- `feat-889`（PR #665）：补齐了 `EvaluationChat` 的 `ctx.now` / `setLogicalNow` 以及 `evals/halo/service.ts` 的 4 处缺口，暴露出生产与评测手抄两套 PA 装配的根本结构问题。

## 架构总览

重构前后对比：
- **重构前**：`apps/node/src/main.ts` 与 `evals/{halo/service.ts, dolphinbench/service.ts, owner-chat-product.ts}` 各自手工实例化 `GlobalAgent` / `TaskContext` / `TaskExecution` / `ProactiveCoordinator`，各自维护 `attachTaskContext`、`taskStop`、`onProactiveActivity`、`useClock`、`expireDueEventCues` 与 `EvaluationChat` 回调，新增一个必接能力时容易在评测宿主静默漏接。
- **重构后**：所有宿主统一经 `@nano/personal-assistant` 导出的 `assemblePersonalAssistantRuntime` 组装 PA 核心对象；类型层面强制显式声明 `proactive` 决策，运行时层面通过单一 `useClock` / `tickLogicalClock` / `evaluationGatewayHooks` 联动全部子组件，并由 `test_evaluation_worker_wire.py` 机械禁止各宿主回退到裸实例化。

```mermaid
flowchart LR
  subgraph PA["@nano/personal-assistant"]
    ASM["assemblePersonalAssistantRuntime()"]
    GA["GlobalAgent"]
    TC["TaskContext"]
    TE["TaskExecution"]
    PC["ProactiveCoordinator (explicit opt-in/out)"]
    ASM --> GA
    ASM --> TC
    ASM --> TE
    ASM --> PC
  end

  NODE["apps/node/src/main.ts"] --> ASM
  HALO["evals/halo/service.ts"] --> ASM
  DOLPHIN["evals/dolphinbench/service.ts"] --> ASM
  MEM["evals/owner-chat-product.ts"] --> ASM

  IM["EvaluationChat.attachTaskRuntimeHooks()"]
  HALO --> IM
  DOLPHIN --> IM
  MEM --> IM
  ASM -. "evaluationGatewayHooks()" .-> IM
```

图说明：所有生产与离线评测宿主收口到同一个 PA 装配入口，且 `@nano/personal-assistant` 不反向依赖 `@nano/im-server` 或 DSH。

## 关键决策

1. **共享装配落在 `packages/personal-assistant/src/runtime-assembly.ts` 并从 `@nano/personal-assistant` 导出，而非放在 `apps/node` 或 `evals/`。**
   - 理由：`apps/node` 与全部 `evals/` 宿主均已合法依赖 `@nano/personal-assistant`，且 PA 包不依赖 DSH 或 `apps/im-server`，完全符合 `test_runtime_dependency_contract.py` 边界；同时贴近 `GlobalAgent`/`TaskExecution` 等源码，修改核心组件时本地性（locality）最强。
   - 拒绝备选：放在 `evals/` 会导致 `apps/node` 无法复用，生产与评测仍为两套实现；放在 `packages/dsh-integration` 会违反“PA/IM 不依赖 DSH、Node 仅用 `/client`”红线。
   - 风险：PA 包不得 import `EvaluationChat` 类型；通过结构兼容类型 `PersonalAssistantTaskGatewayHooks` 解决。

2. **将 `proactive` 设为必填决策字段（`false | ProactiveAssemblyOptions`），而非可选字段。**
   - 理由：可选字段会让新接入的评测宿主无意识漏接 `ProactiveCoordinator`；强制显式填写 `proactive: false`（如纯回溯记忆评测）或 `{ available, ... }`（如 Node 与 HALO），将隐式遗漏转化为编译期显式决策。
   - 拒绝备选：默认自动启用 `ProactiveCoordinator` 会让无需主动调度的纯回溯评测承担不必要的状态和 `available` 桩；设为可选则会失去编译期约束。

3. **时钟分离“初始读时钟”与“显式逻辑时钟接管（`useClock`）”，并拆分 `stopWatchers()` 与 `stop()`。**
   - 理由：生产节点壁钟模式依赖 `TaskExecution.startExpiryWatcher` 与 `ProactiveCoordinator.start`；仅当调用 `useClock(fn)` 时才将 `GlobalAgent`、`TaskExecution`、`ProactiveCoordinator` 原子切到逻辑时钟并禁用壁钟轮询。拆分 `stopWatchers()` 与 `globalAgent.stop()` 可 100% 保持 `apps/node` 在 `runtime.shutdown()` 前后的既有停机顺序。
   - 拒绝备选：在构造期只要传入 `clockNow` 就自动调用 `useClock` 会导致生产壁钟误禁用 watcher；合并 `stop()` 会迫使 `apps/node` 改变关闭顺序或绕过共享句柄。

4. **在 `EvaluationChat` 增加 `attachTaskRuntimeHooks`，并在 `evals/dolphinbench/service.ts` 与 `evals/owner-chat-product.ts` 一并迁移至共享装配。**
   - 理由：此前 `EvaluationChat` 只能在构造时传 `onGatewayFrame` / `taskRuntimeHooks`，迫使 `evals/halo/service.ts` 声明前置 `let taskExecution!` 闭包并让另两个评测宿主绕开了 `TaskExecution` 与逻辑时钟。统一后三个宿主均零前置空引用，统一通过 `chat.setLogicalNow(...)` 对齐 IM 时钟，同时将 `evals/owner-chat-product.ts` 的 `InboxStore` 一并接入 `() => currentTurnTime` 时钟源（与 `evals/dolphinbench/service.ts` 一致）。
   - 风险：`owner-chat-product.ts` 的 `relay` 对未知 RPC 抛错；核实 `TaskExecution` 构造器零副作用（无 RPC、无定时器），仅在实际发生 `task_graph` 交互时才调用对应钩子，不影响 LongMemEval 纯问答回放。

5. **流程文档《离线评测底座同步》保持极简克制，不引入独立门禁脚本或豁免样板。**
   - 理由：用户明确要求“2 做的尽量克制，不要太重了”。通过代码层共享装配 + `test_evaluation_worker_wire.py` 中轻量静态防旁路检查已承担 90% 防漂移职责；文档只需在 `docs/development/change-workflow.md` 紧接《随包内置 Skill 同步》增加简短触发条件、共享优先原则与受影响评测 README 接线说明同步提示（已采用 9 节契约的套件同步 §5/§9，legacy 套件同步既有接线章节）。

## 接口与数据流

### 新增接口（`packages/personal-assistant/src/runtime-assembly.ts`）

```ts
export interface PersonalAssistantRelayPort {
  readonly ready?: boolean;
  request(type: string, payload: Record<string, unknown>): Promise<ProtocolFrame>;
}

export interface PersonalAssistantTaskGatewayHooks {
  onGatewayFrame(frame: { type: string; payload: unknown }): void;
  taskRuntimeHooks: {
    validateWait(input: Record<string, unknown>): Promise<TaskWaitInspection>;
  };
}

export interface PersonalAssistantProactiveOptions {
  available(agentId: string): boolean;
  onError?(error: unknown): void;
  reviewQuietMs?: number;
  nightlyQuietMs?: number;
}

export interface PersonalAssistantRuntimeOptions<
  TProactive extends false | PersonalAssistantProactiveOptions = false | PersonalAssistantProactiveOptions,
> {
  nodeId: string;
  ownerId: string;
  agents: AgentConfiguration[];
  store: NodeStore;
  inbox: InboxStore;
  runtime: RuntimePort;
  relay: PersonalAssistantRelayPort;
  taskContextRelay?: { request(type: string, payload: Record<string, unknown>): Promise<ProtocolFrame> };
  image(url: string, agentId: string): Promise<string>;
  onError(error: unknown): void;
  drain?(sessionId: string): Promise<void>;
  clockNow?(): number;
  uploadScreenshot?: ScreenshotUploader;
  stageExternalImage?: ScreenshotUploader;
  uploadAttachment?: AttachmentUploader;
  downloadAttachment?: AttachmentDownloader;
  onWork?(): void;
  authorityEpoch?(): number | undefined;
  eventSources?: {
    eventInbox: EventInboxStore;
    managedEventSources?: ManagedEventSources;
  };
  proactive: TProactive;
}

export interface PersonalAssistantRuntime<
  TProactive extends ProactiveCoordinator | undefined = ProactiveCoordinator | undefined,
> {
  readonly globalAgent: GlobalAgent;
  readonly taskContext: TaskContext;
  readonly tasks: TaskExecution;
  readonly proactive: TProactive;
  useClock(now: () => number): void;
  tickLogicalClock(
    nowMs: number,
    options?: {
      /** Default: `true` (pass `false` explicitly to skip proactive coordinator tick). */
      runProactive?: boolean;
      /** Default: `false` (offline evals pass `true` to drain GlobalAgent background queues). */
      runBackground?: boolean;
      beforeProactive?: () => Promise<void> | void;
    },
  ): Promise<{ expiredEventCues: number }>;
  startWatchers(onError?: (error: unknown) => void): void;
  stopWatchers(): Promise<void>;
  /** Idempotently stops watchers (via `stopWatchers()`) and then stops `globalAgent`. */
  stop(): Promise<void>;
  /**
   * Handle a `task.execution.changed` notification.
   * - `recover: true` -> `tasks.recover([agentId])` (production Node behavior).
   * - `recover: false` (default) -> `tasks.changed(agentId, options?.reset ?? false)` (preserves HALO `reconsider=false` semantics).
   */
  handleTaskExecutionChanged(agentId: string, options?: { recover?: boolean; reset?: boolean }): Promise<void>;
  validateTaskWait(input: { agent_id: string; conversation_id: string; schedule_id: string }): Promise<TaskWaitInspection>;
  evaluationGatewayHooks(options?: {
    defaultAgentId?: string;
    recoverOnChange?: boolean;
    resetOnChange?: boolean;
    onError?: (error: unknown) => void;
  }): PersonalAssistantTaskGatewayHooks;
}

export function assemblePersonalAssistantRuntime(
  options: PersonalAssistantRuntimeOptions<PersonalAssistantProactiveOptions>,
): PersonalAssistantRuntime<ProactiveCoordinator>;
export function assemblePersonalAssistantRuntime(
  options: PersonalAssistantRuntimeOptions<false>,
): PersonalAssistantRuntime<undefined>;
export function assemblePersonalAssistantRuntime(
  options: PersonalAssistantRuntimeOptions,
): PersonalAssistantRuntime;
```

### `EvaluationChat` 增量接口（`apps/im-server/src/evaluation.ts`）

```ts
attachTaskRuntimeHooks(hooks: {
  onGatewayFrame?: EvaluationChatOptions['onGatewayFrame'];
  taskRuntimeHooks?: EvaluationChatOptions['taskRuntimeHooks'];
}): void
```

- 内部在构造期将 `options.onGatewayFrame` 与 `options.taskRuntimeHooks` 初始化到私有字段；`attachTaskRuntimeHooks` 按字段合并（仅覆盖显式传入的字段，并对 `taskRuntimeHooks` 做 `{ ...this.taskRuntimeHooks, ...hooks.taskRuntimeHooks }` 浅合并，不覆盖构造期已配置的 `state` 等其他钩子），保持构造期传参完全向后兼容。

### 关键运行时联动流

1. **逻辑时钟推进（Node & HALO 共用）**：
   - `paRuntime.useClock(readNow)` → 同步更新 `GlobalAgent` 读取的闭包、调用 `tasks.useClock(readNow)` 与 `proactive?.useClock(readNow)`。
   - `paRuntime.tickLogicalClock(nowMs, options)`（默认 `runProactive = true`、`runBackground = false`）→ ① `await tasks.expireDueEventCues(nowMs)` → ② 若 `runBackground === true` 则 `await globalAgent.tickBackground()` → ③ `await options?.beforeProactive?.()`（Node 在此处跑 `heartbeat.tick`）→ ④ 若 `runProactive !== false && proactive` 则 `await proactive.tick(nowMs)`（且若 `runBackground === true` 再补一次 `globalAgent.tickBackground()`）。
2. **离线网关帧与等待校验（HALO / DolphinBench / Memory 共用）**：
   - `im.attachTaskRuntimeHooks(paRuntime.evaluationGatewayHooks({ defaultAgentId }))` → 收到 `task.execution.changed` 帧时转发 `handleTaskExecutionChanged(targetAgentId, { recover: recoverOnChange ?? false, reset: resetOnChange ?? false })`（默认非 recover 分支透传 `reset = false`，与 HALO 既有 `taskExecution.changed(targetAgentId, false)` 完全一致）；收到 `task.wait.validate` 时调用 `validateTaskWait(...)`。
3. **合约测试防旁路（`tests/contract/test_evaluation_worker_wire.py`）**：
   - 两层明确断言，消除非 `service.ts` 命名的漏拦缺口：
     1. **全域禁裸实例化**：扫描 `apps/node/src/main.ts` 及 `evals/` 下全部非测试脚本（`.ts`/`.tsx`/`.js`/`.mjs`，排除 `*.test.*` 与 `tests/` 目录），剥离单行/块注释后禁止出现 `new GlobalAgent(`、`new TaskContext(`、`new TaskExecution(`、`new ProactiveCoordinator(`；
     2. **已知 PA 宿主入口必走共享装配**：显式断言 4 个 PA 宿主入口（`apps/node/src/main.ts`、`evals/halo/service.ts`、`evals/dolphinbench/service.ts`、`evals/owner-chat-product.ts`）均调用 `assemblePersonalAssistantRuntime(`。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更范围 / 豁免理由 | 验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 纯后端/评测运行时装配与研发文档重构，不涉及浏览器端界面、HTTP 路由或客户端共享协议 | 无 Web 变更 |
| `Desktop (macOS)` | `platform-exempt` | 不涉及桌面宿主、托盘、通知、自动更新或原生 IPC | 无 Desktop (macOS) 变更 |
| `Desktop (Windows)` | `platform-exempt` | 同上，不涉及 Windows 宿主差异或安装器 | 无 Desktop (Windows) 变更 |
| `iOS` | `platform-exempt` | 不涉及 SwiftUI 客户端、HTTP 合约或通知协议 | 无 iOS 变更 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node/src/main.ts` 迁移至共享 `assemblePersonalAssistantRuntime`，三平台共用同一 Node 入口且保持启停/时钟/任务语义不变 | M1 `[worker]` Node 构建与回归测试 + PA 装配单测 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 代码与边界审查 | ① `assemblePersonalAssistantRuntime` 与 `EvaluationChat.attachTaskRuntimeHooks` 是否完整覆盖生产 `apps/node` 与 `evals/` 三个宿主且无时钟/停机/回退风险；② 合约测试防旁路规则是否精确无误报；③ `change-workflow.md` 新增规则是否克制准确；④ 确认 `no spec delta` | `change-code-review`（最终全量 diff） | 独立审查者在 unit worktree 核对 `origin/develop..HEAD` 完整 diff、复核自动化测试与 `docs-check` / `check_platform_parity.py` 证据 |

> 说明：本次改动不涉及模型可见上下文、提示词或前端界面，无需追加 `agent-context-review` 或 `frontend-experience-review`。

## 契约层增量 (delta-spec)

- `gateway` (`docs/specs/gateway/`): `no spec delta` — 节点对外协议、命令语义、逻辑时钟推进及停机保证与现行契约完全一致，仅收口内部构造装配。
- `im` (`docs/specs/im/`): `no spec delta` — `EvaluationChat` 仅新增离线测试辅助方法 `attachTaskRuntimeHooks`，不改变 IM 服务对外接口或持久化语义。

## 风险与回退

- **风险 1：`apps/node/src/main.ts` 局部初始化顺序变化导致闭包访问未初始化变量**
  - 缓解：将 `workSync` 置于 `assemblePersonalAssistantRuntime` 之前，使 `paRuntime` 在 `SingleThread` 与 `runtime.handle` 之前完成构造，再将 `paRuntime.tasks` / `paRuntime.globalAgent` / `paRuntime.proactive` 赋值给现有局部绑定；通过 `apps/node` TypeScript 编译与现有测试验证。
- **风险 2：`evals/dolphinbench/service.ts` 或 `evals/owner-chat-product.ts` 引入 `TaskExecution` 后触发未预期 relay 调用**
  - 缓解：`TaskExecution` 构造器无网络/定时器副作用；单测与 `evals/memory/cli.test.ts`、`packages/dsh-integration/tests/dolphinbench-approval.test.ts` 验证行为零变化。
- **风险 3：合约测试正则表达式误伤测试文件或注释**
  - 缓解：合约校验采用前述两层断言（`apps/node/src/main.ts` 与 `evals/` 下全部非测试 `.ts`/`.tsx`/`.js`/`.mjs` 文件，排除 `*.test.*` 与 `tests/` 目录，并剥离单行/块注释后匹配），既不误伤测试文件，也不因非 `service.ts` 命名漏拦。
- **回退方案**：单 commit/单 PR 整体回滚即可恢复原各处内联构造，无数据迁移或持久化格式变化。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | N/A | N/A | N/A |

**Review 驱动方式**: 本 unit 为内部运行时装配重构、合约测试与流程文档收敛，无需启动常驻服务。通过构建与自动化测试驱动核验：`pnpm --filter @nano/personal-assistant build && pnpm --filter @nano/im-server build && pnpm --filter @nano/node build`、相关 `vitest` 用例、`pytest tests/contract/test_evaluation_worker_wire.py tests/contract/test_runtime_dependency_contract.py tests/contract/test_eval_suite_readme_contract.py`、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py`。

**验收前置**: 无。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 收口共享 PA 运行时装配、迁移宿主、补充合约守卫与克制流程文档 | 无 | — | `packages/personal-assistant/src/runtime-assembly.ts`, `packages/personal-assistant/src/index.ts`, `packages/personal-assistant/tests/runtime-assembly.test.ts`, `apps/im-server/src/evaluation.ts`, `apps/im-server/tests/evaluation-logical-clock.test.ts`, `apps/node/src/main.ts`, `evals/halo/service.ts`, `evals/dolphinbench/service.ts`, `evals/owner-chat-product.ts`, `evals/{halo,dolphinbench,memory}/README.md`, `tests/contract/test_evaluation_worker_wire.py`, `docs/development/change-workflow.md` | **[reviewer]** 1) 生产 Node 与 HALO/DolphinBench/Memory 评测宿主均复用同一 PA 装配入口，既有消息/任务/时钟/主动语义无回归；2) 合约检查能拦截绕过共享装配的裸实例化；3) `change-workflow.md` 同步条款克制精简且不增加无关变更负担。<br>**[worker]** 1) `@nano/personal-assistant`、`@nano/im-server`、`@nano/node` 构建与类型检查全绿；2) `runtime-assembly.test.ts` 覆盖交叉连线、`useClock` 原子切换、`tickLogicalClock` 顺序、`stopWatchers`/`stop` 及 `evaluationGatewayHooks`；3) `evaluation-logical-clock.test.ts` 覆盖 `attachTaskRuntimeHooks`；4) `vitest` 覆盖 PA/IM/Node/DSH-eval/Memory-CLI 相关测试，`pytest` 覆盖合约与 HALO 单测，`docs-check` / `check_platform_parity.py` / `ruff` 全绿。 |
