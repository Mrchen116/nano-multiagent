import type { ReactNode } from "react";
import { Avatar, agentAvatarId, agentPresenceStatus } from "../../chat/components/avatar";
import { useAuthStore } from "../../auth/auth-store";
import { useTranslation } from "../../../i18n";
import type { AgentSummary, NodeSummary } from "./im-agent-config-api";

type AgentListItem = Pick<AgentSummary, "avatar_variant" | "agent_id" | "display_name" | "description" | "node_id" | "node_name" | "node_status" | "health"> & { signature?: string; owner_id?: string; role?: string; lifecycle_disabled?: boolean };

/** Online when the agent's owning node reports online, degraded when online with latest turn degraded. */
export function statusOf(agent: AgentListItem, nodes: NodeSummary[]): "online" | "degraded" | "offline" {
  let nodeStatus: "online" | "offline" = "offline";
  if (agent.node_status === "online") nodeStatus = "online";
  else if (agent.node_status === "offline") nodeStatus = "offline";
  else if (agent.node_id) {
    const node = nodes.find((n) => n.node_id === agent.node_id);
    nodeStatus = node?.status === "online" ? "online" : "offline";
  }
  return agentPresenceStatus(nodeStatus, agent.health);
}

/** Device label shown at the row's trailing edge. Same precedence as the
 *  Account page (alias || node_name) so both pages name a node identically;
 *  falls back to node_id when the nodes table lacks the node, and to null
 *  (nothing rendered) when the agent has no owning node. */
export function nodeLabelOf(agent: AgentListItem, nodes: NodeSummary[]): string | null {
  if (agent.node_name) return agent.node_name;
  if (!agent.node_id) return null;
  const node = nodes.find((n) => n.node_id === agent.node_id);
  return node ? node.alias || node.node_name : agent.node_id;
}

export interface AgentRowProps {
  agent: AgentListItem;
  /** Nodes table for the device label join and status fallback; may be empty
   *  when the nodes query failed (label falls back to node_id). */
  nodes: NodeSummary[];
  /** While the nodes query is still pending the label slot stays empty —
   *  showing the node_id fallback first would flash before the real name
   *  arrives. */
  nodesPending?: boolean;
  statusBadge?: ReactNode;
  isActive: boolean;
  isMobile: boolean;
  onSelect: (agentId: string) => void;
}

/**
 * Shared agent list row used by every settings agents list (index sidebar and
 * detail/create rail). Single implementation keeps the three lists visually
 * identical; the right edge carries the owning-device label instead of a
 * standalone status dot — presence lives on the avatar badge only.
 */
export function AgentRow({ agent, nodes, nodesPending = false, statusBadge, isActive, isMobile, onSelect }: AgentRowProps) {
  const { t } = useTranslation();
  const self = useAuthStore(s => s.user?.id);
  const status = statusOf(agent, nodes);
  const deviceLabel = nodesPending ? null : nodeLabelOf(agent, nodes);

  return (
    <button
      type="button"
      onClick={() => onSelect(agent.agent_id)}
      className={`im-agent-row flex w-full items-center gap-3 rounded-xl border-none text-left font-inherit mb-1 min-h-[52px] transition-colors ${
        isActive ? "outline outline-1" : "outline-none"
      } ${isMobile ? "px-[10px] py-[12px]" : "px-[10px] py-[9px]"} ${
        isActive
          ? ""
          : isMobile
            ? "hover:bg-[var(--im-hover)]"
            : "hover:bg-[var(--im-hover)] focus-visible:bg-[var(--im-hover)]"
      }`}
      style={{
        background: isActive
          ? "var(--im-accent-soft)"
          : undefined,
        outlineColor: isActive
          ? "var(--im-accent-border)"
          : "transparent",
        cursor: "pointer",
      }}
      aria-label={agent.display_name}
      aria-current={isActive ? "page" : undefined}
    >
      <Avatar id={agentAvatarId(agent.agent_id)} size={isMobile ? 38 : 32} status={status} />
      <div className="im-agent-row-copy min-w-0 flex-1">
        <p
          className={`m-0 flex items-center gap-1 min-w-0 font-semibold text-im-text ${isMobile ? "text-[15px]" : "text-[13px]"}`}
        >
          <span className="truncate text-im-text">{agent.display_name}</span>
          {self && agent.owner_id === self && <small className="agent-mine shrink-0">{t("agents.mine")}</small>}
          {statusBadge}
        </p>
        {agent.role !== "personal" && agent.signature && (
          <p className="m-0 truncate text-xs text-im-text-muted" title={agent.signature}>{agent.signature}</p>
        )}
        <p
          className={`m-0 mt-[2px] truncate text-im-text-muted ${isMobile ? "text-[12.5px]" : "font-mono text-[11px]"}`}
        >
          <span className="text-im-text-muted">{agent.role === "personal" ? t("pa.label") : isMobile ? agent.description || agent.agent_id : agent.agent_id}</span>
          {!isMobile && deviceLabel && <> · <span className="im-agent-row-device text-im-text-muted" title={deviceLabel}>{deviceLabel}</span></>}
        </p>
      </div>
      {isMobile ? (
        <div className="flex flex-col items-end gap-[3px] shrink-0">
          {deviceLabel ? (
            <span className="text-[12px] text-im-text-muted truncate max-w-[110px]">
              {deviceLabel}
            </span>
          ) : null}
          <span className="text-[11px] text-im-text-muted">›</span>
        </div>
      ) : null}
    </button>
  );
}
