# bugfix-1251: docs_check.py 在 Windows 上因大小写不敏感与未展开 symlink 误报 26 项

## 原始报告

> 改 docs_check.py 兼容 Windows（路径比较归一 + 识别未展开的 symlink），并提 PR。注意不要破坏 Linux 上开发的体验。

背景：Windows 贡献者在干净的 `develop` checkout 上执行 `python scripts/docs_check.py`，得到 26 个问题；同一提交在 ubuntu-latest 的 CI 上通过。

## 现象 / 复现

在 Windows 工作副本（`core.symlinks=false`，仓库未启用 developer mode）中对未改动的 `develop`（`fe55f589a`）执行：

```powershell
python scripts/docs_check.py
```

输出 `documentation integrity failed: 26 problem(s)`，全部为误报：

1. **13 × `RETIRED_LINK`**：均指向 `docs/changes/README.md`，例如
   `[RETIRED_LINK] .agents\skills\feedback-triage-and-fix\SKILL.md:61: '../../../docs/changes/README.md#命名与编号' points to retired route docs\changes\README.md`。
2. **13 × `BROKEN_LINK`**：均指向 `.claude/skills/prod-fleet-deploy/...`，例如
   `[BROKEN_LINK] docs\README.md:7: '../.claude/skills/prod-fleet-deploy/references/runbook.md#公网代理' does not resolve to a tracked file or directory`。

同在 Windows 上，`tests/unit/test_docs_check.py::test_skill_reference_is_checked_through_the_repository_alias` 因无法创建目录 symlink（`WinError 1314 客户端没有所需的特权`）而报错。

其余本地检查（`pnpm install/build/typecheck`、契约检查、`ruff`、前端构建与单测）在 Windows 上正常，只有 `docs_check.py` 出现平台差异。

## 根因

1. **路径比较继承了 `WindowsPath` 的大小写不敏感语义**：脚本用 `pathlib.Path` 表示仓库相对路径，`ROOT_ENTRYPOINTS`、`RETIRED_LINK_PREFIXES`、`tracked` 集合等全部是 `Path`。在 Windows 上 `Path("docs/changes/README.md") == Path("docs/changes/readme.md")` 为真，`RETIRED_LINK_PREFIXES` 中的历史退役路径 `docs/changes/readme.md` 因而命中现行的 `docs/changes/README.md`，所有指向该文件的链接被判为退役链接。Linux 的 `PosixPath` 区分大小写，同一逻辑不会命中。
2. **链接解析依赖 `.resolve()` 跟随真实 symlink**：`_resolve_local_link` 用 `(root / source.parent / target_path).resolve()` 归一目标。`.claude/skills` 在仓库中是 mode 120000 的 symlink（指向 `../.agents/skills`）；`core.symlinks=false` 的 Windows checkout 会把它写成内容为 `../.agents/skills` 的普通文本文件，`.resolve()` 不再跟随，于是链接目标停留在未跟踪的 `.claude/skills/...`，被判 `BROKEN_LINK`。
3. **为什么这种错能进来**：`docs_check.py` 的语义假设是 POSIX checkout（大小写敏感、symlink 真实展开），CI 只在 ubuntu-latest 上运行，单测中的别名用例也用真实 symlink 构造，没有覆盖 Windows 的 checkout 形态；`Path` 的两套平台语义差异没有在类型或注释上被显式约束。

原始设计意图与必须保住的不变量：`docs_check.py` 是仓库文档完整性的确定性门禁，在任意平台上都应按 POSIX 仓库语义得到同一结果——路径比较区分大小写（`docs/changes/README.md` 不是退役路径，而错误大小写的链接仍是失效链接）；经过 symlink 别名的链接解析到真实被跟踪路径（`.claude/skills/...` → `.agents/skills/...`）。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 独立代码审查 | 1. `PurePosixPath` 切换是否在 Linux 上保持与原先 `Path` 完全一致的比较、排序与集合语义，且文件 I/O 仍走 `root / path`？ 2. 手写 `_resolve_repo_path` 是否在普通相对链接、`..` 跳转、目录链接、真实 symlink、越界路径、循环链接上与旧 `.resolve()` 行为等价且无回归？ 3. 未展开 symlink 的文本判定（单行短路径且目标存在）是否会误伤普通单行文本文件？ 4. 新单测是否修前失败、修后通过？ | `change-code-review` | 独立审查者核对 `df4597a69` 完整 diff 与 `scripts/docs_check.py`，复跑单测、Windows 上修前/修后 `docs_check.py` 与 `ruff`；修前 26 项（13+13）→ 修后通过。 |
| 本地静态与仓库门禁检查 | 改动是否满足仓库格式、源码体量与多端门禁要求 | — | `ruff check`、`ruff format --check`、`scripts/check_source_size.py`、`scripts/check_platform_parity.py --self-test` 均通过；改动仅涉及 `scripts/docs_check.py` 与 `tests/unit/test_docs_check.py`。 |

