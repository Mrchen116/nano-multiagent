# bugfix-1281-windows-compat-and-tests: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/bugfix-1281-windows-compat-and-tests/fix.md`
- 实际 `executed_base` / `validated_at`：`8f013da7588854c0e7a53f30f634b2d4fce7799b` / `66c76e9c8c7baa0298aea92941cf406a6dc324c2`
- 最终 `effective_base` / `effective_through` 与保留依据：`8f013da7588854c0e7a53f30f634b2d4fce7799b` / `66c76e9c8c7baa0298aea92941cf406a6dc324c2`（本轮收口提交仅更新 `fix.md` 与 `review.md` 记录，无产品代码或测试代码增量，沿用独立审查在 `66c76e9c8c7baa0298aea92941cf406a6dc324c2` 的最终结论）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| Batch 1 四个 Windows 生产修复是否保住全部原始不变量（`pwsh` 审批与非自动放行、`WindowsJobRunner` 零竞态且保留 exit 0 release、`external.ts` 拦截 Windows 设备/管道且不误伤正常路径、`stop_receipts` 路径键规范化） | `change-code-review`，独立子代理 `2b0c95d6-e6f2-4c20-8b90-b83f7e399a6d`，full + 2 轮 closure/patch 复审 | pass | 审查全量 diff `8f013da75..429fec977`，核对 `sensitiveTools` 全调用方（`managementNeedsApproval`/`pa-create-agent`/`personal-agent-creation`）、`NanoApproval`、`WindowsJobRunner.cs` 嵌套 `hStartupJob`+`hJob` 全分支、`stop_receipts.rs` 复用 `strip_windows_verbatim_prefix`；独立针对活体 Windows 命名管道验证 `external.ts` 白名单修复覆盖全部绕过向量且零误报；核验 15x `WindowsJobRunner` 压测（0 失败）、`cargo test stop_receipts`（2/2, 0 warning）、11 组定向 Vitest（127/127）。限制：未在本地运行 Linux/macOS 宿主，跨平台行为通过平台守卫静态核对 |
| Batch 3 Windows 测试与 Python 工具链修复是否未削弱原有回归保护且符合 CI 静态检查 | `change-code-review`，独立子代理 `2b0c95d6-e6f2-4c20-8b90-b83f7e399a6d`，full | pass | 核对 `deepseek-official`、`pythonBin`（4 份 TS 测试）、`cli-dreaming` `.cmd` shim、`device-pairing` `uname()`、`computer-desktop` `{ platform: 'darwin' }`、`windows-security-guards-and-paths` `NANO_EVAL_PIPE_TOKEN`、9 份 POSIX `pytest.importorskip`、junction `.resolve()`、`shutil.which("pnpm")`、`encoding="utf-8"`、回环 `trust_env=False` 与 `test_ci_change_scope_contract` 缓存；验证 `PYTHONUTF8=0` 下 140 passed / 9 skipped、`critical-im-client.mjs` exit 0，并独立运行 `ruff check` 与 `ruff format --check`（16 个 `.py` 文件全部通过） |

### 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 仅在服务端 `apps/im-server/src/personal-agent-management.ts` 的 `sensitiveTools` 补齐 Windows 壳工具名 `'pwsh'`，未改动助手设置 HTTP 协议、字段或前端交互；核对 `src/IM/frontend/src/` 无服务端 `sensitiveTools` 副本，现有 Web 助手设置与审批卡片流程完整保留 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 仅在服务端 `sensitiveTools` 补齐 `'pwsh'`，未改动 `AgentProfile` / `tool_allowlist` / PA 审批卡片的客户端契约；核对 `src/IM/ios/NanoIM/` 不维护服务端敏感工具白名单，现有 iOS 助手设置与审批卡片渲染完整保留 |

## Findings 与关闭

