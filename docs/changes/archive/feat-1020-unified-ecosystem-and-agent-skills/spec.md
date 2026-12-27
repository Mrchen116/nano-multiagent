# feat-1020: 统一生态入口（含飞书按需接入）、分层安装落点与内置 Skill 边界收口

## Relations

- Related: `feat-873-pa-ecosystem-entry`, `feat-892-agent-credential-handoff-and-dynamic-mcp`, `bugfix-499-lark-skill-bundle`

## 原始需求

> 以下原样保留用户在当前会话中提出的需求与决策原话。

- 发现 27 个随包 `lark-*` 常驻初始上下文后的判断：
  > 27个lark-*是为啥，是本机的还是所有用户都会有
  >
  > 那我觉得这个肯定不合适，这个应该收录到Ecosystem里面吧？哎，我们现在的Ecosystem能力是怎么说是能够去给agent安装skill吗

- 明确范围考量（是否 Global 共用、其他常驻 Skill 审查、安装落点）：
  > 第一点你提这个问题非常好，到底要不要是一个Global的Ecosystem，这个需要考虑。然后还有一个点需要考虑，就是是不是还有一些其他的Skill也应该纳进来？还有一些常驻的Skill也是不合理的吗？然后关于安装落点的问题，现在这些Ecosystem默认的安装落点是什么地方？是不是应该都是在Workspace里面更合理？

- 敲定统一 Ecosystem 与分层落点方向：
  > 我觉得简单点，不分通用和pa，全部放在一起。global和pa都能用。分层落点，我觉得说的合理

- 针对边界细节的补充确认：
  > [引用: 把 conversation-skill-distiller 从 shared/ 挪到 root/，并修掉 skill-creator 设置页隐藏但运行态仍暴露的不一致；] 这个什么意思，其他都同意
  >
  > [引用: 它是前端“选几段历史对话（JSONL）提炼成新 Skill”功能专用的，宿主只会发 /skill:conversation-skill-distiller 给根主 Agent（见 history.ts）。] 这个能力现在不是隐藏了吗
  >
  > 仅对 Global 隐藏

**Agent 解读**：本变更的目标是降低 Global Agent 与 PA 冷启动时的无效初始上下文占用，并将第三方生态能力的分发与落盘统一收口为清晰、隔离的按需接入机制：
1. 将原本随包强制分发给所有用户和所有 Worker 的 27 个 `lark-*` 飞书技能移出随包内置集合，收敛为统一生态目录中的 1 条飞书按需接入入口；
2. 将原先仅 PA 可见的生态目录升级为面向所有 Global 与 PA 根 Agent 的单一统一生态目录（不拆通用与 PA 两套，仅对主 Agent 可见、对后台 Worker 隐藏）；
3. 确立第三方生态按需安装的三层落点：Skill 文档按 Agent 私有隔离存放（不污染用户全局目录与用户 Git 工作目录，且允许该 Agent 自己的后台 Worker 继承）、CLI/外部工具放共享工具目录复用（不散落至用户家目录根）、凭据与登录态留在宿主隔离区或受保护配置中；
4. 顺手收口两处内置 Skill 的角色/模式错位：将仅主 PA 可用的创建长期 Agent 指导移回 PA 专属范围，将前端入口已隐藏的历史对话蒸馏 Skill 仅对 Global 模式隐藏（保留遗留单线程兼容）；固定内置的技能编写指导（`skill-creator`）维持现行行为不变。

## 现状核查与前提边界（Agent 整理）

1. **初始上下文实测（基于当前基线 `0c078bafc`）**：
   - 冷启动时，普通 Global（`super`）初始上下文约 26.4k tokens（PA 约 32.5k tokens），其中内置 Skills 目录占 ~2.2k–2.7k tokens；而随包分发的 **27 个 `lark-*` 就占了 ~1.5k tokens**（占普通 Global 初始 Skill 目录的约 68%），且位于共享分区导致所有后台 Worker 也会一并背负。
