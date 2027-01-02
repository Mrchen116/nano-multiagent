import {
  AgentConfigRequestError,
  getAgentConfigRequestDetail,
  getAgentConfigRequestStatus,
} from "../agents/im-agent-config-api";

function formatAcpInUseByMainAgentError(detail: string, zh: boolean): string {
  const match = detail.match(/used as main_runtime by:\s*(.+?)\.\s*Switch/i);
  const agents = match?.[1]?.trim();
  if (agents) {
    return zh
      ? `该外部引擎正被以下助手用作主运行引擎，无法删除：${agents}。请先将这些助手切换为其他主运行引擎后再删除。`
      : `This external engine is used as main runtime by: ${agents}. Switch those assistants to another main runtime first.`;
  }
  return zh
    ? "该外部引擎正被该节点上的助手用作主运行引擎，请先切换那些助手的主运行引擎后再删除。"
    : detail || "This external engine is currently used as main runtime by an assistant. Switch that assistant first.";
}

/** Map node runtime & ACP mutation errors into localized user-facing copy. */
export function localizeNodeRuntimeError(
  err: unknown,
  zh: boolean,
  fallbackZh: string,
  fallbackEn: string,
): string {
  const code = err instanceof AgentConfigRequestError ? err.code : null;
  const status = err instanceof AgentConfigRequestError ? err.status : null;
  const detail = err instanceof AgentConfigRequestError ? getAgentConfigRequestDetail(err) : "";
  if (code === "acp_worker_in_use_by_main_agent") {
    return formatAcpInUseByMainAgentError(detail, zh);
  }
  if (code === "cannot_delete_last_enabled_runtime") {
    return zh
      ? "至少需要保留 1 个已开启的 AI 执行引擎；请先启用其他引擎后再删除此条目。"
      : "Cannot delete the only enabled AI engine. Enable another engine first.";
  }
  if (code === "acp_worker_not_found") {
    return zh
      ? "该外部引擎在节点上已不存在，请刷新查看最新列表。"
      : "This external engine no longer exists on the node.";
  }
  if (code === "node_updating" || status === 409) {
    return zh
      ? "节点正在升级切换中，请等待恢复在线后再试。"
      : "This node is currently updating; please try again once it is ready.";
  }
  if (code === "node_offline" || status === 503) {
    return zh
      ? "节点当前离线或未连接，恢复在线后可重试。"
      : "This node is currently offline; reconnect and try again.";
  }
  if (code === "unregistered_approval_model" || detail.includes("tool_approval_model is not registered")) {
    return zh
      ? "所选安全审核模型尚未在该节点注册，请切换为已注册模型或默认跟随。"
      : "The selected safety review model is not registered on this node.";
  }
  if (code === "invalid_worker_runtimes") {
    return zh
      ? "至少需要保留 1 个有效的 AI 执行引擎。"
      : "Keep at least one valid AI execution engine enabled.";
  }
  if (code === "runtime_settings_timeout" || code === "acp_worker_timeout" || status === 504) {
    return zh
      ? "节点响应超时，状态已自动回退，请稍后重试。"
      : "Request timed out while contacting this node. State has been restored; please retry.";
  }
  return detail || (zh ? fallbackZh : fallbackEn);
}

/** Determine whether a failed runtime save may already have committed on the node (timeout or lost receipt). */
export function isUncertainRuntimeSaveError(err: unknown): boolean {
  const status = getAgentConfigRequestStatus(err);
  const code = err instanceof AgentConfigRequestError ? err.code : null;
  if (code === "runtime_settings_timeout" || status === 408 || status === 504) return true;
  if (status !== null) return false;
  // Plain Error messages containing an explicit 4xx/5xx status (other than 408/504) indicate server rejection.
  if (err instanceof Error) {
    const match = err.message.match(/\b([45]\d{2})\b/);
    if (match) {
      const parsed = Number(match[1]);
      return parsed === 408 || parsed === 504;
    }
  }
  // No HTTP status (TypeError: Failed to fetch, aborted response, lost receipt): server may have already committed.
  return true;
}
