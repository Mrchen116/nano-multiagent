# bugfix-1174: 修复局域网换址空闲门控死锁与同源私有发布源信任迁移

## Relations

- Related: `feat-985-lan-address-update`, `bugfix-1123-release-live-partitions`, `feat-799-desktop-hardening-private-deploy`, `feat-821-desktop-seamless-updates`, `feat-835-private-desktop-release`

## 原始报告

### 反馈 #6

> 6. [P2] 换址（feat-985）在当前地址不可达/节点降级时拿不到 hold，无强制换址兜底 — REPRODUCED
>
> 现象：IP 变了，用「更新连接地址」切到新地址时报"设备有任务正在运行或暂时不可用，请稍后重试"，但节点并无运行中任务（IM 活动回合为空），换址永远过不去。
>
> 定位（当前）：换址流程 apps/desktop/src/lan.rs:664-677 要求节点 ownership=managed_online 且能拿本地 hold（hold_idle → lan.rs:598-613 连本地桥发 HoldLanMove，5s 超时）；节点侧 apps/node/src/local-node-service.ts:235-248 holdLanMove 调 prepareChange；apps/node/src/change-gate.ts:16-24 prepareChange 要求 runtime.available && !busy() 才返回 ready。当前地址已死→gateway 连不上、ready=False、重连风暴/work-sync 积压→runtime.available 或 busy() 不满足→hold 返回 undefined→5s 超时→报错。
>
> 根因：换址的主场景恰恰是"当前地址已死"，此时节点容易降级（重连风暴/积压），而 hold 要求节点健康；没有"当前 origin 不可达时强制/降级换址"的兜底路径→换址在自己最该生效的场景下卡死。本地 hold 走本地桥（理论离线可用），但 runtime.available && !busy() 门控使其在降级态失效。
>
> 建议：①当前 origin 不可达（probe 失败）时提供"强制换址"降级路径（跳过 hold 或仅要求无运行回合）；②换址错误区分"真忙"与"当前地址不可达/节点降级"，给出可操作提示（如"当前地址不可达，可强制切换"）。

### 反馈 #8

> 8. [P2] 换址后自动更新永久失效（relocate 不迁移发布源信任，且错误归因给 IM 管理员）— REPRODUCED
>
> 现象：用「更新连接地址」换到新 IP 成功后，应用提示「更新暂未完成 / 发布清单未通过验证。请让 IM 管理员核对发布清单和 Desktop 信任的发布源」，重试无效；聊天不受影响，但该客户端再也收不到自动更新。
>
> 定位（当前，基线 186277d2c）：
> - apps/desktop/src/lan.rs:713-745 relocate 的 apply 只改 im_origin / last_remote_im_origin / context_epoch / saved_workspaces，完全不触碰发布源信任配置（lan.rs 内无 trusted/release_base/desktop_defaults 任何处理）。
> - apps/desktop/src/updater/release.rs:52-78 load_trusted_release_config 只从当前 bundle 的 .nano-release.json 与 desktop-defaults.json 收集 trusted base，两者都是安装时烘入的旧 origin。
> - apps/desktop/src/updater/activation.rs:228-235 用这份 trusted 解析 IM 下发的 manifest；换址后 manifest 的 release_base_url 是新 origin，contracts 的 candidateBase === trusted || candidateBase === trusted+tag/ 全部不匹配 → 解析返回 None → 不切换，提示验证失败。
>
> 根因：feat-985 把「连接地址」当作可迁移维度，却没把「发布源信任」纳入同一次迁移。换址的典型场景恰恰是服务端整体搬家，发布源必然一起变；而客户端信任根在安装时固定，于是换址后自动更新必然失效。错误文案还把责任推给「IM 管理员核对发布清单」，用户无法自助恢复。
>
> 建议：
> 1. relocate 成功后同步更新 desktop-defaults.json 的 trusted_release_base_url（限定新 origin 为私网/回环且 lan_id 校验已通过），或追加 ${origin}/downloads/ 到信任列表。
> 2. 错误文案区分「信任源不匹配（本地可修）」与「清单本身无效（服务端问题）」，并给出可操作提示（改信任源 / 覆盖安装）。
> 3. 若目标 bundle 与当前版本协议不兼容（shell_protocol 提升导致无法 HotBundle），明确提示「需覆盖安装新版本」。

### 用户发起说明

> 我想开个unit把两个反馈都解决了，你梳理下

## 澄清记录

