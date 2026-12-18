# bugfix-1005：聊天与助手设置反馈审查

## 合入前桌面原生验收记录

对照 #795 后的候选版本 `75e760bef` 和目标 `24a3ac387`。本单增加聊天失败详情的「复制错误」。共享 Web 已验证原文完整复制和内网回退，iOS 有独立模拟器记录。上述证据仅覆盖对应客户端。桌面端缺口如下。

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 剪贴板 | macOS WKWebView | 缺口 | 75e760bef | — | — | 本单此前在 Chromium 验证，未在 macOS 桌面产品里从错误详情复制后到独立应用粘贴比对或核对拒绝反馈。 |
| 剪贴板 | Windows WebView2 | 缺口 | 75e760bef | — | — | 当前环境无 Windows 交互会话，未验证桌面产品复制错误详情、跨应用粘贴及拒绝反馈。 |

## 12 月 18 日独立审查 · 用户主动重启通知

- validated_at 为 `626c68e71`。Gate 4 增量自 `86ba477ca` 的既有证据起，在合入 #796 的 `c43042bb7` 上核实新增实现，结论 Approved，0 个未关闭问题。以下记录替代旧轮次有关模型提示和空闲通知的说明。
- change-merge 检查覆盖 `9ec08526f..6e7832acf`。#796 的贴纸和本单消息列表错误详情权限在 messaging.ts 同处变动。保留贴纸字段与列表公开摘要，重新生成原生合同校验资源。独立审查者复核该交集。后续 #793 仅变更桌面拖放事件接管和相关文档，未改变模型输入、聊天投影或重启路径。合入后的 `5e8750ce5` 与受审版仅此差异，保留前述证据。effective_base 为 `6e7832acf`，effective_through 为 `5e8750ce5`。

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 主动重启与意外中断 | change-code-review，独立 gate4 增量 | pass | 用户手动重启随本次输入，意外中断和验证路径不变。空闲记录不占唤醒队列，不修改下一次输入的权限和来源。 |
| 上下文丢失 | agent-context-review，独立 gate4 增量 | pass | 亲读四组 ACP 进程协议输入。工作中和空闲后分别恢复或重建，用户重启事实均在当前请求。重建提示独立出现，主动复盘保持非交互。CLI 使用受控子进程，未调用个人 CLI 账号。 |
| 自然唤醒和实际续做 | product-journey-review 与 agent-context-review，独立 gate4 增量 | pass | 在隔离 Web 操作后核对真实模型输入、原生轨迹、IM 历史。请求 6–8 直到正常唤醒才消费空闲通知。请求 9–15 先试答再中断，模型核实历史，只回复一次“白鹭 37”和用户主动重启事实。未虚构操作者。无 UI 差异，保留已有双端体验证据。 |
| #796 集成 | change-code-review，独立 gate4 集成 | pass | 群聊贴纸发送、处理失败、管理者原文、同事和同主人助手隔离、列表摘要及原消息重试在内存 IM 组合验证。历史和重投保留贴纸。 |
| corrected-delta | change-code-review，独立 gate4 增量 | aligned | 更新 gateway/global-agent.md 的手动重启场景，明确原上下文与重建均可见，空闲不唤醒。 |

执行者先复现通知缺失与 CLI 被动输入触发额外调用，修后定向 5 项通过。另验真实无用户消息的心跳，读取任务文件、回查历史和私聊，自动发送一次“青松产品演示时间到了”。交集 17 项通过。扩大回归 97 项中 96 项一次通过，既有模型发现用例触及 30 秒时限，未调整用例或超时，单独复跑所在文件 4 项全部通过。IM、Node、PA、CLI、DSH 及 Web 构建通过。审查后关闭隔离服务和代理，核实端口关闭并清理配置、请求样本和运行库。

## 12 月 18 日独立审查 · 测试模型与重启助手

