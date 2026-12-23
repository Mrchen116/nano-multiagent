# 工作区首次挂载去重设计审查

## Round 1

- reviewer: /root/design（独立审查）
- target: ba85e39a0，motivation.md 与 design.md
- review_mode: full
- mode_reason: 首轮审查，覆盖两个去重点和全部不变性约束
- started_at: 2026-12-23T16:35:31+09:00
- completed_at: 2026-12-23T16:36:10+09:00
- duration: 39s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- 真实入口由 packages/dsh-integration/src/index.ts:332–336 注册 ConfigurationScopes，agent-config.ts:284–291 选择预览捷径或正常 attach。workspace-tools.ts:122–149 在普通路径先加入 mount，再排他读取当前配置，能覆盖注册窗口内的改写。初始回调没有 mount，无法为首次挂载完成树更新。
- DSH hmr 的 src/watch-config.ts:49–104 监听 add、change、unlink，ready 表示监听就绪。src/index.ts:289–295 通过 HMR 队列执行回调。初始化标志只覆盖注册期间实际执行的回调。队列繁忙时晚到的回调仍按正常更新处理，稳定首挂载计数应在无竞争场景验收。
- workspace-tools.ts:125、152–163、422–505 保留延迟创建 owner 的管理工具、既有 owner 管理入口与事务后显式刷新。注册结束后无挂载仍响应，changing 仍保护中间写入。预览捷径见 index.ts:855–866，常规自定义配置继续走完整挂载。
- 工作区映射生命周期归 owner 管理。workspace-tools.ts:246–253 每个 Agent Home 隔离 resolver，276–363 分两次发布，中间更新树、审计并等待退休 fiber。复用 DSH app-boot src/index.ts:495–498 的有序三字段比较，分别对当前已发布映射判断，允许移除时先保留、清理后再删除。只跳过 replace，同映射 patch 仍能热更新。无需全局缓存、私有导入或修改上游。
- docs/specs/gateway/agent-capabilities.md:627、901–905 的工具归属、授权和动态可见性保持。无契约增量，即使采用等价逐项比较也不会改变产品验收。五端影响限共享 Node 内部工作量，无界面、模型语义、交付载体或迁移变化，无需原型或录屏。
- M1 的旧新调用次数对照、真实文件编辑与插件隔离回归、清理顺序检查和类型检查覆盖本项。保留原 CI 和时限。Windows 实机耗时归主线程联验，本轮未执行实现测试，不能据此量化整机收益。

### 历史问题闭环

首次审查，无历史问题。

### Issues

无。

### Recommendations

无。
