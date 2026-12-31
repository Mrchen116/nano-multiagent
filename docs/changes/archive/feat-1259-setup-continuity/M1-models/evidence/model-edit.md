# M1 共享模型回归

2026-12-31，`unit/feat-1259-setup-continuity`，基于 `0ca8df38c` 的 M1 工作树，macOS，Node 24.22.1。可重跑下列仓内测试。

| 范围 | 命令 | 观测 |
|---|---|---|
| 节点 | `pnpm exec vitest run apps/node/tests/{model-setup,model-setup-cold-status,worker-models,guardrail-service,runtime-partitions}.test.ts` | 77 通过。覆盖在用编辑、跨服务替换、未映射旧端、继承空值、主备重复、显式审核、休眠策略、试答后用途冲突、分区隔离、应用与落盘失败恢复。 |
| 运行时 | `pnpm exec vitest run packages/dsh-integration/tests/{model-setup,update-barrier-native}.test.ts` | 6 通过。真实子进程访问临时回环 HTTP，已有会话 setup-persisted 改前请求 test，保持 revision 1，修改后同一会话下一轮请求 next。运行中的请求不能取得空闲屏障。 |
| IM | `pnpm exec vitest run apps/im-server/tests/onboarding.test.ts` | 19 通过。Fastify 注入、SQLite 实库和模拟节点回执。拒绝其他 owner，首次 live 失败标记 mirror_pending，再查时 default_model 更新，profile_version 3 → 4，未采用节点传入的其他显示名称。 |
| 契约 | `pnpm exec vitest run packages/product-contracts/tests/runtime-rpc.test.ts` 与 `pnpm check:client-contracts` | 6 通过，生成文件一致。 |
| Web | 在 src/IM/frontend 下运行 `node_modules/.bin/vitest run src/features/settings/models` | 47 通过。含列表展开用途、连接与能力预览、403 后保留草稿、改为复制、逐项替换及旧端提示。 |
| 编译 | 各包 `pnpm --filter @nano/<包名> build` 与前端 `node_modules/.bin/tsc -b`、`node_modules/.bin/vite build --outDir <临时目录>` | product-contracts、dsh-integration、node、im-server 和前端构建通过。Vite 提示依赖注释及大文件警告，构建临时目录已回收。 |

实施前两条节点回归失败，保留原身份修改仍返回 in_use，带替换的冲突误报为旧依赖阻断。初次空闲屏障范围过宽，纯改名与调序测试返回 failed，收窄后通过。原生验证曾在刚读到 terminal 时立即获取空闲屏障失败，现沿用 update-barrier-native 测试等待真实 ready 信号，保留运行中立即拒绝断言。产品不自动等待或取消任务。

该证据覆盖隔离进程、受控 HTTP 和组件测试。完整浏览器与 iOS 验收、运行栈和录制由整单集中进行。
