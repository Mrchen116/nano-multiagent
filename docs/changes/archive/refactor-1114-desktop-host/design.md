# refactor-1114 桌面宿主职责与验证边界

对齐 [motivation.md](motivation.md) 的 S1–S7。设计基线为 develop 的 2dba889a3。

## Changelog

- 2026-12-23 (M1) 核对 5db464017 的 read_static_file_cached 和 static_handler_dev_source_bundle_stays_no_store_and_refreshes_on_file_change 后，纠正开发源缓存描述。保持原逻辑与断言，未调整产品设计。第八批的变异测试在同一次测试内复用未改变一侧的源码观察，修改侧始终全量重扫，保留 30 秒时限和全部反例。

## 现状分析

### 涉及范围

apps/desktop/src/lib.rs 的 run_from_env 将原生窗口与无窗口模式接到同一个 start_host_server_full。host_server.rs 初始化 HostSharedState，装配生成路由并启动后台任务。generated_desktop_http.rs 通过父级名称解析挂载处理函数、响应校验和创建时限。local_im、notifications、network_proxy、tray、quit、updater 以及集成测试均有直接调用或状态依赖。

生产修改集中于 apps/desktop/src/host_server.rs 和同名目录。伴随修改仅限宿主测试、scripts/contract-inventory 下相关检查、apps/desktop/tests 与 apps/im-server/tests 下的盘点用例。中枢测试用例仅检验源码发现，不改中枢实现。

### 既有约束

遵守 AGENTS.md、SPEC.md 及[桌面契约](../../specs/im/desktop-client.md)。保持 Rust 宿主、Node、IM 之间既有接口与进程关系。不引入运行时依赖、私有 DSH 接口、全局状态或第二份路由定义。既有 CLI、URL、配置、数据库、持久工作区、前端、生成器及生成物、安装包和 CI 工作流不变。工作基线与验收版本均需记录 SHA。

### 可复用能力

保留现有 #[path] 模块 desktop_http、lan、system_actions、usage，维持现有目录与可见性。复用 network_proxy 的 broker、local_node 的命令与路径解析、local_im 的进程管理、read_history 的存储和 sidebar 各管理器。宿主只拆出当前承担的编排与边界校验。继续用 discoverNative、compareDesktopHttpRoutes、compareDesktopLocalSources、compareHttpQuerySources 和 unknownTransports 汇总真实落点。

### 相关历史

- refactor-1093（#885）要求生成绑定自行选择时限、严格限制长客户端调用方。bugfix-1085 的热切换和缓存受 bundle 身份约束。
- bugfix-1068 涉及代理 Upgrade，bugfix-1062 涉及启动页深链。保留它们的断连、取消与异步时序反例，分别验证上游和宿主，避免把代理其他层的行为归给当前文件。
- #882 仍走独立交付。正式实施须等主线程确认合入并下达指令，再核对新基线的代码、CI、平台条件及收集清单。下文数字只描述设计时快照。

## 架构总览

保留 host_server.rs 作为模块根和装配入口，持有共享状态结构、启动与关闭句柄、必要的公开导出、build_router 与响应校验。配置装载与监听、诊断、控制接口由各自模块实现。领域方法可在子模块给同一个 HostSharedState 增加 impl。所有请求仍持有同一个 Arc，已有锁、watch 通道与后台任务的所有权不变。

```text
lib.rs 原生窗口 / headless → start_host_server_full → build_router
                                    │                     ↓
                          HostSharedState ← desktop_http::routes()
                                    ↑                     ↓
后台通知 / 更新 / Solo / LAN 共享状态 ← 各领域 handler → 既有管理器、IM 或本地 IPC
```

## 关键决策

1. **按已有调用链拆分。** 领域内部细节保持私有，handler 及其签名所需的请求类型在宿主内最小可见。根用显式 use 满足生成模块的 use super::*，保留原 public 和 pub(crate) 路径及签名。只重导出实际外部入口，不增加等价包装函数。审查生成代码、兄弟模块和 local_wire_tests 对父级类型、字段和函数的真实依赖，不能用全局 pub 解决可见性问题。
2. **每批自洽。** 下列九批按顺序落在一个 M1 内，所有批次共享模块根和状态，串行提交可逐次构建与撤销。每批包括对应的测试接线、盘点归属和变异用例。避免同时维护两份生产实现或先放宽检查再恢复。阶段验证依据具体场景，最终做整体验收。
3. **控制维护成本。** 根文件及拆后手写生产文件分别以不超过 800 物理行为目标，测试与测试夹具每个新文件严格少于 400 行。保持正常格式与说明，不把代码堆入其他超限文件。命名按责任收敛，表中模块名为拟定名。用实际文件清单逐个核对物理行，末行无换行也计入。现有 Python 测试尺寸检查未覆盖 Rust，本单不改门禁。

