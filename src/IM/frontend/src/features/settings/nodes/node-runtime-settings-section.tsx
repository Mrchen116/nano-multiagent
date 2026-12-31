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
import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useDesktopUnsavedForm } from "../../../desktop/use-desktop-unsaved-form";
import { useTranslation } from "../../../i18n";
import {
  deleteNodeAcpWorker,
  getNodeCapabilities,
  normalizeModelOptions,
  probeNodeAcpWorker,
  refreshNodeWorkers,
  updateNodeRuntimeSettings,
  upsertNodeAcpWorker,
} from "../agents/im-agent-config-api";
import { CustomAcpWorkerModal } from "./custom-acp-worker-modal";
import { NodeRuntimeEngineRow } from "./node-runtime-engine-row";
import { isUncertainRuntimeSaveError, localizeNodeRuntimeError } from "./node-runtime-errors";
import { NodeRuntimeGuardrailBlock } from "./node-runtime-guardrail-block";
import { formatCleanEngineDefaultModel } from "./node-runtime-status";
import { NodeIcon } from "./node-surface";
import { useInstantRuntimeController } from "./use-instant-runtime-controller";
import "./node-runtime-settings-section.css";

interface NodeRuntimeSettingsSectionProps {
  nodeId: string;
  canManage: boolean;
  offline: boolean;
  returnTo?: string;
}

function extractEnabledRuntimes(items: readonly WorkerRuntimeCatalogItem[] | undefined): WorkerRuntime[] {
  const enabled = (items ?? []).filter((item) => item.enabled).map((item) => item.runtime);
  return enabled.length > 0 ? Array.from(new Set(enabled)).sort(compareWorkerRuntimes) : ["dsh"];
}