- Q1（关于 #8 私有发布源信任修复方式）：本 unit 采用方案 A（换址验完团队身份 `lan_im_id` 后，仅当客户端原本已信任旧 IP 作为私有发布源时，顺手将信任下载地址的 origin 迁移到新 IP；官方包只信任 GitHub 不做提权），还是方案 B（改为发版私钥签名、客户端公钥验签，彻底与 IP 解耦）？
  A: > 方案A

- Q2（关于 #6 极端情况下的换址交互）：先解释为什么换址牵涉本机任务（换址需先停旧节点、写新地址再重启，停进程会中断正在执行的本机任务），再确认在修完节点门控使空载场景一次通过后，针对确实有任务在跑或本机节点无响应两种极端情况，采用方案 1（弹窗明确说明原因，并提供需用户确认的「强制停止并更新地址」按钮）还是方案 2（只提示原因，引导用户去设备设置手动停节点后再回来换）？
  A: > 啥意思，改地址和有没有任务在跑有啥关系
  （Agent 解释后）
  A: > 方案1

## 现象与复现

### 问题一：旧地址不可达/降级/老配置下换址卡死

1. 成员桌面端连接局域网 IM，本机已绑定并启用受管节点，且节点配置了至少一个 Agent。
2. 原 IM 地址不可达（如管理员笔记本换网/换 IP），成员打开桌面端或重启本机节点（或断网期间某 runtime 分区发生重启）；此时本机无任何正在运行的任务。
3. 成员通过顶部断线提示或团队设置进入「更新连接地址」，粘贴新地址并点击「验证并更新」。
4. **实际结果**：验证新地址通过，但提交换址立即报错「设备有任务正在运行或暂时不可用，请稍后重试」，重试始终失败；除非用户自行去设备设置手动停止本机节点，否则换址无法完成。
5. **额外复现场景**：升级前遗留的旧内网工作区（节点 `config.yaml` 中尚未写入 `lan_im_id`）在受管节点在线状态下执行换址，即便无任务运行也同样直接报上述错误。
6. **期望结果**：无运行中任务时，无论节点是否已连上旧地址、是否刚重启、是否有分区因断网未完成初始化，或是升级前旧内网配置，换址均应一次成功；若确实有任务在跑或本机节点无响应，界面应准确告知原因，并允许用户在明确确认后强制停止本机设备并完成换址。

### 问题二：同 IP 私有自托管发布源换址后自动更新永久失败

1. 内网采用私有化发布模式部署 IM 与安装包/更新包在同一台私网主机（`IM_ALLOW_PRIVATE_HTTP=1` 且 `IM_RELEASE_BASE_URL` 指向旧 IM 同源地址），客户端从该私有安装包安装，安装时在种子配置与包元数据中写入了旧 IP 的 `trusted_release_base_url`。
2. 该内网主机更换 IP 后，服务端发布清单中的 `release_base_url` 更新为新 IP；成员使用「更新连接地址」通过团队编号校验成功切到新 IP。
3. **实际结果**：聊天和节点连接恢复正常，但 Desktop 检查更新与节点热更新均失败，界面提示「发布清单未通过验证。请让 IM 管理员核对发布清单和 Desktop 信任的发布源」，重试无效，客户端永久失去自动更新能力。
4. **期望结果**：原本已信任旧 IM 同源作为私有发布源的客户端，在通过原团队身份校验成功换址后，信任的发布源应随之迁移到新地址且重启后保持生效，Desktop 与 Node 自动更新恢复正常；同时官方安装包（信任官方发布源）或使用独立固定发布机的部署不受换址提权影响；发生发布源不信任与清单本身损坏时，错误提示能明确区分原因并给出可操作指引。

## 影响范围

- **受影响对象**：
  - 问题一影响所有使用桌面端受管节点连接局域网团队（包括本机托管 Solo 局域网分享和独立内网部署）的成员，覆盖 macOS 与 Windows Desktop 及对应 `apps/node` 节点；属于 `feat-985` 核心恢复路径的阻断性缺陷。
  - 问题二影响所有采用“内网 IM + 同主机变动私网 IP 自托管发布源”私有发行方式的桌面端与受管节点；使用官方包连接本机 Solo 局域网团队或使用独立固定域名发布机的部署不受问题二影响（但可受益于更清晰的校验失败文案）。
- **数据风险**：两项问题均不造成聊天记录、草稿或本地工作区数据损坏，但问题一会阻断成员自助恢复连接，问题二会使受影响内网客户端长期停留在旧版本无法自动更新。

## 根因分析（RCA）

> Agent 核查基线：`origin/develop`（`65e5b1b59`，已核对原报告所述 `186277d2c` 及后续增量变更，下述问题在最新基线均完整存在）。

