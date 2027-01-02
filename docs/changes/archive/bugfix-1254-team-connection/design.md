# bugfix-1254 团队和节点各自显示连接事实

## Changelog

## 现状分析

apps/desktop/src/host_server/workspaces.rs 的探测只返回 managed/online。desktop-rail-workspace-pill.tsx 把本机 IM 存活或节点在线当作团队在线，desktop-workspace-switch-dialog.tsx 从离线推断未启动。沿用团队名旁现有点、切换器节点文字和布局，不增加交互或页面，无新增视觉决策。

## 架构总览

独立采集团队实时流与宿主本机节点，前者用于团队名称旁绿点，后者只进明确标为节点的状态位。对照 desktop-server-bar 等所有入口，非当前团队没有本客户端连接证据时不显示团队在线。保留未托管时隐藏节点标签。

## 关键决策

使用既有 user-stream-runtime 的准入/失联事件，不能用通知宽限期的 null、登录缓存或 WebSocket 刚打开代替连接。订阅已有流，不另开网络连接。区分当前用户和团队，切换、登出、断线立即撤销，防止晚到事件误点亮。桌面单窗口走现有流，核对多窗口或跟随者路径。

## 接口与数据流

工作区 HTTP 契约新增可选 node_state，保留 node_online，更新生成校验与消费类型。优先使用现有有界本地桥接，明确 ready 和 connected 才断言在线或断开，未就绪显示运行未就绪。桥接不可达时通过可信的本机进程证据区分已停和未知，缺失、损坏、过期快照与探测失败不误报，未知不回放陈旧连接。旧宿主只给在线布尔时否值显示未知。中英文状态含可访问说明。保持原刷新、保活、资源和远端状态语义。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 共用实时流，不改变浏览器重连与通知 |
| Desktop (macOS) | native-sync | Rust 本地桥与 WebView 切换 |
| Desktop (Windows) | native-sync | 同一宿主代码，命名管道与状态投影 |
| iOS | platform-exempt | 桌面宿主专用接口，IM 协议不变 |
| Node (macOS / Windows / Linux) | platform-exempt | 只读现有本机探测，无 Node 协议变化 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| B | 绿点与节点是否互不误导、旧宿主兼容 | change-code-review 实施、frontend-experience-review 设计和实施、product-journey-review 实施 | 同一版本切换器、宿主探测与连接事件证据 |

## 契约层增量 (delta-spec)

见 specs/im/desktop-client.md，对应 im/desktop-client.md 的团队切换。无模型可见信息及随包技能变化。

## 风险与回退

旧状态残留、短断线和 PID 复用。按当前连接范围失效与保守未知处理。无持久化迁移，回退本单。

## Runbook for Reviewer

检查 Rust 状态投影、生成一致性、前端连接/切换组件测试和类型。按 worktree-runtime.md 隔离测试 IM、节点与身份，在可用桌面宿主约 1280×800 录制当前团队连接、节点断开、切换及恢复，核对窄侧栏、双语、长名称和旧宿主。确认远端无进程推断。缺平台或实机证据注明阻塞，停止本轮进程、回收隔离资源，不动用户服务。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 分离状态 | 无 | B | apps/desktop、product-contracts 桌面接口、frontend 实时流与团队组件 | [reviewer] incident 两组场景及真实桌面核验。[worker] 状态组合、断线恢复、旧版、生成与回归检查。 |

### 审查补充与资源

- 停止证据优先取本宿主按 storage_key 保存的已成功停止回执，发起任何启动即清除，或以可信的已退出 PID 为证。状态文件正常清理时保留本次成功停机事实，不把 user_stopped 意图当成功。实时桥接优先，矛盾、停机失败、无回执的快照缺失、宿主重启无法确认均未知。若已有权威只读 inspect 明确确认已停，可用其结果，热轮询不额外拉起 CLI。覆盖成功停机、失败、状态丢失。
- 此机 Windows 有 WebView2、用户目录 .cargo/bin/cargo、Git Bash、Node 24 和锁定依赖，选 Windows 宿主验证共享状态，macOS 复用共用逻辑，不涉及文件操作。用当前 worktree 运行 pnpm -r --if-present build、npm --prefix src/IM/frontend run build 和 cargo build --manifest-path apps/desktop/Cargo.toml。Git Bash 运行 ./scripts/e2e-up.sh --profile daily --wt "$PWD"，由 .e2e-daily.json 取隔离账号，curl -f 检查脚本输出 IM 地址的 /health。另一个团队由隔离桌面本机团队初始化。无需额外账号、第三方模型、生产权限。
- 设置 CREWDEN_DESKTOP_HOME 与 CREWDEN_WEBVIEW_DATA_DIR 指向本轮唯一临时子目录，CREWDEN_DEV_REPO_ROOT 指向工作树，cargo run --manifest-path apps/desktop/Cargo.toml。验证切换器可列两团队。保持客户端不动，单独停止/启动测试团队的本机节点，观察绿点不变；用 WebView2 开发工具只切该窗口网络离线与恢复，保持独立节点进程在线，核对相反组合。宿主若不能调试网络，以隔离客户端 WebSocket 断开/重连测试覆盖该方向并如实记录。仅退出本次宿主及本机团队进程，./scripts/e2e-down.sh --wt "$PWD" 后检查端口释放。
