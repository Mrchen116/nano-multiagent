# refactor-840 全仓跨边界接口契约治理设计

> 对齐：[motivation.md](motivation.md)。验收时发送端、接收端、工具和构建产物均取自同一提交。接口引入日期不影响检查。

## Changelog

## 现状分析

基线 `ca36d7e9d`。从两个方向查看后，生产接线涉及下列边界。表中是可复查的盘点入口；最后的分母必须从实际全树发现并对账。

| 协议及现有 owner | 生产者 / 注册 | 实际消费或验证入口 |
|---|---|---|
| IM HTTP、上传下载、长连接升级 | [createServer](../../../../apps/im-server/src/server.ts)、领域注册函数、插件作用域 | Web 功能 API 与 auth/session、iOS IMClient、Node [IM HTTP](../../../../apps/node/src/im-http.ts)、桌面代理、运维 CLI 和脚本 |
| IM / Node / 用户与轨迹 WS、stdio RPC 和异步事件 | [gateway](../../../../apps/im-server/src/gateway.ts)、[RpcPeer](../../../../packages/dsh-integration/src/rpc.ts)、运行时事件与请求分发 | Node、PA、integration、Web、Swift、Desktop；[现有命令表](../../../../packages/product-contracts/src/node-rpc.ts)和[运行时请求定义](../../../../packages/product-contracts/src/runtime-rpc.ts)已保护部分数据 |
| Desktop HTTP、桌面管理子命令、本地 socket / 命名管道 | [Rust 路由](../../../../apps/desktop/src/host_server.rs)、[local-node 子进程调用](../../../../apps/desktop/src/local_node.rs)、[Node 本机桥](../../../../apps/node/src/local-bridge.ts) | WebView、Rust 宿主、Node CLI、脚本；[desktop-local](../../../../packages/product-contracts/src/desktop-local.ts)已有部分数据类型 |
| JS 与宿主桥、窗口间事件 | [轨迹 MessagePort](../../../../packages/dsh-trajectory-viewer/src/transport.ts)、[iOS WebView](../../../../src/IM/ios/NanoIM/Features/Chat/InteractiveWebView.swift)、各窗口发消息与接收入口 | Web 轨迹父页、查看器、原生交互渲染、标签页间会话消息等 |
| 同进程包导出、第三方边界 | 各包公开 exports、[依赖方向测试](../../../../tests/contract/test_runtime_dependency_contract.py)、Channels、DSH integration 和其他实际出站适配器 | 实际 import、实现端、CLI 参数和输入输出、锁定 SDK 公开端口或供应方已公布的协议 |

开工抽查使用 TypeScript AST 扫描 IM `src` 下直接写为 `app` / `uploads` 的 HTTP 注册调用。发现 134 个首参为字面量的调用位置、14 个动态表达式或 options 对象位置。位置数和端点数不同。例如设备绑定通过循环增加端点，成员审批通过一个参数路由处理两个动作，下载路由取决于服务配置。Web 也有多个请求帮助函数。这些情况决定了仅匹配字符串或仅遍历共享声明会漏报。[实际注册样例](../../../../apps/im-server/src/identity-routes.ts) · [传输特例](../../../../apps/im-server/src/media.ts)

[refactor-783](../refactor-783-shared-rpc-contracts/motivation.md) 的派生入参、回包与穷尽 handler 可复用；[refactor-800](../refactor-800-multi-platform-parity/motivation.md) 的跨语言生成和独立黄金向量可复用；[bugfix-839](../bugfix-839-web-team-membership/fix.md) 已修好业务操作。本 unit 遵循 [SPEC.md](../../../../SPEC.md) 的公开依赖边界。

## 架构与决策

**每条边界由已有领域模块维护协议，在两端约束同一个操作。** 同进程优先用公开导出和真实实现类型；TS 双端线路沿用 product-contracts 的 schema 并按领域子路径导出。跨 Swift、Rust 或脚本时从同一声明派生实际需要的客户端数据与操作绑定；已有可靠的外部 SDK 或公开协议是外部边界的来源。本仓只拥有自己的适配器。二进制、流、升级和本机管道各自继续通过原有传输。现有权限、错误和重试策略由原 owner 负责。

**HTTP 最小改法是一个请求构造器和现有框架的注册接口。** 领域声明包含操作名、方法、路径模板及参数、查询、请求编码和返回分支。按需区分无正文、必需 JSON（含空对象）、文件、流、无内容成功、结构化错误。调用端只传业务参数、取消信号等已有选项。以成员操作为例，业务处调用 `joinTeam()` 或 `changeMember(userId, action)`，路径参数只编码一次。构造器生成媒体类型和正文，再交给现有 authFetch 执行刷新和重试。Fastify 仍按领域用现有 app.route/post 等 API 挂载，从同一声明读取方法、路径和请求/响应约束。通过旧数据库 Row、反序列化数据或未知 JSON 的公开投影在领域边界解码；回包类型由操作推导。可选字段、未知扩展和合法错误如何处理依据现行协议，禁止为统一形式把无正文操作全改成 JSON。

