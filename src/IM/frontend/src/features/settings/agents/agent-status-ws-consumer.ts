import type { QueryClient } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { AgentHealthSummary } from "@nano/product-contracts";

import { subscribeUserStream, type UserStreamEvent } from "../../../realtime/user-stream";
import type { AgentSummary, AgentConfig } from "./im-agent-config-api";

type AgentStatus = "online" | "offline";

interface AgentDetailStateCacheShape {
  config: AgentConfig;
  ready?: boolean;
  liveCapabilities?: boolean;
  capabilities: unknown;
  owningNode: unknown;
}

function parseHealthField(payload: Record<string, unknown>): { present: boolean; value: AgentHealthSummary | null | undefined } {
  if (!Object.prototype.hasOwnProperty.call(payload, "health")) {
    return { present: false, value: undefined };
  }
  const raw = payload.health;
  if (raw === null) return { present: true, value: null };
  if (raw && typeof raw === "object" && "state" in raw) {
    return { present: true, value: raw as AgentHealthSummary };
  }
  return { present: false, value: undefined };
}

/**
 * 把 `agent.status_changed` WS 事件 patch 进 react-query 缓存。
 *
 * 列表 cache(`["settings","agents"]`):匹配到的 AgentSummary.node_status / health 直接覆盖。
 * 详情 cache(`["settings","agents",agentId,"detail-state"]`):
 * - 仅当 `node_status` 真正变化时才取消请求并重置 `ready/liveCapabilities`；
 * - 仅 `health` 变化时就地 patch `config.health`，不打断用户正在进行的模型切换编辑表单。
 *
 * 暴露成纯函数是为了让单元测试不依赖真实 WS,直接喂事件断言 cache 变化。
 */
export function applyAgentStatusEvent(client: QueryClient, event: UserStreamEvent): void {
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
  if (event.eventType !== "agent.status_changed") return;
  const payload = event.payload;
  const agentId = typeof payload.agent_id === "string" ? payload.agent_id : null;
  const rawStatus = typeof payload.status === "string" ? payload.status : null;
  if (!agentId || (rawStatus !== "online" && rawStatus !== "offline")) return;
  const status = rawStatus as AgentStatus;
  const healthPatch = parseHealthField(payload);

  const prevSummary = client.getQueryData<AgentSummary[] | undefined>(["settings", "agents"])
    ?.find((agent) => agent.agent_id === agentId);
  const prevDetail = client.getQueryData<AgentDetailStateCacheShape | undefined>(
    ["settings", "agents", agentId, "detail-state"],
  );
  const prevNodeStatus = prevDetail?.config.node_status ?? prevSummary?.node_status;
  // When only health changed (node connectivity stayed identical), avoid resetting the settings form.
  const nodeStatusChanged = prevNodeStatus !== status;

  client.setQueryData<AgentSummary[] | undefined>(["settings", "agents"], (current) => {
    if (!current) return current;
    let changed = false;
    const next = current.map((agent) => {
      if (agent.agent_id !== agentId) return agent;
      const nextHealth = healthPatch.present ? healthPatch.value : agent.health;
      if (agent.node_status === status && agent.health === nextHealth) return agent;
      changed = true;
      return {
        ...agent,
        node_status: status,
        ...(healthPatch.present ? { health: healthPatch.value } : {}),
      };
    });
    return changed ? next : current;
  });

  if (!nodeStatusChanged && healthPatch.present) {
    client.setQueryData<AgentDetailStateCacheShape | undefined>(
      ["settings", "agents", agentId, "detail-state"],
      (current) => {
        if (!current) return current;
        return {
          ...current,
          config: { ...current.config, health: healthPatch.value },
        };
      },
    );
    return;
  }

  // Cancel the old connection's reads before marking any settings region stale.
  void client.cancelQueries({queryKey: ["settings", "agents", agentId]});
  client.setQueryData<AgentDetailStateCacheShape | undefined>(
    ["settings", "agents", agentId, "detail-state"],
    (current) => {
      if (!current) return current;
      return {
        ...current,
        ready: false,
        liveCapabilities: false,
        config: {
          ...current.config,
          node_status: status,
          ...(healthPatch.present ? { health: healthPatch.value } : {}),
        }
      };
    }
  );
  void client.invalidateQueries({queryKey: ["settings", "agents", agentId]});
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