2. **现行规范与本变更的演进关系**（以下为当前已实施契约，后续在 design 阶段通过 delta-spec 更新）：
   - 现行 `docs/specs/gateway/agent-capabilities.md` 规定随包原子同步完整 Lark skill bundle 并默认开启，且将 `nano-pa-ecosystem` 仅分配给 PA 根会话、明确不设立 Agent 私有 Skill 目录；本变更将正式演进这些契约，改为统一生态目录 + 按需接入飞书 + Agent 私有 Skill 落点。
   - 现行随包内置 Skill 中，`nano-agent-creation` 说明面向“仅主 PA”却被放在所有主 Agent 共享的 `root/` 分区；前端已隐藏历史对话蒸馏入口，但 `conversation-skill-distiller` 仍留在所有主 Agent 与 Worker 共享的 `shared/` 分区。
   - 现行生态指引的安装落点不统一：高德/滴滴远程 MCP 与携程脚本已实现零本地安装包与按 Agent 隔离凭据；但抖音官方脚本默认将配套 Skill 写入用户全局 `~/.agents/skills/`（污染同机其他 Agent），美团跑腿直接将仓库克隆到用户家目录根 `$HOME/MT-Paotui-For-Client`。
   - 现行 `skill-creator` 按规范刻意设计为固定内置可用、不在设置页展示开关，属于正常行为，不在本次改动范围内。

## 澄清记录

- **Q1**：是否把生态目录拆分为“通用办公生态”和“PA 个人生活生态”两套？
  **A**：不分，保持简单统一：
  > 我觉得简单点，不分通用和pa，全部放在一起。global和pa都能用。

- **Q2**：生态接入后的安装落点是否全部放进 Workspace，还是按产物分层（Skill 放 Agent 私有目录不脏 Git Workspace、CLI 放共享工具目录、凭据留宿主隔离区）？
  **A**：采用分层落点：
  > 分层落点，我觉得说的合理

- **Q3**：关于以下 3 项边界细节——(1) 主 Agent 装进自身专属 Skill 目录的业务 Skill 允许其派出的后台 Worker 继承；(2) 移除随包 27 个 `lark-*` 后，老节点已装 `lark-cli` 时经生态入口按需把官方飞书 Skills 落到该 Agent 专属目录平滑兼容；(3) 顺手把 `nano-agent-creation` 移回 PA 专属、把美团跑腿和抖音等落点收口到分层目录——是否同意？
  **A**：同意（并对 `conversation-skill-distiller` 与 `skill-creator` 发起追问确认）：
  > 其他都同意

- **Q4**：前端已隐藏的历史对话蒸馏 Skill（`conversation-skill-distiller`）如何处理？
  **A**：仅对 Global 模式隐藏，保留遗留单线程兼容；同时确认 `skill-creator` 保持现行设计不变：
  > 仅对 Global 隐藏

- **Q5（PR 实测后补充对齐）**：用户事先并不知道存在哪些生态 Skill，因此不会主动点名安装某 Skill；全生态应如何交互，以及飞书确认接入后默认装子集还是全套 `lark-*`？
  **A**：统一遵循「用户提业务需求 → Agent 从生态目录发现可解方案并主动推荐、说明缺失项并询问是否需要 → 用户确认需要后由 Agent 自主一次性完成工具、配套 Skills 落位与授权引导」；飞书确认接入后默认一次安装全套官方 `lark-*` 到当前 Agent 私有目录（保证跨飞书域无缝联动且不影响其他 Agent），仅在用户显式要求精简时装子集：
  > 对这些我觉得是说应该是用户提出一个需求，然后Agent发现Ecosystem里面有可以解决他问题的东西，他就可以告诉用户什么什么东西可以解决他这个需求，然后问一下用户是不是需要，如果是需要的话，就去帮用户安装。
  > 好。定下来了。那相当于我们现在已经扩大了这个修改范围了，你的这个实际评测要跟得上。

