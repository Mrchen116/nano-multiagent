import { create } from "zustand";
import {
  changeCapability,
  effectiveCapabilityFeatures,
  effectiveSelectedTools,
  isComputerUseSkillActive,
  sanitizeStaticToolAllowlist,
  skillSelected,
  type CapabilityAction,
  type CapabilityDraft,
} from "@nano/product-contracts/capabilities";
import { formatAgentConfigError, formatAgentConfigRequestError, type AgentConfigErrorRecoveryAction } from "./agent-config-errors";
import { normalizedAgentFields } from "./agent-draft-fields";
import { useAgentConfigToastStore } from "./agent-config-toast-store";
import { capabilityCatalog } from "./capability-editor";
import {
  AgentConfigRequestError,
  getAgentDetailState,
  isConfigApplyPendingError,
  updateAgentConfig,
  type AgentConfig,
  type CapabilitySnapshot,
  type PendingConfigOperation,
} from "./im-agent-config-api";

export type CapabilityQueuePhase = "queued" | "applying" | "waiting_idle" | "verifying" | "error";

export interface CapabilityQueueItem {
  itemId: string;
  targetKey: string;
  kind: "feature" | "tool" | "skill";
  name: string;
  desiredEnabled: boolean;
  actions: CapabilityAction[];
  phase: CapabilityQueuePhase;
  /** Hidden for fast (< 1500ms) commits so quick toggles never flash progress pills or shift layout. */
  showBusy: boolean;
  operationId?: string;
  baseVersion?: number;
  message?: string;
  diagnostic?: string;
  recoveryAction?: AgentConfigErrorRecoveryAction;
}

interface AgentQueueRuntime {
  serverBase: AgentConfig | null;
  capabilities: CapabilitySnapshot | null;
  personal: boolean;
  zh: boolean;
  draining: boolean;
  /** Pauses draining when 503 config_apply_pending belongs to another operation until server clears it. */
  blockedByForeignPending: boolean;
  /** True while AgentDetailPage callbacks are attached for this agent. */
  hasActiveView: boolean;
  /** Set when a commit settles while detached so returning with stale cached React Query data won't downgrade serverBase. */
  committedWhileDetached: boolean;
  onConfirmed?: (confirmed: AgentConfig) => void;
  onPending?: (pending: PendingConfigOperation) => void;
  onBlocksRejected?: (error: unknown) => boolean;
  onVerifyNeeded?: () => void;
  onStateChanged?: (serverBase: AgentConfig) => void;
}

interface AgentQueueStoreState {
  itemsByAgent: Record<string, CapabilityQueueItem[]>;
  hasActiveView: (agentId: string) => boolean;
  syncContext: (
    agentId: string,
    ctx: {
      serverBase: AgentConfig;
      capabilities: CapabilitySnapshot | null;
      personal: boolean;
      zh: boolean;
      pendingOperation?: PendingConfigOperation | null;
      onConfirmed?: (confirmed: AgentConfig) => void;
      onPending?: (pending: PendingConfigOperation) => void;
      onBlocksRejected?: (error: unknown) => boolean;
      onVerifyNeeded?: () => void;
      onStateChanged?: (serverBase: AgentConfig) => void;
    },
  ) => void;
  detachCallbacks: (agentId: string) => void;
  enqueue: (agentId: string, actions: CapabilityAction[]) => void;
  retryItem: (agentId: string, targetKey: string) => void;
  dismissItem: (agentId: string, targetKey: string) => void;
  reconcileFromServer: (
    agentId: string,
    confirmed: AgentConfig,
    pendingOperation: PendingConfigOperation | null,
    nodeOnline: boolean,
  ) => void;
  resetAll: () => void;
}

const BUSY_REVEAL_DELAY_MS = 1500;
let nextQueueItemSeq = 1;
const runtimes = new Map<string, AgentQueueRuntime>();
const busyTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearBusyTimer(agentId: string) {
  const timer = busyTimers.get(agentId);
  if (timer) {
    clearTimeout(timer);
    busyTimers.delete(agentId);
  }
}

function getRuntime(agentId: string): AgentQueueRuntime {
  let rt = runtimes.get(agentId);
  if (!rt) {
    rt = {
      serverBase: null,
      capabilities: null,
      personal: false,
      zh: true,
      draining: false,
      blockedByForeignPending: false,
      hasActiveView: false,
      committedWhileDetached: false,
    };
    runtimes.set(agentId, rt);
  }
  return rt;
}