### 1. 与当前规格契约的差异

[desktop-client.md](../../specs/im/desktop-client.md) 中 `Desktop 内网团队换址后由管理员通知、成员手动恢复` 明确要求：已绑定 `lan://`、刷新回填 `lan_im_id` 及升级前以 `http://<RFC1918>:<port>` 保存的远端工作区成员在失联后均可手动换址，并保留账号分区、历史、草稿、未确认发送及设备绑定。当前实现在受管节点在线但旧地址失联或老配置缺 `lan_im_id` 时违背了该可恢复性契约；同时私有发布源信任设计（`feat-799` / `feat-821` / `feat-835`）假设发布源 origin 静态固定，与 `feat-985` 引入的局域网团队可换址能力之间缺少联动契约。

### 2. 问题一（反馈 #6）的真实代码根因

核实代码后，原报告对现象和缺少兜底的判断准确，但对“返回 `undefined` 后等 5 秒超时”和“重连风暴 / `work-sync` 积压导致 `busy()` 为真”的推测与代码不完全一致。实际存在三条直接必现的拦截路径：

1. **有 Agent 节点在旧地址不可达时启动，`runtime.available` 恒为 `false`（死锁）**：
   - `apps/node/src/local-admin.ts`（`ownership` 判定）仅检查受管标记与网关进程 PID 存活，旧地址失联时仍返回 `managed_online`。
   - `apps/node/src/main.ts` 启动时仅在 `!agents.length` 分支直接调用 `runtime.start()`；只要节点配置了任意 Agent，`runtime.start()` 只在 `apps/node/src/relay-session.ts` 收到 `relay` 的 `ready` 状态后才会执行。
   - 旧地址已死导致 `relay` 永不 `ready` → `runtime.start()` 从未调用 → `apps/node/src/runtime-partitions.ts` 中 `RuntimePartitions.available` 在所有分区为 `dormant` 时返回 `this.started`（`false`）。
   - 换址经 `apps/desktop/src/lan.rs` (`hold_idle`) → `apps/node/src/local-node-service.ts` (`holdLanMove`) → `apps/node/src/change-gate.ts` (`prepareChange`) 检查 `if (!options.runtime.available || options.busy()) return false;`，被 `!options.runtime.available` 直接拒绝。形成“连上旧地址才能 `available`，`available` 才能离开旧地址”的死锁。
2. **断网期间任一非 `dormant` DSH 分区重启时卡在初始化，同样使 `runtime.available === false`**：
   - `apps/node/src/runtime-hosts.ts` 中 `RuntimeSupervisor` 初始化会调用 `relay.request('task.execution.frozen_schedules', ...)`，断网期间分区重启无法完成初始化并恢复 `available`，同样导致 `prepareChange` 恒返回 `false`。
3. **升级前无 `lan_im_id` 的旧内网工作区被 `!lan` 直接拦截**：
   - `apps/desktop/src/lan.rs` 已支持旧内网工作区换址，但 `apps/node/src/relay-session.ts` 在 `config.im_service.lan_im_id === undefined` 时构造 `lan = undefined`，而 `apps/node/src/local-node-service.ts` 中 `holdLanMove` 第一行即为 `if (!lan || options.updating() || options.stopping()) return;`，导致在线老节点换址必败。
4. **本地桥与宿主将所有失败压成单一报错，且无强制停止兜底**：
   - `apps/node/src/local-bridge.ts` 在 `holdLanMove()` 返回 `undefined` 时立即回复 `code: 'node_busy'`（并非 5 秒超时），而 `apps/desktop/src/lan.rs` 将连接失败、超时与 `node_busy` 全部折叠为 `None` 并返回同一句「设备有任务正在运行或暂时不可用，请稍后重试」，既不区分真忙与节点异常/无响应，也不提供用户确认后的强制停止兜底路径。

### 3. 问题二（反馈 #8）的真实代码根因与修法约束

