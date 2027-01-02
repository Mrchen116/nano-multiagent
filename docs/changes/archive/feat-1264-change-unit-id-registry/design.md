# feat-1264: Change Unit 编号唯一登记与 Git 冲突防重 — 技术方案

> 对齐: spec.md v1

## Changelog

- 2026-12-31 (M1): 对齐 `dev-workflow-skills` 通用全局递增数字规则（[dev-workflow-skills PR #4](https://github.com/Mrchen116/dev-workflow-skills/pull/4)），将登记文件键由 `<type>-<num>.md` 升级为全局数字 `docs/changes/ids/<num>.md`，使同 type 与跨 type 并发撞号均在合入时触发 Git `add/add` 冲突；已归档的 13 组跨 type 历史共享数字通过冻结白名单 `LEGACY_SHARED_NUMBER_UNITS` 保留历史、禁止任何新增共享。
- 2026-12-31 (M1): 新增独立轻量 workflow `.github/workflows/change-unit-id-registry.yml`（job 名 `Change unit ID registry`，无 `paths` 过滤与跳过条件，浅克隆并行校验 `python3 scripts/change_unit_ids.py check --tracked-only`），并将该 workflow 路径加入 `scripts/ci_change_scope.py` 的 `DOCS_AND_META_FILES`；不修改 `.github/workflows/ci.yml`，用于在启用分支保护切换窗口机械淘汰在途旧 PR 上的同名旧绿灯，且后续修改不扩大常规构建范围。
- 2026-12-31 (M1): 补齐本仓一步式建 unit 并自动生成登记文件的 `scripts/change_unit_ids.py new <type> <slug>`（与外部 `next_unit_id.py` 共用 `<git-common-dir>/nano-multiagent/change-unit-ids` 锁与计数器），并同步更新本仓入口 `docs/changes/README.md` 与 `.agents/skills/feedback-triage-and-fix/SKILL.md`。

## 现状分析

### 涉及范围

- `scripts/change_unit_ids.py`（新增）：纯 Python 标准库共享模块 + CLI（`check` / `sync` / `register`），统一维护单元目录发现、`<type>-<num>` 正则与 `docs/changes/ids/<unit_id>.md` 1 对 1 校验/生成逻辑。
- `scripts/check_change_unit_archived.py`：CI `Change unit is archived` job 入口（`ubuntu-latest`，无 `pip install`，实测 `#1052` 耗时 12s），当前仅对 `unit/` 分支核查单个 `unit_id` 目录数量，未校验全局登记文件，且非 `unit/` 分支路径（纯文档 PR、豁免 PR）不校验单元编号唯一性。
- `scripts/docs_check.py`：CI `Documentation, parity and Python tooling`（PR）与 `Develop tooling`（`push` to `develop`）入口，当前 `_is_active_unit_file`、`_unit_directories` 与 `_requires_platform_parity_matrix`（L1121）均硬编码跳过 `{"archive", "retired"}`，需统一改引共享常量 `NON_UNIT_TOP_DIRS` 跳过 `ids` 目录，并在 `check_change_units` 中复用同一套含 `UNIT_NAME` 在内的登记 1 对 1 校验。
- `scripts/check_platform_parity.py`：`_find_unit_dir` 推断受影响 unit 目录时仅跳过 `archive` 和 `retired`，需同步跳过 `ids` 目录防止误把 `docs/changes/ids` 当作 active unit。
- `docs/changes/ids/*.md`（新增）：一次性回填当前 `origin/develop`（`cd9e16cf6`）全部 916 个既有 unit 及本 unit `feat-1264` 的登记文件。
- `docs/changes/README.md`、`docs/development/change-workflow.md`：更新单元创建登记步骤、快速门禁职责说明以及对 GitHub 外部保护设置的依赖边界。
- `tests/unit/test_change_unit_ids.py`（新增）、`tests/contract/test_change_skill_archive_contract.py`、`tests/unit/test_docs_check.py`：覆盖全场景与真实 Git 合并仿真（复现 `#1046`/`#1052` 撞号、正常并发、漏登记、手动解错、旧绿灯失效与耗时校验）。

### 既有约束

- **不扩大 CI 触发面**：`scripts/ci_change_scope.py` 中 `DOCS_AND_META_PREFIXES` 包含 `"docs/"`，`_focused_change`（L483）与 `scripts/ci_typecheck.py`（L25）均放行 `docs/changes/**/*.md`，`scripts/ci_release_evidence.py`（L36）排除 `docs/changes/**`，`scripts/check_change_unit_archived.py:_is_docs_only_path`（L190）放行 `docs/` 与 `.md`。同时 `.github/workflows/ci.yml` 与 `scripts/ci_change_scope.py` 位于 `FULL_TRIGGER_FILES`（且 `scripts/mini_ios/capacity_retry.py` 锁定 `ci.yml` blob SHA），因此**不修改 `.github/workflows/ci.yml` 与 `scripts/ci_change_scope.py`**，且不改名 `Change unit is archived` job（被 `ci_develop.py` 与 `capacity_retry.py` 引用）。
- **纯标准库约束**：`Change unit is archived` job 在 `ci.yml:18-66` 不执行 `pip install`，因此 `scripts/change_unit_ids.py` 必须仅依赖 Python 3.12 标准库，并支持作为 `scripts.change_unit_ids` 或脚本同目录导入。
- **沿用 `<type>-<num>` 语义**：`origin/develop`（`cd9e16cf6`）存在 13 组同数字不同前缀单元（含 `feat-1252` 与 `bugfix-1252`），唯一键沿用 `^(?P<unit_id>(?:feat|bugfix|refactor|perf|chore)-\d+)(?:-[a-z0-9][a-z0-9-]*)?$`，不破坏既有归档。
- **仓库边界与权限边界**：只改本仓，不修改外部 `dev-workflow-skills` 仓库；不自动修改 GitHub `develop` 分支保护或 Ruleset。

### 可复用能力

- **复用 `Change unit is archived` job（`scripts/check_change_unit_archived.py`）**：已对所有 PR 必跑且耗时仅 ~12s，接入登记校验可直接作为 GitHub Required Status Check，零新增 job、零额外 runner 开销。
- **复用 `scripts/docs_check.py` 的 `check_change_units` 与 `RepoPath`**：保持 Windows 大小写敏感路径兼容与 `push` 到 `develop` 后的二次兜底。
- **不新增外部服务、不改用 GitHub Issue / Merge Queue**：`Mrchen116/nano-multiagent` 为个人账号（`User`）公开仓库，GitHub Merge Queue 仅支持组织仓库；Git 原生 `add/add` 冲突零外部依赖且天然原子。

### 相关历史

- `2026-12-31` 今早 `#1046`（`bugfix-1252-crewden-agent-knowledge`，`09:53:46` 合入）与 `#1052`（`bugfix-1252-sidebar-browser-bounds`，`09:35–09:50` 跑完旧基线全绿 CI、`10:14:42` 未同步主干直接合入）导致 `789376dd7` 同时存在两个 `bugfix-1252-*` 目录，合后 `Develop tooling` 在 `10:23:06` 报 `UNIT_ID_DUPLICATE`，随后由 `#1060`（`10:34:19`）将 `#1052` 改号为 `bugfix-1262`。
- `#1051`（`bugfix-1251-docs-check-windows`）已将 `docs_check.py` 路径改为 `PurePosixPath`（`RepoPath`），本次新增共享模块继续统一使用 `PurePosixPath` 与显式 `encoding="utf-8"`。

## 架构总览

```mermaid
flowchart LR
  subgraph Author["本地开发 / 建 Unit"]
    U["docs/changes/{,archive,retired}/<unit_dir>/"]
    CLI["scripts/change_unit_ids.py\n(register / sync / check)"]
    ID["docs/changes/ids/<unit_id>.md\n内容: <unit_dir>\\n"]
    CLI --> ID
  end

  subgraph PR_CI["PR 阶段（秒级，零额外重型 CI）"]
    ARCH["Change unit is archived\ncheck_change_unit_archived.py"]
    DOCS["Documentation, parity and Python tooling\ndocs_check.py"]
    SHARED["scripts/change_unit_ids.py\nvalidate_unit_id_registry()"]
    ARCH --> SHARED
    DOCS --> SHARED
    SHARED -.1:1 校验.-> U
    SHARED -.1:1 校验.-> ID
  end

  subgraph Merge["合入 develop（服务端原子校验）"]
    GIT["Git 3-way merge\n同号不同内容 -> add/add 冲突"]
    BP["仓库外 GitHub 分支保护\n仅必过快速检查 + 禁直推/绕过\n(不勾选 Require up-to-date)"]
    ID --> GIT
    ARCH --> BP
    GIT --> BP
  end
```

改造前：两条重号 PR 写入不同目录名（无 Git 冲突），先跑绿的后合 PR 可绕开合前校验直到合入后才把主干 `Develop tooling` 跑红。

改造后：每个逻辑编号 `<type>-<num>` 独占唯一路径 `docs/changes/ids/<type>-<num>.md` 且写入完整目录名；PR 阶段由现有 12s 快速检查确保目录与登记 1 对 1 匹配，合入阶段由 Git 原子 `add/add` 冲突拦截并发重号，无需强制所有无关 PR 同步主干重跑重型 CI。

## 关键决策

### 1. 登记路径固定为 `docs/changes/ids/<type>-<num>.md`，内容为单行完整目录名 `<unit_dir>\n`

- **理由**：
  - 路径以 `.md` 落在 `docs/changes/` 下，与现有 `ci_change_scope.py`、`ci_typecheck.py`、`ci_release_evidence.py` 和 `_is_docs_only_path` 完全兼容，零额外 CI 范围扩张，也无需改动锁定了 SHA 的 `.github/workflows/ci.yml`。
  - 内容只写完整目录名（不含 `active/`/`archive/`/`retired/` 生命周期前缀），因此 unit 从 active 归档到 `archive/` 时登记文件零改动、编号永久占位。
  - 两个不同 slug 的同号 PR 写入同路径但不同文本，必然触发 Git 3-way merge `add/add` 冲突；若连 slug 也完全相同，则目录内 `spec.md`/`fix.md`/`review.md` 也会冲突。
- **拒绝备选**：
  - 单一集中式账本文件（如 `docs/changes/ids.txt`）：任何两条无关并发 PR 修改文件末尾都会彼此制造伪冲突，严重拖慢正常并发。
  - 空文件或仅写 `<unit_id>`：Git 3-way merge 对两边新增完全相同字节的文件会自动静默合并、不报冲突，直接失效。
  - `.txt` 或无后缀文件：会落出 `ci_change_scope.py:483` 和 `ci_typecheck.py:25` 的 `docs/changes/*.md` 快捷路径，需修改 `FULL_TRIGGER_FILES`。
- **风险**：仓库新增 ~917 个极小（~30 字节）历史回填文件；但因 `_is_active_unit_file` 跳过 `ids`，`docs_check.py` 不做链接解析，实测总耗时保持毫秒级，且当前在途 PR 均不占用已有 916 个编号，回填零合并冲突。另外存在一处为满足“归档零登记改动”而刻意接受的极低概率残余边界：若两条并发 PR 碰巧起出完全相同的 `<type>-<num>-<slug>` 且分别落在不同生命周期目录（如一条为纯文档 PR 建在 `docs/changes/<unit>/`，另一条归档在 `docs/changes/archive/<unit>/`），两边登记文件内容相同且目录路径不重叠，Git 3-way merge 会静默合入，由合后 `Develop tooling` 的 `UNIT_ID_DUPLICATE` 兜底报红。

### 2. 1 对 1 校验下沉到纯标准库 `scripts/change_unit_ids.py`，同时接入 `check_change_unit_archived.py`（全部 PR）与 `docs_check.py`

- **理由**：
  - `check_change_unit_archived.py` 在 `Change unit is archived` job 中对所有 PR 必跑且仅需 ~12s；把全局登记校验放在 `main()` 最前段（位于 `if not is_unit:` 分支之前），确保 `unit/` 代码 PR、纯文档 PR（如 `#1060` 或纯 spec PR）与极窄豁免 PR 均不能漏登记或手动解错。
  - `docs_check.py` 复用同一函数（传入 `tracked` 集合），统一覆盖 `UNIT_NAME` 与登记 1 对 1 校验，兼顾 `Documentation, parity and Python tooling` 与合入后 `Develop tooling` 二次兜底，避免两套规则漂移。
  - 明确三类调用方的文件发现口径，防止 `.gitignore` 本地残留（如归档后遗留的 `docs/changes/**/evidence/**/*.png` 或 macOS `.DS_Store`）导致误报，同时保证本地新建未 `git add` 的 unit 可顺畅登记：
    1. `docs_check.py`：固定传入 `git ls-files` 的 `tracked_paths`（仅已追踪文件），确保漏 `git add` 必在 `docs-check` 与 CI 报错；
    2. `check_change_unit_archived.py`：通过 `git rev-parse --show-toplevel` 判定 `repo_root.resolve()` 是否为 Git 检出根（兼容 `git worktree` 中 `.git` 为文件，且防止非 Git `tmp_path` 向上回退到父仓）；在真实 Git 检出中固定使用 `git ls-files`（tracked only，与 `docs_check.py` 口径 100% 一致），仅非 Git 合成测试目录回退文件系统扫描（跳过隐藏文件/目录与空目录）；
    3. `change_unit_ids.py` CLI（`sync` / `check` / `register`）：在 Git 检出内使用 `git ls-files -z --cached --others --exclude-standard -- docs/changes`（包含未追踪新建 unit，同时自动忽略 `.gitignore` 残留与 `.DS_Store`），非 Git 目录回退文件系统扫描（跳过隐藏文件/目录与空目录）。
- **拒绝备选**：
  - 仅校验当前 PR 分支的单个 `unit_id`：无法拦住纯文档 PR、改号 PR 或手动解冲突后残留另一目录的违规状态。
  - 在 `ci.yml` 新建独立 job：会修改 `FULL_TRIGGER_FILES` 中的 `ci.yml` 并消耗额外 runner。**切换过渡注意**：GitHub Actions 对旧 `pull_request` run 执行 Re-run（重跑）仍会复用原合成 merge commit，不会拉入合入后的新版检查脚本；因此 `feat-1264` 合入 `develop` 后、开启分支保护前，已有旧绿灯的在途 PR 必须**同步/合并最新 `develop` 或推送补齐 `docs/changes/ids/<unit_id>.md` 的新提交**（触发 GitHub 生成新的合成 merge commit 并跑新版 `Change unit is archived` 检查），不能仅靠点击 Re-run 过渡。

### 3. 本仓提供 `scripts/change_unit_ids.py`（`register` / `sync` / `check`），不修改外部 `dev-workflow-skills`

- **理由**：遵循“只改本仓、不擅自修改外部共享 Skill”的边界；作者与 Agent 在建 unit 后执行一条命令即可登记（且失败报错信息直接给出命令），外部 `next_unit_id.py` 自动联动留作 `dev-workflow-skills` 仓库的独立后续优化。

### 4. 明确区分“仓库内硬检查”与“仓库外 GitHub 设置”的保证边界

- **仓库内能保证的**：登记与目录 1 对 1 校验、同号双目录报错、合并时 Git `add/add` 冲突机制、本地防覆盖登记工具。
- **依赖仓库外 GitHub 设置的**：必须在 `develop` 启用 Branch Protection / Ruleset——① 要求通过 PR 合入（禁止直推 `develop`）、② 将 `Change unit is archived` 设为 Required Status Check（**不勾选** `Require branches to be up to date before merging`）、③ 勾选 `Do not allow bypassing the above settings`（约束管理员）。未开启前，仍存在直推或忽略失败检查合入的可能；且即使开启，也仅强保证“编号唯一”而非“全量 CI 在最新合并组合上有效”。

## 接口与数据流

### 模块接口（`scripts/change_unit_ids.py`）

- 常量：`REGISTRY_REL_DIR = PurePosixPath("docs/changes/ids")`、`NON_UNIT_TOP_DIRS = frozenset({"archive", "retired", "ids"})`（由 `docs_check.py` 全部三处及 `check_platform_parity.py:_find_unit_dir` 共同引用）、`UNIT_ID_RE`、`UNIT_DIR_RE`。
- 数据结构：`RegistryProblem(code: str, path: PurePosixPath, message: str)`、`SyncResult(created, updated, removed, unchanged)`。
- 路径发现辅助：
  - `discover_change_paths(repo_root: Path, *, include_untracked: bool = False) -> set[PurePosixPath]`：仅当 `git rev-parse --show-toplevel` 解析结果等于 `repo_root.resolve()` 时调用 `git ls-files -z`（`include_untracked=False` 查 `--cached`，`include_untracked=True` 查 `--cached --others --exclude-standard`）；否则回退文件系统扫描（跳过隐藏文件/隐藏目录，仅返回含文件的非空目录路径）。
- 核心函数：
  - `validate_unit_id_registry(repo_root: Path, *, tracked_paths: set[PurePosixPath] | None = None, include_untracked: bool = False) -> list[RegistryProblem]`
    - 统一校验 **6 类错误码**：`UNIT_NAME`、`UNIT_ID_DUPLICATE`、`UNIT_ID_REGISTRY_INVALID_FILE`、`UNIT_ID_REGISTRY_MISSING`、`UNIT_ID_REGISTRY_MISMATCH`、`UNIT_ID_REGISTRY_ORPHAN`。
    - **登记文件格式与异常输入契约**：
      - `docs/changes/ids/` 下仅允许顶层普通文件 `<unit_id>.md`；任何子目录、非 `.md`/非 `<unit_id>.md` 文件、符号链接、或无法按 UTF-8 读取（捕获 `UnicodeDecodeError`/`OSError`）均报 `UNIT_ID_REGISTRY_INVALID_FILE` 而非抛未捕获异常。
      - 读取文本后将 `\r\n` 规范为 `\n`，要求严格为单行有效目录名（去除末尾最多一个 `\n` 后不含换行与首尾空白、匹配 `UNIT_DIR_RE` 且解析出的 `unit_id` 等于文件名主干），否则报 `UNIT_ID_REGISTRY_INVALID_FILE`。
      - 若某 `unit_id` 存在多个目录，必报 `UNIT_ID_DUPLICATE`（含全部重复目录位置）；同时若其登记文件存在则联动报 `UNIT_ID_REGISTRY_MISMATCH`（覆盖手动解错留双目录），若登记文件缺失则联动报 `UNIT_ID_REGISTRY_MISSING`。
  - `register_unit_id(repo_root: Path, unit_ref: str) -> PurePosixPath`
    - 解析 unit 目录名（接受 `<unit_dir>` 或相对路径），拒绝 `docs/changes/ids/` 等越界路径，校验目标目录存在、命名匹配 `UNIT_DIR_RE` 且该 `unit_id` 在各生命周期目录下仅对应唯一目录（发现重复目录直接抛 `ValueError`）；若 `docs/changes/ids/<unit_id>.md` 已存在且内容指向不同目录名则抛 `ValueError` 拒绝覆盖；写入时显式使用 `encoding="utf-8", newline="\n"` 写出 `f"{unit_dir}\n"`。
  - `sync_unit_id_registry(repo_root: Path) -> SyncResult`
    - 使用 `include_untracked=True` 发现本地单元；若存在 `UNIT_NAME` 或 `UNIT_ID_DUPLICATE` 则拒绝写入并抛 `ValueError`；否则以 `encoding="utf-8", newline="\n"` 写入/更新全部单元的 `docs/changes/ids/<unit_id>.md` 并清理孤立文件。
- CLI：`python3 scripts/change_unit_ids.py {new <type> <slug>|check|sync|register <unit>}`（默认 `--repo-root` 为脚本上级目录；`new` 共用 `<git-common-dir>/nano-multiagent/change-unit-ids` 锁原子拿号、建 `docs/changes/<unit>/` 并自动写入 `docs/changes/ids/<unit_id>.md`；`check` / `sync` 默认 `include_untracked=True`，并支持 `--tracked-only` 对齐 CI 口径）。

### 并发合入与冲突处理时序

```mermaid
sequenceDiagram
  participant A as PR #1046 (bugfix-1252-crewden-agent-knowledge)
  participant B as PR #1052 (bugfix-1252-sidebar-browser-bounds)
  participant CI as Change unit is archived (12s 必过)
  participant GH as GitHub develop (原子合并)

  A->>CI: 推送含 ids/bugfix-1252.md (内容: ...-knowledge)
  CI-->>A: 1:1 通过 (绿)
  B->>CI: 推送含 ids/bugfix-1252.md (内容: ...-bounds)
  CI-->>B: 1:1 通过 (旧基线绿)
  A->>GH: 合入 develop (成功，写入 ids/bugfix-1252.md)
  B->>GH: 未同步主干直接合入（或与 A 并发合入）
  GH-->>B: Git 3-way merge 报 add/add 冲突，拒绝合入
  Note over B: 若 B 手动解冲突留两目录并推送新 SHA
  B->>CI: 新 SHA 触发必过检查重跑
  CI-->>B: 报 UNIT_ID_DUPLICATE + MISMATCH (红，阻断合入)
```

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 本次仅改动仓库开发工具脚本、CI 校验逻辑与 `docs/changes/` 文档元数据，不涉及 Web 前端源码、契约或用户可见界面。 |
| `Desktop (macOS)` | `platform-exempt` | 不涉及 macOS 桌面宿主、协议或客户端运行行为。 |
| `Desktop (Windows)` | `platform-exempt` | 不涉及 Windows 桌面宿主、安装包或客户端运行行为；Python 校验脚本使用 `PurePosixPath` 与显式 UTF-8 保持 Windows 兼容。 |
| `iOS` | `platform-exempt` | 不涉及 iOS Swift 客户端、共享向量或交互协议。 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不涉及 Node 运行时、PA、DSH 或外部 CLI 行为。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 代码、契约与仿真验证组 | 实现是否完整覆盖 `spec.md` 与 `design.md` 的 1 对 1 校验、全路径接入、既有脚本兼容、`#1046`/`#1052` 真实 Git 冲突与失败场景测试、耗时开销以及仓库外依赖边界；是否确认 `no spec delta` 且未改动外部 Skill 与 GitHub 配置 | `change-code-review`（Stage 4 独立审查） | 核对最终完整 diff、实跑 `pytest`（含真实 `git merge` 仿真与耗时输出）、`./scripts/docs-check`、`python3 scripts/check_change_unit_archived.py`、`ruff check/format` 与 `check_source_size.py` |

**关键旅程录屏**: 不录：本次为纯仓库开发工具与 CI 校验机制改造，无任何终端用户界面、前端交互或桌面/iOS 产品可见旅程变化。

## 契约层增量 (delta-spec)

- 仓库开发工具与 Change Unit 存储：`no spec delta`。`docs/specs/` 仅承载产品运行时包契约（IM/Node/PA/DSH 等）；本次不改变任何产品运行或客户端消费者保证，开发流程与存储规范直接维护于 `docs/changes/README.md` 与 `docs/development/change-workflow.md`。

## Milestone 拆解

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| `M1-id-registry` | 无 | `G1` | `scripts/change_unit_ids.py`, `scripts/check_change_unit_archived.py`, `scripts/docs_check.py`, `scripts/check_platform_parity.py`, `docs/changes/ids/*.md`, `docs/changes/README.md`, `docs/development/change-workflow.md`, `tests/unit/test_change_unit_ids.py`, `tests/contract/test_change_skill_archive_contract.py`, `tests/unit/test_docs_check.py` | `[reviewer]` `#1046`/`#1052` 真实 Git 合并仿真验证同号 `add/add` 冲突、不同号正常并发成功、漏登记/错内容/孤立文件/手动解错均被快速检查拦下，并核实不触及外部 Skill、不改 GitHub 规则且明确外部开关与切换清单。<br>`[worker]` 完成实现、916+ 历史单元登记回填与文档更新；`pytest` 相关套件、`./scripts/docs-check`、`check_change_unit_archived.py`、`check_platform_parity.py`、`ruff`、`check_source_size.py` 全绿，并记录实测校验耗时。 |
