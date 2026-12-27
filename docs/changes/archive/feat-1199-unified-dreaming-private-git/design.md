# feat-1199: 双端轻量私有 Git、Dreaming 宿主统一提交与平台原生 Shell 适配 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **私有 Git 解析与记忆版本层（`@nano/cli-runtime`）**：
  - [packages/cli-runtime/src/knowledge/memory-documents.ts](../../../packages/cli-runtime/src/knowledge/memory-documents.ts)：当前 `command()`（L94-106）直接 `spawn('git', ...)` 且仅支持 `string` stdin；`open()`（L161）直接 `git init --quiet`；`gitEnvironment()`（L912-914）未屏蔽用户/系统配置与属性文件；`repositoryIssues()`（L366-394）把所有未提交改动标为 `'Uncommitted change'`，迫使 DSH Dreaming 模型自行运行 `git add/commit`。
  - [packages/cli-runtime/src/knowledge/dreaming-prompts.ts](../../../packages/cli-runtime/src/knowledge/dreaming-prompts.ts)：L205 含 `"in the updated page or commit message"`，L228-235 将 CLI sandbox（禁止模型跑 `git`）与 DSH 非 sandbox（要求模型用 `bash` 跑 `git diff/status/add/commit`）分裂为两套提示词。
  - [packages/cli-runtime/src/knowledge/memory-anchors.ts](../../../packages/cli-runtime/src/knowledge/memory-anchors.ts)：L94 报错文案（会被注入修复轮次）含 `"in the page or commit message"`。
  - [packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts](../../../packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts)：L1777-1786 在临时沙箱调用 `stageDocs.repositoryIssues()` 后手工过滤 `'Uncommitted change'`；本次将其收敛到 `repositoryIssues({ allowUncommitted: true })`，并经由 `MemoryDocuments` 自动继承私有 Git 隔离与统一 `consolidationPrompt`（沙箱无正式 `.git` 历史，不改变其现有沙箱回写语义）。
- **DSH Dreaming 维护执行层（`@nano/dsh-integration`）**：
  - [packages/dsh-integration/src/knowledge/dreaming-agent.ts](../../../packages/dsh-integration/src/knowledge/dreaming-agent.ts)：L33 硬编码 `import * as NativeBash from '@deepseek-ai/dsh-tool-bash'`、L128/140/141/168 硬编码 `'bash'`、L249-282 校验 `repositoryIssues()` 并以 `Review, stage and commit the required changes.` 催促模型自行 `git commit`。
  - [packages/dsh-integration/package.json](../../../packages/dsh-integration/package.json)：已声明 `@deepseek-ai/dsh-tool-bash: "0.2.2-rc.5"`，尚未显式声明同版本 `@deepseek-ai/dsh-tool-pwsh`（已在根 `pnpm-lock.yaml` 锁定，源码实核确认注册工具名 `'pwsh'` 并支持 `{ enableRunInBackground: false, promoteOnTimeout: false }`）。
- **节点快照复制（`apps/node`）**：
  - [apps/node/src/solo-bridge.ts](../../../apps/node/src/solo-bridge.ts)：L712-770 `copyCleanMemorySnapshot()` 直接调用 `'git'` 且支持测试注入 `options.gitBinary`，未复用私有 Git 与全量配置隔离。
- **双端打包、落盘校验、外部 URL 契约盘点与 CI**：
  - [scripts/build-desktop-archives.py](../../../scripts/build-desktop-archives.py)、[scripts/build-windows-archives.py](../../../scripts/build-windows-archives.py)、[scripts/package-macos-desktop.py](../../../scripts/package-macos-desktop.py)、[packaging/desktop/layout.mjs](../../../packaging/desktop/layout.mjs)、[packaging/windows/layout.mjs](../../../packaging/windows/layout.mjs)、[packaging/desktop/macos/distribution.py](../../../packaging/desktop/macos/distribution.py)、[scripts/contract-inventory/external.ts](../../../scripts/contract-inventory/external.ts)、[tests/unit/test_desktop_packaging.py](../../../tests/unit/test_desktop_packaging.py)。

### 既有约束

