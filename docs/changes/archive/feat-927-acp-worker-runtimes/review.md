# Gate 4 Independent Review — `feat-927-acp-worker-runtimes`

- **Change Unit**: `feat-927-acp-worker-runtimes`（节点接入本地自定义 ACP 外部执行引擎）
- **Branch**: `unit/feat-927-acp-worker-runtimes`
- **受审版本 (Reviewed HEAD)**: `6b0bbb9db`（基线 `c218f2708`，首轮受审 `228856753`，二轮复审收口 `6b0bbb9db`）
- **整体结论**: **`Approved`**

## 范围与版本

- **基线提交**: `c218f2708`（已定稿 `spec.md`、`design.md`、Gate 2 `Approved` `design-review.md` 及 7 份 delta-spec）
- **首轮实现提交**: `228856753`（契约与多端 codegen、通用 ACP v1 Driver 与全出口脱敏、节点热更新与零 Token 探测、IM 路由与 Work 展示名快照、Desktop Rust 宿主、Web 节点/Agent UI、iOS SwiftUI 模型与视图）
- **复审收口提交**: `6b0bbb9db`（补齐权限审批/插件审批与 `control('send')` 错误脱敏、Desktop `probe-workers` 保留自定义 ACP 引擎、未知运行时提示补全 `acp:<slug>`、以及 Web/iOS 不可用诊断文案与弹窗吸底收口）
- **delta-spec 对齐**: **`aligned`**（7 份 delta-spec 与实现一致，已合并至 `docs/specs/`）

## 审查结果

| 审查编组 | 覆盖能力 | 审查轮次 | 受审提交 | 判断 | 核心结论 |
|---|---|---|---|---|---|
| 编组 1：代码实现、契约一致性与 Agent Context 审查 | `change-code-review`, `agent-context-review` | Round 1 → Round 2 | `228856753` → `6b0bbb9db` | **Approved** | Round 1 发现的 1 项权限审批载荷脱敏缺口与 2 项预警均在 `6b0bbb9db` 完整修复并补齐回归测试；静态工具定义与系统提示词前缀稳定、动态 `runtime-context` 准确呈现显示名与脱敏不可用诊断、全 6 出口脱敏无明文泄露、7 份 delta-spec 完全对齐。 |
| 编组 2：真实产品旅程与前端体验审查 | `product-journey-review`, `frontend-experience-review` | Round 1（并在 `6b0bbb9db` 收口非阻塞建议） | `228856753`（补强于 `6b0bbb9db`） | **Approved** | 在隔离 `--profile daily` 环境实测真实 IM + Node + Web + 本地 ACP v1 子进程：新增/编辑/三态掩码 env/删除保护、按显示名派工、Work 视图 `runtime_display_name` 快照与 `[redacted]` 脱敏、Host Auto Reviewer 审批与桌面/窄屏布局均验证通过；`6b0bbb9db` 进一步落地了非阻塞诊断文案、弹窗吸底按钮与跨平台提示语优化。 |

## 验证证据汇总

### 编译、静态契约与单元测试（基于 `6b0bbb9db`）

- `pnpm build` / `pnpm --filter @nano/dsh-integration build && pnpm --filter @nano/node build`：通过（exit 0）
- `npm --prefix src/IM/frontend run build`（`tsc -b && vite build`）：通过（exit 0）
- `cargo check`（`apps/desktop`，基于 `228856753`，`6b0bbb9db` 未改 Rust 文件）：通过（0 warnings / 0 errors）
- `swiftc -parse`（全部 7 份变更 `.swift` 文件，含 `6b0bbb9db` 的 `AgentWorkerPolicyView.swift`）：通过（exit 0）
- `pnpm inventory:contracts`（4,242 observations，0 errors）与 `pnpm check:client-contracts`：通过（exit 0）
- `pytest tests/contract/test_runtime_dependency_contract.py`：15/15 通过
- 后端 Vitest（`custom-acp-worker.test.ts`、`local-worker-manager.test.ts`、`local-worker-policy.test.ts`、`custom-acp-workers.test.ts`、`desktop-local-admin.test.ts`、`worker-models.test.ts`、`node-runtime-settings.test.ts`）：7 文件 34/34 通过
- 前端 Vitest（`custom-acp-worker.test.tsx`、`worker-policy-field.test.tsx`、`node-runtime-settings-section.test.tsx` + 全量既有前端单测）：全部通过

