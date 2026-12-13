# bugfix-969 · 首次创建助手的能力目录冷启动审查

## 范围与版本

- 要求和根因见 [fix.md](fix.md)。独立审查者 review969 使用 change-code-review 和 product-journey-review。首轮 6fa854105 发现 iOS 时限问题，复审覆盖 c323ab22b 及最终契约措辞。
- executed_base: b63a7d612ae7b696d7af9ddbd549f0b8f0351c13
- validated_at: c323ab22ba20a1154773fdded0ab21fe96795a67
- effective_base: b63a7d612ae7b696d7af9ddbd549f0b8f0351c13
- effective_through: c323ab22ba20a1154773fdded0ab21fe96795a67
- 结论为 Approved。受审后只归并已复核的 Scenario、补充交付记录及归档。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 真实用户可见性和恢复 | product-journey-review · review969 · full | pass | 独立查看 6fa854105 与基线事件和录屏。相同慢读从两次 504 变为一次 201。无进展时 504 保留名称与重试，解除后 201，一个绑定。自然两版均成功。 |
| 权限、执行隔离、并发、回收 | change-code-review · review969 · full | pass | 当前连接、所有者、失效代次与单次重新加入仍受限，观察临时进程清理。配置保存仍检查真实候选，已有任务保护未变。核对 136 项后端与 51 项 Web 记录。 |
| iOS 创建期限 | change-code-review、product-journey-review · review969 · closure | pass | 独立查看两次 XCResult、回环事件和截图。使用同一 31 秒延迟，从客户端先断开变为 39.566 秒一次成功，草稿可编辑。普通助手核对调用代码。 |
| 服务端与客户端契约 | change-code-review · review969 · corrected-delta | aligned | 已核对代管读取节点级目录、现有助手自身目录和保存校验的不同界限，创建 POST 独立于试答，既有错误和权限不变。 |

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/Web | retained | src/IM/frontend/src/features/settings/agents/cli-main-runtime.test.tsx | 原创建入口使用相同的请求和回执，未增加字段或改变引擎选择，连同 onboarding-page.test.tsx 复测草稿与重试，真实 Web 对照确认一次进入私聊。 |
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | AgentModels.swift 只新增两个创建入口共用的等待时限，已有助手目录和保存流程不变。复审已核对边界，补跑编辑、草稿、失败禁存和恢复等 49 项均通过。 |

## Findings 与关闭

- P1 原生 POST 比服务端直接成功路径先结束，已由 c323ab22b 按创建请求单独调整，独立复核原有 CrewdenParityUITests/testCreateAssistantAndEditFirstDraft 与回环响应确认关闭。截图中的连接重试不作为在线收发通过依据。无其他存活问题。
- change-merge 交付核查 origin/develop 未前移。另以 git merge-tree 核对未合入的 #721 52af1e27d，需在 node-rpc.ts 同时保留独立试答、写入与节点目录时限，在 AgentCreateView.swift 保留验证票据及创建 POST 期限。规格顶部按实际归并顺序更新，正文均保留。未修改该分支或临时候选。

## 流程收口

- 暂存的 Web 前后对照、停滞恢复、iOS 截图及脱敏事件见本地 969 工作树 .tmp/969/evidence/README.md。实测为编译后的 Web、IM 和真实 Node/DSH、iOS 模拟器，未重跑正式安装包、真机、Windows 或真实模型回复。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对由独立审查覆盖，归并 gateway/agent-capabilities。iOS 复审保留首轮未变的 Web 和后端结论。
- 8 个隔离现场均正常停机，专用模拟器和临时运行数据已清理。保留工作树与本地证据，交付仅至 Draft PR 和适用 CI。