- 架构红线（`AGENTS.md` & `tests/contract/test_runtime_dependency_contract.py`）：`@nano/cli-runtime` 不依赖 `@deepseek-ai/*`、PA、Channels、IM 或 `apps/node`；`apps/node` 已合法依赖 `@nano/cli-runtime`；`@nano/dsh-integration` 仅通过公开 exports 接入 `@deepseek-ai/dsh-tool-pwsh` / `@deepseek-ai/dsh-tool-bash`。
- 发行包共存边界：`scripts/build-headless-archives.py`（Headless Linux/macOS）与 `scripts/build-node-release.mjs`（`nano-node.tgz`）同样写入 `.nano-release.json`（前者亦共享 `packaging/desktop/layout.mjs`），但**不内置私有 Git**；且 `apps/node/tests/desktop-update-publication.test.ts` 在 macOS/Windows CI 上直接加载真实 `packaging/desktop/layout.mjs` 校验不含 `apps/im-server/lib/main.js` 的合成测试包。因此 fail-closed 判定与 `layout.mjs` 验真必须精确区隔。
- macOS 公证/分发硬约束（`packaging/desktop/macos/distribution.py`）：`desktop-runtime-darwin-arm64.tar.gz` 内所有成员须为常规文件（无符号链接），所有 Mach-O 二进制须含 `arm64` 且 `minos <= apps/desktop/tauri.conf.json` 的 `minimumSystemVersion`（动态读取，当前 `15.0`），`distribution.py` 自动对其进行 `--options runtime` 签名。
- 外部下载 URL 必须固定版本并校验 SHA-256，并在 `scripts/contract-inventory/external.ts` 登记。

### 可复用能力

- **复用机制**：
  - `MemoryDocuments` 已有临时 `GIT_INDEX_FILE` + `read-tree` + `hash-object` + `update-index` + `write-tree` + `commit-tree` + `update-ref` 无工作区污染 plumbing 写入模式，可直接扩展为原子批提交 `commitPendingChanges()`。
  - `scripts/private_git_bundle.py` 直接复用 `build-desktop-archives.py` 的 `download_url_to_file()`、`cache_dir` + `.verified-sha256` 标记缓存模式，供 `build-desktop-archives.py` 与 `build-windows-archives.py` 共享。
  - `packaging/desktop/macos/distribution.py` 已自动检测并签名 `runtime` 归档内所有 Mach-O 二进制，仅需在 `verify_archive()` 中与 `found_node` 对称补上 `found_git`（`item.name == "git/bin/git"`）门禁。
- **实测验证的最小二进制基线**：
  - **Windows x64**：官方 `MinGit-2.56.1.2-64-bit.zip`（SHA-256 `e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28`）PE 导入表递归闭包仅需 **5 个文件**（`ucrt64/bin/git.exe`、`libiconv-2.dll`、`libintl-8.dll`、`libpcre2-8-0.dll`、`libz-1.dll`），解压 7.31 MiB / gzip **3.67 MiB**。
  - **macOS arm64**：官方 `git-2.50.2.tar.xz`（SHA-256 `b9d6be0e286803466f998ced664566de3368534eca7eda6d5d9358e40f55c151`）以 `NO_CURL=1 NO_EXPAT=1 NO_OPENSSL=1 NO_TCLTK=1 NO_GETTEXT=1 NO_PERL=1 NO_PYTHON=1 NO_SVN_TESTS=1 NO_INSTALL_HARDLINKS=1` + `-arch arm64 -mmacosx-version-min=<min_macos>` 编译并 `strip -x`，产出 **1 个独立二进制**（3.28 MiB，gzip ~1.3 MiB），`otool -L` 仅链接系统 `CoreServices`、`CoreFoundation`、`libz.1.dylib`、`libiconv.2.dylib`、`libSystem.B.dylib`。

### 相关历史

- `bugfix-1197`（PR #986）与 `feat-1198`（PR #988）处理 Windows 外部 CLI 启动与进程树回收，与本 unit 文件面正交。

## 架构总览

```mermaid
flowchart TB
  subgraph Packaging["双端构建与 runtime 归档 (scripts/private_git_bundle.py)"]
    WinMinGit["MinGit-2.56.1.2-64-bit.zip\n(SHA-256 校验 + PE 导入闭包裁剪 5 文件)"] -->|"runtime/git/{git.exe,*.dll,private-git-manifest.json}"| WinRT["desktop-runtime-win32-x64.tar.gz\n& windows-runtime-x64.zip\n(.nano-release.json: bundled_private_git=true)"]
    MacSrc["git-2.50.2.tar.xz\n(SHA-256 校验 + 动态 min_macos 编译 arm64)"] -->|"runtime/git/{bin/git,private-git-manifest.json}"| MacRT["desktop-runtime-darwin-arm64.tar.gz\n(distribution.py 自动签名 + found_git 校验)"]
  end

  subgraph Runtime["宿主记忆层 (@nano/cli-runtime)"]
    Resolver["private-git.ts\n1. NANO_MEMORY_GIT_PATH (无效则 fail-closed)\n2. runtime 兄弟路径 (execPath / moduleUrl)\n3. 仅 bundled_private_git===true 时 fail-closed;\n   Headless / nano-node.tgz / 开发态回退系统 git"]
    IsoEnv["彻底隔离环境与参数\n清 GIT_*; GIT_CONFIG_NOSYSTEM=1; GIT_ATTR_NOSYSTEM=1\nGIT_CONFIG_GLOBAL=<null>; GIT_TERMINAL_PROMPT=0\nGIT_EXEC_PATH 仅 bundled 时设为私有目录\n-c core.hooksPath=<null> -c commit.gpgsign=false\n-c core.autocrlf=false -c core.quotepath=false -c safe.directory=*"]
    MemDocs["MemoryDocuments\n- repositoryIssues({ allowUncommitted })\n- consolidationIssues(..., { extraCommitMessages })\n- commitPendingChanges({ message })\n- syncMemoryIndex() / rollbackBatch()"]
    Resolver --> MemDocs
    IsoEnv --> MemDocs
  end

  subgraph Dreaming["统一 Dreaming 整理流水线"]
    DSH["DSH Dreaming (dreaming-agent.ts)\nWindows: @deepseek-ai/dsh-tool-pwsh (pwsh)\nPOSIX: @deepseek-ai/dsh-tool-bash (bash)\n只改 Markdown, 禁跑 git, 聚合全批助手文本"]
    CLI["CLI Dreaming (cli-dreaming-runner.ts)\n隔离沙箱只改 Markdown, 复用 allowUncommitted"]
    DSH -->|"校验通过 → commitPendingChanges → syncMemoryIndex"| MemDocs
    CLI -->|"校验通过 → 回写 + syncMemoryIndex"| MemDocs
  end
```

