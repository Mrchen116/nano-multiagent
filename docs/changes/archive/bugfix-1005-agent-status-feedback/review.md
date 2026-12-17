# bugfix-1005：聊天与助手设置反馈审查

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