1. **两套信任机制脱节**：换址通过 `lan_im_id` 验证团队身份，仅迁移 `PersistedHostConfig` 中的 `im_origin` 等字段；但自动更新校验发布源走的是 Desktop（`apps/desktop/src/updater/release.rs`）与 Node（`apps/node/src/release.ts`）读取的静态 URL 白名单 `trusted_release_base_url`，不随换址迁移。
2. **不能直接改写 `<desktop_home>/desktop-defaults.json`**：`apps/desktop/src/local_node/assets.rs` 中 `sync_seed_desktop_defaults` 每次启动都会用安装包内置 `seed-archives/desktop-defaults.json` 覆盖 `<desktop_home>/desktop-defaults.json`（官方包则会直接删除该文件），直接写回该文件会在重启后失效。
3. **安全边界不可放宽给非同源/官方安装**：不能在换址时无条件将新私网 origin 加入信任发布源，否则使用官方包连接同事局域网团队的客户端会被越权提升为信任同事电脑的明文 HTTP 发布源。
4. **校验失败归因单一**：`apps/desktop/src/updater.rs` 将 JSON 解析失败、字段非法、发布源不在信任名单统一记为 `manifest_verification_failed`，前端文案 `src/IM/frontend/src/desktop/desktop-update-presentation.tsx` 笼统指向「请让 IM 管理员核对发布清单和 Desktop 信任的发布源」。注：协议版本提升（`shell_protocol` 变更）在 `classify_target_release` 中已有 `UpdaterMode::Installer` 路径，不属于 `manifest_verification_failed`。

## 修复方向

1. **修复节点侧换址接入屏障门控（问题一核心）**：
   - 在无运行中任务且无活跃本地操作时，允许未启动 runtime（全分区 `dormant`）或存在因断网降级但无活跃任务的分区立起换址屏障，阻止新任务接入与后续 `runtime.start()` 并放行换址；同时不再用 `!lan` 拦截升级前私网 HTTP 旧配置。
   - 在有存活 runtime 分区且真有活跃任务或本地变更进行中时，保持既有空闲保护不误杀。
2. **拆分换址阻塞原因并增加用户确认的强制停止兜底（问题一体验）**：
   - 区分“本机确实有任务正在运行”与“本机节点无响应/状态异常”，向前端返回结构化原因与必要信息（如在跑任务数）。
   - 在换址浮层中明确告知用户阻塞原因，并提供需用户主动二次确认的「强制停止并更新地址」兜底操作；用户取消时保持原连接与本机节点不变，用户确认后安全停止本机受管节点并完成换址。
3. **同源私有发布源随 `lan_im_id` 换址持久化迁移（问题二核心）**：
   - 仅当当前客户端原本已启用私有 HTTP 发布源许可且其受信 `trusted_release_base_url` 与换址前旧 `im_origin` 同源时，在 `lan_im_id` 校验通过并完成换址提交后，将信任发布源的 origin 同路径迁移至新 `im_origin`。
   - 迁移记录保存在不受启动期 `sync_seed_desktop_defaults` 覆盖的持久化位置，并由 Desktop 更新检查/激活路径与 Node 热更新路径共同读取；官方安装包或独立发布源的部署不产生或修改信任迁移记录。
4. **区分发布清单校验失败原因与提示文案（问题二体验）**：
   - 区分“发布源不在本机信任名单（信任源不匹配）”与“发布清单内容无效或损坏”，在界面给出准确、可操作的中文提示。

## 范围与非目标

- **包含范围**：
  - Desktop（macOS / Windows）局域网换址流程与更新信任源加载、错误区分及重启持久化；
  - `apps/node` 换址接入屏障门控、本地桥错误反馈及同源迁移后信任发布源读取；
  - 对应桌面端前端换址浮层与更新失败提示交互；
  - 契约同步与跨模块回归测试。
- **非目标**：
  - 不引入发版私钥签名 / 客户端公钥验签体系（保持方案 A：同源私有发布源随换址迁移）；
  - 不改动官方 GitHub Releases 自动更新流程、公网普通切服、跨团队隔离与 `feat-985` 管理员通知/成员粘贴换址的主交互形态；
  - 不涉及 iOS 客户端（iOS 无本机受管节点，也不使用 Desktop 热更新发布源）。

## 用户侧验收标准

### Requirement: 局域网换址在旧地址不可达或节点离线降级且无运行任务时一次完成
当受管本机节点没有正在运行的任务时，即使旧团队地址已不可达、节点是在断网后刚启动、部分运行时因断网处于降级状态，或属于升级前未记录团队编号的旧内网连接，成员完成新地址验证并提交换址都应直接成功，无需手动先停止设备。

#### Scenario: 旧地址不可达且节点刚启动（空载）时换址直接成功
- **GIVEN** 成员桌面端已绑定启用了受管本机节点并配置了至少一个助手，原局域网团队地址已经不可达，且节点是在断网状态下启动的、当前没有任何正在运行的任务
- **WHEN** 成员打开「更新连接地址」，粘贴并验证通过原团队的新内网地址后点击确认更新
- **THEN** 换址直接成功，桌面端与本机节点切换到新地址并恢复连接，保留既有聊天记录、草稿与设备绑定，不报「设备有任务正在运行或暂时不可用」错误