## 关键决策

1. **私有 Git 采用极致精简原生二进制放入 `runtime/git/`，以显式清单标记驱动 fail-closed，绝不修改系统 `PATH` 且不误伤 Headless/在线发行版**
   - 理由：已实测 `MemoryDocuments` 与 `solo-bridge` 的全部 Git 调用均为内置本地 C 子命令。Windows 5 文件裁剪仅增 3.67 MiB gzip、macOS 单文件仅增 ~1.3 MiB gzip，零兼容风险。
   - 显式声明与定位顺序（`packages/cli-runtime/src/knowledge/private-git.ts`）：
     - `build-desktop-archives.py`（`desktop-darwin-arm64` / `desktop-win32-x64`）与 `build-windows-archives.py`（`win32-x64`）在 `.nano-release.json` 中显式写入 `"bundled_private_git": true`，并在 `runtime/git/private-git-manifest.json` 写入对应平台元数据；Headless（`build-headless-archives.py`）与在线包（`build-node-release.mjs`）不写该字段。
     - `resolvePrivateGitBinary()` 顺序：
       1. 若设置 `NANO_MEMORY_GIT_PATH`：校验其为存在文件并返回 `{ binary, source: 'env' }`，无效则直接 fail-closed 抛错；
       2. 查找打包 `runtime` 兄弟路径：Windows 为 `resolve(dirname(execPath), 'git/git.exe')`（及从 `import.meta.url` 定位版本根的 `runtime/git/git.exe`），macOS 为 `resolve(dirname(execPath), '../git/bin/git')`（及 `runtime/git/bin/git`）；存在则返回 `{ binary, execPathDir: dirname(binary), source: 'bundled' }`；
       3. 若未找到私有 Git，检查版本根 `.nano-release.json`：仅当其显式声明 `bundled_private_git === true` 时 fail-closed 报错拒绝退回系统 `PATH`；否则（Headless Linux/macOS、在线 `nano-node.tgz`、本地开发态）回退 `{ binary: 'git', source: 'system' }`。
   - 拒绝备选：仅凭 `.nano-release.json` 或 `layout.mjs` 存在就 fail-closed（会误伤所有 Headless/在线节点）；或引入完整 MinGit / `isomorphic-git`。

2. **全量隔离用户与系统 Git 配置与属性，修正 `core.hooksPath` 与 `GIT_EXEC_PATH` 语义边界**
   - 理由：屏蔽 `~/.gitconfig`、`/etc/gitconfig`、`/etc/gitattributes`、全局 GPG 签名、全局 hooks 与 `core.autocrlf`。
   - 方案：
     - 定义平台空设备 `gitNullDevice(platform)`：Windows 为 `'NUL'`，POSIX 为 `'/dev/null'`。
     - `buildIsolatedGitEnv()` 清除继承环境中的所有 `GIT_*` 键（大小写无关），注入 `GIT_CONFIG_NOSYSTEM=1`、`GIT_ATTR_NOSYSTEM=1`、`GIT_CONFIG_GLOBAL=<nullDevice>`、`GIT_TERMINAL_PROMPT=0`；**仅当 `source === 'bundled'` 时**设置 `GIT_EXEC_PATH=<execPathDir>`，当 `source !== 'bundled'`（系统 `git` 或 `NANO_MEMORY_GIT_PATH`）时严禁设置 `GIT_EXEC_PATH`（保持已清除，防止破坏常规 Git 查找 `libexec/git-core`）。
     - `privateGitConfigArgs(platform)` 返回 `['-c', `core.hooksPath=${nullDevice}`, '-c', 'commit.gpgsign=false', '-c', 'core.quotepath=false', '-c', 'safe.directory=*']`；`init` 显式带 `--quiet --template=`、补齐 `.git/info` 并写入仓内 `core.autocrlf=false`（不通过 `-c` 覆写仓内显式 `core.autocrlf`，同时宿主/用户全局配置已由 `GIT_CONFIG_NOSYSTEM=1` + `GIT_CONFIG_GLOBAL=<null>` 隔离，且 `commitPendingChanges()` 走 `hash-object -w --no-filters --stdin` 保持原字节）。
     - `apps/node/src/solo-bridge.ts` 保留 `options.gitBinary` 测试覆写优先权，默认走 `resolvePrivateGitBinary()`，所有调用复用 `buildIsolatedGitEnv()` 与 `privateGitConfigArgs()`，并在 `git commit` 追加 `--no-verify`。