/** Keep rt.serverBase monotonic while queue items are active or after a detached background commit. Returns false if incoming was rejected as stale. */
function maybeAdvanceServerBase(rt: AgentQueueRuntime, incoming: AgentConfig, hasActiveItems: boolean): boolean {
  if (rt.draining) return true;
  if (
    rt.serverBase &&
    (hasActiveItems || rt.committedWhileDetached) &&
    incoming.profile_version < rt.serverBase.profile_version
  ) {
    return false;
  }
  rt.serverBase = incoming;
  if (rt.committedWhileDetached) {
    rt.committedWhileDetached = false;
  }
  return true;
}

function applyActionsOntoConfig(
  base: AgentConfig,
  actions: CapabilityAction[],
  capabilities: CapabilitySnapshot | null,
  personal: boolean,
): AgentConfig {
  if (!capabilities) return base;
  const effectivePersonal = personal;
  const role = effectivePersonal ? "personal" : "root";
  const workspaceNames = (capabilities.tools ?? []).filter(x => x.source_group === "workspace").map(x => x.name);
  let next: CapabilityDraft = {
    ...base,
    ...(effectivePersonal ? { personal_agent: true } : {}),
    features: { ...(base.features ?? {}) },
    tool_allowlist: [...(base.tool_allowlist ?? [])],
    skills: [...(base.skills ?? [])],
    skills_selection_mode: "explicit_denylist",
  };
  for (const action of actions) {
    const catalog = capabilityCatalog(capabilities, next.work_mode, effectivePersonal, next);
    next = changeCapability(next, action, catalog).draft;
  }
  const sanitizedTools = sanitizeStaticToolAllowlist(next.tool_allowlist ?? [], next.work_mode, role, workspaceNames);
  const normalized = normalizedAgentFields(
    {
      ...base,
      features: next.features,
      tool_allowlist: sanitizedTools,
      skills: next.skills ?? [],
    },
    capabilities,
    personal,
  );
  return {
    ...base,
    ...normalized,
    skills_selection_mode: "explicit_denylist",
    ...(base.work_mode === "global" || personal ? { execution_mode: base.execution_mode ?? "super" } : {}),
    worker_policy: base.work_mode === "single_thread" ? null : (base.worker_policy ?? null),
  };
}

function configMatchesItem(
  config: AgentConfig,
  item: Pick<CapabilityQueueItem, "kind" | "name" | "desiredEnabled">,
  capabilities: CapabilitySnapshot | null,
  personal: boolean,
): boolean {
  const catalog = capabilityCatalog(capabilities ?? undefined, config.work_mode, personal, config);
  if (item.kind === "feature") {
    const effective = effectiveCapabilityFeatures(config, catalog.features ?? [], catalog);
    return Boolean(effective[item.name]) === item.desiredEnabled;
  }
  if (item.kind === "tool") {
    const effectiveTools = effectiveSelectedTools(config, catalog);
    return effectiveTools.includes(item.name) === item.desiredEnabled;
  }
  const active = item.name === "nano-computer-use"
    ? isComputerUseSkillActive(config, catalog.features ?? [], catalog)
    : skillSelected(config, item.name);
  return active === item.desiredEnabled;
}

/** Project optimistic capability fields by replaying non-error queued items onto the confirmed server baseline. */
export function projectOptimisticCapabilityConfig(
  base: AgentConfig,
  items: CapabilityQueueItem[] | undefined,
  capabilities: CapabilitySnapshot | null | undefined,
  personal: boolean,
): Pick<AgentConfig, "features" | "tool_allowlist" | "skills" | "skills_selection_mode"> {
  if (!items?.length || !capabilities) {
    return {
      features: base.features,
      tool_allowlist: base.tool_allowlist,
      skills: base.skills,
      skills_selection_mode: base.skills_selection_mode,
    };
  }
  let projected = base;
  for (const item of items) {
    if (item.phase === "error") continue;
    projected = applyActionsOntoConfig(projected, item.actions, capabilities, personal);
  }
  return {
    features: projected.features,
    tool_allowlist: projected.tool_allowlist,
    skills: projected.skills,
    skills_selection_mode: projected.skills_selection_mode,
  };
}