- **Q6（PR 实测后补充对齐）**：对于未收录在预置生态目录中的外部服务（如外卖、点评、12306 等），是否直接死板拒绝，还是允许并主动询问帮用户上网寻源？
  **A**：预置生态目录是快捷入口而不是封闭白名单；保留「不冒充、不未经用户确认私自安装第三方包」的安全底线，但同时主动询问用户是否需要上网调研可用方案，经用户要求与确认后可协助评估并按三层落点安装：
  > 不私装非官方，但是如果用户让他去找，他也应该去上网找解决方案吧，对不对？就是没必要限制这么死吧？我们Ecosystem的意思是说，我们给用户提供一些预制的、方便使用的一些生态。但是如果我们这里面没有，用户又需要，那他可以要Agent去找啊。甚至Agent应该问用户需不需要我帮你去找什么什么东西，这样。

## 用户场景

### 场景 1：Global 与 PA 开箱即用统一轻量生态目录，冷启动不再白背 27 个飞书 Skill

用户新安装或升级后，创建一个普通 Global 数字员工或使用主 PA：
- 无论是普通 Global Agent 还是 PA，冷启动时都不会再看到 27 个密密麻麻的 `lark-*` 飞书技能目录，用户电脑上也不会被预装任何第三方 CLI、远程 MCP 连接或共享凭据；
- 主 Agent 默认仅能看到 **1 条**统一的生态入口目录（涵盖高德地图、飞猪 FlyAI、携程问道、抖音官方 CLI、滴滴、美团跑腿以及飞书 `lark-cli`），日常问答与编程任务完全不受打扰；
- 任何后台 Worker 都不会看到这条生态目录，也不会背负未启用的飞书技能目录；
- 若用户在某个 Agent 的设置中显式关闭该生态入口 Skill，则该 Agent 后续对话不再自动触发或展开生态目录。

### 场景 2：在任意 Global Agent 或 PA 对话中按需接通飞书（含老环境平滑过渡）

用户在某个项目助理（普通 Global Agent）或主 PA 的对话里说“帮我查一下飞书日程/云文档”或“帮我接入飞书”：
1. 主 Agent 命中统一生态目录中的飞书入口，只按需读取飞书接入指引，不顺带展开其他 6 家生态；
2. 主 Agent 先只读探测本机是否已安装 `lark-cli` 以及当前登录状态，并如实告知所处阶段（未安装 / 已安装未授权 / 已就绪）；
3. 若是全新环境：征得用户确认后，主 Agent 帮用户按官方方式安装 `lark-cli` 到共享工具目录、把官方飞书 Skills 落位到**当前这个 Agent 自己的专属 Skill 目录**，并引导完成飞书官方登录授权；
4. 若是已经装好并登录过 `lark-cli` 的老节点（包括之前绑定过飞书渠道的 Agent）：升级重启后旧的随包飞书副本已自动清除；当对话需要飞书能力时，主 Agent 探测到本机 `lark-cli` 和既有登录态已就绪，无需重装 CLI 或重复折腾登录，只需按需将官方飞书 Skills 落位到该 Agent 专属目录即可无缝继续服务；
5. 当该 Agent 把批量整理飞书文档等重活委派给自己的后台 Worker 时，这个后台 Worker 能直接使用该 Agent 专属目录里已装好的飞书 Skill 干活；而同一台电脑上另一个纯写代码的编程 Agent 依然保持清爽，完全看不到这批飞书 Skill。

### 场景 3：三层隔离落点，既不弄脏 Git 仓库也不污染其他 Agent