## 接口与数据流

### 1. 测试和盘点基线

先保存同树 Cargo 全部测试和 ignored 清单、可执行平台、过滤条件、运行结果、场景与断言位置。原内联 45 项（37 项 Tokio，2 项仅 Unix），基线文本含 581 处 Rust 断言宏调用。用原全名到新全名的一对一清单核对叶名、条件、忽略原因和实际收集数，另核对 Node 断言、场景顺序与失败条件。新增用例单列，不用总数抵消遗漏。保留 local_wire_tests.rs 独立接线及库外集成测试。禁止过滤未通过项或新增忽略。

根保留 #[cfg(test)] mod tests，按 tests/mod.rs 注册子模块。分会话、历史、路由和时限、启动与切换、网络、资产、预览、WS、工作台、静态缓存等行为，测试共享的假 IM 放在专属夹具。原 10610、11428、13671 行起的三条超长用例分别提取模拟 Tailscale 与 IM、克隆 CLI 与导出进程、深链 VM 脚本，保留连续场景。夹具只在测试路径，原环境变量恢复、超时、临时目录、平台条件与清理不变。检查 Node VM 真实执行，不能把找不到 node 时的条件跳过计为通过。

同批让盘点测试能复制并扫描宿主模块树，按生产文件和原始行号定位观察点。测试根仍排除，保留真实生产源码扫描。后续每一批移动调用点时同步更新精确位置与变异目标。具体约束见下文的跨文件追踪。

### 2. 身份与会话

identity 负责 Origin、能力 Cookie、内部 reload token、Bearer 与本机已存身份的不同校验。纯本机检查仅在没有本地会话时回退 IM，保留成员状态拒绝。sessions 管理写入、清除、刷新共享和退出屏障，auth_routes 处理登录、注册、设置、配对和登出。向 WebView 返回原有脱敏视图。

维持 host_config → sessions → read_history 锁序，严格保留各分支释放锁与异步等待的位置。刷新按现有团队、epoch 和 token 条件共享在途请求，写回与唤醒时复核，401/403 只清对应凭据，临时故障保态。保留身份替换、退出、团队切换各自的通知、票据、历史、用量及侧栏失效范围和顺序，避免合为一段扩大清除范围的通用逻辑。

### 3. HTTP 代理与 WebSocket

im_proxy 持有 im_proxy_request、检查预算、原始路径与查询匹配、特殊预览和视频授权、转发与响应处理。与生成模块共享 inspection_timeout 和 CREATE_CONFIG_ACKS 的同一定义，system_actions::transfer 继续调用该请求构造。API 与代理默认 15 和 150 秒，检查 210 + 20 秒，创建 210 + 3 × 60 + 20 秒，补丁 15 秒。保留 saved、非法查询与非目标路由例外，保持生成的其他期限、LAN 直连和 broker 成对重建。

保留 Solo 内部路径拒绝、启动期 503、Origin、头部白名单、HEAD、Range、编码和 epoch 取消。普通响应流式传递，成功的 auth/me 及会话 POST/PATCH 仍在完整读取后更新对应身份缓存或角标，残缺响应返回 502。im_websocket 保持原路径、查询、Origin、LAN 校验，上游成功后才返回 101，拒绝保留状态和 Retry-After。双向桥接保留切换时阻断读写、关闭码与原因及 500ms 收尾。

### 4. 静态资源和启动数据

asset_cache 负责 bundle 指针元数据、失效和字节 LRU，保留 32 MiB 总量、单项 4 MiB、4096 项和原锁序。static_files 负责路径清理、MIME、缓存头、阻塞读取、入口缺失时一次重新解析、轨迹隔离与 SPA 回退。开发源对客户端仍为 no-store，宿主按文件签名验证后可复用字节，缺失时间戳或读取期间发生变化时不缓存。精确哈希产物才按已有规则 immutable。boot_context 在每次响应时向原始模板注入当前身份和版本，保留转义、更新启动计时及 no-store。轨迹页不注入主窗数据。

### 5. 阅读与侧栏

history 同时承接 HTTP 与只读 WS，保留本机鉴权、团队与用户范围、generation、epoch、锁内提交和旧连接冲突。sidebar 管理会话快照、偏好、事件票据和浏览器操作，sidebar_terminal 负责工作目录、创建、连接、状态与关闭。保留受限端口、会话隔离、原生浏览器和终端管理器生命周期，切换标签与退出账号的处理不同。

