import type { AgentLifecycleSnapshot } from "@nano/product-contracts";
import type { WorkActivity } from "@nano/product-contracts/im-work-http";
import type { QueryClient } from "@tanstack/react-query";
import type { UserStreamEvent } from "../../realtime/user-stream";
import { useAuthStore } from "../auth/auth-store";
import type { PersonalAgentState } from "../personal-agent/personal-agent-api";
import type { AgentSummary, NodeSummary } from "../settings/agents/im-agent-config-api";
import { lifecycleFlagsFromSnapshot, parseHealthPatch, parseWireNodeStatus } from "./agent-presence";
import type { AgentRow } from "./chat-api";
import type { Contact } from "./contacts-api";

type ContactStatusPatch = Pick<
  Partial<Contact>,
  "status" | "health" | "runtime_unavailable" | "lifecycle_disabled" | "lifecycle_stopping"
>;

function applyContactPatchToRows(rows: Contact[] | undefined, matcher: (row: Contact) => boolean, patch: ContactStatusPatch): Contact[] | undefined {
  if (!rows) return rows;
  let changed = false;
  const next = rows.map((row) => {
    if (!matcher(row)) return row;
    if (patch.lifecycle_stopping && row.lifecycle_disabled === true) return row;
    changed = true;
    return { ...row, ...patch };
  });
  return changed ? next : rows;
}

/**
 * Single client-side cache synchronization entry for `node.status_changed`,
 * `agent.status_changed`, and `agent.lifecycle.changed` user-stream events.
 *
 * Returns `true` when the event was handled.
 */
