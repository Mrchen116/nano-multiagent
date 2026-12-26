import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  builtinWorkerRuntimes,
  compareWorkerRuntimes,
  isCustomAcpWorkerRuntime,
  type CustomAcpWorkerRuntime,
  type CustomAcpWorkerUpsertInput,
  type WorkerRuntime,
  type WorkerRuntimeCatalogItem,
} from "@nano/product-contracts/worker-runtimes";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import {
  AgentConfigRequestError,
  deleteNodeAcpWorker,
  getAgentConfigRequestDetail,
  getNodeCapabilities,
  normalizeModelOptions,
  probeNodeAcpWorker,
  refreshNodeWorkers,
  updateNodeRuntimeSettings,
  upsertNodeAcpWorker,
} from "../agents/im-agent-config-api";
import { runtimeDisplayName } from "../agents/worker-policy-field";
import { CustomAcpWorkerModal } from "./custom-acp-worker-modal";
import "./node-runtime-settings-section.css";

interface NodeRuntimeSettingsSectionProps {
  nodeId: string;
  canManage: boolean;
  offline: boolean;
}

function sameRuntimeSet(a: readonly WorkerRuntime[], b: readonly WorkerRuntime[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((rt, idx) => rt === b[idx]);
}

function formatAcpInUseByMainAgentError(detail: string, zh: boolean): string {
  const match = detail.match(/used as main_runtime by:\s*(.+?)\.\s*Switch/i);
  const agents = match?.[1]?.trim();
  if (agents) {
    return zh
      ? `该自定义 ACP 引擎正被以下助手用作主运行引擎，无法删除：${agents}。请先将这些助手切换为其他主运行引擎后再删除。`
      : `This custom ACP engine is used as main runtime by: ${agents}. Switch those assistants to another main runtime first.`;
  }
  return zh
    ? "该自定义 ACP 引擎正被该节点上的助手用作主运行引擎，请先切换那些助手的主运行引擎后再删除。"
    : detail || "This custom ACP engine is currently used as main runtime by an assistant. Switch that assistant first.";
}

function localizeNodeRuntimeError(err: unknown, zh: boolean, fallbackZh: string, fallbackEn: string): string {
  const code = err instanceof AgentConfigRequestError ? err.code : null;
  const status = err instanceof AgentConfigRequestError ? err.status : null;
  const detail = err instanceof AgentConfigRequestError ? getAgentConfigRequestDetail(err) : "";
  if (code === "acp_worker_in_use_by_main_agent") {
    return formatAcpInUseByMainAgentError(detail, zh);
  }
  if (code === "cannot_delete_last_enabled_runtime") {
    return zh
      ? "至少需要保留 1 个已开启的后台执行引擎；请先启用其他引擎后再删除此条目。"
      : "Cannot delete the only enabled background engine. Enable another engine first.";
  }
  if (code === "acp_worker_not_found") {
    return zh
      ? "该自定义 ACP 引擎在节点上已不存在，请刷新查看最新列表。"
      : "This custom ACP engine no longer exists on the computer.";
  }
  if (code === "node_updating" || status === 409) {
    return zh
      ? "节点正在升级切换中，请等待恢复在线后再试。"
      : "This node is currently updating; please try again once it is ready.";
  }
  if (code === "node_offline" || status === 503) {
    return zh
      ? "节点当前离线或未连接，恢复在线后可重试。"
      : "This node is currently offline; reconnect and try again.";
  }
  if (code === "unregistered_approval_model" || detail.includes("tool_approval_model is not registered")) {
    return zh
      ? "所选安全审核模型尚未在该节点注册，请切换为已注册模型或默认跟随。"
      : "The selected safety review model is not registered on this node.";
  }
  if (code === "invalid_worker_runtimes") {
    return zh
      ? "至少需要保留 1 个有效的后台执行引擎。"
      : "Keep at least one valid background execution engine enabled.";
  }
  if (code === "runtime_settings_timeout" || code === "acp_worker_timeout" || status === 504) {
    return zh
      ? "节点响应超时，请稍后重试。"
      : "Request timed out while contacting this computer. Please try again.";
  }
  return detail || (zh ? fallbackZh : fallbackEn);
}

/** Online node-level management for allowed execution engines, custom ACP workers, and tool approval model. */
export function NodeRuntimeSettingsSection({
  nodeId,
  canManage,
  offline,
}: NodeRuntimeSettingsSectionProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const queryClient = useQueryClient();

  const capabilitiesQuery = useQuery({
    queryKey: ["settings", "node-capabilities", nodeId],
    queryFn: () => getNodeCapabilities(nodeId),
    enabled: canManage,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const catalog: WorkerRuntimeCatalogItem[] = useMemo(
    () => (Array.isArray(capabilitiesQuery.data?.worker_runtimes) ? capabilitiesQuery.data.worker_runtimes : []),
    [capabilitiesQuery.data?.worker_runtimes],
  );
  const orderedRuntimes = useMemo<WorkerRuntime[]>(() => {
    const customIds = catalog
      .map((item) => item.runtime)
      .filter((rt) => isCustomAcpWorkerRuntime(rt));
    return Array.from(new Set<WorkerRuntime>([...builtinWorkerRuntimes, ...customIds])).sort(compareWorkerRuntimes);
  }, [catalog]);
  const existingCustomIds = useMemo(
    () => catalog.map((item) => item.runtime).filter((rt) => isCustomAcpWorkerRuntime(rt)),
    [catalog],
  );
  const models = useMemo(
    () => (capabilitiesQuery.data ? normalizeModelOptions(capabilitiesQuery.data) : []),
    [capabilitiesQuery.data],
  );
  const serverEnabledRuntimes = useMemo<WorkerRuntime[]>(() => {
    const enabled = catalog.filter((item) => item.enabled).map((item) => item.runtime);
    return enabled.length > 0 ? Array.from(new Set(enabled)).sort(compareWorkerRuntimes) : ["dsh"];
  }, [catalog]);
  const serverApprovalModel = capabilitiesQuery.data?.tool_approval_model ?? "";

  const [selectedRuntimes, setSelectedRuntimes] = useState<WorkerRuntime[]>(["dsh"]);
  const [approvalModel, setApprovalModel] = useState<string>("");
  const [initialized, setInitialized] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const [acpModalOpen, setAcpModalOpen] = useState(false);
  const [editingAcpItem, setEditingAcpItem] = useState<WorkerRuntimeCatalogItem | null>(null);
  const [acpModalError, setAcpModalError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<CustomAcpWorkerRuntime | null>(null);

  useEffect(() => {
    setInitialized(false);
    setSaveSuccess(null);
    setSaveError(null);
    setRefreshError(null);
    setConfirmDeleteId(null);
    setAcpModalOpen(false);
    setEditingAcpItem(null);
    setAcpModalError(null);
  }, [nodeId]);

  const dirty =
    initialized &&
    (!sameRuntimeSet(selectedRuntimes, serverEnabledRuntimes) || approvalModel !== serverApprovalModel);

  useEffect(() => {
    if (!capabilitiesQuery.data) return;
    if (!initialized || !dirty) {
      setSelectedRuntimes(serverEnabledRuntimes);
      setApprovalModel(serverApprovalModel);
      setInitialized(true);
    }
  }, [capabilitiesQuery.data, dirty, initialized, serverApprovalModel, serverEnabledRuntimes]);

  const refreshMutation = useMutation({
    mutationFn: () => refreshNodeWorkers(nodeId),
    onSuccess: (res) => {
      setRefreshError(null);
      setSaveSuccess(text("已刷新节点可用模型。", "Refreshed available models."));
      queryClient.setQueryData(
        ["settings", "node-capabilities", nodeId],
        (prev: Record<string, unknown> | undefined) =>
          prev ? { ...prev, worker_runtimes: res.worker_runtimes } : prev,
      );
      void queryClient.invalidateQueries({ queryKey: ["settings", "agents"] });
      void queryClient.invalidateQueries({ queryKey: ["settings", "nodes", nodeId, "create-state"] });
    },
    onError: (err) => {
      setSaveSuccess(null);
      setRefreshError(
        localizeNodeRuntimeError(err, zh, "刷新节点可用模型失败，请稍后重试。", "Failed to refresh worker models."),
      );
    },
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      updateNodeRuntimeSettings(nodeId, {
        worker_runtimes: selectedRuntimes,
        tool_approval_model: approvalModel.trim() ? approvalModel.trim() : null,
      }),
    onSuccess: (res) => {
      setSaveError(null);
      setSaveSuccess(text("已免重启热更新生效。", "Saved and applied without restart."));
      const nextEnabled = res.worker_runtimes
        .filter((item) => item.enabled)
        .map((item) => item.runtime)
        .sort(compareWorkerRuntimes);
      setSelectedRuntimes(nextEnabled.length > 0 ? nextEnabled : selectedRuntimes);
      setApprovalModel(res.tool_approval_model ?? "");
      // Commit authoritative PATCH result directly into cache without blocking isPending on a cold capabilities refetch.
      queryClient.setQueryData(
        ["settings", "node-capabilities", nodeId],
        (prev: Record<string, unknown> | undefined) =>
          prev
            ? {
                ...prev,
                worker_runtimes: res.worker_runtimes,
                tool_approval_model: res.tool_approval_model,
                ...(res.guardrail !== undefined ? { guardrail: res.guardrail } : {}),
              }
            : prev,
      );
      void queryClient.invalidateQueries({ queryKey: ["settings", "agents"] });
      void queryClient.invalidateQueries({ queryKey: ["settings", "nodes", nodeId, "create-state"] });
      void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
    },
    onError: (err) => {
      setSaveSuccess(null);
      setSaveError(
        localizeNodeRuntimeError(err, zh, "保存节点运行设置失败，请稍后重试。", "Failed to save node runtime settings."),
      );
    },
  });

  const upsertAcpMutation = useMutation({
    mutationFn: ({ runtimeId, payload }: { runtimeId: CustomAcpWorkerRuntime; payload: CustomAcpWorkerUpsertInput }) =>
      upsertNodeAcpWorker(nodeId, runtimeId, payload),
    onSuccess: (res, variables) => {
      setAcpModalError(null);
      setSaveError(null);
      setEditingAcpItem((prev) => (prev?.runtime === variables.runtimeId ? res.catalog_item : prev));
      if (res.catalog_item.available || variables.payload.skip_probe) {
        setSaveSuccess(
          res.catalog_item.available
            ? text(
                `已保存并探测「${res.catalog_item.display_name ?? variables.runtimeId}」，免重启即时生效。`,
                `Saved and probed "${res.catalog_item.display_name ?? variables.runtimeId}" without restart.`,
              )
            : text(
                `已暂存「${res.catalog_item.display_name ?? variables.runtimeId}」配置草稿（当前未启用），就绪后可随时重新探测启用。`,
                `Saved draft configuration for "${res.catalog_item.display_name ?? variables.runtimeId}" (disabled until verified).`,
              ),
        );
      }
      const isEnabledOnServer = res.catalog_item.enabled;
      setSelectedRuntimes((prev) => {
        const next = isEnabledOnServer
          ? Array.from(new Set<WorkerRuntime>([...prev, variables.runtimeId])).sort(compareWorkerRuntimes)
          : prev.filter((rt) => rt !== variables.runtimeId);
        return next;
      });
      queryClient.setQueryData(
        ["settings", "node-capabilities", nodeId],
        (prev: Record<string, unknown> | undefined) =>
          prev ? { ...prev, worker_runtimes: res.worker_runtimes } : prev,
      );
      void queryClient.invalidateQueries({ queryKey: ["settings", "agents"] });
      void queryClient.invalidateQueries({ queryKey: ["settings", "nodes", nodeId, "create-state"] });
      void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
    },
    onError: (err) => {
      setAcpModalError(
        localizeNodeRuntimeError(err, zh, "保存自定义 ACP 引擎失败，请检查配置后重试。", "Failed to save custom ACP engine."),
      );
    },
  });

  const deleteAcpMutation = useMutation({
    mutationFn: (runtimeId: CustomAcpWorkerRuntime) => deleteNodeAcpWorker(nodeId, runtimeId),
    onSuccess: (res, runtimeId) => {
      setConfirmDeleteId(null);
      setSaveError(null);
      setSaveSuccess(text("已删除自定义 ACP 引擎并即时生效。", "Removed custom ACP engine."));
      setSelectedRuntimes((prev) => prev.filter((rt) => rt !== runtimeId));
      queryClient.setQueryData(
        ["settings", "node-capabilities", nodeId],
        (prev: Record<string, unknown> | undefined) =>
          prev ? { ...prev, worker_runtimes: res.worker_runtimes } : prev,
      );
      void queryClient.invalidateQueries({ queryKey: ["settings", "agents"] });
      void queryClient.invalidateQueries({ queryKey: ["settings", "nodes", nodeId, "create-state"] });
      void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
    },
    onError: (err) => {
      setConfirmDeleteId(null);
      setSaveSuccess(null);
      setSaveError(
        localizeNodeRuntimeError(err, zh, "删除自定义 ACP 引擎失败，请稍后重试。", "Failed to delete custom ACP engine."),
      );
    },
  });

  function toggleRuntime(rt: WorkerRuntime) {
    setSaveSuccess(null);
    setSaveError(null);
    setSelectedRuntimes((prev) =>
      prev.includes(rt)
        ? prev.filter((item) => item !== rt)
        : Array.from(new Set<WorkerRuntime>([...prev, rt])).sort(compareWorkerRuntimes),
    );
  }

  const zeroRuntimesError =
    initialized && selectedRuntimes.length === 0
      ? text("至少需要保留 1 个后台执行引擎。", "Keep at least one background execution engine enabled.")
      : null;

  const catalogByRuntime = useMemo(
    () => new Map<WorkerRuntime, WorkerRuntimeCatalogItem>(catalog.map((item) => [item.runtime, item])),
    [catalog],
  );

  const approvalOutOfCatalog =
    Boolean(approvalModel) && !models.some((m) => m.name === approvalModel);

  const busy = saveMutation.isPending || upsertAcpMutation.isPending || deleteAcpMutation.isPending;

  return (
    <section className="node-runtime-section" data-testid="node-runtime-settings">
      <div className="node-runtime-head">
        <h4 className="node-runtime-title">{text("后台执行引擎与安全审核模型", "Execution engines & safety review model")}</h4>
        {canManage && (
          <div className="node-runtime-head-actions">
            <button
              type="button"
              className="browser-pairing-btn"
              data-testid="add-custom-acp-btn"
              disabled={busy || capabilitiesQuery.isPending}
              onClick={() => {
                setEditingAcpItem(null);
                setAcpModalError(null);
                setAcpModalOpen(true);
              }}
            >
              {text("+ 添加本地 ACP 引擎", "+ Add local ACP engine")}
            </button>
            <button
              type="button"
              className="browser-pairing-btn"
              disabled={refreshMutation.isPending || capabilitiesQuery.isPending}
              onClick={() => void refreshMutation.mutateAsync()}
            >
              {refreshMutation.isPending ? text("正在刷新…", "Refreshing…") : text("刷新模型", "Refresh models")}
            </button>
          </div>
        )}
      </div>
      <p className="node-runtime-sub" style={{ margin: 0 }}>
        {text(
          "管理该节点可用的执行引擎，以及用于对外协作隐私把关与电脑操作复查的模型。修改后立即生效。",
          "Manage enabled execution engines and the model used for AI privacy checks in team chats and computer actions. Changes apply live.",
        )}
      </p>

      {!canManage ? (
        <p className="node-runtime-sub" style={{ margin: 0 }}>
          {offline
            ? text("节点当前离线，恢复在线后可查看或修改后台执行引擎与安全审核模型。", "Node is offline. Reconnect to view or edit execution engines and safety review model.")
            : text("节点正在升级切换或恢复中，完成后可修改后台执行引擎与安全审核模型。", "Node is updating or recovering. Wait until ready to edit these settings.")}
        </p>
      ) : capabilitiesQuery.isPending ? (
        <p className="node-runtime-sub" style={{ margin: 0 }}>
          {text("正在读取节点执行引擎与模型…", "Loading node execution engines and models…")}
        </p>
      ) : capabilitiesQuery.isError && !capabilitiesQuery.data ? (
        <div className="node-runtime-footer" style={{ borderTop: 0, paddingTop: 0 }}>
          <p className="node-runtime-status err" role="alert">
            {text("暂时无法读取节点能力目录，请稍后重试。", "Unable to load node capabilities right now.")}
          </p>
          <button type="button" className="browser-pairing-btn" onClick={() => void capabilitiesQuery.refetch()}>
            {text("重试", "Retry")}
          </button>
        </div>
      ) : (
        <>
          {capabilitiesQuery.isError && (
            <div className="node-runtime-footer" style={{ borderTop: 0, paddingTop: 0 }}>
              <p className="node-runtime-status" role="status">
                {text("刷新节点能力目录失败，当前显示上次读取的结果；未保存修改已保留。", "Could not refresh node capabilities. Showing last known state; your unsaved edits are preserved.")}
              </p>
              <button type="button" className="browser-pairing-btn" onClick={() => void capabilitiesQuery.refetch()}>
                {text("重试", "Retry")}
              </button>
            </div>
          )}
          {refreshError && (
            <p className="node-runtime-status err" role="alert">
              {refreshError}
            </p>
          )}

          <div className="node-runtime-list" role="group" aria-label={text("节点开放的后台执行引擎", "Background execution engines on this node")}>
            {orderedRuntimes.map((rt) => {
              const entry = catalogByRuntime.get(rt);
              const isCustom = isCustomAcpWorkerRuntime(rt);
              const checked = selectedRuntimes.includes(rt);
              const available = rt === "dsh" ? true : Boolean(entry?.available);
              const status = entry?.model_probe_status ?? (rt === "dsh" ? "ready" : "unprobed");
              const modelCount = rt === "dsh" ? Math.max(entry?.models.length ?? 0, models.length) : (entry?.models.length ?? 0);
              const defaultModel = rt === "dsh"
                ? (capabilitiesQuery.data?.platform_default_model ?? entry?.default_model ?? null)
                : (entry?.default_model ?? null);

              const rawShownDefault = defaultModel && defaultModel !== "default" ? defaultModel : null;
              const shownDefault = rawShownDefault
                ? (rt === "dsh"
                    ? (models.find((m) => m.name === rawShownDefault)?.display_name ||
                        capabilitiesQuery.data?.guardrail?.model_display_name ||
                        rawShownDefault.replace(/^nano-[0-9a-f-]{8,}\//i, ""))
                    : rawShownDefault)
                : null;
              const labelText = runtimeDisplayName(rt, zh, catalog);
              const metaLine = !available
                ? isCustom && entry?.detail
                  ? entry.detail
                  : text("本机尚未检测到该引擎 CLI（可先勾选，安装后即自动可用）", "CLI not detected on this computer yet")
                : status === "ready" || status === "cached"
                  ? text(
                      `已发现 ${modelCount} 个模型${shownDefault ? ` · 默认 ${shownDefault}` : ""}`,
                      `${modelCount} models discovered${shownDefault ? ` · default ${shownDefault}` : ""}`,
                    )
                  : status === "unavailable"
                    ? isCustom && entry?.detail
                      ? entry.detail
                      : text("暂无法列出模型（可直接使用默认模型，或稍后点击右上角刷新模型）", "Unable to list models right now (use CLI default or click Refresh models later)")
                    : text("暂未探测模型列表（点击右上角刷新模型，或默认不传模型运行）", "Models not probed yet (click Refresh models or use CLI default)");

              const customModeBadge =
                isCustom && available && entry?.acp?.mode?.trim()
                  ? (() => {
                      const modeId = entry.acp.mode.trim();
                      const matched = entry.acp.available_modes?.find((m) => m.id === modeId);
                      const label = matched?.name && matched.name !== matched.id ? `${matched.name} (${matched.id})` : modeId;
                      return text(`模式: ${label}`, `Mode: ${label}`);
                    })()
                  : null;
              const customCommandMeta =
                isCustom && entry?.acp
                  ? `${entry.acp.command}${entry.acp.args.length ? ` ${entry.acp.args.join(" ")}` : ""}${
                      entry.acp.env_keys && entry.acp.env_keys.length > 0
                        ? text(` · ${entry.acp.env_keys.length} 项密文环境变量`, ` · ${entry.acp.env_keys.length} secret env`)
                        : ""
                    }`
                  : null;
              const confirmingDelete = isCustom && confirmDeleteId === rt;

              return (
                <div
                  key={rt}
                  className={`node-runtime-row${busy ? " disabled" : ""}`}
                  data-testid={`node-runtime-row-${rt}`}
                >
                  <label className="node-runtime-row-main">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy}
                      aria-label={labelText}
                      onChange={() => toggleRuntime(rt)}
                    />
                    <div className="node-runtime-row-body">
                      <div className="node-runtime-row-top">
                        <span className="node-runtime-name">{labelText}</span>
                        {isCustom && <code className="node-runtime-id-tag">{rt}</code>}
                        <span className={`browser-pairing-chip ${available ? "online" : "warn"}`}>
                          {available
                            ? text("可用", "Ready")
                            : isCustom
                              ? text("不可用", "Unavailable")
                              : text("未安装", "Not installed")}
                        </span>
                        {customModeBadge && (
                          <span className="node-runtime-mode-pill" data-testid={`acp-mode-pill-${rt}`}>
                            {customModeBadge}
                          </span>
                        )}
                      </div>
                      <span className={`node-runtime-meta${!available && isCustom && entry?.detail ? " err" : ""}`}>
                        {metaLine}
                      </span>
                      {customCommandMeta && (
                        <span className="node-runtime-meta node-runtime-cmd-meta">{customCommandMeta}</span>
                      )}
                    </div>
                  </label>
                  {isCustom && entry && (
                    <div className="node-runtime-row-controls">
                      {confirmingDelete ? (
                        <>
                          <button
                            type="button"
                            className="node-runtime-inline-btn danger"
                            disabled={busy}
                            data-testid={`confirm-delete-acp-${rt}`}
                            onClick={() => deleteAcpMutation.mutate(rt)}
                          >
                            {deleteAcpMutation.isPending ? text("删除中…", "Deleting…") : text("确认删除", "Confirm")}
                          </button>
                          <button
                            type="button"
                            className="node-runtime-inline-btn"
                            disabled={busy}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            {text("取消", "Cancel")}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="node-runtime-inline-btn"
                            disabled={busy}
                            data-testid={`edit-acp-${rt}`}
                            onClick={() => {
                              setEditingAcpItem(entry);
                              setAcpModalError(null);
                              setAcpModalOpen(true);
                            }}
                          >
                            {text("编辑", "Edit")}
                          </button>
                          <button
                            type="button"
                            className="node-runtime-inline-btn danger-subtle"
                            disabled={busy}
                            data-testid={`delete-acp-${rt}`}
                            onClick={() => setConfirmDeleteId(rt)}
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

          <div className="node-runtime-field" data-testid="node-guardrail-model-section">
            <label htmlFor={`node-tool-approval-model-${nodeId}`}>
              {text("安全审核模型", "Safety review model")}
            </label>
            {models.length === 0 ? (
              <div
                className="pa-guardrail-card warning"
                style={{ margin: "4px 0 0" }}
                data-testid="node-guardrail-zero-api-guide"
              >
                <div className="pa-guardrail-head">
                  <strong>{text("尚未开启 AI 安全把关（未配模型 API）", "AI safety review is off (no model API)")}</strong>
                </div>
                <p>
                  {text(
                    "如果主要自己使用外部助手，可以不配模型 API；需要让助手和同事协作，或在操作电脑前多一层 AI 把关时，给节点添一个轻量模型 API 就会自动开启。",
                    "Optional for solo external-assistant use. Add a lightweight model API anytime when collaborating with teammates or wanting extra AI checks before computer actions.",
                  )}
                </p>
                <div className="pa-guardrail-actions">
                  <Link
                    className="pa-guardrail-cta"
                    data-testid="node-guardrail-add-api-link"
                    to={`/settings/models?node=${encodeURIComponent(nodeId)}&returnTo=${encodeURIComponent("/settings/nodes")}&purpose=guardrail`}
                  >
                    {text("前往「模型」添加轻量模型 API", "Add a lightweight model API under Models")}
                  </Link>
                </div>
              </div>
            ) : (
              <>
                <select
                  id={`node-tool-approval-model-${nodeId}`}
                  className="node-runtime-select"
                  disabled={saveMutation.isPending}
                  value={approvalModel}
                  onChange={(event) => {
                    setSaveSuccess(null);
                    setSaveError(null);
                    setApprovalModel(event.target.value);
                  }}
                >
                  <option value="">
                    {capabilitiesQuery.data?.platform_default_model
                      ? (() => {
                          const rawDef = capabilitiesQuery.data.platform_default_model;
                          const defLabel =
                            models.find((m) => m.name === rawDef)?.display_name ||
                            capabilitiesQuery.data?.guardrail?.model_display_name ||
                            rawDef.replace(/^nano-[0-9a-f-]{8,}\//i, "");
                          return text(
                            `自动使用默认模型（外部引擎用 ${defLabel}，内置引擎跟随各自模型）`,
                            `Auto default (${defLabel} for external engines; own model for built-in)`,
                          );
                        })()
                      : text("自动使用节点默认模型（默认）", "Auto use node default model (default)")}
                  </option>
                  {approvalOutOfCatalog && <option value={approvalModel}>{approvalModel.replace(/^nano-[0-9a-f-]{8,}\//i, "")}</option>}
                  {models.map((model) => {
                    const cleanName = model.name.replace(/^nano-[0-9a-f-]{8,}\//i, "");
                    const label = model.display_name && model.display_name !== cleanName
                      ? `${model.display_name} (${cleanName})`
                      : (model.display_name || cleanName);
                    return (
                      <option key={model.name} value={model.name}>
                        {label}
                      </option>
                    );
                  })}
                </select>
                <span className="node-runtime-meta">
                  {text(
                    "覆盖个人助手入站防注入/出站防泄密、电脑操作审核与内置引擎工具审批；可指定更轻快便宜的专用模型，或切回默认以释放原模型。",
                    "Covers PA inbound anti-injection / outbound privacy review, computer-use review, and built-in tool approvals. Pin a lightweight model or switch back to default to free a model.",
                  )}
                </span>
              </>
            )}
          </div>

          <div className="node-runtime-footer">
            <div style={{ minWidth: 0, flex: "1 1 160px" }}>
              {zeroRuntimesError ? (
                <p className="node-runtime-status err" role="alert">
                  {zeroRuntimesError}
                </p>
              ) : saveError ? (
                <p className="node-runtime-status err" role="alert">
                  {saveError}
                </p>
              ) : saveSuccess ? (
                <p className="node-runtime-status ok" role="status">
                  {saveSuccess}
                </p>
              ) : dirty ? (
                <p className="node-runtime-status" style={{ color: "var(--im-text-muted)" }}>
                  {text("有未保存修改，保存后免重启生效。", "Unsaved changes apply live without restart.")}
                </p>
              ) : null}
            </div>
            <div className="node-runtime-actions">
              {dirty && (
                <button
                  type="button"
                  className="browser-pairing-btn"
                  disabled={saveMutation.isPending}
                  onClick={() => {
                    setSelectedRuntimes(serverEnabledRuntimes);
                    setApprovalModel(serverApprovalModel);
                    setSaveError(null);
                    setSaveSuccess(null);
                  }}
                >
                  {text("放弃", "Discard")}
                </button>
              )}
              <button
                type="button"
                className="browser-pairing-btn primary"
                disabled={!dirty || Boolean(zeroRuntimesError) || saveMutation.isPending}
                onClick={() => void saveMutation.mutateAsync()}
              >
                {saveMutation.isPending ? text("保存中…", "Saving…") : text("保存设置", "Save settings")}
              </button>
            </div>
          </div>
        </>
      )}

      <CustomAcpWorkerModal
        open={acpModalOpen}
        editingItem={editingAcpItem}
        existingIds={existingCustomIds}
        submitting={upsertAcpMutation.isPending}
        errorMessage={acpModalError}
        onClose={() => {
          setAcpModalOpen(false);
          setEditingAcpItem(null);
          setAcpModalError(null);
        }}
        onProbe={async (payload, signal) => (await probeNodeAcpWorker(nodeId, payload, signal)).probe}
        onSubmit={async (runtimeId, payload) => {
          const res = await upsertAcpMutation.mutateAsync({ runtimeId, payload });
          return res.catalog_item;
        }}
      />
    </section>
  );
}
