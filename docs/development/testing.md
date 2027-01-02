# Testing

目标：让 worker 写出**保护真实回归风险、且不腐烂**的测试。测试的价值在“每次改动被它挡一次”，不在数量。写之前先问“它要防什么失败、能从哪里观察、谁已经在保护”，而不是想到什么测什么。

Context 相关验证按 [Agent Context Engineering](agent-context-engineering.md#设计产物与验证深度) 选择交付与消费的观察点；实际请求捕获见 [LLM 联调](llm-integration.md#观察实际-agent-context)。复用现有 seam，不为规范的每句文字新增静态断言。

> 适用面：本指南适用于本仓所有新增、修改、删除的自动化测试与测试门禁。

测试创建的进程、模拟器、浏览器会话与临时产物按 [测试资源回收](worktree-runtime.md#测试资源回收) 管理；验证结束即处理，不等 PR 合入。

## 当前版本的跨边界接口

当前 checkout 的存量接口和新接口一起受检。运行 `pnpm build` 后执行 `pnpm inventory:contracts` 对账生产树；`--json` 输出操作、方向与源码位置。`pnpm check:client-contracts` 检查 Swift 和 Rust 生成结果。包的公开入口以各自的 package.json exports 与构建产物为准。

IM JSON 操作在现有领域定义方法、路径、编码、输入与返回分支，Web/Node 调用具体操作，再由既有鉴权封装发送。Fastify 继续使用领域注册函数；同一方法按不同身份返回不同字段时，在该操作内分别解码。二进制和流由原本的传输发送字节。全树清单比较正式路由和领域操作，不能用测试里单独构造的路由充当生产注册。

查询参数随 HTTP 操作声明。必填字段、重复键及未知键在发送和接收处校验。Swift 的请求、成功和失败回包使用从同一组 schema 构建的验证器。库存也对账 Node 与 IM 的双向 WebSocket、运行时 stdio RPC、评测控制 socket 和通知的真实调用与分发点。Windows CI 编译两个 C# 宿主，并通过真实可执行文件验证辅助命令。新建传输入口时，需要在库存中关联其生产者、消费者和线路测试。

类型检查验证必填输入、动作和穷尽分发。真实 HTTP 检查方法、正文、媒体类型、响应字段与状态，权限流程还需检查操作后受保护资源是否可访问。前端构建完成后，在 `src/IM/frontend` 运行 `npx playwright install chromium` 和 `npx tsx tests/team-membership.browser.ts`，在临时 IM 上核对申请、批准和撤权。测试与收发双方取自同一版本。

## 1) 永久测试的准入与停止条件（核心）

一项测试只有同时满足以下条件，才值得进入长期套件：

1. 它保护一个明确、稳定的**产品、公开接口、运维或架构边界**回归风险；
2. 它从有意义的可观察 seam 断言结果，而非窥探当前内部做法；
3. 它位于能暴露该失败原因的最低层；
4. 没有已有测试已经承担同一失败原因；
5. 它有明确的归属文件和长期运行门禁。

- 首文档/design 的退出标准是主要来源，但不是“每一条文档句子对应一个测试函数”。一个连贯的风险链可以由一个测试保护；已有覆盖足够时不新增。
- 实现中发现首文档遗漏的真实、稳定风险时，先交回对应 owner 补充需求/design 决策；仅属于
  测试实现取舍时，在实际存在的实施记录或 DONE 回报中说明来源和边界，再建立保护。不要因为
  原文没写就忽略风险，也不要把假想边界当永久契约。
- 断言稳定、可观察的结果：用户可见输出、公开 API/协议、持久状态、跨模块边界、进程/运维结果或明确的架构依赖。mock 调用次数、内部调用顺序、私有状态、文案细节和文件布局，只有它们本身就是已声明的公开协议或契约时才可断言。
- MUST NOT 测：私有函数/实现细节、框架本身、语言特性（如 getter 返回了它该返回的）。改个内部写法就变红的测试是**负债**——删掉或重写为行为保护。

### 受影响的既有测试是持续维护资产

当 milestone 改变实现路径、公开/架构 seam、测试层级、fixture/harness，或发现旧测试前提失效时，
必须先定位受影响的既有覆盖并形成可审查的处置结论。只审本 milestone 影响的测试，不建全仓台账；
复杂 milestone 可写入 `tasks.md`，简单情况在 DONE 回报中概括，没有受影响覆盖时说明搜索范围和理由。

| 处置 | 适用条件 |
|---|---|
| `keep` | 直接经过当前的用户、公开接口、运维或架构 seam，保护仍存在的风险，且处于最低合适层 |
| `rewrite-merge` | 风险仍在，但测试断言旧内部步骤、跨层重复，或把可由同一 seam 覆盖的风险拆成重复测试；改为从当前 seam 观察结果 |
| `delete` | 只守历史文本/布局、私有符号、退役路径、一次迁移或临时证据，且没有当前风险需要长期保护 |

若风险仍在，删除旧测试前必须先确认保留保护，或建立并跑通最低层替代保护；只有没有当前风险时才可无替代删除。精确文本断言只用于协议、schema、序列化格式或写入 current 契约的用户可见文本，不能因为实现或文档曾出现某句话就固定它。

## 2) 先定位，再决定新建（对治文件爆炸）

写任何测试前 MUST 先回答：**“这个失败原因现在由哪个文件保护？”**

- 已有测试承担**同一失败原因** → 扩展、参数化、合并或直接保留；不要新建一份平行保护。
- 新风险有不同的语义 owner、落层或运行门禁时才新建文件；不能为了避免新文件而把无关行为继续
  堆进旧文件。新建理由应能从实施记录、commit 或 DONE 回报复查。
- 默认动作是先找到风险 owner，而不是新建 `test_<milestone>.py`；milestone 不是长期测试分类。
- 新测试完整替代旧测试的保护 → 删旧的；不能仅因名称相近就删掉仍覆盖不同失败原因的测试。

## 3) 命名与落层

**命名**：文件名/函数名描述**被测行为**。
- ✅ `test_loop_compact.py` / `test_mark_stale_for_node`
- ❌ MUST NOT 用流水号：`test_m170_*` / `test_bugfix358_*` / `test_refactor353_corrigendum` / `*_rerun_acceptance`。milestone 编号是"写的时候"的上下文，半年后无人能解读。

**TypeScript 后端与精准 CI 分流**：行为测试与各自 package/app 放在 `tests/*.test.ts`，由根 `pnpm test` 运行（Ubuntu CI 把 6 个分片配成 3 组并行执行）；native profile 测试使用真实锁定 DSH，跨进程控制在可重复 fixture 中验证。Web Vitest 保留在前端项目；原生 iOS 按其 Xcode gate 验证。

CI 由 [`scripts/ci_pr_diff.py`](../../scripts/ci_pr_diff.py)、[`scripts/ci_change_scope.py`](../../scripts/ci_change_scope.py) 与 [CI 工作流](../../.github/workflows/ci.yml) 按不可变变更影响面精准触发：PR 事件下先按事件固定的 `pull_request.base.sha` 与 `pull_request.head.sha` 生成共享变更清单（并记录实际被测提交 `github.sha`），归档门禁、CI 选路、Mac 选路、五端对齐、桌面原生验收与新增测试 400 行检查统一消费该清单，确保目标分支推进或 PR 合并后重跑时变更范围不失真；`Change unit is archived`（PR）与轻量 `Documentation, parity and Python tooling` 永不跳过；非运行资产 `.md` 文档（如 `docs/**`、`evals/**/runs/*.md`、各包 `README.md`，严格排除随包 `assets/**`、测试与评测夹具）及白名单纯 Python/数据评测仅运行轻量 `tooling`；非跨包共享的 `evals/` TypeScript/夹具改动复用 `backend-checks` 内联执行 `pnpm exec vitest run evals/`；全仓静态契约（`backend-checks`）与 6 分片 `backend-tests`、Web（带 Playwright 浏览器缓存）、Desktop、iOS（带 SwiftPM 源码缓存）按真实跨包依赖解耦触发，未知路径和基础设施变更全量兜底。共享契约源码（product-contracts/src、contract-inventory 下的 TS）保留全部测试、原生旅程和 iOS Release archive。src/IM/ios/NanoIM 下应用源码和资源均触发 archive。PR 存在未分类路径或差异不可用时还会构建全部三项候选包。内置 nanoassistant-docs 的 references 下现有 Markdown 原地编辑保留原生契约检查，单独不触发安装包，新增、删除、改名仍打包。

纯测试和局部样式分流只允许额外携带 docs/changes 下的 Markdown。Web 单测、设置页 CSS 和样式作用域检查保留前端构建、浏览器测试与仓库契约。桌面局域网和代理面板的三份局部 CSS 还保留 Mac、Windows 原生契约和 Windows 安装包登录布局验证。只有 IM Server、Personal Assistant 或 Channels 下的独立 Vitest 用例变动时，保留全部后端分片、仓库契约与 Windows 冒烟。混入业务源码、安装器、构建配置或未分类路径时回到常规判定。只有 PR 影响分析成功且所有相关 Mac 范围均明确为空时，才跳过 Mac CI coverage 汇总。

归档门禁成功后同一作业计算影响面。仅同仓、目标 develop、只涉及普通 iOS Tests Swift 文件和可选 docs/changes Markdown 的 PR，可复用 [类型检查成功记录](../../scripts/ci_typecheck.py)。必须匹配合并树其他全部条目及运行镜像、架构和工具版本，核验本仓 develop push 对应 CI 的类型检查步骤和作业成功。查不到时照常执行。构建、契约与适用测试仍在本次运行中执行。

develop 在同一并发组串行验证，等待中的旧批次可由更新提交替代。[合入检查](../../scripts/ci_develop.py) 从当前提交沿第一父链回溯至上次成功的 develop push，逐项保留尚未通过的检查。取消固定每十次提交全量验证的规则。基线缺失、历史不连续或范围无法确定时执行全量检查。main 和 merge_group 仍全量。

Ubuntu 后端把六个 Vitest 分片按历史耗时配为 2+4、3+5、1+6。同组只安装依赖和构建一次，第一份测试失败后仍执行第二份并保留失败。合入后仅重跑缺少成功证据的分片。Windows 每日回归仍使用六个独立分片。

桌面候选包由 [依赖缓存工作流](../../.github/workflows/desktop-rust-cache.yml) 在 develop 的 Cargo 配置变化及每日回归时检查缓存。PR 读取基础分支的 Rust 依赖，每次编译当前源码。Mac PR 将原生编译与 Web 构建并行。Windows PR 共用同一份编译产物制作两种安装包，并在另一台 Windows 2022 运行 Host、Rust 和源码新鲜度检查。每日 CI 摘要列出最近 50 次 PR 运行中的首轮及最终全绿耗时，按工作流创建至更新时间统计，包含排队，单列重跑和取消情况。

已有的变更清单步骤在名称中显示受测合并提交。合入后核实同仓 CI、PR 头提交、受测合并提交的两个有序父提交与最终 Git 文件树，按作业、执行环境和实际步骤复用成功结果。无法证实时重新验证受影响范围，主干已前进时还要包含共同祖先以来主干侧的变化。直接推送没有 PR 成绩可用。后续成功的同项检查可以覆盖之前遗留的缺项，旧成功不能覆盖新改动。安装包仍只在 PR 和发行流程生成，普通 push 的原生契约承接相应平台检查。

develop 运行独立的自托管 IM 启动、会话恢复及注册冒烟测试。仅剩文档工具检查的纯文档直推可跳过冒烟。查看 Change unit is archived 的摘要和 Compute affected CI scopes 日志，按提交核对 required、verified 和 outstanding。iOS 保留真实 im-server 和按需旅程、Archive。

每日全量检查由 Mini 主账号的 [launchd 配置](../../scripts/mini_ios/io.nano.daily-ci.plist) 于当地 03:17（东京 04:17）调用 GitHub 的 `ci.yml`，固定 `develop`。与 push 分组独立，执行完整主干测试及 iOS Release archive，不触发 PR 候选包、Mini 接单或发布。默认分支为 main，单在 develop 添加 schedule 不会生效。安装到主账号 ~/Library/LaunchAgents 并用 launchctl bootstrap 加载，依赖主账号登录、联网和 gh 授权。按 workflow_dispatch 事件检查当天的运行记录，缺失时用 `gh workflow run ci.yml --repo Mrchen116/nano-multiagent --ref develop` 补跑。

**Python 工具与跨系统黑盒回归**：目录即分层，按“能暴露该失败原因的最低层”选：

| 测什么 | 目录 | marker |
|---|---|---|
| 纯逻辑、单模块 | `tests/unit/` | — |
| 跨模块/真实入口(HTTP/CLI 子进程,本地无浏览器) | `tests/integration/` | — |
| 架构边界/契约(依赖方向、事件 schema) | `tests/contract/` | — |
| 起真进程 / 真浏览器 / 真 LLM / 重外部依赖 | `tests/e2e/` | `@pytest.mark.e2e` |

- 浏览器(playwright)、真实 LLM、真实长驻进程的测试 **MUST 放 `tests/e2e/`**。`tests/e2e/conftest.py` 会按路径统一添加 `e2e` marker，不要求每个文件重复声明；放错目录会让 `pytest -m "not e2e"` 误跑它。

## 4) 跨层不重复

- 同一**失败原因**只在能暴露它的最低层保留一份永久保护，不是把同一产品行为机械限制为一层。
- unit 已覆盖的逻辑，integration 只验证接线、跨边界、真实配置或进程协作等 unit 测不到的风险；e2e 只验证真实入口和用户旅程特有的风险。
- 不要为同一个 milestone 在 unit + integration + e2e 各写一遍同样的断言；高层测试若保留，必须能说清它与低层测试不同的失败原因。

### 确定性机制与模型能力分开验证

历史恢复、分叉、路由、权限、工具执行、停止和调度等系统机制，用最低有效 seam 的受控输入验证。需要真实进程时仍运行真 IM/Node/DSH，只在 provider 边界提供确定性响应；检查实际出站 messages/system/tools、工具结果、产品交付或持久事实，不能以“模型复述正确”代替 Context 完整性，也不能以 fixture 固定回复代替真实执行。

只有验证模型理解、选择工具、规划或 provider 兼容性本身时才使用真实模型任务，按需限定场景并单独记录模型行为证据；不将其放入默认机制回归。已有同因覆盖应合并，测试名称相似但接线 seam 不同不能直接删除。当前确定性全栈入口见 [关键路径目录](e2e-critical-paths.md)。

## 5) 可选/重依赖必须优雅跳过

外部或可选依赖(playwright、需要起服务的库等)**MUST NOT 在模块顶层裸 import**——否则缺依赖时整个 `pytest --co` 收集中断，全套测试一个都跑不了。

```python
import pytest
playwright = pytest.importorskip("playwright")   # 缺依赖 → skip 本文件，不炸收集
```

## 6) 临时验收证据 ≠ 永久回归测试

TDD 过程里产生两种东西，去向不同：

- **一次性验收证据**(手动验收脚本、截图、"这次交付时验一下"的清单)：路径/结论记进实际存在的
  `progress.md`、DONE 回报或 PR Validation Summary，**MUST NOT 作为 `test_*.py` 提交进测试套件**。
  milestone 收尾删掉一次性脚本。
- **永久回归测试**（在其固定质量门禁中长期运行、有持续回归价值的断言）：才进 `tests/` 套件。

判据：问自己“半年后它是否仍应在自己的固定质量门禁中运行，并在风险回归时失败？”——否 → 它是验收证据，不是回归测试。

一次性证据的 Claim/Baseline/Method/Result/Locator/Limit 记录方式、保存位置和 promotion 规则见 [`evidence.md`](evidence.md)。

**被测逻辑 MUST 住在产品 `apps/*/src`、`packages/*/src` 或辅助工具的正式模块，不靠 `importlib` exec 一次性脚本取用。** 反模式:把有回归价值的纯逻辑(DB 读取、解析、状态判定)留在 `ACCEPTANCE/*.py` 这类一次性验收脚本里，测试用 `importlib.util.spec_from_file_location` 把整个脚本 exec 进来取函数。后果:① 脚本的顶层依赖(playwright 等)会连坐进收集，缺依赖就炸；② 被测逻辑不在产品代码里，等于没真正落地。正确做法:有长期价值的逻辑提进 `src/`，测试直接 `import`；一次性脚本不作为被测对象。

## 7) 结构与上限

- AAA 结构(Arrange-Act-Assert)，一个测试一个清晰主题。
- 在仓库根目录运行 [`python3 scripts/check_source_size.py`](../../scripts/check_source_size.py) 检查手写 TS、TSX、Rust、Swift 生产文件，新增和已达标文件上限 800 物理行，历史超限仅提示（`--report-all` 查看全部），请按独立职责拆分、明确接口并补回归，勿压行或删注释。
- 新增测试文件不得超过 **400 行**，超出时按行为拆分；扩展既有超长文件时，不继续向其中堆积新的独立行为。
- MUST NOT 用无条件 `skip`/`xfail` 蒙混过关。测试该绿就让它绿，该删就删。第 5 节的 `importorskip` 和已有的环境能力门禁用于“依赖/能力确实不可用”的场景，不是隐藏产品失败。**唯一合规的产品 xfail 例外**：已知产品回归（测试正确、产品有 bug）可打 `@pytest.mark.xfail(strict=True, reason="<现象>; tracked in #<N>")`，条件：① 必须附 issue 编号；② `strict=True`（修好后转 xpass 自动报错，强制摘标）；③ 该测试不得删除（删除=掩盖 bug）。无 issue 编号的 xfail 视同蒙混，审查拒绝。
- 复用现有 fixture/helper，不重复造。

## 8) 测试策略必须可复查

已派发 worker 固定创建简短 `tasks.md` / `progress.md`，但不必把完整测试策略台账填进 `tasks.md`。
复杂 milestone 可在其中展开；简单 milestone 只保留实际实施块、验证和必要结论。直接闭环或简化流程
可以在 commit/DONE 回报中留下同样可复查的信息：

```markdown
## 测试策略

- 保护的回归风险与可观察 seam: <行为/边界；失败时能看到什么>
- 已有保护与处置: `<file>`(keep / rewrite-merge / delete) / 无；同一失败原因为什么未被重复保护: ___
- 落层/目录/marker: tests/<unit|integration|contract|e2e>/ , marker: <e2e|无>；为什么这是最低能暴露该失败原因的一层: ___
- 文件归属: 扩展 `<file>` / 新建 `<file>`，理由: ___
- 可选依赖 importorskip: <有,哪些> / 无
- 本 milestone 产生的一次性验收证据(收尾删除,不进套件): <列出> / 无

### 受影响的既有测试处置

| 风险 / 行为 | 既有测试 | 处置 | 理由与保留或替代保护 | 验证 |
|---|---|---|---|---|
| <当前应防的回归> | `<path::test>` / 无（附搜索范围） | keep / rewrite-merge / delete | <为何这样处置；若风险仍在，最低层保护在哪里> | <命令或证据> |
```

### Mini iOS 测试

仓库变量 `MINI_IOS_ENABLED=true` 仅为本人同仓 develop PR 开启接单。只改变测试地点，原有 regular 与按需 journey 要求不变。Mini dispatch 是调度通信，测试结论看 Mac CI coverage。关闭变量后重新发起 CI 可恢复托管路径。

- 可信且满足 mini_safe 的 PR 收到 claimed、standby 或 offer 后释放派单运行器。后端契约检查结束或跳过后，Verify asynchronous Mini results 用一台 Ubuntu 并行核实全部异步回执。普通托管无需等待汇总。异步转云由 fallback-ios、fallback-desktop 或 fallback-archive 执行相同测试。仅重跑汇总且派单属于旧 attempt 时也必须跑托管测试。Mini 空闲时直接执行。忙碌时，Mini 为 iOS 测试、Archive 或 Desktop 26 单独派发 [云端候补](../../.github/workflows/mini-standby.yml)，本地也保留候补。macOS 15、发行包构建和其他平台照常运行。首次执行因明确的资源或环境原因退出，可重新选路一次。不能接管旧工作流里已经排队的普通托管作业。
- 控制器按父运行、attempt、合并 SHA、任务和测试选项绑定候补。收到 standby 后等 offer，只有派单成功完成异步确认或原同步检查进入 Resolve Mac standby 步骤后才能分配执行权。若云端已经拿到机器，控制器只授权匹配的云端运行，父检查核实该运行和具体测试步骤成功后交付 remote。否则 Mini 有可用槽位就领取，同时撤回尚未获授权的候补。撤回失败也不允许候补开始测试。只有实际执行通过才能过门禁，真实失败和授权后失联都阻断。
- 无人响应约 50 秒转普通托管。候补期间每 90 秒刷新一次，超过 210 秒无更新、派发失败、候补 30 分钟仍未获机时，授权前转普通托管。只有收到有效授权的云端作业能检出 PR。排障时查看 Mini dispatch 回执和 PR 检查摘要中的云端运行链接。旧版 busy 仍按原候补时限执行。
- 升级顺序为先在 develop 注册独立候补工作流，再更新 PR 工作流和 Mini 的 failure_logs.py、controller.py 及 capacity_retry.py。切换时先排空已有任务。控制器依赖可返回运行 URL 的 gh 和当前维护者已有的 Actions 调度权限，构建账户不持有凭据。

托管作业因环境问题失败时，`gh run rerun --failed` 可能复用成功的 Mini 作业。先保存原 attempt 和失败证据，确认运行已结束、PR head 和合并 SHA 仍适用，且确需重新选路。用下列命令查看当前 run 的 Mini 作业，核实编号、SHA 和 `databaseId` 后选择它，[重跑该作业及其下游](https://docs.github.com/en/rest/actions/workflow-runs#re-run-a-job-from-a-workflow-run)。

```bash
gh run view "$RUN_ID" --json attempt,headSha,status,jobs --jq '{attempt,headSha,status,mini:[.jobs[]|select(.name|startswith("Mini iOS #"))|{databaseId,name,conclusion}]}'
gh run rerun "$RUN_ID" --job "$MINI_JOB_ID"
```

复核新 attempt 下 Mini 是否实际重跑，并核对对应回执及下游 iOS test。未领取仍须完成托管测试。若 Mini 原本跳过则不适用此入口。失败仍需定位与修复，不自动重试、不抹除旧失败。

Mini 在本次干净源码上按内容恢复未变输入的时间戳，只有通过测试的构建会提交时间清单。输入删除、工程或工具链变化、上次未完成时重建。观察 out/last.log 中 Mini 阶段时间和 restored 计数。升级与回滚按下文成套操作。

Mini 从受信版本手动安装 `scripts/mini_ios/` 到主账号控制的 `/Users/Shared/nano-ios-live`，独立 nanoci 只可写 out/，使用同目录 node/bin 的 Node 24 与 pnpm 11.7.0。主账号把 io.nano.ios-dispatch.plist 放进 ~/Library/LaunchAgents 并用 launchctl bootstrap 加载到自己的 GUI 域。以主账号运行一次 `/bin/bash /Users/Shared/nano-ios-live/install.sh` 安装系统服务，由 launchd 以 nanoci 启动 worker。两者 KeepAlive，过载或进程退出无需再次 sudo。系统重启仍需解锁并登录主账号。生产凭据不得放入构建账号。普通账号和 sandbox-exec 无法提供虚拟机隔离，勿扩大接单范围。仅保留最近一次 out/last.log，禁止上传含敏感数据的日志。

首次空闲时由 nanoci 创建并关闭空白 iOS 26.4 模拟器。仅此初始化允许连续高 CPU 最长约 40 秒，失败后停止接单以避免循环加载。每个任务克隆设备，完成后删除副本。克隆启动后静置 15 秒。CI 仅读取机器资源和自身的任务状态，不探测 IM、Bridge 或 Gateway，不读取业务数据库。构建进程在执行器 nice 12 基础上再加 3，CPU 繁忙本身不会中断已启动的 CI 任务。空闲时连续按 10 秒窗口测整机 CPU，平均空闲率至少 10% 才接单，采样异常拒接。iOS、Desktop、Archive 和 Release 单任务要求系统盘可用空间至少 20 GiB，低于 15 GiB 时停止运行中的任务，内存压力异常即停止。查看 out/guard 确认最近一次保护或模板准备事件。

### 定位 CI 重跑和 Mini 失败

每天的 develop 全量运行在 Change unit is archived 摘要中列出[最近 50 次 PR 运行的重跑情况](../../scripts/ci_flakes.py)。分母只取结论为成功或失败的运行。相同 run、提交和作业名称在不同 attempt 中先失败后成功，计为一次恢复线索，按运行去重。单独统计没分到机器且零步骤取消的运行，两组可重叠。汇总门禁不当作测试。需要复核日志，不能直接把重跑通过当成原失败无效，也不能据此自动重跑。可在仓库根目录执行 `GITHUB_REPOSITORY=Mrchen116/nano-multiagent python3 scripts/ci_flakes.py` 复查。

Mini 收到失败回执后，在调度器本机的 `/Users/Shared/nano-ios-live/failures/` 保存最近 50 份失败日志，每份保留最后 2 MiB。文件名包含 run、attempt、job、执行槽和合并 SHA。仅保存当前任务匹配的输出，未打开日志时标明原因。目录仅限调度账户读取，内容可能包含敏感信息，不自动上传。安装时先把 `failure_logs.py` 放在调度器旁，再升级各 worker 和 controller。诊断保存失败不改变原作业结论。

### Mac CI 分流与机器资源保护

[版本选择](../../scripts/ci_mac.py) 在 PR、合并队列和主干 push 上统一使用 macOS 26 执行所需桌面契约，包含原生、安装、依赖及 CI 变更。PR Mac 候选包也运行在 26。开启 MINI_DESKTOP_ENABLED 时，符合信任条件且不修改 CI 控制路径的 PR 可由 Mini 接单，其他任务由 GitHub 26 执行。控制器按每页 100 个文件读取完整 PR，检查重命名前后的路径。文件清单不完整或跨页期间提交变化时走托管。GitHub 的 PR 模板、Issue 模板、顶层 Markdown 和标签配置可随业务代码在 Mini 测试。工作流、Actions、CI 脚本及未知 GitHub 工具仍受保护。测试范围不变，失败仍阻断。正式发行保留 macOS 15 候选包兜底和固定提交的 15 兼容性门禁。最低支持版本仍为 15.0。

PR 安装包与 Desktop 契约测试分别判定。启用仓库变量 `MINI_CANDIDATE_ENABLED=true` 和调度器 `candidate-enabled` 后，满足同仓、维护者和安全路径条件的 develop PR 可把 macOS arm64 候选交给现有 Desktop 槽，优先第二槽。沿用外盘、资源保护、双并发上限和 Archive 独占。Windows 无需等待派单。未接单走 `candidate-host`，确认基础设施中断或传输不可用走 `fallback-candidate`，两者均执行原 GitHub macOS 26 候选流程。测试失败、身份或摘要不符不能用回云覆盖。

候选构建从受信 Git 缓存取得合并提交的快照与提交对象，复用每槽的 Cargo、pnpm、npm、pip 和打包依赖缓存。每次新建源码、应用、镜像与首启数据目录。原 `mac-candidate.sh` 四阶段全部成功后，执行账户经本地套接字交出产物，调度器以独立的 `pr-mac-<run>-<attempt>-staging` 未发布草稿暂存。GitHub 汇总作业校验摘要、合并 SHA 和测试渠道，上传与原 PR 同名的 Actions 产物，Mac CI coverage 要求有效产物 ID 或完整的托管成功结果。容量巡检在运行结束后清除本机标记且身份匹配的临时草稿。PR 任务不使用发行缓存、签名或发布凭据。

部署时先在 Desktop 工具目录准备只读 Python 3.12 及配套 `worker.sb`、`run.sh` 和 `worker.py`，再在调度器目录部署 `candidate.py`、`controller.py` 和与工作流匹配的 `capacity_retry.py`。启用源码缓存并验证实物后再开启两个开关。回退时先关仓库变量，待已接单任务结束后再停 Mini 接单。

每日 03:17 和手动补跑的 develop 全量 dispatch 同时验证 15 和 26。检查单独的 Desktop wire contracts (macos-15) 及 Mac CI coverage 摘要，其他平台失败不改变 15 的测试结论。15 真实失败在 Actions 标红，排查最后成功至当前提交的变更。独立的 [巡检工作流](../../.github/workflows/mac-nightly-watch.yml) 需要在默认分支注册后才能定时运行，不能仅凭 develop 上存在文件认定已启用。

在 Mini 的 iOS 控制根创建 `develop-enabled` 后，可信主账号的 develop push 可用剩余的外盘槽位补测 iOS、Archive 和 Desktop。发行先取空位，其次处理 PR，最后处理主干。主干不进入 PR 候补队列，未及时获得槽位时直接交还 GitHub。控制脚本变更或历史无法核实的全量批次留在云端。删除开关后不再接新主干任务。已更新的 develop 仅对仍为最新提交的零步骤 Mac 容量取消作有界补跑。

Mini 每 3 分钟检查一次[托管容量](../../scripts/mini_ios/capacity_retry.py)。最新 develop 全量 dispatch 结束后，仅当 15 作业被取消、没有执行步骤、没有分配机器且 GitHub 明确标注未获机时，才重排该作业和依赖它的汇总。等待时间依次为 2 分钟、5 分钟，随后每次至少 15 分钟，不设本地次数上限。沿用原提交，新一轮 develop 全量 dispatch 取代旧轮。真实失败、人工取消、未核验的工作流不自动重排。修改 CI 或候选包工作流时，复核下游权限并同步更新 WORKFLOWS 中的 Git blob ID 和 Mini 上的脚本。

#### 安装顺序

Mini CI 使用 checkout 外的只读工具链。仓库合入或生产服务升级都不会更新它。恢复接单前，管理员须在禁用路由并排空任务后，从同一受信提交同步各启用根的 `run.sh`、配套 Node 和调度器的 `capacity_retry.py`。按下述步骤验证每个槽位的 `node -v`、`pnpm -v`，核对脚本中受审的两个 workflow 哈希后再恢复路由。手动发行演练的 PATH 也须使用同版 Node。

- 从固定受信提交在工作区外安装。控制根分别为 /Users/Shared/nano-ios-live、nano-desktop-live、nano-archive-live（后两者同在 /Users/Shared）。主账号持有控制根，禁止构建账户写入。为每个启用的根分别部署 worker.py、worker.sb、run.sh、安装脚本、对应 plist 和只读工具链。依次使用无管理权限的 nanoci、nanodesktop、nanoarchive，各有独立 HOME 和仅本账户可写的 out，主账号有读取、清理回执权限。node/bin 提供 Node 24.22.3、pnpm 11.7.0，pnpm 链接的实际目标也必须位于 node/ 内（例如 node/lib/node_modules/pnpm/bin/pnpm.mjs）。用 worker.sb 在工作槽内验证 pnpm -v、npm -v 和 Node 解析槽位路径。桌面 rust/bin 提供完整 stable 工具链。Xcode 26.4.1，macOS 26。iOS 另需 prepare.sh、sync_inputs.py、controller.py 和 admission.py。
- 外盘模式在已启用所有权的 NanoCI 宗卷预建 ios、desktop、archive 子目录，分别对应账户持有、权限 0700。各启用根写相同 volume-uuid（卷 UUID 文本），安装前核验。内置盘保留 HOME、锁、模板和控制文件。配置卷缺失不回落内盘；不配卷时才使用内盘单槽。工作目录及缓存可重建，外盘根不可共享写入。升级前禁用路由并排空，停旧 CI，成套更换，绝不能把要求租约的 worker 与原控制器混跑。
- 从各根用主账号执行 bash install.sh ios、desktop 或 archive。已有服务须先备份、从 launchd 卸载旧 CI 定义再按新版本安装，核对账户和实际路径。主账号安装并加载 io.nano.ios-dispatch.plist，启用双槽前再在 iOS 根安装 budget.py 及加载 io.nano.ci-budget.plist。检查新鲜 out/ready 和无残留任务。controller 按 nonce 每 5 秒续租，超过 15 秒未续租由执行端独立撤出。draining 标志须等旧进程组退出且有更新的 ready 才解除。勿手动伪造 ready 或删除运行中锁。
- 主账号在 iOS 控制根设置 maintenance 文件进入维护。新任务停止接入，运行中任务退出。撤掉前确认机器资源充足。desktop-enabled 和 archive-enabled 分别与仓库变量 MINI_DESKTOP_ENABLED 和 MINI_ARCHIVE_ENABLED 配套；先启本机后启云端，回滚反向。iOS 沿用 MINI_IOS_ENABLED。路由 job 无应答约 50 秒转云，旧版桌面 busy:N 截止从 job started_at 计算，到期发转云回执，另留最多 20 秒接收余量。认领后失败或失联阻断。恢复云端时只重跑适用的缺项，保留原始结论。

#### Mini 源码缓存

在 NanoCI 的主账号私有目录 `pilot-946/sources`（0700）准备裸仓库 `repo.git`，可用已有仓库的 origin/develop 初始化。控制根及各任务工具目录安装 `source_cache.py`，使用已获外盘权限的 Python.app 加载调度器。启用前先部署各执行器与 run.sh，最后在 iOS 控制根创建 `source-cache-enabled`。移除这个标记后，新任务恢复直接下载。

调度器只取核实过的合并 SHA，复用 Git 对象并保留最近 8 份源码归档。任务通过各自控制根的一次性本机套接字接收归档，核对 SHA-256 后在原沙箱独立解包并核对提交。构建账户无需访问裸仓库。各控制根的 `source.log` 记录时间、提交、export 或 hit、耗时和字节数。传输失败回云，实际测试失败仍阻断。云端 iOS 备用作业在单独的步骤创建模拟器，后续步骤读取 GITHUB_ENV 传递的设备 ID。

#### 双槽观察与回退

只有可信主账号可原子更新下列输入，构建代码无权写。启用双槽时加载 io.nano.ci-budget 并在 iOS 控制根创建 dual-enabled。原有 io.nano.ci-observe 内存峰值采集可停用。

| iOS 控制根输入 | 数据口径 |
|---|---|
| prediction.json | 使用同类作业最近实测 ios_seconds、desktop_seconds 和 GitHub 26 的 cloud_wait_seconds。定期更新，样本过期移除。无预测按 60 秒候补，有收益时按预计剩余加 15 秒，默认上限 180，验证后可用 max_seconds 提至 220 |
| budget.json | budget.py 自动生成，每 5 秒采样 iostat 和 vm_stat，统计最近一分钟 CPU 空闲率及换出增量。拒绝陈旧数据，不手工填写 |

双槽允许两个 Desktop 或一个 iOS 加一个 Desktop。最多同时运行两项，Archive 和 Release 独占。Release 排队时不再给新 PR 分配空位，已在跑的任务继续完成。

第二个 Desktop 复用 nanodesktop 的工具链和服务。主账号创建 /Users/Shared/nano-desktop2-live，按原 Desktop 控制根配置 out 写入权限与同卷 volume-uuid，重新加载控制器。两个工作进程分别使用 NanoCI/desktop/a 和 b，独立 HOME、工作区、缓存和租约。日志在原 Desktop 的 out/last.log 和 out/second.log。移除 dual-enabled 后不再启动第二项。

第二个任务启动前要求内盘剩余至少 25 GiB、外盘大于 100 GiB、系统内存压力正常、最近 5 秒 CPU 空闲至少 10%、近一分钟平均空闲至少 25% 且无新增换出。预算缺失或过期时只接单任务。

双槽运行期间，最近一分钟换出量达到 256 MiB 且从首次观察到换出起至少 15 秒后仍有新增（窗口值下降重新计时），或外盘不超过 50 GiB 时，撤回后启动的任务，原任务继续受单任务保护。冷却 30 秒后按实时资源重新判断。系统盘低于 15 GiB、内存压力异常、双槽关键采样丢失或维护时全退。移除 dual-enabled 停止新双槽，紧急退出使用 maintenance。

调度器在 iOS 控制根保存 `guard.jsonl`，满 4 MiB 后轮换到 `guard.jsonl.1`，只留上一份。按 `jobs` 中的 PR、合并 SHA 和运行编号查找 `begin`、双槽每 5 秒的 `sample`、`stop` 和 `end`。时间为 Unix 秒。`stop` 的 `lane` 和 `reason` 记录撤回哪个任务及原因。资源决策同时记录内外盘可用 GiB、内存压力是否正常，以及有效采样的时间、CPU 空闲百分比和最近一分钟换出字节数。`low_idle_seconds` 表示连续低空闲时长。退出原因以当时的记录为准，当前的 `budget.json` 无法还原历史。日志不含租约令牌或构建输出。

用 python3 -m scripts.mini_ios.replay <包含 jobs.csv 与 mini.csv 的目录> 对照候补与转云。首轮按真实到达时间，包含候补到期及 5 秒轮询量化，未建模网络、资源压力与实际排队。先观察 GitHub 26，再做同 SHA 对照和至少十组隔离冷热重叠；实测非瓶颈继续留云。授权灰度后按七天对照首轮未获机、P90 排队、转云原因、补跑墙钟和机器资源使用情况。受信指标未接好、没有收益或无法证明覆盖一致时不扩大范围。

## 桌面候选包六轮基准

手动复测，常规 PR 和周度 RC 均不触发此命令。在仓库根使用 Node 24.22.3（含 node:sqlite）和 apps/im-server 的 ws 8.20.0。已有依赖可直接用，最小独立 checkout 可在该目录的 node_modules 放置 ws，或按仓库锁文件安装依赖。无需构建 Rust、前端、IM 或配置模型。

只用可信的通用 Solo 包，拒绝预设远程 IM 的候选。隔离目录内关闭自动更新。先对照 manifest 的 installer.sha256 和 source_commit。把完整候选复制到专属临时目录，保留资源及 seed 归档。macOS 从只读挂载的 DMG 复制 Crewden.app 到 /private/tmp 下，传 Contents/MacOS/crewden-desktop。本地 Windows 只在新建的 Windows Sandbox 内执行。把完整解包目录放在沙盒自身的临时目录下，传与 seed-archives 同级的 CrewdenDesktop.exe。不要传安装器、日常安装、开发构建或仅复制一个可执行文件。每次用新 JSON 文件名。

```sh
node tests/integration/desktop-benchmark.mjs "<临时宿主绝对路径>" "<40位源码提交>" "<新报告.json>"
node --test tests/integration/desktop-benchmark.test.mjs
```

Windows 候选在启动节点时会注册交互账号的计划任务，退出只停止任务。禁止直接在日常系统运行。使用禁止联网的 .wsb，从专用只读输入目录复制工具和候选至沙盒本地。沙盒内不配置凭据，不映射用户目录，准备好 Node、ws 和脚本后只导出 JSON。脚本检查 OS 账号 WDAGUtilityAccount 以防误操作，账号名不能证明隔离。无论成功失败都要关闭并销毁沙盒，随之丢弃任务。cleanup 仅指宿主和运行目录，discardWindowsSandboxAfterRun 提醒销毁沙盒。同机对照使用相同沙盒配置。

第二条跑轻量合同。额外设置环境变量 DESKTOP_BENCH_REPORT 指向首条报告可断言六轮结构。基准创建全新隔离目录和 Solo 用户，仅用回环模型驱动真实 inbox 和 send_message。每段三条，完成后再发，正常退出后同根重开，复核绑定、身份及所有消息。结束自动回收运行目录，候选副本和报告由调用方保管。失败保留 stage、已取得的样本和清理结果，退出非零。只统计 ok 与 cleanup 都为 true 的完整样本，另列失败数与阶段。

- freshReadyMs 含随包运行时解包、Solo 自动注册、认证与在线，reopenReadyMs 为重开至同一用户的节点上线。setupMs 包括本地模型验证保存、能力查询、绑定和角色读取。restoreMs 为重开后的绑定与历史核验。
- 逐轮从提交输入前计时。wsMs 在匹配 WS 帧抵达时记录，persistedMs 为独立 SQLite 连接每 25 ms 读到同一回复的时间，包含调度与轮询误差，不能推断物理刷盘顺序。completedMs 是轮询观察到对应回合完成的时间。控制台 wait 日志有 300 ms 轮询误差，以 JSON 为准。
- 在同机、同电源模式、相近负载、相同驱动版本下交替跑基线和候选，先各一次，出现差异再各跑至少三次。分别比较启动、绑定、第 1 和第 4 条及其余四条的中位数和范围，保留每次 JSON、驱动提交、机器标签与负载记录。headless-host 不测首窗、界面绘制或外部推理，跨机单点不设门限。

### 托管 Windows 复测

独立的 [Desktop benchmark](../../.github/workflows/desktop-benchmark.yml) 只接受手动触发。工作流进入默认分支后，在 Actions 选择 Desktop benchmark → Run workflow，选本仓 develop 或 main，输入正式版本号（不带 v）及对应标签的 40 位小写源码 SHA。也可在仓库根执行下列命令，后续版本只需更换两个参数。

```sh
gh workflow run desktop-benchmark.yml --ref develop -f version=2.12.0 -f source_sha=ea7dc5beb5740723bcdbb65bd619e447987256c8
```

只接受本仓通过官方 Actions 发布的稳定版本。校验标签、发布目标、资产上传者、GitHub 资产 SHA-256、随包清单的版本和源码、安装包摘要及大小。拒绝草稿、预发行、任意链接与 PR 产物。下载步骤独享只读令牌。后续步骤在空白 GitHub 托管 Windows VM 内静默安装，再复制带 seed 的程序目录到临时区运行同一 CLI。未发布的受信候选可按上文在本地 Mac 或一次性 Windows Sandbox 运行。

Runner 和工作流标记仅防误用，禁止在普通机器伪造。下载 Actions 产物 desktop-benchmark-<run>-<attempt> 中的 report.json，保留 14 天。计划任务随 VM 回收。托管机与个人电脑的数据分开分析。
