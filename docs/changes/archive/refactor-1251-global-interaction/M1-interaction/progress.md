# M1 实施与验证

- 286fc8a0d 将接单、持续跟进、交付和 Super 委派判断抽到 cli-runtime 的纯 TS 导出，接入双引擎根及话题路径，同步随包技能。改前四种 CLI 的首响回归均失败。
- c1fbffc27 修正静默和路由材料约束，复测两个实际主会话、直接话题及非主人边界。结果见上级 review.md。
- 复现时先构建两包及 personal-assistant，再执行 pnpm exec vitest run --expect.poll.timeout=15000 --testTimeout=60000 --maxWorkers=2 cli-main-context local-cli-workers-warm-pool delegation-context-discipline global-child-tools thread-delegated-workers task-thread-affinity prospective-waiting-recovery。依赖边界用 python -X utf8 -m pytest -q tests/contract/test_runtime_dependency_contract.py。
- Windows Git Bash 的 ps 不支持启动脚本的进程出生时间参数。本轮沿用已启动的隔离 IM，编译 Windows 辅助程序，改用前台 Node 与两个独立 Codex Agent 并通过真实浏览器投递合成任务。没有接入生产。
