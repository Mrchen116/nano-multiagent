# bugfix-1251-docs-check-windows: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`upstream/develop`（`e5c7f5e80`）
- validated_at：`bd7826a22`（首轮 `df4597a69` 由独立审查者全量审查，处理其建议后于 `bd7826a22` 完成 closure 复审）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `RepoPath = PurePosixPath` 切换是否在 Linux 保持原 `Path` 语义、文件 I/O 仍走 `root / path`、无遗漏的平台 `Path` 字面量 | `change-code-review` / 独立只读 subagent `reviewer`（full @ `df4597a69`） | `pass` | 核对全部常量、`tracked` 集合、`LocalLink`、`Problem` 与函数签名均使用 `RepoPath`；文件访问经 `root / path`；无残留 `Path(...)` 与 `RepoPath` 交互；`_requirement_heading_count` 收到真实 `Path`。差分测试覆盖普通相对链接、嵌套 `..`、越界返回 `None`、`.`/`..`、目录链接、缺失目标、`sub/../x`，与旧 `.resolve()` 一致。 |
| 手写 `_resolve_repo_path` 与旧 `.resolve()` 等价性、越界与循环安全；`_unexpanded_symlink_target` 误判风险 | `change-code-review` / 独立只读 subagent `reviewer`（full @ `df4597a69`） | `pass` | symlink 跳数上限 64 处理循环；仓库 16 个 tracked symlink 全为相对 POSIX 目标并被正确解析；全仓 ≤4096 字节非 symlink 文件扫描出 0 个伪 symlink 候选。限制：绝对 symlink 目标按越界忽略（仓库当前无此类链接，代码已有注释）。 |
| 新单测是否修前失败、修后通过；Windows 修前/修后行为与仓库门禁 | `change-code-review` / 独立只读 subagent `reviewer`（full @ `df4597a69`） | `pass` | 对基线 `e5c7f5e80` 脚本核对两个新测均按预期失败；修改后 `pytest tests/unit/test_docs_check.py` 19 passed / 1 skipped；Windows `docs_check.py` 修前 26 problems → 修后 passed（259 sources / 77 routes）；`ruff check`、`ruff format --check`、`check_source_size`、`check_platform_parity --self-test` 7/7、`test_platform_parity_gate_and_docs_matrix_validator` 均通过。 |
| 增量 `bd7826a22` 对审查建议的处理：`stat` 先于 `read_bytes`、parity 矩阵路径归一、绝对 symlink 目标注释 | `change-code-review` / 独立只读 subagent `reviewer`（closure @ `bd7826a22`） | `Approved` | 建议已处理并经复审确认：探测读取上限由 ~59.2 MB 降至 ~7.3 MB；`parse_platform_parity_matrix` 接收 Windows `Path` 时渲染为 POSIX 路径；启发式限制按文档保留。无新增 findings。 |

## Findings 与关闭

- **Suggestion 1（性能，已关闭）**：`_unexpanded_symlink_target` 原先先读完整文件再判长度，大的链接资产会被完整加载。`bd7826a22` 改为先 `stat().st_size > 4096` 再读；独立审查者复测读数 ~59.2 MB → ~7.3 MB。
- **Suggestion 2（绝对 symlink 目标，已关闭）**：绝对 symlink 目标在旧 `.resolve()` 下若落在仓库内仍可解析，新解析器按越界忽略。仓库 16 个 tracked symlink 全为相对 POSIX 目标；已在代码中注释该边界，独立审查者确认现状可接受。
- **Suggestion 3（未展开 symlink 启发式，已关闭）**：单行无换行且内容恰为已存在相对路径的普通文件可能被误判；全仓扫描 0 个候选，docstring 已说明判定边界，独立审查者确认当前无影响。
- **Suggestion 4（parity 矩阵调用方传平台 `Path`，已关闭）**：`parse_platform_parity_matrix` 入口新增 `RepoPath(path.as_posix())` 归一；独立审查者验证 `WindowsPath` 输入渲染为 `docs/changes/x/design.md`。
- 当前存活 Findings：无。

## 流程收口

- 重要目标和关键修复覆盖：Windows 上 `python scripts/docs_check.py` 由 26 项误报（13 `RETIRED_LINK` + 13 `BROKEN_LINK`）恢复为通过；仓库相对路径比较在 Windows 与 Linux 语义一致（大小写敏感）；真实 symlink 与未展开的 Git symlink 均可正确解析；Linux 语义不变。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：no spec delta
- 多端说明：`Platform-Parity-Exempt`（仅修改文档检查脚本与 Python 单测，不涉及任何端产品行为）。
- 测试资源回收结果：验证仅在 `D:\github\tools\venv-docs` 独立虚拟环境中安装 dev 依赖并运行；未改动系统 Python、未调用 WSL、无后台进程残留。
- 交付范围与剩余事项：分支 `unit/bugfix-1251-docs-check-windows` 的变更单元已归档于 `docs/changes/archive/bugfix-1251-docs-check-windows/`，PR 目标分支 `develop`，等待远端 CI 与维护者审查合并。
