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
  DesktopApiError,
  getDesktopContext,
  inspectDesktopLocalNode,
  localInspectionScope,
  probeDesktopWorkers,
  refreshDesktopWorkers,
  saveDesktopLocalNodeConfig,
  upsertDesktopAcpWorker,
  type DesktopHostContextResponse,
} from "./desktop-api";
import { getDesktopBootContext, getDesktopStorageKey, isDesktopClient, subscribeDesktopBootContext } from "./desktop-context";
import { hasLocalIssues } from "./desktop-node-diagnostics";
import { localizeProxyErrorCode, sanitizeUiErrorText } from "./desktop-proxy-fields";
import { useDesktopUnsavedForm } from "./use-desktop-unsaved-form";

/** Localize local-node config save errors into safe, user-facing messages. */
export function localizeConfigSaveError(err: unknown, zh: boolean): string {
  const code = err instanceof DesktopApiError ? err.code : undefined;
  const raw = err instanceof Error ? err.message : "";
  if (code === "invalid_proxy_scheme" || raw.includes("socks://")) {
    return localizeProxyErrorCode("invalid_proxy_scheme", zh);
  }
  if (code === "invalid_proxy_credentials" || raw.includes("Proxy credentials")) {
    return localizeProxyErrorCode("invalid_proxy_credentials", zh);
  }
  if (code === "invalid_proxy_url" || raw.includes("Proxy URL")) {
    return localizeProxyErrorCode("invalid_proxy_url", zh);
  }
  if (code === "unregistered_approval_model" || raw.includes("tool_approval_model is not registered")) {
    return zh
      ? "所选安全审核模型尚未在本机注册，请先在「模型」中添加或恢复默认跟随。"
      : "The selected safety review model is not registered yet; add it in Models or reset to default.";
  }
  if (code === "invalid_env_var" || raw.includes("environment variable") || raw.includes("managed automatically")) {
    return zh
      ? "环境变量名称或取值格式不合法（请使用字母/下划线开头且不重复，代理变量请在上方代理区设置）。"
      : "Invalid or duplicate environment variable name/value.";
  }
  if (code === "invalid_worker_runtimes" || raw.includes("worker runtime")) {
    return zh
      ? "至少需要保留一个开放的后台执行引擎，请勾选至少一项后再保存。"
      : "At least one background engine must remain enabled before saving.";
  }
  if (code === "node_updating") {
    return zh
      ? "本机服务正在升级切换中，请稍候完成后再保存。"
      : "The local service is currently updating; please try again once it finishes.";
  }
  if (code === "restart_rolled_back" || raw.includes("rolled back")) {
    return zh
      ? "新设置重启后未能正常就绪，已自动回退至原先可用的设置与运行状态。"
      : "Restart failed under the new settings; automatically rolled back to the previous working configuration.";
  }
  const safeRaw = sanitizeUiErrorText(raw);
  return safeRaw || (zh ? "保存设置失败，已保留原可用设置。" : "Failed to apply settings; previous configuration preserved.");
}

/** Format sanitized local-node conflict or startup errors for the UI. */
export function formatLocalNodeError(
  error: { code?: string; message?: string; config_path?: string },
  zh: boolean,
): { title: string; guidance: string; configPath?: string } {
  const raw = error.message ?? "";
  if (
    error.code === "gateway_config_mismatch" ||
    raw.includes("Gateway state belongs to another config")
  ) {
    return {
      title: zh
        ? "检测到另一份配置的本地节点仍在运行，无法启动当前配置节点"
        : "Another configured local node is still running; cannot start this configuration",
      guidance: zh
        ? "为避免误停旧节点，已拒绝向其发送信号。请先停止正在运行的旧节点，或检查数据目录中的 .gateway-state.json 后再试。"
        : "Refused to signal the running process to protect it. Stop the other node first or check .gateway-state.json in the data directory, then retry.",
      configPath: error.config_path,
    };
  }
  const firstLine = sanitizeUiErrorText(raw.split(/\r?\n/, 1)[0] ?? "");
  return {
    title: zh ? "本地节点启动失败" : "Local node failed to start",
    guidance:
      firstLine ||
      (zh
        ? "请展开下方运行日志排查原因，或稍后点击「启动」重试。"
        : "Expand the logs below for details, or click Start to retry."),
  };
}

