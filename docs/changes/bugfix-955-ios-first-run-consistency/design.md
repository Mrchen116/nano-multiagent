# bugfix-955 原生 iOS 首发体验补齐

对齐 incident.md，基线 de5964070。

## Changelog

- 2026-12-13，M1 补充。按已批准的签名规则重新打开同一单元，新增自动签名全引擎验收。旧版按引擎筛选的证据仅作改前基线。

## 现状分析

### 涉及范围
原生 Agents 表单、Me 模型服务和统计、RootTabs 与 Client。服务既有能力、团队和 usage 契约足够。
### 既有约束
不修改 API、模型上下文或安装包，不在手机执行 CLI，不跨线程修改。保留受限会话、PA 已发起的恢复请求与 #734 权限提示。
### 可复用能力
沿用 WorkerRuntimeCatalogItem、AgentDraft.switchMainRuntime、IMTeamProjection.isSimplified、teamDiscoveryEnabled 与 Session.usageRequest。
### 相关历史
feat-952 的 ID、签名、离开确认和角色输入不重排。3b987eb21 时手机和服务只允许 dsh/claude 自动生成。本次补充按所有主引擎开放，服务执行由 953 同步。

## 架构总览与关键决策

普通创建从 capabilities 取 API 模型，PA 从 setup.status 取有效默认 API 模型。共用按主引擎目录选择和模型校验的纯逻辑。保留当前有效引擎，否则选可用内置再按目录首个 ready_for_main 外部项，均不可用则阻止新建。不可跨引擎沿用显式模型及强度。检查有效默认模型上的强度，保留合法用户输入。PA 仅对契约可选的外部模型开放强度，保持已有请求的恢复语义。读取结果核对当前节点并阻止过期提交。编辑固定在原节点，原配置只展示，不因探测自动改写。切换后重新校验并沿用保存确认。未就绪项显示安装、登录或连接提示及所属电脑，复用原生表单与桌面模型服务代理路径。

## 接口与数据流

RootTabs 用团队投影决定发现与创建权限，并随团队状态刷新。新建精简态强制 owner_only，已绑定或恢复中的权限不重置，已有助手保持真实范围，不静默放宽。审批和成员入口保留既有管理权限判断。
PA 同一待办键、原节点继续时省略协作档位，使用服务绑定记录，避免团队转精简后显式档位被重写导致冲突。换电脑使用新键，精简态显式私有，协作态明确保留已选私有。回归覆盖公开待办遇精简续办、换机新建与私有换机。
统计 GET/PATCH 使用 application/json; usage=2。仅 active owner 且响应有 team_enabled 时提供团队选择，需 available。团队 PATCH 单独编码 scope=team，校验同一账号、角色和响应，仅合并团队结果，绝不进入本人 gate、身份清理或暂停重试。本人写入仍走原路径。串行操作、独立错误和重试，防止服务回显触发写入。重开页面 team_suspended 仍提示未保存并可重试关闭；说明团队汇总不代成员同意。看板走 canManageTeam。

### 自动签名补充设计

只按 global 工作模式判断自动签名资格，继续在现有普通助手表单和提交入口排除 PA。复用 AgentSignatureField、SignatureIntent、单行 80 Unicode 标量校验、版本冲突与保存确认。保留手写文本，包括显式空串；切换主引擎不再清除自动意图。未编辑的已有签名保留服务端选择，普通全局新建缺省或显式恢复发 signature_mode=auto。手写或显式清空发 manual 和对应 description。单线程不发 auto，不按引擎增列例外。

手机沿用已有创建、配置和 ROLE 接口，不发起独立生成请求、不拼模型提示词、不重复校验生成文本。名字与 ROLE 触发、隔离推理、明显密钥过滤和生成内容规则由 953 验收。服务新版本是全链路生成的依赖，手机可独立实测入口和写入意图。使用隔离 IM 与受控节点，若需联调则只在临时组合目录加载 953 代码，不向本分支引入其他实现。

## 契约层增量
见 specs/im/ios-client.md，归并时同步限定原有创建默认和 Solo 隐藏条件。
## 五端对齐矩阵
| 平台 | 处置 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 本次只改手机，复用相同的团队、引擎和统计契约 |
| Desktop (macOS) | platform-exempt | 仅指向既有模型服务代理设置，无宿主更改 |
| Desktop (Windows) | platform-exempt | 无宿主或发行变化 |
| iOS | native-sync | 原生构建、测试、真实模拟器及前后对照 |
| Node (macOS / Windows / Linux) | platform-exempt | 只消费已有能力与就绪原因，不改节点或 CLI |

## 本次审查安排
| 编组 | 能力 | 问题及原证据 |
|---|---|---|
| 原生契约 | change-code-review | 选择、恢复、签名、授权与 delta，核对 diff、测试和请求 |
| 手机旅程 | frontend-experience-review、product-journey-review | 专属 iPhone 17 Pro iOS 26.4 竖屏，登录、双节点普通与 PA、编辑、精简和团队恢复、审批、本人及团队设置。改前后同状态截图，录制关键创建换机与授权旅程。原图及录像在 955 本地交付目录 |

签名增量沿用原审查编组。代码核对普通全局各主引擎、手写与清空、恢复自动、切换、冲突、PA、单线程及提交值。界面与旅程使用同机型的 3b987eb21 和候选版，记录无 API 的 Codex、Claude Code、ACP 创建与编辑对照和关键操作录像。受控状态和真实上游结果分开说明。

## 风险与回退
仅回退客户端。隔离 IM 下可控节点目录用于纯订阅和网络失败，不声称真实上游推理。无需一次性部署迁移。

## Runbook for Reviewer
原生无新增常驻服务。专用模拟器用 xcrun simctl boot / shutdown 加 .run955/id 中的 UDID，xcodebuild 限定该 destination。基线和候选使用同一独立 loopback IM、测试账号、隔离数据和可控节点。使用 scripts/e2e-up.sh 与 scripts/e2e-down.sh 或为 Solo 及特定目录准备独立测试 IM 进程，实际入口、启动命令、PID 和原始证据在 .run955 交接。检查 /im/v1/auth/config 和 UI 登录，禁止生产和真机。复核后由实施者回收。

## Milestones
| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 原生首发 | Gate 2 | 单组 | src/IM/ios、iOS spec | [reviewer] 复核三项原始 Requirement 及补充签名要求、原生画面与旅程 [worker] 失效输入回归、Swift 构建测试、真实模拟器对照、授权请求与录像 |
