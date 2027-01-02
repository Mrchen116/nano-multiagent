# 从 Crewden 的失败现场选择保护方法

以下是历史样例。先核对当前分支，不把历史缺陷当成当前诊断。

## 一、字段存在与字段正确需要不同的证据

在 `ff9ecef09`，联系人接口已返回健康状态。设置列表通过查询函数使用 `publicAgentsFromContacts`，宽屏侧栏在查询的 `select` 中调用它。该映射保留电脑状态、丢掉 Agent 健康状态。下游使用的类型继承了可选标记，编译通过。People 直接消费两个字段，所以同一 Agent 呈现不同颜色。参见 [Web 三态契约](../../../../docs/specs/im/web-chat-ux.md)与[状态判断](../../../../packages/product-contracts/src/agent-health.ts)。

**约束**。对于同一份可见的 Agent 信息，完整列表行必须保留节点连接和运行健康两个事实。界面按既有规则决定显示。不能在转换时把“没有异常信息”扩大成“有异常也丢掉”。

**可选设计**。已有完整业务对象时直接复用。确需转换时，让消费方声明完整结果类型，映射器显式满足它。示意如下，实际空值语义以所属接口为准。

```ts
type Presence = {
  nodeStatus: NonNullable<Contact["status"]> | null
  health: NonNullable<Contact["health"]> | null
}

function fromSnapshot(c: Contact): Presence {
  return { nodeStatus: c.status ?? null, health: c.health ?? null }
}
```

`Pick` 会保留源类型的可选性。仅给可选字段设置更严格的赋值规则，仍允许整个字段缺席。完整快照可以在边界统一空态。局部更新中，缺字段可能要求保留旧值，显式空值才允许清空。把两者送入同一个填空函数会引入新错。

| 有意引入的变化或对照 | 应当发生什么 | 证明什么 |
| --- | --- | --- |
| 映射漏掉 health，或赋 undefined | 在启用严格空值检查的消费者契约处编译失败 | 必须交代这个字段 |
| 映射固定返回 null | 编译可以通过，在线异常场景失败 | 测试保护的是传值语义 |
| 同一 Agent 在线异常，随后健康，最后离线且仍有异常记录 | 两个实际视图都依次显示黄、绿、灰，无需手动刷新 | 规则、映射及刷新路径共同生效 |
| 仅更新连接状态的补丁没有 health | 保留既有健康信息 | 合法省略仍然成立 |

使用实际列表和侧栏，从联系人 HTTP 响应改变输入。不要直接给头像传状态，也不要用生产状态函数生成期望值。分别确认轮询和事件的证据边界。若只有手动刷新才恢复，再定位不同查询键、失效和监听路径。受控响应不能证明服务端真的发过事件。

## 二、让持有上下文的入口负责补全

[bugfix-831](../../../../docs/changes/archive/bugfix-831-pa-recipient-session/fix.md) 中，PA 使用联系人地址寻找会话时独立拼装请求，漏了当前执行绑定的会话身份。测试若预先给出会话 ID 就绕过了缺陷。

- 从调用者真实持有的联系人地址出发，检查目标私聊、发送身份和回执。已有会话 ID 是另一个合法分支。
- 让掌握执行绑定的已有查询入口补齐身份，发送、回执都走它。不要让每个调用者自行提供敏感身份，也不要放松服务端资格检查。
- 在隔离测试中重新走旧的独立构造路径，确认定位到缺失的身份或错误的交付结果。验证无权访问的对象仍然被拒绝。仅在确有多条绕行路径时增加结构检查。

## 三、把时间顺序写进反例

[bugfix-687](../../../../docs/changes/archive/bugfix-687-pa-observation-wakeup/fix.md) 的关键是候选唤醒与实际读取采用了不同的代次条件。按顺序构造旧代未完成事件、停用、重新启用、连续心跳、新代事件、暂时读取失败和重试。

要求旧代事件保留但不再唤醒，新代事件可读且失败后仍能重试。再用另一主体作隔离对照。只断言没有唤醒，会放过把全部通知都关掉的错误修复。

少量确定顺序先写行为测试。交错组合多、后果严重且可提炼状态机时，考虑属性测试或有限状态模型。参考[缓存前缀的模型与回放](../../verify-context-cache-prefix/SKILL.md)，说明哪些生产行为未建模，再把反例翻译为真实调用顺序。模型通过只覆盖建模的假设和界限。

## 核对 CI 接线

从仓库根目录按变更范围选择命令。先看[工作流](../../../../.github/workflows/ci.yml)和[路径分流](../../../../scripts/ci_change_scope.py)，不要假设根目录类型检查已经覆盖独立的 Web 工程。

```sh
python3 scripts/ci_change_scope.py --changed-files src/IM/frontend/src/features/settings/agents/public-agents.ts
python3 scripts/ci_change_scope.py --changed-files packages/product-contracts/src/agent-health.ts
```

分别查看两次的任务选择。按 CI 安装依赖并构建共享契约后，可在 Web 工程核查类型和目标测试收集情况。

```sh
cd src/IM/frontend
npx tsc -b
npx vitest run src/features/settings/agents/agents-list-page.test.tsx src/features/settings/agents/agents-rail-desktop.test.tsx
```

路径和测试名随分支变化，核对实际收集的用例内容。仓库根目录的 `pnpm inventory:contracts` 适合核对已有协议与边界规则，其[入口](../../../../scripts/contract-inventory/index.ts)列出实际检查项。只有出现预期失败、退出码有效且对应改动会触发该任务时，才能说 CI 有能力拦住这个反例。
