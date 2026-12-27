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
import { NodeRuntimeGuardrailBlock } from "./node-runtime-guardrail-block";
import { NodeIcon } from "./node-surface";
import "./node-runtime-settings-section.css";

interface NodeRuntimeSettingsSectionProps {
  nodeId: string;
  canManage: boolean;
  offline: boolean;
  returnTo?: string;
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
      : "This custom ACP engine no longer exists on the node.";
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
      : "Request timed out while contacting this node. Please try again.";
  }
  return detail || (zh ? fallbackZh : fallbackEn);
}

/** Online node-level management for allowed execution engines, custom ACP workers, and safety review model. */
export function NodeRuntimeSettingsSection({
  nodeId,
  canManage,
  offline,
  returnTo,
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
      setSelectedRuntimes((prev) =>
        res.catalog_item.enabled
          ? Array.from(new Set<WorkerRuntime>([...prev, variables.runtimeId])).sort(compareWorkerRuntimes)
          : prev.filter((rt) => rt !== variables.runtimeId),
      );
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

  const approvalOutOfCatalog = Boolean(approvalModel) && !models.some((m) => m.name === approvalModel);
  const busy = saveMutation.isPending || upsertAcpMutation.isPending || deleteAcpMutation.isPending;
  const effectiveReturnTo = returnTo ?? `/settings/nodes/${encodeURIComponent(nodeId)}`;

  return (
    <section className="nodes-card node-runtime-card" id="runtime-settings" data-testid="node-runtime-settings">
      <div className="nodes-card-head">
        <div>
          <h2 className="nodes-card-title">{text("执行引擎与安全审核", "Execution engines & safety review")}</h2>
          <p className="nodes-card-sub">
            {text(
              "勾选允许此节点助手使用的引擎（至少保留 1 项），修改免重启即时生效。",
              "Manage enabled execution engines and the safety review model on this node. Changes apply live.",
            )}
          </p>
        </div>
        {canManage && (
          <div className="nodes-card-head-actions">
            <button
              type="button"
              className="nodes-btn sm"
              data-testid="add-custom-acp-btn"
              disabled={busy || capabilitiesQuery.isPending}
              onClick={() => {
                setEditingAcpItem(null);
                setAcpModalError(null);
                setAcpModalOpen(true);
              }}
            >
              <NodeIcon name="plus" />
              {text("添加本地 ACP 引擎", "Add local ACP engine")}
            </button>
            <button
              type="button"
              className="nodes-btn sm"
              disabled={refreshMutation.isPending || capabilitiesQuery.isPending}
              onClick={() => void refreshMutation.mutateAsync()}
            >
              {refreshMutation.isPending ? text("正在刷新…", "Refreshing…") : text("刷新模型", "Refresh models")}
            </button>
          </div>
        )}
      </div>

      {!canManage ? (
        <div className="nodes-flat-row">
          <p className="nodes-flat-sub">
            {offline
              ? text("节点当前离线，恢复在线后可查看或修改后台执行引擎与安全审核模型。", "Node is offline. Reconnect to view or edit execution engines and safety review model.")
              : text("节点正在升级切换或恢复中，完成后可修改后台执行引擎与安全审核模型。", "Node is updating or recovering. Wait until ready to edit these settings.")}
          </p>
        </div>
      ) : capabilitiesQuery.isPending ? (
        <div className="nodes-flat-row">
          <p className="nodes-flat-sub">{text("正在读取节点执行引擎与模型…", "Loading node execution engines and models…")}</p>
        </div>
      ) : capabilitiesQuery.isError && !capabilitiesQuery.data ? (
        <div className="nodes-flat-row">
          <p className="node-runtime-status err" role="alert">
            {text("暂时无法读取节点能力目录，请稍后重试。", "Unable to load node capabilities right now.")}
          </p>
          <button type="button" className="nodes-btn sm" onClick={() => void capabilitiesQuery.refetch()}>
            {text("重试", "Retry")}
          </button>
        </div>
      ) : (
        <>
          {capabilitiesQuery.isError && (
            <div className="nodes-flat-row">
              <p className="node-runtime-status" role="status">
                {text("刷新节点能力目录失败，当前显示上次读取的结果；未保存修改已保留。", "Could not refresh node capabilities. Showing last known state; your unsaved edits are preserved.")}
              </p>
              <button type="button" className="nodes-btn sm" onClick={() => void capabilitiesQuery.refetch()}>
                {text("重试", "Retry")}
              </button>
            </div>
          )}
          {refreshError && (
            <p className="nodes-inline-alert err" role="alert">
              {refreshError}
            </p>
          )}

          <div role="group" aria-label={text("节点开放的后台执行引擎", "Background execution engines on this node")}>
            {orderedRuntimes.map((rt) => {
              const entry = catalogByRuntime.get(rt);
              const isCustom = isCustomAcpWorkerRuntime(rt);
              const checked = selectedRuntimes.includes(rt);
              const available = rt === "dsh" ? true : Boolean(entry?.available);
              const status = entry?.model_probe_status ?? (rt === "dsh" ? "ready" : "unprobed");
              const modelCount = rt === "dsh" ? Math.max(entry?.models.length ?? 0, models.length) : (entry?.models.length ?? 0);
              const defaultModel =
                rt === "dsh"
                  ? (capabilitiesQuery.data?.platform_default_model ?? entry?.default_model ?? null)
                  : (entry?.default_model ?? null);

              const rawShownDefault = defaultModel && defaultModel !== "default" ? defaultModel : null;
              const shownDefault = rawShownDefault
                ? rt === "dsh"
                  ? models.find((m) => m.name === rawShownDefault)?.display_name ||
                    capabilitiesQuery.data?.guardrail?.model_display_name ||
                    rawShownDefault.replace(/^nano-[0-9a-f-]{8,}\//i, "")
                  : rawShownDefault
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
                      : text("暂无法列出模型（仍可使用该引擎默认模型）", "Model list unavailable (engine default still works)")
                    : text("暂未探测模型（点击右上角刷新模型）", "Models not probed yet (click Refresh models)");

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
                  className={`nodes-engine-row${busy ? " disabled" : ""}`}
                  data-testid={`node-runtime-row-${rt}`}
                >
                  <label className="nodes-engine-main-label">
                    <input
                      type="checkbox"
                      className="nodes-native-check"
                      checked={checked}
                      disabled={busy}
                      aria-label={labelText}
                      onChange={() => toggleRuntime(rt)}
                    />
                    <div className="nodes-engine-body">
                      <div className="nodes-engine-top">
                        <span className="nodes-engine-name">{labelText}</span>
                        {isCustom && <code className="nodes-code-tag">{rt}</code>}
                        {customModeBadge && (
                          <span className="node-runtime-mode-pill" data-testid={`acp-mode-pill-${rt}`}>
                            {customModeBadge}
                          </span>
                        )}
                      </div>
                      <span className={`nodes-engine-meta${!available && isCustom && entry?.detail ? " err" : ""}`}>
                        {metaLine}
                      </span>
                      {customCommandMeta && (
                        <span className="nodes-engine-meta node-runtime-cmd-meta">{customCommandMeta}</span>
                      )}
                    </div>
                  </label>
                  <div className="nodes-engine-right">
                    {isCustom && entry && (
                      confirmingDelete ? (
                        <>
                          <button
                            type="button"
                            className="nodes-btn danger sm"
                            disabled={busy}
                            data-testid={`confirm-delete-acp-${rt}`}
                            onClick={() => deleteAcpMutation.mutate(rt)}
                          >
                            {deleteAcpMutation.isPending ? text("删除中…", "Deleting…") : text("确认删除", "Confirm")}
                          </button>
                          <button
                            type="button"
                            className="nodes-btn sm"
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
                            className="nodes-btn ghost sm"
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
                            className="nodes-btn danger-ghost sm"
                            disabled={busy}
                            data-testid={`delete-acp-${rt}`}
                            onClick={() => setConfirmDeleteId(rt)}
                          >
                            {text("删除", "Delete")}
                          </button>
                        </>
                      )
                    )}
                    <span className={`nodes-chip ${available ? "online" : "offline"}`}>
                      {available
                        ? text("可用", "Ready")
                        : isCustom
                          ? text("不可用", "Unavailable")
                          : text("未安装", "Not installed")}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <NodeRuntimeGuardrailBlock
            nodeId={nodeId}
            zh={zh}
            models={models}
            platformDefaultModel={capabilitiesQuery.data?.platform_default_model}
            guardrailDisplayName={capabilitiesQuery.data?.guardrail?.model_display_name}
            approvalModel={approvalModel}
            approvalOutOfCatalog={approvalOutOfCatalog}
            disabled={saveMutation.isPending}
            returnTo={effectiveReturnTo}
            onChange={(val) => {
              setSaveSuccess(null);
              setSaveError(null);
              setApprovalModel(val);
            }}
          />

          {(dirty || Boolean(zeroRuntimesError) || Boolean(saveError) || Boolean(saveSuccess)) && (
            <div className="nodes-runtime-footer">
              <div style={{ minWidth: 0, flex: "1 1 180px" }}>
                {zeroRuntimesError ? (
                  <p className="node-runtime-status err" role="alert">{zeroRuntimesError}</p>
                ) : saveError ? (
                  <p className="node-runtime-status err" role="alert">{saveError}</p>
                ) : saveSuccess ? (
                  <p className="node-runtime-status ok" role="status">{saveSuccess}</p>
                ) : (
                  <p className="node-runtime-status" style={{ color: "var(--im-text-muted)" }}>
                    {text("有未保存修改，保存后免重启生效。", "Unsaved changes apply live without restart.")}
                  </p>
                )}
              </div>
              <div className="node-runtime-actions">
                {dirty && (
                  <button
                    type="button"
                    className="nodes-btn sm"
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
                {(dirty || Boolean(saveError)) && (
                  <button
                    type="button"
                    className="nodes-btn primary sm"
                    disabled={!dirty || Boolean(zeroRuntimesError) || saveMutation.isPending}
                    onClick={() => void saveMutation.mutateAsync()}
                  >
                    {saveMutation.isPending ? text("保存中…", "Saving…") : text("保存设置", "Save settings")}
                  </button>
                )}
              </div>
            </div>
          )}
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