### 真实产品旅程与实机 LLM 联调证据（隔离 `--profile daily`）

- 在独立隔离工作区 `/tmp/nano-e2e-feat-927` 启动真实 IM + Node + Web，接入本地自包含 ACP v1 stdio 夹具（`fake-acp-v1-worker.mjs`）：
  1. 在线注册 `acp:local-acp-demo`（显示名 `Local ACP Demo`），验证 `<ownerRoot>/acp-worker-secrets.json` 权限 `0600`、节点 `config.yaml` 仅存 `env_keys` 无明文、零 Token 探测就绪；
  2. 验证 `--auth-error` 分类为未登录认证引导及删除自定义引擎清理密文；
  3. 实机 LLM PA 两轮真实对话：按显示名 `Local ACP Demo` 派工至 `acp:local-acp-demo`，验证 Work 委派记录携带 `runtime_display_name: "Local ACP Demo"`、输出与 Work 历史中敏感 env 被脱敏为 `[redacted]`，且 `[REQUIRE_PERM]` 动作经 Host Auto Reviewer（`nano-codex-reviewer`）审评放行，0 工具错误；
  4. 真实 Playwright 浏览器核验 Web 节点详情抽屉（`1280×800` 与 `390×844`）、独立添加/编辑自定义 ACP 引擎弹窗、Agent 后台执行引擎配置页与聊天 Work 轨迹视图。
- Gate 4 全部编组通过后已执行 `./scripts/e2e-down.sh --wt /tmp/nano-e2e-feat-927 && rm -rf /tmp/nano-e2e-feat-927` 并核实无残留进程、端口与临时目录。

## 历史问题闭环 (Findings & Closure)

| 来源 | 级别 | 问题描述 | 处理与复验 | 状态 |
|---|---|---|---|---|
| 编组 1 Round 1 | CRITICAL | `packages/dsh-integration/src/local-workers/manager.ts` 在 `onPermission`、`pluginBridge.callTool` 审批回调及 `control('send')` 报错捕获中未先对自定义 ACP Worker 敏感环境变量值脱敏 | 在 `6b0bbb9db` 对 `onPermission`（`input`/`summary`）、`pluginBridge` 审批参数与 `control('send')` 报错统一应用 Worker 专属脱敏器，补充 `local-worker-manager.test.ts` 直接回归测试，编组 1 Round 2 复验关闭 | Closed |
| 编组 1 Round 1 | WARNING | `apps/node/src/local-admin-cli.ts` 的 `probe-workers` 未传入已配置的自定义 ACP 引擎列表，导致 Desktop 编辑 `PATH` 时自定义行短暂消失 | 在 `6b0bbb9db` 补齐 `inspectLocalNode` 拥有者校验与 `configuredAcpWorkers()` 透传，并在 `custom-acp-workers.test.ts` 直接覆盖 `runLocalAdminCli(['probe-workers'])`，编组 1 Round 2 复验关闭 | Closed |
| 编组 1 Round 1 | WARNING | `packages/dsh-integration/src/local-workers/policy.ts:402` 未知运行时错误提示遗漏 `acp:<slug>` | 在 `6b0bbb9db` 补全 `or acp:<slug>.` 并加单测，编组 1 Round 2 复验关闭 | Closed |
| 编组 2 Round 1 | WARNING（非阻塞） | Agent 设置页与 iOS 在自定义 ACP 引擎不可用时回退到了通用「本机未安装该工具」文案，弱化了握手/认证失败诊断 | 在 `6b0bbb9db` 更新 `worker-policy-field.tsx` 与 `AgentWorkerPolicyView.swift` 优先展示 `catalogEntry.detail` | Closed |
| 编组 2 Round 1 | NOTE | 自定义 ACP 弹窗底部按钮未吸底且助记提示提及 POSIX `0600` 术语 | 在 `6b0bbb9db` 固定 `.acp-modal-footer` 在 `.acp-modal-body` 滚动区下方，并将提示语调整为平台中性的「本机受保护的密文文件中」 | Closed |

## 流程收口

- 最终结论: **Approved**
- 开放问题: 无
- 归档状态: 已合并全部 7 份 delta-spec 至 `docs/specs/`，并归档至 `docs/changes/archive/feat-927-acp-worker-runtimes/`
