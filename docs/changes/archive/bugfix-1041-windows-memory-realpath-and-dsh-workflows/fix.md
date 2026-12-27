# bugfix-1041: Windows 记忆库正斜杠路径归一化、大小写无关规范路径校验、DSH 隐藏窗口与受控批处理 CLI 启动及工作流路径修复

Platform-Parity-Exempt: Backend-only Windows path normalization, case-insensitive canonical realpath equality, DSH subprocess windowsHide/batch CLI support, and fileURLToPath workflow resolution across cli-runtime, dsh-integration, and node configuration; no client protocol or UI changes.

## Relations

- Related: `feat-977`, `feat-998`, `feat-1018`

## 原始报告

Phase 1 代码审计（`win-node-cli` `#10` / `audit-verifier` `#13` Item 14）在 `origin/develop` (`04a90a67da432541866cde2e14cd3817442bce2d`) 发现以下 5 项跨 `packages/cli-runtime`、`packages/dsh-integration` 与 `apps/node/src/configuration.ts` 的 Windows 缺陷：

1. **`CLI-2` + `CLI-3b`**：`MemoryDocuments` 在 Windows 上通过 `join(directory, item.name)` 和 `relative(this.root, absolute)` 生成含反斜杠 `\` 的相对路径键（如 `entities\foo.md`），而 `CliDreamingRunner.listStageMarkdownFiles` 与 Git 输出均使用 POSIX 正斜杠 `entities/foo.md`，导致后台 Dreaming 写回已有子目录页面时因 `beforeVersions[relPath]` 失配报冲突，甚至在删除同步循环中将未改动的子目录页面误判为已删除并执行 `formalDocs.remove()`；此外 `git update-index` 收到反斜杠路径、`fs.watch` 无法过滤 `.git\...`、`MemoryDocuments` 内部 `spawn('git')` 缺少 `windowsHide: true`。
2. **`DSH-1`**：`packages/dsh-integration/src/client.ts`（启动 DSH `ordinary`/`pa`/`model-probe` 与 `ConfigurationInspector`）和 `packages/dsh-integration/src/assets/social-tools.ts` 均遗漏 `windowsHide: true`，在无控制台的 Windows 桌面宿主下弹出闪烁黑窗；同时 `packages/dsh-integration/src/credentials/cli-runner.ts` 将裸命令或 `.cmd`/`.bat` 直接传给 `ctx.subprocess.spawn`，而 `@deepseek-ai/dsh-subprocess-local` 的 `WindowsJobRunner` 仅搜索 `.com`/`.exe` 并直接调用 `CreateProcessW`，导致 Windows 上所有 `.cmd`/`.bat` 受控凭据 CLI（如 `az`、`gcloud`、`npx`、`pnpm`、`wrangler`、`lark-cli`）均以 `ENOENT` 或 Win32 `193 (EFTYPE)` 失败。
3. **`DSH-2`**：`packages/dsh-integration/src/workflow/catalog.ts:72` 与 `packages/dsh-integration/src/evaluation/halo.ts:275` 使用 `new URL(..., import.meta.url).pathname` 而非 `fileURLToPath`，在 Windows 上生成带前导斜杠与 `%20` 编码的非法路径 `"/C:/..."`，导致内置工作流（如 `deep-research`）无法被发现；`evaluation/product-host.ts:98` 使用 `path.split('/')` 无法在 Windows 反斜杠路径下过滤 `.git`。
4. **`DSH-3`**：`role-document.ts`、`memory-documents.ts`、`document-memory.ts`、`dreaming.ts` 与 `apps/node/src/configuration.ts` 在通过 `lstat` 排除符号链接后，使用严格大小写敏感的 `realpath(p) === p` 校验路径，导致 Windows 上盘符小写（`c:\Users\...`）或目录大小写非规范的合法路径被误判为符号链接，进而使 `ROLE.md` 返回 `role_unavailable`、`proactivity-policy.md` 被静默跳过、专属工作区删除见证校验失配。

## 现象 / 复现

1. **Windows Dreaming 误删或写回子目录记忆失败**：当 Agent 记忆库存在 `entities/alice.md` 或 `knowledge/guide.md` 时，Windows 上 `formalDocs.versions()` 返回 `{"entities\\alice.md": "<hash>"}`，`CliDreamingRunner` 以 `"entities/alice.md"` 查表得到 `null`（触发 `apply` 版本冲突），随后遍历 `beforeVersions` 时见 `stagedFiles.has("entities\\alice.md") === false` 误触发删除。
2. **Windows DSH 弹窗与受控 `.cmd` CLI 不可用**：Windows Desktop 启动、模型探测或能力检查时闪烁 `node.exe` 窗口；DSH 主 Agent 调用绑定到 `.cmd` 工具的 `external_credential` 受控 CLI 时报 `SUBPROCESS_SPAWN_NOT_FOUND` / `SUBPROCESS_SPAWN_FAILED`。
3. **Windows 内置工作流丢失**：Windows 上 DSH Agent 调用 `WorkflowCatalog.list()` / `resolve('deep-research')` 报 `Unknown Workflow: deep-research`。
4. **Windows 小写盘符路径下 `ROLE.md` / `proactivity-policy.md` / 工作区见证失效**：当路径以 `c:\...` 传入时，`realpath` 返回 `C:\...`，严格 `===` 比较返回 `false`。

## 根因

1. `MemoryDocuments` 部分遍历（如 `consolidationIssues` 的 `collectMarkdown`）已使用 POSIX `'/'` 拼接，但 `refresh()`、`path()`、`fs.watch` 与 `repositoryIssues()` 仍使用宿主 `node:path` 的 `join`/`relative` 原生分隔符。修复必须保住的不变量：所有记忆库内相对路径键、回执路径与 Git 索引路径跨平台统一为 POSIX `'/'`，同时继续拦截 `..`、绝对路径、空段、隐藏文件/目录（`.` 前缀）与越界软链。
2. `dsh-subprocess-local` 在 Windows 上基于 `CreateProcessW`（及沙箱 `CreateProcessAsUserW`）和 `CommandLineToArgvW` 风格 `quoteArg` 组装命令行，不经过 shell，因此无法直接启动 `.cmd`/`.bat`。修复必须保住的不变量：先对用户请求的原始 `command` 与 `args` 执行 `assertCliInvocationMatchesBinding`（严禁裸 shell/解释器绕过绑定），仅在绑定校验通过后在 `win32` 解析可执行文件；若目标为 `.cmd`/`.bat`，拒绝含 `"` / CR / LF / NUL 的危险参数，通过一次性环境变量传入双引号包裹的命令行，并以无空格、无引号的参数段 `['/d', '/v:off', '/c', 'set', '<KEY>=&%<KEY>%']` 调用 `%SystemRoot%\System32\cmd.exe`（兼容 `quoteArg` 且在批处理运行前清空桥接环境变量，不泄漏宿主环境密钥）。
3. ESM `URL.pathname` 并非文件系统路径；在 Windows 上必须使用 `node:url` 的 `fileURLToPath`。
4. Windows NTFS 默认大小写不敏感但保留规范大小写，`realpath` 会返回磁盘规范大小写。修复必须保住的不变量：保留前置 `lstat` 非符号链接检查（真实软链/重解析点或指向其他目录的路径仍被拒绝），仅在 `win32` 上将规范化后的 `win32.toNamespacedPath(win32.resolve(...)).toLowerCase()` 用于路径同一性比对。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| `core-review` (`@pr-reviewer-core`) | 记忆库 `/` 归一化、Windows 规范路径同一性、DSH `windowsHide` 与 `.cmd` 受控 CLI 启动及 `fileURLToPath` 修复是否准确且不破坏沙箱/软链防护 | `change-code-review` | `pnpm --filter @nano/cli-runtime build && pnpm --filter @nano/cli-runtime test && pnpm --filter @nano/dsh-integration test && pnpm exec vitest run apps/node/tests/configuration.test.ts && pnpm typecheck && pytest tests/contract/test_runtime_dependency_contract.py -q` |

