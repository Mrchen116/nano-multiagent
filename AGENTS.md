# AGENTS.md

nano-multiagent 是使用 DSH 执行运行时的多节点个人助手项目。`apps/node` 管理用户节点，`packages/personal-assistant` 持有产品路由与交付，`apps/im-server` 提供独立中心服务，Web/原生 iOS 客户端保留在 `src/IM/`。产品入口见 [README.md](README.md)，跨包架构见 [SPEC.md](SPEC.md)。

## 架构红线

依赖方向、公开 DSH export、轨迹 UI 分叉边界，以及禁止恢复已退役的 Python Kernel / Coding CLI 入口，由 [runtime dependency contract](tests/contract/test_runtime_dependency_contract.py) 验收。职责、部署拓扑、stdio 边界和例外裁决只写在 [SPEC.md](SPEC.md)，不在这里复述。

## 开工路由

任务类型、权威位置和按需阅读入口以 [docs/README.md](docs/README.md) 为唯一路由表。开发流程、PR 归档门禁、生命周期和人工确认以 [change-workflow.md](docs/development/change-workflow.md) 为准。通用 skill 来自 [dev-workflow-skills](https://github.com/Mrchen116/dev-workflow-skills)（在该 checkout 运行 `python3 install.py`）；本仓只额外提供 `.agents/skills/` 下的部署、iOS 安装和上下文缓存验证。

当前任务涉及用户可观察行为时，先读对应 `docs/specs/<package>/`；active change 描述目标状态，完成归并前不能覆盖 current spec。

凡修改代码、产品行为、UI、契约、脚本或评测，默认建立 change unit，并调用对应 `change-*` skills。不得自行免建 unit，不得先改代码后补文档。Full 完成设计或 Bugfix lite 完成实施前首文档后，默认 `change-orchestrator-simple`；用户点名 `$change-orchestrator` 时用原流程。只有用户明确选择快速开发时，才可边对齐边实现，交付前必须调用 `change-fast-close` 并完成 code review。免建 unit 或快速开发必须由用户明确提出。

试验期基线与 PR 目标是 `origin/develop`。创建 PR 按 [.github/pull_request_template.md](.github/pull_request_template.md) 用中文说明变化。不自行合并。分支恢复与合入后清理见 [开发基线与 PR 目标](docs/development/change-workflow.md#开发基线与-pr-目标)。

## 工作红线

- 先确认 checkout、branch 和 `git status`；保留用户已有 dirty/untracked，只提交本任务修改的文件。换机或建立环境时先运行 `python3 scripts/dev_host.py check`，不把历史机器路径当作当前事实。见 [本机开发配置](docs/development/local-development.md#本机开发配置)。
- 主仓交付不遗留本任务未提交修改；未完成工作留在独立分支或 worktree。见 [提交与边界](docs/development/local-development.md#提交与边界)。
- PR 未合入时保留开发 worktree。确认合入后，执行合并或接手同一任务的 Agent 在本轮结束前按 [合入后清理规则](docs/development/change-workflow.md#pr-合入后的-worktree-清理) 清理并核实，或报告保留原因。不等待用户停止聊天，也不因此自行合并。
- 保持 diff 小而可审；先跑最窄相关测试，再按风险扩大。见 [testing.md](docs/development/testing.md)。
- public API 的 Google 风格 docstring 与“注释写为什么”尚未由 linter 强制（见 `pyproject.toml` 的 Ruff `select`）。规则见 [coding-guidelines.md](docs/development/coding-guidelines.md)。
- worktree 内真实服务必须隔离端口、Gateway config、运行数据、workspace 和 node identity。优先 `./scripts/e2e-up.sh` / `./scripts/e2e-down.sh`。见 [worktree-runtime.md](docs/development/worktree-runtime.md)。
- 不要把 secret 写进被跟踪的源码。构建产物、日志、PID、本地 config、数据库、截图和 worktree runtime 由 `.gitignore` 拒绝；不要用 `git add -f` 绕过。
- 同一长期事实只在一个权威位置写全；其他地方只留摘要和链接。新增、移动或退役长期文档时，同步 [docs/README.md](docs/README.md) 和对应领域入口。

## 调研与联调入口

LLM 日志位置、协议和证据边界见 [本机开发配置](docs/development/local-development.md#本机开发配置) 与 [LLM 联调](docs/development/llm-integration.md)。参考仓不是 current 契约；相对路径从 `reference_root` 解析，项目列表与基线记录规则只维护在 [upstreams.md](docs/research/upstreams.md)。结论必须回到本仓代码、[SPEC.md](SPEC.md) 和 [docs/specs/](docs/specs/README.md) 核实。
