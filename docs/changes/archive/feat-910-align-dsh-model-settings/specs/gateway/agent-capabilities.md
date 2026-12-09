# Delta Spec: gateway / agent-capabilities

> Target: `docs/specs/gateway/agent-capabilities.md`
> Change Unit: `feat-910-align-dsh-model-settings`

## MODIFIED Requirements

### Requirement: 每模型推理能力由 Gateway 配置声明并安全上报

运维者可在 Gateway config 的 `llm.providers[].models[]` 条目配置 `reasoning: fixed`、含 `default` 与 `levels` 的 `reasoning` 可调能力，或在自定义 API 模型中通过 `reasoning_efforts` 字典声明各档位及其上游 API 参数值（`off` 为 `null` 表示关闭思考；`google-generative-ai` 协议仅接受 `minimal`、`low`、`medium`、`high` 四档且参数值与档位名相同）。对于未显式覆写推理配置的内置服务商模型（`native: true`），Gateway 通过 DSH 公开目录解析自动继承该模型内置支持的推理档位与默认项，不在下发给运行时适配器时覆写其原生参数映射，并在配置应用与运行时同样校验 `reasoning_effort` 合法性。Gateway 向 IM 统一上报可调档位（含规范顺序 `levels` 与合法 `default`，同时反映到 `/effort` 命令与 DSH worker 候选目录）、`fixed` 状态或未声明状态，不上传静态请求 body 或凭据。错误的 reasoning / `reasoning_efforts` 配置使 Gateway 在启动期或模型保存校验时拒绝生效。

#### Scenario: 配置新增或调整模型档位后 IM 无需发布即可使用
- **GIVEN** 运维者或节点 owner 通过配置文件或模型服务设置更新某节点模型的 `reasoning` / `reasoning_efforts` 配置
- **WHEN** Gateway 上线或完成配置应用且 IM 查询该节点能力
- **THEN** IM 看到该节点当前声明的可选档位（含 `off`、`minimal` 等合法档位）、推荐 default 或 fixed 状态，且 `/effort` 列表与 DSH worker 模型目录同步反映最新档位
- **AND** 其他节点仍只上报自己的配置

#### Scenario: 内置服务商模型自动继承 DSH 目录推理能力
- **GIVEN** 节点通过内置服务商配置了一个内置目录中支持可调推理的模型（未手工编写 `reasoning`）
- **WHEN** Gateway 完成验证保存或提供节点能力目录
- **THEN** Gateway 自动上报该内置模型支持的可调推理档位与推荐 default，且运行时保留内置目录原生推理参数映射，在配置同步期同样校验非法 `reasoning_effort`
- **AND** 内置目录中不支持推理的模型不伪造可选推理档位

#### Scenario: fixed 模型不接受独立推理强度
- **GIVEN** 某模型配置为 `reasoning: fixed`
- **WHEN** Gateway 收到该模型搭配非空 `reasoning_effort` 的 Agent 配置
- **THEN** Gateway 拒绝该配置而不写入本地配置

#### Scenario: 配置或已保存档位不再合法时不静默替换
- **GIVEN** Agent 的已保存推理强度不再位于其模型当前的 levels 中
- **WHEN** Gateway 要同步该配置或开始下一轮新回复
- **THEN** Gateway 明确拒绝该不兼容配置或运行，不将用户选择静默替换为另一档

### Requirement: 模型服务修改经验证后持久生效

#### Scenario: 同名上游模型分属不同服务
- **WHEN** 用户给不同服务配置相同上游模型 ID
- **THEN** 助手可以明确选择其中一个，调用使用所选服务的连接与该上游 ID，原有模型引用保持有效。

#### Scenario: 自定义 API 支持四类协议、逐模型推理等级与上游模型发现
- **WHEN** 节点收到自定义 API 的保存请求（协议为 `openai-completions`、`openai-responses`、`anthropic-messages` 或 `google-generative-ai`，模型可携带 `reasoning_efforts`），或收到只读上游模型发现请求
- **THEN** 保存前校验地址、协议、`google-generative-ai` 新建与编辑均须具备有效密钥（不注入本地占位密钥）及 `reasoning_efforts` 合法性（至少包含一个非 `off` 档位、非 `off` 参数值非空、Gemini 仅限四档固定值），验证通过后持久写入配置并同步至运行中 DSH；编辑既有模型服务时未改动的既有手写推理配置保持不变
- **AND** 只读模型发现请求通过节点本机调用上游列表接口，仅在编辑已有服务且本次 `base_url` 与原服务同源时才自动复用已存凭据（不同源绝不跨源发送旧密钥），返回候选模型列表或脱敏错误，不修改既有配置与凭据

#### Scenario: 成功编辑与失败恢复
- **WHEN** 用户修改连接地址、凭据、协议或模型能力并保存
- **THEN** 候选连接实际测试成功后才替换原配置；既有助手保持引用并在后续调用使用更新连接，刷新及节点重启后保持。
- **AND** 验证失败时返回闭集脱敏诊断错误码及安全标量信息（区分鉴权失败、路径错误、Anthropic 末尾误带 `/v1`、模型不可用、限流/额度、上游 5xx、网络不可达、超时与空响应），绝不包含 API Key、认证头或原始上游响应正文；失败或提交前取消不会使原来可用的连接变成失败候选。

#### Scenario: 拒绝旧版本与在用引用移除
- **WHEN** 提交基于旧版本的模型配置，或移除当前主模型、备用模型、默认模型隐式依赖或审批模型引用
- **THEN** 拒绝本次修改并保留有效配置，不静默替换助手选择；Agent 配置与模型服务并发保存仍不能留下悬空引用。

#### Scenario: 凭据限于执行电脑
- **WHEN** 用户提交或再次编辑 API key
- **THEN** 密钥保存在执行电脑的凭据存储中，不经状态查询返回，也不写入 IM 数据库或非敏感配置投影；空输入保留现有凭据。
