# chore-1120 生产源码尺寸检查设计

对齐 [首文档](spec.md)。这是设计期的只读测量和验收计划，尚未接入 CI。

## Changelog

## 现状分析

### 涉及范围

以 `2728d5b198c67d14c3297a2264411305ae0fd43f` 的 Git 树为准。用 `git ls-tree -rz` 枚举四种后缀，`git cat-file --batch` 读取原始 blob。2,272 份文件中，804 份位于测试、文档、评测或工具等非生产范围，生产目录内另有 298 份测试及夹具、8 份生成物。剩余 **1,162 份、385,638 物理行，110 份超过 800 行**。按文件计，内嵌测试块未从生产文件扣除。

| 后缀 | 文件 | ≤800 | 801–1200 | 1201–2000 | >2000 |
|---|---:|---:|---:|---:|---:|
| .ts | 689 | 633 | 33 | 16 | 7 |
| .tsx | 267 | 247 | 11 | 6 | 3 |
| .rs | 57 | 42 | 3 | 8 | 4 |
| .swift | 149 | 130 | 11 | 6 | 2 |
| 合计 | 1162 | 1052 | 58 | 36 | 16 |

超限分布为 Web 25、iOS 19、桌面 15、IM 15、DSH integration 11、CLI 9、PA 8、Node 5、产品契约 2、IM shared 1。实施同步时按同口径重测，不把数量写成固定断言。

### 既有约束

`tests/contract/test_test_naming_and_size_contract.py` 对其覆盖的测试执行命名和新增文件 400 行检查。其新增判据用三点差异的 A、暂存与未跟踪文件。它不判断现有生产文件跨线，Git 认作 R 的路径也不能依赖 A 捕获。原样保留其规则、收集范围、环境与调用。`scripts/docs_check.py` 的文档尺寸保护不变。无产品、模型输入、内置技能或通用工作流技能变更。

### 可复用能力

`.github/workflows/ci.yml` 的 tooling 无选路前置，完整检出并安装 Python 3.12。沿用该作业，在现有测试与两项 Ruff 检查之后追加独立阻断步骤，调用 `python3 scripts/check_source_size.py`，早先步骤失败仍按既有语义阻断。新回归测试 `tests/contract/test_source_file_size_contract.py` 由原 pytest 收集。保留候选包、六分片、Windows、Mini、iOS、契约一致性与 develop 合批规则。生产尺寸检查不使用运行范围选择器，也不依赖可能指向当前 HEAD 的 NANO_TEST_BASE_REF。

### 相关历史

从 #882 后的 `5db464017` 到 `2728d5b19`，按同一范围回放，超限路径从 116 降到 110。退出集合恰为下列六项，没有新增超限路径。作为回归反例，把旧文件内容放回对应现路径应全部被拦截。

| 生产文件 | 拆分前 | 拆分后 |
|---|---:|---:|
| apps/desktop/src/host_server.rs | 15218 | 589 |
| apps/node/src/main.ts | 2515 | 766 |
| apps/im-server/src/gateway.ts | 1999 | 642 |
| src/IM/frontend/src/features/chat/components/message-pane.tsx | 4477 | 740 |
| src/IM/frontend/src/features/chat/chat-workspace-page.tsx | 3202 | 669 |
| src/IM/ios/NanoIM/Features/Chat/ChatStore.swift | 4304 | 420 |

#909 尚未合入。以 `b955cbdd4` 和上述基线执行 `git merge-tree --write-tree` 得 `c4935f84c`。预演有 1,164 份手写生产文件，110 份超限。新诊断文件 69、67 行，Node main 768 行。既有 local-admin、inbox、desktop-local-computer-card、user-stream-runtime 四项增长仍归存量。实施时复核实际合入版本。

## 架构总览

独立 Python 标准库命令在一次调用里解析版本、分类与计数、输出结论。全量检查待验树的生产路径，只有超过 800 的文件需要取基线行数。通过 Git 批量读 blob，不执行候选代码、不读取构建缓存。无需提交超限路径清单、网络查询或共享状态服务。

## 关键决策

**按实际用途限定例外，陌生路径默认纳入。** 对仓库内 .ts、.tsx、.rs、.swift 的普通文件检查，包含 .d.ts、共享资源源码、包内可发布的评测接口和生产文件中的测试块。排除下列已核实的角色。使用仓库相对路径和完整目录段，不按文件名出现 test、mock、generated 或头注释直接放行。