### 6. 工作区与本地连接

workspace_files 负责打开、定位、元数据和限量读取，html_preview 负责签发或消费预览票据及沙箱注入。授权归属与路径解析保持一处，保留本机身份、命令结果、epoch、真实路径在根内的复核和 Windows 路径处理。保留打开扩展名限制、512 KiB 默认与 25 MiB 硬上限、HTML 10 MiB、300 秒及 64 张票据上限、CSP 与注入顺序。

local_bridge 统一 Unix socket 和命名管道的连接、写帧与 ping。trajectory 与 work 分别持有准备、票据消费和转发，保留身份与节点校验、附件再授权、只读限制、断线清理和远端回退。生成枚举继续直接出现在发送点。

### 7. 节点控制、克隆与导出

node_admin 处理本机检查、Worker 与浏览器命令，node_lifecycle 持有按团队键串行的变更、启停、连接、配置和自启失败恢复。沿用现有阻塞任务和受管登录入口。solo_clone 管理资产、导入、准备、创建、可选补丁和完成。创建发送失败与非成功状态沿用原清理分支，保留 LAN 前置检查的独立返回、服务端 profile_version、补丁结果 heartbeat_synced 和知识收尾非致命告警，不扩大回滚范围。solo_export 保留导出授权、数据库存在性、密码仅走 stdin、归档路径限制和定位。

### 8. 团队、Solo 与启动页面

workspaces 负责列表、探测、重命名与移除，server_switch 负责当前团队切换、持久化、会话广播、上个团队保活和更新器通知。保持 storage_key 与 runtime origin 分工，保留 Solo 热切回、首次启动、取消与转移锁的分支。solo_network 负责网络策略、重启与 Tailscale 占用冲突，进程仍由 local_im 管理。

startup_page 负责动态初值与页面模板，启动交互脚本作为独立 Rust 原始字符串常量保留在该领域，原位置精确拼接后再替换初值。保留现有样式、JS、转义和换行，无新资源请求或前端构建步骤。比较拆前后固定输入的完整 HTML 字节，另用原 Node VM 覆盖慢启动、重试、过期请求与配对路由。此处约 908 行的原函数含约 646 行脚本，拆分理由是动态状态与独立交互程序的职责不同。

### 9. 诊断、启动与路由装配

diagnostics 持有状态快照、上下文、监督错误和日志尾读取。保留失败或 Solo 启动满 30 秒时上下文的 4096 字节日志策略，启动页取值条件单独保持。host_control 承接内部状态、唤醒、深链、窗口注意、更新控制、重试与关闭。启动配置与 Seed 准备归 startup，根按原顺序加载配置与会话、协调版本、绑定原回环端口、创建状态、处理初始链接、写快照、启动 Seed 或 Solo、LAN、用量、通知和更新任务，再提供路由。

保留 desktop_http::routes() 唯一装配点、64 MiB 限制、JSON 校验、原始字节豁免、WS 与 fallback 顺序。基线 OPERATIONS 有 91 项，路由遍历测试含 GET 对应 HEAD 及 ANY 方法扩展共 110 个请求组合，另有非法查询。按实际生成列表全部遍历，禁止手工子集。

### 跨文件追踪与反例

