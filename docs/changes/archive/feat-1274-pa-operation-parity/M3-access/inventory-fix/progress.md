# M3-access / inventory-fix

从 `6720d74c1` 处理 PR #1075 复查第 3 项。

## 清单与真实运行时

- `inventory:contracts` 在进程内核对 DSH 为 PA 注册的 `crewden` 参数、普通 Global 不注册，以及 CLI 网关的同一输入契约。原有 CLI 派发、权限、IM 目录路由和清单负例均保留。真实 DSH 子进程由现有后端 CI 执行，未改分片、过滤、重试或超时。
- 经 `scripts/ci_change_scope.py` 核对，本次每个脚本和测试改动都触发 repo_contracts 与 backend_tests。用 Vitest 4.1.11 的 `globTestSpecifications()` 和配置中的 sequencer 实分六片，722 个文件各出现一次。该树的 `personal-security` 在 5/6，`node-management-context` 在 1/6。
- macOS、Node 24.22.1、pnpm 11.7.0，复用基线已构建的工作区包。以 `2d16a620c` 为契约基线执行 `pnpm inventory:contracts --json`，进程内 53/53，静态对账退出 0，PA 覆盖和未挂载请求均无错误。`pnpm test --maxWorkers=1 packages/dsh-integration/tests/{personal-security,node-management-context}.test.ts` 18/18。`pytest -q tests/contract/{test_ci_change_scope_contract,test_runtime_dependency_contract}.py` 129/129。未运行远端 CI 或全部分片，不能排除实际运行时在高负载下仍触发目录超时。

## 统计对照

- 接收开启时，原测试在 worker 启动后立即调用 `summary`，冷启动占用 2 秒查询预算。临时通过 Node preload 仅延迟 `usage-worker.ts` 加载 2.2 秒，修前统计对照 1/2，启用分支在 `usage.ts` 查询定时器报 `usage_unavailable`。修后同条件 2/2。受控实验验证了该触发路径，未采集原失败现场的启动时间。
- 夹具先从 `preference` 等待接收端就绪标志 `summary_available`，保留两次真实统计查询、原有对照、降权与偏好断言。生产时限未变。并发 `pnpm exec vitest run apps/im-server/tests/pa-{*operations,task-queries,catalog}.test.ts` 共 9 个文件 76/76。