- 非生产范围为根 docs、scripts、tests、evals，根 vitest.config.ts，apps 与 packages 下单包直属 tests、type-tests、scripts、probes，桌面构建脚本 apps/desktop/build.rs，src/IM/frontend 下 scripts、tests、两个 vite 配置（vite.config.ts、vite.ios.config.ts），src/IM/ios 下 Tests、UITests、scripts。
- 测试文件采用 Vitest 的 .test.ts 和 .test.tsx 后缀。Web 的 src/test 以及仅被测试消费的 src/desktop/desktop-updater-test-fixture.ts、src/features/chat/components/message-pane-test-fixture.tsx、src/features/settings/agents/agent-channels-test-fixture.tsx、src/features/tasks/task-graph-fixture.tsx、src/realtime/user-stream/tab-coordinator-test-helpers.ts 按完整相对位置识别。iOS 的 Runtime/fixtures/composition-examples.ts 仅由 interactive-runtime.test.ts 引用，NanoIM/App/ThreadCacheUITestFixture.swift 仅 DEBUG 测试使用。Runtime/interactive-runtime.ts 是打包入口，纳入。
- Rust 只排除 apps/desktop/src 下独立的 host_server/tests/、local_wire_tests.rs、usage_tests.rs、local_node/seed_tests.rs、network_proxy/tests.rs、updater/installer_download/tests.rs，均可追至 cfg(test) 模块声明。生产目录中任意新 *_tests.rs 不自动获得例外。
- 生成物只认下表精确输出，复用现有生成一致性检查。生成入口、测试入口或消费关系变化时，须复核对应边界。路径分类不能证明文件未被挪作他用，不引入各语言依赖分析器。

| 生成入口 | 当前四后缀输出（仓库相对路径） |
|---|---|
| scripts/generate-client-contracts.ts | apps/desktop/src/generated_contracts.rs、src/IM/ios/NanoIM/Client/GeneratedContracts.swift |
| scripts/generate-desktop-http.ts | apps/desktop/src/generated_desktop_http.rs、apps/desktop/src/generated_desktop_local.rs、src/IM/ios/NanoIM/Features/Chat/GeneratedWKBridge.swift |
| scripts/generate-interactive-ui.ts | packages/product-contracts/src/generated/legacy-card-schema.ts、packages/product-contracts/src/intelligent-ui-catalog.ts、src/IM/frontend/src/features/chat/interactive/types.ts |

**存量资格只能退出。** 固定起始提交 A 为上述完整 2728d5b19。B 为事件基线，H 为待验内容。对 H 中超限的每个生产路径，先要求 A 同路径也是超限生产文件，再确认所在目标分支从接入点到当前的集成历史里，这个路径从未达标、消失或变成非普通文件。任一条件不满足就失败。删除本身不阻断，删除后复建不恢复资格。只按目标路径认定，不把原路径额度转给改名、复制或从测试移入的文件。六个入口在 A 本就合规，无需特判。

**集成历史按目标分支第一父回放。** PR、merge_group、本地检查以 B 为历史终点 T，再检查 H 的最终内容，不把未合入的主题分支中间提交当成集成结果。push、手动运行的 H 已在分支上，T 取 H，因而也包含单次推送中间的第一父提交。无论之前的检查是否执行、失败或取消，均从 Git 历史判断，不依赖上轮 CI 结论。持续超限的同路径即使有增长，也只提示。

