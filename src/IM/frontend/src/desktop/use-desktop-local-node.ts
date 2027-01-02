import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import type { DesktopLocalInspectResponse, DesktopWorkerProbeItem } from "@nano/product-contracts/desktop-local";
import {
  builtinWorkerRuntimes,
  compareWorkerRuntimes,
  isCustomAcpWorkerRuntime,
  type CustomAcpWorkerRuntime,
  type CustomAcpWorkerUpsertInput,
  type WorkerRuntime,
} from "@nano/product-contracts/worker-runtimes";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { accountEnabled, useAuthStore } from "../features/auth/auth-store";
import { ownerIdForUser } from "../features/settings/agents/agent-ownership";
import type { NodeSettingsProfile } from "../features/settings/im-settings-api";
import { computerName, computerVersion, isComputerOnline } from "../features/settings/nodes/node-display";
import { nodeUpdateNeedsRecovery, nodeUpdateSwitching } from "../features/settings/nodes/node-update-panel";
import { useTranslation } from "../i18n";
import {
  controlDesktopLocalNode,
  deleteDesktopAcpWorker,
  DETAIL_LOCAL_INSPECT_OPTIONS,
  DesktopApiError,
  getDesktopContext,
  inspectDesktopLocalNode,
  localInspectionScope,
  LOGS_ONLY_LOCAL_INSPECT_OPTIONS,
  mergeDesktopLocalInspect,
  probeDesktopWorkers,
  refreshDesktopWorkers,
  saveDesktopLocalNodeConfig,
  STATUS_ONLY_LOCAL_INSPECT_OPTIONS,
  upsertDesktopAcpWorker,
  type DesktopHostContextResponse,
  type ScopedDesktopLocalInspect,
} from "./desktop-api";
import { getDesktopBootContext, getDesktopStorageKey, isDesktopClient, subscribeDesktopBootContext } from "./desktop-context";
import { hasLocalIssues } from "./desktop-node-diagnostics";
import {
  desktopWorkerLabel,
  formatLocalNodeError,
  hasDesktopEnvChanged,
  isUncertainDesktopSaveError,
  LOCAL_NODE_IDLE_POLL_MS,
  LOCAL_NODE_ONLINE_POLL_MS,
  localizeConfigSaveError,
  localNodePollIntervalMs,
} from "./desktop-local-node-helpers";
import { useLocalDetailUpgrade, useLocalDetailUpgradeController } from "./use-desktop-local-detail-upgrade";
import { useDesktopUnsavedForm } from "./use-desktop-unsaved-form";

export {
  desktopWorkerLabel,
  formatLocalNodeError,
  LOCAL_NODE_IDLE_POLL_MS,
  LOCAL_NODE_ONLINE_POLL_MS,
  localizeConfigSaveError,
  localNodePollIntervalMs,
};

export type DesktopLocalNodeInspectScope = "status" | "detail";

export interface UseDesktopLocalNodeOptions {
  /** `"status"` skips workers/browser/logs on every fetch; `"detail"` loads workers/browser on mount/explicit refresh and uses lightweight status-only ticks for background polling. */
  scope?: DesktopLocalNodeInspectScope;
}

