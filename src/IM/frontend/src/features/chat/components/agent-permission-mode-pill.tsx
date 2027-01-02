import {
  resolveRuntimeModeOption,
  type MainAgentRuntime,
  type RuntimeModeRiskTier,
} from "@nano/product-contracts/worker-runtimes";
import { QueryClientContext, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import {
  getAgentDetailState,
  listAgentSummaries,
  updateAgentConfig,
} from "../../settings/agents/im-agent-config-api";
import { consumerRuntimeDisplayName } from "../../settings/nodes/node-runtime-status";
import {
  RiskTierIcon,
  RuntimeModePicker,
} from "../../settings/shared/runtime-mode-picker";
import { bindAnchoredPopover } from "./bind-anchored-popover";

export interface AgentPermissionModeTriggerProps {
  agentId: string;
  variant: "pill" | "card-link";
  compact?: boolean;
  disabled?: boolean;
}

/** Guard against bare unit tests rendered without TanStack QueryClientProvider. */
export function AgentPermissionModeTrigger(props: AgentPermissionModeTriggerProps) {
  const client = useContext(QueryClientContext);
  if (!client) return null;
  return <AgentPermissionModeTriggerInner {...props} />;
}

function AgentPermissionModeTriggerInner({
  agentId,
  variant,
  compact = false,
  disabled = false,
}: AgentPermissionModeTriggerProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const queryClient = useQueryClient();
  const selfUserId = useAuthStore((s) => s.user?.id ?? null);

  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const summariesQuery = useQuery({
    queryKey: ["settings", "agents"],
    queryFn: ({ signal }) => listAgentSummaries(signal),
    enabled: Boolean(selfUserId && agentId),
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const ownedAgent = summariesQuery.data?.find((item) => item.agent_id === agentId);

  const detailQuery = useQuery({
    queryKey: ["settings", "agents", agentId, "detail-state"],
    queryFn: ({ signal }) => getAgentDetailState(agentId, signal),
    enabled: Boolean((open || ownedAgent?.effective_runtime_mode == null) && ownedAgent),
    staleTime: 10_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    return bindAnchoredPopover(
      panelRef,
      triggerRef.current,
      (ev) => {
        const target = ev.target;
        if (target instanceof HTMLElement && target.closest('[data-testid="elevated-mode-confirm-dialog"]')) {
          return;
        }
        setOpen(false);
      },
      undefined,
      undefined,
      variant === "pill" ? "below" : "above-start",
    );
  }, [open, variant]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Owner-only visibility: non-owners never see permission mode pills or switchers.
  if (!ownedAgent) return null;

  const mainRuntime: MainAgentRuntime = detailQuery.data?.config.main_runtime ?? ownedAgent.main_runtime ?? "dsh";
  const catalogList = detailQuery.data?.capabilities.main_runtimes ?? detailQuery.data?.capabilities.worker_runtimes ?? [];
  const catalogItem = catalogList.find((item) => item.runtime === mainRuntime);
  const runtimeName = consumerRuntimeDisplayName(mainRuntime, zh, catalogItem?.display_name);

  const currentMode = detailQuery.data?.config.runtime_mode ?? ownedAgent.runtime_mode ?? null;
  const effectiveModeId = detailQuery.data?.config.effective_runtime_mode ?? ownedAgent.effective_runtime_mode ?? currentMode;
  const resolvedOpt = effectiveModeId
    ? resolveRuntimeModeOption(mainRuntime, effectiveModeId, catalogItem?.available_modes)
    : null;
  const effectiveLabel =
    detailQuery.data?.config.effective_runtime_mode_label
    ?? ownedAgent.effective_runtime_mode_label
    ?? resolvedOpt?.name
    ?? resolvedOpt?.id
    ?? text("默认模式", "Default");
  const effectiveRisk: RuntimeModeRiskTier =
    detailQuery.data?.config.effective_runtime_mode_risk
    ?? ownedAgent.effective_runtime_mode_risk
    ?? resolvedOpt?.risk_tier
    ?? "balanced";

  const nodeOffline =
    (detailQuery.data?.capabilities.node_status ?? ownedAgent.node_status) === "offline"
    || ownedAgent.lifecycle_disabled;

  async function handleSelectMode(nextMode: string | null) {
    if (saving || disabled || nodeOffline) return;
    setErrorMessage(null);
    setSaving(true);
    try {
      const detail = detailQuery.data ?? (await getAgentDetailState(agentId));
      const cfg = detail.config;
      const updated = await updateAgentConfig(agentId, {
        profile_version: cfg.profile_version,
        display_name: cfg.display_name,
        description: cfg.description ?? "",
        features: cfg.features,
        heartbeat: cfg.heartbeat,
        skills: cfg.skills,
        skills_selection_mode: "explicit_denylist",
        tool_allowlist: cfg.tool_allowlist,
        collaboration_scope: cfg.collaboration_scope,
        main_runtime: cfg.main_runtime ?? "dsh",
        runtime_mode: nextMode,
        default_model: cfg.default_model ?? null,
        model_fallbacks: cfg.model_fallbacks ?? [],
        reasoning_effort: cfg.reasoning_effort ?? null,
        work_mode: cfg.work_mode,
        execution_mode: cfg.execution_mode,
        worker_policy: cfg.worker_policy,
      });
      queryClient.setQueryData(["settings", "agents", agentId, "detail-state"], (prev: unknown) => {
        if (!prev || typeof prev !== "object") return prev;
        const record = prev as { config?: Record<string, unknown> };
        if (!record.config) return prev;
        return { ...record, config: { ...record.config, ...updated } };
      });
      queryClient.setQueryData(["settings", "agents"], (prev: unknown) => {
        if (!Array.isArray(prev)) return prev;
        return prev.map((item) =>
          item && typeof item === "object" && (item as { agent_id?: string }).agent_id === agentId
            ? {
                ...item,
                runtime_mode: updated.runtime_mode ?? null,
                effective_runtime_mode: updated.effective_runtime_mode ?? null,
                effective_runtime_mode_label: updated.effective_runtime_mode_label ?? null,
                effective_runtime_mode_risk: updated.effective_runtime_mode_risk ?? null,
                profile_version: updated.profile_version,
              }
            : item,
        );
      });
      setOpen(false);
      if (updated.mode_apply_timing === "next_turn") {
        const nextLabel =
          updated.effective_runtime_mode_label
          ?? (nextMode ? resolveRuntimeModeOption(mainRuntime, nextMode, catalogItem?.available_modes)?.name ?? nextMode : text("电脑默认", "computer default"));
        setToast(
          text(`已切换为「${nextLabel}」，当前轮次结束后生效`, `Switched to "${nextLabel}" (takes effect next turn)`),
        );
      }
      void queryClient.invalidateQueries({ queryKey: ["settings", "agents"] });
      void queryClient.invalidateQueries({ queryKey: ["settings", "agents", agentId] });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : text("切换权限模式失败，请稍后重试。", "Failed to switch permission mode."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {variant === "pill" ? (
        <span className="rt-mode-pill-wrap">
          <button
            ref={triggerRef}
            type="button"
            disabled={disabled}
            className={`rt-mode-pill${compact ? " rt-mode-pill-compact" : ""} ${effectiveRisk}`}
            data-testid="chat-permission-mode-pill"
            data-risk-tier={effectiveRisk}
            aria-haspopup="dialog"
            aria-expanded={open}
            title={text(`当前权限模式：${runtimeName} · ${effectiveLabel}`, `Permission mode: ${runtimeName} · ${effectiveLabel}`)}
            onClick={() => {
              setErrorMessage(null);
              setOpen((prev) => !prev);
            }}
          >
            <RiskTierIcon tier={effectiveRisk} size={compact ? 11.5 : 13} />
            <span className="rt-mode-pill-label">{effectiveLabel}</span>
            <ChevronDown size={11} aria-hidden="true" />
          </button>
        </span>
      ) : (
        <div className="chat-permission-mode-footer">
          <button
            ref={triggerRef}
            type="button"
            disabled={disabled}
            className="chat-permission-mode-link"
            data-testid="permission-card-switch-mode"
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => {
              setErrorMessage(null);
              setOpen((prev) => !prev);
            }}
          >
            <SlidersHorizontal size={12} aria-hidden="true" />
            <span>
              {text(
                `调整本助手权限模式（当前：${effectiveLabel}）`,
                `Adjust permission mode (${effectiveLabel})`,
              )}
            </span>
          </button>
        </div>
      )}

      {open &&
        createPortal(
          <div
            ref={panelRef}
            className="rt-mode-popover"
            role="dialog"
            tabIndex={-1}
            aria-label={text("切换助手权限模式", "Switch assistant permission mode")}
            data-testid="chat-permission-mode-popover"
          >
            <div className="rt-mode-popover-head">
              <span className="rt-mode-popover-title">
                {text(`${runtimeName} · 权限模式`, `${runtimeName} · Permission mode`)}
              </span>
            </div>
            <p className="rt-mode-popover-sub">
              {text(
                "同引擎内切换保留原会话上下文，不打断正在运行的轮次或已有审批卡。",
                "Switches without resetting conversation context; running turns and pending cards are never interrupted.",
              )}
            </p>
            {errorMessage && (
              <div className="chat-permission-error" role="alert" style={{ marginBottom: 8 }}>
                {errorMessage}
              </div>
            )}
            {nodeOffline && (
              <div className="rt-mode-legacy-note" style={{ marginBottom: 8 }}>
                {text("助手所在电脑当前离线或已停用，恢复在线后可切换权限模式。", "Computer is offline or assistant is disabled; reconnect to change mode.")}
              </div>
            )}
            {saving && (
              <div className="rt-mode-saving-note" role="status" aria-live="polite" data-testid="chat-permission-mode-saving">
                {text("正在应用权限模式…", "Applying permission mode…")}
              </div>
            )}
            {detailQuery.isLoading && !detailQuery.data ? (
              <p className="rt-mode-field-hint">{text("正在读取可用权限模式…", "Loading available modes…")}</p>
            ) : (
              <RuntimeModePicker
                scope="agent"
                runtime={mainRuntime}
                runtimeDisplayName={runtimeName}
                agentDisplayName={detailQuery.data?.config.display_name ?? ownedAgent.display_name}
                catalogItem={catalogItem}
                value={currentMode}
                legacyApprovalMode={detailQuery.data?.config.approval_mode ?? null}
                collaborationScope={detailQuery.data?.config.collaboration_scope}
                zh={zh}
                disabled={saving || disabled || nodeOffline}
                onChange={(nextMode) => void handleSelectMode(nextMode)}
              />
            )}
            <div className="rt-mode-popover-foot">
              {text(
                "此设置仅你本人可见；PA 入站/出站安全审核与产品安全红线始终独立生效。",
                "Only visible to you. PA inbound/outbound review and safety redlines always remain independent.",
              )}
            </div>
          </div>,
          document.body,
        )}

      {toast &&
        createPortal(
          <div className="rt-mode-toast" role="status" aria-live="polite" data-testid="chat-permission-mode-toast">
            {toast}
          </div>,
          document.body,
        )}
    </>
  );
}