function buildPatchPayload(nextConfig: AgentConfig) {
  const {
    updated_at: _updatedAt,
    owner_id: _ownerId,
    agent_id: _agentId,
    workspace_root: _workspaceRoot,
    workspace_is_default: _workspaceIsDefault,
    node_id: _nodeId,
    node_name: _nodeName,
    node_status: _nodeStatus,
    signature: _signature,
    signature_source: _mode,
    signature_status: _status,
    ...payload
  } = nextConfig;
  return payload;
}

async function drainAgentQueue(agentId: string): Promise<void> {
  const rt = getRuntime(agentId);
  if (rt.draining || rt.blockedByForeignPending) return;
  const currentItems = useAgentCapabilityQueueStore.getState().itemsByAgent[agentId] ?? [];
  if (currentItems.some(item => item.phase === "waiting_idle" || item.phase === "verifying")) return;
  const nextIndex = currentItems.findIndex(item => item.phase === "queued");
  if (nextIndex === -1) return;
  const base = rt.serverBase;
  const capabilities = rt.capabilities;
  if (!base || !capabilities) return;

  const item = currentItems[nextIndex]!;
  const nextConfig = applyActionsOntoConfig(base, item.actions, capabilities, rt.personal);
  const noCapabilityDiff =
    JSON.stringify(base.features ?? {}) === JSON.stringify(nextConfig.features ?? {}) &&
    JSON.stringify([...(base.tool_allowlist ?? [])].sort()) === JSON.stringify([...(nextConfig.tool_allowlist ?? [])].sort()) &&
    JSON.stringify([...(base.skills ?? [])].sort()) === JSON.stringify([...(nextConfig.skills ?? [])].sort());
  if (noCapabilityDiff) {
    useAgentCapabilityQueueStore.setState(state => ({
      itemsByAgent: {
        ...state.itemsByAgent,
        [agentId]: (state.itemsByAgent[agentId] ?? []).filter(
          entry => entry !== item && !(entry.targetKey === item.targetKey && entry.phase === "error"),
        ),
      },
    }));
    if (rt.serverBase) rt.onStateChanged?.(rt.serverBase);
    void drainAgentQueue(agentId);
    return;
  }

  rt.draining = true;
  if (item.kind === "feature" && item.name === "computer_use") {
    useAgentConfigToastStore.getState().recordDesiredComputerUse(agentId, item.desiredEnabled);
  }
  useAgentCapabilityQueueStore.setState(state => ({
    itemsByAgent: {
      ...state.itemsByAgent,
      [agentId]: (state.itemsByAgent[agentId] ?? []).map(entry =>
        entry.itemId === item.itemId ? { ...entry, phase: "applying", baseVersion: base.profile_version } : entry,
      ),
    },
  }));

  clearBusyTimer(agentId);
  busyTimers.set(
    agentId,
    setTimeout(() => {
      busyTimers.delete(agentId);
      useAgentCapabilityQueueStore.setState(state => {
        const list = state.itemsByAgent[agentId] ?? [];
        if (!list.some(entry => entry.phase === "applying")) return state;
        return {
          itemsByAgent: {
            ...state.itemsByAgent,
            [agentId]: list.map(entry =>
              entry.phase === "applying" || entry.phase === "queued" ? { ...entry, showBusy: true } : entry,
            ),
          },
        };
      });
    }, BUSY_REVEAL_DELAY_MS),
  );

  try {
    const updated = await updateAgentConfig(agentId, buildPatchPayload(nextConfig));
    clearBusyTimer(agentId);
    const confirmed: AgentConfig = updated
      ? {
          ...updated,
          node_id: updated.node_id ?? base.node_id ?? capabilities.node_id,
          node_name: updated.node_name ?? base.node_name ?? capabilities.node_name ?? null,
          node_status: updated.node_status ?? base.node_status ?? capabilities.node_status ?? null,
        }
      : { ...nextConfig, profile_version: base.profile_version + 1 };
    rt.blockedByForeignPending = false;
    rt.serverBase = confirmed;
    if (!rt.hasActiveView) rt.committedWhileDetached = true;
    useAgentCapabilityQueueStore.setState(state => ({
      itemsByAgent: {
        ...state.itemsByAgent,
        [agentId]: (state.itemsByAgent[agentId] ?? []).filter(
          entry =>
            entry.itemId !== item.itemId &&
            !(entry.targetKey === item.targetKey && entry.phase === "error"),
        ),
      },
    }));
    rt.onConfirmed?.(confirmed);
    if (rt.serverBase) rt.onStateChanged?.(rt.serverBase);
  } catch (error) {
    clearBusyTimer(agentId);
    if (isConfigApplyPendingError(error)) {
      const reqErr = error instanceof AgentConfigRequestError ? error : null;
      const reason = reqErr?.reason ?? "waiting_idle";
      const operationId = reqErr?.operationId ?? "pending";
      const changedKeys = reqErr?.changedKeys.length ? reqErr.changedKeys : [item.targetKey];
      const belongsToItem = changedKeys.includes(item.targetKey);
      if (!belongsToItem) {
        // Pause draining until the foreign pending operation settles on the server.
        rt.blockedByForeignPending = true;
      }
      useAgentCapabilityQueueStore.setState(state => ({
        itemsByAgent: {
          ...state.itemsByAgent,
          [agentId]: (state.itemsByAgent[agentId] ?? []).map(entry => {
            if (entry.itemId === item.itemId) {
              return belongsToItem
                ? { ...entry, phase: "waiting_idle", showBusy: true, operationId }
                : { ...entry, phase: "queued", showBusy: true };
            }
            if (entry.phase === "queued") {
              return { ...entry, showBusy: true };
            }
            return entry;
          }),
        },
      }));
      rt.onPending?.({
        operation_id: operationId,
        status: "pending",
        changed_keys: changedKeys,
        reason,
        started_at: reqErr?.startedAt ?? new Date().toISOString(),
      });
      if (rt.serverBase) rt.onStateChanged?.(rt.serverBase);
    } else if (error instanceof AgentConfigRequestError) {
      const hasNewerQueued = (useAgentCapabilityQueueStore.getState().itemsByAgent[agentId] ?? []).some(
        entry => entry.targetKey === item.targetKey && entry.phase === "queued" && entry.itemId !== item.itemId,
      );
      if (hasNewerQueued) {
        // User already superseded this switch while in flight; silently discard the stale failure and drain latest choice.
        useAgentCapabilityQueueStore.setState(state => ({
          itemsByAgent: {
            ...state.itemsByAgent,
            [agentId]: (state.itemsByAgent[agentId] ?? []).filter(entry => entry.itemId !== item.itemId),
          },
        }));
      } else {
        const handledBlocks = rt.onBlocksRejected?.(error) ?? false;
        if (handledBlocks) {
          useAgentCapabilityQueueStore.setState(state => ({
            itemsByAgent: {
              ...state.itemsByAgent,
              [agentId]: (state.itemsByAgent[agentId] ?? []).filter(entry => entry.itemId !== item.itemId),
            },
          }));
        } else {
          const nodeLabel = base.node_name ?? capabilities.node_name ?? base.node_id ?? "";
          const formatted = formatAgentConfigRequestError(error, rt.zh, nodeLabel);
          useAgentCapabilityQueueStore.setState(state => ({
            itemsByAgent: {
              ...state.itemsByAgent,
              [agentId]: (state.itemsByAgent[agentId] ?? []).map(entry =>
                entry.itemId === item.itemId
                  ? {
                      ...entry,
                      phase: "error",
                      showBusy: true,
                      operationId: undefined,
                      message: formatted.summary,
                      diagnostic: formatted.diagnostic,
                      recoveryAction: formatted.recoveryAction,
                    }
                  : entry,
              ),
            },
          }));
        }
      }
      if (rt.serverBase) rt.onStateChanged?.(rt.serverBase);
    } else {
      // Unknown transport/disconnect outcome: verify against server state instead of falsely reverting.
      useAgentCapabilityQueueStore.setState(state => ({
        itemsByAgent: {
          ...state.itemsByAgent,
          [agentId]: (state.itemsByAgent[agentId] ?? []).map(entry =>
            entry.itemId === item.itemId
              ? { ...entry, phase: "verifying", showBusy: true }
              : entry,
          ),
        },
      }));
      if (rt.onVerifyNeeded) {
        rt.onVerifyNeeded();
      } else {
        void getAgentDetailState(agentId)
          .then((fresh) => {
            useAgentCapabilityQueueStore
              .getState()
              .reconcileFromServer(agentId, fresh.config, fresh.pendingOperation, fresh.config.node_status === "online");
          })
          .catch(() => undefined);
      }
      if (rt.serverBase) rt.onStateChanged?.(rt.serverBase);
    }
  } finally {
    rt.draining = false;
  }

  const remaining = useAgentCapabilityQueueStore.getState().itemsByAgent[agentId] ?? [];
  if (
    !rt.blockedByForeignPending &&
    !remaining.some(entry => entry.phase === "waiting_idle" || entry.phase === "verifying") &&
    remaining.some(entry => entry.phase === "queued")
  ) {
    void drainAgentQueue(agentId);
  }
}

