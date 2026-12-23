import type { DesktopLocalInspectResponse } from "@nano/product-contracts/desktop-local";
import { Link } from "react-router-dom";
import { openDesktopNetworkProxyDialog } from "./desktop-network-proxy-dialog";

type Diagnostics = NonNullable<DesktopLocalInspectResponse["diagnostics"]>;

export function hasLocalIssues(status?: Diagnostics) {
  return Boolean(status && (status.relay || status.work || status.quarantined || status.inspections.length));
}

/** Show the affected operation beside the existing service controls. Refresh is read-only. */
export function DesktopNodeDiagnostics({ status, nodeId, agents, text, onDetails, onGuide, refresh, busy, online }: {
  status: Diagnostics;
  nodeId: string;
  agents: DesktopLocalInspectResponse["agents"];
  text(zh: string, en: string): string;
  onDetails?: () => void;
  onGuide?: () => void;
  refresh(): void;
  busy: boolean;
  online: boolean;
}) {
  const relay = {
    retrying: text("这台电脑暂时连不上 IM，正在自动重连。请检查网络或代理设置。", "This computer can’t reach IM. It’s reconnecting automatically. Check the network or proxy settings."),
    recovering: text("已连上 IM，电脑服务仍在恢复。", "Connected to IM. Local services are still recovering."),
    rejected: text("服务器拒绝了这台电脑的连接，自动重连已停止。请检查电脑绑定和其他正在运行的节点。", "The server rejected this computer’s connection. Automatic retries stopped. Check the pairing and other running nodes."),
    upgrade_required: text("当前 IM 服务版本不兼容。请联系管理员升级 IM 后再重启本机服务。", "The IM server is incompatible. Ask an administrator to update IM before restarting the local service."),
  };
  const operations = {
    catalog: text("能力读取", "Capability check"),
    preview: text("提示词预览", "Prompt preview"),
    validation: text("配置校验", "Configuration check"),
  };
  return (
    <div className="desktop-server-callout warn" role="status" data-testid="desktop-node-diagnostics"
      style={{ margin: "0 22px 12px", overflowWrap: "anywhere" }}>
      {status.relay && <div>{relay[status.relay]}</div>}
      {status.work === "retrying" && <div>{text("工作记录同步延迟，正在自动重试。", "Work history sync is delayed and will retry automatically.")}</div>}
      {status.work === "waiting" && <div>{text("工作记录同步延迟，正在等待连接恢复。", "Work history sync is delayed until the connection recovers.")}</div>}
      {status.work === "paused" && <div>{text("工作记录同步已暂停。请检查本机运行日志，排除问题后再重启服务。", "Work history sync is paused. Check local logs and resolve the issue before restarting the service.")}</div>}
      {status.quarantined > 0 && <div>{text(
        `已隔离 ${status.quarantined} 条工作记录。这些记录不会自动重传，不影响后续记录继续同步。`,
        `${status.quarantined} work record(s) quarantined. These won’t be resent automatically. Later records can still sync.`,
      )}</div>}
      {status.inspections.map(({ operation, reason, agent_id }) => {
        const agent = agent_id && agents?.find(a => a.agent_id === agent_id);
        const label = operations[operation] + (reason === "timeout" ? text("超时", " timed out") : text("繁忙", " was busy"));
        return (
          <div key={JSON.stringify([operation, agent_id])}>
            {label} · {online && agent
              ? <Link className="desktop-diagnostic-link" to={`/settings/agents/${encodeURIComponent(agent.agent_id)}`}>{text("返回助手设置重试", "Retry in assistant settings")} ({agent.display_name})</Link>
              : online && !agent_id && operation === "preview"
                ? <Link className="desktop-diagnostic-link" to={`/settings/nodes/${encodeURIComponent(nodeId)}/agents/new`}>{text("返回新建助手页", "Return to assistant creation")}</Link>
                : text("请稍后在对应设置中重试。", "Try again later in settings.")}
          </div>
        );
      })}
      <div className="desktop-action-row" style={{ marginTop: 8, flexWrap: "wrap" }}>
        <button type="button" className="desktop-btn compact" disabled={busy} onClick={refresh}>{text("重新检查", "Check again")}</button>
        {status.relay === "retrying" && <button type="button" className="desktop-btn compact" onClick={() => openDesktopNetworkProxyDialog()}>{text("网络代理", "Network proxy")}</button>}
        {status.relay === "rejected" && onGuide && <button type="button" className="desktop-btn compact" onClick={onGuide}>{text("查看接入指引", "View connection guide")}</button>}
        {online && onDetails && status.inspections.some(item => !item.agent_id && item.operation === "catalog") &&
          <button type="button" className="desktop-btn compact" onClick={onDetails}>{text("查看电脑设置", "Open computer settings")}</button>}
      </div>
    </div>
  );
}