- 若 A 在 T 的第一父链上，起点 S 为 A。若通过合并把 A 引入另一条主线，S 为 T 第一父链上最早包含 A 的提交。可取该链与 `git rev-list --ancestry-path A..T` 的交集，在第一父顺序中取最早者。先确认 A、T 对象有效且历史完整，不以空输出代表首次接入。
- 校验 S 同路径仍超限，再从 S 到 T 按第一父差异找变化。可用一次 `git log --first-parent --diff-merges=first-parent --raw --no-abbrev --no-renames -z S..T`，不使用会简化合并历史的路径过滤。只对仍可能享有存量资格的路径复核变更后的模式和 blob。遇到删除、类型变化或不超过 800 行即永久退出。重复对象按 OID 只计一次，不逐提交检出全仓，不缓存跨运行的豁免结论。S 等于 T 时无需回放。
- 旧主线首次接入需区别对待。当前 origin/main 快照 `2a35f1559` 有 55 个存量路径不存在或达标。若 B 尚未包含 A 且没有门禁脚本，H 已包含 A，按首次接入报告。对合入前的候选只比较 A 和 H，合入后按上述 S 起算，不回溯该分支接入前的历史。B 已含 A 时不走此例外。缺失对象、非预期分叉或已采用后的历史回退须失败，不允许重置 A。
- 例：A 中 local_im.rs 为 3174 行。集成至 790 后又推到 801，即使该次 CI 取消，下一次只改文档仍会在第一父变化中读到 790，必须失败。反之，3174 → 3175 → 3200 始终是存量。PR 内临时整理到 790 又改回 801、从未在目标分支达标的，不擅自改变存量资格。

## 接口与数据流

| 入口 | 待验版本 H 与基线 B |
|---|---|
| pull_request | 用当前 checkout 的合并树与事件 pull_request.base.sha，验证与合并提交第一父一致，避免运行中浮动的 origin 分支或只看 PR head 漏掉合并后跨线。 |
| merge_group | 用当前合并队列 head_sha 与事件 merge_group.base_sha，覆盖组合后的内容。 |
| push | 用本次 after 和 before 比较整个推送，即使多提交也不用 HEAD^ 代替 before。新建分支全零 before 时明确按首次快照取 A，并检查 H 确实含 A。 |
| workflow_dispatch | 对指定 SHA 全量检查，取其第一父作为 B，A 仍限制存量。 |
| 本地 | 默认对 origin/develop 与本地 HEAD 的 merge-base 比较实际工作树，也支持显式 --base 指定可解析提交。索引内路径加未忽略的未跟踪文件，读取最终磁盘内容，跳过已确认的删除。支持显式 --base 和 --head 对两个已提交版本作可复验比较。 |

CI 用 GITHUB_EVENT_NAME 与 GITHUB_EVENT_PATH 的结构化数据，核对 SHA、实际 checkout HEAD 与事件对应，禁止退回本地模式。缺必要字段、意外自比较、对象不存在、历史不匹配、读取失败、生产路径符号链接或无法按 UTF-8 解码，明确失败并指向获取完整历史或修复输入。仅新分支可用全零 before。Git 路径用 NUL 分隔，不按空白拆分，不跟随链接。按 LF、CRLF、单 CR 计物理行，末尾未换行的非空段加一，空文件为零，最后一个换行不多算一行。

输出检查版本、范围、总数、存量数及阻断数。默认只逐项列出阻断和本次触及的超限存量（按内容与 B 比较），本地 --report-all 可列出全部存量，绝不改变退出码。标准输出使命令行与 Actions 日志看到相同信息，文件位置指向第 801 行。错误退出非零，存量单独出现退出零。普通文件路径中控制字符须转义。诊断示例为

> 超限　apps/node/src/main.ts:801（824 行，上限 800）。请拆出独立职责，明确接口，补回归验证。压行、删注释或挪到杂项文件不能替代重构。
>
> 存量　apps/desktop/src/local_im.rs:801（基线 3174 行，当前 3175 行）。建议按职责拆分，明确接口并验证行为。本次不阻断。

不显示“还差几行”。尺寸门禁只判断可测边界，不宣称能鉴别重构质量。在 docs/development/testing.md 第 7 节只补一句生产门禁及职责提示，不改通用技能。

## 存量治理建议

从基线最近 100 个第一父提交中取标题含 bugfix- 的 72 个，逐个与第一父比较，每个路径每次最多计一次。触及数衡量近期变更频率，不等同缺陷归因。以下是后续独立工作建议，不是本单修改范围。

