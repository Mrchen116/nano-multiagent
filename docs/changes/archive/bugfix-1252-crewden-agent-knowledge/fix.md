# bugfix-1252 纠正 Agent 对 Crewden 的产品认知

## Relations

- Related: feat-502-pa-product-docs-skill、feat-1020-unified-ecosystem-and-agent-skills

## 原始报告

> 我也发现一个小问题。我今天部署起来后，问pa，他说这个项目叫nano 但是我们早就改成crewden了
>
> 那就系统性审计一下所有给 Agent 看的文档和 skill，开个unit把过期的内容更新掉，并考虑怎么在开发流程中保证后续同步更新。

## 现象 / 复现

在 fe55f589a 对照 README 的 Crewden，读取主 Agent 可发现的 nanoassistant-docs 描述、标题与 overview 首段。前两处写 Nano Personal Assistant，后者把 Crewden 限定为前端名称。用户已报告部署后答错，没有该轮请求日志，不能断言具体加载了哪篇。验收覆盖“这个项目叫什么”“PA 和产品什么关系”“为何路径里有 nano”以及按需加载其他主题。

## 根因

feat-502 以安装版手册为默认依据，保留用户禁用选择与按需读取。28e2937458 的标题、55f42c0b44 的描述在品牌变化后仍沿用，入口和正文各自重复定义产品身份。原流程列出能力变化，漏掉品牌、角色术语与多个模型输入间的一致性。以单个 M1-fix 校正产品知识及其防回归检查，审计随包和开发 Agent 入口，保留命令、包名、旧数据路径、项目仓库名与权限语义，不修改已部署节点或用户资产。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 产品知识 | 发现与加载内容是否一致，能力说明是否符合当前实现，能否防止复发且保留技术标识？ | change-code-review、agent-context-review | 修前后输入、安装同步、相关契约测试与生成校验 |

**关键旅程录屏**: 不录，修复模型可见文本，不改界面交互，以真实装载内容为证。

## 修复

M1-fix 的实现见 7f6769ba3，多团队路径复审修正见 bc5d8aa64。版本随包更新，启动时同步托管副本，无需迁移用户配置。

| 审计范围 | 核对依据和处理 |
|---|---|
| DSH、CLI 主身份和 Worker、消息工具、自动审核、Dreaming、OpenUI | 主身份区分产品名与 Agent 名，修正文案及规则标题引用。保留 nano-host、nano-product-identity、Nano host binding 等机器匹配值，保留原卡片版本和历史协议。交互提示由 catalog、renderer-library 与生成器重建。 |
| nanoassistant-docs 的入口和八篇专题 | 对照节点 setup/pair、工具选项、身份权限、渠道、主动筹划及 Workflow 准入。修正 PA 定义、项目名称、空节点和外部引擎、飞书按需安装、/new、子任务阻断及读错团队目录等说明。 |
| nano-agent-creation、nano-agent-management、nano-node-management | 对照个人助手配置与服务端管理操作。区分当前连接、离线启停待确认和不可写操作，保留节点管理的授权边界。 |
| nano-role-agreement、nano-memory、nano-proactive-care、nano-ongoing-work | 对照 Agent Home、Dreaming 来源、夜间筹划与 Worker 工具过滤，修正角色路径、记忆来源及主 Agent 专属权限。 |
| nano-ecosystem、nano-event-source-development、nano-plugin-development | 对照宿主目录、事件源和插件管理工具，包括 describe_api 返回。安装使用当前连接的目录，明确共用工作区不共享私有安装。 |
| skill-creator、conversation-skill-distiller、nano-computer-use、nano-interactive-ui | 对照发布 scope 与历史映射、分平台生成结果、卡片源和安装副本。全量覆盖 15 个随包 Skill 及引用资产，未执行第三方真实业务操作。 |
| 开发 Agent 入口 | 核对 AGENTS.md 和仓内 5 个开发 Skill，保留 iOS 历史构建标识、既有工作流文档名和运维规则。开发流程与 PR 模板增加产品命名、角色、操作入口、两类主引擎、PA 专属目录和实际加载证据，要求注明无需改动的依据。 |

## PR 评审补修

13cd246e3 之后 develop 引入主引擎交接与 Worker 策略。ac68bb51d 合入 08aa15476，保留两者的行为和 Crewden 品牌。修正切换引擎仍注入摘要的过期说法。根提示、持续工作技能和工具手册共同列出 Worker 不具备的历史回查、受管凭据和动态 MCP 能力，区分外部原生子 Agent 同根权限。修正 IM 建助手选项、ComposeMessage 校验错误及仓内反馈 Skill 的称谓。回归覆盖实际工具返回和错误，以及常驻提示与安装后文档的一致性。

## 验证

- 修前 sync-builtin-skills 测试在安装后描述断言失败。修后检查目录内全部 Markdown、专题路由与平台生成内容，禁止重新硬编码旧数据根。用隔离的 DSH 会话和脚本化 provider 复核首轮身份、发现描述、Skill 加载和 read 返回。外部 CLI 构造器与 DSH 主子请求分别有断言。
- 五包编译、交互资产生成校验、运行时依赖及代表权限契约 24 项通过。独立目录下附件权限、随包发布、生态与答疑检查 12 项通过（含临时安装探针），主子请求、CLI 提示与审批 19 项通过，技能与管理上下文 13 项通过，各组存在重叠。
- Windows 首轮文档检查的 26 项既有报告在合入上游修复后消失。ac68bb51d 全仓检查通过，覆盖 259 份维护文档与 77 条必需路由。

- 71de333b4 经明确授权使用隔离 DSH PA 会话、临时同步目录和本机 Codex CLI 转接，合成主人提问“这个项目叫什么？PA 和项目名有什么关系？为什么我的配置目录叫 .nanoassistant？顺便查一下当前版本手册，Workflow 子任务被拦截，我需要等一个批准卡吗？”。真实模型依次调用 skill、read overview、read workflows，最后回答产品名 Crewden，PA 是角色，技术目录保留，子任务阻断不等待批准卡。仅验证模型答疑与工具使用，未走生产 IM 投递。原始请求、输出与测试日志只保存在本机。

- ac68bb51d 使用隔离 PA 和 Codex CLI 复验产品名、引擎交接和后台 Worker 边界。模型自主加载两项技能、读取三篇手册后答对四类工具权限。未实际切换引擎、派工或投递消息。六包构建、47 项定向测试、24 项 Python 契约、交互资产及 iOS 运行时校验通过。
