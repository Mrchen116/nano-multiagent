import {
  deriveAgentLifecycleFlags,
  resolveAgentAvatarDot,
  resolveAgentDisplayStatus,
  resolveDeviceConnectivity,
  type AgentAvatarDotStatus,
  type AgentDisplayStatus,
  type AgentHealthSummary,
  type AgentStatusInput,
  type DeviceConnectivityStatus,
} from "@nano/product-contracts/agent-health";
import type { PersonalAgentBinding } from "@nano/product-contracts/im-personal-http";
import type { Contact } from "./contacts-api";

export type { AgentAvatarDotStatus, AgentDisplayStatus, AgentStatusInput, DeviceConnectivityStatus };

export type AgentPresence = {
  node_status: NonNullable<Contact["status"]> | null;
  health: NonNullable<Contact["health"]> | null;
  lifecycle_disabled?: boolean;
  lifecycle_stopping?: boolean;
  runtime_unavailable?: boolean;
  is_deleted?: boolean;
};

/** Normalize a complete directory snapshot into canonical status inputs. Missing fields in a stream patch mean "unchanged". */
export function contactPresence(contact: Contact): AgentPresence {
  return {
    node_status: contact.status ?? null,
    health: contact.health ?? null,
    ...(contact.lifecycle_disabled !== undefined ? { lifecycle_disabled: contact.lifecycle_disabled } : {}),
    ...(contact.lifecycle_stopping !== undefined ? { lifecycle_stopping: contact.lifecycle_stopping } : {}),
    ...(contact.runtime_unavailable !== undefined ? { runtime_unavailable: contact.runtime_unavailable } : {}),
  };
}

/** Resolve the single canonical 6-state availability for an Agent from any structured input. */
export function resolveAgentStatus(input: AgentStatusInput): AgentDisplayStatus {
  return resolveAgentDisplayStatus(input);
}

/** Resolve the single canonical 6-state availability for a Contact, with optional overrides (e.g. deletion or PA binding). */
export function resolveContactStatus(
  contact: Contact,
  overrides?: Partial<Pick<AgentStatusInput, "is_deleted" | "lifecycle_disabled" | "lifecycle_stopping" | "runtime_unavailable" | "node_status" | "health">>,
): AgentDisplayStatus {
  return resolveAgentDisplayStatus({
    ...contactPresence(contact),
    ...overrides,
  });
}

/** Resolve the sidebar PA status without treating a missing directory entry as offline. */
export function resolvePersonalAgentStatus(
  binding: Pick<PersonalAgentBinding, "agent_id" | "status"> | null,
  agents: readonly Contact[],
): AgentDisplayStatus | null {
  if (!binding?.agent_id) return null;
  const contact = agents.find(agent => agent.agent_id === binding.agent_id);
  const unavailable = binding.status === "unavailable";
  if (!contact) return unavailable ? "offline" : null;
  return resolveContactStatus(contact, {
    runtime_unavailable: contact.runtime_unavailable || unavailable,
  });
}

/** Map canonical AgentDisplayStatus to an avatar dot (disabled, stopping, and deleted Agents never show a dot). */
export function avatarDotForStatus(status: AgentDisplayStatus): AgentAvatarDotStatus | null {
  return resolveAgentAvatarDot(status);
}

/** Resolve host device/node connectivity separately from Agent availability for management views. */
export function resolveDeviceStatus(nodeStatus: string | null | undefined): DeviceConnectivityStatus {
  return resolveDeviceConnectivity(nodeStatus);
}

/** Return true when the Agent will not process new inbound messages (confirmed disabled, stopping, or deleted). */
export function isAgentUnavailableForHandling(status: AgentDisplayStatus): boolean {
  return status === "disabled" || status === "stopping" || status === "deleted";
}

/** Derive lifecycle flags from a lifecycle snapshot or live WS payload. */
export function lifecycleFlagsFromSnapshot(
  state: { desired?: unknown; observed?: unknown; revision?: unknown; applied_revision?: unknown } | null | undefined,
): { lifecycle_disabled: boolean; lifecycle_stopping: boolean } {
  return deriveAgentLifecycleFlags(state);
}

/** Localized concise status label for explicit Agent status badges/subtitles. */
export function agentStatusLabel(status: AgentDisplayStatus, zh: boolean): string {
  switch (status) {
    case "online":
      return zh ? "在线" : "Online";
    case "degraded":
      return zh ? "异常" : "Degraded";
    case "offline":
      return zh ? "离线" : "Offline";
    case "stopping":
      return zh ? "正在停用" : "Disabling";
    case "disabled":
      return zh ? "已停用" : "Disabled";
    case "deleted":
      return zh ? "已删除" : "Deleted";
  }
}

/** Localized device-subject connectivity label for Agent management/device attribution rows. */
export function deviceStatusLabel(status: DeviceConnectivityStatus, zh: boolean): string {
  switch (status) {
    case "online":
      return zh ? "设备在线" : "Device online";
    case "degraded":
      return zh ? "设备异常" : "Device degraded";
    case "offline":
      return zh ? "设备离线" : "Device offline";
    case "unknown":
      return zh ? "设备状态未知" : "Device status unknown";
  }
}

/** Build a health-only patch object from a WS payload when `health` is explicitly present. */
export function parseHealthPatch(
  payload: Record<string, unknown>,
): { present: boolean; value: AgentHealthSummary | null | undefined } {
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

/** Narrow a WS node/agent status string to the canonical wire values. */
export function parseWireNodeStatus(raw: unknown): "online" | "offline" | "degraded" | null {
  return raw === "online" || raw === "offline" || raw === "degraded" ? raw : null;
}