| 位置 | 迁移约束与检验 |
|---|---|
| scripts/contract-inventory/index.ts、native.ts、http-query.ts | 沿用 Git 来源枚举，逐文件发现后聚合。保留生成调用的直接语法、唯一 handler 名与 Query 类型。比对基线和候选宿主的 boundary、role、operation、symbol 多重集合，逐条核对新文件、行号和真实语句，不能拼接为伪原文件。保留测试排除、错 Query 和动态调用观察。 |
| scripts/contract-inventory/desktop-http.ts、apps/desktop/tests/http-contracts.test.ts | 将长客户端允许点精确迁到 im_proxy.rs 的 handle_im_http_proxy，另一处仍为 system_actions.rs 的 transfer。旧路径同名函数、其他模块、错误客户端、无界 builder、仅连接超时均须报错。保留新增、缺失、错方法路由和未绑定请求变异。 |
| scripts/contract-inventory/transport-owners.ts | 对照 websocket、native-http、host-bridge 实际发送位置逐项移交精确路径，清理失效授权。检查未登记文件仍被拒绝。禁止目录通配、扩大忽略或把普通测试命中当作生产观察。 |
| apps/desktop/tests/im-proxy-budget.test.ts | 从唯一真实常量读取并继续对照 Windows RPC。对照生成请求、普通路径、检查及创建时限，禁止测试复制常量掩盖漂移。 |
| apps/im-server/tests/contract-inventory-native.test.ts、desktop-local-inventory.test.ts | 保留登录、browser、监督、Ping、桌面 Boot 写入及其他端的真实路径和行内容检查。临时树保持相对目录，分别变异 Ping、Boot 并验证各自缺失，保留 LAN、Node 方法、CLI 命令变异与原联合反例。每个替换都要确认命中，核对未变异时无错误。 |

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 浏览器端无改动，保留共享页面及 Boot 消费契约，核对现有跨端盘点。 |
| Desktop (macOS) | native-sync | Rust 宿主、Unix IPC、回环与真实桌面旅程，另核对原生交互适用性。 |
| Desktop (Windows) | native-sync | 同一宿主，核对命名管道、路径、进程身份、检查时限、原生 CI 与候选包，区分 WebView2 实测范围。 |
| iOS | platform-exempt | Swift 和服务端协议无改动，生成比对与现有检查照跑。 |
| Node (macOS / Windows / Linux) | platform-exempt | Node 命令、IPC 协议和时限未变，同版真实 Node 验证既有调用。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| M1 宿主 | S1–S7 是否保持，职责是否完整，检查是否仍能发现同类错误 | change-code-review + product-journey-review 实施后独立联合审查 | 同一受审 SHA，沿 lib.rs、生成路由、状态及各生产调用方追查，逐批核对原测试映射、断言、变异失败和 CI 选路。独立操作下述真实桌面、IM 和 Node 现场，原始清单、构建标识与隔离现场由实施者共享，审查记录索引写入 review.md。 |

**关键旅程录屏** 本次内部重构不改变可见流程、反馈、样式或操作，不安排改版录屏或原型。保留同场景真实观察与证据。若发现可见差异，先按回归处理。

## 契约层增量 (delta-spec)

- [IM Desktop](../../specs/im/desktop-client.md) 为 no spec delta。首次接入、会话隔离、代理与附件、阅读、工作台、工作区、托管团队、资产与更新保证均保持。生成的协议、数据及错误语义不变。
- Node 和 IM 原接口保持，模型输入、工具结果、记忆与随包技能的选择及消费周期不变。无新增长期契约。

## 风险与回退

