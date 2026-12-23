# 桌面宿主职责拆分独立设计审查

## Round 1

### Metadata

- reviewer: Codex /root/host_design_review（独立 Gate 2 reviewer）
- target: codex/refactor-1114-desktop-host @ 7d2dcd583，基线 2dba889a3，motivation.md、design.md、M1-host/.gitkeep
- review_mode: full
- mode_reason: 首轮，覆盖全部场景、九批迁移、契约及验收安排
- started_at: 2026-12-23T10:30:32+09:00
- completed_at: 2026-12-23T10:32:56+09:00
- duration: 144s

### Verdict

Approved — 0 CRITICAL / 0 WARNING

本结论仅覆盖该版本设计。实施仍依赖 #882 合入和主线程明确指令。届时需要更新基线、收集清单与适用 CI，再验证各批实际行为。未安装依赖、运行产品或测试，也未验证候选包。

### Coverage 与证据

- **生产装配与职责。** 检查 apps/desktop/src/lib.rs:741–817 的窗口和无窗口两条启动路径，均进入 host_server.rs:1028–1250。generated_desktop_http.rs:2–98 通过父级导入调用各 handler。保留原模块根、显式导入、同一个 Arc 和生成路由，能维持 64 MiB 限制、JSON 校验、字节流及 fallback 的分工。local_im.rs:1770、2245、2425 和 tray.rs:6、network_proxy/mod.rs:10 仍要用到公开会话、登录、快照和能力检查入口。复用原管理器、将编排归到各领域，避免复制状态或为每个函数另建转发层，符合 SPEC.md 的 Desktop 与 Node 边界。
- **测试先行。** 重数 host_server.rs:8602–15218 得到 6,617 行，37 个 Tokio 和 8 个普通测试，两项仅 Unix，581 处 Rust 断言宏。按 generated_desktop_http.rs:197 起的 91 项与 host_server.rs:9065–9110 的非 WS GET 补 HEAD、ANY 展开规则复算为 110 个组合，另有 5 个非法查询。设计要求逐项核对全名、条件、忽略、断言和 VM 执行，能识别总数未变但用例丢失的情况。local_wire_tests.rs:19 起的同树 IPC 往返由单独 ignored 命令覆盖。拆长用例优先提取独立外部程序夹具，保留原连续操作。
- **盘点及 #885。** scripts/contract-inventory/index.ts 使用 Git 枚举，native.ts 逐文件保留偏移并排除测试，http-query.ts:56–68 按 handler 名关联挂载与 Query。保持唯一名称、直接调用并核对发现多重集合与真实行号可避免误归属。desktop-http.ts:68 的两处长客户端许可须随 host_server.rs:6050 精确迁移，system_actions.rs:333 的 transfer 保持不动。design.md:99–107 同时覆盖旧位置拒绝、错误客户端、无界构造、transport-owners.ts 和 Windows 预算，还保留两份中枢测试中实际 Boot、Ping、登录、监督、CLI 与 LAN 反例。没有目录放行、删减检查或重定义契约。
- **S1–S2。** 对照 host_server.rs:738–863、1813–1887、6430–7337、7339–7895，启动选择、深链与重试、离线恢复和 bundle 变更分属配置、动态页面与缓存。固定输入 HTML 字节比对配合 VM、回环和真实重开可分别观察模板、交互时序及版本隔离。启动脚本原样拆出，不引入新的前端构建路径。
- **S3–S5。** 核对 1411–1517、3158–3210、3935–5252、5253–5782、5783–6323、7896–8587。会话锁序、刷新共享与凭据轮换后复核、历史归属、票据失效及终端关闭均有明确归属。普通响应流式传递，成功的账号和会话写回需完整读取，断流保留错误。代理检查和创建仍分别用 230 秒与 410 秒，生成绑定见 generated_desktop_http.rs:312。WS 上游成功后升级，拒绝和断连单独验证。验收覆盖真实消息、文件、终端及受控撤销和切换。
- **S6–S7。** 核对 1889–2607、2627–2985、3053–3145、3366–3934。按团队串行、后台保活、登录项失败恢复与进程退出仍由既有路径协调。3604 起 LAN 前置返回、创建发送失败和非成功响应清理、后续补丁及知识收尾具有不同后果。设计保留这些区别，真实导入与受控失败、导出和生命周期测试互补。
- **契约、平台与旅程。** 逐项对照 docs/specs/im/desktop-client.md 的启动、身份、工作台、团队、更新与资产条款，无新行为或部署迁移，no spec delta 成立。五端矩阵保留双桌面验证。设计选择独立代码与产品旅程联合审查。config.rs:404–426 提供隔离数据与自启目录，local_node.rs:1379–1411 和 local_im.rs:170–185 可解析同树产物。Runbook 列出实际二进制、daily、独立 Solo 根、健康检查和回收。对照 .github/workflows/ci.yml:400–499，原生测试、两份 Windows helper 与 ignored 作业保留，CI 不替代原生窗口证据。未改视觉交互或模型输入，不需要原型、改版录屏或模型专项。
- **M1 与用户范围。** 九批共享同一根和状态，按依赖串行比并行编辑根更容易独立核查和逆序回退。每批联动扫描及反例，最终同树全回归。生产文件目标不超过 800 物理行，新测试及夹具严格少于 400 行。设计保留可读性与注释，无提前上门禁、改变打包流程或扩大到其他专项的安排。