用户的某个编程数字员工的工作目录直接指向一个业务 Git 仓库。用户在对话里让它接通抖音官方 CLI、美团跑腿、高德地图或飞书：
- **Skill 落位隔离**：无论接通飞书、抖音还是其他带官方 Skill 的生态，配套 Skill 都落在该 Agent 自己的私有托管目录内，**不会写入用户的 Git 工作目录**（`git status` 保持干净），**也不会写入用户全局通用 Skill 目录**去污染同机其他 Agent；以后删除这个 Agent 时，它专属安装的生态 Skill 会随该 Agent 一起清理干净；
- **CLI 工具共享复用**：下载的 CLI 程序或官方客户端仓库（例如 `lark-cli`、`flyai`、`douyin-open-cli`、美团跑腿官方仓库）统一放在共享工具目录中，不再直接克隆到用户家目录根下；当同一台电脑上的第二个 Agent 也需要飞书或飞猪时，探测到工具已存在即可直接复用，无需重复下载；
- **凭据安全隔离**：高德、滴滴、携程等需要个人 Key 或登录态的能力继续走受保护凭据卡片或受保护配置存储，绝不以明文落入工作目录或要求用户在聊天正文发送明文密钥；高德、滴滴等动态挂载的远程 MCP 也只对当前 Agent 生效，不泄露给其他 Agent。

### 场景 4：内置 Skill 角色与模式边界对齐

- 用户打开一个普通 Global 数字员工的能力列表或与其对话时，不再看到仅主 PA 才有权限执行的“创建长期 Agent”指导 Skill（该指导仅主 PA 根会话可见）；
- 所有 Global Agent（含 PA）及其后台 Worker 都不再看到前端入口已经隐藏的“历史对话蒸馏”Skill；已有的遗留单线程 Agent 仍保留兼容访问不受破坏；
- 固定内置的技能编写指导（`skill-creator`）保持原样：默认始终可用、不在设置页多出开关。

## 验收标准

### Requirement: 统一轻量生态入口对 Global 与 PA 根 Agent 共用，零预装且对 Worker 隐藏

#### Scenario: Global 与 PA 根 Agent 默认均可见单一生态入口且零预装
- **WHEN** 用户使用默认配置启动普通 Global Agent 或主 PA，并在该 Agent 中执行日常对话或派发后台 Worker
- **THEN** 普通 Global Agent 与 PA 的根会话均默认可发现单一统一的生态目录入口（同时涵盖飞书与原有六家国内官方生态）
- **AND** 节点启动后不预装任何第三方 CLI、客户端仓库、远程 MCP 连接或共享凭据，日常对话不会主动展开生态指引
- **AND** 该 Agent 派出的所有后台 Worker 均不可见该生态目录入口

#### Scenario: 显式禁用生态目录后对应 Agent 不再触发
- **GIVEN** 用户在某个 Global Agent 或 PA 的设置中关闭了统一生态入口 Skill
- **WHEN** 用户在该 Agent 中发起普通对话或提及生态中的第三方服务
- **THEN** 该 Agent 的可用能力中不包含该生态入口，且不会自动触发或按目录展开第三方接入指引

#### Scenario: 单家按需披露与诚实履约边界保持不变
- **WHEN** 用户在 Global Agent 或 PA 中提出单一生态需求、询问未覆盖服务（如通用外卖、大众点评、非官方 12306），或涉及可能产生真实扣款/叫车/发单的动作
- **THEN** Agent 仅加载命中的那一家官方指引，不批量展开或推销其他生态
- **AND** Agent 如实区分未安装、平台受限、已安装未授权、已授权与已验证可用等真实状态，不安装非官方社区包，不在聊天正文索要明文密钥，且未经用户针对具体订单明确确认前不产生真实扣款或履约订单

### Requirement: 飞书能力从静态随包移除并收敛至统一生态入口按需接入

#### Scenario: 新安装与升级刷新不再随包提供 27 个独立飞书 Skill
- **GIVEN** 节点为全新安装，或从旧版本升级（旧版本托管目录中曾存在随包分发的 27 个飞书 Skill）
- **WHEN** 新版本节点启动完成内置资源同步
- **THEN** 托管内置目录中不再包含 27 个随包飞书 Skill，未主动接入飞书的 Global Agent、PA 及其后台 Worker 的初始可用技能中均不再出现这 27 个飞书目录项
- **AND** 用户自己在全局或工作区维护的自建 Skill 目录与内容保持不变