**同一路由的不同会话模式分别对账。** 以登录为例，浏览器请求头选择 Cookie 模式，响应须设置 HttpOnly Cookie，JSON 中禁止出现 refresh_token；Swift 请求程序模式并解码必需的令牌对；Rust 宿主向上游用程序模式，向 WebView 返回裁剪后的结果。在同一操作声明中以请求头/凭据模式区分必有和禁有字段、响应头，并用每种独立生产编解码实现执行真实往返。断言字段存在性与传输位置，日志不写令牌值。

**实际入口与声明双向对账。** 以“边界、方向、语义操作、传输身份与模式”为对账键。对账输出生产和消费位置、采用的声明以及独立验证来源，动态路径记录模板和有业务意义的动作分支。公开供外部消费者使用的入口以真实协议调用替代仓内 consumer。框架派生的 HEAD、静态资源通配和透明代理按框架规则归属其声明；通配后有独立操作分发时，继续下钻到分发者。没有证据可归属的入口使检查失败。

- 提供端：Fastify 从工厂建立时用 `onRoute` 采集，注册完成后对照精确方法与模板；分别启动会增加路由的受支持配置。Rust router、RPC、CLI 和事件分发以实际 builder、handler 表或调用路径为另一侧证据。缺整组挂载时，声明仍在而实际观察缺项。一个通配路由覆盖的多个动作分别执行。
- 消费端：依赖边界只允许传输适配器接触低层请求原语；从整个产品源码和发布脚本发现调用，而非扫描本次 diff。TS 按编译器绑定解析别名、再导出和帮助函数；Swift/Rust 由受控模块可见性及编译检查支撑，仍可调用系统传输的模块执行源级检查。脚本从实际入口、子进程及 HTTP 调用核对；动态目标区分领域操作、透明转发和真正运行时提供的外部目标，每种保留可验证的 owner。测试桩与 vendored 代码按构建边界识别。
- HTML 内嵌及宿主注入数据：从 IM 生产 HTML（含 setNotFoundHandler）、Rust WebView 启动脚本的写入，以及 Web 对 DOM script ID / 全局对象的读取两端发现并核对。以真实响应 HTML 和宿主注入结果运行产品读取器，要求从内嵌数据取得预期非空值；关闭备用 API 邻路以揭示单边 ID 或字段改名。M2 负责 IM 页面中的 nano-public-install 和 nano-page-bootstrap，M3 负责 Desktop 注入及其实际消费者。迁移后产品协议的读写只能经受管的领域 helper，普通 DOM 查找继续由界面负责。
- 两端同时绕开声明时，独立的传输调用检查和提供端盘点仍会看到入口。清单从源码与实际运行投影生成，排除项只允许可验证的非产品入口或框架派生项；不允许按历史目录或引入日期放行。各边界交付前全树执行，未映射操作数为零才完成。

## 验证与实际数据流

一次 HTTP 请求依次经过业务操作、传输构造器、已有鉴权、真实 HTTP listener、实际挂载的处理器，再由产品解码器读取结果。验证报文使用独立捕获的请求方法、编码、请求体和响应格式；验业务使用数据库结果或权限可见性。普通空 POST 在本地服务上也可能被接受，所以只断言 200 或页面走通不足以证明编码。针对空正文与空 JSON，比较媒体类型与可解析的实际字节，不固定 JSON 空白。上传/下载以字节、流边界、状态与必要响应头验证。WS、IPC 与 stdio 在现有真实连接、独立进程或平台管道上传递数据并执行原有解码，不以两份各自构造的 mock 相互印证。

| 注入的错误 | 最低可判定的失败 |
|---|---|
| 缺业务必填项、非法动作、封闭映射漏 handler、跨语言类型未重新生成 | 对应端编译或生成零差异失败 |
| 提供端漏挂载或增加表外入口，业务代码回退到裸请求（含两端同时绕过） | 全树来源检查或实际注册对账指出具体位置、方法和操作 |
| 去掉 JSON 正文/头、把无正文操作错误装成 JSON、串错动作、返回缺必需字段 | 独立的线上格式检查、真实解码或业务状态断言失败 |
| 同一提交的不同语言/进程使用不同字段名、错误分支或帧格式 | 生产编码器与真实对端解码互通失败，有语义时检查可观察结果 |

