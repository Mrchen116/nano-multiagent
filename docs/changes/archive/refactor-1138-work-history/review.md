# refactor-1138 Work 历史轨迹能力审查

## 范围与版本

- executed_base / effective_base 为 a9c3dffe02d5506c811586d23cefcb83a5324e25。
- validated_at: c2816c4f4ad42a0f63494647bbdca78fab8465dd。
- 审查 motivation.md 两个场景及 design.md M1。整体结论 Approved。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 历史判定与授权 | change-code-review，独立 /root/review，full | pass | worker-runtimes.ts:509 子、父、旧 DSH 顺序与未知限制。work-summaries.ts:59,97–115 和 work-records.ts:1741–1752 保留同节点、助手、退役、索引与分页。node-work-store.ts:696–713,1102–1117 保留父存在性与助手过滤。trajectory.ts:67–104,224–238 保留身份、未同步与 404/409。 |
| 双向切换与真实入口 | M1 作者实测，独立 reviewer 核对冻结日志与用例 | pass | Node 24.22.1，pnpm exec vitest run --maxWorkers=2 运行 IM 的 cli-main-runtime、desktop-trajectory-auth、custom-acp-main-runtime、work-edge-relay 和节点 local-node-service，共 34/34。tests/maintenance-runtime-cases.ts 七组在改造前 14/14，改造后同组经 HTTP 和 IPC 核验列表、授权与分页。 |
| 构建和依赖 | 作者自检 | pass | pnpm 分包构建 product-contracts、personal-assistant、im-server 通过。pytest tests/contract/test_runtime_dependency_contract.py 首次缺少查看器依赖失败四项，离线补齐后 16/16。 |
| 当前契约 | change-code-review，独立 /root/review，full | no spec delta | docs/specs/im/agent-work.md 的逐条能力和历史访问语义未变。 |

## Findings 与关闭

无存活 findings。

## 流程收口

- 开放问题：无
- Gate 2 Round 1 Approved。仅将 Verdict 改成三级标题，保留原结论。审查后只归档和记录证据，保留冻结版本验证。
- 隔离后端测试完成并关闭临时服务。未改界面，不适用录屏。无生产、原生客户端或发布验证。
- 交付 Draft PR 至 develop，实施者保留 worktree 到合入后清理。

## 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/Web | retained | src/IM/frontend/src/features/settings/agents/cli-main-runtime.test.tsx | 仅新增历史父子判定函数，创建时选择主引擎和策略映射未变，保留原测试，本地未运行。 |
| creation/iOS | retained | src/IM/ios/Tests/AssistantCreationRecoveryTests.swift | 历史读取不参与创建或恢复，未改创建协议、错误码和 Swift 客户端，保留原测试，本地未运行。 |
