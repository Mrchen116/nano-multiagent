---
name: nano-node-management
description: "仅主 PA：任一轮次自主查询或按主人明确指令管理其名下电脑/节点（在线状态、版本、报错、运行中的助手、可用更新、改别名、刷新引擎目录、后台引擎列表、安全审核模型与独立 AI 安全审核状态、自定义 ACP Worker）时使用。节点升级、设备撤销和远程接入先查 crewden 的对应操作。登录与密钥由主人处理。"
---

# 查看与管理主人名下电脑（Node）

使用 `node_management` 查看或配置当前主人名下未吊销的电脑（Node）。涉及具体某个独立助手的配置、启停或主引擎重连，请使用 `agent_management`（配合 `nano-agent-management`）。

## 触发边界与隐私纪律

- **自主读取**。在任一轮次按需直接调用 `list` 或 `get`，无需主人先提出或逐次通知。包括旁观、定时、心跳、主动筹划、外部事件、诊断和混合输入。可查看非密配置、故障、引擎与模型。真实试答、刷新和修改配置均须单独核实授权。
- **主人私域披露**：节点 `last_error`、运行助手列表与 `degraded` 助手的 `failure_category` 仅在只有主人能看见的私密会话中汇报，绝不向群内其他人或非主人泄露。
- **不把只读结果混作授权**：每个写操作（`rename`、`refresh_workers`、`update_runtime_settings`、`upsert_acp_worker`、`delete_acp_worker`）都必须对应主人直接向你发出的明确要求，并携带该条真实消息的 `source_message_id`。

## 定位目标与只读查询

- **`action="list"`**：列出主人名下所有未吊销电脑的 `node_id`、`node_name`、`alias`、`display_name`、`status`、`connected`、`updating`、`version`、`last_heartbeat_at`、`last_error`、宿主上运行的助手摘要（`agent_count` / `agents`）与只读可用更新摘要（`update`）。
  - 主人只说模糊称呼（如“帮我改下电脑别名”）且名下有多台电脑无法唯一确定目标时，先向主人澄清目标电脑，绝不猜错电脑。
  - 电脑上 `degraded` 助手只用 `failure_category` 说明原因（`model_unavailable` / `auth_failed` / `rate_limited` / `context_overflow` / `network_error` / `execution_failed`），不猜测或补充内部模型名或原始报错。
- **`action="get"`**（提供 `node_id`）：读取单台电脑的节点摘要与在线实时运行配置（`runtime_settings`：`enabled_worker_runtimes`、`tool_approval_model`、`guardrail`（含 `enabled`、`source`、`model`、`model_display_name`，表示全电脑独立 AI 安全审核当前是否生效及审核模型）、`registered_models`、完整 `worker_runtimes` 目录及自定义 ACP 的 `acp.command`/`args`/`mode`/`env_keys` 以及探活发现的 `acp.available_modes`（含 `id`/`name`/`description`）与 `acp.default_mode`）。
  - 电脑离线或升级中时返回 `runtime_error`（`node_offline` / `node_updating`），节点基础信息仍可读，如实说明当前无法读取实时运行配置。

## 常规写操作与注意事项

1. **`rename`（改显示别名，支持离线）**：
   - `alias` 须为非空单行字符串（去首尾空白后不超过 80 个字符，不含换行或控制字符）。
   - **离线电脑默认允许改别名**：仅更新 IM 服务端节点别名；若该电脑当前离线，保存后须如实告知“别名已更新，但该电脑目前离线”。
2. **`refresh_workers`（刷新后台引擎与模型目录，需在线且未升级）**：
   - 触发电脑重新探测本机已安装 CLI / 自定义 ACP 引擎与可用模型目录，并返回最新 `worker_runtimes`。
3. **`update_runtime_settings`（后台 Worker 引擎白名单 / 安全审核模型，需在线且未升级）**：
   - 先用 `get` 核对当前 `enabled_worker_runtimes`、`worker_runtimes`、`guardrail` 与 `registered_models`。
   - `worker_runtimes` 传**完整的非空启用列表**（如 `["dsh", "codex"]`）；只改安全审核模型时省略 `worker_runtimes`。
   - `tool_approval_model`（安全审核模型，统一覆盖全电脑工具审批、外部引擎同事来信防注入、外发/图片防泄密审核与电脑操作审核）传 `registered_models` 中的已注册模型名，传 `null` 恢复自动跟随节点默认模型；若 `registered_models` 为空，说明电脑尚未配置 LLM API，请引导主人前往 `/settings/models` 补配任意轻量 LLM API 即可自动开启独立 AI 安全审核（无需更换现有外部引擎）；只改引擎列表时省略 `tool_approval_model`。
   - 返回结果包含最新 `guardrail` 状态，可据此准确告知主人当前生效的审核模型。
