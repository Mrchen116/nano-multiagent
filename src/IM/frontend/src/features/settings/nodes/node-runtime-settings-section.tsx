import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  workerRuntimes as ALL_WORKER_RUNTIMES,
  type WorkerRuntime,
  type WorkerRuntimeCatalogItem,
} from "@nano/product-contracts/worker-runtimes";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "../../../i18n";
import {
  AgentConfigRequestError,
  getAgentConfigRequestDetail,
  getNodeCapabilities,
  normalizeModelOptions,
  refreshNodeWorkers,
  updateNodeRuntimeSettings,
} from "../agents/im-agent-config-api";
import { runtimeDisplayName } from "../agents/worker-policy-field";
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

function localizeNodeRuntimeError(err: unknown, zh: boolean, fallbackZh: string, fallbackEn: string): string {
  const code = err instanceof AgentConfigRequestError ? err.code : null;
  const status = err instanceof AgentConfigRequestError ? err.status : null;
  const detail = err instanceof AgentConfigRequestError ? getAgentConfigRequestDetail(err) : "";
  if (code === "node_updating" || status === 409) {
    return zh
      ? "电脑正在升级切换中，请等待恢复在线后再试。"
      : "This computer is currently updating; please try again once it is ready.";
  }
  if (code === "node_offline" || status === 503) {
    return zh
      ? "电脑当前离线或未连接，恢复在线后可重试。"
      : "This computer is currently offline; reconnect and try again.";
  }
  if (code === "unregistered_approval_model" || detail.includes("tool_approval_model is not registered")) {
    return zh
      ? "所选工具审批模型尚未在该电脑注册，请切换为已注册模型或默认跟随。"
      : "The selected tool approval model is not registered on this computer.";
  }
  if (code === "invalid_worker_runtimes") {
    return zh
      ? "至少需要保留 1 个有效的后台执行引擎。"
      : "Keep at least one valid background execution engine enabled.";
  }
  if (code === "runtime_settings_timeout" || status === 504) {
    return zh
      ? "电脑响应超时，请稍后重试。"
      : "Request timed out while contacting this computer. Please try again.";
  }
  return detail || (zh ? fallbackZh : fallbackEn);
}

