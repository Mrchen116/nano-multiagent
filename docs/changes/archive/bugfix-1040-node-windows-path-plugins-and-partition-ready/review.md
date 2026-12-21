# bugfix-1040-node-windows-path-plugins-and-partition-ready: Review

## 范围与版本

- 本次问题与需求/设计位置：[fix.md](fix.md)（`NODE-2`、`NODE-3`、`NODE-4`、`NODE-5`、`NODE-6`）
- 实际 `executed_base`：`773e252c16f0a97f12421c27328f0bc380b24c0d`（`origin/develop`）
- 实际 `validated_at`：`083c3d9bf2eddcc21033c29428f0fa473b7c4901`
- 最终 `effective_base` / `effective_through` 与保留依据：`773e252c16f0a97f12421c27328f0bc380b24c0d` / `HEAD`（在独立受审版本 `083c3d9bf2eddcc21033c29428f0fa473b7c4901` 基础上仅于 `local-admin.ts` 的 `probeDesktopWorkers` 补齐显式空字符串 `candidatePath === ''` 时保持空搜索路径 `''` 的 3 行分支及 `service-path.test.ts` 回归单测，其余全部改动原样保留）
- 整体结论：`Approved`

## 审查结果

| 审查项 | 能力、执行者与模式 | 判断 | 证据与说明 |
|---|---|---|---|
| `NODE-2` Windows 服务 `PATH` 分号合并、大小写无关去重与用户 CLI 目录探测 | `change-code-review`（`pr-reviewer-core`，独立审查 `full`） | `pass` | 受审版本 `083c3d9bf2eddcc21033c29428f0fa473b7c4901`：`service-path.ts`、`lifecycle.ts`、`local-admin.ts` 按优先级合并 `configuredPath`、环境 `Path`、系统目录与实际存在的用户 CLI 目录，保留 `Path` 键大小写并隔离 `NANO_OWNER_CONFIG_ROOT`；`service-path.test.ts` 6/6 通过 |
| `NODE-3` & `NODE-4` Solo 克隆无 Git 降级与本地事件源插件 Windows `.cmd` 启动/进程树回收 | `change-code-review`（`pr-reviewer-core`，独立审查 `full`） | `pass` | `solo-bridge.ts:737-760` 隐藏 `git` 窗口并在缺失 `git.exe` 时清理半成品 `.git` 保留完整记忆快照；`event-plugin-host.ts:65-97,171-256` 使用 `mergeCliEnvironment`、`resolveWorkerExecutable`、`spawnWindowsSafe` 与 `terminateRuntimeTree`；`event-plugin-host.test.ts` 与 `node-windows-and-ready-fixes.test.ts` 全部通过 |
| `NODE-5` & `NODE-6` 主动回收休眠 `ordinary` 分区就绪态保持与 `gateway.log` 有界字节尾部脱敏读取 | `change-code-review`（`pr-reviewer-core`，独立审查 `full`） | `pass` | `main.ts:440-453,718-729,1969,2153` 与 `lifecycle.ts:555-567` 在主动回收空闲 `ordinary` 时保持 `ready: true`（`runtime_pid: process.pid`）且保留崩溃 `unavailable` 语义；`local-admin.ts:868-938` 与 `lifecycle.ts:625-655` 改为有界 `FileHandle.read`、多字节安全对齐及先脱敏后过滤 |
| 架构依赖边界与契约一致性（corrected-delta） | `change-code-review`（`pr-reviewer-core`，独立审查 `full`） | `no spec delta` | `test_runtime_dependency_contract.py`（16 passed）、`docs_check.py` 与 `check_platform_parity.py` 全部通过，无客户端协议变更 |

## Findings 与关闭

无存活 findings（独立代码审查 0 项阻塞或警告问题）。

## 流程收口

- 重要目标和关键设计覆盖：`NODE-2`、`NODE-3`、`NODE-4`、`NODE-5`、`NODE-6` 五项节点守护进程修复与跨平台回归单测均已独立核验覆盖。
- 开放问题：无
- 最终 delta 校对：无需更新 `docs/specs/` 或 `SPEC.md`（使 Windows 与混合运行时节点行为回归既有守护进程契约，无外部接口变更）。
- 版本变化后保留 / 补验的判断与依据：针对 Windows CI `windows-worker-launch.test.mjs:57` 补齐 `probeDesktopWorkers('')` 显式空路径约束并复跑 `service-path.test.ts`（7/7）、`desktop-local-admin.test.ts`、`custom-acp-workers.test.ts` 与全部门禁通过；其余模块与 `083c3d9bf2eddcc21033c29428f0fa473b7c4901` 完全一致，保留独立验证结论。
- 关键旅程录屏：不适用（纯后台 Node 守护进程环境、子进程生命周期、状态文件与日志尾部读取修复，无前端界面交互变更）。
- 测试资源回收结果：单测临时目录均在 `finally` 中自动清理；开发 worktree 按规定在 PR 合入前保留且工作区干净。
- 交付范围与剩余事项：本单范围内全部事项已完成，无剩余事项。