- validated_at: `c0e3203ef`，effective_base 为 `9ec08526f`，effective_through 为 `c0e3203ef`。Gate 4 增量审查自 `28b1b56d1` 起，整体结论 Approved。
- change-merge 核对远端 develop 未推进，已包含 #794。重启根据实际中断终态提交独立系统输入，聊天等待及原有错误详情权限不变。创建、修改执行配置和 PA 管理工具仍执行原有验证。新设置入口不复用旧重连动作。无数据迁移。
- R4-C1 · confirmed · 更新时拒绝丢失具体原因。Author Resolution · accepted。原设置门禁抢先返回纯文本，导致重启的结构化分支不可达。共用门禁改为返回 node_updating，删除重复分支。两个入口 HTTP 断言修前失败、修后通过，涉及三个套件 42 项通过。独立复审确认关闭。

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 重启及权限隔离 | change-code-review，独立 gate4 增量与定向复验 | pass | 已保存配置、启停、持有主会话和中断来源核对。空闲无模型输入，独立工作受保护。R4-C1 closed。 |
| 续做目标 | agent-context-review，独立 gate4 增量 | pass | 对照原生事件与上游请求 51–53、54–59、62–68。主动复盘第 5 轮、心跳第 4 轮、收件箱第 10 轮均因重启中断，各收到一次系统续做输入。无新增授权。外部 CLI 会话丢失、重建及保护边界使用受控驱动。 |
| 设置和管理 | frontend-experience-review，独立 gate4 增量 | pass | 桌面和 390px，个人助手与 Global，取消不提交，独立复验更新中两个入口。原生模拟器管理菜单、确认、结果、已保存模型测试有截图与 XCTest 记录。 |
| 真实工作 | product-journey-review，独立 gate4 增量 | pass | 独立检查模型请求、轨迹、录屏和投递。请求 64 仅最小试答，重启才取消 63。复盘静默，提醒查重后仅发送一次，普通聊天也只回复一次。 |
| corrected-delta | change-code-review，独立 gate4 增量 | aligned | 核对两份增量。助手详情保留启停，模型测试与主会话重启独立，主动任务不依赖用户消息。 |

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/iOS | retained | src/IM/ios/Tests/AssistantCreationRecoveryTests.swift | 设置页的独立试答复用底层验证，创建页仍传入创建意图及确认回调，保留创建前验证、原操作恢复、草稿和模型选择。该套件已在本次原生模拟器测试通过。 |

### 执行者验证及边界

- 修前主动复盘可能回复旧消息。补入原执行的触发来源和静默约束，只有收件箱触发才附本轮实际读过的可选引用。复验主动复盘检查收件箱和任务后静默结束。心跳在最后一条用户指令仍为“蓝鲸 42”时恢复当前提醒，读取心跳文件、检索历史、仅发送一次“青松档案整理时间到了”。另一助手读完聊天后独立试答，重启后仅回“紫杉 58”一次。未重发用户输入。
- 对照实验中，超时订单及激活巡检样例虽读了心跳文件，模型自行返回 HEARTBEAT_OK，未按预期发预警。未重启的激活检查也发生过这种情况。续做提交和模型是否完成目标分开判断，不能承诺任务必然完成或外部作用恰好一次。
- 隔离 IM、真实节点及模拟器操作基于 `3bd3a9077` 对应实现，试答使用受控上游，续做请求交由测试环境模型实际处理。受控 401 说明登录或密钥无效。另测管理停用取消、确认停用和重新启用。新增 `c0e3203ef` 仅调整门禁和增量说明，HTTP 及界面 409 定向补验，无需重跑模型。
- Web 六份测试 159 项及类型检查通过。iOS XCTest 448 项中 1 项需真机跳过、零失败，Swift Testing 105 项通过，单独模拟器旅程通过。后端首轮并行 2 项失败，单跑原套件 5 项通过，最终 12 套件串行 105 项通过。构建、类型、客户端生成、契约清单、iOS runtime 和架构边界 16 项通过。未使用个人 CLI 账号，未做 Windows 安装或生产部署。
- 独立观察后停止临时服务，核实三个监听端口关闭，清理专用模拟器、网关配置、请求样本及运行库。保留本轮脱离仓库的旅程录屏。下文为原 PR 审查历史，设置入口及续做约定以本次为准。

## 12 月 18 日按纠正后的 #4 复审

- validated_at: `65232cdcb`
- executed_base 与 effective_base 为 `9ec08526f`，effective_through 为 `65232cdcb`。相对已评审 PR 版本 `ee65703c4`，#4 以管理者按需查看本条失败原文为准，撤销先前的分类及配套说明。历史 #4 结论不再适用。
- change-merge 集成检查覆盖 #794 合入的等待状态与终态、用户事件、同一人名下多个助手、列表和详细消息的区别。采用 develop 的校验资源并通过生成一致性检查。无需要回填的历史数据。
- 独立 gate4 对 `63d1f7c33` 的判定为 Blocked (Inconclusive)，含 R3-C1 要求修改和待补验的原生旅程。

### R3-C1 · CRITICAL · confirmed

审查者在双助手会话复现同一 owner_id 的运行身份可从历史和会话列表取得其他助手的完整错误且标为可重试。回流通知和实际 agent_management 查询没有此问题，personal_sources 的列表仍受影响。

Author Resolution · accepted。先复现失败，再用现有 isReservedUsername 排除运行身份。历史和重试共用人类管理权限，列表统一仅提供分类和公共状态，原文只通过管理者的详细消息传递。新增同主人协作助手读取与重试、个人助手来源、管理者预览回归。