1. 先做桌面高频路径。notifications.rs（3186 行，5 次）分离窗口关注状态、路由与平台通知。local_im.rs（3174，4 次）分离进程身份、启动就绪、回收。local_node.rs（2479，4 次）分离 seed 校验与版本选择。先补错杀保护、启动失败恢复及通知路由回归。updater.rs（4621，3 次）随后按下载校验、切换和回滚拆分，独立验证损坏安装包及启动失败。
2. 再按实际改动安排跨组件状态。DSH integration 的 index.ts（2363，4 次）按装配和生命周期拆，Web user-stream-runtime.ts（1324，4 次）按连接策略与恢复拆。结合断连重放、重复消息与退出回收验证。
3. 其余按触及频率和风险排期。最大文件 builtin-model-catalog.ts（16847）是受漂移测试约束的静态镜像，无对应生成器，先留在存量报告中。后续把数据来源、校验与访问接口分开。default-emojis.ts、default-emoji-svg.ts 也是生成器输入，不按产物放行。不要为达到数字随意切割数据。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 仅检查源码，验 TSX 两个聊天入口与测试夹具分类 |
| Desktop (macOS) | platform-exempt | 不改宿主，验 Rust 生产与独立测试边界 |
| Desktop (Windows) | platform-exempt | 不改安装器或原生行为，验 CRLF 和共用宿主 |
| iOS | platform-exempt | 不改应用，验 Swift 入口、Runtime、生成文件 |
| Node (macOS / Windows / Linux) | platform-exempt | 不改运行时，验 main.ts、gateway.ts 和共享包 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法与共享定位 |
|---|---|---|---|
| CI | 六入口是否守住、存量能否维护、例外是否有依据、各事件能否漏检、诊断是否导向重构 | 实施后 change-code-review 独立审查 | 同一组合树、下节真实 Git 历史与故障注入、原工作流对照及命令输出 |

仅开发工具反馈，无产品旅程，不录屏。

## 契约层增量 (delta-spec)

no spec delta。贡献者检查不改变 docs/specs 下的产品行为、客户端协议或交付物。

## 风险与回退

路径例外将随真实生成和测试入口复核。历史证据依赖完整检出，缺失时失败并提示补齐，不能忽略。错误分类时修正范围和反例，必要时整体回退本次新增检查，不变更任何旧测试。物理行数无法证明语义或察觉同路径完全替换的职责变化，须复核实际 diff。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。前置为完整 Git 历史、Python 3.12、pytest 与既有 tooling 环境。取受审 SHA 与对应事件，在隔离临时 Git 仓或副本重做以下验证，保留命令、版本、返回码和诊断原文。不要修改共享工作树或真实分支。

- 在接入前验证旧检查未覆盖生产跨线。接入后用相同输入验证 800 通过、801 拒绝，涵盖四种后缀、空行、注释、末行、CRLF 和空文件。把六个核心文件旧 blob 逐一回放，验证回长全拦。对同一改动执行旧 400 行测试反例，不能因新步骤放行。
- 用真实 Git 创建新增、复制、改名、未暂存、已暂存、未跟踪、删除、改名后超长、伪生成文件和真生成物对照。验证同路径存量加一仅提示、达标后回长失败、混合违规一次列全。对照现有独立 Rust 测试、混合源、Swift DEBUG 夹具与 Runtime 入口。
- 用分叉历史和合并树模拟 PR 两边各自达标但合并后超长、目标分支已前移、merge_group 多项叠加、push 多提交、前次失败遗留、首次引入旧主线、手动运行、缺历史及错误自比较。用同一临时仓连续模拟存量集成达标或删除、重新超限、失败或取消、后续只改文档仍阻断。另验第二父首次接入、合并提交中达标、持续超限增长、主题分支中间达标但未集成四个对照。检查每类退出码，确保候选失败不被吞掉。用临时错误实现如只看 A 状态、无条件跳过 generated 前缀或 push 比较自身反向挑战。
- 对照 workflow 确认新步骤无条件接线，原 pytest、Ruff、触发和选路保持，运行新增契约、既有尺寸/CI 契约及文档检查。独立验收后方可归档，获准发 PR 后再核实实际 Actions。设计期测量不代替这些验证。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-size | 生产文件尺寸与诊断 | 主线程通知实施，复核 #909 和最新 develop | 单组 | scripts/check_source_size.py、tests/contract/test_source_file_size_contract.py、ci.yml tooling、testing.md 一句、本 unit | [reviewer] 新增或回长受阻，存量可维护，诊断可操作，旧检查及选路完整。[worker] 真实 Git 反例和合法对照、六入口回放、最新分布、连续推送与删除后复建、事件与失败传播证据可复验。 |