3. **统一由宿主 `MemoryDocuments` 执行 DSH Dreaming 原子 Git 提交，补齐边缘态与基础设施失败语义**
   - 理由：统一 DSH Dreaming 与 CLI Dreaming 的「模型只改 Markdown + 给说明 → 宿主校验 → 宿主原子提交 → 宿主刷新 `_index.md` → 违规回滚」契约。
   - 方案：
     - `MemoryDocuments` 的 `command()` 扩展支持 `input?: string | Buffer`。
     - `repositoryIssues(options?: { allowUncommitted?: boolean })`：默认 `allowUncommitted = false`（保持既有无新增来源时脏仓触发修复语义）；DSH Dreaming 与 `cli-dreaming-runner.ts` 校验阶段传 `{ allowUncommitted: true }`，仅报告真正仓库合规问题（缺失/超限 `MEMORY.md`、非 `.md`/隐藏/符号链接、被忽略的未追踪 `.md`）。
     - `consolidationIssues(beforeVersions?, initialDirtyPaths?, startHead?, options?: { extraCommitMessages?: string })`：硬锚点检查合并 `startHead..HEAD` 提交日志与 `extraCommitMessages`。
     - `commitPendingChanges(options?: { message?: string })`（在 `this.serial` 内执行）：
       1. 查询 `gitChanges()` 并排除 `_index.md`；若无变更返回 `{ changed: false, paths: [] }`。
       2. 在临时 `GIT_INDEX_FILE` 上基于当前 `HEAD`（兼容 unborn `HEAD` 时用 `read-tree --empty`）处理每条变更路径，以**磁盘真实状态**为准：
          - 磁盘存在：校验为常规文件、满足 `this.path(rel) === rel` 且 `sameCanonicalPath(realpath, abs)`（否则拒绝提交并抛错），读取原始 `Buffer` 经 `hash-object -w --no-filters --stdin` 写入对象库，再 `update-index --add --cacheinfo 100644 <blob> <rel>`；
          - 磁盘 `ENOENT`：执行 `update-index --force-remove -- <rel>`（同步清理被模型删除的 `.md` 或历史遗留不支持文件如 `.gitignore`）。
       3. `write-tree` 后若存在 `parent` 且新树与 `rev-parse --verify HEAD^{tree}` 一致（无净变更，例如暂存后又改回原样），跳过空提交，执行 `read-tree --reset <parent>`（不带 `-u`，不触碰工作区）清理 `.git/index` 残留暂存态并返回 `{ changed: false, paths: [] }`。
       4. 否则用 `commit-tree <tree> [-p <parent>]` 经 `stdin` 写入 commit message，`update-ref HEAD <commit> <parent|40x0>`，再对正式 `.git/index` 执行 `read-tree --reset <commit>`（不带 `-u`）清除所有残留暂存态，调用 `this.refresh()` 并返回 `{ changed: true, commit, paths }`。
       5. 任何 Git/I/O 基础设施异常与 `syncMemoryIndex()` 一致直接抛错中止，不回弹为模型修复轮次。
     - `runDreamingAgent`（`dreaming-agent.ts`）：聚合整批会话中**全部助手文本块**（覆盖首轮与后续修复轮，避免修复轮次丢失早轮硬锚点撤回理由）作为 `extraCommitMessages`；当 `issues.length === 0` 时调用 `commitPendingChanges({ message })` → `syncMemoryIndex()` → `observeBatch(manifest.versions, run.id, true)`。