#### Scenario: 升级前旧内网连接在受管节点在线空载时换址直接成功
- **GIVEN** 成员桌面端保存的是升级前未落盘团队编号的旧内网团队连接，受管本机节点正在运行且无任何在跑任务
- **WHEN** 成员通过「更新连接地址」验证新地址并确认提交
- **THEN** 换址直接成功并回填团队编号，本机节点平滑重启并连接新地址，不因旧配置缺少团队编号被误拦截

### Requirement: 换址遇到在跑任务或本机节点无响应时明确告知原因并支持确认后强制停止
当换址需要重启本机受管节点但节点确实有任务正在运行，或本机节点卡死无响应无法确认空闲时，界面必须明确区分并说明具体原因，并允许用户在主动确认后强制停止本机设备并完成换址；用户不确认时绝不擅自中断正在运行的任务。

#### Scenario: 本机确实有任务正在运行时提示具体原因并由用户决定等待或强制切换
- **GIVEN** 成员准备将局域网团队更新到已验证的新地址，且本机受管节点当前确实有正在执行的助手任务
- **WHEN** 成员点击确认更新连接地址
- **THEN** 系统不直接终止正在运行的任务，而是在换址界面明确提示本机设备当前有任务正在运行（而非笼统的「暂时不可用」），并提供需要用户明确确认的「强制停止并更新地址」选项
- **WHEN** 用户选择取消或返回等待
- **THEN** 原连接与正在运行的任务均不受影响
- **WHEN** 用户明确确认强制停止并更新地址
- **THEN** 系统停止本机受管节点并完成换址，随后按新地址启动节点

#### Scenario: 本机节点无响应或异常无法确认空闲时提供确认后强制停止兜底
- **GIVEN** 成员准备换址到已验证的新地址，但本机受管节点进程存在却无响应，无法确认其空闲状态
- **WHEN** 成员点击确认更新连接地址
- **THEN** 换址界面明确提示本机设备暂时无响应而非误报有任务在跑，并提供需用户确认的「强制停止并更新地址」操作；用户确认后停止异常节点并完成换址

### Requirement: 同源私有发布源随原团队换址同步迁移且不越权放宽官方包信任
对于安装时本就信任旧内网 IM 同源地址作为私有发布源的客户端，通过团队身份验证换址到新内网地址后，Desktop 与本机节点的自动更新应继续信任新地址上的同路径发布源并在重启后保持生效；对于官方安装包或使用独立发布机的团队，换址不得赋予新内网地址发布更新包的权限。

#### Scenario: 同主机私有发布源的团队换址后自动更新立即恢复且重启不失效
- **GIVEN** 成员使用配置了旧内网 IM 同源私有发布源的私有安装包，原团队所在主机更换内网 IP 且新地址上同步提供了指向新 IP 的发布清单
- **WHEN** 成员通过「更新连接地址」完成原团队换址，并在换址后以及重启桌面端后检查更新（含桌面端与应用内节点热更新）
- **THEN** 客户端通过发布清单校验并正常发现、下载和执行更新，不再因旧 IP 信任名单报错，且重启客户端后更新能力持续有效

#### Scenario: 官方安装包或独立发布机连接局域网团队换址时不被提权信任同事内网地址
- **GIVEN** 成员使用官方安装包（信任官方发布源）或信任独立固定发布机的私有包，连接了局域网团队
- **WHEN** 成员将该局域网团队换址到一个新的私网 IP，且该新私网 IP 试图下发指向其自身内网地址的自定义发布清单
- **THEN** 客户端不会将该私网 IP 加入受信发布源，该自定义发布清单仍被拒绝，同时原有官方或独立发布源更新能力保持正常

### Requirement: 发布清单校验失败时区分信任源不匹配与清单本身无效
当自动更新因发布清单未通过验证而失败时，桌面端应向用户区分“发布源未被本机信任”与“服务端发布的清单内容无效”，并给出符合当前情况的可操作提示。

#### Scenario: 发布源不在信任列表与清单内容损坏展示各自准确的中文提示
- **GIVEN** 桌面端向当前团队 IM 拉取更新清单
- **WHEN** 清单结构合法但其发布下载地址不在本机信任的发布源范围内
- **THEN** 界面明确提示该更新来源未被当前客户端信任，并告知可行的恢复方式（如核对安装来源或覆盖安装对应私有安装包），而非笼统归咎于清单格式错误
- **WHEN** 服务端返回的清单缺失关键字段、格式错误或下载地址与清单声明不一致
- **THEN** 界面明确提示服务端发布清单无效并建议联系管理员核对发布清单
