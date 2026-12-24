import type { QueryClient } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { subscribeUserStream, type UserStreamEvent } from "../../../realtime/user-stream";
import { lifecycleFlagsFromSnapshot, parseHealthPatch, parseWireNodeStatus } from "../../chat/agent-presence";
import { notifyAgentConfigUpdated } from "./agent-config-toast-store";
import type { AgentSummary, AgentConfig } from "./im-agent-config-api";

interface AgentDetailStateCacheShape {
  config: AgentConfig;
  ready?: boolean;
  liveCapabilities?: boolean;
  capabilities: unknown;
  owningNode: unknown;
}

/**
 * 把 `agent.status_changed` / `agent.lifecycle.changed` WS 事件 patch 进设置页 react-query 缓存。
 *
 * 列表 cache(`["settings","agents"]`): 匹配到的 AgentSummary.node_status / health / lifecycle / runtime_unavailable 直接覆盖。
 * 详情 cache(`["settings","agents",agentId,"detail-state"|"saved"]`):
 * - 仅当 `node_status` 真正变化时才取消请求并重置 `ready/liveCapabilities`；
 * - 仅 `health` / `lifecycle` / `runtime_unavailable` 变化时就地 patch `config`，绝不打断用户正在编辑的配置草稿。
 */
export function applyAgentStatusEvent(client: QueryClient, event: UserStreamEvent): void {
  if (event.eventType === "agent.config.updated") {
    const agentId = typeof event.payload.agent_id === "string" ? event.payload.agent_id : null;
    if (!agentId) return;
    notifyAgentConfigUpdated(event.payload);
    void client.invalidateQueries({ queryKey: ["settings", "agents", agentId] });
    void client.invalidateQueries({ queryKey: ["settings", "agents"], exact: true });
    return;
  }
  if (event.eventType === "agent.channel.status_changed") {
    const agentId = typeof event.payload.agent_id === "string" ? event.payload.agent_id : null;
    const channelId = typeof event.payload.channel_id === "string" ? event.payload.channel_id : null;
    if (!agentId || !channelId) return;
    void client.invalidateQueries({
      queryKey: ["settings", "agents", agentId, "channels"],
    });
    return;
  }
  if (event.eventType === "agent.event_source.status_changed") {
    const agentId = typeof event.payload.agent_id === "string" ? event.payload.agent_id : null;
    if (!agentId) return;
    void client.invalidateQueries({
      queryKey: ["settings", "agents", agentId, "event-sources"],
    });
    return;
  }

  if (event.eventType === "agent.lifecycle.changed") {
    const agentId = typeof event.payload.agent_id === "string" ? event.payload.agent_id : null;
    if (!agentId || typeof event.payload.revision !== "number") return;
    const flags = lifecycleFlagsFromSnapshot(event.payload);
    client.setQueryData<AgentSummary[] | undefined>(["settings", "agents"], (current) => {
      if (!current) return current;
      let changed = false;
      const next = current.map((agent) => {
        if (agent.agent_id !== agentId) return agent;
        if (
          agent.lifecycle_disabled === flags.lifecycle_disabled &&
          agent.lifecycle_stopping === flags.lifecycle_stopping
        ) {
          return agent;
        }
        changed = true;
        return { ...agent, ...flags };
      });
      return changed ? next : current;
    });
    for (const suffix of ["detail-state", "saved"] as const) {
      client.setQueryData<AgentDetailStateCacheShape | undefined>(
        ["settings", "agents", agentId, suffix],
        (current) => (current ? { ...current, config: { ...current.config, ...flags } } : current),
      );
    }
    return;
  }

  if (event.eventType !== "agent.status_changed") return;
  const payload = event.payload;
  const agentId = typeof payload.agent_id === "string" ? payload.agent_id : null;
  const status = parseWireNodeStatus(payload.status);
  if (!agentId || !status) return;
  const healthPatch = parseHealthPatch(payload);
  const hasRuntimeUnavailable = typeof payload.runtime_unavailable === "boolean";
  const hasLifecycleDisabled = typeof payload.lifecycle_disabled === "boolean";
  const hasLifecycleStopping = typeof payload.lifecycle_stopping === "boolean";
  const extraPatch: Partial<AgentConfig> = {
    ...(healthPatch.present ? { health: healthPatch.value } : {}),
    ...(hasRuntimeUnavailable ? { runtime_unavailable: payload.runtime_unavailable as boolean } : {}),
    ...(hasLifecycleDisabled ? { lifecycle_disabled: payload.lifecycle_disabled as boolean } : {}),
    ...(hasLifecycleStopping ? { lifecycle_stopping: payload.lifecycle_stopping as boolean } : {}),
  };

  const prevSummary = client.getQueryData<AgentSummary[] | undefined>(["settings", "agents"])
    ?.find((agent) => agent.agent_id === agentId);
  const prevDetail = client.getQueryData<AgentDetailStateCacheShape | undefined>(
    ["settings", "agents", agentId, "detail-state"],
  );
  const prevNodeStatus = prevDetail?.config.node_status ?? prevSummary?.node_status;
  // When only health/lifecycle/runtime availability changed (node connectivity stayed identical), avoid resetting the settings form.
  const nodeStatusChanged = prevNodeStatus !== status;

  client.setQueryData<AgentSummary[] | undefined>(["settings", "agents"], (current) => {
    if (!current) return current;
    let changed = false;
    const next = current.map((agent) => {
      if (agent.agent_id !== agentId) return agent;
      const nextHealth = healthPatch.present ? healthPatch.value : agent.health;
      const nextUnavailable = hasRuntimeUnavailable ? (payload.runtime_unavailable as boolean) : agent.runtime_unavailable;
      const nextDisabled = hasLifecycleDisabled ? (payload.lifecycle_disabled as boolean) : agent.lifecycle_disabled;
      const nextStopping = hasLifecycleStopping ? (payload.lifecycle_stopping as boolean) : agent.lifecycle_stopping;
      if (
        agent.node_status === status &&
        agent.health === nextHealth &&
        agent.runtime_unavailable === nextUnavailable &&
        agent.lifecycle_disabled === nextDisabled &&
        agent.lifecycle_stopping === nextStopping
      ) {
        return agent;
      }
      changed = true;
      return { ...agent, node_status: status, ...extraPatch };
    });
    return changed ? next : current;
  });

  if (!nodeStatusChanged) {
    if (Object.keys(extraPatch).length > 0) {
      for (const suffix of ["detail-state", "saved"] as const) {
        client.setQueryData<AgentDetailStateCacheShape | undefined>(
          ["settings", "agents", agentId, suffix],
          (current) => (current ? { ...current, config: { ...current.config, ...extraPatch } } : current),
        );
      }
    }
    return;
  }

  // Cancel the old connection's reads before marking any settings region stale.
  void client.cancelQueries({ queryKey: ["settings", "agents", agentId] });
  for (const suffix of ["detail-state", "saved"] as const) {
    client.setQueryData<AgentDetailStateCacheShape | undefined>(
      ["settings", "agents", agentId, suffix],
      (current) => {
        if (!current) return current;
        return {
          ...current,
          ...(suffix === "detail-state" ? { ready: false, liveCapabilities: false } : {}),
          config: {
            ...current.config,
            node_status: status,
            ...extraPatch,
          },
        };
      },
    );
  }
  void client.invalidateQueries({ queryKey: ["settings", "agents", agentId] });
}

/**
 * 在 Agents 列表/详情挂载时调用一次,订阅 WS hub 的 `agent.status_changed` 事件。
 *
 * 不依赖 M10 producer 真实推送 — 单测注入事件即可证明消费侧正确;M10 落地后由 reviewer 走 e2e。
 */
export function useAgentStatusBroadcastConsumer(): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    const dispose = subscribeUserStream({
      onEvent: (event) => applyAgentStatusEvent(queryClient, event),
      onRecovery: async () => {
        await queryClient.invalidateQueries({ queryKey: ["settings", "agents"] });
      }
    });
    return dispose;
  }, [queryClient]);
}