### 历史问题闭环

首轮无历史问题或 Author Resolution。

### Issues

无。

### Recommendations

- R1-R1 可在验收记录中明确第二个发件账号的来源。daily 默认只有一位测试主人，可在隔离团队通过产品邀请追加一位普通成员，以双人私聊发送无敏感内容的附件。保留原主人与 Gateway 的绑定，避免向测试助手发送消息触发模型。

### Author Resolutions

- R1-R1 accepted。daily 模板只预置一位测试主人，按 docs/development/worktree-runtime.md 在隔离实例追加普通成员。Runbook 已明确产品邀请、单独会话和双人私聊。
- 作者复核发现两处运行前提需修正。scripts/e2e-up.sh:124 用 cd 解析 --wt，故先创建 daily 目录。apps/node/src/solo-bridge.ts:80–94 在同一安装根寻找 solo-local 配置。按 apps/desktop/src/config.rs:404–426 使用同一宿主隔离根，从 Solo 进入远端并连接本机节点。只修订验收路径，交由原审查者复核。

## Round 2

### Metadata

- reviewer: Codex /root/host_design_review（原独立 Gate 2 reviewer）
- target: codex/refactor-1114-desktop-host @ f20cfe793，相对 7d2dcd583 的 Runbook 修订与 R1-R1 处理
- review_mode: delta
- mode_reason: 本轮更改验收现场拓扑和登录、导入路径，超出原建议中的账号消歧。行为目标、生产接口与 M1 分批均未改变。
- started_at: 2026-12-23T10:33:43+09:00
- completed_at: 2026-12-23T10:34:34+09:00
- duration: 51s

### Verdict

Approved — 0 CRITICAL / 0 WARNING

本轮批准修订后的验收方案。未启动产品、执行测试、安装依赖或验证实际账号，实施前置条件保持不变。

### Coverage 与证据

- **retained_from: Round 1**。核对两版 Git 差异，仅 design.md:156–168 的验收安排与既有审查记录变化。沿用首轮的职责、生产路径、测试迁出、盘点与反例、平台及契约判断。原报告关于不同宿主根的描述由本轮现场判断取代。
- **启动及回收（S1、S2、S6）。** scripts/e2e-up.sh:124 用 cd 解析目录，新增 mkdir 在其前。脚本 233–236、256–258、452–465 生成独立回环地址、Gateway 标识和端口文件。host_server.rs:738–861 在无历史配置、预设或启动覆盖时可从支持 Solo 的同版构建进入本机。去掉首次远端强制参数后，通过窗口添加 daily 地址可覆盖真实切换。重开及停止使用同一隔离根，宿主先于 daily 停止。
- **跨团队资产与节点（S3、S5–S7）。** apps/desktop/src/config.rs:404–426、572–598 在同一安装根下分隔 solo-local 和远端目录。local_node.rs:1466–1512 传入来源、owner 和安装根，apps/node/src/solo-bridge.ts:80–97 从该根读取 Solo 配置。host_server.rs:3386–3540、3767–3811 要求在其他团队进行导入并按当前身份接入节点。修订后的同根切换、独立绑定和按节点 ID、owner、团队核验能区分 daily Gateway 和受管电脑，满足导入取证条件。

### 历史问题闭环

- **R1-R1 — closed**。Author Resolution 为接受并补充第二位成员来源。docs/development/worktree-runtime.md 的固定模板允许当前副本追加账号。src/IM/frontend/src/features/settings/company/company-invites-card.tsx:115–145 提供邀请，features/auth/register-page.tsx:38–52 接收邀请。design.md:168 指定独立浏览器会话发起双人私聊并在受审桌面核验附件、重开与隔离，保留原主人身份和绑定，覆盖 S3–S4。

### Issues

无。

### Recommendations

- R2-R1 建议执行者在启动 Desktop 的终端仅带入所需地址与构建变量。scripts/e2e-up.sh:452–465 的端口文件还会导出 IM_JWT_SECRET，local_im.rs:1918–1954 创建 Solo 子进程时继承环境，apps/im-server/src/server.ts:279–291、367 优先采用环境值。若已加载该文件，可用 `env -u IM_JWT_SECRET "$BIN" ...` 启动，避免两个临时服务共用签名配置。此建议不改变受审产品或验收目标。

### Author Resolutions

- R2-R1 accepted。已核对 scripts/e2e-up.sh:458 的导出。执行时在独立的 Desktop 终端仅传入本轮构建与路径变量，启动命令使用 `env -u IM_JWT_SECRET "$BIN" --isolated-root "$ROOT/host" --dev-repo-root "$PWD"`。地址供产品登录使用，不传入 daily 的签名配置。此为隔离现场操作提示，沿用受审版本 f20cfe793 的目标、设计和验收范围。
