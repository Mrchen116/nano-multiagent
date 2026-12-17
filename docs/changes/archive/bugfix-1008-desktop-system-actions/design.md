# bugfix-1008 桌面系统操作与真实结果验收

## Changelog

## 现状分析

### 涉及范围
见 incident.md 的入口。宿主以 Rust 主窗口载入 loopback IM，网页端使用相同 React 组件。附件和复制均在动作发起后失去结果。
### 既有约束
不扩大通用协议、任意路径或剪贴板访问权，不绕过桌面 capability、会话和 IM 成员检查。无模型输入或代理工具变更。
### 可复用能力
沿用桌面 HTTP 类型表、生成器、鉴权、附件地址判定、应用内对话框样式与现有上传流程。重用应用控件，无独立视觉选型。
### 相关历史
feat-988 验证了网页事件，bugfix-808 验证了断流但未观察系统保存。bugfix-1007 单独修复主窗口拖放，本单基于 develop，避免重复交付。

## 架构总览与接口

1. 共享 ComposeMessage 冲突入口改为应用内异步对话框。显示目标、后果、取消与明确替换，默认安全焦点，Esc/关闭视为取消。保留原权限检查，同内容无冲突只聚焦。确认返回后重验账号、目标可写与快照是否仍有效，原上传完成不得污染新草稿。远程访问六个复制入口与导出命令共用异步写入结果，拒绝或缺失给出能选中的原值，切换或连续操作不回写旧结果。桌面聊天邮箱单独拦截，通过专用 openMail 宿主操作，仅允许验证后的收件人和安全主题/正文，拒绝控制字符、额外头和危险协议。用操作系统参数化 API 获取实际启动结果，无邮件处理器可复制地址，绝不发送。通用 openExternal 和 HTML 沙箱仍只允许 http(s)。
2. 卡片、预览及视频共用一个下载动作。在桌面用受保护资源路径调用 attachmentSave，Rust 核验 capability + 登录、限定当前 IM 的 conversations/{id}/attachments 或 images/{id}（两类均带资源 ID），复用 im_proxy_request 向冻结的当前 IM 发起 GET，不接受任意 URL/目标路径、不跨源重定向。正文流写入系统下载目录同卷临时文件，完整、校验长度、刷盘、复核会话后无覆盖提交。重名后缀、拒绝路径/设备名等危险文件名。交互分为下载中（可取消）、提交与成功或失败。通过显式操作 ID 取消，提交开始后不可假报取消，半成品清理；已完成的结果不被迟到取消覆盖。成功返回实际文件名、位置及本地不透明凭据。attachmentAction 只接受此凭据与打开/定位，重验会话、文件身份和普通文件，禁止链接、替换和可执行文件直接打开，保持系统安全标记/限制。失败显示可操作的原因与重试，旧客户端不显示虚假成功。普通浏览器保留受保护 Blob 和系统另存语义。失权、退出、切换服务或账号时终止或丢弃旧操作。
3. 从 Finder 及可用的 Windows 资源管理器以系统快捷键向两个输入框粘贴真实 PDF、文档、截图及文字。先查系统输入是否到达网页。若确证缺口，优先修复现有 paste 事件内的取值；如需新增系统剪贴板读取权限，先补设计与审查。无需向所有页面开放读取文件路径的桥。
4. 将按影响核对接入已有审查和 PR 检查。覆盖拖放、文件粘贴/选择/保存、剪贴板、系统确认、外链与协议、快捷键/右键、视频/全屏、通知/托盘。结合变更和显式声明，匹配实际受影响能力。逐项分别列 macOS WKWebView / Windows WebView2、受审版本、系统输入、最终结果与证据位置，缺口写原因，拒绝遗漏或把网页、mock、内核或构建声明为原生通过。缺口保持可见，遵从用户允许明确缺口交付的要求。检查规则有正反例，兼顾无关变更。避免把非同一提交的历史验证移植到新版本。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 应用确认、复制拒绝与原生浏览器下载回归 |
| Desktop (macOS) | native-sync | WKWebView 实际聊天、文件系统与系统剪贴板 |
| Desktop (Windows) | native-sync | 同一宿主接口、CI Windows 测试与候选包，资源管理器交互按实际可用性记录缺口 |
| iOS | platform-exempt | 原生 Swift 不消费桌面协议或本次网页入口，无共享 IM 语义变化 |
| Node (macOS / Windows / Linux) | platform-exempt | 节点不参与下载或剪贴板，无工具或服务协议改变 |