### 执行者验证

- 原页面需先进入更多，347 字符样本在 240 字符处截断，丢失末行。修后验证同样本的完整显示、换行和复制、刷新。额外禁用浏览器 Clipboard API 模拟内网 HTTP，首次回退复制少了末尾换行，修复后读回 347 字符一致。真实隔离 Node 和 IM 经受控错误上游得到运行时返回的完整 469 字符错误，分类为 execution_failed，无换小模型建议。
- 真实个人助手私聊调用 agent_management，核对实际后续模型请求和回复。跨 Agent 权限和 personal_sources 另用真实服务代码及内存库测试，没有以该查询代替其他路径。
- 后端和契约 8 文件 56 项通过，权限修正后定向 5 文件 42 项通过。前端 4 文件 75 项、普通 HTTP 复制调整后组件 6 项通过。以上范围有交集。pnpm build、typecheck、check:client-contracts 和前端生产构建通过，权限修正后再跑 IM 构建及类型检查。
- 隔离 iOS 模拟器 XCTest 448 项中 447 项通过，1 项文件保护需真机，Swift Testing 104 项通过。首次自动点击未打开面板，后续按可见按钮位置点击。调整触控区域和文字颜色后，最终原生 XCTest 在真实 IM 聊天打开详情、滚动至末行、复制和关闭，重试仍可操作。1,756 字符的输入和两次读取的剪贴板逐字节一致。原生旅程使用临时 UI 测试，未将端口和账号写入仓库。
- 证据位于仓外 details 目录，before.mp4、final.mp4、mobile.mp4、journey3.log、ios-*.png 及逐项测试日志。未验证真机、Windows 安装包或生产服务。

### 最终独立判断

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| R3-C1 | change-code-review + agent-context-review，gate4 定向复验 | pass | closed。独立双助手夹具核实协作者历史和列表无原文，重试 403。人类管理者聊天保留原文、列表只给摘要。核对 personal_sources 及真实 agent_management 后续请求。 |
| #4 Web 与 Desktop 共用 UI | frontend-experience-review + product-journey-review，gate4 增量与定向复验 | pass | 真实节点和受控回执，桌面、390 和 320 像素，滚动、复制、刷新、Escape 恢复焦点。最终 IM 独立浏览器对照 347 字符。 |
| #4 iOS | 同上，gate4 定向复验 | pass | 复核 journey3.xcresult、点击和滚动记录、五张原生画面、两份剪贴板均与 1761 字节输入一致。 |
| #5 / #9 | change-code-review，gate4 增量 | retained | 前轮 a665ef005 已验更新和模型设置，相关逻辑未更改。复核 #794 合入的等待终态，真实失败后及刷新不再等待。 |
| corrected-delta | change-code-review，gate4 定向复验 | aligned | 检查归并预览，五份增量覆盖六项要求，保留新等待契约并删除原内存分类。 |

### CI 测试增量

4db28b4ac 在远端后端第 2 组的工具前缀一致性断言失败。使用真实请求夹具，在第 2 个请求的第 63789 字节处切开 UTF-8 字符，复现旧接收端逐块字符串转换导致的内容损坏。cedfe5f66 通过流式解码修复，保留首五次工具次序、数量及逐项序列化字节比较，system 与重新启用检查不变。相同切点复验九次请求均与完整解码相同，常规两项测试通过。远端未记录数据块边界，无法确认该次失败唯一根因。

独立 gate4 复核四个切点及断言，测试增量 Approved。effective_through 更新为 cedfe5f66。产品和契约未变，保留上述结果。已停止隔离服务、核实七个端口关闭并清理模拟器、运行库及请求样本。

整体结论 Approved。无未关闭问题。无生产部署或合入操作。以下为上一轮历史记录，其中内存分类与相关工具测试已撤回，不作为本轮交付内容。

---


## 范围与版本