4. **DSH Dreaming 按平台注册原生 Shell 工具（Windows `pwsh` / POSIX `bash`），消除硬编码 `NativeBash` 与残留 `"commit message"` 提示冲突**
   - 理由：Windows 上 DSH `ctx.shell` 由 `@deepseek-ai/dsh-pwsh-local` 提供后端，硬编码 `NativeBash` 会造成工具名与方言错配；同时模型仍可能使用 Shell 做 `rm`/`mv`，必须清晰告知其禁止运行 `git`。
   - 方案：
     - `packages/dsh-integration/package.json` 显式声明 `"@deepseek-ai/dsh-tool-pwsh": "0.2.2-rc.5"`；`dreaming-agent.ts` 通过 `selectDreamingShell(platform = process.platform)` 在 Windows 注册 `@deepseek-ai/dsh-tool-pwsh`（工具名 `'pwsh'`）、在 POSIX 注册 `@deepseek-ai/dsh-tool-bash`（工具名 `'bash'`），均设 `{ enableRunInBackground: false, promoteOnTimeout: false }`，同步更新 `allowed`、`ctx.tools.restrict` 与 `tools/pre-execute`。
     - 同步更新 `dreaming-prompts.ts`（含 L205 与 L228-235）、`memory-anchors.ts`（L94）、`dreaming-agent.ts`（L282 修复提示）与 `packages/personal-assistant/assets/skills/nano-memory/SKILL.md`（及 `nanoassistant-docs/references/automation.md`、`dreaming-provenance.md`）：全部移除 `"commit message"` / `"stage and commit"` / `"git add"` / `"git commit"` / 硬编码 `"bash"`，明确告知模型平台 Shell 仅用于前台文件操作、**禁止运行 `git` 命令**、硬锚点撤回理由写在更新页或最终简短回复中，由宿主统一校验与原子提交。

5. **双端打包、落盘验真与既有夹具兼容性精确闭环**
   - `scripts/build-desktop-archives.py`：从 `apps/desktop/tauri.conf.json` 动态读取 `bundle.macOS.minimumSystemVersion` 传入 `ensure_macos_private_git(cache_dir, min_macos)`；在 `write_tar_gz()` 显式可执行后缀列表加入 `"bin/git"`；支持 `--private-git-dir` / `--skip-private-git`（仅离线测试夹具显式传入，正式打包与 CI 默认强校验）。
   - `packaging/desktop/macos/distribution.py`：`verify_archive()` 中与 `found_node` 对称增加 `found_git |= item.name == "git/bin/git"`，缺失时报错阻断发布。
   - `packaging/desktop/layout.mjs`（macOS & Windows 共享，同时被 Headless 与 `desktop-update-publication.test.ts` 使用）：`verify` 阶段**在双端统一以 `existsSync(join(stage, 'apps/im-server/lib/main.js'))` 门控**，仅对真实 Desktop 产物强制验真 `runtime/git/bin/git`（macOS）或 `runtime/git/git.exe`（Windows）；执行验真子进程时仅剥离大小写无关的 `PATH`/`Path`（保留 `SystemRoot`、`TEMP`、`TMP` 等系统变量），执行 `--version` 并在临时目录运行 `init --quiet --template=`（`finally` 清理）。
   - `packaging/windows/layout.mjs`（Windows 独立安装包独享）：无条件强制验真 `runtime/git/git.exe`（剥离 `PATH`/`Path` 后执行 `--version` 与临时目录 `init --quiet --template=`）。
   - `scripts/contract-inventory/external.ts`：登记 `scripts/private_git_bundle.py` 及其两个固定 SHA-256 下载 URL。

## 模型可见上下文变化（Context Lifecycle & Before/After）

- **Consumer**：DSH Dreaming 整合会话（`dreaming-agent.ts`）与外部 CLI Dreaming 整合会话（`cli-dreaming-runner.ts`）。
- **Context Lifecycle**：
  - 批次启动时，系统提示由 `consolidationPrompt(role, { sandbox })` 静态组装，并附带平台原生 Shell 工具 schema（Windows 为 `pwsh`，POSIX 为 `bash`，均不含 `run_in_background`）。
  - 模型执行文件编辑/删除/搬迁后正常结束回复；若宿主校验发现违规，经 `dreaming-git-status` channel 注入修复反馈消息（含 `memory-anchors.ts` 报错文案）；整批会话的全部助手文本块被宿主聚合用于硬锚点撤回理由核验与原子提交消息。
- **Before vs After**：
  - **Before**：DSH Dreaming 在所有平台硬编码暴露 `bash` 工具；`consolidationPrompt` L205/L233、`memory-anchors.ts` L94 与修复反馈均要求模型在终端运行 `git diff/status/add/commit` 并在 `commit message` 说明撤回理由。
  - **After**：DSH Dreaming 在 Windows 暴露 `pwsh`、在 POSIX 暴露 `bash`（均无后台参数）；提示词与修复文案全链路统一为「仅编辑 Markdown 记忆文件（绝不修改 `_index.md`）；若需使用平台 Shell，仅限前台文件操作，**禁止运行 `git` 命令**；若因用户更正/撤回删除历史硬锚点，在更新页或最终简短回复中说明理由；正常结束回复后由宿主确定性校验、原子提交并刷新 `_index.md`」。
