import type { ReactNode } from "react";
import { Avatar, agentAvatarId, type AvatarStatus } from "../../chat/components/avatar";
import { avatarDotForStatus, resolveAgentStatus, type AgentPresence } from "../../chat/agent-presence";
import type { AgentSummary, NodeSummary } from "./im-agent-config-api";

type AgentListItem = AgentPresence &
  Pick<AgentSummary, "avatar_variant" | "agent_id" | "display_name" | "description" | "node_id" | "node_name"> &
  { signature?: string; owner_id?: string; role?: string };

/** Derive canonical avatar dot from node status, health, lifecycle, and PA availability (no green dot when disabled/stopping). */
export function statusOf(agent: AgentListItem, nodes: NodeSummary[]): AvatarStatus | null {
  let nodeStatus: string | null = null;
  if (agent.node_status === "online" || agent.node_status === "offline" || agent.node_status === "degraded") {
    nodeStatus = agent.node_status;
  } else if (agent.node_id) {
    const node = nodes.find((n) => n.node_id === agent.node_id);
    nodeStatus = node?.status ?? "offline";
  }
  return avatarDotForStatus(
    resolveAgentStatus({
      node_status: nodeStatus,
      health: agent.health,
      lifecycle_disabled: agent.lifecycle_disabled,
      lifecycle_stopping: agent.lifecycle_stopping,
      runtime_unavailable: agent.runtime_unavailable,
      is_deleted: agent.is_deleted,
    }),
  );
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
  team?: boolean;
  /** Whether to show the owning device label for disambiguation (multi-device or duplicate names). Defaults to true. */
  showDevice?: boolean;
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
export function AgentRow({ agent, nodes, nodesPending = false, team = false, showDevice = true, statusBadge, isActive, isMobile, onSelect }: AgentRowProps) {
  const status = statusOf(agent, nodes);
  const deviceLabel = team || nodesPending || !showDevice ? null : nodeLabelOf(agent, nodes);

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
          ? "var(--im-tint)"
          : undefined,
        outlineColor: isActive
          ? "var(--im-tint-border)"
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
          {statusBadge}
        </p>
        {agent.role !== "personal" && agent.signature && (
          <p className="m-0 truncate text-xs text-im-text-muted" title={agent.signature}>{agent.signature}</p>
        )}
        {team ? (
          <p className="m-0 truncate text-xs text-im-text-muted">{agent.description}</p>
        ) : !isMobile && agent.role !== "personal" && deviceLabel && (
          <p className="m-0 mt-[2px] truncate text-[11.5px] text-im-text-muted">
            <span className="im-agent-row-device text-im-text-muted" title={deviceLabel}>{deviceLabel}</span>
          </p>
        )}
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