**关键旅程录屏**: 不录：纯后台运行时（`cli-runtime`、`dsh-integration`、`node` 配置校验）跨平台路径与子进程修复，无前端 UI 交互变更。

## 修复

- `packages/cli-runtime/src/knowledge/role-document.ts`：导出 `sameCanonicalPath(actual, expected, platform)`，在 `win32` 将路径规范化为 `win32.toNamespacedPath(win32.resolve(...)).toLowerCase()` 后比对路径同一性（POSIX 保持严格 `===`），并在 `resolveRoleFile` 中保留前置 `lstat` 非符号链接检查后使用该函数校验规范路径。
- `packages/cli-runtime/src/knowledge/memory-documents.ts`：导出 `toMemoryRelativePath`，将 `path()`、`refresh()`、`fs.watch` 与 `repositoryIssues()` 中的记忆库相对路径统一归一化为 POSIX 正斜杠 `/`（继续拒绝 `..`、绝对路径、空段、`.` 隐藏段与越界软链）；为内部 `spawn('git', ...)` 增加 `windowsHide: true`；在 `open()`、`gitChanges()` 与 `consolidationIssues()` 中使用 `sameCanonicalPath`。
- `packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts`：在写回与删除比对前将 `formalDocs.versions()` 的路径键统一归一化为 POSIX `/`，防止含反斜杠键导致版本冲突或误删子目录页面。
- `packages/dsh-integration/src/knowledge/{document-memory,dreaming}.ts`：`proactivity-policy.md` 的 `realpath` 同一性检查改用 `sameCanonicalPath`。
- `packages/dsh-integration/src/client.ts`：`RuntimeClient` 启动 DSH 子进程时补齐 `windowsHide: true`。
- `packages/dsh-integration/src/credentials/cli-runner.ts`：导出 `prepareControlledCliSpawn`，在 `assertCliInvocationMatchesBinding` 通过后于 `win32` 解析目标可执行文件；当目标为 `.cmd`/`.bat` 时拦截含 `"` / CR / LF / NUL 的参数，将双引号包裹的完整命令放入一次性环境变量，并以无空格、无引号的 `['/d', '/v:off', '/c', 'set', '<KEY>=&%<KEY>%']` 调用 `%SystemRoot%\System32\cmd.exe`（兼容 `dsh-win32-process` 的 `quoteArg` 且在执行前清空桥接变量，不泄漏宿主环境密钥）。
- `packages/dsh-integration/src/assets/social-tools.ts`：使用 `mergeCliEnvironment` 合并环境、在 `win32` 用 `resolveWorkerExecutable` 解析命令、通过 `spawnWindowsSafe(..., { windowsHide: true })` 启动子进程、在 `win32` 超时/取消时调用 `terminateRuntimeTree` 终止整棵进程树，并在媒体下载目录校验中使用 `sameCanonicalPath`。
- `packages/dsh-integration/src/workflow/catalog.ts`、`packages/dsh-integration/src/evaluation/{halo,product-host}.ts`：将 `new URL(..., import.meta.url).pathname` 替换为 `fileURLToPath(new URL(..., import.meta.url))`；将 `.git` 路径段过滤改为 `path.split(/[\\/]/)`。
- `apps/node/src/configuration.ts`：`workspaceIdentity`、`exclusiveWorkspace` 与 Global Agent 工作区不可变校验改用 `sameCanonicalPath`。
- `packages/cli-runtime/tests/windows-memory-and-realpath.test.ts`、`packages/dsh-integration/tests/windows-cli-runner-and-workflows.test.ts`：补齐 `CLI-2,3b` 与 `DSH-1,2,3` 回归测试。

## 验证

- `pnpm --filter @nano/cli-runtime build && pnpm --filter @nano/dsh-integration build`（通过）
- `pnpm exec vitest run packages/cli-runtime/tests/windows-memory-and-realpath.test.ts packages/dsh-integration/tests/windows-cli-runner-and-workflows.test.ts apps/node/tests/configuration.test.ts packages/dsh-integration/tests/credentials-cli-and-guard.test.ts packages/dsh-integration/tests/workflow-catalog.test.ts packages/dsh-integration/tests/memory-documents.test.ts packages/dsh-integration/tests/role-document.test.ts packages/dsh-integration/tests/social-tools.test.ts packages/cli-runtime/tests/cli-dreaming-and-rehydration.test.ts`（全部通过）
- `pnpm typecheck`（全仓 9 个 workspace 包 + `evals` + `scripts/contract-inventory` 全部通过，0 错误）
- `NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py -q`（18 passed）
- `python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1041-windows-memory-realpath-and-dsh-workflows`（全部通过）