export function applyRealtimeStatusEvent(
  client: QueryClient,
  event: Pick<UserStreamEvent, "eventType" | "payload">,
  options?: { isDisposed?: () => boolean },
): boolean {
  const owner = useAuthStore.getState().user?.id;
  const isDisposed = options?.isDisposed ?? (() => false);

  if (event.eventType === "node.status_changed") {
    const nodeId = typeof event.payload.node_id === "string" ? event.payload.node_id : null;
    const status = parseWireNodeStatus(event.payload.status);
    if (!nodeId || !status) return true;
    client.setQueryData<NodeSummary[]>(["chat", "nodes"], (rows) =>
      rows?.map((node) => (node.node_id === nodeId ? { ...node, status } : node)),
    );
    const owned = [
      ...(client.getQueryData<AgentRow[]>(["chat", "agents"]) ?? []),
      ...(client.getQueryData<AgentSummary[]>(["settings", "agents"]) ?? []),
    ];
    const agentIds = new Set(owned.filter((a) => a.node_id === nodeId).map((a) => a.agent_id));
    if (agentIds.size > 0) {
      client.setQueriesData<Contact[]>({ queryKey: ["contacts"] }, (rows) =>
        applyContactPatchToRows(rows, (row) => Boolean(row.agent_id && agentIds.has(row.agent_id)), { status }),
      );
      if (owner) {
        client.setQueryData<Array<Record<string, unknown>>>(["public-agents", owner], (rows) =>
          rows?.map((row) => (typeof row.agent_id === "string" && agentIds.has(row.agent_id) ? { ...row, node_status: status } : row)),
        );
      }
    }
    return true;
  }

  if (event.eventType !== "agent.status_changed" && event.eventType !== "agent.lifecycle.changed") {
    return false;
  }

  const payload = event.payload;
  const agentId = typeof payload.agent_id === "string" ? payload.agent_id : null;
  if (!agentId) return true;

  let contactPatch: ContactStatusPatch = {};
  let summaryPatch: Partial<AgentSummary> = {};
  let activityPatch: Partial<WorkActivity> = {};
  let personalNodeStatus: "online" | "offline" | "degraded" | undefined;
  let personalRuntimeUnavailable: boolean | undefined;

  if (event.eventType === "agent.status_changed") {
    const status = parseWireNodeStatus(payload.status);
    if (!status) return true;
    const healthPatch = parseHealthPatch(payload);
    const hasRuntimeUnavailable = typeof payload.runtime_unavailable === "boolean";
    const hasLifecycleDisabled = typeof payload.lifecycle_disabled === "boolean";
    const hasLifecycleStopping = typeof payload.lifecycle_stopping === "boolean";
    contactPatch = {
      status,
      ...(healthPatch.present ? { health: healthPatch.value } : {}),
      ...(hasRuntimeUnavailable ? { runtime_unavailable: payload.runtime_unavailable as boolean } : {}),
      ...(hasLifecycleDisabled ? { lifecycle_disabled: payload.lifecycle_disabled as boolean } : {}),
      ...(hasLifecycleStopping ? { lifecycle_stopping: payload.lifecycle_stopping as boolean } : {}),
    };
    summaryPatch = {
      node_status: status,
      ...(healthPatch.present ? { health: healthPatch.value } : {}),
      ...(hasRuntimeUnavailable ? { runtime_unavailable: payload.runtime_unavailable as boolean } : {}),
      ...(hasLifecycleDisabled ? { lifecycle_disabled: payload.lifecycle_disabled as boolean } : {}),
      ...(hasLifecycleStopping ? { lifecycle_stopping: payload.lifecycle_stopping as boolean } : {}),
    };
    activityPatch = {
      node_connection_state: status === "online" ? "online" : "offline",
      ...(healthPatch.present ? { health: healthPatch.value } : {}),
      ...(hasLifecycleDisabled ? { lifecycle_disabled: payload.lifecycle_disabled as boolean } : {}),
      ...(hasLifecycleStopping ? { lifecycle_stopping: payload.lifecycle_stopping as boolean } : {}),
    };
    personalNodeStatus = status;
    if (hasRuntimeUnavailable) personalRuntimeUnavailable = payload.runtime_unavailable as boolean;

    // Also mirror owning node's connectivity onto ["chat", "nodes"] for PersonalAgentDialog.
    const chatAgents = client.getQueryData<AgentRow[]>(["chat", "agents"]);
    const nodeId = typeof payload.node_id === "string"
      ? payload.node_id
      : chatAgents?.find((a) => a.agent_id === agentId)?.node_id;
    if (nodeId) {
      client.setQueryData<NodeSummary[]>(["chat", "nodes"], (rows) =>
        rows?.map((node) => (node.node_id === nodeId ? { ...node, status } : node)),
      );
    }
  } else {
    if (typeof payload.revision !== "number") return true;
    const flags = lifecycleFlagsFromSnapshot(payload);
    contactPatch = flags;
    summaryPatch = flags;
    activityPatch = flags;
    if (owner) {
      const incoming = payload as unknown as AgentLifecycleSnapshot;
      client.setQueryData<AgentLifecycleSnapshot>(
        ["agent-lifecycle", owner, agentId],
        (prev) => {
          if (!prev) return incoming;
          if (prev.revision !== incoming.revision) return prev.revision > incoming.revision ? prev : incoming;
          const prevApplied = prev.applied_revision ?? -1;
          const incApplied = incoming.applied_revision ?? -1;
          if (prevApplied !== incApplied) return prevApplied > incApplied ? prev : incoming;
          return Boolean(prev.confirmed_at) && !incoming.confirmed_at ? prev : incoming;
        },
      );
    }
  }

  const cache = client.getQueryCache();
  const contactPrefix = owner ? (["contacts", owner] as const) : (["contacts"] as const);
  for (const query of cache.findAll({ queryKey: contactPrefix })) {
    const applyStatus = () =>
      client.setQueryData<Contact[]>(query.queryKey, (rows) =>
        applyContactPatchToRows(rows, (row) => row.agent_id === agentId, contactPatch),
      );
    const pending = query.state.fetchStatus !== "idle" ? query.promise : undefined;
    applyStatus();
    if (pending) {
      void pending.then(
        () => {
          if (
            !isDisposed() &&
            query.promise === pending &&
            cache.get(query.queryHash) === query &&
            (!owner || useAuthStore.getState().user?.id === owner)
          ) {
            applyStatus();
          }
        },
        () => {},
      );
    }
  }

  if (owner) {
    client.setQueryData<Array<Record<string, unknown>>>(["public-agents", owner], (rows) =>
      rows?.map((row) => {
        if (row.agent_id !== agentId) return row;
        if (summaryPatch.lifecycle_stopping && row.lifecycle_disabled === true) return row;
        return { ...row, ...summaryPatch };
      }),
    );
    for (const query of cache.findAll({ queryKey: ["person-profile", owner] })) {
      client.setQueryData<{ person: unknown; agents?: Contact[] }>(query.queryKey, (data) =>
        data?.agents
          ? { ...data, agents: applyContactPatchToRows(data.agents, (row) => row.agent_id === agentId, contactPatch) }
          : data,
      );
    }
    if (personalNodeStatus !== undefined || personalRuntimeUnavailable !== undefined) {
      client.setQueryData<PersonalAgentState>(["personal-agent", owner], (prev) => {
        if (!prev?.binding || prev.binding.agent_id !== agentId || prev.binding.status === "pending") return prev;
        const nextStatus =
          personalRuntimeUnavailable === true || (personalNodeStatus !== undefined && personalNodeStatus !== "online")
            ? "unavailable"
            : personalNodeStatus === "online"
              ? "active"
              : prev.binding.status;
        return nextStatus === prev.binding.status
          ? prev
          : { ...prev, binding: { ...prev.binding, status: nextStatus } };
      });
    }
  }

  const patchSummaries = (rows: AgentSummary[] | undefined) =>
    rows?.map((row) => {
      if (row.agent_id !== agentId) return row;
      if (summaryPatch.lifecycle_stopping && row.lifecycle_disabled === true) return row;
      return { ...row, ...summaryPatch };
    });

  client.setQueryData<AgentSummary[]>(["settings", "agents"], patchSummaries);
  client.setQueryData<AgentSummary[]>(["chat", "agents"], patchSummaries);
  for (const query of cache.findAll({ queryKey: ["owned-agent-summaries"] })) {
    client.setQueryData<AgentSummary[]>(query.queryKey, patchSummaries);
  }
  client.setQueryData<WorkActivity>(["chat-work-activity", agentId], (prev) => {
    if (!prev) return prev;
    if (activityPatch.lifecycle_stopping && prev.lifecycle_disabled === true) return prev;
    return { ...prev, ...activityPatch };
  });
  return true;
}