- 本次问题与需求见 incident.md，设计及验收见 design.md 的 M1-feedback。整体结论 Approved。
- validated_at: `a665ef005`
- executed_base 和 effective_base 为 e8c929fe7。独立全量审查 863da53a1，补丁复核 validated_at 和 effective_through 为 a665ef005。收尾 fetch 目标分支无增量。随后仅归并已审 delta 与归档。
- change-merge 集成检查核对临时门禁与持久投递、主配置与验证凭据、故障分类在 PA、IM 和两客户端的显示及可见性。保持消息幂等与原模型，失败不得获得绕过票据。未涉及迁移、安装器、执行循环或评测宿主装配。Node main 只改拒绝原因，离线评测无第二套反馈接线。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| #5 更新等待 | change-code-review + frontend-experience-review，独立 gate4 全量 | pass | 独立临时 IM 与浏览器复跑三轮 prepare/resume 均未展示更新提示。claim_switch 后才出现，解除后消失。node-updates.test.ts 覆盖门禁、取消重放和超时恢复。保留多电脑恢复优先级。采用实际节点更新协议事件，未执行系统安装。 |
| #4 内存不足 | product-journey-review + frontend-experience-review，独立 gate4 全量 | pass | daily 真实节点经受控上游返回 Allocation error，c_6xg9ey 的原消息保持完成且不再等待。独立打开页面并刷新，管理者见原因、操作与诊断，普通预览脱敏。用户所述永久等待未单独复现。 |
| PA 管理与脱敏 | agent-context-review，独立 gate4 全量 | pass | c_nnqfby 主人私聊。真实模型请求中依次核对 inbox、技能、agent_management 返回 degraded 和 memory_exhausted，随后 send_message 说明处理时内存不足并给建议。未披露故障模型、原始错误和内部轮次。node_management 以共享投影与测试核验，未另跑真实模型。 |
| #9 切换和重新连接 | change-code-review + product-journey-review + frontend-experience-review，独立 gate4 全量及补丁复核 | pass | 实际 Node 验证 503 保留原模型和候选，恢复后再保存成功。无票据自动验证 409 保留版本，停用重连明确拒绝。另以合成节点触发应用及重置拒绝。验证前离线以受控 HTTP 409 复验换模型、重连及草稿，无原始异常回显，未实断设备。 |
| corrected-delta | change-code-review，独立 gate4 复核 | aligned | 两份 MODIFIED 保留原场景，等待、恢复、内存分类及拒绝的新增保证与最终实现一致。 |

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 原生 AgentConfigView 已在切换拒绝和重连结果中调用 runtimeRecoveryReason，保留该入口及草稿控制。实际改动在 RuntimeVerification.swift 的原因映射和 HTTP 拒绝处理，另由 ModelServiceContractsTests 校验离线无绕过。 |

## Findings 与关闭

R1-C1 已关闭。首次独立审查复现验证请求遭遇明确离线拒绝时双端丢码。a665ef005 在 Web 和原生保留结构化码，沿用迟到检查和安全文案。独立复核确认两条路径可见离线原因、无未验证授权，未知异常仍不透传。无存活问题。

## 验证

- 修前先复现七项失败。修后定向后端和共享契约 14 文件 104 项通过，Web 4 文件 172 项通过。离线修订后两份 Web 文件 56 项通过，包含重复覆盖。架构、客户端契约与安装依赖检查 21 项通过。
- pnpm build、typecheck、check:client-contracts、inventory:contracts、check:ios-runtime、前端生产构建通过。iOS 独立模拟器 unit-test 最终 XCTest 447 项中一项仅真机适用而跳过，其余通过，Swift Testing 101 项通过。未单独操作原生 UI 或 Windows 实机。
- 证据保存在仓外，修前 before.mp4、最终 final.mp4、受控离线 offline2.mp4。更新等待为真实 IM 与合成节点，实际 Node 与模型在隔离 daily 另验。离线录制初次因合成节点久置掉线无法进入验证，换用在线实例重录一次。

## 流程收口

- 重要目标和关键设计覆盖：M1-feedback 全部闭环。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：aligned，归并至 im/gateway-relay 与 im/agents-nodes。
- 版本变化后保留依据：末次补丁只影响双端验证异常，其他共享状态及模型证据沿用。
- 测试资源回收：已停服并核对端口，清理本轮模拟器、临时凭据、数据库及模型原始请求。
- 交付范围：提交 develop 方向的评审，保留分支和 worktree。未合入或部署。

## CI 差异定位补审

- e8d96cc3f 的后端第 2 组两次报告连续 PA 请求的工具前缀不等，布尔断言未记录差异。原测试本地通过，三组独立录制的每组五次请求中，21 个工具序列均逐字节一致。另两份前缀回放 10 项通过，PA baseline TLC 检查未发现反例。这些结果无法确定首次远端差异的成因。
- 独立 gate4 对 babec14dc 和集成树 5584666d3 补审 Approved。逐次比对工具数量、名称顺序及每项序列化内容，保留 system 和关闭再启用检查。独立验证删除、增加、换序、改文案及属性顺序均被拒绝，并增加本次工具说明和实际加载 Skill 均含新分类的断言。本地补测 2 项通过。
- effective_base 更新为 dc7ae86d2，仅上游桌面拖放首文档。effective_through 更新为 5584666d3，产品源码与 a665ef005 一致，前述验收保持有效。
