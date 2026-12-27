# bugfix-1190: 修复 HALO ESM 加载、凭据/解释器/审批/技能与评估沙箱 Windows 安全边界及 DSH 文件锁问题 — 审查记录

- **Change Unit**: `bugfix-1190-windows-security-guards-and-dsh-paths` (Bugfix lite)
- **Executed Base**: `66c80c9f565ebaa7b1aef7ac21b531fa60d7e0bb`
- **Pre-Fix Reviewed HEAD**: `7a9149b475d38387a80259d3302f7a085b7c91d3`
- **Reviewed HEAD (`validated_at`)**: `28051f57d2ddd0fca3ce23b14998b3fc1f47687d`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, subagent `3bb597ea-a29f-4b15-a1a7-8d87f27333de`)
- **Overall Verdict**: `Approved`

## 审查结果表

| 维度 | 判断 | 依据 |
|---|---|---|
| HALO ESM 包导出与评估沙箱（`halo.ts`、`halo-runtime.ts`、`dolphinbench*`、`evaluation*`） | pass | 统一改用 `'@nano/dsh-integration/evaluation/halo-runtime'`；`halo-runtime.ts` 在省略 `path` 前拦截 `glob` 穿越与盘符路径并补 `windowsHide`；Windows 退出与中止改用进程树终止 |
| 凭据守卫、解释器绑定与 CC 文件审批（`guard.ts`、`target-binding.ts`、`file-approval.ts`） | pass | 多盘符驱动器相对路径锚定到 `baseDir` 盘符；`/c`/`/k` 粘连开关严格限定 `CMD_EXECUTABLES` 不误拒 POSIX 路径；`mshta(.exe)` 移入禁止表；CC 审批在 Windows 大小写无关 |
| 知识库、Dreaming 沙箱与 `ReviewFiles`（`files.ts`、`runtime.ts`、`dreaming-agent.ts`、`document-memory.ts`、`review-files.ts`） | pass | `skill_manage` 将合法 Windows `\` 路径归一化为 `/` 后再校验白名单根/禁止 `..` 与冒号并锁死单技能目录、`EXDEV` 跨盘降级拷贝、CRLF `§` 拆分、`used()` 判 `!isAbsolute`、`DocumentMemory` 覆盖 `bash || pwsh` 拦截 `PROACTIVITY-SIGNALS.md`、`ReviewFiles` 正确保留 UNC 前缀 |
| DSH 文件锁重试与环境变量合并（`fs-retry.ts`、`history.ts`、`catalog.ts`、`configuration-inspector.ts`、`index.ts`、`mcp-apps.ts`） | pass | 统一 `renameWithRetry` 与 `WINDOWS_RM_RETRY_OPTIONS`，`mcp-apps.ts` 改用 `mergeCliEnvironment()` |
| 依赖边界与类型检查 | pass | 受影响包构建 0 错误，`check_source_size.py` 0 阻断，契约 pytest 19/19 通过 |
| 契约 Delta 对齐 | no spec delta | Bugfix lite 安全边界与运行时可靠性修复，无外部契约变更 |

## 审查发现处置

- `[HIGH][F1]` `packages/cli-runtime/src/credentials/target-binding.ts:97-98,163-164`：`/c`、`/k` 全局加入 `INLINE_EXEC_PREFIXES` 误拒 POSIX `/custom/script.mjs`、`/kit/run.py` 等合法路径。已在 `6b28944d3` 将 `/c`、`/k` 与前导 `/` 开关严格限定于 `CMD_EXECUTABLES` 并补 POSIX 正例与 `cmd.exe` 反例测试，闭环复审确认 **closed**。
- `[HIGH][F2]` `packages/dsh-integration/src/evaluation/halo-runtime.ts:319-324,362-366`：`glob` 未传 `path` 时提前返回绕过 `args.pattern` 穿越校验。已在 `6b28944d3` 将 `glob` 模式校验前置到缺失 `rawPath` 放行之前并补直接单测，闭环复审确认 **closed**。
- `[HIGH][F3]` `packages/dsh-integration/src/knowledge/document-memory.ts:269`：仅拦 `exec.name === 'bash'` 遗漏 Windows 实际 shell 工具 `'pwsh'`。已在 `6b28944d3` 扩展为 `bash || pwsh` 并补单测，闭环复审确认 **closed**。
- `[MEDIUM][F4]` `packages/cli-runtime/src/credentials/target-binding.ts:60-61`：`mshta.exe` 留在解释器表仍放行 `javascript:...`。已在 `6b28944d3` 移入 `ALWAYS_BANNED_CLI_EXECUTABLES` 并补单测，闭环复审确认 **closed**。
- `[LOW][F5]` `packages/dsh-integration/src/knowledge/review-files.ts:25-27` & `guard.ts:3`：`\\?\UNC\` 前缀剥离顺序会破坏 UNC 路径；移除 `guard.ts` 冗余导入。已在 `6b28944d3` 修复，闭环复审确认 **closed**。

## 流程收口

- **总评**: `Approved`
- **开放问题**: 无
