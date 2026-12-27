# bugfix-1196-frontend-windows-crlf-shortcuts-and-repo-gates

- Lifecycle: `Bugfix lite`
- Baseline: `origin/develop` (`66c80c9f5`)
- Platform-Parity-Exempt: Windows-only frontend CRLF/shortcut fixes and repo CI/tooling scripts; native iOS does not use HTML `<textarea>` clipboard paste, desktop keyboard-shortcut tooltips, or Node/Python repo tooling scripts.

## 现象

在 Windows 开发与运行环境下，前端编辑器、diff 展示、跨端协议门禁和仓库工具脚本存在四组根因性缺陷：

1. **Composer emoji 粘贴 CRLF 偏移（`P1-22`）**：在 Windows 剪贴板粘贴含 `\r\n` 与 inline emoji token（如 `[微笑]`）的多行文本时，`insertHydratedPasteAtSelection` 直接把未归一化的 `\r\n` 写入 React `draft` 并计算 emoji/mention/taskLink 与光标偏移；但浏览器 `<textarea>` DOM 会剥离 `\r`，导致 `draft` 与 DOM 长度错位、mirror 高亮与选区/emoji span 漂移。
2. **工作区快捷键提示硬编码 macOS 符号与 CRLF diff 残留 `\r`（`P2-22(shortcuts)` / `P3-4(diff)`）**：`en.json` / `zh.json` 中 `collapseListShortcut`、`expandListShortcut`、`expandThreadShortcut` 硬编码 `(⌘⇧S)` / `(⌘⇧E)`，Windows 下 `workspace-splitter.tsx` 与 `thread-column.tsx` 仍显示 macOS 快捷键；`DiffCard`（`tool-detail-renderers.tsx`）仅按 `\n` 切分 unified diff，Windows CRLF diff 行尾残留 `\r`，破坏空行占位与文本展示。
3. **Desktop Shell 协议兼容性门禁缺口与 Windows 路径分隔符漂移（`M-01`）**：
   - `scripts/contract-inventory/desktop-shell-protocol.ts` 中 `extractDesktopHttpBodiesContract` 使用字符串切片拼接 `decl.file` 相对路径，未归一化为 POSIX `/`，在 Windows 上产生反斜杠 key 导致 `contract_fingerprint` 与 macOS/Linux 不一致；`scripts/contract-inventory/package-exports.ts` 同样用 `join()` 拼接 `manifest` 相对路径。
   - `compareDesktopShellProtocol` 仅核对当前 HEAD 的单一快照 `contract_fingerprint`，开发者可在修改/删除 Desktop HTTP 路由、请求/响应 schema、boot payload 或 window bridge 后直接执行 `generate-desktop-http.ts --ack-shell-protocol` 覆写指纹，绕过 `shell_protocol` 版本递增或 `optional_capabilities` 兼容契约检查。
4. **Windows 行尾、Python 编码/工具解析与路径门禁失败（`P1-23/24` / `P2-22(scripts)` / `P3-5(ci_typecheck)`）**：
   - `.gitattributes` 未声明默认 LF 规则，Windows `core.autocrlf=true` 检出后 `generate-desktop-http.ts` / `generate-client-contracts.ts` / `generate-interactive-ui.ts` / `generate-ios-interactive.ts` 的 `--check` 模式因 `\r\n !== \n` 误报漂移。
   - `scripts/e2e_ui.py` 顶层无条件 `import fcntl` 且直接调用 `npm` / `pnpm`（未通过 `shutil.which` 解析 `.cmd` shim）且省略 `encoding="utf-8"`。
   - `scripts/dev_host.py`、`scripts/e2e-feishu-probe.py` 与 `scripts/ci_typecheck.py` 读写文件未显式指定 `encoding="utf-8"`；`scripts/ci_typecheck.py` 未用 `shutil.which` 解析 `pnpm` 等命令。
   - `scripts/check_source_size.py` 的 `_working_tree()` 用 `file.resolve() != file.absolute()` 判定符号链接；当工作目录本身位于 Windows 8.3 短路径、目录 junction、大小写盘符差异或 macOS `/var` 别名下时，普通源码文件会被误判为非常规文件而阻断。

## 根因

1. `composer-emoji.ts` 的 `insertHydratedPasteAtSelection` 与 `chat-composer.tsx` 的 `handleTextareaPaste` 缺少 `\r\n` / `\r` -> `\n` 归一化；`tool-detail-renderers.tsx` 的 `DiffCard` 仅按 `"\n"` 切行；`en.json`/`zh.json` 把平台相关的快捷键符号直接写死在静态文案中。
2. `desktop-shell-protocol.ts` 的 `compareDesktopShellProtocol` 缺少 `base..head` 语义兼容比较器，也没有消费 CI 的 `NANO_CONTRACT_BASE_REF` / `CHANGE_MANIFEST` 比较基准与当前契约面；`extractDesktopHttpBodiesContract` 与 `package-exports.ts` 依赖宿主路径分隔符。
3. 仓库缺少 `.gitattributes` 文本行尾约定且生成脚本 `--check` 按原始字节/字符串严格对比；多个 Python 脚本依赖 POSIX 专用模块（`fcntl`）、POSIX PATH 自动解析或系统默认 locale 编码；`check_source_size.py` 把工作目录自身的路径规范化差异与仓内相对路径符号链接混为一谈。

## 修复计划