## 契约层增量 (delta-spec)

见 specs/im/desktop-client.md。草稿、复制、粘贴恢复原有意图，上传策略不变。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 集成与实机 | 操作是否可达并以真实系统结果反馈，权限、取消与失败是否正确，验收能否发现原生缺证 | change-code-review、product-journey-review、frontend-experience-review，实施后 | 独立核对最终差异、定向测试、隔离 Mac 原生客户端与 IM、系统文件和剪贴板结果，逐平台标注观察和限制 |

**关键旅程录屏**：macOS 1280×840 原生客户端，记录文件粘贴及下载成功、失败或恢复，尽量同一步骤前后对照。仅用本地测试身份。按委托，无交互环境的端明确缺口，不宣称产品通过。

## 风险与回退

旧宿主不具备新路由需明确升级，错误时不得再次自动下载。下载接口限定当前团队及账号，来源聊天失权时清除对应任务与操作入口，控制资源用量，禁止覆盖已有文件。可回退本单宿主与前端，无数据迁移。

## 一次性部署迁移

无。

## Runbook for Reviewer

开发机隔离 Node 24、Rust 与 Finder 可用，Windows CI 有编译与安装环境，当前无已授权的 Windows GUI 机器。不得访问生产账号，禁发真实邮件。受审版本和隔离路径于实施后交接。用真实双人合成会话测试文件，不依赖外部模型。PA 卡片用受控测试数据，操作从产品入口发起。

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM | kill -TERM $IM_PID | node apps/desktop/tests/identity-im-fixture.mjs "$TEMP_ROOT"（保持 stdin，或复用交接的同入口双人 fixture） | 输出的回环地址，测试用户可登录 |
| Desktop | "$BIN" --isolated-root "$ISO" --stop，Solo 使用独立 "$SOLO" | 同版 .app 的 BIN 带 --isolated-root "$ISO" --im-origin "$IM_URL"；Solo 只带 --isolated-root "$SOLO" | 原生主窗口加载、核对 seed-current 和 source_commit，调试二进制仅用于诊断 |

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 草稿、复制和邮箱 UI | 无 | A | chat-workspace-page、消息邮箱组件、remote-access、相关测试 | [reviewer] 取消保留、确认只填草稿，拒绝可手动复制，邮箱失败可恢复（组件）。[worker] 异步竞争和三态测试 |
| M2 | 桌面下载与受限系统调用 | 无 | A | Rust 宿主、desktop-http、生成器、desktop-api、附件 UI | [reviewer] 三入口后台下载、不阻塞聊天，读取真实结果并定位，打不开给反馈。[worker] 断流、重名、写入、取消、权限与邮箱限制测试 |
| M3 | 原生验收门禁 | 无 | A | 脚本、测试、审查文档与 CI | [reviewer] 能区分网页和原生证据及缺口。[worker] 影响判定与缺失证据负例 |
| M4 | 系统粘贴与整体验收 | M1、M2 | B | 共享输入器、隔离真实客户端及回归 | [reviewer] 真实复制文件可正确粘贴发送，纯文本截图不重复。[worker] 核对邮箱联调、实际输入及只读行为，按平台保留证据与缺口 |

## 桌面接口与验收细节

