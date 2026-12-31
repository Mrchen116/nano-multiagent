import {
  compareWorkerRuntimes,
  isCustomAcpWorkerRuntime,
  type WorkerRuntime,
} from "@nano/product-contracts/worker-runtimes";
import { RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { Avatar, agentAvatarId } from "../features/chat/components/avatar";
import { DesktopProxySummaryRow } from "../features/settings/general/general-settings-page";
import { BrowserPairingSection } from "../features/settings/nodes/browser-pairing-section";
import { CustomAcpWorkerModal } from "../features/settings/nodes/custom-acp-worker-modal";
import { NodeRuntimeGuardrailBlock } from "../features/settings/nodes/node-runtime-guardrail-block";
import {
  formatCleanEngineDefaultModel,
  resolveNodeEngineStatusPill,
} from "../features/settings/nodes/node-runtime-status";
import { NodeIcon } from "../features/settings/nodes/node-surface";
import { RuntimeBrandTile } from "../features/settings/shared/brand-logo";
import "../features/settings/nodes/node-runtime-settings-section.css";
import { probeDesktopAcpWorker } from "./desktop-api";
import { DesktopLocalNodeAdvancedCard } from "./desktop-local-node-advanced-card";
import { DesktopLocalSaveBar } from "./desktop-local-save-bar";
import { DesktopNodeDiagnostics } from "./desktop-node-diagnostics";
import { desktopWorkerLabel, type DesktopLocalNodeState } from "./use-desktop-local-node";

export interface DesktopLocalNodeDetailSectionsProps {
  local: DesktopLocalNodeState;
  onOpenRecovery?(nodeId: string): void;
  defaultPairBrowserOpen?: boolean;
  /** Additional remote onboarding agents for this node (merged with `inspect.agents`). */
  remoteAgents?: Array<{ agent_id: string; display_name: string }>;
  /** Explicit returnTo path when navigating from zero-API guide to Models page. */
  returnTo?: string;
}

/**
 * Unified flat commercial sections for the Desktop local node inside `/settings/nodes/:nodeId`
 * (and reused by the legacy `DesktopLocalComputerCard` compatibility wrapper).
 */
export function DesktopLocalNodeDetailSections({
  local,
  onOpenRecovery,
  defaultPairBrowserOpen,
  remoteAgents = [],
  returnTo,
}: DesktopLocalNodeDetailSectionsProps) {
  const {
    zh,
    text,
    sessionMode,
    inspectQuery,
    inspect,
    displayName,
    running,
    diagnostics,
    formattedNodeError,
    formattedMutationError,
    isConfigMismatch,
    recheck,
    lifecycleMutation,
    refreshWorkersMutation,
    upsertAcpMutation,
    deleteAcpMutation,
    selectedWorkerRuntimes,
    setSelectedWorkerRuntimes,
    approvalSelect,
    setApprovalSelect,
    customApprovalModel,
    setCustomApprovalModel,
    dirty,
    setDirty,
    setSaveError,
    setSaveNotice,
    supportsPartialPatch,
    instantRuntimePending,
    instantSyncTarget,
    instantRuntimeNotice,
    enginesSlot,
    guardrailSlot,
    applyInstantRuntimePatch,
    recheckInstantSlot,
    resetInstantRuntimeTransient,
    requiresRestart,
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
  } = local;

  if (!inspect) return null;

  const writeLocked = local.conflictLocked;
  const recheckBusy = inspectQuery.isFetching || lifecycleMutation.isPending;
  const canInstantApply = running && !dirty && !requiresRestart && !writeLocked;
  const legacyCrossLocked =
    !supportsPartialPatch &&
    (enginesSlot.uncertain || enginesSlot.reconciling || guardrailSlot.uncertain || guardrailSlot.reconciling);
  const enginesLocked = enginesSlot.reconciling || legacyCrossLocked;
  const guardrailLocked = guardrailSlot.reconciling || legacyCrossLocked;
  const runtimeBusy =
    instantRuntimePending || enginesLocked || upsertAcpMutation.isPending || deleteAcpMutation.isPending;
  const effectiveReturnTo =
    returnTo ?? (inspect.node_id ? `/settings/nodes/${encodeURIComponent(inspect.node_id)}` : "/settings/nodes");

  const mergedAgents = (() => {
    const byId = new Map<string, { agent_id: string; display_name: string }>();
    for (const a of inspect.agents ?? []) {
      byId.set(a.agent_id, { agent_id: a.agent_id, display_name: a.display_name });
    }
    for (const a of remoteAgents) {
      if (!byId.has(a.agent_id)) byId.set(a.agent_id, a);
    }
    return [...byId.values()];
  })();

  function handleDesktopToggleRuntime(rt: WorkerRuntime) {
    const isChecked = selectedWorkerRuntimes.includes(rt);
    if (isChecked && selectedWorkerRuntimes.length <= 1) return;
    const nextRuntimes = isChecked
      ? selectedWorkerRuntimes.filter((item) => item !== rt)
      : Array.from(new Set<WorkerRuntime>([...selectedWorkerRuntimes, rt])).sort(compareWorkerRuntimes);

    if (canInstantApply) {
      applyInstantRuntimePatch({ worker_runtimes: nextRuntimes });
      return;
    }
    setSelectedWorkerRuntimes(nextRuntimes);
    setDirty(true);
    setSaveError(null);
    setSaveNotice(null);
    resetInstantRuntimeTransient();
  }

  function handleDesktopApprovalChange(nextValue: string) {
    if (nextValue !== "__custom__" && canInstantApply) {
      applyInstantRuntimePatch({ tool_approval_model: nextValue || null });
      return;
    }
    setApprovalSelect(nextValue);
    if (nextValue !== "__custom__") {
      setCustomApprovalModel("");
    }
    setDirty(true);
    setSaveError(null);
    setSaveNotice(null);
    resetInstantRuntimeTransient();
  }

  return (
    <>
      {formattedNodeError && (
        <div className="nodes-banner danger" role="alert" data-testid="desktop-local-node-error">
          <div className="nodes-banner-copy">
            <strong>{formattedNodeError.title}</strong>
            <p>{formattedNodeError.guidance}</p>
            {formattedNodeError.configPath && (
              <p className="nodes-banner-meta">
                {text("冲突配置路径：", "Conflicting config: ")}
                <code>{formattedNodeError.configPath}</code>
              </p>
            )}
          </div>
          {isConfigMismatch && (
            <button
              type="button"
              className="nodes-btn sm"
              disabled={recheckBusy}
              onClick={() => void recheck()}
            >
              {inspectQuery.isFetching ? text("检查中…", "Checking…") : text("重新检查", "Recheck")}
            </button>
          )}
        </div>
      )}

      {formattedMutationError && (
        <div className="nodes-banner warn" role="alert">
          <div className="nodes-banner-copy">
            <strong>{formattedMutationError.title}</strong>
            <p>{formattedMutationError.guidance}</p>
            {formattedMutationError.configPath && (
              <p className="nodes-banner-meta">
                {text("冲突配置路径：", "Conflicting config: ")}
                <code>{formattedMutationError.configPath}</code>
              </p>
            )}
          </div>
          {local.isMutationConflict && (
            <button
              type="button"
              className="nodes-btn sm"
              disabled={recheckBusy}
              onClick={() => void recheck()}
            >
              {inspectQuery.isFetching ? text("检查中…", "Checking…") : text("重新检查", "Recheck")}
            </button>
          )}
        </div>
      )}

      {local.hasIssues && diagnostics && inspect.node_id && (
        <div style={{ marginBottom: 18 }}>
          <DesktopNodeDiagnostics
            status={diagnostics}
            nodeId={inspect.node_id}
            agents={inspect.agents}
            online={sessionMode === "online"}
            busy={recheckBusy}
            refresh={() => void recheck()}
            onGuide={onOpenRecovery ? () => onOpenRecovery(inspect.node_id!) : undefined}
            text={text}
          />
        </div>
      )}

      {/* Card 1: Local controls (Autostart + Network Proxy summary) */}
      <section className="nodes-card" aria-label={text("本机运行控制", "Local machine controls")}>
        <div className="nodes-flat-row">
          <div className="nodes-flat-copy">
            <div className="nodes-flat-title">{text("开机登录自启", "Start automatically at login")}</div>
            <div className="nodes-flat-sub">
              {text("登录电脑后自动在后台运行本机节点，即时生效", "Start silently in the background when you sign in")}
            </div>
          </div>
          <div className="nodes-flat-actions">
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(inspect.autostart)}
              aria-label={text("开机登录自启", "Start automatically at login")}
              className={`nodes-switch${inspect.autostart ? " checked" : ""}`}
              disabled={lifecycleMutation.isPending || writeLocked}
              onClick={() =>
                lifecycleMutation.mutate({
                  action: "autostart",
                  enabled: !inspect.autostart,
                })
              }
            />
          </div>
        </div>
        <div className="nodes-flat-row" data-testid="local-node-proxy-row">
          <div className="nodes-flat-copy" style={{ width: "100%" }}>
            <DesktopProxySummaryRow testId="local-node-proxy-summary" variant="row" />
          </div>
        </div>
      </section>

      {/* Card 2: Browser Integration */}
      {inspect.browser?.supported && (
        <section className="nodes-card nodes-browser-card">
          <BrowserPairingSection
            variant="desktop-strip"
            nodeId={inspect.node_id}
            computerName={displayName}
            online={running}
            disabled={writeLocked}
            initialBrowser={inspect.browser}
            localDesktopTransport
            defaultExpanded={Boolean(defaultPairBrowserOpen) && !writeLocked}
          />
        </section>
      )}

      {/* Card 3: AI Execution Engines + Card 4: Standalone AI Safety Guardrail */}
      <div className="node-runtime-stack" id="runtime-settings">
        <section className="nodes-card" data-testid="desktop-runtime-settings-card">
          <div className="nodes-card-head">
            <div>
              <div className="node-runtime-head-title-row">
                <h2 className="nodes-card-title">{text("AI 执行引擎", "AI execution engines")}</h2>
                {instantSyncTarget === "engines" ? (
                  instantRuntimePending ? (
                    <span className="nodes-chip local" role="status">
                      {text("同步中…", "Syncing…")}
                    </span>
                  ) : instantRuntimeNotice ? (
                    <span className="nodes-chip online" role="status">
                      ✓ {instantRuntimeNotice}
                    </span>
                  ) : null
                ) : null}
              </div>
              <p className="nodes-card-sub">
                {text(
                  "开启后，本机助手即可调用对应引擎，运行中拨动开关立即生效（至少保留 1 项）。",
                  "Assistants on this computer can use enabled engines. Switches apply live (keep at least 1).",
                )}
              </p>
            </div>
            <div className="nodes-card-head-actions">
              <button
                type="button"
                className="nodes-btn accent-ghost sm"
                disabled={writeLocked || refreshWorkersMutation.isPending}
                onClick={() => {
                  refreshWorkersMutation.mutate();
                }}
              >
                <RefreshCw size={13} className={refreshWorkersMutation.isPending ? "node-spin" : ""} aria-hidden="true" />
                {refreshWorkersMutation.isPending ? text("刷新中…", "Refreshing…") : text("刷新模型", "Refresh models")}
              </button>
              <button
                type="button"
                className="nodes-btn sm"
                data-testid="desktop-add-custom-acp-btn"
                disabled={writeLocked || runtimeBusy}
                onClick={() => {
                  setEditingAcpProbe(null);
                  setAcpModalError(null);
                  setAcpModalOpen(true);
                }}
              >
                <NodeIcon name="plus" />
                {text("连接其他引擎", "Connect engine")}
              </button>
            </div>
          </div>

          {(refreshError || enginesSlot.error) && (
            <div
              className="nodes-inline-alert err"
              role="alert"
              data-testid="desktop-engine-save-error"
              style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}
            >
              <span>{enginesSlot.error || refreshError}</span>
              {enginesSlot.uncertain && (
                <button
                  type="button"
                  className="nodes-btn sm"
                  data-testid="desktop-engine-recheck-btn"
                  disabled={enginesSlot.reconciling}
                  onClick={() => void recheckInstantSlot("engines")}
                >
                  {enginesSlot.reconciling ? text("核对中…", "Checking…") : text("重新核对", "Recheck")}
                </button>
              )}
            </div>
          )}

          <div role="group" aria-label={text("开放的 AI 执行引擎", "Enabled AI execution engines")}>
            {orderedDesktopRuntimes.map((rt) => {
              const probe = workers.find((w) => w.runtime === rt);
              const isCustom = isCustomAcpWorkerRuntime(rt);
              const available = rt === "dsh" ? true : Boolean(probe?.available);
              const restartRequired = rt !== "dsh" && !available && Boolean(probe?.restart_required);
              const checked = selectedWorkerRuntimes.includes(rt);
              const isLastEnabled = checked && selectedWorkerRuntimes.length === 1;
              const isUnverifiedCustomDraft = isCustom && !available && !restartRequired && !checked;
              const modelCount = probe?.models?.length ?? 0;
              const shownDefault = formatCleanEngineDefaultModel(probe?.default_model);

              const statusPill = resolveNodeEngineStatusPill({
                checked,
                available,
                restartRequired,
                isCustom,
                modelCount,
                probeStatus: probe?.model_probe_status,
                zh,
              });

              const modelSummary = restartRequired
                ? text(
                    "当前运行中的节点进程尚未加载该路径，重启节点后生效",
                    "Running node process has not loaded this path yet; restart the node to apply",
                  )
                : !available
                  ? isCustom
                    ? null
                    : checked
                      ? text("已预先开启 · 安装后自动探测可用模型", "Pre-enabled · Models auto-discovered once installed")
                      : text("安装后自动探测可用模型", "Models auto-discovered once installed")
                  : probe?.model_probe_status === "ready" || probe?.model_probe_status === "cached"
                    ? text(
                        `已发现 ${modelCount} 个模型${shownDefault ? ` · 默认 ${shownDefault}` : ""}`,
                        `${modelCount} models discovered${shownDefault ? ` · default ${shownDefault}` : ""}`,
                      )
                    : probe?.model_probe_status === "unavailable"
                      ? isCustom && probe?.detail
                        ? probe.detail
                        : text("使用该引擎默认模型直连", "Uses engine default model directly")
                      : probe?.model_probe_status === "unprobed"
                        ? text("尚未探测模型（可点击右上角刷新模型）", "Models not probed yet (click Refresh models)")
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
                              "本机暂未安装（安装后自动识别，也可在下方高级设置中补充 PATH）",
                              "Not installed yet (auto-detected once installed, or add PATH in Advanced)",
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
              const switchTitle = isLastEnabled
                ? text("至少需要保留 1 个开启的执行引擎", "Keep at least 1 execution engine enabled")
                : isUnverifiedCustomDraft
                  ? text("请先点击「编辑」完成连接验证后再启用", "Click Edit to verify connection before enabling")
                  : undefined;

              return (
                <div
                  key={rt}
                  className={`nodes-engine-row${!checked ? " is-off" : ""}`}
                  data-testid={`desktop-worker-row-${rt}`}
                >
                  <div className="nodes-engine-brand-main">
                    <RuntimeBrandTile
                      runtime={rt}
                      displayName={probe?.display_name}
                      command={probe?.acp?.command}
                      muted={!checked || !available}
                    />
                    <div className="nodes-engine-body">
                      <div className="nodes-engine-top">
                        <span className="nodes-engine-name">{labelText}</span>
                        <span className={`nodes-chip ${statusPill.tone}`}>{statusPill.label}</span>
                        {customModeBadge && (
                          <span className="node-runtime-mode-pill" data-testid={`desktop-acp-mode-pill-${rt}`}>
                            {customModeBadge}
                          </span>
                        )}
                        {isLastEnabled && (
                          <span className="node-runtime-lock-pill" data-testid={`desktop-last-enabled-lock-${rt}`}>
                            {text("至少保留 1 项", "Keep at least 1")}
                          </span>
                        )}
                      </div>
                      <div className={`nodes-engine-meta${!available && isCustom && probe?.detail ? " err" : ""}`}>
                        {detailText}
                      </div>
                      {modelSummary && <div className="nodes-engine-meta">{modelSummary}</div>}
                    </div>
                  </div>
                  <div className="nodes-engine-right">
                    {isCustom && probe && (
                      confirmingDelete ? (
                        <>
                          <button
                            type="button"
                            className="nodes-btn danger sm"
                            data-testid={`desktop-confirm-delete-acp-${rt}`}
                            disabled={deleteAcpMutation.isPending || writeLocked}
                            onClick={() => deleteAcpMutation.mutate(rt)}
                          >
                            {deleteAcpMutation.isPending ? text("删除中…", "Deleting…") : text("确认删除", "Confirm")}
                          </button>
                          <button
                            type="button"
                            className="nodes-btn sm"
                            onClick={() => setConfirmDeleteAcpId(null)}
                          >
                            {text("取消", "Cancel")}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="nodes-btn ghost sm"
                            data-testid={`desktop-edit-acp-${rt}`}
                            disabled={writeLocked || runtimeBusy}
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
                            className="nodes-btn danger-ghost sm"
                            data-testid={`desktop-delete-acp-${rt}`}
                            disabled={writeLocked || runtimeBusy || isLastEnabled}
                            title={isLastEnabled ? switchTitle : undefined}
                            onClick={() => setConfirmDeleteAcpId(rt)}
                          >
                            {text("删除", "Delete")}
                          </button>
                        </>
                      )
                    )}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={checked}
                      aria-label={labelText}
                      title={switchTitle}
                      disabled={writeLocked || runtimeBusy || isLastEnabled || isUnverifiedCustomDraft}
                      className={`nodes-switch${checked ? " checked" : ""}`}
                      onClick={() => handleDesktopToggleRuntime(rt)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <NodeRuntimeGuardrailBlock
          nodeId={inspect.node_id ?? ""}
          zh={zh}
          models={inspect.registered_models ?? []}
          approvalModel={approvalSelect}
          disabled={writeLocked || instantRuntimePending || guardrailLocked}
          returnTo={effectiveReturnTo}
          testId="desktop-guardrail-model-section"
          zeroApiTestId="desktop-guardrail-zero-api-guide"
          addApiLinkTestId="desktop-guardrail-add-api-link"
          selectId="desktop-approval-model"
          allowCustomInput
          customModelValue={customApprovalModel}
          onCustomModelChange={(val) => {
            setCustomApprovalModel(val);
            setDirty(true);
            setSaveError(null);
            setSaveNotice(null);
          }}
          syncPending={instantSyncTarget === "guardrail" && (instantRuntimePending || guardrailSlot.reconciling)}
          syncNotice={instantSyncTarget === "guardrail" ? instantRuntimeNotice : null}
          errorMessage={guardrailSlot.error}
          onRecheck={
            guardrailSlot.uncertain
              ? () => void recheckInstantSlot("guardrail")
              : undefined
          }
          recheckPending={guardrailSlot.reconciling}
          onRetry={
            guardrailSlot.failedTarget !== undefined && !guardrailSlot.uncertain
              ? () => handleDesktopApprovalChange(guardrailSlot.failedTarget!)
              : undefined
          }
          onChange={handleDesktopApprovalChange}
        />
      </div>

      {/* Card 5: Assistants on this node */}
      <section className="nodes-card">
        <div className="nodes-card-head">
          <h2 className="nodes-card-title">
            {text(`此节点上的助手（${mergedAgents.length}）`, `Assistants on this node (${mergedAgents.length})`)}
          </h2>
        </div>
        {mergedAgents.length > 0 ? (
          <div>
            {mergedAgents.map((agent) => (
              <Link
                key={agent.agent_id}
                className="nodes-assistant-row"
                to={`/settings/agents/${encodeURIComponent(agent.agent_id)}`}
              >
                <Avatar id={agentAvatarId(agent.agent_id)} size={32} />
                <span className="nodes-flat-copy">
                  <span className="nodes-flat-title">{agent.display_name}</span>
                </span>
                <NodeIcon name="next" />
              </Link>
            ))}
          </div>
        ) : (
          <div className="nodes-flat-row">
            <span className="nodes-flat-sub">
              {text("此节点上还没有助手。", "No assistants on this node yet.")}
            </span>
          </div>
        )}
      </section>

      {/* Card 6: Collapsible Advanced & Diagnostics */}
      <DesktopLocalNodeAdvancedCard local={local} writeLocked={writeLocked} />

      {/* Sticky Contextual Save Bar (only for env-var restart / stopped drafts / custom approval input) */}
      <DesktopLocalSaveBar local={local} writeLocked={writeLocked} />

      <CustomAcpWorkerModal
        open={acpModalOpen}
        editingItem={editingAcpProbe}
        existingIds={existingCustomAcpIds}
        submitting={upsertAcpMutation.isPending}
        errorMessage={acpModalError}
        onClearError={() => setAcpModalError(null)}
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
    </>
  );
}