- **Interactions & Validation**：前台主 Agent 上下文、工具列表与系统 `PATH` 完全不变；除自动化单测与运行时集成测试外，Gate 4 通过本机真实 LLM 端到端 Dreaming 整理验证模型真实行为与原始请求/轨迹（详见 `## 本次审查安排`）。

## 接口与数据流

1. **`packages/cli-runtime/src/knowledge/private-git.ts`**（经 `packages/cli-runtime/src/index.ts` 导出）：
   - `gitNullDevice(platform?: NodeJS.Platform): string`
   - `privateGitConfigArgs(platform?: NodeJS.Platform): string[]`
   - `resolvePrivateGitBinary(options?: { platform?: NodeJS.Platform; execPath?: string; env?: NodeJS.ProcessEnv; moduleUrl?: string }): { binary: string; execPathDir?: string; source: 'env' | 'bundled' | 'system' }`
   - `buildIsolatedGitEnv(options: { baseEnv?: NodeJS.ProcessEnv; extraEnv?: Record<string, string>; platform?: NodeJS.Platform; execPathDir?: string; source?: 'env' | 'bundled' | 'system' }): Record<string, string>`
2. **`packages/cli-runtime/src/knowledge/memory-documents.ts`**：
   - `repositoryIssues(options?: { allowUncommitted?: boolean }): Promise<Array<{ path: string; reason: string; status?: string }>>`
   - `consolidationIssues(beforeVersions?, initialDirtyPaths?, startHead?, options?: { extraCommitMessages?: string }): Promise<Array<{ path: string; reason: string }>>`
   - `commitPendingChanges(options?: { message?: string }): Promise<{ changed: boolean; commit?: string; paths: string[] }>`
3. **`scripts/private_git_bundle.py`**（复用 `build-desktop-archives.py` 的 `download_url_to_file()`）：
   - `ensure_windows_private_git(cache_dir: Path, *, explicit_dir: Path | None = None) -> dict[str, Path]`：SHA-256 校验 `MinGit-2.56.1.2-64-bit.zip`，按 PE 导入表递归计算 `ucrt64/bin/git.exe` 非系统 DLL 闭包，断言不含 `libcurl`/`libssl`/`libcrypto`/MSYS2，输出 `git/git.exe`、`git/<dll>`、`git/GIT-LICENSE`、`git/private-git-manifest.json`。
   - `ensure_macos_private_git(cache_dir: Path, min_macos: str, *, explicit_dir: Path | None = None) -> dict[str, Path]`：SHA-256 校验 `git-2.50.2.tar.xz`，按动态 `min_macos` 编译 `arm64` 单文件并 `strip -x`，`otool -L` 断言仅链接系统库、`xcrun vtool` 断言 `arm64 minos <= min_macos`、空环境实跑 plumbing 验真，输出 `git/bin/git`、`git/GIT-LICENSE`、`git/private-git-manifest.json`。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更内容与验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 无 Web UI 或浏览器协议改动 |