/** Online node-level connected-app experience for AI execution engines, external ACP tools, and safety guardrail. */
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
  const capabilitiesQueryKey = useMemo(() => ["settings", "node-capabilities", nodeId] as const, [nodeId]);

  const capabilitiesQuery = useQuery({
    queryKey: capabilitiesQueryKey,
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
  const serverSnapshot = useMemo(
    () => ({
      runtimes: extractEnabledRuntimes(catalog),
      approvalModel: capabilitiesQuery.data?.tool_approval_model ?? "",
    }),
    [catalog, capabilitiesQuery.data?.tool_approval_model],
  );

  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [acpError, setAcpError] = useState<string | null>(null);
  const [acpModalOpen, setAcpModalOpen] = useState(false);
  const [editingAcpItem, setEditingAcpItem] = useState<WorkerRuntimeCatalogItem | null>(null);
  const [acpModalError, setAcpModalError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<CustomAcpWorkerRuntime | null>(null);

  useEffect(() => {
    setRefreshError(null);
    setAcpError(null);
    setConfirmDeleteId(null);
    setAcpModalOpen(false);
    setEditingAcpItem(null);
    setAcpModalError(null);
  }, [nodeId]);

  const formatGuardrailActiveName = (raw: string): string => {
    if (!raw) {
      const defRaw = capabilitiesQuery.data?.platform_default_model;
      if (!defRaw) return text("节点默认模型", "node default model");
      const matched = models.find((m) => m.name === defRaw);
      return (
        formatCleanEngineDefaultModel(
          defRaw,
          matched?.display_name || capabilitiesQuery.data?.guardrail?.model_display_name,
        ) || defRaw
      );
    }
    const matched = models.find((m) => m.name === raw);
    return formatCleanEngineDefaultModel(raw, matched?.display_name) || raw;
  };

  const runtimeCtrl = useInstantRuntimeController({
    queryKey: capabilitiesQueryKey,
    scopeKey: nodeId,
    serverSnapshot,
    mutateFn: ({ target, runtimes, approvalModel: nextApproval }) =>
      updateNodeRuntimeSettings(
        nodeId,
        target === "engines"
          ? { worker_runtimes: runtimes }
          : { tool_approval_model: nextApproval && nextApproval.trim() ? nextApproval.trim() : null },
      ),
    extractSnapshot: (res) => ({
      runtimes: extractEnabledRuntimes(res.worker_runtimes),
      approvalModel: res.tool_approval_model ?? "",
    }),
    applySuccessToCache: (res) => {
      queryClient.setQueryData(capabilitiesQueryKey, (prev: Record<string, unknown> | undefined) =>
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
    refetchSnapshot: async () => {
      const refreshed = await capabilitiesQuery.refetch();
      if (refreshed.isError || !refreshed.data) return null;
      return {
        runtimes: extractEnabledRuntimes(refreshed.data.worker_runtimes),
        approvalModel: refreshed.data.tool_approval_model ?? "",
      };
    },
    isUncertainError: isUncertainRuntimeSaveError,
    formatRejectionError: (err, target, actual) => {
      if (target === "guardrail") {
        const activeLabel = formatGuardrailActiveName(actual.approvalModel);
        return text(
          `未切换，仍使用 ${activeLabel}。请检查节点连接后重试。`,
          `Not switched; still using ${activeLabel}. Check node connection and retry.`,
        );
      }
      return localizeNodeRuntimeError(
        err,
        zh,
        "同步节点运行设置失败，已恢复原状态。",
        "Failed to sync runtime settings; previous state restored.",
      );
    },
    formatNotAppliedError: (target, actual) => {
      if (target === "guardrail") {
        const activeLabel = formatGuardrailActiveName(actual.approvalModel);
        return text(
          `未切换，仍使用 ${activeLabel}。请检查节点连接后重试。`,
          `Not switched; still using ${activeLabel}. Check node connection and retry.`,
        );
      }
      return text(
        "修改未生效，已恢复节点当前配置。请重试。",
        "Change was not applied; current node configuration restored. Please retry.",
      );
    },
    formatUncertainChecking: (target) =>
      target === "guardrail"
        ? text("网络响应中断，修改结果待确认，正在回读节点最新状态…", "Response interrupted; checking latest node status to confirm…")
        : text("网络响应中断，开关结果待确认，正在回读节点最新状态…", "Response interrupted; checking latest node status to confirm…"),
    formatUncertainFailed: (target) =>
      target === "guardrail"
        ? text("修改结果待确认，暂时无法读取节点当前状态。请重新核对或重试。", "Result pending confirmation; unable to read node status. Recheck or retry.")
        : text("开关结果待确认，暂时无法读取节点当前状态。请重新核对或稍后重试。", "Result pending confirmation; unable to read node status. Recheck or retry."),
    appliedLabel: text("已生效", "Applied"),
  });

  const refreshMutation = useMutation({
    mutationFn: () => refreshNodeWorkers(nodeId),
    onSuccess: (res) => {
      setRefreshError(null);
      runtimeCtrl.setSyncTarget("engines");
      runtimeCtrl.setSyncNotice(text("已刷新可用模型", "Refreshed available models"));
      queryClient.setQueryData(capabilitiesQueryKey, (prev: Record<string, unknown> | undefined) =>
        prev ? { ...prev, worker_runtimes: res.worker_runtimes } : prev,
      );
      void queryClient.invalidateQueries({ queryKey: ["settings", "agents"] });
      void queryClient.invalidateQueries({ queryKey: ["settings", "nodes", nodeId, "create-state"] });
    },
    onError: (err) => {
      runtimeCtrl.setSyncNotice(null);
      setRefreshError(
        localizeNodeRuntimeError(err, zh, "刷新节点可用模型失败，请稍后重试。", "Failed to refresh worker models."),
      );
    },
  });

  const pendingEnv = useRef<CustomAcpWorkerUpsertInput['env_updates']>(undefined);
  const upsertAcpMutation = useMutation({
    mutationFn: ({ runtimeId, payload }: { runtimeId: CustomAcpWorkerRuntime; payload: CustomAcpWorkerUpsertInput }) =>
      upsertNodeAcpWorker(nodeId, runtimeId, payload.env_updates ? { ...payload, env_updates: pendingEnv.current } : payload),
    onSuccess: (res, variables) => {
      setAcpModalError(null);
      setAcpError(null);
      const prevEditing = editingAcpItem?.runtime === variables.runtimeId ? editingAcpItem : null;
      const isRenameOnly = Boolean(
        prevEditing?.acp &&
          variables.payload.display_name !== (prevEditing.display_name ?? prevEditing.runtime.slice(4)) &&
          variables.payload.command === prevEditing.acp.command &&
          variables.payload.args.length === prevEditing.acp.args.length &&
          variables.payload.args.every((arg, index) => arg === prevEditing.acp!.args[index]) &&
          (variables.payload.mode ?? null) === (prevEditing.acp.mode ?? null) &&
          !(variables.payload.env_updates && variables.payload.env_updates.length > 0),
      );
      setEditingAcpItem((prev) => (prev?.runtime === variables.runtimeId ? res.catalog_item : prev));
      runtimeCtrl.setSyncTarget("engines");
      if (isRenameOnly) {
        runtimeCtrl.setSyncNotice(
          text(
            `已更新「${res.catalog_item.display_name ?? variables.runtimeId}」的显示名称。`,
            `Updated display name for "${res.catalog_item.display_name ?? variables.runtimeId}".`,
          ),
        );
      } else if (res.catalog_item.available || variables.payload.skip_probe) {
        runtimeCtrl.setSyncNotice(
          res.catalog_item.available
            ? text(
                `已连接「${res.catalog_item.display_name ?? variables.runtimeId}」`,
                `Connected "${res.catalog_item.display_name ?? variables.runtimeId}"`,
              )
            : text(
                `已暂存「${res.catalog_item.display_name ?? variables.runtimeId}」草稿`,
                `Saved draft for "${res.catalog_item.display_name ?? variables.runtimeId}"`,
              ),
        );
      } else {
        runtimeCtrl.setSyncNotice(
          text(
            `已更新「${res.catalog_item.display_name ?? variables.runtimeId}」的显示名称。`,
            `Updated display name for "${res.catalog_item.display_name ?? variables.runtimeId}".`,
          ),
        );
      }
      queryClient.setQueryData(capabilitiesQueryKey, (prev: Record<string, unknown> | undefined) =>
        prev ? { ...prev, worker_runtimes: res.worker_runtimes } : prev,
      );
      void queryClient.invalidateQueries({ queryKey: ["settings", "agents"] });
      void queryClient.invalidateQueries({ queryKey: ["settings", "nodes", nodeId, "create-state"] });
      void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
    },
    onError: (err) => {
      setAcpModalError(
        localizeNodeRuntimeError(err, zh, "保存外部引擎失败，请检查配置后重试。", "Failed to save external engine."),
      );
    },
  });

  const deleteAcpMutation = useMutation({
    mutationFn: (runtimeId: CustomAcpWorkerRuntime) => deleteNodeAcpWorker(nodeId, runtimeId),
    onSuccess: (res) => {
      setConfirmDeleteId(null);
      setAcpError(null);
      runtimeCtrl.setSyncTarget("engines");
      runtimeCtrl.setSyncNotice(text("已移除外部引擎", "Removed external engine"));
      queryClient.setQueryData(capabilitiesQueryKey, (prev: Record<string, unknown> | undefined) =>
        prev ? { ...prev, worker_runtimes: res.worker_runtimes } : prev,
      );
      void queryClient.invalidateQueries({ queryKey: ["settings", "agents"] });
      void queryClient.invalidateQueries({ queryKey: ["settings", "nodes", nodeId, "create-state"] });
      void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
    },
    onError: (err) => {
      setConfirmDeleteId(null);
      runtimeCtrl.setSyncNotice(null);
      setAcpError(
        localizeNodeRuntimeError(err, zh, "删除外部引擎失败，请稍后重试。", "Failed to delete external engine."),
      );
    },
  });

  function handleToggleRuntime(rt: WorkerRuntime) {
    const isChecked = runtimeCtrl.runtimes.includes(rt);
    if (isChecked && runtimeCtrl.runtimes.length <= 1) return;
    const nextRuntimes = isChecked
      ? runtimeCtrl.runtimes.filter((item) => item !== rt)
      : Array.from(new Set<WorkerRuntime>([...runtimeCtrl.runtimes, rt])).sort(compareWorkerRuntimes);
    setAcpError(null);
    runtimeCtrl.submitEngines(nextRuntimes);
  }

  function handleChangeApprovalModel(nextApproval: string) {
    if (
      nextApproval === runtimeCtrl.approvalModel &&
      runtimeCtrl.guardrailSlot.failedTarget !== nextApproval
    ) {
      return;
    }
    runtimeCtrl.submitGuardrail(nextApproval);
  }

  const catalogByRuntime = useMemo(
    () => new Map<WorkerRuntime, WorkerRuntimeCatalogItem>(catalog.map((item) => [item.runtime, item])),
    [catalog],
  );

  const approvalOutOfCatalog =
    Boolean(runtimeCtrl.approvalModel) && !models.some((m) => m.name === runtimeCtrl.approvalModel);
  const busy = runtimeCtrl.isPending || upsertAcpMutation.isPending || deleteAcpMutation.isPending;
  useDesktopUnsavedForm(busy);
  const effectiveReturnTo = returnTo ?? `/settings/nodes/${encodeURIComponent(nodeId)}`;
  const enginesAlertText = runtimeCtrl.enginesSlot.error || acpError || refreshError;

  return (
    <div className="node-runtime-stack" id="runtime-settings" data-testid="node-runtime-settings">
      <section className="nodes-card node-runtime-card" data-testid="node-runtime-engines-card">
        <div className="nodes-card-head">
          <div>
            <div className="node-runtime-head-title-row">
              <h2 className="nodes-card-title">{text("AI 执行引擎", "AI execution engines")}</h2>
              {canManage && capabilitiesQuery.data && runtimeCtrl.syncTarget === "engines" && (
                runtimeCtrl.isPending ? (
                  <span className="nodes-chip local" role="status">
                    {text("同步中…", "Syncing…")}
                  </span>
                ) : runtimeCtrl.syncNotice ? (
                  <span className="nodes-chip online" role="status">
                    ✓ {runtimeCtrl.syncNotice}
                  </span>
                ) : null
              )}
            </div>
            <p className="nodes-card-sub">
              {text(
                "控制允许此电脑上的助手在后台任务中调用哪些引擎；日常对话的主引擎请在「助手设置」中单独选择。开关立即生效（至少保留 1 项）。",
                "Control which engines assistants on this computer may invoke for background work; pick each assistant's main chat engine in Assistant settings. Switches apply live (keep at least 1).",
              )}
            </p>
          </div>
          {canManage && (
            <div className="nodes-card-head-actions">
              <button
                type="button"
                className="nodes-btn accent-ghost sm"
                disabled={refreshMutation.isPending || capabilitiesQuery.isPending}
                onClick={() => void refreshMutation.mutateAsync()}
              >
                <RefreshCw size={13} className={refreshMutation.isPending ? "node-spin" : ""} aria-hidden="true" />
                {refreshMutation.isPending ? text("正在刷新…", "Refreshing…") : text("刷新模型", "Refresh models")}
              </button>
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
                {text("连接其他引擎", "Connect engine")}
              </button>
            </div>
          )}
        </div>

        {!canManage ? (
          <div className="nodes-flat-row">
            <p className="nodes-flat-sub">
              {offline
                ? text(
                    "节点当前离线，恢复在线后可查看或切换 AI 执行引擎与安全把关模型。",
                    "Node is offline. Reconnect to view or toggle AI execution engines and safety review model.",
                  )
                : text(
                    "节点正在升级切换或恢复中，完成后可调整 AI 执行引擎与安全把关模型。",
                    "Node is updating or recovering. Wait until ready to edit these settings.",
                  )}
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
                  {text(
                    "刷新节点能力目录失败，当前显示上次读取的结果。",
                    "Could not refresh node capabilities. Showing last known state.",
                  )}
                </p>
                <button type="button" className="nodes-btn sm" onClick={() => void capabilitiesQuery.refetch()}>
                  {text("重试", "Retry")}
                </button>
              </div>
            )}
            {enginesAlertText && (
              <div
                className="nodes-inline-alert err"
                role="alert"
                data-testid="engine-save-error"
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}
              >
                <span>{enginesAlertText}</span>
                {runtimeCtrl.enginesSlot.uncertain && (
                  <button
                    type="button"
                    className="nodes-btn sm"
                    disabled={runtimeCtrl.enginesSlot.reconciling}
                    onClick={() => void runtimeCtrl.recheckSlot("engines")}
                  >
                    {runtimeCtrl.enginesSlot.reconciling ? text("核对中…", "Checking…") : text("重新核对", "Recheck")}
                  </button>
                )}
              </div>
            )}

            <div role="group" aria-label={text("节点开放的 AI 执行引擎", "AI execution engines on this node")}>
              {orderedRuntimes.map((rt) => {
                const checked = runtimeCtrl.runtimes.includes(rt);
                return (
                  <NodeRuntimeEngineRow
                    key={rt}
                    runtime={rt}
                    entry={catalogByRuntime.get(rt)}
                    checked={checked}
                    isLastEnabled={checked && runtimeCtrl.runtimes.length === 1}
                    busy={busy}
                    deleting={deleteAcpMutation.isPending}
                    confirmingDelete={isCustomAcpWorkerRuntime(rt) && confirmDeleteId === rt}
                    models={models}
                    platformDefaultModel={capabilitiesQuery.data?.platform_default_model}
                    guardrailDisplayName={capabilitiesQuery.data?.guardrail?.model_display_name}
                    zh={zh}
                    onToggle={handleToggleRuntime}
                    onEditCustom={(entry) => {
                      setEditingAcpItem(entry);
                      setAcpModalError(null);
                      setAcpModalOpen(true);
                    }}
                    onRequestDeleteCustom={(customId) => setConfirmDeleteId(customId)}
                    onCancelDeleteCustom={() => setConfirmDeleteId(null)}
                    onConfirmDeleteCustom={(customId) => deleteAcpMutation.mutate(customId)}
                  />
                );
              })}
            </div>
          </>
        )}
      </section>

      {canManage && capabilitiesQuery.data && (
        <NodeRuntimeGuardrailBlock
          nodeId={nodeId}
          zh={zh}
          models={models}
          platformDefaultModel={capabilitiesQuery.data?.platform_default_model}
          guardrailDisplayName={capabilitiesQuery.data?.guardrail?.model_display_name}
          approvalModel={runtimeCtrl.approvalModel}
          approvalOutOfCatalog={approvalOutOfCatalog}
          disabled={runtimeCtrl.isPending}
          returnTo={effectiveReturnTo}
          syncPending={runtimeCtrl.syncTarget === "guardrail" && runtimeCtrl.isPending}
          syncNotice={runtimeCtrl.syncTarget === "guardrail" ? runtimeCtrl.syncNotice : null}
          errorMessage={runtimeCtrl.guardrailSlot.error}
          onRecheck={
            runtimeCtrl.guardrailSlot.uncertain
              ? () => void runtimeCtrl.recheckSlot("guardrail")
              : undefined
          }
          recheckPending={runtimeCtrl.guardrailSlot.reconciling}
          onRetry={
            runtimeCtrl.guardrailSlot.failedTarget !== undefined
              ? () => handleChangeApprovalModel(runtimeCtrl.guardrailSlot.failedTarget!)
              : undefined
          }
          onChange={handleChangeApprovalModel}
        />
      )}

      <CustomAcpWorkerModal
        nodeId={nodeId}
        open={acpModalOpen}
        editingItem={editingAcpItem}
        existingIds={existingCustomIds}
        submitting={upsertAcpMutation.isPending}
        errorMessage={acpModalError}
        onClearError={() => setAcpModalError(null)}
        onClose={() => {
          setAcpModalOpen(false);
          setEditingAcpItem(null);
          setAcpModalError(null);
        }}
        onProbe={async (payload, signal) => (await probeNodeAcpWorker(nodeId, payload, signal)).probe}
        onSubmit={async (runtimeId, payload) => {
          pendingEnv.current = payload.env_updates;
          try {
            const redacted = payload.env_updates
              ? { ...payload, env_updates: payload.env_updates.map(({ key }) => ({ key, value: null })) }
              : payload;
            const res = await upsertAcpMutation.mutateAsync({ runtimeId, payload: redacted });
            return res.catalog_item;
          } finally {
            pendingEnv.current = undefined;
          }
        }}
      />
    </div>
  );
}