选取一个早已存在的操作与一个新增的隔离测试操作，将同种故障分别植入两者，记录预期红、恢复后绿及负责的 CI job。验收在临时源码副本的正常产品目录和生产工厂加入新操作，使用与 CI 相同的默认发现、构建和检查命令。先证明新操作已被清单发现且检查通过，再单边改坏，断言同一命令点名该操作而失败。临时操作随副本回收。另覆盖整组取消挂载、仅在未改动存量中存在问题、把客户端和服务端同时绕开这三种反例。CI 读取当前整树，对以上场景不启用基于差异的放行。收发的服务/客户端只使用同一检查版本；git 标签或历史二进制不进入本 unit 的支持矩阵。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | native-sync | 生产 Web 请求、浏览器网络与公司准入、WS 及宿主桥 |
| Desktop (macOS) | native-sync | Rust 宿主注册、WebView 请求、本机 socket 与 CLI |
| Desktop (Windows) | native-sync | 相同宿主操作、Windows 命名管道和打包入口 |
| iOS | native-sync | Swift 生产传输、原生 JSON 解码、WebView 消息、用户流 |
| Node (macOS / Windows / Linux) | native-sync | 本机 IPC、CLI、IM HTTP/WS、运行时 stdio 与适配器 |

## 本次审查安排

设计阶段由独立 reviewer 评价覆盖分母、真实生产接线、旁路、依赖方向和跨端证据。实施阶段独立代码审查联合核查实际 wire 证据、故障注入和全部接口映射；产品旅程审查关注用户能否实际申请、批准、访问、停用与撤权，及受改动的桌面或节点代表流程。运行结果共用同一受审提交。没有界面布局或模型可见信息的目标变更；若迁移会改变两者，先回到设计说明该项差异。

## 长期契约与回退

产品层 no spec delta。用户资格、访问控制、消息、Node 操作、轨迹、错误语义仍以相应 current specs 为准。交付时由 [开发测试规范](../../../development/testing.md) 维护新旧接口同标准和仓内检查入口，长期依赖方向仍归 [SPEC.md](../../../../SPEC.md)。每批迁移以领域端到端验证收口；有回归时按边界回退该批的调用、注册和声明。无生产数据迁移。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 单测内临时 IM、IPC、stdio | 用例 finally / 现有 fixture 关闭 | 由对应包测试以临时目录和随机端口启动 | 真实往返及测试后资源回收 |
| 关键旅程的隔离 IM、Node、Web | `./scripts/e2e-down.sh` | 在 unit worktree 用 `./scripts/e2e-up.sh --vite` | 从本次 `.e2e-ports.env` 取 IM_URL，访问其 /health，再分别登录申请人和管理员 |

运行 pnpm 构建和现有 typecheck、生成差异、Web 编译/Vitest、相应原生测试以及新增全树覆盖命令。Windows 管道在 Windows runner，Swift 传输与渲染桥在 iOS 模拟器，外部协议用证据可溯源的独立样本或协议模拟对端；不需向真实联系人发送消息。真实外部服务可用性不属于同版本双端保证。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 建立双向全树盘点和真实注册基线 | 无 | 1 | scripts、tests/contract、各提供端测试、全仓生产和消费入口 | [worker] 生成有源位置的操作与覆盖缺口，动态注册/同路径多动作分别识别，表外与漏挂载的负例可定位。[reviewer] 可从实际代码复核存量和新增使用同一分母，缺口如实显示。 |
| M2 | 迁移全部 IM HTTP 生产者与消费者 | M1 | 2 | product-contracts、im-server、Web/iOS/Desktop/Node/脚本中的 IM 调用 | [worker] 该边界未映射数为零，媒体/无正文/错误/取消语义及真实线路通过。[reviewer] 同一提交的客户端可继续完成团队准入与撤权，客户端缺正文能稳定报错。 |
| M3 | 贯通事件、RPC、Desktop、本机与其余接口 | M2 | 3 | Desktop、Node、Channels、PA、integration、查看器、原生桥和脚本 | [worker] 逐项关闭 M1 中其余边界缺口，包括脚本、导出和外部适配器，与 M2 共用注册定义。[reviewer] 同版本跨进程/语言操作返回预期结果，故意错帧与旁路能定位。 |
| M4 | 全量校验接入 CI，验证统一拦截 | M3 | 4 | CI、开发测试规范、端到端验收 | [worker] 生产树全量零缺口，新老操作负例及双端绕过均红，恢复后绿；报告标明命令和构建提交。[reviewer] 全仓无历史豁免，关键权限和失败旅程保持既有结果。 |

M2 先交付 IM 路由、鉴权多模式投影和本批 Swift/Rust 生成输出；M3 以其稳定产物为基线扩展桌面与其余协议，串行更新共享生成器和宿主 router。M4 用同一提交重新生成、编译、验证所有受影响端。

M1 交付的是带缺口的可复查基线，其通过只表示发现机制可运行。整个 unit 的完成条件只在 M4 判断。
