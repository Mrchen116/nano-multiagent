# perf-1122 工作区首挂载去重审查

## 范围与版本
- validated_at: 19b18356d55ac25c8550a401d2fd968d3c5e51ca

- executed_base / effective_base 为 3823f183c，受审版本：19b18356d。后续只增加审查记录、归档。
- 结论 Approved。范围见 motivation.md 的两个场景和 design.md 的 M1。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 初次加载、路由发布 | change-code-review，独立 review，全量 | pass | workspace-owner.test.ts 在旧实现观察到 3 次插件刷新、6 次 replace，新实现 1、0。无竞争注册窗口以外的回调正常执行。首次 attach 仍在锁内重读。 |
| 配置更新与插件生命周期 | 独立 review，复跑与证据核对 | pass | Node 24.22.1 下独立复跑 workspace-owner.test.ts 两项通过，含真实 RuntimeClient 写入 patch 后加载插件。workspace-tools.test.ts 本机 1/1 通过，覆盖权限隔离、安装失败诊断、重启、退休等待及跨工作区并行。 |
| 管理路径与契约 | 独立 review，代码核对 | no spec delta | 未禁止注册后的无挂载刷新，管理事务仍显式刷新。与 app-boot 相同的有序三字段判等，retained 和 next 分别在清理前后发布。 |

## Findings 与关闭

无存活 findings。计数测试首次通过首挂载断言后，回调索引受 macOS 规范路径差异影响，改为按文件名定位。首次全仓 inventory 缺其他包构建产物，离线安装全工作区并逐包构建后，生成契约、inventory、iOS runtime 与生产源码规模检查通过。

## 流程收口

- 开放问题：无
- 不改模型可见契约或界面，无关键前端旅程录屏。未引入部署迁移。
- 测试按 fixture 在退出时关闭子进程、销毁工作区。开发工作树保留至合入。
- 本次交付为草稿 PR。Windows 整机延迟由主线程联验，未将全部等待归因于本优化。
