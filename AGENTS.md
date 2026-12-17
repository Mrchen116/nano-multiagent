# AGENTS.md

[项目入口](README.md) · [架构契约](SPEC.md) · [文档地图](docs/README.md)

## 开工路由

1. 先确认 checkout、branch 和 `git status`，保留已有 dirty/untracked。换机或建环境时按[本机开发配置](docs/development/local-development.md#本机开发配置)运行 `python3 scripts/dev_host.py check`。
2. 从[文档地图](docs/README.md)按任务选读。涉及可观察行为先读 [docs/specs/](docs/specs/README.md) 对应包的当前契约。active change 只描述目标，归并前以 current spec 为准。
3. 代码、产品行为、UI、契约、脚本或评测变更（含排障转修复）默认先建 [change unit](docs/changes/README.md)，按[开发流程](docs/development/change-workflow.md)调用 `change-*`。仅用户可明确免建或选快速开发。快速开发可边对齐边实现，交付前用 `change-fast-close` 补齐 unit 和 code review。
4. Full 设计完成或 Bugfix lite 实施前首文档完成后，默认用 `change-orchestrator-simple`。用户点名 `$change-orchestrator` 时走原流程。[专项能力按需选择](docs/development/skill-composition.md)。

通用 skills 在 [dev-workflow-skills](https://github.com/Mrchen116/dev-workflow-skills) 独立库修改、提交和推送。克隆后在该库运行 `python3 install.py` 注册 Codex 和 Claude Code，按[接入说明](https://github.com/Mrchen116/dev-workflow-skills/blob/main/docs/development/project.md)从 `dev-workflow` 或具体 skill 进入。项目约束和 `.agents/skills/` 取自当前 Nano checkout。

## 架构红线

- `apps/node` 管理用户节点，仅经 `@nano/dsh-integration/client` 管理执行子进程。节点与 DSH 用 stdio，不新增内核 HTTP 服务，不恢复 Python Kernel、Coding CLI 或第二套 Agent Loop。
- 仅 `packages/dsh-integration` 通过 DSH 公开 exports 接入主运行时。禁止 private import、运行时 fork/patch。浏览器查看器与轨迹 UI 例外限 [SPEC.md](SPEC.md) 所列范围。
- `packages/personal-assistant` 负责路由与交付，可依赖 Channels 和 product-contracts。Channels、IM 仅依赖 product-contracts。三者不 import DSH，不以跨包相对路径绕过边界。[依赖测试](tests/contract/test_runtime_dependency_contract.py)
- Global/PA 一级委派可由 integration 启动本机配置的 Codex CLI、Claude Code 或 Antigravity CLI，使用原生执行循环。
- `apps/im-server` 是独立中心服务，Web 和原生 iOS 客户端在 `src/IM/`。

## 工作红线

- 默认基于 `origin/develop`，PR 到 `develop`，按[模板](.github/pull_request_template.md)用中文从用户视角分点说明。
- 小步修改，先跑[最窄相关测试](docs/development/testing.md)，按风险扩大。public API 用 Google 风格 docstring，注释解释原因与约束，见[编码规范](docs/development/coding-guidelines.md)。
- worktree 真实服务隔离端口、Gateway config、运行数据、workspace 和 node identity。优先用 `./scripts/e2e-up.sh` / `./scripts/e2e-down.sh`，按[回收规则](docs/development/worktree-runtime.md#测试资源回收)清理临时资源。
- [只提交本任务文件](docs/development/local-development.md#提交与边界)。不提交 secret、本机配置、日志、PID、数据库、截图缓存、worktree runtime 或 `src/IM/frontend/dist/`。主仓不留本任务未提交修改，未完成工作留在独立分支/worktree 并说明恢复位置。
- 检查可合入性、解 PR 冲突或合入时（含接手与批量操作），必须用 `change-merge` 做[业务语义检查](docs/development/change-workflow.md#pr-合入检查)。
- 提 PR 后保留开发 worktree。确认合入后，合并者或接手同任务的 Agent 须在本轮结束前按[合入后清理规则](docs/development/change-workflow.md#pr-合入后的-worktree-清理)清理并核实，或报告具体保留原因。
- 长期事实只在一处完整维护，其他地方链接。增、移、退役长期文档时同步更新[文档地图](docs/README.md)和领域入口。

## LLM 联调入口

按本机 `llm_logs` 和 [LLM 联调](docs/development/llm-integration.md)定位会话。模型可见信息的选择、注入与恢复见 [Agent Context Engineering](docs/development/agent-context-engineering.md)。

## 调研参考项目

按本机 `reference_root` 定位[参考项目](docs/research/upstreams.md)。对照 Agent 内核可查 Claude Code、Codex，内部委派可查 DSH 原型、Raft。记录上游 commit。结论须回到本仓代码、SPEC.md 和当前包契约核实。
