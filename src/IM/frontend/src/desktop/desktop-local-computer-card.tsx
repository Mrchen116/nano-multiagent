import {desktopWindowEvents} from '@nano/product-contracts/window-bridge';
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
import { Link } from "react-router-dom";
import { accountEnabled, useAuthStore } from "../features/auth/auth-store";
import { ownerIdForUser } from "../features/settings/agents/agent-ownership";
import type { NodeSettingsProfile } from "../features/settings/im-settings-api";
import { BrowserPairingSection } from "../features/settings/nodes/browser-pairing-section";
import { CustomAcpWorkerModal } from "../features/settings/nodes/custom-acp-worker-modal";
import { computerName, computerVersion } from "../features/settings/nodes/node-display";
import { nodeUpdateNeedsRecovery, nodeUpdateSwitching } from "../features/settings/nodes/node-update-panel";
import { useTranslation } from "../i18n";
import { copyText } from "../clipboard";
import {
  controlDesktopLocalNode,
  deleteDesktopAcpWorker,
  DesktopApiError,
  getDesktopContext,
  inspectDesktopLocalNode,
  localInspectionScope,
  probeDesktopAcpWorker,
  probeDesktopWorkers,
  refreshDesktopWorkers,
  saveDesktopLocalNodeConfig,
  upsertDesktopAcpWorker,
  type DesktopHostContextResponse,
} from "./desktop-api";
import { getDesktopBootContext, getDesktopStorageKey, isDesktopClient, subscribeDesktopBootContext } from "./desktop-context";
import { DesktopNodeDiagnostics, hasLocalIssues } from "./desktop-node-diagnostics";
import { DesktopProxySummaryRow } from "../features/settings/general/general-settings-page";
import {
  localizeProxyErrorCode,
  sanitizeUiErrorText,
} from "./desktop-proxy-fields";
import { useDesktopUnsavedForm } from "./use-desktop-unsaved-form";
import "./desktop.css";