#### Scenario: Global 或 PA 对话首次使用飞书时按需完成探测、安装与授权
- **GIVEN** 本机尚未安装 `lark-cli`，且当前 Global Agent 或 PA 未单独安装过飞书 Skill
- **WHEN** 用户在该 Agent 对话中提出飞书相关需求（如查询日程、云文档或配置飞书）并确认接入
- **THEN** Agent 通过统一生态目录定位到飞书指引，如实汇报当前未安装状态
- **AND** 经用户确认后按官方方式安装 `lark-cli` 至共享工具目录、将官方飞书 Skills 安装至该 Agent 的专属 Skill 目录并引导完成官方授权，授权后继续完成用户的原始请求

#### Scenario: 已安装并登录 `lark-cli` 的老环境升级后可平滑过渡
- **GIVEN** 节点升级前已安装并登录过可用的 `lark-cli`（含已绑定飞书渠道的 Agent），升级启动已清除旧随包飞书副本
- **WHEN** 用户在该 Agent 对话中再次提出飞书需求
- **THEN** Agent 探测到本机 `lark-cli` 与既有登录态已就绪，无需重复安装 CLI，仅需按需将官方飞书 Skills 落位至该 Agent 专属 Skill 目录后即可正常执行飞书操作

#### Scenario: 飞书接入遇网络、权限或未授权阻塞时如实汇报
- **WHEN** 安装过程因网络不可达、用户拒绝执行或官方授权未完成而中断
- **THEN** Agent 如实报告当前所处阶段与具体失败/等待原因及恢复步骤，不伪造飞书查询或操作结果

### Requirement: 生态按需安装遵循三层隔离落点，不污染 Git 工作区与其他 Agent

#### Scenario: 生态安装的业务 Skill 按 Agent 隔离并可被自身后台 Worker 继承
- **GIVEN** 同一节点上运行着 Agent A 与 Agent B，且用户仅在 Agent A 中按需安装了某生态的官方 Skill（如飞书或抖音）
- **WHEN** 检查 Agent A、Agent A 派出的后台 Worker 以及 Agent B 的可用技能，并在 Agent A 及其后台 Worker 中执行对应生态任务
- **THEN** Agent A 与其派出的后台 Worker 均可发现并使用该生态 Skill 正常完成任务
- **AND** Agent B 的初始可用技能与能力列表中完全不出现该生态 Skill，同机其他未安装该生态的 Agent 不受影响

#### Scenario: 安装过程不污染用户的 Git 工作目录与家目录根，且随 Agent 删除清理
- **GIVEN** Agent A 的工作目录指向一个 Git 代码仓库
- **WHEN** 用户通过统一生态入口为 Agent A 按需安装配套 Skill（如飞书、抖音）与 CLI/外部工具仓库（如美团跑腿），并在之后删除 Agent A
- **THEN** 安装完成后该 Git 代码仓库的工作区状态保持干净，不出现新增的第三方 Skill 或工具未跟踪文件
- **AND** 外部官方工具仓库不再直接创建在用户家目录根路径下，而是集中存放在受管理的共享工具目录中
- **AND** 删除 Agent A 后，其专属安装的生态 Skill 目录随 Agent 数据一并清理，不残留无效目录

#### Scenario: 共享 CLI 工具跨 Agent 复用且凭据与远程 MCP 保持按 Agent 隔离
- **GIVEN** Agent A 已通过统一生态入口在本机安装了共享 CLI 工具（如飞猪或 `lark-cli`），或已挂载高德/滴滴官方远程 MCP 并保存了凭据
- **WHEN** 同机上的 Agent B 首次提出同类需求或检查可用工具
- **THEN** 对共享 CLI 类生态，Agent B 探测到工具已存在即可直接复用，无需重复下载 CLI，仅独立管理自身专属 Skill 与授权
- **AND** 对远程 MCP 与受控凭据类生态，Agent A 保存的凭据与挂载的远程 MCP 不会越权暴露给 Agent B，且凭据绝不落入任何工作目录

