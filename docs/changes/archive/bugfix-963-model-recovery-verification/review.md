# bugfix-963 模型异常、记忆提交与引擎环境审查

## 范围与版本

- 重开 Full 的 [需求](incident.md)、[设计](design.md)及 [Gate 2](design-review.md) 覆盖各引擎进程环境。独立 review（gpt-6.2-sol，high）执行代码与旅程组合审查。整体结论：Approved。
- executed_base: eb6b604733b3ab0f499423679add7fbadd268d3b
- validated_at: be7d5dd68f1d11871b14fcc4fe68fca9ea583035
- effective_base: 08ef872ab4da33b96810602489b52edb77988edc
- effective_through: ff9594a26104417478ffe3d5c60cc9588689fa83
- 首审 fb14029ab，增量 4382c3f28，最终复审 be7d5dd68。同步 #717 仅日常验收阵容、脚本与文档变化，之后归档。原有结论在未改变的范围保留，重开后环境与 Git 路径重新验证。

### 首次交付的 Bugfix lite 版本

- 依据 [复现、根因及 M1-fix](incident.md)，检查 DSH 启动环境、原生 CLI 恢复、普通失败终态和 Dreaming 重连。
- executed_base 82e6050000ccfac31a521da4370087f7a7a1e811，首轮 296d06db928127c5c8668d1b6b4919de02e120ee。
- validated_at: 7b9d222cfc32fdd3113d6f22e0d2179fece35d5f
- effective_base 82e605000，effective_through bd60c35ef。收尾重新读取 origin/develop，无基线增量。PR 后补验见下，产品代码未变。
- 整体结论：Approved。独立审查者 review（gpt-6.2-sol，high），主 Agent 归集。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 普通错误有界结束，连接故障仍保留父子轮次 | change-code-review，review，full + patch | pass | model-connection-retry.test.ts，原版延迟 502 复现。终版同样每次延迟 575 ms，缺结束标志与普通 502 均一次重试、两次请求、按输入读到 error。原 CI 的精确时间线未知。 |
| Dreaming 写一次、恢复与取消可结算 | change-code-review，review，full + patch | pass | final-recovery.log 6 项通过。真实 DSH 与 Bash，回环模型桩。工具成功，重试仍在 1/2，文件内容和 Git 提交唯一，取消和普通失败均有终态。 |
| 原生 CLI 的宿主配置和 DSH 工具隔离 | change-code-review，review，closure | pass | reviewer-closure.log 三种输入独立验证。原生 CLI 测试 final-cli.log 9 项通过，工具拿不到恢复变量或残缺配置。 |
| 既有调用方与契约 | change-code-review，review，增量集成核对 | no spec delta | Node 通过 RuntimeClient 启动，CLI 经 nativeCliEnvironment 恢复，DSH 仍负责重试。没有修改 RPC、提示、工具定义、记忆策略、权限或客户端消费。依赖契约 16 项通过。 |
| CLI 空闲休眠后会话丢失恢复 | change-code-review，review，PR patch | pass | 121ef979d..bd60c35ef，独立增加 160 ms 进程回收查询延迟，2/2 通过。见 hibernate-reviewer.log，原始失败和对照见 incident.md。 |
| 真实节点刷新、主引擎和委派是否一致 | product-journey-review，review，独立实测与回执核对 | pass | 编译版 local-admin refresh-workers 两组各 7 个进程，见 env-review-entry.log、env-patch-entry.log。实际 DSH 委派 Claude、ACP 主会话、Antigravity 驱动及四类签名由受控可执行文件验证，见 env-patch-tests.log。 |
| 配置来源、内置 Git 和签名隔离 | change-code-review，review，full + patch | pass | 仅增改项进入恢复数据。内置 Git 临时修复限定锁定版问题，真实 Bash 与 Git 重试记录 env-git-recovery.log。签名临时工作区、登录、无工具与拒绝路径保留。 |
| 失败诊断与大小写覆盖 | change-code-review + product-journey-review，review，closure | pass | env-review-final-private-path.log 双失败不泄露；env-review-patch-win-case.log 为 Windows 语义模拟。原生批处理与 DSH 验证随 Windows CI 运行。 |
| 最终 Gateway 规范 | change-code-review，review，corrected-delta | aligned | 环境、内置例外与签名三场景归并到 agent-capabilities.md，原有模型、权限、密文及重试条款保留。 |

## 集成检查

D #744 已在基线。免密回环的占位凭据继续供内置请求使用，委派时恢复用户同名值，model-setup 用例通过。E #745 的逐场景平台门禁通过。#747（160c730a1）改变创建时的内置模型选择，不改外部引擎配置。#748（d33efb13b）在相同 RuntimeClient 上按编辑差量验证模型，内置模型探测仍保持独立。对两者进行合成树检查，前者无同改文件，后者仅 Gateway 文档顶部对齐标记有冲突，实际合入时应保留两组场景并以最后归并单元标记。未把其他 Draft 合进本分支或运行其组合版本。

## Findings 与关闭

R1（medium，CONFIRMED），首轮 Changes Requested。296d06db9 的 client.ts 在保存原生环境后删除索引组。启动器提供完整组时，外部 CLI 丢失其 Git 配置。若节点仅覆盖计数，CLI 只恢复计数也会触发 128。见 reviewer-git-boundary.log 和 reviewer-git-layering.log。

7b9d222cf 在计算恢复数据前成组覆盖，使用工具环境会剔除的恢复变量。独立复验完整宿主组、节点局部覆盖、只有节点提供配置三种情形，前两种原生 CLI 恢复完整组，第三种不继承节点临时项，三种工具环境均无恢复数据且 Git 能正常解析。R1 closed，增量 Approved。记录位于本工作树 .tmp/963/。

PR 增量复审提交：bd60c35ef020c3ee8f43a08f0634323da4f06ab6

独立裁决 Approved。原先 150 ms 的单点读取可能早于驱动和网关关闭。改为等待真实休眠状态，保留同一会话丢失后的重建通知、重建内容与结果验证。仅测试改动，无新增问题，无契约增量，其他结论沿用。

### 重开后的审查问题

fb14029ab 首轮 Changes Requested。C1（high，CONFIRMED）多目录私密 PATH 中可执行文件解释器缺失时，实际路径出现在公开诊断和缓存。4382c3f28 消除该路径并登记派生项；含相邻空格的握手错误仍在空白折叠后失配。be7d5dd68 先脱敏后整理空白，独立从同一实际命令复验，分类仍为 not_found 和 handshake_failed，两处均无原始或归一化路径，C1 closed。

C2（medium，CONFIRMED）Windows 后写 suffix 和恢复载体大小写别名覆盖原值。4382c3f28 沿用相同键名比较，独立构造器探针验证单一载体及原值恢复，C2 closed。最终独立裁决 Approved。

## 流程收口

- 重要目标和关键设计覆盖：保留原轮次、普通预算、取消、原生 Git 提交与 CLI 原环境。首轮及补丁均经独立审查。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：aligned，重开后增加 Gateway 原生环境契约
- 关键旅程录屏：进程级故障，无界面改动，用终态、实际工具与提交记录复核。
- 测试资源回收：隔离回环端口、临时 DSH 和独立探针目录均已回收。保留 PR 工作树与脱敏证据。
- 交付范围：仅 Draft PR。未测外部真实模型、物理合盖、生产环境或首发包，不执行合入与发布。
