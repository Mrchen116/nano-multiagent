# Gateway Service Lifecycle Specification (delta for feat-1216)

## MODIFIED Requirements

### Requirement: Agent 永久删除只清理目标独占数据，并以持久结果确认

#### Scenario: 完成已确认的清理
- **GIVEN** 产品确认目标普通、Global 或个人助手 Agent 已停止，所有者授权永久删除
- **WHEN** 节点确认完成删除
- **THEN** 该 Agent 的独占原生会话、子会话、轨迹、执行记录及自动触发已移除，旧会话无法继续或恢复
- **AND** 一并清理该 Agent 独占的 `~/.nanoassistant/agents/<agent_id>/` 私有目录，并按原确认结果删除或保留专用默认工作台；外部代码仓或与其他 Agent 共享的 workspace、其他 Agent 私有目录及共享资源完整保留

#### Scenario: 永久删除个人助手时关闭并清理专属个人助手分区与恢复消费者
- **GIVEN** 一个运行在节点上的个人助手（使用独立 DSH 个人助手分区、外部 CLI 主运行引擎或曾经历 `DSH ↔ CLI` 热切换的混合历史）已完成停用确认并收到永久删除指令
- **WHEN** 节点执行该个人助手的永久删除流程
- **THEN** 节点在目标已确认停稳前提下不触碰其他 Agent 所在的普通分区，先注销该个人助手分区对应的恢复/知识/工作流定时消费者并完整关闭卸载其专属运行时分区子进程，再清理该个人助手专属分区目录、`agentHome`、定时任务、凭据槽、动态 MCP 挂载、外部通道、事件源及本地配置登记
- **AND** 同节点上其他正在运行的普通或 Global Agent 以及用户本机外部 CLI 全局配置均不受影响；全部清理确认完成后节点才上报删除完成

#### Scenario: 节点通过能力协商声明个人助手删除支持
- **WHEN** 支持个人助手永久删除的节点向 IM 注册连接
- **THEN** 节点在注册能力中声明个人助手删除支持；未声明该能力的旧节点在个人助手删除查询、重试与重连补发路径均被识别为需要升级电脑端，不向旧节点下发会导致拒绝的个人助手删除指令

#### Scenario: 中断后的重试
- **WHEN** 已确认的清理因中断或失败重试
- **THEN** 节点保留禁止目标运行的状态，按已确认范围继续，未确认清理完成时返回等待或失败原因
- **AND** 重启不重新创建或注册已删除的身份

#### Scenario: 同节点的其他 Agent 持续运行
- **GIVEN** 目标 Agent 已确认停止，同节点其他 Agent 正在执行
- **WHEN** 节点清理目标 Agent 的数据
- **THEN** 清理可与其他 Agent 的执行并行完成，共享运行时持续服务，其他 Agent 的在途执行、接收新工作及读取历史继续按原路径进行

#### Scenario: 删除共用代码仓的一个 Agent 不影响另一 Agent 与仓库
- **GIVEN** Agent A 与 Agent B 共享同一代码仓目录
- **WHEN** 永久删除 Agent A
- **THEN** 仅清理 `~/.nanoassistant/agents/<agentA>/` 与其独占会话记录，代码仓及 Agent B 的 `~/.nanoassistant/agents/<agentB>/` 与插件状态完好无损

### Requirement: 节点支持零 LLM API 启动、按需懒启动 DSH 分区与安全清理外部 CLI 及混合历史 Agent

节点服务不再要求配置文件必须存在至少一个 LLM API 服务商（`llm.providers`）才能启动、上线或报告 `ready: true`；当节点无任何 `main_runtime = "dsh"` 活跃 Agent 时，DSH 执行分区保持 `dormant` 懒分区态（不拉起子进程且不影响节点就绪、模型服务状态查询或节点升级）；DSH 分区仅在节点确实存在 DSH 主 Agent、运行 DSH 后台 Worker 或用户显式触发 LLM API 测试/登录时按需激活；永久删除外部 CLI 或曾经历 `DSH ↔ CLI` 热切换的混合历史 Agent（含个人助手）时，仅清理节点侧自有目录、账本、专属历史分区目录与归属该 Agent 的历史会话，绝不触碰用户外部 CLI 全局安装或账号配置。

