# im/ios-client.md (delta for feat-928)

## MODIFIED Requirements

### Requirement: iOS 原生 Global / PA Agent 设置同步后台执行引擎与单引擎模型配置

iOS 原生客户端在 Agent 创建与编辑入口消费与服务端一致的节点能力目录（含内置引擎与节点已配置的本地自定义 ACP v1 引擎 `acp:<slug>`），同步支持查看与选择所属节点已就绪的主运行引擎（`内置引擎 (LLM API)`、内置外部 CLI `Codex` / `Claude Code` / `Antigravity` 以及节点已配置的本地自定义 ACP v1 引擎）及对应模型/推理强度、按引擎隐藏不适用 DSH 专属配置、以精简层级展示 PA 风险提示（明确覆盖 PA `team` 档及 `owner_only` 向同主人 `project`/`team` 助手转发无独立披露审核），并在切换已有 Agent 主运行引擎保存前弹出原生确认弹窗；同时在 Global / PA 入口遵循原生表单渐进披露约定展示当前后台执行引擎摘要并支持进入二级视图调整允许引擎子集、默认首选与单引擎模型策略（工作/委派视图优先展示持久化的 `runtime_display_name` 快照；SingleThread 模式仅保留主运行引擎设置、不展示后台 Worker 执行引擎设置项），共享业务校验与离线保护规则见 [agents-nodes.md](../../../../specs/im/agents-nodes.md)。

#### Scenario: iOS 同步查看、定制与保护 Global / PA 后台执行引擎配置
- **GIVEN** 用户在 iOS 客户端打开在线节点下 Global / PA Agent 的创建或编辑页面（该节点已启用一个或多个本地自定义 ACP 引擎或内置引擎）
- **WHEN** 查看默认摘要或进入「后台执行引擎」二级页面调整允许引擎、默认首选或单引擎默认模型覆盖/默认推理强度/模型白名单，或在委派/工作视图查看相关任务，或遇到节点关闭/删除某引擎或节点离线
- **THEN** 表单默认展示跟随节点默认或已定制的摘要，按节点目录返回的显示名称动态呈现并允许选用节点已启用的自定义 ACP 引擎（不因内置固定列表过滤或丢失自定义引擎），提交与回显与 Web/IM 服务端契约完全一致；节点关闭/删除项与离线态给出明确提示并阻止非法保存；SingleThread Agent 页面不显示后台执行引擎入口；委派与工作视图准确展示 `runtime_display_name` 快照

#### Scenario: iOS 端同步展示与切换所属节点已就绪的外部 CLI 与自定义 ACP 主运行引擎及模型，不提供本机安装或登录入口
- **GIVEN** 用户在 iOS 客户端查看或编辑归属在线节点的 Global、PA 或 SingleThread Agent（含首次创建或已存在 Agent 的编辑页，以及 PA 管理名下助手详情）
- **WHEN** 用户在「主运行引擎」选项中查看节点支持的引擎（含节点已配置的本地自定义 ACP 引擎）并选择已就绪的引擎及其已发现模型与推理强度，或对已有 Agent 热切换主运行引擎
- **THEN** 页面按节点目录返回的 `display_name` 清晰展示各主运行引擎在所属电脑上的安装、握手与登录就绪态（未安装/未登录/ACP 握手失败项不可选并说明原因），选外部 CLI 或自定义 ACP 时隐藏不适用项并展示权限说明与 PA 对外协作风险提示（覆盖 PA `team` 档及 `owner_only` 向同主人 `project`/`team` 助手转发场景）；切换已有 Agent 主运行引擎保存前弹出原生确认 `Alert` 提示开启新上下文并遵守节点活跃任务保护
- **AND** iOS 端全程不提供任何手机本地 CLI 安装、命令行执行、自定义 ACP 命令配置或终端登录操作入口，针对 `cli_auth_required` / `cli_rate_limited` 健康态横幅引导用户在所属电脑重新登录或直接切换可用主运行引擎
