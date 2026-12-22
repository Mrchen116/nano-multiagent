# M1 验证记录

基线 2e9325081，受审实现 8e125b99a，macOS、Node 24.22.1、pnpm 11.7.0。按锁文件安装，运行 pnpm -r --if-present build，实施后单独重建 @nano/im-server。

| 证据 | 方法与结果 |
|---|---|
| 红绿 | 旧测试 20 项通过。新 node-rpc-policy-contract.test.ts 用于基线，47 组中 4 组错类型角色回包断言失败。Windows 配置读取超时后借用同 ID 的 node.agent.role 和 agent.capabilities 都被旧实现接受。实施后 pnpm exec vitest run apps/im-server/tests/node-rpc*.test.ts 共 67 项通过。 |
| 编译反例 | 复制 node-rpc-policy.ts 到工作树根目录临时文件，分别删除 node.agent.role.request 或 refresh_cli 项。用 pnpm exec tsc --ignoreConfig --strict --noEmit --skipLibCheck --target es2023 --module NodeNext 检查副本，两次均在策略表报 TS1360，指出对应缺失键。副本已回收。 |
| 连接与恢复 | pnpm exec vitest run apps/im-server/tests/{control,pa-binding-recovery,node-runtime-settings,agent-settings}.test.ts apps/im-server/tests/e2e/node-rpc-release.test.ts --maxWorkers=2 共 66 项通过。当前 IM 与当前 Node 使用冻结的历史帧、临时数据库和动态回环端口。丢失 ACK 与 PA 恢复由受控请求和实际存储断言验证。 |
| CI | scripts/ci_change_scope.py 对 IM 源码与测试开启 repo_contracts、backend_tests 等。ci.yml 的构建和 pnpm typecheck 覆盖 IM src，后端六分片 pnpm test 通过根 vitest.config.ts 收录 apps 下测试。未变更工作流。 |

仅验证抵达 IM 且仍携带匹配元组的迟到回包，不改变 Relay 自身的 ID 保留期。Windows 为平台标记模拟，无 Windows 实机或混合发行版本实测。