/** Online node-level management for allowed execution engines and tool approval model (feat-850). */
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
  const models = useMemo(
    () => (capabilitiesQuery.data ? normalizeModelOptions(capabilitiesQuery.data) : []),
    [capabilitiesQuery.data],
  );
  const serverEnabledRuntimes = useMemo<WorkerRuntime[]>(() => {
    const enabled = catalog.filter((item) => item.enabled).map((item) => item.runtime);
    return enabled.length > 0 ? ALL_WORKER_RUNTIMES.filter((rt) => enabled.includes(rt)) : ["dsh"];
  }, [catalog]);
  const serverApprovalModel = capabilitiesQuery.data?.tool_approval_model ?? "";

  const [selectedRuntimes, setSelectedRuntimes] = useState<WorkerRuntime[]>(["dsh"]);
  const [approvalModel, setApprovalModel] = useState<string>("");
  const [initialized, setInitialized] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  useEffect(() => {
    setInitialized(false);
    setSaveSuccess(null);
    setSaveError(null);
    setRefreshError(null);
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
      const nextEnabled = ALL_WORKER_RUNTIMES.filter((rt) =>
        res.worker_runtimes.some((item) => item.runtime === rt && item.enabled),
      );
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

  function toggleRuntime(rt: WorkerRuntime) {
    setSaveSuccess(null);
    setSaveError(null);
    setSelectedRuntimes((prev) =>
      prev.includes(rt)
        ? prev.filter((item) => item !== rt)
        : ALL_WORKER_RUNTIMES.filter((item) => item === rt || prev.includes(item)),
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

  return (
    <section className="node-runtime-section" data-testid="node-runtime-settings">
      <div className="node-runtime-head">
        <h4 className="node-runtime-title">{text("后台执行引擎与审批模型", "Execution engines & approval model")}</h4>
        {canManage && (
          <button
            type="button"
            className="browser-pairing-btn"
            disabled={refreshMutation.isPending || capabilitiesQuery.isPending}
            onClick={() => void refreshMutation.mutateAsync()}
          >
            {refreshMutation.isPending ? text("正在刷新…", "Refreshing…") : text("刷新模型", "Refresh models")}
          </button>
        )}
      </div>
      <p className="node-runtime-sub" style={{ margin: 0 }}>
        {text(
          "决定这台电脑向全局助手开放哪些执行引擎，以及工具自动审批使用的模型；修改后免重启即时生效。",
          "Control which execution engines this computer exposes to Global assistants and which model reviews tool approvals. Changes apply live without restarting.",
        )}
      </p>

      {!canManage ? (
        <p className="node-runtime-sub" style={{ margin: 0 }}>
          {offline
            ? text("电脑当前离线，恢复在线后可查看或修改后台执行引擎与工具审批模型。", "Computer is offline. Reconnect to view or edit execution engines and approval model.")
            : text("电脑正在升级切换或恢复中，完成后可修改后台执行引擎与工具审批模型。", "Computer is updating or recovering. Wait until ready to edit these settings.")}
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

          <div className="node-runtime-list" role="group" aria-label={text("节点开放的后台执行引擎", "Node background execution engines")}>
            {ALL_WORKER_RUNTIMES.map((rt) => {
              const entry = catalogByRuntime.get(rt);
              const checked = selectedRuntimes.includes(rt);
              const available = rt === "dsh" ? true : Boolean(entry?.available);
              const status = entry?.model_probe_status ?? (rt === "dsh" ? "ready" : "unprobed");
              const modelCount = rt === "dsh" ? Math.max(entry?.models.length ?? 0, models.length) : (entry?.models.length ?? 0);
              const defaultModel = rt === "dsh"
                ? (capabilitiesQuery.data?.platform_default_model ?? entry?.default_model ?? null)
                : (entry?.default_model ?? null);

              const shownDefault = defaultModel && defaultModel !== "default" ? defaultModel : null;
              const metaLine = !available
                ? text("本机尚未检测到该引擎 CLI（可先勾选，安装后即自动可用）", "CLI not detected on this computer yet")
                : status === "ready" || status === "cached"
                  ? text(
                      `已发现 ${modelCount} 个模型${shownDefault ? ` · 默认 ${shownDefault}` : ""}`,
                      `${modelCount} models discovered${shownDefault ? ` · default ${shownDefault}` : ""}`,
                    )
                  : status === "unavailable"
                    ? text("暂无法列出模型（可直接使用默认模型，或稍后点击右上角刷新模型）", "Unable to list models right now (use CLI default or click Refresh models later)")
                    : text("暂未探测模型列表（点击右上角刷新模型，或默认不传模型运行）", "Models not probed yet (click Refresh models or use CLI default)");

              return (
                <label
                  key={rt}
                  className={`node-runtime-row${saveMutation.isPending ? " disabled" : ""}`}
                  data-testid={`node-runtime-row-${rt}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={saveMutation.isPending}
                    aria-label={runtimeDisplayName(rt, zh)}
                    onChange={() => toggleRuntime(rt)}
                  />
                  <div className="node-runtime-row-body">
                    <div className="node-runtime-row-top">
                      <span className="node-runtime-name">{runtimeDisplayName(rt, zh)}</span>
                      <span className={`browser-pairing-chip ${available ? "online" : "warn"}`}>
                        {available ? text("可用", "Ready") : text("未安装", "Not installed")}
                      </span>
                    </div>
                    <span className="node-runtime-meta">{metaLine}</span>
                  </div>
                </label>
              );
            })}
          </div>

          <div className="node-runtime-field">
            <label htmlFor={`node-tool-approval-model-${nodeId}`}>
              {text("工具审批模型", "Tool approval model")}
            </label>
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
              <option value="">{text("跟随各助手自身模型（默认）", "Follow each assistant's own model (default)")}</option>
              {approvalOutOfCatalog && <option value={approvalModel}>{approvalModel}</option>}
              {models.map((model) => (
                <option key={model.name} value={model.name}>
                  {model.display_name && model.display_name !== model.name
                    ? `${model.display_name} (${model.name})`
                    : model.name}
                </option>
              ))}
            </select>
            <span className="node-runtime-meta">
              {text(
                "开启自动审批策略时用于判断命令/文件操作是否放行；切回默认后可在「模型」页安全移除原占用模型。",
                "Used to evaluate automatic tool approval requests; switch back to default to free a model for removal.",
              )}
            </span>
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
    </section>
  );
}