- M2 独占 desktop-http 及生成文件、desktop-api 和 Rust，向 M1 提供 openDesktopMail(url: string): Promise<void>。M1 为已有 Markdown system 邮箱及交互卡片对应链接接入该方法，保留普通用户消息当前过滤、浏览器行为与 HTML 附件沙箱限制。M4 验证真实组合。无默认邮件应用时显示可选地址和复制。
- 保存协议以 desktopRequest + authFetch POST 实现，attachmentSave 接收 request_id、path、file_name，成功返回 download_id、file_name、path、can_open。attachmentCancel 接收 request_id，attachmentAction 接收 download_id、action（open 或 reveal）。三者校验 capability。前端提交当前 context_epoch，宿主在异步操作前冻结 runtime origin、storage key、epoch 及 sessions.by_origin 中的 user_id。抽出 authenticate_caller 的固定 origin/key 版本并让 VerifiedAuthIdentity 保留实际 user_id，以相同快照核实 bearer、当前登录用户并复核 epoch。只向冻结 origin 发送该 bearer，调用 lan::check、im_proxy_request 与相同 im_client，绝不重抓目的地址；监听切换并在提交时持锁复核相同身份和 epoch。保存只交给原路径 GET，不信任客户端绝对地址或预览缓存；IM 继续核对成员。接收 HTTP 200 的完整响应流，有长度则核对，无长度按正常分块终止判断，读取错误、提前中断均不提交，拒绝部分响应。无长度的上游若把已截断内容作为完整成功正文返回，无法仅靠传输层识别这一点。未受保护的外部预览沿用浏览器策略，不报本地成功。取消、会话失效、提交在宿主裁定，取消信号与提交互斥，只有确认取消才报告取消，若提交已经开始显示最终结果。文件只在同目录唯一创建，成功结果留在原附件的操作区。
- macOS 对临时文件写 com.apple.quarantine，Windows 用 Zone.Identifier 的 Internet 区标记。缺少安全标记或不在明确安全扩展名集合时仅允许定位，操作时重验。macOS 检查参数化 /usr/bin/open 的退出状态；Windows 用 ShellExecuteW 检查返回值（定位用 explorer /select 参数），不拼接 shell 命令。承诺系统接受请求，不宣称用户看见外部窗口。系统调用失败时可重试或复制。
- M3 在现有 ci.yml 的 tooling PR 检查调用 Python 入口，读取本次 unit review.md 的原生验收表。按 diff 增删行与高置信路径识别候选项，并合并显式申报，人工审查核对漏报、非适用理由及原始证据。持久回归随仓提供 macOS 脚本，要求操作者选定隔离应用窗口、临时样本和目标输入框，驱动 Finder 系统复制和 Cmd+V 或对真实 IM 已收附件与原件做自动校验；人员确认单次落到正确区域及执行发送。Windows 用配套步骤与同一文件结果校验，缺实测列明原因。
- M4 候选产品入口用 pnpm build、npm --prefix src/IM/frontend run build、cargo build --locked --manifest-path apps/desktop/Cargo.toml 后，使用 scripts/package-macos-desktop.py --version 2.10.1 --source-commit "$(git rev-parse HEAD)" --skip-dmg 生成本地种子，按该脚本 build_info_plist 和 .app 组装步骤复制本轮二进制、图标与资源并本地 ad hoc 签名，不安装。交接可执行的 $APP/Contents/MacOS/crewden-desktop 与运行目录。Remote 带 --isolated-root "$ISO" --im-origin "$IM_URL"；单独 Solo 不传 origin，不预设默认 IM，使用独立 --isolated-root "$SOLO" 和空闲端口，仅在已隔离且获授权的私网中通过所有者远程访问页临时开启 LAN，检查 active_share_origin 后生成配对码和链接、CLI 命令、唤醒链接和测试邀请并逐一粘贴核对；关闭邀请、关闭 LAN、核对仅监听回环后停止并删除临时数据。当前开发机未确认网络隔离，禁止对真实局域网开放监听或启用公网，以上六项以组件和受控数据验证并明确记录原生缺口。独立验收 Solo 导出命令复制。均以同一 binary 和对应 --isolated-root --stop 停止。
- 复用本次隔离 app.mjs（交接路径 $T），createServer 使用临时 DB、端口 0 和临时附件目录。经 auth/setup、company/invites、auth/register 创建两名测试用户，创建 direct 并发送文字根消息，可用话题。使用受控服务消息 fixture 补充 PA/交互卡片、只读视图与可下载文件，原生客户端点击操作。失败源可用无写入目录或阻断响应，定向测试补齐竞态；Mac 已从 Finder 复制真实 PDF 和 DOCX 分别送达主区和话题。Windows 若无交互会话，按委托记录逐项缺口。