1. **前端（Web/Desktop）**：
   - 在 `composer-emoji.ts`（`insertHydratedPasteAtSelection`）及 `chat-composer.tsx`（`handleTextareaPaste`）中对粘贴文本执行 `.replace(/\r\n?/g, "\n")` 归一化。
   - 将 `en.json`/`zh.json` 的 `collapseListShortcut`、`expandListShortcut`、`expandThreadShortcut` 改为 `{{shortcut}}` 参数化文案，在 `workspace-splitter.tsx` 与 `thread-column.tsx` 按平台传入 `⌘⇧S`/`Ctrl+Shift+S` 与 `⌘⇧E`/`Ctrl+Shift+E`。
   - 将 `tool-detail-renderers.tsx` 中 `DiffCard` 的行切分改为 `/\r?\n/`。
2. **Desktop Shell 协议兼容性门禁（`M-01`）**：
   - 归一化 `desktop-shell-protocol.ts`（`relative(contractsSrcDir, decl.file).replaceAll('\\', '/')`）与 `package-exports.ts`（POSIX `/` manifest 路径）的跨平台路径键。
   - 抽象纯函数 `compareDesktopShellProtocolTransition(baseSpec, baseSurface, headSpec, headSurface)` 与 `loadBaseDesktopShellContract(root, baseRef)`（从指定基准提交通过 `git show`/`git archive` 提取并计算 `baseSurface`，无副作用且清理临时目录），确保：
     - 禁止任何平台 `shell_protocol` 回退；
     - 当契约面相对于基准发生变化且某平台未递增 `shell_protocol` 时，仅允许**纯增量且已在 `optional_capabilities` 注册（含非空 `fallback`）的 HTTP operation 及其专属 query/body**，任何破坏性变更（移除/修改已有路由、query、body/引用类型、history socket、boot payload、window bridge，或新增未注册为 optional capability 的路由）一律阻断并指明需要递增 `shell_protocol` 的平台。
   - 在 `scripts/contract-inventory/index.ts`、`scripts/generate-desktop-http.ts` 与 `.github/workflows/ci.yml`（`backend-checks`：`fetch-depth: 0` 并为 `pnpm inventory:contracts` 传入 `NANO_CONTRACT_BASE_REF` / `NANO_CONTRACT_HEAD_REF`，同时满足 `test_only_typecheck_can_be_reused` 约束）接入该基准比较。
3. **行尾与 Python 脚本跨平台修复**：
   - 更新 `.gitattributes` 添加 `* text=auto eol=lf`（保留 `*.bat`/`*.cmd` CRLF、常见二进制格式以及现有 3 条自定义规则）。
   - 在 `generate-desktop-http.ts`、`generate-client-contracts.ts`、`generate-interactive-ui.ts`、`generate-ios-interactive.ts` 的读取与 `--check` 比较中归一化 `\r\n` -> `\n`。
   - 修复 `scripts/e2e_ui.py`（跨平台文件锁 `fcntl`/`msvcrt`、`shutil.which` 解析 `npm`/`pnpm`/`node`/`git`、显式 `encoding="utf-8"`）、`scripts/dev_host.py`、`scripts/e2e-feishu-probe.py`、`scripts/ci_typecheck.py`（`shutil.which` + `encoding="utf-8"`）以及 `scripts/check_source_size.py`（基于 `Path.cwd().resolve()` 与仓内逐段 `is_symlink()` 判断普通文件，避免受工作目录短路径/别名误伤）。
4. **测试覆盖**：
   - 前端新增 CRLF emoji 粘贴、Windows/macOS 快捷键提示、CRLF unified diff 单元测试。
   - 新增 `desktop-shell-protocol` 基准兼容性与 Windows 分隔符单元测试。
   - 新增 `check_source_size.py`（别名 cwd 放行 + 仓内 symlink 拦截）、`e2e_ui.py`、`ci_typecheck.py`、`dev_host.py` 跨平台单元测试。

## 验证记录

- 前端单测与类型检查：`(cd src/IM/frontend && ./node_modules/.bin/vitest run src/features/chat/emoji/default-emoji.test.tsx src/features/chat/four-pane-workspace.test.tsx src/features/chat/components/native-tool-detail.test.tsx && ./node_modules/.bin/tsc -b --noEmit)` — **20/20 passed**, `tsc -b --noEmit` 0 errors。
- Desktop shell 协议兼容性门禁单测与实仓检查：`pnpm exec vitest run packages/product-contracts/tests/desktop-shell-protocol.test.ts`（**7/7 passed**，含真实临时 Git 仓提取基准提交拦截未递增 `shell_protocol` 的破坏性变更，以及合成 PR merge commit 对齐 `develop base.sha` 的防绕过回归测试）、`pnpm exec tsc -p scripts/contract-inventory`、`pnpm check:client-contracts`、`pnpm check:ios-runtime`、`pnpm typecheck`、`NANO_CONTRACT_BASE_REF=origin/develop NANO_CONTRACT_HEAD_REF=HEAD pnpm inventory:contracts` — 全部通过。
- Python 契约与集成测试：`pytest tests/contract/test_source_file_size_contract.py tests/contract/test_ci_typecheck.py tests/contract/test_ci_pr_diff_contract.py tests/contract/test_ci_change_scope_contract.py tests/contract/test_client_contract_parity.py tests/contract/test_runtime_dependency_contract.py tests/integration/test_e2e_ui.py tests/integration/test_dev_host.py -q`（首轮 **205/205 passed**，复审修复后 `test_e2e_ui.py` / `test_ci_typecheck.py` / `test_source_file_size_contract.py` / `test_ci_pr_diff_contract.py` **53/53 passed**，含 Windows `msvcrt.LK_NBLCK` 重试与异常解锁单测）。
- 仓库门禁：`ruff check .`、`ruff format --check .`、`python3 scripts/check_source_size.py`（0 blocked）、`./scripts/docs-check` — 全部通过。