/** Shared state, mutations, conflict supervision, and draft management for the Desktop local node. */
export function useDesktopLocalNode(
  nodes: NodeSettingsProfile[],
  options?: UseDesktopLocalNodeOptions,
) {
  const scope: DesktopLocalNodeInspectScope = options?.scope ?? "detail";
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const user = useAuthStore((s) => s.user);
  const userId = user?.id;
  const ownerId = ownerIdForUser(user);
  const sessionMode = useAuthStore((s) => s.sessionMode);
  const revision = useAuthStore((s) => s.revision);
  const client = useQueryClient();
  const nextFetchModeRef = useRef<"full" | "poll">(scope === "detail" ? "full" : "poll");
  const [logsOpen, setLogsOpen] = useState(false);
  const detailUpgrade = useLocalDetailUpgradeController();

  const inspectQuery = useQuery({
    queryKey: ["desktop", "local-node", userId],
    queryFn: async () => {
      const requestFullDetail = scope === "detail" && nextFetchModeRef.current === "full";
      const fetchToken = detailUpgrade.beginFetch();
      const next = await inspectDesktopLocalNode(
        requestFullDetail ? DETAIL_LOCAL_INSPECT_OPTIONS : STATUS_ONLY_LOCAL_INSPECT_OPTIONS,
      );
      const fetchStatus = client.getQueryState(["desktop", "local-node", userId])?.fetchStatus;
      if (detailUpgrade.isStaleFetch(fetchToken, fetchStatus)) {
        if (requestFullDetail) detailUpgrade.notifyCancelledDetailFetch();
        return next;
      }
      if (requestFullDetail) {
        nextFetchModeRef.current = "poll";
        detailUpgrade.requestedRef.current = false;
        return next;
      }
      const prev = client.getQueryData<ScopedDesktopLocalInspect>(["desktop", "local-node", userId]);
      return mergeDesktopLocalInspect(prev, next);
    },
    enabled: isDesktopClient() && Boolean(userId),
    refetchInterval: (query) => localNodePollIntervalMs(query.state.data),
  });

  const logsQuery = useQuery({
    queryKey: ["desktop", "local-node", userId, "logs"],
    queryFn: () => inspectDesktopLocalNode(LOGS_ONLY_LOCAL_INSPECT_OPTIONS),
    enabled: isDesktopClient() && Boolean(userId) && logsOpen,
    refetchInterval: false,
  });

  const inspectionScope = useSyncExternalStore(subscribeDesktopBootContext, localInspectionScope);
  const conflictKey = ["desktop", "resolved-conflict", inspectionScope];
  const contextSequence = useRef(0);
  const [contextError, setContextError] = useState<NonNullable<DesktopHostContextResponse["local_node_error"]> | null>(null);

  useEffect(() => {
    nextFetchModeRef.current = scope === "detail" ? "full" : "poll";
    setContextError(null);
    if (!isDesktopClient() || !userId) return;
    let cancelled = false;
    const syncContextError = () => {
      const currentSeq = ++contextSequence.current;
      void getDesktopContext()
        .then((ctx) => {
          if (cancelled || currentSeq !== contextSequence.current) return;
          const activeKey = getDesktopStorageKey();
          if (activeKey && ctx.storage_key !== activeKey) return;
          const error = ctx.local_node_error;
          // A workspace supervisor in backoff can repeat the previous conflict after remount.
          if (error?.code !== "gateway_config_mismatch") client.removeQueries({ queryKey: conflictKey });
          const resolved = client.getQueryData<string>(conflictKey);
          setContextError(
            error?.code === "gateway_config_mismatch" && resolved === (error.config_path ?? "")
              ? null
              : (error ?? null),
          );
        })
        .catch(() => {});
    };
    const refresh = () => {
      syncContextError();
      if (scope === "detail") nextFetchModeRef.current = "full";
      void client.invalidateQueries({ queryKey: ["desktop", "local-node", userId] });
    };
    syncContextError();
    window.addEventListener(desktopWindowEvents.autostart, refresh);
    window.addEventListener(desktopWindowEvents.context, refresh);
    return () => {
      cancelled = true;
      window.removeEventListener(desktopWindowEvents.autostart, refresh);
      window.removeEventListener(desktopWindowEvents.context, refresh);
    };
  }, [client, userId, inspectionScope, revision, scope]);

  const rawInspect = inspectQuery.data;
  const scopeMatches = Boolean(
    rawInspect && (!rawInspect.inspectionScope || rawInspect.inspectionScope === inspectionScope),
  );
  const inspect = isDesktopClient() && scopeMatches ? rawInspect : undefined;
  const { refetch: refetchInspect } = inspectQuery;
  useLocalDetailUpgrade({ scope, data: rawInspect, fetching: inspectQuery.isFetching,
    controller: detailUpgrade, nextFetchModeRef, refetch: refetchInspect });
  const isManagedLocal = Boolean(
    inspect && (inspect.ownership === "managed_online" || inspect.ownership === "managed_stopped"),
  );
  const matchedNode = inspect?.node_id ? nodes.find((n) => n.node_id === inspect.node_id) : undefined;

  const [selectedWorkerRuntimes, setSelectedWorkerRuntimes] = useState<WorkerRuntime[]>(["dsh"]);
  const [approvalSelect, setApprovalSelect] = useState<string>("");
  const [customApprovalModel, setCustomApprovalModel] = useState<string>("");
  const [envVars, setEnvVars] = useState<{ key: string; value: string }[]>([]);
  const [dirty, setDirty] = useState(false);
  const [renamingActive, setRenamingActive] = useState(false);
  useDesktopUnsavedForm(dirty || renamingActive);

  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [instantRuntimeError, setInstantRuntimeError] = useState<string | null>(null);
  const [instantRuntimeNotice, setInstantRuntimeNotice] = useState<string | null>(null);
  const [instantRuntimeUncertain, setInstantRuntimeUncertain] = useState(false);
  const [instantRuntimeReconciling, setInstantRuntimeReconciling] = useState(false);
  const [confirmBusyCount, setConfirmBusyCount] = useState<number | null>(null);
  const [liveWorkers, setLiveWorkers] = useState<DesktopWorkerProbeItem[] | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [acpModalOpen, setAcpModalOpen] = useState(false);
  const [editingAcpProbe, setEditingAcpProbe] = useState<DesktopWorkerProbeItem | null>(null);
  const [acpModalError, setAcpModalError] = useState<string | null>(null);
  const [confirmDeleteAcpId, setConfirmDeleteAcpId] = useState<CustomAcpWorkerRuntime | null>(null);

  function syncDraftFromInspect(data: DesktopLocalInspectResponse) {
    const initialRuntimes =
      data.worker_runtimes && data.worker_runtimes.length > 0
        ? data.worker_runtimes
        : [data.worker_runtime ?? "dsh"];
    setSelectedWorkerRuntimes(initialRuntimes);
    const currentApproval = data.tool_approval_model ?? "";
    const isKnown = !currentApproval || Boolean(data.registered_models?.some((m) => m.name === currentApproval));
    setApprovalSelect(isKnown ? currentApproval : "__custom__");
    setCustomApprovalModel(isKnown ? "" : currentApproval);
    setEnvVars((data.environment ?? []).map((item) => ({ ...item })));
    setLiveWorkers(null);
    setRefreshError(null);
    setDirty(false);
  }

  const instantRuntimeInFlightRef = useRef(false);
  const instantSyncEpochRef = useRef(0);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  function reconcileRuntimeFieldsFromInspect(data: DesktopLocalInspectResponse) {
    const syncedRuntimes =
      data.worker_runtimes && data.worker_runtimes.length > 0
        ? data.worker_runtimes
        : [data.worker_runtime ?? "dsh"];
    setSelectedWorkerRuntimes(syncedRuntimes);
    const currentApproval = data.tool_approval_model ?? "";
    const isKnown = !currentApproval || Boolean(data.registered_models?.some((m) => m.name === currentApproval));
    setApprovalSelect(isKnown ? currentApproval : "__custom__");
    setCustomApprovalModel(isKnown ? "" : currentApproval);
  }

  useEffect(() => {
    if (
      inspect &&
      !dirty &&
      !saveError &&
      !instantRuntimeInFlightRef.current &&
      !instantRuntimeUncertain &&
      !instantRuntimeReconciling &&
      isManagedLocal
    ) {
      syncDraftFromInspect(inspect);
    }
  }, [inspect, dirty, saveError, instantRuntimeUncertain, instantRuntimeReconciling, isManagedLocal]);

  const windows = getDesktopBootContext()?.platform === "win32-x64";
  const candidatePath = [...envVars]
    .reverse()
    .find(({ key }) => (windows ? key.trim().toUpperCase() : key.trim()) === "PATH")?.value;
  const savedPath = [...(inspect?.environment ?? [])]
    .reverse()
    .find(({ key }) => (windows ? key.trim().toUpperCase() : key.trim()) === "PATH")?.value;

  useEffect(() => {
    if (!dirty || !inspect || !isManagedLocal) return;
    if (candidatePath === savedPath) {
      setLiveWorkers(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void probeDesktopWorkers(candidatePath)
        .then((res) => {
          if (!cancelled) setLiveWorkers(res.workers);
        })
        .catch(() => {});
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [candidatePath, savedPath, dirty, inspect, isManagedLocal]);

  const lifecycleMutation = useMutation({
    mutationFn: controlDesktopLocalNode,
    onSuccess: async (next) => {
      await client.cancelQueries({ queryKey: ["desktop", "local-node", userId] });
      if (next.running) setContextError(null);
      client.setQueryData<DesktopLocalInspectResponse>(
        ["desktop", "local-node", userId],
        (prev) => (prev ? { ...prev, ...next, state_conflict: next.state_conflict, diagnostics: undefined } : next),
      );
      await Promise.all([
        client.invalidateQueries({ queryKey: ["settings", "nodes"] }),
        client.invalidateQueries({ queryKey: ["onboarding"] }),
        client.invalidateQueries({ queryKey: ["chat", "nodes"] }),
      ]);
    },
  });

  const refreshWorkersMutation = useMutation({
    mutationFn: () => refreshDesktopWorkers(),
    onSuccess: async (res) => {
      setRefreshError(null);
      setLiveWorkers(res.workers);
      client.setQueryData<DesktopLocalInspectResponse>(
        ["desktop", "local-node", userId],
        (prev) => (prev ? { ...prev, workers: res.workers } : prev),
      );
      await client.invalidateQueries({ queryKey: ["settings", "nodes"] });
    },
    onError: (err) => {
      setRefreshError(err instanceof Error ? err.message : text("刷新模型目录失败", "Failed to refresh worker models"));
    },
  });

  const upsertAcpMutation = useMutation({
    mutationFn: ({ runtimeId, payload }: { runtimeId: CustomAcpWorkerRuntime; payload: CustomAcpWorkerUpsertInput }) =>
      upsertDesktopAcpWorker({ runtime_id: runtimeId, ...payload }),
    onSuccess: (res, variables) => {
      setAcpModalError(null);
      setRefreshError(null);
      setLiveWorkers(res.workers);
      setEditingAcpProbe((prev) =>
        prev?.runtime === variables.runtimeId
          ? (res.workers.find((w) => w.runtime === variables.runtimeId) ?? prev)
          : prev,
      );
      const serverEnabled = res.worker_runtimes
        .filter((item) => item.enabled)
        .map((item) => item.runtime)
        .sort(compareWorkerRuntimes);
      setSelectedWorkerRuntimes((prev) =>
        res.catalog_item.enabled
          ? Array.from(new Set<WorkerRuntime>([...prev, variables.runtimeId])).sort(compareWorkerRuntimes)
          : prev.filter((rt) => rt !== variables.runtimeId),
      );
      client.setQueryData<DesktopLocalInspectResponse>(
        ["desktop", "local-node", userId],
        (prev) =>
          prev
            ? {
                ...prev,
                workers: res.workers,
                worker_runtimes: serverEnabled.length > 0 ? serverEnabled : prev.worker_runtimes,
              }
            : prev,
      );
      void client.invalidateQueries({ queryKey: ["settings", "nodes"] });
      void client.invalidateQueries({ queryKey: ["settings", "node-capabilities"] });
      void client.invalidateQueries({ queryKey: ["settings", "agents"] });
      void client.invalidateQueries({ queryKey: ["onboarding"] });
    },
    onError: (err) => {
      setAcpModalError(err instanceof Error ? err.message : text("保存本地 ACP 引擎失败", "Failed to save local ACP engine"));
    },
  });

  const deleteAcpMutation = useMutation({
    mutationFn: (runtimeId: CustomAcpWorkerRuntime) => deleteDesktopAcpWorker(runtimeId),
    onSuccess: (res, runtimeId) => {
      setConfirmDeleteAcpId(null);
      setRefreshError(null);
      setLiveWorkers(res.workers);
      const serverEnabled = res.worker_runtimes
        .filter((item) => item.enabled)
        .map((item) => item.runtime)
        .sort(compareWorkerRuntimes);
      setSelectedWorkerRuntimes((prev) => prev.filter((rt) => rt !== runtimeId));
      client.setQueryData<DesktopLocalInspectResponse>(
        ["desktop", "local-node", userId],
        (prev) =>
          prev
            ? {
                ...prev,
                workers: res.workers,
                worker_runtimes: serverEnabled.length > 0 ? serverEnabled : prev.worker_runtimes,
              }
            : prev,
      );
      void client.invalidateQueries({ queryKey: ["settings", "nodes"] });
      void client.invalidateQueries({ queryKey: ["settings", "node-capabilities"] });
      void client.invalidateQueries({ queryKey: ["settings", "agents"] });
      void client.invalidateQueries({ queryKey: ["onboarding"] });
    },
    onError: (err) => {
      setConfirmDeleteAcpId(null);
      const code = err instanceof DesktopApiError ? err.code : undefined;
      setRefreshError(
        code === "acp_worker_in_use_by_main_agent"
          ? (() => {
              const raw = err instanceof Error ? err.message : "";
              const agents = raw.match(/used as main_runtime by:\s*(.+?)\.\s*Switch/i)?.[1]?.trim();
              if (agents) {
                return text(
                  `该自定义 ACP 引擎正被以下助手用作主运行引擎，无法删除：${agents}。请先将这些助手切换为其他主运行引擎后再删除。`,
                  `This custom ACP engine is used as main runtime by: ${agents}. Switch those assistants to another main runtime first.`,
                );
              }
              return text(
                "该自定义 ACP 引擎正被节点上的助手用作主运行引擎，请先切换那些助手后再删除。",
                raw || "This custom ACP engine is currently used as main runtime by an assistant. Switch that assistant first.",
              );
            })()
          : code === "cannot_delete_last_enabled_runtime"
            ? text(
                "至少需要保留 1 个已开启的后台执行引擎；请先启用其他引擎后再删除此条目。",
                "Cannot delete the only enabled background engine. Enable another engine first.",
              )
            : err instanceof Error
              ? err.message
              : text("删除本地 ACP 引擎失败", "Failed to delete local ACP engine"),
      );
    },
  });

  const configMutation = useMutation({
    mutationFn: saveDesktopLocalNodeConfig,
    onMutate: () => {
      setSaveError(null);
      setSaveNotice(null);
    },
    onSuccess: (next) => {
      setSaveError(null);
      setConfirmBusyCount(null);
      setSaveNotice(
        next.restarted === true
          ? text("已保存并重启本机服务生效。", "Saved and restarted the local service.")
          : next.running
            ? text("已生效。", "Saved and applied immediately.")
            : text("已保存本机设置，下次启动即生效。", "Saved local settings for the next start."),
      );
      client.setQueryData(["desktop", "local-node", userId], next);
      syncDraftFromInspect(next);
      void client.invalidateQueries({ queryKey: ["settings", "nodes"] });
      void client.invalidateQueries({ queryKey: ["settings", "node-capabilities"] });
      void client.invalidateQueries({ queryKey: ["settings", "agents"] });
      void client.invalidateQueries({ queryKey: ["onboarding"] });
    },
    onError: (err) => {
      setSaveNotice(null);
      if (err instanceof DesktopApiError && err.code === "active_tasks_running") {
        const match = err.message.match(/(\d+)/);
        setConfirmBusyCount(match ? Math.max(1, Number(match[1])) : Math.max(1, inspect?.active_tasks ?? 1));
        setSaveError(null);
        return;
      }
      setConfirmBusyCount(null);
      setSaveError(localizeConfigSaveError(err, zh));
    },
  });

  const instantRuntimeMutation = useMutation({
    onMutate: async () => {
      const epoch = ++instantSyncEpochRef.current;
      instantRuntimeInFlightRef.current = true;
      await client.cancelQueries({ queryKey: ["desktop", "local-node", userId] });
      return { epoch };
    },
    mutationFn: (vars: {
      worker_runtimes: WorkerRuntime[];
      tool_approval_model: string | null;
      patchRuntimes: boolean;
      patchApproval: boolean;
      prevRuntimes: WorkerRuntime[];
      prevApprovalSelect: string;
      prevCustomApproval: string;
    }) => {
      return saveDesktopLocalNodeConfig({
        worker_runtimes: vars.worker_runtimes,
        worker_runtime: vars.worker_runtimes[0],
        tool_approval_model: vars.tool_approval_model,
        environment: (inspect?.environment ?? []).filter(
          (r) => r.key.trim() !== "" || r.value.trim() !== "",
        ),
      });
    },
    onSettled: () => {
      instantRuntimeInFlightRef.current = false;
    },
    onSuccess: (next, vars, ctx) => {
      if (ctx && ctx.epoch !== instantSyncEpochRef.current) return;
      setInstantRuntimeError(null);
      setInstantRuntimeUncertain(false);
      setInstantRuntimeReconciling(false);
      setInstantRuntimeNotice(text("已生效", "Applied"));
      client.setQueryData(["desktop", "local-node", userId], next);
      // Reconcile runtime fields from server truth while keeping concurrent unsaved env edits intact.
      if (vars.patchRuntimes) {
        const syncedRuntimes =
          next.worker_runtimes && next.worker_runtimes.length > 0
            ? next.worker_runtimes
            : [next.worker_runtime ?? "dsh"];
        setSelectedWorkerRuntimes(syncedRuntimes);
      }
      if (vars.patchApproval) {
        const currentApproval = next.tool_approval_model ?? "";
        const isKnown = !currentApproval || Boolean(next.registered_models?.some((m) => m.name === currentApproval));
        setApprovalSelect(isKnown ? currentApproval : "__custom__");
        setCustomApprovalModel(isKnown ? "" : currentApproval);
      }
      if (!dirtyRef.current) {
        setLiveWorkers(null);
        setRefreshError(null);
      }
      void client.invalidateQueries({ queryKey: ["settings", "nodes"] });
      void client.invalidateQueries({ queryKey: ["settings", "node-capabilities"] });
      void client.invalidateQueries({ queryKey: ["settings", "agents"] });
      void client.invalidateQueries({ queryKey: ["onboarding"] });
    },
    onError: (err, vars, ctx) => {
      if (ctx && ctx.epoch !== instantSyncEpochRef.current) return;
      setInstantRuntimeNotice(null);

      // Because Desktop local config save is a full-config contract (null deletes tool_approval_model),
      // never blindly roll back on a dropped receipt or timeout; reconcile true local state first.
      if (isUncertainDesktopSaveError(err)) {
        const refetchEpoch = instantSyncEpochRef.current;
        if (scope === "detail") nextFetchModeRef.current = "full";
        setInstantRuntimeUncertain(true);
        setInstantRuntimeReconciling(true);
        setInstantRuntimeError(
          text(
            "本机保存响应中断，修改结果待确认，正在核对本机最新状态…",
            "Local save response interrupted; checking local node status to confirm…",
          ),
        );
        void inspectQuery.refetch().then((refreshed) => {
          if (instantSyncEpochRef.current !== refetchEpoch) return;
          setInstantRuntimeReconciling(false);
          if (refreshed.isError || !refreshed.data) {
            setInstantRuntimeUncertain(true);
            setInstantRuntimeError(
              text(
                "修改结果待确认，暂时无法读取本机当前状态。请点击「重新核对」确认后再继续修改。",
                "Result pending confirmation; unable to read local node status. Click Recheck before editing further.",
              ),
            );
            return;
          }
          reconcileRuntimeFieldsFromInspect(refreshed.data);
          setInstantRuntimeUncertain(false);
          const actualApproval = refreshed.data.tool_approval_model ?? null;
          const actualRuntimes = (
            refreshed.data.worker_runtimes && refreshed.data.worker_runtimes.length > 0
              ? refreshed.data.worker_runtimes
              : [refreshed.data.worker_runtime ?? "dsh"]
          ).slice().sort(compareWorkerRuntimes);
          const requestedRuntimes = vars.worker_runtimes.slice().sort(compareWorkerRuntimes);
          const matchedApproval = !vars.patchApproval || actualApproval === vars.tool_approval_model;
          const matchedRuntimes =
            !vars.patchRuntimes ||
            (actualRuntimes.length === requestedRuntimes.length &&
              actualRuntimes.every((rt, i) => rt === requestedRuntimes[i]));
          if (matchedApproval && matchedRuntimes) {
            setInstantRuntimeError(null);
            setInstantRuntimeNotice(text("已生效", "Applied"));
          } else {
            setInstantRuntimeError(localizeConfigSaveError(err, zh));
          }
        });
        return;
      }

      if (vars.patchRuntimes) {
        setSelectedWorkerRuntimes(vars.prevRuntimes);
      }
      if (vars.patchApproval) {
        setApprovalSelect(vars.prevApprovalSelect);
        setCustomApprovalModel(vars.prevCustomApproval);
      }
      setInstantRuntimeUncertain(false);
      setInstantRuntimeReconciling(false);
      setInstantRuntimeError(localizeConfigSaveError(err, zh));
    },
  });

  async function recheckInstantRuntime() {
    const refetchEpoch = ++instantSyncEpochRef.current;
    if (scope === "detail") nextFetchModeRef.current = "full";
    setInstantRuntimeReconciling(true);
    const refreshed = await inspectQuery.refetch();
    if (instantSyncEpochRef.current !== refetchEpoch) return;
    setInstantRuntimeReconciling(false);
    if (!refreshed.isError && refreshed.data) {
      reconcileRuntimeFieldsFromInspect(refreshed.data);
      setInstantRuntimeUncertain(false);
      setInstantRuntimeError(null);
    }
  }

  function applyInstantRuntimePatch(patch: {
    worker_runtimes?: WorkerRuntime[];
    tool_approval_model?: string | null;
  }) {
    if (instantRuntimeUncertain || instantRuntimeReconciling) return;
    const prevRuntimes = selectedWorkerRuntimes;
    const prevApprovalSelect = approvalSelect;
    const prevCustomApproval = customApprovalModel;
    const patchRuntimes = patch.worker_runtimes !== undefined;
    const patchApproval = patch.tool_approval_model !== undefined;
    const nextRuntimes = patch.worker_runtimes ?? selectedWorkerRuntimes;
    const currentEffectiveApproval =
      approvalSelect === "__custom__" ? customApprovalModel.trim() || null : approvalSelect || null;
    const nextApproval =
      patch.tool_approval_model !== undefined ? patch.tool_approval_model : currentEffectiveApproval;

    setInstantRuntimeError(null);
    if (patchRuntimes) {
      setSelectedWorkerRuntimes(nextRuntimes);
    }
    if (patchApproval) {
      setApprovalSelect(nextApproval ?? "");
      setCustomApprovalModel("");
    }
    instantRuntimeMutation.mutate({
      worker_runtimes: nextRuntimes,
      tool_approval_model: nextApproval,
      patchRuntimes,
      patchApproval,
      prevRuntimes,
      prevApprovalSelect,
      prevCustomApproval,
    });
  }

  const running = Boolean(inspect?.running);
  const envChanged = hasDesktopEnvChanged(inspect?.environment, envVars);
  const requiresRestart = running && envChanged;
  const diagnostics =
    inspect &&
    running &&
    inspect.ownership === "managed_online" &&
    !inspectQuery.isError &&
    accountEnabled(user) &&
    ownerId &&
    inspect.owner_id === ownerId &&
    inspect.node_id &&
    inspect.pid &&
    inspect.diagnostics?.pid === inspect.pid &&
    inspect.inspectionScope === inspectionScope
      ? inspect.diagnostics
      : undefined;
  const hasIssues = hasLocalIssues(diagnostics);
  const activeNodeError = running ? null : (inspect?.state_conflict ?? contextError ?? null);
  const formattedNodeError = activeNodeError ? formatLocalNodeError(activeNodeError, zh) : null;
  const mutationErrorObj = lifecycleMutation.isError
    ? {
        code: lifecycleMutation.error instanceof DesktopApiError ? lifecycleMutation.error.code : undefined,
        message: lifecycleMutation.error instanceof Error ? lifecycleMutation.error.message : "",
      }
    : null;
  const formattedMutationError =
    mutationErrorObj && (!activeNodeError || activeNodeError.code !== mutationErrorObj.code)
      ? formatLocalNodeError(mutationErrorObj, zh)
      : null;
  const isConfigMismatch = activeNodeError?.code === "gateway_config_mismatch";
  const isMutationConflict = mutationErrorObj?.code === "gateway_config_mismatch";
  const conflictLocked = isConfigMismatch || isMutationConflict;

  const recheck = async () => {
    const currentScope = localInspectionScope();
    const sequence = contextSequence.current;
    if (scope === "detail") nextFetchModeRef.current = "full";
    const { data, isSuccess } = await inspectQuery.refetch();
    if (
      !isSuccess ||
      !data ||
      !inspect ||
      data.inspectionScope !== currentScope ||
      localInspectionScope() !== currentScope ||
      sequence !== contextSequence.current ||
      data.state_conflict ||
      (data.owner_id && data.owner_id !== ownerId) ||
      data.node_id !== inspect.node_id ||
      !["managed_online", "managed_stopped"].includes(data.ownership)
    ) {
      return;
    }
    if (!isConfigMismatch && mutationErrorObj?.code !== "gateway_config_mismatch") return;
    contextSequence.current++;
    client.setQueryData(conflictKey, activeNodeError?.config_path ?? "");
    if (contextError?.code === "gateway_config_mismatch") setContextError(null);
    if (mutationErrorObj?.code === "gateway_config_mismatch") lifecycleMutation.reset();
  };

  const online = Boolean(inspect && running && inspect.ready && inspect.connected && matchedNode && isComputerOnline(matchedNode));
  const localStatusLabel = !running
    ? isConfigMismatch
      ? text("配置冲突 · 无法启动", "Config conflict · Cannot start")
      : activeNodeError
        ? text("启动异常", "Startup error")
        : text("已停止运行", "Stopped")
    : !inspect?.ready
      ? text("正在启动运行环境", "Starting runtime")
      : !online
        ? text("尚未连接到 IM", "Not connected to IM")
        : hasIssues
          ? text("在线 · 有运行提示", "Online · Needs attention")
          : diagnostics
            ? text("在线 · 运行正常", "Online · Ready")
            : text("在线", "Online");

  const statusTone: "online" | "warn" | "danger" | "offline" = isConfigMismatch
    ? "danger"
    : hasIssues || (!running && Boolean(activeNodeError))
      ? "warn"
      : online
        ? "online"
        : "offline";

  const canManageRemote =
    Boolean(matchedNode) &&
    matchedNode!.status === "online" &&
    !nodeUpdateSwitching(matchedNode!.update) &&
    !nodeUpdateNeedsRecovery(matchedNode!.update);

  const displayName = inspect
    ? matchedNode
      ? computerName(matchedNode, inspect.node_name)
      : inspect.node_name
    : "";
  const versionText = matchedNode ? computerVersion(matchedNode) : inspect?.version || "—";
  const workers = liveWorkers ?? inspect?.workers ?? [];
  const existingCustomAcpIds = workers
    .map((w) => w.runtime)
    .filter((rt) => isCustomAcpWorkerRuntime(rt));
  const orderedDesktopRuntimes = Array.from(
    new Set<WorkerRuntime>([...builtinWorkerRuntimes, ...existingCustomAcpIds]),
  ).sort(compareWorkerRuntimes);
  const effectiveApprovalModel =
    approvalSelect === "__custom__" ? customApprovalModel.trim() || null : approvalSelect || null;

  return {
    t,
    zh,
    text,
    sessionMode,
    inspectQuery,
    logsQuery,
    logsOpen,
    setLogsOpen,
    inspect,
    isManagedLocal,
    matchedNode,
    displayName,
    versionText,
    running,
    online,
    localStatusLabel,
    statusTone,
    canManageRemote,
    diagnostics,
    hasIssues,
    activeNodeError,
    formattedNodeError,
    formattedMutationError,
    isConfigMismatch,
    isMutationConflict,
    conflictLocked,
    recheck,
    lifecycleMutation,
    refreshWorkersMutation,
    upsertAcpMutation,
    deleteAcpMutation,
    configMutation,
    selectedWorkerRuntimes,
    setSelectedWorkerRuntimes,
    approvalSelect,
    setApprovalSelect,
    customApprovalModel,
    setCustomApprovalModel,
    effectiveApprovalModel,
    envVars,
    setEnvVars,
    dirty,
    setDirty,
    setRenamingActive,
    saveError,
    setSaveError,
    saveNotice,
    setSaveNotice,
    instantRuntimePending: instantRuntimeMutation.isPending,
    instantRuntimeUncertain,
    instantRuntimeReconciling,
    instantRuntimeError,
    setInstantRuntimeError,
    instantRuntimeNotice,
    setInstantRuntimeNotice,
    applyInstantRuntimePatch,
    recheckInstantRuntime,
    confirmBusyCount,
    setConfirmBusyCount,
    refreshError,
    acpModalOpen,
    setAcpModalOpen,
    editingAcpProbe,
    setEditingAcpProbe,
    acpModalError,
    setAcpModalError,
    confirmDeleteAcpId,
    setConfirmDeleteAcpId,
    workers,
    existingCustomAcpIds,
    orderedDesktopRuntimes,
    requiresRestart,
    syncDraftFromInspect,
  };
}

export type DesktopLocalNodeState = ReturnType<typeof useDesktopLocalNode>;
