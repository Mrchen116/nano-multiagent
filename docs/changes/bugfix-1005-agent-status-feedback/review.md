# bugfix-1005：聊天与助手设置反馈审查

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
