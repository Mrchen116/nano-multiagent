# bugfix-1041-windows-memory-realpath-and-dsh-workflows: Review

## 范围与版本

- 本次问题与需求/设计位置：[fix.md](fix.md)（`CLI-2`、`CLI-3b`、`DSH-1`、`DSH-2`、`DSH-3`）
- 实际 `executed_base`：`773e252c16f0a97f12421c27328f0bc380b24c0d`（`origin/develop`）
- 实际 `validated_at`：`0c031faaac6adc9ca6360b35ad053277803c43c3`
- 最终 `effective_base` / `effective_through` 与保留依据：`773e252c16f0a97f12421c27328f0bc380b24c0d` / `0c031faaac6adc9ca6360b35ad053277803c43c3`（`validated_at` 之后仅新增本 `review.md` 并执行 `docs/changes/archive/` 归档移动，源码与测试无任何变更）
- 整体结论：`Approved`

## 审查结果

| 审查项 | 能力、执行者与模式 | 判断 | 证据与说明 |
|---|---|---|---|
| `CLI-2` & `CLI-3b` Windows 记忆库相对路径 POSIX `/` 归一化、Dreaming 子目录防误删与 `git` 隐藏窗口 | `change-code-review`（`pr-reviewer-core`，独立审查 `full`） | `pass` | 受审版本 `0c031faaac6adc9ca6360b35ad053277803c43c3`：`memory-documents.ts` 与 `cli-dreaming-runner.ts` 统一 `/` 相对路径键并保持隐藏段/越界软链拦截，`spawn('git')` 启用 `windowsHide: true`；`windows-memory-and-realpath.test.ts` 实测子目录更新与未改页保留通过 |
| `DSH-1` DSH 子进程隐藏窗口与受控凭据 `.cmd`/`.bat` `CreateProcessW` 安全参数桥接 | `change-code-review`（`pr-reviewer-core`，独立审查 `full`） | `pass` | `client.ts:166`、`social-tools.ts:100-133` 与 `cli-runner.ts:81-125,223-267` 在绑定校验通过后解析 Windows 批处理垫片，以无空格/无引号 `cmd.exe /d /v:off /c set <KEY>=&%<KEY>%` 兼容 `quoteArg` 且不泄漏宿主 `baseEnv` 密钥；`windows-cli-runner-and-workflows.test.ts` 与 `credentials-cli-and-guard.test.ts` 通过 |
| `DSH-2` & `DSH-3` `fileURLToPath` 内置工作流发现与 Windows 大小写无关 `sameCanonicalPath` 规范路径同一性 | `change-code-review`（`pr-reviewer-core`，独立审查 `full`） | `pass` | `workflow/catalog.ts`、`halo.ts`、`product-host.ts` 修复 Windows 文件 URL 与 `.git` 分隔符过滤；`role-document.ts`、`document-memory.ts`、`dreaming.ts`、`configuration.ts` 等保留前置 `lstat` 非软链检查后使用 `sameCanonicalPath` 兼容小写盘符与目录大小写差异 |
| 架构依赖边界与契约一致性（corrected-delta） | `change-code-review`（`pr-reviewer-core`，独立审查 `full`） | `no spec delta` | `test_runtime_dependency_contract.py`（16 passed，确认仅通过已声明公开入口接入）、`docs_check.py` 与 `check_platform_parity.py` 全部通过 |

## Findings 与关闭

无存活 findings（独立代码审查 0 项阻塞或警告问题）。

## 流程收口

- 重要目标和关键设计覆盖：`CLI-2`、`CLI-3b`、`DSH-1`、`DSH-2`、`DSH-3` 五项跨包 Windows 路径、子进程与工作流修复及回归测试均已独立核验覆盖。
- 开放问题：无
- 最终 delta 校对：无需更新 `docs/specs/` 或 `SPEC.md`（修复 Windows 平台实现与既有记忆库、受控凭据 CLI、内置工作流及工作区边界契约的一致性，无外部接口变更）。
- 版本变化后保留 / 补验的判断与依据：归档提交仅移动 `docs/changes/` 文档至 `docs/changes/archive/`，保留 `0c031faaac6adc9ca6360b35ad053277803c43c3` 全部独立验证结论。
- 关键旅程录屏：不适用（纯后台 `cli-runtime`、`dsh-integration` 与节点配置跨平台路径及子进程修复，无前端界面交互变更）。
- 测试资源回收结果：单测临时目录均在测试清理钩子中回收；开发 worktree 按规定在 PR 合入前保留且工作区干净。
- 交付范围与剩余事项：本单范围内全部事项已完成，无剩余事项。