#### Scenario: 无任何 LLM API 配置的节点正常启动就绪并保持零 DSH 进程
- **GIVEN** 节点的 `config.yaml` 中 `llm.providers` 为空（无任何 API Key），本机已安装并登录至少一个受支持的外部 CLI（或暂未安装等待用户在引导页接入）
- **WHEN** 运维者、Desktop 或自动启动脚本启动节点服务并连接 IM 服务，或查询本机就绪态、`configuration.catalog` 与 `model.setup(action="status")`
- **THEN** DSH 分区维持 `dormant` 态且整体 `RuntimePartitions.available === true`、本机状态上报 `ready: true`，整个节点进程树不拉起任何 DSH 子进程
- **AND** 节点直接响应内置 API 服务商静态目录与三家 CLI 认证就绪目录，所有配置为外部 CLI 主运行引擎的 Agent 可正常收发消息、执行定时任务、派发一级 Worker 与运行沙箱 Dreaming

#### Scenario: 节点内首次新增或切入 DSH 主 Agent 时按需懒启动 DSH 分区，全部切出后自动收敛回 dormant
- **GIVEN** 一个已零 API 启动的节点随后补充了 LLM API 服务商并新建了 `main_runtime = "dsh"` 的主 Agent，或将已有外部 CLI Agent 热切换至 `dsh`
- **WHEN** 该 DSH 主 Agent 完成配置应用并进入就绪态
- **THEN** 节点按需激活 DSH 执行分区并正常承载该 DSH 主 Agent，`model.setup.*` 仅向活跃 DSH 分区广播，DSH 与外部 CLI 主 Agent 互不干扰地共存于同一节点
- **AND** 若节点内全部 `dsh` 主 Agent 随后均被停用、删除或热切换为外部 CLI（且无运行中的 DSH 后台 Worker），DSH 分区在空闲收敛后安全回到 `dormant` 态，不破坏任何运行中的外部 CLI 主 Agent 也不导致节点变为不可用

#### Scenario: 永久删除外部 CLI 或混合历史 Agent 时两路安全清理且不破坏外部 CLI 本机账号配置
- **GIVEN** 一个已停止的外部 CLI 主 Agent（含个人助手，或曾经历 `DSH ↔ CLI` 热切换、同时留有历史 DSH 会话文件/历史个人助手分区目录与 CLI 事件账本的混合历史 Agent）拥有节点侧 `agentHome`（含 `cli-ledger.sqlite3`、`downloads/inbox/`、临时 Dreaming 沙箱、`HostScheduler`、`HostCredentialVault`、`HostDynamicMcpProxy` 与 `RuntimeHandoffStore` 记录）及用户本机外部 CLI 全局配置目录（如 `~/.codex`、`~/.claude` 等）
- **WHEN** 管理者通过永久删除流程删除该已停止的 Agent
- **THEN** 节点优雅停止其残留外部 CLI 子进程（若有）；对普通或 Global Agent 仅将明确属于 DSH 的历史会话 ID 交由 DSH 清理链路处理（绝不将任何外部 CLI 会话 ID 误作 DSH 原生会话删除）；对外部 CLI 或混合历史个人助手则直接关闭/回收其专属历史个人助手分区目录而不启动多余的 DSH 进程，并清理该 Agent 在节点侧的全部 CLI 账本、下载媒体、热交接记录、宿主 Cron、凭据槽、动态 MCP 挂载与事件源
- **AND** 用户本机外部 CLI 的全局安装、登录态、配置与其他 Agent 的外部 CLI 会话均保持完整不受影响