/** Per-agent FIFO queue for capability toggles so users can flip independent switches rapidly without sibling lockouts. */
export const useAgentCapabilityQueueStore = create<AgentQueueStoreState>((set, get) => ({
  itemsByAgent: {},
  hasActiveView: (agentId) => Boolean(runtimes.get(agentId)?.hasActiveView),
  syncContext: (agentId, ctx) => {
    const rt = getRuntime(agentId);
    const hasActiveItems = (get().itemsByAgent[agentId] ?? []).some(entry => entry.phase !== "error");
    maybeAdvanceServerBase(rt, ctx.serverBase, hasActiveItems);
    rt.capabilities = ctx.capabilities;
    rt.personal = ctx.personal;
    rt.zh = ctx.zh;
    rt.hasActiveView = true;
    rt.onConfirmed = ctx.onConfirmed;
    rt.onPending = ctx.onPending;
    rt.onBlocksRejected = ctx.onBlocksRejected;
    rt.onVerifyNeeded = ctx.onVerifyNeeded;
    rt.onStateChanged = ctx.onStateChanged;
    if (ctx.pendingOperation === null && rt.blockedByForeignPending) {
      rt.blockedByForeignPending = false;
      if ((get().itemsByAgent[agentId] ?? []).some(entry => entry.phase === "queued")) {
        void drainAgentQueue(agentId);
      }
    }
  },
  detachCallbacks: (agentId) => {
    const rt = runtimes.get(agentId);
    if (!rt) return;
    rt.hasActiveView = false;
    rt.onConfirmed = undefined;
    rt.onPending = undefined;
    rt.onBlocksRejected = undefined;
    rt.onVerifyNeeded = undefined;
    rt.onStateChanged = undefined;
  },
  enqueue: (agentId, actions) => {
    const primary = actions[0];
    if (!primary) return;
    const rt = getRuntime(agentId);
    const targetKey = `${primary.kind}:${primary.name}`;
    const existing = get().itemsByAgent[agentId] ?? [];
    const hasInFlight = existing.some(
      entry => entry.phase === "applying" || entry.phase === "waiting_idle" || entry.phase === "verifying",
    ) || rt.blockedByForeignPending;
    const nextEntry: CapabilityQueueItem = {
      itemId: `cap-${nextQueueItemSeq++}`,
      targetKey,
      kind: primary.kind,
      name: primary.name,
      desiredEnabled: primary.enabled,
      actions,
      phase: "queued",
      showBusy: hasInFlight,
    };

    const updated: CapabilityQueueItem[] = [];
    let replaced = false;
    for (const entry of existing) {
      if (entry.targetKey === targetKey && (entry.phase === "queued" || entry.phase === "error")) {
        if (!replaced) {
          updated.push(nextEntry);
          replaced = true;
        }
        continue;
      }
      updated.push(entry);
    }
    if (!replaced) updated.push(nextEntry);

    set(state => ({
      itemsByAgent: { ...state.itemsByAgent, [agentId]: updated },
    }));
    if (rt.serverBase) rt.onStateChanged?.(rt.serverBase);
    void drainAgentQueue(agentId);
  },
  retryItem: (agentId, targetKey) => {
    const existing = get().itemsByAgent[agentId] ?? [];
    const target = existing.find(entry => entry.targetKey === targetKey && entry.phase === "error");
    if (!target) return;
    get().enqueue(agentId, target.actions);
  },
  dismissItem: (agentId, targetKey) => {
    const rt = getRuntime(agentId);
    set(state => ({
      itemsByAgent: {
        ...state.itemsByAgent,
        [agentId]: (state.itemsByAgent[agentId] ?? []).filter(
          entry => !(entry.targetKey === targetKey && entry.phase === "error"),
        ),
      },
    }));
    if (rt.serverBase) rt.onStateChanged?.(rt.serverBase);
  },
  reconcileFromServer: (agentId, confirmed, pendingOperation, nodeOnline) => {
    const rt = getRuntime(agentId);
    const existing = get().itemsByAgent[agentId] ?? [];
    const hasActiveItems = existing.some(entry => entry.phase !== "error");
    // Ignore strictly older snapshots while monotonic protection is active so stale GETs never fail waiting_idle/verifying items.
    if (!maybeAdvanceServerBase(rt, confirmed, hasActiveItems)) {
      return;
    }
    if (existing.length === 0) {
      if (!pendingOperation) rt.blockedByForeignPending = false;
      return;
    }

    const outcomes = useAgentConfigToastStore.getState().lastOutcomesByOp;
    const pendingKeys = pendingOperation?.changed_keys ?? [];
    let changed = false;
    const settledKeys = new Set<string>();
    const nextList: CapabilityQueueItem[] = [];

    const queuedKeys = new Set(
      existing.filter(entry => entry.phase === "queued").map(entry => entry.targetKey),
    );

    for (const entry of existing) {
      if (entry.phase === "waiting_idle") {
        if (pendingOperation) {
          nextList.push(entry);
          continue;
        }
        changed = true;
        // If user already superseded this switch while waiting, drop the old item silently (whether applied or failed)
        // so the newer queued choice never snaps back or flashes a stale error.
        if (queuedKeys.has(entry.targetKey)) {
          continue;
        }
        const settled = entry.operationId ? outcomes[entry.operationId] : undefined;
        const applied = configMatchesItem(confirmed, entry, rt.capabilities, rt.personal);
        if (applied && settled?.status !== "rejected") {
          settledKeys.add(entry.targetKey);
          continue;
        }
        const formatted = settled?.status === "rejected"
          ? formatAgentConfigError({
              code: settled.errorCode,
              detail: settled.message,
              zh: rt.zh,
              nodeName: confirmed.node_name ?? confirmed.node_id,
            })
          : {
              summary: rt.zh ? "本次修改未生效，可重试或取消" : "Change did not take effect. Retry or cancel.",
            };
        nextList.push({
          ...entry,
          phase: "error",
          showBusy: true,
          operationId: undefined,
          message: formatted.summary,
          diagnostic: formatted.diagnostic,
          recoveryAction: formatted.recoveryAction,
        });
        continue;
      }
      if (entry.phase === "verifying") {
        if (!nodeOnline) {
          nextList.push(entry);
          continue;
        }
        if (pendingOperation && pendingKeys.includes(entry.targetKey)) {
          changed = true;
          nextList.push({
            ...entry,
            phase: "waiting_idle",
            showBusy: true,
            operationId: pendingOperation.operation_id,
          });
          continue;
        }
        if (pendingOperation) {
          nextList.push(entry);
          continue;
        }
        changed = true;
        if (queuedKeys.has(entry.targetKey)) {
          continue;
        }
        if (configMatchesItem(confirmed, entry, rt.capabilities, rt.personal)) {
          settledKeys.add(entry.targetKey);
          continue;
        }
        nextList.push({
          ...entry,
          phase: "error",
          showBusy: true,
          message: rt.zh ? "核对结果：本次修改未生效，可重试或取消" : "Verified: change did not take effect. Retry or cancel.",
        });
        continue;
      }
      nextList.push(entry);
    }

    const finalList = settledKeys.size > 0
      ? nextList.filter(entry => !(entry.phase === "error" && settledKeys.has(entry.targetKey)))
      : nextList;
    if (finalList.length !== nextList.length) changed = true;

    rt.blockedByForeignPending = Boolean(pendingOperation && !finalList.some(entry => entry.phase === "waiting_idle"));

    if (changed) {
      set(state => ({ itemsByAgent: { ...state.itemsByAgent, [agentId]: finalList } }));
      if (rt.serverBase) rt.onStateChanged?.(rt.serverBase);
    }
    if (!pendingOperation && !rt.blockedByForeignPending && finalList.some(entry => entry.phase === "queued")) {
      void drainAgentQueue(agentId);
    }
  },
  resetAll: () => {
    for (const timer of busyTimers.values()) clearTimeout(timer);
    busyTimers.clear();
    runtimes.clear();
    set({ itemsByAgent: {} });
  },
}));
