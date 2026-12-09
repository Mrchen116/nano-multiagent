# perf-832 设计审查

## Round 1

| 项目 | 记录 |
|---|---|
| Reviewer / target | 独立 design reviewer，`codex/perf-832-agent-creation@f63f3f1c1` |
| Review mode | full，首次 Gate 2 |
| Started / completed | 2026-11-30T13:02:40+09:00 / 2026-11-30T13:04:26+09:00 |
| Duration | 1 分 46 秒 |
| Verdict | Issues Found · 0 CRITICAL / 2 WARNING |

### Coverage

- **产品和性能。** 普通 Agent 创建页默认选择 Global，提交成功后创建私聊并导航。首次 PA 由引导进入确认后的专属私聊。两条路线的计时都可从按钮点击止于对应私聊的输入框可编辑，真实回复单独验证。M1 在同一 Mac、Node 和模型配置下用新实例交替测量，以每类各自的中位数判断至少 50% 的门槛。此前原型数据仅是动机。实施记录应注明各轮进入页面及点击时的自然预热状态，两端按同一操作节奏采样。入口为 `src/IM/frontend/src/features/settings/agents/agent-create-page.tsx` 和 `features/onboarding/onboarding-page.tsx`。
- **检查和权限。** `apps/node/src/configuration.ts` 的 `resolve` 掌握新建目录事实，运行时 `configuration.prepare` 经 `configuration.inspect` 将候选回送共享 inspector，设置页另由 `CapabilityRequests` 进入同一 owner。适用条件必须覆盖这条实际提交链。全新标准工作区可利用独占子进程和当前配置生成目录。已有或有疑问的目录使用完整挂载，能保留插件停用、用户补丁、候选校验和失败恢复。
- **模型能力。** 当前 `workspace-tools.ts` 注册管理工具并在挂载后解析上下文工具归属，`capabilities.ts` 的 `catalog` 将来源、启用状态、bundle 与标题交给 Node 生成默认选择。M1 的能力一致性应比较这些字段、固定工具、技能及工作流，而不只比名称。真实聊天仍从原有完整 preset 获得模型输入，设计未改其指令或工具语义。本轮评估验证方法，实测留在 M1。
- **职责与交付。** 临时进程、租约和清理应沿用 DSH integration 的 `ConfigurationInspector`；IM 的 `CatalogReads.observeModelRevision` 已有基于连接的修订失效逻辑，可直接复用。单一 milestone 涵盖共享依赖，无部署迁移或待定界面设计。剩余问题分别影响节点可用性和跨版本协议交付。

### Issues

- **R1-W1 · 空闲检查进程的预算和真实工作需分别计数。** `design.md` 第 7 行只要求空闲槽与真实请求共享进程预算。当前 `ConfigurationInspector.inspect` 以 `active` 判断是否达到默认两个进程上限，`metrics().preview_active` 返回同一计数；`apps/node/src/main.ts` 中的 `NodeUpdater.prepare` 只要看到该值大于零就拒绝准备更新。把空闲进程直接并入现有计数会令空闲 Mac 推迟升级；一个真实检查和一个空闲槽也会挤掉原本可并行的第二个定制检查。请明确真实请求能取走或让空闲槽让位，以及只有正在执行的检查构成升级忙碌。在 M1 覆盖空闲槽存在时的真实请求准入与更新就绪判断。
- **R1-W2 · 注册修订改变对端可依赖的协议。** `design.md` 第 9–10 行引入可选注册修订并规定同连接相同修订保留预热，却以没有用户字段变化为由声明 no spec delta。IM 是这个握手字段的实际消费者，旧节点省略以及连接更换都影响复用。按 `docs/specs/CONTRIBUTING.md` 的接口收录判据，给 `gateway/service-lifecycle.md` 的注册契约添加有界 delta，写明可选修订、当次连接的含义及旧帧兼容。无需把一次性进程或具体性能数字写入长期契约。

### Author resolutions

- R1-W1 accepted。设计明确真实请求优先、物理槽和更新器的业务活动分别计数、关闭回收。
- R1-W2 accepted。增加注册可选字段和旧节点兼容的 IM 协议增量。

## Round 2

| 项目 | 记录 |
|---|---|
| Reviewer / target | 同一独立 design reviewer，`codex/perf-832-agent-creation@a50267c8f` |
| Review mode | closure，两处修订对应首轮的空闲检查准入和注册协议问题 |
| Started / completed | 2026-11-30T13:05:49+09:00 / 2026-11-30T13:05:58+09:00 |
| Duration | 9 秒 |
| Verdict | Approved · 0 CRITICAL / 0 WARNING |