| `Desktop (macOS)` | `shared` | 共享 `scripts/build-desktop-archives.py`（动态读取 `minimumSystemVersion` 编译并打入单文件 arm64 `runtime/git/bin/git`，`.nano-release.json` 写 `bundled_private_git: true`）、`packaging/desktop/macos/distribution.py`（自动签名并校验 `found_git`）、`packaging/desktop/layout.mjs`（隔离 `PATH` 验真）及 `@nano/cli-runtime` / `@nano/dsh-integration`（宿主统一提交 + `bash`），无需修改 `apps/desktop/` Tauri 壳代码 |
| `Desktop (Windows)` | `shared` | 共享 `scripts/build-desktop-archives.py`（裁剪并打入 5 文件 `runtime/git/git.exe` + DLL，`.nano-release.json` 写 `bundled_private_git: true`）、`packaging/desktop/layout.mjs`（隔离 `PATH` 验真）及 `@nano/cli-runtime` / `@nano/dsh-integration`（宿主统一提交 + `pwsh`），无需修改 `apps/desktop/` Tauri 壳代码 |
| `iOS` | `platform-exempt` | iOS 客户端不运行本地节点与 Dreaming 记忆仓库 |
| `Node (macOS / Windows / Linux)` | `shared` | `@nano/cli-runtime` 共享私有 Git 解析/隔离与 `MemoryDocuments.commitPendingChanges()`；`@nano/dsh-integration` 共享宿主统一提交与按平台选择 `pwsh`/`bash`；Windows 独立安装包（`build-windows-archives.py` + `packaging/windows/layout.mjs`）同步内置 5 文件私有 Git 并写 `bundled_private_git: true`；Headless Linux/macOS 与在线 `nano-node.tgz` 未声明该字段，平滑回退系统 `git`（保留全量配置隔离） |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：代码架构、私有 Git 隔离、真实模型 Dreaming Context 与双端打包实测审查 | 1. `private-git.ts` 路径解析（`bundled_private_git` 显式 fail-closed、Headless/在线包/开发态平滑回退、`NANO_MEMORY_GIT_PATH` 覆盖）、全量配置隔离（平台空设备 `GIT_CONFIG_GLOBAL`/`core.hooksPath`、`GIT_ATTR_NOSYSTEM=1`、仅 `bundled` 设 `GIT_EXEC_PATH`）及 `solo-bridge.ts` 复用与测试覆写兼容；<br>2. `MemoryDocuments.commitPendingChanges()`（`Buffer` + `--no-filters`、磁盘真值、无净变更不空提交、`read-tree --reset`、基础设施错误直抛）、跨修复轮次硬锚点撤回理由聚合与 3 次回滚一致性；<br>3. DSH Dreaming 实际渲染的 Prompt/工具 Schema（Windows `pwsh` / POSIX `bash`、禁后台、无 `"commit message"`/`"git commit"` 矛盾指令）在**真实模型**交互下是否让模型专注编辑 Markdown（不跑 `git`）、正确表达撤回理由并由宿主原子提交；<br>4. `scripts/private_git_bundle.py`、双端归档脚本、`distribution.py` `found_git`、`layout.mjs` 门控（不破坏 `desktop-update-publication.test.ts` 与 Headless）及 `contract-inventory/external.ts` 是否闭合。 | `change-code-review` + `agent-context-review` + `product-journey-review`（Gate 4） | 同组核查完整 git diff 与全量受影响单测/运行时测试；**`agent-context-review` 真实模型实测**：使用本机 `config/e2e/gateway.yaml` 配置的真实 LLM 在隔离临时目录运行端到端 DSH Dreaming 整合（含常规记忆新增与硬锚点撤回场景），由独立审查者直接读取保留在临时证据目录的原始 LLM 请求/响应日志（完整 `system`、`tools`、真实 `tool/call` 序列与最终回复）及最终 `git log` / `git status`；**`product-journey-review` 真实产物实测**：在 macOS 本机真实构建并解包 `desktop-runtime-darwin-arm64.tar.gz`，在剥离 `git` 的 `PATH` 下运行 `layout.mjs verify`、真实 `MemoryDocuments` 初始化/提交/索引/回滚与 `copyCleanMemorySnapshot`；Windows 侧本地验真 MinGit SHA-256 + PE 5 文件闭包及 `layout.mjs` 单测，实机 Windows `git.exe` 与 `pwsh` 执行由 PR GitHub Actions Windows CI（`desktop-contracts`、`windows-candidate`、`desktop-candidate`）闭环。 |

**关键旅程录屏**: 不录。依据：本 unit 属于后台记忆存储引擎、Dreaming 维护运行时与客户端安装包运行时层改造，不涉及任何 Web / Desktop / iOS 可见 UI 或画面交互变更。

## 契约层增量 (delta-spec)

- `docs/specs/gateway/agent-capabilities.md`（锚点：`### Requirement: Dreaming 按交流与任务经历组织记忆`）：
  - **MODIFIED `#### Scenario: 原生维护工具与单写者`**：将“使用普通文件工具和原生 Bash / 禁止 Bash 后台启动”更新为“使用普通文件工具和平台原生 Shell（Windows 为 `pwsh`，POSIX 为 `bash`，均禁止后台启动与超时转后台；平台 Shell 仅用于前台文件操作，禁止运行 `git` 命令）”；保留正式记忆仓作为 cwd 与单写者、来源只读、禁止直接写 `_index.md`、普通主 Agent 禁写正式记忆与后台能力不变、最多 3 次修复反馈及超限后回滚至起始提交（清除本批新增未跟踪路径并保留批前已有未跟踪文件）以及模型错误/取消/来源失效保留实际文件与历史的既有保证。
  - **MODIFIED `#### Scenario: 提炼输出、宿主机防丢校验与整合批次 Git 提交`**：将“整合 Agent 直接编辑正式记忆仓并通过原生 Bash 执行 Git 提交 / 含仓库干净”更新为“整合 Agent 仅直接编辑正式记忆仓中的 Markdown 文档（不执行 `git` 命令），由宿主通过隔离的私有 Git（Windows/macOS 桌面与 Windows 独立客户端内置纯本地私有 Git，不修改系统 `PATH` 且屏蔽用户/系统 Git 配置；Headless 与开发态回退系统 Git 并保持同样配置隔离）在结构/容量/链接/硬锚点校验（撤回理由支持来自更新页或本批助手回复）通过后自动完成单次原子 Git 提交并刷新 `_index.md`”；保留无新增来源时正式仓物理问题（含未提交改动、不支持文件、缺失或超长 `MEMORY.md`）仍可触发空闲整合、无改动直接结束、失败/取消不推进进度以及存量未触及老页不触发空整合的既有保证。