const WORKER_LABELS: Record<string, { zh: string; en: string }> = {
  dsh: { zh: "内置默认引擎（开箱即用）", en: "Built-in default engine (Ready out of the box)" },
  codex: { zh: "Codex CLI", en: "Codex CLI" },
  claude: { zh: "Claude Code", en: "Claude Code" },
  antigravity: { zh: "Antigravity CLI", en: "Antigravity CLI" },
};

/** Resolve localized display label for a Desktop local-node worker runtime. */
export function desktopWorkerLabel(
  rt: WorkerRuntime,
  probe: DesktopWorkerProbeItem | undefined,
  zh: boolean,
): string {
  const builtin = WORKER_LABELS[rt];
  if (builtin) return zh ? builtin.zh : builtin.en;
  return probe?.display_name?.trim() || (isCustomAcpWorkerRuntime(rt) ? rt.slice(4) : rt);
}

/** Shared state, mutations, conflict supervision, and draft management for the Desktop local node. */
export function useDesktopLocalNode(nodes: NodeSettingsProfile[]) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const user = useAuthStore((s) => s.user);
  const userId = user?.id;
  const ownerId = ownerIdForUser(user);
  const sessionMode = useAuthStore((s) => s.sessionMode);
  const revision = useAuthStore((s) => s.revision);
  const client = useQueryClient();

  const inspectQuery = useQuery({
    queryKey: ["desktop", "local-node", userId],
    queryFn: () => inspectDesktopLocalNode(),
    enabled: isDesktopClient() && Boolean(userId),
    refetchInterval: 10_000,
  });

  const inspectionScope = useSyncExternalStore(subscribeDesktopBootContext, localInspectionScope);
  const conflictKey = ["desktop", "resolved-conflict", inspectionScope];
  const contextSequence = useRef(0);
  const [contextError, setContextError] = useState<NonNullable<DesktopHostContextResponse["local_node_error"]> | null>(null);

  useEffect(() => {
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
  }, [client, userId, inspectionScope, revision]);

  const rawInspect = inspectQuery.data;
  const scopeMatches = Boolean(
    rawInspect && (!rawInspect.inspectionScope || rawInspect.inspectionScope === inspectionScope),
  );
  const inspect = isDesktopClient() && scopeMatches ? rawInspect : undefined;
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

  useEffect(() => {
    if (inspect && !dirty && !saveError && isManagedLocal) {
      syncDraftFromInspect(inspect);
    }
  }, [inspect, dirty, saveError, isManagedLocal]);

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
    onSuccess: (next) => {
      setSaveError(null);
      setConfirmBusyCount(null);
      setSaveNotice(
        next.restarted === true
          ? text("已保存并重启本机服务生效。", "Saved and restarted the local service.")
          : next.running
            ? text("已免重启热更新生效。", "Saved and applied immediately without restart.")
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

  const running = Boolean(inspect?.running);
  const envChanged = (() => {
    const savedEnv = (inspect?.environment ?? [])
      .map((item) => ({ key: item.key.trim(), value: item.value }))
      .filter((item) => item.key !== "");
    const draftEnv = envVars
      .map((item) => ({ key: item.key.trim(), value: item.value }))
      .filter((item) => item.key !== "" || item.value.trim() !== "");
    if (savedEnv.length !== draftEnv.length) return true;
    return savedEnv.some((item, idx) => item.key !== draftEnv[idx]?.key || item.value !== draftEnv[idx]?.value);
  })();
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
    const scope = localInspectionScope();
    const sequence = contextSequence.current;
    const { data, isSuccess } = await inspectQuery.refetch();
    if (
      !isSuccess ||
      !data ||
      !inspect ||
      data.inspectionScope !== scope ||
      localInspectionScope() !== scope ||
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
