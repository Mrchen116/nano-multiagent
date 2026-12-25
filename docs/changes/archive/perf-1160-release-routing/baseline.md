# 正式发布关键路径回放

取 2026-12-14 至 12-23 最近六次 develop 上的 node-release.yml。按 UTC 触发日排列。单位秒，四舍五入前按各任务时间戳直接相减。

| 日期与运行 | 尝试 | A 源码准备 | B 等待发布任务启动 | C Node 构建及验证 | D 后续发布 | 其中 typecheck + test | 总计 | 只重排并行 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| [12-14](https://github.com/Mrchen116/nano-multiagent/actions/runs/49203866308) | 1 | 19 | 1132 | 1483 | 34 | 1399 | 2668 | 1536 |
| [12-15](https://github.com/Mrchen116/nano-multiagent/actions/runs/49474656602) | 2 | 29 | 1933 | 1486 | 34 | 1404 | 3482 | 1996 |
| [12-17](https://github.com/Mrchen116/nano-multiagent/actions/runs/50006260079) | 1 | 40 | 719 | 1246 | 105 | 1172 | 2110 | 1391 |
| [12-20](https://github.com/Mrchen116/nano-multiagent/actions/runs/50575632754) | 1 | 27 | 1221 | 1459 | 32 | 1377 | 2739 | 1518 |
| [12-21](https://github.com/Mrchen116/nano-multiagent/actions/runs/50849654994) | 2 | 25 | 2198 | 1215 | 46 | 1143 | 3484 | 2269 |
| [12-23](https://github.com/Mrchen116/nano-multiagent/actions/runs/51384274138) | 7 | 327 | 10907 | 1127 | 75 | 1057 | 12436 | 11309 |

## 复核方法

用 GitHub Actions 的 runs/{id}/jobs?filter=all&per_page=100 读取全部尝试。重复出现的成功任务按原始 started_at 和 completed_at 只计一次。取首个 source 创建、其完成、最终成功 publish 启动、其中 Verify runtime and installer 结束、publish 完成五个时刻，相邻差分别为 A、B、C、D。总计不含首任务创建前和最后任务结束后的少量平台开销。B 包括中间所有失败、等待和人工补跑，不等同于 Mac 排队。

按 A + max(B,C) + D 估计提前构建 Node 的影响。三次单轮发布从 44:28、35:10、45:39 分别变为 25:36、23:11、25:18。新增工件传输、重新检出和机器排队需实测。12-15 首轮 publish 失败，重排值只是算术对照，不预测失败恢复成本。

12-23 六个零步骤 Mac 任务的记录跨度合计约 158 分钟，成功执行约 14 分钟。若仅用最后成功的 Mac 和 Windows 任务运行时间代替 B 的整段等待，理想模型为 327 + max(859,750,1127) + 75 = 1529 秒。此值忽略 Mini 性能差异、传输、额外验证及云端供给，不是实测或承诺。

## 可比性

历史样本未覆盖当前工作流另设的 macOS 15 合约任务和可选公证链。后续分别报告默认、公证、失败及重试分组，记录触发至匿名校验完成、各平台首个执行步骤、构建、传输、验证、等待和回退原因。只用相同 SHA、分发模式和平台矩阵做直接对照。