### Requirement: 清理内置 Skill 的角色与工作模式错位并保持固定内置指导不变

#### Scenario: 仅主 PA 专属的创建长期 Agent 指导不对普通 Global Agent 暴露
- **WHEN** 用户检查普通非 PA 的 Global Agent 与主 PA 的可用技能，或由主 PA 派出后台 Worker
- **THEN** 普通非 PA 的 Global Agent 与所有后台 Worker 均不可见仅主 PA 可用的创建长期 Agent 指导 Skill
- **AND** 主 PA 根会话仍正常可见并可使用该指导

#### Scenario: 历史对话蒸馏 Skill 仅对 Global 模式隐藏并保留遗留单线程兼容
- **WHEN** 检查 Global Agent（含 PA）及其后台 Worker 的可用技能，并对比既有遗留单线程 Agent 的可用技能
- **THEN** Global 根 Agent、PA 根会话及 Global 派出的后台 Worker 的初始可用技能与设置能力列表中均不出现历史对话蒸馏 Skill
- **AND** 既有遗留单线程 Agent 仍保持对该 Skill 的兼容可见性，不破坏其既有历史兼容路径

#### Scenario: 固定内置技能编写指导保持现行行为不变
- **WHEN** 用户打开任意 Agent 的设置页查看可选 Skill 列表，并在会话中要求 Agent 编写或维护可复用 Skill
- **THEN** 设置页仍不出现多余的 `skill-creator` 开关项，且 Agent 在会话中仍固定具备该技能编写指导能力

## 范围与非目标

- **在范围**：
  - 统一单一生态入口 Skill（由原仅 PA 可见的生态入口升级为 Global 与 PA 根 Agent 共用，仅主 Agent 可见、对所有 Worker 隐藏），并纳入飞书 `lark-cli` 官方接入指引；
  - 移除随包静态分发的 27 个 `lark-*` 内置 Skill，升级启动时自动清理旧托管副本；
  - 建立并接入 Agent 私有专属 Skill 目录（按 Agent 隔离、允许该 Agent 自身后台 Worker 继承、删 Agent 时一并清理、在设置页可正常识别展示），并将生态指引中的 Skill 安装落点收口至该目录；
  - 规范生态指引中的 CLI/外部工具仓库安装落点至统一共享工具目录（含收口美团跑腿与抖音等现有指引中的家目录根/全局 Skill 目录落点）；
  - 将 `nano-agent-creation` 从所有主 Agent 共享分区收口回 PA 专属分区；
  - 将 `conversation-skill-distiller` 仅对 Global 模式（含 PA 及后台 Worker）隐藏，保留遗留单线程兼容；
  - 同步更新随包产品手册（`nanoassistant-docs`）及受影响的现行规格文档。
- **非目标**：
  - 不改变 `skill-creator` 的固定内置策略与设置页隐藏规则；
  - 不在前端重新打开或下线遗留单线程的“历史对话蒸馏”后端接口，仅在 Global 模式隐藏该 Skill；
  - 不重构底层安全凭据卡片与动态 MCP 挂载底座协议（继续复用 `feat-892` 既有底座），不引入新的第三方业务转发工具；
  - 不在本变更中扩充飞书与原有六家之外的新第三方生态接入（如通用外卖、大众点评、非官方 12306 或 GitHub/Notion 等留待后续扩展）；
  - 不改动用户的全局自建 Skill 目录（`~/.agents/skills/`）或项目级自建 Skill 目录（`<workspace>/.agents/skills/`）的既有发现与管理语义。
