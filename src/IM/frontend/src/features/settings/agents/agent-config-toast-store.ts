import { create } from "zustand";
import type { DesktopPermissions } from "./im-agent-config-api";

export interface AgentDesktopToastContext {
  computerName: string;
  desktopPermissions: DesktopPermissions | null;
  desiredComputerUse?: boolean;
}

export interface AgentConfigToastItem {
  id: string;
  agentId: string;
  displayName: string;
  operationId: string;
  status: "committed" | "rejected";
  changedKeys: string[];
  errorCode?: string;
  message?: string;
  desktopContext?: AgentDesktopToastContext;
}

interface ActiveViewEntry {
  agentId: string;
  section: string;
}

interface AgentConfigToastStore {
  toasts: AgentConfigToastItem[];
  activeView: ActiveViewEntry | null;
  lastOutcomesByOp: Record<string, { status: "committed" | "rejected"; message?: string }>;
  desktopContextByAgent: Record<string, AgentDesktopToastContext>;
  setActiveView: (entry: ActiveViewEntry | null) => void;
  setDesktopContext: (agentId: string, context: { computerName: string; desktopPermissions: DesktopPermissions | null }) => void;
  recordDesiredComputerUse: (agentId: string, enabled: boolean) => void;
  pushToast: (item: Omit<AgentConfigToastItem, "id">) => void;
  dismissToast: (id: string) => void;
}

const seenOperationIds = new Set<string>();

export const useAgentConfigToastStore = create<AgentConfigToastStore>((set, get) => ({
  toasts: [],
  activeView: null,
  lastOutcomesByOp: {},
  desktopContextByAgent: {},
  setActiveView: (entry) => set({ activeView: entry }),
  setDesktopContext: (agentId, context) =>
    set((state) => ({
      desktopContextByAgent: {
        ...state.desktopContextByAgent,
        [agentId]: {
          ...state.desktopContextByAgent[agentId],
          computerName: context.computerName,
          desktopPermissions: context.desktopPermissions,
        },
      },
    })),
  recordDesiredComputerUse: (agentId, enabled) =>
    set((state) => ({
      desktopContextByAgent: {
        ...state.desktopContextByAgent,
        [agentId]: {
          computerName: state.desktopContextByAgent[agentId]?.computerName ?? "",
          desktopPermissions: state.desktopContextByAgent[agentId]?.desktopPermissions ?? null,
          desiredComputerUse: enabled,
        },
      },
    })),
  pushToast: (item) => {
    const existingCtx = get().desktopContextByAgent[item.agentId];
    const resolvedCtx = item.desktopContext ?? existingCtx;
    set((state) => ({
      lastOutcomesByOp: {
        ...state.lastOutcomesByOp,
        [item.operationId]: { status: item.status, message: item.message },
      },
      desktopContextByAgent:
        item.changedKeys.includes("feature:computer_use") && state.desktopContextByAgent[item.agentId]
          ? {
              ...state.desktopContextByAgent,
              [item.agentId]: {
                ...state.desktopContextByAgent[item.agentId],
                desiredComputerUse: undefined,
              },
            }
          : state.desktopContextByAgent,
    }));
    const dedupeKey = `${item.operationId}:${item.status}`;
    if (seenOperationIds.has(dedupeKey)) return;
    seenOperationIds.add(dedupeKey);
    if (seenOperationIds.size > 128) {
      const oldest = seenOperationIds.values().next().value;
      if (oldest) seenOperationIds.delete(oldest);
    }
    const active = get().activeView;
    // Self-echo suppression: when the user is already watching this agent's Abilities/Automation
    // page, the inline card already reflects the settled outcome without a duplicate toast.
    if (
      active &&
      active.agentId === item.agentId &&
      (active.section === "abilities" || active.section === "automation")
    ) {
      return;
    }
    const id = `${item.operationId}-${Date.now()}`;
    set((state) => ({
      toasts: [
        ...state.toasts.filter((t) => t.operationId !== item.operationId).slice(-2),
        { ...item, desktopContext: resolvedCtx, id },
      ],
    }));
    if (item.status === "committed") {
      window.setTimeout(() => {
        get().dismissToast(id);
      }, 6_000);
    }
  },
  dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((item) => item.id !== id) })),
}));

/** Publish an `agent.config.updated` stream event into the floating background toast store. */
export function notifyAgentConfigUpdated(payload: Record<string, unknown>): void {
  const agentId = typeof payload.agent_id === "string" ? payload.agent_id : null;
  const operationId = typeof payload.operation_id === "string" ? payload.operation_id : null;
  const status = payload.status === "committed" || payload.status === "rejected" ? payload.status : null;
  if (!agentId || !operationId || !status) return;
  const displayName = typeof payload.display_name === "string" && payload.display_name.trim()
    ? payload.display_name.trim()
    : agentId;
  const changedKeys = Array.isArray(payload.changed_keys)
    ? payload.changed_keys.filter((item): item is string => typeof item === "string")
    : [];
  const errorCode = typeof payload.error_code === "string" ? payload.error_code : undefined;
  const message = typeof payload.message === "string" ? payload.message : undefined;
  useAgentConfigToastStore.getState().pushToast({
    agentId,
    displayName,
    operationId,
    status,
    changedKeys,
    errorCode,
    message,
  });
}