function localizeConfigSaveError(err: unknown, zh: boolean): string {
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

function formatLocalNodeError(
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

function desktopWorkerLabel(
  rt: WorkerRuntime,
  probe: DesktopWorkerProbeItem | undefined,
  zh: boolean,
): string {
  const builtin = WORKER_LABELS[rt];
  if (builtin) return zh ? builtin.zh : builtin.en;
  return probe?.display_name?.trim() || (isCustomAcpWorkerRuntime(rt) ? rt.slice(4) : rt);
}

/** Top-pinned "本机节点" progressive-disclosure card on `/settings/nodes` inside Crewden Desktop. */
export function DesktopLocalComputerCard({
  nodes,
  onSaveAlias,
  aliasSaving,
  aliasError,
  onResetAliasError,
  onOpenRecovery,
  defaultPairBrowserOpen,
}: {
  nodes: NodeSettingsProfile[];
  onSaveAlias(node: NodeSettingsProfile, alias: string): Promise<unknown>;
  aliasSaving: boolean;
  aliasError: boolean;
  onResetAliasError(): void;
  onOpenRecovery?(nodeId: string): void;
  defaultPairBrowserOpen?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const user = useAuthStore(s => s.user);
  const userId = user?.id;
  const ownerId = ownerIdForUser(user);
  const client = useQueryClient();

  const inspectQuery = useQuery({
    queryKey: ["desktop", "local-node", userId],
    queryFn: () => inspectDesktopLocalNode(),
    enabled: isDesktopClient() && Boolean(userId),
    refetchInterval: 10_000,
  });

  const inspectionScope = useSyncExternalStore(subscribeDesktopBootContext, localInspectionScope);
  const conflictKey = ["desktop", "resolved-conflict", inspectionScope];
  const sessionMode = useAuthStore(s => s.sessionMode);
  const revision = useAuthStore(s => s.revision);
  const contextSequence = useRef(0);
  const [contextError, setContextError] = useState<NonNullable<DesktopHostContextResponse["local_node_error"]> | null>(null);

  useEffect(() => {
    setContextError(null);
    if (!isDesktopClient() || !userId) {
      return;
    }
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
          if (error?.code !== "gateway_config_mismatch") client.removeQueries({queryKey: conflictKey});
          const resolved = client.getQueryData<string>(conflictKey);
          setContextError(error?.code === "gateway_config_mismatch" && resolved === (error.config_path ?? "") ? null : error ?? null);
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

  const inspect = inspectQuery.data;
  const matchedNode = inspect?.node_id ? nodes.find((n) => n.node_id === inspect.node_id) : undefined;

  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameEmpty, setRenameEmpty] = useState(false);

  const [selectedWorkerRuntimes, setSelectedWorkerRuntimes] = useState<WorkerRuntime[]>(["dsh"]);
  const [approvalSelect, setApprovalSelect] = useState<string>("");
  const [customApprovalModel, setCustomApprovalModel] = useState<string>("");
  const [envVars, setEnvVars] = useState<{ key: string; value: string }[]>([]);
  const [dirty, setDirty] = useState(false);
  useDesktopUnsavedForm(dirty || renaming);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [confirmBusyCount, setConfirmBusyCount] = useState<number | null>(null);
  const [liveWorkers, setLiveWorkers] = useState<DesktopWorkerProbeItem[] | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [acpModalOpen, setAcpModalOpen] = useState(false);
  const [editingAcpProbe, setEditingAcpProbe] = useState<DesktopWorkerProbeItem | null>(null);
  const [acpModalError, setAcpModalError] = useState<string | null>(null);
  const [confirmDeleteAcpId, setConfirmDeleteAcpId] = useState<CustomAcpWorkerRuntime | null>(null);

  const [logQuery, setLogQuery] = useState("");
  const [logCopied, setLogCopied] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);

  function syncDraftFromInspect(data: DesktopLocalInspectResponse) {
    const initialRuntimes = data.worker_runtimes && data.worker_runtimes.length > 0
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
    if (inspect && !dirty && !saveError && (inspect.ownership === "managed_online" || inspect.ownership === "managed_stopped")) {
      syncDraftFromInspect(inspect);
    }
  }, [inspect, dirty, saveError]);

  const windows = getDesktopBootContext()?.platform === "win32-x64";
  const candidatePath = [...envVars].reverse().find(({ key }) =>
    (windows ? key.trim().toUpperCase() : key.trim()) === "PATH",
  )?.value;
  const savedPath = [...(inspect?.environment ?? [])].reverse().find(({ key }) =>
    (windows ? key.trim().toUpperCase() : key.trim()) === "PATH",
  )?.value;
  useEffect(() => {
    if (!dirty || !inspect || (inspect.ownership !== "managed_online" && inspect.ownership !== "managed_stopped")) return;
    // Only re-probe when the draft PATH itself changed; reverting PATH back to savedPath restores the running Gateway snapshot.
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
  }, [candidatePath, savedPath, dirty, inspect]);

  const lifecycleMutation = useMutation({
    mutationFn: controlDesktopLocalNode,
    onSuccess: async (next) => {
      await client.cancelQueries({ queryKey:["desktop", "local-node", userId] });
      if (next.running) {
        setContextError(null);
      }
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
      // Partial local sync: update only the saved custom ACP runtime without touching unsaved proxy/env/approval/other runtime drafts.
      setSelectedWorkerRuntimes((prev) => {
        const next = res.catalog_item.enabled
          ? Array.from(new Set<WorkerRuntime>([...prev, variables.runtimeId])).sort(compareWorkerRuntimes)
          : prev.filter((rt) => rt !== variables.runtimeId);
        return next;
      });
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
      // Partial local sync: remove only the deleted custom ACP runtime while preserving all other unsaved drafts.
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
            ? text("至少需要保留 1 个已开启的后台执行引擎；请先启用其他引擎后再删除此条目。", "Cannot delete the only enabled background engine. Enable another engine first.")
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

  if (!isDesktopClient() || !inspect || (inspect.inspectionScope && inspect.inspectionScope !== inspectionScope)) return null;

  if (
    inspect.ownership === "unbound" ||
    inspect.ownership === "takeover_available" ||
    inspect.ownership === "foreign_owner"
  ) {
    return null;
  }

  const displayName = matchedNode ? computerName(matchedNode, inspect.node_name) : inspect.node_name;
  const running = Boolean(inspect.running);
  const envChanged = (() => {
    const savedEnv = (inspect.environment ?? [])
      .map((item) => ({ key: item.key.trim(), value: item.value }))
      .filter((item) => item.key !== "");
    const draftEnv = envVars
      .map((item) => ({ key: item.key.trim(), value: item.value }))
      .filter((item) => item.key !== "" || item.value.trim() !== "");
    if (savedEnv.length !== draftEnv.length) return true;
    return savedEnv.some((item, idx) => item.key !== draftEnv[idx]?.key || item.value !== draftEnv[idx]?.value);
  })();
  const requiresRestart = running && envChanged;
  const diagnostics = running && inspect.ownership === "managed_online" && !inspectQuery.isError &&
    accountEnabled(user) && ownerId && inspect.owner_id === ownerId && inspect.node_id && inspect.pid && inspect.diagnostics?.pid === inspect.pid &&
    inspect.inspectionScope === inspectionScope ? inspect.diagnostics : undefined;
  const hasIssues = hasLocalIssues(diagnostics);
  const activeNodeError = running
    ? null
    : (inspect.state_conflict ?? contextError ?? null);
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
  const recheck = async () => {
    const scope = localInspectionScope();
    const sequence = contextSequence.current;
    const {data, isSuccess} = await inspectQuery.refetch();
    // A fresh, matching read supersedes an older supervisor error even while stopped.
    if (!isSuccess || !data || data.inspectionScope !== scope || localInspectionScope() !== scope ||
        sequence !== contextSequence.current || data.state_conflict ||
        (data.owner_id && data.owner_id !== ownerId) || data.node_id !== inspect.node_id ||
        !["managed_online", "managed_stopped"].includes(data.ownership)) return;
    if (!isConfigMismatch && mutationErrorObj?.code !== "gateway_config_mismatch") return;
    contextSequence.current++;
    client.setQueryData(conflictKey, activeNodeError?.config_path ?? "");
    if (contextError?.code === "gateway_config_mismatch") setContextError(null);
    if (mutationErrorObj?.code === "gateway_config_mismatch") lifecycleMutation.reset();
  };
  const online = running && inspect.ready && inspect.connected && matchedNode?.status === "online";
  const localStatusLabel = !running
    ? isConfigMismatch
      ? text("配置冲突 · 无法启动", "Config conflict · Cannot start")
      : activeNodeError
        ? text("启动异常", "Startup error")
        : text("已停止运行", "Stopped")
    : !inspect.ready ? text("正在启动运行环境", "Starting runtime")
    : !online ? text("尚未连接到 IM", "Not connected to IM")
    : hasIssues ? text("在线 · 有运行提示", "Online · Needs attention")
    : diagnostics ? text("在线 · 运行正常", "Online · Ready") : text("在线", "Online");
  const statusChipClass = hasIssues ? "warn" : online ? "online" : !running && activeNodeError ? "warn" : "muted";
  const canManageRemote =
    Boolean(matchedNode) &&
    matchedNode!.status === "online" &&
    !nodeUpdateSwitching(matchedNode!.update) &&
    !nodeUpdateNeedsRecovery(matchedNode!.update);
  const versionText = matchedNode ? computerVersion(matchedNode) : inspect.version || "—";
  const agentList = inspect.agents ?? [];
  const assistantSummary = agentList.length
    ? text(
        `${agentList.length} 位助手（${agentList.map((a) => a.display_name).join("、")}）`,
        `${agentList.length} assistants (${agentList.map((a) => a.display_name).join(", ")})`,
      )
    : t("computers.assistantCount", { count: matchedNode?.agent_count ?? 0 });

  const workers = liveWorkers ?? inspect.workers ?? [];
  const existingCustomAcpIds = workers
    .map((w) => w.runtime)
    .filter((rt) => isCustomAcpWorkerRuntime(rt));
  const orderedDesktopRuntimes = Array.from(
    new Set<WorkerRuntime>([...builtinWorkerRuntimes, ...existingCustomAcpIds]),
  ).sort(compareWorkerRuntimes);
  const logs = (inspect.logs ?? []).filter(
    (line) => !logQuery.trim() || line.toLowerCase().includes(logQuery.trim().toLowerCase()),
  );
  const effectiveApprovalModel =
    approvalSelect === "__custom__" ? customApprovalModel.trim() || null : approvalSelect || null;

  return (
    <section className="local-computer-card" aria-label={text("本机节点", "Local node")} data-testid="desktop-local-computer-card">
      <div className="local-computer-summary">
        <div style={{ flex: "1 1 260px", minWidth: 0 }}>
          {renaming && matchedNode ? (
            <form
              className="desktop-action-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (!renameDraft.trim()) {
                  setRenameEmpty(true);
                  return;
                }
                void onSaveAlias(matchedNode, renameDraft.trim())
                  .then(() => setRenaming(false))
                  .catch(() => {});
              }}
            >
              <input
                className="desktop-text-input"
                style={{ maxWidth: 240 }}
                aria-label={t("computers.name")}
                value={renameDraft}
                disabled={aliasSaving}
                onChange={(e) => {
                  setRenameDraft(e.target.value);
                  setRenameEmpty(false);
                  onResetAliasError();
                }}
              />
              <button type="submit" className="desktop-btn primary compact" disabled={aliasSaving}>
                {t(aliasSaving ? "settings.nodes.saving" : "computers.saveName")}
              </button>
              <button
                type="button"
                className="desktop-btn compact"
                disabled={aliasSaving}
                onClick={() => {
                  setRenaming(false);
                  setRenameEmpty(false);
                  onResetAliasError();
                }}
              >
                {t("common.cancel")}
              </button>
              {(renameEmpty || aliasError) && (
                <p className="node-form-error" role="alert" style={{ width: "100%", margin: "4px 0 0" }}>
                  {t(renameEmpty ? "computers.nameRequired" : "computers.saveFailed")}
                </p>
              )}
            </form>
          ) : (
            <div className="local-computer-title-row">
              <h2>{displayName}</h2>
              <span className="desktop-chip">{text("本机节点", "Local node")}</span>
              <span className={`desktop-chip ${statusChipClass}`}>
                <span className={`desktop-status-dot${online ? " online" : ""}`} />
                {localStatusLabel}
              </span>
              {matchedNode && (
                <button
                  type="button"
                  className="desktop-btn subtle compact"
                  disabled={!canManageRemote}
                  onClick={() => {
                    setRenameDraft(displayName);
                    setRenameEmpty(false);
                    onResetAliasError();
                    setRenaming(true);
                  }}
                >
                  {text("改名", "Rename")}
                </button>
              )}
            </div>
          )}
          <div className="local-computer-meta">
            <span>Nano {versionText}</span>
            <span>·</span>
            <span>{assistantSummary}</span>
          </div>
        </div>

        <div className="local-computer-controls">
          {online && matchedNode && canManageRemote ? (
            <Link className="desktop-btn compact" to={`/settings/nodes/${encodeURIComponent(matchedNode.node_id)}/agents/new`}>
              + {text("新建助手", "Create assistant")}
            </Link>
          ) : (
            <button type="button" className="desktop-btn compact" disabled>
              + {text("新建助手", "Create assistant")}
            </button>
          )}
          {running ? (
            <>
              <button
                type="button"
                className="desktop-btn compact"
                disabled={lifecycleMutation.isPending}
                onClick={() => lifecycleMutation.mutate({ action: "restart" })}
              >
                {text("重启", "Restart")}
              </button>
              <button
                type="button"
                className="desktop-btn compact"
                disabled={lifecycleMutation.isPending}
                onClick={() => lifecycleMutation.mutate({ action: "stop" })}
              >
                {text("停止", "Stop")}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="desktop-btn primary compact"
              disabled={lifecycleMutation.isPending}
              onClick={() => lifecycleMutation.mutate({ action: "start" })}
            >
              {text("启动", "Start")}
            </button>
          )}
        </div>
      </div>

      {diagnostics && hasIssues && <DesktopNodeDiagnostics status={diagnostics} nodeId={inspect.node_id!} agents={inspect.agents} text={text}
        online={sessionMode === "online"} busy={inspectQuery.isFetching || lifecycleMutation.isPending} refresh={recheck}
        onGuide={onOpenRecovery ? () => onOpenRecovery(inspect.node_id!) : undefined} />}

      {formattedNodeError && (
        <div
          className="desktop-server-callout warn"
          role="alert"
          data-testid="desktop-local-node-error"
          style={{ margin: "0 22px 12px" }}
        >
          <strong>{formattedNodeError.title}</strong>
          <div style={{ fontSize: 12.5, color: "var(--im-text-muted)", marginTop: 4 }}>
            {formattedNodeError.guidance}
          </div>
          {formattedNodeError.configPath && (
            <div style={{ fontSize: 12, color: "var(--im-text-muted)", marginTop: 4, wordBreak: "break-all" }}>
              {text("冲突配置路径：", "Conflicting config: ")}
              <code>{formattedNodeError.configPath}</code>
            </div>
          )}
        </div>
      )}

      {formattedMutationError && (
        <div className="desktop-server-callout warn" role="alert" style={{ margin: "0 22px 12px" }}>
          <strong>{formattedMutationError.title}</strong>
          <div style={{ fontSize: 12.5, color: "var(--im-text-muted)", marginTop: 4 }}>
            {formattedMutationError.guidance}
          </div>
        </div>
      )}

      {(isConfigMismatch || mutationErrorObj?.code === "gateway_config_mismatch") && (
        <button type="button" className="desktop-btn compact" style={{margin:"0 22px 12px"}}
          disabled={inspectQuery.isFetching || lifecycleMutation.isPending} onClick={recheck}>
          {text("重新检查", "Check again")}
        </button>
      )}

      <div className="local-quick-strip">
        <div>
          <strong style={{ fontSize: 13 }}>{text("开机登录自启", "Start at login")}</strong>
          <span style={{ fontSize: 12, color: "var(--im-text-muted)", marginLeft: 6 }}>
            {text(
              "登录电脑后静默驻留托盘并在后台自动启动（即时保存，不打断当前任务）",
              "Stay silently in tray/menubar on login and start automatically in the background (saved instantly)",
            )}
          </span>
        </div>
        <button
          type="button"
          className="desktop-switch"
          role="switch"
          aria-label={text("开机登录自启", "Start at login")}
          aria-checked={Boolean(inspect.autostart)}
          disabled={lifecycleMutation.isPending}
          onClick={() => lifecycleMutation.mutate({ action: "autostart", enabled: !inspect.autostart })}
        >
          <i />
        </button>
      </div>

      {inspect.browser?.supported && (
        <BrowserPairingSection
          variant="desktop-strip"
          nodeId={inspect.node_id}
          initialBrowser={inspect.browser}
          localDesktopTransport
          defaultExpanded={defaultPairBrowserOpen}
        />
      )}

      <details className="local-section-disclosure" onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}>
        <summary>
          <span>
            {text(
              "高级运行设置（外部编程工具 · 网络代理 · 安全审核模型 · 环境变量）",
              "Advanced runtime settings (External coding tools · Proxy · Safety review model · Environment)",
            )}
          </span>
          <span style={{ fontSize: 12, color: "var(--im-accent)" }}>
            {dirty
              ? text("● 有待保存修改", "● Unsaved changes")
              : advancedOpen
                ? text("收起设置 ▴", "Collapse ▴")
                : text("展开设置 ▾", "Expand ▾")}
          </span>
        </summary>
        <div className="local-sections-grid">
          <div className="local-panel-box">
            <h3>
              <span>{text("开放的后台执行引擎", "Enabled background engines")}</span>
              <span style={{ display: "inline-flex", flexWrap: "wrap", gap: 6 }}>
                <button
                  type="button"
                  className="desktop-btn subtle compact"
                  data-testid="desktop-add-custom-acp-btn"
                  disabled={upsertAcpMutation.isPending || deleteAcpMutation.isPending}
                  onClick={() => {
                    setEditingAcpProbe(null);
                    setAcpModalError(null);
                    setAcpModalOpen(true);
                  }}
                >
                  {text("+ 添加本地 ACP 引擎", "+ Add local ACP engine")}
                </button>
                <button
                  type="button"
                  className="desktop-btn subtle compact"
                  disabled={refreshWorkersMutation.isPending}
                  onClick={() => refreshWorkersMutation.mutate()}
                >
                  {refreshWorkersMutation.isPending
                    ? text("刷新中…", "Refreshing…")
                    : text("刷新可用模型", "Refresh available models")}
                </button>
              </span>
            </h3>
            <p className="hint">
              {text(
                "勾选允许本机助手调用的执行引擎（至少保留 1 项）；未勾选的引擎不会出现在助手配置中。",
                "Select the background engines assistants on this computer may use (keep at least one enabled).",
              )}
            </p>
            {refreshError && (
              <p className="node-form-error" role="alert" style={{ margin: "0 0 8px" }}>
                {refreshError}
              </p>
            )}
            <div className="local-worker-options" role="group" aria-label={text("开放的后台执行引擎", "Enabled background engines")}>
              {orderedDesktopRuntimes.map((rt) => {
                const probe = workers.find((w) => w.runtime === rt);
                const isCustom = isCustomAcpWorkerRuntime(rt);
                const available = rt === "dsh" ? true : Boolean(probe?.available);
                const restartRequired = rt !== "dsh" && !available && Boolean(probe?.restart_required);
                const checked = selectedWorkerRuntimes.includes(rt);
                const modelCount = probe?.models?.length ?? 0;
                const modelSummary = restartRequired
                  ? text(
                      "当前运行中的节点进程尚未加载该路径，重启节点后生效",
                      "Running node process has not loaded this path yet; restart the node to apply",
                    )
                  : !available
                    ? isCustom
                      ? null
                      : text("安装后自动探测可用模型", "Models auto-discovered once installed")
                    : probe?.model_probe_status === "ready" || probe?.model_probe_status === "cached"
                      ? text(
                          `已发现 ${modelCount} 个模型${probe.default_model ? ` · 默认 ${probe.default_model}` : ""}`,
                          `${modelCount} models discovered${probe.default_model ? ` · default ${probe.default_model}` : ""}`,
                        )
                      : probe?.model_probe_status === "unavailable"
                        ? isCustom && probe?.detail
                          ? probe.detail
                          : text("暂无法列出模型（仍可使用该引擎默认模型）", "Model list unavailable (engine default still works)")
                        : probe?.model_probe_status === "unprobed"
                          ? text("尚未探测模型（点击右上角刷新）", "Models not probed yet (click Refresh)")
                          : null;
                const detailText =
                  rt === "dsh"
                    ? text("随客户端内置 · 无需额外安装", "Built into Crewden · No extra install needed")
                    : isCustom && !available && probe?.detail
                      ? probe.detail
                      : restartRequired && probe?.resolved_path
                        ? `${text("已检测到", "Detected")} · ${probe.resolved_path}（${text("重启节点后生效", "Restart node to apply")}）`
                        : probe?.resolved_path
                          ? `${text("已检测到", "Detected")} · ${probe.resolved_path}`
                          : isCustom && probe?.acp
                            ? probe.detail || `${text("未找到命令", "Command not found")} ${probe.acp.command}`
                            : text(
                                "本机暂未安装（安装后自动识别，也可在下方补充 PATH）",
                                "Not installed yet (auto-detected once installed, or add PATH below)",
                              );
                const labelText = desktopWorkerLabel(rt, probe, zh);
                const customModeBadge =
                  isCustom && available && probe?.acp?.mode?.trim()
                    ? (() => {
                        const modeId = probe.acp.mode.trim();
                        const matched = probe.acp.available_modes?.find((m) => m.id === modeId);
                        const label = matched?.name && matched.name !== matched.id ? `${matched.name} (${matched.id})` : modeId;
                        return text(`模式: ${label}`, `Mode: ${label}`);
                      })()
                    : null;
                const confirmingDelete = isCustom && confirmDeleteAcpId === rt;
                return (
                  <div key={rt} className="local-worker-option-wrap" data-testid={`desktop-worker-row-${rt}`}>
                    <button
                      type="button"
                      className="local-worker-option"
                      role="checkbox"
                      aria-checked={checked}
                      onClick={() => {
                        setSelectedWorkerRuntimes((prev) =>
                          prev.includes(rt)
                            ? prev.filter((item) => item !== rt)
                            : Array.from(new Set<WorkerRuntime>([...prev, rt])).sort(compareWorkerRuntimes),
                        );
                        setDirty(true);
                        setSaveError(null);
                      }}
                    >
                      <span className={`local-worker-check${checked ? " checked" : ""}`} aria-hidden="true">
                        {checked ? "✓" : ""}
                      </span>
                      <div>
                        <strong style={{ fontSize: 13 }}>
                          {labelText}
                          {isCustom && <code style={{ marginLeft: 6, fontSize: 11, fontWeight: 500, opacity: 0.72 }}>{rt}</code>}
                          {customModeBadge && (
                            <span
                              className="node-runtime-mode-pill"
                              style={{ marginLeft: 6 }}
                              data-testid={`desktop-acp-mode-pill-${rt}`}
                            >
                              {customModeBadge}
                            </span>
                          )}
                        </strong>
                        <small style={!available && isCustom && probe?.detail ? { color: "#b42318" } : undefined}>
                          {detailText}
                        </small>
                        {modelSummary && <small>{modelSummary}</small>}
                      </div>
                      <span className={`desktop-chip ${available ? "online" : "warn"}`}>
                        {available
                          ? text("可用", "Ready")
                          : restartRequired
                            ? text("需重启节点", "Restart required")
                            : isCustom
                              ? text("不可用", "Unavailable")
                              : text("未安装", "Not found")}
                      </span>
                    </button>
                    {isCustom && probe && (
                      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 4 }}>
                        {confirmingDelete ? (
                          <>
                            <button
                              type="button"
                              className="desktop-btn compact"
                              style={{ color: "#fff", background: "#b42318", borderColor: "#b42318" }}
                              data-testid={`desktop-confirm-delete-acp-${rt}`}
                              disabled={deleteAcpMutation.isPending}
                              onClick={() => deleteAcpMutation.mutate(rt)}
                            >
                              {deleteAcpMutation.isPending ? text("删除中…", "Deleting…") : text("确认删除", "Confirm")}
                            </button>
                            <button
                              type="button"
                              className="desktop-btn subtle compact"
                              onClick={() => setConfirmDeleteAcpId(null)}
                            >
                              {text("取消", "Cancel")}
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="desktop-btn subtle compact"
                              data-testid={`desktop-edit-acp-${rt}`}
                              onClick={() => {
                                setEditingAcpProbe(probe);
                                setAcpModalError(null);
                                setAcpModalOpen(true);
                              }}
                            >
                              {text("编辑", "Edit")}
                            </button>
                            <button
                              type="button"
                              className="desktop-btn subtle compact"
                              style={{ color: "#b42318" }}
                              data-testid={`desktop-delete-acp-${rt}`}
                              onClick={() => setConfirmDeleteAcpId(rt)}
                            >
                              {text("删除", "Delete")}
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {selectedWorkerRuntimes.length === 0 && (
              <p className="node-form-error" role="alert" style={{ margin: "8px 0 0" }}>
                {text("至少需要勾选 1 个开放的后台执行引擎才能保存。", "Select at least one background engine before saving.")}
              </p>
            )}
          </div>

          <div className="local-panel-box">
            <h3>{text("网络代理（本机全局）", "Network proxy (machine-wide)")}</h3>
            <p className="hint">
              {text(
                "统一管理桌面端、本机节点、网页抓取与命令行工具的出站代理；默认跟随系统代理，修改后免重启立即生效。",
                "Manage outbound proxy routing for Crewden Desktop, local node, web fetching, and CLI tools. Follows OS proxy by default and hot-applies without restart.",
              )}
            </p>
            {advancedOpen && <DesktopProxySummaryRow testId="local-node-proxy-summary" />}
          </div>

          <div className="local-panel-box full" data-testid="desktop-guardrail-model-section">
            <h3>{text("安全审核模型", "Safety review model")}</h3>
            <p className="hint">
              {text(
                "用于对外协作时的隐私与安全复查以及电脑操作审核；配好模型 API 后会自动开启，也可在此指定轻量专用模型。",
                "Used for AI privacy and safety checks in team chats and computer actions. Turns on automatically once a model API is added; optionally pick a dedicated lightweight model here.",
              )}
            </p>
            {(inspect.registered_models ?? []).length === 0 ? (
              <div className="desktop-server-callout warn" data-testid="desktop-guardrail-zero-api-guide" style={{ margin: 0 }}>
                <strong>{text("尚未开启 AI 安全把关（未配模型 API）", "AI safety review is off (no model API)")}</strong>
                <div style={{ fontSize: 12.5, color: "var(--im-text-muted)", marginTop: 4 }}>
                  {text(
                    "如果主要自己使用外部助手，可以不配模型 API；需要和同事协作或在操作电脑前多一层 AI 把关时，添一个轻量模型 API 就会自动开启。",
                    "Optional for solo external-assistant use. Add a lightweight model API anytime when collaborating with teammates or wanting extra AI checks before computer actions.",
                  )}
                </div>
                {inspect.node_id && (
                  <div style={{ marginTop: 8 }}>
                    <Link
                      className="desktop-btn compact"
                      data-testid="desktop-guardrail-add-api-link"
                      to={`/settings/models?node=${encodeURIComponent(inspect.node_id)}&returnTo=${encodeURIComponent("/settings/nodes")}&purpose=guardrail`}
                    >
                      {text("前往「模型」添加轻量模型 API", "Add a lightweight model API under Models")}
                    </Link>
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="local-field" style={{ marginBottom: approvalSelect === "__custom__" ? 8 : 0 }}>
                  <label htmlFor="desktop-approval-model">{text("安全审核模型", "Safety review model")}</label>
                  <select
                    id="desktop-approval-model"
                    className="desktop-select-input"
                    value={approvalSelect}
                    onChange={(e) => {
                      setApprovalSelect(e.target.value);
                      setDirty(true);
                      setSaveError(null);
                    }}
                  >
                    <option value="">{text("自动使用默认模型（外部引擎用节点默认，内置引擎跟随各自模型）", "Auto default (node default for external engines; own model for built-in)")}</option>
                    {(inspect.registered_models ?? []).map((m) => (
                      <option key={m.name} value={m.name}>
                        {m.name}（{m.display_name || text("已添加", "Added")}）
                      </option>
                    ))}
                    <option value="__custom__">{text("手动输入模型标识…", "Enter custom model identifier…")}</option>
                  </select>
                </div>
                {approvalSelect === "__custom__" && (
                  <div className="local-field" style={{ marginBottom: 0 }}>
                    <input
                      className="desktop-text-input"
                      aria-label={text("自定义安全审核模型标识", "Custom safety review model identifier")}
                      placeholder="provider:model-id"
                      value={customApprovalModel}
                      onChange={(e) => {
                        setCustomApprovalModel(e.target.value);
                        setDirty(true);
                        setSaveError(null);
                      }}
                    />
                  </div>
                )}
              </>
            )}
          </div>

          <div className="local-panel-box full">
            <h3>
              <span>{text("本机环境变量", "Environment variables")}</span>
              <button
                type="button"
                className="desktop-btn subtle compact"
                onClick={() => {
                  setEnvVars((rows) => [...rows, { key: "", value: "" }]);
                  setDirty(true);
                  setSaveError(null);
                }}
              >
                + {text("添加变量", "Add variable")}
              </button>
            </h3>
            <p className="hint">
              {text(
                "为本机命令行工具补充自定义环境变量（例如自定义 PATH 目录或内网工具地址）。",
                "Pass custom environment variables to local CLI tools (such as custom PATH folders or internal service URLs).",
              )}
            </p>
            <div className="local-env-list">
              {envVars.map((row, idx) => (
                <div key={idx} className="env-item-card">
                  <input
                    className="desktop-text-input"
                    value={row.key}
                    placeholder={text("变量名（如 SEARXNG_URL）", "Variable name (e.g. PATH)")}
                    aria-label={text("环境变量名", "Environment variable name")}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEnvVars((rows) => rows.map((r, i) => (i === idx ? { ...r, key: val } : r)));
                      setDirty(true);
                      setSaveError(null);
                    }}
                  />
                  <input
                    className="desktop-text-input"
                    value={row.value}
                    placeholder={text("变量值", "Variable value")}
                    aria-label={text("环境变量值", "Environment variable value")}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEnvVars((rows) => rows.map((r, i) => (i === idx ? { ...r, value: val } : r)));
                      setDirty(true);
                      setSaveError(null);
                    }}
                  />
                  <button
                    type="button"
                    className="desktop-btn compact"
                    onClick={() => {
                      setEnvVars((rows) => rows.filter((_, i) => i !== idx));
                      setDirty(true);
                      setSaveError(null);
                    }}
                  >
                    {text("移除此项", "Remove")}
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div
            className={`local-save-bar ${saveError ? "error" : confirmBusyCount !== null || dirty ? "warn" : ""}`}
            role={saveError || confirmBusyCount !== null ? "alert" : undefined}
          >
            <div style={{ fontSize: 13, flex: "1 1 220px", minWidth: 0 }}>
              {confirmBusyCount !== null ? (
                <>
                  <strong>{text("存在运行中的本机任务：", "Active local tasks running: ")}</strong>
                  {text(
                    `当前有 ${confirmBusyCount} 项任务正在执行，立即重启将中断当前轮次。请确认立即重启，或等待任务完成后再保存。`,
                    `${confirmBusyCount} task(s) are currently running on this computer. Confirm immediate restart or wait until they finish.`,
                  )}
                </>
              ) : saveError ? (
                <>
                  <strong>{text("配置未生效：", "Settings not applied: ")}</strong>
                  {saveError}
                </>
              ) : dirty ? (
                requiresRestart ? (
                  <>
                    <strong>{text("待重启生效：", "Restart required: ")}</strong>
                    {(inspect.active_tasks ?? 0) > 0
                      ? text(
                          `当前有 ${inspect.active_tasks} 项本机任务正在执行；修改了环境变量，点击保存时会再次向你确认重启时机。`,
                          `${inspect.active_tasks} task(s) currently running; environment variable edits require confirming restart.`,
                        )
                      : text("修改了环境变量，保存后将自动平滑重启本机服务以应用新设置。", "Environment variable edits smoothly restart the local service when saved.")}
                  </>
                ) : running ? (
                  <>
                    <strong>{text("免重启热生效：", "Hot-apply without restart: ")}</strong>
                    {text("仅修改了执行引擎或审批模型，保存后立即生效，不会中断正在运行的任务。", "Only execution engines or approval model changed; saving applies immediately without restarting.")}
                  </>
                ) : (
                  <>
                    <strong>{text("有待保存修改：", "Unsaved changes: ")}</strong>
                    {text("保存后将写入本机设置，下次启动即生效。", "Saving updates local settings for the next start.")}
                  </>
                )
              ) : saveNotice ? (
                <span style={{ color: "#286744", fontWeight: 600 }}>{saveNotice}</span>
              ) : (
                <span style={{ color: "var(--im-text-muted)" }}>
                  {text("当前显示的是本机节点正在生效的设置。", "Showing the active settings on this node.")}
                </span>
              )}
            </div>
            <div className="desktop-action-row">
              {confirmBusyCount !== null ? (
                <>
                  <button
                    type="button"
                    className="desktop-btn compact"
                    disabled={configMutation.isPending}
                    onClick={() => setConfirmBusyCount(null)}
                  >
                    {text("等待任务完成", "Wait for tasks")}
                  </button>
                  <button
                    type="button"
                    className="desktop-btn primary compact"
                    disabled={configMutation.isPending || selectedWorkerRuntimes.length === 0}
                    onClick={() => {
                      configMutation.mutate({
                        worker_runtimes: selectedWorkerRuntimes,
                        worker_runtime: selectedWorkerRuntimes[0],
                        tool_approval_model: effectiveApprovalModel,
                        environment: envVars.filter((r) => r.key.trim() !== "" || r.value.trim() !== ""),
                        confirm_restart: true,
                      });
                    }}
                  >
                    {configMutation.isPending
                      ? text("正在重启…", "Restarting…")
                      : text("确认立即保存并重启", "Confirm restart now")}
                  </button>
                </>
              ) : (
                <>
                  {(dirty || saveError) && (
                    <button
                      type="button"
                      className="desktop-btn compact"
                      disabled={configMutation.isPending}
                      onClick={() => {
                        setSaveError(null);
                        setConfirmBusyCount(null);
                        syncDraftFromInspect(inspect);
                      }}
                    >
                      {text("放弃修改", "Discard changes")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="desktop-btn primary compact"
                    disabled={(!dirty && !saveError) || configMutation.isPending || selectedWorkerRuntimes.length === 0}
                    onClick={() => {
                      if (selectedWorkerRuntimes.length === 0) return;
                      if (requiresRestart && (inspect.active_tasks ?? 0) > 0) {
                        setConfirmBusyCount(inspect.active_tasks ?? 1);
                        return;
                      }
                      configMutation.mutate({
                        worker_runtimes: selectedWorkerRuntimes,
                        worker_runtime: selectedWorkerRuntimes[0],
                        tool_approval_model: effectiveApprovalModel,
                        environment: envVars.filter((r) => r.key.trim() !== "" || r.value.trim() !== ""),
                      });
                    }}
                  >
                    {configMutation.isPending
                      ? text("正在保存…", "Saving…")
                      : requiresRestart
                        ? text("保存并重启生效", "Save & restart to apply")
                        : text("保存设置", "Save settings")}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </details>

      <details className="local-section-disclosure" onToggle={(e) => setLogsOpen(e.currentTarget.open)}>
        <summary>
          <span>{text("本机运行日志与连接诊断", "Local logs & diagnostics")}</span>
          <span style={{ fontSize: 12, color: "var(--im-text-muted)" }}>
            {logsOpen ? text("收起日志 ▴", "Collapse logs ▴") : text("查看 / 搜索日志 ▾", "View / search logs ▾")}
          </span>
        </summary>
        <div style={{ padding: "4px 22px 20px" }}>
          <div className="local-log-toolbar">
            <input
              className="desktop-text-input"
              style={{ maxWidth: 260, minHeight: 32 }}
              placeholder={text("搜索日志关键字（如 WARN、probe）…", "Filter logs (e.g. WARN, probe)…")}
              aria-label={text("搜索运行日志", "Filter runtime logs")}
              value={logQuery}
              onChange={(e) => setLogQuery(e.target.value)}
            />
            <button type="button" className="desktop-btn compact" onClick={() => void inspectQuery.refetch()}>
              {text("刷新", "Refresh")}
            </button>
            <button
              type="button"
              className="desktop-btn compact"
              onClick={() => {
                void copyText(logs.join("\n")).then((ok) => {
                  if (!ok) return;
                  setLogCopied(true);
                  window.setTimeout(() => setLogCopied(false), 1800);
                });
              }}
            >
              {logCopied ? text("已复制", "Copied") : text("复制日志", "Copy logs")}
            </button>
          </div>
          <div className="local-log-viewer" data-testid="desktop-local-log-viewer">
            {logs.length ? logs.join("\n") : text("无匹配的日志记录", "No matching log entries")}
          </div>
        </div>
      </details>

      <CustomAcpWorkerModal
        open={acpModalOpen}
        editingItem={editingAcpProbe}
        existingIds={existingCustomAcpIds}
        submitting={upsertAcpMutation.isPending}
        errorMessage={acpModalError}
        onClose={() => {
          setAcpModalOpen(false);
          setEditingAcpProbe(null);
          setAcpModalError(null);
        }}
        onProbe={async (payload, signal) => (await probeDesktopAcpWorker(payload, signal)).probe}
        onSubmit={async (runtimeId, payload) => {
          const res = await upsertAcpMutation.mutateAsync({ runtimeId, payload });
          return res.catalog_item;
        }}
      />
    </section>
  );
}