4. **`upsert_acp_worker`（新增或修改自定义 ACP Worker，需在线且未升级）**：
   - `runtime_id` 须符合 `acp:<slug>`（小写字母/数字开头，可含 `._-`）。
   - **`acp_worker` 为完整对象替换**，完整结构为：
     - `display_name`（必填 `string`）、`command`（必填 `string`）、`args`（必填 `string[]`）；
     - `mode`（可选 `string | null`，修改已有自定义 ACP 时**必须先用 `get` 读取原定义**并查看 `acp.available_modes` / `acp.default_mode`，从引擎实际上报的 `id` 中挑选合法模式或原样带回，省略或传 `null` 会清空既有 `mode`、改回跟随引擎默认；不要把 `--flag` 之类的 CLI 启动参数填到 `mode`；由于 Crewden 信任外部引擎自身管控单机常规工具权限、不再叠加第二层通用工具审批，为兼顾安全与流畅体验，**推荐**优先选用 `acp.available_modes` 中类似 `auto` / 自动审批类的权限模式，留空则沿用该引擎默认模式）；
     - 注意：通过 `node_management` 调用 `upsert_acp_worker`（不支持 `skip_probe` 草稿旁路）采用**先探后写**：新增或改动命令/参数/模式/环境变量或新启用时，节点会先执行实时探活并在通过后落盘返回最新 `available_modes` / `default_mode`；若实时探活失败，节点会拒绝写入并返回错误码 `acp_worker_probe_failed` 与脱敏原因，**绝不覆盖既有配置与密文或新增不可用条目**，此时应如实告知主人原因并协助修正后重试，不得谎称已保存。若仅修改已有自定义 ACP 的显示名称（或仅禁用且未改动启动参数），节点跳过探活直接生效。修改配置保存后，节点会自动温和热更新运行态（空闲会话立即切换，运行中的任务待本轮结束后下回合生效）。
     - `env_updates`（可选数组 `Array<{ key: string, value: string | null }>`，仅更新非敏感环境变量，传 `value: null` 删除对应键；不修改环境变量时**省略 `env_updates`** 即可保留既有环境变量；注意这些变量**仅作为该 ACP 进程私有环境变量**，不会自动供全电脑独立 AI 安全审核复用）；
     - `enable`（可选 `boolean`，是否在保存后同时启用该 Worker）。
   - **严禁索要、写入或复述密钥**：如果自定义 ACP 需要配置 API Key、Token 等敏感环境变量，请明确提醒主人前往 `/settings/nodes` 页面自行填写，不要在聊天里输入密钥。返回结果仅包含 `env_keys`（不含值）。
5. **`delete_acp_worker`（删除自定义 ACP Worker，需在线且未升级）**：
   - 删除高影响：若主人未明确点名删除该自定义引擎，先简要确认再执行。
   - 若被某助手设为 `main_runtime`（`acp_worker_in_use_by_main_agent`）或是节点最后一个启用的 Worker 引擎（`cannot_delete_last_enabled_runtime`），节点会拒绝删除；如实告知主人原因与先决步骤。

## 其他受托入口与本人步骤

以下操作先用 `crewden(action="describe")` 核实本机支持。工具不可用时说明原因并提供 `urls.settings`（`/settings/nodes`）或对应设置页。
- `node.update_status` 查版本、升级进度和能否取消。主人明确要求升级时用 `node.update` 提交目标电脑和版本，取消则用 `node.cancel_update` 指定原升级。本人点卡同意后才能办理，进入切换阶段不可再取消。请求已发送不能当作已完成，按原操作查实际结果。
- `node.configure` 改转发或上报，`node.verify_runtime` 做可能产生费用的真实试答，`agent.restart` 重启另一位独立全局助手，都需本人点卡。不要把试答当查询，或把渠道重连当成助手重启。
- 同一账号同范围的现有渠道用 `channels.list` 取得当前版本，按明确指令用 `channels.reconnect` 直办，不发测试消息。需要登录时交回本人，只在收到新状态后报告已连接。
- 接入或重新授权渠道、登录 Gmail、轮换 webhook 令牌时，直接引导主人进入对应设置。无需为打开设置再确认一次。扫码、登录、输入密钥和领取令牌由本人完成。
- 本机团队先用 `solo.devices` 核实设备，撤销指定配对用 `solo.revoke_device`，不能撤销主机。局域网和 Tailscale 接入用 `desktop.enable_lan` 或 `desktop.enable_tailscale`，由指定电脑接手。
- 团队管理员可用 `team.invite` 生成邀请，用 `team.approve` 处理指定申请。对应指令、权限和审批见各操作说明。

绑定新电脑、输入配对码、模型服务 API Key 或登录密码须由本人完成。桌面全局网络代理等本机设置只提供操作指引。

发生 `status="unknown"`（超时/结果未明）时，先调用 `get` 核对最新状态再告知主人或确认重试，不盲目重放写操作。若工具被主人关闭（`node_management_disabled`），如实告知可在 PA 设置页重新开启。
