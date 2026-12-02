# refactor-840 设计审查

## Round 1

- reviewer 为独立 Gate 2 reviewer（design_review），受审版本为 `a50bb6d1d`，首文档为 `6549732f1`。
- review_mode 为 full。mode_reason 为首次核对首文档、生产入口、设计决策、长期契约与全部里程碑。
- started_at 为 2026-11-30T22:57:16+09:00，completed_at 为 2026-11-30T23:00:43+09:00，duration 为 207 秒。
- Verdict 为 **Issues Found**，共 **1 CRITICAL / 3 WARNING**。

### Coverage 与证据

| 审查项 | 判断及根据 |
|---|---|
| 目标、范围与发布 | 同提交构建、全树盘点、存量与新增入口同门槛符合首文档。团队申请用于既有业务回归。历史版本矩阵、GitHub 分支保护和部署均在本次范围外。现有兼容性测试可继续按原职责运行。 |
| 提供端与架构 | 实际 IM 工厂按配置挂载下载路由，并组装媒体插件与 WS。Fastify 的真实注册观察、独立消费者发现、已有类型/schema 与指定 wire 验证可分别承担挂载、接线、编译和运行时校验。TS 包只经公开依赖共享，Swift/Rust 消费派生投影，领域 owner 保留鉴权与重试；复用现有构造、生成和传输机制是可行方向。[IM 工厂](../../../../apps/im-server/src/server.ts) · [RPC 声明](../../../../packages/product-contracts/src/runtime-rpc.ts) · [架构边界](../../../../SPEC.md) |
| 真实组装、覆盖与证据 | 核对 Web 登录、Swift 登录、Rust 宿主登录与本地转发、HTML 启动数据、轨迹 MessagePort 及 stdio RPC。发现覆盖分母和同 URL 模式的具体缺口，详见 R1-C1、R1-W1。现有 iOS CI 与 Windows candidate 均带路径筛选，M4 的全量检查必须由每次都执行的相应入口证明。已有产品 CI 的成功可作为补充证据。[iOS CI](../../../../.github/workflows/ci.yml) · [Windows candidate](../../../../.github/workflows/windows-candidate.yml) |
| Delta 与审查安排 | 此次产品行为须保持，长期开发约束归入 testing.md，no product spec delta 成立。不同语言可以用共享生成绑定或既有公开 SDK，独立样本验证实际边界即可。无数据迁移、视觉取舍或模型输入变化。代码审查配合权限旅程、故障注入和跨端互通适合本次目标；设计阶段核实的是方法与生产落点。 |
| Milestones 与回退 | M1 允许公开缺口，M4 才要求清零，逐边界回退可保持已验证批次。新接口故障演练如何经过生产发现入口、M2/M3 如何交接共享修改还需收口，见 R1-W2、R1-W3。 |

### Issues

