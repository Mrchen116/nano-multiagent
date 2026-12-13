# gateway/service-lifecycle.md (delta for feat-932)

## ADDED Requirements

### Requirement: 节点支持零 LLM API 启动、按需懒启动 DSH 分区与安全清理外部 CLI 及混合历史 Agent

节点服务不再要求配置文件必须存在至少一个 LLM API 服务商（`llm.providers`）才能启动、上线或报告 `ready: true`；当节点无任何 `main_runtime = "dsh"` 活跃 Agent 时，DSH 执行分区保持 `dormant` 懒分区态（不拉起子进程且不影响节点就绪、模型服务状态查询或节点升级）；DSH 分区仅在节点确实存在 DSH 主 Agent、运行 DSH 后台 Worker 或用户显式触发 LLM API 测试/登录时按需激活；永久删除外部 CLI 或曾经历 `DSH ↔ CLI` 热切换的混合历史 Agent 时，仅清理节点侧自有目录、账本与归属该 Agent 的历史会话，绝不触碰用户外部 CLI 全局安装或账号配置。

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
- **GIVEN** 一个已停止的外部 CLI 主 Agent（或曾经历 `DSH ↔ CLI` 热切换、同时留有历史 DSH 会话文件与 CLI 事件账本的混合历史 Agent）拥有节点侧 `agentHome`（含 `cli-ledger.sqlite3`、`downloads/inbox/`、临时 Dreaming 沙箱、`HostScheduler`、`HostCredentialVault`、`HostDynamicMcpProxy` 与 `RuntimeHandoffStore` 记录）及用户本机外部 CLI 全局配置目录（如 `~/.codex`、`~/.claude` 等）
- **WHEN** 管理者通过永久删除流程删除该已停止的 Agent
- **THEN** 节点优雅停止其残留外部 CLI 子进程（若有），仅将明确属于 DSH 的历史会话 ID 交由 DSH 清理链路处理（绝不将任何外部 CLI 会话 ID 误作 DSH 原生会话删除），并清理该 Agent 在节点侧的全部 CLI 账本、下载媒体、热交接记录、宿主 Cron、凭据槽、动态 MCP 挂载与事件源
- **AND** 用户本机外部 CLI 的全局安装、登录态、配置与其他 Agent 的外部 CLI 会话均保持完整不受影响
