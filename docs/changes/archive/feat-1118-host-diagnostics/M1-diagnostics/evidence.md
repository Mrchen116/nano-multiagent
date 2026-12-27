# 本机诊断验收记录

## 版本与环境

macOS arm64，Node 24.22.1，冻结依赖。最初基线 ccb5c8d88，先同步 #905，再同步 #908 至 eaeff601a。产品受审提交 3a1b61cc0、f1565aee7 和 e5672ef7c。自检原件在本次本机证据根 hd-proof 下，文档记录可重跑用例和观察结果。测试现场只用独立环境、临时 IM 账号和 WebView，客户端使用独立根。IM 和断流代理仅允许回环连接。未配置模型，未提交任何现场数据。

## 反例与回归

| 项目 | 反例及实际结果 | 复核方式 |
|---|---|---|
| 授权和管道 | 旧代码无法提供只读快照。新增请求在真实 Unix 套接字上完成往返，错误 owner、node、PID 均不可读，ping 无新增数据，额外字段被丢弃。只有受管完整检查读取诊断。 | red-ipc、ipc-integrated，node --test --test-name-pattern="local diagnostics" apps/node/tests/windows-host-wire.test.mjs。另见 desktop-local-admin.test.ts 的实际配置、出生标识与桥测试。Windows 同一用例纳入现有 Windows helper 作业，不能据本机结果推断 Windows 窗口体验。 |
| 连接与冲突 | 改前 1008 与限速同文案，启动 409 没有复查。首版遗留 owner、换代、重进页面和已撤销节点缺席四项均失败。修复后保留原退避，当前管理权内复查，重挂载不再重复显示已核实消失的旧冲突。 | red-ui、red2-card、test-ui2，desktop-local-computer-card、desktop-workspace、user-stream-policy-close、connection-notice、tab-coordinator、离线和设置相关共 18 文件 151/151。 |
| 工作记录 | 错误游标无暂停投影，第一版失去同步资格仍显示自动重试。用回环 429、真实退避、单调时钟控制展示阈值，验证暂停、等待和成功后清除，隔离仅返回计数。 | red-sync、red2-work、test-integrated，work-sync.test.ts 保留原确认、损坏恢复和隔离保证。 |
| 能力检查 | 不同草稿依次或交错预览，另一个草稿成功会错误清除或屏蔽第一个超时。真实 CapabilityRequests 配合可控检查结果复现。按在途草稿区分代次，成功只清本目标，取消不报错。配置校验用真实 service 的 prepare 回调注入 RPC 返回 timeout、抛出 busy、再成功。 | red2-preview、red3-drafts、green3-drafts，resident-catalog-and-swr.test.ts 4/5 到 5/5。未对真实助手执行提交。 |
| 调度集成 | #908 保留每次注册独立的延时实例、换代取消及截止保护，成功连接当前注册后才清理诊断，未另设重试定时器。 | test-integrated，pnpm exec vitest run apps/node/tests/{recovery-retry,relay-session,resident-catalog-and-swr,desktop-local-admin,desktop-local-bridge}.test.ts packages/personal-assistant/tests/work-sync.test.ts 在 f1565aee7 为 53/53。e5672ef7c 独立复验受影响三文件 20/20，未累加分母。 |

## 契约与构建

- npm --prefix src/IM/frontend run build 通过，首次类型构建暴露缓存标记与旧响应不兼容，改为兼容旧响应且展示前必须有当前作用域，原件 build-ui、build-ui3。保留构建工具既有包体提示。
- pnpm typecheck、check:client-contracts、inventory:contracts、check:ios-runtime 通过，54 个具体 IM 请求无未挂载项。原件 types-integrated、contracts-integrated。最终预览隔离修订另跑 Node 构建和生成校验。
- pytest 的 runtime_dependency_contract、test_naming_and_size_contract、client_contract_parity 共 29/29，原件 integrated-python。
- cargo test --offline --locked --manifest-path apps/desktop/Cargo.toml --lib -- --include-ignored --test-threads=1 desktop_node_cli_pipe_and_web_boot_roundtrip workspace_file_endpoints_enforce_fail_closed_auth_and_html_ticket_security supervision_error_backoff_deduplicates_and_caps_gateway_config_mismatch，设置 CREWDEN_NODE_BIN 指向本轮 Node 24，独立 target 单并发关闭调试和增量，native-wire 3/3。