**R1-C1 · 生产 HTML 启动协议缺少可发现的两端。** 设计第 13–17、29–33、79 行以注册、低层传输、事件或公开导出识别入口。IM 的 `setNotFoundHandler` 在真实页面中写入 `nano-public-install` 和 `nano-page-bootstrap`；Web 按 DOM ID 解码。公开网站下载区正常启动时直接信任 HTML 数据，常规 Web 生产模式下也不会用 fallback API 替它完成验证。Desktop 还有 Rust 注入、WebView 从全局对象读取的启动协议。更改一侧键名可让真实功能失效，Fastify 路由数、fetch 调用和 MessagePort 均保持原样。M1 应明确这类嵌入式载荷如何从实际生产写入、读取入口发现并对账，M2/M3 应给出归属。在真实生成的页面上执行产品读取函数并验证非空结果，以已有样例证明单边字段或标识漂移能定位。可以收束到受管的启动数据写读 helper。[IM 生产 HTML](../../../../apps/im-server/src/server.ts#L340) · [Web 首屏读取](../../../../src/IM/frontend/src/features/auth/page-bootstrap.ts#L8) · [下载区](../../../../src/IM/frontend/src/features/home/public-download-section.tsx#L33) · [Desktop 注入](../../../../apps/desktop/src/host_server.rs#L2499) · [WebView 消费](../../../../src/IM/frontend/src/desktop/desktop-context.ts#L136)

**R1-W1 · 同方法、路径和成功状态的不同协议模式需分别约束。** 设计第 27–31、37–44、80 行说明了输入编码与返回分支，但未规定请求头或凭据承载方式选择响应模式时，清单和证据如何区分各实际编解码端。`POST /im/v1/auth/login` 在浏览器模式发送会话头，回包去掉 refresh 字段并设置 HttpOnly Cookie；原生 Swift 必须解出令牌对。Rust 宿主对 IM 采用程序模式，对 WebView 再生成经裁剪的结果。三个调用都可以正确命中路由并收到 200。若以一个包含可选 refresh 字段的公共回包、一次 Web 成功覆盖这条操作，Swift 解码失败或浏览器得到额外凭据都可能漏检。设计应允许用有判别条件的同一声明或分操作声明，将各模式绑定到独立编解码路径及相应的必有/禁有字段与头证据；共享同一实现的调用可复用证据。[现行认证契约](../../../specs/im/auth-tenancy.md#L14) · [IM 模式选择](../../../../apps/im-server/src/identity-routes.ts#L35) · [Web 编码](../../../../src/IM/frontend/src/features/auth/auth-api.ts#L60) · [Swift 解码](../../../../src/IM/ios/NanoIM/Client/Session.swift#L156) · [Rust 转换](../../../../apps/desktop/src/host_server.rs#L2034)

**R1-W2 · 新操作负例尚未证明能被真实生产计入。** 设计第 32、46、82 行一方面按构建边界识别测试桩，另一方面在测试工程生成新操作。直接把 fixture 交给检查器能验证检查逻辑，却可能掩盖生产文件发现、实际工厂装配或 CI 参数漏扫。请让临时新操作经过普通产品目录、构建入口和注册工厂，在隔离副本运行与 M4 完全相同的默认检查命令。先证实该操作进入清单并为绿，再引入与老操作同种的错误，检查由相应操作触发红灯。其他等效方法需能验证普通 CI 的完整接线。这样验收不必发布测试 API。[设计中的故障注入安排](design.md#L46)

**R1-W3 · M2 与 M3 同时写入共享注册和派生代码，尚无交接顺序。** 设计第 80–81 行指定同一并行组，且 M3 要与 M2 共用注册定义。一个真实的 Rust Router 同时注册 Desktop 本地接口和 IM 认证转发，现有生成工具统一输出 Swift 与 Rust。以此划分并行任务时，两边都可能维护同一入口及生成输出，M3 的验收也可能依赖仍在 M2 中变动的接口。最简修订是将两个 milestone 顺序化；若保留并行，应明确 M1 提供的稳定公共面、共享文件的唯一写入者与合并后生成及互通验证的归属。[宿主装配](../../../../apps/desktop/src/host_server.rs#L487) · [生成器输出](../../../../scripts/generate-client-contracts.ts#L8)

### 历史问题闭环

首次审查，无历史 issue 或 Author Resolution。

### Recommendations

无独立于上述问题的建议。

### Author Resolutions

- R1-C1 accepted。已核实 IM 页面与 Rust 均有嵌入式生产数据。设计在双向对账中补入写读双方、真实 HTML 解码、隐藏回退与 M2/M3 归属。
- R1-W1 accepted。已核实同一登录路由的浏览器、Swift 和宿主响应不同。设计补入模式判别、必有/禁有字段、响应头与各实际解码器。
- R1-W2 accepted。普通 CI 的生产源码发现本身也是被测对象。故障注入改为在隔离源码副本走真实构建和默认 CI，先证明新操作被发现，再注入与旧操作相同的故障。
- R1-W3 accepted。M3 改为依赖 M2，串行修改宿主 router 和生成器，最终在 M4 完成整树互通验证。

## Round 2

- reviewer 为独立 Gate 2 reviewer（design_review），受审版本为 `63c4f3dee`，首文档为 `6549732f1`。
- review_mode 为 full。mode_reason 为修订改变了 M2/M3 的依赖和共享文件交付顺序，并扩展了全树覆盖分母的身份键，需要同时复核架构、验证及各阶段的退出条件。
- started_at 为 2026-11-30T23:21:29+09:00，completed_at 为 2026-11-30T23:22:24+09:00，duration 为 55 秒。
- Verdict 为 **Approved**，共 **0 CRITICAL / 0 WARNING**。

### Coverage 与证据

同版本全树分母涵盖存量、新增、动态路由、跨进程/语言与嵌入式载荷。声明与生产入口双向核对，差异注入和授权旅程分别验证接线与业务结果。现状分析以产品装配位置为起点，实际分母与缺口在 M1 形成。类型与生成检查、独立报文断言及真实监听器分别承担其能验证的错误。原有 Fastify 注册、RPC 与公开包导出继续由现有 owner 维护；模式判别留在操作声明和领域编解码器中。R1 核对的生产源文件、首文档与本轮提交间无变更。[目标与验收](motivation.md) · [架构与验证方法](design.md#L23) · [运行时边界](../../../../SPEC.md)

产品用户可观察结果仍依现行认证、公司资格和节点中继契约，长期开发门槛落入 testing.md。复核五端矩阵、隔离产品旅程、平台真实管道/解码、外部协议样本与按批回退后，验收方法与影响一致。M1 可以报告缺口；M4 要求同一源码重新构建、全量零缺口并用新老反例验明门槛。历史版本矩阵、分支保护和生产变更均在原定范围之外。[平台与验证安排](design.md#L51) · [里程碑及退出条件](design.md#L78) · [IM 身份与资格](../../../specs/im/auth-tenancy.md) · [节点中继](../../../specs/gateway/relay-protocol.md)

### 历史问题闭环

| Issue | Author Resolution 与本轮核实 | 状态 |
|---|---|---|
| R1-C1 | 作者将嵌入载荷的实际写入和读取纳入发现。IM 的真实 HTML 写入两个 script ID，Web 读取对应元素；Rust 注入全局对象，WebView 读取同一对象。设计要求以实际生成结果运行产品读取器，关闭备用 API，验证预期非空值，并把 IM 与 Desktop 分别交予 M2、M3。[设计](design.md#L35) · [IM 写入](../../../../apps/im-server/src/server.ts#L362) · [页面读取](../../../../src/IM/frontend/src/features/auth/page-bootstrap.ts#L8) · [下载读取](../../../../src/IM/frontend/src/features/home/public-download-section.tsx#L33) · [宿主注入](../../../../apps/desktop/src/host_server.rs#L2499) · [WebView 读取](../../../../src/IM/frontend/src/desktop/desktop-context.ts#L139) | closed |
| R1-W1 | 作者将传输模式加入对账键，并要求每种独立生产编解码实现完成真实往返。复核 IM Cookie 与 JSON 分支、Swift 的 TokenPair 解码，以及 Rust 对上游令牌对的读取和面向 WebView 的裁剪；新设计能分别断言必有、禁有字段与响应头。[设计](design.md#L29) · [IM](../../../../apps/im-server/src/identity-routes.ts#L40) · [Web](../../../../src/IM/frontend/src/features/auth/auth-api.ts#L60) · [Swift](../../../../src/IM/ios/NanoIM/Client/Session.swift#L156) · [Rust](../../../../apps/desktop/src/host_server.rs#L2034) | closed |
| R1-W2 | 作者规定在隔离源码副本的正常产品目录和真实工厂加入新操作，以普通 CI 默认发现、构建、检查命令取得操作在册的绿结果，再对新老操作注入同种错误并核对失败操作名。该方法同时验证检查逻辑和生产发现接线。[故障注入安排](design.md#L49) | closed |
| R1-W3 | M3 已依赖 M2，M4 依赖 M3。生成器实际统一写 Swift 与 Rust，宿主 router 实际组装本机及 IM 入口；M2 先交付其投影，M3 基于稳定输出更新，M4 再统一生成编译与验收。共享文件写入与验收次序已确定。[设计](design.md#L83) · [生成器](../../../../scripts/generate-client-contracts.ts#L216) · [Router](../../../../apps/desktop/src/host_server.rs#L487) | closed |

### Issues

无。

### Recommendations

无。
