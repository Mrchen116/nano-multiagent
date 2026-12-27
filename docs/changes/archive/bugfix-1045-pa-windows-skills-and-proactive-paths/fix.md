# bugfix-1045: Windows 内置 Skill 同步锁重试、主动筹划路径分隔符与随包 Skill 跨平台命令修复

## Relations

- Related: Windows 端全量稳定性与跨平台兼容专项审计（`PA-1`, `PA-2`, `PA-3`）

## 原始报告

Windows 专项代码审计发现 `packages/personal-assistant` 存在三处影响 Windows 节点启动、外部 CLI 夜间主动筹划以及随包生态/事件源 Skill 执行的缺陷：

1. **`PA-1` (`builtin-skills.ts:120-162`)**：`replaceSkillDirectory()` 对 `rename()` 做了 Windows 瞬态句柄锁重试，但 `finally` 块中的 `rm(staging, { recursive: true, force: true })` 及 `pruneStaleManagedEntries()` 中的 `rm(...)` 未对 Windows Defender / Search Indexer 瞬态 `EBUSY`/`EPERM`/`EACCES`/`ENOTEMPTY` 做重试（`force: true` 仅忽略 `ENOENT`），会导致节点启动阶段 `syncBuiltinSkills()` 偶发抛错中断；同时 `pruneStaleManagedEntries()` 显式跳过了 `.builtin-staging-*`，导致任何中断遗留的临时目录永久残留在磁盘上。
2. **`PA-2` (`proactive-coordinator.ts:120-126`)**：`renderProactiveNightlyWake()` 硬编码使用 `'/'` 拼接 `input.agentHome` 与 `proactive/pending-morning-brief.md`、`proactive/pending-handoff-<target>.md`，在 Windows 节点上生成正反斜杠混排路径（如 `C:\Users\...\agents\pa/proactive/pending-morning-brief.md`）注入外部 CLI（Codex / Claude / Antigravity / ACP）提示词。
3. **`PA-3`（随包内置 Skills）**：`nano-ecosystem/references/{meituan-paotui,douyin,lark,fliggy,ctrip}.md` 与 `nano-event-source-development/SKILL.md` 在探测、安装或受控启动指引中硬编码 POSIX `bash`/`sh`/`uname`/`command -v`/`2>/dev/null`/`python3`，在 Windows PowerShell 或 `shell: false` 进程拉起（遇到 `WindowsApps\python3.exe` 商店别名桩退出码 9009）及 `external_credential` `args_prefix` 逐字匹配时失败。

## 现象 / 复现

1. 在 Windows 环境下（或模拟 `win32` 下 `rm` 首次抛出 `EBUSY`/`EPERM`/`EACCES`/`ENOTEMPTY`），调用 `syncBuiltinSkills()` 在清理 `.builtin-staging-*` 或旧版下线 Skill 时直接抛出异常；若此前进程异常退出留下 `.builtin-staging-*`，后续 `syncBuiltinSkills()` 永不清理。
2. 调用 `renderProactiveNightlyWake({ mainRuntime: 'codex', personal: true, agentHome: 'C:\\Users\\alice\\.nanoassistant\\agents\\pa', ... })`，输出提示词包含混排路径 `C:\Users\alice\.nanoassistant\agents\pa/proactive/pending-morning-brief.md`。
3. Windows 节点上的全局助手加载 `nano-ecosystem`（美团跑腿、抖音、飞书、飞猪、携程）或 `nano-event-source-development` 时，Step 1 只读探测命令在 PowerShell 中语法报错、美团跑腿缺少无 `bash`/`sh` 的安装与 `node paotui.js` 执行路径、携程脚本路径斜杠不一致会触发 `args_prefix` 拒绝、`local_plugin` 写 `command: "python3"` 在 Windows 命中 Microsoft Store stub（exit code 9009）。

## 根因

