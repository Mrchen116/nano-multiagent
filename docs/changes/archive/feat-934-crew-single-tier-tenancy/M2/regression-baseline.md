# 仓库级运行时回归与基线对照

## 范围与结论

- Node 24.22.1；实现受审代码截至 `5fd125855`，后续 `edc7987b4` 只改 Rust 原生窗口状态读取，不影响本报告运行时文件。
- 完整 packages/apps-node/iOS-Runtime/evals 回归：1531项，1480通过、49失败、2既有跳过。没有把这次全仓运行称为通过。
- 将49个失败的完整testName筛选为同一组，在当前实现与干净preview `d88e1b320` 各用maxWorkers=1复跑：当前7通过/42失败；基线5通过/44失败；当前42项失败全部在基线同样失败，当前独有失败为0。另2项仅基线失败，属于两次执行差异，不宣称本unit修复了它们。
- 基线checkout `/Users/czj/Repos/nano-multiagent/.worktrees/preview-desktop-solo-all-phases` 前后均clean且HEAD=d88e1b320。逐文件比较实际编译JS：cli-runtime完全相同，dsh-integration仅本unit的personal-security/task-graphs两文件不同；node仅main/solo-bridge/worker-models不同，未以别的构建冒充基线。
- 与本unit直接相关的两个personal-security初轮超时在当前复跑均通过；真实G2模型证据另外独立通过。没有为绕过基线失败删除测试、放宽断言或修改无关产品逻辑。
- 以上为首次对照时的历史结果。后续合入前的 CI 修订单独记录如下。

## PR 716 合入前的 CI 修订

受审版本 `b85628cfa` 在 [CI](https://github.com/Mrchen116/nano-multiagent/actions/runs/48944476558) 后端第 3 至 6 组和 [Windows 安装包测试](https://github.com/Mrchen116/nano-multiagent/actions/runs/48944476511) 复现以下问题。仅修正测试与现有实现的偏差，不修改生产协议、工作流或跳过条件。

- Windows 发布样例使用了旧 shell 协议号 3，导致测试在安装前被拒绝。按平台读取正式协议版本，补齐临时归档布局校验所需的 fastify 和 sharp 测试模块，验证时移除 NODE_PATH。
- CLI 完成回调已经包含第四个用量参数。补齐精确值、结构化用量和中断时的 null 断言。
- 桌面测试模拟了已成为重导出的模块。将测试原样放回实际实现所在的 cli-runtime 包，保持包内导入。MCP 子进程用实际返回的命令和参数启动。
- 同基线 PR 715 的 `967d999a4`、`08189f64a`、`139182076` 提供了相关夹具修复。只复用上述失败范围，保留本分支已经修复的聊天与引导测试。

## 复现与原始证据

完整命令：`pnpm exec vitest run packages/ apps/node/ src/IM/ios/Runtime/ evals/ --maxWorkers=2`。定向对照对相同失败文件传相同`--testNamePattern`与`--maxWorkers=1`；脚本`/tmp/feat934-runtime-compare.py`使用subprocess参数数组，无shell文本拼接。

原始JSON、对照日志与summary保存在 `/Users/czj/.cache/nano-evidence/tests/feat-934/`，主文件为 `feat934-final-runtime-tests.json`、`feat934-runtime-current-compare.json`、`feat934-runtime-baseline-compare.json`、`feat934-runtime-comparison-summary.json`。每个测试的名称、状态、耗时与错误栈可独立回查。

当前复跑仍失败且基线共同失败的文件：

| 文件 | 共同失败项数 |
|---|---|
| `evals/pa-eval-rig.test.ts` | 1 |
| `apps/node/tests/desktop-update-publication.test.ts` | 3 |
| `packages/dsh-integration/tests/approval.test.ts` | 1 |
| `packages/dsh-integration/tests/computer-desktop.test.ts` | 7 |
| `packages/dsh-integration/tests/dolphinbench-evaluation.test.ts` | 2 |
| `packages/dsh-integration/tests/dreaming-incomplete-runtime.test.ts` | 7 |
| `packages/dsh-integration/tests/dreaming-runtime.test.ts` | 3 |
| `packages/dsh-integration/tests/dreaming-task-runtime.test.ts` | 1 |
| `packages/dsh-integration/tests/evaluation-runtime.test.ts` | 2 |
| `packages/dsh-integration/tests/evaluation-worker-wire.test.ts` | 1 |
| `packages/dsh-integration/tests/global-proactivity-dreaming-approval.test.ts` | 1 |
| `packages/dsh-integration/tests/local-worker-antigravity.test.ts` | 2 |
| `packages/dsh-integration/tests/local-worker-conformance.test.ts` | 3 |
| `packages/dsh-integration/tests/local-worker-drivers.test.ts` | 2 |
| `packages/dsh-integration/tests/long-horizon-memory-runtime.test.ts` | 1 |
| `packages/dsh-integration/tests/memory-capacity-and-gating.test.ts` | 1 |
| `packages/dsh-integration/tests/model-connection-retry.test.ts` | 1 |
| `packages/dsh-integration/tests/proactive-dreaming-clock.test.ts` | 1 |
| `packages/dsh-integration/tests/proactive-dreaming-feedback.test.ts` | 1 |
| `packages/dsh-integration/tests/worker-tools-bridge-and-cli-skills.test.ts` | 1 |

其他交付检查：Python工具318通过、Node架构/契约21通过；ruff check/format、生成契约、平台对齐检查通过；Windows可执行/DACL专项在macOS按既有条件跳过2项，非实机通过。Web全量1728通过后，修订认证面定向127通过；IM全量受影响失败已按M1记录闭环，M2新增路由/申请事件另有通过证据。真实旅程与Rust补验见review和各平台progress。