实施交接候选包组装脚本与目录，入口 python "$T/bundle.py" candidate 读取上述种子并复制本次原生宿主，随后 codesign --verify --deep，核对 manifest 中的提交。该流程已在未改版 390694678 实际生成并验证签名。


## PR #795 下载体验修订（M2、M4）

- 用户明确要求后台下载和弱提醒，直接在现有 IM 上验证。下载按钮原位转为进行中状态，可取消；同一文件在多个入口共享进行中状态，其他文件独立。传输期间不额外弹窗，不铺遮罩，不占输入区，不抢键盘焦点。
- 下载由当前登录上下文持有，按受保护资源路径关联，消息滚出、关闭预览或视频、切换聊天均不取消。失去该聊天权限、退出、换账号或服务时清除对应任务，丢弃迟到结果。沿用宿主提交和取消裁定，不增加系统权限或承诺退出程序后继续下载。
- 用户再次修订（替代 R5 的全局限时提示）。完全移除全局下载浮层。成功状态属于原附件，原位显示已下载，提供打开本地文件、在访达或文件资源管理器显示。实际文件名（含重名后缀）和路径可就地查看。保留可预览文件的预览能力。预览和视频在各自已有操作区使用同一结果，不另开面板。提示与错误不跨聊天，失败可原位重试，取消恢复下载。不同文件独立。
- 用户确认跨重启保留，取消原 30 分钟和 64 项限制。宿主用客户端私有目录下按团队 storage key、用户及资源路径分区的记录，保存实际文件名及系统文件身份。仅按当前下载目录与合法文件名还原，打开前复核文件身份，文件移走、删除、同名替换时恢复可下载，不删除用户文件。不信任前端传来的本机路径。继续沿用可执行限制，不增加确认步骤。原先未记录的文件无法可靠关联，不扫描磁盘。
- attachmentStatus 通过已有桌面类型契约批量查询当前挂载附件，受保护资源路径对应已保存结果或传输字节数和可选总量。挂载、切回窗口时核对本地状态，有下载时按需更新进度。旧登录或旧请求迟到的结果不覆盖新任务。写入不完整不报成功。
- 卡片未下载时点击可预览文件进入预览，其他开始下载。进行中原位显示实际进度、可取消，总量未知只显示已传输量和动态状态。完成后主点击打开安全文件，右侧定位，右键可打开、预览（如支持）、定位、重新下载。失败原位重试。预览和原视频保持已有预览和播放能力。
- M4 在原生桌面延迟传输，边下载边发送、切聊天、输入，核对不遮挡、不抢焦点、无跨聊天提醒。预览保持打开与提前关闭两分支。返回卡片操作、重启后打开与定位、文件移走及账号隔离，验证断流、写入失败和取消。录屏和持久回归，按原约定独立审查及记录真实平台缺口。
- attachmentStatus 在当前团队及账号目录按资源摘要读取记录，返回已保存的 download_id、file_name、path、can_open。download_id 含资源摘要和每次保存的随机标识，attachmentAction 用摘要在同一分区查记录并匹配完整标识。记录含合法文件名和持久身份（macOS 设备及 inode，Windows 卷及文件 ID），重启不依赖打开的句柄。已落盘但写记录失败的文件仍给出实际位置及本次运行的打开操作，原位说明重启后可能需去下载目录查找，不自动重下。