1. **功能原始设计与必须保住的不变量**：
   - `syncBuiltinSkills()`（`packages/personal-assistant/src/builtin-skills.ts`）负责在节点启动时持 `proper-lockfile` 排他锁将内置 Skills 原子镜像到 `root/`、`shared/`、`personal/`、`computer/`、`single-thread/` 五个受管分区并清理已退役目录；先前修复仅给 `rename()` 增加了 `renameSkillDirectoryWithRetry()`，遗漏了紧随其后的 `rm(staging)` 与 `pruneStaleManagedEntries()` 删除路径，且未在排他锁内清理历史崩溃遗留的 `.builtin-staging-*`。修复必须保住五分区物理隔离、替换失败时 `previous` 回滚以及非 `win32` 平台快速失败不掩盖真实权限错误的语义。
   - `renderProactiveNightlyWake()`（`packages/personal-assistant/src/proactive-coordinator.ts`）为无内置 `notes` 工具的外部 CLI 主引擎提供 `<agentHome>/proactive/...` 交接文件落点指引（禁止污染 `memory/`）；原先用模板字符串硬拼 `/proactive/...`，未根据 `agentHome` 路径风格选择 `win32.join` / `posix.join`。
   - `nano-ecosystem` 与 `nano-event-source-development` 编写早期以 macOS/Linux `bash` 为默认宿主示例，部分章节（如 `douyin.md`、`lark.md` 安装段）后续补了 PowerShell，但 Step 1 只读探测、`meituan-paotui.md` 全流程、`ctrip.md` 受控凭据 `args_prefix` 路径一致性提示及 `local_plugin` 解释器选择仍残留 POSIX 假设。修复必须保住原有的三层落点隔离（共享 CLI / `<agentSkillsDir>` 私有 Skill / 工作区零污染）、凭据防回流与非阻塞授权约束。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| G1（代码正确性 + 内置 Skill Context 审查） | 1. `removeSkillDirectoryWithRetry` 是否覆盖 `staging` 与陈旧目录清理、仅在 `win32` 对瞬态锁码有界重试，并在持锁阶段安全回收遗留 `.builtin-staging-*` 且不破坏回滚？<br>2. `renderProactiveNightlyWake` 在 Windows 盘符/UNC `agentHome`、POSIX `agentHome` 与缺省占位下是否均输出无混排斜杠的正确路径？<br>3. 修改后的 6 份随包内置 Skill/Reference 与外部 CLI 夜间唤醒提示词从当轮模型视角阅读是否语义清晰、跨平台命令自洽、无冗余噪声且未削弱安全/落点隔离边界？ | `change-code-review` + `agent-context-review` | 独立审查者核对完整 git diff、实跑 `pnpm --filter @nano/personal-assistant test` 与 `typecheck`，并亲读实际 `syncBuiltinSkills()` 同步落盘的 Skill/Reference 原件及 `renderProactiveNightlyWake` 渲染出的 POSIX/Windows 模型可见上下文载荷（`bugfix-1045-context-evidence.json`）。 |

**关键旅程录屏**: 不录：本单仅修复节点后台内置 Skill 同步文件锁重试、夜间后台唤醒提示词路径拼接与随包 Skill 跨平台命令说明，无前端/客户端可见界面变化。

## 修复

1. **`packages/personal-assistant/src/builtin-skills.ts`**：
   - 新增并导出 `removeSkillDirectoryWithRetry()`，在 `win32` 下对 `EPERM`、`EBUSY`、`EACCES`、`ENOTEMPTY` 执行最多 8 次指数退避重试（非 `win32` 保持立即抛出）；
   - 在 `replaceSkillDirectory()` 的 `finally` 块、`pruneStaleManagedEntries()` 以及 `installBuiltinSkills()` 持锁收尾阶段统一改用 `removeSkillDirectoryWithRetry()`，并在排他锁保护下自动清理上次异常中断残留的 `.builtin-staging-*` 目录。
2. **`packages/personal-assistant/src/proactive-coordinator.ts`**：
   - 新增 `joinAgentHomePath()`，当 `input.agentHome` 为 Windows 路径（盘符、UNC 或反斜杠分隔）时使用 `win32.join`，否则使用 `posix.join`，消除外部 CLI 夜间主动筹划提示词中的正反斜杠混排。
3. **随包内置 Skills 跨平台修正**：
   - `meituan-paotui.md`：补齐 Windows PowerShell 只读探测、内置 `mtuser-pt-passport-*.tgz` 离线全局安装、`$LASTEXITCODE` 登录态检查及 `node "<paotuiDir>\paotui.js"` 原生执行指引；
   - `douyin.md`、`lark.md`、`fliggy.md`：为 Step 1 只读环境探测补齐无语法报错的 Windows PowerShell 对等命令（含 `%LOCALAPPDATA%\douyin-open-cli\bin\douyin-open-cli.exe` 默认落点探测与无 `git` 时 PowerShell `npx` 回退说明）；
   - `ctrip.md`：明确 `<nano-ecosystemScriptPath>` 按宿主原生路径格式填写并在 `request` (`target_binding.args_prefix[0]`) 与 `run_cli` (`args[0]`) 间保持逐字符一致；
   - `nano-event-source-development/SKILL.md`：补充跨平台退出清理说明及 `local_plugin` 在 `shell: false` 下的跨平台解释器选择（推荐跨平台 `"node"` `.mjs`，或区分 macOS/Linux `"python3"` 与 Windows 真实 `"python"` 以避开 `WindowsApps\python3.exe` 商店别名桩 9009 错误）。
4. **回归测试**：在 `packages/personal-assistant/tests/sync-builtin-skills.test.ts` 与 `cli-proactive-and-rotation.test.ts` 补充 Windows `rm` 瞬态错误重试、遗留 `.builtin-staging-*` 自动回收、Windows `agentHome` 路径拼接及随包 Skill 跨平台指引断言。

## 验证

- `pnpm --filter @nano/personal-assistant test`：全量通过（含新增 Windows `removeSkillDirectoryWithRetry`、遗留 `.builtin-staging-*` 回收与 Windows `agentHome` 夜间唤醒路径测试）。
- `pnpm --filter @nano/personal-assistant typecheck`：通过。
- `./scripts/docs-check` 及 `python3 scripts/check_platform_parity.py`：通过。