**关键旅程录屏**: 不录：本次为命令行文档检查脚本的修复，无用户界面流程或状态流转。

## 修复

- `scripts/docs_check.py`
  - 新增 `RepoPath = PurePosixPath` 并在模块注释说明原因：所有仓库相对路径（常量、`tracked` 集合、`LocalLink`、`Problem`、函数签名）统一用 `RepoPath`，恢复与 POSIX checkout 一致的大小写敏感比较与哈希语义；文件系统访问仍通过 `root / path` 使用 `Path`。
  - 链接解析改为 `_resolve_repo_path(root, base, target)`：按路径分量遍历，遇到真实 symlink 用 `os.readlink` 跟随；遇到未展开的 Git symlink（整文件内容为一条短路径、相对该目录存在）用 `_unexpanded_symlink_target` 读出目标后继续解析；`..` 越出仓库根返回 `None`，symlink 跳数上限 64 防止循环。
  - `git_tracked_files` 返回 `set[RepoPath]`；`_resolve_local_link` 用新解析器并据 `(root / target).is_dir()` 判定目录链接。
- `tests/unit/test_docs_check.py`
  - 新增 `test_skill_reference_resolves_unexpanded_git_symlink`：别名以普通文本文件（`../.agents/skills`）模拟 Windows checkout，验证经别名的链接可解析、缺失目标仍报 `BROKEN_LINK`。
  - 新增 `test_path_comparisons_stay_case_sensitive`：`docs/changes/README.md` 不被当作退役路径；大小写错误的 `../Changes/README.md` 仍报 `BROKEN_LINK`。
  - `_write` 返回 `RepoPath`；真实 symlink 用例在无权创建 symlink 的平台以 `pytest.skip` 跳过。
- 提交：
  - `df4597a69`（`fix(bugfix-1251): make docs_check Windows-compatible with case-sensitive paths and unexpanded symlinks`）
  - `bd7826a22`（`refactor(bugfix-1251): harden unexpanded symlink probe and normalize parity matrix paths`）：未展开 symlink 探测先 `stat` 判大小再读文件；`parse_platform_parity_matrix` 入口把传入路径归一为 `RepoPath`；注释明确绝对 symlink 目标按越界处理。

## 多端说明

Platform-Parity-Exempt: 仅修改检查脚本 `scripts/docs_check.py` 与对应 Python 单测，不触及共享契约、IM 服务端或任何客户端代码，五端产品行为均无变化。

## 验证

- 修前（同一 Windows 环境、同一 venv Python、未改动 `scripts/docs_check.py` 的 `upstream/develop` 版本）：`documentation integrity failed: 26 problem(s)`（13 `RETIRED_LINK` + 13 `BROKEN_LINK`）。
- 修后：`python scripts/docs_check.py` → `documentation integrity passed: 259 maintained Markdown sources, 77 required routes`（exit 0，约 10s）。
- `python -m pytest tests/unit/test_docs_check.py -q` → 19 passed, 1 skipped（真实 symlink 用例在 Windows 无 symlink 权限时跳过；Linux CI 上会执行）。
- `python -m ruff check scripts/docs_check.py tests/unit/test_docs_check.py` 与 `ruff format --check` → 通过。
- `python scripts/check_source_size.py` → 阻断 0 份；`python scripts/check_platform_parity.py --self-test` → 7/7 场景通过。
- 回归核对：Linux CI（ubuntu-latest）上的 `docs-check` 仍以相同语义运行——`PosixPath` 与 `PurePosixPath` 的大小写敏感比较一致，真实 symlink 仍被跟随；改动仅涉及 Python 脚本与测试，不影响 Node/前端/桌面/iOS 任何构建或测试。
