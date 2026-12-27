import {
  compareWorkerRuntimes,
  isCustomAcpWorkerRuntime,
  type WorkerRuntime,
} from "@nano/product-contracts/worker-runtimes";
import { Link } from "react-router-dom";
import { Avatar, agentAvatarId } from "../features/chat/components/avatar";
import { DesktopProxySummaryRow } from "../features/settings/general/general-settings-page";
import { BrowserPairingSection } from "../features/settings/nodes/browser-pairing-section";
import { CustomAcpWorkerModal } from "../features/settings/nodes/custom-acp-worker-modal";
import { NodeIcon } from "../features/settings/nodes/node-surface";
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
    setDirty,
    setSaveError,
    setSaveNotice,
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

      {/* Card 3: Execution Engines & Safety Review Model */}
      <section className="nodes-card" id="runtime-settings" data-testid="desktop-runtime-settings-card">
        <div className="nodes-card-head">
          <div>
            <h2 className="nodes-card-title">{text("执行引擎与安全审核", "Execution engines & safety review")}</h2>
            <p className="nodes-card-sub">
              {text(
                "勾选允许本机助手调用的执行引擎（至少保留 1 项），修改免重启即时生效。",
                "Select background engines assistants on this node may use (keep at least one). Changes apply live.",
              )}
            </p>
          </div>
          <div className="nodes-card-head-actions">
            <button
              type="button"
              className="nodes-btn sm"
              data-testid="desktop-add-custom-acp-btn"
              disabled={writeLocked || upsertAcpMutation.isPending || deleteAcpMutation.isPending}
              onClick={() => {
                setEditingAcpProbe(null);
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
              disabled={writeLocked || refreshWorkersMutation.isPending}
              onClick={() => refreshWorkersMutation.mutate()}
            >
              {refreshWorkersMutation.isPending ? text("刷新中…", "Refreshing…") : text("刷新模型", "Refresh models")}
            </button>
          </div>
        </div>

        {refreshError && (
          <p className="nodes-inline-alert err" role="alert">
            {refreshError}
          </p>
        )}

        <div role="group" aria-label={text("开放的后台执行引擎", "Enabled background engines")}>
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
                      ? text("尚未探测模型（点击右上角刷新模型）", "Models not probed yet (click Refresh models)")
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

            return (
              <div key={rt} className="nodes-engine-row" data-testid={`desktop-worker-row-${rt}`}>
                <button
                  type="button"
                  className={`nodes-checkbox${checked ? " checked" : ""}`}
                  role="checkbox"
                  aria-checked={checked}
                  aria-label={labelText}
                  disabled={writeLocked}
                  onClick={() => {
                    setSelectedWorkerRuntimes((prev) =>
                      prev.includes(rt)
                        ? prev.filter((item) => item !== rt)
                        : Array.from(new Set<WorkerRuntime>([...prev, rt])).sort(compareWorkerRuntimes),
                    );
                    setDirty(true);
                    setSaveError(null);
                    setSaveNotice(null);
                  }}
                >
                  {checked ? "✓" : ""}
                </button>
                <div className="nodes-engine-body">
                  <div className="nodes-engine-top">
                    <span className="nodes-engine-name">{labelText}</span>
                    {isCustom && <code className="nodes-code-tag">{rt}</code>}
                    {customModeBadge && (
                      <span className="node-runtime-mode-pill" data-testid={`desktop-acp-mode-pill-${rt}`}>
                        {customModeBadge}
                      </span>
                    )}
                  </div>
                  <div className={`nodes-engine-meta${!available && isCustom && probe?.detail ? " err" : ""}`}>
                    {detailText}
                  </div>
                  {modelSummary && <div className="nodes-engine-meta">{modelSummary}</div>}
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
                          disabled={writeLocked}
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
                          disabled={writeLocked}
                          onClick={() => setConfirmDeleteAcpId(rt)}
                        >
                          {text("删除", "Delete")}
                        </button>
                      </>
                    )
                  )}
                  <span className={`nodes-chip ${available ? "online" : restartRequired ? "warn" : "offline"}`}>
                    {available
                      ? text("可用", "Ready")
                      : restartRequired
                        ? text("需重启节点", "Restart required")
                        : isCustom
                          ? text("不可用", "Unavailable")
                          : text("未安装", "Not found")}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {selectedWorkerRuntimes.length === 0 && (
          <p className="nodes-inline-alert err" role="alert">
            {text("至少需要勾选 1 个开放的后台执行引擎才能保存。", "Select at least one background engine before saving.")}
          </p>
        )}

        {/* Safety Review Model subsection */}
        <div className="nodes-guardrail-block" data-testid="desktop-guardrail-model-section">
          {(inspect.registered_models ?? []).length === 0 ? (
            <div className="nodes-zero-api" data-testid="desktop-guardrail-zero-api-guide">
              <div>
                <strong>{text("尚未开启 AI 安全把关（未配模型 API）", "AI safety review is off (no model API)")}</strong>
                <p>
                  {text(
                    "个人单用外部助手可不配模型 API；需要与同事协作或在电脑操作前多一层 AI 把关时，添一个轻量 API 即可自动开启。",
                    "Optional for solo external-assistant use. Add a lightweight model API anytime for teammate collaboration or extra AI safety checks.",
                  )}
                </p>
              </div>
              {inspect.node_id && (
                <Link
                  className="nodes-btn sm"
                  data-testid="desktop-guardrail-add-api-link"
                  to={`/settings/models?node=${encodeURIComponent(inspect.node_id)}&returnTo=${encodeURIComponent(effectiveReturnTo)}&purpose=guardrail`}
                >
                  {text("前往「模型」添加轻量模型 API", "Add a lightweight model API under Models")}
                </Link>
              )}
            </div>
          ) : (
            <div className="nodes-guardrail-row">
              <div className="nodes-guardrail-copy">
                <label className="nodes-flat-title" htmlFor="desktop-approval-model">
                  {text("安全审核模型", "Safety review model")}
                </label>
                <div className="nodes-flat-sub">
                  {text(
                    "用于对外协作隐私复查与电脑操作自动把关，对内置与全部外部引擎生效。",
                    "Used for AI privacy checks in team chats and computer actions across all engines.",
                  )}
                </div>
              </div>
              <div className="nodes-guardrail-control">
                <select
                  id="desktop-approval-model"
                  className="nodes-select"
                  disabled={writeLocked}
                  value={approvalSelect}
                  onChange={(e) => {
                    setApprovalSelect(e.target.value);
                    setDirty(true);
                    setSaveError(null);
                    setSaveNotice(null);
                  }}
                >
                  <option value="">
                    {text(
                      "自动使用默认模型（外部引擎用节点默认，内置引擎跟随各自模型）",
                      "Auto default (node default for external engines; own model for built-in)",
                    )}
                  </option>
                  {(inspect.registered_models ?? []).map((m) => (
                    <option key={m.name} value={m.name}>
                      {m.name}（{m.display_name || text("已添加", "Added")}）
                    </option>
                  ))}
                  <option value="__custom__">{text("手动输入模型标识…", "Enter custom model identifier…")}</option>
                </select>
                {approvalSelect === "__custom__" && (
                  <input
                    className="nodes-input"
                    aria-label={text("自定义安全审核模型标识", "Custom safety review model identifier")}
                    placeholder="provider:model-id"
                    disabled={writeLocked}
                    value={customApprovalModel}
                    onChange={(e) => {
                      setCustomApprovalModel(e.target.value);
                      setDirty(true);
                      setSaveError(null);
                      setSaveNotice(null);
                    }}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Card 4: Assistants on this node */}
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

      {/* Card 5: Collapsible Advanced & Diagnostics */}
      <DesktopLocalNodeAdvancedCard local={local} writeLocked={writeLocked} />

      {/* Sticky Contextual Save Bar */}
      <DesktopLocalSaveBar local={local} writeLocked={writeLocked} />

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
    </>
  );
}