## 风险与回退

- **风险 1（macOS 编译依赖与缓存）**：首次编译 `git-2.50.2` 需 ~25s 且依赖 Xcode CLT `clang`/`make`。缓解：缓存至 `.cache/desktop-archives/` 并记录 `.verified-sha256` + `min_macos` 标记，二次打包零编译耗时。
- **风险 2（既有 DSH Dreaming 桩测试依赖 `bash` 跑 `git commit`）**：需同步更新受影响的 9 份 `packages/dsh-integration/tests/*dreaming*/*memory*/*proactive*.test.ts`，验证新契约（仅改 Markdown 由宿主自动提交 + 平台 Shell `pwsh`/`bash`）同时保留对模型先提交与失败回滚路径的覆盖。
- **风险 3（Windows MinGit 升级 DLL 变化）**：`private_git_bundle.py` 基于 PE 导入表自动计算 `git.exe` 非系统 DLL 传递闭包并断言禁止拉入 `libcurl`/`libssl`/`libcrypto`/MSYS2。
- **回退**：可通过 `NANO_MEMORY_GIT_PATH` 临时指向外部 `git`；整包位于独立 PR 分支。

## 一次性部署迁移

无。老用户已有 `memory/.git` 为标准 Git 仓库，私有 Git 直接兼容读写，无需一次性迁移。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | — | — | — |

**Review 驱动方式**：
1. 在 worktree 内运行受影响 TS/Vitest/Pytest 与合约门禁（含 `contract-inventory`）；
2. 使用本机 `config/e2e/gateway.yaml` 配置的真实 LLM，在隔离临时目录运行端到端 DSH Dreaming 整合脚本并保留原始 LLM 请求/响应轨迹供 `agent-context-review` 独立检查；
3. 在 macOS 本机真实构建并解包 `desktop-runtime-darwin-arm64.tar.gz`，在剥离 `git` 的 `PATH` 下运行 `layout.mjs verify` + `MemoryDocuments` 全链路与 `copyCleanMemorySnapshot`；
4. Windows 实机 `git.exe` 与 `pwsh` 行为对照 PR GitHub Actions Windows CI 日志闭环复核。

**验收前置**：本机具备 `node`、`pnpm`、`python3`、macOS Xcode CLT（`clang`/`make`/`otool`/`vtool`）与本机 E2E LLM 配置（`config/e2e/gateway.yaml`，由 `python3 scripts/dev_host.py check` 已确认可用）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 双端轻量私有 Git、Dreaming 宿主统一提交与平台原生 Shell 适配 | — | A | `packages/cli-runtime/src/knowledge/private-git.ts`、`packages/cli-runtime/src/knowledge/memory-documents.ts`、`packages/cli-runtime/src/knowledge/memory-anchors.ts`、`packages/cli-runtime/src/knowledge/dreaming-prompts.ts`、`packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts`、`packages/cli-runtime/src/index.ts`、`packages/cli-runtime/tests/*`、`packages/dsh-integration/package.json`、`pnpm-lock.yaml`、`packages/dsh-integration/src/knowledge/dreaming-agent.ts`、`packages/dsh-integration/tests/*`、`apps/node/src/solo-bridge.ts`、`apps/node/tests/*`、`scripts/private_git_bundle.py`、`scripts/build-desktop-archives.py`、`scripts/build-windows-archives.py`、`scripts/package-macos-desktop.py`、`scripts/contract-inventory/external.ts`、`packaging/desktop/layout.mjs`、`packaging/windows/layout.mjs`、`packaging/desktop/macos/distribution.py`、`tests/unit/test_desktop_packaging.py`、`docs/specs/gateway/agent-capabilities.md` | `[reviewer]` 1) 真实解包的 macOS Desktop `runtime` 在剥离 `git` 的 `PATH` 下跑通 `layout.mjs verify`、`MemoryDocuments` 初始化/原子提交/索引/回滚与 `solo-bridge` 快照且屏蔽全局 Git 配置；2) 真实 LLM 端到端 DSH Dreaming 整合轨迹确认模型仅编辑 Markdown、未调用 `git`、硬锚点撤回说明可跨轮保留并由宿主完成原子提交与 `_index.md` 刷新；3) Dreaming 维护工具在 POSIX 为 `bash`、Windows 为 `pwsh`（均禁后台）且无残留 `commit message`/`git commit` 指令；4) 双端打包产出最小私有 Git、通过 `distribution.py` `found_git` 与 `layout.mjs` 正反用例且不破坏 `desktop-update-publication.test.ts` 与 Headless；`[worker]` 相关 TS/Vitest/Pytest、`contract-inventory`、合约门禁、`docs-check`、`platform-parity` 全绿，且独立审查返回 `Approved` |