主要风险是可编译但失去测试或扫描覆盖、锁序和时限漂移、启动页面拼接变化。以收集清单、变异定位、真实请求、可见效果和逐批构建共同判定。任一失效暂停前进，按 [回滚策略](motivation.md#迁移与回滚策略) 处理。并行任务若移动调用方或共同修改 transport-owners.ts，按同步后的实际引用逐条合并并重跑，不覆盖其他归属。

## 一次性部署迁移

无。

## Runbook for Reviewer

验收前置为本仓同版源码、Node 24.22.1、pnpm 11.7.0、Rust stable、macOS Xcode 与现有 Python 环境。设计期已核实 Air 的 dev_host.py check、固定 Node、Xcode、Cargo 入口与 daily 模板存在。正式实施重新检查版本、可用磁盘与隔离目录。Windows 使用仓内 windows-2025 作业构建同树的两个身份助手并执行真实 IPC，保留 #882 合入后的全部适用检查。测试账号和团队来自隔离 daily 模板，导入使用本地合成资产，不需要个人凭据、外网账号或付费模型。

以下命令用于后续实施和独立复验。先用受审工作树核对版本，保存 SHA、二进制摘要和实际运行的 PID，对应不上时重建。使用[本机开发配置](../../development/local-development.md)的 Node、pnpm 和已有 Python 环境。

```bash
python3 scripts/dev_host.py check
pnpm install --frozen-lockfile
pnpm build
npm --prefix src/IM/frontend ci
npm --prefix src/IM/frontend run build
cargo build --manifest-path apps/desktop/Cargo.toml
export CREWDEN_NODE_BIN="$(node -p 'process.execPath')"
BIN="$PWD/apps/desktop/target/debug/crewden-desktop"
ROOT="$(mktemp -d "${TMPDIR:-/tmp}/crewden-host.XXXXXX")"
mkdir -p "$ROOT/daily"
```

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离验收依赖 IM 与 Gateway | `./scripts/e2e-down.sh --wt "$ROOT/daily"` | `./scripts/e2e-up.sh --profile daily --wt "$ROOT/daily" && source "$ROOT/daily/.e2e-ports.env"` | `curl -fsS "$IM_URL/openapi.json" >/dev/null` 并核验 daily 就绪身份 |
| 被审 Desktop 与自管子进程（首次 Solo） | `"$BIN" --isolated-root "$ROOT/host" --dev-repo-root "$PWD" --stop` | `"$BIN" --isolated-root "$ROOT/host" --dev-repo-root "$PWD"` | 核对 host/desktop/host-state.json 当前 PID 和端口，窗口完成 bootstrap 并进入本机团队 |

按[隔离运行规则](../../development/worktree-runtime.md)在受控独立终端运行，保留同一组变量。本机团队和远端团队在同一独占的 "$ROOT/host" 下使用不同连接目录。先在本机团队配置合成普通助手并重开验证，随后通过团队切换入口添加 "$IM_URL"、登录并连接此台电脑作为独立受管节点。核对其团队、节点标识、在线状态和拥有者，不能把 daily 预置的 Gateway 当成桌面托管节点。失败同样先停本轮宿主，再停 daily，确认端口、受管进程和临时文件已回收。需交接时待独立观察结束再回收，不提交任何本地证据原件。

**Review 驱动方式**

- 在 macOS 同版真实桌面窗口从本机团队首次进入、重开，再通过产品入口登录隔离远端团队。由 daily 主人通过产品邀请在隔离团队注册第二位普通成员，用该成员在独立浏览器会话与主人建立双人私聊并发送合成文件，避免唤醒助手，核对实时到达、下载内容、重开会话和切换后原内容隔离。实际查看节点状态，打开工作台终端执行无副作用命令后退出。用本机团队合成普通助手和已接入的目标测试节点走导入，核对目标助手和配置回执。共享使用现有账号和产品接入流程，禁止使用内部接口代替以上决定性用户操作。
- 对 S1–S7 的其他分支结合实际宿主回环、原 VM、受控断流与撤销、临时文件、克隆失败、导出及平台测试，逐项注明证据和边界。按[原生验收表](../../development/frontend-experience.md)核对外链与协议等实际命中，逐端记录。系统交互未改变时说明调用链依据，缺少必要观察记为缺口。CI、无窗口程序和浏览器均不能证明 WebView2 或 WKWebView 原生交互。
- 每批在当前平台执行以下第一组检查和相关集成测试，每个提交都应独立通过。迁移前后按平台比较收集清单与 ignored 项，记录具体操作和断言对应关系。最终在同一受审树执行第二组及当前 CI 全部适用检查。跨平台使用对应原生作业，不能用其他平台数字代替。测试进程自建临时根目录。

```bash
cargo test --manifest-path apps/desktop/Cargo.toml --lib -- --list
cargo test --manifest-path apps/desktop/Cargo.toml --lib -- --ignored --list
cargo test --manifest-path apps/desktop/Cargo.toml --lib host_server::
pnpm exec vitest run apps/desktop/tests/http-contracts.test.ts apps/desktop/tests/im-proxy-budget.test.ts apps/im-server/tests/contract-inventory-native.test.ts apps/im-server/tests/desktop-local-inventory.test.ts apps/im-server/tests/http-query-inventory.test.ts apps/im-server/tests/window-bridge-inventory.test.ts
pnpm check:client-contracts
pnpm inventory:contracts --json

pnpm typecheck
pnpm check:ios-runtime
cargo test --manifest-path apps/desktop/Cargo.toml --test attachment_transfer
cargo test --manifest-path apps/desktop/Cargo.toml
cargo test --manifest-path apps/desktop/Cargo.toml --test im_auth -- --ignored
CREWDEN_NODE_BIN="$(node -p 'process.execPath')" cargo test --manifest-path apps/desktop/Cargo.toml --lib -- --ignored
node apps/desktop/tests/quit.mjs "$BIN"
node apps/desktop/tests/node-lifecycle.mjs "$BIN" "$PWD"
NANO_TEST_BASE_REF=origin/develop python3 -m pytest -q tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py tests/contract/test_client_contract_parity.py tests/contract/test_ci_change_scope_contract.py
python3 scripts/check_desktop_acceptance.py --base-ref origin/develop
```

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | host | #882 合入并获正式实施指令 | 串行 | host_server.rs、host_server/、相关盘点与测试，按上文九批提交 | [reviewer] S1–S7 按 Runbook 保持，实际宿主与同版 IM、Node 旅程完成，职责及行为证据可独立复核。[worker] 每批可构建，旧测试与反例逐项映射，平台条件和超时不变，观察点与生成路由无遗漏，完整回归、尺寸复核及适用 CI 通过，记录原生验证范围和资源回收。 |