### 历史问题闭环

- **R1-W1 closed。** Author 已区分物理槽和真实检查活动。`design.md` 第 7 行明确进行中的预热和空闲预热占用物理槽，预算内的真实请求可取走或回收空闲槽。更新器读取的 `preview_active` 只统计真实检查；关闭会等待回收。由此可分别核对并发冷请求准入和空闲时的更新就绪判断。
- **R1-W2 closed。** Author 补入 `specs/im/agents-nodes.md`，定义可选非空 `model_revision` 在同一已注册连接的复用语义、变更与连接替换失效，以及旧节点缺字段时的首次观察行为。IM 拥有 `gateway.ts` 的注册预热与 `CatalogReads` 的目录有效性判断，在已有 IM 节点能力契约所在 area 维护该规则符合职责分工。

其余范围沿用 Round 1 的证据。两类 Mac 耗时和实际聊天仍由 M1 验证。

## Round 3

| 项目 | 记录 |
|---|---|
| Reviewer / target | 同一独立 design reviewer，`codex/perf-832-agent-creation@32a88a24d` |
| Review mode | delta，移除一次性子进程的提前启动，复核对启动目录、检查生命周期和性能验收的影响 |
| Retained from | Round 2，默认工作区的真实能力、IM 注册修订协议和 M1 验收目标均沿用已批准版本 |
| Started / completed | 2026-11-30T13:29:30+09:00 / 2026-11-30T13:29:41+09:00 |
| Duration | 11 秒 |
| Verdict | Approved · 0 CRITICAL / 0 WARNING |

### 变更与证据

实际请求到达后，`ConfigurationInspector.run` 为它创建独立 home，并以 `input.cwd` 启动官方 CLI、沿用既有 profile 和 provider 初始化。DSH 在进程启动时读取调用目录的环境，沿用这条路径能保留目录和凭据服务的启动语义。与开发基线核对，`client.ts` 无差异，inspector 的改动仅为将可信新工作区标记加入合并键并限定传给标准 profile 的 catalog 请求。R1-W1 所涉及的空闲进程不再占预算，更新器沿用现有活动判断。

默认工作区的目录挂载和同连接登记修订仍是两项提速来源。注册 delta 与 Round 2 相同，R1-W2 保持关闭。作者提供的 Mac 对照足以支持收窄设计；最终 M1 仍按普通 Agent、首次 PA 各自的点击到可输入中位数及真实回复验收。本轮未独立复测耗时。

## Round 4

| 项目 | 记录 |
|---|---|
| Reviewer / target | 同一独立 design reviewer，`codex/perf-832-agent-creation@45c38bdc3` |
| Review mode | delta，重新引入 Mac 一次性预启动，审查目录快照、启动环境、准入与回收 |
| Retained from | Round 2 的注册修订协议与 Round 3 的性能测量边界、默认能力归属及真实聊天要求 |
| Started / completed | 2026-11-30T13:35:43+09:00 / 2026-11-30T13:36:23+09:00 |
| Duration | 40 秒 |
| Verdict | Approved · 0 CRITICAL / 0 WARNING |

### 变更与证据

作者在正式交替测量中报告，无预启动的一轮普通 Agent 从 2.83 秒降至 2.12 秒，首次 PA 从 6.17 秒降至 3.30 秒。两者都未达到当轮减半。该结果支持重新考虑 Round 3 的设计。当前候选继续以自然进入页面、实际点击到可输入的两类独立中位数和真实聊天做最终判断。

原生 CLI 会在首次 RPC 之前读取调用目录的 `.env`，插件也能读取启动时的 `profileContext.cwd`。本轮设计把提前启动限定在 Node 刚分配默认目录、检查器成功确认目录为空且没有所有者或工作区扩展清单、标准 profile 的只读目录请求。领取时沿用同一份判定，只挂载随包插件并使用候选实际 provider。节点环境沿用原始启动值；有工作区内容、插件或无法确认时从实际目录冷启动。核对了创建提交和创建页目录读取两个调用方，以及 `shippedCreationCatalog`、`RuntimeClient` 的环境组装和检查子进程初始化入口。现有原生凭据测试包含真实扩展对启动目录、继承值和项目 `.env` 值的读取，实施验收可沿此回查。

R1-W1 保持关闭。真实检查可以领取或回收闲置槽，闲置期最长 120 秒，更新器只观察真实请求，取消、变更和关闭由进程 owner 收尾。R1-W2 的 IM 协议契约本轮无变更。本轮结论仅覆盖设计，当前候选的最终速度、实际回复和资源回收需要 M1 实测记录。
