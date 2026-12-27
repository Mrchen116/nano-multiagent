# bugfix-1190: 修复 HALO ESM 加载、凭据/解释器/审批/技能与评估沙箱 Windows 安全边界及 DSH 文件锁问题

## Relations

- Related: `feat-932-cli-main-agent-runtimes`, `bugfix-1104-windows-dreaming`

## 原始报告

> 汇总自全仓 Windows 扫描（P0-2、P1-9(dsh)、P1-15、P1-16、P1-17、P1-18、P1-19、P1-20、P2-14、P2-15、P2-16、P3-3(mcp-apps)、P3-4）：
> - P0-2：`evaluation/halo.ts:276` 传入原始 Windows 文件路径给 Cordis ESM 插件加载器，触发 `ERR_UNSUPPORTED_ESM_URL_SCHEME`。
> - P1-15：`credentials/guard.ts:64` 对驱动器相对路径（`/foo`）误走 `isAbsolute(expanded) ? normalize(expanded) : resolve(baseDir, expanded)`，在多盘符 Windows 下按 `process.cwd()` 盘符而非 `baseDir` 盘符解析导致守卫失效。
> - P1-16：`credentials/target-binding.ts` 解释器黑名单遗漏 `.exe` 变体（`bash.exe`/`sh.exe`/`py.exe`/`wscript.exe`/`cscript.exe`/`mshta.exe` 等）、遗漏粘连 `/C...`/`/K...`，且内置 Ctrip 迁移仅匹配 `node` 而非 `node.exe` 且区分大小写。
> - P1-17：`policy/file-approval.ts` `ordinary()` 在 CC 规则下未在 Windows 忽略大小写（`.GIT/config`、`Agents.md` 可绕过保护）。
> - P1-18 / P1-19：`knowledge/files.ts` `skill_manage` 仅按 `/` 检查 `..` 且未拒绝 `\`、以 `safePath(root, path)` 替代 `safePath(directory, path)` 可跨出目标技能目录，跨盘归档 `rename` 遇 `EXDEV` 失败，旧记忆按 `\n§\n` 拆分损坏 CRLF；`knowledge/runtime.ts` `used()` 未校验 `!isAbsolute(path)` 致跨盘 `relative()` 误命中技能根。
> - P1-20 / P2-16 / P3-4：`dreaming-agent.ts`、`document-memory.ts`、`dolphinbench-runtime.ts`、`evaluation/runtime.ts`、`halo-runtime.ts`、`dreaming.ts` 的 `glob`/清单遍历仅按 `/` 拆分 `..` 且受保护文件（`_index.md`/`ROLE.md`/`proactivity-signals.md`）大小写敏感；`review-files.ts` 路径键在 Windows 区分大小写；`halo-runtime.ts` `gitMemoryLog` 缺 `windowsHide: true` 且仅按 `\n` 拆行。
> - P1-9(dsh) / P2-14 / P2-15 / P3-3：`configuration-inspector.ts` 与 `index.ts` `rm` 缺 Windows 重试；`history.ts`/`workflow/catalog.ts`/`files.ts`/`dolphinbench.ts` `rename` 缺瞬时锁重试；`evaluation.ts`/`dolphinbench.ts`/`halo.ts` 未在 Windows 用 `terminateRuntimeTree` 清理子进程树；`evaluation/mcp-apps.ts` 浅拷贝环境变量产生大小写重复键。

## 现象 / 复现

1. **HALO 评估在 Windows 必崩**：Cordis 动态 `import('C:\\...\\halo-runtime.js')` 立即抛出 `ERR_UNSUPPORTED_ESM_URL_SCHEME`。
2. **Windows 安全边界绕过**：多盘符下 `/secret` 绕过 `canonicalizeGuardPath`；绑定 `bash.exe` / `py.exe` / `cscript.exe` / `mshta.exe` 或 `cmd.exe /Cwhoami` 绕过解释器约束；`.GIT/config` 或 `agents.md` 绕过 CC 文件审批；`references/..\\..\\other-skill\\SKILL.md` 绕过 `skill_manage` 路径约束；`glob` 传入 `..\\..\\secret`（含省略 `path`）绕过 Dreaming 与评估沙箱；Windows `pwsh` 绕过 `proactivity-signals.md` 防护；跨盘 `relative('C:\\a', 'D:\\b')` 被误判属于该技能根。
3. **DSH 运行时 Windows 锁与进程残留**：反病毒扫描或子进程延迟退出触发 `rm`/`rename` `EBUSY`/`EPERM` 失败；跨盘技能归档报 `EXDEV`；评估中止仅杀父进程导致子进程树泄漏。

## 根因

多处路径解析、边界守卫、文件替换与进程终止仍采用 POSIX 隐含假设（`/` 分隔符、大小写敏感、单盘符 `isAbsolute`、无重试 `rename`/`rm`、POSIX 进程组 `kill(-pid)`）。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与回归审查 | HALO 包名导出加载、凭据守卫/解释器/CC审批/技能/记忆与评估沙箱的 Windows 边界加固及 `rename`/`rm`/进程树修复是否直指根因且无回归 | `change-code-review` | 冻结提交 diff + `cli-runtime` & `dsh-integration` 新增与既有单测 |

**关键旅程录屏**: 不录（纯 DSH 安全边界、知识存储与评估运行时修复，无 UI 改动）。

## 修复

- 提交：`7a9149b47`、`6b28944d3`
- **HALO ESM 加载与评估进程树收尾**（`packages/dsh-integration/src/evaluation/{halo,halo-runtime,dolphinbench,dolphinbench-runtime,runtime,mcp-apps}.ts`、`packages/dsh-integration/src/evaluation.ts`）：
  - `halo.ts` 改用包导出说明符 `'@nano/dsh-integration/evaluation/halo-runtime'` 对齐 `evaluation.ts` / `dolphinbench.ts`，并在 Windows 退出钩子与关停路径改用 `%SystemRoot%\System32\taskkill.exe /T /F` 与 `terminateRuntimeTree`；`evaluation.ts` 与 `dolphinbench.ts` 同步切到 `terminateRuntimeTree` 与重试 `rm`/`rename`；
  - `halo-runtime.ts` 在省略 `path` 提前放行之前先校验 `glob` `args.pattern`（拦 `isAbsolute`、Windows 盘符路径与 `/[\\/]/` 中的 `..`），onboarding `ROLE.md` 改用 `sameCanonicalPath`，`gitMemoryLog` 补充 `windowsHide: true` 与 `/\r?\n/` 拆行；`dolphinbench-runtime.ts`、`evaluation/runtime.ts`、`mcp-apps.ts` 同步加固 `glob` 反斜杠、`sameCanonicalPath` 与 `mergeCliEnvironment()`。
- **凭据、解释器与文件审批边界**（`packages/dsh-integration/src/credentials/guard.ts`、`packages/cli-runtime/src/credentials/target-binding.ts`、`packages/dsh-integration/src/policy/file-approval.ts`）：
  - `guard.ts` 改用 `win32.resolve(baseDir, expanded)` / `posix.resolve(baseDir, expanded)` 锚定驱动器相对路径到 `baseDir` 盘符；
  - `target-binding.ts` 补齐 Windows `.exe` 解释器变体，将 `mshta`/`mshta.exe` 移入绝对禁止表 `ALWAYS_BANNED_CLI_EXECUTABLES`，将 `/c`/`/k` 及粘连形式限定到 `CMD_EXECUTABLES`（避免误拒 POSIX `/c...`、`/k...` 路径），并让内置 Ctrip 迁移支持 `node.exe` 及 Windows 大小写无关路径；
  - `file-approval.ts` 导出并在 `ordinary()` 中对 `win32` 启用大小写无关保护与 `/[\\/]/` 拆段。
- **知识库、Dreaming 沙箱与文件锁重试**（`packages/dsh-integration/src/fs-retry.ts`、`packages/dsh-integration/src/knowledge/{files,runtime,dreaming-agent,document-memory,review-files,dreaming}.ts`、`packages/dsh-integration/src/{history,configuration-inspector,index}.ts`、`packages/dsh-integration/src/workflow/catalog.ts`）：
  - 新增 `fs-retry.ts`（`renameWithRetry` 与 `WINDOWS_RM_RETRY_OPTIONS`），统一修复 `files.ts`、`history.ts`、`workflow/catalog.ts`、`dolphinbench.ts`、`configuration-inspector.ts`、`index.ts` 的瞬时锁 `rename`/`rm` 失败；
  - `knowledge/files.ts` 将 `skill_manage` 的 `file_path` 统一把 `\` 归一化为 `/` 后再校验白名单根（`references/`、`templates/`、`scripts/`、`assets/`）、禁止 `..`/空段/盘符冒号，并改用 `safePath(directory, path)` 锁死单技能目录（合法 Windows 反斜杠子路径可直接使用，穿越仍完全拦截）；`curate()` 遇 `EXDEV` 降级 `cp(verbatimSymlinks:true)` + `rm`，旧记忆改按 `/\r?\n§\r?\n/` 拆分，`F4`/统计改用 `sameCanonicalPath`；
  - `knowledge/runtime.ts` `used()` 补 `!isAbsolute(path)` 防止跨盘 `relative()` 误命中技能根；`dreaming-agent.ts`、`document-memory.ts`（含 `bash || pwsh` 拦截大小写 `PROACTIVITY-SIGNALS.md`）、`review-files.ts`（`realpathSync.native` + `\\?\UNC\`/`\\?\` 规范化）、`dreaming.ts` 全面对齐 Windows 路径语义。

## 验证

- **新增回归测试**：
  - `packages/dsh-integration/tests/windows-security-guards-and-paths.test.ts`（6/6）：覆盖多盘符 `/...` 凭据守卫、Windows `.exe` 解释器 / `mshta.exe` / 粘连 `/C` `/K` 拦截 + POSIX `/custom`/`/kit`/`/config`/`/Code` 放行 + `node.exe` Ctrip 迁移、Windows CC 文件审批大小写无关防护、`KnowledgeFiles` 反斜杠及跨技能穿越拦截与 CRLF `§` 拆分、HALO 包导出名 + `renameWithRetry`、HALO 省略 `path` 时 `glob` 穿越拦截以及 `DocumentMemory` 对 `pwsh` 读 `PROACTIVITY-SIGNALS.md` 的阻断。
- **既有回归与门禁校验**：
  - `credentials-cli-and-guard.test.ts`（5/5）、`codex-file-approval.test.ts`（3/3）、`knowledge.test.ts`（6/6）、`workflow-catalog.test.ts`（1/1）、`halo-evaluation.test.ts`（2/2）全部通过；
  - 相关包 build/typecheck、`scripts/check_source_size.py`（阻断 0 份）、`test_test_naming_and_size_contract.py` & `test_runtime_dependency_contract.py`（19/19）、`scripts/docs-check`、`scripts/check_change_unit_archived.py` 全部通过。
