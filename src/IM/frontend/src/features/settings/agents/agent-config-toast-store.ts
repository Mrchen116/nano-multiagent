import { create } from "zustand";

export interface AgentConfigToastItem {
  id: string;
  agentId: string;
  displayName: string;
  operationId: string;
  status: "committed" | "rejected";
  changedKeys: string[];
  errorCode?: string;
  message?: string;
}

interface ActiveViewEntry {
  agentId: string;
  section: string;
}

interface AgentConfigToastStore {
  toasts: AgentConfigToastItem[];
  activeView: ActiveViewEntry | null;
  lastOutcomesByOp: Record<string, { status: "committed" | "rejected"; message?: string }>;
  setActiveView: (entry: ActiveViewEntry | null) => void;
  pushToast: (item: Omit<AgentConfigToastItem, "id">) => void;
  dismissToast: (id: string) => void;
}

const seenOperationIds = new Set<string>();

export const useAgentConfigToastStore = create<AgentConfigToastStore>((set, get) => ({
  toasts: [],
  activeView: null,
  lastOutcomesByOp: {},
  setActiveView: (entry) => set({ activeView: entry }),
  pushToast: (item) => {
    set((state) => ({
      lastOutcomesByOp: {
        ...state.lastOutcomesByOp,
        [item.operationId]: { status: item.status, message: item.message },
      },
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
      toasts: [...state.toasts.filter((t) => t.operationId !== item.operationId).slice(-2), { ...item, id }],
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
