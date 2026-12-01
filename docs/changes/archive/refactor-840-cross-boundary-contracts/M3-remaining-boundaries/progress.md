# 其余边界的验证记录

- Desktop HTTP 的 Rust 路由和 WebView 调用使用生成的操作名。独立扫描将 Rust router 与产品声明双向比较。macOS 用 Rust 真实客户端与 IM 运行了程序会话。执行细节见 `apps/desktop/tests/im_auth.rs`。
- 本机管理的 8 个 CLI 子命令及 5 个 IPC 方法使用共享的实参/回包约束。已通过 macOS Unix socket 和真实 Node 子进程验证检查状态、资源访问、运行中止与错误返回。实际消费或处理缺项、额外子命令会产生具名错误。Windows 命名管道已配置为 CI 运行，仍需 Windows runner 的结果。
- Rust 返回的 WebView HTML 由生产 Web 读取器验证，覆盖注入 key 与数据。窗口、事件、脚本和外部适配器在各自完成双端验收后记录。

### 2026-12-01 窗口桥与轨迹

- `42b667fcb`、`4d5f50eb0` 将 iframe 与父窗口、MessagePort、会话 BroadcastChannel、Desktop 托盘事件和 WK 的请求／回包接入共享声明。真实 IM 轨迹测试连接生产 Web 父端、viewer MessagePort 和节点 WebSocket，覆盖远程读取、附件、断线和未领取票据过期。相关入口为 `pnpm exec vitest run apps/im-server/tests/e2e/trajectory.test.ts` 和 `pnpm exec vitest run packages/dsh-trajectory-viewer/tests`。实际树双端扫描与改坏 WK 方法名的用例也通过，命令为 `pnpm exec vitest run apps/im-server/tests/window-bridge-inventory.test.ts apps/im-server/tests/contract-inventory-typescript.test.ts --testNamePattern 'window handoff|both ends'`。
- 窗口批次的 macOS Rust 库测试通过 32 项，另有 1 项点名执行的真实 Node 子进程、Unix socket 和 WebView 启动页面往返通过。命令为 `cargo test --manifest-path apps/desktop/Cargo.toml --lib` 和 `cargo test --manifest-path apps/desktop/Cargo.toml --lib desktop_node_cli_pipe_and_web_boot_roundtrip -- --ignored`。文本记录留在本机 `/var/folders/mf/fxm1x6xs7pbf34h6rnmvjz1c0000gn/T/nano-r840-local-wire-results-adfk2e_0/{window-lib.log,window-ipc.log}`。
- iOS 的 `NANO_IOS_SIMULATOR_ID=<本轮专用 UDID> NANO_IOS_BUILD_ROOT=/tmp/nano-r840-wk-ios-vweVoE/DerivedData src/IM/ios/scripts/build.sh unit-test` 已生成并签名应用和测试包。启动专用模拟器时磁盘剩余 759 MiB，中止后已删除该模拟器并回收编译缓存。日志 `/tmp/nano-r840-wk-ios-vweVoE/test.log` 记录 runner 启动失败，`/tmp/nano-r840-wk-ios-vweVoE/DerivedData/Build/Products` 保留了 106 MiB 编译产物。这次没有取得 XCTest 结果。真实 HTTP 与 WK 的同次验收由本 PR 的 macOS iOS job 运行，含 `InteractiveRuntimeTests.testWebKitRejectsUnknownOperationAndMalformedHeight`。

### 2026-12-01 Desktop 宿主 HTTP 回包

- `933cc1a98` 给 21 条 `/desktop/v1/` 操作绑定具体成功回包。Rust 在真实 Axum 挂载处核对序列化结果；Web API 与轨迹窗口使用对应操作的解码器。updater 状态和 local-admin 的工作器、浏览器、绑定、检查、工作区形状由两端共用。Web 测试 `npm --prefix src/IM/frontend test -- src/desktop src/features/settings/agents/agent-trajectory.test.tsx` 通过 42 项；`pnpm exec vitest run apps/desktop/tests/http-contracts.test.ts` 通过 3 项。类型负例、`pnpm check:client-contracts` 和运行时依赖边界 14 项通过。本机 Web 结果见 `/tmp/nano-r840-wk-ios-vweVoE/desktop-rerun.json`。
- 新的跨端回归在原 Rust 测试中启动真实宿主和已构建的 Node CLI，由 Web 的业务 API 读取 context、attention、updater、本机 inspect 和轨迹回退，再删除三个实际回包的必需字段并检查业务入口拒绝结果。新版 `cargo test --offline --manifest-path apps/desktop/Cargo.toml --lib desktop_node_cli_pipe_and_web_boot_roundtrip -- --ignored --nocapture` 在本机编译依赖时触发 815 MiB 磁盘保护，尚未执行到测试。已回收该轮 1.0 GiB 独立 target，日志保存在 `/tmp/nano-r840-wk-ios-vweVoE/host-http.log`。最终 Rust 回包验证及 Windows 命名管道结果由本 PR 的 `Desktop wire contracts` 两个平台 job 提供。

### 2026-12-01 Desktop 审查复验

- `dc0be0f50` 在 macOS 隔离目录复用了 Cargo 缓存。此前受磁盘限制的真实宿主、Web API、Node 子进程和 Unix socket 已跑通。配套 IM listener 接受 Rust 的幂等升级请求和取消请求，Rust 拒绝缺少状态的成功回包和指向另一操作的取消回包。Axum 测试直接向 apply、cancel、open-installer 发送无正文请求，检查状态、取消信号和安装器动作记录；合法空对象可进入相应业务操作。安装器启动动作由测试记录器接收。
- 在同一工作区运行 `cargo test --offline --manifest-path apps/desktop/Cargo.toml --lib` 通过 33 项；追加 `-- --ignored` 后，两个需要真实对端的测试通过。独立运行 `cargo test --offline --manifest-path apps/desktop/Cargo.toml --test im_auth -- --ignored`，程序会话注册、登录、刷新、登出通过。三次日志分别在本机 `/private/tmp/nano-r840-review-ledxwjkp/lib-final.log`、`peers-final.log` 和 `auth-final.log`。Windows 和最终 iOS WK 仍由对应 PR job 验收。
