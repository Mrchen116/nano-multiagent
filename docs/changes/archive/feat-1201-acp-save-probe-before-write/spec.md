# feat-1201: 自定义 ACP 引擎保存前实时探测与无损编辑体验

## 原始需求与澄清记录

- **原始问题来源**：Windows/架构缺陷校对项 `DEC-03b`（外部报告 07 + 本仓全仓扫描 P0-1）。
- **用户原话（澄清与拍板）**：
  - 用户：「我不是特别关注你后端是什么样的，我比较关注用户体验是什么样的。」
  - 用户：「OK，那从商业产品的角度，你觉得体验A是最佳的体验，是吗？」
  - 用户：「OK，那就按这个丝滑的体验来。」
- **Agent 解读与对齐结论**：
  1. **编辑已有引擎时的无损体验（体验 A）**：编辑已有正常自定义 ACP 引擎的启动/连接参数（命令、参数、运行模式、环境变量）或尝试启用已禁用引擎时，点击保存若实时连接探测失败，**绝不覆盖磁盘上原本可用的配置与密文**，也不将其改坏或停用；弹窗保持打开、保留用户输入并展示清晰失败原因，用户可原地修改重试，或点击「取消」全身而退，原引擎照常工作。
  2. **新建引擎时的干净列表体验（体验 A）**：新建自定义 ACP 引擎并点击「保存并启用」（非草稿）时，若实时连接探测失败，**不向配置和列表写入坏条目**；弹窗保持打开并保留输入，用户可原地修改后重试、点击「取消」保持列表干净，或通过弹窗中既有的「存为草稿（暂不启用）」按钮显式保存未启用草稿。
  3. **仅修改显示名称的丝滑体验**：编辑已有自定义 ACP 引擎时，若用户**仅修改显示名称**（未变更 `command`、`args`、`mode`、环境变量，且未将禁用引擎切为启用），不因外部进程临时不可用或断网而阻塞保存，直接完成改名并正常关闭弹窗。

## 现状与根因

- 当前 `apps/node/src/worker-catalog-service.ts::applyNodeAcpWorkerUpsert` 与 `apps/node/src/local-admin.ts::upsertLocalNodeAcpWorker` 在非草稿（`skip_probe !== true`）保存路径中，先调用 `configuration.upsertAcpWorker()` 写入 `config.yaml` 与 `acp-worker-secrets.json`，随后才调用 `workerModelCatalog.refresh()` 跑实时探测。
- 导致两个用户可观察缺陷：
  1. 编辑已有正常引擎并误改参数保存失败时，磁盘配置与密钥已被坏配置覆盖，即使用户取消关闭弹窗，原引擎也已损坏不可用；
  2. 新建引擎点击「保存并启用」探测失败时，配置与列表已落入一条 `enabled: true` 但不可用的脏记录；
  3. 编辑已有禁用/离线引擎仅修改显示名称时，不仅会触发多余的实时探测，且前端 `CustomAcpWorkerModal` 因 `catalogItem.available === false` 阻止弹窗关闭。
- 相关 current spec：`docs/specs/gateway/agent-capabilities.md`（`### Requirement: 节点支持在线与本地管理自定义 ACP v1 执行引擎、密文隔离与零 Token 探测`）。

## 需求与验收标准

### Requirement: 非草稿保存自定义 ACP 引擎前必须通过实时探测，失败不破坏已有配置或产生脏条目

#### Scenario: 编辑已有可用自定义 ACP 引擎时改动启动参数但探测失败
- **GIVEN** 节点已配置一个可用的自定义 ACP 引擎（含既有 `command`、`args`、`mode` 与密文环境变量）
- **WHEN** 用户编辑其启动命令、参数、运行模式或环境变量并点击「保存修改」，而新配置的实时 ACP v1 探测失败
- **THEN** 节点拒绝写入 `config.yaml` 与 `acp-worker-secrets.json`，返回 `422`（`code: "acp_worker_probe_failed"`）与脱敏后的清晰失败详情
- **AND** 原有配置、密文与可用状态保持完好无损；前端编辑弹窗保持打开、保留用户刚修改的表单内容并展示失败原因，用户点「取消」后原引擎照常可用

#### Scenario: 新建自定义 ACP 引擎点击「保存并启用」时实时探测失败
- **GIVEN** 用户在新建自定义 ACP 引擎流程中提交非草稿保存请求（`skip_probe !== true`）
- **WHEN** 实时 ACP v1 探测失败（如命令缺失、握手失败、超时或模式不受支持）
- **THEN** 节点不向 `config.yaml`、`acp-worker-secrets.json` 或模型缓存写入该条目，返回 `422`（`code: "acp_worker_probe_failed"`）与脱敏失败详情
- **AND** 前端弹窗保持打开、保留输入并展示失败原因；用户通过既有的 `skip_probe: true` 草稿路径仍可显式保存为未启用草稿

#### Scenario: 非草稿保存实时探测通过后原子落盘并复用本次探测结果
- **GIVEN** 用户新建启用或修改连接参数保存自定义 ACP 引擎，且保存前实时探测返回可用（`ready` 或 `no_models`）
- **WHEN** 节点收到保存请求
- **THEN** 节点原子写入 `config.yaml` 与 `acp-worker-secrets.json`，直接复用本次已通过的探测结果写入目录缓存（避免重复拉起第二次外部探测进程），热更新所有活跃运行分区并通知前端关闭弹窗、展示最新可用状态

#### Scenario: 编辑已有自定义 ACP 引擎时仅修改显示名称不触发离线阻塞
- **GIVEN** 节点已存在某个自定义 ACP 引擎（无论其当前是否在线或处于离线/草稿状态）
- **WHEN** 用户仅修改 `display_name`（未改动 `command`、`args`、`mode`、环境变量，且未将禁用引擎新切为启用）并点击「保存修改」
- **THEN** 节点跳过实时连接探测直接原子更新 `display_name` 并同步目录与运行分区，前端弹窗正常关闭并展示新名称

## 范围与非目标

- **范围**：
  - 节点在线控制面（`apps/node/src/worker-catalog-service.ts`、`apps/node/src/worker-models.ts`）与本机离线管理面（`apps/node/src/local-admin.ts`）；
  - IM 服务端控制面错误码透传（`apps/im-server/src/node-control-helpers.ts`）；
  - Web 与 Desktop 共用的 `CustomAcpWorkerModal` 保存失败留页与仅改名顺滑关闭逻辑（`src/IM/frontend/src/features/settings/nodes/custom-acp-worker-modal.tsx`）；
  - 同步更新 `docs/specs/gateway/agent-capabilities.md` 与对应后端/前端自动化测试。
- **非目标**：
  - 不改变 `skip_probe: true` 草稿保存契约及 PA 禁止 `skip_probe` 的安全规则；
  - 不改变自定义 ACP 弹窗既有两步新建/单页编辑的视觉排版，不新增新的 HTTP 路由或 RPC 方法名。