- **F1（Blocking / High，CONFIRMED）**：`packages/personal-assistant/src/external.ts:31-57` — 首轮独立审查在活体 Windows 命名管道上复现了 UNC 管道路径（`\\localhost\pipe\<name>` 等）和混合斜杠前缀（`\/./pipe/<name>`、`/\\?\\pipe\\<name>`）绕过 `assertSafeLocalOutboundPath()`。
  - **Resolution**：提交 `f94bc8941` 改为混合斜杠设备前缀拦截、仅白名单常规 `\\?\<Drive>:\` 与非 `pipe`/`mailslot` 的 `\\?\UNC\` 路径、拦截 UNC `pipe`/`mailslot` 共享，并补充回归用例。
  - **独立关闭依据**：独立审查者在 `f94bc8941` 上对活体管道复测全部原 7 个向量与 `\\?\Mailslot\...` 均已拦截，标记原 Finding 1 为 `closed`。
- **F2（Non-blocking / Low，CONFIRMED）**：`apps/desktop/src/local_node/stop_receipts.rs:13-15` — 手写 `\\?\UNC\` / `\\?\unc\` 前缀剥离未覆盖混合大小写 `\\?\Unc\`，且与 `super::strip_windows_verbatim_prefix` 重复。
  - **Resolution**：提交 `f94bc8941` 复用 `super::strip_windows_verbatim_prefix` 并补充 `\\?\Unc\Server\Share\config.yaml` 单测。
  - **独立关闭依据**：独立审查者在 `f94bc8941` 核验代码与 `cargo test stop_receipts`（2/2, 0 warning），标记为 `closed`。
- **PF1（Blocking / Medium，CONFIRMED）**：`packages/personal-assistant/src/external.ts:35` — 复审 `f94bc8941` 时发现 `WINDOWS_UNC_SHARE_RE` 仅匹配单个分隔符，活体 Windows 管道测试显示重复分隔符（`\\localhost\\pipe\<name>`、`\\127.0.0.1///pipe/<name>`）仍可绕过。
  - **Resolution**：提交 `429fec977` 将 `WINDOWS_UNC_SHARE_RE` 收紧为 `[\\/]+` 并补充回归用例，`external.test.ts` 16/16 通过。
  - **独立关闭依据**：独立审查者在 `429fec977` 上复核 diff、构建产物 `packages/personal-assistant/lib/external.js` 与活体探针，标记 PF1 为 `closed`，给出最终裁决 `Approved`，无存活 findings。

- **PR #1092 外部独立 Review 收口（`da6f3974e..66c76e9c8`）**：
  - 针对外部独立审查提出的 `WindowsJobRunner.cs` 解除 `hStartupJob` 未检查 Win32 返回值、以及缺少启动/关停竞态与嵌套父 Job 自动化回归两点意见，提交 `66c76e9c8` 补齐显式 `SetInformationJobObject` 校验/报错与 `tests/integration/windows-job-runner.test.mjs` 两条原生回归测试（5/5 通过，7.6s）。
  - **独立关闭依据**：独立审查者 `2b0c95d6-e6f2-4c20-8b90-b83f7e399a6d` 审查 `da6f3974e..66c76e9c8` 补丁并独立编译 `WindowsJobRunner.cs`（0 warnings），确认两点均 `closed`，维持最终裁决 `Approved`，无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：Batch 1 全部 4 项生产兼容修复（含对应回归测试）与 Batch 3 全部 Windows 测试/工具链修复均已覆盖并验证通过。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：no spec delta（不改变用户可见协议或跨端交互契约，仅修补 Windows 平台实现缺口与测试兼容性）
- 版本变化后保留 / 补验的判断与依据：首轮审查 `df75ed29f` 后经两轮定向补修（`f94bc8941`、`429fec977`），均已完成独立 closure 复审并全量关闭，其余未改动文件沿用 `df75ed29f` 证据（`typecheck` / `inventory:contracts` / `check:client-contracts` / `check:ios-runtime` / 11 组 Vitest / 140 项 Python 测试 / 15x `WindowsJobRunner` 压测 / `ruff`）。
- 关键旅程录屏（适用时）：不适用；本 unit 不涉及任何 Web/Desktop/iOS 界面改动。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：已清理临时编译的 C# `.exe`/`.config` 复制件与 `apps/desktop/gen/schemas/windows-schema.json`，无残留进程；开发 worktree `.worktrees/bugfix-1281-windows-compat-and-tests` 按规则保留至 PR 合入后清理（owner: 后续合并/收尾 Agent，触发条件: PR 合入 `develop`）。
- 交付范围与剩余事项：分支 `unit/bugfix-1281-windows-compat-and-tests` 已归档并就绪，待推送远端并向 `develop` 发起 PR（提交说明/PR 正文需附 `Platform-Parity-Exempt` 如五端检查提示）；第二批（Windows NTFS ACL 收紧与 DSH 0.4.0 Windows 启动性能专项）留待后续独立 change unit。
